import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Job } from '../../../packages/contracts/src/job.ts';
import type { LayoutPlan } from '../../../packages/contracts/src/plan.ts';
import type { TemplateRecord } from '../../../packages/contracts/src/adapter.ts';
import type { AgentApi, AppStatus, ApprovalView, Environment, Facility, FacilityDetails, JobSummary, Result, SiteStatus, TypeOption } from '../shared/api.ts';
import { Icon } from './icons.tsx';

declare global { interface Window { agent: AgentApi } }
const agent = window.agent;

type Step = 'target' | 'inputs' | 'preview' | 'done';
const STEPS: { id: Step; label: string }[] = [
  { id: 'target', label: 'Template' }, { id: 'inputs', label: 'Paper & sample' }, { id: 'preview', label: 'Preview & save' }, { id: 'done', label: 'Done' },
];
const SAVED = ['COMMITTING', 'COMMITTED', 'COMMIT_UNKNOWN', 'VERIFYING', 'VERIFIED', 'VERIFICATION_FAILED', 'ROLLBACK_PENDING', 'ROLLED_BACK'];

/** Furthest step a job has reached. The preview is always shown before approval. */
function stepOf(j: Job): Step {
  if (SAVED.includes(j.state) || j.state === 'CANCELLED') return 'done';
  if (j.plan || j.preview || ['STAGED', 'SNAPSHOTTED', 'PREVIEW_VALIDATED', 'AWAITING_APPROVAL'].includes(j.state)) return 'preview';
  return 'inputs';
}

const LABEL: Record<string, string> = {
  NEW: 'New', AUTH_READY: 'Connected', TARGET_CONFIRMED: 'Add sample', ASSETS_READY: 'Ready to plan', PLANNED: 'Planned',
  PLAN_VALIDATED: 'Plan ready', NEEDS_INPUT: 'Needs you', SNAPSHOTTED: 'Building', STAGED: 'Built', PREVIEW_VALIDATED: 'Preview ready',
  AWAITING_APPROVAL: 'To approve', COMMITTING: 'Saving', COMMITTED: 'Saved', COMMIT_UNKNOWN: 'Check save', VERIFYING: 'Verifying',
  VERIFIED: 'Live', VERIFICATION_FAILED: 'Check failed', ROLLBACK_PENDING: 'Rolling back', ROLLED_BACK: 'Rolled back',
  PAUSED_AUTH: 'Sign in', PAUSED_QUOTA: 'Quota', FAILED_SAFE: 'Stopped', CANCELLED: 'Cancelled',
};
const tone = (s: string) => (s === 'VERIFIED' ? 'good' : ['NEEDS_INPUT', 'PAUSED_AUTH', 'PAUSED_QUOTA', 'COMMIT_UNKNOWN', 'AWAITING_APPROVAL'].includes(s) ? 'warn'
  : ['FAILED_SAFE', 'VERIFICATION_FAILED'].includes(s) ? 'bad' : ['CANCELLED', 'ROLLED_BACK'].includes(s) ? 'muted' : 'info');

async function call<T>(p: Promise<Result<T>>): Promise<T> {
  const r = await p;
  if (!r.ok) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.value;
}
const isJob = (v: unknown): v is Job => !!v && typeof v === 'object' && 'schemaVersion' in v && 'events' in v;
const clock = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
type Run = <T>(label: string, fn: () => Promise<Result<T>>) => Promise<T | null>;

// ============================================================================ shell

export function App() {
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [job, setJob] = useState<Job | null>(null);
  const [view, setView] = useState<Step>('target');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<{ at: string; message: string; state: string }[]>([]);
  const [settings, setSettings] = useState(false);

  const refreshJobs = useCallback(async () => setJobs(await call(agent.jobs())), []);
  useEffect(() => {
    call(agent.status()).then(setStatus).catch((e) => setError(e.message));
    refreshJobs().catch(() => {});
    return agent.onEvent((e) => {
      setEvents((x) => [...x.slice(-199), { at: clock(new Date()), message: e.message, state: e.state }]);
      setBusy((b) => (b ? e.message : b));
    });
  }, [refreshJobs]);

  const run = useCallback(async (label: string, fn: () => Promise<Result<unknown>>) => {
    setBusy(label); setError(null);
    try {
      const v = await call(fn());
      if (isJob(v)) {
        setJob(v); setView(stepOf(v));
        if (v.error && ['FAILED_SAFE', 'PAUSED_AUTH', 'PAUSED_QUOTA'].includes(v.state)) setError(v.error.message);
      }
      return v;
    } catch (e) { setError((e as Error).message); return null; }
    finally { setBusy(null); refreshJobs().catch(() => {}); }
  }, [refreshJobs]) as Run;

  const openJob = async (id: string) => {
    const j = await run('Opening', () => agent.job(id));
    if (j) setEvents(j.events.slice(-80).map((e) => ({ at: clock(new Date(e.at)), message: e.message, state: e.state })));
  };
  const newJob = () => { setJob(null); setView('target'); setError(null); setEvents([]); };

  const reached = job ? STEPS.findIndex((s) => s.id === stepOf(job)) : 0;
  const locked = job ? SAVED.includes(job.state) || job.state === 'CANCELLED' : false;
  const current = job ? STEPS.findIndex((s) => s.id === view) : 0;
  const ai = !status ? ['muted', '…'] : status.mode === 'offline' ? ['muted', 'Offline demo'] : status.chatgpt?.state === 'ready' ? ['good', 'ChatGPT'] : ['warn', 'Sign in to ChatGPT'];

  return (
    <div className="shell">
      <header className="top">
        <div className="brand"><span className="mark">C</span>Template Agent</div>
        <div className="top-right">
          <button className="chip-status" onClick={() => setSettings(true)} title="AI planning"><i className={`dot ${ai[0]}`} />{ai[1]}</button>
          <button className="chip-status" onClick={() => setSettings(true)} title="Chikitsa connection"><i className={`dot ${status?.chikitsa.mode === 'website' ? 'info' : 'muted'}`} />{status?.chikitsa.mode === 'website' ? 'Chikitsa website' : 'Simulated Chikitsa'}</button>
          <button className="icon-btn" onClick={() => setSettings(true)} aria-label="Settings"><Icon name="settings" size={18} /></button>
        </div>
      </header>

      <aside className="side">
        <button className="btn primary full" onClick={newJob}><Icon name="plus" />New template</button>
        <div className="side-label">Recent</div>
        <nav className="jobs">
          {jobs.length === 0 && <div className="empty">No jobs yet</div>}
          {jobs.map((j) => (
            <button key={j.id} className={`job ${job?.id === j.id ? 'on' : ''}`} onClick={() => openJob(j.id)}>
              <span className="job-name">{j.name}</span>
              <span className="job-meta"><i className={`dot ${tone(j.state)}`} />{LABEL[j.state] ?? j.state}<span className="sep">·</span>{j.facilityName.replace(/ — .*/, '')}</span>
            </button>
          ))}
        </nav>
      </aside>

      <main className="content">
        <div className="wrap">
          <ol className="steps">
            {STEPS.map((s, i) => {
              const can = !!job && i <= reached && s.id !== 'target' && (!locked || s.id === 'done');
              const ok = !!job && (i < reached || (locked && s.id === 'done'));
              return (
                <li key={s.id} className={`${i === current ? 'cur' : ''} ${ok ? 'ok' : ''}`}>
                  <button disabled={!can} onClick={() => setView(s.id)}>
                    <span className="n">{ok ? <Icon name="check" size={12} /> : i + 1}</span>{s.label}
                  </button>
                </li>
              );
            })}
          </ol>

          {error && <div className="alert bad"><Icon name="alert" /><span>{error}</span><button className="icon-btn sm" onClick={() => setError(null)} aria-label="Dismiss"><Icon name="x" size={14} /></button></div>}

          <section className="panel-wrap">
            {busy !== null && <div className="busy"><div className="spin" /><span>{busy}</span></div>}
            {!job && <TargetStep run={run} status={status} />}
            {job && view === 'inputs' && <InputsStep job={job} run={run} offline={status?.mode === 'offline'} />}
            {job && view === 'preview' && <PreviewStep job={job} run={run} />}
            {job && view === 'done' && <DoneStep job={job} run={run} onNew={newJob} />}
          </section>

          {job && events.length > 0 && (
            <details className="log">
              <summary>Activity <span className="count">{events.length}</span></summary>
              <ol>{events.slice().reverse().map((e, i) => <li key={i}><time>{e.at}</time><i className={`dot ${tone(e.state)}`} /><span>{e.message}</span></li>)}</ol>
            </details>
          )}
        </div>
      </main>

      {settings && status && <Settings status={status} onClose={() => setSettings(false)} onStatus={setStatus} />}
    </div>
  );
}

// ============================================================================ building blocks

function Panel({ title, meta, children, footer }: { title: string; meta?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="panel">
      <div className="panel-head"><h1>{title}</h1>{meta && <div className="meta">{meta}</div>}</div>
      <div className="panel-body">{children}</div>
      {footer && <div className="panel-foot">{footer}</div>}
    </div>
  );
}
function Section({ title, aside, children, n, flush, hint }: { title: string; aside?: ReactNode; children: ReactNode; n?: number; flush?: boolean; hint?: string }) {
  return (
    <section className={`card${flush ? ' flush' : ''}`}>
      <header className="card-head">
        {n !== undefined && <span className="card-n">{n}</span>}
        <div className="card-title"><h2>{title}</h2>{hint && <small>{hint}</small>}</div>
        {aside && <div className="card-aside">{aside}</div>}
      </header>
      <div className="card-body">{children}</div>
    </section>
  );
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}
function Seg<T extends string>({ value, options, onChange, full }: { value: T; options: { v: T; l: ReactNode }[]; onChange: (v: T) => void; full?: boolean }) {
  return <div className={`seg ${full ? 'full' : ''}`}>{options.map((o) => <button key={o.v} type="button" className={value === o.v ? 'on' : ''} onClick={() => onChange(o.v)}>{o.l}</button>)}</div>;
}
function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span>{children}</span></label>;
}
const Badge = ({ t, children }: { t: string; children: ReactNode }) => <span className={`badge ${t}`}>{children}</span>;
const targetMeta = (job: Job) => <><b>{job.target.name}</b><span className="sep">·</span>{job.target.billType ?? (['invoice', 'receipt'].includes(job.target.type) ? 'Any bill' : job.target.type.replace(/_/g, ' '))}<span className="sep">·</span>{job.target.facilityName.replace(/ — .*/, '')}</>;

// ============================================================================ 1. Template

const NEW = '__new__';

function TargetStep({ run, status }: { run: Run; status: AppStatus | null }) {
  const website = status?.chikitsa.mode === 'website';
  const [site, setSite] = useState<SiteStatus | null>(null);
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [types, setTypes] = useState<TypeOption[]>([]);
  const [billTypes, setBillTypes] = useState<string[]>([]);
  const [facilityId, setFacilityId] = useState('');
  const [type, setType] = useState('invoice');
  const [templates, setTemplates] = useState<TemplateRecord[] | null>(null);
  const [templateId, setTemplateId] = useState('');
  const [billType, setBillType] = useState('');

  useEffect(() => {
    call(agent.facilities()).then((f) => { setFacilities(f); setFacilityId(f[0]?.id ?? ''); }).catch(() => {});
    call(agent.types()).then((t) => { setTypes(t.types); setBillTypes(t.billTypes); }).catch(() => {});
  }, [status?.chikitsa.mode, status?.chikitsa.sites.length]);
  // Website mode: follow the Chikitsa window (the operator signs in there, including MFA).
  useEffect(() => {
    setSite(null);
    if (!website || !facilityId) return;
    let stop = false;
    const tick = async () => { const r = await agent.siteStatus(facilityId); if (!stop && r.ok) setSite(r.value); };
    void tick();
    const t = setInterval(tick, 2500);
    return () => { stop = true; clearInterval(t); };
  }, [website, facilityId]);
  const siteReady = !website || site?.state === 'ready';
  useEffect(() => {
    setTemplates(null);
    if (!facilityId || !siteReady) return;
    call(agent.templates(facilityId, type)).then((t) => {
      setTemplates(t);
      // The active template is the usual one to update; with none, a new one.
      setTemplateId((t.find((x) => x.is_active) ?? t[0])?.id ?? NEW);
    }).catch(() => { setTemplates([]); setTemplateId(NEW); });
  }, [facilityId, type, siteReady]);
  const connect = async () => { const st = await run('Opening the Chikitsa window', () => agent.connectSite(facilityId)); if (st) setSite(st); };
  const signOut = async () => { const st = await run('Signing out', () => agent.signOutSite(facilityId)); if (st) setSite(st); };

  const typeInfo = types.find((t) => t.type === type);
  const billScoped = type === 'invoice' || type === 'receipt';
  const isNew = templateId === NEW;
  const selected = templates?.find((t) => t.id === templateId);
  const ready = !!facilityId && siteReady && templates !== null && typeInfo?.support !== 'unsupported' && (isNew || !!selected);
  const groups: [string, TypeOption[]][] = [
    ['Available', types.filter((t) => t.support === 'supported')],
    ['Preview only', types.filter((t) => t.support === 'preview')],
    ['Coming later', types.filter((t) => t.support === 'unsupported')],
  ];
  const newName = () => `${typeInfo?.label.replace(' / Bill', '') ?? 'Template'}${billScoped && billType ? ` – ${billType[0]}${billType.slice(1).toLowerCase()}` : ''}`;
  const start = () => run('Backing up the current template', () => agent.createJob({
    facilityId, type, intent: isNew ? 'create' : 'update', templateId: isNew ? null : templateId,
    billType: !billScoped ? null : isNew ? billType || null : selected?.bill_type ?? null,
    name: isNew ? newName() : selected!.name, instruction: '',
  }));

  return (
    <Panel title="Choose template"
      footer={<><span className="foot-note"><Icon name="shield" size={14} />A backup is taken before any change</span>
        <button className="btn primary" disabled={!ready} onClick={start}>Next<Icon name="arrow" /></button></>}>
      <Section n={1} title={website ? 'Chikitsa site' : 'Facility'} hint="The hospital whose template you are setting up">
        <div className="form">
        <select aria-label="Facility" value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>{facilities.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
        {website && (
          <div className="site-bar">
            <i className={`dot ${site?.state === 'ready' ? 'good' : site?.state === 'no-bridge' ? 'bad' : 'warn'}`} />
            <span className="grow">
              {site?.state === 'ready' ? <>Signed in as <b>{site.user}</b><span className="sep">·</span><b>{site.facility?.name}</b></>
                : site?.state === 'signed-out' ? 'Sign in in the Chikitsa window (password and MFA)'
                : site?.state === 'no-bridge' ? site.message : 'Not connected'}
            </span>
            {site?.state === 'ready'
              ? <button className="btn ghost" onClick={signOut}>Sign out</button>
              : <button className="btn primary" onClick={connect}><Icon name="external" />{!site || site.state === 'closed' ? 'Connect' : 'Show window'}</button>}
          </div>
        )}
        </div>
      </Section>
      <Section n={2} title="Template" hint="The document and the Chikitsa template to change">
        <div className="form">
        <div className="grid2">
          <Field label="Document">
            <select value={type} onChange={(e) => setType(e.target.value)}>
              {groups.filter(([, list]) => list.length).map(([g, list]) => (
                <optgroup key={g} label={g}>{list.map((t) => <option key={t.type} value={t.type} disabled={t.support === 'unsupported'}>{t.label}</option>)}</optgroup>
              ))}
            </select>
          </Field>
          <Field label="Template">
            <select value={templateId} disabled={templates === null} onChange={(e) => setTemplateId(e.target.value)}>
              {templates === null && <option value="">{siteReady ? 'Loading…' : 'Connect to Chikitsa first'}</option>}
              {(templates ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}{t.is_active ? ' · Active' : ''}{billScoped && t.bill_type ? ` · ${t.bill_type}` : ''}</option>)}
              {templates !== null && <option value={NEW}>+ New template</option>}
            </select>
          </Field>
        </div>
        {isNew && billScoped && (
          <Field label="Used for">
            <select value={billType} onChange={(e) => setBillType(e.target.value)}><option value="">Any bill</option>{billTypes.map((b) => <option key={b} value={b}>{b}</option>)}</select>
          </Field>
        )}
        {typeInfo?.support === 'preview' && <div className="alert info"><Icon name="alert" /><span>{typeInfo.label}: plan and preview only. Saving is enabled after acceptance.</span></div>}
        </div>
      </Section>
    </Panel>
  );
}

// ============================================================================ 2. Paper & sample

const PAPERS = [
  { v: 'A4|portrait', l: 'A4 Portrait' }, { v: 'A4|landscape', l: 'A4 Landscape' },
  { v: 'A5|portrait', l: 'A5 Portrait' }, { v: 'A5|landscape', l: 'A5 Landscape' }, { v: 'Letter|portrait', l: 'Letter' },
] as const;

function InputsStep({ job, run, offline }: { job: Job; run: Run; offline: boolean }) {
  const ref = job.assets.find((a) => a.role === 'reference');
  const [paper, setPaper] = useState(job.confirmed.paper ? `${job.confirmed.paper.preset}|${job.confirmed.paper.orientation}` : '');
  const [detected, setDetected] = useState<string | null>(null);
  const approved = !!job.reference?.approval;

  // Paper read from the sample: pre-selected when the operator has not picked one.
  useEffect(() => {
    if (!ref) { setDetected(null); return; }
    call(agent.sampleInfo(job.id, 0)).then((i) => {
      const v = i.paper ? `${i.paper.preset}|${i.paper.orientation}` : null;
      setDetected(v);
      if (v) setPaper((cur) => cur || v);
    }).catch(() => {});
  }, [job.id, ref?.id]);
  const drop = {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
    onDragLeave: (e: React.DragEvent) => e.currentTarget.classList.remove('over'),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault(); e.currentTarget.classList.remove('over');
      const f = e.dataTransfer.files[0];
      const p = f ? agent.pathForFile(f) : '';
      if (p) void run('Reading file', () => agent.addFile(job.id, 'reference', p));
    },
  };

  // One click: header from Chikitsa, then ChatGPT plans, then the test prints (all automatic).
  const go = async () => {
    const [preset, orientation] = paper.split('|') as ['A4' | 'A5' | 'Letter', 'portrait' | 'landscape'];
    if (!await run('Taking the header from Chikitsa', () => agent.autoDetails(job.id, preset, orientation))) return;
    const planned = await run(offline ? 'Creating plan' : 'ChatGPT is reading the sample (1–3 min)', () => agent.plan(job.id));
    if (planned?.state === 'PLAN_VALIDATED') await run(offline ? 'Printing test bills' : 'Printing test bills · ChatGPT checks the match (2–6 min)', () => agent.buildPreview(job.id));
  };

  return (
    <Panel title="Paper & sample" meta={targetMeta(job)}
      footer={<>
        <button className="btn ghost" onClick={() => run('Cancelling', () => agent.cancel(job.id))}>Cancel</button>
        <span className="grow" />
        {!paper && <span className="foot-warn">Choose the paper</span>}
        {paper && !approved && <span className="foot-warn">{ref ? 'Check the covered sample' : 'Upload the sample'}</span>}
        <button className="btn primary" disabled={!paper || !approved} onClick={go}><Icon name="sparkle" />Create template</button>
      </>}>
      <Section n={1} title="Paper size" hint="The paper the hospital prints this document on">
        <div className="paper-grid" role="radiogroup" aria-label="Paper size">
          {PAPERS.map((p) => {
            const [size, orient] = p.v.split('|');
            return (
              <button key={p.v} type="button" role="radio" aria-checked={paper === p.v} className={`paper${paper === p.v ? ' on' : ''}`} onClick={() => setPaper(p.v)}>
                <span className={`paper-shape ${orient}`}><span>{size}</span></span>
                <span className="paper-label">{orient === 'landscape' ? 'Landscape' : 'Portrait'}</span>
                {p.v === detected && <span className="paper-detected">Detected</span>}
              </button>
            );
          })}
        </div>
      </Section>
      <Section n={2} flush title="Hospital's sample" hint="A PDF or photo of the bill the hospital wants copied"
        aside={ref && <button className="btn outline sm" onClick={() => run('Removing', () => agent.removeAsset(job.id, 'reference'))}>Replace file</button>}>
        {!ref
          ? <div className="card-pad"><button className="dropzone" {...drop} onClick={() => run('Reading file', () => agent.pickFile(job.id, 'reference'))}><span className="drop-icon"><Icon name="upload" size={22} /></span><b>Upload the sample</b><span>Drag a PDF or image here, or click to choose</span></button></div>
          : <Redactor job={job} run={run} />}
      </Section>
      <div className="info-row"><Icon name="check" size={16} /><span>Hospital name, address and logos are taken from Chikitsa automatically.{offline ? ' Offline demo uses a fixed sample plan.' : ''}</span></div>
    </Panel>
  );
}

/** Patient details are covered automatically (text PDFs); the operator checks and can drag to cover more. */
function Redactor({ job, run }: { job: Job; run: Run }) {
  const ref = job.assets.find((a) => a.role === 'reference')!;
  const [page, setPage] = useState(job.reference?.page ?? 0);
  const [img, setImg] = useState<string | null>(null);
  const [boxes, setBoxes] = useState<{ x: number; y: number; w: number; h: number }[]>([]);
  const [drag, setDrag] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const sanitized = job.reference?.sanitized;
  const approved = !!job.reference?.approval;
  const editing = !approved;

  useEffect(() => {
    const p = sanitized && job.reference?.page === page && approved ? agent.artifactImage(job.id, 'reference') : agent.referencePage(job.id, page);
    call(p).then(setImg).catch(() => setImg(null));
  }, [job.id, page, sanitized?.sha256, approved]);
  useEffect(() => {
    if (!editing) return;
    call(agent.sampleInfo(job.id, page)).then((i) => setBoxes(i.covers)).catch(() => {});
  }, [job.id, page, editing]);

  const pos = (e: React.PointerEvent) => {
    const r = area.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const norm = (d: { x: number; y: number; w: number; h: number }) => ({ x: Math.min(d.x, d.x + d.w), y: Math.min(d.y, d.y + d.h), w: Math.abs(d.w), h: Math.abs(d.h) });
  // Cover and approve in one step: only this covered image is ever sent to ChatGPT.
  const confirm = async () => {
    const covered = await run('Covering patient details', () => agent.redact(job.id, page, boxes));
    if (covered) await run('Approving', () => agent.approveReference(job.id, boxes.length ? 'boxes' : 'blank-sample'));
  };

  return (
    <div className="redactor">
      <div className="toolbar">
        <span className="file"><Icon name="file" size={14} />{ref.originalName}</span>
        {ref.pages && ref.pages > 1 && editing && (
          <select className="sm" value={page} onChange={(e) => { setPage(Number(e.target.value)); setBoxes([]); }}>
            {Array.from({ length: ref.pages }, (_, i) => <option key={i} value={i}>Page {i + 1}</option>)}
          </select>
        )}
        <span className="grow" />
        {editing && <>
          <span className="muted sm-text">{boxes.length ? `${boxes.length} patient details covered · drag to cover more` : 'Drag over any patient details to cover them'}</span>
          <button className="icon-btn" disabled={!boxes.length} onClick={() => setBoxes((x) => x.slice(0, -1))} aria-label="Undo"><Icon name="undo" /></button>
        </>}
        {approved && <Badge t="good"><Icon name="check" size={12} />Patient details covered</Badge>}
      </div>
      <div className={`canvas ${editing ? 'draw' : ''}`}>
        {/* Covers and drags are measured against the image itself (not the scrolling box), so they stay on the right spot. */}
        <div ref={area} className="sheet"
          onPointerDown={(e) => { if (!editing) return; (e.target as HTMLElement).setPointerCapture(e.pointerId); const p = pos(e); setDrag({ x: p.x, y: p.y, w: 0, h: 0 }); }}
          onPointerMove={(e) => { if (drag) { const p = pos(e); setDrag({ ...drag, w: p.x - drag.x, h: p.y - drag.y }); } }}
          onPointerUp={() => { if (!drag) return; const b = norm(drag); if (b.w > 0.005 && b.h > 0.005) setBoxes((x) => [...x, b]); setDrag(null); }}>
          {img ? <img src={img} alt="Sample bill" draggable={false} /> : <div className="ph">Loading</div>}
          {editing && [...boxes, ...(drag ? [norm(drag)] : [])].map((b, i) => <div key={i} className="cover" style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }} />)}
        </div>
      </div>
      <div className="toolbar foot">
        {editing
          ? <><span className="muted sm-text">Only the covered image goes to ChatGPT</span><span className="grow" /><button className="btn primary" onClick={confirm}><Icon name="check" />Looks good · no patient details visible</button></>
          : <><span className="muted sm-text">ChatGPT sees exactly this image</span><span className="grow" /><button className="link" onClick={() => run('Reopening', () => agent.redact(job.id, page, null))}>Edit covers</button></>}
      </div>
    </div>
  );
}

// ============================================================================ 3. Preview & save

const nice = (k: string) => k.replace(/^(bill|patient|totals|receipt|info)\./, '').replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
type CheckRow = { fixture: string; id: string; status: string; message: string; exception?: string };
const rank = (s: string) => ({ fail: 0, warn: 1, skip: 2, pass: 3 } as Record<string, number>)[s] ?? 4;

function PreviewStep({ job, run }: { job: Job; run: Run }) {
  const open = job.confirmationsNeeded.filter((c) => !job.confirmationsGiven.includes(c.path));
  const needsMoney = job.state === 'NEEDS_INPUT' && !job.preview;
  if (needsMoney) return <MoneyFields job={job} run={run} open={open} />;
  if (!job.preview) {
    return (
      <Panel title="Preview & save" meta={targetMeta(job)}
        footer={<><button className="btn ghost" onClick={() => run('Cancelling', () => agent.cancel(job.id))}>Cancel</button><span className="grow" />
          <button className="btn primary" onClick={() => run('Printing test bills', () => (job.plan ? agent.buildPreview(job.id) : agent.plan(job.id)))}><Icon name="refresh" />Try again</button></>}>
        <div className="empty">The preview is not ready. Press "Try again".</div>
      </Panel>
    );
  }
  return <PreviewAndSave job={job} run={run} />;
}

/** Shown only when ChatGPT's plan uses a money field that must be confirmed (spec: ambiguity needs the operator). */
function MoneyFields({ job, run, open }: { job: Job; run: Run; open: Job['confirmationsNeeded'] }) {
  const p = job.plan!.plan as LayoutPlan;
  const [checked, setChecked] = useState<string[]>([]);
  const [remembered, setRemembered] = useState<string[]>([]);
  useEffect(() => {
    call(agent.rememberedConfirmations(job.id)).then((r) => { setRemembered(r); setChecked(open.filter((c) => r.includes(c.field)).map((c) => c.path)); }).catch(() => {});
  }, [job.id, job.plan?.planHash]);
  const all = open.every((c) => checked.includes(c.path));
  const go = async () => {
    const j = await run('Confirming', () => agent.confirm(job.id, open.map((c) => c.path)));
    if (j?.state === 'PLAN_VALIDATED') await run('Printing test bills · checking the match', () => agent.buildPreview(job.id));
  };
  return (
    <Panel title="Confirm money fields" meta={targetMeta(job)}
      footer={<><button className="btn ghost" onClick={() => run('Cancelling', () => agent.cancel(job.id))}>Cancel</button><span className="grow" />
        <button className="btn primary" disabled={!all} onClick={go}>Confirm & preview<Icon name="arrow" /></button></>}>
      {p.questions.length > 0 && <div className="alert info"><Icon name="alert" /><span>{p.questions.map((q) => q.question).join(' · ')}</span></div>}
      <div className="checklist">{open.map((c) => (
        <Check key={c.path} checked={checked.includes(c.path)} onChange={(v) => setChecked((x) => (v ? [...x, c.path] : x.filter((y) => y !== c.path)))}>
          <b>{nice(c.field)}</b><span className="muted"> — {c.meaning}</span>{remembered.includes(c.field) && <Badge t="muted">confirmed before</Badge>}
        </Check>
      ))}</div>
    </Panel>
  );
}

function PreviewAndSave({ job, run }: { job: Job; run: Run }) {
  const [img, setImg] = useState<string | null>(null);
  const [refImg, setRefImg] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [v, setV] = useState<ApprovalView | null>(null);
  const [ok, setOk] = useState(false);
  const [liveOk, setLiveOk] = useState(false);
  const preview = job.preview!;
  const checks = (preview.checks ?? []) as CheckRow[];
  const issues = useMemo(() => [...checks].filter((c) => c.status !== 'pass').sort((a, b) => rank(a.status) - rank(b.status)), [checks]);
  const fails = checks.filter((c) => c.status === 'fail');

  useEffect(() => { call(agent.artifactImage(job.id, 'A-page1')).then(setImg).catch(() => setImg(null)); }, [job.id, preview.hash]);
  useEffect(() => { if (job.reference?.sanitized) call(agent.artifactImage(job.id, 'reference')).then(setRefImg).catch(() => setRefImg(null)); }, [job.id, job.reference?.sanitized?.sha256]);
  // When the checks pass, the exact approval (what becomes active, what switches off) is shown right here.
  useEffect(() => {
    setV(null);
    if (preview.passed) call(agent.approval(job.id)).then(setV).catch(() => setV(null));
  }, [job.id, preview.hash, preview.passed, job.updatedAt]);
  const reasonList = Object.entries(reasons).filter(([, r]) => r.trim());
  const live = v?.environment === 'production';

  return (
    <Panel title="Preview & save" meta={targetMeta(job)}
      footer={<>
        <button className="btn ghost" onClick={() => run('Cancelling', () => agent.cancel(job.id))}>Cancel</button>
        {!preview.passed && <button className="btn ghost" onClick={() => run('Printing again', () => agent.buildPreview(job.id))}><Icon name="refresh" />Try again</button>}
        <span className="grow" />
        {!preview.passed && reasonList.length > 0 && <button className="btn outline" onClick={() => run('Saving', () => agent.acceptExceptions(job.id, reasonList.map(([k, reason]) => { const [fixture, ...id] = k.split('/'); return { fixture: fixture!, id: id.join('/'), reason }; })))}>Accept with reason</button>}
        <button className={`btn primary dark${live ? ' live' : ''}`} disabled={!v || !ok || (live && !liveOk)} onClick={() => run('Saving once · verifying', () => agent.approveAndSave(job.id, v!.hash, live && liveOk))}><Icon name="check" />{live ? 'Save to live hospital' : 'Save to Chikitsa'}</button>
      </>}>
      <div className={`score ${preview.passed ? 'good' : 'bad'}`}>
        <Icon name={preview.passed ? 'check' : 'alert'} size={18} />
        <b>{preview.passed ? 'Ready to save · all checks passed' : `${fails.length} check(s) failed`}</b>
        <span className="grow" /><span className="muted">Printed with fake test data</span>
      </div>

      <div className="compare">
        <figure><figcaption><span className="fig-dot sample" />Hospital's sample</figcaption>{refImg ? <img src={refImg} alt="Sample" /> : <div className="ph">No sample</div>}</figure>
        <figure>
          <figcaption><span className="fig-dot print" />Chikitsa print<span className="grow" /><button className="icon-btn" aria-label="Open PDF" title="Open PDF" onClick={() => run('Opening', () => agent.openArtifact(job.id, 'A'))}><Icon name="external" /></button></figcaption>
          {img ? <img src={img} alt="Preview" /> : <div className="ph">Loading</div>}
        </figure>
      </div>

      {(job.candidate?.unsupported.length ?? 0) > 0 && <div className="alert warn"><Icon name="alert" /><span><b>Not possible in Chikitsa:</b> {job.candidate!.unsupported.map((u) => u.split(':')[0]).join(', ')}</span></div>}
      {issues.length > 0 && (
        <ul className="checks">{issues.map((c) => {
          const key = `${c.fixture}/${c.id}`;
          const acceptable = c.status === 'fail' && !/^rows:|no-raw-values|dynamic-values|page-size/.test(c.id);
          return (
            <li key={key}><i className={`dot ${c.status === 'fail' ? 'bad' : 'warn'}`} />
              <span className="ck"><span>{c.message}</span>{c.exception && <small>accepted: {c.exception}</small>}</span>
              {acceptable && <input className="sm" placeholder="Reason to accept" value={reasons[key] ?? ''} onChange={(e) => setReasons({ ...reasons, [key]: e.target.value })} />}
            </li>
          );
        })}</ul>
      )}

      {v && <Section title="Before you save" hint="What happens in Chikitsa when you save">
        {live && <div className="alert bad live-banner"><Icon name="alert" /><span><b>Live hospital · {v.facilityName}</b> — after saving, real bills print with this template.</span></div>}
        <ul className="facts">
          <li><Icon name="check" /><span>Becomes the <b>active</b> template{v.billType ? <> for <b>{v.billType}</b> bills</> : ''}</span></li>
          {v.willDeactivate.length > 0 && <li className="warn"><Icon name="alert" /><span>Switches off <b>{v.willDeactivate.map((r) => r.name).join(', ')}</b></span></li>}
          <li><Icon name="rotate" /><span>Previous version backed up · roll back any time</span></li>
        </ul>
        <div className="confirm-box"><Check checked={ok} onChange={setOk}>I checked the preview. Save this template.</Check></div>
        {live && <div className="confirm-box live"><Check checked={liveOk} onChange={setLiveOk}>This is the live hospital. Real bills will print with this template.</Check></div>}
      </Section>}
    </Panel>
  );
}

// ============================================================================ 4. Done

function DoneStep({ job, run, onNew }: { job: Job; run: Run; onNew: () => void }) {
  const [sure, setSure] = useState(false);
  const checks = (job.verification?.checks ?? []) as CheckRow[];
  const H: Record<string, [string, string, string, string]> = {
    VERIFIED: ['good', 'check', 'Saved and verified', 'Active in Chikitsa · test prints match'],
    VERIFICATION_FAILED: ['bad', 'alert', 'Verification failed', 'Review below or roll back'],
    ROLLED_BACK: ['muted', 'rotate', 'Rolled back', 'Previous version restored and checked'],
    ROLLBACK_PENDING: ['warn', 'alert', 'Rollback stopped', job.rollback?.outcome ?? ''],
    COMMIT_UNKNOWN: ['warn', 'alert', 'Save result unknown', 'Not retried · check in Chikitsa'],
    CANCELLED: ['muted', 'x', 'Cancelled', 'Nothing was saved'],
  };
  const [t, icon, title, sub] = H[job.state] ?? ['info', 'refresh', LABEL[job.state] ?? job.state, ''];
  const canRollback = ['VERIFIED', 'VERIFICATION_FAILED', 'ROLLBACK_PENDING'].includes(job.state);
  const fails = checks.filter((c) => c.status !== 'pass');
  return (
    <Panel title={job.target.name} meta={targetMeta(job)}
      footer={<><span className="grow" /><button className="btn primary" onClick={onNew}><Icon name="plus" />New template</button></>}>
      <div className={`result ${t}`}><span className="result-icon"><Icon name={icon} size={22} /></span><div><h2>{title}</h2><p>{sub}</p></div></div>
      {fails.length > 0 && <ul className="checks">{fails.map((c, i) => <li key={i}><i className="dot bad" /><span className="ck"><span>{c.message}</span></span></li>)}</ul>}
      {canRollback && (
        <div className="rollback">
          <Check checked={sure} onChange={setSure}>Restore the previous version</Check>
          <button className="btn outline" disabled={!sure} onClick={() => run('Rolling back · verifying', () => agent.rollback(job.id))}><Icon name="rotate" />Roll back</button>
        </div>
      )}
    </Panel>
  );
}

// ============================================================================ Settings

function Settings({ status, onClose, onStatus }: { status: AppStatus; onClose: () => void; onStatus: (s: AppStatus) => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<Result<AppStatus>>) => { setBusy(true); setMsg(null); try { onStatus(await call(fn())); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); } };
  const astra = status.models?.filter((m) => /astra/i.test(`${m.displayName} ${m.slug}`)) ?? [];
  const ready = status.chatgpt?.state === 'ready';
  const signIn = async (method: 'codex' | 'browser') => {
    setBusy(true); setMsg(null);
    try {
      const r = await agent.signInChatGPT(method);
      if (!r.ok) { setMsg(r.error.message); return; }
      setMsg(r.value.message);
      if (r.value.outcome === 'browser-opened') setWaiting(true);
      const s = await agent.status(); if (s.ok) onStatus(s.value);
    } finally { setBusy(false); }
  };
  // After "Sign in with browser", check every 4 s (up to 5 min) so the operator never has to press "Check".
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    if (ready) { setWaiting(false); setMsg('Signed in to ChatGPT.'); return; }
    let tries = 0;
    let checking = false;
    const t = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const r = await agent.status(true);
        if (r.ok) onStatus(r.value);
        if ((r.ok && r.value.chatgpt?.state === 'ready') || ++tries >= 75) { clearInterval(t); setWaiting(false); }
      } finally { checking = false; }
    }, 4000);
    return () => clearInterval(t);
  }, [waiting, ready]);
  return (
    <div className="overlay" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head"><h1>Settings</h1><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        <Section title="AI planning">
          <Seg value={status.mode} full onChange={(m) => act(() => agent.setMode(m))} options={[{ v: 'offline', l: 'Offline demo' }, { v: 'chatgpt', l: 'ChatGPT' }]} />
          {status.mode === 'chatgpt' && (
            <div className="form">
              <div className={`status-line ${ready ? 'good' : 'warn'}`}><i className={`dot ${ready ? 'good' : 'warn'}`} />{ready ? 'Signed in' : status.chatgpt?.state === 'cli-missing' ? 'ChatGPT connector not installed' : 'Not signed in'}</div>
              {status.chatgpt && status.chatgpt.state !== 'ready' && <small className="hint">{status.chatgpt.detail}</small>}
              {!ready && <small className="hint">Choose how to connect ChatGPT:</small>}
              <div className="grid2">
                <button className="btn outline" disabled={busy || waiting} title="Reuse the ChatGPT sign-in Codex CLI already has on this PC. No browser." onClick={() => signIn('codex')}>{ready ? 'Re-check Codex on this PC' : 'Use Codex on this PC'}</button>
                <button className="btn outline" disabled={busy || waiting} title="Open the official ChatGPT sign-in in your browser. Also use this to switch account." onClick={() => signIn('browser')}>{waiting ? 'Waiting for sign-in…' : ready ? 'Switch account (browser)' : 'Sign in with browser'}</button>
              </div>
              <button className="link left" disabled={busy} onClick={() => act(() => agent.status(true))}>Check again</button>
              {status.chatgpt?.executable && <small className="hint break">Codex: {status.chatgpt.executable}</small>}
              {!ready && <button className="link left" disabled={busy} onClick={() => act(() => agent.chooseCodex())}>Codex installed somewhere else? Find codex.exe</button>}
              {status.models && (
                <Field label="Model">
                  <select value={status.modelPreference ?? ''} onChange={(e) => act(() => agent.setModel(e.target.value || null))}>
                    <option value="">Auto · newest Astra</option>
                    {status.models.map((m) => <option key={m.slug} value={m.slug}>{m.displayName}</option>)}
                  </select>
                  <small className="hint">{astra.length ? `Astra: ${astra.map((m) => m.displayName).join(', ')}` : 'No Astra on this account · best available used'}</small>
                </Field>
              )}
            </div>
          )}
        </Section>
        <Section title="Chikitsa">
          <Seg value={status.chikitsa.mode} full onChange={(m) => act(() => agent.setChikitsaMode(m))} options={[{ v: 'simulated', l: 'Built-in simulation' }, { v: 'website', l: 'Chikitsa website' }]} />
          {status.chikitsa.mode === 'website' && <Sites status={status} act={act} />}
        </Section>
        <Section title="Storage"><small className="hint break">{status.dataRoot}</small></Section>
        {msg && <div className="alert info"><span>{msg}</span></div>}
        <small className="hint">Version {status.version}</small>
      </div>
    </div>
  );
}

function Sites({ status, act }: { status: AppStatus; act: (fn: () => Promise<Result<AppStatus>>) => Promise<void> }) {
  const [label, setLabel] = useState('');
  const [origin, setOrigin] = useState('https://');
  const [env, setEnv] = useState<Environment>('development');
  const [live, setLive] = useState(false);
  return (
    <div className="form">
      <div className="sites">
        {status.chikitsa.sites.map((s) => (
          <div key={s.id} className="site-row">
            <div className="grow"><b>{s.label}</b><small>{s.origin}<span className="sep">·</span>{s.mock ? 'mock' : s.environment === 'production' ? <b className="live-tag">LIVE</b> : s.environment}</small></div>
            {!s.mock && <button className="icon-btn sm" aria-label="Remove site" onClick={() => act(() => agent.removeSite(s.id))}><Icon name="x" size={14} /></button>}
          </div>
        ))}
      </div>
      <Field label="Add site"><input value={label} placeholder="Name (e.g. Sunrise dev)" onChange={(e) => setLabel(e.target.value)} /></Field>
      <input value={origin} placeholder="https://hospital.chikitsa.in" onChange={(e) => setOrigin(e.target.value)} />
      <div className="grid2">
        <select value={env} onChange={(e) => setEnv(e.target.value as Environment)}>
          <option value="development">Development</option><option value="staging">Staging</option><option value="local-test">Local test</option>
          <option value="production">Production (live hospital)</option>
        </select>
        <button className="btn outline" disabled={origin.length < 12 || (env === 'production' && !live)} onClick={() => act(() => agent.addSite({ label, origin, environment: env, confirmLive: env === 'production' && live })).then(() => { setLabel(''); setOrigin('https://'); setLive(false); })}><Icon name="plus" />Add</button>
      </div>
      {env === 'production' && <Check checked={live} onChange={setLive}>This is a live hospital. Saves change the templates real bills print with.</Check>}
    </div>
  );
}
