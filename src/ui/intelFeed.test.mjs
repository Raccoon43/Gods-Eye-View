import test from 'node:test';
import assert from 'node:assert/strict';
import { collectIntelRows } from './intelFeed.js';

test('collectIntelRows merges layers newest first and drops map-only rows', () => {
  const layers = {
    earthquakes: {
      getAnalystRecords: () => [
        {
          id: 'q1',
          magnitude: 5.4,
          place: 'off Chile',
          timeMs: 30,
          lat: 1,
          lon: 2,
        },
        { id: 'q2', magnitude: null, timeMs: 99 },
      ],
    },
    'space-weather': {
      getAnalystRecords: () => [
        { id: 'a', title: '', kind: 'Aurora', timeMs: 50 },
        {
          id: 'kp',
          title: 'Planetary Kp 5.0',
          kind: 'Geomagnetic',
          severity: 2,
          timeMs: 40,
          lat: null,
          lon: null,
        },
      ],
    },
    'airport-delays': { getAnalystRecords: () => [] },
  };
  const rows = collectIntelRows((id) => layers[id]);
  assert.deepEqual(
    rows.map((r) => r.key),
    ['space-weather:kp', 'earthquakes:q1'],
  );
  assert.equal(rows[1].title, 'M5.4 off Chile');
  assert.equal(rows[1].severity, 2);
  assert.equal(collectIntelRows((id) => layers[id], { limit: 1 }).length, 1);
});
