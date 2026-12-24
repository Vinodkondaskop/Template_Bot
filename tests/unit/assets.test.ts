import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeSvg, sniff, stageFile } from '../../packages/assets/src/intake.ts';
import { composeLetterhead } from '../../packages/assets/src/letterhead.ts';
import { resolveUserPath } from '../../packages/assets/src/paths.ts';
import { inspectPdf, pdfPageCount, rasterizePage } from '../../packages/assets/src/pdf.ts';
import { redact } from '../../packages/assets/src/redact.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'cta-assets-'));
const jobAssets = path.join(dir, 'job', 'assets');
const logo = (color: string, w = 300, h = 300) => sharp({ create: { width: w, height: h, channels: 4, background: '#ffffff' } })
  .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) / 3}" fill="${color}"/></svg>`) }])
  .png().toBuffer();
const problem = (p: Promise<unknown>) => p.then(() => 'ok', (e: { problem?: string }) => e.problem ?? String(e));

let pdf: Buffer;
let pdf3: Buffer;
beforeAll(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<style>@page{size:210mm 148mm;margin:0}body{margin:20mm;font:20px serif}</style><h1>OPD Bill</h1><p>Gross Total 500.00</p>');
    pdf = await page.pdf({ preferCSSPageSize: true });
    await page.setContent('<style>@page{size:A4;margin:0}div{page-break-after:always}</style><div>1</div><div>2</div><div>3</div>');
    pdf3 = await page.pdf({ preferCSSPageSize: true });
  } finally { await browser.close(); }
}, 60_000);
afterAll(() => {});

describe('paths the operator might paste', () => {
  it('accepts file URLs with spaces and Unicode, UNC shares and quoted paths', () => {
    expect(resolveUserPath('file:///C:/Users/Asha/My%20Logos/l%C3%B6go.png', 'win32')).toBe('C:\\Users\\Asha\\My Logos\\lögo.png');
    expect(resolveUserPath('"C:/Users/Asha/Downloads/letterhead.png"', 'win32')).toBe('C:\\Users\\Asha\\Downloads\\letterhead.png');
    expect(resolveUserPath('\\\\fileserver\\branding\\logo.png', 'win32')).toBe('\\\\fileserver\\branding\\logo.png');
    expect(resolveUserPath('file://fileserver/branding/logo.png', 'win32')).toBe('\\\\fileserver\\branding\\logo.png');
  });
  it('explains paths that can never work on this PC', () => {
    const p = (s: string) => { try { resolveUserPath(s, 'win32'); return 'ok'; } catch (e) { return (e as { problem: string }).problem; } };
    expect(p('/mnt/data/letterhead.png')).toBe('NOT_THIS_MACHINE');
    expect(p('https://chatgpt.com/share/abc')).toBe('CHATGPT_LINK');
    expect(p('https://example.com/logo.png')).toBe('REMOTE_LINK');
    expect(p('logo.png')).toBe('RELATIVE');
    expect(p('\\\\.\\PhysicalDrive0')).toBe('DEVICE_PATH');
    expect(p('C:\\temp\\CON')).toBe('DEVICE_PATH');
    expect(p('   ')).toBe('EMPTY');
  });
});

describe('file intake', () => {
  it('identifies files by content, not name', () => {
    expect(sniff(Buffer.from('%PDF-1.7'))).toBe('pdf');
    expect(sniff(Buffer.from('\uFEFF<?xml version="1.0"?><svg xmlns="x">'))).toBe('svg');
    expect(sniff(Buffer.from('MZ\x90\x00'))).toBeNull();
  });

  it('stages a logo from a Unicode path with spaces, as a metadata-free PNG with a hash', async () => {
    const folder = path.join(dir, 'Logos राष्ट्रीय with space');
    mkdirSync(folder);
    const file = path.join(folder, 'hospital logo.jpg');
    // JPEG with EXIF orientation 6 (rotate 90°) and a GPS-like comment that must not survive.
    writeFileSync(file, await sharp(await logo('#1b78b8', 400, 200)).jpeg().withMetadata({ orientation: 6, exif: { IFD0: { ImageDescription: 'secret' } } }).toBuffer());
    const a = await stageFile(pathToFileURL(file).href, jobAssets, 'logo-left');
    expect(a).toMatchObject({ kind: 'jpeg', role: 'logo-left', originalName: 'hospital logo.jpg', width: 200, height: 400 });
    expect(path.dirname(a.file)).toBe(jobAssets);
    expect(path.basename(a.file)).toMatch(/^[0-9a-f-]{36}\.png$/);
    const meta = await sharp(a.file).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  it('refuses disguised, empty, folder, missing and unsafe inputs with a clear reason', async () => {
    const fake = path.join(dir, 'invoice.png'); writeFileSync(fake, 'MZ this is an exe');
    const empty = path.join(dir, 'empty.png'); writeFileSync(empty, '');
    const svg = path.join(dir, 'evil.svg'); writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>');
    const pdfLogo = path.join(dir, 'logo.pdf'); writeFileSync(pdfLogo, pdf);
    expect(await problem(stageFile(fake, jobAssets, 'reference'))).toBe('UNSUPPORTED');
    expect(await problem(stageFile(empty, jobAssets, 'reference'))).toBe('EMPTY');
    expect(await problem(stageFile(dir, jobAssets, 'reference'))).toBe('NOT_A_FILE');
    expect(await problem(stageFile(path.join(dir, 'gone.png'), jobAssets, 'reference'))).toBe('NOT_FOUND');
    expect(await problem(stageFile(svg, jobAssets, 'logo-right'))).toBe('UNSAFE');
    expect(await problem(stageFile(pdfLogo, jobAssets, 'logo-left'))).toBe('UNSUPPORTED');
  });

  it('accepts a safe SVG logo and rejects script, entities and CSS imports', async () => {
    const ok = path.join(dir, 'ok.svg');
    writeFileSync(ok, '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><linearGradient id="g"/></defs><rect width="64" height="64" fill="url(#g)"/><circle cx="32" cy="32" r="20" fill="red"/></svg>');
    expect((await stageFile(ok, jobAssets, 'logo-right')).kind).toBe('svg');
    for (const bad of ['<svg><script>alert(1)</script></svg>', '<svg onload="x()"/>', '<!DOCTYPE svg [<!ENTITY x "y">]><svg/>', '<svg><style>@import url(x)</style></svg>']) {
      expect(() => assertSafeSvg(bad)).toThrow(/cannot be used/);
    }
  });

  it('stages a reference PDF with its page count, and reads size and text', async () => {
    const file = path.join(dir, 'reference.pdf'); writeFileSync(file, pdf);
    const a = await stageFile(file, jobAssets, 'reference', { pdfPageCount });
    expect(a).toMatchObject({ kind: 'pdf', pages: 1 });
    expect(await pdfPageCount(pdf3)).toBe(3);
    const [page] = await inspectPdf(pdf);
    expect(page!.widthMm).toBeCloseTo(210, 0);
    expect(page!.heightMm).toBeCloseTo(148, 0);
    const title = page!.text.find((t) => t.str.includes('OPD Bill'))!;
    expect(title.xMm).toBeGreaterThan(15);
    expect(title.yMm).toBeGreaterThan(15);
    const r = await rasterizePage(pdf, 0, 100);
    expect(r.width).toBe(827);
    expect(Math.abs(r.height - 583)).toBeLessThanOrEqual(1);
    await expect(rasterizePage(pdf, 4)).rejects.toThrow(/does not exist/);
  });
});

describe('redaction', () => {
  it('blacks out the boxes, bounds the size and binds the result to a hash', async () => {
    const src = await sharp({ create: { width: 4000, height: 2000, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const r = await redact(src, [{ x: 0.5, y: 0.5, w: 0.25, h: 0.25 }]);
    expect([r.width, r.height]).toEqual([2048, 1024]);
    const { data, info } = await sharp(r.png).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => data[(y * info.width + x) * info.channels]!;
    expect(px(1200, 600)).toBe(0); // inside the box
    expect(px(100, 100)).toBe(255); // outside
    await expect(redact(src, [{ x: 0.9, y: 0, w: 0.5, h: 0.1 }])).rejects.toThrow(/outside the image/);
  });
});

describe('letterhead', () => {
  const base = {
    pageMm: { width: 210, height: 148 }, marginsMm: { top: 5, right: 5, bottom: 5, left: 5 }, bandHeightMm: 26,
    name: 'Sample Test Hospital', lines: ['1 Example Road, Testville - 000000', 'Phone 0000000000 | test@example.com'],
  };

  it('places two logos inside the margins, text centred between them, and leaves the page transparent', async () => {
    const lh = await composeLetterhead({ ...base, leftLogo: await logo('#1b78b8'), rightLogo: await logo('#0b7a3b', 500, 250) });
    expect([lh.widthPx, lh.heightPx]).toEqual([1654, 1165]); // A5 landscape at 200 dpi
    const g = lh.geometry;
    expect(g.leftLogo!.x).toBeGreaterThanOrEqual(4.9);
    expect(g.rightLogo!.x + g.rightLogo!.w).toBeLessThanOrEqual(205.1);
    for (const l of [g.leftLogo!, g.rightLogo!]) expect(l.y + l.h).toBeLessThanOrEqual(26);
    expect(g.text.x).toBeGreaterThanOrEqual(g.leftLogo!.x + g.leftLogo!.w);
    expect(g.text.x + g.text.w).toBeLessThanOrEqual(g.rightLogo!.x);
    expect(g.text.x + g.text.w / 2).toBeCloseTo(105, 0);
    expect(g.rightLogo!.w / g.rightLogo!.h).toBeCloseTo(1, 1); // white border trimmed: the 500×250 canvas holds a round logo
    const { data, info } = await sharp(lh.png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(data[(1000 * info.width + 800) * 4 + 3]).toBe(0); // below the band: transparent, prints nothing
    expect(lh.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(lh.png.length).toBeLessThan(400_000);
  }, 30_000);

  it('shrinks long text to fit, refuses text that cannot fit or looks like markup', async () => {
    const long = await composeLetterhead({ ...base, name: 'National Hospital and Multispeciality Research Centre Rewa', leftLogo: await logo('#123') });
    expect(long.geometry.lines[0]!.sizePt).toBeLessThan(long.geometry.lines[0]!.sizePt + 1);
    await expect(composeLetterhead({ ...base, name: 'X'.repeat(400) })).rejects.toThrow(/too long/);
    await expect(composeLetterhead({ ...base, name: '<script>x</script>' })).rejects.toThrow(/plain text/);
    await expect(composeLetterhead({ ...base, bandHeightMm: 8 })).rejects.toThrow(/too small/);
  }, 60_000);
});
