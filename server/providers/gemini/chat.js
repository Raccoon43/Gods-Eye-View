import { createTextChatHandler } from '../common/textChat.js';
import { GEV_REALTIME_TOOLS } from '../openai/tools.js';
import { resolveOverpassUpstreams } from '../overpass/constants.js';
import { createGeminiChatSpec } from './chatRequest.js';

export { validChatContents } from './chatRequest.js';

// The Gemini token route's throttle default (GEV_RATELIMIT_GEMINI_PER_MIN).
export const GEMINI_DEFAULT_PER_MIN = 30;

export function createGeminiChatHandler({
  annotationGuidance,
  tools = GEV_REALTIME_TOOLS,
  // osm_query is offered, and the prompt names it, only with Overpass, as
  // for voice.
  overpassConfigured = () => resolveOverpassUpstreams().length > 0,
  resolveChatModel = () =>
    process.env.GEMINI_CHAT_MODEL || 'gemini-3.5-flash-lite',
  resolveApiKey = () => process.env.GEMINI_API_KEY,
  resolveProviderRateLimit = () => process.env.GEV_RATELIMIT_GEMINI_PER_MIN,
  ...options
} = {}) {
  return createTextChatHandler({
    ...options,
    provider: 'gemini',
    resolveApiKey,
    resolveProviderRateLimit,
    providerPerMin: GEMINI_DEFAULT_PER_MIN,
    ...createGeminiChatSpec({
      annotationGuidance,
      tools,
      overpassConfigured,
      resolveChatModel,
    }),
  });
}
