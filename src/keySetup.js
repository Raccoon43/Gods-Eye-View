import { createSurfaceKeyboard } from './ui/surfaceKeyboard.js';
import { useProviderSettingsStore } from './ui/stores/providerSettings.js';
import { applicationPinia } from './ui/vueRuntime.js';
import {
  API_BASE_STORAGE_KEY,
  resolveApiBase,
  storedApiBase,
} from './mobile/runtimeConfig.js';
import { readApiBase, writeApiBase } from './mobile/keyStore.js';
import { KEY_IDS, createVault } from './mobile/vault.js';
import { buildAboutSection } from './mobile/about.js';
import {
  SECURE_BACKEND,
  insecureBridge,
  loadVaultStorage,
} from './mobile/secureStorage.js';
import {
  readStoredCloudVoiceAuthMode,
  writeStoredCloudVoiceAuthMode,
} from './voice/cloudVoiceAuth.js';

/**
 * The POWER UP surface — paste a key, get a power.
 *
 * A small chip sits bottom-right whenever the app is running under the dev
 * server with keys still missing. It opens a dialog rendered ENTIRELY from
 * GET /api/setup/status (the registry lives in src/keySetupCore.mjs and this
 * module never duplicates it): one row per key, what it unlocks, where to get
 * it, and a paste field. SAVE posts to /api/setup/keys, which writes the
 * repo-root .env and restarts the dev server — Vite's client then reloads the
 * page itself, and the pasted key is simply *on*. No hand-edited env files.
 *
 * The surface self-destructs where it cannot work: a prod build (no endpoint)
 * or a LAN visitor (loopback-only endpoint) fails the status fetch, and both
 * the chip and the dialog are removed outright.
 *
 * ProviderSettingsView renders it: initKeySetup() keeps the requests, the
 * field values and the dialog's keyboard, and publishes what is shown to the
 * gev-provider-settings store.
 */

import { t, msg, tn, onLocaleChange } from './i18n/index.js';

/**
 * Chip label — pure, exported for tests (keySetup.test.mjs pins the English).
 * @param {{total?: number, setCount?: number}|null} status
 * @returns {string}
 */
export function keySetupChipLabel(status) {
  const missing = Math.max(0, (status?.total || 0) - (status?.setCount || 0));
  return missing > 0
    ? tn(
        missing,
        'POWER UP · {count} KEY WAITING',
        'POWER UP · {count} KEYS WAITING',
      )
    : t('POWERED UP');
}

/**
 * Collect a POST body from field descriptors — pure, exported for tests.
 * @param {Array<{envVar: string, value: string}>} fields
 * @returns {Record<string, string>} non-empty trimmed values only
 */
export function collectKeyUpdates(fields) {
  const updates = {};
  for (const field of fields || []) {
    const value = String(field?.value ?? '').trim();
    if (value && field?.envVar) updates[field.envVar] = value;
  }
  return updates;
}

/**
 * Why /api/setup/keys refused a save, by the `code` the server sends beside
 * its English `error` (src/keySetupCore.mjs, server/standalone/key-setup.js).
 * The English matches the server's text.
 */
const SAVE_REFUSALS = Object.freeze({
  proxied: msg('Provider Settings does not answer proxied requests'),
  sharing: msg('Provider Settings is disabled while sharing is enabled'),
  'not-loopback': msg(
    'Provider Settings answers only the machine running the server',
  ),
  'not-local-host': msg('Provider Settings answers only local hostnames'),
  'origin-required': msg('Provider Settings requires an exact local Origin'),
  'origin-unrecognized': msg('Unrecognized Origin refused'),
  'cross-origin': msg('Cross-origin requests are refused'),
  'content-type': msg('Content-Type must be application/json'),
  method: msg('Method not allowed'),
  'too-large': msg('Request too large'),
  'invalid-json': msg('Invalid JSON'),
  'not-object': msg('Body must be a JSON object of {ENV_VAR: value}'),
  'no-keys': msg('No keys provided'),
  'too-many': msg('At most {limit} keys per save'),
  'unknown-key': msg('Unknown key: {name}'),
  'not-string': msg('{name} must be a string'),
  empty: msg('{name} is empty'),
  'too-long': msg('{name} is longer than any real key ({limit} max)'),
  'not-printable': msg(
    '{name} may only contain printable characters with no spaces',
  ),
  'invalid-char': msg(
    '{name} contains a character that is not valid in a key (#, quotes, $, \\, or backtick)',
  ),
  external: msg(
    '{name} is configured outside Provider Settings and can only be changed where it was set',
  ),
  'harden-failed': msg(
    'The key was not saved: could not restrict the credential file to your account; nothing was saved',
  ),
  'store-unreadable': msg(
    'The key was not saved: the existing configuration could not be read, so nothing was changed',
  ),
  'write-failed': msg('Could not write the {store} store'),
});

/**
 * The status line for a refused save — pure, exported for tests. A known
 * `code` reads in the active language; anything else shows the server's text.
 * @param {{code?: string, params?: object, error?: string}} payload
 * @param {number} status HTTP status of the response.
 * @returns {string}
 */
export function saveRefusalText(payload, status) {
  const pattern = Object.hasOwn(SAVE_REFUSALS, payload?.code)
    ? SAVE_REFUSALS[payload.code]
    : null;
  if (pattern) {
    const values = {};
    for (const name of ['name', 'limit', 'store']) {
      const value = payload.params?.[name];
      if (typeof value === 'string' || typeof value === 'number')
        values[name] = value;
    }
    return t(pattern, values);
  }
  return payload?.error || t('Save failed ({status}).', { status });
}

function sleepWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * An OAuth check error. A server reason is later wrapped in «OAuth check
 * failed: …»; our own translated fallback is flagged to show unwrapped.
 * @param {unknown} serverError
 * @param {string} fallback Already-translated fallback sentence.
 * @returns {Error}
 */
function oauthCheckError(serverError, fallback) {
  if (serverError) return new Error(String(serverError));
  const error = new Error(fallback);
  error.oauthFallback = true;
  return error;
}

/**
 * Status text for a failed OAuth check — pure, exported for tests. A fallback
 * sentence of our own already says what failed and is shown alone; any other
 * reason (server text, network error) gets the «OAuth check failed» wrapper.
 * @param {unknown} error
 * @returns {string}
 */
export function oauthCheckFailureText(error) {
  if (error?.oauthFallback && error.message) return error.message;
  return t('OAuth check failed: {detail}', {
    detail: error?.message || error,
  });
}

export async function waitForChatGptOAuth({
  fetchImpl,
  signal,
  timeoutMs = 120_000,
  pollMs = 1_000,
  now = () => Date.now(),
  sleep = sleepWithSignal,
} = {}) {
  const deadline = now() + Math.max(0, timeoutMs);
  while (!signal?.aborted && now() <= deadline) {
    const response = await fetchImpl('/api/realtime/oauth-status', {
      cache: 'no-store',
      signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (signal?.aborted) return false;
    if (response.ok && payload.available) return true;
    if (!response.ok || payload.loginFailed) {
      throw oauthCheckError(
        payload.error,
        t('Could not check ChatGPT sign-in. Try again.'),
      );
    }
    if (now() >= deadline) break;
    await sleep(Math.max(0, pollMs), signal);
  }
  return false;
}

/**
 * After the FIRST Google key lands, the restart's reload should boot the
 * photoreal default — not faithfully restore the auto-selected keyless OSM
 * basemap from the URL's live share hash. Strips only `map=osm`: a stack under
 * any other name was chosen or shared on purpose and survives, and so does
 * everything else in the hash (camera, style, layers). Pure, exported for tests.
 * @param {string} hash Location hash without the leading '#'.
 * @returns {string|null} The rewritten hash, or null when there is nothing to strip.
 */
export function stripKeylessBasemapFromHash(hash) {
  if (!hash) return null;
  try {
    const params = new URLSearchParams(hash);
    if (!['osm', 'esri-imagery'].includes(params.get('map'))) return null;
    params.delete('map');
    return params.toString();
  } catch {
    return null;
  }
}

const TIER_DOTS = Object.freeze({ metered: '🔴', paid: '🔴', free: '🟡' });

/** One key row as the view renders it, from the status payload's own text. */
function presentRow(key) {
  return {
    id: key.id,
    title: key.title,
    set: Boolean(key.set),
    managed: key.managed || null,
    external: key.managed === 'external',
    tierDot: TIER_DOTS[key.tier] || '',
    tierTitle:
      key.tier === 'metered'
        ? t('Metered — a billing-enabled account')
        : key.tier === 'paid'
          ? t('Optional paid token — public access works without one')
          : t('Free key — register, paste, done'),
    clientExposed: Boolean(key.clientExposed),
    getUrl: key.getUrl,
    unlocks: t(key.unlocks),
    envVars: [...(key.envVars || [])],
  };
}

/** Capacitor branch of Provider Settings — the backend URL field. */

const BACKEND_URL_PLACEHOLDER = 'https://gev-backend.example';

/**
 * Whether the app runs inside a Capacitor shell. The native shell injects
 * `window.Capacitor`; plain web never has it, so web behavior stays identical.
 * @param {object|null|undefined} host `window`-like host (`document.defaultView`).
 * @returns {boolean} True only under Capacitor.
 */
export function isCapacitorHost(host = globalThis.window) {
  return Boolean(host?.Capacitor);
}

/**
 * `localStorage`-backed adapter with the Capacitor Preferences shape, used
 * when the Preferences plugin cannot load. The WebView keeps `localStorage`,
 * and the boot seam (`storedApiBase`) reads it, so this is a safe fallback.
 * @returns {{ get: Function, set: Function, remove: Function }} Preferences-shaped store.
 */
export function localApiBaseStorage() {
  const readLocal = () => {
    try {
      const storage = globalThis.localStorage;
      if (!storage || typeof storage.getItem !== 'function') return null;
      return storage.getItem(API_BASE_STORAGE_KEY);
    } catch {
      return null;
    }
  };
  return {
    get: async ({ key }) =>
      key === API_BASE_STORAGE_KEY ? { value: readLocal() } : { value: null },
    set: async ({ key, value }) => {
      if (key !== API_BASE_STORAGE_KEY) return;
      try {
        globalThis.localStorage?.setItem?.(key, String(value));
      } catch {
        // A locked-down WebView stays Preferences-only; the write above either
        // landed in Preferences already or the caller surfaces the failure.
      }
    },
    remove: async ({ key }) => {
      if (key !== API_BASE_STORAGE_KEY) return;
      try {
        globalThis.localStorage?.removeItem?.(key);
      } catch {
        // Same as set: never let a mirror failure mask the primary write.
      }
    },
  };
}

/** Default import function for the Preferences plugin (test seam). */
async function importPreferencesPlugin() {
  return import('@capacitor/preferences');
}

/**
 * Load the production store for the Capacitor branch: the real Preferences
 * plugin (dynamically imported so the web bundle never fetches it), falling
 * back to the `localStorage` adapter.
 *
 * Returns bound plain methods, never the raw plugin proxy: awaiting (or
 * spreading) the proxy reads `.then`, which the native bridge reports as
 * UNIMPLEMENTED and turns into an unhandled rejection on-device.
 * @param {{ importPlugin?: Function }} options Import seam for tests.
 * @returns {Promise<{ get: Function, set: Function, remove: Function }>} Preferences-shaped store.
 */
export async function loadDefaultCapacitorStorage({
  importPlugin = importPreferencesPlugin,
} = {}) {
  try {
    const { Preferences } = await importPlugin();
    if (
      Preferences &&
      typeof Preferences.get === 'function' &&
      typeof Preferences.set === 'function' &&
      typeof Preferences.remove === 'function'
    ) {
      const get = Preferences.get.bind(Preferences);
      const set = Preferences.set.bind(Preferences);
      const remove = Preferences.remove.bind(Preferences);
      return { get, set, remove };
    }
  } catch {
    // Gated import failure (tests, SSR): fall through to the local adapter.
  }
  return localApiBaseStorage();
}

/**
 * Resolve the backend base for display: the injected store first, the boot
 * seam (`storedApiBase`) as fallback. Never throws — unset or unreadable
 * means `''` (same-origin).
 * @param {{ get: Function }} storage Injected Preferences-shaped store.
 * @param {Function} [readImpl] `readApiBase` override for tests.
 * @returns {Promise<string>} Resolved base, or `''` when unset.
 */
export async function resolveBackendBase(storage, readImpl = readApiBase) {
  try {
    const stored = await readImpl(storage);
    if (stored) return stored;
  } catch {
    // Fall through to the boot seam.
  }
  try {
    return storedApiBase();
  } catch {
    return '';
  }
}

/**
 * Mirror the resolved backend base into `localStorage` so the existing boot
 * seam (`storedApiBase`, read by the standalone catalog/scene) picks it up on
 * reload without any change to those call sites.
 * @param {string} resolved Base already resolved via `resolveApiBase`.
 * @returns {void}
 */
export function mirrorApiBaseToLocalStorage(resolved) {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    if (typeof storage.setItem !== 'function') return;
    if (resolved) storage.setItem(API_BASE_STORAGE_KEY, resolved);
    else storage.removeItem?.(API_BASE_STORAGE_KEY);
  } catch {
    // Private-mode WebViews stay Preferences-only; boot still reads '' there.
  }
}

/**
 * Build the backend URL row for the Capacitor branch. Same row CSS as key
 * rows, but it is a device setting (no provider link, no REMOVE button).
 * @param {Document} documentRef Document used to create elements.
 * @param {string} currentBase Currently stored base, or `''` when unset.
 * @returns {HTMLElement} The row element, carrying its input.
 */
export function buildBackendUrlRow(documentRef, currentBase = '') {
  const row = documentRef.createElement('section');
  row.className = 'key-setup-row';
  row.dataset.keyId = 'backend-url';
  row.dataset.set = String(Boolean(currentBase));
  const head = documentRef.createElement('div');
  head.className = 'key-setup-row-head';
  const title = documentRef.createElement('strong');
  title.textContent = t('Backend URL');
  head.append(title);
  const unlocks = documentRef.createElement('p');
  unlocks.className = 'key-setup-unlocks';
  unlocks.textContent = t(
    'The server this app talks to — your home machine or LAN host. Saved on this device only, never bundled.',
  );
  const fields = documentRef.createElement('div');
  fields.className = 'key-setup-fields';
  const input = documentRef.createElement('input');
  input.type = 'text';
  input.inputMode = 'url';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.dataset.envVar = API_BASE_STORAGE_KEY;
  input.setAttribute('aria-label', API_BASE_STORAGE_KEY);
  input.placeholder = BACKEND_URL_PLACEHOLDER;
  input.value = currentBase;
  fields.append(input);
  row.append(head, unlocks, fields);
  return row;
}

/**
 * Build one read-only vault presence row. Presence only: the row carries
 * the key id and its set/unset state, never an input and never a value.
 * @param {Document} documentRef Document used to create elements.
 * @param {string} id Vault key id.
 * @param {boolean} set Whether the key is stored on this device.
 * @returns {HTMLElement} The row element.
 */
export function buildVaultStatusRow(documentRef, id, set = false) {
  const row = documentRef.createElement('section');
  row.className = 'key-setup-row';
  row.dataset.keyId = `vault:${id}`;
  row.dataset.set = String(Boolean(set));
  row.dataset.vault = 'true';
  const head = documentRef.createElement('div');
  head.className = 'key-setup-row-head';
  const title = documentRef.createElement('strong');
  title.textContent = id;
  const state = documentRef.createElement('span');
  state.className = 'key-setup-vault-state';
  state.textContent = set ? t('SET') : t('NOT SET');
  state.title = set
    ? t('Stored on this device only')
    : t('Not stored on this device');
  head.append(title, state);
  row.append(head);
  return row;
}

/**
 * Build the read-only vault status section: one presence row per vault key
 * plus a banner while the backend is not Keystore-backed. All text is
 * static; values never appear.
 * @param {Document} documentRef Document used to create elements.
 * @param {Record<string, { set: boolean, backend: string }>|null} status Presence record from the vault.
 * @returns {HTMLElement} The section element.
 */
export function buildVaultStatusSection(documentRef, status) {
  const section = documentRef.createElement('div');
  section.className = 'key-setup-vault';
  section.dataset.vaultSection = 'true';
  const note = documentRef.createElement('p');
  note.className = 'key-setup-vault-note';
  note.textContent = t(
    'On-device provider keys (presence only — values are never shown).',
  );
  section.append(note);
  for (const id of KEY_IDS)
    section.append(buildVaultStatusRow(documentRef, id, status?.[id]?.set));
  const backend = status?.[KEY_IDS[0]]?.backend ?? 'insecure';
  if (backend !== 'secure') {
    const banner = documentRef.createElement('p');
    banner.className = 'key-setup-vault-banner';
    banner.dataset.vaultBanner = 'true';
    banner.textContent = t(
      'Device storage is not Keystore-backed yet — keys live in app preferences.',
    );
    section.append(banner);
  }
  return section;
}

/**
 * Read the on-device vault presence snapshot for display. Fail-closed:
 * any failure resolves to null so the dialog still renders.
 * @param {{ get: Function, set: Function, remove: Function }|null} storage Injected Preferences-shaped store.
 * @returns {Promise<Record<string, { set: boolean, backend: string }>|null>} Presence record, or null when unreadable.
 */
export async function readVaultSnapshot(storage) {
  try {
    if (!storage) return null;
    const vault = createVault({
      storage: insecureBridge(storage),
      insecureOk: true,
    });
    return await vault.keyStatus();
  } catch {
    return null;
  }
}

/**
 * Load the writable on-device vault for the Capacitor surfaces: the secure
 * store when it loads, otherwise the injected Preferences fallback (still
 * flagged insecure and bannered). The insecure fallback passes `insecureOk`
 * explicitly — a deliberate, visible opt-in until the device reports
 * Keystore-backed storage.
 * @param {{ get: Function, set: Function, remove: Function }|null} preferences Injected Preferences-shaped fallback.
 * @param {{ loadSecure?: Function }} options Secure-loader seam for tests.
 * @returns {Promise<{ vault: object, backend: string }|null>} Vault plus its backend label, or null when no store resolves.
 */
export async function loadSetupVault(preferences, { loadSecure } = {}) {
  const { store, backend } = await loadVaultStorage(preferences, {
    loadSecure,
  });
  if (!store) return null;
  const vault = createVault({
    storage: store,
    insecureOk: backend !== SECURE_BACKEND,
  });
  return { vault, backend };
}

/**
 * Load the writable vault plus its presence snapshot for display.
 * Fail-closed: any failure resolves to null so the dialog still renders.
 * @param {{ get: Function, set: Function, remove: Function }|null} preferences Injected Preferences-shaped fallback.
 * @param {{ loadSecure?: Function }} options Secure-loader seam for tests.
 * @returns {Promise<{ vault: object, backend: string, snapshot: Record<string, { set: boolean, backend: string }>|null }|null>} Vault, backend, and presence record.
 */
export async function readSetupVaultSnapshot(preferences, options) {
  const setup = await loadSetupVault(preferences, options);
  if (!setup) return null;
  let snapshot = null;
  try {
    snapshot = await setup.vault.keyStatus();
  } catch {
    snapshot = null;
  }
  return { ...setup, snapshot };
}

/**
 * Build one editable vault key row (Capacitor only). Presence plus a
 * password input, SAVE, and REMOVE (hidden until set): values are
 * write-only — the input is never prefilled and the row carries no value.
 * @param {Document} documentRef Document used to create elements.
 * @param {string} id Vault key id.
 * @param {boolean} set Whether the key is stored on this device.
 * @returns {HTMLElement} The row element, carrying its input and buttons.
 */
export function buildVaultKeyRow(documentRef, id, set = false) {
  const row = documentRef.createElement('section');
  row.className = 'key-setup-row';
  row.dataset.keyId = `vault:${id}`;
  row.dataset.set = String(Boolean(set));
  row.dataset.vault = 'true';
  const head = documentRef.createElement('div');
  head.className = 'key-setup-row-head';
  const title = documentRef.createElement('strong');
  title.textContent = id;
  const state = documentRef.createElement('span');
  state.className = 'key-setup-vault-state';
  state.dataset.vaultState = 'true';
  state.textContent = set ? t('SET') : t('NOT SET');
  state.title = set
    ? t('Stored on this device only')
    : t('Not stored on this device');
  head.append(title, state);
  const fields = documentRef.createElement('div');
  fields.className = 'key-setup-fields';
  const input = documentRef.createElement('input');
  // Passwords-style so a pasted key never shows on a shared or recorded
  // screen — this app gets screen-recorded a lot. Never prefilled: the row
  // carries presence, never a value.
  input.type = 'password';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.dataset.vaultKey = id;
  input.setAttribute('aria-label', id);
  input.placeholder = set
    ? t('{id} saved — paste to replace', { id })
    : t('paste {id}', { id });
  const save = documentRef.createElement('button');
  save.type = 'button';
  save.className = 'key-setup-vault-save';
  save.dataset.vaultSave = id;
  save.textContent = t('SAVE');
  save.title = t('Save {id} on this device only', { id });
  const remove = documentRef.createElement('button');
  remove.type = 'button';
  remove.className = 'key-setup-vault-remove';
  remove.dataset.vaultRemove = id;
  remove.textContent = t('REMOVE');
  remove.title = t('Remove {id} from this device', { id });
  remove.hidden = !set;
  fields.append(input, save, remove);
  row.append(head, fields);
  return row;
}

/**
 * Build the editable vault section for the Capacitor surfaces: one
 * write/remove row per vault key plus the insecure-backend banner while the
 * store is not Keystore-backed. All text is static; values never appear.
 * @param {Document} documentRef Document used to create elements.
 * @param {Record<string, { set: boolean, backend: string }>|null} status Presence record from the vault.
 * @returns {HTMLElement} The section element.
 */
export function buildVaultKeySection(documentRef, status) {
  const section = documentRef.createElement('div');
  section.className = 'key-setup-vault';
  section.dataset.vaultSection = 'true';
  section.dataset.vaultEditable = 'true';
  const note = documentRef.createElement('p');
  note.className = 'key-setup-vault-note';
  note.textContent = t(
    'On-device provider keys — paste to save on this device only. Values are never shown.',
  );
  section.append(note);
  for (const id of KEY_IDS)
    section.append(buildVaultKeyRow(documentRef, id, status?.[id]?.set));
  const backend = status?.[KEY_IDS[0]]?.backend ?? 'insecure';
  if (backend !== 'secure') {
    const banner = documentRef.createElement('p');
    banner.className = 'key-setup-vault-banner';
    banner.dataset.vaultBanner = 'true';
    banner.textContent = t(
      'Device storage is not Keystore-backed yet — keys live in app preferences.',
    );
    section.append(banner);
  }
  return section;
}

/**
 * Wire SAVE/REMOVE buttons in an editable vault section. Buttons are wired
 * directly (no delegation), and a successful write/remove updates its own
 * row in place — presence text, REMOVE visibility, cleared input — so no
 * re-render (and no backend-URL edit loss) is needed. Vault errors are
 * sanitized by the vault itself (they name only the key id).
 * @param {{ section: HTMLElement|null, vault: { writeKey: Function, removeKey: Function, keyStatus: Function }|null, say?: Function, onChanged?: Function|null }} options Section, vault, status-line hook, and post-change hook.
 * @returns {void}
 */
export function wireVaultKeySection({
  section,
  vault,
  say = () => {},
  onChanged = null,
} = {}) {
  if (!section || !vault) return;
  const sayIt = (text) => {
    try {
      say(text);
    } catch {
      // A status line is a nicety; the write already landed or failed loudly.
    }
  };
  const rowFor = (id) =>
    section.querySelector(`section[data-key-id="vault:${id}"]`);
  const syncRow = (id, set) => {
    const row = rowFor(id);
    if (!row) return;
    row.dataset.set = String(Boolean(set));
    const state = row.querySelector('[data-vault-state]');
    if (state) {
      state.textContent = set ? t('SET') : t('NOT SET');
      state.title = set
        ? t('Stored on this device only')
        : t('Not stored on this device');
    }
    const input = row.querySelector('input');
    if (input) input.value = '';
    const remove = row.querySelector('[data-vault-remove]');
    if (remove) remove.hidden = !set;
  };
  const changed = async () => {
    if (typeof onChanged !== 'function') return;
    try {
      onChanged(await vault.keyStatus());
    } catch {
      // Presence refresh is a nicety; the row already shows the new state.
    }
  };
  for (const save of section.querySelectorAll('[data-vault-save]')) {
    const id = save.dataset?.vaultSave;
    if (!id) continue;
    save.addEventListener?.('click', () => {
      void (async () => {
        const row = rowFor(id);
        const value = String(row?.querySelector('input')?.value ?? '').trim();
        if (!value) {
          sayIt('Paste a key first.');
          return;
        }
        sayIt('Saving…');
        try {
          await vault.writeKey(id, value);
        } catch (error) {
          sayIt(`Save failed: ${error?.message || error}`);
          return;
        }
        syncRow(id, true);
        sayIt(`${id} saved on this device.`);
        await changed();
      })();
    });
  }
  /** Show inline "Confirm?" text; second click within 3 s removes. */
  const pendingRemove = new Map();
  for (const remove of section.querySelectorAll('[data-vault-remove]')) {
    const id = remove.dataset?.vaultRemove;
    if (!id) continue;
    remove.addEventListener?.('click', () => {
      const wasPending = pendingRemove.get(id);
      if (wasPending) {
        clearTimeout(wasPending.timeout);
        pendingRemove.delete(id);
        void (async () => {
          sayIt('Removing…');
          try {
            await vault.removeKey(id);
          } catch (error) {
            sayIt(`Remove failed: ${error?.message || error}`);
            return;
          }
          syncRow(id, false);
          sayIt(`${id} removed from this device.`);
          await changed();
        })();
      } else {
        pendingRemove.set(id, {
          timeout: setTimeout(() => {
            pendingRemove.delete(id);
            remove.textContent = remove.dataset.originalText ?? t('Remove');
          }, 3000),
        });
        remove.dataset.originalText = remove.textContent;
        remove.textContent = t('Confirm?');
      }
    });
  }
}

/**
 * Render the Capacitor-only backend URL surface: the dev-server status fetch
 * cannot succeed inside the shell, so instead of removing Provider Settings
 * outright, show just the `GEV_API_BASE` field. Saving persists via the
 * injected Preferences-shaped store, mirrors to `localStorage` for the boot
 * seam, and reloads so services rebuild with the new endpoints.
 * @param {object} options
 * @param {Document} [options.documentRef] Document hosting the surface.
 * @param {HTMLElement} [options.chip] Setup chip button.
 * @param {HTMLElement} [options.root] Setup dialog root.
 * @param {{ get: Function, set: Function, remove: Function }} options.storage Injected Preferences-shaped store.
 * @param {() => void} [options.reload] Reload hook (defaults to page reload).
 * @param {Function} [options.readImpl] `readApiBase` override for tests.
 * @param {Function} [options.writeImpl] `writeApiBase` override for tests.
 * @param {Function} [options.setupVaultImpl] `readSetupVaultSnapshot` override for tests.
 * @returns {Promise<{ open: Function, close: Function, dispose: Function }|null>} Controls, or null when there is no surface to wire.
 */
export async function initCapacitorBackendSetup({
  documentRef = globalThis.document,
  chip = documentRef?.getElementById?.('key-setup-chip'),
  root = documentRef?.getElementById?.('key-setup'),
  storage,
  reload = () => globalThis.location?.reload?.(),
  readImpl = readApiBase,
  writeImpl = writeApiBase,
  setupVaultImpl = readSetupVaultSnapshot,
} = {}) {
  if (!chip || !root || !storage) return null;
  const current = await resolveBackendBase(storage, readImpl);
  const chipLabel = chip.querySelector?.('[data-key-setup-chip-label]') || chip;
  if (chipLabel) chipLabel.textContent = t('SET BACKEND');
  chip.title = t('Backend URL: the server this app talks to');
  chip.setAttribute?.(
    'aria-label',
    t('Backend URL: the server this app talks to'),
  );
  chip.hidden = false;
  const rowsHost = root.querySelector?.('[data-key-setup-rows]');
  const applyButton = root.querySelector?.('[data-key-setup-apply]');
  const closeButton = root.querySelector?.('[data-key-setup-close]');
  const statusLine = root.querySelector?.('[data-key-setup-status]');
  const defaultStatusText = statusLine?.textContent || '';
  if (rowsHost) {
    rowsHost.textContent = '';
    rowsHost.append(buildBackendUrlRow(documentRef, current));
    // Editable per-key vault rows ride along: presence plus SAVE/REMOVE on
    // the writable vault (secure store when it loads, bannered Preferences
    // fallback otherwise). Values are write-only and never shown.
    try {
      const setup = await setupVaultImpl(storage);
      if (setup?.snapshot) {
        const section = buildVaultKeySection(documentRef, setup.snapshot);
        rowsHost.append(section);
        wireVaultKeySection({
          section,
          vault: setup.vault,
          say: (text) => {
            if (statusLine) statusLine.textContent = text;
          },
        });
      }
    } catch {
      // Presence is a nicety; the backend field must still render.
    }
  }
  let open = false;
  let busy = false;
  const say = (text) => {
    if (statusLine) statusLine.textContent = text;
  };
  const visible = () =>
    root.isConnected &&
    root.classList.contains('visible') &&
    root.getClientRects().length > 0;
  const keyboard = createSurfaceKeyboard({
    root,
    documentRef,
    isActive: () => open && visible(),
    onEscape: () => close(),
  });
  const openDialog = () => {
    if (open) return;
    open = true;
    keyboard.activate();
    root.hidden = false;
    globalThis.requestAnimationFrame?.(() => {
      if (!open) return;
      root.classList.add('visible');
      root.querySelector('input')?.focus?.({ preventScroll: true });
    });
  };
  const close = () => {
    if (!open) return;
    open = false;
    root.classList.remove('visible');
    const hide = () => {
      if (!open) root.hidden = true;
    };
    root.addEventListener('transitionend', hide, { once: true });
    globalThis.setTimeout?.(hide, 400);
    if (statusLine) statusLine.textContent = defaultStatusText;
    keyboard.deactivate({ restoreFocus: true });
  };
  const onApply = async () => {
    if (busy) return;
    const input = root.querySelector?.(
      `input[data-env-var="${API_BASE_STORAGE_KEY}"]`,
    );
    const value = String(input?.value ?? '').trim();
    busy = true;
    applyButton?.setAttribute?.('aria-disabled', 'true');
    say(t('Saving…'));
    try {
      await writeImpl(storage, value);
      mirrorApiBaseToLocalStorage(resolveApiBase(value));
      say(t('Backend saved — reloading against it.'));
      reload();
    } catch (error) {
      say(t('Save failed: {error}', { error: error?.message || error }));
    } finally {
      busy = false;
      applyButton?.setAttribute?.('aria-disabled', 'false');
    }
  };
  chip.addEventListener?.('click', openDialog);
  closeButton?.addEventListener?.('click', close);
  applyButton?.addEventListener?.('click', onApply);
  say(
    defaultStatusText ||
      t('Set the server URL, save, and the app reloads against it.'),
  );
  const dispose = () => {
    open = false;
    keyboard.destroy?.();
    chip.removeEventListener?.('click', openDialog);
    closeButton?.removeEventListener?.('click', close);
    applyButton?.removeEventListener?.('click', onApply);
  };
  return { open: openDialog, close, dispose };
}

/** Wire the dev-only setup surface; unavailable endpoints remove it entirely. */
export async function initKeySetup({
  documentRef = globalThis.document,
  fetchImpl,
  signal,
  apiBaseStorage = null,
  reloadImpl = null,
  store = useProviderSettingsStore(applicationPinia()),
} = {}) {
  const root = documentRef?.getElementById?.('key-setup');
  if (!root || store.controls) return null;
  const lifetime = new AbortController();
  const doFetch = fetchImpl || globalThis.fetch?.bind(globalThis);
  let disposed = false;
  // Pasted keys live only here until Save.
  const fields = {};
  const state = {
    available: null,
    ready: false,
    chip: null,
    dialog: { hidden: true, visible: false },
    rows: [],
    // Bumped by a save: the rows render afresh, so no field keeps a key.
    generation: 0,
    fields,
    status: null,
    // Counts messages, so the live region announces a repeated one again.
    statusSeq: 0,
    saving: null,
    auth: { mode: readStoredCloudVoiceAuthMode(), busy: false },
  };
  const publish = () => {
    if (store.controls !== controls) return;
    store.publish({
      ...state,
      chip: state.chip && { ...state.chip },
      dialog: { ...state.dialog },
      fields: { ...fields },
      auth: { ...state.auth },
    });
  };
  const destroy = () => {
    if (disposed) return;
    disposed = true;
    offLocale();
    lifetime.abort();
    signal?.removeEventListener('abort', destroy);
    open = false;
    keyboard.destroy();
    state.available = false;
    state.ready = false;
    publish();
    if (store.controls === controls) store.connect(null);
  };

  let status = null;
  let busy = false;
  let open = false;

  // Capacitor only: the device backend URL and where it persists. Both
  // stay null on the web, which never shows the backend row.
  let backendBase = null;
  let backendStorage = null;
  let refreshChatGpt = null;
  const reloadPage = reloadImpl ?? (() => globalThis.location?.reload?.());

  const render = (nextStatus) => {
    if (disposed) return;
    status = nextStatus;
    const label = keySetupChipLabel(status);
    // Fully powered is the owner's clean screen: the chip retires. The dialog
    // stays reachable this session (and via ?setup=1) to swap or verify keys.
    state.chip = {
      label,
      title: t('Project keys: {status}', { status: label }),
      hidden: status.setCount >= status.total,
    };
    state.rows = (status.keys || []).map(presentRow);
    state.auth = { ...state.auth, mode: readStoredCloudVoiceAuthMode() };
    publish();
  };

  // The chip and rows are translated here; show them again in a new locale.
  const offLocale = onLocaleChange(() => {
    if (status) render(status);
  });

  const visible = () =>
    root.isConnected &&
    root.classList.contains('visible') &&
    root.getClientRects().length > 0;

  const keyboard = createSurfaceKeyboard({
    root,
    documentRef,
    isActive: () => open && visible(),
    onEscape: () => close(),
  });

  const openDialog = () => {
    if (disposed || open || !state.ready) return;
    open = true;
    void refreshChatGpt?.();
    keyboard.activate();
    state.dialog = { hidden: false, visible: false };
    publish();
    // The frame runs after Vue shows the dialog, so the fade starts from it.
    globalThis.requestAnimationFrame?.(() => {
      if (!open) return;
      state.dialog = { hidden: false, visible: true };
      publish();
      // The fields are already rendered; focus after Vue applies the class.
      Promise.resolve().then(() => {
        if (open) root.querySelector('input')?.focus?.({ preventScroll: true });
      });
    });
  };

  const hideIfClosed = () => {
    if (open || disposed || state.dialog.hidden) return;
    state.dialog = { hidden: true, visible: false };
    publish();
  };

  const close = () => {
    if (!open) return;
    open = false;
    state.dialog = { hidden: false, visible: false };
    state.status = null;
    publish();
    globalThis.setTimeout?.(hideIfClosed, 400);
    keyboard.deactivate({ restoreFocus: true });
  };

  const say = (text) => {
    state.status = text;
    state.statusSeq += 1;
    publish();
  };

  const syncAuth = (busyNow = state.auth.busy) => {
    state.auth = { mode: readStoredCloudVoiceAuthMode(), busy: busyNow };
    publish();
  };

  const storeLabel = () =>
    status?.store === 'pinokio-environment'
      ? t('your app configuration')
      : t('your local .env');

  // doneMessageKey names the whole saved/removed sentence; the storage
  // destination is interpolated so the {store} phrase stays one spelling.
  const submitUpdates = async (updates, doneMessageKey) => {
    if (disposed || busy) return;
    const googleWasUnset = !status?.keys?.find(
      (key) => key.id === 'google-maps',
    )?.set;
    busy = true;
    state.saving = true;
    say(t('Saving…'));
    try {
      const response = await doFetch('/api/setup/keys', {
        method: 'POST',
        signal: lifetime.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      const payload = await response.json().catch(() => ({}));
      if (disposed) return;
      if (!response.ok || !payload.ok) {
        say(saveRefusalText(payload, response.status));
        return;
      }
      for (const envVar of Object.keys(fields)) delete fields[envVar];
      state.generation += 1;
      render(payload.status);
      if (googleWasUnset && payload.saved?.includes('GOOGLE_MAPS_API_KEY')) {
        const strip = () => {
          try {
            const next = stripKeylessBasemapFromHash(
              globalThis.location?.hash?.slice(1) || '',
            );
            if (next !== null)
              globalThis.history?.replaceState?.(
                null,
                '',
                new URL(`#${next}`, globalThis.location.href).href,
              );
          } catch {
            // Continuity is a nicety, never a blocker.
          }
        };
        strip();
        // The live share writer may re-serialize the still-OSM stack before
        // the restart's reload lands, so strip again at the door.
        globalThis.addEventListener?.('pagehide', strip, {
          once: true,
          signal: lifetime.signal,
        });
      }
      say(t(doneMessageKey, { store: storeLabel() }));
    } catch (error) {
      say(
        t('Save failed: {detail}', {
          detail: error?.message || error,
        }),
      );
    } finally {
      busy = false;
      state.saving = false;
      publish();
    }
  };

  const apply = async () => {
    if (disposed || busy) return;
    // The backend URL never leaves the device: it is persisted on-device and
    // excluded from the server POST even if a status payload ever carries it.
    const backendInput =
      backendBase !== null
        ? root.querySelector(`input[data-env-var="${API_BASE_STORAGE_KEY}"]`)
        : null;
    const backendRaw = backendInput
      ? String(backendInput.value ?? '').trim()
      : null;
    const updates = collectKeyUpdates(
      Object.entries(fields)
        .filter(([envVar]) => envVar !== API_BASE_STORAGE_KEY)
        .map(([envVar, value]) => ({ envVar, value })),
    );
    const backendChanged =
      backendRaw !== null && resolveApiBase(backendRaw) !== backendBase;
    if (!Object.keys(updates).length && !backendChanged) {
      say(t('Paste at least one key first.'));
      return;
    }
    if (backendChanged) {
      // Device state first: a later server restart reloads the page, and the
      // boot seam must already see the mirrored base when that happens.
      try {
        await writeApiBase(backendStorage, backendRaw);
        mirrorApiBaseToLocalStorage(resolveApiBase(backendRaw));
        backendBase = resolveApiBase(backendRaw);
      } catch (error) {
        say(
          t('Backend save failed: {error}', {
            error: error?.message || error,
          }),
        );
        return;
      }
    }
    if (!Object.keys(updates).length) {
      say(t('Backend saved — reloading against it.'));
      reloadPage();
      return;
    }
    await submitUpdates(
      updates,
      msg('Saved to {store}. Restarting — this page reloads itself.'),
    );
  };

  const remove = (envVars) => {
    if (disposed || busy) return;
    if (!Array.isArray(envVars) || !envVars.length) return;
    // Removal is destructive and — behind a framing defense that should already
    // stop it — a clickjack target. A confirm turns a single aligned click into
    // a deliberate two-step the lure cannot pre-satisfy.
    const ok =
      typeof globalThis.confirm !== 'function' ||
      globalThis.confirm(t('Remove this key from your saved configuration?'));
    if (!ok) return;
    void submitUpdates(
      Object.fromEntries(envVars.map((name) => [name, null])),
      msg('Removed from {store}. Restarting — this page reloads itself.'),
    );
  };

  const toggleAuth = async () => {
    if (disposed || state.auth.busy) return;
    const current = readStoredCloudVoiceAuthMode();
    if (current === 'oauth') {
      writeStoredCloudVoiceAuthMode('api-key');
      syncAuth();
      say(t('Cloud voice will use OPENAI_API_KEY on the next session.'));
      return;
    }
    syncAuth(true);
    say(t('Checking local ChatGPT OAuth sign-in…'));
    try {
      const response = await doFetch('/api/realtime/oauth-status', {
        cache: 'no-store',
        signal: lifetime.signal,
      });
      const payload = await response.json().catch(() => ({}));
      if (lifetime.signal.aborted) return;
      if (!response.ok)
        throw oauthCheckError(
          payload.error,
          t('Could not check ChatGPT sign-in.'),
        );
      if (payload.available) {
        writeStoredCloudVoiceAuthMode('oauth');
        syncAuth();
        say(
          t(
            'ChatGPT OAuth selected for cloud voice. Your API key stays saved and available.',
          ),
        );
        return;
      }

      say(
        payload.code === 'CODEX_OAUTH_REAUTH_REQUIRED'
          ? t('ChatGPT sign-in expired. Opening sign-in again…')
          : t('Opening ChatGPT sign-in in your browser…'),
      );
      const loginResponse = await doFetch('/api/realtime/oauth-login', {
        method: 'POST',
        cache: 'no-store',
        signal: lifetime.signal,
      });
      const loginPayload = await loginResponse.json().catch(() => ({}));
      if (lifetime.signal.aborted) return;
      if (!loginResponse.ok) {
        say(
          loginPayload.error ||
            payload.error ||
            t('Could not start ChatGPT sign-in on this machine.'),
        );
        return;
      }
      if (loginPayload.available) {
        writeStoredCloudVoiceAuthMode('oauth');
        syncAuth();
        say(
          t(
            'ChatGPT OAuth selected for cloud voice. Your API key stays saved and available.',
          ),
        );
        return;
      }

      say(
        t('Finish ChatGPT sign-in in the browser. Waiting for it to complete…'),
      );
      const available = await waitForChatGptOAuth({
        fetchImpl: doFetch,
        signal: lifetime.signal,
      });
      if (lifetime.signal.aborted) return;
      if (!available) {
        say(
          t('ChatGPT sign-in timed out. Click {button} to try again.', {
            button: t('USE CHATGPT OAUTH'),
          }),
        );
        return;
      }
      writeStoredCloudVoiceAuthMode('oauth');
      syncAuth();
      say(
        t(
          'ChatGPT sign-in complete. OAuth will be used for the next cloud voice session.',
        ),
      );
    } catch (error) {
      if (lifetime.signal.aborted) return;
      say(oauthCheckFailureText(error));
    } finally {
      if (!disposed) syncAuth(false);
    }
  };

  const controls = {
    open: openDialog,
    close,
    apply,
    remove,
    toggleAuth: () => void toggleAuth(),
    setField(envVar, value) {
      fields[envVar] = String(value ?? '');
      publish();
    },
    transitionEnd: hideIfClosed,
  };
  store.connect(controls);
  publish();

  if (signal?.aborted) {
    destroy();
    return null;
  }
  signal?.addEventListener('abort', destroy, { once: true });

  // Under Capacitor the backend URL and the on-device key vault ride after
  // the server key rows, appended outside Vue's row list. Web never takes
  // this branch, so its dialog is unchanged.
  if (isCapacitorHost(documentRef?.defaultView ?? globalThis.window)) {
    try {
      const rowsHost = root.querySelector('[data-key-setup-rows]');
      const storage = apiBaseStorage ?? (await loadDefaultCapacitorStorage());
      const base = await resolveBackendBase(storage);
      if (disposed) return null;
      if (rowsHost && storage) {
        rowsHost.append(buildBackendUrlRow(documentRef, base));
        backendStorage = storage;
        backendBase = base;
        try {
          const setup = await readSetupVaultSnapshot(storage);
          if (setup?.snapshot) {
            const section = buildVaultKeySection(documentRef, setup.snapshot);
            rowsHost.append(section);
            wireVaultKeySection({ section, vault: setup.vault, say });
          }
        } catch {
          // Presence is a nicety; the backend field must still render.
        }
        try {
          const { loadChatGptLogin } = await import('./mobile/chatgptLogin.js');
          const login = await loadChatGptLogin();
          if (login) {
            const { buildChatGptSection } =
              await import('./mobile/chatgptSection.js');
            const chatGpt = await buildChatGptSection({
              documentRef,
              login,
              say,
            });
            refreshChatGpt = chatGpt.refresh;
            rowsHost.prepend(chatGpt.section);
          }
        } catch {
          // The key rows still work without the sign-in.
        }
        let licenseText = '';
        try {
          licenseText = (await import('./mobile/aboutLicense.js')).default;
        } catch {
          // Credit text still renders; only the full license block is skipped.
        }
        rowsHost.append(buildAboutSection(documentRef, licenseText));
      }
    } catch {
      backendBase = null;
    }
    if (disposed) return null;
  }

  try {
    const response = await doFetch('/api/setup/status', {
      cache: 'no-store',
      signal: lifetime.signal,
    });
    if (!response.ok) throw new Error(String(response.status));
    status = await response.json();
    if (disposed) return null;
  } catch {
    if (disposed) return null;
    // Capacitor has no dev server to answer: keep the backend URL and the
    // vault rows instead of removing Provider Settings.
    if (backendBase !== null) {
      state.chip = {
        label: t('SET BACKEND'),
        title: t('Backend URL: the server this app talks to'),
        hidden: false,
      };
      state.available = true;
      state.ready = true;
      publish();
      return { open: openDialog, close, render, destroy };
    }
    // Prod build or non-loopback visitor: the surface cannot function, so it
    // does not exist. (The README covers .env for headless/self-host setups.)
    destroy();
    return null;
  }

  state.available = true;
  state.ready = true;
  render(status);

  // Re-entry for a fully-keyed setup, demos, and support: ?setup=1 opens the
  // dialog even though the chip has retired.
  try {
    if (
      new URLSearchParams(globalThis.location?.search || '').get('setup') ===
      '1'
    )
      openDialog();
  } catch {
    // An unparsable location never blocks init.
  }

  return { open: openDialog, close, render, destroy };
}
