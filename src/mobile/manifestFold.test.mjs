import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Static Fold resizability assertions over the committed manifest.
 *
 * Mirrors section 5 of `scripts/mobile/smoke-check.mjs` at unit level so the
 * no-locks contract is pinned in-diff: the manifest must carry no
 * `screenOrientation`, no `maxAspectRatio`, no `resizeableActivity="false"`,
 * and the launcher activity must declare `configChanges` with the tokens an
 * unfold/refold resize needs. Live resize behavior still needs a Fold device
 * or emulator and is asserted nowhere here.
 */
const manifestPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'android',
  'app',
  'src',
  'main',
  'AndroidManifest.xml',
);
const manifest = readFileSync(manifestPath, 'utf8');

test('manifest carries no orientation or aspect locks', () => {
  assert.doesNotMatch(manifest, /screenOrientation/);
  assert.doesNotMatch(manifest, /maxAspectRatio/);
  assert.doesNotMatch(manifest, /resizeableActivity\s*=\s*["']false["']/);
});

test('launcher activity declares configChanges with fold tokens', () => {
  const match = manifest.match(
    /<activity[\s\S]*?android:configChanges="([^"]*)"/,
  );
  assert.ok(match, 'activity needs android:configChanges');
  const tokens = match[1].split('|');
  for (const token of [
    'orientation',
    'screenSize',
    'smallestScreenSize',
    'screenLayout',
    'density',
  ]) {
    assert.ok(tokens.includes(token), `configChanges handles ${token}`);
  }
});

test('returning by the icon keeps the browser tab of a running sign-in', () => {
  assert.match(manifest, /android:launchMode="singleTop"/);
});

test('manifest declares both permissions Capacitor needs for the microphone', () => {
  for (const name of ['RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS'])
    assert.ok(manifest.includes(`"android.permission.${name}"`), name);
});

test('saved keys stay out of cloud backup and device transfer', () => {
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  const rules = readFileSync(
    path.resolve(path.dirname(manifestPath), 'res', 'xml', 'data_extraction_rules.xml'),
    'utf8',
  );
  for (const part of ['cloud-backup', 'device-transfer'])
    assert.match(
      rules.split(`<${part}>`)[1].split(`</${part}>`)[0],
      /exclude domain="sharedpref" path="\."/,
    );
});

test('launcher adaptive icon uses the dark theme background (#0a0a0f)', () => {
  const resRoot = path.resolve(path.dirname(manifestPath), 'res');
  const valuesBg = readFileSync(
    path.join(resRoot, 'values', 'ic_launcher_background.xml'),
    'utf8',
  );
  const drawableBg = readFileSync(
    path.join(resRoot, 'drawable', 'ic_launcher_background.xml'),
    'utf8',
  );
  assert.match(valuesBg, /#0a0a0f/i);
  assert.match(drawableBg, /#0a0a0f/i);
});
