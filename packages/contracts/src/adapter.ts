/**
 * Semantic interface to Chikitsa (specification §6.1). Implementations: FakeChikitsaAdapter (tests, demo)
 * and BrowserChikitsaAdapter (the operator's own signed-in browser, through the editor bridge).
 * Nothing here names an HTTP endpoint: adapters own how operations are carried out.
 */
import type { Template, TemplateType } from '../../native/src/index.ts';
import type { FacilityProfile } from './bridge.ts';
export type { FacilityProfile } from './bridge.ts';

export type BillType = 'GENERAL' | 'PHARMACY' | 'LAB' | 'LABORATORY' | 'RADIOLOGY';
export type Environment = 'local-test' | 'development' | 'staging' | 'production';

export interface ChikitsaSession {
  origin: string;
  environment: Environment;
  user: { displayName: string };
  facility: { id: string; name: string };
  permissions: { view: boolean; create: boolean; update: boolean; status: boolean; preview: boolean };
  /** Version of the editor bridge the site exposes; null = not available (agent cannot stage or save). */
  bridgeVersion: number | null;
  /** False when previews come from a local stand-in printer that cannot split long tables across pages. */
  previewPaginates?: boolean;
}

export interface TemplateRecord {
  id: string;
  name: string;
  type: TemplateType;
  bill_type: BillType | null;
  service_id: string | null;
  is_active: boolean;
  updated_at: string;
}

export interface TemplateSnapshot {
  record: TemplateRecord;
  template: Template;
  /** Changes whenever the stored template or its status changes. Approvals are bound to it. */
  revision: string;
  capturedAt: string;
}

export interface CommitRequest {
  /** null creates a new template. */
  targetId: string | null;
  candidate: Template;
  /** Revision the operator approved against; the adapter refuses if the target changed since. null for create. */
  expectedRevision: string | null;
  idempotencyKey: string;
}

export interface ChikitsaAdapter {
  readonly kind: 'fake' | 'browser';
  session(): Promise<ChikitsaSession>;
  /** Name, address, contact and logos of the signed-in facility, from Chikitsa. */
  facilityProfile(): Promise<FacilityProfile>;
  listTemplates(type: TemplateType): Promise<TemplateRecord[]>;
  snapshot(templateId: string): Promise<TemplateSnapshot>;
  /** Chikitsa's exact print of an UNSAVED design with synthetic data. Never saves or activates. */
  previewExact(candidate: Template, data: Record<string, unknown>): Promise<Buffer>;
  /** Saves once. In Chikitsa a save also activates the template and deactivates its competitor in scope. */
  commit(request: CommitRequest): Promise<{ templateId: string }>;
  setActive(templateId: string, active: boolean): Promise<void>;
  close(): Promise<void>;
}

export type AdapterErrorCode =
  | 'AUTH' | 'PERMISSION' | 'SCOPE' | 'CONFLICT' | 'NOT_FOUND' | 'DUPLICATE_NAME' | 'UNSUPPORTED'
  | 'RENDER' | 'COMMIT_UNKNOWN' | 'BRIDGE_MISSING' | 'NAVIGATION' | 'CANCELLED';

export class AdapterError extends Error {
  readonly code: AdapterErrorCode;
  constructor(code: AdapterErrorCode, message: string) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
  }
}
