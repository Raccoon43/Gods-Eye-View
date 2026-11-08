/** Layers whose records feed the merged event list, in no particular order. */
export const INTEL_LAYER_IDS = Object.freeze([
  'earthquakes',
  'disaster-alerts',
  'space-weather',
  'internet-outages',
  'airport-delays',
]);

const quakeSeverity = (m) => (m >= 6 ? 3 : m >= 5 ? 2 : m >= 4 ? 1 : 0);

function toRow(layerId, r) {
  if (layerId === 'earthquakes') {
    if (r.magnitude == null) return null;
    return {
      key: `${layerId}:${r.id}`,
      title: `M${r.magnitude.toFixed(1)} ${r.place ?? ''}`.trim(),
      kind: 'Earthquake',
      severity: quakeSeverity(r.magnitude),
      timeMs: r.timeMs,
      lat: r.lat,
      lon: r.lon,
    };
  }
  // Untitled rows (aurora cells) are map-only.
  if (!r.title) return null;
  return {
    key: `${layerId}:${r.id}`,
    title: r.title,
    kind: r.kind,
    severity: r.severity ?? 0,
    timeMs: r.timeMs,
    lat: r.lat,
    lon: r.lon,
  };
}

/**
 * Newest-first rows from the enabled event layers. A disabled layer returns no
 * analyst records, so it drops out on its own.
 * @param {(id: string) => ?{getAnalystRecords?: Function}} readLayer
 * @param {{limit?: number}} [options]
 */
export function collectIntelRows(readLayer, { limit = 100 } = {}) {
  const rows = [];
  for (const id of INTEL_LAYER_IDS) {
    const records = readLayer(id)?.getAnalystRecords?.(2000) ?? [];
    for (const r of records) {
      const row = toRow(id, r);
      if (row) rows.push(row);
    }
  }
  rows.sort((a, b) => (b.timeMs ?? 0) - (a.timeMs ?? 0));
  return rows.slice(0, limit);
}
