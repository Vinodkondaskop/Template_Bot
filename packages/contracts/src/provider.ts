/** Contract every ChatGPT route implements. Only ChatGPT subscription routes may implement it. */
export type ProviderRoute = 'codex-cli';

export type SessionStatus =
  | { state: 'ready'; route: ProviderRoute; cliVersion: string; executable?: string }
  | { state: 'signed-out' | 'api-key-login' | 'cli-missing' | 'unknown'; detail: string; executable?: string };

export interface ModelInfo {
  slug: string;
  displayName: string;
  description: string;
  images: boolean;
  efforts: string[];
  /** Catalog order; lower is offered first by OpenAI. */
  priority: number;
}

/** An image the operator has already redacted and approved. The hash binds the approval to exact bytes. */
export interface SanitizedImage {
  path: string;
  sha256: string;
  approvedForUpload: true;
}

export interface InferenceRequest {
  model: string;
  prompt: string;
  schema: Record<string, unknown>;
  images?: SanitizedImage[];
  effort?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface InferenceResult {
  output: unknown;
  route: ProviderRoute;
  model: string;
  durationMs: number;
  usage: { inputTokens: number; outputTokens: number };
}

export type ProviderErrorCode =
  | 'CLI_MISSING' | 'NOT_CHATGPT_LOGIN' | 'MODEL_UNAVAILABLE' | 'IMAGE_UNSUPPORTED' | 'IMAGE_CHANGED'
  | 'QUOTA' | 'NETWORK' | 'TIMEOUT' | 'CANCELLED' | 'TOOL_USE_BLOCKED' | 'INCOMPLETE' | 'INVALID_OUTPUT' | 'FAILED';

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  constructor(code: ProviderErrorCode, message: string) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
  }
}

export interface ChatGPTProvider {
  sessionStatus(): Promise<SessionStatus>;
  listModels(): Promise<ModelInfo[]>;
  infer(request: InferenceRequest): Promise<InferenceResult>;
}
