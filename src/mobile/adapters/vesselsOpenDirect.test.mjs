import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DIGITRAFFIC_LOCATIONS_URL,
  DIGITRAFFIC_VESSELS_URL,
  KYSTVERKET_REALTIME_URL,
  OPEN_WATERS_VESSELS_URL,
  fetchOpenVesselRows,
  fetchOpenWatersRows,
  openWatersBbox,
} from './vesselsOpenDirect.js';

const json = (body, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => body,
});
const DT_LOCATIONS = {
  features: [
    {
      geometry: { coordinates: [24.9, 60.1] },
      properties: {
        mmsi: 230987000,
        sog: 14.9,
        cog: 214,
        heading: 511,
        timestampExternal: 1_700_000_000_000,
      },
    },
  ],
};
const DT_VESSELS = [
  { mmsi: 230987000, name: 'FINNLADY', imo: 9336268, shipType: 60 },
];
const KV = {
  features: [
    { geometry: { coordinates: [] }, properties: { mmsi: 1 } },
    {
      geometry: { coordinates: [[4.40, 57.85], [4.39, 57.85]] },
      properties: {
        mmsi: 232025009,
        ship_name: 'SCOT EXPLORER',
        speed: 11,
        cog: 270,
        true_heading: 271,
        ship_type: 70,
        date_time_utc: '2026-11-07T18:36:34',
      },
    },
    {
      // Older duplicate of the Digitraffic vessel loses.
      geometry: { coordinates: [[20, 59]] },
      properties: { mmsi: 230987000, date_time_utc: '2020-01-01T00:00:00' },
    },
  ],
};

test('open vessels merge Digitraffic and Kystverket rows', async () => {
  const bodies = {
    [DIGITRAFFIC_LOCATIONS_URL]: DT_LOCATIONS,
    [DIGITRAFFIC_VESSELS_URL]: DT_VESSELS,
    [KYSTVERKET_REALTIME_URL]: KV,
  };
  const rows = await fetchOpenVesselRows({
    fetchImpl: async (url) => json(bodies[url]),
  });
  assert.equal(rows.length, 2);
  const fin = rows.find((row) => row.mmsi === '230987000');
  assert.equal(fin.name, 'FINNLADY');
  assert.equal(fin.lat, 60.1);
  assert.equal(fin.heading, null, '511 means no heading');
  assert.equal(fin.type, '60');
  const nor = rows.find((row) => row.mmsi === '232025009');
  assert.deepEqual([nor.lon, nor.lat], [4.39, 57.85], 'last fix is newest');
  assert.equal(nor.last_position_epoch, Date.parse('2026-11-07T18:36:34Z') / 1000);
});

test('open waters box follows the view and stays within 100 square degrees', async () => {
  assert.equal(openWatersBbox({ lat: 5.03, lon: 115.07, radiusKm: 50 }), '4.6,114.6,5.4,115.6');
  assert.equal(openWatersBbox({ lat: 0, lon: 178, radiusKm: 5000 }), '-5,173,5,180');
  assert.equal(openWatersBbox({ lat: 5, lon: 115 }), null);
  let asked;
  const rows = await fetchOpenWatersRows({
    bbox: '4.6,114.6,5.4,115.6',
    fetchImpl: async (url) => {
      asked = url;
      return json({
        features: [
          {
            id: 508111301,
            geometry: { coordinates: [115.08, 5] },
            properties: { mmsi: 508111301, name: 'STAR 1', imo: 9692521, type: 39, sog: 0, cog: 48.6, seen: '2026-11-13T16:58:53Z' },
          },
        ],
      });
    },
  });
  assert.equal(asked, `${OPEN_WATERS_VESSELS_URL}?bbox=4.6,114.6,5.4,115.6&max_age=30m`);
  assert.deepEqual(rows, [
    {
      mmsi: '508111301',
      lat: 5,
      lon: 115.08,
      name: 'STAR 1',
      imo: '9692521',
      type: '39',
      destination: '',
      speed: 0,
      course: 48.6,
      heading: null,
      last_position_epoch: Date.parse('2026-11-13T16:58:53Z') / 1000,
    },
  ]);
});

test('open vessels survive one feed failing and fail when both do', async () => {
  const rows = await fetchOpenVesselRows({
    fetchImpl: async (url) =>
      url === KYSTVERKET_REALTIME_URL ? json(KV) : json(null, 503),
  });
  assert.equal(rows.length, 2);
  await assert.rejects(
    fetchOpenVesselRows({ fetchImpl: async () => json(null, 503) }),
    /HTTP 503/,
  );
});
