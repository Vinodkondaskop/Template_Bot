/**
 * The narrow, typed boundary between the window (renderer) and the agent (main process).
 * The renderer can only call these operations; it never sees tokens, cookies or arbitrary files.
 */
import type { Job } from '../../../packages/contracts/src/job.ts';
import type { TemplateRecord } from '../../../packages/contracts/src/adapter.ts';
import type { ModelInfo, SessionStatus } from '../../../packages/contracts/src/provider.ts';
import type { Box } from '../../../packages/assets/src/redact.ts';

export type Mode = 'offline' | 'chatgpt';
export type ChikitsaMode = 'simulated' | 'website';
export type Environment = 'local-test' | 'development' | 'staging' | 'production';
export interface SiteView { id: string; label: string; origin: string; environment: Environment; mock: boolean }
export interface SiteInput { label: string; origin: string; environment: Environment
  /** Required for production: the operator confirmed this is a live hospital. */
  confirmLive?: boolean;
}
export interface SiteStatus {
  state: 'closed' | 'signed-out' | 'no-bridge' | 'ready';
  message: string;
  user?: string;
  facility?: { id: string; name: string };
  environment?: Environment;
}
export type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };

export interface AppStatus {
  mode: Mode;
  chatgpt: SessionStatus | null;
  models: ModelInfo[] | null;
  modelPreference: string | null;
  chikitsa: { mode: ChikitsaMode; sites: SiteView[] };
  dataRoot: string;
  version: string;
}

export interface Facility { id: string; name: string }
export interface TypeOption { type: string; label: string; support: 'supported' | 'preview' | 'unsupported' }
export interface JobSummary { id: string; name: string; type: string; facilityName: string; state: string; updatedAt: string }

export interface NewJobInput {
  facilityId: string;
  type: string;
  billType: string | null;
  intent: 'update' | 'create';
  templateId: string | null;
  name: string;
  instruction: string;
}

export interface ApprovalView {
  hash: string;
  /** Where this saves: 'production' = a live hospital. */
  environment: Environment;
  targetName: string;
  type: string;
  billType: string | null;
  facilityName: string;
  before: TemplateRecord | null;
  willDeactivate: { id: string; name: string }[];
  operations: { op: string }[];
  unsupported: unknown[];
  warnings: unknown[];
}

export type AssetRole = 'reference' | 'logo-left' | 'logo-right';
export interface FacilityDetails { name: string; lines: string[]; logo: boolean; accreditations: { index: number; name: string; validTill: string | null }[] }

export interface AgentApi {
  status(refresh?: boolean): Promise<Result<AppStatus>>;
  setMode(mode: Mode): Promise<Result<AppStatus>>;
  setModel(slug: string | null): Promise<Result<AppStatus>>;
  signInChatGPT(method: 'codex' | 'browser'): Promise<Result<{ outcome: 'signed-in' | 'browser-opened' | 'not-found'; message: string }>>;
  chooseCodex(): Promise<Result<AppStatus>>;
  setChikitsaMode(mode: ChikitsaMode): Promise<Result<AppStatus>>;
  addSite(site: SiteInput): Promise<Result<AppStatus>>;
  removeSite(id: string): Promise<Result<AppStatus>>;
  connectSite(id: string): Promise<Result<SiteStatus>>;
  siteStatus(id: string): Promise<Result<SiteStatus>>;
  signOutSite(id: string): Promise<Result<SiteStatus>>;
  facilities(): Promise<Result<Facility[]>>;
  types(): Promise<Result<{ types: TypeOption[]; billTypes: string[] }>>;
  templates(facilityId: string, type: string): Promise<Result<TemplateRecord[]>>;
  jobs(): Promise<Result<JobSummary[]>>;
  job(id: string): Promise<Result<Job>>;
  createJob(input: NewJobInput): Promise<Result<Job>>;
  pickFile(id: string, role: AssetRole): Promise<Result<Job | null>>;
  removeAsset(id: string, role: AssetRole): Promise<Result<Job>>;
  /** Drag and drop: stages a dropped file (path from pathForFile). */
  addFile(id: string, role: AssetRole, path: string): Promise<Result<Job>>;
  /** Local path of a dropped file (provided by the preload; synchronous). */
  pathForFile(file: File): string;
  facilityProfile(id: string): Promise<Result<FacilityDetails>>;
  useChikitsaLogo(id: string, source: 'facility' | number, role: 'logo-left' | 'logo-right'): Promise<Result<Job>>;
  sampleInfo(id: string, page: number): Promise<Result<{ paper: { preset: string; orientation: string } | null; covers: Box[]; headerMm: number | null }>>;
  rememberedConfirmations(id: string): Promise<Result<string[]>>;
  referencePage(id: string, page: number): Promise<Result<string>>;
  /** Covers the boxes (null: reopen for covering). */
  redact(id: string, page: number, boxes: Box[] | null): Promise<Result<Job>>;
  approveReference(id: string, basis: 'boxes' | 'blank-sample'): Promise<Result<Job>>;
  autoDetails(id: string, preset: 'A4' | 'A5' | 'Letter', orientation: 'portrait' | 'landscape'): Promise<Result<Job>>;
  setDetails(id: string, details: {
    identity: { name: string; lines: string[] } | null;
    letterhead: { heightMm: number; logoUseConfirmed: boolean } | null;
    paper: { preset: string; orientation: string } | null;
    instruction: string;
    headerFromSample: boolean;
  }): Promise<Result<Job>>;
  plan(id: string): Promise<Result<Job>>;
  confirm(id: string, paths: string[]): Promise<Result<Job>>;
  buildPreview(id: string): Promise<Result<Job>>;
  artifactImage(id: string, key: string): Promise<Result<string>>;
  openArtifact(id: string, key: string): Promise<Result<true>>;
  openJobFolder(id: string): Promise<Result<true>>;
  acceptExceptions(id: string, items: { fixture: string; id: string; reason: string }[]): Promise<Result<Job>>;
  approval(id: string): Promise<Result<ApprovalView>>;
  approveAndSave(id: string, hash: string, liveConfirmed?: boolean): Promise<Result<Job>>;
  rollback(id: string): Promise<Result<Job>>;
  cancel(id: string): Promise<Result<Job>>;
  onEvent(listener: (e: { jobId: string; state: string; message: string }) => void): () => void;
}

/** IPC channel names; the preload exposes exactly these. */
export const CHANNELS = [
  'status', 'setMode', 'setModel', 'signInChatGPT', 'chooseCodex', 'setChikitsaMode', 'addSite', 'removeSite', 'connectSite', 'siteStatus', 'signOutSite', 'facilities', 'types', 'templates', 'jobs', 'job', 'createJob', 'pickFile', 'removeAsset',
  'addFile', 'facilityProfile', 'useChikitsaLogo', 'sampleInfo', 'rememberedConfirmations', 'referencePage', 'redact', 'approveReference', 'autoDetails', 'setDetails', 'plan', 'confirm', 'buildPreview', 'artifactImage',
  'openArtifact', 'openJobFolder', 'acceptExceptions', 'approval', 'approveAndSave', 'rollback', 'cancel',
] as const;
export type Channel = (typeof CHANNELS)[number];
