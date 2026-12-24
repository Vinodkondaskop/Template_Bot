import type { LayoutPlan } from '../../packages/contracts/src/plan.ts';

/** The §10 acceptance recipe (A5 landscape OPD bill with a two-logo letterhead), as a plan the model could return. */
export const OPD_BILL_PLAN: LayoutPlan = {
  schemaVersion: 1,
  documentTitle: 'OPD Bill',
  paper: { preset: 'A5', orientation: 'landscape', marginMm: { top: 5, right: 5, bottom: 5, left: 5 } },
  theme: { font: 'Times New Roman', baseFontSizePx: 11, lineHeight: 1, blockGapPx: 0, shrinkToFit: true },
  branding: { mode: 'letterhead', letterheadHeightMm: 26 },
  information: {
    columns: 2, fontSizePx: 11, showMetaRow: false,
    fields: [
      { field: 'name', label: 'Patient Name' }, { field: 'invoice_number', label: 'Bill No' },
      { field: 'uhid', label: null }, { field: 'bill_date', label: 'Date' },
      { field: 'age_gender', label: null }, { field: 'referred_by', label: null },
      { field: 'address', label: null },
    ],
  },
  table: {
    columns: [
      { column: 'sno', header: 'Sr.' }, { column: 'description', header: 'Charge Name' }, { column: 'qty', header: 'Qty' },
      { column: 'unit_price', header: 'Charges' }, { column: 'discount', header: 'Discount' }, { column: 'amount', header: 'Total Amount' },
    ],
    grouping: 'none',
    totals: [{ total: 'gross', label: 'Gross Total' }, { total: 'discount', label: null }, { total: 'net', label: 'Net Payable' }],
  },
  receiptDetails: null,
  signature: { include: true, leftLabel: 'Prepared By', rightLabel: 'Sign & Stamp', showSignatoryName: false },
  footer: { printedBy: true, pageNumbers: true, note: null },
  unresolved: [{ item: 'Amount in words', reason: 'No invoice amount-in-words binding exists in this Chikitsa version.' }],
  questions: [],
  confidence: 'high',
};
