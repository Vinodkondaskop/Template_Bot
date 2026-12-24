/**
 * Local MOCK Chikitsa website for testing the agent without a hospital login.
 *
 *   http://sunrise.localhost:4600   and   http://citycare.localhost:4600   (one facility per subdomain, like Chikitsa)
 *
 * Login: username + password, then an MFA code step; httpOnly session cookie; CSRF header on every API call.
 * After sign-in the dashboard exposes the template-agent bridge (same contract as the real Chikitsa patch).
 * Storage and save semantics come from FakeChikitsaAdapter (save = activate, competitor switched off, revisions).
 *
 * Run alone: node apps/mock-chikitsa/server.ts   (test login: tester / Test@1234, MFA code shown on the page)
 */
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { FakeChikitsaAdapter } from '../../packages/adapters/src/fake/fake-chikitsa.ts';
import { AdapterError } from '../../packages/contracts/src/adapter.ts';
import { BRIDGE_GLOBAL, BRIDGE_VERSION } from '../../packages/contracts/src/bridge.ts';
import type { Template, TemplateType } from '../../packages/native/src/index.ts';
import { makeLogo } from './logo.ts';

export const MOCK_PORT = 4600;
export const MOCK_FACILITIES = [
  { sub: 'sunrise', id: 'mock-sunrise', name: 'Sunrise Multispeciality Hospital (MOCK)', initials: 'SMH', color: '#1747d6', address: ['12 Sample Road, Shivaji Nagar', 'Pune, Maharashtra 411005'], contact: 'Ph: 020-0000-0000 · care@sunrise.example' },
  { sub: 'citycare', id: 'mock-citycare', name: 'City Care Clinic (MOCK)', initials: 'CCC', color: '#0f7a43', address: ['4 Test Lane, Andheri East', 'Mumbai, Maharashtra 400069'], contact: 'Ph: 022-0000-0000 · hello@citycare.example' },
] as const;
export const MOCK_LOGIN = { username: 'tester', password: 'Test@1234' };
export const mockOrigin = (sub: string, port = MOCK_PORT) => `http://${sub}.localhost:${port}`;

type Facility = (typeof MOCK_FACILITIES)[number];
interface Session { id: string; facility: string; csrf: string; user: string; mfa: string | null; created: number }

export interface MockOptions { port?: number; dataDir: string; render: (t: Template, data: Record<string, unknown>) => Promise<Buffer> }

export async function startMockChikitsa(o: MockOptions): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const port = o.port ?? MOCK_PORT;
  const dir = path.join(o.dataDir, 'mock-chikitsa');
  await mkdir(dir, { recursive: true });
  const sessions = new Map<string, Session>();
  const stores = new Map<string, FakeChikitsaAdapter>();

  const store = async (f: Facility) => {
    let a = stores.get(f.id);
    if (a) return a;
    a = new FakeChikitsaAdapter({ session: { facility: { id: f.id, name: f.name } }, render: o.render });
    try { a.load(await readFile(path.join(dir, `${f.id}.json`), 'utf8')); } catch {
      a.seed({ name: 'OPD Bill', type: 'invoice', bill_type: 'GENERAL' });
      a.seed({ name: 'Pharmacy Bill', type: 'invoice', bill_type: 'PHARMACY' });
      a.seed({ name: 'Lab Bill', type: 'invoice', bill_type: 'LAB', is_active: false });
      a.seed({ name: 'Default Invoice', type: 'invoice', bill_type: null });
      a.seed({ name: 'Payment Receipt', type: 'receipt', bill_type: null });
      await writeFile(path.join(dir, `${f.id}.json`), a.dump());
    }
    stores.set(f.id, a);
    return a;
  };
  const persist = async (f: Facility) => { const a = stores.get(f.id); if (a) await writeFile(path.join(dir, `${f.id}.json`), a.dump()); };

  const server = createServer(async (req, res) => {
    try {
      const host = (req.headers.host ?? '').split(':')[0] ?? '';
      const facility = MOCK_FACILITIES.find((f) => host === `${f.sub}.localhost`);
      if (!facility) return send(res, 404, 'text/html', page('Unknown facility', `<p>Open <a href="${mockOrigin('sunrise', port)}">${mockOrigin('sunrise', port)}</a></p>`));
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      const sid = cookie(req, 'mock_sid');
      const s = sid ? sessions.get(sid) : undefined;
      const signedIn = s && s.facility === facility.id && s.mfa === null ? s : undefined;

      // ---------------- pages
      if (req.method === 'GET' && url.pathname === '/') return redirect(res, signedIn ? '/dashboard' : '/login');
      if (url.pathname === '/login') {
        if (req.method === 'POST') {
          const form = new URLSearchParams(await body(req, 10_000));
          if (form.get('username') !== MOCK_LOGIN.username || form.get('password') !== MOCK_LOGIN.password) return send(res, 401, 'text/html', loginPage(facility, 'Wrong username or password.'));
          const ns: Session = { id: randomBytes(24).toString('hex'), facility: facility.id, csrf: randomBytes(16).toString('hex'), user: 'Test Operator', mfa: String(randomInt(100000, 999999)), created: Date.now() };
          sessions.set(ns.id, ns);
          res.setHeader('Set-Cookie', `mock_sid=${ns.id}; HttpOnly; SameSite=Strict; Path=/`);
          return redirect(res, '/mfa');
        }
        return send(res, 200, 'text/html', loginPage(facility));
      }
      if (url.pathname === '/mfa') {
        if (!s || s.facility !== facility.id) return redirect(res, '/login');
        if (req.method === 'POST') {
          const code = new URLSearchParams(await body(req, 1000)).get('code') ?? '';
          if (s.mfa && safeEq(code, s.mfa)) { s.mfa = null; return redirect(res, '/dashboard'); }
          return send(res, 401, 'text/html', mfaPage(facility, s.mfa ?? '', 'That code is not correct.'));
        }
        return send(res, 200, 'text/html', mfaPage(facility, s.mfa ?? ''));
      }
      if (url.pathname === '/logout') { if (sid) sessions.delete(sid); res.setHeader('Set-Cookie', 'mock_sid=; Max-Age=0; Path=/'); return redirect(res, '/login'); }
      if (url.pathname === '/dashboard') {
        if (!signedIn) return redirect(res, '/login');
        const list = await (await store(facility)).listTemplates('invoice');
        return send(res, 200, 'text/html', dashboardPage(facility, signedIn, list));
      }
      if (url.pathname === '/bridge.js') return send(res, 200, 'text/javascript', BRIDGE_JS);

      // ---------------- API (session cookie + CSRF header)
      if (url.pathname.startsWith('/api/')) {
        if (!signedIn) return json(res, 401, { code: 'AUTH', message: 'Your Chikitsa session has ended. Sign in again.' });
        if (!safeEq(String(req.headers['x-csrf-token'] ?? ''), signedIn.csrf)) return json(res, 403, { code: 'PERMISSION', message: 'Missing security token.' });
        const a = await store(facility);
        const parts = url.pathname.split('/').filter(Boolean); // api, ...
        try {
          if (req.method === 'GET' && url.pathname === '/api/session') {
            return json(res, 200, { user: { displayName: signedIn.user }, facility: { id: facility.id, name: facility.name }, environment: 'local-test', permissions: { view: true, create: true, update: true, status: true, preview: true }, previewEngine: 'local-mock' });
          }
          if (req.method === 'GET' && url.pathname === '/api/facility-profile') {
            return json(res, 200, {
              name: facility.name.replace(' (MOCK)', ''), addressLines: [...facility.address], contactLine: facility.contact,
              logo: await makeLogo(facility.initials, facility.color),
              accreditations: [{ name: 'NABH (mock)', logo: await makeLogo('NABH', '#a15c00', 'shield'), validTill: '2031-03-31' }],
            });
          }
          if (req.method === 'GET' && url.pathname === '/api/templates') return json(res, 200, await a.listTemplates((url.searchParams.get('type') ?? 'invoice') as TemplateType));
          if (req.method === 'GET' && parts[1] === 'templates' && parts[2] && parts.length === 3) {
            const snap = await a.snapshot(parts[2]);
            return json(res, 200, { record: snap.record, template: snap.template });
          }
          if (req.method === 'POST' && url.pathname === '/api/render-preview') {
            const b = JSON.parse(await body(req, 30_000_000)) as { template: Template; data: Record<string, unknown> };
            const pdf = await a.previewExact(b.template, b.data);
            return send(res, 200, 'application/pdf', pdf);
          }
          if ((req.method === 'POST' && url.pathname === '/api/templates') || (req.method === 'PATCH' && parts[1] === 'templates' && parts[2] && parts.length === 3)) {
            const b = JSON.parse(await body(req, 30_000_000)) as { template: Template; expectedUpdatedAt: string | null; idempotencyKey: string };
            const id = parts[2] ?? null;
            let expectedRevision: string | null = null;
            if (id) {
              const snap = await a.snapshot(id);
              if (b.expectedUpdatedAt !== snap.record.updated_at) return json(res, 409, { code: 'CONFLICT', message: 'This template was changed since it was approved.' });
              expectedRevision = snap.revision;
            }
            const r = await a.commit({ targetId: id, candidate: b.template, expectedRevision, idempotencyKey: b.idempotencyKey });
            await persist(facility);
            return json(res, 200, { id: r.templateId });
          }
          if (req.method === 'PATCH' && parts[1] === 'templates' && parts[3] === 'active') {
            const b = JSON.parse(await body(req, 1000)) as { is_active: boolean };
            await a.setActive(parts[2]!, b.is_active === true);
            await persist(facility);
            return json(res, 200, { ok: true });
          }
          return json(res, 404, { code: 'NOT_FOUND', message: 'Unknown API.' });
        } catch (e) {
          const code = e instanceof AdapterError ? (e.code === 'UNSUPPORTED' ? 'INVALID' : e.code) : 'FAILED';
          return json(res, code === 'NOT_FOUND' ? 404 : code === 'CONFLICT' || code === 'DUPLICATE_NAME' ? 409 : 400, { code, message: (e as Error).message });
        }
      }
      return send(res, 404, 'text/html', page('Not found', '<p>Not found.</p>'));
    } catch (e) {
      return send(res, 500, 'text/plain', `Mock server error: ${(e as Error).message}`);
    }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve()); });
  return { server, port, close: () => new Promise<void>((r) => server.close(() => r())) };
}

// ------------------------------------------------------------------ helpers

function cookie(req: IncomingMessage, name: string) {
  return (req.headers.cookie ?? '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name)?.[1];
}
function safeEq(a: string, b: string) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }
function body(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { reject(new Error('Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function send(res: ServerResponse, status: number, type: string, data: string | Buffer) {
  res.writeHead(status, { 'Content-Type': `${type}${type.startsWith('text') ? '; charset=utf-8' : ''}`, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
  res.end(data);
}
const json = (res: ServerResponse, status: number, v: unknown) => send(res, status, 'application/json', JSON.stringify(v));
const redirect = (res: ServerResponse, to: string) => { res.writeHead(303, { Location: to }); res.end(); };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `*{box-sizing:border-box}body{margin:0;font:14px/1.5 "Segoe UI",system-ui,sans-serif;color:#0e1420;background:#f4f5f7}
.mock{background:#a15c00;color:#fff;text-align:center;font-size:12px;font-weight:600;padding:4px}
.box{max-width:380px;margin:9vh auto;background:#fff;border:1px solid #e4e7ec;border-radius:12px;padding:28px}
h1{font-size:20px;margin:0 0 4px}p{margin:0 0 16px;color:#737d8c}label{display:block;font-size:12px;font-weight:600;margin:12px 0 6px}
input{width:100%;height:36px;border:1px solid #d0d5dd;border-radius:8px;padding:0 12px;font:inherit}
button,.btn{display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 16px;border:0;border-radius:8px;background:#2153e0;color:#fff;font-weight:600;font:inherit;cursor:pointer;text-decoration:none}
button{width:100%;margin-top:18px}.err{color:#c0281c;margin-top:10px}.hint{margin-top:16px;font-size:12px;background:#fff5e6;color:#7a4600;border-radius:8px;padding:8px 12px}
.top{display:flex;align-items:center;justify-content:space-between;height:52px;padding:0 20px;background:#fff;border-bottom:1px solid #e4e7ec}
.wrap{max-width:900px;margin:24px auto;background:#fff;border:1px solid #e4e7ec;border-radius:12px;padding:24px}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:10px;border-top:1px solid #e4e7ec}th{font-size:12px;color:#737d8c}`;
const page = (title: string, inner: string, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} · Chikitsa (MOCK)</title>${head}<style>${CSS}</style></head><body><div class="mock">MOCK CHIKITSA · local test site · no real hospital data</div>${inner}</body></html>`;

function loginPage(f: Facility, error = '') {
  return page('Sign in', `<form class="box" method="post" action="/login"><h1>${esc(f.name)}</h1><p>Sign in to Chikitsa</p>
  <label>Username</label><input name="username" autocomplete="username" autofocus><label>Password</label><input name="password" type="password" autocomplete="current-password">
  ${error ? `<div class="err">${esc(error)}</div>` : ''}<button>Sign in</button><div class="hint">Mock login: <b>${MOCK_LOGIN.username}</b> / <b>${MOCK_LOGIN.password}</b></div></form>`);
}
function mfaPage(f: Facility, code: string, error = '') {
  return page('Verify', `<form class="box" method="post" action="/mfa"><h1>Two-step verification</h1><p>${esc(f.name)}: enter the 6-digit code from your authenticator app.</p>
  <label>Code</label><input name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" autofocus>
  ${error ? `<div class="err">${esc(error)}</div>` : ''}<button>Verify</button><div class="hint">Mock MFA code: <b>${code}</b></div></form>`);
}
function dashboardPage(f: Facility, s: Session, list: { name: string; bill_type: string | null; is_active: boolean; updated_at: string }[]) {
  const rows = list.map((t) => `<tr><td>${esc(t.name)}</td><td>${esc(t.bill_type ?? 'Any')}</td><td>${t.is_active ? 'Active' : 'Inactive'}</td><td>${esc(t.updated_at.slice(0, 16).replace('T', ' '))}</td></tr>`).join('');
  return page('Dashboard', `<div class="top"><b>${esc(f.name)}</b><span>${esc(s.user)} · <a href="/logout">Sign out</a></span></div>
  <div class="wrap"><h1>PDF templates · Invoices</h1><p>Template agent bridge: <b id="bridge">loading…</b></p><table><tr><th>Name</th><th>Bill type</th><th>Status</th><th>Updated</th></tr>${rows}</table></div>
  <script src="/bridge.js"></script>`, `<meta name="csrf-token" content="${s.csrf}">`);
}

/** The mock's bridge: same contract as the real Chikitsa patch, implemented over this site's API. */
const BRIDGE_JS = `(() => {
  const csrf = document.querySelector('meta[name="csrf-token"]')?.content;
  async function api(method, path, body, binary) {
    const r = await fetch(path, { method, credentials: 'same-origin', headers: { 'x-csrf-token': csrf, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) { let e = {}; try { e = await r.json(); } catch {} throw { code: e.code || (r.status === 401 ? 'AUTH' : r.status === 403 ? 'PERMISSION' : 'FAILED'), message: e.message || ('HTTP ' + r.status) }; }
    if (binary) { const b = new Uint8Array(await r.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); }
    return r.json();
  }
  const done = new Map();
  window[${JSON.stringify(BRIDGE_GLOBAL)}] = Object.freeze({
    version: ${BRIDGE_VERSION},
    session: () => api('GET', '/api/session'),
    facilityProfile: () => api('GET', '/api/facility-profile'),
    listTemplates: (type) => api('GET', '/api/templates?type=' + encodeURIComponent(type)),
    getTemplate: (id) => api('GET', '/api/templates/' + encodeURIComponent(id)),
    renderPreview: (template, data) => api('POST', '/api/render-preview', { template, data }, true),
    async save(req) {
      if (done.has(req.idempotencyKey)) return { id: done.get(req.idempotencyKey) };
      const body = { template: req.template, expectedUpdatedAt: req.expectedUpdatedAt, idempotencyKey: req.idempotencyKey };
      const r = req.id ? await api('PATCH', '/api/templates/' + encodeURIComponent(req.id), body) : await api('POST', '/api/templates', body);
      done.set(req.idempotencyKey, r.id);
      return { id: r.id };
    },
    async setActive(id, active) { await api('PATCH', '/api/templates/' + encodeURIComponent(id) + '/active', { is_active: active }); },
  });
  const el = document.getElementById('bridge'); if (el) el.textContent = 'enabled (v${BRIDGE_VERSION})';
})();`;

// Standalone: node apps/mock-chikitsa/server.ts
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const { LocalRenderer } = await import('../../packages/preview/src/local-render.ts');
  const renderer = new LocalRenderer();
  const m = await startMockChikitsa({ dataDir: path.resolve('local'), render: async (t, d) => (await renderer.render(t, d)).pdf });
  console.log(`Mock Chikitsa running:\n  ${MOCK_FACILITIES.map((f) => mockOrigin(f.sub, m.port)).join('\n  ')}\nLogin: ${MOCK_LOGIN.username} / ${MOCK_LOGIN.password} (MFA code is shown on the page)`);
}
