import test from 'node:test';
import assert from 'node:assert/strict';
import { installViewMemory, VIEW_MEMORY_KEY } from './viewMemory.js';

function fakeWindow(href) {
  const location = new URL(href);
  return {
    location,
    history: {
      replaceState(_data, _unused, url) {
        const next = new URL(url, location.href);
        location.hash = next.hash;
        location.pathname = next.pathname;
      },
    },
  };
}

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), map };
}

test('a bare native launch restores the saved view, later writes are remembered', () => {
  const win = fakeWindow('https://localhost/');
  const storage = fakeStorage({ [VIEW_MEMORY_KEY]: 'v=2&l=a.b' });
  assert.equal(installViewMemory({ native: true, storage, win }), true);
  assert.equal(win.location.hash, '#v=2&l=a.b');
  win.history.replaceState(null, '', 'https://localhost/#v=2&l=c');
  assert.equal(storage.map.get(VIEW_MEMORY_KEY), 'v=2&l=c');
});

test('an explicit hash wins over the saved view', () => {
  const win = fakeWindow('https://localhost/#v=2&l=x');
  const storage = fakeStorage({ [VIEW_MEMORY_KEY]: 'v=2&l=a.b' });
  installViewMemory({ native: true, storage, win });
  assert.equal(win.location.hash, '#v=2&l=x');
});

test('web build is untouched', () => {
  const win = fakeWindow('http://localhost:5173/');
  const original = win.history.replaceState;
  assert.equal(installViewMemory({ native: false, storage: fakeStorage(), win }), false);
  assert.equal(win.history.replaceState, original);
});
