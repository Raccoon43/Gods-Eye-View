#!/usr/bin/env node
/**
 * Start the Android emulator, install the debug APK and open World View.
 *
 * Run: `npm run emulator` or `node scripts/mobile/emulator.mjs [avd-name]`.
 *
 * Needs the SDK `emulator` package, a system image and a virtual device
 * (default name `worldview`). Create the device once with:
 *
 *   avdmanager create avd -n worldview -d pixel_7 \
 *     -k "system-images;android-36;google_apis;x86_64"
 *
 * Then set `hw.gpu.enabled=yes`, `hw.gpu.mode=host` and `hw.ramSize=4096M`
 * in the device's `config.ini`: the globe needs WebGL2 and the default
 * 1.5 GB of memory is too small for it.
 *
 * The SDK comes from `ANDROID_HOME`, `ANDROID_SDK_ROOT`, or `sdk.dir` in
 * `android/local.properties`. Build the APK first with
 * `./scripts/mobile/build-apk.sh`. A running emulator is reused, so a
 * second run only reinstalls and reopens the app.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const avd = process.argv[2] ?? 'worldview';
const apk = path.join(
  root,
  'android/app/build/outputs/apk/debug/app-debug.apk',
);
// The first boot of a new device builds its data partition and can take
// several minutes; later boots resume from a snapshot in seconds.
const BOOT_TIMEOUT_MS = 600_000;

/**
 * Print a failure and stop.
 * @param {string} message What went wrong.
 * @returns {never}
 */
function fail(message) {
  console.error(`emulator: ${message}`);
  process.exit(1);
}

/**
 * Read `sdk.dir` from `android/local.properties`, undoing its escapes
 * (`C\:\\Users` is `C:\Users`).
 * @returns {string} The SDK directory, or an empty string.
 */
function sdkFromLocalProperties() {
  const file = path.join(root, 'android/local.properties');
  if (!existsSync(file)) return '';
  const line = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .find((entry) => entry.startsWith('sdk.dir='));
  return line
    ? line.slice('sdk.dir='.length).replace(/\\(.)/g, '$1').trim()
    : '';
}

const sdk =
  process.env.ANDROID_HOME ||
  process.env.ANDROID_SDK_ROOT ||
  sdkFromLocalProperties();
if (!sdk)
  fail('no Android SDK: set ANDROID_HOME or sdk.dir in local.properties');
const exe = process.platform === 'win32' ? '.exe' : '';
const emulator = path.join(sdk, 'emulator', `emulator${exe}`);
const adb = path.join(sdk, 'platform-tools', `adb${exe}`);
// These checks also prove the sdk.dir parse: a wrong path fails here.
for (const [what, file] of [
  ['emulator', emulator],
  ['adb', adb],
  ['debug APK', apk],
])
  if (!existsSync(file)) fail(`${what} not found at ${file}`);

// Piped stderr keeps adb's "device offline" lines out of the boot wait;
// a failed command still throws with that text in its message.
const run = (...args) =>
  execFileSync(adb, args, { encoding: 'utf8', stdio: 'pipe' });

/**
 * Serial of the first emulator adb lists, in any state.
 * shortcut: one emulator at a time, read a serial argument when two must run.
 * @returns {string | undefined} For example `emulator-5554`.
 */
function emulatorSerial() {
  return run('devices')
    .split(/\r?\n/)
    .map((line) => line.split('\t')[0])
    .find((id) => id.startsWith('emulator-'));
}

/**
 * Whether Android on this emulator has finished booting.
 * @param {string} serial The adb serial.
 * @returns {boolean} False while the device is offline or still starting.
 */
function booted(serial) {
  try {
    return (
      run('-s', serial, 'shell', 'getprop', 'sys.boot_completed').trim() === '1'
    );
  } catch {
    return false;
  }
}

let startFailed = false;
if (!emulatorSerial()) {
  console.log(`emulator: starting ${avd}`);
  const child = spawn(emulator, ['-avd', avd], {
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', () => (startFailed = true));
  child.on('exit', (code) => (startFailed ||= code !== 0));
  child.unref();
}

const deadline = Date.now() + BOOT_TIMEOUT_MS;
let serial;
for (;;) {
  serial = emulatorSerial();
  if (serial && booted(serial)) break;
  if (startFailed)
    fail(`could not start "${avd}"; see this script's header to create it`);
  if (Date.now() > deadline) fail('Android did not boot within 10 minutes');
  await sleep(2000);
}

console.log(`emulator: ${serial} is up, installing the debug APK`);
run('-s', serial, 'install', '-r', apk);
run(
  '-s',
  serial,
  'shell',
  'am',
  'start',
  '-n',
  'com.worldview.android/.MainActivity',
);
console.log('emulator: World View is open');
