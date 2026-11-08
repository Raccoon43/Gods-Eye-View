import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOpenMeteoAirQualitySource,
  normalizeOpenMeteoAirQuality,
} from './airQualityDirect.js';

const NOW = Date.parse('2026-11-08T11:30:00Z');
const rows = (us_aqi, time = '2026-11-08T11:00') =>
  Array.from({ length: 9 }, () => ({ current: { time, us_aqi } }));

test('Open-Meteo rows become modelled US AQI readings at the town', () => {
  const [first] = normalizeOpenMeteoAirQuality(rows(39), NOW);
  assert.equal(first.name, 'Bandar Seri Begawan');
  assert.equal(first.lat, 4.89);
  assert.equal(first.scale, 'US AQI');
  assert.equal(first.band, 'low');
  assert.equal(first.observedMs, Date.parse('2026-11-08T11:00:00Z'));
});

test('expired hours and null values are dropped, broken shapes throw', () => {
  assert.equal(normalizeOpenMeteoAirQuality(rows(null), NOW).length, 0);
  assert.equal(
    normalizeOpenMeteoAirQuality(rows(39, '2026-11-08T01:00'), NOW).length,
    0,
  );
  assert.throws(() => normalizeOpenMeteoAirQuality([], NOW), /Malformed/);
});

test('one failing feed leaves the other readings in place', async () => {
  const canada = [{ id: 'eccc:x', provider: 'eccc' }];
  const down = () => Promise.reject(new Error('offline'));
  const source = createOpenMeteoAirQualitySource({
    fetchImpl: down,
    alongside: { getSnapshot: async () => canada },
  });
  assert.deepEqual(await source.getSnapshot(), canada);
  const both = createOpenMeteoAirQualitySource({
    fetchImpl: down,
    alongside: { getSnapshot: down },
  });
  await assert.rejects(both.getSnapshot(), /offline/);
});
