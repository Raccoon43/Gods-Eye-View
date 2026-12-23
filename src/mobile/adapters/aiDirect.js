/**
 * On-device AI routes for the Android shell.
 *
 * The web app asks its local server for typed chat (`/api/openai/chat`,
 * `/api/gemini/chat`) and for voice session tokens (`/api/realtime/token`,
 * `/api/gemini/token`). The phone has no such server, so this shim answers
 * those four routes in the WebView with the keys saved in the on-device
 * vault, calling OpenAI and Google directly. Typed OpenAI chat uses the
 * ChatGPT sign-in instead when there is one. Request and reply shapes come
 * from the same modules the server routes use, so the client cannot tell
 * the difference. Every other request passes through untouched.
 *
 * @module mobile/adapters/aiDirect
 */

import {
  chatSchema,
  createOpenAiChatSpec,
} from '../../../server/providers/openai/chatRequest.js';
import { createGeminiChatSpec } from '../../../server/providers/gemini/chatRequest.js';
import { parseUsage } from '../../../server/providers/common/textTools.js';
import { realtimeInstructions } from '../../../server/providers/openai/instructions.js';
import {
  GEV_REALTIME_TOOLS,
  offeredTools,
} from '../../../server/providers/openai/tools.js';
import {
  OPENAI_REALTIME_CONTEXT_RETENTION_DEFAULT,
  OPENAI_REALTIME_CONTEXT_TOKENS_DEFAULT,
  OPENAI_REALTIME_REASONING_DEFAULT,
  OPENAI_REALTIME_TRANSCRIBE_MODEL_DEFAULT,
  OPENAI_REALTIME_VOICE_DEFAULT,
} from '../../../server/providers/openai/constants.js';
import {
  createGeminiLiveConfig,
  GEMINI_LIVE_MODEL_DEFAULT,
  GEMINI_LIVE_WEBSOCKET_URL,
  GEMINI_TOKEN_ENDPOINT,
} from '../../../server/providers/gemini/config.js';
import { isKnownVoiceTier, resolveVoiceModel } from '../../voice/voiceCost.js';

const FAILURE = 'Could not connect. Try again.';
const GEMINI_FAILURE = 'Gemini voice could not start. Try again.';
const INSTALLED = Symbol.for('gev.aiFetchShimInstalled');

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });

const missingKey = (code = 'API_KEY_MISSING') =>
  json(503, { error: 'Add an API key in Provider Settings', code });

// Only the app's own relative routes; never an absolute foreign URL.
const routeOf = (input) => {
  const raw = typeof input === 'string' ? input : input?.url;
  if (typeof raw !== 'string' || !raw.startsWith('/api/')) return null;
  try {
    return new URL(raw, 'https://localhost');
  } catch {
    return null;
  }
};

const readJson = (init) => {
  try {
    return JSON.parse(typeof init?.body === 'string' ? init.body : '');
  } catch {
    return undefined;
  }
};

/** Mirror of server/providers/common/textChat.js's refusal codes. */
async function refusalCode(response) {
  const data = await response
    .clone()
    .json()
    .catch(() => null);
  if (response.status === 401) return 'API_KEY_REJECTED';
  if (response.status === 403) return 'ACCESS_DENIED';
  if (
    response.status === 400 &&
    data?.error?.details?.some?.(
      (detail) => detail?.reason === 'API_KEY_INVALID',
    )
  )
    return 'API_KEY_REJECTED';
  // OpenAI also reports an empty balance as code 'credit_balance_exhausted'.
  if (
    response.status === 429 &&
    (data?.error?.code === 'insufficient_quota' ||
      data?.error?.type === 'insufficient_quota')
  )
    return 'QUOTA_EXCEEDED';
  return null;
}

/**
 * Build the on-device handler for the four AI routes.
 * @param {{ fetchImpl: Function, getKey: (id: string) => Promise<string|null>, loadPlanChat?: () => Promise<Function|null> }} deps
 *   `fetchImpl` reaches the providers (the bridge's native fetch on device);
 *   `getKey` reads one vault key and resolves null when it is not saved;
 *   `loadPlanChat` resolves the ChatGPT sign-in's chat (chatgptDirect.js), or
 *   null where that sign-in does not exist.
 * @returns {(input: any, init?: object) => Promise<Response>|null} Handler that
 *   resolves a Response for an AI route, or returns null for any other request.
 */
export function createAiFetchShim({
  fetchImpl,
  getKey,
  loadPlanChat = async () => null,
}) {
  const specs = {
    openai: createOpenAiChatSpec(),
    gemini: createGeminiChatSpec(),
  };
  const keyIds = { openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' };
  const key = async (provider) => {
    try {
      return String((await getKey(keyIds[provider])) || '').trim();
    } catch {
      return '';
    }
  };
  // A caller's abort still rejects; any other network fault becomes `fallback`.
  const send = async (url, init, request, fallback) => {
    try {
      return await fetchImpl(url, {
        method: 'POST',
        signal: init?.signal,
        ...request,
      });
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      return fallback;
    }
  };

  const chatReply = (provider, data) => {
    const parsed = data && specs[provider].parse(data);
    if (!parsed) return json(502, { error: FAILURE });
    return json(200, { ...parsed, usage: parseUsage(provider, data) });
  };

  async function chat(provider, init) {
    const prepared = specs[provider].prepare(readJson(init));
    const planChat = provider === 'openai' ? await loadPlanChat() : null;
    if (planChat && prepared?.body) {
      // A signed-in ChatGPT plan answers, or says why not: falling back to the
      // API key would bill the user without asking.
      const turn = await planChat(prepared.body, init?.signal);
      if (turn?.data) return chatReply(provider, turn.data);
      if (turn)
        return json(
          502,
          { error: FAILURE, code: turn.code },
          turn.retryAfter ? { 'Retry-After': turn.retryAfter } : {},
        );
    }
    const apiKey = await key(provider);
    if (!apiKey)
      return missingKey(planChat ? 'SIGN_IN_OR_KEY_MISSING' : undefined);
    if (!prepared) return json(400, { error: 'Invalid chat request' });
    if (prepared.errorStatus)
      return json(prepared.errorStatus, { error: FAILURE });
    const response = await send(
      prepared.endpoint,
      init,
      {
        headers: {
          ...prepared.headers(apiKey),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(prepared.body),
      },
      null,
    );
    if (!response) return json(502, { error: FAILURE });
    if (!response.ok) {
      const code = await refusalCode(response);
      if (code) return json(502, { error: FAILURE, code });
      if (response.status === 429 || response.status === 503) {
        const retry = response.headers.get('retry-after');
        return json(
          response.status,
          {
            error: FAILURE,
            ...(response.status === 429 ? { code: 'RATE_LIMITED' } : {}),
          },
          retry ? { 'Retry-After': retry } : {},
        );
      }
      return json(502, { error: FAILURE });
    }
    return chatReply(provider, await response.json().catch(() => null));
  }

  // Same session config as server/providers/openai/realtime.js, at its defaults.
  async function realtimeToken(url, init) {
    const apiKey = await key('openai');
    if (!apiKey) return missingKey();
    const requestedTier = url.searchParams.get('tier');
    const { id: model, tier } = resolveVoiceModel(requestedTier);
    const headers = {
      'X-GEV-Voice-Tier': tier,
      'X-GEV-Voice-Model': model,
      'X-GEV-Voice-Auth': 'env',
      'X-GEV-Voice-Transcribe-Model': OPENAI_REALTIME_TRANSCRIBE_MODEL_DEFAULT,
      ...(requestedTier && !isKnownVoiceTier(requestedTier)
        ? { 'X-GEV-Voice-Tier-Fallback': '1' }
        : {}),
    };
    const session = {
      type: 'realtime',
      model,
      reasoning: { effort: OPENAI_REALTIME_REASONING_DEFAULT },
      truncation: {
        type: 'retention_ratio',
        retention_ratio: OPENAI_REALTIME_CONTEXT_RETENTION_DEFAULT,
        token_limits: {
          post_instructions: OPENAI_REALTIME_CONTEXT_TOKENS_DEFAULT,
        },
      },
      audio: {
        input: {
          noise_reduction: { type: 'near_field' },
          transcription: { model: OPENAI_REALTIME_TRANSCRIBE_MODEL_DEFAULT },
          turn_detection: {
            type: 'semantic_vad',
            eagerness: 'low',
            create_response: true,
            interrupt_response: false,
          },
        },
        output: { voice: OPENAI_REALTIME_VOICE_DEFAULT },
      },
      instructions: realtimeInstructions(undefined, { overpass: false }),
      // Realtime now refuses \p{...} patterns too (400 invalid_function_parameters).
      tools: offeredTools(GEV_REALTIME_TOOLS, { overpass: false }).map(
        (tool) => ({
          ...tool,
          parameters: chatSchema(tool.parameters),
        }),
      ),
      tool_choice: 'auto',
    };
    const response = await send(
      'https://api.openai.com/v1/realtime/client_secrets',
      init,
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'OpenAI-Safety-Identifier': 'gev-android',
        },
        body: JSON.stringify({ session }),
      },
      null,
    );
    if (!response)
      return json(502, { error: 'Failed to create Realtime token' }, headers);
    if (!response.ok)
      return json(
        response.status,
        { error: 'Failed to create Realtime token' },
        headers,
      );
    return new Response(await response.text(), {
      status: response.status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  }

  // Same token request as server/providers/gemini/realtime.js.
  async function geminiToken(init) {
    const apiKey = await key('gemini');
    if (!apiKey)
      return json(503, { error: 'Add a Gemini API key in Provider Settings' });
    const inputMode =
      readJson(init)?.inputMode === 'push-to-talk'
        ? 'push-to-talk'
        : 'open-mic';
    const model = GEMINI_LIVE_MODEL_DEFAULT;
    const config = createGeminiLiveConfig(
      undefined,
      inputMode,
      GEV_REALTIME_TOOLS,
      {
        overpass: false,
      },
    );
    const issuedAt = Date.now();
    const response = await send(
      GEMINI_TOKEN_ENDPOINT,
      init,
      {
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          uses: 1,
          expireTime: new Date(issuedAt + 30 * 60_000).toISOString(),
          newSessionExpireTime: new Date(issuedAt + 60_000).toISOString(),
          bidiGenerateContentSetup: { model: `models/${model}`, ...config },
        }),
      },
      null,
    );
    if (!response) return json(502, { error: GEMINI_FAILURE });
    if (!response.ok) {
      if (response.status === 429)
        return json(
          429,
          { error: 'Gemini quota is unavailable. Try again later.' },
          { 'Retry-After': '60' },
        );
      if (response.status === 401 || response.status === 403)
        return json(503, {
          error:
            'Gemini access was refused. Check the API key and model access.',
        });
      if (response.status === 400 || response.status === 404)
        return json(502, {
          error: 'Gemini Live is unavailable for the configured model.',
        });
      return json(502, { error: GEMINI_FAILURE });
    }
    const data = await response.json().catch(() => null);
    if (
      typeof data?.name !== 'string' ||
      !/^auth_tokens\/[A-Za-z0-9._~+/=-]+$/.test(data.name)
    )
      return json(502, { error: GEMINI_FAILURE });
    return json(200, {
      token: data.name,
      model,
      config,
      websocketUrl: GEMINI_LIVE_WEBSOCKET_URL,
    });
  }

  return (input, init) => {
    const url = routeOf(input);
    if (!url) return null;
    const method = String(init?.method || input?.method || 'GET').toUpperCase();
    if (method === 'POST' && url.pathname === '/api/openai/chat')
      return chat('openai', init);
    if (method === 'POST' && url.pathname === '/api/gemini/chat')
      return chat('gemini', init);
    if (method === 'GET' && url.pathname === '/api/realtime/token')
      return realtimeToken(url, init);
    if (method === 'POST' && url.pathname === '/api/gemini/token')
      return geminiToken(init);
    return null;
  };
}

/**
 * Route the app's AI requests through the shim on a native shell.
 *
 * Installs an accessor on `globalRef.fetch`, as capacitorXhrBypass.js does
 * for XHR, so a later reassignment by the Capacitor bridge becomes the raw
 * fetch underneath instead of discarding the shim.
 * The bridge can appear after this runs, so nativeness is checked per call;
 * on the web every request passes straight through.
 * @param {{ globalRef?: object, getKey: Function, loadPlanChat?: Function }} options
 * @returns {boolean} True once installed.
 */
export function installAiFetchShim({
  globalRef = globalThis,
  getKey,
  loadPlanChat,
}) {
  if (globalRef[INSTALLED]) return true;
  let raw = globalRef.fetch;
  const shim = createAiFetchShim({
    fetchImpl: (...args) => raw(...args),
    getKey,
    loadPlanChat,
  });
  const wrapper = (input, init) =>
    (globalRef.Capacitor?.isNativePlatform?.() === true
      ? shim(input, init)
      : null) ?? raw(input, init);
  Object.defineProperty(globalRef, 'fetch', {
    configurable: true,
    enumerable: true,
    get: () => wrapper,
    set: (next) => {
      if (typeof next === 'function' && next !== wrapper) raw = next;
    },
  });
  globalRef[INSTALLED] = true;
  return true;
}
