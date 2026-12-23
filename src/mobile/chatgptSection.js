/**
 * The "Continue with ChatGPT" block of Provider Settings on the phone.
 *
 * It shows who is signed in and starts or ends the sign-in; the rules live in
 * `chatgptLogin.js`. The button is text only, because OpenAI's logo files come
 * with a noncommercial license.
 *
 * @module mobile/chatgptSection
 */

import { t } from '../i18n/index.js';
import { readVoiceProvider } from '../voice/providerCommands.js';

const USAGE_URL = 'https://chatgpt.com/settings/usage';

function failureText(code) {
  if (code === 'DECLINED')
    return t('ChatGPT sign-in needs your permission to use your plan.');
  if (code === 'OTHER_ACCOUNT')
    return t('That was a different ChatGPT account. Tap {button} to switch.', {
      button: t('Use another account'),
    });
  if (code === 'UNFINISHED')
    return t('ChatGPT sign-in timed out. Click {button} to try again.', {
      button: t('Continue with ChatGPT'),
    });
  return t('Could not check ChatGPT sign-in. Try again.');
}

/**
 * Build the section in its current state.
 * @param {{ documentRef: Document, login: object, say: (text: string) => void }} options `login` comes from `loadChatGptLogin`; `say` writes the dialog's status line.
 * @returns {Promise<{ section: HTMLElement, refresh: () => Promise<void> }>} `refresh` shows a sign-in that ended elsewhere, as chat can find out.
 */
export async function buildChatGptSection({ documentRef, login, say }) {
  const section = documentRef.createElement('section');
  section.className = 'key-setup-row key-setup-chatgpt';
  const title = documentRef.createElement('strong');
  title.textContent = 'ChatGPT'; // i18n-ignore: product name
  const note = documentRef.createElement('p');
  const actions = documentRef.createElement('div');
  actions.className = 'key-setup-chatgpt-actions';
  section.append(title, note, actions);

  const button = (text, className, onClick) => {
    const node = documentRef.createElement('button');
    node.type = 'button';
    node.className = className;
    node.textContent = text;
    node.addEventListener('click', () => void onClick());
    return node;
  };
  const usageLink = () => {
    const link = documentRef.createElement('a');
    link.href = USAGE_URL;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = t('Manage usage');
    return link;
  };

  let attempt = 0;
  async function signIn(options) {
    // Tapping again starts over; the attempt it replaces must stay silent.
    const mine = ++attempt;
    say(
      t('Finish ChatGPT sign-in in the browser. Waiting for it to complete…'),
    );
    let result;
    try {
      await login.signIn({
        ...options,
        message: t('Go back to World View to finish signing in.'),
      });
      result =
        readVoiceProvider() === 'openai'
          ? t('Signed in. Typed chat now uses your ChatGPT plan.')
          : t(
              'Signed in. To chat with ChatGPT, choose OpenAI as the AI Provider in the chat settings.',
            );
    } catch (error) {
      console.warn('[chatgpt] sign-in failed', error?.code, error?.message);
      result = failureText(error?.code);
    }
    if (mine !== attempt) return;
    say(result);
    await render();
  }
  async function signOut() {
    const told = await login.signOut();
    say(
      told
        ? t('Signed out of ChatGPT.')
        : t(
            'Signed out on this phone, but ChatGPT could not be reached. Disconnect World View in the ChatGPT settings too.',
          ),
    );
    await render();
  }

  async function render() {
    const { signedIn, ended, known, email } = await login.status();
    section.dataset.set = String(signedIn);
    note.textContent = signedIn
      ? t(
          'Signed in as {email}. Typed chat uses your ChatGPT plan. Voice still needs an API key.',
          { email: email || 'ChatGPT' },
        )
      : ended
        ? t('ChatGPT sign-in has expired. Sign in again in Provider Settings.')
        : t(
            'Sign in to use your ChatGPT account for typed chat, without an API key. Voice still needs an API key.',
          );
    const buttons = [];
    if (signedIn) buttons.push(usageLink());
    else
      buttons.push(
        button(t('Continue with ChatGPT'), 'key-setup-apply', () => signIn()),
      );
    if (known && !signedIn)
      buttons.push(
        button(t('Use another account'), 'key-setup-remove', () =>
          signIn({ otherAccount: true }),
        ),
      );
    if (signedIn || ended)
      buttons.push(button(t('Sign out'), 'key-setup-remove', signOut));
    actions.replaceChildren(...buttons);
  }

  await render();
  return { section, refresh: render };
}
