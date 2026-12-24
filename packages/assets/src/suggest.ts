/**
 * Suggestions that save the operator work on a sample bill. They are only suggestions: the operator still
 * reviews the covered image and approves it before anything is sent to ChatGPT.
 *
 * - detectPaper: the standard paper a PDF page is printed on.
 * - suggestCovers: boxes over values printed next to patient-identifying labels (text PDFs only; scanned
 *   pages and photos have no text layer, so the operator draws the boxes).
 */
import type { PdfPageInfo, PdfText } from './pdf.ts';
import type { Box } from './redact.ts';

const PAPERS = [{ preset: 'A4', w: 210, h: 297 }, { preset: 'A5', w: 148, h: 210 }, { preset: 'Letter', w: 215.9, h: 279.4 }] as const;

export function detectPaper(widthMm: number, heightMm: number): { preset: 'A4' | 'A5' | 'Letter'; orientation: 'portrait' | 'landscape' } | null {
  for (const p of PAPERS) {
    if (Math.abs(widthMm - p.w) <= 5 && Math.abs(heightMm - p.h) <= 5) return { preset: p.preset, orientation: 'portrait' };
    if (Math.abs(widthMm - p.h) <= 5 && Math.abs(heightMm - p.w) <= 5) return { preset: p.preset, orientation: 'landscape' };
  }
  return null;
}

/** Labels whose values identify a patient or their visit. */
const LABEL = /^(patient(\s*'?s)?(\s*name)?|pt\.?\s*name|name|uhid(\s*no\.?)?|mrn|mr\s*no\.?|ip\s*no\.?|op\s*no\.?|ipd\s*no\.?|opd\s*no\.?|reg(istration)?\.?\s*no\.?|abha(\s*(no|id|number))?|aadhaa?r(\s*no\.?)?|mobile(\s*no\.?)?|mob\.?|phone(\s*no\.?)?|ph\.?|contact(\s*no\.?)?|address|addr\.?|age|sex|gender|age\s*\/\s*(sex|gender)|dob|date\s*of\s*birth|guardian|relative|s\/o|d\/o|w\/o|c\/o|referred\s*by|ref\.?\s*by|ref\.?\s*doctor|consultant|doctor|dr\.?\s*name|bill\s*no\.?|invoice\s*no\.?|receipt\s*no\.?|bill\s*date|admission\s*date|discharge\s*date|visit\s*date|date|ward|bed(\s*no\.?)?|room(\s*no\.?)?|policy\s*no\.?|tpa|insurance)$/i;
const isLabel = (s: string) => LABEL.test(s.trim().replace(/\s*[:.\-–]+\s*$/, ''));
const isColon = (s: string) => /^[:.\-–]+$/.test(s.trim());

/** Labels that start the bill body (contact labels also appear in the hospital header, so they do not count). */
const BODY = /^(patient|pt\.?\s*name|uhid|mrn|mr\s*no|ip\s*no|op\s*no|ipd|opd\s*no|reg|abha|bill\s*(no|date)|invoice\s*no|receipt\s*no|age|sex|gender|dob|admission|visit\s*date|consultant|referred|ref\.)/i;
const labelOf = (s: string) => { const m = /^(.{2,30}?)\s*[:–-]/.exec(s); return isLabel(s) ? s : m && isLabel(m[1]!) ? m[1]! : null; };

/** Where the header ends: just above the first bill-body label on the page (mm from the top), if found. */
export function detectHeaderMm(page: PdfPageInfo): number | null {
  let first = bodyTop(page);
  if (first === null) return null;
  // The document title ("OPD Bill", "Tax Invoice" …) prints natively, so the header ends above it.
  const above = page.text.filter((t) => t.yMm < first! - 1).sort((x, y) => y.yMm - x.yMm);
  const title = above[0];
  if (title && title.str.trim().length <= 40 && /\b(bill|invoice|receipt|report|summary|slip|estimate|statement|prescription|memo)\b/i.test(title.str)) first = title.yMm;
  const mm = Math.round(first - 2);
  return mm >= 12 && mm <= 90 ? mm : null;
}
function bodyTop(page: PdfPageInfo): number | null {
  return page.text.filter((t) => { const l = labelOf(t.str); return !!l && BODY.test(l.trim()); })
    .reduce<number | null>((m, t) => (m === null || t.yMm < m ? t.yMm : m), null);
}

export function suggestCovers(page: PdfPageInfo): Box[] {
  // The hospital's own header (its phone, address …) is not patient data: only look below it.
  const top = bodyTop(page);
  const items = page.text.filter((t) => t.str.trim() && (top === null || t.yMm >= top - 1));
  const boxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
  const sameLine = (a: PdfText, b: PdfText) => Math.abs((a.yMm + a.hMm / 2) - (b.yMm + b.hMm / 2)) < Math.max(a.hMm, b.hMm) * 0.6;

  for (const it of items) {
    // "Label: value" in one text run.
    const inline = /^(.{2,30}?)\s*[:–-]\s*(\S.*)$/.exec(it.str);
    if (inline && isLabel(inline[1]!)) {
      const start = it.xMm + it.wMm * (it.str.indexOf(inline[2]!) / it.str.length);
      boxes.push({ x0: start, y0: it.yMm, x1: it.xMm + it.wMm, y1: it.yMm + it.hMm });
      continue;
    }
    if (!isLabel(it.str)) continue;
    // "Label" followed by value runs on the same line, up to the next label or a wide gap.
    const right = items.filter((o) => o !== it && sameLine(it, o) && o.xMm >= it.xMm + it.wMm - 0.5).sort((a, b) => a.xMm - b.xMm);
    let edge = it.xMm + it.wMm;
    let cover: { x0: number; y0: number; x1: number; y1: number } | null = null;
    for (const o of right) {
      if (o.xMm - edge > 60 || isLabel(o.str)) break;
      edge = o.xMm + o.wMm;
      if (isColon(o.str)) continue;
      cover = cover
        ? { x0: Math.min(cover.x0, o.xMm), y0: Math.min(cover.y0, o.yMm), x1: Math.max(cover.x1, o.xMm + o.wMm), y1: Math.max(cover.y1, o.yMm + o.hMm) }
        : { x0: o.xMm, y0: o.yMm, x1: o.xMm + o.wMm, y1: o.yMm + o.hMm };
    }
    if (cover) boxes.push(cover);
  }

  const pad = 1;
  return boxes.map((b) => {
    const x = Math.max(0, b.x0 - pad), y = Math.max(0, b.y0 - pad);
    return { x: x / page.widthMm, y: y / page.heightMm, w: Math.min(page.widthMm - x, b.x1 - b.x0 + 2 * pad) / page.widthMm, h: Math.min(page.heightMm - y, b.y1 - b.y0 + 2 * pad) / page.heightMm };
  }).filter((b) => b.w > 0.003 && b.h > 0.003);
}
