/**
 * ChatGPT sign-in for the Android app, so typed chat can run on the user's own
 * ChatGPT account instead of an API key.
 *
 * This is OpenAI's sign-in for open-source apps that run on the user's device:
 * https://developers.openai.com/siwc/token-sharing-open-source/sign-in. It
 * needs no client secret: the first sign-in registers this install and returns
 * its client id. A paid or closed-source build has to ask OpenAI first.
 *
 * Tokens live only in the Keystore-backed store and are never logged. Voice is
 * not covered, because the plan answers text requests only.
 *
 * @module mobile/chatgptLogin
 */

import { registerPlugin } from '@capacitor/core';
import { writeStoredChatGptPlan } from '../voice/cloudVoiceAuth.js';
import { createDeviceFetch } from './deviceFetch.js';
import { isNativeCapacitorHost, loadSecureStore } from './secureStorage.js';

const ISSUER = 'https://auth.openai.com';
const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
const REVOKE_URL = `${ISSUER}/api/accounts/oauth/revoke`;
const KEYS_URL = `${ISSUER}/.well-known/jwks.json`;
const RESOURCE = 'https://api.openai.com/v1';
const CALLBACK_PATH = '/auth/callback';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
// Asks OpenAI to register this install; the answer carries its own client id.
const NEW_CLIENT = 'dynamic_agent_client';
const APP_NAME = 'Gods Eye View';
const RECORD = 'CHATGPT_LOGIN';
// Renew a little early, so a token does not run out on its way to OpenAI.
const RENEW_BEFORE_MS = 60_000;
const CLOCK_SLACK_MS = 60_000;
const SIGN_OUT_TIMEOUT_MS = 10_000;
// Answers that mean the saved sign-in is over, not that the network failed.
const ENDED = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);

const encoder = new TextEncoder();
const toBase64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const fromBase64url = (text) =>
  Uint8Array.from(
    atob(text.replaceAll('-', '+').replaceAll('_', '/')),
    (char) => char.charCodeAt(0),
  );
const randomText = () =>
  toBase64url(crypto.getRandomValues(new Uint8Array(32)));
const failure = (code, detail = '') =>
  Object.assign(new Error(`ChatGPT sign-in ${code} ${detail}`.trim()), {
    code,
  });

/**
 * What outlives a sign-out. Reusing the client id keeps the usage limits the
 * account set for this app; a new one would start without them.
 */
const registration = ({ hostId, clientId, subject, email, askAgain }) => ({
  hostId,
  clientId,
  subject,
  email,
  askAgain,
});

/**
 * Build the sign-in over its storage, browser and network.
 * @param {{ store: { get: Function, set: Function }, browser: { listen: Function, authorize: Function }, fetchImpl: Function, now?: () => number, onChange?: (chatBelongsToChatGpt: boolean) => void }} deps
 *   `store` must be the encrypted one; `browser` is the native BrowserLogin plugin.
 * @returns {{ status: Function, signIn: Function, signOut: Function, accessToken: Function }}
 */
export function createChatGptLogin({
  store,
  browser,
  fetchImpl,
  now = Date.now,
  onChange = writeStoredChatGptPlan,
}) {
  // One change at a time: a renewal replaces the refresh token, so two
  // renewals at once would end the sign-in.
  let queue = Promise.resolve();
  const serial = (task) => {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  };
  const load = async () =>
    JSON.parse((await store.get({ key: RECORD })).value) ?? {};
  // For showing and starting over; a broken record must not block either.
  const read = () => load().catch(() => ({}));
  const write = async (record) => {
    await store.set({ key: RECORD, value: JSON.stringify(record) });
    onChange(Boolean(record.refreshToken || record.ended));
  };
  const post = (url, fields, init) =>
    fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(fields).toString(),
      redirect: 'error',
      ...init,
    });

  async function requestTokens(fields) {
    const response = await post(TOKEN_URL, { ...fields, resource: RESOURCE });
    const data = await response.json().catch(() => null);
    const reason = data?.error?.code ?? data?.error;
    if (!response.ok)
      throw Object.assign(failure('FAILED', `${response.status} ${reason}`), {
        ended: ENDED.has(reason),
      });
    const { access_token: accessToken, expires_in: seconds } = data ?? {};
    if (!accessToken || !(seconds > 0)) throw failure('FAILED', 'tokens');
    return {
      idToken: data.id_token,
      scope: String(data.scope ?? ''),
      saved: {
        accessToken,
        refreshToken: data.refresh_token ?? fields.refresh_token,
        expiresAt: now() + seconds * 1000,
      },
    };
  }

  /** Who signed in, checked as OpenID Connect asks before it is trusted. */
  async function readIdentity(idToken, clientId, nonce) {
    const [head, body, signature] = String(idToken).split('.');
    const decode = (part) =>
      JSON.parse(new TextDecoder().decode(fromBase64url(part)));
    const { alg, kid } = decode(head);
    const claims = decode(body);
    const response = await fetchImpl(KEYS_URL, { redirect: 'error' });
    const { keys } = await response.json();
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey(
      'jwk',
      keys.find((item) => item.kid === kid),
      algorithm,
      false,
      ['verify'],
    );
    const genuine =
      alg === 'RS256' &&
      (await crypto.subtle.verify(
        algorithm,
        key,
        fromBase64url(signature),
        encoder.encode(`${head}.${body}`),
      ));
    if (
      !genuine ||
      claims.iss !== ISSUER ||
      ![claims.aud].flat().includes(clientId) ||
      claims.nonce !== nonce ||
      !(claims.exp * 1000 > now() - CLOCK_SLACK_MS) ||
      !claims.sub
    )
      throw failure('FAILED', 'identity');
    return claims;
  }

  /** End the renewable session at OpenAI. Resolves false when that is not certain. */
  const revoke = (refreshToken, clientId) =>
    post(
      REVOKE_URL,
      {
        token: refreshToken,
        token_type_hint: 'refresh_token',
        client_id: clientId,
      },
      { signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS) },
    ).then(
      (response) => response.ok,
      () => false,
    );

  return {
    /** @returns {Promise<{ signedIn: boolean, ended: boolean, known: boolean, email: string }>} Display state; never a token. */
    async status() {
      const { refreshToken, ended, clientId, email } = await read();
      return {
        signedIn: Boolean(refreshToken),
        ended: Boolean(ended),
        known: Boolean(clientId),
        email: email ?? '',
      };
    },

    /**
     * Sign in through the phone's browser. Rejects with a `code`: DECLINED,
     * UNFINISHED, NO_BROWSER, OTHER_ACCOUNT or FAILED.
     * shortcut: one saved account, keep a list when people switch between two.
     * @param {{ otherAccount?: boolean, message?: string }} [options] `message` is shown in the browser once it has answered.
     * @returns {Promise<void>}
     */
    async signIn({ otherAccount = false, message = '' } = {}) {
      const before = await read();
      if (!before.hostId) {
        // Names this install for good, so it is saved before OpenAI sees it.
        before.hostId = `urn:uuid:${crypto.randomUUID()}`;
        await serial(() => write(before));
      }
      // Until this attempt succeeds, an ended sign-in stays ended: the API key
      // must not step in unnoticed.
      const { hostId, ended } = before;
      const known = otherAccount ? {} : registration(before);
      const state = randomText();
      const nonce = randomText();
      const verifier = randomText();
      const challenge = await crypto.subtle.digest(
        'SHA-256',
        encoder.encode(verifier),
      );
      const { port } = await browser.listen();
      const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
      const url = new URL(AUTHORIZE_URL);
      url.search = new URLSearchParams({
        ...(known.clientId
          ? { client_id: known.clientId }
          : { client_id: NEW_CLIENT, agent_name_hint: APP_NAME }),
        ...(known.email ? { login_hint: known.email } : {}),
        ...(known.askAgain ? { prompt: 'consent' } : {}),
        ext_agent_host_id: hostId,
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: SCOPE,
        resource: RESOURCE,
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: toBase64url(new Uint8Array(challenge)),
      }).toString();
      const { query } = await browser.authorize({
        url: url.href,
        path: CALLBACK_PATH,
        state,
        message,
      });
      const answer = new URLSearchParams(query);
      const refusal = answer.get('error');
      if (refusal)
        throw failure(
          refusal === 'access_denied' ? 'DECLINED' : 'FAILED',
          refusal,
        );
      const code = answer.get('code');
      const clientId = answer.get('client_id') ?? known.clientId;
      if (
        !code ||
        !clientId ||
        clientId === NEW_CLIENT ||
        (known.clientId && clientId !== known.clientId)
      )
        throw failure('FAILED', 'registration');
      // Saved before the one-time code is spent, so a failed exchange does not
      // register this install a second time.
      await serial(() => write({ ...known, hostId, clientId, ended }));
      const tokens = await requestTokens({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      });
      const { sub, email } = await readIdentity(
        tokens.idToken,
        clientId,
        nonce,
      );
      if (known.subject && sub !== known.subject)
        throw failure('OTHER_ACCOUNT');
      const account = { hostId, clientId, subject: sub, email };
      if (!tokens.scope.split(' ').includes(PLAN_SCOPE)) {
        // Signed in, but without the plan this app would have nothing to use.
        if (tokens.saved.refreshToken)
          await revoke(tokens.saved.refreshToken, clientId);
        await serial(() => write({ ...account, askAgain: true, ended }));
        throw failure('DECLINED', 'plan');
      }
      if (!tokens.saved.refreshToken) throw failure('FAILED', 'tokens');
      await serial(() => write({ ...account, ...tokens.saved }));
    },

    /** @returns {Promise<boolean>} False when OpenAI could not be told; the phone forgets the tokens either way. */
    signOut: () =>
      serial(async () => {
        const record = await read();
        const told =
          !record.refreshToken ||
          (await revoke(record.refreshToken, record.clientId));
        await write(registration(record));
        return told;
      }),

    /**
     * A usable access token, renewed when it is about to run out.
     * @param {{ rejected?: string }} [options] A token OpenAI just refused, so it is renewed even if it looks fresh.
     * @returns {Promise<{ token: string, account: string }|null>} Null when nobody is signed in. Rejects with code SIGN_IN_AGAIN when the sign-in has ended.
     */
    accessToken: ({ rejected } = {}) =>
      serial(async () => {
        // Unreadable storage is an error, not "signed out": chat would go on
        // with the API key.
        const record = await load();
        if (record.ended) throw failure('SIGN_IN_AGAIN');
        if (!record.refreshToken) return null;
        const usable =
          record.accessToken !== rejected &&
          record.expiresAt - now() > RENEW_BEFORE_MS;
        if (usable)
          return { token: record.accessToken, account: record.clientId };
        try {
          const { saved } = await requestTokens({
            grant_type: 'refresh_token',
            client_id: record.clientId,
            refresh_token: record.refreshToken,
          });
          await write({ ...record, ...saved });
          return { token: saved.accessToken, account: record.clientId };
        } catch (error) {
          if (!error.ended) throw error;
          await write({ ...registration(record), ended: true });
          throw failure('SIGN_IN_AGAIN');
        }
      }),
  };
}

let shared = null;

/**
 * The app's one sign-in. Null outside the Android app, and on a phone without
 * encrypted storage: these tokens are never kept in plain text.
 * @returns {Promise<ReturnType<typeof createChatGptLogin>|null>}
 */
export async function loadChatGptLogin() {
  if (shared || !isNativeCapacitorHost()) return shared;
  const store = await loadSecureStore();
  if (store)
    shared ??= createChatGptLogin({
      store,
      browser: registerPlugin('BrowserLogin'),
      fetchImpl: createDeviceFetch(),
    });
  return shared;
}
