import { APP_USER_AGENT } from '../sourcePolicy.js';

/**
 * Keyless extras for the one aircraft the user selected: what it reports about
 * itself beyond the live feed (adsb.fi) and a freely licensed photo of that
 * airframe (Wikimedia Commons). Only named fields leave this module, so an
 * owner's name in an upstream row never reaches the app.
 *
 * @module mobile/adapters/aircraftDetailDirect
 */

/** One aircraft by its 24-bit address (registry family `flights`). */
export const ADSBFI_HEX_ROOT = 'https://opendata.adsb.fi/api/v2/hex/';

/** MediaWiki API of Wikimedia Commons (registry family `aircraftPhotos`). */
export const COMMONS_API_URL = 'https://commons.wikimedia.org/w/api.php';

const METRES_PER_FOOT = 0.3048;
const MPS_PER_KNOT = 1852 / 3600;

const scaled = (value, factor = 1) =>
  typeof value === 'number' && Number.isFinite(value) ? value * factor : null;

const text = (value) => (typeof value === 'string' && value.trim()) || null;

/**
 * Normalize an adsb.fi answer to SI units.
 * @param {*} json Parsed upstream body.
 * @param {string} hex Lowercase address the answer must belong to.
 * @returns {object|null} Extras, or null when the aircraft is not heard.
 */
export function parseAircraftExtras(json, hex) {
  const rows = json?.ac ?? json?.aircraft;
  const row = Array.isArray(rows)
    ? rows.find((entry) => String(entry?.hex).toLowerCase() === hex)
    : null;
  if (!row) return null;
  return {
    typeCode: text(row.t),
    typeName: text(row.desc),
    registration: text(row.r),
    geoAltitudeM: scaled(row.alt_geom, METRES_PER_FOOT),
    selectedAltitudeM: scaled(row.nav_altitude_mcp, METRES_PER_FOOT),
    trueAirspeedMps: scaled(row.tas, MPS_PER_KNOT),
    indicatedAirspeedMps: scaled(row.ias, MPS_PER_KNOT),
    mach: scaled(row.mach),
    windFromDeg: scaled(row.wd),
    windMps: scaled(row.ws, MPS_PER_KNOT),
    outsideTemperatureC: scaled(row.oat),
  };
}

/** Commons returns the author as HTML; the card shows it as plain text. */
function plainText(html) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#(\d{1,6})|([a-z]+));/gi, (entity, code, name) =>
      code
        ? String.fromCodePoint(Number(code))
        : (named[name.toLowerCase()] ?? entity),
    )
    .replace(/\s+/g, ' ')
    .trim();
}

/** Previews come from `thumb`, files smaller than the preview from `upload`. */
const PHOTO_HOSTS = ['thumb.wikimedia.org', 'upload.wikimedia.org'];

const onHost = (value, hosts) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && hosts.includes(url.hostname)
      ? url.href
      : null;
  } catch {
    return null;
  }
};

/** Boeing and Airbus models a text names: "767", "A321". */
const models = (value) =>
  [
    ...String(value ?? '')
      .toUpperCase()
      .matchAll(/(?<![A-Z0-9])(?:B?(7\d7)|A-?(3\d\d))(?!\d)/g),
  ].map(([, boeing, airbus]) => boeing ?? `A${airbus}`);

/**
 * Pick the landscape photo that most likely shows this aircraft as it is now.
 * Registrations are reused, so a category can hold an older aircraft of
 * another model: a title that contradicts the live type is dropped, and if no
 * other title confirms the type, all of the category is. Then come titles with
 * the registration (others can show a street with the aircraft above it) and
 * the most recent picture.
 * @param {*} json Parsed Commons answer.
 * @param {string} tail Registration the photo is for.
 * @param {string} [type] Live aircraft type, e.g. `Boeing 767-300F`.
 * @returns {{src: string, link: string, author: string, licence: string, year: string|null}|null}
 */
export function parseAircraftPhoto(json, tail, type) {
  const live = models(type);
  // A bare type code ("B738") names no model to compare with.
  const comparable = /\s/.test(type ?? '');
  const photos = [];
  let contradicted = false;
  for (const page of Array.isArray(json?.query?.pages)
    ? json.query.pages
    : []) {
    const info = page?.imageinfo?.[0];
    const named = comparable ? models(page?.title) : [];
    const confirmed = named.some((model) => live.includes(model));
    if (named.length && !confirmed) {
      contradicted = true;
      continue;
    }
    if (info?.mime !== 'image/jpeg' || !(info.width > info.height)) continue;
    const photo = {
      src: onHost(info.thumburl, PHOTO_HOSTS),
      link: onHost(info.descriptionurl, ['commons.wikimedia.org']),
      author: plainText(info.extmetadata?.Artist?.value),
      licence: plainText(info.extmetadata?.LicenseShortName?.value),
    };
    if (!Object.values(photo).every(Boolean)) continue;
    const taken = String(info.extmetadata.DateTimeOriginal?.value);
    const year = /\b(?:19|20)\d\d\b/.exec(taken)?.[0] ?? null;
    photos.push({
      photo: { ...photo, year },
      confirmed,
      rank: [
        confirmed,
        String(page.title).includes(tail),
        Number(year),
        page.pageid,
      ],
    });
  }
  photos.sort((a, b) => {
    const i = a.rank.findIndex((value, at) => value !== b.rank[at]);
    return i < 0 ? 0 : b.rank[i] - a.rank[i];
  });
  const [best] = photos;
  return best && (best.confirmed || !contradicted) ? best.photo : null;
}

/**
 * Create the on-device source for the selected aircraft's extras.
 * @param {{ fetchImpl?: Function }} options Caller-owned transport.
 * @returns {{ getAircraftExtras: Function, getAircraftPhoto: Function }}
 */
export function createAircraftDetailDirectSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  async function read(url, signal) {
    signal?.throwIfAborted();
    const response = await fetchImpl(url, {
      signal,
      headers: { Accept: 'application/json', 'User-Agent': APP_USER_AGENT },
    });
    signal?.throwIfAborted();
    if (!response.ok)
      throw new Error(`${new URL(url).hostname} HTTP ${response.status}`);
    const payload = await response.json();
    signal?.throwIfAborted();
    return payload;
  }

  return {
    /**
     * Read what the aircraft reports right now.
     * @param {string} icao24 24-bit address in hex.
     * @param {{ signal?: AbortSignal }} [options] Caller signal.
     * @returns {Promise<object|null>} Extras, or null when it is not heard.
     */
    async getAircraftExtras(icao24, { signal } = {}) {
      const hex = String(icao24 ?? '').toLowerCase();
      if (!/^[0-9a-f]{6}$/.test(hex)) return null;
      return parseAircraftExtras(
        await read(`${ADSBFI_HEX_ROOT}${hex}`, signal),
        hex,
      );
    },
    /**
     * Find a photo in the airframe's own Commons category, which is named
     * after its registration. A text search is no substitute: it answered "too
     * busy" for most aircraft and matched pictures of other things.
     * @param {string} registration Tail number, e.g. `9V-NCC`.
     * @param {{ type?: string, signal?: AbortSignal }} [options] Live aircraft
     *   type, to tell a reused registration, and caller signal.
     * @returns {Promise<object|null>} Photo, or null when there is none.
     */
    async getAircraftPhoto(registration, { type, signal } = {}) {
      const tail = String(registration ?? '')
        .trim()
        .toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9-]{1,11}$/.test(tail)) return null;
      const query = new URLSearchParams({
        action: 'query',
        format: 'json',
        formatversion: '2',
        generator: 'categorymembers',
        gcmtitle: `Category:${tail} (aircraft)`,
        gcmtype: 'file',
        gcmsort: 'timestamp',
        gcmdir: 'desc',
        gcmlimit: '20',
        prop: 'imageinfo',
        iiprop: 'url|size|mime|extmetadata',
        iiurlwidth: '960',
        iiextmetadatafilter: 'Artist|LicenseShortName|DateTimeOriginal',
      });
      const payload = await read(`${COMMONS_API_URL}?${query}`, signal);
      // MediaWiki reports trouble inside a 200 answer. That is no proof that
      // the aircraft has no photo.
      if (payload?.error) throw new Error(`Commons ${payload.error.code}`);
      return parseAircraftPhoto(payload, tail, type);
    },
  };
}
