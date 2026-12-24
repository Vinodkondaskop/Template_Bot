/**
 * Local job persistence (specification §12, §13): one folder per job, the job record written atomically
 * (temp file + rename), an append-only redacted audit log, and per-scope lock files so two jobs on this
 * PC cannot publish to the same scope at once.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile, appendFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hashOf } from '../../contracts/src/hash.ts';
import { TRANSITIONS, type Job, type JobState } from '../../contracts/src/job.ts';

export class TransitionError extends Error {
  constructor(from: JobState, to: JobState) { super(`A job cannot go from ${from} to ${to}.`); this.name = 'TransitionError'; }
}

export function assertTransition(from: JobState, to: JobState) {
  if (!TRANSITIONS[from].includes(to)) throw new TransitionError(from, to);
}

/** %LOCALAPPDATA%\VigorusAI\ChikitsaTemplateAgent (or the platform equivalent). */
export function defaultDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.LOCALAPPDATA ?? (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.local', 'share'));
  return path.join(base, 'VigorusAI', 'ChikitsaTemplateAgent');
}

/** Values that must never reach the audit log. */
const SECRETS = /(sk-[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|bearer\s+\S+|password\s*[:=]\s*\S+)/gi;
export const redactText = (s: string) => s.replace(SECRETS, '[redacted]');

export class JobStore {
  readonly root: string;
  constructor(root: string = defaultDataRoot()) { this.root = root; }

  jobDir(id: string) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid job id');
    return path.join(this.root, 'jobs', id);
  }
  assetsDir(id: string) { return path.join(this.jobDir(id), 'assets'); }
  artifactsDir(id: string) { return path.join(this.jobDir(id), 'artifacts'); }

  newId() { return randomUUID(); }

  async save(job: Job): Promise<void> {
    const dir = this.jobDir(job.id);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, 'job.json');
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const handle = await open(tmp, 'w');
    try {
      await handle.writeFile(JSON.stringify(job, null, 1));
      await handle.sync(); // survive power loss between write and rename
    } finally { await handle.close(); }
    for (let i = 0; ; i++) {
      try { await rename(tmp, file); break; } catch (e) {
        // Windows: a reader (antivirus, indexer) can hold the target briefly.
        if (i >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
        await new Promise((r) => setTimeout(r, 50 * (i + 1)));
      }
    }
  }

  async load(id: string): Promise<Job> {
    return JSON.parse(await readFile(path.join(this.jobDir(id), 'job.json'), 'utf8')) as Job;
  }

  async list(): Promise<Job[]> {
    const dir = path.join(this.root, 'jobs');
    let names: string[] = [];
    try { names = await readdir(dir); } catch { return []; }
    const jobs: Job[] = [];
    for (const n of names) {
      try { jobs.push(await this.load(n)); } catch { /* not a job folder, or mid-creation */ }
    }
    return jobs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async audit(jobId: string, event: Record<string, unknown>): Promise<void> {
    const line = redactText(JSON.stringify({ at: new Date().toISOString(), jobId, ...event }));
    await mkdir(this.jobDir(jobId), { recursive: true });
    await appendFile(path.join(this.jobDir(jobId), 'audit.jsonl'), `${line}\n`);
  }

  async writeArtifact(jobId: string, name: string, data: string | Buffer): Promise<string> {
    if (!/^[\w.-]{1,80}$/.test(name)) throw new Error('Invalid artifact name');
    const dir = this.artifactsDir(jobId);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, name);
    await writeFile(file, data);
    return file;
  }

  /** Exclusive lock on a publishing scope. Stale locks (dead process) are taken over. */
  async lockScope(scope: object, jobId: string): Promise<() => Promise<void>> {
    const dir = path.join(this.root, 'locks');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, `${hashOf(scope).slice(0, 32)}.lock`);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const h = await open(file, 'wx');
        await h.writeFile(JSON.stringify({ jobId, pid: process.pid, at: new Date().toISOString() }));
        await h.close();
        return async () => { await unlink(file).catch(() => {}); };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        const holder = JSON.parse(await readFile(file, 'utf8').catch(() => '{}')) as { jobId?: string; pid?: number };
        if (holder.jobId === jobId) return async () => { await unlink(file).catch(() => {}); };
        let alive = false;
        try { if (holder.pid) { process.kill(holder.pid, 0); alive = true; } } catch { alive = false; }
        if (alive) throw new Error(`Another job (${holder.jobId}) is publishing to this template scope. Wait for it to finish.`);
        await unlink(file).catch(() => {});
      }
    }
    throw new Error('Could not lock the template scope.');
  }

  /** Retention (specification §13): job artifacts older than the limit are deleted; the audit log is kept longer. */
  async purge(maxAgeDays: number, auditMaxAgeDays: number): Promise<number> {
    const now = Date.now();
    let removed = 0;
    for (const job of await this.list()) {
      const age = (now - Date.parse(job.updatedAt)) / 86_400_000;
      const settled = ['VERIFIED', 'ROLLED_BACK', 'CANCELLED', 'FAILED_SAFE'].includes(job.state);
      if (!settled) continue; // never purge evidence of an unresolved commit
      const dir = this.jobDir(job.id);
      if (age > auditMaxAgeDays) { await rm(dir, { recursive: true, force: true }); removed++; continue; }
      if (age > maxAgeDays) {
        await rm(this.assetsDir(job.id), { recursive: true, force: true });
        await rm(this.artifactsDir(job.id), { recursive: true, force: true });
        removed++;
      }
    }
    return removed;
  }

  async exists(file: string) { return stat(file).then(() => true, () => false); }
}
