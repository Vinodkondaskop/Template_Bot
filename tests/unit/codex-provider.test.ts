import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CodexCliProvider } from '../../packages/providers/src/codex/codex-cli-provider.ts';
import { childEnvironment } from '../../packages/providers/src/codex/environment.ts';
import { classifyFailure, parseTurn } from '../../packages/providers/src/codex/events.ts';
import { run, type RunResult, type Runner } from '../../packages/providers/src/codex/process.ts';
import { resolveCodex } from '../../packages/providers/src/codex/resolve.ts';
import { chooseModel } from '../../packages/providers/src/router.ts';

const jsonl = (...events: object[]) => events.map((e) => JSON.stringify(e)).join('\n');
const answer = (text: string) => ({ type: 'item.completed', item: { type: 'agent_message', text } });
const done = { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 2 } };
const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '', ended: 'exit' });
const schema = { type: 'object', additionalProperties: false, required: ['a'], properties: { a: { type: 'integer' } } };
const model = (slug: string, priority: number, description = '', input_modalities = ['text', 'image'], visibility = 'list') =>
  ({ slug, display_name: slug, description, input_modalities, visibility, priority, supported_reasoning_levels: [{ effort: 'low' }] });

function setup(o: { login?: string; exec?: RunResult; models?: object[] } = {}) {
  const calls: { args: string[]; env: NodeJS.ProcessEnv; stdin?: string | undefined }[] = [];
  const runner: Runner = async (_file, args, options) => {
    calls.push({ args, env: options.env, stdin: options.stdin });
    if (args[0] === 'login') return { ...ok(''), stderr: o.login ?? 'Logged in using ChatGPT\n' };
    if (args[0] === '--version') return ok('codex-cli 0.0.0\n');
    if (args[0] === 'debug') return ok(JSON.stringify({ models: o.models ?? [model('m1', 1), model('text-only', 2, '', ['text']), model('secret', 3, '', ['text'], 'hide')] }));
    return o.exec ?? ok(jsonl(answer('{"a":1}'), done));
  };
  const workRoot = mkdtempSync(path.join(os.tmpdir(), 'cta-test-'));
  const provider = new CodexCliProvider({ runner, executable: 'C:\\codex.exe', workRoot, env: { OPENAI_API_KEY: 'sk-x', USERPROFILE: 'C:\\u' } });
  return { provider, calls, workRoot, execs: () => calls.filter((c) => c.args[0] === 'exec') };
}
const code = (c: string) => expect.objectContaining({ code: c });

describe('session', () => {
  it('accepts only a ChatGPT login', async () => {
    expect(await setup().provider.sessionStatus()).toMatchObject({ state: 'ready' });
    expect(await setup({ login: 'Not logged in' }).provider.sessionStatus()).toMatchObject({ state: 'signed-out' });
    expect(await setup({ login: 'something new' }).provider.sessionStatus()).toMatchObject({ state: 'unknown' });
  });
  it('refuses API-key logins, leaks no key text and never starts inference', async () => {
    const s = setup({ login: 'Logged in using an API key - sk-abc***xyz' });
    const status = await s.provider.sessionStatus();
    expect(status.state).toBe('api-key-login');
    expect(JSON.stringify(status)).not.toContain('sk-abc');
    await expect(s.provider.infer({ model: 'm1', prompt: 'x', schema })).rejects.toEqual(code('NOT_CHATGPT_LOGIN'));
    expect(s.execs()).toHaveLength(0);
  });
});

describe('environment and executable', () => {
  it('drops key, provider and base-URL variables', () => {
    const env = childEnvironment({ OPENAI_API_KEY: 'a', CODEX_API_KEY: 'b', CODEX_ACCESS_TOKEN: 'c', OPENAI_BASE_URL: 'd', ANTHROPIC_API_KEY: 'e', USERPROFILE: 'keep', SystemRoot: 'C:\\Windows' });
    expect(env).toEqual({ USERPROFILE: 'keep', SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32;C:\\Windows' });
  });
  it('resolves the native exe behind an npm shim, ignores relative PATH entries', () => {
    const exe = 'C:\\My Tools\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';
    expect(resolveCodex({ PATH: '.;"C:\\My Tools\\npm"' }, (p) => p === exe)).toBe(exe);
    expect(resolveCodex({ PATH: '.;tools' }, () => true)).toBeNull();
  });
});

describe('infer', () => {
  it('sends the prompt by stdin, stays read-only, and cleans up', async () => {
    const s = setup();
    const prompt = 'quote " & calc.exe %PATH%';
    expect((await s.provider.infer({ model: 'm1', prompt, schema })).output).toEqual({ a: 1 });
    const { args, stdin, env } = s.execs()[0]!;
    expect(stdin).toBe(prompt);
    expect(args.join(' ')).not.toContain('calc.exe');
    expect(args.slice(args.indexOf('--sandbox'))[1]).toBe('read-only');
    expect(args).toContain('forced_login_method="chatgpt"');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(readdirSync(s.workRoot)).toEqual([]);
  });
  it('rejects unavailable and hidden models, and images on text-only models', async () => {
    const s = setup();
    const images = [{ path: 'x.png', sha256: '', approvedForUpload: true as const }];
    await expect(s.provider.infer({ model: 'secret', prompt: 'x', schema })).rejects.toEqual(code('MODEL_UNAVAILABLE'));
    await expect(s.provider.infer({ model: 'text-only', prompt: 'x', schema, images })).rejects.toEqual(code('IMAGE_UNSUPPORTED'));
    expect(s.execs()).toHaveLength(0);
  });
  it('refuses an image that changed after approval', async () => {
    const s = setup();
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'cta-img-')), 'ref ü.png');
    writeFileSync(file, 'approved');
    const sha256 = createHash('sha256').update('approved').digest('hex');
    const request = { model: 'm1', prompt: 'x', schema, images: [{ path: file, sha256, approvedForUpload: true as const }] };
    await s.provider.infer(request);
    writeFileSync(file, 'swapped');
    await expect(s.provider.infer(request)).rejects.toEqual(code('IMAGE_CHANGED'));
    expect(s.execs()).toHaveLength(1);
  });
  it.each([
    ['wrong shape', ok(jsonl(answer('{"a":"no"}'), done)), 'INVALID_OUTPUT'],
    ['extra property', ok(jsonl(answer('{"a":1,"b":2}'), done)), 'INVALID_OUTPUT'],
    ['no completion', ok(jsonl(answer('{"a":1}'))), 'INCOMPLETE'],
    ['tool use', ok(jsonl({ type: 'item.started', item: { type: 'command_execution' } }, answer('{"a":1}'), done)), 'TOOL_USE_BLOCKED'],
    ['timeout', { ...ok(''), code: null, ended: 'timeout' as const }, 'TIMEOUT'],
    ['quota', { ...ok(jsonl({ type: 'turn.failed', error: { message: "You've hit your usage limit" } })), code: 1 }, 'QUOTA'],
  ])('rejects %s', async (_n, exec, expected) => {
    const s = setup({ exec });
    await expect(s.provider.infer({ model: 'm1', prompt: 'x', schema })).rejects.toEqual(code(expected));
    expect(readdirSync(s.workRoot)).toEqual([]);
  });
});

describe('events', () => {
  it('rejects damaged streams', () => expect(() => parseTurn('{"type":"turn.comp')).toThrow(/damaged/));
  it('classifies failures', () => {
    expect(classifyFailure('The model foo is not supported')).toBe('MODEL_UNAVAILABLE');
    expect(classifyFailure('stream disconnected')).toBe('NETWORK');
  });
});

describe('router', () => {
  const info = (slug: string, priority: number, description: string, images = true) => ({ slug, displayName: slug, description, images, efforts: [], priority });
  const catalog = [info('top', 1, 'Most capable'), info('cheap', 5, 'Fast and affordable', false), info('small', 9, 'For easier tasks')];
  it('routes by capability and never downgrades silently', () => {
    expect(chooseModel(catalog, { tier: 'high', needsImages: true }).model.slug).toBe('top');
    expect(chooseModel(catalog, { tier: 'light', needsImages: false }).model.slug).toBe('cheap');
    expect(chooseModel(catalog, { tier: 'light', needsImages: true }).model.slug).toBe('small');
    expect(() => chooseModel(catalog, { tier: 'high', needsImages: true, preferred: 'cheap' })).toThrow(/not available/);
  });
});

describe('process runner', () => {
  const env = childEnvironment(process.env);
  it('passes awkward arguments unchanged and stops on timeout and cancel', async () => {
    const arg = 'a "b" & c %PATH% ü';
    expect((await run(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', arg], { env, timeoutMs: 10_000 })).stdout).toBe(arg);
    const forever = ['-e', 'setInterval(()=>{},1000)'];
    expect((await run(process.execPath, forever, { env, timeoutMs: 300 })).ended).toBe('timeout');
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 300);
    expect((await run(process.execPath, forever, { env, timeoutMs: 10_000, signal: abort.signal })).ended).toBe('cancelled');
  }, 30_000); // starts three real processes; slow on Windows when other suites run in parallel
});
