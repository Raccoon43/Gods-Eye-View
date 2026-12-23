import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auroraRows,
  createDisasterAlertsSource,
  eonetRows,
  faaRows,
  gdacsRows,
  iodaRows,
  kpRow,
  swpcAlertRows,
} from './feeds.js';
import { createEventPointsLayer } from './index.js';

test('gdacsRows maps kind, alert level and a zoneless UTC date', () => {
  const [row] = gdacsRows({
    features: [
      {
        geometry: { coordinates: [120.5, 14.2] },
        properties: {
          eventid: 7,
          eventtype: 'TC',
          alertlevel: 'Orange',
          name: 'Cyclone X',
          fromdate: '2026-11-01T06:00:00',
          country: 'Philippines',
          url: { report: 'https://gdacs.org/r' },
        },
      },
      { geometry: { coordinates: [0, 0] }, properties: {} },
    ],
  });
  assert.equal(row.id, 'gdacs:TC:7');
  assert.equal(row.kind, 'Cyclone');
  assert.equal(row.severity, 2);
  assert.equal(row.lat, 14.2);
  assert.equal(row.time, Date.UTC(2026, 10, 1, 6));
  assert.equal(row.detail, 'Philippines');
});

test('eonetRows skips sea ice and uses the last point fix', () => {
  const rows = eonetRows({
    events: [
      {
        id: 'A',
        title: 'Fire A',
        categories: [{ id: 'wildfires', title: 'Wildfires' }],
        geometry: [
          { type: 'Point', coordinates: [1, 2], date: '2026-11-01T00:00:00Z' },
          { type: 'Point', coordinates: [3, 4], date: '2026-11-02T00:00:00Z' },
        ],
      },
      {
        id: 'B',
        categories: [{ id: 'seaLakeIce' }],
        geometry: [{ type: 'Point', coordinates: [5, 6] }],
      },
    ],
  });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].lon, rows[0].lat], [3, 4]);
  assert.equal(rows[0].kind, 'Wildfires');
});

test('auroraRows keeps strong cells on the 2° grid and wraps longitude', () => {
  const rows = auroraRows({
    'Forecast Time': '2026-11-01T00:00:00Z',
    coordinates: [
      [350, 66, 55],
      [351, 66, 90],
      [10, 60, 10],
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].lon, -10);
  assert.equal(rows[0].severity, 3);
  assert.equal(rows[0].title, '');
});

test('kpRow names the G scale for storms only', () => {
  const storm = kpRow([{ estimated_kp: 6.3, time_tag: '2026-11-01T00:00:00' }]);
  assert.match(storm[0].title, /G2 storm/);
  assert.doesNotMatch(kpRow([{ kp_index: 3 }])[0].title, /storm/);
  assert.deepEqual(kpRow([]), []);
});

test('swpcAlertRows drops stale alerts and keeps the newest per title', () => {
  const now = Date.UTC(2026, 10, 2);
  const message = 'ALERT: Geomagnetic K-index of 7\nNOAA Scale: G3 - Strong';
  const at = (issue_datetime, product_id = 'K07A') => ({
    product_id,
    issue_datetime,
    message,
  });
  const rows = swpcAlertRows(
    [
      at('2026-11-01 12:00:00.000'),
      at('2026-11-01 18:00:00.000'),
      at('2026-10-20 00:00:00.000', 'OLD'),
    ],
    now,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].time, Date.UTC(2026, 10, 1, 18));
  assert.equal(rows[0].severity, 2);
});

test('iodaRows reports countries whose latest signal is not normal', () => {
  const entity = (code) => ({ code, type: 'country', name: code });
  const rows = iodaRows({
    data: [
      { entity: entity('IR'), datasource: 'bgp', level: 'critical', time: 100 },
      {
        entity: entity('IR'),
        datasource: 'ping-slash24',
        level: 'warning',
        time: 110,
      },
      { entity: entity('FR'), datasource: 'bgp', level: 'critical', time: 100 },
      { entity: entity('FR'), datasource: 'bgp', level: 'normal', time: 200 },
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'ioda:IR');
  assert.equal(rows[0].severity, 3);
  assert.equal(rows[0].time, 110000);
});

test('faaRows places known airports and skips transient-GA notices', () => {
  const xml = `<AIRPORT_STATUS_INFORMATION>
<Delay_type><Name>Ground Stops</Name><Ground_Stop_List>
<Program><ARPT>SFO</ARPT><Reason>weather</Reason><End_Time>5 pm</End_Time></Program>
<Program><ARPT>ZZZ</ARPT><Reason>weather</Reason></Program>
</Ground_Stop_List></Delay_type>
<Delay_type><Name>Airport Closures</Name><Airport_Closure_List>
<Airport><ARPT>LAS</ARPT><Reason>!LAS NO TRANSIENT GA</Reason></Airport>
<Airport><ARPT>HNL</ARPT><Reason>!HNL 11/427 HNL AD AP CLSD TO V-22 VTOL</Reason></Airport>
</Airport_Closure_List></Delay_type>
</AIRPORT_STATUS_INFORMATION>`;
  const rows = faaRows(xml, 5);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'SFO: Ground Stop');
  assert.equal(rows[0].severity, 3);
  assert.equal(rows[0].detail, 'weather · until 5 pm');
});

test('a feed that repeats an event still draws, and keeps updating', async () => {
  const row = { lat: 21.3, lon: -157.9, title: 'HNL', kind: 'Airport delay' };
  let rows = [{ ...row, id: 'a' }, { ...row, id: 'a' }, { ...row, id: 'b' }];
  let sources;
  const layer = createEventPointsLayer({
    id: 'events',
    name: 'Events',
    source: { getSnapshot: async () => rows },
  });
  layer.init({ dataSources: { add: (dataSource) => (sources = dataSource) } });
  layer.enable();
  assert.equal(await layer.update(), true);
  assert.equal(layer.getStats().count, 2);
  let changes = 0;
  sources.entities.collectionChanged.addEventListener(() => (changes += 1));
  rows = [{ ...row, id: 'c' }];
  assert.equal(await layer.update(), true);
  assert.equal(sources.entities.values.length, 1);
  assert.ok(changes > 0, 'the globe still hears about changes');
});

test('disaster source returns the healthy feed when the other fails', async () => {
  const fetchImpl = async (url) =>
    url.includes('gdacs')
      ? { ok: false, status: 503 }
      : { ok: true, json: async () => ({ events: [] }) };
  const rows = await createDisasterAlertsSource({ fetchImpl }).getSnapshot();
  assert.deepEqual(rows, []);
  const failing = async () => ({ ok: false, status: 500 });
  await assert.rejects(
    createDisasterAlertsSource({ fetchImpl: failing }).getSnapshot(),
    /HTTP 500/,
  );
});
