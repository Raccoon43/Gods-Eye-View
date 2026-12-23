import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChatGptSection } from './chatgptSection.js';

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

async function dialog(status) {
  const world = {
    status: {
      signedIn: false,
      ended: false,
      known: false,
      email: '',
      ...status,
    },
    said: [],
    attempts: [],
    told: true,
  };
  const { section, refresh } = await buildChatGptSection({
    documentRef: document,
    say: (text) => world.said.push(text),
    login: {
      status: async () => world.status,
      signIn: (options) =>
        new Promise((resolve, reject) =>
          world.attempts.push({ options, resolve, reject }),
        ),
      signOut: async () => {
        world.status = { signedIn: false, known: true, email: 'a@example.com' };
        return world.told;
      },
    },
  });
  world.refresh = refresh;
  world.text = () => section.querySelector('p').textContent;
  world.actions = () =>
    [...section.querySelectorAll('button, a')].map((node) => node.textContent);
  world.tap = (label) =>
    [...section.querySelectorAll('button')]
      .find((node) => node.textContent === label)
      .click();
  return world;
}

test('signing in and out changes what the block offers', async () => {
  const world = await dialog();
  assert.deepEqual(world.actions(), ['Continue with ChatGPT']);
  world.tap('Continue with ChatGPT');
  world.status = { signedIn: true, known: true, email: 'a@example.com' };
  world.attempts[0].resolve();
  await settled();
  assert.match(world.text(), /^Signed in as a@example\.com\./);
  assert.deepEqual(world.actions(), ['Manage usage', 'Sign out']);
  world.told = false;
  world.tap('Sign out');
  await settled();
  // The session may still be alive at OpenAI, so the user is told.
  assert.match(world.said.at(-1), /could not be reached/);
  assert.deepEqual(world.actions(), [
    'Continue with ChatGPT',
    'Use another account',
  ]);
  world.tap('Use another account');
  assert.equal(world.attempts[1].options.otherAccount, true);
});

test('an expired sign-in can be renewed or dropped', async () => {
  const world = await dialog({ ended: true, known: true });
  assert.match(world.text(), /expired/);
  assert.deepEqual(world.actions(), [
    'Continue with ChatGPT',
    'Use another account',
    'Sign out',
  ]);
});

test('a sign-in that ended during a chat shows when the dialog opens again', async () => {
  const world = await dialog({ signedIn: true, known: true });
  assert.ok(!world.actions().includes('Continue with ChatGPT'));
  world.status = { signedIn: false, ended: true, known: true };
  await world.refresh();
  assert.match(world.text(), /expired/);
  assert.ok(world.actions().includes('Continue with ChatGPT'));
});

test('starting over keeps the replaced attempt silent', async () => {
  const world = await dialog();
  world.tap('Continue with ChatGPT');
  world.tap('Continue with ChatGPT');
  world.attempts[0].reject(Object.assign(new Error(), { code: 'UNFINISHED' }));
  await settled();
  assert.equal(world.said.length, 2);
  assert.match(world.said.at(-1), /^Finish ChatGPT sign-in/);
  world.attempts[1].reject(Object.assign(new Error(), { code: 'DECLINED' }));
  await settled();
  assert.match(world.said.at(-1), /needs your permission/);
});
