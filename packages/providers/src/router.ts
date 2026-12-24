import { ProviderError, type ModelInfo } from '../../contracts/src/provider.ts';

export type Tier = 'light' | 'high';
export interface RouteRequest {
  tier: Tier; needsImages: boolean;
  /** Exact model slug chosen by the operator. */
  preferred?: string;
  /** Preferred model family (e.g. "astra"): its newest model is used, older ones next; if none, the best available model (decision.fallback). */
  family?: string;
}

/** Version numbers in a model name, e.g. "GPT-6.3-Astra" → [6, 3]. */
function version(m: ModelInfo): number[] {
  const v = /(\d+(?:\.\d+)*)/.exec(`${m.displayName} ${m.slug}`);
  return v ? v[1]!.split('.').map(Number) : [];
}
function newer(a: ModelInfo, b: ModelInfo): number {
  const x = version(a), y = version(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (y[i] ?? 0) - (x[i] ?? 0); if (d) return d; }
  return a.priority - b.priority;
}
export interface RouteDecision { model: ModelInfo; reason: string; /** True when the preferred family was unavailable. */ fallback?: boolean }

const LIGHT = /\b(affordable|easier|simpler)\b/i;

/**
 * Chooses from the account's live catalog, using OpenAI's own ordering and descriptions, so no model
 * name is hard-coded. An unavailable operator choice is an error, never a silent downgrade.
 */
export function chooseModel(catalog: ModelInfo[], request: RouteRequest): RouteDecision {
  const capable = catalog.filter((m) => !request.needsImages || m.images).sort((a, b) => a.priority - b.priority);
  if (request.preferred) {
    const model = capable.find((m) => m.slug === request.preferred);
    if (!model) throw new ProviderError('MODEL_UNAVAILABLE', `Your selected model ${request.preferred} is not available for this task.`);
    return { model, reason: 'Selected by the operator' };
  }
  if (request.family) {
    const family = request.family.toLowerCase();
    const model = capable.filter((m) => `${m.displayName} ${m.slug}`.toLowerCase().includes(family)).sort(newer)[0];
    if (!model) {
      // Fallback, stated openly: the best model this subscription offers for the task.
      const best = capable[0];
      if (!best) throw new ProviderError('MODEL_UNAVAILABLE', 'No model on this ChatGPT account can do this task.');
      return { model: best, reason: `${request.family[0]!.toUpperCase()}${request.family.slice(1)} is not on this ChatGPT account, so the best available model is used; results may be less accurate`, fallback: true };
    }
    return { model, reason: `Newest ${model.displayName.match(new RegExp(request.family, 'i'))?.[0] ?? request.family} model on your account (best template accuracy)` };
  }
  const first = capable[0];
  if (!first) throw new ProviderError('MODEL_UNAVAILABLE', 'No model on this ChatGPT account can do this task.');
  if (request.tier === 'high') return { model: first, reason: 'Highest-ranked model that supports this input' };
  const light = capable.find((m) => LIGHT.test(m.description));
  return light
    ? { model: light, reason: 'Simple task, so a lighter model is enough' }
    : { model: first, reason: 'No lighter model is listed, so the highest-ranked one is used' };
}
