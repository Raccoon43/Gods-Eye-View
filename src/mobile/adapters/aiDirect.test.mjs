import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiFetchShim, installAiFetchShim } from './aiDirect.js';

const reply = (status, body, headers = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

function harness(answer, keys = { OPENAI_API_KEY: 'sk-test', GEMINI_API_KEY: 'g-test' }) {
  const calls = [];
  const shim = createAiFetchShim({
    fetchImpl: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return answer(url);
    },
    getKey: async (id) => keys[id] ?? null,
  });
  return { calls, shim };
}

const post = (body) => ({ method: 'POST', body: JSON.stringify(body) });

test('other requests are left to the real fetch', () => {
  const { shim } = harness(() => reply(200, {}));
  assert.equal(shim('/api/flights', { method: 'GET' }), null);
  assert.equal(shim('https://api.openai.com/api/openai/chat', post({})), null);
  assert.equal(shim('/api/openai/chat', { method: 'GET' }), null);
});

test('OpenAI chat calls the provider with the vault key and returns the parsed turn', async () => {
  const { calls, shim } = harness(() =>
    reply(200, {
      choices: [{ message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    }),
  );
  const response = await shim('/api/openai/chat', post({ messages: [{ role: 'user', content: 'Hi' }] }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(JSON.stringify(data).includes('Hello'));
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test');
});

test('Gemini chat sends the key header and returns the model turn', async () => {
  const { calls, shim } = harness(() =>
    reply(200, { candidates: [{ content: { role: 'model', parts: [{ text: 'Hi there' }] }, finishReason: 'STOP' }] }),
  );
  const response = await shim(
    '/api/gemini/chat',
    post({ contents: [{ role: 'user', parts: [{ text: 'Hello' }] }] }),
  );
  assert.equal(response.status, 200);
  assert.ok(JSON.stringify(await response.json()).includes('Hi there'));
  assert.match(calls[0].url, /generativelanguage\.googleapis\.com/);
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'g-test');
});

test('a missing key answers API_KEY_MISSING without calling the provider', async () => {
  const { calls, shim } = harness(() => reply(200, {}), {});
  const response = await shim('/api/openai/chat', post({ messages: [{ role: 'user', content: 'Hi' }] }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'API_KEY_MISSING');
  assert.equal(calls.length, 0);
});

test('a rejected key maps to API_KEY_REJECTED', async () => {
  const { shim } = harness(() => reply(401, { error: {} }));
  const rejected = await shim('/api/openai/chat', post({ messages: [{ role: 'user', content: 'Hi' }] }));
  assert.equal(rejected.status, 502);
  assert.equal((await rejected.json()).code, 'API_KEY_REJECTED');
});

test('the Realtime token is minted with the session and tier headers', async () => {
  const { calls, shim } = harness(() => reply(200, { value: 'ek_1', expires_at: 1 }));
  const response = await shim('/api/realtime/token?tier=mini', { method: 'GET' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).value, 'ek_1');
  assert.ok(response.headers.get('X-GEV-Voice-Tier'));
  assert.equal(calls[0].url, 'https://api.openai.com/v1/realtime/client_secrets');
  assert.equal(calls[0].body.session.model, response.headers.get('X-GEV-Voice-Model'));
  assert.ok(calls[0].body.session.tools.length > 0);
  assert.doesNotMatch(JSON.stringify(calls[0].body.session.tools), /\\\\[pP]\{/);
});

test('an empty OpenAI balance maps to QUOTA_EXCEEDED', async () => {
  const { shim } = harness(() =>
    reply(429, { error: { type: 'insufficient_quota', code: 'credit_balance_exhausted' } }),
  );
  const response = await shim('/api/openai/chat', post({ messages: [{ role: 'user', content: 'Hi' }] }));
  assert.equal((await response.json()).code, 'QUOTA_EXCEEDED');
});

test('the Gemini token is minted and returned with its config', async () => {
  const { calls, shim } = harness(() => reply(200, { name: 'auth_tokens/abc' }));
  const response = await shim('/api/gemini/token', post({ inputMode: 'push-to-talk' }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.token, 'auth_tokens/abc');
  assert.match(data.websocketUrl, /^wss:\/\//);
  assert.equal(calls[0].body.uses, 1);
  assert.equal(calls[0].body.bidiGenerateContentSetup.model, `models/${data.model}`);
});

test('the installed fetch routes AI calls only on a native shell and keeps bridge re-patches', async () => {
  const seen = [];
  const globalRef = { fetch: async (url) => (seen.push(['first', url]), reply(200, {})) };
  installAiFetchShim({ globalRef, getKey: async () => null });
  await globalRef.fetch('/api/openai/chat', post({}));
  assert.deepEqual(seen, [['first', '/api/openai/chat']]);
  globalRef.Capacitor = { isNativePlatform: () => true };
  globalRef.fetch = async (url) => (seen.push(['bridge', url]), reply(200, {}));
  const response = await globalRef.fetch('/api/openai/chat', post({}));
  assert.equal(response.status, 503);
  await globalRef.fetch('/api/flights');
  assert.deepEqual(seen.at(-1), ['bridge', '/api/flights']);
});
