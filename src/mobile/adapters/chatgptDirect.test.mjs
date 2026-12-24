import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiFetchShim } from './aiDirect.js';
import { createPlanChat } from './chatgptDirect.js';

const events = (...list) =>
  list
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
const done = (item) => ({ type: 'response.output_item.done', item });
const completed = {
  type: 'response.completed',
  response: {
    usage: { input_tokens: 7, output_tokens: 2, total_tokens: 9 },
  },
};
const say = (text) =>
  done({ type: 'message', content: [{ type: 'output_text', text }] });
const FLY = {
  type: 'function_call',
  call_id: 'call_1',
  namespace: 'globe',
  name: 'zoom_to_globe',
  arguments: '{}',
};

/** The phone's chat route with a signed-in ChatGPT account and a saved API key. */
function phone(answer) {
  const world = {
    calls: [],
    keyCalls: 0,
    rejected: [],
    models: ['gpt-9-astra', 'gpt-9-luna', 'gpt-8-luna'],
  };
  const login = {
    accessToken: async ({ rejected } = {}) => {
      if (rejected) world.rejected.push(rejected);
      return world.signedOut
        ? null
        : { token: rejected ? 'fresh' : 'plan-token', account: 'a' };
    },
  };
  const planChat = createPlanChat({
    login,
    fetchImpl: async (url, init) => {
      if (url.endsWith('/models'))
        return Response.json({
          models: [
            { slug: 'hidden-luna', visibility: 'hide' },
            ...world.models.map((slug) => ({ slug, visibility: 'list' })),
          ],
        });
      world.calls.push({ ...init, url, body: JSON.parse(init.body) });
      return answer(world.calls.length);
    },
  });
  const shim = createAiFetchShim({
    loadPlanChat: async () => planChat,
    getKey: async () => world.key ?? 'sk-saved',
    fetchImpl: async () => {
      world.keyCalls++;
      return Response.json({
        choices: [
          {
            message: { role: 'assistant', content: 'from the key' },
            finish_reason: 'stop',
          },
        ],
      });
    },
  });
  world.send = async (messages, provider = 'openai') => {
    const response = await shim(`/api/${provider}/chat`, {
      method: 'POST',
      body: JSON.stringify(
        provider === 'openai' ? { messages } : { contents: messages },
      ),
    });
    return { status: response.status, ...(await response.json()) };
  };
  return world;
}
const user = { role: 'user', content: 'Zoom out' };

test('a signed-in plan answers chat in the shape the plan accepts', async () => {
  const world = phone(() => new Response(events(say('Hello'), completed)));
  const reply = await world.send([user]);
  assert.equal(reply.content.content, 'Hello');
  assert.equal(reply.finishReason, 'stop');
  assert.equal(reply.usage.totalTokens, 9);
  assert.equal(world.keyCalls, 0);
  const [{ url, headers, body }] = world.calls;
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(headers.Authorization, 'Bearer plan-token');
  // Any other field makes the plan refuse the whole request.
  assert.deepEqual(Object.keys(body).sort(), [
    'input',
    'instructions',
    'model',
    'store',
    'stream',
    'tools',
  ]);
  assert.equal(body.model, 'gpt-9-luna');
  assert.equal(body.store, false);
  assert.equal(body.stream, true);
  assert.deepEqual(body.input, [user]);
  assert.equal(body.tools.length, 1);
  assert.equal(body.tools[0].type, 'namespace');
  assert.ok(body.tools[0].tools.length > 10);
  assert.equal(body.tools[0].tools[0].type, 'function');
  assert.ok(body.tools[0].tools[0].name);
});

test('an account without the small model gets the first one it lists', async () => {
  const world = phone(() => new Response(events(say('Hello'), completed)));
  world.models = ['gpt-9-astra', 'gpt-9-sol'];
  await world.send([user]);
  assert.equal(world.calls[0].body.model, 'gpt-9-astra');
  const empty = phone(() => assert.fail('there is no model to ask'));
  empty.models = [];
  assert.equal((await empty.send([user])).code, 'CHATGPT_REFUSED');
});

test('reasoning goes back with the tool result, and only within the turn', async () => {
  const reasoning = { type: 'reasoning', encrypted_content: 'opaque' };
  const world = phone((call) =>
    call === 1
      ? new Response(events(done(reasoning), done(FLY), completed))
      : new Response(events(say('Done'), completed)),
  );
  const first = await world.send([user]);
  assert.deepEqual(first.content.tool_calls, [
    {
      id: 'call_1',
      type: 'function',
      function: { name: 'zoom_to_globe', arguments: '{}' },
    },
  ]);
  const result = {
    role: 'tool',
    tool_call_id: 'call_1',
    content: '{"ok":true}',
  };
  const output = {
    type: 'function_call_output',
    call_id: 'call_1',
    output: '{"ok":true}',
  };
  const second = await world.send([user, first.content, result]);
  assert.equal(second.content.content, 'Done');
  assert.deepEqual(world.calls[1].body.input, [user, reasoning, FLY, output]);
  await world.send([user, first.content, result, second.content, user]);
  assert.deepEqual(world.calls[2].body.input, [
    user,
    FLY,
    output,
    { role: 'assistant', content: 'Done' },
    user,
  ]);
});

test('a plan refusal is named and never charged to the saved API key', async () => {
  const limit = { code: 'subscription_sharing_usage_limit_exceeded' };
  for (const [answer, code] of [
    [() => Response.json({ error: limit }, { status: 429 }), 'CHATGPT_LIMIT'],
    // The same refusal inside a reply that began with status 200.
    [
      () =>
        new Response(
          events({ type: 'response.failed', response: { error: limit } }),
        ),
      'CHATGPT_LIMIT',
    ],
    [
      () => Response.json({ detail: 'region' }, { status: 403 }),
      'CHATGPT_REFUSED',
    ],
    [() => Response.json({}, { status: 401 }), 'CHATGPT_SIGN_IN'],
    [() => Response.json({}, { status: 503 }), null],
    [() => Promise.reject(new TypeError('offline')), null],
  ]) {
    const world = phone(answer);
    const reply = await world.send([user]);
    assert.equal(reply.status, 502);
    assert.equal(reply.code, code);
    assert.equal(world.keyCalls, 0);
  }
});

test('a refused token is renewed once before giving up', async () => {
  const world = phone((call) =>
    call === 1
      ? Response.json({}, { status: 401 })
      : new Response(events(say('Hello'), completed)),
  );
  assert.equal((await world.send([user])).content.content, 'Hello');
  assert.deepEqual(world.rejected, ['plan-token']);
  assert.equal(world.calls[1].headers.Authorization, 'Bearer fresh');
});

test('a reply that was cut off keeps its text but runs no action', async () => {
  const world = phone(() => new Response(events(say('Going'), done(FLY))));
  const reply = await world.send([user]);
  assert.equal(reply.content.content, 'Going');
  assert.equal(reply.content.tool_calls, undefined);
  assert.equal(reply.finishReason, 'length');
});

test('signed out, chat uses the saved key, or says how to start', async () => {
  const world = phone(() => assert.fail('the plan must not be asked'));
  world.signedOut = true;
  assert.equal((await world.send([user])).content.content, 'from the key');
  world.key = '';
  assert.equal((await world.send([user])).code, 'SIGN_IN_OR_KEY_MISSING');
  // Signing in helps whichever provider voice uses, so both say it.
  const asked = [{ role: 'user', parts: [{ text: 'Zoom out' }] }];
  const reply = await world.send(asked, 'gemini');
  assert.equal(reply.code, 'SIGN_IN_OR_KEY_MISSING');
});
