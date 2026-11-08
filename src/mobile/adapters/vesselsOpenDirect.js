import { LiveSourceError } from '../../sources/live/contract.js';

/**
 * Keyless vessel positions for phones without an AISStream key: two public
 * coastal AIS feeds (CORS-open, no account). Coverage is regional only:
 * Fintraffic Digitraffic covers the Baltic around Finland, and the Norwegian
 * Coastal Administration covers Norway and its approaches.
 *
 * @module mobile/adapters/vesselsOpenDirect
 */

export const DIGITRAFFIC_LOCATIONS_URL =
  'https://meri.digitraffic.fi/api/ais/v1/locations';
export const DIGITRAFFIC_VESSELS_URL =
  'https://meri.digitraffic.fi/api/ais/v1/vessels';
export const KYSTVERKET_REALTIME_URL =
  'https://kystdatahuset.kystverket.no/ws/api/ais/realtime/geojson';

// Kystverket's realtime GeoJSON is ~3.5 MB, over the 2 MB device-fetch default.
const OPEN_FEED_CAP_BYTES = 12 * 1024 * 1024;

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const text = (value) =>
  value === null || value === undefined ? '' : String(value).trim();
// AIS reports 511 for "no heading".
const heading = (value) => (finite(value) === 511 ? null : finite(value));

async function readJson(fetchImpl, url, signal) {
  const response = await fetchImpl(url, {
    signal,
    headers: { Accept: 'application/json' },
    capBytes: OPEN_FEED_CAP_BYTES,
  });
  if (!response.ok)
    throw new LiveSourceError('upstream', `Vessels HTTP ${response.status}`, {
      status: response.status,
    });
  return response.json();
}

/** Digitraffic: positions plus a separate static-data list joined by MMSI. */
export function digitrafficRows(locations, vessels) {
  const statics = new Map();
  for (const vessel of Array.isArray(vessels) ? vessels : [])
    if (vessel?.mmsi != null) statics.set(String(vessel.mmsi), vessel);
  const rows = [];
  for (const feature of locations?.features ?? []) {
    const [lon, lat] = feature?.geometry?.coordinates ?? [];
    const p = feature?.properties ?? {};
    const mmsi = text(p.mmsi ?? feature?.mmsi);
    if (!mmsi) continue;
    const s = statics.get(mmsi) ?? {};
    const at = finite(p.timestampExternal);
    rows.push({
      mmsi,
      lat: finite(lat),
      lon: finite(lon),
      name: text(s.name) || `MMSI ${mmsi}`,
      imo: s.imo ? String(s.imo) : '',
      type: s.shipType != null ? String(s.shipType) : '',
      destination: text(s.destination),
      speed: finite(p.sog),
      course: finite(p.cog),
      heading: heading(p.heading),
      last_position_epoch: at == null ? null : Math.floor(at / 1000),
    });
  }
  return rows;
}

/** Kystverket: one LineString of recent fixes per vessel; the last is newest. */
export function kystverketRows(collection) {
  const rows = [];
  for (const feature of collection?.features ?? []) {
    const coords = feature?.geometry?.coordinates;
    if (!Array.isArray(coords) || !coords.length) continue;
    const [lon, lat] = coords[coords.length - 1];
    const p = feature?.properties ?? {};
    const mmsi = text(p.mmsi);
    if (!mmsi) continue;
    const at = Date.parse(`${p.date_time_utc}Z`);
    rows.push({
      mmsi,
      lat: finite(lat),
      lon: finite(lon),
      name: text(p.ship_name) || `MMSI ${mmsi}`,
      imo: p.imo ? String(p.imo) : '',
      type: p.ship_type != null ? String(p.ship_type) : '',
      destination: text(p.destination),
      speed: finite(p.speed),
      course: finite(p.cog),
      heading: heading(p.true_heading),
      last_position_epoch: Number.isFinite(at) ? Math.floor(at / 1000) : null,
    });
  }
  return rows;
}

/**
 * Fetch both keyless feeds; one failing still returns the other's rows.
 * On a duplicate MMSI the newer fix wins.
 * @param {{ fetchImpl?: Function, signal?: AbortSignal }} options Transport and caller signal.
 * @returns {Promise<object[]>} Proxy-shaped vessel rows.
 */
export async function fetchOpenVesselRows({ fetchImpl, signal } = {}) {
  const fetcher = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const results = await Promise.allSettled([
    Promise.all([
      readJson(fetcher, DIGITRAFFIC_LOCATIONS_URL, signal),
      readJson(fetcher, DIGITRAFFIC_VESSELS_URL, signal),
    ]).then(([locations, vessels]) => digitrafficRows(locations, vessels)),
    readJson(fetcher, KYSTVERKET_REALTIME_URL, signal).then(kystverketRows),
  ]);
  signal?.throwIfAborted();
  const ok = results.filter((r) => r.status === 'fulfilled');
  if (!ok.length) throw results[0].reason;
  const byMmsi = new Map();
  for (const { value } of ok)
    for (const row of value) {
      const prev = byMmsi.get(row.mmsi);
      if (
        !prev ||
        (row.last_position_epoch ?? 0) > (prev.last_position_epoch ?? 0)
      )
        byMmsi.set(row.mmsi, row);
    }
  return [...byMmsi.values()];
}
