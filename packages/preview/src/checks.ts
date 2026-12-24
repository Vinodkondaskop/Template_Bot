/**
 * Deterministic print checks (specification §11). They read a printed PDF (text with positions, page sizes,
 * and optionally a raster of page 1) and compare it with what the template and the synthetic data say
 * must be there. No model is involved, and no single "match %" is produced: each check passes or fails
 * with evidence.
 */
import sharp from 'sharp';
import type { PdfPageInfo } from '../../assets/src/pdf.ts';
import { pageDimensionsMm, type Template, type TemplateBlock, type TemplateElement } from '../../native/src/index.ts';

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'skip';
export interface CheckResult { id: string; status: CheckStatus; message: string; evidence?: string[] }

export interface CheckInput {
  template: Template;
  data: Record<string, any>;
  pages: PdfPageInfo[];
  /** PNG of page 1 at known DPI, for the letterhead visibility check. */
  firstPage?: { png: Buffer; dpi: number };
  /** Height of the letterhead's branding band, when the template uses one. */
  letterheadHeightMm?: number;
  /** A compact fixture that is expected to fit on the template's own page count. */
  compact?: boolean;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toUpperCase();
const RAW = [/\{\{/, /\}\}/, /\bundefined\b/i, /\bNaN\b/, /\[object Object\]/, /_{6,}/, /\bnull\b/];

function placed(t: Template): TemplateBlock[] {
  return [...new Set(t.pages.flatMap((p) => p.layout))].map((id) => t.blocks[id]).filter((b): b is TemplateBlock => !!b && b.visible !== false);
}

function get(data: Record<string, any>, key: string): unknown {
  return key.split('.').reduce<any>((o, k) => (o == null ? undefined : o[k]), data);
}

function visibleTexts(els: TemplateElement[] | undefined, out: string[] = []): string[] {
  for (const e of els ?? []) {
    if (e.visible === false) continue;
    if (e.type === 'text' && e.content && !e.dataBinding && !/\{\{/.test(e.content)) out.push(e.content);
    visibleTexts(e.children, out);
  }
  return out;
}

export async function runChecks(input: CheckInput): Promise<CheckResult[]> {
  const { template: t, data, pages } = input;
  const results: CheckResult[] = [];
  const all = pages.flatMap((p) => p.text);
  // pdf.js splits runs differently per renderer; joining per page and comparing normalised text is robust.
  const joined = norm(pages.map((p) => p.text.map((x) => x.str).join(' ')).join(' '));
  const has = (s: string) => joined.includes(norm(s));
  const add = (id: string, status: CheckStatus, message: string, evidence?: string[]) =>
    results.push({ id, status, message, ...(evidence?.length ? { evidence: evidence.slice(0, 20) } : {}) });

  // 1. Physical page size (within 1 mm, either orientation is wrong if swapped).
  const want = pageDimensionsMm(t);
  const off = pages.filter((p) => Math.abs(p.widthMm - want.width) > 1 || Math.abs(p.heightMm - want.height) > 1);
  add('page-size', off.length ? 'fail' : 'pass', off.length
    ? `Expected ${want.width}×${want.height} mm, got ${off.map((p) => `${p.widthMm.toFixed(1)}×${p.heightMm.toFixed(1)}`).join(', ')}`
    : `${pages.length} page(s) at ${want.width}×${want.height} mm`);

  // 2. Nothing unresolved or broken printed.
  const raw = all.filter((x) => RAW.some((re) => re.test(x.str))).map((x) => x.str);
  add('no-raw-values', raw.length ? 'fail' : 'pass', raw.length ? 'Unresolved placeholders or broken values printed' : 'No placeholders, undefined, NaN or blank lines printed', raw);

  // 3. Every configured label prints.
  const blocks = placed(t);
  const labels: string[] = [];
  for (const b of blocks) {
    labels.push(...visibleTexts(b.children));
    for (const f of b.dataFields?.fields ?? []) if (f.visible && get(data, f.key) != null && String(get(data, f.key)).trim()) labels.push(f.label);
    const tc = b.tableConfig;
    if (tc && Array.isArray(data[tc.dataBinding]) && data[tc.dataBinding].length) {
      for (const c of tc.columns) if (c.visible !== false && c.header) labels.push(c.header);
      for (const r of tc.totalsRows ?? []) if (r.visible !== false && get(data, r.dataKey) != null) labels.push(r.label);
    }
  }
  const missingLabels = [...new Set(labels.map((l) => l.replace(/:\s*$/, '')))].filter((l) => l.trim() && !has(l));
  add('labels', missingLabels.length ? 'fail' : 'pass', missingLabels.length ? 'Configured labels missing from the print' : `${labels.length} labels printed`, missingLabels);

  // 4. Bound values from the synthetic data print (proves bindings resolve).
  const values: string[] = [];
  for (const b of blocks) {
    for (const f of b.dataFields?.fields ?? []) {
      const v = f.visible ? get(data, f.key) : undefined;
      if (v != null && String(v).trim()) values.push(String(v));
    }
    for (const r of b.tableConfig?.totalsRows ?? []) {
      const v = r.visible !== false ? get(data, r.dataKey) : undefined;
      if (v != null) values.push(String(v));
    }
  }
  const missingValues = values.filter((v) => !has(v));
  add('bound-values', missingValues.length ? 'fail' : 'pass', missingValues.length ? 'Data values did not print (binding or layout problem)' : `${values.length} bound values printed`, missingValues);

  // 5. No table row lost (pagination must carry every row).
  for (const b of blocks) {
    const tc = b.tableConfig;
    const rows = tc ? data[tc.dataBinding] : undefined;
    if (!tc || !Array.isArray(rows) || !rows.length) continue;
    const descCol = tc.columns.find((c) => c.visible !== false && c.dataKey === 'description');
    if (!descCol) { add(`rows:${b.id}`, 'skip', 'No description column to identify rows by'); continue; }
    const lost = rows.map((r: Record<string, unknown>) => String(r.description ?? '')).filter((d: string) => d && !has(d));
    add(`rows:${b.id}`, lost.length ? 'fail' : 'pass', lost.length ? `${lost.length} of ${rows.length} rows are missing from the print` : `All ${rows.length} rows printed`, lost);
  }

  // 6. Nothing printed outside the page.
  const outside = pages.flatMap((p) => p.text.filter((x) => x.xMm < -0.5 || x.yMm < -0.5 || x.xMm + x.wMm > p.widthMm + 0.5 || x.yMm + x.hMm > p.heightMm + 0.5).map((x) => `p${p.index + 1}: ${x.str}`));
  add('within-page', outside.length ? 'fail' : 'pass', outside.length ? 'Text printed outside the page (clipped)' : 'All text inside the page', outside);

  // 7. Content overlapping itself (e.g. table rows running into the signature).
  const overlaps: string[] = [];
  for (const p of pages) {
    const items = p.text.filter((x) => x.wMm > 0.5 && x.hMm > 0.5);
    for (let i = 0; i < items.length && overlaps.length < 10; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!; const b = items[j]!;
        const ix = Math.min(a.xMm + a.wMm, b.xMm + b.wMm) - Math.max(a.xMm, b.xMm);
        const iy = Math.min(a.yMm + a.hMm, b.yMm + b.hMm) - Math.max(a.yMm, b.yMm);
        if (ix > 1 && iy > Math.min(a.hMm, b.hMm) * 0.5) overlaps.push(`p${p.index + 1}: "${a.str}" overlaps "${b.str}"`);
      }
    }
  }
  add('no-overlap', overlaps.length ? 'fail' : 'pass', overlaps.length ? 'Printed text collides' : 'No colliding text', overlaps);

  // 8. Letterhead: nothing prints into its band, and the band actually printed.
  if (input.letterheadHeightMm) {
    const band = input.letterheadHeightMm;
    const intruders = pages.flatMap((p) => p.text.filter((x) => x.yMm < band - 0.5).map((x) => `p${p.index + 1}: ${x.str}`));
    add('letterhead-clear', intruders.length ? 'fail' : 'pass', intruders.length ? 'Text prints over the letterhead branding' : 'Letterhead band is clear of other text', intruders);
    if (input.firstPage) {
      const { png, dpi } = input.firstPage;
      const pxPerMm = dpi / 25.4;
      const { data: px, info } = await sharp(png).removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true });
      const bandRows = Math.min(info.height, Math.round(band * pxPerMm));
      let ink = 0;
      for (let y = 0; y < bandRows; y++) for (let x = 0; x < info.width; x++) if (px[y * info.width + x]! < 200) ink++;
      const ratio = ink / (bandRows * info.width);
      add('letterhead-printed', ratio > 0.005 ? 'pass' : 'fail', ratio > 0.005
        ? `Letterhead printed (${(ratio * 100).toFixed(1)}% ink in the band)`
        : 'The letterhead did not print. The print service may not render page backgrounds.');
    } else add('letterhead-printed', 'skip', 'No raster supplied');
  }

  // 9. Compact documents stay on their page count; anything longer must paginate, never shrink below the native cap.
  if (input.compact) {
    add('page-count', pages.length <= t.pages.length ? 'pass' : 'fail', pages.length <= t.pages.length
      ? `Fits on ${pages.length} page(s)` : `Printed ${pages.length} pages; expected ${t.pages.length} (a blank or overflow page)`);
  }
  return results;
}

/** Proves values are dynamic: nothing specific to one invoice may appear when another is printed. */
export function crossFixtureLeaks(printOfB: PdfPageInfo[], dataA: Record<string, any>, dataB: Record<string, any>): CheckResult {
  const flat = (o: unknown, out: string[] = []): string[] => {
    if (typeof o === 'string') out.push(o);
    else if (Array.isArray(o)) o.forEach((x) => flat(x, out));
    else if (o && typeof o === 'object') Object.values(o).forEach((x) => flat(x, out));
    return out;
  };
  const textB = norm(printOfB.map((p) => p.text.map((x) => x.str).join(' ')).join(' '));
  const inB = new Set(flat(dataB).map(norm));
  const leaks = [...new Set(flat(dataA).map(norm))].filter((v) => v.length >= 6 && !inB.has(v) && textB.includes(v));
  return leaks.length
    ? { id: 'dynamic-values', status: 'fail', message: 'Values from another invoice printed. They are fixed in the template, not bound.', evidence: leaks.slice(0, 20) }
    : { id: 'dynamic-values', status: 'pass', message: 'No values from the other invoice printed' };
}

export const failed = (r: CheckResult[]) => r.filter((x) => x.status === 'fail');
