import { ProviderError, type ProviderErrorCode } from '../../../contracts/src/provider.ts';

export interface TurnOutcome { message: string; usage: { inputTokens: number; outputTokens: number } }

/** Items that are plain model output. Anything else means the model acted, and the run is rejected. */
const PASSIVE_ITEMS = new Set(['agent_message', 'reasoning', 'error']);

export const SIGN_IN_AGAIN = 'Your ChatGPT sign-in has expired. Open Settings, use "Use Codex on this PC" or "Sign in with browser", then try again.';

export function classifyFailure(text: string): ProviderErrorCode {
  if (/usage limit|rate limit|quota|too many requests|\b429\b/i.test(text)) return 'QUOTA';
  if (/not logged in|unauthori[sz]ed|\b401\b|sign in again|log in again|logged out|could not be refreshed|refresh token|token.{0,40}(expired|invalid|revoked)/i.test(text)) return 'NOT_CHATGPT_LOGIN';
  if (/model.{0,80}(not supported|not found|not available|does not exist|unavailable)/i.test(text)) return 'MODEL_UNAVAILABLE';
  if (/network|connection|timed? ?out|dns|stream disconnected|error sending request/i.test(text)) return 'NETWORK';
  return 'FAILED';
}

/** Accepts only a completed turn with no tool activity. A broken or partial stream is never a result. */
export function parseTurn(jsonl: string): TurnOutcome {
  let message: string | null = null;
  let usage: TurnOutcome['usage'] | null = null;
  let failure: string | null = null;
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let event: any;
    try { event = JSON.parse(line); } catch { throw new ProviderError('INCOMPLETE', 'ChatGPT returned a damaged event stream.'); }
    if (typeof event.type === 'string' && event.type.startsWith('item.')) {
      const type = String(event.item?.type);
      if (!PASSIVE_ITEMS.has(type)) throw new ProviderError('TOOL_USE_BLOCKED', `The model tried to use a tool (${type}). The result was discarded.`);
      if (event.type === 'item.completed' && type === 'agent_message') message = String(event.item.text ?? '');
    } else if (event.type === 'turn.completed') {
      usage = { inputTokens: event.usage?.input_tokens ?? 0, outputTokens: event.usage?.output_tokens ?? 0 };
    } else if (event.type === 'turn.failed' || event.type === 'error') {
      failure = String(event.error?.message ?? event.message ?? 'unknown error');
    }
  }
  if (usage && message !== null) return { message, usage };
  if (failure) { const code = classifyFailure(failure); throw new ProviderError(code, code === 'NOT_CHATGPT_LOGIN' ? SIGN_IN_AGAIN : `ChatGPT request failed: ${failure.slice(0, 300)}`); }
  throw new ProviderError('INCOMPLETE', 'ChatGPT stopped before finishing. The partial answer was discarded.');
}
