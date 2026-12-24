import { spawn, spawnSync } from 'node:child_process';

export interface RunOptions {
  cwd?: string;
  env: NodeJS.ProcessEnv;
  stdin?: string;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}
export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  ended: 'exit' | 'timeout' | 'cancelled';
}
export type Runner = (file: string, args: string[], options: RunOptions) => Promise<RunResult>;

const MAX_OUTPUT = 16 * 1024 * 1024;

/** Runs an executable with an argument vector (never a shell) and kills its whole tree on timeout or cancel. */
export const run: Runner = (file, args, options) =>
  new Promise((resolve, reject) => {
    if (options.signal?.aborted) return resolve({ code: null, stdout: '', stderr: '', ended: 'cancelled' });
    const child = spawn(file, args, {
      env: options.env, shell: false, windowsHide: true, ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    let ended: RunResult['ended'] = 'exit';
    let size = 0;
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const stop = (reason: 'timeout' | 'cancelled') => {
      if (ended !== 'exit') return;
      ended = reason;
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      }
      child.kill();
    };
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) stop('cancelled');
      else into.push(chunk);
    };
    const onAbort = () => stop('cancelled');
    const timer = setTimeout(() => stop('timeout'), options.timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', collect(out));
    child.stderr.on('data', collect(err));
    child.stdin.on('error', () => {}); // the child may exit before reading its input
    child.on('error', (e) => { cleanup(); reject(e); });
    child.on('close', (code) => {
      cleanup();
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), ended });
    });
    child.stdin.end(options.stdin ?? '');
  });
