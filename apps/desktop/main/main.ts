/**
 * Electron main process: owns the agent, the files and every privileged action.
 * Window hardening: context isolation, sandbox, no Node in the page, CSP, no navigation, no new windows,
 * no permissions, and a fixed IPC channel list (apps/desktop/shared/api.ts).
 */
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import { defaultDataRoot } from '../../../packages/orchestrator/src/store.ts';
import { CHANNELS, type AssetRole, type Channel, type Result } from '../shared/api.ts';
import { resolveCodex } from '../../../packages/providers/src/codex/resolve.ts';

const CODEX_MISSING = 'ChatGPT connector (Codex) is not installed on this PC. Install Node.js LTS from nodejs.org, then run in PowerShell:  npm install -g @openai/codex  — then press "Check again".';
import { AgentService } from './service.ts';

const here = import.meta.dirname;
let win: BrowserWindow | null = null;
let service: AgentService;

const FILTERS: Record<AssetRole, Electron.FileFilter[]> = {
  reference: [{ name: 'Sample bill (PDF or image)', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp'] }],
  'logo-left': [{ name: 'Logo image', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'] }],
  'logo-right': [{ name: 'Logo image', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'] }],
};

function friendly(e: unknown): { code: string; message: string } {
  const err = e as { code?: unknown; message?: unknown };
  return { code: typeof err?.code === 'string' ? err.code : 'FAILED', message: typeof err?.message === 'string' ? err.message : String(e) };
}

const str = (v: unknown) => { if (typeof v !== 'string' || v.length > 4000) throw new Error('Invalid request.'); return v; };

type Handler = (...args: any[]) => Promise<unknown> | unknown;
const handlers: Record<Channel, Handler> = {
  status: (refresh?: boolean) => service.status(Boolean(refresh)),
  setMode: (m: unknown) => service.setMode(m === 'chatgpt' ? 'chatgpt' : 'offline'),
  setModel: (slug: unknown) => service.setModel(slug === null ? null : str(slug)),
  // Two ways in: "codex" reuses the ChatGPT sign-in Codex CLI already has on this PC (no browser);
  // "browser" runs the official `codex login`, which opens the default browser (also to switch account).
  signInChatGPT: async (method: unknown) => {
    if (method !== 'browser') {
      const s = await service.existingChatGPTSignIn();
      if (s.state === 'ready') return { outcome: 'signed-in', message: 'Connected: this app uses the ChatGPT sign-in of Codex CLI on this PC. No browser sign-in needed.' };
      return { outcome: 'not-found', message: s.state === 'cli-missing' ? CODEX_MISSING : s.detail };
    }
    // Opens the official ChatGPT sign-in (codex login) in its own console window; it opens the default browser.
    // The command line is built by hand: cmd.exe does not understand Node's \" quoting, and the npm path holds '@'.
    // /s strips only the outer quotes, so a path with spaces, '@' or brackets reaches cmd intact; start gives it a visible window.
    const exe = service.codexExecutable() ?? resolveCodex(process.env);
    if (!exe) return { outcome: 'not-found', message: CODEX_MISSING };
    if (/["%^&|<>]/.test(exe)) throw new Error('The Codex path contains characters Windows cannot start safely. Reinstall Codex with: npm install -g @openai/codex');
    spawn('cmd.exe', ['/d', '/s', '/c', `"start "ChatGPT sign-in" cmd /d /s /k ""${exe}" login""`], { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: true }).unref();
    return { outcome: 'browser-opened', message: 'A sign-in window opened and your browser will ask you to sign in with ChatGPT. This app notices by itself when you are done.' };
  },
  chooseCodex: async () => {
    const picked = await dialog.showOpenDialog(win!, { title: 'Find codex.exe', properties: ['openFile'], filters: [{ name: 'Codex CLI', extensions: ['exe'] }] });
    if (picked.canceled || !picked.filePaths[0]) return service.status();
    return service.setCodexPath(picked.filePaths[0]);
  },
  setChikitsaMode: (m: unknown) => service.setChikitsaMode(m === 'website' ? 'website' : 'simulated'),
  addSite: (s: any) => service.addSite({ label: str(s?.label ?? ''), origin: str(s?.origin), environment: (['local-test', 'development', 'staging', 'production'] as const).find((e) => e === s?.environment) ?? 'development', confirmLive: s?.confirmLive === true }),
  removeSite: (id: unknown) => service.removeSite(str(id)),
  connectSite: (id: unknown) => service.connectSite(str(id)),
  siteStatus: (id: unknown) => service.siteStatus(str(id)),
  signOutSite: (id: unknown) => service.signOutSite(str(id)),
  facilities: () => service.facilities(),
  types: () => service.types(),
  templates: (f: unknown, t: unknown) => service.templates(str(f), str(t)),
  jobs: () => service.jobs(),
  job: (id: unknown) => service.job(str(id)),
  createJob: (input: any) => service.createJob({
    facilityId: str(input?.facilityId), type: str(input?.type), billType: input?.billType ? str(input.billType) : null,
    intent: input?.intent === 'create' ? 'create' : 'update', templateId: input?.templateId ? str(input.templateId) : null,
    name: str(input?.name), instruction: str(input?.instruction ?? ''),
  }),
  pickFile: async (id: unknown, role: unknown) => {
    const r = (['reference', 'logo-left', 'logo-right'] as const).find((x) => x === role);
    if (!r) throw new Error('Invalid request.');
    const picked = await dialog.showOpenDialog(win!, { title: r === 'reference' ? 'Choose a blank or sample bill' : 'Choose a logo', properties: ['openFile'], filters: FILTERS[r] });
    if (picked.canceled || !picked.filePaths[0]) return null;
    return service.addAsset(str(id), r, picked.filePaths[0]);
  },
  removeAsset: (id: unknown, role: unknown) => {
    const r = (['reference', 'logo-left', 'logo-right'] as const).find((x) => x === role);
    if (!r) throw new Error('Invalid request.');
    return service.removeAsset(str(id), r);
  },
  addFile: (id: unknown, role: unknown, file: unknown) => {
    const r = (['reference', 'logo-left', 'logo-right'] as const).find((x) => x === role);
    const p = str(file);
    if (!r || !path.isAbsolute(p)) throw new Error('Invalid request.');
    return service.addAsset(str(id), r, p);
  },
  facilityProfile: (id: unknown) => service.facilityProfile(str(id)),
  useChikitsaLogo: (id: unknown, source: unknown, role: unknown) => service.useChikitsaLogo(str(id), source === 'facility' ? 'facility' : Number(source), role === 'logo-right' ? 'logo-right' : 'logo-left'),
  sampleInfo: (id: unknown, page: unknown) => service.sampleInfo(str(id), Number(page) || 0),
  rememberedConfirmations: (id: unknown) => service.rememberedConfirmations(str(id)),
  referencePage: (id: unknown, page: unknown) => service.referencePage(str(id), Number(page) || 0),
  redact: (id: unknown, page: unknown, boxes: unknown) => {
    if (boxes === null) return service.redact(str(id), 0, null);
    if (!Array.isArray(boxes) || boxes.length > 100) throw new Error('Invalid request.');
    return service.redact(str(id), Number(page) || 0, boxes.map((b: any) => ({ x: Number(b.x), y: Number(b.y), w: Number(b.w), h: Number(b.h) })));
  },
  approveReference: (id: unknown, basis: unknown) => service.approveReference(str(id), basis === 'blank-sample' ? 'blank-sample' : 'boxes'),
  autoDetails: (id: unknown, preset: unknown, orientation: unknown) => {
    const pr = (['A4', 'A5', 'Letter'] as const).find((x) => x === preset);
    const or = (['portrait', 'landscape'] as const).find((x) => x === orientation);
    if (!pr || !or) throw new Error('Choose the paper size.');
    return service.autoDetails(str(id), { preset: pr, orientation: or });
  },
  setDetails: (id: unknown, d: any) => service.setDetails(str(id), {
    identity: d?.identity ? { name: str(d.identity.name), lines: (Array.isArray(d.identity.lines) ? d.identity.lines : []).slice(0, 4).map(str) } : null,
    letterhead: d?.letterhead ? { heightMm: Number(d.letterhead.heightMm) || 26, logoUseConfirmed: d.letterhead.logoUseConfirmed === true } : null,
    paper: d?.paper ? { preset: str(d.paper.preset), orientation: str(d.paper.orientation) } : null,
    instruction: str(d?.instruction ?? ''),
    headerFromSample: d?.headerFromSample === true,
  }),
  plan: (id: unknown) => service.plan(str(id)),
  confirm: (id: unknown, paths: unknown) => service.confirm(str(id), Array.isArray(paths) ? paths.map(str) : []),
  buildPreview: (id: unknown) => service.buildPreview(str(id)),
  artifactImage: (id: unknown, key: unknown) => service.artifactImage(str(id), str(key)),
  openArtifact: async (id: unknown, key: unknown) => { const f = await service.artifactPath(str(id), str(key)); const err = await shell.openPath(f); if (err) throw new Error(err); return true; },
  openJobFolder: async (id: unknown) => { const err = await shell.openPath(service.jobFolder(str(id))); if (err) throw new Error(err); return true; },
  acceptExceptions: (id: unknown, items: unknown) => service.acceptExceptions(str(id), Array.isArray(items) ? items.map((i: any) => ({ fixture: str(i.fixture), id: str(i.id), reason: str(i.reason) })) : []),
  approval: (id: unknown) => service.approval(str(id)),
  approveAndSave: (id: unknown, hash: unknown, live: unknown) => service.approveAndSave(str(id), str(hash), live === true),
  rollback: (id: unknown) => service.rollback(str(id)),
  cancel: (id: unknown) => service.cancel(str(id)),
};

async function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 1100, minHeight: 720, show: false, backgroundColor: '#f6f7f9',
    title: 'Chikitsa Template Agent',
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  win.removeMenu();
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => win?.show());
  await win.loadFile(path.join(here, 'renderer', 'index.html'));
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  const root = process.env.CHIKITSA_AGENT_DATA ?? defaultDataRoot();
  await mkdir(root, { recursive: true });
  service = new AgentService(root, app.getVersion(), (e) => win?.webContents.send('agent:event', e));
  await service.init();
  for (const ch of CHANNELS) {
    ipcMain.handle(`agent:${ch}`, async (event, ...args): Promise<Result<unknown>> => {
      if (event.senderFrame?.url && !event.senderFrame.url.startsWith('file://')) return { ok: false, error: { code: 'DENIED', message: 'Denied.' } };
      try { return { ok: true, value: await handlers[ch](...args) }; } catch (e) { return { ok: false, error: friendly(e) }; }
    });
  }
  await createWindow();
});

app.on('window-all-closed', async () => { await service?.close(); app.quit(); });
