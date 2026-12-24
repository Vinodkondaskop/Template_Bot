/**
 * PDF reading for references and print previews, using pdf.js with everything active switched off:
 * no scripting, no eval, no fetching of external resources. Fonts and colour profiles come from the
 * local pdfjs-dist package.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const pkgDir = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const dirUrl = (sub: string) => `${pathToFileURL(path.join(pkgDir, sub)).href}/`;

const PT_PER_MM = 72 / 25.4;

/** Opens a PDF; `close` releases the worker and memory (pdf.js v6 owns cleanup on the loading task). */
async function load(bytes: Uint8Array) {
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), // pdf.js takes ownership of the buffer
    isEvalSupported: false,
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    standardFontDataUrl: dirUrl('standard_fonts'),
    cMapUrl: dirUrl('cmaps'), cMapPacked: true,
    wasmUrl: dirUrl('wasm'), iccUrl: dirUrl('iccs'),
    verbosity: 0,
  } as Parameters<typeof pdfjs.getDocument>[0]);
  const doc = await task.promise;
  return Object.assign(doc, { close: () => task.destroy() });
}

export async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await load(bytes);
  try { return doc.numPages; } finally { await doc.close(); }
}

export interface PdfText { str: string; xMm: number; yMm: number; wMm: number; hMm: number }
export interface PdfPageInfo { index: number; widthMm: number; heightMm: number; rotation: number; text: PdfText[] }

/** Page sizes and positioned text (top-left origin, millimetres) for deterministic checks. */
export async function inspectPdf(bytes: Uint8Array): Promise<PdfPageInfo[]> {
  const doc = await load(bytes);
  try {
    const pages: PdfPageInfo[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const text: PdfText[] = [];
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const [, , , , e, f] = item.transform as number[];
        const [x, y] = vp.convertToViewportPoint(e!, f!);
        text.push({ str: item.str, xMm: x / PT_PER_MM, yMm: (y - item.height) / PT_PER_MM, wMm: item.width / PT_PER_MM, hMm: item.height / PT_PER_MM });
      }
      pages.push({ index: i - 1, widthMm: vp.width / PT_PER_MM, heightMm: vp.height / PT_PER_MM, rotation: page.rotate, text });
      page.cleanup();
    }
    return pages;
  } finally { await doc.close(); }
}

/** Renders one page to PNG at the given resolution. Used for reference pages and preview comparison. */
export async function rasterizePage(bytes: Uint8Array, pageIndex: number, dpi = 150): Promise<{ png: Buffer; width: number; height: number }> {
  const doc = await load(bytes);
  try {
    if (pageIndex < 0 || pageIndex >= doc.numPages) throw new RangeError(`Page ${pageIndex + 1} does not exist (the PDF has ${doc.numPages}).`);
    const page = await doc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: dpi / 72 });
    const width = Math.ceil(viewport.width);
    const height = Math.ceil(viewport.height);
    if (width * height > 60_000_000) throw new RangeError('The page is too large to render at this resolution.');
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
    page.cleanup();
    return { png: await canvas.encode('png'), width, height };
  } finally { await doc.close(); }
}
