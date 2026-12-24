/**
 * Chikitsa through the operator's own signed-in browser window (specification §6.2), via the template-agent
 * bridge (packages/contracts/src/bridge.ts) that the Chikitsa page exposes.
 *
 * - A dedicated Chromium profile per site, on this PC only. The operator signs in (password + MFA) in that
 *   window; this code never sees credentials and never exports cookies.
 * - Main-frame navigation is limited to the site origin and its approved sign-in origins.
 * - Every operation runs inside the signed-in page through the bridge, so Chikitsa's own session, CSRF and
 *   request encryption apply. Nothing is replayed from outside the page.
 */
import { mkdir, rm } from 'node:fs/promises';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { browserChoice } from './browser-channel.ts';
import {
  AdapterError, type AdapterErrorCode, type ChikitsaAdapter, type ChikitsaSession, type CommitRequest, type Environment,
  type TemplateRecord, type TemplateSnapshot,
} from '../../../contracts/src/adapter.ts';
import { BRIDGE_GLOBAL, BRIDGE_VERSION, type BridgeRecord, type BridgeSession, type FacilityProfile } from '../../../contracts/src/bridge.ts';
import { hashOf } from '../../../contracts/src/hash.ts';
import { migrate, type Template, type TemplateType } from '../../../native/src/index.ts';

export interface SiteConfig {
  id: string;
  label: string;
  /** e.g. https://sunrise.chikitsa.example (http only for localhost). */
  origin: string;
  environment: Environment;
  /** Sign-in origins the window may navigate to (SSO/MFA providers). */
  authOrigins?: string[];
}

export type WindowState = 'closed' | 'signed-out' | 'no-bridge' | 'ready';
export interface WindowStatus { state: WindowState; session?: ChikitsaSession; message: string }

export function validateSite(site: Pick<SiteConfig, 'origin' | 'environment'>): string {
  let u: URL;
  try { u = new URL(site.origin); } catch { throw new AdapterError('SCOPE', 'Enter the full site address, e.g. https://hospital.chikitsa.in'); }
  const local = u.hostname === 'localhost' || u.hostname.endsWith('.localhost') || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new AdapterError('SCOPE', 'Chikitsa sites must use https://');
  if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) throw new AdapterError('SCOPE', 'Enter only the site address, without a path.');
  return u.origin;
}

const BRIDGE_TO_ADAPTER: Record<string, AdapterErrorCode> = {
  AUTH: 'AUTH', PERMISSION: 'PERMISSION', NOT_FOUND: 'NOT_FOUND', CONFLICT: 'CONFLICT', DUPLICATE_NAME: 'DUPLICATE_NAME',
  RENDER: 'RENDER', INVALID: 'UNSUPPORTED', BRIDGE_MISSING: 'BRIDGE_MISSING',
};
/** Errors that prove the bridge refused before saving. Anything else during a save is an unknown outcome. */
const DEFINITE = new Set(['AUTH', 'PERMISSION', 'NOT_FOUND', 'CONFLICT', 'DUPLICATE_NAME', 'INVALID', 'BRIDGE_MISSING']);

export class BrowserChikitsaAdapter implements ChikitsaAdapter {
  readonly kind = 'browser' as const;
  readonly site: SiteConfig;
  readonly #profileDir: string;
  #ctx: BrowserContext | null = null;
  #opening: Promise<void> | null = null;

  constructor(site: SiteConfig, options: { profileDir: string }) {
    this.site = { ...site, origin: validateSite(site) };
    this.#profileDir = options.profileDir;
  }

  get isOpen() { return this.#ctx !== null; }

  #allowed(url: string): boolean {
    if (url.startsWith('about:') || url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('chrome-error:')) return true;
    try {
      const o = new URL(url).origin;
      return o === this.site.origin || (this.site.authOrigins ?? []).includes(o);
    } catch { return false; }
  }

  /** Opens (or focuses) the dedicated Chikitsa window on the site. The operator signs in there. */
  async open(): Promise<void> {
    if (this.#ctx) { await (await this.#page(true)).bringToFront(); return; }
    this.#opening ??= (async () => {
      await mkdir(this.#profileDir, { recursive: true });
      const ctx = await chromium.launchPersistentContext(this.#profileDir, {
        ...browserChoice(), headless: false, viewport: null, acceptDownloads: false, args: ['--no-first-run', '--no-default-browser-check'],
      });
      ctx.on('close', () => { this.#ctx = null; });
      // Main-frame navigation only to the site and its approved sign-in origins.
      await ctx.route('**/*', (route) => {
        const req = route.request();
        if (req.isNavigationRequest() && req.frame() === req.frame().page().mainFrame() && !this.#allowed(req.url())) return route.abort('blockedbyclient');
        return route.continue();
      });
      ctx.on('page', (p) => { p.on('popup', (popup) => { if (!this.#allowed(popup.url())) popup.close().catch(() => {}); }); });
      this.#ctx = ctx;
      const page = ctx.pages()[0] ?? await ctx.newPage();
      if (!page.url().startsWith(this.site.origin)) await page.goto(`${this.site.origin}/`, { waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.bringToFront();
    })().finally(() => { this.#opening = null; });
    await this.#opening;
  }

  async #page(any = false): Promise<Page> {
    const ctx = this.#ctx;
    if (!ctx) throw new AdapterError('AUTH', `The Chikitsa window for ${this.site.label} is closed. Press Connect and sign in.`);
    const pages = ctx.pages().filter((p) => !p.isClosed());
    const onSite = pages.filter((p) => p.url().startsWith(this.site.origin));
    const page = onSite[0] ?? (any ? pages[0] : undefined);
    if (!page) throw new AdapterError('AUTH', `Open ${this.site.label} in the Chikitsa window and sign in.`);
    return page;
  }

  /** The window's page on the site (diagnostics and automated tests of the sign-in flow). */
  page(): Promise<Page> { return this.#page(true); }

  /** Calls one bridge method inside the signed-in page. */
  async #call<T>(method: string, ...args: unknown[]): Promise<T> {
    const page = await this.#page();
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await page.evaluate(async ({ g, m, a, v }) => {
          const bridge = (window as unknown as Record<string, any>)[g];
          if (!bridge) return { err: { code: 'BRIDGE_MISSING', message: '' } };
          if (bridge.version !== v) return { err: { code: 'BRIDGE_MISSING', message: `Bridge version ${bridge.version} is not supported (need ${v}).` } };
          try { return { ok: await bridge[m](...a) }; } catch (e: any) { return { err: { code: String(e?.code ?? 'FAILED'), message: String(e?.message ?? e) } }; }
        }, { g: BRIDGE_GLOBAL, m: method, a: args, v: BRIDGE_VERSION });
        if ('ok' in r) return r.ok as T;
        const err = r.err!;
        if (err.code === 'BRIDGE_MISSING') {
          const path = new URL(page.url()).pathname;
          // Anywhere outside the signed-in dashboard (login, MFA/OTP steps on any path, password reset …) means: still signing in.
          if (!/^\/dashboard(\/|$)/.test(path)) throw new AdapterError('AUTH', `Sign in to ${this.site.label} in the Chikitsa window (including MFA).`);
          throw new AdapterError('BRIDGE_MISSING', err.message || `${this.site.label} does not have the template-agent bridge enabled. Ask the Chikitsa team to deploy it.`);
        }
        throw Object.assign(new AdapterError(BRIDGE_TO_ADAPTER[err.code] ?? 'NAVIGATION', err.message), { bridgeCode: err.code });
      } catch (e) {
        if (e instanceof AdapterError) throw e;
        const msg = (e as Error).message ?? '';
        // The page navigated (e.g. sign-in redirect) while we called it: wait once and retry reads.
        if (attempt === 0 && /Execution context was destroyed|navigation/i.test(msg) && method !== 'save' && method !== 'setActive') {
          await page.waitForLoadState('domcontentloaded').catch(() => {});
          continue;
        }
        if (/Target page, context or browser has been closed/i.test(msg)) throw Object.assign(new AdapterError('AUTH', 'The Chikitsa window was closed.'), { transport: true });
        throw Object.assign(new AdapterError('NAVIGATION', `The Chikitsa window did not respond: ${msg.split('\n')[0]}`), { transport: true });
      }
    }
  }

  async status(): Promise<WindowStatus> {
    if (!this.#ctx) return { state: 'closed', message: 'Not connected' };
    try {
      const session = await this.session();
      return { state: 'ready', session, message: `Signed in as ${session.user.displayName}` };
    } catch (e) {
      if (e instanceof AdapterError && e.code === 'BRIDGE_MISSING') return { state: 'no-bridge', message: e.message };
      if (e instanceof AdapterError && e.code === 'AUTH' && !this.#ctx) return { state: 'closed', message: 'Not connected' };
      return { state: 'signed-out', message: (e as Error).message };
    }
  }

  async session(): Promise<ChikitsaSession> {
    const s = await this.#call<BridgeSession>('session');
    // The stricter of configured and reported environment applies.
    const order: Environment[] = ['local-test', 'development', 'staging', 'production'];
    const environment = order[Math.max(order.indexOf(this.site.environment), order.indexOf(s.environment))] ?? 'production';
    return { origin: this.site.origin, environment, user: s.user, facility: s.facility, permissions: s.permissions, bridgeVersion: BRIDGE_VERSION, previewPaginates: s.previewEngine !== 'local-mock' };
  }

  async facilityProfile(): Promise<FacilityProfile> {
    const p = await this.#call<FacilityProfile>('facilityProfile');
    const img = (v: unknown) => (typeof v === 'string' && /^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(v) && v.length < 8_000_000 ? v : null);
    return {
      name: String(p.name ?? '').slice(0, 120), addressLines: (p.addressLines ?? []).map(String).filter(Boolean).slice(0, 3),
      contactLine: p.contactLine ? String(p.contactLine).slice(0, 160) : null, logo: img(p.logo),
      accreditations: (p.accreditations ?? []).slice(0, 6).map((a) => ({ name: String(a.name).slice(0, 60), logo: img(a.logo), validTill: a.validTill ?? null })),
    };
  }

  #record(r: BridgeRecord): TemplateRecord {
    return { id: r.id, name: r.name, type: r.type as TemplateType, bill_type: (r.bill_type ?? null) as TemplateRecord['bill_type'], service_id: r.service_id ?? null, is_active: r.is_active, updated_at: r.updated_at };
  }

  async listTemplates(type: TemplateType): Promise<TemplateRecord[]> {
    return (await this.#call<BridgeRecord[]>('listTemplates', type)).map((r) => this.#record(r));
  }

  async snapshot(id: string): Promise<TemplateSnapshot> {
    const r = await this.#call<{ record: BridgeRecord; template: Template }>('getTemplate', id);
    const record = this.#record(r.record);
    const template = migrate({ ...r.template, id: record.id });
    return { record, template, revision: hashOf({ updated_at: record.updated_at, is_active: record.is_active, template }), capturedAt: new Date().toISOString() };
  }

  async previewExact(candidate: Template, data: Record<string, unknown>): Promise<Buffer> {
    const b64 = await this.#call<string>('renderPreview', candidate, data);
    const pdf = Buffer.from(b64, 'base64');
    if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new AdapterError('RENDER', 'Chikitsa did not return a PDF for the preview.');
    return pdf;
  }

  async commit(req: CommitRequest): Promise<{ templateId: string }> {
    let expectedUpdatedAt: string | null = null;
    if (req.targetId) {
      const now = await this.snapshot(req.targetId);
      if (now.revision !== req.expectedRevision) throw new AdapterError('CONFLICT', 'Someone changed this template in Chikitsa since it was approved.');
      expectedUpdatedAt = now.record.updated_at;
    }
    try {
      const r = await this.#call<{ id: string }>('save', { id: req.targetId, template: req.candidate, expectedUpdatedAt, idempotencyKey: req.idempotencyKey });
      return { templateId: r.id };
    } catch (e) {
      const code = (e as { bridgeCode?: string }).bridgeCode;
      if (e instanceof AdapterError && code && DEFINITE.has(code)) throw e;
      if (e instanceof AdapterError && e.code === 'BRIDGE_MISSING') throw e;
      throw new AdapterError('COMMIT_UNKNOWN', `The save may or may not have happened (${(e as Error).message}). It will not be repeated; Chikitsa will be checked instead.`);
    }
  }

  async setActive(id: string, active: boolean): Promise<void> {
    await this.#call<void>('setActive', id, active);
  }

  async close(): Promise<void> {
    const ctx = this.#ctx;
    this.#ctx = null;
    await ctx?.close().catch(() => {});
  }

  /** Signs out on this PC: clears the window's cookies and storage and deletes the dedicated profile. */
  async signOut(): Promise<void> {
    if (this.#ctx) {
      await this.#ctx.clearCookies().catch(() => {});
      for (const p of this.#ctx.pages()) await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } }).catch(() => {});
    }
    await this.close();
    await rm(this.#profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
