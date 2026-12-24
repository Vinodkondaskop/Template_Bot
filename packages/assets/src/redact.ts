/**
 * Local privacy stage (specification §7): before any reference image can be sent to ChatGPT, the operator
 * covers patient data with boxes (or attests the sample is blank), reviews the result, and approves those
 * exact bytes. The approval is bound to the SHA-256 of the produced image.
 */
import sharp from 'sharp';
import { sha256 } from '../../contracts/src/hash.ts';

/** Normalised rectangle: 0..1 of the image width/height. */
export interface Box { x: number; y: number; w: number; h: number }

export interface RedactionResult { png: Buffer; sha256: string; width: number; height: number; boxes: Box[] }

const MAX_EDGE = 2048;

export function validBox(b: Box): boolean {
  return [b.x, b.y, b.w, b.h].every((n) => Number.isFinite(n)) && b.x >= 0 && b.y >= 0 && b.w > 0 && b.h > 0 && b.x + b.w <= 1.0001 && b.y + b.h <= 1.0001;
}

/** Covers each box with solid black and re-encodes (no metadata). Downscales to a bounded size for upload. */
export async function redact(png: Buffer, boxes: Box[]): Promise<RedactionResult> {
  const bad = boxes.find((b) => !validBox(b));
  if (bad) throw new RangeError('A redaction box is outside the image.');
  const resized = await sharp(png).rotate().resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).png().toBuffer({ resolveWithObject: true });
  const { width, height } = resized.info;
  const rects = boxes.map((b) => {
    const x = Math.floor(b.x * width); const y = Math.floor(b.y * height);
    return `<rect x="${x}" y="${y}" width="${Math.ceil(b.w * width) + 1}" height="${Math.ceil(b.h * height) + 1}" fill="#000"/>`;
  }).join('');
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${rects}</svg>`);
  const out = await sharp(resized.data).composite([{ input: overlay, top: 0, left: 0 }]).png({ compressionLevel: 9 }).toBuffer();
  return { png: out, sha256: sha256(out), width, height, boxes };
}

export interface RedactionApproval {
  sha256: string;
  approvedAt: string;
  /** 'boxes': patient data covered; 'blank-sample': the operator states the reference contains no patient data. */
  basis: 'boxes' | 'blank-sample';
  boxCount: number;
}
