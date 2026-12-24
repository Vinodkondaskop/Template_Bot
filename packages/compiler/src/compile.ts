/**
 * NativeCompiler (specification §8): base native template + validated LayoutPlan → candidate native template.
 *
 * - Starts from the base the operator chose (the live template for an update, the native default or a
 *   chosen template for a new one) and changes only what the plan names. `null` sections are untouched.
 * - New blocks come from Chikitsa's own factories (packages/native); block shapes are never hand-written.
 * - Every change is recorded as a typed operation for the review screen and the audit log.
 * - The result is passed through the editor's own migrations, then the plan's intent is re-checked, so
 *   what is previewed and approved is exactly what the editor will hold after loading it.
 */
import { hashOf } from '../../contracts/src/hash.ts';
import type { FieldPlan, InformationPlan, LayoutPlan } from '../../contracts/src/plan.ts';
import {
  catalogVersion, createBlock, migrate,
  type ElementStyle, type Template, type TemplateBlock, type TemplateElement, type TemplateField,
} from '../../native/src/index.ts';
import { validatePlan, type PlanFinding } from './validate-plan.ts';

export interface CompileAssets {
  /** Letterhead PNG already validated and staged by the asset engine. */
  letterhead?: { dataUrl: string; sha256: string };
}

export interface Operation {
  op: 'setPaper' | 'setTheme' | 'setBackground' | 'setHeader' | 'setInformation' | 'setReceiptDetails'
    | 'setTable' | 'addBlock' | 'setSignature' | 'setFooter';
  target: string;
  summary: string;
}

export interface CompileResult {
  candidate: Template;
  operations: Operation[];
  /** Requested in the plan but not representable natively; reported to the operator, never faked. */
  unsupported: string[];
  warnings: PlanFinding[];
  manifest: { catalogVersion: string; planHash: string; baseHash: string; candidateHash: string; assetHashes: string[] };
}

export class CompileError extends Error {
  readonly findings: PlanFinding[];
  constructor(message: string, findings: PlanFinding[] = []) {
    super(message);
    this.name = 'CompileError';
    this.findings = findings;
  }
}

/** Children are addressed by the part after `<blockId>__`, so blocks with any id work. */
const suffix = (el: TemplateElement) => el.id.slice(el.id.indexOf('__') + 2);

function findChild(els: TemplateElement[] | undefined, name: string): TemplateElement | undefined {
  for (const el of els ?? []) {
    if (el.id.includes('__') && suffix(el) === name) return el;
    const deep = findChild(el.children, name);
    if (deep) return deep;
  }
  return undefined;
}

const px = (n: number) => `${+n.toFixed(2)}px`;
const mm = (n: number) => `${+n.toFixed(2)}mm`;

/** Blocks of a type that actually print (referenced by a page layout), in page order. */
function placedBlocks(t: Template, type: string): TemplateBlock[] {
  const ids = t.pages.flatMap((p) => p.layout).filter((id, i, all) => all.indexOf(id) === i);
  return ids.map((id) => t.blocks[id]).filter((b): b is TemplateBlock => !!b && b.type === type);
}

function applyFields(fields: TemplateField[], wanted: FieldPlan[]): TemplateField[] {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const chosen = wanted.map(({ field, label }) => {
    const f = byId.get(field)!;
    return { ...f, visible: true, ...(label !== null ? { label } : {}) };
  });
  const picked = new Set(wanted.map((w) => w.field));
  return [...chosen, ...fields.filter((f) => !picked.has(f.id)).map((f) => ({ ...f, visible: false }))];
}

function applyGrid(block: TemplateBlock, g: InformationPlan) {
  const df = block.dataFields!;
  df.gridColumns = g.columns;
  df.gridStyle = { ...df.gridStyle, gridTemplateColumns: `repeat(${g.columns}, 1fr)` };
  if (g.fontSizePx !== null) {
    df.fieldStyle = { ...df.fieldStyle, fontSize: px(g.fontSizePx) };
    df.valueStyle = { ...df.valueStyle, fontSize: px(g.fontSizePx) };
    df.labelStyle = { ...df.labelStyle, fontSize: px(Math.max(7, g.fontSizePx - 1)) };
  }
  df.fields = applyFields(df.fields, g.fields);
  const meta = findChild(block.children, 'meta-row');
  if (meta) meta.visible = g.showMetaRow;
}

export function compile(base: Template, plan: unknown, assets: CompileAssets = {}): CompileResult {
  const review = validatePlan(plan, base.type);
  if (!review.ok) throw new CompileError('The plan is not valid for this template.', review.errors);
  const p = plan as LayoutPlan;
  const t: Template = structuredClone(base);
  const ops: Operation[] = [];
  const unsupported: string[] = [];
  const warnings: PlanFinding[] = [...review.warnings];

  if (p.paper) {
    t.pageLayout = { size: p.paper.preset, orientation: p.paper.orientation, margins: { ...p.paper.marginMm } };
    ops.push({ op: 'setPaper', target: 'pageLayout', summary: `${p.paper.preset} ${p.paper.orientation}, margins ${Object.values(p.paper.marginMm).join('/')} mm` });
  }

  if (p.theme) {
    t.styles = {
      ...t.styles, font: p.theme.font, fontSize: px(p.theme.baseFontSizePx), lineHeight: String(p.theme.lineHeight),
      blockGap: px(p.theme.blockGapPx), shrinkToFit: p.theme.shrinkToFit,
    };
    ops.push({ op: 'setTheme', target: 'styles', summary: `${p.theme.font} ${p.theme.baseFontSizePx}px, line ${p.theme.lineHeight}, gap ${p.theme.blockGapPx}px, shrink-to-fit ${p.theme.shrinkToFit ? 'on' : 'off'}` });
  }

  const headers = placedBlocks(t, 'header');
  if (p.branding?.mode === 'letterhead') {
    if (!assets.letterhead) throw new CompileError('The plan uses a letterhead, but no approved letterhead image was supplied.');
    Object.assign(t, {
      backgroundUrl: assets.letterhead.dataUrl, backgroundFit: 'contain', backgroundOpacity: 1, backgroundScale: 1,
      backgroundWidth: '100%', backgroundHeight: '100%', backgroundPositionX: 50, backgroundPositionY: 50,
    } satisfies Partial<Template>);
    ops.push({ op: 'setBackground', target: 'page', summary: `Letterhead ${assets.letterhead.sha256.slice(0, 12)} as full-page background (contain, 100%)` });
  } else if (p.branding?.mode === 'native-header' && t.backgroundUrl) {
    warnings.push({ path: '/branding', message: 'The base template has a page background. It is kept; remove it in the editor if it duplicates the header.' });
  }

  for (const h of headers) {
    const changes: string[] = [];
    if (p.branding) {
      const letterhead = p.branding.mode === 'letterhead';
      for (const name of ['logo', 'hospital-name', 'address', 'contact']) {
        const el = findChild(h.children, name);
        if (el) el.visible = !letterhead;
      }
      // The emptied text column still takes `flex: 1` and would push the title aside; hide it too.
      const column = findChild(h.children, 'left');
      if (column) column.visible = !letterhead;
      if (letterhead) {
        // The hidden branding's space is replaced by padding that clears the letterhead's branding band.
        const clear = Math.max(0, p.branding.letterheadHeightMm! - (t.pageLayout.margins.top ?? 0));
        h.style = { ...h.style, justifyContent: 'center', paddingTop: mm(clear) };
        const right = findChild(h.children, 'right');
        if (right) right.style = { ...right.style, alignItems: 'center', textAlign: 'center' };
        changes.push(`branding hidden (letterhead prints it), ${clear.toFixed(1)} mm reserved`);
      } else {
        changes.push('native logo, name, address and contact shown');
      }
    }
    if (p.documentTitle !== null) {
      const title = findChild(h.children, 'doc-type');
      if (title) {
        title.content = p.documentTitle;
        title.visible = true;
        if (p.branding?.mode === 'letterhead') title.style = { ...title.style, textAlign: 'center' } satisfies ElementStyle;
        changes.push(`title "${p.documentTitle}"`);
      } else unsupported.push(`Document title "${p.documentTitle}": header ${h.id} has no title element.`);
    }
    if (changes.length) ops.push({ op: 'setHeader', target: h.id, summary: changes.join('; ') });
  }
  if (!headers.length && (p.documentTitle !== null || p.branding)) unsupported.push('The base template has no header block, so the title/branding change could not be placed.');

  if (p.information) {
    const blocks = placedBlocks(t, 'info');
    if (!blocks.length) unsupported.push('The base template has no Information block.');
    for (const b of blocks) {
      applyGrid(b, p.information);
      ops.push({ op: 'setInformation', target: b.id, summary: `${p.information.columns} columns: ${p.information.fields.map((f) => f.label ?? f.field).join(', ')}` });
    }
  }

  if (p.receiptDetails) {
    for (const b of placedBlocks(t, 'receipt_info')) {
      applyGrid(b, p.receiptDetails);
      ops.push({ op: 'setReceiptDetails', target: b.id, summary: `${p.receiptDetails.columns} columns: ${p.receiptDetails.fields.map((f) => f.label ?? f.field).join(', ')}` });
    }
  }

  if (p.table) {
    const blocks = placedBlocks(t, 'billing_table');
    if (!blocks.length) unsupported.push('The base template has no Billing Table block.');
    for (const b of blocks) {
      const tc = b.tableConfig!;
      const byId = new Map(tc.columns.map((c) => [c.id, c]));
      const missing = p.table.columns.filter((c) => !byId.has(c.column));
      missing.forEach((c) => unsupported.push(`Table column "${c.column}" is not in block ${b.id}.`));
      const chosen = p.table.columns.filter((c) => byId.has(c.column))
        .map(({ column, header }) => ({ ...byId.get(column)!, visible: true, ...(header !== null ? { header } : {}) }));
      const picked = new Set(p.table.columns.map((c) => c.column));
      tc.columns = [...chosen, ...tc.columns.filter((c) => !picked.has(c.id)).map((c) => ({ ...c, visible: false }))];
      if (p.table.grouping === 'none') { delete tc.groupByKey; delete tc.subGroupByKey; }
      else { tc.groupByKey = 'group'; if (p.table.grouping === 'group') delete tc.subGroupByKey; else tc.subGroupByKey = 'category'; }
      const rows = new Map((tc.totalsRows ?? []).map((r) => [r.id, r]));
      const keep = p.table.totals.filter((x) => rows.has(x.total))
        .map(({ total, label }) => ({ ...rows.get(total)!, visible: true, ...(label !== null ? { label } : {}) }));
      const used = new Set(p.table.totals.map((x) => x.total));
      tc.totalsRows = [...keep, ...(tc.totalsRows ?? []).filter((r) => !used.has(r.id)).map((r) => ({ ...r, visible: false }))];
      ops.push({
        op: 'setTable', target: b.id,
        summary: `columns ${chosen.map((c) => c.header || c.id).join(' | ')}; grouping ${p.table.grouping}; totals ${keep.map((r) => r.label).join(', ') || 'none'}`,
      });
    }
  }

  if (p.signature) {
    let sigs = placedBlocks(t, 'signature');
    if (p.signature.include && !sigs.length) {
      const lastPage = t.pages[t.pages.length - 1]!;
      let id = 'agent-signature';
      for (let n = 2; t.blocks[id]; n++) id = `agent-signature-${n}`;
      t.blocks[id] = createBlock(t.type, 'signature', id);
      const footerAt = lastPage.layout.findIndex((bid) => t.blocks[bid]?.type === 'footer');
      lastPage.layout.splice(footerAt === -1 ? lastPage.layout.length : footerAt, 0, id);
      ops.push({ op: 'addBlock', target: id, summary: 'Signature block (native factory), before the footer on the last page' });
      sigs = [t.blocks[id]!];
    }
    for (const s of sigs) {
      s.visible = p.signature.include;
      if (!p.signature.include) { ops.push({ op: 'setSignature', target: s.id, summary: 'hidden' }); continue; }
      const parts: string[] = [];
      const label = (container: string, labelName: string, value: string | null) => {
        if (value === null) return;
        const box = findChild(s.children, container);
        const el = findChild(s.children, labelName);
        if (!el || !box) return unsupported.push(`Signature label "${value}": block ${s.id} has no ${labelName} element.`);
        box.visible = value !== '';
        el.content = value;
        parts.push(value === '' ? `${container} side hidden` : `"${value}"`);
      };
      label('left', 'left-label', p.signature.leftLabel);
      label('right', 'right-label', p.signature.rightLabel);
      const name = findChild(s.children, 'right-name');
      if (name) { name.visible = p.signature.showSignatoryName; parts.push(`signatory name ${p.signature.showSignatoryName ? 'shown' : 'hidden'}`); }
      ops.push({ op: 'setSignature', target: s.id, summary: parts.join('; ') || 'shown' });
    }
  }

  if (p.footer) {
    for (const f of placedBlocks(t, 'footer')) {
      const by = findChild(f.children, 'printed-by');
      const page = findChild(f.children, 'page');
      const note = findChild(f.children, 'disclaimer');
      if (by) by.visible = p.footer.printedBy;
      if (page) page.visible = p.footer.pageNumbers;
      if (p.footer.note !== null) {
        if (note) { note.content = p.footer.note; note.visible = p.footer.note !== ''; } else unsupported.push(`Footer note: block ${f.id} has no note element.`);
      }
      ops.push({ op: 'setFooter', target: f.id, summary: `printed by ${p.footer.printedBy ? 'on' : 'off'}, page X of Y ${p.footer.pageNumbers ? 'on' : 'off'}${p.footer.note ? `, note "${p.footer.note}"` : ''}` });
    }
  }

  for (const gap of p.unresolved) unsupported.push(`${gap.item}: ${gap.reason}`);

  // Exactly what the editor will hold once it loads this candidate.
  const candidate = migrate(t);
  warnings.push(...intentDrift(candidate, p));

  return {
    candidate, operations: ops, unsupported, warnings,
    manifest: {
      catalogVersion, planHash: hashOf(p), baseHash: hashOf(base), candidateHash: hashOf(candidate),
      assetHashes: assets.letterhead ? [assets.letterhead.sha256] : [],
    },
  };
}

/** Native migrations may change what was compiled (e.g. re-adding a field). Report it rather than hide it. */
function intentDrift(t: Template, p: LayoutPlan): PlanFinding[] {
  const drift: PlanFinding[] = [];
  const checkGrid = (type: string, g: InformationPlan | null, path: string) => {
    if (!g) return;
    for (const b of placedBlocks(t, type)) {
      const shown = (b.dataFields?.fields ?? []).filter((f) => f.visible).map((f) => f.id);
      const want = g.fields.map((f) => f.field);
      const extra = shown.filter((id) => !want.includes(id));
      const lost = want.filter((id) => !shown.includes(id));
      if (extra.length) drift.push({ path, message: `Chikitsa's editor turns these fields back on in ${b.id}: ${extra.join(', ')}. They will print.` });
      if (lost.length) drift.push({ path, message: `Chikitsa's editor turned off ${lost.join(', ')} in ${b.id}.` });
    }
  };
  checkGrid('info', p.information, '/information');
  checkGrid('receipt_info', p.receiptDetails, '/receiptDetails');
  return drift;
}
