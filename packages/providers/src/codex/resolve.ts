import { existsSync } from 'node:fs';
import path from 'node:path';

const NATIVE = ['vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'];

/**
 * Finds the native codex.exe. The npm .cmd/.ps1 shims are never executed: they need a shell,
 * and a shell would reinterpret arguments.
 */
export function resolveCodex(env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): string | null {
  const pathValue = env.PATH ?? env.Path ?? '';
  const dirs = pathValue.split(';').map((d) => d.trim().replace(/^"|"$/g, '')).filter((d) => path.win32.isAbsolute(d));
  if (env.APPDATA) dirs.push(path.win32.join(env.APPDATA, 'npm'));
  for (const dir of dirs) {
    const candidates = [
      path.win32.join(dir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', ...NATIVE),
      path.win32.join(dir, 'node_modules', '@openai', 'codex-win32-x64', ...NATIVE),
      path.win32.join(dir, 'codex.exe'),
    ];
    const found = candidates.find(exists);
    if (found) return found;
  }
  return null;
}
