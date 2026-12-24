import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Ajv } from 'ajv';
import {
  ProviderError, type ChatGPTProvider, type InferenceRequest, type InferenceResult, type ModelInfo, type SessionStatus,
} from '../../../contracts/src/provider.ts';
import { childEnvironment } from './environment.ts';
import { classifyFailure, parseTurn, SIGN_IN_AGAIN } from './events.ts';
import { run, type Runner } from './process.ts';
import { resolveCodex } from './resolve.ts';

/** Features switched off for planning. The model only reads the prompt and images and returns JSON. */
const DISABLED_FEATURES = [
  'shell_tool', 'unified_exec', 'code_mode_host', 'apps', 'plugins', 'hooks', 'multi_agent', 'goals', 'view_image',
  'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'image_generation',
];

export function execArguments(o: { model: string; effort?: string | undefined; workspace: string; schemaPath: string; imagePaths: string[] }): string[] {
  return [
    'exec', '--strict-config', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check',
    '--sandbox', 'read-only', '--json', '--color', 'never',
    '-c', 'forced_login_method="chatgpt"', '-c', 'model_provider="openai"', '-c', 'approval_policy="never"',
    '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
    ...(o.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(o.effort)}`] : []),
    ...DISABLED_FEATURES.flatMap((f) => ['--disable', f]),
    '--model', o.model, '--cd', o.workspace, '--output-schema', o.schemaPath,
    ...o.imagePaths.flatMap((p) => ['--image', p]),
    '-', // prompt comes from stdin
  ];
}

export interface CodexOptions { env?: NodeJS.ProcessEnv; runner?: Runner; executable?: string | null; workRoot?: string }

export class CodexCliProvider implements ChatGPTProvider {
  readonly #env: NodeJS.ProcessEnv;
  readonly #run: Runner;
  readonly #exe: string | null;
  readonly #workRoot: string;
  #models: ModelInfo[] | null = null;

  constructor(options: CodexOptions = {}) {
    const source = options.env ?? process.env;
    this.#env = childEnvironment(source);
    this.#run = options.runner ?? run;
    this.#exe = options.executable === undefined ? resolveCodex(source) : options.executable;
    this.#workRoot = options.workRoot ?? path.join(source.LOCALAPPDATA ?? os.tmpdir(), 'VigorusAI', 'ChikitsaTemplateAgent', 'inference');
  }

  async sessionStatus(): Promise<SessionStatus> {
    if (!this.#exe) return { state: 'cli-missing', detail: 'The official Codex CLI is not installed.' };
    const opts = { env: this.#env, timeoutMs: 30_000 };
    const [status, version] = await Promise.all([
      this.#run(this.#exe, ['login', 'status'], opts), this.#run(this.#exe, ['--version'], opts),
    ]);
    const text = `${status.stdout}\n${status.stderr}`;
    if (/^Logged in using ChatGPT\s*$/m.test(text) && status.code === 0) {
      return { state: 'ready', route: 'codex-cli', cliVersion: version.stdout.trim() };
    }
    // The raw text can contain part of a key, so it is never passed on.
    if (/api key/i.test(text)) return { state: 'api-key-login', detail: 'Codex is signed in with an API key. Sign in with ChatGPT instead.' };
    if (/not logged in/i.test(text)) return { state: 'signed-out', detail: 'Press "Sign in" and choose "Sign in with ChatGPT" in the browser.' };
    return { state: 'unknown', detail: 'The Codex sign-in state could not be confirmed.' };
  }

  async #requireChatGPT(): Promise<string> {
    // Checked first because forced_login_method signs the operator out when it does not match.
    const status = await this.sessionStatus();
    if (status.state === 'ready' && this.#exe) return this.#exe;
    const detail = status.state === 'ready' ? 'Codex CLI not found.' : status.detail;
    throw new ProviderError(status.state === 'cli-missing' ? 'CLI_MISSING' : 'NOT_CHATGPT_LOGIN', detail);
  }

  async listModels(): Promise<ModelInfo[]> {
    const exe = await this.#requireChatGPT();
    const result = await this.#run(exe, ['debug', 'models'], { env: this.#env, timeoutMs: 60_000 });
    let models: any;
    try { models = JSON.parse(result.stdout).models; } catch { /* handled below */ }
    if (result.code !== 0 || !Array.isArray(models)) throw new ProviderError('FAILED', 'The ChatGPT model list could not be read.');
    this.#models = models.filter((m) => m.visibility === 'list').map((m) => ({
      slug: String(m.slug), displayName: String(m.display_name), description: String(m.description ?? ''),
      images: Array.isArray(m.input_modalities) && m.input_modalities.includes('image'),
      efforts: (m.supported_reasoning_levels ?? []).map((l: any) => String(l.effort)), priority: Number(m.priority ?? 999),
    })).sort((a, b) => a.priority - b.priority);
    return this.#models;
  }

  async infer(request: InferenceRequest): Promise<InferenceResult> {
    const exe = await this.#requireChatGPT();
    const model = (this.#models ?? await this.listModels()).find((m) => m.slug === request.model);
    if (!model) throw new ProviderError('MODEL_UNAVAILABLE', `${request.model} is not available on this ChatGPT account.`);
    const images = request.images ?? [];
    if (images.length && !model.images) throw new ProviderError('IMAGE_UNSUPPORTED', `${model.displayName} cannot read images.`);
    if (request.effort && !model.efforts.includes(request.effort)) throw new ProviderError('FAILED', `${model.displayName} does not support "${request.effort}" effort.`);

    const validate = new Ajv({ allErrors: true }).compile(request.schema);
    const workspace = path.join(this.#workRoot, randomUUID());
    await mkdir(workspace, { recursive: true });
    try {
      const schemaPath = path.join(workspace, 'output.schema.json');
      await writeFile(schemaPath, JSON.stringify(request.schema));
      const imagePaths: string[] = [];
      for (const [i, image] of images.entries()) {
        const bytes = await readFile(image.path);
        if (createHash('sha256').update(bytes).digest('hex') !== image.sha256) {
          throw new ProviderError('IMAGE_CHANGED', 'A reference image changed after it was approved. Review it again.');
        }
        const target = path.join(workspace, `image-${i}${path.extname(image.path).toLowerCase()}`);
        await writeFile(target, bytes);
        imagePaths.push(target);
      }
      const started = Date.now();
      const result = await this.#run(exe, execArguments({ model: model.slug, effort: request.effort, workspace, schemaPath, imagePaths }), {
        cwd: workspace, env: this.#env, stdin: request.prompt, timeoutMs: request.timeoutMs ?? 180_000, signal: request.signal,
      });
      if (result.ended === 'timeout') throw new ProviderError('TIMEOUT', 'ChatGPT took too long to answer.');
      if (result.ended === 'cancelled') throw new ProviderError('CANCELLED', 'The request was cancelled.');
      if (result.code !== 0 && !result.stdout.includes('"turn.')) {
        const code = classifyFailure(result.stderr);
        throw new ProviderError(code, code === 'NOT_CHATGPT_LOGIN' ? SIGN_IN_AGAIN : `Codex could not start the request (exit ${result.code}): ${result.stderr.trim().slice(-300)}`);
      }
      const turn = parseTurn(result.stdout);
      if (result.code !== 0) throw new ProviderError('INCOMPLETE', `Codex exited with code ${result.code}.`);
      let output: unknown;
      try { output = JSON.parse(turn.message); } catch { throw new ProviderError('INVALID_OUTPUT', 'ChatGPT did not return valid JSON.'); }
      if (!validate(output)) {
        const reasons = (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
        throw new ProviderError('INVALID_OUTPUT', `ChatGPT's answer did not match the required format: ${reasons}`);
      }
      return { output, route: 'codex-cli', model: model.slug, durationMs: Date.now() - started, usage: turn.usage };
    } finally {
      await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}
