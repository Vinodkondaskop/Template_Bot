import { hashOf, sha256 } from '../../contracts/src/hash.ts';
import { migrate, type Template } from '../../native/src/index.ts';

/** Structure of a design for comparing what was approved with what Chikitsa stored (images normalised). */
export function designFingerprint(t: Template): string {
  const m = migrate(structuredClone(t));
  const strip = (v: unknown): unknown => {
    if (typeof v === 'string' && v.startsWith('data:image/')) return '<image>';
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)]));
    return v;
  };
  const { id: _id, is_active: _a, ...rest } = m as Template & { is_active?: boolean };
  return hashOf(strip({ ...rest, backgroundUrl: m.backgroundUrl ? sha256(m.backgroundUrl) : null }));
}

