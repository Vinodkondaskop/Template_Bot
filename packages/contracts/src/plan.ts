/**
 * The agent's own intermediate representation of a template design (specification §8).
 *
 * It is NOT Chikitsa's schema. The model proposes a LayoutPlan; the PlanValidator checks it against the
 * native catalog for the job's template type; the NativeCompiler turns it into native template JSON.
 *
 * Rules that keep the model on a short leash:
 *  - Every reference is a native id from the catalog (info field ids, table column ids, totals ids).
 *  - No HTML, CSS, URLs, scripts or free-form bindings. Labels are short plain text.
 *  - Target scope (facility, template id, type, bill type) is never part of the plan; the orchestrator owns it.
 *  - `null` means "keep what the base template already has", so an update only touches what it names.
 */

export const PLAN_SCHEMA_VERSION = 1 as const;

export const FONTS = ['Inter', 'Roboto', 'Times New Roman', 'Courier New'] as const;
export const PAPER_PRESETS = ['A4', 'A5', 'Letter'] as const;
export type Font = (typeof FONTS)[number];
export type PaperPreset = (typeof PAPER_PRESETS)[number];
export type Orientation = 'portrait' | 'landscape';

export interface PaperPlan {
  preset: PaperPreset;
  orientation: Orientation;
  marginMm: { top: number; right: number; bottom: number; left: number };
}

export interface ThemePlan {
  font: Font;
  baseFontSizePx: number;
  lineHeight: number;
  blockGapPx: number;
  shrinkToFit: boolean;
}

/**
 * How hospital branding prints.
 *  - native-header: the header block shows the facility logo/name/address from the hospital record.
 *  - letterhead: a locally composed letterhead image is the page background; the header's own
 *    branding is hidden (its space is kept) so nothing prints twice.
 */
export interface BrandingPlan {
  mode: 'native-header' | 'letterhead';
  /** Vertical space the letterhead's branding occupies at the top of the page. */
  letterheadHeightMm: number | null;
}

export interface FieldPlan { field: string; label: string | null }
export interface InformationPlan { columns: number; fontSizePx: number | null; fields: FieldPlan[]; showMetaRow: boolean }

export interface ColumnPlan { column: string; header: string | null }
export interface TotalPlan { total: string; label: string | null }
export interface TablePlan {
  columns: ColumnPlan[];
  grouping: 'none' | 'group' | 'group-and-category';
  totals: TotalPlan[];
}

export interface SignaturePlan { include: boolean; leftLabel: string | null; rightLabel: string | null; showSignatoryName: boolean }
export interface FooterPlan { printedBy: boolean; pageNumbers: boolean; note: string | null }

export interface PlanQuestion { id: string; question: string; options: string[] }
export interface PlanGap { item: string; reason: string }

export interface LayoutPlan {
  schemaVersion: typeof PLAN_SCHEMA_VERSION;
  documentTitle: string | null;
  paper: PaperPlan | null;
  theme: ThemePlan | null;
  branding: BrandingPlan | null;
  information: InformationPlan | null;
  /** Billing table (invoice). Must be null for other types. */
  table: TablePlan | null;
  /** Receipt details grid (receipt). Must be null for other types. */
  receiptDetails: InformationPlan | null;
  signature: SignaturePlan | null;
  footer: FooterPlan | null;
  /** Things in the reference that have no verified native binding. They are reported, never invented. */
  unresolved: PlanGap[];
  /** Ambiguities only the operator can settle (e.g. which paper size, gross vs net). */
  questions: PlanQuestion[];
  confidence: 'high' | 'medium' | 'low';
}

/** Numeric and length limits, enforced locally (model-side schemas only carry types and enums). */
export const LIMITS = {
  marginMm: [0, 40], baseFontSizePx: [7, 18], lineHeight: [0.9, 2.5], blockGapPx: [0, 40],
  letterheadHeightMm: [5, 120], infoColumns: [1, 4], fieldFontSizePx: [7, 18],
  label: 60, title: 60, note: 200, maxFields: 40, maxQuestions: 8, maxGaps: 30,
} as const;

// ---------- JSON Schema (strict-mode compatible: every property required, nullable via type unions) ----------

type Json = Record<string, unknown>;
const obj = (properties: Json): Json => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const nullable = (schema: Json): Json => ({ anyOf: [schema, { type: 'null' }] });
const str: Json = { type: 'string' };
const num: Json = { type: 'number' };
const bool: Json = { type: 'boolean' };
const nstr: Json = { type: ['string', 'null'] };
const strEnum = (values: readonly string[]): Json => ({ type: 'string', enum: [...values] });

export interface PlanVocabulary {
  infoFields: readonly string[];
  tableColumns: readonly string[];
  totals: readonly string[];
  receiptFields: readonly string[];
}

/** The schema handed to the model. Enums come from the native catalog for the job's template type. */
export function layoutPlanSchema(v: PlanVocabulary): Json {
  // An enum may not be empty; a type without that section gets a sentinel the validator rejects.
  const e = (values: readonly string[]) => strEnum(values.length ? values : ['__not_available__']);
  const info = obj({
    columns: { type: 'integer' }, fontSizePx: nullable(num), showMetaRow: bool,
    fields: { type: 'array', items: obj({ field: e(v.infoFields), label: nstr }) },
  });
  const receipt = obj({
    columns: { type: 'integer' }, fontSizePx: nullable(num), showMetaRow: bool,
    fields: { type: 'array', items: obj({ field: e(v.receiptFields), label: nstr }) },
  });
  return obj({
    schemaVersion: { type: 'integer', enum: [PLAN_SCHEMA_VERSION] },
    documentTitle: nstr,
    paper: nullable(obj({
      preset: strEnum(PAPER_PRESETS), orientation: strEnum(['portrait', 'landscape']),
      marginMm: obj({ top: num, right: num, bottom: num, left: num }),
    })),
    theme: nullable(obj({ font: strEnum(FONTS), baseFontSizePx: num, lineHeight: num, blockGapPx: num, shrinkToFit: bool })),
    branding: nullable(obj({ mode: strEnum(['native-header', 'letterhead']), letterheadHeightMm: nullable(num) })),
    information: nullable(info),
    table: nullable(obj({
      columns: { type: 'array', items: obj({ column: e(v.tableColumns), header: nstr }) },
      grouping: strEnum(['none', 'group', 'group-and-category']),
      totals: { type: 'array', items: obj({ total: e(v.totals), label: nstr }) },
    })),
    receiptDetails: nullable(receipt),
    signature: nullable(obj({ include: bool, leftLabel: nstr, rightLabel: nstr, showSignatoryName: bool })),
    footer: nullable(obj({ printedBy: bool, pageNumbers: bool, note: nstr })),
    unresolved: { type: 'array', items: obj({ item: str, reason: str }) },
    questions: { type: 'array', items: obj({ id: str, question: str, options: { type: 'array', items: str } }) },
    confidence: strEnum(['high', 'medium', 'low']),
  });
}
