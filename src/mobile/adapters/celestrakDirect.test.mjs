import test from 'node:test';
import assert from 'node:assert/strict';
import { createCelestrakFetch } from './celestrakDirect.js';

const HOUR = 3_600_000;
const ISS = 'ISS\r\n1 25544U 98067A\r\n2 25544  51.64\r\n';
const groupUrl = (group) =>
  `https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=tle`;

/** Saved copies that outlive one fetch wrapper, as the phone's cache does. */
function stubStore() {
  const kept = new Map();
  return async () => ({
    get: async (name) => kept.get(name) ?? null,
    set: async (name, entry) => void kept.set(name, entry),
  });
}

function setup(answer, openStore = stubStore()) {
  const state = { at: 1_800_000_000_000, calls: [], answer };
  const start = () =>
    createCelestrakFetch({
      now: () => state.at,
      openStore,
      fetchImpl: async (url, init) => {
        state.calls.push({ url: String(url), init });
        return state.answer(String(url));
      },
    });
  return { state, start };
}

test('a group is downloaded once in 6 hours, restarts included', async () => {
  const { state, start } = setup(() => new Response(ISS));
  let fetch = start();
  await Promise.all([fetch(groupUrl('geo')), fetch(groupUrl('geo'))]);
  for (let poll = 0; poll < 71; poll += 1) {
    state.at += 5 * 60_000;
    if (poll === 30) fetch = start();
    assert.equal(await (await fetch(groupUrl('geo'))).text(), ISS);
  }
  assert.equal(state.calls.length, 1);
  state.at += 10 * 60_000;
  await fetch(groupUrl('geo'));
  assert.equal(state.calls.length, 2);
  // The bulk list is ~2.7 MB and refused to clients that do not name themselves.
  const { headers, capBytes } = state.calls[0].init;
  assert.match(headers['User-Agent'], /gods-eye-view.*https:\/\//);
  assert.ok(capBytes > 3 * 1024 * 1024);
});

test('a refusal is not repeated for 2 hours, and the last copy is served', async () => {
  const { state, start } = setup(() => new Response(ISS));
  await start()(groupUrl('geo'));
  state.at += 7 * HOUR;
  state.answer = () => new Response('GP data has not updated', { status: 403 });
  const old = await start()(groupUrl('geo'));
  assert.equal(await old.text(), ISS);
  assert.equal(old.headers.get('x-tle-cache'), 'STALE-ERROR');
  assert.equal(state.calls.length, 2);
  state.at += HOUR;
  const never = await start()(groupUrl('visual'));
  assert.equal(never.status, 503, 'no copy and no asking again yet');
  assert.equal(state.calls.length, 2);
  state.at += 1.5 * HOUR;
  state.answer = () => new Response(ISS);
  assert.equal((await start()(groupUrl('visual'))).status, 200);
});

test('no answer is retried after 5 minutes; a missing store still caches', async () => {
  const { state, start } = setup(
    () => {
      throw new Error('offline');
    },
    async () => {
      throw new Error('no Cache Storage');
    },
  );
  const fetch = start();
  assert.equal((await fetch(groupUrl('geo'))).status, 503);
  assert.equal((await fetch(groupUrl('geo'))).status, 503);
  assert.equal(state.calls.length, 1);
  state.at += 6 * 60_000;
  state.answer = () => new Response(ISS);
  assert.equal((await fetch(groupUrl('geo'))).status, 200);
  await fetch(groupUrl('geo'));
  assert.equal(state.calls.length, 2);
});

test('other requests pass through untouched', async () => {
  const { state, start } = setup(() => new Response('passed'));
  const init = { redirect: 'error' };
  for (const url of ['https://ll.thespacedevs.com/2.3.0/launches/', '/api/x'])
    assert.equal(await (await start()(url, init)).text(), 'passed');
  assert.equal(state.calls[0].init, init);
});
