import type { JsonValue, StableId } from './index.js';

export const OPERATIONAL_JOB_VERSION = '1.2.0' as const;

export type OperationalJobKind =
  | 'vector_rebuild'
  | 'relationship_analysis'
  | 'relationship_assessment'
  | 'relationship_self_report'
  | 'chat_backfill'
  | 'auto_backup'
  | 'consolidation'
  | 'cleanup'
  | 'narrative_digest';

export type OperationalJobStatus =
  | 'pending'
  | 'running'
  | 'parked'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'stale'
  | 'failed';

export interface OperationalJob {
  contract_version: typeof OPERATIONAL_JOB_VERSION;
  job_id: StableId;
  kind: OperationalJobKind;
  status: OperationalJobStatus;
  scope_fingerprint: string;
  input_hash: string;
  chat_binding_id: StableId | null;
  campaign_id: StableId | null;
  branch_id: StableId | null;
  character_instance_id: StableId | null;
  provider_key: string | null;
  phase: string;
  cursor: number;
  completed: number;
  total: number;
  request_count: number;
  request_cap: number;
  retry_count: number;
  retry_cap: number;
  payload: JsonValue;
  owner_tab_id: string | null;
  lease_expires_at: string | null;
  created_at: string;
  updated_at: string;
}
