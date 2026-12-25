/**
 * The agent behind the desktop window. Electron-free so it can be tested; main.ts wires it to IPC.
 *
 * Chikitsa is either the built-in simulation (no website) or a Chikitsa website the operator signs in to in a
 * dedicated window (password + MFA), reached through the template-agent bridge. The local mock website
 * (apps/mock-chikitsa) is started on demand for testing that path without a hospital login.
 * ChatGPT is either the offline demo provider or the operator's own ChatGPT sign-in through Codex.
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakeChikitsaAdapter } from '../../../packages/adapters/src/fake/fake-chikitsa.ts';
import { BrowserChikitsaAdapter, validateSite, type SiteConfig } from '../../../packages/adapters/src/browser/browser-chikitsa.ts';
import type { ChikitsaAdapter } from '../../../packages/contracts/src/adapter.ts';
import { MOCK_FACILITIES, MOCK_PORT, mockOrigin, startMockChikitsa } from '../../mock-chikitsa/server.ts';
import { makeLogo } from '../../mock-chikitsa/logo.ts';
import { inspectPdf } from '../../../packages/assets/src/pdf.ts';
import { detectHeaderMm, detectPaper, suggestCovers } from '../../../packages/assets/src/suggest.ts';
import type { Box } from '../../../packages/assets/src/redact.ts';
import type { Job } from '../../../packages/contracts/src/job.ts';
import type { ChatGPTProvider, SessionStatus } from '../../../packages/contracts/src/provider.ts';
import { isTemplateType } from '../../../packages/native/src/index.ts';
import { JobRunner } from '../../../packages/orchestrator/src/job-runner.ts';
import { JobStore } from '../../../packages/orchestrator/src/store.ts';
import { LocalRenderer } from '../../../packages/preview/src/local-render.ts';
import { CodexCliProvider } from '../../../packages/providers/src/codex/codex-cli-provider.ts';
import { FakeChatGPTProvider } from '../../../packages/providers/src/fake/fake-provider.ts';
import { BILL_TYPES, templateTypes } from '../../../packages/template-catalog/src/capabilities.ts';
import { OPD_BILL_PLAN } from '../../../fixtures/plans/opd-bill-plan.ts';
import type { AppStatus, ApprovalView, AssetRole, ChikitsaMode, Facility, JobSummary, Mode, NewJobInput, SiteInput, SiteStatus, TypeOption } from '../shared/api.ts';

const TYPE_LABELS: Record<string, string> = {
  invoice: 'Invoice / Bill', receipt: 'Payment receipt', prescription: 'Prescription', discharge_summary: 'Discharge summary',
  admission_form: 'Admission form', case_paper: 'Case paper', vitals_chart: 'Vitals chart', clinical_notes: 'Clinical notes',
  diet_chart: 'Diet chart', mar_chart: 'MAR chart', consent_form: 'Consent form', investigation_report: 'Investigation report',
  investigation_report_generic: 'Investigation report (generic)', wrist_band: 'Wrist band', care_record_sticker: 'Care record sticker',
  print_label: 'Print label', attendant_pass: 'Attendant pass', ot_case_sheet: 'OT case sheet', ot_anaesthesia_record: 'OT anaesthesia record',
  purchase_order: 'Purchase order', goods_receipt_note: 'Goods receipt note', sale_return: 'Sale return', purchase_return: 'Purchase return',
};

const ORIGIN = 'https://chikitsa.simulated.local';
const FACILITIES: Facility[] = [
  { id: 'sim-sunrise', name: 'Sunrise Multispeciality Hospital — TEST (simulated)' },
  { id: 'sim-citycare', name: 'City Care Clinic — TEST (simulated)' },
];

// Test hook: CHIKITSA_MOCK_AS_PRODUCTION=1 makes the mock sites behave as live hospitals (to test the live-site guards).
const MOCK_ENV = process.env.CHIKITSA_MOCK_AS_PRODUCTION === '1' ? 'production' as const : 'local-test' as const;
const MOCK_SITES: SiteConfig[] = MOCK_FACILITIES.map((f) => ({ id: `mock-${f.sub}`, label: `${f.name.replace(' (MOCK)', '')} · mock site`, origin: mockOrigin(f.sub), environment: MOCK_ENV }));
const isMock = (origin: string) => MOCK_SITES.some((m) => m.origin === origin);

interface Settings { mode: Mode; modelPreference: string | null; chikitsa: ChikitsaMode; sites: SiteConfig[]; remembered: Record<string, string[]>; codexPath?: string | null }

export class AgentService {
  readonly store: JobStore;
  readonly #root: string;
  readonly #emit: (e: { jobId: string; state: string; message: string }) => void;
  readonly #renderer = new LocalRenderer();
  readonly #adapters = new Map<string, FakeChikitsaAdapter>();
  #settings: Settings = { mode: 'offline', modelPreference: null, chikitsa: 'simulated', sites: [], remembered: {} };
  readonly #browsers = new Map<string, BrowserChikitsaAdapter>();
  #mock: Promise<{ close: () => Promise<void> }> | null = null;
  #codex: CodexCliProvider | null = null;
  #chatgpt: AppStatus['chatgpt'] = null;
  #models: AppStatus['models'] = null;
  readonly version: string;

  constructor(root: string, version: string, emit: (e: { jobId: string; state: string; message: string }) => void) {
    this.#root = root;
    this.version = version;
    this.store = new JobStore(root);
    this.#emit = emit;
  }

  async init() {
    await mkdir(path.join(this.#root, 'simulated-chikitsa'), { recursive: true });
    let firstRun = false;
    try { this.#settings = { ...this.#settings, ...JSON.parse(await readFile(path.join(this.#root, 'settings.json'), 'utf8')) }; } catch { firstRun = true; }
    // First start: when Codex on this PC is already signed in with ChatGPT, use it straight away (no second sign-in).
    if (firstRun) {
      const s = await Promise.race([this.#codexProvider().sessionStatus().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 15_000))]);
      if (s?.state === 'ready') { this.#settings.mode = 'chatgpt'; this.#chatgpt = s; await this.#saveSettings(); }
    }
    // Local mock sites are always offered; operator-added sites are kept.
    this.#settings.sites = [...MOCK_SITES, ...this.#settings.sites.filter((s) => !isMock(s.origin))];
    for (const f of FACILITIES) await this.#adapter(f.id);
  }

  async #saveSettings() {
    const { sites, ...rest } = this.#settings;
    await writeFile(path.join(this.#root, 'settings.json'), JSON.stringify({ ...rest, sites: sites.filter((s) => !isMock(s.origin)) }, null, 1));
  }

  // ------------------------------------------------------------ simulated Chikitsa

  async #adapter(facilityId: string): Promise<FakeChikitsaAdapter> {
    const existing = this.#adapters.get(facilityId);
    if (existing) return existing;
    const facility = FACILITIES.find((f) => f.id === facilityId);
    if (!facility) throw new Error('Unknown facility.');
    const sunrise = facility.id === 'sim-sunrise';
    const adapter = new FakeChikitsaAdapter({
      session: { origin: ORIGIN, facility: { id: facility.id, name: facility.name }, user: { displayName: 'Local tester' } },
      render: async (t, d) => (await this.#renderer.render(t, d)).pdf,
      profile: {
        name: sunrise ? 'Sunrise Multispeciality Hospital' : 'City Care Clinic',
        addressLines: sunrise ? ['12 Sample Road, Shivaji Nagar', 'Pune, Maharashtra 411005'] : ['4 Test Lane, Andheri East', 'Mumbai, Maharashtra 400069'],
        contactLine: sunrise ? 'Ph: 020-0000-0000 · care@sunrise.example' : 'Ph: 022-0000-0000 · hello@citycare.example',
        logo: await makeLogo(sunrise ? 'SMH' : 'CCC', sunrise ? '#1747d6' : '#0f7a43'),
        accreditations: [{ name: 'NABH (test)', logo: await makeLogo('NABH', '#a15c00', 'shield'), validTill: '2031-03-31' }],
      },
    });
    const file = this.#stateFile(facilityId);
    try { adapter.load(await readFile(file, 'utf8')); } catch {
      adapter.seed({ name: 'OPD Bill', type: 'invoice', bill_type: 'GENERAL' });
      adapter.seed({ name: 'Pharmacy Bill', type: 'invoice', bill_type: 'PHARMACY' });
      adapter.seed({ name: 'Lab Bill', type: 'invoice', bill_type: 'LAB', is_active: false });
      adapter.seed({ name: 'Default Invoice', type: 'invoice', bill_type: null });
      adapter.seed({ name: 'Payment Receipt', type: 'receipt', bill_type: null });
      await writeFile(file, adapter.dump());
    }
    this.#adapters.set(facilityId, adapter);
    return adapter;
  }

  #stateFile(facilityId: string) { return path.join(this.#root, 'simulated-chikitsa', `${facilityId}.json`); }
  async #persist(facilityId: string) { const a = this.#adapters.get(facilityId); if (a && FACILITIES.some((f) => f.id === facilityId)) await writeFile(this.#stateFile(facilityId), a.dump()); }

  // ------------------------------------------------------------ Chikitsa website (dedicated window + bridge)

  #site(id: string): SiteConfig {
    const site = this.#settings.sites.find((s) => s.id === id);
    if (!site) throw new Error('Choose a Chikitsa site.');
    return site;
  }

  #browser(site: SiteConfig): BrowserChikitsaAdapter {
    let b = this.#browsers.get(site.id);
    if (!b) {
      const profile = path.join(this.#root, 'profiles', createHash('sha256').update(site.origin).digest('hex').slice(0, 16));
      b = new BrowserChikitsaAdapter(site, { profileDir: profile });
      this.#browsers.set(site.id, b);
    }
    return b;
  }

  async #ensureMock(site: SiteConfig) {
    if (!isMock(site.origin)) return;
    this.#mock ??= startMockChikitsa({ port: MOCK_PORT, dataDir: this.#root, render: async (t, d) => (await this.#renderer.render(t, d)).pdf })
      .catch((e) => { this.#mock = null; throw new Error(`The local mock site could not start on port ${MOCK_PORT}: ${(e as Error).message}`); });
    await this.#mock;
  }

  async siteStatus(id: string): Promise<SiteStatus> {
    const b = this.#browsers.get(id);
    if (!b) return { state: 'closed', message: 'Not connected' };
    const st = await b.status();
    return { state: st.state, message: st.message, ...(st.session ? { user: st.session.user.displayName, facility: st.session.facility, environment: st.session.environment } : {}) };
  }

  /** Opens the dedicated Chikitsa window; the operator signs in there (password + MFA). */
  async connectSite(id: string): Promise<SiteStatus> {
    const site = this.#site(id);
    await this.#ensureMock(site);
    await this.#browser(site).open();
    return this.siteStatus(id);
  }

  async signOutSite(id: string): Promise<SiteStatus> {
    const site = this.#site(id);
    await this.#browser(site).signOut();
    this.#browsers.delete(site.id);
    return { state: 'closed', message: 'Signed out on this PC' };
  }

  async setChikitsaMode(mode: ChikitsaMode) { this.#settings.chikitsa = mode; await this.#saveSettings(); return this.status(); }

  async addSite(input: SiteInput) {
    if (input.environment === 'production' && input.confirmLive !== true) throw new Error('Confirm that this is a live hospital site before adding it.');
    const origin = validateSite({ origin: input.origin.trim().replace(/\/+$/, ''), environment: input.environment });
    if (this.#settings.sites.some((s) => s.origin === origin)) throw new Error('That site is already in the list.');
    const label = input.label.trim() || new URL(origin).hostname;
    this.#settings.sites.push({ id: `site-${createHash('sha256').update(origin).digest('hex').slice(0, 10)}`, label: label.slice(0, 80), origin, environment: input.environment });
    await this.#saveSettings();
    return this.status();
  }

  async removeSite(id: string) {
    const site = this.#site(id);
    if (isMock(site.origin)) throw new Error('The local mock sites cannot be removed.');
    await this.#browsers.get(id)?.close();
    this.#browsers.delete(id);
    this.#settings.sites = this.#settings.sites.filter((s) => s.id !== id);
    await this.#saveSettings();
    return this.status();
  }

  // ------------------------------------------------------------ ChatGPT

  #provider(): ChatGPTProvider {
    if (this.#settings.mode === 'offline') return new FakeChatGPTProvider([OPD_BILL_PLAN]);
    return this.#codexProvider();
  }

  #codexProvider(): CodexCliProvider {
    const chosen = this.#settings.codexPath;
    return (this.#codex ??= new CodexCliProvider({ workRoot: path.join(this.#root, 'codex-work'), ...(chosen ? { env: { ...process.env, CHIKITSA_CODEX_PATH: chosen } } : {}) }));
  }

  /**
   * Before "Sign in" opens the browser: if Codex on this PC is already signed in with ChatGPT, that sign-in is
   * used (and ChatGPT mode switched on) and no browser login happens.
   */
  async existingChatGPTSignIn(): Promise<SessionStatus> {
    const s = await this.#codexProvider().sessionStatus();
    this.#chatgpt = s;
    if (s.state !== 'ready') return s;
    if (this.#settings.mode !== 'chatgpt') { this.#settings.mode = 'chatgpt'; await this.#saveSettings(); }
    await this.status(true);
    return s;
  }

  /** The codex.exe the Sign in button should start (the signed-in or best installed copy). */
  codexExecutable(): string | null { return this.#codexProvider().executable; }

  /** For a Codex the app cannot find by itself: the operator points at its codex.exe. It must answer as the official Codex CLI. */
  async setCodexPath(file: string | null) {
    if (file !== null) {
      const version = await new Promise<string>((resolve) => execFile(file, ['--version'], { timeout: 45_000, windowsHide: true }, (_e, out) => resolve(String(out ?? '').trim())));
      if (!/^codex-cli\s/.test(version)) throw new Error('That file is not the official Codex CLI (codex.exe).');
    }
    this.#settings.codexPath = file;
    this.#codex = null;
    await this.#saveSettings();
    return this.status(true);
  }

  async status(refresh = false): Promise<AppStatus> {
    if (this.#settings.mode === 'chatgpt' && (refresh || !this.#chatgpt)) {
      const p = this.#provider();
      this.#chatgpt = await p.sessionStatus();
      if (this.#chatgpt.state === 'cli-missing') this.#chatgpt = { ...this.#chatgpt, detail: 'Install Node.js LTS (nodejs.org), then in PowerShell run: npm install -g @openai/codex — then press "Check again".' };
      this.#models = null;
      if (this.#chatgpt.state === 'ready') {
        try { this.#models = await p.listModels(); } catch (e) {
          // Signed in, but planning would fail the same way, so the operator sees it here rather than mid-job.
          this.#chatgpt = { state: 'unknown', executable: this.#chatgpt.executable, detail: `Signed in, but the ChatGPT model list could not be read (${(e as Error).message}). Check the internet connection, then press "Check again".` } as AppStatus['chatgpt'];
        }
      }
    }
    return {
      mode: this.#settings.mode,
      chatgpt: this.#settings.mode === 'chatgpt' ? this.#chatgpt : null,
      models: this.#settings.mode === 'chatgpt' ? this.#models : null,
      modelPreference: this.#settings.modelPreference,
      chikitsa: {
        mode: this.#settings.chikitsa,
        sites: this.#settings.sites.map((s) => ({ id: s.id, label: s.label, origin: s.origin, environment: s.environment, mock: isMock(s.origin) })),
      },
      dataRoot: this.#root, version: this.version,
    };
  }

  async setMode(mode: Mode) { this.#settings.mode = mode; this.#chatgpt = null; this.#models = null; await this.#saveSettings(); return this.status(mode === 'chatgpt'); }
  async setModel(slug: string | null) { this.#settings.modelPreference = slug; await this.#saveSettings(); return this.status(); }

  // ------------------------------------------------------------ catalog

  facilities(): Facility[] {
    return this.#settings.chikitsa === 'simulated' ? FACILITIES : this.#settings.sites.map((s) => ({ id: s.id, name: s.label }));
  }

  /** Every document type this Chikitsa version has; the agent can work on the supported ones. */
  types(): { types: TypeOption[]; billTypes: string[] } {
    const order = { supported: 0, preview: 1, unsupported: 2 } as const;
    const label = (t: string) => TYPE_LABELS[t] ?? t.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
    return {
      types: templateTypes().map((t) => ({ type: t.type, label: label(t.type), support: t.support }))
        .sort((a, b) => order[a.support] - order[b.support] || a.label.localeCompare(b.label)),
      billTypes: [...BILL_TYPES],
    };
  }

  async templates(facilityId: string, type: string) {
    const adapter: ChikitsaAdapter = this.#settings.chikitsa === 'simulated' ? await this.#adapter(facilityId) : this.#browser(this.#site(facilityId));
    return (await adapter.listTemplates(type as 'invoice')).sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name));
  }

  // ------------------------------------------------------------ jobs

  /** The adapter a job belongs to: fixed by the job's origin, never by the current settings. */
  async #adapterFor(target: { origin: string; facilityId: string }): Promise<ChikitsaAdapter> {
    if (target.origin === ORIGIN) return this.#adapter(target.facilityId);
    const site = this.#settings.sites.find((s) => s.origin === target.origin);
    if (!site) throw new Error(`The Chikitsa site ${target.origin} is no longer in the list. Add it again in Settings.`);
    await this.#ensureMock(site);
    return this.#browser(site);
  }

  async #runner(job: Job | { target: { origin: string; facilityId: string } }) {
    const adapter = await this.#adapterFor(job.target);
    // Live (production) sites are allowed; the window asks for an extra live-hospital confirmation before every save.
    return new JobRunner({ store: this.store, provider: this.#provider(), adapter, allowProduction: true, operator: 'local tester', onEvent: (j, m) => this.#emit({ jobId: j.id, state: j.state, message: m }) });
  }

  async jobs(): Promise<JobSummary[]> {
    const list = await this.store.list();
    return list.map((j) => ({ id: j.id, name: j.target.name, type: j.target.type, facilityName: j.target.facilityName, state: j.state, updatedAt: j.updatedAt }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 50);
  }

  job(id: string) { return this.store.load(id); }

  async createJob(input: NewJobInput): Promise<Job> {
    if (!isTemplateType(input.type)) throw new Error('Choose a document type.');
    let where: { origin: string; facility: Facility; live: boolean };
    if (this.#settings.chikitsa === 'simulated') {
      const facility = FACILITIES.find((f) => f.id === input.facilityId);
      if (!facility) throw new Error('Choose a facility.');
      where = { origin: ORIGIN, facility, live: false };
    } else {
      // The facility is the one the operator signed in to, read from the signed-in page.
      const site = this.#site(input.facilityId);
      await this.#ensureMock(site);
      const s = await this.#browser(site).session();
      where = { origin: site.origin, facility: s.facility, live: s.environment !== 'local-test' };
    }
    const runner = await this.#runner({ target: { origin: where.origin, facilityId: where.facility.id } });
    let job = await runner.create({
      live: where.live, instruction: input.instruction,
      target: {
        origin: where.origin, facilityId: where.facility.id, facilityName: where.facility.name, type: input.type as Job['target']['type'],
        billType: (input.billType || null) as Job['target']['billType'], serviceId: null, intent: input.intent,
        templateId: input.intent === 'update' ? input.templateId : null, baseTemplateId: null, name: input.name,
      },
    });
    job = await runner.connect(job);
    if (job.state === 'AUTH_READY') job = await runner.confirmTarget(job);
    return job;
  }

  /** Re-runs connect/backup for a job that paused at the start (e.g. after signing in to ChatGPT). */
  async #ready(job: Job, runner: JobRunner): Promise<Job> {
    if (['NEW', 'PAUSED_AUTH'].includes(job.state)) job = await runner.connect(job);
    if (job.state === 'AUTH_READY' || (job.state === 'FAILED_SAFE' && !job.before)) job = await runner.confirmTarget(job);
    return job;
  }

  async addAsset(id: string, role: AssetRole, file: string) {
    const job = await this.store.load(id);
    return (await this.#runner(job)).addAsset(job, role, file);
  }

  async removeAsset(id: string, role: AssetRole) {
    const job = await this.store.load(id);
    return (await this.#runner(job)).removeAsset(job, role);
  }

  // ------------------------------------------------------------ less typing for the operator

  /** Facility details from Chikitsa, to pre-fill the letterhead (always editable). */
  async facilityProfile(id: string) {
    const job = await this.store.load(id);
    const p = await (await this.#runner(job)).facilityProfile(job);
    return {
      name: p.name, lines: [...p.addressLines, ...(p.contactLine ? [p.contactLine] : [])].slice(0, 4), logo: !!p.logo,
      accreditations: p.accreditations.map((a, index) => ({ index, name: a.name, validTill: a.validTill, logo: !!a.logo })).filter((a) => a.logo),
    };
  }

  /** Uses the facility logo (or an accreditation logo) stored in Chikitsa as a letterhead logo. */
  async useChikitsaLogo(id: string, source: 'facility' | number, role: 'logo-left' | 'logo-right') {
    const job = await this.store.load(id);
    const runner = await this.#runner(job);
    const p = await runner.facilityProfile(job);
    const item = source === 'facility' ? { name: 'Facility logo', logo: p.logo } : p.accreditations[source];
    const m = item?.logo ? /^data:image\/(png|jpeg|webp|svg\+xml);base64,(.+)$/.exec(item.logo) : null;
    if (!m) throw new Error('Chikitsa has no such logo for this facility.');
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1] === 'svg+xml' ? 'svg' : m[1];
    const dir = path.join(tmpdir(), `cta-${randomUUID()}`);
    await mkdir(dir);
    const file = path.join(dir, `${item!.name.replace(/[^\w ()-]/g, '').trim() || 'Logo'} (from Chikitsa).${ext}`);
    try {
      await writeFile(file, Buffer.from(m[2]!, 'base64'));
      return await runner.addAsset(job, role, file);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  /** Paper size and suggested covers read from the sample (text PDFs). */
  async sampleInfo(id: string, page: number) {
    const job = await this.store.load(id);
    const ref = job.assets.find((a) => a.id === job.reference?.assetId);
    if (!ref || ref.kind !== 'pdf') return { paper: null, covers: [], headerMm: null };
    const pages = await inspectPdf(await readFile(ref.file));
    const first = pages[0], current = pages[page];
    return { paper: first ? detectPaper(first.widthMm, first.heightMm) : null, covers: current ? suggestCovers(current) : [], headerMm: first ? detectHeaderMm(first) : null };
  }

  /**
   * Everything the header needs, from the facility's own Chikitsa record, so the operator types nothing:
   * name and address, the facility logo (left) and a still-valid accreditation logo such as NABH (right).
   * Header height is measured from the sample. Without Chikitsa details, Chikitsa's own header is used.
   */
  async autoDetails(id: string, paper: { preset: string; orientation: string }) {
    let job = await this.store.load(id);
    let p: Awaited<ReturnType<JobRunner['facilityProfile']>> | null = null;
    try { p = await (await this.#runner(job)).facilityProfile(job); } catch { p = null; }
    if (!p?.name) {
      return this.setDetails(id, { instruction: '', identity: null, letterhead: null, paper, headerFromSample: false });
    }
    if (p.logo && !job.assets.some((a) => a.role === 'logo-left')) job = await this.useChikitsaLogo(id, 'facility', 'logo-left');
    const valid = p.accreditations.findIndex((a) => a.logo && !(a.validTill && Date.parse(a.validTill) < Date.now()));
    if (valid >= 0 && !job.assets.some((a) => a.role === 'logo-right')) job = await this.useChikitsaLogo(id, valid, 'logo-right');
    const info = await this.sampleInfo(id, 0).catch(() => null);
    return this.setDetails(id, {
      instruction: '', paper, headerFromSample: false,
      identity: { name: p.name, lines: [...p.addressLines, ...(p.contactLine ? [p.contactLine] : [])].slice(0, 4) },
      // The logos are the facility's own, stored in Chikitsa; the operator still sees them in the preview before saving.
      letterhead: { heightMm: info?.headerMm ?? 26, logoUseConfirmed: true },
    });
  }

  /** Money/clinical fields this operator already confirmed for this facility (pre-ticked, still shown). */
  async rememberedConfirmations(id: string) {
    const job = await this.store.load(id);
    return this.#settings.remembered[`${job.target.origin}|${job.target.facilityId}`] ?? [];
  }

  async referencePage(id: string, page: number) {
    const job = await this.store.load(id);
    return dataUrl(await (await this.#runner(job)).referencePage(job, page));
  }

  async redact(id: string, page: number, boxes: Box[] | null) {
    const job = await this.store.load(id);
    const runner = await this.#runner(job);
    return boxes === null ? runner.reopenReference(job) : (await runner.redactReference(job, page, boxes)).job;
  }

  async approveReference(id: string, basis: 'boxes' | 'blank-sample') {
    const job = await this.store.load(id);
    if (!job.reference?.sanitized) throw new Error('Prepare the reference first.');
    return (await this.#runner(job)).approveReference(job, job.reference.sanitized.sha256, basis);
  }

  async setDetails(id: string, d: { identity: { name: string; lines: string[] } | null; letterhead: { heightMm: number; logoUseConfirmed: boolean } | null; paper: { preset: string; orientation: string } | null; instruction: string; headerFromSample: boolean }) {
    let job = await this.store.load(id);
    const runner = await this.#runner(job);
    job = await runner.setInstruction(job, d.instruction);
    job = await runner.setIdentity(job, d.identity ?? { name: '', lines: [] }, d.letterhead);
    job = await runner.setPaper(job, d.paper ?? undefined);
    job = await runner.setHeaderFromSample(job, d.headerFromSample);
    return job;
  }

  async plan(id: string) {
    let job = await this.store.load(id);
    const runner = await this.#runner(job);
    job = await this.#ready(job, runner);
    if (!['TARGET_CONFIRMED', 'ASSETS_READY', 'PLANNED', 'PLAN_VALIDATED', 'NEEDS_INPUT', 'STAGED', 'PREVIEW_VALIDATED', 'PAUSED_QUOTA', 'FAILED_SAFE'].includes(job.state)) {
      throw new Error(`This job cannot be planned while it is ${job.state}.`);
    }
    if (job.state === 'TARGET_CONFIRMED' || job.state === 'PAUSED_QUOTA' || job.state === 'FAILED_SAFE') job = await runner.assetsReady(job);
    else if (job.reference && !job.reference.approval) throw new Error('Approve the redacted reference before planning.');
    return runner.plan(job, this.#settings.modelPreference ? { preferredModel: this.#settings.modelPreference } : {});
  }

  async confirm(id: string, paths: string[]) {
    const job = await this.store.load(id);
    // Open questions: the operator reviewed the plan on screen and keeps it as shown.
    const out = await (await this.#runner(job)).confirm(job, { confirmPaths: paths, ...(job.pendingQuestions.length && job.plan ? { plan: job.plan.plan } : {}) });
    const key = `${job.target.origin}|${job.target.facilityId}`;
    const fields = out.confirmationsNeeded.filter((c) => out.confirmationsGiven.includes(c.path)).map((c) => c.field);
    this.#settings.remembered[key] = [...new Set([...(this.#settings.remembered[key] ?? []), ...fields])];
    await this.#saveSettings();
    return out;
  }

  async buildPreview(id: string) {
    let job = await this.store.load(id);
    const runner = await this.#runner(job);
    job = await runner.build(job);
    if (job.state === 'STAGED') job = await runner.preview(job);
    // Accuracy self-check (ChatGPT mode, with a sample): up to 2 rounds of "compare the print with the sample
    // and correct the plan". A round that makes the checks worse is undone.
    if (this.#settings.mode === 'chatgpt' && job.reference?.approval && job.preview && !job.selfChecked) {
      const fails = (j: Job) => (j.preview?.checks ?? []).filter((c) => (c as { status?: string }).status === 'fail').length;
      const pref = this.#settings.modelPreference ? { preferredModel: this.#settings.modelPreference } : {};
      for (let round = 1; round <= 2; round++) {
        const before = { plan: job.plan!.plan, model: job.plan!.model, fails: fails(job) };
        const r = await runner.selfCheck(job, pref);
        job = r.job;
        if (!r.changed || job.state !== 'PLAN_VALIDATED') break;
        job = await runner.build(job);
        if (job.state === 'STAGED') job = await runner.preview(job);
        if (!job.preview) break;
        if (fails(job) > before.fails) {
          job = await runner.restorePlan(job, before.plan, before.model);
          if (job.state === 'PLAN_VALIDATED') { job = await runner.build(job); if (job.state === 'STAGED') job = await runner.preview(job); }
          break;
        }
      }
      job = await this.store.load(job.id);
      job.selfChecked = true;
      await this.store.save(job);
    }
    return job;
  }

  /** Files the window may show: only this job's own preview/verification outputs, by key. */
  async #artifact(id: string, key: string): Promise<string> {
    const job = await this.store.load(id);
    const dir = this.store.artifactsDir(id);
    const known: Record<string, string | undefined> = {
      ...(job.preview?.files ?? {}),
      reference: job.reference?.sanitized?.file,
      letterhead: job.letterhead?.file || undefined,
      receipt: path.join(dir, 'receipt.json'),
    };
    const file = known[key];
    if (!file || path.relative(dir, file).startsWith('..')) throw new Error('That file is not available.');
    return file;
  }

  async artifactImage(id: string, key: string) { return dataUrl(await readFile(await this.#artifact(id, key))); }
  artifactPath(id: string, key: string) { return this.#artifact(id, key); }
  jobFolder(id: string) { return path.dirname(this.store.artifactsDir(id)); }

  async acceptExceptions(id: string, items: { fixture: string; id: string; reason: string }[]) {
    const job = await this.store.load(id);
    return (await this.#runner(job)).acceptExceptions(job, items);
  }

  async approval(id: string): Promise<ApprovalView> {
    let job = await this.store.load(id);
    const runner = await this.#runner(job);
    if (job.state === 'PREVIEW_VALIDATED') job = await runner.requestApproval(job);
    if (job.state !== 'AWAITING_APPROVAL') throw new Error('The exact print has not passed its checks yet.');
    const s = await runner.approvalSummary(job);
    const environment = (await (await this.#adapterFor(job.target)).session()).environment;
    return {
      environment,
      hash: s.hash, targetName: job.target.name, type: job.target.type, billType: job.target.billType, facilityName: job.target.facilityName,
      before: s.before, willDeactivate: s.willDeactivate.map((r) => ({ id: r.id, name: r.name })),
      operations: s.operations as { op: string }[], unsupported: s.unsupported, warnings: s.warnings,
    };
  }

  async approveAndSave(id: string, hash: string, liveConfirmed = false) {
    let job = await this.store.load(id);
    const runner = await this.#runner(job);
    // The environment is read from the signed-in site at save time (the stricter of configured and reported).
    const environment = (await (await this.#adapterFor(job.target)).session()).environment;
    if (environment === 'production' && !liveConfirmed) throw new Error('This is a live hospital. Tick the live-hospital confirmation before saving.');
    try {
      job = await runner.approve(job, hash);
      job = await runner.commit(job);
      if (job.state === 'COMMIT_UNKNOWN') job = await runner.resolveUnknownCommit(job);
      if (job.state === 'COMMITTED') job = await runner.verify(job);
      return job;
    } finally { await this.#persist(job.target.facilityId); }
  }

  async rollback(id: string) {
    const job = await this.store.load(id);
    try { return await (await this.#runner(job)).rollback(job, { approved: true }); } finally { await this.#persist(job.target.facilityId); }
  }

  async cancel(id: string) {
    const job = await this.store.load(id);
    return (await this.#runner(job)).cancel(job);
  }

  async close() {
    for (const b of this.#browsers.values()) await b.close();
    await (await this.#mock?.catch(() => null))?.close();
    await this.#renderer.close();
  }
}

const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;
