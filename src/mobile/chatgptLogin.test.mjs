import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatGptLogin } from './chatgptLogin.js';

const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
  true,
  ['sign', 'verify'],
);
const jwk = {
  ...(await crypto.subtle.exportKey('jwk', publicKey)),
  kid: 'k1',
};
const part = (value) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');
async function idToken(claims) {
  const signed = `${part({ alg: 'RS256', kid: 'k1' })}.${part(claims)}`;
  const signature = await crypto.subtle.sign(
    RSA,
    privateKey,
    Buffer.from(signed),
  );
  return `${signed}.${Buffer.from(signature).toString('base64url')}`;
}

const PLAN =
  'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';

/** A phone with an empty vault, a browser that signs in, and OpenAI's token endpoint. */
function phone({ answer = {}, claims = {}, scope = PLAN } = {}) {
  const world = {
    now: 1_800_000_000_000,
    saved: new Map(),
    posts: [],
    opened: null,
    signedIn: null,
    renew: () => ({ status: 200 }),
    revokeStatus: 200,
    claims,
  };
  let issued = 0;
  const tokens = () => ({
    access_token: `access-${++issued}`,
    refresh_token: `refresh-${issued}`,
    expires_in: 3600,
    scope,
  });
  world.store = {
    get: async ({ key }) => ({ value: world.saved.get(key) ?? null }),
    set: async ({ key, value }) => void world.saved.set(key, value),
  };
  world.login = createChatGptLogin({
    now: () => world.now,
    onChange: (value) => {
      world.signedIn = value;
    },
    store: world.store,
    browser: {
      listen: async () => ({ port: 4321 }),
      authorize: async ({ url, state }) => {
        world.opened = new URL(url).searchParams;
        const query = { code: 'c1', state, client_id: 'oaiapp_1', ...answer };
        return { query: new URLSearchParams(query).toString() };
      },
    },
    fetchImpl: async (url, init) => {
      if (url.endsWith('/jwks.json')) return Response.json({ keys: [jwk] });
      const fields = Object.fromEntries(new URLSearchParams(init.body));
      world.posts.push(fields);
      if (url.endsWith('/revoke'))
        return new Response(null, { status: world.revokeStatus });
      if (fields.grant_type === 'refresh_token') {
        const { status, error } = await world.renew();
        return Response.json(error ? { error } : tokens(), { status });
      }
      return Response.json({
        ...tokens(),
        id_token: await idToken({
          iss: 'https://auth.openai.com',
          aud: fields.client_id,
          sub: 'user-1',
          email: 'a@example.com',
          nonce: world.opened.get('nonce'),
          exp: world.now / 1000 + 300,
          ...world.claims,
        }),
      });
    },
  });
  world.record = () => JSON.parse(world.saved.get('CHATGPT_LOGIN') ?? '{}');
  return world;
}

test('a first sign-in registers the phone, proves the code and saves the account', async () => {
  const world = phone();
  assert.equal(await world.login.accessToken(), null);
  await world.login.signIn();
  assert.equal(world.opened.get('client_id'), 'dynamic_agent_client');
  assert.equal(world.opened.get('scope'), PLAN);
  assert.equal(
    world.opened.get('redirect_uri'),
    'http://127.0.0.1:4321/auth/callback',
  );
  assert.match(
    world.opened.get('ext_agent_host_id'),
    /^urn:uuid:[0-9a-f-]{36}$/,
  );
  const [exchange] = world.posts;
  assert.equal(exchange.client_id, 'oaiapp_1');
  const challenge = await crypto.subtle.digest(
    'SHA-256',
    Buffer.from(exchange.code_verifier),
  );
  assert.equal(
    world.opened.get('code_challenge'),
    Buffer.from(challenge).toString('base64url'),
  );
  assert.deepEqual(await world.login.accessToken(), {
    token: 'access-1',
    account: 'oaiapp_1',
  });
  assert.equal(world.signedIn, true);
  assert.equal((await world.login.status()).email, 'a@example.com');
});

for (const [name, claims] of [
  ['another nonce', { nonce: 'replayed' }],
  ['another app', { aud: 'oaiapp_2' }],
  ['another issuer', { iss: 'https://example.com' }],
  ['an old date', { exp: 1 }],
])
  test(`an identity with ${name} is refused and no token is kept`, async () => {
    const world = phone({ claims });
    await assert.rejects(world.login.signIn(), { code: 'FAILED' });
    assert.equal(world.record().accessToken, undefined);
    assert.equal(await world.login.accessToken(), null);
  });

test('a sign-in without plan use is ended, and the next one asks again', async () => {
  const world = phone({ scope: 'openid profile email offline_access' });
  await assert.rejects(world.login.signIn(), { code: 'DECLINED' });
  assert.equal(world.posts.at(-1).token, 'refresh-1');
  assert.equal(await world.login.accessToken(), null);
  await assert.rejects(world.login.signIn(), { code: 'DECLINED' });
  assert.equal(world.opened.get('client_id'), 'oaiapp_1');
  assert.equal(world.opened.get('prompt'), 'consent');
});

test('saying no in the browser is reported as such', async () => {
  const world = phone({ answer: { error: 'access_denied' } });
  await assert.rejects(world.login.signIn(), { code: 'DECLINED' });
  assert.equal(world.posts.length, 0);
});

test('the install keeps one name, even when its first sign-in is given up', async () => {
  const world = phone({ answer: { error: 'access_denied' } });
  await assert.rejects(world.login.signIn(), { code: 'DECLINED' });
  const { hostId } = world.record();
  assert.equal(world.opened.get('ext_agent_host_id'), hostId);
  await assert.rejects(world.login.signIn(), { code: 'DECLINED' });
  assert.equal(world.opened.get('ext_agent_host_id'), hostId);
});

test('storage that cannot be read is an error, not "signed out"', async () => {
  const world = phone();
  await world.login.signIn();
  const { get } = world.store;
  world.store.get = async () => {
    throw new Error('keystore');
  };
  // Null would make chat go on with the paid API key.
  await assert.rejects(world.login.accessToken(), /keystore/);
  assert.equal((await world.login.status()).signedIn, false);
  world.store.get = get;
  assert.equal((await world.login.accessToken()).token, 'access-1');
});

test('two requests at once renew an old token only once', async () => {
  const world = phone();
  await world.login.signIn();
  world.now += 3600_000;
  const both = await Promise.all([
    world.login.accessToken(),
    world.login.accessToken(),
  ]);
  assert.deepEqual(
    both.map(({ token }) => token),
    ['access-2', 'access-2'],
  );
  assert.equal(world.record().refreshToken, 'refresh-2');
  // OpenAI refused a token that still looked fresh.
  const renewed = await world.login.accessToken({ rejected: 'access-2' });
  assert.equal(renewed.token, 'access-3');
});

test('an ended session asks to sign in again; a network fault keeps the sign-in', async () => {
  const world = phone();
  await world.login.signIn();
  world.now += 3600_000;
  world.renew = () => {
    throw new TypeError('offline');
  };
  await assert.rejects(world.login.accessToken(), TypeError);
  assert.equal(world.record().refreshToken, 'refresh-1');
  world.renew = () => ({ status: 400, error: 'invalid_grant' });
  await assert.rejects(world.login.accessToken(), { code: 'SIGN_IN_AGAIN' });
  // It stays ended, also after a new attempt that fails: the API key must not
  // step in unnoticed.
  world.claims = { nonce: 'replayed' };
  await assert.rejects(world.login.signIn(), { code: 'FAILED' });
  await assert.rejects(world.login.accessToken(), { code: 'SIGN_IN_AGAIN' });
  assert.equal((await world.login.status()).ended, true);
  // Chat still belongs to ChatGPT, so it asks to sign in again.
  assert.equal(world.signedIn, true);
  world.claims = {};
  await world.login.signIn();
  assert.equal((await world.login.status()).ended, false);
});

test('signing out ends the session at OpenAI and keeps only the registration', async () => {
  const world = phone();
  await world.login.signIn();
  assert.equal(await world.login.signOut(), true);
  assert.equal(world.posts.at(-1).token, 'refresh-1');
  const { hostId, ...rest } = world.record();
  assert.ok(hostId);
  assert.deepEqual(rest, {
    clientId: 'oaiapp_1',
    subject: 'user-1',
    email: 'a@example.com',
  });
  assert.equal(world.signedIn, false);
  await world.login.signIn();
  assert.equal(world.opened.get('client_id'), 'oaiapp_1');
  assert.equal(world.opened.get('ext_agent_host_id'), hostId);
  world.revokeStatus = 503;
  assert.equal(await world.login.signOut(), false);
  assert.equal(world.record().refreshToken, undefined);
});
