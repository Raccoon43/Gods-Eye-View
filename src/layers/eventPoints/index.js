import * as Cesium from 'cesium';
export * from './feeds.js';

// A portable package (no i18n): the error stays English data and the layer
// panel shows it translated.
const msg = (text) => text;

const SEVERITY_COLOR = [
  Cesium.Color.fromCssColorString('#8fa3b8'),
  Cesium.Color.fromCssColorString('#4fc3f7'),
  Cesium.Color.fromCssColorString('#ffa726'),
  Cesium.Color.fromCssColorString('#ef5350'),
];
const AURORA_COLOR = Cesium.Color.fromCssColorString('#69f0ae');
const clampSeverity = (s) => Math.max(0, Math.min(3, Math.round(s) || 0));

/**
 * One point layer over a keyless event feed. Rows without a position are kept
 * for the intel feed but not drawn.
 * @param {{ id: string, name: string, icon: string, sourceLabel: string,
 *   source: { getSnapshot: Function }, updateInterval?: number }} options
 */
export function createEventPointsLayer({
  id,
  name,
  icon,
  sourceLabel,
  source,
  updateInterval = 300000,
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError(`${name} requires a snapshot source`);
  let _viewer = null;
  let _request = null;
  let _dataSource = null;
  let _rows = [];
  let _lastUpdate = null;
  let _lastError = null;
  let _enabled = false;

  return {
    id,
    name,
    icon,
    source: sourceLabel,
    updateInterval,

    init(viewer) {
      if (_viewer) throw new Error(`${name} layer is already initialized`);
      _viewer = viewer;
      _dataSource = new Cesium.CustomDataSource(id);
      _dataSource.show = false;
      viewer.dataSources.add(_dataSource);
    },

    enable() {
      _enabled = true;
      if (_dataSource) _dataSource.show = true;
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      _rows = [];
      if (_dataSource) {
        _dataSource.show = false;
        _dataSource.entities.removeAll();
      }
    },

    async update() {
      if (!_enabled || !_dataSource) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const snapshot = await source.getSnapshot({ signal: request.signal });
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        // A feed can list one event twice, and a repeated entity id throws.
        const rows = [...new Map(snapshot.map((r) => [r.id, r])).values()];
        const entities = _dataSource.entities;
        entities.suspendEvents();
        try {
          entities.removeAll();
          for (const row of rows) {
            if (row.lat == null || row.lon == null) continue;
            const severity = clampSeverity(row.severity);
            const aurora = row.kind === 'Aurora';
            entities.add({
              id: `${id}:${row.id}`,
              name: row.title || row.kind,
              description: row.detail,
              position: Cesium.Cartesian3.fromDegrees(row.lon, row.lat),
              point: {
                pixelSize: aurora ? 5 : 7 + severity * 3,
                color: aurora
                  ? AURORA_COLOR.withAlpha(0.25 + severity * 0.2)
                  : SEVERITY_COLOR[severity].withAlpha(0.9),
                outlineColor: aurora ? undefined : Cesium.Color.BLACK,
                outlineWidth: aurora ? 0 : 1,
                heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
                // Near only: a long range lets far-side dots draw through the globe.
                disableDepthTestDistance: aurora ? undefined : 5e4,
              },
            });
          }
        } finally {
          entities.resumeEvents();
        }
        _rows = rows;
        _lastUpdate = Date.now();
        _lastError = null;
        return true;
      } catch (e) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn(`[Data:${id}] Fetch error:`, e);
        _lastError = e?.message || msg('Source unavailable');
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    destroy(viewer = _viewer) {
      _request?.abort();
      _request = null;
      _enabled = false;
      _rows = [];
      if (_dataSource) {
        viewer?.dataSources.remove(_dataSource, true);
        _dataSource = null;
      }
      _viewer = null;
    },

    /** Plain rows for the analyst query engine and the intel feed. */
    getAnalystRecords(maxCount = 2000) {
      if (!_enabled) return [];
      const limit = Number.isFinite(maxCount)
        ? Math.max(1, Math.floor(maxCount))
        : 2000;
      return _rows.slice(0, limit).map((r) => ({ ...r, timeMs: r.time }));
    },

    getStats() {
      return {
        count: _rows.filter((r) => r.lat != null).length,
        lastUpdate: _lastUpdate,
        error: _lastError,
      };
    },
  };
}
