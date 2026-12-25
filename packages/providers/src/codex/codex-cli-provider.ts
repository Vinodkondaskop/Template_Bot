import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
import { codexCandidates, credentialStore, resolveCodex } from './resolve.ts';

/** Features switched off for planning. The model only reads the prompt and images and returns JSON. */
const DISABLED_FEATURES = [
  'shell_tool', 'unified_exec', 'code_mode_host', 'apps', 'plugins', 'hooks', 'multi_agent', 'goals', 'view_image',
  'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'image_generation',
];

export function execArguments(o: { model: string; effort?: string | undefined; workspace: string; schemaPath: string; imagePaths: string[]; credentialStore?: string | null }): string[] {
  return [
    'exec', '--strict-config', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check',
    '--sandbox', 'read-only', '--json', '--color', 'never',
    '-c', 'forced_login_method="chatgpt"', '-c', 'model_provider="openai"', '-c', 'approval_policy="never"',
    '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
    ...(o.credentialStore ? ['-c', `cli_auth_credentials_store=${JSON.stringify(o.credentialStore)}`] : []),
    ...(o.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(o.effort)}`] : []),
    ...DISABLED_FEATURES.flatMap((f) => ['--disable', f]),
    '--model', o.model, '--cd', o.workspace, '--output-schema', o.schemaPath,
    ...o.imagePaths.flatMap((p) => ['--image', p]),
    '-', // prompt comes from stdin
  ];
}

export interface CodexOptions { env?: NodeJS.ProcessEnv; runner?: Runner; executable?: string | null; workRoot?: string; readConfig?: (p: string) => string | null }

export class CodexCliProvider implements ChatGPTProvider {
  readonly #source: NodeJS.ProcessEnv;
  readonly #env: NodeJS.ProcessEnv;
  readonly #run: Runner;
  readonly #fixed: string | null | undefined;
  readonly #readConfig: (p: string) => string | null;
  readonly #workRoot: string;
  #exe: string | null = null;
  #models: ModelInfo[] | null = null;

  constructor(options: CodexOptions = {}) {
    const source = options.env ?? process.env;
    this.#source = source;
    this.#env = childEnvironment(source);
    this.#run = options.runner ?? run;
    this.#fixed = options.executable;
    this.#readConfig = options.readConfig ?? ((p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } });
    this.#workRoot = options.workRoot ?? path.join(source.LOCALAPPDATA ?? os.tmpdir(), 'VigorusAI', 'ChikitsaTemplateAgent', 'inference');
  }

  /** The codex.exe in use: the signed-in one after a status check, else the best installed one. Looked up fresh, so installing Codex while the app runs is picked up. */
  get executable(): string | null {
    if (this.#fixed !== undefined) return this.#fixed;
    return this.#exe ?? resolveCodex(this.#source);
  }

  async #statusOf(exe: string): Promise<SessionStatus> {
    const opts = { env: this.#env, timeoutMs: 45_000 };
    let status, version;
    try {
      [status, version] = await Promise.all([this.#run(exe, ['login', 'status'], opts), this.#run(exe, ['--version'], opts)]);
    } catch {
      return { state: 'unknown', executable: exe, detail: 'Codex could not be started. It may be blocked by antivirus or still being installed. Press "Check again" in a minute.' };
    }
    if (status.ended === 'timeout') return { state: 'unknown', executable: exe, detail: 'Codex took too long to answer (the first start can be slow while Windows scans it). Press "Check again".' };
    const text = `${status.stdout}\n${status.stderr}`;
    if (/^Logged in using ChatGPT\b/m.test(text) && status.code === 0) {
      return { state: 'ready', route: 'codex-cli', cliVersion: version.stdout.trim(), executable: exe };
    }
    // The raw text can contain part of a key, so it is never passed on.
    if (/api key|access token|bedrock|workload identity/i.test(text)) return { state: 'api-key-login', executable: exe, detail: 'Codex on this PC is signed in with an OpenAI API key (or a token), not a ChatGPT account. This app only uses a ChatGPT subscription, never an API key. Use "Sign in with browser" and choose "Sign in with ChatGPT"; Codex on this PC will then use the ChatGPT account instead of the key.' };
    if (/not logged in/i.test(text)) return { state: 'signed-out', executable: exe, detail: 'Codex CLI on this PC has no ChatGPT sign-in yet. Use "Sign in with browser" to sign in once.' };
    return { state: 'unknown', executable: exe, detail: `The Codex sign-in state could not be confirmed (Codex exit ${status.code}). Press "Check again"; if it repeats, use "Sign in with browser".` };
  }

  async sessionStatus(): Promise<SessionStatus> {
    const candidates = this.#fixed !== undefined ? (this.#fixed ? [this.#fixed] : []) : codexCandidates(this.#source).slice(0, 4);
    if (!candidates.length) { this.#exe = null; return { state: 'cli-missing', detail: 'The official Codex CLI is not installed.' }; }
    // Copies normally share one sign-in, but an older copy, or one that reads a different store, can disagree,
    // so every copy is asked and any copy signed in with ChatGPT is used. Otherwise the most telling answer is shown.
    const answers: SessionStatus[] = [];
    for (const exe of candidates) {
      const s = await this.#statusOf(exe);
      if (s.state === 'ready') { if (this.#exe !== exe) this.#models = null; this.#exe = exe; return s; }
      answers.push(s);
    }
    this.#exe = null;
    const rank = ['api-key-login', 'signed-out', 'unknown'];
    return answers.sort((a, b) => rank.indexOf(a.state) - rank.indexOf(b.state))[0]!;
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
      const result = await this.#run(exe, execArguments({ model: model.slug, effort: request.effort, workspace, schemaPath, imagePaths, credentialStore: credentialStore(this.#source, this.#readConfig) }), {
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
