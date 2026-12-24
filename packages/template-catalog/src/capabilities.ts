/**
 * What the agent may configure for each template type, derived from Chikitsa's own factories
 * (so it follows the bundled native version) plus a hand-maintained semantic registry.
 */
import { catalog, catalogVersion, defaultTemplate, infoFields, isTemplateType, type TemplateType } from '../../native/src/index.ts';
import type { PlanVocabulary } from '../../contracts/src/plan.ts';

/**
 * supported: end-to-end path built and tested (still needs live acceptance A01–A12 before release).
 * preview:   compiles and previews; save is blocked until category acceptance passes.
 * unsupported: no adapter yet (specification §6.3).
 */
export type SupportLevel = 'supported' | 'preview' | 'unsupported';

const SUPPORT: Partial<Record<TemplateType, SupportLevel>> = { invoice: 'supported', receipt: 'preview' };

export type Verification =
  /** Key is in the native catalog and documented in BACKEND_DATA_CONTRACT.md for this document. */
  | 'documented'
  /** Key exists in the native catalog, but no source on hand proves the real print payload fills it. */
  | 'unverified';

export interface BindingInfo {
  fieldId: string;
  key: string;
  nativeLabel: string;
  meaning: string;
  verification: Verification;
  /** Financial or clinical meaning that an operator must confirm before it is used. */
  sensitive: boolean;
}

/** Business meaning of bindings the agent is likely to map. Everything else gets its native label only. */
const MEANINGS: Record<string, { meaning: string; verification: Verification; sensitive?: boolean }> = {
  'patient.name': { meaning: 'Patient full name', verification: 'documented' },
  'patient.uhid': { meaning: 'Unique hospital ID of the patient', verification: 'documented' },
  'patient.age_gender': { meaning: 'Age and gender, pre-formatted (e.g. "34 Y / M")', verification: 'documented' },
  'patient.mobile': { meaning: 'Patient mobile number', verification: 'documented' },
  'patient.address': { meaning: 'Patient address (the editor re-enables this field whenever a template is opened)', verification: 'documented' },
  'patient.payer_name': { meaning: 'Payer / sponsor category of the patient (e.g. Self, TPA name)', verification: 'documented', sensitive: true },
  'invoice_number': { meaning: 'Invoice number of the bill being printed', verification: 'documented' },
  'referred_by': { meaning: 'Referring doctor', verification: 'documented' },
  'doctor.specialization': { meaning: 'Speciality of the treating doctor', verification: 'documented' },
  'visit.encounter_no': { meaning: 'Encounter number', verification: 'documented' },
  'visit.op_no': { meaning: 'OPD number', verification: 'documented' },
  'visit.ip_no': { meaning: 'IPD number', verification: 'documented' },
  'visit.date': { meaning: 'Visit date', verification: 'documented' },
  'visit.type': { meaning: 'Visit type (OPD / IPD …)', verification: 'documented' },
  'bill.bill_no': { meaning: 'Bill number', verification: 'unverified' },
  'bill.invoice_no': { meaning: 'Invoice number on the bill record', verification: 'unverified' },
  'bill.date': { meaning: 'Bill date', verification: 'unverified' },
  'bill.invoice_date': { meaning: 'Invoice date', verification: 'unverified' },
  'bill.gross_amount': { meaning: 'Total before discount and tax', verification: 'unverified', sensitive: true },
  'bill.discount_amount': { meaning: 'Total discount on the bill', verification: 'unverified', sensitive: true },
  'bill.tax_amount': { meaning: 'Total tax on the bill', verification: 'unverified', sensitive: true },
  'bill.net_amount': { meaning: 'Payable after discount and tax', verification: 'unverified', sensitive: true },
  'bill.paid': { meaning: 'Amount already received against this bill', verification: 'unverified', sensitive: true },
  'bill.balance': { meaning: 'Amount still receivable on this bill', verification: 'unverified', sensitive: true },
  'bill.payer_name': { meaning: 'Payer on the bill record', verification: 'unverified', sensitive: true },
  'receipt.number': { meaning: 'Receipt number', verification: 'documented' },
  'receipt.date': { meaning: 'Receipt date and time', verification: 'documented' },
  'receipt.amount': { meaning: 'Amount received in THIS payment (not the invoice total)', verification: 'documented', sensitive: true },
  'receipt.amount_in_words': { meaning: 'Receipt amount in words. Receipt only: never an invoice amount', verification: 'documented', sensitive: true },
  'receipt.mode': { meaning: 'Payment mode (Cash, UPI …)', verification: 'documented' },
  'receipt.reference': { meaning: 'Payment reference / transaction id', verification: 'documented' },
  'totals.gross_amount': { meaning: 'Sum of line amounts before bill-level discount and tax', verification: 'documented', sensitive: true },
  'totals.discount_amount': { meaning: 'Total discount', verification: 'documented', sensitive: true },
  'totals.tax_amount': { meaning: 'Total tax', verification: 'documented', sensitive: true },
  'totals.net_amount': { meaning: 'Payable after discount and tax', verification: 'documented', sensitive: true },
};

export interface TypeCapabilities {
  type: TemplateType;
  support: SupportLevel;
  catalogVersion: string;
  infoFields: BindingInfo[];
  tableColumns: { id: string; header: string; key: string; defaultVisible: boolean }[];
  totals: { id: string; label: string; key: string; meaning: string }[];
  receiptFields: BindingInfo[];
  /** Spec gaps the compiler must report rather than paper over. */
  knownGaps: string[];
  vocabulary: PlanVocabulary;
}

const cache = new Map<TemplateType, TypeCapabilities>();

export function capabilitiesFor(type: TemplateType): TypeCapabilities {
  const hit = cache.get(type);
  if (hit) return hit;
  if (!isTemplateType(type)) throw new Error(`Unknown template type ${type}`);
  const base = defaultTemplate(type);
  const binding = (fieldId: string, key: string, nativeLabel: string): BindingInfo => {
    const m = MEANINGS[key];
    return { fieldId, key, nativeLabel, meaning: m?.meaning ?? nativeLabel, verification: m?.verification ?? 'unverified', sensitive: m?.sensitive ?? false };
  };
  // applicableToTypes drives the editor's default visibility, not availability: no list = universal,
  // [] = opt-in on every document (linked-bill, MLC fields). A non-empty list that omits this type
  // marks a field of another document family (supplier, PO, OT …), which is not offered.
  const info = infoFields(type)
    .filter((f) => !f.applicableToTypes || f.applicableToTypes.length === 0 || f.applicableToTypes.includes(type))
    .map((f) => binding(f.id, f.key, f.label));
  const table = Object.values(base.blocks).find((b) => b.type === 'billing_table' && base.pages.some((p) => p.layout.includes(b.id)));
  const receipt = Object.values(base.blocks).find((b) => b.type === 'receipt_info' && base.pages.some((p) => p.layout.includes(b.id)));
  const tableColumns = (table?.tableConfig?.columns ?? []).map((c) => ({ id: c.id, header: c.header, key: c.dataKey, defaultVisible: c.visible !== false }));
  const totals = (table?.tableConfig?.totalsRows ?? []).map((t) => ({ id: t.id, label: t.label, key: t.dataKey, meaning: MEANINGS[t.dataKey]?.meaning ?? t.label }));
  const receiptFields = (receipt?.dataFields?.fields ?? []).map((f) => binding(f.id, f.key, f.label));
  const knownGaps: string[] = [];
  if (type === 'invoice') {
    knownGaps.push('There is no invoice amount-in-words binding. receipt.amount_in_words is a receipt value and must never be used on an invoice.');
    knownGaps.push('The billing totals box offers Gross, Discount, Tax and Net only. Paid and Balance exist as information fields (bill.paid, bill.balance) whose presence in the real invoice print is unverified.');
  }
  const caps: TypeCapabilities = {
    type, support: SUPPORT[type] ?? 'unsupported', catalogVersion, infoFields: info, tableColumns, totals, receiptFields, knownGaps,
    vocabulary: {
      infoFields: info.map((f) => f.fieldId), tableColumns: tableColumns.map((c) => c.id),
      totals: totals.map((t) => t.id), receiptFields: receiptFields.map((f) => f.fieldId),
    },
  };
  cache.set(type, caps);
  return caps;
}

export const BILL_TYPES = ['GENERAL', 'PHARMACY', 'LAB', 'LABORATORY', 'RADIOLOGY'] as const;
export type BillType = (typeof BILL_TYPES)[number];

/** Types that take a bill_type scope (null = any bill type). */
export const BILL_SCOPED_TYPES: readonly TemplateType[] = ['invoice', 'receipt'];

export function templateTypes(): { type: TemplateType; support: SupportLevel }[] {
  return catalog.templateTypes.map((type) => ({ type, support: SUPPORT[type] ?? 'unsupported' }));
}
