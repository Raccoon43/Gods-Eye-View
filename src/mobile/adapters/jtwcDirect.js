const RSS_URL = 'https://www.metoc.navy.mil/jtwc/rss/jtwc.rss';
const CAP_BYTES = 128 * 1024;
const DAY_MS = 86_400_000;

// CP storms are skipped: NHC already publishes those, with a forecast cone.
const WARNING_LINK =
  /https:\/\/www\.metoc\.navy\.mil\/jtwc\/products\/((?:wp|io|sh)\d{4})web\.txt/g;

const SHORT_CLASSIFICATION = Object.freeze({
  'TROPICAL STORM': 'TS',
  'TROPICAL DEPRESSION': 'TD',
});

const titleCase = (text) =>
  text.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

/**
 * JTWC stamps times as day-hour-minute only, so month and year come from the
 * clock, stepping back a month when the day has not happened yet.
 */
function dayTimeIso(stamp, nowMs) {
  const now = new Date(nowMs);
  const at = (month) =>
    Date.UTC(
      now.getUTCFullYear(),
      month,
      Number(stamp.slice(0, 2)),
      Number(stamp.slice(2, 4)),
      Number(stamp.slice(4, 6)),
    );
  const thisMonth = at(now.getUTCMonth());
  const ms = thisMonth > nowMs + DAY_MS ? at(now.getUTCMonth() - 1) : thisMonth;
  return new Date(ms).toISOString();
}

/**
 * Warning ids listed in the JTWC RSS, in feed order and without repeats.
 * @param {string} rss Feed body.
 * @returns {string[]} Ids such as `wp3126`.
 */
export function jtwcWarningIds(rss) {
  return [...new Set([...rss.matchAll(WARNING_LINK)].map((match) => match[1]))];
}

/**
 * Parse one JTWC text warning into the cyclone layer's storm shape.
 * @param {string} text Warning bulletin.
 * @param {string} warningId Id from the feed, such as `wp3126`.
 * @param {number} nowMs Clock used to complete the bulletin's times.
 * @returns {object|null} Storm, or null when a required field is missing.
 */
export function parseJtwcWarning(text, warningId, nowMs) {
  const subject = text.match(
    /SUBJ\/([A-Z ]+?)\s+(\d{2}[A-Z])(?:\s+\(([^)]+)\))?\s+WARNING NR (\d+)/,
  );
  const issued = text.match(/^\s*[A-Z]{4}\d{2} [A-Z]{4} (\d{6})/m);
  const fix = text.match(/(\d{6})Z --- NEAR ([\d.]+)([NS]) ([\d.]+)([EW])/);
  const wind = text.match(/MAX SUSTAINED WINDS - (\d+) KT/);
  if (!subject || !issued || !fix || !wind) return null;
  const movement = text.match(
    /MOVEMENT PAST SIX HOURS - (\d+) DEGREES AT (\d+) KTS/,
  );
  const [, type, designator, name, advisory] = subject;
  const [, stamp, lat, northSouth, lon, eastWest] = fix;
  const basin = warningId.slice(0, 2);
  return {
    id: `${warningId.slice(0, 4)}20${warningId.slice(4)}`,
    name: name ? titleCase(name).slice(0, 80) : designator,
    classification: SHORT_CLASSIFICATION[type] ?? titleCase(type).slice(0, 16),
    basin: basin.toUpperCase(),
    position: {
      longitude: Number(lon) * (eastWest === 'E' ? 1 : -1),
      latitude: Number(lat) * (northSouth === 'N' ? 1 : -1),
    },
    positionAt: dayTimeIso(stamp, nowMs),
    advisoryNumber: String(Number(advisory)),
    issuedAt: dayTimeIso(issued[1], nowMs),
    windKt: Number(wind[1]),
    pressureHpa: null,
    movement: {
      directionDegrees: movement ? Number(movement[1]) : null,
      speedKt: movement ? Number(movement[2]) : null,
    },
    advisoryUrl: null,
    outlookUrl: null,
    // shortcut: position and intensity only, parse the bulletin's forecast
    // block into a track when a JTWC forecast line is wanted on the globe.
    geometryStatus: 'unavailable',
    geometryAdvisoryNumber: null,
    forecastPoints: [],
    track: null,
    cone: null,
  };
}

/**
 * Current West Pacific, Indian Ocean and Southern Hemisphere storms. A warning
 * that fails or does not parse is left out so the others still show.
 * @param {{fetchImpl: Function, signal?: AbortSignal, nowMs: number}} options
 * @returns {Promise<object[]>} Storms in the cyclone layer's shape.
 */
export async function fetchJtwcStorms({ fetchImpl, signal, nowMs }) {
  const read = async (url) => {
    const response = await fetchImpl(url, {
      signal,
      redirect: 'error',
      capBytes: CAP_BYTES,
    });
    if (!response.ok) throw new Error('jtwc_upstream_unavailable');
    return response.text();
  };
  const ids = jtwcWarningIds(await read(RSS_URL));
  const warnings = await Promise.allSettled(
    ids.map(async (id) =>
      parseJtwcWarning(
        await read(`https://www.metoc.navy.mil/jtwc/products/${id}web.txt`),
        id,
        nowMs,
      ),
    ),
  );
  return warnings.flatMap((warning) =>
    warning.status === 'fulfilled' && warning.value ? [warning.value] : [],
  );
}
