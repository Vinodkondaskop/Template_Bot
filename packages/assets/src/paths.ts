/**
 * Turns what an operator pasted or dropped into a usable local file path (specification §9, step 1).
 * Normal operation uses the native file picker or drag/drop, which already yields a real path;
 * this handles the recovery case of a typed/pasted path or file:// URI, and explains the cases that
 * can never work (links, other machines' paths) instead of passing them on.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type PathProblem =
  | 'EMPTY' | 'REMOTE_LINK' | 'CHATGPT_LINK' | 'NOT_THIS_MACHINE' | 'RELATIVE' | 'BAD_FILE_URL' | 'DEVICE_PATH';

export class PathError extends Error {
  readonly problem: PathProblem;
  constructor(problem: PathProblem, message: string) {
    super(message);
    this.name = 'PathError';
    this.problem = problem;
  }
}

/** Windows device names and namespaces that are never ordinary files. */
const DEVICE = /^(\\\\[.?]\\(?!UNC\\)|(con|prn|aux|nul|com\d|lpt\d)(\.|$))/i;

export function resolveUserPath(input: string, platform: NodeJS.Platform = process.platform): string {
  let value = input.trim().replace(/^["']|["']$/g, '').trim();
  if (!value) throw new PathError('EMPTY', 'Choose a file.');
  if (/^https?:\/\/(chat\.openai\.com|chatgpt\.com)\//i.test(value)) {
    throw new PathError('CHATGPT_LINK', 'This is a ChatGPT link, not a file on this computer. Download the file from ChatGPT once, then choose it here.');
  }
  if (/^(https?|ftp):\/\//i.test(value)) {
    throw new PathError('REMOTE_LINK', 'This is a web link, not a file on this computer. Download it first, then choose the downloaded file.');
  }
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  if (/^file:/i.test(value)) {
    try {
      value = fileURLToPath(value, { windows: win });
    } catch {
      throw new PathError('BAD_FILE_URL', 'This file link could not be read. Choose the file with the Browse button instead.');
    }
  }
  if (win) {
    // Paths from a Linux sandbox or WSL (e.g. /mnt/data/letterhead.png) do not exist on Windows.
    if (/^\/(mnt|home|tmp|workspace|usr|var|data)\b/.test(value) || /^~\//.test(value)) {
      throw new PathError('NOT_THIS_MACHINE', 'This path belongs to another computer or a sandbox, not this PC. Choose the file on this computer.');
    }
    if (DEVICE.test(value) || DEVICE.test(p.basename(value))) throw new PathError('DEVICE_PATH', 'This is a device name, not a file.');
    value = value.replaceAll('/', '\\');
  }
  if (!p.isAbsolute(value)) throw new PathError('RELATIVE', 'Give the full path to the file, or use the Browse button.');
  return p.normalize(value);
}

/** A safe filename for staged copies: never derived from user input beyond an allowlisted extension. */
export function stagedName(id: string, extension: string): string {
  const ext = extension.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
  if (!/^[a-z0-9-]{8,64}$/i.test(id)) throw new Error('Invalid asset id');
  return ext ? `${id}.${ext}` : id;
}
