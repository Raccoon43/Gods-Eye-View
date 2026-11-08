import assert from 'node:assert/strict';
import test from 'node:test';
import { createWildlifeFetchShim } from './wildlifeDirect.js';

const pacer = { wait: async () => {} };
const VIEW =
  '/api/inaturalist/observations?scope=view&south=10&west=20&north=12&east=22';
const emptyPage = () =>
  new Response(JSON.stringify({ results: [], total_results: 0 }));
const emptyGrid = () =>
  new Response(
    JSON.stringify({
      grid: Array.from({ length: 64 }, () => ' '.repeat(64)),
      keys: [''],
      data: {},
    }),
  );

function setup(handler) {
  const calls = [];
  let nowMs = Date.parse('2026-11-08T12:00:00Z');
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), calls.length);
  };
  const shim = createWildlifeFetchShim({
    fetchImpl,
    pacer,
    now: () => nowMs,
  });
  return { shim, calls, advance: (ms) => (nowMs += ms) };
}

test('wildlife shim passes other paths through untouched', async () => {
  const { shim, calls } = setup(() => new Response('ok'));
  assert.equal(await (await shim('/api/other?x=1')).text(), 'ok');
  assert.equal(calls[0].url, '/api/other?x=1');
});

test('wildlife shim serves view observations once within the TTL', async () => {
  const { shim, calls } = setup(emptyPage);
  const body = await (await shim(VIEW)).json();
  assert.deepEqual(body.rows, []);
  assert.equal(body.scope, 'view');
  assert.ok(body.box);
  assert.equal(body.fetchedAt, Date.parse('2026-11-08T12:00:00Z'));
  const upstream = new URL(calls[0].url);
  assert.equal(upstream.host, 'api.inaturalist.org');
  assert.equal(upstream.searchParams.get('order_by'), 'random');
  assert.equal(upstream.searchParams.get('swlat'), '10');
  assert.equal(calls[0].init.redirect, 'error');
  await shim(VIEW);
  assert.equal(calls.length, 1);
});

test('wildlife shim rejects bad parameters without calling upstream', async () => {
  const { shim, calls } = setup(emptyPage);
  // Absent bounds must not coerce to a valid box at coordinate 0.
  const noBox = await shim('/api/inaturalist/observations?scope=view');
  assert.equal(noBox.status, 400);
  assert.equal((await noBox.json()).error, 'invalid_bbox');
  const badScope = await shim('/api/inaturalist/observations?scope=nope');
  assert.equal((await badScope.json()).error, 'invalid_scope');
  const badTile = await shim('/api/inaturalist/grid?z=2&x=9&y=0');
  assert.equal((await badTile.json()).error, 'invalid_tile');
  assert.equal(calls.length, 0);
});

test('wildlife shim projects grid tiles', async () => {
  const { shim, calls } = setup(emptyGrid);
  const body = await (
    await shim('/api/inaturalist/grid?z=2&x=1&y=1&confirmed=true')
  ).json();
  assert.deepEqual(body.cells, []);
  assert.equal(body.totalResults, 0);
  assert.match(calls[0].url, /\/v1\/grid\/2\/1\/1\.grid\.json\?/);
  assert.match(calls[0].url, /quality_grade=research/);
});

test('wildlife shim honours 429 Retry-After without calling upstream', async () => {
  const { shim, calls, advance } = setup(
    () => new Response('{}', { status: 429, headers: { 'Retry-After': '30' } }),
  );
  const refused = await shim(VIEW);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('Retry-After'), '30');
  assert.equal(refused.headers.get('X-Upstream-Status'), '429');
  const again = await shim(VIEW);
  assert.equal(again.status, 429);
  assert.equal(calls.length, 1);
  advance(31_000);
  await shim(VIEW);
  assert.equal(calls.length, 2);
});

test('wildlife shim answers stale data when upstream fails', async () => {
  const { shim, advance } = setup((_url, count) =>
    count === 1 ? emptyPage() : new Response('{}', { status: 500 }),
  );
  await shim(VIEW);
  advance(6 * 60_000);
  const stale = await shim(VIEW);
  assert.equal(stale.status, 200);
  assert.equal(stale.headers.get('X-Data-Stale'), 'true');
  assert.equal((await stale.json()).stale, true);
});

test('wildlife shim rethrows a caller abort', async () => {
  const { shim } = setup(() => {
    throw new DOMException('Aborted', 'AbortError');
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(shim(VIEW, { signal: controller.signal }));
});

test('wildlife shim serves Acartia and reports its failure', async () => {
  const ok = setup(() => new Response('[]'));
  const body = await (await ok.shim('/api/acartia/sightings')).json();
  assert.deepEqual(body.rows, []);
  assert.equal(ok.calls[0].url, 'https://acartia.io/api/v1/sightings/current');
  const bad = setup(() => new Response('{}', { status: 503 }));
  const failed = await bad.shim('/api/acartia/sightings');
  assert.equal(failed.status, 502);
  assert.equal((await failed.json()).error, 'acartia_unavailable');
});
