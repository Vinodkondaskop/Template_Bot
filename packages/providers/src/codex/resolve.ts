import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

const NATIVE = ['vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'];

/** Editors whose official OpenAI ChatGPT/Codex extension ships its own codex.exe. */
const EDITOR_DIRS = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.antigravity', '.antigravity-ide', '.kiro', '.trae', '.positron'];
const EXTENSION = /^openai\.chatgpt-(\d+(?:\.\d+)*)-win32-x64$/;

export interface CodexFs { exists: (p: string) => boolean; list: (dir: string) => string[] }
const realFs: CodexFs = { exists: existsSync, list: (d) => { try { return readdirSync(d); } catch { return []; } } };

const versionKey = (v: string) => v.split('.').map((n) => Number(n));
const newer = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (b[i] ?? 0) - (a[i] ?? 0); if (d) return d; } return 0; };

/**
 * Every official codex.exe on this PC, best first: an explicit choice, then the npm install
 * (`npm install -g @openai/codex`), then standalone installs, then the copy inside the ChatGPT/Codex
 * editor extension (newest first). All of them share one sign-in (CODEX_HOME, normally %USERPROFILE%\.codex),
 * so an operator who signed in through the extension or the Codex app is found too.
 * The npm .cmd/.ps1 shims are never executed: they need a shell, and a shell would reinterpret arguments.
 */
export function codexCandidates(env: NodeJS.ProcessEnv, fs: CodexFs = realFs): string[] {
  const out: string[] = [];
  const add = (p: string) => { if (!out.some((x) => x.toLowerCase() === p.toLowerCase()) && fs.exists(p)) out.push(p); };

  const chosen = env.CHIKITSA_CODEX_PATH?.trim().replace(/^"|"$/g, '');
  if (chosen && path.win32.isAbsolute(chosen)) add(chosen);

  const pathValue = env.PATH ?? env.Path ?? '';
  const dirs = pathValue.split(';').map((d) => d.trim().replace(/^"|"$/g, '')).filter((d) => path.win32.isAbsolute(d));
  if (env.APPDATA) dirs.push(path.win32.join(env.APPDATA, 'npm'));
  for (const dir of dirs) {
    add(path.win32.join(dir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', ...NATIVE));
    add(path.win32.join(dir, 'node_modules', '@openai', 'codex-win32-x64', ...NATIVE));
  }
  for (const dir of dirs) add(path.win32.join(dir, 'codex.exe'));
  if (env.LOCALAPPDATA) {
    add(path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'codex.exe'));
    add(path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'codex.exe'));
  }
  const home = env.USERPROFILE ?? env.HOME;
  if (home && path.win32.isAbsolute(home)) {
    add(path.win32.join(home, 'scoop', 'shims', 'codex.exe'));
    const found: { exe: string; version: number[] }[] = [];
    for (const editor of EDITOR_DIRS) {
      const root = path.win32.join(home, editor, 'extensions');
      for (const name of fs.list(root)) {
        const m = EXTENSION.exec(name);
        if (m) found.push({ exe: path.win32.join(root, name, 'bin', 'windows-x86_64', 'codex.exe'), version: versionKey(m[1]!) });
      }
    }
    found.sort((a, b) => newer(a.version, b.version));
    for (const f of found) add(f.exe);
  }
  return out;
}

/** The best codex.exe, or null when none is installed. */
export function resolveCodex(env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): string | null {
  return codexCandidates(env, { exists, list: realFs.list })[0] ?? null;
}

/**
 * Where the operator's Codex keeps its ChatGPT sign-in ("file", "keyring", "auto" or "ephemeral"), read from the one
 * top-level setting in config.toml. Planning runs with --ignore-user-config, so without this an operator
 * whose sign-in lives in Windows Credential Manager would look signed out. Only this key is read.
 */
export function credentialStore(env: NodeJS.ProcessEnv, read: (p: string) => string | null): 'file' | 'keyring' | 'auto' | 'ephemeral' | null {
  const home = env.CODEX_HOME?.trim() || (env.USERPROFILE ? path.win32.join(env.USERPROFILE, '.codex') : null);
  if (!home) return null;
  const text = read(path.win32.join(home, 'config.toml'));
  if (!text) return null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break; // only the top level, before the first [table]
    const m = /^\s*cli_auth_credentials_store\s*=\s*["']?(file|keyring|auto|ephemeral)["']?\s*(#.*)?$/.exec(line);
    if (m) return m[1] as 'file' | 'keyring' | 'auto' | 'ephemeral';
  }
  return null;
}
