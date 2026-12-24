import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextTick } from 'vue';
import { createFlightDetailCard } from './flightDetailCard.js';
import { flightDetailModel, routeProgress } from './flightDetailModel.js';
import { createUiRuntime } from './vueRuntime.js';

// Two made-up airports on the equator, ten degrees (about 1112 km) apart.
const route = {
  origin: {
    code: 'AAA',
    name: 'Alpha',
    airport: 'Alpha Field',
    lat: 0,
    lon: 0,
  },
  destination: {
    code: 'BBB',
    name: 'Beta',
    airport: 'Beta Field',
    lat: 0,
    lon: 10,
  },
};
const plane = (icao24, fields = {}) => ({
  icao24,
  callsign: 'TST12',
  flightNumber: 'TS12',
  registration: `XX-${icao24.slice(0, 3).toUpperCase()}`,
  airline: 'Test Air',
  typeName: 'Test Jet',
  typeCode: 'TJET',
  latitude: 0,
  longitude: 5,
  altitudeM: 10_000,
  velocityMps: 250,
  verticalRateMps: 0,
  track: 90,
  onGround: false,
  stale: false,
  emergency: null,
  squawk: null,
  route,
  ...fields,
});
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  await nextTick();
};

test('route progress estimates the time left only when the speed means something', () => {
  const cruising = routeProgress(plane('abc123'));
  assert.ok(Math.abs(cruising.fraction - 0.5) < 1e-9);
  // 556 km at 250 m/s, plus thirteen minutes for the approach.
  assert.ok(Math.abs(cruising.secondsLeft - (cruising.leftM / 250 + 780)) < 1);
  const climbing = plane('abc123', { altitudeM: 2000, velocityMps: 120 });
  assert.equal(routeProgress(climbing).secondsLeft, null);
  const landing = plane('abc123', {
    altitudeM: 900,
    velocityMps: 75,
    longitude: 9.9,
  });
  assert.ok(routeProgress(landing).secondsLeft < 300);
  const parked = plane('abc123', {
    onGround: true,
    velocityMps: 0,
    longitude: 10,
  });
  assert.equal(routeProgress(parked).secondsLeft, null);
  assert.equal(
    routeProgress(plane('abc123', { route: { origin: {}, destination: {} } })),
    null,
  );
});

test('the model leaves out what is not known', () => {
  const full = flightDetailModel(plane('abc123'), {
    mach: 0.8,
    windMps: 10,
    windFromDeg: 270,
  });
  assert.equal(full.title, 'TS12');
  assert.equal(full.callsign, 'TST12');
  assert.match(
    full.route.left,
    /^556\u00a0km left · about 50\u00a0min \(estimate\)$/,
  );
  const labels = (rows) => rows.map((row) => row.label);
  assert.ok(labels(full.live).includes('MACH'));
  assert.match(
    full.live.find((row) => row.label === 'WIND').value,
    /from 270° W$/,
  );

  const bare = flightDetailModel(
    plane('abc123', {
      callsign: null,
      flightNumber: null,
      registration: null,
      airline: null,
      typeName: null,
      typeCode: null,
      route: null,
    }),
  );
  assert.equal(bare.title, 'ABC123');
  assert.equal(bare.route, null);
  assert.equal(labels(bare.live).includes('MACH'), false);
  assert.deepEqual(labels(bare.airframe), ['ICAO ADDRESS']);
});

function mountCard(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const calls = { extras: [], photo: [], stops: [] };
  let tracked = null;
  let onTop = true;
  const layer = {
    getTrackedInfo: () => tracked,
    stopTracking: (options) => {
      calls.stops.push(options);
      clear();
    },
    getAircraftExtras: (id) =>
      new Promise((resolve, reject) =>
        calls.extras.push({ id, resolve, reject }),
      ),
    getAircraftPhoto: (registration, { type }) =>
      new Promise((resolve, reject) =>
        calls.photo.push({ registration, type, resolve, reject }),
      ),
  };
  const publish = (type, id) =>
    window.dispatchEvent(
      new CustomEvent(`gev:awareness-subject-${type}`, {
        detail: { layerId: 'flights', id },
      }),
    );
  const select = (info) => {
    tracked = info;
    publish('selected', info.icao24);
  };
  const clear = () => {
    const { icao24 } = tracked;
    tracked = null;
    publish('cleared', icao24);
  };
  const ui = createUiRuntime();
  const card = createFlightDetailCard({
    layers: { flights: layer, military: layer },
    ui,
  });
  const host = document.getElementById('flight-detail');
  host.getClientRects = () => [{}];
  document.elementFromPoint = () => (onTop ? host : document.body);
  t.after(() => {
    card.destroy();
    delete document.elementFromPoint;
  });
  return {
    calls,
    card,
    clear,
    host,
    select,
    // A finger needs a moment after the card has opened.
    toggle: async () => {
      await settle();
      t.mock.timers.tick(400);
      host.querySelector('.flight-detail-toggle').click();
      await settle();
    },
    cover: (covered) => {
      onTop = !covered;
    },
    back: () => {
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    },
  };
}

test('the card opens small, grows on request and leaves with the tracking', async (t) => {
  const { calls, clear, host, select, toggle } = mountCard(t);
  select(plane('abc123'));
  await settle();
  assert.equal(document.body.dataset.flightCard, 'short');
  assert.match(host.textContent, /TS12/);
  assert.match(host.textContent, /AAA/);
  assert.equal(calls.photo[0].registration, 'XX-ABC');
  assert.equal(calls.photo[0].type, 'Test Jet');
  t.mock.timers.tick(30_000);
  assert.equal(calls.extras.length, 0, 'a small card costs no extra requests');

  await toggle();
  assert.equal(document.body.dataset.flightCard, 'full');
  assert.equal(calls.extras.length, 1);
  t.mock.timers.tick(30_000);
  assert.equal(calls.extras.length, 1, 'one request at a time');
  calls.extras[0].resolve({ mach: 0.81 });
  await settle();
  assert.match(host.textContent, /0\.81/);
  t.mock.timers.tick(9000);
  assert.equal(calls.extras.length, 1);
  t.mock.timers.tick(1000);
  assert.equal(calls.extras.length, 2);
  calls.extras[1].reject(new Error('HTTP 429'));
  await settle();
  assert.doesNotMatch(host.textContent, /0\.81/, 'old readings do not linger');
  t.mock.timers.tick(59_000);
  assert.equal(calls.extras.length, 2, 'a refusal earns a longer pause');

  clear();
  await settle();
  assert.equal(document.body.dataset.flightCard, undefined);
  assert.equal(host.querySelector('.flight-detail'), null);
});

test('a late answer for one aircraft never shows on the next', async (t) => {
  const { calls, host, select, toggle } = mountCard(t);
  select(plane('abc123'));
  await settle();
  await toggle();
  select(plane('def456', { flightNumber: 'TS99' }));
  await settle();
  assert.equal(document.body.dataset.flightCard, 'short');
  calls.extras[0].resolve({ mach: 0.77 });
  calls.photo[0].resolve({
    src: 'https://thumb.wikimedia.org/a.jpg',
    link: '#',
    author: 'A',
    licence: 'CC0',
  });
  await settle();
  assert.match(host.textContent, /TS99/);
  assert.equal(host.querySelector('img'), null);
  await toggle();
  assert.doesNotMatch(host.textContent, /0\.77/);
});

test('a photo is asked for once, credited, and dropped when it does not load', async (t) => {
  const { calls, clear, host, select, toggle } = mountCard(t);
  const photo = {
    src: 'https://thumb.wikimedia.org/a.jpg',
    link: 'https://commons.wikimedia.org/wiki/File:A.jpg',
    author: 'Some One',
    licence: 'CC BY 4.0',
  };
  select(plane('abc123'));
  calls.photo[0].resolve(photo);
  await settle();
  assert.ok(host.querySelector('.flight-detail-thumb'));
  clear();
  select(plane('abc123'));
  await settle();
  await toggle();
  assert.equal(calls.photo.length, 1);
  assert.match(
    host.querySelector('figcaption').textContent,
    /Some One · CC BY 4\.0 · Wikimedia Commons/,
  );
  assert.equal(host.querySelector('figure a').getAttribute('href'), photo.link);
  host.querySelector('figure img').dispatchEvent(new Event('error'));
  await settle();
  assert.equal(host.querySelector('figure'), null);
  assert.equal(calls.photo.length, 1);
  clear();
  select(plane('abc123'));
  assert.equal(calls.photo.length, 2, 'the next selection tries again');
});

test('Back makes the card small, then stops tracking, and yields to what covers it', async (t) => {
  const { back, calls, cover, select, toggle } = mountCard(t);
  const layerSaw = [];
  const onLayerKey = () => layerSaw.push('Escape');
  document.addEventListener('keydown', onLayerKey);
  t.after(() => document.removeEventListener('keydown', onLayerKey));
  select(plane('abc123'));
  await settle();
  await toggle();
  cover(true);
  assert.equal(back(), false);
  assert.deepEqual(layerSaw.splice(0), ['Escape']);
  cover(false);
  assert.equal(back(), true);
  assert.equal(document.body.dataset.flightCard, 'short');
  assert.deepEqual(calls.stops, []);
  assert.equal(back(), true);
  assert.deepEqual(calls.stops, [{ origin: 'user' }]);
  assert.equal(document.body.dataset.flightCard, undefined);
  assert.deepEqual(layerSaw, []);
  assert.equal(back(), false);
});

test('the tap that selected the aircraft does not also press the new card', async (t) => {
  const { calls, host, select, toggle } = mountCard(t);
  select(plane('abc123'));
  await settle();
  host.querySelector('.flight-detail-toggle').click();
  host.querySelector('.flight-detail-close').click();
  assert.equal(document.body.dataset.flightCard, 'short');
  assert.deepEqual(calls.stops, []);
  await toggle();
  assert.equal(document.body.dataset.flightCard, 'full');
  host.querySelector('.flight-detail-close').click();
  assert.deepEqual(calls.stops, [{ origin: 'user' }]);
});
