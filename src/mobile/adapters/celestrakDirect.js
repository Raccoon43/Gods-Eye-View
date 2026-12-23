import {
  APP_USER_AGENT,
  isUpstreamRefusal,
  untilAborted,
} from '../sourcePolicy.js';

/**
 * CelesTrak for the phone, under the rules the server proxy keeps
 * (server/providers/space/celestrak.js): one download per group in 6 hours, a
 * wait after a failure, and the last copy served while CelesTrak is down.
 *
 * CelesTrak updates every 2 hours and blocks addresses that ask more often,
 * while the satellite layer alone refreshes six groups every 5 minutes. Copies
 * are saved on the phone, so a restart does not download them again.
 *
 * @module mobile/adapters/celestrakDirect
 */

const TLE_TTL_MS = 6 * 3_600_000;
/** Wait after CelesTrak refuses a request: its own update cycle. */
const REFUSED_WAIT_MS = 2 * 3_600_000;
/** Wait after no answer at all, which is often just a phone without signal. */
const SILENT_WAIT_MS = 5 * 60_000;
/** The largest group (`active`) is about 2.7 MB. */
const TLE_CAP_BYTES = 16 * 1024 * 1024;
/** Saved under this name: when CelesTrak last refused a request. */
const REFUSED = 'refused';

/** Cache Storage, because the groups would fill the small localStorage quota. */
async function openCacheStore() {
  const cache = await globalThis.caches.open('gev-celestrak');
  const key = (name) => `https://celestrak.org/saved/${name}`;
  return {
    async get(name) {
      const hit = await cache.match(key(name));
      return hit
        ? { at: Number(hit.headers.get('x-at')), body: await hit.text() }
        : null;
    },
    set: (name, { at, body }) =>
      cache.put(
        key(name),
        new Response(body, { headers: { 'x-at': String(at) } }),
      ),
  };
}

/** The CelesTrak group a URL asks for, or null for any other request. */
function groupOf(url) {
  try {
    const { hostname, searchParams } = new URL(String(url));
    return hostname === 'celestrak.org' ? searchParams.get('GROUP') : null;
  } catch {
    return null; // An app-relative path.
  }
}

/**
 * Wrap a fetch so CelesTrak groups are answered from saved copies. A copy
 * served past its age carries `x-tle-cache: STALE-ERROR`, as from the server.
 * @param {{ fetchImpl: Function, now?: Function, openStore?: Function }} options
 *   Transport, clock, and the saved-copy store (tests inject the last two).
 * @returns {(url: string|URL, init?: object) => Promise<Response>} Fetch; every
 *   other request passes through untouched.
 */
export function createCelestrakFetch({
  fetchImpl,
  now = () => Date.now(),
  openStore = openCacheStore,
}) {
  const inflight = new Map();
  // Holds what the store could not keep, so a full disk costs no extra download.
  const memory = new Map();
  let store = null;
  let silentUntil = 0;

  async function saved(name) {
    let kept = null;
    try {
      kept = await (await (store ??= openStore())).get(name);
    } catch {
      // No store on this WebView: memory below still serves this run.
    }
    const held = memory.get(name);
    return held && !(kept?.at > held.at) ? held : kept;
  }

  async function save(name, entry) {
    try {
      await (await (store ??= openStore())).set(name, entry);
    } catch {
      memory.set(name, entry);
    }
  }

  /** Download one group; null means carry on with the saved copy. */
  async function download(group, url) {
    let response;
    try {
      response = await fetchImpl(url, {
        // Bulk groups are refused to clients that do not name themselves.
        headers: { 'User-Agent': APP_USER_AGENT },
        capBytes: TLE_CAP_BYTES,
      });
    } catch (error) {
      if (isUpstreamRefusal(error)) throw error;
      silentUntil = now() + SILENT_WAIT_MS;
      return null;
    }
    const body = response.ok ? await response.text() : '';
    // An error page can answer 200 as well, but holds no element line.
    if (!/^1 /m.test(body)) {
      await save(REFUSED, { at: now(), body: '' });
      return null;
    }
    const entry = { at: now(), body };
    await save(group, entry);
    return entry;
  }

  async function load(group, url) {
    const kept = await saved(group);
    if (kept && now() - kept.at < TLE_TTL_MS) return { ...kept, stale: false };
    const refused = await saved(REFUSED);
    const waiting =
      now() < silentUntil || (refused && now() - refused.at < REFUSED_WAIT_MS);
    const fresh = waiting ? null : await download(group, url);
    if (fresh) return { ...fresh, stale: false };
    return kept ? { ...kept, stale: true } : null;
  }

  return async function celestrakFetch(url, init = {}) {
    const group = groupOf(url);
    if (!group) return fetchImpl(url, init);
    init.signal?.throwIfAborted();
    if (!inflight.has(group))
      inflight.set(
        group,
        load(group, String(url)).finally(() => inflight.delete(group)),
      );
    const request = inflight.get(group);
    const copy = await (init.signal
      ? untilAborted(request, init.signal)
      : request);
    if (!copy) return new Response('CelesTrak unavailable', { status: 503 });
    return new Response(copy.body, {
      headers: {
        'Content-Type': 'text/plain',
        ...(copy.stale ? { 'x-tle-cache': 'STALE-ERROR' } : {}),
      },
    });
  };
}
