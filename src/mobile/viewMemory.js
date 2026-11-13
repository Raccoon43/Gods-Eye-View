import { isCapacitorNative } from './sourcePolicy.js';

/**
 * The app restarts on a bare `https://localhost/`, so the share hash that
 * carries the view and enabled layers is lost on every launch. On-device,
 * remember the last hash the app wrote and put it back before boot when the
 * launch has none. The web build keeps its address-only behavior.
 *
 * @module mobile/viewMemory
 */

export const VIEW_MEMORY_KEY = 'worldview.lastViewHash';

export function installViewMemory({
  native = isCapacitorNative(),
  storage = globalThis.localStorage,
  win = globalThis.window,
} = {}) {
  if (!native || !storage || !win?.history || !win.location) return false;
  try {
    const saved = storage.getItem(VIEW_MEMORY_KEY);
    if (saved && !win.location.hash && win.location.pathname === '/') {
      win.history.replaceState(null, '', `/#${saved}`);
    }
  } catch {
    // Storage blocked: launch with defaults.
  }
  const replace = win.history.replaceState.bind(win.history);
  win.history.replaceState = function rememberingReplaceState(
    data,
    unused,
    url,
  ) {
    replace(data, unused, url);
    try {
      const hash = win.location.hash.slice(1);
      if (hash) storage.setItem(VIEW_MEMORY_KEY, hash);
    } catch {
      // Storage blocked: the view just will not survive a restart.
    }
  };
  return true;
}
