/**
 * The job record and its state machine (specification §12). The record is checkpointed atomically after
 * every step, so a job resumes after a crash, but an unverified commit is never resumed automatically.
 */
import type { LayoutPlan } from './plan.ts';
import type { BillType, TemplateRecord } from './adapter.ts';
import type { Template, TemplateType } from '../../native/src/index.ts';

export const JOB_SCHEMA_VERSION = 1;

export type JobState =
  | 'NEW' | 'AUTH_READY' | 'TARGET_CONFIRMED' | 'ASSETS_READY' | 'PLANNED' | 'PLAN_VALIDATED' | 'SNAPSHOTTED'
  | 'STAGED' | 'PREVIEW_VALIDATED' | 'AWAITING_APPROVAL' | 'COMMITTING' | 'COMMITTED' | 'VERIFYING' | 'VERIFIED'
  | 'NEEDS_INPUT' | 'PAUSED_AUTH' | 'PAUSED_QUOTA' | 'FAILED_SAFE' | 'COMMIT_UNKNOWN' | 'VERIFICATION_FAILED'
  | 'ROLLBACK_PENDING' | 'ROLLED_BACK' | 'CANCELLED';

/** States from which nothing has been written to Chikitsa by this job. */
export const PRE_COMMIT: readonly JobState[] = [
  'NEW', 'AUTH_READY', 'TARGET_CONFIRMED', 'ASSETS_READY', 'PLANNED', 'PLAN_VALIDATED', 'SNAPSHOTTED', 'STAGED',
  'PREVIEW_VALIDATED', 'AWAITING_APPROVAL', 'NEEDS_INPUT', 'PAUSED_AUTH', 'PAUSED_QUOTA', 'FAILED_SAFE',
];

const PAUSES: JobState[] = ['NEEDS_INPUT', 'PAUSED_AUTH', 'PAUSED_QUOTA', 'FAILED_SAFE', 'CANCELLED'];

export const TRANSITIONS: Record<JobState, readonly JobState[]> = {
  NEW: ['AUTH_READY', ...PAUSES],
  AUTH_READY: ['TARGET_CONFIRMED', ...PAUSES],
  TARGET_CONFIRMED: ['ASSETS_READY', ...PAUSES],
  ASSETS_READY: ['PLANNED', 'PLAN_VALIDATED', ...PAUSES],
  PLANNED: ['PLAN_VALIDATED', ...PAUSES],
  PLAN_VALIDATED: ['SNAPSHOTTED', 'PLANNED', ...PAUSES],
  SNAPSHOTTED: ['STAGED', ...PAUSES],
  STAGED: ['PREVIEW_VALIDATED', 'PLAN_VALIDATED', ...PAUSES],
  PREVIEW_VALIDATED: ['AWAITING_APPROVAL', 'PLAN_VALIDATED', ...PAUSES],
  AWAITING_APPROVAL: ['COMMITTING', 'PLAN_VALIDATED', ...PAUSES],
  COMMITTING: ['COMMITTED', 'COMMIT_UNKNOWN', 'FAILED_SAFE', 'AWAITING_APPROVAL'],
  COMMITTED: ['VERIFYING'],
  VERIFYING: ['VERIFIED', 'VERIFICATION_FAILED', 'COMMIT_UNKNOWN'],
  VERIFIED: ['ROLLBACK_PENDING'],
  // Recovery: from an unknown commit, readback decides; never a blind second save.
  COMMIT_UNKNOWN: ['COMMITTED', 'AWAITING_APPROVAL', 'COMMIT_UNKNOWN'],
  VERIFICATION_FAILED: ['ROLLBACK_PENDING', 'VERIFYING'],
  ROLLBACK_PENDING: ['ROLLED_BACK', 'ROLLBACK_PENDING', 'VERIFICATION_FAILED'],
  ROLLED_BACK: [],
  NEEDS_INPUT: ['ASSETS_READY', 'PLANNED', 'PLAN_VALIDATED', 'PREVIEW_VALIDATED', 'TARGET_CONFIRMED', 'AUTH_READY', 'FAILED_SAFE', 'CANCELLED', 'NEEDS_INPUT'],
  PAUSED_AUTH: ['AUTH_READY', 'NEW', 'CANCELLED', 'FAILED_SAFE'],
  PAUSED_QUOTA: ['ASSETS_READY', 'PLAN_VALIDATED', 'CANCELLED', 'FAILED_SAFE'],
  FAILED_SAFE: ['NEW', 'AUTH_READY', 'TARGET_CONFIRMED', 'ASSETS_READY', 'PLAN_VALIDATED', 'CANCELLED'],
  CANCELLED: [],
};

export interface JobTarget {
  origin: string;
  facilityId: string;
  facilityName: string;
  type: TemplateType;
  /** Invoice/receipt only. null = applies to any bill type (shown explicitly as "Any"). */
  billType: BillType | null;
  serviceId: string | null;
  intent: 'update' | 'create' | 'clone';
  /** Template to change (update) — fixed for the job. */
  templateId: string | null;
  /** Layout to start from for create/clone: a stored template id, or null for Chikitsa's default. */
  baseTemplateId: string | null;
  /** Name of the saved template. */
  name: string;
}

export interface StoredAssetRef { id: string; role: string; sha256: string; file: string; originalName: string; kind: string; width?: number; height?: number; pages?: number }

export interface JobEvent { at: string; state: JobState; message: string }

export interface Job {
  schemaVersion: typeof JOB_SCHEMA_VERSION;
  id: string;
  createdAt: string;
  updatedAt: string;
  state: JobState;
  /** State to return to after a pause (auth, quota, input). */
  resumeTo: JobState | null;
  live: boolean;
  target: JobTarget;
  instruction: string;
  /** Operator-confirmed facts the planner must respect. */
  confirmed: { paper?: { preset: string; orientation: string }; letterhead?: { heightMm: number } | null; headerFromSample?: boolean };
  identity: { name: string; lines: string[] } | null;
  assets: StoredAssetRef[];
  reference: { assetId: string; page: number; sanitized: { file: string; sha256: string } | null; approval: { sha256: string; basis: 'boxes' | 'blank-sample'; approvedAt: string } | null } | null;
  letterhead: { file: string; sha256: string; geometry: unknown; logoUseConfirmed: boolean } | null;
  plan: { plan: LayoutPlan; source: 'chatgpt' | 'operator' | 'recipe'; model: string | null; planHash: string; attempts: unknown[] } | null;
  pendingQuestions: { id: string; question: string; options: string[] }[];
  confirmationsNeeded: { path: string; field: string; meaning: string }[];
  confirmationsGiven: string[];
  /** Pre-mutation state of the target and of every active template in its scope. */
  before: { snapshotFile: string | null; revision: string | null; record: TemplateRecord | null; scopeRecords: TemplateRecord[] } | null;
  candidate: { file: string; hash: string; operations: unknown[]; unsupported: string[]; warnings: unknown[]; manifest: unknown } | null;
  /** The ChatGPT self-check already ran for this job (it runs once, after the first preview). */
  selfChecked?: boolean;
  preview: { hash: string; files: Record<string, string>; checks: unknown[]; passed: boolean; source: 'chikitsa' | 'local' } | null;
  approval: { hash: string; approvedAt: string; by: string } | null;
  commit: { idempotencyKey: string; startedAt: string; templateId: string | null; outcome: 'saved' | 'unknown' | 'not-saved' | null } | null;
  verification: { at: string; passed: boolean; checks: unknown[]; activeAfter: TemplateRecord[] } | null;
  rollback: { approvedAt: string; completedAt: string | null; outcome: string | null } | null;
  error: { code: string; message: string } | null;
  events: JobEvent[];
}
