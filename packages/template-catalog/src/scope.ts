/**
 * Active-template scope and print resolution (specification §6.3), as documented in the native types and
 * the PDF Templates guide. These rules are what the review screen uses to show "what becomes active /
 * what gets switched off", and what verification checks after a save.
 */
import type { BillType, TemplateRecord } from '../../contracts/src/adapter.ts';
import type { TemplateType } from '../../native/src/index.ts';

/** Types where several templates may be active at once; the user picks one when printing. */
export const MULTI_ACTIVE: readonly TemplateType[] = ['consent_form', 'admission_form'];

/** Two records compete for activation when they share this key. */
export function scopeKey(r: Pick<TemplateRecord, 'type' | 'bill_type' | 'service_id'>): string {
  if (r.type === 'invoice' || r.type === 'receipt') return `${r.type}|bill:${r.bill_type ?? 'ANY'}`;
  if (r.type === 'investigation_report') return `${r.type}|service:${r.service_id ?? '?'}`;
  return r.type;
}

/** What saving `target` (which becomes active) does to the other templates. */
export function activationEffect(records: TemplateRecord[], target: Pick<TemplateRecord, 'id' | 'name' | 'type' | 'bill_type' | 'service_id'>) {
  const key = scopeKey(target);
  const sameScope = records.filter((r) => r.id !== target.id && scopeKey(r) === key);
  const multi = MULTI_ACTIVE.includes(target.type);
  return {
    scope: key,
    willDeactivate: multi ? [] : sameScope.filter((r) => r.is_active),
    /** Active templates with the same name block the save (HTTP 409 in Chikitsa). */
    nameClash: records.filter((r) => r.id !== target.id && r.is_active && r.type === target.type && r.name.trim().toLowerCase() === target.name.trim().toLowerCase()),
  };
}

/** Bill-type fallback chain for invoice/receipt prints: exact → parent → GENERAL → any. */
export function billTypeChain(billType: BillType | null): (BillType | null)[] {
  if (billType === null) return [null];
  const parent: Partial<Record<BillType, BillType>> = { LABORATORY: 'LAB' };
  const chain: (BillType | null)[] = [billType];
  if (parent[billType]) chain.push(parent[billType]!);
  if (!chain.includes('GENERAL')) chain.push('GENERAL');
  chain.push(null);
  return chain;
}

/** The template Chikitsa would print for a bill of this type (pure model of the documented resolver). */
export function resolvePrintTemplate(records: TemplateRecord[], type: TemplateType, billType: BillType | null): TemplateRecord | null {
  const active = records.filter((r) => r.type === type && r.is_active);
  if (type !== 'invoice' && type !== 'receipt') return active[0] ?? null;
  for (const bt of billTypeChain(billType)) {
    const hit = active.find((r) => (r.bill_type ?? null) === bt);
    if (hit) return hit;
  }
  return null;
}
