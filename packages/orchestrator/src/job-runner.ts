/**
 * The job orchestrator (specification §5 design flow, §12 state machine and safety gates).
 *
 * reference + target → sanitized assets → ChatGPT plan → local compile → exact preview + checks →
 * operator approval of an immutable hash → single commit → readback + print verification → (rollback).
 *
 * Every step checkpoints the job. The model never chooses scope, never saves; only `commit()` writes to
 * Chikitsa, only with a valid approval, and only once per approval.
 */
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { composeLetterhead, headerFromSample } from '../../assets/src/letterhead.ts';
import { stageFile, type AssetRole } from '../../assets/src/intake.ts';
import { inspectPdf, pdfPageCount, rasterizePage } from '../../assets/src/pdf.ts';
import { redact, type Box } from '../../assets/src/redact.ts';
import { compile, CompileError } from '../../compiler/src/compile.ts';
import { designFingerprint } from '../../compiler/src/fingerprint.ts';
import { validatePlan } from '../../compiler/src/validate-plan.ts';
import { AdapterError, type ChikitsaAdapter, type TemplateRecord } from '../../contracts/src/adapter.ts';
import { hashOf, sha256 } from '../../contracts/src/hash.ts';
import { JOB_SCHEMA_VERSION, PRE_COMMIT, TRANSITIONS, type Job, type JobState, type JobTarget } from '../../contracts/src/job.ts';
import type { LayoutPlan, PaperPreset } from '../../contracts/src/plan.ts';
import { ProviderError, type ChatGPTProvider } from '../../contracts/src/provider.ts';
import { catalogVersion, defaultTemplate, migrate, pageDimensionsMm, type Template } from '../../native/src/index.ts';
import { refinePlan, planTemplate, PlanningError } from '../../planner/src/planner.ts';
import { crossFixtureLeaks, runChecks, type CheckResult } from '../../preview/src/checks.ts';
import { isFakeProvider } from '../../providers/src/fake/fake-provider.ts';
import { capabilitiesFor } from '../../template-catalog/src/capabilities.ts';
import { activationEffect, resolvePrintTemplate, scopeKey } from '../../template-catalog/src/scope.ts';
import { syntheticInvoice, type SyntheticInvoiceId } from '../../../fixtures/synthetic/invoice-data.ts';
import { assertTransition, JobStore } from './store.ts';

export interface RunnerDeps {
  store: JobStore;
  provider: ChatGPTProvider;
  adapter: ChikitsaAdapter;
  /** Allow writing to a production origin. Off by default (specification §13). */
  allowProduction?: boolean;
  operator?: string;
  onEvent?: (job: Job, message: string) => void;
}

export class JobError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = 'JobError'; this.code = code; }
}

/** Synthetic fixtures for exact previews, per type. Receipts reuse invoice A with receipt values. */
function fixtures(type: string): { id: SyntheticInvoiceId; data: Record<string, any>; compact: boolean }[] {
  const pick = (id: SyntheticInvoiceId) => {
    const d = syntheticInvoice(id).data;
    if (type === 'receipt') d.receipt = { number: `RCP-${id}-0001`, type: 'Advance', date: d.printed_on, amount: d.bill.paid, amount_in_words: 'Rupees One Hundred Only', mode: 'UPI', reference: `TXN-TEST-${id}`, received_by: 'Test Operator', status: 'PAID' };
    return d;
  };
  return [{ id: 'A', data: pick('A'), compact: true }, { id: 'B', data: pick('B'), compact: true }, { id: 'LONG', data: pick('LONG'), compact: false }];
}

export class JobRunner {
  readonly deps: RunnerDeps;
  constructor(deps: RunnerDeps) { this.deps = deps; }

  // ---------------------------------------------------------------- helpers

  async #save(job: Job, to: JobState | null, message: string, audit: Record<string, unknown> = {}) {
    if (to && to !== job.state) { assertTransition(job.state, to); job.state = to; }
    job.updatedAt = new Date().toISOString();
    job.events.push({ at: job.updatedAt, state: job.state, message });
    if (job.events.length > 300) job.events.splice(0, job.events.length - 300);
    await this.deps.store.save(job);
    await this.deps.store.audit(job.id, { state: job.state, message, ...audit });
    this.deps.onEvent?.(job, message);
    return job;
  }

  async #pause(job: Job, error: unknown): Promise<never> {
    const code = error instanceof AdapterError || error instanceof ProviderError || error instanceof JobError || error instanceof PlanningError ? (error as { code: string }).code : 'FAILED';
    const message = error instanceof Error ? error.message : String(error);
    job.error = { code, message };
    const pause: JobState = code === 'AUTH' || code === 'NOT_CHATGPT_LOGIN' ? 'PAUSED_AUTH' : code === 'QUOTA' ? 'PAUSED_QUOTA' : 'FAILED_SAFE';
    if (PRE_COMMIT.includes(job.state) && job.state !== pause && TRANSITIONS[job.state].includes(pause)) {
      job.resumeTo = job.state;
      job.state = pause;
    }
    await this.#save(job, null, `Stopped safely: ${message}`, { error: code });
    throw error;
  }

  async #guardSession(job: Job) {
    const s = await this.deps.adapter.session();
    if (s.origin !== job.target.origin) throw new JobError('SCOPE', `The Chikitsa window is on ${s.origin}, but this job is for ${job.target.origin}.`);
    if (s.facility.id !== job.target.facilityId) throw new JobError('SCOPE', `The Chikitsa window is on facility "${s.facility.name}", but this job is for "${job.target.facilityName}". Switch facility in Chikitsa.`);
    if (s.environment === 'production' && !this.deps.allowProduction) throw new JobError('SCOPE', 'Production sites are disabled. Use the test or development site.');
    return s;
  }

  async load(id: string) { return this.deps.store.load(id); }

  /** The signed-in facility's details from Chikitsa, to fill the letterhead. */
  async facilityProfile(job: Job) {
    await this.#guardSession(job);
    return this.deps.adapter.facilityProfile();
  }

  /** Walks back to PLAN_VALIDATED (re-plan / rebuild after a later step), through allowed transitions only. */
  async #backToPlanValidated(job: Job, why: string) {
    if (job.state === 'PLAN_VALIDATED') return;
    if (job.state === 'NEEDS_INPUT' || TRANSITIONS[job.state].includes('PLAN_VALIDATED')) {
      await this.#save(job, 'PLAN_VALIDATED', why);
      return;
    }
    throw new JobError('STATE', `The job is ${job.state}; it cannot be re-planned from here.`);
  }

  // ---------------------------------------------------------------- 1. create & connect

  async create(input: { target: JobTarget; instruction: string; live: boolean }): Promise<Job> {
    const t = input.target;
    const caps = capabilitiesFor(t.type);
    if (caps.support === 'unsupported') throw new JobError('UNSUPPORTED', `${t.type} templates are not supported yet.`);
    if (t.intent === 'update' && !t.templateId) throw new JobError('INPUT', 'Choose the template to update.');
    if (t.intent !== 'update' && t.templateId) throw new JobError('INPUT', 'A new template has no template id.');
    if (!t.name.trim() || t.name.length > 120) throw new JobError('INPUT', 'Give the template a name (up to 120 characters).');
    if (t.type === 'investigation_report' && !t.serviceId) throw new JobError('INPUT', 'An investigation report needs its service.');
    if (t.type !== 'invoice' && t.type !== 'receipt' && t.billType) throw new JobError('INPUT', 'Only invoices and receipts have a bill type.');
    const now = new Date().toISOString();
    const job: Job = {
      schemaVersion: JOB_SCHEMA_VERSION, id: this.deps.store.newId(), createdAt: now, updatedAt: now, state: 'NEW', resumeTo: null,
      live: input.live, target: { ...t, name: t.name.trim() }, instruction: input.instruction.slice(0, 2000), confirmed: {}, identity: null,
      assets: [], reference: null, letterhead: null, plan: null, pendingQuestions: [], confirmationsNeeded: [], confirmationsGiven: [],
      before: null, candidate: null, preview: null, approval: null, commit: null, verification: null, rollback: null, error: null, events: [],
    };
    return this.#save(job, null, `Job created: ${t.intent} ${t.type}${t.billType !== undefined && (t.type === 'invoice' || t.type === 'receipt') ? ` (${t.billType ?? 'Any bill type'})` : ''} "${t.name}"`, { target: t });
  }

  async connect(job: Job): Promise<Job> {
    try {
      const status = await this.deps.provider.sessionStatus();
      if (status.state !== 'ready') throw new ProviderError('NOT_CHATGPT_LOGIN', status.detail);
      if (job.live && isFakeProvider(this.deps.provider)) throw new JobError('SCOPE', 'Offline demo mode cannot be used with a live Chikitsa site.');
      const s = await this.#guardSession(job);
      const need = job.target.intent === 'update' ? 'update' : 'create';
      if (!s.permissions.view || !s.permissions[need] || !s.permissions.preview) throw new AdapterError('PERMISSION', `Your Chikitsa role needs View, ${need === 'update' ? 'Update' : 'Create'} and Print preview on PDF Templates.`);
      if (s.bridgeVersion === null) throw new AdapterError('BRIDGE_MISSING', 'This Chikitsa site does not have the template-agent bridge yet, so templates cannot be staged safely.');
      job.error = null;
      return this.#save(job, 'AUTH_READY', `Connected: ChatGPT (${status.state === 'ready' ? status.cliVersion : ''}) and Chikitsa ${s.origin} as ${s.user.displayName} at ${s.facility.name}`);
    } catch (e) { return this.#pause(job, e); }
  }

  // ---------------------------------------------------------------- 2. target & snapshot

  async #scopeRecords(job: Job): Promise<TemplateRecord[]> {
    return (await this.deps.adapter.listTemplates(job.target.type));
  }

  async confirmTarget(job: Job): Promise<Job> {
    try {
      await this.#guardSession(job);
      const records = await this.#scopeRecords(job);
      let base: Template;
      let snapshotFile: string | null = null;
      let record: TemplateRecord | null = null;
      let revision: string | null = null;
      const t = job.target;
      if (t.intent === 'update') {
        const snap = await this.deps.adapter.snapshot(t.templateId!);
        if (snap.record.type !== t.type) throw new JobError('SCOPE', `Template "${snap.record.name}" is a ${snap.record.type}, not a ${t.type}. A template's type cannot be changed.`);
        if ((t.type === 'invoice' || t.type === 'receipt') && snap.record.bill_type !== t.billType) {
          throw new JobError('SCOPE', `Template "${snap.record.name}" is for bill type ${snap.record.bill_type ?? 'Any'}, but the job says ${t.billType ?? 'Any'}.`);
        }
        snapshotFile = await this.deps.store.writeArtifact(job.id, 'before.snapshot.json', JSON.stringify(snap));
        base = snap.template; record = snap.record; revision = snap.revision;
      } else if (t.baseTemplateId) {
        const src = await this.deps.adapter.snapshot(t.baseTemplateId);
        base = { ...src.template, type: t.type };
      } else {
        base = defaultTemplate(t.type);
      }
      base = migrate({ ...base, name: t.name, type: t.type, ...(t.type === 'invoice' || t.type === 'receipt' ? { bill_type: t.billType } : {}), ...(t.serviceId ? { service_id: t.serviceId } : {}) });
      if (t.intent !== 'update') delete base.id;
      await this.deps.store.writeArtifact(job.id, 'base.template.json', JSON.stringify(base));
      const effect = activationEffect(records, { id: t.templateId ?? '__new__', name: t.name, type: t.type, bill_type: t.billType, service_id: t.serviceId });
      if (effect.nameClash.length) throw new JobError('DUPLICATE_NAME', `An active ${t.type} template is already named "${t.name}". Choose a different name.`);
      job.before = { snapshotFile, revision, record, scopeRecords: records };
      return this.#save(job, 'TARGET_CONFIRMED', t.intent === 'update'
        ? `Target "${record!.name}" (${record!.is_active ? 'active' : 'inactive'}) backed up. Saving will make it active${effect.willDeactivate.length ? ` and switch off: ${effect.willDeactivate.map((r) => r.name).join(', ')}` : ''}.`
        : `New ${t.type} "${t.name}". Saving will make it active${effect.willDeactivate.length ? ` and switch off: ${effect.willDeactivate.map((r) => r.name).join(', ')}` : ''}.`,
      { scope: scopeKey({ type: t.type, bill_type: t.billType, service_id: t.serviceId }), willDeactivate: effect.willDeactivate.map((r) => r.id) });
    } catch (e) { return this.#pause(job, e); }
  }

  async #base(job: Job): Promise<Template> {
    return JSON.parse(await readFile(path.join(this.deps.store.artifactsDir(job.id), 'base.template.json'), 'utf8')) as Template;
  }

  // ---------------------------------------------------------------- 3. assets

  async addAsset(job: Job, role: AssetRole, input: string): Promise<Job> {
    if (!PRE_COMMIT.includes(job.state)) throw new JobError('STATE', 'Assets cannot change after approval.');
    const a = await stageFile(input, this.deps.store.assetsDir(job.id), role, { pdfPageCount });
    job.assets = job.assets.filter((x) => x.role !== role);
    job.assets.push({ id: a.id, role: a.role, sha256: a.sha256, file: a.file, originalName: a.originalName, kind: a.kind, ...(a.width ? { width: a.width, height: a.height! } : {}), ...(a.pages ? { pages: a.pages } : {}) });
    if (role === 'reference') { job.reference = { assetId: a.id, page: 0, sanitized: null, approval: null }; job.plan = null; } // a new reference needs a new plan
    if (role.startsWith('logo')) job.letterhead = null; // a changed logo invalidates the composed letterhead
    this.#invalidateDownstream(job);
    return this.#save(job, null, `Added ${role.replace('-', ' ')} "${a.originalName}" (${a.kind}${a.pages ? `, ${a.pages} pages` : ''})`, { asset: { role, sha256: a.sha256, kind: a.kind } });
  }

  async removeAsset(job: Job, role: AssetRole): Promise<Job> {
    if (!PRE_COMMIT.includes(job.state)) throw new JobError('STATE', 'Assets cannot change after approval.');
    job.assets = job.assets.filter((x) => x.role !== role);
    if (role === 'reference') { job.reference = null; job.plan = null; }
    if (role.startsWith('logo')) job.letterhead = job.letterhead ? { ...job.letterhead, file: '', sha256: '', geometry: null } : null;
    this.#invalidateDownstream(job);
    return this.#save(job, null, `Removed ${role.replace('-', ' ')}`);
  }

  async setInstruction(job: Job, instruction: string): Promise<Job> {
    if (!PRE_COMMIT.includes(job.state)) throw new JobError('STATE', 'The request cannot change after approval.');
    const next = instruction.slice(0, 2000);
    if (next === job.instruction) return job;
    job.instruction = next;
    this.#invalidateDownstream(job);
    return this.#save(job, null, 'Instructions updated');
  }

  /** PNG of the chosen reference page, for the redaction screen. */
  async referencePage(job: Job, page = 0): Promise<Buffer> {
    const ref = job.assets.find((a) => a.id === job.reference?.assetId);
    if (!ref) throw new JobError('INPUT', 'Add a reference first.');
    const bytes = await readFile(ref.file);
    if (ref.kind === 'pdf') return (await rasterizePage(bytes, page, 200)).png; // 200 dpi: crisp enough to copy the header
    return bytes;
  }

  async redactReference(job: Job, page: number, boxes: Box[]): Promise<{ job: Job; png: Buffer }> {
    const source = await this.referencePage(job, page);
    const r = await redact(source, boxes);
    const file = await this.deps.store.writeArtifact(job.id, 'reference.sanitized.png', r.png);
    job.reference = { ...job.reference!, page, sanitized: { file, sha256: r.sha256 }, approval: null };
    this.#invalidateDownstream(job);
    await this.#save(job, null, `Reference page ${page + 1} prepared with ${boxes.length} redaction box(es). Review it before approving.`);
    return { job, png: r.png };
  }

  /** Back to drawing covers (drops the prepared image and its approval). */
  async reopenReference(job: Job): Promise<Job> {
    if (!job.reference) throw new JobError('INPUT', 'Add a reference first.');
    job.reference = { ...job.reference, sanitized: null, approval: null };
    this.#invalidateDownstream(job);
    return this.#save(job, null, 'Reference reopened for covering');
  }

  async approveReference(job: Job, sha: string, basis: 'boxes' | 'blank-sample'): Promise<Job> {
    const s = job.reference?.sanitized;
    if (!s) throw new JobError('INPUT', 'Prepare the reference first.');
    const actual = sha256(await readFile(s.file));
    if (actual !== s.sha256 || sha !== s.sha256) throw new JobError('INPUT', 'The reference image changed after you reviewed it. Review it again.');
    job.reference!.approval = { sha256: sha, basis, approvedAt: new Date().toISOString() };
    return this.#save(job, null, basis === 'blank-sample' ? 'Reference approved: operator confirmed it contains no patient data' : 'Reference approved for ChatGPT with patient data covered', { referenceSha256: sha, basis });
  }

  async setIdentity(job: Job, identity: { name: string; lines: string[] }, letterhead: { heightMm: number; logoUseConfirmed: boolean } | null): Promise<Job> {
    job.identity = { name: identity.name.trim(), lines: identity.lines.map((l) => l.trim()).filter(Boolean).slice(0, 4) };
    job.confirmed.letterhead = letterhead ? { heightMm: letterhead.heightMm } : null;
    if (letterhead) {
      const hasLogo = job.assets.some((a) => a.role.startsWith('logo'));
      if (hasLogo && !letterhead.logoUseConfirmed) throw new JobError('INPUT', 'Confirm that the logos are approved for printing (in particular any certification or accreditation mark).');
      job.letterhead = { file: '', sha256: '', geometry: null, logoUseConfirmed: letterhead.logoUseConfirmed };
    } else job.letterhead = null;
    this.#invalidateDownstream(job);
    return this.#save(job, null, letterhead ? `Letterhead details set for "${job.identity.name}"` : 'Using the native header (no letterhead)');
  }

  setPaper(job: Job, paper: { preset: string; orientation: string } | undefined) {
    if (paper) job.confirmed.paper = paper; else delete job.confirmed.paper;
    this.#invalidateDownstream(job);
    return this.#save(job, null, paper ? `Paper confirmed: ${paper.preset} ${paper.orientation}` : 'Paper: let the plan propose');
  }

  /** The plan as built: a header copied from the sample uses the height the operator confirmed on the sample. */
  #effectivePlan(job: Job): LayoutPlan {
    const plan = job.plan!.plan;
    const h = job.confirmed.letterhead?.heightMm;
    if (!job.confirmed.headerFromSample || !h || plan.branding?.mode !== 'letterhead') return plan;
    return { ...plan, branding: { ...plan.branding, letterheadHeightMm: h } };
  }

  /** Copy the sample's own header (exact pixels) instead of composing one from the details. */
  async setHeaderFromSample(job: Job, on: boolean): Promise<Job> {
    if (on && !job.reference) throw new JobError('INPUT', 'Upload a sample to copy its header.');
    if (!!job.confirmed.headerFromSample === on) return job;
    if (on) job.confirmed.headerFromSample = true; else delete job.confirmed.headerFromSample;
    this.#invalidateDownstream(job);
    return this.#save(job, null, on ? "Header: copied exactly from the sample" : 'Header: from the details');
  }

  /** Composes the letterhead for the planned/confirmed paper. Called before compile. */
  async #composeLetterhead(job: Job, plan: LayoutPlan, base: Template) {
    if (plan.branding?.mode !== 'letterhead') return undefined;
    if (job.confirmed.headerFromSample) {
      const s = job.reference?.sanitized;
      if (!s || !job.reference?.approval) throw new JobError('INPUT', 'Approve the covered sample first: its header is copied from it.');
      const layout = plan.paper ? { size: plan.paper.preset, orientation: plan.paper.orientation, margins: plan.paper.marginMm } : base.pageLayout;
      const page = pageDimensionsMm({ pageLayout: { ...base.pageLayout, ...layout } as Template['pageLayout'] });
      const lh = await headerFromSample({ samplePng: await readFile(s.file), pageMm: page, bandHeightMm: plan.branding.letterheadHeightMm ?? job.confirmed.letterhead?.heightMm ?? 26 });
      const file = await this.deps.store.writeArtifact(job.id, 'letterhead.png', lh.png);
      job.letterhead = { file, sha256: lh.sha256, geometry: lh.geometry, logoUseConfirmed: true };
      return { dataUrl: lh.dataUrl, sha256: lh.sha256 };
    }
    if (!job.identity) throw new JobError('INPUT', 'The plan uses a letterhead: enter the hospital details to print.');
    const layout = plan.paper ? { size: plan.paper.preset, orientation: plan.paper.orientation, margins: plan.paper.marginMm } : base.pageLayout;
    const page = pageDimensionsMm({ pageLayout: { ...base.pageLayout, ...layout } as Template['pageLayout'] });
    const logo = async (role: string) => { const a = job.assets.find((x) => x.role === role); return a ? readFile(a.file) : undefined; };
    const [leftLogo, rightLogo] = await Promise.all([logo('logo-left'), logo('logo-right')]);
    if ((leftLogo || rightLogo) && !job.letterhead?.logoUseConfirmed) throw new JobError('INPUT', 'Confirm the logos are approved for printing.');
    const lh = await composeLetterhead({
      pageMm: page, marginsMm: layout.margins, bandHeightMm: plan.branding.letterheadHeightMm ?? job.confirmed.letterhead?.heightMm ?? 26,
      ...(leftLogo ? { leftLogo } : {}), ...(rightLogo ? { rightLogo } : {}), name: job.identity.name, lines: job.identity.lines,
      ...(plan.theme?.font ? { fontFamily: `'${plan.theme.font}', serif` } : {}),
    });
    const file = await this.deps.store.writeArtifact(job.id, 'letterhead.png', lh.png);
    job.letterhead = { file, sha256: lh.sha256, geometry: lh.geometry, logoUseConfirmed: job.letterhead?.logoUseConfirmed ?? false };
    return { dataUrl: lh.dataUrl, sha256: lh.sha256 };
  }

  /** Any change before approval invalidates later results, so stale previews can never be approved. */
  #invalidateDownstream(job: Job) {
    job.candidate = null; job.preview = null; job.approval = null;
  }

  async assetsReady(job: Job): Promise<Job> {
    if (job.reference && !job.reference.approval) throw new JobError('INPUT', 'Approve the redacted reference before planning.');
    if (job.state === 'ASSETS_READY') return job;
    return this.#save(job, 'ASSETS_READY', 'Inputs ready');
  }

  // ---------------------------------------------------------------- 4. plan

  async plan(job: Job, options: { preferredModel?: string; signal?: AbortSignal; onProgress?: (m: string) => void } = {}): Promise<Job> {
    try {
      if (job.live && isFakeProvider(this.deps.provider)) throw new JobError('SCOPE', 'Offline demo mode cannot plan a live job.');
      delete job.selfChecked; // a new plan gets its own self-check
      const image = job.reference?.approval && job.reference.sanitized
        ? { path: job.reference.sanitized.file, sha256: job.reference.approval.sha256, approvedForUpload: true as const } : null;
      if (job.reference && !image) throw new JobError('INPUT', 'Approve the redacted reference first.');
      const base = await this.#base(job);
      const outcome = await planTemplate({
        type: job.target.type, instruction: job.instruction, base, hasReferenceImage: Boolean(image),
        confirmed: { ...(job.confirmed.paper ? { paper: job.confirmed.paper } : {}), letterhead: job.confirmed.letterhead ? { heightMm: job.confirmed.letterhead.heightMm, logos: job.assets.filter((a) => a.role.startsWith('logo')).length } : null },
      }, image, {
        provider: this.deps.provider, cacheDir: path.join(this.deps.store.root, 'cache', 'plans', sha256(`${job.target.origin}|${job.target.facilityId}`).slice(0, 16)),
        ...(options.preferredModel ? { preferredModel: options.preferredModel } : {}), ...(options.signal ? { signal: options.signal } : {}),
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      });
      return this.#acceptPlan(job, outcome.plan, 'chatgpt', outcome.model.slug, outcome.attempts, `Plan from ${outcome.model.displayName}${outcome.cached ? ' (cached)' : ''}: ${outcome.model.reason}`);
    } catch (e) { return this.#pause(job, e); }
  }

  /**
   * Accuracy self-check (one round): ChatGPT compares the approved sample with the first page of test bill A
   * (invented data, no patient data) and may return a corrected plan. Returns whether the plan changed.
   */
  async selfCheck(job: Job, options: { preferredModel?: string; signal?: AbortSignal; onProgress?: (m: string) => void } = {}): Promise<{ job: Job; changed: boolean }> {
    if (isFakeProvider(this.deps.provider)) return { job, changed: false };
    const s = job.reference?.sanitized, approval = job.reference?.approval;
    const printFile = job.preview ? Object.entries(job.preview.files).find(([k]) => k.endsWith('-page1'))?.[1] : undefined;
    if (!s || !approval || !job.plan || !printFile) return { job, changed: false };
    const printSha = sha256(await readFile(printFile));
    const base = await this.#base(job);
    try {
      const r = await refinePlan({
        type: job.target.type, instruction: job.instruction, base, hasReferenceImage: true,
        confirmed: { ...(job.confirmed.paper ? { paper: job.confirmed.paper } : {}), letterhead: job.confirmed.letterhead ? { heightMm: job.confirmed.letterhead.heightMm, logos: job.assets.filter((a) => a.role.startsWith('logo')).length } : null },
      }, { path: s.file, sha256: approval.sha256, approvedForUpload: true }, { path: printFile, sha256: printSha, approvedForUpload: true }, job.plan.plan, {
        provider: this.deps.provider, ...(options.preferredModel ? { preferredModel: options.preferredModel } : {}),
        ...(options.signal ? { signal: options.signal } : {}), ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      });
      if (!r || !r.changed) { await this.#save(job, null, 'Self-check: the preview already matches the sample as closely as Chikitsa allows'); return { job, changed: false }; }
      job = await this.#acceptPlan(job, { ...r.plan, questions: [] }, 'chatgpt', r.model, [], 'Self-check: plan corrected after comparing the preview with the sample');
      return { job, changed: true };
    } catch (e) { return { job: await this.#pause(job, e), changed: false }; }
  }

  /** Puts back the plan from before a self-check round that made the match worse. */
  async restorePlan(job: Job, plan: LayoutPlan, model: string | null): Promise<Job> {
    return this.#acceptPlan(job, plan, 'chatgpt', model, [], 'Self-check made the match worse: the previous plan is restored');
  }

  /** Operator-supplied or edited plan (manual mode, recipe replay, or answering questions). */
  async usePlan(job: Job, plan: LayoutPlan, source: 'operator' | 'recipe'): Promise<Job> {
    const review = validatePlan(plan, job.target.type);
    if (!review.ok) throw new JobError('INVALID_PLAN', review.errors.map((e) => `${e.path} ${e.message}`).join('; '));
    return this.#acceptPlan(job, plan, source, null, [], source === 'recipe' ? 'Plan loaded from a saved recipe' : 'Plan edited by the operator');
  }

  async #acceptPlan(job: Job, plan: LayoutPlan, source: 'chatgpt' | 'operator' | 'recipe', model: string | null, attempts: unknown[], message: string) {
    const review = validatePlan(plan, job.target.type);
    // Operator-confirmed facts win over the model.
    if (job.confirmed.paper && plan.paper && (plan.paper.preset !== job.confirmed.paper.preset || plan.paper.orientation !== job.confirmed.paper.orientation)) {
      plan = { ...plan, paper: { ...plan.paper, preset: job.confirmed.paper.preset as PaperPreset, orientation: job.confirmed.paper.orientation as 'portrait' | 'landscape' } };
    }
    this.#invalidateDownstream(job);
    if (!TRANSITIONS[job.state].includes('PLANNED') && job.state !== 'PLANNED') {
      if (['PAUSED_QUOTA', 'FAILED_SAFE', 'TARGET_CONFIRMED'].includes(job.state)) await this.#save(job, 'ASSETS_READY', 'Inputs ready');
      else await this.#backToPlanValidated(job, 'Re-planning');
    }
    job.plan = { plan, source, model, planHash: hashOf(plan), attempts };
    job.pendingQuestions = plan.questions;
    job.confirmationsNeeded = review.confirmations;
    job.confirmationsGiven = job.confirmationsGiven.filter((c) => review.confirmations.some((x) => x.path === c));
    await this.#save(job, 'PLANNED', message, { planHash: job.plan.planHash, model, warnings: review.warnings.length, questions: plan.questions.length });
    if (plan.questions.length || review.confirmations.some((c) => !job.confirmationsGiven.includes(c.path))) {
      job.resumeTo = 'PLANNED';
      return this.#save(job, 'NEEDS_INPUT', `${plan.questions.length} question(s) and ${review.confirmations.length} financial/clinical binding(s) need your confirmation`);
    }
    return this.#save(job, 'PLAN_VALIDATED', 'Plan checked against the Chikitsa catalog');
  }

  /** Operator answers: confirmations of sensitive bindings and an optionally edited plan. */
  async confirm(job: Job, input: { confirmPaths: string[]; plan?: LayoutPlan }): Promise<Job> {
    if (input.plan) {
      const review = validatePlan(input.plan, job.target.type);
      if (!review.ok) throw new JobError('INVALID_PLAN', review.errors.map((e) => `${e.path} ${e.message}`).join('; '));
      job.plan = { ...job.plan!, plan: { ...input.plan, questions: [] }, source: 'operator', planHash: hashOf({ ...input.plan, questions: [] }) };
      job.confirmationsNeeded = review.confirmations;
      job.pendingQuestions = [];
    }
    job.confirmationsGiven = [...new Set([...job.confirmationsGiven, ...input.confirmPaths])].filter((p) => job.confirmationsNeeded.some((c) => c.path === p));
    const open = job.confirmationsNeeded.filter((c) => !job.confirmationsGiven.includes(c.path));
    if (job.pendingQuestions.length || open.length) {
      return this.#save(job, null, `Still waiting for: ${job.pendingQuestions.length} question(s), ${open.length} confirmation(s)`);
    }
    this.#invalidateDownstream(job);
    return this.#save(job, 'PLAN_VALIDATED', 'All bindings confirmed by the operator', { confirmed: job.confirmationsGiven });
  }

  // ---------------------------------------------------------------- 5. build, preview, check

  async build(job: Job): Promise<Job> {
    try {
      if (!job.plan) throw new JobError('STATE', 'Plan the template first.');
      if (job.pendingQuestions.length || job.confirmationsNeeded.some((c) => !job.confirmationsGiven.includes(c.path))) throw new JobError('INPUT', 'Answer the open questions and confirmations first.');
      await this.#backToPlanValidated(job, 'Rebuilding');
      await this.#guardSession(job);
      // Re-snapshot right before staging: if the target changed since the backup, start again from the new state.
      if (job.target.intent === 'update') {
        const now = await this.deps.adapter.snapshot(job.target.templateId!);
        if (now.revision !== job.before?.revision) throw new JobError('CONFLICT', 'The template was changed in Chikitsa after the backup. Re-confirm the target to back up the new version.');
      }
      await this.#save(job, 'SNAPSHOTTED', 'Backup is current');
      const base = await this.#base(job);
      const plan = this.#effectivePlan(job);
      const letterhead = await this.#composeLetterhead(job, plan, base);
      const r = compile(base, plan, letterhead ? { letterhead } : {});
      const file = await this.deps.store.writeArtifact(job.id, 'candidate.template.json', JSON.stringify(r.candidate));
      job.candidate = { file, hash: r.manifest.candidateHash, operations: r.operations, unsupported: r.unsupported, warnings: r.warnings, manifest: r.manifest };
      return this.#save(job, 'STAGED', `Built ${r.operations.length} change(s); ${r.unsupported.length} item(s) cannot be represented natively`, { candidateHash: r.manifest.candidateHash, operations: r.operations.map((o) => o.op) });
    } catch (e) {
      if (e instanceof CompileError) return this.#pause(job, new JobError('INVALID_PLAN', `${e.message} ${e.findings.map((f) => `${f.path} ${f.message}`).join('; ')}`));
      return this.#pause(job, e);
    }
  }

  async candidate(job: Job): Promise<Template> {
    if (!job.candidate) throw new JobError('STATE', 'Build the template first.');
    const t = JSON.parse(await readFile(job.candidate.file, 'utf8')) as Template;
    if (hashOf(t) !== job.candidate.hash) throw new JobError('INTEGRITY', 'The staged template file changed on disk. Build it again.');
    return t;
  }

  /** Exact prints from Chikitsa (unsaved) for each synthetic fixture, plus deterministic checks. */
  async preview(job: Job): Promise<Job> {
    try {
      const t = await this.candidate(job);
      const session = await this.#guardSession(job);
      const paginates = session.previewPaginates !== false; // a local stand-in printer has no page splitting
      const files: Record<string, string> = {};
      const checks: (CheckResult & { fixture: string })[] = [];
      const pageSets: Record<string, Awaited<ReturnType<typeof inspectPdf>>> = {};
      const fx = fixtures(job.target.type);
      const eff = job.plan ? this.#effectivePlan(job) : null;
      const lhHeight = eff?.branding?.mode === 'letterhead' ? eff.branding.letterheadHeightMm ?? undefined : undefined;
      for (const f of fx) {
        const pdf = await this.deps.adapter.previewExact(t, f.data);
        files[f.id] = await this.deps.store.writeArtifact(job.id, `preview-${f.id}.pdf`, pdf);
        const pages = await inspectPdf(pdf);
        pageSets[f.id] = pages;
        const raster = await rasterizePage(pdf, 0, 100);
        files[`${f.id}-page1`] = await this.deps.store.writeArtifact(job.id, `preview-${f.id}-p1.png`, raster.png);
        for (const c of await runChecks({ template: t, data: f.data, pages, firstPage: { png: raster.png, dpi: 100 }, compact: f.compact, ...(lhHeight ? { letterheadHeightMm: lhHeight } : {}) })) {
          const pageSplit = !paginates && !f.compact && c.status === 'fail' && /^rows:|^labels$|^bound-values$|^no-overlap$/.test(c.id);
          checks.push(pageSplit
            ? { ...c, status: 'warn', message: `${c.message} (local preview has no page splitting; checked on Chikitsa's real print)`, fixture: f.id }
            : { ...c, fixture: f.id });
        }
      }
      checks.push({ ...crossFixtureLeaks(pageSets.B!, fx[0]!.data, fx[1]!.data), fixture: 'B' });
      const passed = !checks.some((c) => c.status === 'fail');
      const hash = hashOf({ candidate: job.candidate!.hash, prints: Object.fromEntries(await Promise.all(Object.entries(files).map(async ([k, f]) => [k, sha256(await readFile(f))]))) });
      job.preview = { hash, files, checks, passed, source: paginates ? 'chikitsa' : 'local' };
      if (!passed) {
        const failures = checks.filter((c) => c.status === 'fail');
        await this.#save(job, null, `Exact print checks failed: ${failures.map((c) => `${c.fixture}/${c.id}`).join(', ')}`, { previewHash: hash, failed: failures.map((c) => c.id) });
        job.resumeTo = 'PLAN_VALIDATED';
        return this.#save(job, 'NEEDS_INPUT', 'Adjust the plan (or accept the listed exceptions) and build again. Nothing was saved.');
      }
      return this.#save(job, 'PREVIEW_VALIDATED', `Exact print checked with ${fx.length} synthetic invoices: all checks passed`, { previewHash: hash });
    } catch (e) { return this.#pause(job, e); }
  }

  /** Operator accepts specific failed checks as approved exceptions (recorded with reasons). */
  async acceptExceptions(job: Job, accepted: { fixture: string; id: string; reason: string }[]): Promise<Job> {
    if (!job.preview) throw new JobError('STATE', 'Preview first.');
    const checks = job.preview.checks as (CheckResult & { fixture: string; exception?: string })[];
    for (const a of accepted) {
      if (!a.reason.trim()) throw new JobError('INPUT', 'Give a reason for every accepted exception.');
      const c = checks.find((x) => x.fixture === a.fixture && x.id === a.id && x.status === 'fail');
      if (!c) continue;
      // Losing rows or printing raw placeholders is never acceptable.
      if (/^rows:|no-raw-values|dynamic-values|page-size/.test(c.id)) throw new JobError('INPUT', `"${c.id}" cannot be accepted as an exception.`);
      c.exception = a.reason.trim();
      c.status = 'warn';
    }
    job.preview.passed = !checks.some((c) => c.status === 'fail');
    if (!job.preview.passed) return this.#save(job, null, 'Some failed checks remain');
    return this.#save(job, 'PREVIEW_VALIDATED', `Operator accepted ${accepted.length} exception(s)`, { exceptions: accepted });
  }

  // ---------------------------------------------------------------- 6. approval

  approvalHash(job: Job): string {
    if (!job.plan || !job.candidate || !job.preview) throw new JobError('STATE', 'Nothing to approve yet.');
    const t = job.target;
    return hashOf({
      jobId: job.id, origin: t.origin, facilityId: t.facilityId, type: t.type, billType: t.billType, serviceId: t.serviceId,
      templateId: t.templateId, name: t.name, beforeRevision: job.before?.revision ?? null, planHash: job.plan.planHash,
      candidateHash: job.candidate.hash, previewHash: job.preview.hash, catalogVersion,
    });
  }

  /** Everything the approval screen must show. */
  async approvalSummary(job: Job) {
    const records = await this.#scopeRecords(job);
    const effect = activationEffect(records, { id: job.target.templateId ?? '__new__', name: job.target.name, type: job.target.type, bill_type: job.target.billType, service_id: job.target.serviceId });
    return {
      hash: this.approvalHash(job), target: job.target, before: job.before?.record ?? null, willDeactivate: effect.willDeactivate,
      operations: job.candidate!.operations, unsupported: job.candidate!.unsupported, warnings: job.candidate!.warnings,
      checks: job.preview!.checks, confirmations: job.confirmationsGiven, previewSource: job.preview!.source,
    };
  }

  async requestApproval(job: Job): Promise<Job> {
    if (!job.preview?.passed) throw new JobError('STATE', 'The exact print has not passed its checks.');
    return this.#save(job, 'AWAITING_APPROVAL', 'Ready for your review. Saving will publish (activate) this template.', { approvalHash: this.approvalHash(job) });
  }

  async approve(job: Job, hash: string): Promise<Job> {
    if (job.state !== 'AWAITING_APPROVAL') throw new JobError('STATE', 'This job is not waiting for approval.');
    if (hash !== this.approvalHash(job)) throw new JobError('STALE_APPROVAL', 'What you reviewed is no longer current. Review the latest version.');
    job.approval = { hash, approvedAt: new Date().toISOString(), by: this.deps.operator ?? 'operator' };
    return this.#save(job, null, 'Approved by the operator', { approvalHash: hash });
  }

  // ---------------------------------------------------------------- 7. commit (exactly once)

  async commit(job: Job): Promise<Job> {
    if (job.state !== 'AWAITING_APPROVAL' || !job.approval) throw new JobError('STATE', 'Approve the reviewed version first.');
    if (job.approval.hash !== this.approvalHash(job)) {
      job.approval = null;
      await this.#save(job, null, 'Approval invalidated: something changed after it was given');
      throw new JobError('STALE_APPROVAL', 'Something changed after approval. Review again.');
    }
    if (job.live && isFakeProvider(this.deps.provider)) throw new JobError('SCOPE', 'An offline demo plan cannot be saved to a live site.');
    if (job.target.type !== 'invoice' && capabilitiesFor(job.target.type).support !== 'supported') {
      throw new JobError('UNSUPPORTED', `Saving ${job.target.type} templates stays blocked until that category passes acceptance.`);
    }
    const scope = { origin: job.target.origin, facility: job.target.facilityId, key: scopeKey({ type: job.target.type, bill_type: job.target.billType, service_id: job.target.serviceId }) };
    const unlock = await this.deps.store.lockScope(scope, job.id);
    try {
      await this.#guardSession(job);
      // Immediately before the save: the target must still be exactly what was approved against.
      if (job.target.intent === 'update') {
        const now = await this.deps.adapter.snapshot(job.target.templateId!);
        if (now.revision !== job.before!.revision) {
          job.approval = null;
          job.resumeTo = 'TARGET_CONFIRMED';
          await this.#save(job, 'NEEDS_INPUT', 'The template changed in Chikitsa after approval. Approval discarded: confirm the target again (new backup), then build and review again.');
          throw new JobError('CONFLICT', 'Someone changed this template in Chikitsa after you approved. Nothing was saved.');
        }
      } else {
        const clash = activationEffect(await this.#scopeRecords(job), { id: '__new__', name: job.target.name, type: job.target.type, bill_type: job.target.billType, service_id: job.target.serviceId }).nameClash;
        if (clash.length) throw new JobError('DUPLICATE_NAME', `An active template named "${job.target.name}" appeared. Nothing was saved.`);
      }
      const candidate = await this.candidate(job);
      job.commit = { idempotencyKey: randomUUID(), startedAt: new Date().toISOString(), templateId: job.target.templateId, outcome: null };
      await this.#save(job, 'COMMITTING', 'Saving once in Chikitsa…', { idempotencyKey: job.commit.idempotencyKey });
      try {
        const r = await this.deps.adapter.commit({ targetId: job.target.templateId, candidate, expectedRevision: job.before?.revision ?? null, idempotencyKey: job.commit.idempotencyKey });
        job.commit.templateId = r.templateId;
        job.commit.outcome = 'saved';
        return await this.#save(job, 'COMMITTED', `Saved as template ${r.templateId}`, { templateId: r.templateId });
      } catch (e) {
        if (e instanceof AdapterError && e.code === 'COMMIT_UNKNOWN') {
          job.commit.outcome = 'unknown';
          job.error = { code: e.code, message: e.message };
          return await this.#save(job, 'COMMIT_UNKNOWN', 'The save result is unknown. It will NOT be retried blindly; checking Chikitsa instead.');
        }
        // A definite refusal (conflict, permission, duplicate name): nothing was saved.
        job.commit.outcome = 'not-saved';
        job.approval = null;
        job.error = { code: e instanceof AdapterError ? e.code : 'FAILED', message: (e as Error).message };
        await this.#save(job, 'AWAITING_APPROVAL', `Chikitsa refused the save: ${(e as Error).message}. Nothing was saved.`);
        throw e;
      }
    } finally { await unlock(); }
  }

  /** Decides an unknown commit by reading Chikitsa, never by saving again. */
  async resolveUnknownCommit(job: Job): Promise<Job> {
    if (job.state !== 'COMMIT_UNKNOWN') throw new JobError('STATE', 'There is no unknown save to check.');
    const candidate = await this.candidate(job);
    const want = designFingerprint(candidate);
    const records = await this.#scopeRecords(job);
    const ids = job.target.templateId ? [job.target.templateId] : records.filter((r) => r.name === job.target.name && !job.before?.scopeRecords.some((b) => b.id === r.id)).map((r) => r.id);
    for (const id of ids) {
      const snap = await this.deps.adapter.snapshot(id);
      if (designFingerprint(snap.template) === want) {
        job.commit = { ...job.commit!, templateId: id, outcome: 'saved' };
        job.error = null;
        return this.#save(job, 'COMMITTED', `Chikitsa shows the approved design was saved (template ${id}). Continuing to verification.`);
      }
      if (job.target.templateId && snap.revision === job.before?.revision) {
        job.commit = { ...job.commit!, outcome: 'not-saved' };
        job.approval = null;
        return this.#save(job, 'AWAITING_APPROVAL', 'Chikitsa shows the save did not happen. Nothing changed. Approve again to retry.');
      }
    }
    if (!job.target.templateId && ids.length === 0) {
      job.commit = { ...job.commit!, outcome: 'not-saved' };
      job.approval = null;
      return this.#save(job, 'AWAITING_APPROVAL', 'No new template was created. Nothing changed. Approve again to retry.');
    }
    return this.#save(job, 'COMMIT_UNKNOWN', 'Chikitsa shows a different version than approved. Manual review needed: open the template in Chikitsa and compare.');
  }

  // ---------------------------------------------------------------- 8. verify

  async verify(job: Job): Promise<Job> {
    if (job.state !== 'COMMITTED' && job.state !== 'VERIFICATION_FAILED') throw new JobError('STATE', 'Nothing to verify.');
    await this.#save(job, 'VERIFYING', 'Reading back the saved template…');
    try {
      const id = job.commit!.templateId!;
      const snap = await this.deps.adapter.snapshot(id);
      const candidate = await this.candidate(job);
      const checks: (CheckResult & { fixture?: string })[] = [];
      const same = designFingerprint(snap.template) === designFingerprint(candidate);
      checks.push({ id: 'persisted-design', status: same ? 'pass' : 'fail', message: same ? 'Chikitsa stored exactly the approved design' : 'The stored design differs from the approved one' });
      checks.push({ id: 'active', status: snap.record.is_active ? 'pass' : 'fail', message: snap.record.is_active ? 'Template is active' : 'Template is not active' });
      const records = await this.#scopeRecords(job);
      if (job.target.type === 'invoice' || job.target.type === 'receipt') {
        const resolved = resolvePrintTemplate(records, job.target.type, job.target.billType);
        checks.push({ id: 'resolver', status: resolved?.id === id ? 'pass' : 'fail', message: resolved?.id === id ? `${job.target.billType ?? 'Any'} bills print with this template` : `${job.target.billType ?? 'Any'} bills would print with "${resolved?.name ?? 'nothing'}"` });
      }
      const others = records.filter((r) => r.id !== id && r.is_active && scopeKey(r) === scopeKey(snap.record));
      checks.push({ id: 'single-active', status: others.length ? 'fail' : 'pass', message: others.length ? `Also active in the same scope: ${others.map((r) => r.name).join(', ')}` : 'No competing active template in scope' });
      const unrelated = (job.before?.scopeRecords ?? []).filter((b) => scopeKey(b) !== scopeKey(snap.record));
      const disturbed = unrelated.filter((b) => records.find((r) => r.id === b.id)?.is_active !== b.is_active);
      checks.push({ id: 'unrelated-untouched', status: disturbed.length ? 'fail' : 'pass', message: disturbed.length ? `Unrelated templates changed status: ${disturbed.map((r) => r.name).join(', ')}` : 'Unrelated templates untouched' });
      // Print the STORED template (not the candidate) with synthetic data.
      const fx = fixtures(job.target.type);
      for (const f of fx.slice(0, 2)) {
        const pdf = await this.deps.adapter.previewExact(snap.template, f.data);
        await this.deps.store.writeArtifact(job.id, `verify-${f.id}.pdf`, pdf);
        const pages = await inspectPdf(pdf);
        for (const c of await runChecks({ template: snap.template, data: f.data, pages, compact: f.compact })) checks.push({ ...c, fixture: f.id });
      }
      const passed = !checks.some((c) => c.status === 'fail');
      job.verification = { at: new Date().toISOString(), passed, checks, activeAfter: records.filter((r) => r.is_active) };
      if (!passed) return this.#save(job, 'VERIFICATION_FAILED', `Verification failed: ${checks.filter((c) => c.status === 'fail').map((c) => c.id).join(', ')}. You can roll back.`);
      await this.deps.store.writeArtifact(job.id, 'receipt.json', JSON.stringify(this.receipt(job), null, 1));
      return this.#save(job, 'VERIFIED', 'Verified: stored design, active status, print resolution and synthetic prints all match', { templateId: id });
    } catch (e) {
      job.error = { code: e instanceof AdapterError ? e.code : 'FAILED', message: (e as Error).message };
      return this.#save(job, 'VERIFICATION_FAILED', `Could not verify: ${(e as Error).message}`);
    }
  }

  receipt(job: Job) {
    return {
      job: job.id, template: { id: job.commit?.templateId, name: job.target.name, type: job.target.type, billType: job.target.billType },
      site: { origin: job.target.origin, facility: job.target.facilityName }, approval: job.approval, plan: { hash: job.plan?.planHash, source: job.plan?.source, model: job.plan?.model },
      candidate: job.candidate?.hash, preview: job.preview?.hash, before: job.before?.record ? { id: job.before.record.id, revision: job.before.revision } : null,
      verifiedAt: job.verification?.at, catalogVersion,
    };
  }

  // ---------------------------------------------------------------- 9. rollback & cancel

  async rollback(job: Job, confirm: { approved: true }): Promise<Job> {
    if (!confirm.approved) throw new JobError('INPUT', 'Rollback needs your approval.');
    if (!['VERIFIED', 'VERIFICATION_FAILED', 'ROLLBACK_PENDING'].includes(job.state)) throw new JobError('STATE', 'Only a saved template can be rolled back.');
    job.rollback = { approvedAt: new Date().toISOString(), completedAt: null, outcome: null };
    if (job.state !== 'ROLLBACK_PENDING') await this.#save(job, 'ROLLBACK_PENDING', 'Rolling back to the backup…');
    try {
      const id = job.commit!.templateId!;
      const current = await this.deps.adapter.snapshot(id);
      // Never overwrite someone else's later change.
      if (designFingerprint(current.template) !== designFingerprint(await this.candidate(job))) {
        throw new JobError('CONFLICT', 'The template was changed in Chikitsa after this job saved it. Rollback would overwrite that change; restore manually.');
      }
      if (job.target.intent === 'update') {
        const before = JSON.parse(await readFile(job.before!.snapshotFile!, 'utf8')) as { template: Template; record: TemplateRecord };
        // The stored scope (bill type / service) is part of the record: restore it with the design, never infer it.
        const restoreTemplate = { ...before.template, name: before.record.name, type: before.record.type, bill_type: before.record.bill_type, ...(before.record.service_id ? { service_id: before.record.service_id } : {}) } as Template;
        await this.deps.adapter.commit({ targetId: id, candidate: restoreTemplate, expectedRevision: current.revision, idempotencyKey: randomUUID() });
        if (!before.record.is_active) await this.deps.adapter.setActive(id, false);
      } else {
        await this.deps.adapter.setActive(id, false); // the agent-created template is kept, never deleted
      }
      // Restore the previous active set in this scope.
      const key = scopeKey({ type: job.target.type, bill_type: job.target.billType, service_id: job.target.serviceId });
      for (const prev of job.before!.scopeRecords.filter((r) => scopeKey(r) === key && r.id !== id && r.is_active)) {
        await this.deps.adapter.setActive(prev.id, true);
      }
      // Read back.
      const after = await this.#scopeRecords(job);
      const problems: string[] = [];
      for (const prev of job.before!.scopeRecords) {
        const now = after.find((r) => r.id === prev.id);
        if (now && now.is_active !== prev.is_active) problems.push(`${prev.name} is ${now.is_active ? 'active' : 'inactive'}, was ${prev.is_active ? 'active' : 'inactive'}`);
      }
      if (job.target.intent === 'update') {
        const restored = await this.deps.adapter.snapshot(id);
        const before = JSON.parse(await readFile(job.before!.snapshotFile!, 'utf8')) as { template: Template };
        if (designFingerprint(restored.template) !== designFingerprint(before.template)) problems.push('Restored design differs from the backup');
      } else if (after.find((r) => r.id === id)?.is_active) problems.push('The new template is still active');
      if (problems.length) {
        job.rollback.outcome = problems.join('; ');
        return this.#save(job, 'VERIFICATION_FAILED', `Rollback incomplete: ${job.rollback.outcome}. Escalate to a Chikitsa admin.`);
      }
      job.rollback.completedAt = new Date().toISOString();
      job.rollback.outcome = 'restored';
      return this.#save(job, 'ROLLED_BACK', 'Rolled back and verified: previous design and active templates restored');
    } catch (e) {
      job.rollback.outcome = (e as Error).message;
      return this.#save(job, 'ROLLBACK_PENDING', `Rollback stopped: ${(e as Error).message}`);
    }
  }

  async cancel(job: Job): Promise<Job> {
    if (!PRE_COMMIT.includes(job.state)) throw new JobError('STATE', 'This job has already saved to Chikitsa. Use rollback instead of cancel.');
    job.approval = null;
    return this.#save(job, 'CANCELLED', 'Cancelled. Nothing was saved to Chikitsa.');
  }

  /** Export a recipe (plan + inputs' hashes, no credentials, no images) to replay for another target. */
  recipe(job: Job) {
    if (!job.plan) throw new JobError('STATE', 'No plan to export.');
    return { kind: 'chikitsa-template-agent-recipe', version: 1, catalogVersion, type: job.target.type, plan: job.plan.plan, identity: job.identity, confirmed: job.confirmed, exportedAt: new Date().toISOString() };
  }

  /** Writes a fresh copy of the reference image (for the UI) — never the original bytes. */
  async sanitizedReference(job: Job): Promise<Buffer | null> {
    return job.reference?.sanitized ? readFile(job.reference.sanitized.file) : null;
  }

  async saveRecipe(job: Job, file: string) { await writeFile(file, JSON.stringify(this.recipe(job), null, 1)); }
}
