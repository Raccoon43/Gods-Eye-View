import { snapWildlifeBox } from '../../layers/wildlifeSightings/bounds.js';
import {
  projectInatGrid,
  validInatGridTile,
} from '../../layers/wildlifeSightings/inatGrid.js';
import {
  normalizeAcartiaSightings,
  normalizeInatObservations,
} from '../../layers/wildlifeSightings/records.js';
import { createPacer } from '../sourcePolicy.js';

/**
 * On-device stand-in for the dev server's `/api/inaturalist/*` and
 * `/api/acartia/sightings` routes, so the unchanged wildlife client works
 * without a backend. Any other path falls through to `fetchImpl` untouched.
 *
 * @module mobile/adapters/wildlifeDirect
 */

const API_URL = 'https://api.inaturalist.org/v1';
const OBSERVATIONS_URL = 'https://api.inaturalist.org/v2/observations';
const ACARTIA_URL = 'https://acartia.io/api/v1/sightings/current';
// Request only the fields used by the public observation projection.
const OBSERVATION_FIELDS =
  '(id:!t,uri:!t,location:!t,geojson:all,geoprivacy:!t,taxon_geoprivacy:!t,' +
  'obscured:!t,quality_grade:!t,observed_on:!t,' +
  'time_observed_at:!t,faves_count:!t,' +
  'num_identification_agreements:!t,' +
  'photos:(url:!t,attribution:!t,license_code:!t),' +
  'taxon:(name:!t,preferred_common_name:!t,iconic_taxon_name:!t,' +
  'threatened:!t))';
const ICONIC_TAXA = ['Aves', 'Mammalia', 'Insecta', 'Plantae'];
const TAXA = ['all', ...ICONIC_TAXA, 'whales'];
const WHALE_TAXON_ID = '152871';
const INAT_MAX_BYTES = 8 * 1024 * 1024;
const OBSERVATIONS_PATH = '/api/inaturalist/observations';
const GRID_PATH = '/api/inaturalist/grid';
const ACARTIA_PATH = '/api/acartia/sightings';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const VIEW_TTL_MS = 5 * 60_000;
const GLOBAL_TTL_MS = 10 * 60_000;
const GRID_TTL_MS = 15 * 60_000;
const ACARTIA_TTL_MS = 10 * 60_000;
const INAT_STALE_MS = HOUR_MS;
const ACARTIA_STALE_MS = DAY_MS;
const CACHE_MAX = 400;
const FAILURE_COOLDOWN_MS = 15_000;
const RATE_LIMIT_COOLDOWN_MS = 60_000;

/** A missing or empty parameter must not coerce to coordinate 0. */
function queryNumber(query, name) {
  const raw = query.get(name);
  return raw === null || raw === '' ? Number.NaN : Number(raw);
}

function requestParams(url, nowMs) {
  const query = url.searchParams;
  const grid = url.pathname === GRID_PATH;
  const scope = grid ? 'grid' : (query.get('scope') ?? 'view');
  if (!grid && scope !== 'view' && scope !== 'global')
    return { error: 'invalid_scope' };
  const quality =
    query.get('quality') === 'research' ||
    (grid && query.get('confirmed') === 'true')
      ? 'research'
      : 'all';
  const taxa = TAXA.includes(query.get('taxa')) ? query.get('taxa') : 'all';
  let box = null;
  let tile = null;
  if (grid) {
    tile = {
      z: queryNumber(query, 'z'),
      x: queryNumber(query, 'x'),
      y: queryNumber(query, 'y'),
    };
    if (!validInatGridTile(tile)) return { error: 'invalid_tile' };
  } else if (scope === 'view') {
    box = snapWildlifeBox({
      south: queryNumber(query, 'south'),
      west: queryNumber(query, 'west'),
      north: queryNumber(query, 'north'),
      east: queryNumber(query, 'east'),
    });
    if (!box) return { error: 'invalid_bbox' };
  }
  const windowMs = (taxa === 'whales' ? 7 * 24 : 48) * HOUR_MS;
  const windowKey = new Date(Math.floor((nowMs - windowMs) / HOUR_MS) * HOUR_MS)
    .toISOString()
    .replace('.000Z', 'Z');
  const bounds = box ? `${box.south},${box.west},${box.north},${box.east}` : '';
  const baseKey = grid
    ? `grid:v1:${tile.z}/${tile.x}/${tile.y}:${quality}:${taxa}`
    : `v1:${scope}:${bounds}:${quality}:${taxa}`;
  return {
    grid,
    scope,
    box,
    tile,
    quality,
    taxa,
    observedD1: windowKey.slice(0, 10),
    baseKey,
    key: `${baseKey}:${windowKey}`,
    ttlMs: grid ? GRID_TTL_MS : scope === 'view' ? VIEW_TTL_MS : GLOBAL_TTL_MS,
  };
}

function observationFilters(params) {
  const query = new URLSearchParams({
    verifiable: 'true',
    captive: 'false',
    d1: params.observedD1,
  });
  if (params.taxa !== 'whales') query.set('photos', 'true');
  if (params.quality === 'research') query.set('quality_grade', 'research');
  if (params.taxa === 'whales') query.set('taxon_id', WHALE_TAXON_ID);
  else if (ICONIC_TAXA.includes(params.taxa))
    query.set('iconic_taxa', params.taxa);
  return query;
}

function observationsUrl(params) {
  const query = observationFilters(params);
  const view = params.scope === 'view';
  query.set('order_by', view ? 'random' : 'observed_on');
  if (!view) query.set('order', 'desc');
  query.set('per_page', '200');
  query.set('fields', OBSERVATION_FIELDS);
  if (view) {
    query.set('swlat', String(params.box.south));
    query.set('swlng', String(params.box.west));
    query.set('nelat', String(params.box.north));
    query.set('nelng', String(params.box.east));
  }
  return `${OBSERVATIONS_URL}?${query}`;
}

function projectObservations(payload, params, nowMs) {
  const { results, total_results: totalResults } = payload ?? {};
  if (!Array.isArray(results) || !Number.isSafeInteger(totalResults))
    throw new TypeError('Invalid iNaturalist observations');
  const rows = normalizeInatObservations(results, {
    nowMs,
    windowMs: (params.taxa === 'whales' ? 7 : 2) * DAY_MS,
  });
  if (
    !rows ||
    (!rows.length &&
      (results.length || totalResults) &&
      !normalizeInatObservations(results)?.length)
  )
    throw new TypeError('Invalid iNaturalist observations');
  return {
    rows,
    totalResults,
    ...(totalResults > results.length
      ? { partial: true, rawRowCount: totalResults }
      : {}),
  };
}

function reply(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/**
 * One provider's cooldown after a refusal or failure.
 * @param {() => number} now Clock.
 * @returns {{ assertOpen: Function, trip: Function, retryAfterSeconds: Function }} Breaker.
 */
function createBreaker(now) {
  let until = 0;
  let status = 0;
  return {
    assertOpen() {
      if (now() >= until) return;
      throw Object.assign(new Error('Upstream cooling down'), {
        cooldown: true,
        status,
      });
    },
    trip(error) {
      status = error.status ?? 0;
      const seconds = Number(error.retryAfter);
      const waitMs =
        status !== 429
          ? FAILURE_COOLDOWN_MS
          : seconds > 0
            ? Math.min(Math.max(seconds, 5), 3600) * 1000
            : RATE_LIMIT_COOLDOWN_MS;
      until = now() + waitMs;
    },
    retryAfterSeconds: () => Math.max(1, Math.ceil((until - now()) / 1000)),
  };
}

/**
 * Create a fetch that answers the wildlife routes from the upstreams.
 * shortcut: no background refresh or priority queue like the server has;
 * grid tiles fill at 1 request/s. Add them if tile fill proves too slow.
 * @param {{ fetchImpl?: Function, now?: Function, pacer?: object }} options
 *   Transport, clock and iNaturalist pacer.
 * @returns {(url: string|URL, init?: object) => Promise<Response>} Fetch.
 */
export function createWildlifeFetchShim({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  pacer = createPacer(1000),
} = {}) {
  const inatBreaker = createBreaker(now);
  const acartiaBreaker = createBreaker(now);
  const inatCache = new Map();
  let acartiaEntry = null;
  let tail = Promise.resolve();
  // createPacer alone lets concurrent waiters start together.
  const turn = (signal) =>
    (tail = tail.catch(() => {}).then(() => pacer.wait({ signal })));

  async function getJson(url, signal, capBytes) {
    const response = await fetchImpl(url, {
      signal,
      redirect: 'error',
      headers: { Accept: 'application/json' },
      ...(capBytes ? { capBytes } : {}),
    });
    if (!response.ok) {
      throw Object.assign(new Error(`Upstream HTTP ${response.status}`), {
        status: response.status,
        retryAfter: response.headers?.get?.('Retry-After'),
      });
    }
    return response.json();
  }

  function failureHeaders(breaker, error) {
    return {
      'Retry-After': String(breaker.retryAfterSeconds()),
      ...(error.status ? { 'X-Upstream-Status': String(error.status) } : {}),
    };
  }

  async function answerInat(url, signal) {
    const params = requestParams(url, now());
    if (params.error) return reply({ error: params.error }, 400);
    const fresh = () => {
      const entry = inatCache.get(params.baseKey);
      return entry?.key === params.key &&
        now() - entry.storedAt < params.ttlMs
        ? entry.value
        : null;
    };
    const cached = fresh();
    if (cached) return reply(cached);
    try {
      inatBreaker.assertOpen();
      await turn(signal);
      // A queued twin may have filled the cache or tripped the breaker.
      const filled = fresh();
      if (filled) return reply(filled);
      inatBreaker.assertOpen();
      const fetchedAt = now();
      const value = params.grid
        ? {
            fetchedAt,
            ...projectInatGrid(
              await getJson(
                `${API_URL}/grid/${params.tile.z}/${params.tile.x}/${params.tile.y}.grid.json?${observationFilters(params)}`,
                signal,
                INAT_MAX_BYTES,
              ),
              params.tile,
            ),
          }
        : {
            fetchedAt,
            scope: params.scope,
            box: params.box,
            ...projectObservations(
              await getJson(observationsUrl(params), signal, INAT_MAX_BYTES),
              params,
              fetchedAt,
            ),
          };
      inatCache.delete(params.baseKey);
      inatCache.set(params.baseKey, {
        key: params.key,
        storedAt: now(),
        value,
      });
      while (inatCache.size > CACHE_MAX)
        inatCache.delete(inatCache.keys().next().value);
      return reply(value);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!error.cooldown) inatBreaker.trip(error);
      const headers = failureHeaders(inatBreaker, error);
      const stale = inatCache.get(params.baseKey);
      if (stale && now() - stale.storedAt < INAT_STALE_MS) {
        return reply({ ...stale.value, stale: true }, 200, {
          ...headers,
          'X-Data-Stale': 'true',
        });
      }
      return error.status === 429
        ? reply({ error: 'inaturalist_rate_limited' }, 429, headers)
        : reply({ error: 'inaturalist_unavailable' }, 502, headers);
    }
  }

  async function answerAcartia(signal) {
    if (acartiaEntry && now() - acartiaEntry.storedAt < ACARTIA_TTL_MS)
      return reply(acartiaEntry.value);
    try {
      acartiaBreaker.assertOpen();
      const payload = await getJson(ACARTIA_URL, signal);
      const fetchedAt = now();
      const rows = normalizeAcartiaSightings(payload, fetchedAt);
      if (!rows) throw new TypeError('Invalid Acartia sightings');
      acartiaEntry = { storedAt: fetchedAt, value: { fetchedAt, rows } };
      return reply(acartiaEntry.value);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!error.cooldown) acartiaBreaker.trip(error);
      const headers = failureHeaders(acartiaBreaker, error);
      if (acartiaEntry && now() - acartiaEntry.storedAt < ACARTIA_STALE_MS) {
        return reply({ ...acartiaEntry.value, stale: true }, 200, {
          ...headers,
          'X-Data-Stale': 'true',
        });
      }
      return reply(
        { error: 'acartia_unavailable' },
        error.status === 429 ? 429 : 502,
        headers,
      );
    }
  }

  return async function wildlifeFetch(url, init = {}) {
    let parsed;
    try {
      parsed = new URL(String(url), 'https://local.invalid');
    } catch {
      return fetchImpl(url, init);
    }
    if (parsed.pathname === OBSERVATIONS_PATH || parsed.pathname === GRID_PATH)
      return answerInat(parsed, init.signal);
    if (parsed.pathname === ACARTIA_PATH) return answerAcartia(init.signal);
    return fetchImpl(url, init);
  };
}
