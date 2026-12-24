/**
 * Stages operator-chosen files into the job workspace (specification §9 steps 1–2, §7).
 * The agent owns copies of the bytes from here on; nothing later reads the operator's original path.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, open, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { sha256 } from '../../contracts/src/hash.ts';
import { resolveUserPath, stagedName } from './paths.ts';

export type AssetKind = 'png' | 'jpeg' | 'webp' | 'pdf' | 'svg';
export type AssetRole = 'reference' | 'logo-left' | 'logo-right' | 'letterhead';

export interface StagedAsset {
  id: string;
  role: AssetRole;
  originalName: string;
  kind: AssetKind;
  sha256: string;
  bytes: number;
  /** Path inside the job workspace. For images: the re-encoded PNG (no metadata). For PDFs: the original. */
  file: string;
  width?: number;
  height?: number;
  pages?: number;
}

export type IntakeProblem = 'NOT_FOUND' | 'NOT_A_FILE' | 'TOO_LARGE' | 'EMPTY' | 'UNSUPPORTED' | 'UNSAFE' | 'LOCKED'
  | 'CLOUD_OFFLINE' | 'NO_ACCESS' | 'CORRUPT' | 'TOO_MANY_PIXELS' | 'TOO_MANY_PAGES';

export class IntakeError extends Error {
  readonly problem: IntakeProblem;
  constructor(problem: IntakeProblem, message: string) {
    super(message);
    this.name = 'IntakeError';
    this.problem = problem;
  }
}

export const LIMITS = { maxBytes: 40 * 1024 * 1024, maxPixels: 80_000_000, maxPdfPages: 30, minSide: 32 } as const;

export function sniff(head: Uint8Array): AssetKind | null {
  const b = Buffer.from(head);
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  const text = b.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(text)) return 'svg';
  return null;
}

/**
 * SVG logos are rasterised by sharp (librsvg). Anything that can run script, pull external resources
 * or embed other documents is refused rather than "cleaned".
 */
export function assertSafeSvg(svg: string): void {
  const bad = [
    /<script/i, /<foreignObject/i, /<iframe/i, /<embed/i, /<object/i, /\son\w+\s*=/i, /javascript:/i,
    /<!ENTITY/i, /<!DOCTYPE[^>]*\[/i, // entity expansion
    /(?:xlink:)?href\s*=\s*["'](?!#|data:image\/(png|jpe?g|webp);base64,)/i, // only internal or inline raster refs
    /url\(\s*["']?(?!#)/i, /@import/i,
  ];
  const hit = bad.find((re) => re.test(svg));
  if (hit) throw new IntakeError('UNSAFE', 'This SVG contains scripts, links or external content and cannot be used. Export the logo as PNG instead.');
}

function mapFsError(e: NodeJS.ErrnoException): IntakeError {
  switch (e.code) {
    case 'ENOENT': return new IntakeError('NOT_FOUND', 'The file no longer exists at that location. Choose it again.');
    case 'EBUSY': return new IntakeError('LOCKED', 'Another program has this file open. Close it there, or save a copy, then try again.');
    case 'EACCES': case 'EPERM': return new IntakeError('NO_ACCESS', 'Windows did not allow reading this file. Copy it to Documents or Downloads and choose the copy.');
    // OneDrive "online-only" files that cannot be downloaded right now surface as I/O errors.
    case 'EIO': case 'ECLOUDFILE': case 'UNKNOWN':
      return new IntakeError('CLOUD_OFFLINE', 'This file is stored online only (e.g. OneDrive) and could not be downloaded. Right-click it, choose "Always keep on this device", then try again.');
    default: return new IntakeError('NO_ACCESS', `The file could not be read (${e.code ?? 'unknown error'}).`);
  }
}

async function readAll(file: string): Promise<Buffer> {
  let info;
  try { info = await stat(file); } catch (e) { throw mapFsError(e as NodeJS.ErrnoException); }
  if (!info.isFile()) throw new IntakeError('NOT_A_FILE', 'That is a folder or a device, not a file.');
  if (info.size === 0) throw new IntakeError('EMPTY', 'The file is empty.');
  if (info.size > LIMITS.maxBytes) throw new IntakeError('TOO_LARGE', `The file is larger than ${LIMITS.maxBytes / 1024 / 1024} MB.`);
  try {
    const handle = await open(file, 'r');
    try {
      const buf = await handle.readFile();
      if (buf.length !== info.size) throw new IntakeError('CLOUD_OFFLINE', 'The file changed or was only partly available while reading. Try again.');
      return buf;
    } finally { await handle.close(); }
  } catch (e) {
    if (e instanceof IntakeError) throw e;
    throw mapFsError(e as NodeJS.ErrnoException);
  }
}

/** Decodes and re-encodes an image to PNG: applies EXIF orientation, drops all metadata, bounds the pixel count. */
export async function normalizeRaster(bytes: Buffer, kind: AssetKind): Promise<{ png: Buffer; width: number; height: number }> {
  if (kind === 'svg') assertSafeSvg(bytes.toString('utf8'));
  try {
    const image = sharp(bytes, { limitInputPixels: LIMITS.maxPixels, failOn: 'error', ...(kind === 'svg' ? { density: 300 } : {}) }).rotate();
    const { data, info } = await image.png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true });
    if (Math.min(info.width, info.height) < LIMITS.minSide) throw new IntakeError('UNSUPPORTED', `The image is too small (${info.width}×${info.height}). Use a higher-resolution file.`);
    return { png: data, width: info.width, height: info.height };
  } catch (e) {
    if (e instanceof IntakeError) throw e;
    const msg = String((e as Error).message);
    if (/pixel limit/i.test(msg)) throw new IntakeError('TOO_MANY_PIXELS', 'The image has too many pixels to process safely. Reduce its size and try again.');
    throw new IntakeError('CORRUPT', 'The image could not be decoded. It may be damaged or not really an image.');
  }
}

export interface IntakeOptions { pdfPageCount?: (bytes: Buffer) => Promise<number> }

export async function stageFile(input: string, assetsDir: string, role: AssetRole, options: IntakeOptions = {}): Promise<StagedAsset> {
  const source = resolveUserPath(input);
  const bytes = await readAll(source);
  const kind = sniff(bytes.subarray(0, 512));
  if (!kind) throw new IntakeError('UNSUPPORTED', 'Only PNG, JPG, WebP, PDF and SVG files are accepted. (The file\'s contents were checked, not its name.)');
  if (kind === 'pdf' && role !== 'reference') throw new IntakeError('UNSUPPORTED', 'Logos must be images (PNG, JPG, WebP or SVG), not PDF.');
  await mkdir(assetsDir, { recursive: true });
  const id = randomUUID();
  const base = { id, role, originalName: path.basename(source).slice(0, 200), kind };
  if (kind === 'pdf') {
    if (!options.pdfPageCount) throw new IntakeError('UNSUPPORTED', 'PDF support is not available.');
    let pages: number;
    try { pages = await options.pdfPageCount(bytes); } catch { throw new IntakeError('CORRUPT', 'The PDF could not be opened. It may be damaged or password-protected.'); }
    if (pages > LIMITS.maxPdfPages) throw new IntakeError('TOO_MANY_PAGES', `The PDF has ${pages} pages; at most ${LIMITS.maxPdfPages} are accepted. Extract the pages you need.`);
    const file = path.join(assetsDir, stagedName(id, 'pdf'));
    await writeFile(file, bytes, { flag: 'wx' });
    return { ...base, sha256: sha256(bytes), bytes: bytes.length, file, pages };
  }
  const { png, width, height } = await normalizeRaster(bytes, kind);
  const file = path.join(assetsDir, stagedName(id, 'png'));
  await writeFile(file, png, { flag: 'wx' });
  return { ...base, sha256: sha256(png), bytes: png.length, file, width, height };
}
