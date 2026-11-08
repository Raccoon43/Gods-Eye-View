import test from 'node:test';
import assert from 'node:assert/strict';
import { jtwcWarningIds, parseJtwcWarning } from './jtwcDirect.js';
import { validateCycloneSnapshot } from '../../layers/cyclones/source.js';

const NOW = Date.parse('2026-11-08T11:00:00Z');
const WARNING = `WTPN31 PGTW 080900
SUBJ/TYPHOON 31W (CEMPAKA) WARNING NR 009//
1. TYPHOON 31W (CEMPAKA) WARNING NR 009
   WARNING POSITION:
   080600Z --- NEAR 22.0N 137.4E
     MOVEMENT PAST SIX HOURS - 295 DEGREES AT 15 KTS
   MAX SUSTAINED WINDS - 070 KT, GUSTS 085 KT
`;

test('a JTWC warning passes the cyclone layer contract', () => {
  const storm = parseJtwcWarning(WARNING, 'wp3126', NOW);
  assert.equal(storm.id, 'wp312026');
  assert.equal(storm.name, 'Cempaka');
  assert.equal(storm.classification, 'Typhoon');
  assert.deepEqual(storm.position, { longitude: 137.4, latitude: 22 });
  assert.equal(storm.positionAt, '2026-11-08T06:00:00.000Z');
  assert.equal(storm.advisoryNumber, '9');
  assert.equal(storm.windKt, 70);
  const snapshot = validateCycloneSnapshot({
    schemaVersion: 1,
    source: 'JTWC',
    attribution: 'JTWC',
    coverage: 'West Pacific',
    fetchedAt: NOW,
    stale: false,
    unavailable: false,
    reason: null,
    storms: [storm],
  });
  assert.equal(snapshot.storms[0].basin, 'WP');
});

test('south latitudes, a late-month stamp and a bad bulletin', () => {
  const south = WARNING.replace('22.0N', '12.5S').replace('080600Z', '300600Z');
  const storm = parseJtwcWarning(south, 'sh0327', NOW);
  assert.equal(storm.id, 'sh032027');
  assert.equal(storm.position.latitude, -12.5);
  assert.equal(storm.positionAt, '2026-10-30T06:00:00.000Z');
  assert.equal(parseJtwcWarning('garbled', 'wp3126', NOW), null);
});

test('feed links keep JTWC basins and drop Central Pacific and outlooks', () => {
  const base = 'https://www.metoc.navy.mil/jtwc/products/';
  const rss = ['wp3126', 'wp3126', 'cp0426', 'sh0327', 'abpw']
    .map((id) => `<a href='${base}${id}web.txt'>x</a>`)
    .join('');
  assert.deepEqual(jtwcWarningIds(rss), ['wp3126', 'sh0327']);
});
