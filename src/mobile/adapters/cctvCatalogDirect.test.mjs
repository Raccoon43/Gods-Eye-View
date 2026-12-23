import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCameraPacks } from './cctvCatalogDirect.js';
import { setCctvCatalog } from './cctvDirect.js';
import { createCctvDirectLayerSource } from './heavyLayerSources.js';

const point = (lon, lat) => ({ type: 'Point', coordinates: [lon, lat] });
const LISTS = {
  'data.austintexas.gov': [
    { camera_id: '7', camera_status: 'TURNED_ON', location_name: ' FAR RD ', location: point(-97.9, 30.4) },
    { camera_id: '5', camera_status: 'TURNED_ON', location_name: 'I-35 NORTHBOUND', location: point(-97.74, 30.27) },
    { camera_id: '6', camera_status: 'REMOVED', location: point(-97.74, 30.27) },
    { camera_id: '8', camera_status: 'TURNED_ON' },
  ],
  'api.tfl.gov.uk': [
    {
      id: 'JamCams_00001.1',
      commonName: 'A1',
      lat: 51.5,
      lon: -0.1,
      additionalProperties: [
        { key: 'available', value: 'true' },
        { key: 'imageUrl', value: 'https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00001.1.jpg' },
      ],
    },
    {
      id: 'JamCams_00001.2',
      lat: 51.5,
      lon: -0.1,
      additionalProperties: [
        { key: 'available', value: 'true' },
        { key: 'imageUrl', value: 'https://s3-eu-west-1.amazonaws.com/other-bucket/x.jpg' },
      ],
    },
  ],
  'data.calgary.ca': [
    { camera_url: { url: 'http://trafficcam.calgary.ca/loc86.jpg' }, camera_location: 'Bow Trail / 37 Street SW', point: point(-114.1, 51.04) },
  ],
  'data.livetraffic.com': {
    features: [
      {
        id: 'abc',
        geometry: point(151.1, -33.9),
        properties: { title: '5 Ways', region: 'SYD_SOUTH', direction: 'N-E', href: 'https://webcams.transport.nsw.gov.au/a.jpeg' },
      },
    ],
  },
};
const answers = (lists) => async (url) => {
  const body = lists[new URL(url).hostname];
  return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 503 });
};

test('city lists become pinned camera records, nearest first', async () => {
  const cameras = await loadCameraPacks({ fetchImpl: answers(LISTS) });
  assert.deepEqual(
    cameras.map(({ id, url }) => [id, url]),
    [
      ['5', 'https://cctv.austinmobility.io/image/5.jpg'],
      ['7', 'https://cctv.austinmobility.io/image/7.jpg'],
      ['tfl-00001.1', 'https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00001.1.jpg'],
      ['calgary-86', 'https://trafficcam.calgary.ca/loc86.jpg'],
      ['nsw-abc', 'https://webcams.transport.nsw.gov.au/a.jpeg'],
    ],
  );
  const [north, far, , calgary, sydney] = cameras;
  assert.equal(north.headingDeg, 0);
  assert.equal(far.name, 'FAR RD');
  assert.equal(calgary.headingDeg, undefined, 'SW is an address, not a view');
  assert.deepEqual([sydney.headingDeg, sydney.city], [45, 'SYD SOUTH']);
});

test('a failing city leaves the others, and all failing leaves none', async () => {
  const { 'api.tfl.gov.uk': london } = LISTS;
  const some = await loadCameraPacks({ fetchImpl: answers({ 'api.tfl.gov.uk': london }) });
  assert.deepEqual(some.map((camera) => camera.id), ['tfl-00001.1']);
  assert.deepEqual(await loadCameraPacks({ fetchImpl: answers({}) }), []);
});

test('the layer gets cameras with a feed, and frames by camera id', async () => {
  try {
    const source = createCctvDirectLayerSource({ fetchImpl: answers(LISTS) });
    const { sources } = await source.getCatalog();
    assert.equal(sources.length, 5);
    assert.ok(sources.every((camera) => camera.url), 'marked as configured');
    // The layer keeps the id but not the URLs of a camera.
    const frame = new URL(source.getFrameUrl({ id: 'calgary-86' }), 'https://localhost');
    assert.equal(frame.pathname, '/_capacitor_http_interceptor_');
    assert.equal(frame.searchParams.get('u'), 'https://trafficcam.calgary.ca/loc86.jpg');
    assert.ok(Number(frame.searchParams.get('ts')) > 0, 'reloads on a new tick');
    assert.equal(source.getMediaUrl({ id: 'calgary-86' }), null);
  } finally {
    setCctvCatalog([]);
  }
});
