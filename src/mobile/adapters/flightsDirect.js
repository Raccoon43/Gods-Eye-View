import { normalizeAdsbLolPointResponse } from '../../data/adsbLolFallback.js';
import { asUnavailable, isUpstreamRefusal } from '../sourcePolicy.js';
import { KEYED_HTTP_REFUSED, assertKeyedHttps } from '../governors.js';

/**
 * Keyed on-device flights: OpenSky global states (anonymous first, OAuth
 * bearer when the vault holds `OPENSKY_CLIENT_ID` + `OPENSKY_CLIENT_SECRET`)
 * with the viewport-scoped adsb.lol point query as the regional fallback.
 *
 * Auth mirrors the server proxy's OAuth mode: `client_credentials` against
 * the OpenSky Keycloak realm, the bearer cached with a 60s safety margin.
 * The anonymous attempt goes first so a keyless install never pays a token
 * round-trip; a 401/403 retries once with the bearer. Snapshots whose source
 * epoch is older than `OPENSKY_SOURCE_STALE_MS`, and any upstream failure
 * with a view anchor, resolve through adsb.lol (normalized with the shared
 * `normalizeAdsbLolPointResponse`, so the renderer sees the same
 * OpenSky-compatible shape either way).
 *
 * Late responses are discarded: the caller signal is checked after every
 * await, because CapacitorHttp cannot cancel in flight. Keyed URLs must be
 * HTTPS (`assertKeyedHttps`), refused before any transport call.
 *
 * @module mobile/adapters/flightsDirect
 */

/** OpenSky global snapshot (same URL the server proxy fetches). */
export const OPENSKY_STATES_URL =
  'https://opensky-network.org/api/states/all?extended=1';

/** OpenSky OAuth2 `client_credentials` token endpoint. */
export const OPENSKY_TOKEN_URL =
  'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';

/** adsb.lol regional point-query radius, matching the server fallback. */
export const ADSB_LOL_POINT_RADIUS_NM = 250;

/** adsb.lol point-query response ceiling. */
export const ADSB_LOL_POINT_CAP_BYTES = 8 * 1024 * 1024;

/**
 * A 200 response can still carry an old OpenSky snapshot. Past this age the
 * viewport-scoped adsb.lol source is more honest (same rule as the proxy).
 */
export const OPENSKY_SOURCE_STALE_MS = 120_000;

/** adsb.lol radius tiers (nm); a few fixed sizes keep upstream caches warm. */
export const ADSB_LOL_RADIUS_TIERS_NM = [250, 500, 1000, 2500, 5000];

/** OpenSky 429 cooldown when no retry header is sent. */
export const OPENSKY_DEFAULT_RETRY_MS = 120_000;

/** Never trust a retry header past one day. */
export const OPENSKY_MAX_RETRY_MS = 24 * 60 * 60 * 1000;

const EARTH_RADIUS_KM = 6371;

/**
 * Pick the adsb.lol radius that covers what the camera can see: the
 * smallest tier at least as wide as the horizon arc at this height.
 * @param {number|null|undefined} altitudeM Camera height above the ellipsoid.
 * @returns {{ radiusNm: number, coversView: boolean }} Radius, and whether it spans the visible horizon.
 */
export function adsbLolRadiusForAltitude(altitudeM) {
  if (!Number.isFinite(altitudeM) || altitudeM < 0) {
    return { radiusNm: ADSB_LOL_POINT_RADIUS_NM, coversView: false };
  }
  const heightKm = altitudeM / 1000;
  const horizonNm =
    (EARTH_RADIUS_KM *
      Math.acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + heightKm))) /
    1.852;
  const tier = ADSB_LOL_RADIUS_TIERS_NM.find((nm) => nm >= horizonNm);
  return tier
    ? { radiusNm: tier, coversView: true }
    : {
        radiusNm: ADSB_LOL_RADIUS_TIERS_NM[ADSB_LOL_RADIUS_TIERS_NM.length - 1],
        coversView: false,
      };
}

/**
 * Read OpenSky's retry delay from a 429 response.
 * @param {Response} response Transport response.
 * @returns {number} Delay in milliseconds, bounded to one day.
 */
export function openskyRetryAfterMs(response) {
  const headers = response?.headers;
  const raw =
    headers?.get?.('x-rate-limit-retry-after-seconds') ??
    headers?.get?.('retry-after');
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0)
    return OPENSKY_DEFAULT_RETRY_MS;
  return Math.min(seconds * 1000, OPENSKY_MAX_RETRY_MS);
}

/**
 * Build one adsb.lol viewport point-query URL.
 * @param {number} latitude View anchor latitude.
 * @param {number} longitude View anchor longitude.
 * @param {number} radiusNm Radius in nautical miles.
 * @returns {string} Point-query URL.
 */
export function adsbLolPointUrl(
  latitude,
  longitude,
  radiusNm = ADSB_LOL_POINT_RADIUS_NM,
) {
  if (
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    throw new TypeError('Valid latitude/longitude are required');
  }
  const roundedLat = Math.round(latitude * 4) / 4;
  const roundedLon = Math.round(longitude * 4) / 4;
  return `https://api.adsb.lol/v2/lat/${roundedLat}/lon/${roundedLon}/dist/${radiusNm}`;
}

/**
 * Create the on-device flights source.
 * @param {{ fetchImpl?: Function, getClientId?: Function, getClientSecret?: Function, governor?: { reportRemaining?: Function, reportRateLimited?: Function }|null, statesUrl?: string, tokenUrl?: string, now?: Function }} options Caller-owned transport, vault readers, credit governor, URL overrides, and clock.
 * @returns {{ getStates: Function, pollDelayMs: Function }} OpenSky-compatible snapshot reader plus the governor's poll delay.
 */
export function createFlightsDirectSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  getClientId = null,
  getClientSecret = null,
  governor = null,
  statesUrl = OPENSKY_STATES_URL,
  tokenUrl = OPENSKY_TOKEN_URL,
  now = () => Date.now(),
} = {}) {
  let token = null;
  let tokenExpiry = 0;
  // OpenSky asked us to stop until this time (429 retry header). Polling it
  // sooner only burns the request and delays the fallback.
  let openskyBlockedUntil = 0;

  /**
   * Read the vault OAuth pair. Null unless both halves are present.
   * @returns {Promise<{ id: string, secret: string }|null>} Credentials, or null when keyless.
   */
  async function readCredentials() {
    const [id, secret] = await Promise.all([
      typeof getClientId === 'function' ? getClientId() : null,
      typeof getClientSecret === 'function' ? getClientSecret() : null,
    ]);
    if (
      typeof id !== 'string' ||
      !id ||
      typeof secret !== 'string' ||
      !secret
    ) {
      return null;
    }
    return { id, secret };
  }

  /**
   * Mint (or reuse) the OAuth bearer. Concurrent callers share nothing —
   * the layer polls serially — but the cached token avoids a token
   * round-trip per poll.
   * @param {{ id: string, secret: string }} credentials Vault OAuth pair.
   * @param {AbortSignal} [signal] Caller signal.
   * @returns {Promise<string|null>} Bearer token, or null when minting fails.
   */
  async function readToken(credentials, signal) {
    if (token && now() < tokenExpiry - 60_000) return token;
    assertKeyedHttps(tokenUrl);
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: credentials.id,
      client_secret: credentials.secret,
    }).toString();
    const response = await fetchImpl(tokenUrl, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    signal?.throwIfAborted();
    const data = await response.json().catch(() => null);
    signal?.throwIfAborted();
    const accessToken = data?.access_token;
    const expiresIn = Number(data?.expires_in);
    if (!response.ok || typeof accessToken !== 'string' || !accessToken) {
      token = null;
      tokenExpiry = 0;
      return null;
    }
    token = accessToken;
    tokenExpiry =
      now() + (Number.isFinite(expiresIn) ? expiresIn : 1800) * 1000;
    return token;
  }

  /**
   * Fetch the global snapshot with optional bearer auth.
   * @param {string|null} bearer OAuth bearer, or null for anonymous.
   * @param {AbortSignal} [signal] Caller signal.
   * @returns {Promise<Response>} Transport response.
   */
  async function fetchStates(bearer, signal) {
    assertKeyedHttps(statesUrl);
    const headers = { Accept: 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    return fetchImpl(statesUrl, { signal, headers });
  }

  /**
   * Report the credit balance to the governor when the header is present.
   * @param {Response} response Transport response.
   * @returns {Promise<void>}
   */
  async function reportCredits(response) {
    try {
      const remaining = Number(
        response?.headers?.get?.('x-rate-limit-remaining'),
      );
      if (Number.isFinite(remaining))
        await governor?.reportRemaining?.(remaining);
    } catch {
      // Metering must never break the feed it meters.
    }
  }

  /**
   * Resolve the viewport fallback (null without an anchor).
   * @param {number|null} lat View anchor latitude.
   * @param {number|null} lon View anchor longitude.
   * @param {AbortSignal} [signal] Caller signal.
   * @returns {Promise<object|null>} OpenSky-compatible regional snapshot, or null.
   */
  async function adsbLolFallback(lat, lon, signal, altitudeM = null) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const { radiusNm, coversView } = adsbLolRadiusForAltitude(altitudeM);
    const url = adsbLolPointUrl(lat, lon, radiusNm);
    assertKeyedHttps(url);
    const response = await fetchImpl(url, {
      signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'gods-eye-view-adsblol-regional-fallback/1.0',
      },
      // Non-standard option: byte cap for this response. Honored by nativeFetch
      // (via shared capped readers) and test stubs; standard fetch ignores unknown
      // options. If a transport ignores it, the body is still capped by the
      // downstream reader, but the cap here avoids a full download.
      capBytes: ADSB_LOL_POINT_CAP_BYTES,
    });
    signal?.throwIfAborted();
    if (!response.ok) throw new Error(`adsb.lol HTTP ${response.status}`);
    const normalized = normalizeAdsbLolPointResponse(await response.json());
    signal?.throwIfAborted();
    // A radius that spans the visible horizon is a live view-wide feed, not
    // a regional stand-in; without a camera height, coverage is unknown.
    return {
      ...normalized,
      source: 'adsb.lol',
      coverage: `live ADS-B within ${radiusNm} nm of view`,
      ...(coversView ? { fallback: false } : {}),
    };
  }

  return {
    /**
     * Read the current airborne snapshot (OpenSky, or the adsb.lol
     * regional fallback when OpenSky is stale or unreachable).
     * @param {{ lat?: number, lon?: number, altM?: number, signal?: AbortSignal }} options View anchor, camera height + caller signal.
     * @returns {Promise<{ time: number, states: Array[], source: string, coverage?: string, fallback?: boolean }>} OpenSky-compatible snapshot.
     */
    async getStates({ lat = null, lon = null, altM = null, signal } = {}) {
      const anchor =
        Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
      const fallbackFor = (anchorPoint) =>
        adsbLolFallback(anchorPoint.lat, anchorPoint.lon, signal, altM);
      signal?.throwIfAborted();
      if (now() < openskyBlockedUntil) {
        if (anchor) {
          const fallback = await fallbackFor(anchor);
          signal?.throwIfAborted();
          if (fallback) return fallback;
        }
        const error = new Error('OpenSky rate limited');
        error.retryAfterMs = openskyBlockedUntil - now();
        throw error;
      }
      let response;
      try {
        response = await fetchStates(null, signal);
      } catch (error) {
        if (isUpstreamRefusal(error)) throw asUnavailable(error);
        throw error;
      }
      signal?.throwIfAborted();
      if (response.status === 401 || response.status === 403) {
        const credentials = await readCredentials();
        signal?.throwIfAborted();
        if (credentials) {
          const bearer = await readToken(credentials, signal);
          signal?.throwIfAborted();
          if (bearer) {
            try {
              response = await fetchStates(bearer, signal);
            } catch (error) {
              if (isUpstreamRefusal(error)) throw asUnavailable(error);
              throw error;
            }
            signal?.throwIfAborted();
          }
        } else if (anchor) {
          // Anonymous is rejected and no creds exist: the regional fallback
          // is more honest than an auth error (mirrors the proxy).
          const fallback = await fallbackFor(anchor);
          signal?.throwIfAborted();
          if (fallback) return fallback;
        }
      }
      if (response.status === 429) {
        const retryMs = openskyRetryAfterMs(response);
        openskyBlockedUntil = now() + retryMs;
        try {
          await governor?.reportRateLimited?.(retryMs);
        } catch {
          // Metering must never break the feed it meters.
        }
        if (anchor) {
          const fallback = await fallbackFor(anchor);
          signal?.throwIfAborted();
          if (fallback) return fallback;
        }
        const error = new Error('OpenSky rate limited');
        error.retryAfterMs = retryMs;
        throw error;
      }
      if (!response.ok) {
        if (anchor) {
          const fallback = await fallbackFor(anchor);
          signal?.throwIfAborted();
          if (fallback) return fallback;
        }
        throw new Error(`OpenSky HTTP ${response.status}`);
      }
      await reportCredits(response);
      const payload = await response.json();
      signal?.throwIfAborted();
      if (
        !payload ||
        typeof payload !== 'object' ||
        !Array.isArray(payload.states)
      ) {
        throw new Error('Invalid OpenSky payload');
      }
      const sourceEpochMs =
        Number.isFinite(Number(payload.time)) && Number(payload.time) > 0
          ? Number(payload.time) * 1000
          : null;
      if (
        anchor &&
        Number.isFinite(sourceEpochMs) &&
        now() - sourceEpochMs > OPENSKY_SOURCE_STALE_MS
      ) {
        const fallback = await fallbackFor(anchor);
        signal?.throwIfAborted();
        if (fallback) return fallback;
      }
      return { time: payload.time, states: payload.states, source: 'opensky' };
    },
    /**
     * Milliseconds until the next poll is due per the credit governor
     * (30s healthy default without one).
     * @returns {Promise<number>} Non-negative delay.
     */
    async pollDelayMs() {
      if (governor && typeof governor.pollDelayMs === 'function') {
        return governor.pollDelayMs();
      }
      return 30_000;
    },
  };
}

export { KEYED_HTTP_REFUSED };
