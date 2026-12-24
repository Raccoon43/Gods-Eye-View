/**
 * Typed chat on the user's own ChatGPT plan.
 *
 * The plan answers only OpenAI's Responses API: streamed, never stored, with
 * function tools inside a namespace. This module turns the app's Chat
 * Completions request into that shape and the stream back into a Chat
 * Completions reply, so the chat client and its checks stay the same.
 * Limits: https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations
 *
 * A refusal by the plan is reported and never retried on an API key: that
 * would bill the user without asking.
 *
 * @module mobile/adapters/chatgptDirect
 */

import { loadChatGptLogin } from '../chatgptLogin.js';
import { createDeviceFetch } from '../deviceFetch.js';

const API = 'https://api.openai.com/v1';
const NAMESPACE = 'globe';
const REPLY_CAP_BYTES = 8 * 1024 * 1024;
// The chat client gives up after this long; a model may think quietly until then.
const REPLY_TIMEOUT_MS = 90_000;

/**
 * Turn a Chat Completions request into a Responses request.
 * @param {{ messages: object[], tools: object[] }} body Prepared Chat Completions body; its first message is the system text.
 * @param {string} model Model slug from the account's own list.
 * @param {Map<string, object[]>} [replay] Raw output of this turn's earlier rounds, by first call id.
 * @returns {object} Responses API request body.
 */
export function toResponsesRequest(
  { messages: [system, ...turns], tools },
  model,
  replay = new Map(),
) {
  const lastUser = turns.findLastIndex(({ role }) => role === 'user');
  const input = turns.flatMap((message, index) => {
    if (message.role === 'user')
      return { role: 'user', content: message.content };
    if (message.role === 'tool')
      return {
        type: 'function_call_output',
        call_id: message.tool_call_id,
        output: message.content,
      };
    // The model's reasoning goes back with the results of the calls it led to.
    const raw = index > lastUser && replay.get(message.tool_calls?.[0]?.id);
    if (raw) return raw;
    return [
      ...(message.content
        ? [{ role: 'assistant', content: message.content }]
        : []),
      ...(message.tool_calls ?? []).map((call) => ({
        type: 'function_call',
        call_id: call.id,
        namespace: NAMESPACE,
        name: call.function.name,
        arguments: call.function.arguments,
      })),
    ];
  });
  return {
    model,
    instructions: system.content,
    input,
    tools: [
      {
        type: 'namespace',
        name: NAMESPACE,
        description: 'Actions on the globe the user is looking at.',
        tools: tools.map((tool) => ({ type: 'function', ...tool.function })),
      },
    ],
    store: false,
    stream: true,
  };
}

/**
 * Read a finished Responses event stream.
 * @param {string} text Whole server-sent event body.
 * @returns {{ items: object[], usage: object|null, finished: boolean, error: object|null }}
 *   `finished` is true only after `response.completed`; `error` is what a failed response reported.
 */
export function readResponsesStream(text) {
  const turn = { items: [], usage: null, finished: false, error: null };
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    let event;
    try {
      event = JSON.parse(line.slice(5));
    } catch {
      continue; // "[DONE]", or a line cut off with the connection
    }
    if (event.type === 'response.output_item.done') turn.items.push(event.item);
    else if (event.type === 'response.completed') {
      turn.finished = true;
      turn.usage = event.response?.usage ?? null;
    } else if (event.type === 'response.failed')
      turn.error = event.response?.error ?? {};
    else if (event.type === 'error') turn.error = event.error ?? event;
  }
  return turn;
}

/**
 * Turn a Responses result into a Chat Completions reply. An unfinished one
 * keeps its text but not its calls, so half a plan never runs.
 * @param {{ items: object[], usage: object|null, finished: boolean }} turn
 * @returns {object} Chat Completions response body.
 */
export function toChatReply({ items, usage, finished }) {
  const text = items
    .filter(({ type }) => type === 'message')
    .map(({ content }) =>
      content.map((part) => part.text ?? part.refusal ?? '').join(''),
    )
    .join('\n\n');
  const calls = finished
    ? items.filter(({ type }) => type === 'function_call')
    : [];
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: text || null,
          tool_calls: calls.map((call) => ({
            id: call.call_id,
            type: 'function',
            function: { name: call.name, arguments: call.arguments },
          })),
        },
        finish_reason: finished ? 'stop' : 'length',
      },
    ],
    usage: usage && {
      prompt_tokens: usage.input_tokens,
      completion_tokens: usage.output_tokens,
      total_tokens: usage.total_tokens,
      prompt_tokens_details: usage.input_tokens_details,
      completion_tokens_details: usage.output_tokens_details,
    },
  };
}

/** Name a refusal for the chat client. The log has what a bug report needs, never a token. */
function refusal(status, error, headers) {
  const code = error?.code ?? null;
  // One string: Android's log prints an object as "[object Object]".
  console.warn(
    `[chatgpt] request refused ${JSON.stringify({
      status,
      code,
      param: error?.param,
      message: String(error?.message ?? '').slice(0, 300),
      requestId: headers.get('x-request-id'),
    })}`,
  );
  // A refusal can also arrive inside a reply that began with status 200.
  if (code === 'subscription_sharing_usage_limit_exceeded')
    return { code: 'CHATGPT_LIMIT' };
  if (status === 401 || code === 'subscription_sharing_invalid_user')
    return { code: 'CHATGPT_SIGN_IN' };
  if (status === 403 || code === 'subscription_sharing_user_not_eligible')
    return { code: 'CHATGPT_REFUSED' };
  if (status === 429)
    return { code: 'RATE_LIMITED', retryAfter: headers.get('retry-after') };
  return { code: null };
}

/**
 * Build the plan-backed chat turn.
 * @param {{ login: { accessToken: Function }, fetchImpl: Function }} deps
 * @returns {(body: object, signal?: AbortSignal) => Promise<{ data: object }|{ code: string|null, retryAfter?: string|null }|null>}
 *   Null when nobody is signed in; `data` is a Chat Completions reply; otherwise the refusal.
 */
export function createPlanChat({ login, fetchImpl }) {
  let catalog = { account: null, model: null };
  const replay = new Map();

  async function run(body, signal) {
    let access = await login.accessToken();
    if (!access) return null;
    const request = async (path, init) => {
      const send = () =>
        fetchImpl(`${API}${path}`, {
          ...init,
          signal,
          redirect: 'error',
          headers: {
            ...init?.headers,
            Authorization: `Bearer ${access.token}`,
          },
        });
      const response = await send();
      if (response.status !== 401) return response;
      // Refused although it looked fresh: renew once, then believe the answer.
      access = (await login.accessToken({ rejected: access.token })) ?? access;
      return send();
    };
    const refused = async (response) => {
      catalog = { account: null, model: null };
      const data = await response.json().catch(() => null);
      return refusal(
        response.status,
        data?.error ?? { message: data?.detail },
        response.headers,
      );
    };

    if (catalog.account !== access.account) {
      // The list was 0.9 MB in December 2026; the usual 2 MB cap is too close.
      const response = await request('/models', { capBytes: REPLY_CAP_BYTES });
      if (!response.ok) return refused(response);
      const { models } = await response.json();
      const listed = models.filter(({ visibility }) => visibility === 'list');
      // Luna is OpenAI's small, fast model, also listed for free accounts. The
      // first one listed is the most capable; it took 7 s for one map action.
      // shortcut: no choice for the user, add a picker when people ask for one.
      const model =
        listed.find(({ slug }) => slug.includes('luna')) ?? listed[0];
      if (!model) return { code: 'CHATGPT_REFUSED' };
      catalog = { account: access.account, model: model.slug };
    }

    if (body.messages.at(-1).role === 'user') replay.clear();
    const response = await request('/responses', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(toResponsesRequest(body, catalog.model, replay)),
      capBytes: REPLY_CAP_BYTES,
    });
    if (!response.ok) return refused(response);
    const turn = readResponsesStream(await response.text());
    if (turn.error)
      return refusal(response.status, turn.error, response.headers);
    const firstCall = turn.items.find(({ type }) => type === 'function_call');
    if (firstCall) replay.set(firstCall.call_id, turn.items);
    return { data: toChatReply(turn) };
  }

  return async function planChat(body, signal) {
    try {
      return await run(body, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn('[chatgpt] chat failed', error?.message);
      return {
        code: error?.code === 'SIGN_IN_AGAIN' ? 'CHATGPT_SIGN_IN' : null,
      };
    }
  };
}

let shared = null;

/** The app's plan-backed chat, or null where ChatGPT sign-in does not exist. */
export async function loadPlanChat() {
  const login = await loadChatGptLogin();
  if (login)
    shared ??= createPlanChat({
      login,
      fetchImpl: createDeviceFetch({ readTimeoutMs: REPLY_TIMEOUT_MS }),
    });
  return shared;
}
