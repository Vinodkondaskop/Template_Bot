/**
 * Deterministic stand-in for ChatGPT, for tests and the offline demo mode (specification §5).
 * It is marked `fake`; the orchestrator refuses to commit anything to a live Chikitsa when it planned the job.
 */
import { ProviderError, type ChatGPTProvider, type InferenceRequest, type InferenceResult, type ModelInfo, type SessionStatus } from '../../../contracts/src/provider.ts';

export type FakeReply = unknown | ProviderError | ((request: InferenceRequest) => unknown);

export class FakeChatGPTProvider implements ChatGPTProvider {
  readonly fake = true;
  readonly requests: InferenceRequest[] = [];
  #replies: FakeReply[];
  #models: ModelInfo[];

  constructor(replies: FakeReply[], models?: ModelInfo[]) {
    this.#replies = [...replies];
    this.#models = models ?? [
      { slug: 'fake-vision-high', displayName: 'Fake Vision (offline demo)', description: 'Most capable test model', images: true, efforts: ['low'], priority: 1 },
      { slug: 'fake-text-light', displayName: 'Fake Light (offline demo)', description: 'For easier tasks', images: false, efforts: ['low'], priority: 2 },
    ];
  }

  async sessionStatus(): Promise<SessionStatus> {
    return { state: 'ready', route: 'codex-cli', cliVersion: 'fake (offline demo, no ChatGPT calls)' };
  }

  async listModels(): Promise<ModelInfo[]> { return this.#models; }

  async infer(request: InferenceRequest): Promise<InferenceResult> {
    this.requests.push(request);
    if (request.signal?.aborted) throw new ProviderError('CANCELLED', 'The request was cancelled.');
    const next = this.#replies.length > 1 ? this.#replies.shift() : this.#replies[0];
    if (next === undefined) throw new ProviderError('FAILED', 'The fake provider has no reply configured.');
    if (next instanceof ProviderError) throw next;
    const output = typeof next === 'function' ? (next as (r: InferenceRequest) => unknown)(request) : structuredClone(next);
    return { output, route: 'codex-cli', model: request.model, durationMs: 1, usage: { inputTokens: request.prompt.length, outputTokens: 1 } };
  }
}

export const isFakeProvider = (p: ChatGPTProvider): boolean => (p as { fake?: boolean }).fake === true;
