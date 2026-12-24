/**
 * PlanValidator (specification §8): nothing the model returns reaches the compiler unchecked.
 * Errors block compilation (and are fed back to the model for a bounded repair);
 * confirmations and warnings go to the operator.
 */
import { Ajv } from 'ajv';
import { LIMITS, layoutPlanSchema, type FieldPlan, type InformationPlan, type LayoutPlan } from '../../contracts/src/plan.ts';
import type { TemplateType } from '../../native/src/index.ts';
import { capabilitiesFor, type BindingInfo } from '../../template-catalog/src/capabilities.ts';

export interface PlanFinding { path: string; message: string }

export interface PlanReview {
  ok: boolean;
  errors: PlanFinding[];
  /** Sensitive (financial / clinical) bindings the operator must confirm before compiling. */
  confirmations: { path: string; field: string; meaning: string }[];
  warnings: PlanFinding[];
  /** The model asked something only the operator can answer. */
  needsInput: boolean;
}

/** Labels are printed text. Anything that could be markup or a template expression is refused. */
const UNSAFE_TEXT = /[<>{}`]|javascript:|https?:\/\//i;

export function validatePlan(plan: unknown, type: TemplateType): PlanReview {
  const caps = capabilitiesFor(type);
  const errors: PlanFinding[] = [];
  const warnings: PlanFinding[] = [];
  const confirmations: PlanReview['confirmations'] = [];
  const fail = (path: string, message: string) => errors.push({ path, message });

  if (caps.support === 'unsupported') fail('/', `Template type "${type}" is not supported by this agent yet.`);

  const validate = new Ajv({ allErrors: true, strict: false }).compile(layoutPlanSchema(caps.vocabulary));
  if (!validate(plan)) {
    for (const e of validate.errors ?? []) fail(e.instancePath || '/', `${e.message}${e.params && 'allowedValues' in e.params ? ` (${(e.params.allowedValues as string[]).join(', ')})` : ''}`);
    return { ok: false, errors, confirmations, warnings, needsInput: false };
  }
  const p = plan as LayoutPlan;

  const range = (path: string, value: number, [min, max]: readonly [number, number]) => {
    if (!Number.isFinite(value) || value < min || value > max) fail(path, `must be between ${min} and ${max}`);
  };
  const text = (path: string, value: string | null, max: number = LIMITS.label) => {
    if (value === null) return;
    if (value.length > max) fail(path, `must be at most ${max} characters`);
    if (UNSAFE_TEXT.test(value)) fail(path, 'must be plain text (no markup, braces or links)');
  };

  text('/documentTitle', p.documentTitle, LIMITS.title);
  if (p.paper) {
    for (const side of ['top', 'right', 'bottom', 'left'] as const) range(`/paper/marginMm/${side}`, p.paper.marginMm[side], LIMITS.marginMm);
  }
  if (p.theme) {
    range('/theme/baseFontSizePx', p.theme.baseFontSizePx, LIMITS.baseFontSizePx);
    range('/theme/lineHeight', p.theme.lineHeight, LIMITS.lineHeight);
    range('/theme/blockGapPx', p.theme.blockGapPx, LIMITS.blockGapPx);
  }
  if (p.branding?.mode === 'letterhead') {
    if (p.branding.letterheadHeightMm === null) fail('/branding/letterheadHeightMm', 'is required for a letterhead');
    else range('/branding/letterheadHeightMm', p.branding.letterheadHeightMm, LIMITS.letterheadHeightMm);
  }

  const grid = (path: string, g: InformationPlan, catalog: BindingInfo[]) => {
    if (!Number.isInteger(g.columns)) fail(`${path}/columns`, 'must be a whole number');
    range(`${path}/columns`, g.columns, LIMITS.infoColumns);
    if (g.fontSizePx !== null) range(`${path}/fontSizePx`, g.fontSizePx, LIMITS.fieldFontSizePx);
    if (g.fields.length > LIMITS.maxFields) fail(`${path}/fields`, `at most ${LIMITS.maxFields} fields`);
    const seen = new Set<string>();
    g.fields.forEach((f: FieldPlan, i) => {
      const at = `${path}/fields/${i}`;
      if (seen.has(f.field)) fail(at, `field "${f.field}" is listed twice`);
      seen.add(f.field);
      text(`${at}/label`, f.label);
      const info = catalog.find((c) => c.fieldId === f.field);
      if (!info) return fail(at, `field "${f.field}" is not available on a ${type} template`);
      if (type !== 'receipt' && info.key.startsWith('receipt.')) fail(at, `${info.key} is a receipt value and cannot print on a ${type}`);
      if (info.sensitive) confirmations.push({ path: at, field: info.key, meaning: info.meaning });
      if (info.verification === 'unverified') warnings.push({ path: at, message: `${info.key} is in the native catalog, but it is not proven that real ${type} prints fill it. The synthetic print must show it.` });
    });
  };

  if (p.information) grid('/information', p.information, caps.infoFields);
  if (p.receiptDetails) {
    if (!caps.receiptFields.length) fail('/receiptDetails', `a ${type} template has no receipt details block`);
    else grid('/receiptDetails', p.receiptDetails, caps.receiptFields);
  }
  if (p.table) {
    if (!caps.tableColumns.length) fail('/table', `a ${type} template has no billing table`);
    if (!p.table.columns.length) fail('/table/columns', 'at least one column is required');
    const cols = new Set<string>();
    p.table.columns.forEach((c, i) => {
      if (cols.has(c.column)) fail(`/table/columns/${i}`, `column "${c.column}" is listed twice`);
      cols.add(c.column);
      text(`/table/columns/${i}/header`, c.header);
    });
    if (caps.tableColumns.length && !cols.has('description')) fail('/table/columns', 'the item description column cannot be removed');
    if (caps.tableColumns.length && !cols.has('amount')) warnings.push({ path: '/table/columns', message: 'No line amount column. Check this is intended.' });
    const totals = new Set<string>();
    p.table.totals.forEach((t, i) => {
      if (totals.has(t.total)) fail(`/table/totals/${i}`, `total "${t.total}" is listed twice`);
      totals.add(t.total);
      text(`/table/totals/${i}/label`, t.label);
      const meta = caps.totals.find((x) => x.id === t.total);
      if (meta) confirmations.push({ path: `/table/totals/${i}`, field: meta.key, meaning: meta.meaning });
      // A relabel must not change financial meaning: "Net" cannot become "Balance" or "Paid".
      if (t.label && meta && /\b(paid|balance|due|receiv|advance)\b/i.test(t.label) && !/paid|balance/.test(meta.key)) {
        fail(`/table/totals/${i}/label`, `"${t.label}" would mislabel ${meta.key} (${meta.meaning})`);
      }
    });
  }
  if (p.signature) {
    text('/signature/leftLabel', p.signature.leftLabel);
    text('/signature/rightLabel', p.signature.rightLabel);
  }
  if (p.footer) text('/footer/note', p.footer.note, LIMITS.note);
  if (p.questions.length > LIMITS.maxQuestions) fail('/questions', `at most ${LIMITS.maxQuestions} questions`);
  if (p.unresolved.length > LIMITS.maxGaps) fail('/unresolved', `at most ${LIMITS.maxGaps} items`);
  p.questions.forEach((q, i) => { text(`/questions/${i}/question`, q.question, 300); });

  return { ok: errors.length === 0, errors, confirmations, warnings, needsInput: p.questions.length > 0 };
}
