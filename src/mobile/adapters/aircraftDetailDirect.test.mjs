import assert from 'node:assert/strict';
import test from 'node:test';
import { createAircraftDetailDirectSource } from './aircraftDetailDirect.js';

const answering = (body, status = 200) => {
  const calls = [];
  const source = createAircraftDetailDirectSource({
    fetchImpl: async (url, init) => {
      calls.push({ url: new URL(url), init });
      return new Response(JSON.stringify(body), { status });
    },
  });
  return { calls, source };
};

const file = (pageid, title, info = {}) => ({
  pageid,
  title: `File:${title}.jpg`,
  imageinfo: [
    {
      mime: 'image/jpeg',
      width: 3000,
      height: 2000,
      thumburl: `https://thumb.wikimedia.org/${pageid}.jpg`,
      descriptionurl: `https://commons.wikimedia.org/wiki/File:${pageid}.jpg`,
      extmetadata: {
        Artist: { value: '<a href="//example.org">Test &amp; Co</a>' },
        LicenseShortName: { value: 'CC BY-SA 4.0' },
      },
      ...info,
    },
  ],
});

test('extras arrive in SI units and only as named fields', async () => {
  const { calls, source } = answering({
    ac: [
      { hex: 'ffffff', mach: 0.1 },
      {
        hex: 'abc123',
        t: 'A21N',
        desc: 'AIRBUS A-321neo',
        r: 'XX-TST',
        ownOp: 'Private Person',
        alt_baro: 'ground',
        alt_geom: 10000,
        tas: 100,
        mach: 0.5,
        wd: 90,
        ws: 10,
        oat: -20,
      },
    ],
  });
  const extras = await source.getAircraftExtras('ABC123');
  assert.equal(calls[0].url.pathname, '/api/v2/hex/abc123');
  assert.equal(extras.geoAltitudeM, 3048);
  assert.ok(Math.abs(extras.trueAirspeedMps - 51.444) < 0.001);
  assert.equal(extras.outsideTemperatureC, -20);
  assert.equal(extras.indicatedAirspeedMps, null);
  assert.equal(JSON.stringify(extras).includes('Private Person'), false);
});

test('an aircraft nobody hears has no extras, and a refusal is an error', async () => {
  assert.equal(
    await answering({ ac: [] }).source.getAircraftExtras('abc123'),
    null,
  );
  await assert.rejects(
    answering({}, 429).source.getAircraftExtras('abc123'),
    /HTTP 429/,
  );
});

test('the photo names the aircraft, its author and its licence', async () => {
  const { calls, source } = answering({
    query: {
      pages: [
        file(1, 'XX-TST at the gate'),
        file(9, 'A street with a plane above'),
        file(5, 'XX-TST landing'),
        file(7, 'XX-TST tail', { width: 1000 }),
        file(8, 'XX-TST elsewhere', { thumburl: 'https://example.org/8.jpg' }),
      ],
    },
  });
  assert.deepEqual(await source.getAircraftPhoto('xx-tst'), {
    src: 'https://thumb.wikimedia.org/5.jpg',
    link: 'https://commons.wikimedia.org/wiki/File:5.jpg',
    author: 'Test & Co',
    licence: 'CC BY-SA 4.0',
    year: null,
  });
  assert.equal(
    calls[0].url.searchParams.get('gcmtitle'),
    'Category:XX-TST (aircraft)',
  );
});

const taken = (year) => ({
  extmetadata: {
    ...file(0, '').imageinfo[0].extmetadata,
    DateTimeOriginal: { value: `${year}-05-04 10:00:00` },
  },
});

test('a reused registration does not bring back the older aircraft', async () => {
  const type = 'Boeing 767-300F';
  const older = [
    file(1, 'Boeing 727-25C XX-TST', taken(2001)),
    file(2, 'XX-TST at the gate', taken(2002)),
  ];
  const { source } = answering({ query: { pages: older } });
  assert.equal(await source.getAircraftPhoto('XX-TST', { type }), null);
  // Without a live type there is nothing to contradict.
  assert.equal((await source.getAircraftPhoto('XX-TST')).year, '2002');

  const current = file(3, 'A Boeing 767 on the way home', taken(2019));
  const both = answering({ query: { pages: [...older, current] } });
  const photo = await both.source.getAircraftPhoto('XX-TST', { type });
  assert.equal(photo.src, 'https://thumb.wikimedia.org/3.jpg');
  assert.equal(photo.year, '2019');
});

test('a picture of another aircraft in front is not used', async () => {
  const pages = [file(1, 'A Boeing 787-10 taxiing, XX-TST behind it')];
  const { source } = answering({ query: { pages } });
  const type = 'Embraer ERJ170 200';
  assert.equal(await source.getAircraftPhoto('XX-TST', { type }), null);
  assert.ok(await source.getAircraftPhoto('XX-TST', { type: 'B78X' }));
});

test('digits inside a registration are not an aircraft model', async () => {
  const { source } = answering({
    query: { pages: [file(1, 'N747BA landing'), file(2, 'B737-800 N747BA')] },
  });
  const photo = await source.getAircraftPhoto('N747BA', {
    type: 'Boeing 737 823/W',
  });
  assert.equal(photo.src, 'https://thumb.wikimedia.org/2.jpg');
});

test('a photo without credit is not shown', async () => {
  const { source } = answering({
    query: { pages: [file(1, 'XX-TST', { extmetadata: {} })] },
  });
  assert.equal(await source.getAircraftPhoto('XX-TST'), null);
});

test('a busy photo service is an error, not a missing photo', async () => {
  const { source } = answering({ error: { code: 'too-busy' } });
  await assert.rejects(source.getAircraftPhoto('XX-TST'), /too-busy/);
});

test('malformed identities are never sent', async () => {
  const { calls, source } = answering({});
  assert.equal(await source.getAircraftExtras('~abc12'), null);
  assert.equal(await source.getAircraftPhoto('XX|TST'), null);
  assert.equal(await source.getAircraftPhoto(null), null);
  assert.equal(calls.length, 0);
});
