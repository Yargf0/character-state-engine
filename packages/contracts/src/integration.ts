import type {
  JsonPrimitive,
  MemoryEntry,
  RuntimeState,
  CommitRecord,
  Checkpoint,
  PendingReview,
  AuditRecord,
  RelationshipState,
  StableId,
} from './index.js';

export const INTEGRATION_API_VERSION = '1.0.0' as const;
export const INTEGRATION_API_V2_VERSION = '2.0.0' as const;
export const EVENT_LEDGER_VERSION = '1.0.0' as const;
export const EXECUTION_TRACE_VERSION = '1.1.0' as const;
export const CONTEXT_BUILD_VERSION = '1.0.0' as const;
export const PROVIDER_CAPABILITY_RECORD_VERSION = '1.0.0' as const;

export interface MessageSourceRef {
  message_id: StableId;
  chat_binding_id: StableId;
  swipe_id: StableId | null;
  content_hash: string;
  chronological_index: number | null;
  timestamp: string | null;
  role: 'user' | 'character' | 'system' | null;
}

export interface EventScope {
  campaign_id: StableId | null;
  branch_id: StableId | null;
  scene_id: StableId | null;
  character_instance_ids: StableId[];
}

export type KnowledgeAcquisition =
  | 'direct'
  | 'told'
  | 'rumor'
  | 'inference'
  | 'false_belief';

export type EventSecrecy = 'public' | 'restricted' | 'secret';

export interface ObservedEvent {
  ledger_version: typeof EVENT_LEDGER_VERSION;
  event_id: StableId;
  identity_key: string;
  event_type: StableId;
  summary: string;
  scope: EventScope;
  actor_id: StableId | null;
  target_ids: StableId[];
  participant_ids: StableId[];
  witness_ids: StableId[];
  absent_character_ids: StableId[];
  secrecy: EventSecrecy;
  source_refs: MessageSourceRef[];
  confidence: number;
  created_at: string;
}

export interface KnowledgeTransfer {
  transfer_id: StableId;
  event_id: StableId | null;
  scope: EventScope;
  knower_id: StableId;
  source_character_id: StableId | null;
  acquisition: KnowledgeAcquisition;
  proposition: string;
  confidence: number;
  source_refs: MessageSourceRef[];
  created_revision: number;
  invalidated_at_revision: number | null;
  created_at: string;
}

export interface ProviderCapabilities {
  structured_output: boolean;
  abort: boolean;
  connection_profiles: boolean;
  token_counting: boolean;
  vector_insert: boolean;
  vector_query: boolean;
  vector_delete: boolean;
  vector_scores: boolean;
}

export type ExecutionTraceOutcome =
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'fallback';

export interface RedactedExecutionTrace {
  trace_version: typeof EXECUTION_TRACE_VERSION;
  trace_id: StableId;
  operation: StableId;
  provider_fingerprint: string;
  model_fingerprint: string | null;
  capability_snapshot: ProviderCapabilities;
  input_hash: string;
  response_hash: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number;
  queue_time_ms: number | null;
  retry_count: number;
  outcome: ExecutionTraceOutcome;
  diagnostic_codes: string[];
  parser_version: string | null;
  contract_version: string | null;
  parser_result: string | null;
  cache_used: boolean | null;
  created_at: string;
}

export interface ContextBuildRecord {
  contract_version: typeof CONTEXT_BUILD_VERSION;
  build_id: StableId;
  turn_key: string;
  generation_attempt_id: StableId;
  consumed_by_message_hash: string | null;
  chat_binding_id: StableId;
  campaign_id: StableId | null;
  branch_id: StableId | null;
  character_instance_id: StableId;
  canonical_revision: number;
  retrieval_snapshot_id: StableId;
  installed_prompt_hash: string;
  installed_prompt_tokens: number;
  prompt_budget: number;
  included_block_ids: string[];
  omitted_block_ids: string[];
  truncated_block_ids: string[];
  execution_trace_ids: StableId[];
  outcome: 'installed' | 'aborted' | 'failed';
  diagnostic_codes: string[];
  created_at: string;
  updated_at: string;
}

export type ProviderOperation =
  | 'turn_evaluator'
  | 'relationship'
  | 'campaign_handoff'
  | 'embedding'
  | 'health_probe';

export interface ProviderProfileKey {
  operation: ProviderOperation;
  backend_fingerprint: string;
  profile_fingerprint: string | null;
  model_fingerprint: string | null;
}

export interface ProviderCapabilityRecord {
  contract_version: typeof PROVIDER_CAPABILITY_RECORD_VERSION;
  capability_id: StableId;
  key: ProviderProfileKey;
  capabilities: ProviderCapabilities;
  probe_version: string;
  outcome: 'healthy' | 'degraded' | 'unavailable';
  diagnostic_codes: string[];
  probed_at: string;
  expires_at: string;
}

export interface BranchCharacterOverlay {
  overlay_id: StableId;
  campaign_id: StableId;
  branch_id: StableId;
  character_id: StableId;
  character_instance_id: StableId;
  base_character_revision: number;
  overlay_revision: number;
  relationship: RelationshipState;
  memories: Record<StableId, MemoryEntry>;
  state?: RuntimeState;
  checkpoints?: Checkpoint[];
  records?: CommitRecord[];
  pending?: PendingReview[];
  processed_message_ids?: StableId[];
  processed_proposal_ids?: StableId[];
  processed_event_ids?: StableId[];
  divergent_since_message_id?: StableId | null;
  audit?: AuditRecord[];
  applied_event_ids: StableId[];
  updated_at: string;
}

export interface CommittedEventNotification {
  event_id: StableId;
  identity_key: string;
  event_type: StableId;
  scope: EventScope;
  revision: number;
  committed_at: string;
}

export interface ReadOnlyIntegrationSnapshot {
  api_version: typeof INTEGRATION_API_VERSION;
  revision: number | null;
  active_campaign_id: StableId | null;
  active_branch_id: StableId | null;
  active_scene_id: StableId | null;
  redacted_state: Record<string, JsonPrimitive>;
}
