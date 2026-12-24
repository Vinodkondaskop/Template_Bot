/**
 * In-memory Chikitsa for tests and the offline demo. It follows the documented native behaviour:
 * save = activate + deactivate the competitor in scope, 409 on a duplicate active name, revisions change
 * on every write, and exact preview never saves. Faults can be injected to exercise the recovery paths
 * (lost response after a save, conflicting edit, expired session).
 */
import { randomUUID } from 'node:crypto';
import { hashOf } from '../../../contracts/src/hash.ts';
import {
  AdapterError, type ChikitsaAdapter, type ChikitsaSession, type CommitRequest, type FacilityProfile, type TemplateRecord, type TemplateSnapshot,
} from '../../../contracts/src/adapter.ts';
import { defaultTemplate, migrate, type Template, type TemplateType } from '../../../native/src/index.ts';
import { activationEffect } from '../../../template-catalog/src/scope.ts';

export type Fault = 'lost-response-after-save' | 'network-before-save' | 'session-expired' | 'render-fails';

interface Row { record: TemplateRecord; template: Template }

export class FakeChikitsaAdapter implements ChikitsaAdapter {
  readonly kind = 'fake' as const;
  readonly saves: { id: string; idempotencyKey: string }[] = [];
  #rows = new Map<string, Row>();
  #faults: Fault[] = [];
  #idempotency = new Map<string, string>();
  #clock = Date.parse('2030-01-01T00:00:00Z');
  #session: ChikitsaSession;
  #render: (t: Template, data: Record<string, unknown>) => Promise<Buffer>;
  #profile: FacilityProfile | null;

  constructor(options: { session?: Partial<ChikitsaSession>; render: (t: Template, data: Record<string, unknown>) => Promise<Buffer>; profile?: FacilityProfile }) {
    this.#render = options.render;
    this.#profile = options.profile ?? null;
    this.#session = {
      origin: 'http://127.0.0.1', environment: 'local-test', user: { displayName: 'Test Operator' },
      facility: { id: 'test-facility', name: 'Test Facility (synthetic)' },
      permissions: { view: true, create: true, update: true, status: true, preview: true }, bridgeVersion: 1, previewPaginates: false,
      ...options.session,
    };
  }

  /** Seeds a stored template (as if created earlier in the app). */
  seed(t: { name: string; type: TemplateType; bill_type?: TemplateRecord['bill_type']; is_active?: boolean; template?: Template }): string {
    const id = randomUUID();
    const template = migrate({ ...(t.template ?? defaultTemplate(t.type)), name: t.name, type: t.type, id, ...(t.type === 'invoice' || t.type === 'receipt' ? { bill_type: t.bill_type ?? null } : {}) });
    this.#rows.set(id, { template, record: { id, name: t.name, type: t.type, bill_type: t.bill_type ?? null, service_id: null, is_active: t.is_active ?? true, updated_at: this.#tick() } });
    return id;
  }

  inject(...faults: Fault[]) { this.#faults.push(...faults); }

  /** Serialises the simulated site so the offline demo keeps its templates between app launches. */
  dump(): string {
    return JSON.stringify({ version: 1, clock: this.#clock, rows: [...this.#rows.values()], idempotency: [...this.#idempotency] });
  }
  load(json: string) {
    const d = JSON.parse(json) as { version: number; clock: number; rows: Row[]; idempotency: [string, string][] };
    if (d.version !== 1) throw new Error('Unknown simulated-site format');
    this.#clock = d.clock;
    this.#rows = new Map(d.rows.map((r) => [r.record.id, r]));
    this.#idempotency = new Map(d.idempotency);
  }
  get size() { return this.#rows.size; }
  /** Simulates another user editing the template in Chikitsa. */
  externalEdit(id: string, change: (t: Template) => void) {
    const row = this.#rows.get(id)!;
    change(row.template);
    row.record.updated_at = this.#tick();
  }

  #tick() { this.#clock += 60_000; return new Date(this.#clock).toISOString(); }
  #take(f: Fault) { const i = this.#faults.indexOf(f); if (i >= 0) this.#faults.splice(i, 1); return i >= 0; }
  #auth() { if (this.#take('session-expired')) throw new AdapterError('AUTH', 'Your Chikitsa session has expired. Sign in again in the Chikitsa window.'); }
  #revision(row: Row) { return hashOf({ updated_at: row.record.updated_at, is_active: row.record.is_active, template: row.template }); }

  async session() { this.#auth(); return structuredClone(this.#session); }

  async facilityProfile(): Promise<FacilityProfile> {
    this.#auth();
    return this.#profile ? structuredClone(this.#profile) : { name: this.#session.facility.name, addressLines: [], contactLine: null, logo: null, accreditations: [] };
  }

  async listTemplates(type: TemplateType) {
    this.#auth();
    return [...this.#rows.values()].filter((r) => r.record.type === type).map((r) => ({ ...r.record }));
  }

  async snapshot(id: string): Promise<TemplateSnapshot> {
    this.#auth();
    const row = this.#rows.get(id);
    if (!row) throw new AdapterError('NOT_FOUND', 'That template no longer exists.');
    // The editor migrates on open; a snapshot is what the editor holds.
    return { record: { ...row.record }, template: migrate(structuredClone(row.template)), revision: this.#revision(row), capturedAt: new Date().toISOString() };
  }

  async previewExact(candidate: Template, data: Record<string, unknown>) {
    this.#auth();
    if (this.#take('render-fails')) throw new AdapterError('RENDER', 'The print service could not render the preview.');
    return this.#render(migrate(structuredClone(candidate)), data);
  }

  async commit(req: CommitRequest) {
    this.#auth();
    if (!this.#session.permissions[req.targetId ? 'update' : 'create']) throw new AdapterError('PERMISSION', 'Your Chikitsa role cannot save templates.');
    const done = this.#idempotency.get(req.idempotencyKey);
    if (done) return { templateId: done };
    if (this.#take('network-before-save')) throw new AdapterError('COMMIT_UNKNOWN', 'The connection dropped while saving.');
    const c = req.candidate;
    const records = [...this.#rows.values()].map((r) => r.record);
    let row: Row;
    if (req.targetId) {
      const existing = this.#rows.get(req.targetId);
      if (!existing) throw new AdapterError('NOT_FOUND', 'The template was deleted in Chikitsa.');
      if (req.expectedRevision !== this.#revision(existing)) throw new AdapterError('CONFLICT', 'Someone changed this template in Chikitsa since it was approved.');
      row = existing;
    } else {
      const id = randomUUID();
      row = { template: c, record: { id, name: c.name, type: c.type, bill_type: c.bill_type ?? null, service_id: c.service_id ?? null, is_active: false, updated_at: '' } };
    }
    const effect = activationEffect(records, { id: row.record.id, name: c.name, type: c.type, bill_type: c.bill_type ?? null, service_id: c.service_id ?? null });
    if (effect.nameClash.length) throw new AdapterError('DUPLICATE_NAME', 'An active template of this type already has this name.');
    for (const r of effect.willDeactivate) { r.is_active = false; r.updated_at = this.#tick(); }
    row.template = migrate({ ...structuredClone(c), id: row.record.id });
    row.record = { ...row.record, name: c.name, bill_type: c.bill_type ?? null, is_active: true, updated_at: this.#tick() };
    this.#rows.set(row.record.id, row);
    this.#idempotency.set(req.idempotencyKey, row.record.id);
    this.saves.push({ id: row.record.id, idempotencyKey: req.idempotencyKey });
    if (this.#take('lost-response-after-save')) throw new AdapterError('COMMIT_UNKNOWN', 'The connection dropped after Save was clicked; the result is unknown.');
    return { templateId: row.record.id };
  }

  async setActive(id: string, active: boolean) {
    this.#auth();
    const row = this.#rows.get(id);
    if (!row) throw new AdapterError('NOT_FOUND', 'That template no longer exists.');
    if (active) {
      const effect = activationEffect([...this.#rows.values()].map((r) => r.record), row.record);
      for (const r of effect.willDeactivate) { r.is_active = false; r.updated_at = this.#tick(); }
    }
    row.record.is_active = active;
    row.record.updated_at = this.#tick();
  }

  async close() {}
}
