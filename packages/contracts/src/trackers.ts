import type {
  JsonPrimitive,
  JsonValue,
  StableId,
} from './index.js';
import type { MessageSourceRef } from './integration.js';

export const TRACKER_CONTRACT_VERSION = '1.0.0' as const;
export const TRACKER_TRIGGER_VERSION = '2.0.0' as const;

export type BuiltInTrackerKind =
  | 'inventory'
  | 'resource'
  | 'objective'
  | 'promise'
  | 'debt'
  | 'unresolved_thread'
  | 'world_clock'
  | 'constraint';

export type TrackerStatus =
  | 'planned'
  | 'active'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'expired'
  | 'abandoned';

export interface TrackerPromptField {
  path: string;
  label: string;
}

export interface TrackerTemplate {
  contract_version: typeof TRACKER_CONTRACT_VERSION;
  template_id: StableId;
  name: string;
  kind: BuiltInTrackerKind | 'custom';
  schema: Record<string, JsonValue> | boolean;
  prompt_fields: TrackerPromptField[];
  schema_hash: string;
  source: 'built_in' | 'manual' | 'imported';
  created_at: string;
  updated_at: string;
}

export interface CampaignTracker {
  contract_version: typeof TRACKER_CONTRACT_VERSION;
  tracker_id: StableId;
  template_id: StableId;
  campaign_id: StableId;
  branch_id: StableId;
  kind: BuiltInTrackerKind | 'custom';
  title: string;
  status: TrackerStatus;
  owner_id: StableId | null;
  participant_ids: StableId[];
  parent_tracker_id: StableId | null;
  prerequisite_tracker_ids: StableId[];
  data: JsonValue;
  source_event_ids: StableId[];
  source_refs: MessageSourceRef[];
  created_revision: number;
  updated_revision: number;
  created_at: string;
  updated_at: string;
}

export type TrackerPatchOperation =
  | { op: 'test'; path: string; value: JsonValue }
  | { op: 'add'; path: string; value: JsonValue }
  | { op: 'replace'; path: string; value: JsonValue }
  | { op: 'remove'; path: string };

export type TrackerTriggerComparison =
  | 'eq'
  | 'ne'
  | 'lt'
  | 'lte'
  | 'gt'
  | 'gte'
  | 'contains'
  | 'in';

export interface TrackerTriggerPredicate {
  path: string;
  comparison: TrackerTriggerComparison;
  value: JsonValue;
}

export type TrackerEventPredicatePath =
  | '/event_type'
  | '/actor_id'
  | '/target_ids'
  | '/participant_ids'
  | '/witness_ids'
  | '/secrecy'
  | '/scope/scene_id'
  | '/scope/character_instance_ids';

export interface TrackerEventPredicate extends TrackerTriggerPredicate {
  path: TrackerEventPredicatePath;
}

export interface TrackerTrigger {
  trigger_version?: typeof TRACKER_TRIGGER_VERSION;
  trigger_id: StableId;
  tracker_id: StableId;
  kind: 'manual' | 'event' | 'time';
  event_type: StableId | null;
  due_at: string | null;
  clock?: 'real_utc' | 'campaign_clock';
  predicates: TrackerTriggerPredicate[];
  event_predicates?: TrackerEventPredicate[];
  patch: TrackerPatchOperation[];
  enabled: boolean;
  last_fired_key: string | null;
  once?: boolean;
  cooldown_events?: number;
  max_fires?: number | null;
  fire_count?: number;
  last_fired_event_id?: StableId | null;
  last_evaluated_at?: string | null;
}

export interface TrackerTriggerEvaluation {
  matched: boolean;
  reason_codes: string[];
  inspected_paths: string[];
  trigger_key: string | null;
  predicate_results?: Array<{
    source: 'tracker' | 'event';
    path: string;
    matched: boolean;
    reason_code: string | null;
  }>;
}

export interface TrackerProposal {
  proposal_id: StableId;
  campaign_id: StableId;
  branch_id: StableId;
  base_revision: number;
  tracker_id: StableId;
  template_id: StableId;
  source: 'manual' | 'ai' | 'event_trigger' | 'time_trigger';
  trigger_id: StableId | null;
  trigger_key: string | null;
  before: CampaignTracker | null;
  after: CampaignTracker | null;
  trigger_before: TrackerTrigger | null;
  trigger_after: TrackerTrigger | null;
  patch: TrackerPatchOperation[];
  reason: string;
  source_event_ids: StableId[];
  source_refs: MessageSourceRef[];
  prompt_token_cost: number;
  warning_codes: string[];
  status: 'awaiting_review' | 'applied' | 'rejected' | 'stale' | 'failed';
  created_at: string;
  updated_at: string;
}

export interface TrackerAuditRecord {
  audit_id: StableId;
  proposal_id: StableId;
  campaign_id: StableId;
  branch_id: StableId;
  tracker_id: StableId;
  decision: 'applied' | 'rejected' | 'failed';
  revision_before: number;
  revision_after: number | null;
  before_hash: string | null;
  after_hash: string | null;
  reason: string;
  details: Record<string, JsonPrimitive>;
  recorded_at: string;
}
