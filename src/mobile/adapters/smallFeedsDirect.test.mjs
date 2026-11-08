import test from 'node:test';
import assert from 'node:assert/strict';
import { createSmallFeedsFetchShim } from './smallFeedsDirect.js';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

test('launches are fetched from LL2 once and cached', async () => {
  const calls = [];
  const fetch = createSmallFeedsFetchShim({
    fetchImpl: async (url) => {
      calls.push(url);
      return json({ results: [{ id: 'a' }] });
    },
  });
  const first = await (await fetch('/api/launches')).json();
  const second = await (await fetch('/api/launches')).json();
  assert.deepEqual(first, { results: [{ id: 'a' }] });
  assert.deepEqual(second, first);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^https:\/\/ll\.thespacedevs\.com\/2\.3\.0\/launches\//);
});

test('celestrak active TLE comes back as text', async () => {
  const fetch = createSmallFeedsFetchShim({
    fetchImpl: async (url) => {
      assert.match(url, /celestrak\.org\/NORAD\/elements\/gp\.php\?GROUP=active/);
      return new Response('ISS\n1 ...\n2 ...');
    },
  });
  assert.equal(await (await fetch('/api/celestrak/active')).text(), 'ISS\n1 ...\n2 ...');
});

test('drone airspace pages the FAA SUA query until complete', async () => {
  const calls = [];
  const feature = (name) => ({
    type: 'Feature',
    properties: { NAME: name, TYPE_CODE: 'R', OBJECTID: name.charCodeAt(0) },
    geometry: {
      type: 'Polygon',
      coordinates: [[[-97, 30], [-97, 31], [-96, 31], [-97, 30]]],
    },
  });
  const fetch = createSmallFeedsFetchShim({
    now: () => 1000,
    fetchImpl: async (url) => {
      calls.push(url);
      return calls.length === 1
        ? json({ features: [feature('A')], exceededTransferLimit: true })
        : json({ features: [feature('B')] });
    },
  });
  const body = await (await fetch('/api/drone-airspace')).json();
  assert.equal(calls.length, 2);
  assert.match(calls[0], /^https:\/\/services6\.arcgis\.com\/ssFJjBXIUyZDrSYZ\//);
  assert.match(calls[1], /resultOffset=1$/);
  assert.equal(body.fetchedAt, 1000);
  assert.equal(body.rows.length, 2);
});

test('gnss integrity reads adsb.lol around the rounded anchor', async () => {
  const at = 1_700_000_000_000;
  let asked = null;
  const fetch = createSmallFeedsFetchShim({
    now: () => at,
    fetchImpl: async (url) => {
      asked = url;
      return json({ now: at, ac: [] });
    },
  });
  const response = await fetch('/api/gnss-integrity?lat=30&lon=-98');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(asked, 'https://api.adsb.lol/v2/lat/30/lon/-98/dist/250');
  assert.deepEqual(body.anchor, { lat: 30, lon: -98 });
  assert.equal(body.radiusNm, 250);
  assert.equal(body.ageMs, 0);
  assert.ok(Array.isArray(body.rows));
});

test('upstream failure is a 502 and is not cached; other paths pass through', async () => {
  let n = 0;
  const fetch = createSmallFeedsFetchShim({
    fetchImpl: async (url) => {
      if (url === '/api/other') return new Response('passed');
      n += 1;
      return n === 1 ? json({}, 503) : json({ results: [] });
    },
  });
  assert.equal((await fetch('/api/launches')).status, 502);
  assert.equal((await fetch('/api/launches')).status, 200);
  assert.equal(await (await fetch('/api/other')).text(), 'passed');
});
