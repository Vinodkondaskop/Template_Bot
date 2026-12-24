/**
 * Fully invented invoice print payloads in the shape of BACKEND_DATA_CONTRACT.md (display-ready strings).
 * No real patient, bill or hospital data. Used for local previews, Chikitsa exact-print previews and checks.
 *
 *  A    — §10 worked example: 2 × ₹150 + 1 × ₹200, ₹50 discount, no tax, net ₹450, paid ₹100, balance ₹350.
 *  B    — a different invoice; nothing of A may appear when B is printed (proves the values are dynamic).
 *  LONG — 45 lines, for pagination (no row may be lost).
 */
export type SyntheticInvoiceId = 'A' | 'B' | 'LONG';

const money = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

interface Line { description: string; category: string; qty: number; rate: number; discount: number }

function build(id: SyntheticInvoiceId, p: { name: string; uhid: string; invoice: string; date: string; age: string; doctor: string; address: string; paid: number; billDiscount: number }, lines: Line[]) {
  const items = lines.map((l, i) => {
    const gross = l.qty * l.rate;
    return {
      sno: String(i + 1), sno_label: String(i + 1), date: p.date.slice(0, 11), group: 'SERVICE', category: l.category,
      description: l.description, qty: String(l.qty), unit_price: money(l.rate), rate: money(l.rate),
      discount: money(l.discount), tax: money(0), amount: money(gross - l.discount), service: l.description,
    };
  });
  const gross = lines.reduce((s, l) => s + l.qty * l.rate, 0);
  const discount = lines.reduce((s, l) => s + l.discount, 0) + p.billDiscount;
  const net = gross - discount;
  return {
    id,
    data: {
      hospital: { name: 'Sample Test Hospital', address: '1 Example Road, Testville', logo_url: '' },
      user: { name: 'Test Operator' },
      patient: { name: p.name, uhid: p.uhid, age_gender: p.age, mobile: '9000000000', address: p.address, payer_name: 'Self' },
      visit: { date: p.date, op_no: `OP-${p.invoice}`, encounter_no: `ENC-${p.invoice}`, type: 'OPD', status: 'COMPLETED' },
      doctor: { name: p.doctor, specialization: 'General Medicine' },
      referred_by: p.doctor,
      invoice_number: p.invoice,
      bill: {
        bill_no: p.invoice, invoice_no: p.invoice, date: p.date, invoice_date: p.date,
        gross_amount: money(gross), discount_amount: money(discount), tax_amount: money(0), net_amount: money(net),
        paid: money(p.paid), balance: money(net - p.paid), status: net - p.paid > 0 ? 'PARTIALLY PAID' : 'PAID', payer_name: 'Self',
      },
      billing_items: items,
      totals: { gross_amount: money(gross), discount_amount: money(discount), tax_amount: money(0), net_amount: money(net) },
      printed_by: 'Test Operator', printed_on: p.date,
    } as Record<string, any>,
    expected: { gross, discount, net, paid: p.paid, balance: net - p.paid, rows: lines.length },
  };
}

export function syntheticInvoice(id: SyntheticInvoiceId) {
  switch (id) {
    case 'A':
      return build('A', { name: 'TEST PATIENT ALPHA', uhid: 'UHID-TEST-0001', invoice: 'INV-TEST-0001', date: '01 Jan 2030, 10:00 AM', age: '34 Y / M', doctor: 'Dr. Test Consultant', address: '12 Sample Lane, Testville', paid: 100, billDiscount: 50 }, [
        { description: 'Consultation', category: 'CONSULTATION', qty: 2, rate: 150, discount: 0 },
        { description: 'Dressing', category: 'PROCEDURE', qty: 1, rate: 200, discount: 0 },
      ]);
    case 'B':
      return build('B', { name: 'TEST PATIENT BRAVO WITH A VERY LONG NAME FOR WRAPPING', uhid: 'UHID-TEST-0002', invoice: 'INV-TEST-0002', date: '02 Feb 2031, 04:30 PM', age: '61 Y / F', doctor: 'Dr. Other Example', address: '99 Placeholder Street, Sampleton, Nowhere State 000000', paid: 0, billDiscount: 0 }, [
        { description: 'Physiotherapy session', category: 'PROCEDURE', qty: 3, rate: 333.33, discount: 0.99 },
      ]);
    case 'LONG':
      return build('LONG', { name: 'TEST PATIENT LONGLIST', uhid: 'UHID-TEST-0003', invoice: 'INV-TEST-0003', date: '03 Mar 2032, 09:15 AM', age: '45 Y / M', doctor: 'Dr. Test Consultant', address: '7 Example Avenue', paid: 1000, billDiscount: 0 },
        Array.from({ length: 45 }, (_, i) => ({ description: `Test service line ${String(i + 1).padStart(2, '0')}`, category: i % 2 ? 'INVESTIGATION' : 'PROCEDURE', qty: 1 + (i % 3), rate: 100 + i * 10, discount: 0 })));
  }
}
