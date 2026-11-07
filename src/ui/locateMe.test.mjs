import test from 'node:test';
import assert from 'node:assert/strict';
import { StyleManager } from './applicationShell.js';

/** Run _locateMe against a fake geolocation whose answers are given in order. */
async function locate(answers, permissionState) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let calls = 0;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      geolocation: {
        getCurrentPosition(ok, fail) {
          const answer = answers[calls++];
          if (answer) ok({ coords: answer });
          else fail({ code: 3 });
        },
      },
      permissions: { query: async () => ({ state: permissionState }) },
    },
  });
  const flights = [];
  const toasts = [];
  const shell = {
    _disposed: false,
    applyCameraState: (state) => flights.push(state),
    _showToast: (text) => toasts.push(text),
  };
  shell._locateMe = StyleManager.prototype._locateMe;
  try {
    shell._locateMe();
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    else delete globalThis.navigator;
  }
  return { calls, flights, toasts };
}

test('a first location request that fails is retried once permission is granted', async () => {
  const { calls, flights, toasts } = await locate(
    [null, { latitude: 1, longitude: 2 }],
    'granted',
  );
  assert.equal(calls, 2);
  assert.equal(flights.length, 1);
  assert.equal(flights[0].lat, 1);
  assert.deepEqual(toasts, []);
});

test('a denied location request shows the message without retrying', async () => {
  const { calls, flights, toasts } = await locate([null, null], 'denied');
  assert.equal(calls, 1);
  assert.equal(flights.length, 0);
  assert.equal(toasts.length, 1);
});

test('a granted request that fails twice shows the message once', async () => {
  const { calls, toasts } = await locate([null, null], 'granted');
  assert.equal(calls, 2);
  assert.equal(toasts.length, 1);
});
