/**
 * Asks ChatGPT for a LayoutPlan and validates it locally (specification §4.3, §8, §11).
 *  - Routes to the highest-capability eligible model for image planning, a lighter one for text-only edits.
 *  - At most one transient retry and two validation repairs. Then it stops and hands over to the operator.
 *  - Results are cached per facility/account partition by sanitized image hash + catalog + prompt + request.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { hashOf } from '../../contracts/src/hash.ts';
import { layoutPlanSchema, type LayoutPlan } from '../../contracts/src/plan.ts';
import { ProviderError, type ChatGPTProvider, type SanitizedImage } from '../../contracts/src/provider.ts';
import { validatePlan, type PlanReview } from '../../compiler/src/validate-plan.ts';
import { catalogVersion, type TemplateType } from '../../native/src/index.ts';
import { chooseModel } from '../../providers/src/router.ts';
import { isFakeProvider } from '../../providers/src/fake/fake-provider.ts';
import { capabilitiesFor } from '../../template-catalog/src/capabilities.ts';
import { buildPlannerPrompt, buildRepairPrompt, buildSelfCheckPrompt, PROMPT_VERSION, type PlanRequest } from './prompt.ts';

export interface PlanAttempt { model: string; kind: 'initial' | 'repair' | 'retry'; outcome: 'valid' | 'invalid' | 'error'; detail?: string; durationMs?: number }

export interface PlanOutcome {
  plan: LayoutPlan;
  review: PlanReview;
  model: { slug: string; displayName: string; reason: string };
  attempts: PlanAttempt[];
  cached: boolean;
}

/** Template design uses the newest GPT Astra model on the account (operator requirement: best accuracy). */
export const DEFAULT_MODEL_FAMILY = 'astra';

export class PlanningError extends Error {
  readonly attempts: PlanAttempt[];
  readonly code: string;
  readonly lastReview: PlanReview | null;
  constructor(code: string, message: string, attempts: PlanAttempt[], lastReview: PlanReview | null = null) {
    super(message);
    this.name = 'PlanningError';
    this.code = code;
    this.attempts = attempts;
    this.lastReview = lastReview;
  }
}

export interface PlannerOptions {
  provider: ChatGPTProvider;
  /** Directory for cached plans; partitioned by the caller (account + origin + facility). */
  cacheDir?: string;
  preferredModel?: string;
  /** Required model family when no exact model is chosen. Default "astra" (best template accuracy); ignored offline. */
  modelFamily?: string | null;
  timeoutMs?: number;
  maxRepairs?: number;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

export async function planTemplate(req: PlanRequest & { type: TemplateType }, image: SanitizedImage | null, o: PlannerOptions): Promise<PlanOutcome> {
  const caps = capabilitiesFor(req.type);
  if (caps.support === 'unsupported') throw new PlanningError('UNSUPPORTED', `The agent does not support ${req.type} templates yet.`, []);
  const prompt = buildPlannerPrompt(req, caps);
  const schema = layoutPlanSchema(caps.vocabulary);
  // Choose the model first: the cache key includes it, so plans from different models (or the offline demo) never mix.
  const catalog = await o.provider.listModels();
  // A complete layout plan is a complex task: use the most capable eligible model, with or without an image.
  const family = o.preferredModel || isFakeProvider(o.provider) ? null : o.modelFamily === undefined ? DEFAULT_MODEL_FAMILY : o.modelFamily;
  const decision = chooseModel(catalog, { tier: 'high', needsImages: Boolean(image), ...(o.preferredModel ? { preferred: o.preferredModel } : {}), ...(family ? { family } : {}) });
  const key = hashOf({ PROMPT_VERSION, catalogVersion, prompt, image: image?.sha256 ?? null, model: decision.model.slug, fake: isFakeProvider(o.provider) });
  const cacheFile = o.cacheDir ? path.join(o.cacheDir, `${key}.json`) : null;
  if (cacheFile) {
    try {
      const hit = JSON.parse(await readFile(cacheFile, 'utf8')) as PlanOutcome;
      const review = validatePlan(hit.plan, req.type); // the catalog may have changed rules since
      if (review.ok) return { ...hit, review, cached: true };
    } catch { /* no cache entry */ }
  }

  const model = { slug: decision.model.slug, displayName: decision.model.displayName, reason: decision.reason };
  o.onProgress?.(`Asking ${model.displayName} (${model.reason})`);

  const attempts: PlanAttempt[] = [];
  const maxRepairs = o.maxRepairs ?? 2;
  let currentPrompt = prompt;
  let transientUsed = false;
  let lastReview: PlanReview | null = null;
  let kind: PlanAttempt['kind'] = 'initial';
  for (let repairs = 0; ;) {
    let output: unknown;
    try {
      const r = await o.provider.infer({
        model: model.slug, prompt: currentPrompt, schema, ...(image ? { images: [image] } : {}),
        ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}), ...(o.signal ? { signal: o.signal } : {}),
      });
      output = r.output;
      attempts.push({ model: model.slug, kind, outcome: 'valid', durationMs: r.durationMs });
    } catch (e) {
      const err = e instanceof ProviderError ? e : new ProviderError('FAILED', String((e as Error).message));
      // The provider's own schema check failed: treat it like a validation failure we can repair from.
      if (err.code === 'INVALID_OUTPUT' && repairs < maxRepairs) {
        attempts.push({ model: model.slug, kind, outcome: 'invalid', detail: err.message });
        repairs++;
        kind = 'repair';
        currentPrompt = buildRepairPrompt(prompt, '(not valid JSON for the schema)', [{ path: '/', message: err.message }]);
        o.onProgress?.('The answer was malformed; asking for a corrected one');
        continue;
      }
      attempts.push({ model: model.slug, kind, outcome: 'error', detail: err.message });
      if (!transientUsed && (err.code === 'NETWORK' || err.code === 'INCOMPLETE')) {
        transientUsed = true;
        kind = 'retry';
        o.onProgress?.('Connection problem; retrying once');
        continue;
      }
      throw new PlanningError(err.code, err.message, attempts, lastReview);
    }
    const review = validatePlan(output, req.type);
    lastReview = review;
    if (review.ok) {
      const outcome: PlanOutcome = { plan: output as LayoutPlan, review, model, attempts, cached: false };
      if (cacheFile) {
        await mkdir(path.dirname(cacheFile), { recursive: true });
        await writeFile(cacheFile, JSON.stringify(outcome));
      }
      return outcome;
    }
    attempts[attempts.length - 1]!.outcome = 'invalid';
    attempts[attempts.length - 1]!.detail = review.errors.map((e) => `${e.path} ${e.message}`).join('; ').slice(0, 500);
    if (repairs >= maxRepairs) {
      throw new PlanningError('INVALID_PLAN', `ChatGPT's plan was still invalid after ${maxRepairs} corrections. Review the problems and adjust the plan manually.`, attempts, review);
    }
    repairs++;
    kind = 'repair';
    o.onProgress?.(`The plan had ${review.errors.length} problem(s); asking for a correction (${repairs}/${maxRepairs})`);
    currentPrompt = buildRepairPrompt(prompt, output, review.errors);
  }
}

/**
 * One self-check round: the model sees the sample and a print of its current plan and returns a corrected plan.
 * Returns null when the answer is unusable (invalid or failed): the current plan is then kept as it is.
 */
export async function refinePlan(
  req: PlanRequest & { type: TemplateType }, sample: SanitizedImage, print: SanitizedImage, current: LayoutPlan, o: PlannerOptions,
): Promise<{ plan: LayoutPlan; changed: boolean; model: string } | null> {
  const caps = capabilitiesFor(req.type);
  const catalog = await o.provider.listModels();
  const family = o.preferredModel || isFakeProvider(o.provider) ? null : o.modelFamily === undefined ? DEFAULT_MODEL_FAMILY : o.modelFamily;
  const decision = chooseModel(catalog, { tier: 'high', needsImages: true, ...(o.preferredModel ? { preferred: o.preferredModel } : {}), ...(family ? { family } : {}) });
  o.onProgress?.(`${decision.model.displayName} is comparing the preview with the sample`);
  try {
    const r = await o.provider.infer({
      model: decision.model.slug, prompt: buildSelfCheckPrompt(buildPlannerPrompt(req, caps), current), schema: layoutPlanSchema(caps.vocabulary),
      images: [sample, print], ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}), ...(o.signal ? { signal: o.signal } : {}),
    });
    const review = validatePlan(r.output, req.type);
    if (!review.ok) return null;
    const plan = r.output as LayoutPlan;
    const strip = (p: LayoutPlan) => hashOf({ ...p, questions: [], confidence: null, unresolved: [] });
    return { plan, changed: strip(plan) !== strip(current), model: decision.model.slug };
  } catch (e) {
    const err = e instanceof ProviderError ? e : null;
    if (err && (err.code === 'NOT_CHATGPT_LOGIN' || err.code === 'QUOTA' || err.code === 'CANCELLED')) throw e;
    return null;
  }
}
