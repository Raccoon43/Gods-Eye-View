import { normalizeAdsbLolPointResponse } from '../../data/adsbLolFallback.js';
import {
  APP_USER_AGENT,
  asUnavailable,
  isUpstreamRefusal,
} from '../sourcePolicy.js';
import { KEYED_HTTP_REFUSED, assertKeyedHttps } from '../governors.js';

/**
 * Keyed on-device flights: OpenSky global states (anonymous first, OAuth
 * bearer when the vault holds `OPENSKY_CLIENT_ID` + `OPENSKY_CLIENT_SECRET`)
 * with the viewport-scoped adsb.fi point query as the regional fallback.
 *
 * Auth mirrors the server proxy's OAuth mode: `client_credentials` against
 * the OpenSky Keycloak realm, the bearer cached with a 60s safety margin.
 * The anonymous attempt goes first so a keyless install never pays a token
 * round-trip; a 401/403 retries once with the bearer. Snapshots whose source
 * epoch is older than `OPENSKY_SOURCE_STALE_MS`, and any upstream failure
 * with a view anchor, resolve through adsb.fi. It answers in adsb.lol's shape,
 * so the shared `normalizeAdsbLolPointResponse` gives the renderer the same
 * OpenSky-compatible rows either way.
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

/**
 * Regional fallback: adsb.fi open data, for personal use at up to one request a
 * second, with a credit (`dataCredits.js`). The server falls back to adsb.lol,
 * but that API leaves clients naming this project unanswered.
 */
const REGIONAL_RADIUS_NM = 250; // The most the feed serves.
const REGIONAL_CAP_BYTES = 8 * 1024 * 1024;

/**
 * A 200 response can still carry an old OpenSky snapshot. Past this age the
 * viewport-scoped regional source is more honest (same rule as the proxy).
 */
export const OPENSKY_SOURCE_STALE_MS = 120_000;

/** OpenSky 429 cooldown when no retry header is sent. */
export const OPENSKY_DEFAULT_RETRY_MS = 120_000;

/** Never trust a retry header past one day. */
export const OPENSKY_MAX_RETRY_MS = 24 * 60 * 60 * 1000;

const EARTH_RADIUS_KM = 6371;

/**
 * Whether the regional radius reaches the horizon from this camera height.
 * @param {number|null|undefined} altitudeM Camera height above the ellipsoid.
 * @returns {boolean} False as well when the height is unknown.
 */
export function regionalCoversView(altitudeM) {
  if (!Number.isFinite(altitudeM) || altitudeM < 0) return false;
  const horizonKm =
    EARTH_RADIUS_KM *
    Math.acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + altitudeM / 1000));
  return horizonKm / 1.852 <= REGIONAL_RADIUS_NM;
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
 * Build one regional point-query URL around the view anchor.
 * @param {number} latitude View anchor latitude.
 * @param {number} longitude View anchor longitude.
 * @returns {string} Point-query URL.
 */
export function regionalPointUrl(latitude, longitude) {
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
  return `https://opendata.adsb.fi/api/v3/lat/${roundedLat}/lon/${roundedLon}/dist/${REGIONAL_RADIUS_NM}`;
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
  // OpenSky asked us to stop until this time (429 retry header), or did not
  // answer. Polling it sooner only burns the request and delays the fallback.
  let openskyBlockedUntil = 0;
  let openskyBlockedReason = '';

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
  async function regionalFallback(lat, lon, signal, altitudeM = null) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const url = regionalPointUrl(lat, lon);
    assertKeyedHttps(url);
    const response = await fetchImpl(url, {
      signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': APP_USER_AGENT,
      },
      // Non-standard option: byte cap for this response. Honored by nativeFetch
      // (via shared capped readers) and test stubs; standard fetch ignores unknown
      // options. If a transport ignores it, the body is still capped by the
      // downstream reader, but the cap here avoids a full download.
      capBytes: REGIONAL_CAP_BYTES,
    });
    signal?.throwIfAborted();
    if (!response.ok) throw new Error(`adsb.fi HTTP ${response.status}`);
    const normalized = normalizeAdsbLolPointResponse(await response.json());
    signal?.throwIfAborted();
    // A radius that spans the visible horizon is a live view-wide feed, not
    // a regional stand-in; without a camera height, coverage is unknown.
    return {
      ...normalized,
      source: 'adsb.fi',
      coverage: `live ADS-B within ${REGIONAL_RADIUS_NM} nm of view`,
      ...(regionalCoversView(altitudeM) ? { fallback: false } : {}),
    };
  }

  return {
    /**
     * Read the current airborne snapshot (OpenSky, or the adsb.fi
     * regional fallback when OpenSky is stale or unreachable).
     * @param {{ lat?: number, lon?: number, altM?: number, signal?: AbortSignal }} options View anchor, camera height + caller signal.
     * @returns {Promise<{ time: number, states: Array[], source: string, coverage?: string, fallback?: boolean }>} OpenSky-compatible snapshot.
     */
    async getStates({ lat = null, lon = null, altM = null, signal } = {}) {
      const anchor =
        Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
      const fallbackFor = (anchorPoint) =>
        regionalFallback(anchorPoint.lat, anchorPoint.lon, signal, altM);
      signal?.throwIfAborted();
      if (now() < openskyBlockedUntil) {
        if (anchor) {
          const fallback = await fallbackFor(anchor);
          signal?.throwIfAborted();
          if (fallback) return fallback;
        }
        const error = new Error(openskyBlockedReason);
        error.retryAfterMs = openskyBlockedUntil - now();
        throw error;
      }
      // OpenSky never answered. Stay off it for a while, so the next polls ask
      // the regional feed at once instead of waiting on it again.
      const withoutOpenSky = async (error) => {
        if (isUpstreamRefusal(error)) throw asUnavailable(error);
        signal?.throwIfAborted();
        openskyBlockedUntil = now() + OPENSKY_DEFAULT_RETRY_MS;
        openskyBlockedReason = 'OpenSky unreachable';
        const fallback = anchor ? await fallbackFor(anchor) : null;
        signal?.throwIfAborted();
        if (fallback) return fallback;
        throw error;
      };
      let response;
      try {
        response = await fetchStates(null, signal);
      } catch (error) {
        return withoutOpenSky(error);
      }
      signal?.throwIfAborted();
      if (response.status === 401 || response.status === 403) {
        const credentials = await readCredentials();
        signal?.throwIfAborted();
        if (credentials) {
          try {
            const bearer = await readToken(credentials, signal);
            signal?.throwIfAborted();
            if (bearer) response = await fetchStates(bearer, signal);
          } catch (error) {
            return withoutOpenSky(error);
          }
          signal?.throwIfAborted();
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
        openskyBlockedReason = 'OpenSky rate limited';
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
