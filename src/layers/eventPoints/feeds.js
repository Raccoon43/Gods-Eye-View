import { COUNTRY_CENTROIDS } from './countryCentroids.js';

/**
 * Keyless public event feeds, normalized to one row shape:
 * { id, lat, lon, title, kind, severity 0-3, time ms, url, detail }.
 * lat/lon may be null (a row the intel feed lists but the globe cannot place).
 * Every source is CORS-open and needs no account.
 * @module layers/eventPoints/feeds
 */

export const GDACS_URL =
  'https://www.gdacs.org/gdacsapi/api/events/geteventlist/EVENTS4APP';
export const EONET_URL =
  'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=30';
export const SWPC_AURORA_URL =
  'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';
export const SWPC_KP_URL =
  'https://services.swpc.noaa.gov/json/planetary_k_index_1m.json';
export const SWPC_ALERTS_URL =
  'https://services.swpc.noaa.gov/products/alerts.json';
export const IODA_ALERTS_URL =
  'https://api.ioda.inetintel.cc.gatech.edu/v2/outages/alerts';
export const FAA_STATUS_URL =
  'https://nasstatus.faa.gov/api/airport-status-information';

const DAY_MS = 86400000;
const finite = (v) =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v))
    ? null
    : Number(v);
// Feeds that omit a zone mean UTC.
const utcMs = (s) => {
  if (!s) return null;
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
  return Number.isFinite(t) ? t : null;
};

function fetcherOf(fetchImpl) {
  return fetchImpl ?? ((...args) => globalThis.fetch(...args));
}

async function read(fetchImpl, url, signal, as = 'json') {
  const response = await fetchImpl(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  return as === 'text' ? response.text() : response.json();
}

/** Run feeds in parallel; one failing still returns the others' rows. */
async function settle(signal, jobs) {
  const results = await Promise.allSettled(jobs);
  signal?.throwIfAborted();
  const ok = results.filter((r) => r.status === 'fulfilled');
  if (!ok.length) throw results[0].reason;
  return ok.flatMap((r) => r.value);
}

// ---- Disaster alerts: GDACS + NASA EONET -----------------------------------

const GDACS_KIND = {
  TC: 'Cyclone',
  EQ: 'Earthquake',
  FL: 'Flood',
  VO: 'Volcano',
  DR: 'Drought',
  WF: 'Wildfire',
};
const GDACS_LEVEL = { green: 1, orange: 2, red: 3 };

export function gdacsRows(collection) {
  const rows = [];
  for (const f of collection?.features ?? []) {
    const [lon, lat] = f?.geometry?.coordinates ?? [];
    const p = f?.properties ?? {};
    if (!p.eventid) continue;
    rows.push({
      id: `gdacs:${p.eventtype}:${p.eventid}`,
      lat: finite(lat),
      lon: finite(lon),
      // i18n-ignore: feed data, like the upstream text around it
      title: p.name || p.description || 'GDACS event',
      kind: GDACS_KIND[p.eventtype] ?? 'Disaster',
      severity: GDACS_LEVEL[String(p.alertlevel).toLowerCase()] ?? 1,
      time: utcMs(p.fromdate),
      url: p.url?.report ?? '',
      detail: [p.country, p.severitydata?.severitytext]
        .filter(Boolean)
        .join(' · '),
    });
  }
  return rows;
}

// Icebergs stay "open" for years; they are not alerts.
const EONET_SKIP = new Set(['seaLakeIce']);

export function eonetRows(body) {
  const rows = [];
  for (const e of body?.events ?? []) {
    const category = e?.categories?.[0] ?? {};
    if (EONET_SKIP.has(category.id)) continue;
    const g = (e.geometry ?? []).filter((x) => x?.type === 'Point').at(-1);
    if (!g) continue;
    const [lon, lat] = g.coordinates ?? [];
    rows.push({
      id: `eonet:${e.id}`,
      lat: finite(lat),
      lon: finite(lon),
      // i18n-ignore: feed data, like the upstream text around it
      title: e.title || 'EONET event',
      kind: category.title || 'Natural event',
      severity: 1,
      time: utcMs(g.date),
      url: e.sources?.[0]?.url || e.link || '',
      detail:
        g.magnitudeValue != null
          ? `${g.magnitudeValue} ${g.magnitudeUnit ?? ''}`.trim()
          : '',
    });
  }
  return rows;
}

export function createDisasterAlertsSource({ fetchImpl } = {}) {
  const f = fetcherOf(fetchImpl);
  return {
    async getSnapshot({ signal } = {}) {
      return settle(signal, [
        read(f, GDACS_URL, signal).then(gdacsRows),
        read(f, EONET_URL, signal).then(eonetRows),
      ]);
    },
  };
}

// ---- Space weather: NOAA SWPC ------------------------------------------------

const AURORA_MIN = 15; // ovation probability (%) worth drawing
const AURORA_STEP = 2; // degrees; the 1° grid is 65k cells

export function auroraRows(body) {
  const rows = [];
  const time = utcMs(body?.['Forecast Time']);
  for (const c of body?.coordinates ?? []) {
    const [lon360, lat, value] = c;
    if (!(value >= AURORA_MIN)) continue;
    if (lon360 % AURORA_STEP || lat % AURORA_STEP) continue;
    const lon = lon360 > 180 ? lon360 - 360 : lon360;
    rows.push({
      id: `aurora:${lon360}:${lat}`,
      lat,
      lon,
      // Untitled rows draw on the globe but stay out of the intel feed.
      title: '',
      kind: 'Aurora',
      severity: value >= 50 ? 3 : value >= 30 ? 2 : 1,
      time,
      url: '',
      detail: `${value}% aurora probability`,
    });
  }
  return rows;
}

export function kpRow(series) {
  const last = Array.isArray(series) ? series.at(-1) : null;
  const kp = finite(last?.estimated_kp ?? last?.kp_index);
  if (kp == null) return [];
  const g = kp >= 9 ? 5 : kp >= 5 ? Math.floor(kp) - 4 : 0;
  return [
    {
      id: 'swpc:kp',
      lat: null,
      lon: null,
      // i18n-ignore: feed data, like the upstream text around it
      title: `Planetary Kp ${kp.toFixed(1)}${g ? ` (G${g} storm)` : ''}`,
      kind: 'Geomagnetic',
      severity: kp >= 7 ? 3 : kp >= 5 ? 2 : kp >= 4 ? 1 : 0,
      time: utcMs(last.time_tag),
      url: 'https://www.swpc.noaa.gov/products/planetary-k-index',
      detail: 'NOAA SWPC 1-minute estimate',
    },
  ];
}

const ALERT_LINE = /^(ALERT|WARNING|WATCH|EXTENDED WARNING|SUMMARY):\s*(.+)$/m;
const SCALE = /NOAA Scale:\s*([GSR])(\d)/i;

export function swpcAlertRows(items, now = Date.now()) {
  // SWPC reissues the same alert text; keep the newest per title.
  const byTitle = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const time = utcMs(String(item?.issue_datetime ?? '').replace(' ', 'T'));
    if (time == null || now - time > DAY_MS) continue;
    const message = String(item.message ?? '');
    const line = message.match(ALERT_LINE);
    if (!line) continue;
    const scale = message.match(SCALE);
    const level = scale ? Number(scale[2]) : 0;
    const title = `${line[1]}: ${line[2].trim()}`;
    if ((byTitle.get(title)?.time ?? -1) >= time) continue;
    byTitle.set(title, {
      id: `swpc:${item.product_id}:${time}`,
      lat: null,
      lon: null,
      title,
      kind: 'Space weather',
      severity: level >= 4 ? 3 : level >= 3 ? 2 : 1,
      time,
      url: 'https://www.swpc.noaa.gov/',
      detail: scale ? `NOAA scale ${scale[1].toUpperCase()}${level}` : '',
    });
  }
  return [...byTitle.values()];
}

export function createSpaceWeatherSource({ fetchImpl, now } = {}) {
  const f = fetcherOf(fetchImpl);
  return {
    async getSnapshot({ signal } = {}) {
      return settle(signal, [
        read(f, SWPC_AURORA_URL, signal).then(auroraRows),
        read(f, SWPC_KP_URL, signal).then(kpRow),
        read(f, SWPC_ALERTS_URL, signal).then((items) =>
          swpcAlertRows(items, now?.() ?? Date.now()),
        ),
      ]);
    },
  };
}

// ---- Internet outages: IODA ---------------------------------------------------

/**
 * A country is out while the latest alert of any datasource is not "normal".
 * Two or more datasources down at once is the strongest signal.
 */
export function iodaRows(body) {
  const latest = new Map();
  for (const a of body?.data ?? []) {
    const code = a?.entity?.code;
    if (!code || a.entity.type !== 'country') continue;
    const key = `${code}:${a.datasource}`;
    if (!latest.has(key) || a.time > latest.get(key).time) latest.set(key, a);
  }
  const byCountry = new Map();
  for (const a of latest.values()) {
    if (a.level === 'normal') continue;
    const code = a.entity.code;
    const c = byCountry.get(code) ?? {
      name: a.entity.name,
      sources: [],
      time: 0,
      critical: false,
    };
    c.sources.push(a.datasource);
    c.time = Math.max(c.time, a.time);
    c.critical ||= a.level === 'critical';
    byCountry.set(code, c);
  }
  return [...byCountry].map(([code, c]) => {
    const [lat, lon] = COUNTRY_CENTROIDS[code] ?? [null, null];
    return {
      id: `ioda:${code}`,
      lat,
      lon,
      // i18n-ignore: feed data, like the upstream text around it
      title: `Internet outage: ${c.name}`,
      kind: 'Internet outage',
      severity: c.sources.length >= 2 ? 3 : c.critical ? 2 : 1,
      time: c.time * 1000,
      url: `https://ioda.inetintel.cc.gatech.edu/country/${code}`,
      detail: `Signals down: ${c.sources.join(', ')}`,
    };
  });
}

export function createInternetOutagesSource({ fetchImpl, now } = {}) {
  const f = fetcherOf(fetchImpl);
  return {
    async getSnapshot({ signal } = {}) {
      const until = Math.floor((now?.() ?? Date.now()) / 1000);
      const url = `${IODA_ALERTS_URL}?from=${until - 86400}&until=${until}&entityType=country&limit=500`;
      return iodaRows(await read(f, url, signal));
    },
  };
}

// ---- Airport delays: FAA NAS status (US only) -------------------------------

// shortcut: only ~50 large US airports are placed; delays elsewhere are
// dropped. Swap for a full FAA airport table if smaller fields matter.
export const US_AIRPORTS = Object.freeze({
  ATL: [33.64, -84.43],
  BOS: [42.36, -71.01],
  BWI: [39.18, -76.67],
  CLE: [41.41, -81.85],
  CLT: [35.21, -80.94],
  CVG: [39.05, -84.67],
  DCA: [38.85, -77.04],
  DEN: [39.86, -104.67],
  DFW: [32.9, -97.04],
  DTW: [42.21, -83.35],
  EWR: [40.69, -74.17],
  FLL: [26.07, -80.15],
  HNL: [21.32, -157.92],
  HOU: [29.65, -95.28],
  IAD: [38.95, -77.46],
  IAH: [29.98, -95.34],
  JFK: [40.64, -73.78],
  LAS: [36.08, -115.15],
  LAX: [33.94, -118.41],
  LGA: [40.78, -73.87],
  MCI: [39.3, -94.71],
  MCO: [28.43, -81.31],
  MDW: [41.79, -87.75],
  MEM: [35.04, -89.98],
  MIA: [25.79, -80.29],
  MSP: [44.88, -93.22],
  MSY: [29.99, -90.26],
  OAK: [37.72, -122.22],
  ORD: [41.98, -87.9],
  PDX: [45.59, -122.6],
  PHL: [39.87, -75.24],
  PHX: [33.43, -112.01],
  PIT: [40.49, -80.23],
  RDU: [35.88, -78.79],
  SAN: [32.73, -117.19],
  SAT: [29.53, -98.47],
  SEA: [47.45, -122.31],
  SFO: [37.62, -122.38],
  SJC: [37.36, -121.93],
  SLC: [40.79, -111.98],
  SMF: [38.7, -121.59],
  SNA: [33.68, -117.87],
  STL: [38.75, -90.37],
  TEB: [40.85, -74.06],
  TPA: [27.98, -82.53],
  ANC: [61.17, -149.99],
  AUS: [30.19, -97.67],
  BNA: [36.12, -86.68],
  IND: [39.72, -86.29],
  CMH: [40.0, -82.89],
  SBN: [41.71, -86.32],
});

const FAA_SEVERITY = {
  'Airport Closures': 3,
  'Ground Stops': 3,
  'Ground Delay Programs': 2,
};
const tag = (xml, name) =>
  xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim() ?? '';

export function faaRows(xml, now = Date.now()) {
  const rows = [];
  for (const block of String(xml).split('<Delay_type>').slice(1)) {
    const type = tag(block, 'Name');
    for (const [, , body] of block.matchAll(
      /<(Ground_Delay|Program|Delay|Airport)>([\s\S]*?)<\/\1>/g,
    )) {
      const code = tag(body, 'ARPT');
      const reason = tag(body, 'Reason');
      // Standing NOTAMs that shut out one kind of aircraft ("no transient GA",
      // "CLSD TO V-22 VTOL") are not disruptions.
      if (!code || /TRANSIENT GA|\bCLSD TO (?!ALL\b)/i.test(reason)) continue;
      const [lat, lon] = US_AIRPORTS[code] ?? [];
      if (lat == null) continue;
      const parts = [
        reason.startsWith('!') ? '' : reason,
        tag(body, 'Avg') && `avg ${tag(body, 'Avg')}`,
        tag(body, 'Max') && `max ${tag(body, 'Max')}`,
        tag(body, 'Min') && `min ${tag(body, 'Min')}`,
        tag(body, 'End_Time') && `until ${tag(body, 'End_Time')}`,
        tag(body, 'Reopen') && `reopens ${tag(body, 'Reopen')}`,
      ];
      rows.push({
        id: `faa:${type}:${code}`,
        lat,
        lon,
        title: `${code}: ${type.replace(/s$/, '')}`,
        kind: 'Airport delay',
        severity: FAA_SEVERITY[type] ?? 1,
        time: now,
        url: 'https://nasstatus.faa.gov/',
        detail: parts.filter(Boolean).join(' · '),
      });
    }
  }
  return rows;
}

export function createAirportDelaysSource({ fetchImpl, now } = {}) {
  const f = fetcherOf(fetchImpl);
  return {
    async getSnapshot({ signal } = {}) {
      const xml = await read(f, FAA_STATUS_URL, signal, 'text');
      return faaRows(xml, now?.() ?? Date.now());
    },
  };
}
