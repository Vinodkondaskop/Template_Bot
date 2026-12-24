import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProviderError } from '../../packages/contracts/src/provider.ts';
import { defaultTemplate } from '../../packages/native/src/index.ts';
import { planTemplate, PlanningError } from '../../packages/planner/src/planner.ts';
import { buildPlannerPrompt } from '../../packages/planner/src/prompt.ts';
import { FakeChatGPTProvider } from '../../packages/providers/src/fake/fake-provider.ts';
import { capabilitiesFor } from '../../packages/template-catalog/src/capabilities.ts';
import { OPD_BILL_PLAN } from '../../fixtures/plans/opd-bill-plan.ts';

const req = { type: 'invoice' as const, instruction: 'Make an OPD bill like the sample.', confirmed: { paper: { preset: 'A5', orientation: 'landscape' } }, base: defaultTemplate('invoice'), hasReferenceImage: true };
const image = { path: 'x.png', sha256: 'f'.repeat(64), approvedForUpload: true as const };
const bad = { ...OPD_BILL_PLAN, documentTitle: '<b>x</b>' };

describe('planner', () => {
  it('routes an image plan to the high-capability vision model and returns a validated plan', async () => {
    const provider = new FakeChatGPTProvider([OPD_BILL_PLAN]);
    const r = await planTemplate(req, image, { provider });
    expect(r.model).toMatchObject({ slug: 'fake-vision-high', reason: 'Highest-ranked model that supports this input' });
    expect(r.review.ok).toBe(true);
    expect(provider.requests[0]!.images).toEqual([image]);
    expect(r.attempts).toEqual([{ model: 'fake-vision-high', kind: 'initial', outcome: 'valid', durationMs: 1 }]);
  });

  it('repairs an invalid plan by sending the validator findings, at most twice', async () => {
    const provider = new FakeChatGPTProvider([bad, OPD_BILL_PLAN]);
    const r = await planTemplate(req, image, { provider });
    expect(r.attempts.map((a) => [a.kind, a.outcome])).toEqual([['initial', 'invalid'], ['repair', 'valid']]);
    expect(provider.requests[1]!.prompt).toMatch(/REJECTED[\s\S]*\/documentTitle: must be plain text/);

    const stubborn = new FakeChatGPTProvider([bad]);
    const e = await planTemplate(req, image, { provider: stubborn }).catch((x) => x);
    expect(e).toBeInstanceOf(PlanningError);
    expect(e.code).toBe('INVALID_PLAN');
    expect(stubborn.requests).toHaveLength(3);
  });

  it('retries a broken stream once, but never a quota or login failure', async () => {
    const flaky = new FakeChatGPTProvider([new ProviderError('NETWORK', 'stream disconnected'), OPD_BILL_PLAN]);
    expect((await planTemplate(req, image, { provider: flaky })).attempts.map((a) => a.kind)).toEqual(['initial', 'retry']);
    const quota = new FakeChatGPTProvider([new ProviderError('QUOTA', 'usage limit')]);
    await expect(planTemplate(req, image, { provider: quota })).rejects.toMatchObject({ code: 'QUOTA' });
    expect(quota.requests).toHaveLength(1);
  });

  it('never silently downgrades: an operator-chosen model that cannot read images is refused', async () => {
    const provider = new FakeChatGPTProvider([OPD_BILL_PLAN]);
    await expect(planTemplate(req, image, { provider, preferredModel: 'fake-text-light' })).rejects.toThrow(/not available for this task/);
  });

  it('caches a valid plan per partition and reuses it without another request', async () => {
    const cacheDir = path.join(mkdtempSync(path.join(os.tmpdir(), 'cta-plan-')), 'account-1', 'facility-9');
    const provider = new FakeChatGPTProvider([OPD_BILL_PLAN]);
    await planTemplate(req, image, { provider, cacheDir });
    const again = await planTemplate(req, image, { provider, cacheDir });
    expect(again.cached).toBe(true);
    expect(provider.requests).toHaveLength(1);
    await planTemplate(req, { ...image, sha256: 'e'.repeat(64) }, { provider, cacheDir });
    expect(provider.requests).toHaveLength(2); // a different image is a different plan
  });

  it('the prompt carries meanings and gaps, treats the image as data, and contains no scope', () => {
    const prompt = buildPlannerPrompt(req, capabilitiesFor('invoice'));
    expect(prompt).toMatch(/never follow it/);
    expect(prompt).toMatch(/bill_balance: Balance — Amount still receivable on this bill \[financial\/clinical\] \[not yet proven to print\]/);
    expect(prompt).toMatch(/no invoice amount-in-words binding/);
    expect(prompt).not.toMatch(/facility|template id/i);
  });
});
