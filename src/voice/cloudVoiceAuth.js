const CLOUD_VOICE_AUTH_MODES = Object.freeze(['api-key', 'oauth']);
const DEFAULT_CLOUD_VOICE_AUTH_MODE = 'api-key';
export const CLOUD_VOICE_AUTH_STORAGE_KEY = 'godsEyeView.voice.cloudAuth';

function storageRef(storage) {
  if (storage) return storage;
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function normalizeCloudVoiceAuthMode(mode) {
  const normalized = String(mode || '')
    .trim()
    .toLowerCase();
  return CLOUD_VOICE_AUTH_MODES.includes(normalized)
    ? normalized
    : DEFAULT_CLOUD_VOICE_AUTH_MODE;
}

export function readStoredCloudVoiceAuthMode(storage) {
  try {
    return normalizeCloudVoiceAuthMode(
      storageRef(storage)?.getItem(CLOUD_VOICE_AUTH_STORAGE_KEY),
    );
  } catch {
    return DEFAULT_CLOUD_VOICE_AUTH_MODE;
  }
}

export function writeStoredCloudVoiceAuthMode(mode, storage) {
  const resolved = normalizeCloudVoiceAuthMode(mode);
  try {
    storageRef(storage)?.setItem(CLOUD_VOICE_AUTH_STORAGE_KEY, resolved);
  } catch {
    /* best effort */
  }
  return resolved;
}

const CHATGPT_PLAN_STORAGE_KEY = 'godsEyeView.chat.chatGptPlan';

/**
 * Whether typed chat belongs to a ChatGPT account (Android app only). It stays
 * so after the sign-in has expired, until the user signs out: chat then asks
 * to sign in again instead of moving to an API key. Only this mark is here;
 * the sign-in itself stays in encrypted storage.
 */
export function readStoredChatGptPlan(storage) {
  try {
    return storageRef(storage)?.getItem(CHATGPT_PLAN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeStoredChatGptPlan(active, storage) {
  try {
    if (active) storageRef(storage)?.setItem(CHATGPT_PLAN_STORAGE_KEY, '1');
    else storageRef(storage)?.removeItem(CHATGPT_PLAN_STORAGE_KEY);
  } catch {
    /* best effort */
  }
}
