import { ProviderError, type ModelInfo } from '../../contracts/src/provider.ts';

export type Tier = 'light' | 'high';
export interface RouteRequest { tier: Tier; needsImages: boolean; preferred?: string }
export interface RouteDecision { model: ModelInfo; reason: string }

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
  const first = capable[0];
  if (!first) throw new ProviderError('MODEL_UNAVAILABLE', 'No model on this ChatGPT account can do this task.');
  if (request.tier === 'high') return { model: first, reason: 'Highest-ranked model that supports this input' };
  const light = capable.find((m) => LIGHT.test(m.description));
  return light
    ? { model: light, reason: 'Simple task, so a lighter model is enough' }
    : { model: first, reason: 'No lighter model is listed, so the highest-ranked one is used' };
}
