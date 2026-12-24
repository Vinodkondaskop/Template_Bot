/**
 * Template-agent bridge, version 1: the narrow first-party API a Chikitsa page exposes to the agent as
 * `window.__chikitsaTemplateAgent` once the operator is signed in. It runs inside the signed-in page and uses
 * that page's own API client, so login, MFA, cookies, CSRF and request encryption stay with Chikitsa.
 *
 * Implementations: the V2-Hospital-Frontend patch (integrations/v2-hospital-frontend) and the local mock site
 * (apps/mock-chikitsa). Both must behave identically; this file is the contract.
 *
 * Errors are thrown as `{ code: BridgeErrorCode, message: string }`.
 */
export const BRIDGE_GLOBAL = '__chikitsaTemplateAgent';
export const BRIDGE_VERSION = 1;

export type BridgeErrorCode = 'AUTH' | 'PERMISSION' | 'NOT_FOUND' | 'CONFLICT' | 'DUPLICATE_NAME' | 'RENDER' | 'INVALID' | 'FAILED';

export interface BridgeSession {
  user: { displayName: string };
  /** The facility this page is signed in to (from the session, never from user input). */
  facility: { id: string; name: string };
  environment: 'local-test' | 'development' | 'staging' | 'production';
  permissions: { view: boolean; create: boolean; update: boolean; status: boolean; preview: boolean };
  /** Print engine behind renderPreview. Omitted = Chikitsa's pdf-service (paginates long tables). */
  previewEngine?: 'pdf-service' | 'local-mock';
}

/** The signed-in facility's own details, as stored in Chikitsa (for the letterhead). */
export interface FacilityProfile {
  name: string;
  addressLines: string[];
  /** Phone · email, as one printable line. */
  contactLine: string | null;
  /** Facility logo as a data:image URL (fetched inside the page), or null. */
  logo: string | null;
  /** Accreditations that are valid today, with their logos as data URLs. */
  accreditations: { name: string; logo: string | null; validTill: string | null }[];
}

export interface BridgeRecord {
  id: string;
  name: string;
  type: string;
  bill_type: string | null;
  service_id: string | null;
  is_active: boolean;
  updated_at: string;
}

export interface BridgeSaveRequest {
  /** null creates a template. */
  id: string | null;
  /** Native template JSON (design). The bridge produces htmlTemplate + dynamic_fields with Chikitsa's own code. */
  template: unknown;
  /** updated_at the operator approved against; the bridge refuses to save if the stored row changed (CONFLICT). */
  expectedUpdatedAt: string | null;
  /** Same key → same result; a repeated call never saves twice in this browser session. */
  idempotencyKey: string;
}

export interface TemplateAgentBridge {
  version: typeof BRIDGE_VERSION;
  session(): Promise<BridgeSession>;
  facilityProfile(): Promise<FacilityProfile>;
  listTemplates(type: string): Promise<BridgeRecord[]>;
  getTemplate(id: string): Promise<{ record: BridgeRecord; template: unknown }>;
  /** Exact print of an UNSAVED design with the given data, as base64 PDF. Never saves or activates. */
  renderPreview(template: unknown, data: Record<string, unknown>): Promise<string>;
  /** Saves once (save = activate in Chikitsa). */
  save(request: BridgeSaveRequest): Promise<{ id: string }>;
  setActive(id: string, active: boolean): Promise<void>;
}
