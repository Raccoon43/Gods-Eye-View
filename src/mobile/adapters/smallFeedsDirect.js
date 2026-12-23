import {
  launchLibraryRecentUrl,
  celestrakTleUrl,
} from '../../data/spaceProviderRequests.js';
import { normalizeDroneAirspaceSnapshot } from '../../layers/droneAirspace/records.js';
import {
  GNSS_CLASSIFIER,
  GNSS_WINDOW_MS,
  normalizeGnssAircraft,
} from '../../layers/gnss/records.js';
import { untilAborted } from '../sourcePolicy.js';

/**
 * On-device stand-in for the dev server's small keyless feed routes, so the
 * unchanged layer clients (`/api/launches`, `/api/celestrak/active`,
 * `/api/drone-airspace`, `/api/gnss-integrity`) work without a backend.
 * Each answer mirrors the server provider's payload shape; any other path
 * falls through to `fetchImpl` untouched. Results are cached in memory to
 * stay inside the anonymous rate limits the server cache normally absorbs.
 *
 * @module mobile/adapters/smallFeedsDirect
 */

const FAA_SUA_URL =
  'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/' +
  'Special_Use_Airspace/FeatureServer/0/query?' +
  new URLSearchParams({
    where: "TYPE_CODE IN ('P','R')",
    outFields: [
      'NAME',
      'TYPE_CODE',
      'UPPER_VAL',
      'UPPER_UOM',
      'UPPER_CODE',
      'LOWER_VAL',
      'LOWER_UOM',
      'LOWER_CODE',
      'TIMESOFUSE',
      'CONT_AGENT',
      'CITY',
      'STATE',
      'OBJECTID',
    ].join(','),
    maxAllowableOffset: '0.001',
    outSR: '4326',
    f: 'geojson',
  }).toString();
const FAA_MAX_PAGES = 5;

const TTL = {
  launches: 15 * 60_000,
  drone: 3_600_000,
  gnss: 60_000,
};

const exceededTransferLimit = (payload) =>
  payload?.exceededTransferLimit === true ||
  payload?.properties?.exceededTransferLimit === true;

export function createSmallFeedsFetchShim({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
} = {}) {
  const cache = new Map();

  async function upstream(url, read) {
    const response = await fetchImpl(String(url), { redirect: 'error' });
    if (!response.ok) {
      const error = new Error(`upstream HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return read === 'text' ? response.text() : response.json();
  }

  // One in-flight request per key; a failure drops the entry so the next
  // poll retries instead of replaying the error until the TTL runs out.
  function cached(key, ttl, load) {
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttl) return hit.value;
    const value = load();
    cache.set(key, { at: now(), value });
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  }

  async function droneAirspace() {
    const features = [];
    for (let page = 0; page < FAA_MAX_PAGES; page++) {
      const url =
        page === 0
          ? FAA_SUA_URL
          : `${FAA_SUA_URL}&resultOffset=${features.length}`;
      const payload = await upstream(url);
      if (!Array.isArray(payload?.features))
        throw new Error('invalid_snapshot');
      features.push(...payload.features);
      if (!exceededTransferLimit(payload)) {
        const rows = normalizeDroneAirspaceSnapshot({ features });
        if (!rows?.length) throw new Error('invalid_snapshot');
        return { fetchedAt: now(), rows };
      }
      if (!payload.features.length) break;
    }
    throw new Error('incomplete_snapshot');
  }

  async function gnss(lat, lon) {
    const payload = await upstream(
      `https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/250`,
    );
    const rows = normalizeGnssAircraft(payload);
    if (!rows) throw new Error('invalid_snapshot');
    const sourceNow = payload.now;
    if (!Number.isFinite(sourceNow) || sourceNow <= 0)
      throw new Error('undated_snapshot');
    const fetchedAt = Math.min(
      now(),
      sourceNow > 10_000_000_000 ? sourceNow : sourceNow * 1000,
    );
    if (now() - fetchedAt > GNSS_WINDOW_MS) throw new Error('expired_snapshot');
    return {
      fetchedAt,
      anchor: { lat, lon },
      radiusNm: 250,
      classifier: GNSS_CLASSIFIER.id,
      rows,
    };
  }

  const reply = (body, type = 'application/json') =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': type },
    });

  return async function smallFeedsFetch(url, init = {}) {
    let parsed = null;
    try {
      parsed = new URL(String(url), 'http://localhost');
    } catch {
      return fetchImpl(url, init);
    }
    let answer = null;
    if (parsed.pathname === '/api/launches') {
      answer = cached('launches', TTL.launches, () =>
        upstream(launchLibraryRecentUrl(new Date(now()))),
      ).then((body) => reply(body));
    } else if (parsed.pathname === '/api/celestrak/active') {
      // `createCelestrakFetch` underneath keeps the saved copy.
      answer = upstream(celestrakTleUrl('active'), 'text').then((body) =>
        reply(body, 'text/plain'),
      );
    } else if (parsed.pathname === '/api/drone-airspace') {
      answer = cached('drone', TTL.drone, droneAirspace).then((body) =>
        reply(body),
      );
    } else if (parsed.pathname === '/api/gnss-integrity') {
      const lat = Math.round(Number(parsed.searchParams.get('lat')));
      const lon = Math.round(Number(parsed.searchParams.get('lon')));
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        Math.abs(lat) > 90 ||
        Math.abs(lon) > 180
      )
        return new Response('{"error":"bad_anchor"}', { status: 400 });
      // Like the server route, date the snapshot on this clock so the layer
      // can age its rows; an undated snapshot is refused by the client.
      answer = cached(`gnss:${lat},${lon}`, TTL.gnss, () =>
        gnss(lat, lon),
      ).then((body) =>
        reply({ ...body, ageMs: Math.max(0, now() - body.fetchedAt) }),
      );
    } else {
      return fetchImpl(url, init);
    }
    init?.signal?.throwIfAborted();
    try {
      return await (init?.signal ? untilAborted(answer, init.signal) : answer);
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      return new Response(
        JSON.stringify({ error: String(error?.message || error) }),
        {
          status: error?.status === 429 ? 429 : 502,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }
  };
}
