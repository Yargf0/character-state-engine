export const SCHEMA_VERSION = '2.0.0' as const;
/** Previous canonical versions are accepted only by the atomic 2.4 migrator. */
export const SUPPORTED_SCHEMA_VERSIONS = ['1.0.0', '1.1.0', '2.0.0'] as const;
/** Any canonical schema version still valid on read; new records use SCHEMA_VERSION. */
export type SchemaVersion = (typeof SUPPORTED_SCHEMA_VERSIONS)[number];
export const PROPOSAL_SCHEMA_VERSION = '1.4.0' as const;
export const EXPORT_FORMAT_VERSION = '2.1.0' as const;
export const COMMIT_REPLAY_FORMAT_VERSION = '1.0.0' as const;
export const RELATIONSHIP_ANALYSIS_JOB_VERSION = '1.0.0' as const;
export const RELATIONSHIP_EVIDENCE_LEDGER_VERSION = '1.0.0' as const;
export const RELATIONSHIP_EVENT_CATALOG_VERSION = '1.0.0' as const;
export const RELATIONSHIP_MODEL_VERSION = '2.1.0' as const;
export const RELATIONSHIP_DYNAMICS_VERSION = '1.0.0' as const;

export type StableId = string;
export type DecisionAuthority =
  | 'automatic'
  | 'user_confirmed'
  | 'manual_author'
  | 'trusted_package'
  | 'migration';
export type ConfidenceBand = 'auto_commit' | 'review' | 'reject';
export type EvaluatorMemoryType = 'episodic' | 'semantic_proposal';
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface CharacterCore {
  schema_version: SchemaVersion;
  character_id: StableId;
  identity: Record<string, JsonValue>;
  central_drive: JsonValue;
  psychological_engine: Record<string, JsonValue>;
  values: JsonValue[];
  fears: JsonValue[];
  contradictions: JsonValue[];
  behavioral_expression: Record<string, JsonValue>;
  voice: Record<string, JsonValue>;
  agency: Record<string, JsonValue>;
  boundaries: JsonValue[];
}

export type RelationshipDeclaredStatus =
  | 'strangers'
  | 'acquaintances'
  | 'friends'
  | 'family'
  | 'dating'
  | 'partners'
  | 'spouses'
  | 'ex_partners'
  | 'rivals'
  | 'enemies'
  | 'allies'
  | 'custom';

export type RelationshipDimension =
  | 'warmth'
  | 'trust'
  | 'respect'
  | 'attachment'
  | 'emotional_intimacy'
  | 'physical_intimacy'
  | 'safety'
  | 'resentment';

export type RelationshipOptionalDimension =
  | 'romantic_attraction'
  | 'sexual_attraction'
  | 'dependency'
  | 'possessiveness'
  | 'power_balance';

export type RelationshipDimensionKey =
  | RelationshipDimension
  | RelationshipOptionalDimension;

/** The vocabulary understood reliably by small local models. */
export type RelationshipLevel =
  | 'unknown'
  | 'absent'
  | 'low'
  | 'moderate'
  | 'high'
  | 'very_high';

export interface RelationshipRangeValue {
  state: 'known' | 'unknown' | 'not_applicable';
  /** Null unless state=known. Canonical values are always inclusive 0..100. */
  min: number | null;
  max: number | null;
  confidence: number;
  level: RelationshipLevel;
  trend: 'decreasing' | 'stable' | 'increasing';
  /** Deterministic evidence delta; retained even while the value is unknown. */
  accumulated_delta: number;
  evidence_event_ids: StableId[];
}

export type RelationshipHistoryDepth =
  | 'unknown'
  | 'none'
  | 'recent'
  | 'established'
  | 'long_term';

export interface RelationshipHistoryAssessment {
  depth: RelationshipHistoryDepth;
  confidence: number;
  evidence_event_ids: StableId[];
}

export interface RelationshipConflictV2 {
  conflict_id: StableId;
  summary: string;
  severity: 'low' | 'moderate' | 'high' | 'critical';
  status: 'active' | 'apology_only' | 'repair_in_progress' | 'resolved';
  repair_requirements: string[];
  evidence_event_ids: StableId[];
}

export interface RelationshipBoundaryV2 {
  boundary_id: StableId;
  summary: string;
  status: 'stated' | 'respected' | 'violated' | 'renegotiated';
  evidence_event_ids: StableId[];
}

export interface RelationshipPersonalityV2 {
  trust_rate: number;
  betrayal_sensitivity: number;
  forgiveness_rate: number;
  attachment_anxiety: number;
  attachment_avoidance: number;
  intimacy_need: number;
  autonomy_need: number;
  jealousy_tendency: number;
  control_tendency: number;
  care_preference: 'acts' | 'words' | 'time' | 'touch' | 'gifts' | 'mixed';
}

export interface RelationshipState {
  model_version: typeof RELATIONSHIP_MODEL_VERSION;
  declared_status: RelationshipDeclaredStatus;
  custom_status: string | null;
  status_confidence: number;
  status_evidence_event_ids: StableId[];
  status_source:
    | 'unknown'
    | 'explicit_fact'
    | 'model_proposal'
    | 'accepted_model_proposal'
    | 'manual';
  history_depth: RelationshipHistoryAssessment;
  dimensions: Record<RelationshipDimension, RelationshipRangeValue>;
  optional_dimensions: Record<
    RelationshipOptionalDimension,
    RelationshipRangeValue
  >;
  explicit_flags: Record<StableId, boolean>;
  flag_evidence_event_ids: StableId[];
  active_conflicts: RelationshipConflictV2[];
  boundaries: RelationshipBoundaryV2[];
  personality: RelationshipPersonalityV2;
  dimension_locks: Partial<
    Record<RelationshipDimensionKey, boolean>
  >;
  pinned_facts: Array<{
    fact_id: StableId;
    text: string;
    evidence_event_ids: StableId[];
  }>;
  dynamics: {
    version: typeof RELATIONSHIP_DYNAMICS_VERSION;
    novelty_counts: Record<string, number>;
    applied_event_ids: StableId[];
    /** Runtime operation idempotency; absent on states created before 1.7.2. */
    applied_operation_ids?: StableId[];
  };
}

export interface RelationshipSourceRef {
  message_id: StableId;
  swipe_id: string | null;
  content_hash: string;
  chronological_index: number;
  timestamp: string | null;
  chat_binding_id: StableId;
  role: 'user' | 'character';
  /** Bounded source excerpt for review UI; omitted by legacy records. */
  quote?: string;
}

export type RelationshipEvidenceStatus =
  | 'candidate'
  | 'accepted'
  | 'rejected'
  | 'edited'
  | 'invalidated';

export type RelationshipImpactStrength =
  | 'minor'
  | 'moderate'
  | 'major'
  | 'critical';

export type RelationshipImpactDirection =
  | 'increase'
  | 'decrease'
  | 'none';

export type RelationshipEventType =
  | 'trust_building'
  | 'respect_shown'
  | 'care_shown'
  | 'shared_vulnerability'
  | 'affection_expressed'
  | 'commitment_declared'
  | 'boundary_respected'
  | 'boundary_violated'
  | 'deception'
  | 'betrayal'
  | 'coercion'
  | 'hostility'
  | 'apology'
  | 'repair_action'
  | 'forgiveness'
  | 'reconciliation'
  | 'rivalry'
  | 'dependency_signal';

export interface RelationshipEvidenceImpact {
  metric: RelationshipDimensionKey;
  direction: RelationshipImpactDirection;
  strength: RelationshipImpactStrength;
}

export interface RelationshipEvidenceLink {
  kind:
    | 'duplicate_of'
    | 'contradicts'
    | 'repeats'
    | 'apologizes_for'
    | 'repairs'
    | 'forgives'
    | 'reconciles';
  event_id: StableId;
}

export interface RelationshipEvidenceEvent {
  ledger_version: typeof RELATIONSHIP_EVIDENCE_LEDGER_VERSION;
  catalog_version: typeof RELATIONSHIP_EVENT_CATALOG_VERSION;
  event_id: StableId;
  job_id: StableId;
  chunk_id: StableId;
  actor_id: StableId;
  target_id: StableId;
  event_type: RelationshipEventType;
  summary: string;
  psychological_meaning: string;
  significance: RelationshipImpactStrength;
  confidence: number;
  impacts: RelationshipEvidenceImpact[];
  novelty_key: string;
  source_refs: RelationshipSourceRef[];
  status: RelationshipEvidenceStatus;
  manual_reason: string | null;
  links: RelationshipEvidenceLink[];
  created_at: string;
  updated_at: string;
  accepted_revision: number | null;
}

export interface ProviderSnapshot {
  main_api: string;
  model: string | null;
  profile_id: string | null;
  context_size: number;
  supports_abort: boolean;
  captured_at: string;
}

export type RelationshipAnalysisJobStatus =
  | 'planned'
  | 'awaiting_confirmation'
  | 'running'
  | 'paused'
  | 'failed_partial'
  | 'completed_review'
  | 'applied'
  | 'cancelling'
  | 'cancelled'
  | 'stale';

export type RelationshipAnalysisChunkStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'stale';

export interface RelationshipAssessmentResult {
  levels: Record<RelationshipDimension, RelationshipLevel>;
  optional_levels: Record<RelationshipOptionalDimension, RelationshipLevel>;
  declared_status: RelationshipDeclaredStatus;
  custom_status: string | null;
  /** True only when the evaluator grounded the proposed status in explicit evidence. */
  status_explicit_evidence?: boolean;
  history_depth: RelationshipHistoryDepth;
  rationales: Record<RelationshipDimensionKey | 'status' | 'history_depth', string>;
  evidence_ids_by_field?: Record<string, StableId[]>;
  flags: {
    romantic_interest_acknowledged: boolean;
    major_unresolved_betrayal: boolean;
    shared_vulnerability: boolean;
  };
  summary: string;
  confidence: number;
  raw_levels: Record<RelationshipDimensionKey, string | null>;
  warning_codes: string[];
  response_hash: string;
  parser_version: string;
}

export interface RelationshipAnalysisChunk {
  chunk_id: StableId;
  index: number;
  source_refs: RelationshipSourceRef[];
  source_hash: string;
  cache_key: string;
  message_slices: Array<{
    message_id: StableId;
    start: number;
    end: number;
  }>;
  status: RelationshipAnalysisChunkStatus;
  attempts: number;
  summary: string | null;
  response_hash: string | null;
  evidence_events?: RelationshipEvidenceEvent[];
  error_code: string | null;
  started_at: string | null;
  completed_at: string | null;
}

export interface RelationshipAnalysisJob {
  schema_version: typeof RELATIONSHIP_ANALYSIS_JOB_VERSION;
  job_id: StableId;
  chat_binding_id: StableId;
  instance_id: StableId;
  character_id: StableId;
  base_revision: number;
  relationship_baseline: RelationshipState;
  status: RelationshipAnalysisJobStatus;
  created_at: string;
  updated_at: string;
  source_snapshot_hash: string;
  source_message_count: number;
  provider: ProviderSnapshot;
  prompt_version: string;
  parser_version: string;
  chunk_policy_version: string;
  request_cap: number;
  request_count: number;
  chunks: RelationshipAnalysisChunk[];
  result: RelationshipAssessmentResult | null;
  relationship_result?: RelationshipState;
  evidence_review_completed?: boolean;
  draft_id: StableId | null;
  diagnostics: {
    warning_codes: string[];
    last_error_code: string | null;
  };
}

export interface RuntimeState {
  schema_version: SchemaVersion;
  character_id: StableId;
  revision: number;
  last_processed_message_id: StableId | null;
  scene: {
    location_id: StableId;
    time: string;
    danger: string;
    danger_cause: string | null;
    present_character_ids: StableId[];
  };
  relationship: RelationshipState;
  emotion: {
    primary: string;
    secondary: string | null;
    intensity: 'none' | 'low' | 'moderate' | 'high' | 'overwhelming';
    cause: string | null;
    expires_after_turns: number | null;
  };
  behavior: {
    openness: 'none' | 'low' | 'moderate' | 'high' | 'overwhelming';
    initiative: 'none' | 'low' | 'moderate' | 'high' | 'overwhelming';
    approach: string;
    outward_style: string;
    hidden_impulse: string | null;
  };
  goals: {
    immediate: string | null;
    interpersonal: string | null;
    long_term: string | null;
  };
  working_state: Record<string, JsonValue>;
  arc: Record<string, JsonValue>;
  world: {
    flags: Record<string, JsonPrimitive>;
  };
  inventory: Array<{
    item_id: StableId;
    name: string;
    quantity: number;
    condition: string | null;
  }>;
  statuses: Array<{
    status_id: StableId;
    intensity: 'low' | 'moderate' | 'high' | 'critical';
    cause: string;
  }>;
  quests: Array<{
    quest_id: StableId;
    title: string;
    status: 'locked' | 'available' | 'active' | 'completed' | 'failed' | 'abandoned' | 'expired';
    stage: StableId;
  }>;
}

export type MemoryStatus =
  | 'proposed'
  | 'accepted'
  | 'disputed'
  | 'rejected'
  | 'superseded'
  | 'active'
  | 'consolidated'
  | 'archived'
  | 'invalidated';

export type EvaluatorMemoryStatus = Exclude<
  MemoryStatus,
  'superseded' | 'archived' | 'invalidated'
>;

export interface MemoryEntry {
  schema_version: SchemaVersion;
  memory_id: StableId;
  character_id: StableId;
  memory_type: 'episodic' | 'semantic' | 'canonical';
  status: MemoryStatus;
  participants: StableId[];
  event: string;
  emotional_meaning: string | null;
  consequence: string | null;
  knowledge_scope: Record<StableId, 'full' | 'partial' | 'rumor' | 'unknown'>;
  importance: 'low' | 'medium' | 'high' | 'critical';
  salience: number;
  recall_cues: string[];
  source_event_ids: StableId[];
  occurred_at: {
    message_id: StableId;
    world_time: string | null;
  };
  created_revision: number;
  last_recalled_revision: number | null;
  recall_count: number;
  supersedes: StableId[];
  retention?: import('./retrieval.js').MemoryRetention;
  alias_terms?: string[];
  superseded_by?: StableId | null;
  campaign_id?: StableId | null;
  branch_id?: StableId | null;
  provenance?: {
    authority: 'manual_author' | 'trusted_package' | 'migration';
    source: string;
  };
}

interface OperationBase<TName extends string, TPayload> {
  operation_id: StableId;
  op: TName;
  source_event_id: StableId;
  reason: string;
  evidence_message_ids: StableId[];
  confidence: number;
  payload: TPayload;
  /**
   * 1.5.2 group addressing (additive, optional). Solo path leaves both unset.
   * `actor_id` — whose per-actor state the operation mutates (default: the
   * turn's speaker, filled by the trusted binder — never the model).
   * `target_actor_id` — the other side of a relationship operation
   * (default: {@link ACTOR_USER}). The binder validates both against the
   * present-actor set; the model MUST NOT be trusted to set them.
   */
  actor_id?: StableId;
  target_actor_id?: StableId;
}

export type Operation =
  | OperationBase<'add_relationship_delta', {
      scale: RelationshipDimensionKey;
      delta: number;
      novelty_key: StableId;
    }>
  | OperationBase<'set_emotion', {
      primary: string;
      secondary: string | null;
      intensity: RuntimeState['emotion']['intensity'];
      cause: string | null;
      expires_after_turns: number | null;
    }>
  | OperationBase<'set_goal', {
      horizon: keyof RuntimeState['goals'];
      goal: string | null;
    }>
  | OperationBase<'set_behavior', {
      openness: RuntimeState['behavior']['openness'];
      initiative: RuntimeState['behavior']['initiative'];
      approach: string;
      outward_style: string;
    }>
  | OperationBase<'set_relationship_flag', {
      flag_id: StableId;
      value: boolean;
    }>
  | OperationBase<'set_relationship_status', {
      declared_status: RelationshipDeclaredStatus;
      custom_status: string | null;
    }>
  | OperationBase<'set_location', { location_id: StableId }>
  | OperationBase<'set_time', { time: string }>
  | OperationBase<'advance_time', { minutes: number }>
  | OperationBase<'set_scene_danger', {
      danger: string;
      danger_cause: string | null;
    }>
  | OperationBase<'set_world_flag', { flag_id: StableId; value: JsonPrimitive }>
  | OperationBase<'add_item', {
      item_id: StableId;
      name: string;
      quantity: number;
      condition: string | null;
    }>
  | OperationBase<'remove_item', { item_id: StableId; quantity: number }>
  | OperationBase<'add_status', {
      status_id: StableId;
      intensity: RuntimeState['statuses'][number]['intensity'];
      cause: string;
    }>
  | OperationBase<'remove_status', { status_id: StableId }>
  | OperationBase<'start_quest', { quest_id: StableId; title: string; stage: StableId }>
  | OperationBase<'advance_quest', { quest_id: StableId; stage: StableId }>
  | OperationBase<'complete_quest', { quest_id: StableId }>
  | OperationBase<'fail_quest', { quest_id: StableId }>
  | OperationBase<'create_memory', {
      memory_type: EvaluatorMemoryType;
      participants: StableId[];
      event: string;
      emotional_meaning: string | null;
      consequence: string | null;
      importance: MemoryEntry['importance'];
      recall_cues: string[];
      knowledge_scope: MemoryEntry['knowledge_scope'];
    }>
  | OperationBase<'update_memory', {
      memory_id: StableId;
      status: EvaluatorMemoryStatus;
      consequence: string | null;
      recall_cues: string[];
    }>;

export interface EventProposal {
  schema_version: typeof PROPOSAL_SCHEMA_VERSION;
  proposal_id: StableId;
  character_id: StableId;
  base_revision: number;
  source_message_ids: StableId[];
  events: Array<{
    event_id: StableId;
    event_type: StableId;
    summary: string;
    witnesses: StableId[];
    confidence: number;
  }>;
  operations: Operation[];
  /**
   * 1.7 Continuity Guard (аддитивно). Side-channel: разрывы непрерывности не
   * меняют canonical state и снимаются с proposal до движка
   * ({@link withoutContinuityViolations}).
   */
  continuity_violations?: import('./continuity.js').ContinuityViolation[];
}

export interface ProposalContext {
  expectedCharacterId: StableId;
  expectedBaseRevision: number;
  expectedSourceMessageIds: StableId[];
  expectedAssistantMessageId: StableId;
  /** Additive batch field; legacy drafts fall back to expectedAssistantMessageId. */
  expectedAssistantMessageIds?: StableId[];
  /** Trusted recovery path for an opening assistant message with no user turn. */
  allowAssistantOnlySource?: boolean;
  /**
   * Explicit user repair: keep a valid proposal in review even when confidence
   * would normally auto-commit. This never bypasses validation.
   */
  forceReview?: boolean;
  /** Trusted host metadata used to preserve an explicitly approved decision. */
  sourceContentHashes?: Record<StableId, string>;
  chronologicalIndex?: number;
}

export interface ValidatedTransaction {
  schema_version: SchemaVersion;
  transaction_id: StableId;
  proposal_id: StableId;
  character_id: StableId;
  base_revision: number;
  source_message_id: StableId;
  source_message_ids: StableId[];
  assistant_message_ids?: StableId[];
  events: EventProposal['events'];
  event_id: StableId;
  event_type: StableId;
  policy: 'all_or_nothing';
  operations: Operation[];
  created_at: string;
}

export interface ValidationIssue {
  code: string;
  path: string;
  message: string;
  operation_id?: StableId;
}

export interface ValidationReport {
  valid: boolean;
  confidence_band: ConfidenceBand;
  minimum_confidence: number;
  issues: ValidationIssue[];
  transaction?: ValidatedTransaction;
}

export interface Checkpoint {
  checkpoint_id: StableId;
  instance_id: StableId;
  revision: number;
  state: RuntimeState;
  memories: Record<StableId, MemoryEntry>;
  state_hash: string;
  created_at: string;
}

export type CommitStatus = 'committed' | 'rejected' | 'rolled_back' | 'superseded';

export type CommitReplayPayload =
  | {
      format_version: typeof COMMIT_REPLAY_FORMAT_VERSION;
      kind: 'operations';
    }
  | {
      format_version: typeof COMMIT_REPLAY_FORMAT_VERSION;
      kind: 'relationship_replace';
      relationship: RelationshipState;
    }
  | {
      format_version: typeof COMMIT_REPLAY_FORMAT_VERSION;
      kind: 'memory_updates';
      updates: Record<StableId, MemoryEntry | null>;
    }
  | {
      format_version: typeof COMMIT_REPLAY_FORMAT_VERSION;
      kind: 'checkpoint_replace';
      state: RuntimeState;
      memories: Record<StableId, MemoryEntry>;
    };

export interface CommitRecord {
  record_id: StableId;
  instance_id: StableId;
  transaction_id: StableId;
  proposal_id: StableId;
  status: CommitStatus;
  revision_before: number;
  revision_after: number;
  state_hash_before: string;
  state_hash_after: string;
  checkpoint_before_id: StableId;
  checkpoint_after_id: StableId;
  source_message_ids: StableId[];
  event_ids?: StableId[];
  event_types?: StableId[];
  event_id: StableId;
  event_type: StableId;
  operations: Operation[];
  /**
   * Exact deterministic replay authority for this canonical revision.
   * Absent only on legacy records, whose non-empty operations remain replayable.
   */
  replay?: CommitReplayPayload;
  supersedes_record_ids: StableId[];
  recorded_at: string;
  /**
   * 1.8 Chat Backfill (additive, optional). Absent on every record written
   * before 1.8 and on ordinary live turns, which stay implicitly `live`.
   * Set to `backfill` on records produced by reconstructing an existing chat,
   * so Timeline can label them and a whole reconstruction can be rolled back
   * as one unit.
   */
  origin?: 'live' | 'backfill';
  /** Trusted commit-path classification. Never accepted from evaluator output. */
  decision_authority?: DecisionAuthority;
}

export type ProtectedDecisionAuthority = Exclude<
  DecisionAuthority,
  'automatic'
>;

export type ProtectedDecisionSource =
  | 'review_approval'
  | 'manual_memory'
  | 'memory_maintenance'
  | 'relationship_editor'
  | 'opening_card'
  | 'trusted_package'
  | 'migration'
  | 'legacy_inference';

export interface ProtectedDecisionBase {
  decision_id: StableId;
  authority: ProtectedDecisionAuthority;
  created_at: string;
  created_revision: number;
  source: ProtectedDecisionSource;
  source_message_ids: StableId[];
  source_content_hashes: Record<StableId, string>;
  anchor_assistant_message_id: StableId | null;
  chronological_index: number | null;
  status: 'active' | 'revoked' | 'conflict';
  character_id: StableId;
  actor_id?: StableId;
  target_actor_id?: StableId;
}

export interface ProtectedReplayOperation extends ProtectedDecisionBase {
  kind: 'replay_operation';
  payload: {
    event: EventProposal['events'][number];
    operation: Operation;
  };
}

export interface ProtectedMemorySnapshot extends ProtectedDecisionBase {
  kind: 'memory_snapshot';
  payload: { memory: MemoryEntry };
}

export interface ProtectedMemoryPatch extends ProtectedDecisionBase {
  kind: 'memory_patch';
  payload: {
    memory_id: StableId;
    deleted?: boolean;
    fields?: {
      status?: MemoryStatus;
      retention?: import('./retrieval.js').MemoryRetention;
      alias_terms?: string[];
      superseded_by?: StableId | null;
      supersedes?: StableId[];
      consequence?: string | null;
      recall_cues?: string[];
    };
  };
}

export type RelationshipProtectedPatch =
  | { field: 'declared_status'; value: Pick<RelationshipState, 'declared_status' | 'custom_status' | 'status_confidence' | 'status_source' | 'status_evidence_event_ids'> }
  | { field: 'history_depth'; value: RelationshipHistoryAssessment }
  | { field: 'dimension'; key: RelationshipDimensionKey; value: RelationshipRangeValue }
  | { field: 'explicit_flags'; value: RelationshipState['explicit_flags'] }
  | { field: 'dimension_locks'; value: RelationshipState['dimension_locks'] }
  | { field: 'pinned_facts'; value: RelationshipState['pinned_facts'] }
  | { field: 'personality'; value: RelationshipState['personality'] }
  | { field: 'active_conflicts'; value: RelationshipState['active_conflicts'] }
  | { field: 'boundaries'; value: RelationshipState['boundaries'] };

export interface ProtectedRelationshipPatch extends ProtectedDecisionBase {
  kind: 'relationship_patch';
  payload: { patches: RelationshipProtectedPatch[] };
}

export interface ProtectedTrustedBaseline extends ProtectedDecisionBase {
  kind: 'trusted_baseline';
  payload: { checkpoint_id: StableId };
}

export interface ProtectedLegacyResolution extends ProtectedDecisionBase {
  kind: 'legacy_resolution';
  payload: {
    record_id: StableId;
    resolution: 'preserve' | 'recalculate';
  };
}

export type ProtectedDecision =
  | ProtectedReplayOperation
  | ProtectedMemorySnapshot
  | ProtectedMemoryPatch
  | ProtectedRelationshipPatch
  | ProtectedTrustedBaseline
  | ProtectedLegacyResolution;

export type AuditRecordType =
  | 'evaluation'
  | 'validation'
  | 'commit'
  | 'review'
  | 'rollback'
  | 'error'
  | 'import'
  | 'migration'
  | 'relationship_assessment'
  | 'relationship_evidence'
  | 'relationship_editor'
  | 'maintenance'
  | 'group_migration';

export interface AuditRecord {
  audit_id: StableId;
  trace_id: StableId;
  record_type: AuditRecordType;
  timestamp: string;
  source_message_ids: StableId[];
  proposal_id: StableId | null;
  event_summary: string | null;
  confidence: number | null;
  validation_issues: ValidationIssue[];
  decision:
    | 'generated'
    | 'rejected'
    | 'waiting_review'
    | 'approved'
    | 'committed'
    | 'no_change'
    | 'rolled_back'
    | 'failed'
    | 'imported'
    | 'migrated'
    | 'applied'
    | 'accepted';
  resulting_revision: number | null;
  details: Record<string, JsonPrimitive>;
}

export interface PendingReview {
  proposal: EventProposal;
  context: ProposalContext;
  status:
    | 'awaiting_review'
    | 'stale'
    | 'approved'
    | 'rejected'
    | 'commit_failed';
  issues: ValidationIssue[];
  created_at: string;
  updated_at: string;
}

export interface EngineAggregate {
  instance_id: StableId;
  bound_chat_id?: StableId;
  character_core: CharacterCore;
  head: Checkpoint;
  checkpoints: Checkpoint[];
  records: CommitRecord[];
  pending: PendingReview[];
  processed_message_ids: StableId[];
  processed_proposal_ids?: StableId[];
  processed_event_ids?: StableId[];
  divergent_since_message_id: StableId | null;
  audit?: AuditRecord[];
  recall_telemetry?: Record<
    StableId,
    {
      last_recalled_revision: number;
      recall_count: number;
    }
  >;
  /** Trusted, bounded sidecar used only for deterministic rebuild replay. */
  protected_decisions?: ProtectedDecision[];
}

export interface ExportBundle {
  format: 'character-engine-export';
  format_version: '1.0.0' | '1.2.0' | '2.0.0' | typeof EXPORT_FORMAT_VERSION;
  exported_at: string;
  payload: EngineAggregate;
  payload_hash: string;
  /**
   * 1.5.3 — optional group binding record. Absent on solo exports (backward
   * compatible: 1.0/1.2 bundles have no group section and import unchanged).
   */
  group_payload?: import('./multiactor.js').GroupAggregate;
}

export type OperationName = (typeof OPERATION_NAMES)[number];

export interface EventDefinition {
  id: StableId;
  significance: 'none' | 'ordinary' | 'meaningful' | 'major';
  allowedOperations: OperationName[];
  requiredOperations?: OperationName[];
  requiredWitnesses?: StableId[];
  maxRelationshipDelta: number;
  baseRelationshipEffects?: Partial<Record<RelationshipDimensionKey, number>>;
}

export interface DomainRulesConfig {
  events: EventDefinition[];
  declaredWorldFlags: StableId[];
  declaredRelationshipFlags: StableId[];
  locationTransitions: Record<StableId, StableId[]>;
  unknownLocationPolicy: 'reject' | 'allow_dynamic';
  questTransitions: Record<
    StableId,
    Record<StableId, StableId[]>
  >;
  unknownQuestStagePolicy: 'reject' | 'allow_dynamic';
  relationshipModifiers: {
    positive: number;
    negative: number;
  };
}

export interface PromptBudgetConfig {
  totalTokens: number;
  core: number;
  behavior: number;
  scene: number;
  presentEntities: number;
  inventory: number;
  statuses: number;
  quests: number;
  worldFlags: number;
  memories: number;
  continuity: number;
}

export interface RelationshipConfig {
  schema_version: SchemaVersion;
  config_id: StableId;
  level_ranges: Record<Exclude<RelationshipLevel, 'unknown'>, {
    min: number;
    max: number;
  }>;
  status_guidance: Partial<Record<RelationshipDeclaredStatus, string>>;
}

export interface StorageSaveOptions {
  /** If provided, compare with the stored head revision atomically before saving. */
  expectedRevision?: number;
}

export interface StorageAdapter {
  load(instanceId: StableId): Promise<EngineAggregate | null>;
  /** Legacy adapters may ignore the options. */
  save(aggregate: EngineAggregate, options?: StorageSaveOptions): Promise<void>;
  /** Called before a breaking atomic migration; adapters should retain one recoverable copy. */
  saveBackup?(instanceId: StableId, aggregate: EngineAggregate): Promise<void>;
  /** Persist a named pre-restore backup; the engine reads it back before replacement. */
  saveVerifiedBackup?(instanceId: StableId, aggregate: EngineAggregate): Promise<StableId>;
  loadBackup?(backupId: StableId): Promise<EngineAggregate | null>;
  remove(instanceId: StableId): Promise<void>;
  list(): Promise<StableId[]>;
}

export interface RelationshipAnalysisJobStorageAdapter {
  loadRelationshipAnalysisJob(
    jobId: StableId,
  ): Promise<RelationshipAnalysisJob | null>;
  saveRelationshipAnalysisJob(job: RelationshipAnalysisJob): Promise<void>;
  listRelationshipAnalysisJobs(filter?: {
    chat_binding_id?: StableId;
    instance_id?: StableId;
    statuses?: RelationshipAnalysisJobStatus[];
  }): Promise<RelationshipAnalysisJob[]>;
  removeRelationshipAnalysisJob(jobId: StableId): Promise<void>;
}

export const CONFIDENCE_THRESHOLDS = Object.freeze({
  autoCommit: 0.65,
  review: 0.55,
});

/**
 * 1.6-UX S3 — domain-aware routing over the confidence bands (extends the 1.4.4
 * mixed-confidence partition policy). Applies only to the medium (`review`) and
 * high (`auto_commit`) bands; the low band always rejects — the low-confidence
 * safety threshold is never weakened. Absent policy = confidence-only (1.6.0).
 */
export interface ReviewRoutingPolicy {
  /** Ops promoted from the `review` band to auto-commit (safe, undo-first). */
  promoteToAutoCommit?: readonly string[];
  /** Ops demoted from the `auto_commit` band to `review` (Strict mode). */
  demoteToReview?: readonly string[];
}

export const OPERATION_NAMES = Object.freeze([
  'add_relationship_delta',
  'set_emotion',
  'set_goal',
  'set_behavior',
  'set_relationship_flag',
  'set_relationship_status',
  'set_location',
  'set_time',
  'advance_time',
  'set_scene_danger',
  'set_world_flag',
  'add_item',
  'remove_item',
  'add_status',
  'remove_status',
  'start_quest',
  'advance_quest',
  'complete_quest',
  'fail_quest',
  'create_memory',
  'update_memory',
] as const);

export {
  evaluatorStructuredOutputSchema,
  eventProposalOperationSchema,
  eventProposalSchema,
} from './proposal-schema.js';
export {
  EVALUATOR_MEMORY_EVENT_MAX_LENGTH,
  EVALUATOR_MEMORY_RECALL_CUE_MAX_LENGTH,
  EVALUATOR_MEMORY_RECALL_CUE_MIN_LENGTH,
  EVALUATOR_MEMORY_RECALL_CUES_MAX,
  EVALUATOR_MEMORY_STATUSES,
} from './proposal-constraints.js';
export * from './campaign.js';
export * from './integration.js';
export * from './retrieval.js';
export * from './trackers.js';
export * from './character-stats.js';
export * from './operational.js';
export * from './relationship-self-report.js';
export * from './multiactor.js';
export * from './continuity.js';
export * from './backfill.js';
export * from './observability.js';
export * from './digest.js';
export * from './knowledge.js';
export * from './temporal-graph.js';
export * from './observation-v3.js';
