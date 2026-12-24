import { describe, expect, it } from 'vitest';
import { compile, CompileError } from '../../packages/compiler/src/compile.ts';
import { validatePlan } from '../../packages/compiler/src/validate-plan.ts';
import { hashOf } from '../../packages/contracts/src/hash.ts';
import type { LayoutPlan } from '../../packages/contracts/src/plan.ts';
import { defaultTemplate, extractFromHtml, migrate, toHtml, type Template, type TemplateElement } from '../../packages/native/src/index.ts';
import { OPD_BILL_PLAN } from '../../fixtures/plans/opd-bill-plan.ts';

const letterhead = { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', sha256: 'a'.repeat(64) };
const plan = (patch: Partial<LayoutPlan> = {}): LayoutPlan => ({ ...structuredClone(OPD_BILL_PLAN), ...patch });
const nullPlan = (): LayoutPlan => plan({
  documentTitle: null, paper: null, theme: null, branding: null, information: null, table: null,
  signature: null, footer: null, unresolved: [],
});
const child = (els: TemplateElement[] | undefined, name: string): TemplateElement | undefined => {
  for (const e of els ?? []) {
    if (e.id.endsWith(`__${name}`)) return e;
    const d = child(e.children, name);
    if (d) return d;
  }
};
const messages = (p: unknown, type: 'invoice' | 'receipt' = 'invoice') => validatePlan(p, type).errors.map((e) => `${e.path} ${e.message}`).join('\n');

describe('plan validator', () => {
  it('accepts the acceptance recipe and asks the operator to confirm every financial binding', () => {
    const r = validatePlan(OPD_BILL_PLAN, 'invoice');
    expect(r.errors).toEqual([]);
    expect(r.confirmations.map((c) => c.field)).toEqual(['totals.gross_amount', 'totals.discount_amount', 'totals.net_amount']);
    expect(r.needsInput).toBe(false);
    expect(r.warnings.map((w) => w.message)).toEqual([expect.stringMatching(/^bill\.date is in the native catalog, but it is not proven/)]);
  });

  it('offers opt-in fields but not fields of other document families', () => {
    expect(messages(plan({ information: { ...plan().information!, fields: [{ field: 'bill_balance', label: null }] } }))).toBe('');
    expect(messages(plan({ information: { ...plan().information!, fields: [{ field: 'encounter_date', label: null }] } }))).toMatch(/allowed values/);
    expect(messages(plan({ information: { ...plan().information!, fields: [{ field: 'supplier_name', label: null }] } }))).toMatch(/allowed values/);
  });

  it('rejects unknown fields, extra properties and unsupported types', () => {
    expect(messages({ ...plan(), hack: 1 })).toMatch(/additional properties/);
    expect(messages(plan({ information: { ...plan().information!, fields: [{ field: 'patient.ssn', label: null }] } }))).toMatch(/must be equal to one of/);
    expect(messages(plan(), 'prescription' as never)).toMatch(/not supported/);
  });

  it('never lets a receipt value print on an invoice, or a total be relabelled into another meaning', () => {
    expect(messages(plan({ table: { ...plan().table!, totals: [{ total: 'net', label: 'Balance Due' }] } }))).toMatch(/would mislabel totals.net_amount/);
    const receiptOnly = validatePlan(plan({ receiptDetails: plan().information }), 'invoice');
    expect(receiptOnly.ok).toBe(false);
  });

  it('refuses markup, template expressions and links in printed text', () => {
    for (const bad of ['<img src=x onerror=alert(1)>', '{{patient.name}}', 'see https://evil.example']) {
      expect(messages(plan({ documentTitle: bad }))).toMatch(/plain text/);
    }
  });

  it('enforces limits and required pieces', () => {
    expect(messages(plan({ theme: { ...plan().theme!, baseFontSizePx: 72 } }))).toMatch(/baseFontSizePx must be between/);
    expect(messages(plan({ information: { ...plan().information!, columns: 7 } }))).toMatch(/columns must be between 1 and 4/);
    expect(messages(plan({ branding: { mode: 'letterhead', letterheadHeightMm: null } }))).toMatch(/required for a letterhead/);
    expect(messages(plan({ table: { ...plan().table!, columns: [{ column: 'qty', header: null }] } }))).toMatch(/description column cannot be removed/);
  });

  it('flags model questions as needing the operator', () => {
    expect(validatePlan(plan({ questions: [{ id: 'paper', question: 'A4 or A5?', options: ['A4', 'A5'] }] }), 'invoice').needsInput).toBe(true);
  });
});

describe('native compiler', () => {
  const base = defaultTemplate('invoice');
  const result = compile(base, OPD_BILL_PLAN, { letterhead });
  const t = result.candidate;
  const layout = t.pages[0]!.layout;

  it('sets paper, theme and the letterhead background', () => {
    expect(t.pageLayout).toMatchObject({ size: 'A5', orientation: 'landscape', margins: { top: 5, right: 5, bottom: 5, left: 5 } });
    expect(t.styles).toMatchObject({ font: 'Times New Roman', fontSize: '11px', lineHeight: '1', blockGap: '0px', shrinkToFit: true });
    expect(t).toMatchObject({ backgroundUrl: letterhead.dataUrl, backgroundFit: 'contain', backgroundOpacity: 1, backgroundScale: 1 });
  });

  it('hides header branding the letterhead already prints, keeps its space, and titles the document', () => {
    const h = t.blocks.header!;
    for (const name of ['logo', 'left', 'hospital-name', 'address', 'contact']) expect(child(h.children, name)?.visible).toBe(false);
    expect(child(h.children, 'doc-type')).toMatchObject({ content: 'OPD Bill', visible: true });
    expect(h.style.paddingTop).toBe('21mm'); // 26 mm letterhead band minus the 5 mm top margin
  });

  it('shows exactly the planned information fields, in order, with labels', () => {
    const shown = t.blocks.info!.dataFields!.fields.filter((f) => f.visible);
    expect(shown.map((f) => f.id)).toEqual(['name', 'invoice_number', 'uhid', 'bill_date', 'age_gender', 'referred_by', 'address']);
    expect(shown[1]).toMatchObject({ label: 'Bill No', key: 'invoice_number' });
    expect(t.blocks.info!.dataFields!.gridColumns).toBe(2);
    expect(result.warnings.filter((w) => /turns these fields back on|turned off/.test(w.message))).toEqual([]);
  });

  it('configures the billing table without changing what any column or total means', () => {
    const tc = t.blocks.billing_table!.tableConfig!;
    expect(tc.columns.filter((c) => c.visible !== false).map((c) => [c.header, c.dataKey])).toEqual([
      ['Sr.', 'sno_label'], ['Charge Name', 'description'], ['Qty', 'qty'], ['Charges', 'unit_price'], ['Discount', 'discount'], ['Total Amount', 'amount'],
    ]);
    expect(tc.groupByKey).toBeUndefined();
    expect(tc.totalsRows!.filter((r) => r.visible !== false).map((r) => [r.label, r.dataKey])).toEqual([
      ['Gross Total', 'totals.gross_amount'], ['Discount', 'totals.discount_amount'], ['Net Payable', 'totals.net_amount'],
    ]);
  });

  it('adds a native signature block before the footer, with manual-sign labels and no fabricated signatory', () => {
    expect(layout).toEqual(['header', 'info', 'billing_table', 'agent-signature', 'footer']);
    const s = t.blocks['agent-signature']!;
    expect(s).toMatchObject({ type: 'signature', pageAppearance: 'last', visible: true });
    expect(child(s.children, 'left-label')?.content).toBe('Prepared By');
    expect(child(s.children, 'right-label')?.content).toBe('Sign & Stamp');
    expect(child(s.children, 'right-name')?.visible).toBe(false);
    expect(child(s.children, 'right-signature')?.visible).toBe(false); // stored signature/seal stay off
  });

  it('reports gaps instead of inventing them', () => {
    expect(result.unsupported).toEqual(['Amount in words: No invoice amount-in-words binding exists in this Chikitsa version.']);
    expect(result.operations.map((o) => o.op)).toEqual(['setPaper', 'setTheme', 'setBackground', 'setHeader', 'setInformation', 'setTable', 'addBlock', 'setSignature', 'setFooter']);
  });

  it('is what the editor will hold: stable under native migration and through the saved HTML', () => {
    expect(migrate(t)).toEqual(t);
    expect(migrate(extractFromHtml(toHtml(t))!)).toEqual(t);
  });

  it('is deterministic, and every input changes the hash', () => {
    const again = compile(base, OPD_BILL_PLAN, { letterhead });
    expect(again.manifest).toEqual(result.manifest);
    expect(compile(base, plan({ documentTitle: 'OP Bill' }), { letterhead }).manifest.candidateHash).not.toBe(result.manifest.candidateHash);
    expect(result.manifest.planHash).toBe(hashOf(OPD_BILL_PLAN));
  });

  it('leaves the base untouched when the plan changes nothing (update safety)', () => {
    const existing: Template = compile(base, OPD_BILL_PLAN, { letterhead }).candidate;
    const r = compile(existing, nullPlan());
    expect(r.operations).toEqual([]);
    expect(r.candidate).toEqual(existing);
    expect(existing).toEqual(t); // input not mutated
  });

  it('does not add a second signature block when one exists', () => {
    const again = compile(t, plan({ signature: { include: true, leftLabel: null, rightLabel: 'Authorised', showSignatoryName: true } }), { letterhead });
    expect(Object.values(again.candidate.blocks).filter((b) => b.type === 'signature' && again.candidate.pages[0]!.layout.includes(b.id))).toHaveLength(1);
    expect(child(again.candidate.blocks['agent-signature']!.children, 'left-label')?.content).toBe('Prepared By');
  });

  it('refuses a letterhead plan without an approved letterhead, and an invalid plan', () => {
    expect(() => compile(base, OPD_BILL_PLAN)).toThrow(/no approved letterhead/);
    expect(() => compile(base, { ...OPD_BILL_PLAN, schemaVersion: 2 })).toThrow(CompileError);
  });

  it('configures receipt details on a receipt template', () => {
    const r = compile(defaultTemplate('receipt'), plan({
      documentTitle: 'Payment Receipt', branding: null, table: null, information: null, signature: null, footer: null, unresolved: [],
      receiptDetails: { columns: 2, fontSizePx: null, showMetaRow: false, fields: [{ field: 'number', label: 'Receipt No' }, { field: 'amount', label: null }, { field: 'amount_in_words', label: null }] },
    }));
    expect(r.candidate.blocks.receipt_info!.dataFields!.fields.filter((f) => f.visible).map((f) => f.key))
      .toEqual(['receipt.number', 'receipt.amount', 'receipt.amount_in_words']);
  });
});
