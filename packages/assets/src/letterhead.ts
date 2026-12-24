/**
 * Builds a printable letterhead (specification §9 step 3): up to two logos in the top corners and the
 * operator-confirmed hospital details centred between them, on a transparent page of the exact paper
 * geometry. It is used as the template's page background, which is how a second logo prints natively.
 *
 * Only confirmed facility branding goes in. Patient, bill or user values never do: the inputs are plain
 * identity lines typed or confirmed by the operator.
 */
import sharp, { type OverlayOptions } from 'sharp';
import { sha256 } from '../../contracts/src/hash.ts';

export interface LetterheadInput {
  /** Printed page size with orientation applied, in mm. */
  pageMm: { width: number; height: number };
  marginsMm: { top: number; right: number; bottom: number; left: number };
  /** Height of the branding band from the top of the page. */
  bandHeightMm: number;
  leftLogo?: Buffer;
  rightLogo?: Buffer;
  name: string;
  /** Address, phone, email, website … one entry per printed line. */
  lines: string[];
  fontFamily?: string;
  rule?: boolean;
  color?: string;
  dpi?: number;
}

export interface Rect { x: number; y: number; w: number; h: number }
export interface LetterheadResult {
  png: Buffer;
  sha256: string;
  dataUrl: string;
  widthPx: number;
  heightPx: number;
  /** Where things landed, in mm, for the layout checks and the review screen. */
  geometry: { band: Rect; leftLogo?: Rect; rightLogo?: Rect; text: Rect; lines: { text: string; sizePt: number }[] };
}

export class LetterheadError extends Error {
  constructor(message: string) { super(message); this.name = 'LetterheadError'; }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const PT_PER_MM = 72 / 25.4;

/** Renders one line of text and returns its real ink width in px (not an estimate). */
async function lineWidthPx(text: string, sizePx: number, family: string, bold: boolean): Promise<number> {
  const w = Math.ceil(sizePx * text.length * 1.2 + 40);
  const h = Math.ceil(sizePx * 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><text x="10" y="${sizePx * 1.4}" font-family="${esc(family)}" font-size="${sizePx}" ${bold ? 'font-weight="bold"' : ''} fill="#000">${esc(text)}</text></svg>`;
  try {
    const { info } = await sharp(Buffer.from(svg)).trim({ threshold: 10 }).toBuffer({ resolveWithObject: true });
    return info.width;
  } catch {
    return 0; // nothing visible (e.g. whitespace only)
  }
}

/** Trims empty borders and fits the logo inside a box, preserving aspect ratio. */
async function fitLogo(bytes: Buffer, maxW: number, maxH: number): Promise<{ png: Buffer; w: number; h: number }> {
  let img = sharp(bytes).ensureAlpha();
  try {
    const trimmed = await img.clone().trim({ threshold: 12 }).png().toBuffer();
    img = sharp(trimmed);
  } catch { /* a logo that is entirely one colour cannot be trimmed; use as is */ }
  const { data, info } = await img.resize({ width: Math.max(1, Math.floor(maxW)), height: Math.max(1, Math.floor(maxH)), fit: 'inside', kernel: 'lanczos3' })
    .png().toBuffer({ resolveWithObject: true });
  return { png: data, w: info.width, h: info.height };
}

/**
 * The sample's own header, copied pixel for pixel: the top band of the approved (patient-data covered)
 * sample page, scaled to the page width, on a transparent page of the exact paper geometry.
 */
export async function headerFromSample(input: { samplePng: Buffer; pageMm: { width: number; height: number }; bandHeightMm: number; dpi?: number }): Promise<LetterheadResult> {
  const dpi = input.dpi ?? 200;
  const pxPerMm = dpi / 25.4;
  const W = Math.round(input.pageMm.width * pxPerMm);
  const H = Math.round(input.pageMm.height * pxPerMm);
  const scaled = await sharp(input.samplePng).flatten({ background: '#ffffff' }).resize({ width: W, kernel: 'lanczos3' }).png().toBuffer({ resolveWithObject: true });
  const bandPx = Math.min(scaled.info.height, H, Math.max(1, Math.round(input.bandHeightMm * pxPerMm)));
  if (bandPx < 10) throw new LetterheadError('The header band is too small.');
  const band = await sharp(scaled.data).extract({ left: 0, top: 0, width: W, height: bandPx }).png().toBuffer();
  const png = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: band, left: 0, top: 0 }]).png().toBuffer();
  const bandMm = bandPx / pxPerMm;
  return {
    png, sha256: sha256(png), dataUrl: `data:image/png;base64,${png.toString('base64')}`, widthPx: W, heightPx: H,
    geometry: { band: { x: 0, y: 0, w: input.pageMm.width, h: bandMm }, text: { x: 0, y: 0, w: input.pageMm.width, h: bandMm }, lines: [] },
  };
}

export async function composeLetterhead(input: LetterheadInput): Promise<LetterheadResult> {
  const dpi = input.dpi ?? 200;
  const pxPerMm = dpi / 25.4;
  const W = Math.round(input.pageMm.width * pxPerMm);
  const H = Math.round(input.pageMm.height * pxPerMm);
  const m = input.marginsMm;
  const family = input.fontFamily ?? "'Times New Roman', Times, serif";
  const color = /^#[0-9a-f]{3,8}$/i.test(input.color ?? '') ? input.color! : '#111111';
  const name = input.name.trim();
  const lines = input.lines.map((l) => l.trim()).filter(Boolean);
  if (!name) throw new LetterheadError('The hospital name is required.');
  if (lines.length > 4) throw new LetterheadError('At most four detail lines fit in a letterhead band.');
  if (/[{}<>]/.test(name + lines.join(''))) throw new LetterheadError('Letterhead text must be plain text.');

  const top = m.top * pxPerMm;
  const left = m.left * pxPerMm;
  const right = W - m.right * pxPerMm;
  const bandBottom = input.bandHeightMm * pxPerMm;
  const ruleGap = input.rule === false ? 0 : 2 * pxPerMm;
  const contentH = bandBottom - top - ruleGap - 1 * pxPerMm;
  if (contentH < 8 * pxPerMm) throw new LetterheadError('The letterhead band is too small for the page margin. Increase its height.');

  const gap = 4 * pxPerMm;
  const logoMaxW = (right - left) * 0.22;
  const composites: OverlayOptions[] = [];
  const geometry: LetterheadResult['geometry'] = {
    band: { x: 0, y: 0, w: input.pageMm.width, h: input.bandHeightMm }, text: { x: 0, y: 0, w: 0, h: 0 }, lines: [],
  };
  const toMm = (r: Rect): Rect => ({ x: r.x / pxPerMm, y: r.y / pxPerMm, w: r.w / pxPerMm, h: r.h / pxPerMm });

  let leftEdge = left;
  let rightEdge = right;
  if (input.leftLogo) {
    const logo = await fitLogo(input.leftLogo, logoMaxW, contentH);
    const y = Math.round(top + (contentH - logo.h) / 2);
    composites.push({ input: logo.png, left: Math.round(left), top: y });
    geometry.leftLogo = toMm({ x: Math.round(left), y, w: logo.w, h: logo.h });
    leftEdge = left + logo.w + gap;
  }
  if (input.rightLogo) {
    const logo = await fitLogo(input.rightLogo, logoMaxW, contentH);
    const x = Math.floor(right - logo.w);
    const y = Math.round(top + (contentH - logo.h) / 2);
    composites.push({ input: logo.png, left: x, top: y });
    geometry.rightLogo = toMm({ x, y, w: logo.w, h: logo.h });
    rightEdge = x - gap;
  }
  // Keep the text centred on the page: the usable width is symmetric around the centre.
  const centre = W / 2;
  const half = Math.min(centre - leftEdge, rightEdge - centre);
  if (half < 25 * pxPerMm) throw new LetterheadError('The logos leave too little room for the hospital details. Use smaller logos or a wider page.');
  const avail = half * 2;

  // Sizes relative to the band, shrunk until each line's measured width fits.
  const specs = [{ text: name, bold: true, size: contentH * 0.30 }, ...lines.map((text) => ({ text, bold: false, size: contentH * 0.15 }))];
  const totalH = () => specs.reduce((s, l) => s + l.size * 1.25, 0);
  while (totalH() > contentH) for (const s of specs) s.size *= 0.95;
  for (const s of specs) {
    for (let i = 0; i < 40 && (await lineWidthPx(s.text, s.size, family, s.bold)) > avail; i++) s.size *= 0.95;
    if (s.size < 6 * (dpi / 72)) throw new LetterheadError(`"${s.text}" is too long to print legibly in the letterhead. Shorten it or split it into two lines.`);
  }
  let y = top + (contentH - totalH()) / 2;
  const texts = specs.map((s) => {
    y += s.size;
    const el = `<text x="${centre}" y="${y.toFixed(1)}" text-anchor="middle" font-family="${esc(family)}" font-size="${s.size.toFixed(1)}" ${s.bold ? 'font-weight="bold"' : ''} fill="${color}">${esc(s.text)}</text>`;
    y += s.size * 0.25;
    geometry.lines.push({ text: s.text, sizePt: +((s.size / pxPerMm) * PT_PER_MM).toFixed(1) });
    return el;
  }).join('');
  const textTop = top + (contentH - totalH()) / 2;
  geometry.text = toMm({ x: centre - half, y: textTop, w: half * 2, h: totalH() });
  const rule = input.rule === false ? '' : `<line x1="${left}" x2="${right}" y1="${bandBottom - ruleGap / 2}" y2="${bandBottom - ruleGap / 2}" stroke="${color}" stroke-width="${(0.35 * pxPerMm).toFixed(2)}"/>`;
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${texts}${rule}</svg>`);

  const png = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } })
    .composite([{ input: svg, top: 0, left: 0 }, ...composites])
    .png({ compressionLevel: 9, palette: true, quality: 95, colours: 256 })
    .toBuffer();
  return { png, sha256: sha256(png), dataUrl: `data:image/png;base64,${png.toString('base64')}`, widthPx: W, heightPx: H, geometry };
}
