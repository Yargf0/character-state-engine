import type { JsonValue, StableId } from './index.js';

export const OBSERVATION_V3_SCHEMA_VERSION = '3.0.9' as const;
export const PREDICATE_CATALOG_V3_VERSION = '3.0.9' as const;
export const CHARACTER_ENGINE_V3_BUNDLE_VERSION = '3.0.9' as const;

export type EvidenceAuthorV3 = 'user' | 'character' | 'system';
export type EvidenceEventKindV3 =
  | 'received' | 'edited' | 'deleted' | 'regenerated' | 'switched';

export interface EvidenceEventV3 {
  message_id: StableId;
  event_kind: EvidenceEventKindV3;
  author: EvidenceAuthorV3;
  text: string;
  chronological_index: number;
  replaces_message_id: StableId | null;
}

export interface EvidenceRefV3 {
  batch_id: StableId;
  span_id: StableId;
  message_id: StableId;
  start: number;
  end: number;
  quote: string;
  quote_hash: string;
}

export interface EvidenceSpanV3 extends EvidenceRefV3 {
  author: EvidenceAuthorV3;
  chronological_index: number;
  ordinal: number;
  style: 'narration' | 'dialogue' | 'ooc';
}

export type SubjectRefV3 =
  | { kind: 'actor'; actor_id: StableId }
  | { kind: 'scene'; scene_id: StableId }
  | { kind: 'third_party'; mention_id: StableId; label: string }
  | { kind: 'group'; actor_ids: StableId[] }
  | { kind: 'ambiguous'; candidate_refs: StableId[] };

export interface MentionRegistryEntryV3 {
  mention_id: StableId;
  span_id: StableId;
  start: number;
  end: number;
  quote: string;
  subject: SubjectRefV3;
  basis:
    | 'author_pronoun' | 'addressee_pronoun' | 'inclusive_plural'
    | 'third_person_pronoun' | 'resolved_coreference'
    | 'trusted_alias' | 'exact_ref' | 'speaker_anchor'
    | 'addressee_anchor' | 'third_party_name' | 'ambiguous_alias';
}

export interface ValueRegistryEntryV3 {
  value_id: StableId;
  span_id: StableId;
  start: number;
  end: number;
  quote: string;
  kind: 'entity' | 'quantity' | 'duration' | 'clock_time' | 'label';
  normalized_value: string | number;
}

export interface EvidenceBatchV3 {
  schema_version: typeof OBSERVATION_V3_SCHEMA_VERSION;
  batch_id: StableId;
  source_events: EvidenceEventV3[];
  spans: EvidenceSpanV3[];
  mentions: MentionRegistryEntryV3[];
  values: ValueRegistryEntryV3[];
  evidence_hash: string;
  created_at: string;
}

export type PredicateDomainV3 =
  | 'health' | 'inventory' | 'danger' | 'scene' | 'quest' | 'goal'
  | 'relationship' | 'emotion' | 'behavior' | 'memory';

export type PredicateTemporalShapeV3 = 'state' | 'process' | 'event';

export interface PredicateDefinitionV3 {
  predicate_id: string;
  domain: PredicateDomainV3;
  temporal_shape: PredicateTemporalShapeV3;
  argument_kinds: Array<ValueRegistryEntryV3['kind'] | 'mention'>;
  lifecycle_signal: string | null;
  concept_id: string | null;
  /** Observable inclusion rule shown to the extractor; never a lifecycle rule. */
  selection_rule?: string;
  /** Nearby meanings that must remain unsupported or use another predicate. */
  exclusions?: string[];
}

export interface PredicateCatalogV3 {
  catalog_version: typeof PREDICATE_CATALOG_V3_VERSION;
  predicates: PredicateDefinitionV3[];
}

export type PredicateId = string;

export interface PredicateRetrievalHintsV3 {
  predicate_id: PredicateId;
  aliases_en: string[];
  aliases_ru: string[];
  negative_aliases: string[];
}

export type PredicateCandidateMatchKindV3 =
  | 'exact_normalized_phrase'
  | 'all_alias_tokens_present'
  | 'token_overlap';

export interface CandidateDiagnosticV3 {
  code: 'candidate_scored' | 'retrieval_no_candidate';
  predicate_id: PredicateId | null;
  score: number;
  catalog_order: number | null;
  match_kind: PredicateCandidateMatchKindV3 | null;
  matched_alias: string | null;
  token_overlap: number;
  matched_negative_aliases: string[];
}

export interface SpanPredicateCandidatesV3 {
  span_id: StableId;
  predicate_ids: PredicateId[];
  retriever_version: string;
  diagnostics: CandidateDiagnosticV3[];
}

export type UnsupportedReasonV3 =
  | 'no_observable_fact' | 'out_of_scope' | 'ooc'
  | 'ambiguous' | 'unregistered_reference';

export type FactSelectionV3 = [
  predicate_id: string,
  subject_mention_id: StableId,
  argument_refs: StableId[],
];

export type SpanDecisionV3 =
  | ['unsupported', UnsupportedReasonV3]
  | ['facts', FactSelectionV3[]];

export interface ExtractionRecordV3 {
  schema_version: typeof OBSERVATION_V3_SCHEMA_VERSION;
  extraction_id: StableId;
  batch_id: StableId;
  catalog_version: typeof PREDICATE_CATALOG_V3_VERSION;
  prompt_version: string;
  parser_version: string;
  model: string;
  predicate_candidates: SpanPredicateCandidatesV3[];
  decisions: SpanDecisionV3[];
  raw_response: JsonValue;
  status: 'valid' | 'invalid';
  retry_of: StableId | null;
  issue_codes: string[];
  created_at: string;
}

export type ObservationPolarityV3 = 'affirmed' | 'negated' | 'unknown';
export type ObservationTemporalModeV3 =
  | 'current_state' | 'ongoing' | 'completed' | 'ended'
  | 'past' | 'future' | 'attempted' | 'interrupted' | 'unknown';
export type ObservationEpistemicModeV3 =
  | 'observed' | 'self_report' | 'direct_claim' | 'hearsay'
  | 'planned' | 'conditional' | 'hypothetical'
  | 'uncertain' | 'correction' | 'unknown';
export type ObservationStatusV3 =
  | 'accepted' | 'quarantined' | 'retracted' | 'superseded';

export interface ObservationRecordV3 {
  schema_version: typeof OBSERVATION_V3_SCHEMA_VERSION;
  observation_id: StableId;
  extraction_id: StableId;
  predicate_id: string;
  subject: SubjectRefV3;
  arguments: StableId[];
  polarity: ObservationPolarityV3;
  temporal_mode: ObservationTemporalModeV3;
  epistemic_mode: ObservationEpistemicModeV3;
  evidence_ref: EvidenceRefV3;
  status: ObservationStatusV3;
  supersedes_observation_ids: StableId[];
  issue_codes: string[];
}

export interface ObservationConflictV3 {
  conflict_id: StableId;
  observation_ids: StableId[];
  conflict_key: string;
  reason: 'opposite_polarity' | 'ambiguous_subject' | 'unknown_qualifier';
  status: 'open' | 'resolved';
}

export type HealthEpisodePhaseV3 =
  | 'active' | 'treating' | 'recovering' | 'resolved';

export interface HealthEpisodeV3 {
  episode_id: StableId;
  actor_id: StableId;
  concept_id: string;
  phase: HealthEpisodePhaseV3;
  opened_revision: number;
  resolved_revision: number | null;
  evidence_observation_ids: StableId[];
  provenance: 'observed' | 'legacy_import';
}

export type InventoryCustodyStatusV3 = 'held' | 'transferred' | 'lost' | 'destroyed';

export interface InventoryCustodyRecordV3 {
  record_id: StableId;
  item_id: StableId;
  actor_id: StableId;
  label: string;
  normalized_label: string;
  quantity: number;
  condition: string | null;
  status: InventoryCustodyStatusV3;
  opened_revision: number;
  closed_revision: number | null;
  counterparty: SubjectRefV3 | null;
  evidence_observation_ids: StableId[];
  provenance: 'observed' | 'legacy_import';
}

export interface SceneStateRecordV3 {
  record_id: StableId;
  location_id: StableId | null;
  location_label: string | null;
  clock_time: string | null;
  danger_active: boolean | null;
  danger_cause: string | null;
  updated_revision: number;
  evidence_observation_ids: StableId[];
  provenance: 'observed' | 'legacy_import';
}

export type QuestStatusV3 = 'available' | 'active' | 'completed' | 'failed';

export interface QuestRecordV3 {
  quest_id: StableId;
  title: string;
  normalized_title: string;
  status: QuestStatusV3;
  stage: string | null;
  opened_revision: number;
  updated_revision: number;
  evidence_observation_ids: StableId[];
  provenance: 'observed' | 'legacy_import';
}

export type GoalHorizonV3 = 'immediate' | 'interpersonal' | 'long_term';

export interface GoalRecordV3 {
  goal_id: StableId;
  actor_id: StableId;
  horizon: GoalHorizonV3;
  label: string;
  normalized_label: string;
  status: 'active' | 'abandoned';
  opened_revision: number;
  closed_revision: number | null;
  evidence_observation_ids: StableId[];
  provenance: 'observed' | 'legacy_import';
}

export interface RelationshipEventRecordV3 {
  event_id: StableId;
  actor_id: StableId;
  target_actor_id: StableId;
  kind: 'apology' | 'boundary_violation' | 'repair_action';
  observed_revision: number;
  evidence_observation_ids: StableId[];
  provenance: 'observed';
}

export interface EmotionObservationRecordV3 {
  emotion_id: StableId;
  actor_id: StableId;
  label: string;
  normalized_label: string;
  observed_revision: number;
  evidence_observation_ids: StableId[];
  provenance: 'observed';
}

export interface BehaviorObservationRecordV3 {
  behavior_id: StableId;
  actor_id: StableId;
  label: string;
  normalized_label: string;
  observed_revision: number;
  evidence_observation_ids: StableId[];
  provenance: 'observed';
}

export interface MemoryPolicyRecordV3 {
  memory_id: StableId;
  actor_id: StableId;
  content: string;
  normalized_content: string;
  status: 'proposed';
  policy: 'explicit_request_only';
  opened_revision: number;
  updated_revision: number;
  evidence_observation_ids: StableId[];
  provenance: 'observed';
}

export interface CharacterProjectionV3 {
  character_id: StableId;
  revision: number;
  health: { episodes: HealthEpisodeV3[] };
  inventory: { records: InventoryCustodyRecordV3[] };
  scene: { records: SceneStateRecordV3[] };
  quests: { records: QuestRecordV3[] };
  goals: { records: GoalRecordV3[] };
  relationship: { records: Array<RelationshipEventRecordV3 | JsonValue> };
  emotion: { records: Array<EmotionObservationRecordV3 | JsonValue> };
  behavior: { records: Array<BehaviorObservationRecordV3 | JsonValue> };
  memories: { records: Array<MemoryPolicyRecordV3 | JsonValue> };
}

export type HealthTransitionActionV3 =
  | { type: 'health_open_episode'; episode: HealthEpisodeV3 }
  | { type: 'health_set_phase'; episode_id: StableId; phase: Exclude<HealthEpisodePhaseV3, 'resolved'> }
  | { type: 'health_resolve_episode'; episode_id: StableId };

export type InventoryTransitionActionV3 =
  | { type: 'inventory_open_custody'; record: InventoryCustodyRecordV3 }
  | {
      type: 'inventory_close_custody';
      record_id: StableId;
      status: Exclude<InventoryCustodyStatusV3, 'held'>;
      counterparty: SubjectRefV3 | null;
    };

export type SceneTransitionActionV3 =
  | { type: 'scene_set_location'; location_id: StableId; location_label: string }
  | { type: 'scene_set_time'; clock_time: string }
  | { type: 'scene_advance_time'; minutes: number }
  | { type: 'scene_set_danger'; active: boolean; cause: string | null };

export type QuestTransitionActionV3 =
  | { type: 'quest_open'; quest: QuestRecordV3 }
  | { type: 'quest_set_status'; quest_id: StableId; status: Exclude<QuestStatusV3, 'available'> }
  | { type: 'quest_set_stage'; quest_id: StableId; stage: string };

export type GoalTransitionActionV3 =
  | { type: 'goal_open'; goal: GoalRecordV3 }
  | { type: 'goal_abandon'; goal_id: StableId };

export type RelationshipTransitionActionV3 =
  { type: 'relationship_record_event'; event: RelationshipEventRecordV3 };

export type EmotionTransitionActionV3 =
  { type: 'emotion_record_expression'; emotion: EmotionObservationRecordV3 };

export type BehaviorTransitionActionV3 =
  { type: 'behavior_record_observation'; behavior: BehaviorObservationRecordV3 };

export type MemoryTransitionActionV3 =
  | { type: 'memory_open_proposal'; memory: MemoryPolicyRecordV3 }
  | { type: 'memory_merge_duplicate'; memory_id: StableId; observation_id: StableId };

interface CanonicalTransitionBaseV3 {
  schema_version: typeof OBSERVATION_V3_SCHEMA_VERSION;
  transition_id: StableId;
  observation_ids: StableId[];
  rule_id: string;
  rule_version: string;
  pre_state_hash: string;
  idempotency_key: StableId;
  committed_revision: number | null;
}

export type CanonicalTransitionV3 = CanonicalTransitionBaseV3 & (
  | { domain: 'health'; action: HealthTransitionActionV3 }
  | { domain: 'inventory'; action: InventoryTransitionActionV3 }
  | { domain: 'danger' | 'scene'; action: SceneTransitionActionV3 }
  | { domain: 'quest'; action: QuestTransitionActionV3 }
  | { domain: 'goal'; action: GoalTransitionActionV3 }
  | { domain: 'relationship'; action: RelationshipTransitionActionV3 }
  | { domain: 'emotion'; action: EmotionTransitionActionV3 }
  | { domain: 'behavior'; action: BehaviorTransitionActionV3 }
  | { domain: 'memory'; action: MemoryTransitionActionV3 }
);

export interface ProjectionCheckpointV3 {
  checkpoint_id: StableId;
  revision: number;
  projected_state: CharacterProjectionV3;
  state_hash: string;
  ledger_hash: string;
  created_at: string;
}

export interface ReviewEntryV3 {
  review_id: StableId;
  observation_ids: StableId[];
  reason: string;
  status: 'pending' | 'accepted' | 'rejected' | 'stale';
}

export interface CausalInvalidationV3 {
  invalidation_id: StableId;
  source_message_ids: StableId[];
  invalidated_observation_ids: StableId[];
  reason: 'edited' | 'deleted' | 'regenerated' | 'switched';
}

export interface EngineAggregateV3 {
  schema_version: typeof OBSERVATION_V3_SCHEMA_VERSION;
  instance_id: StableId;
  character_id: StableId;
  mode: 'shadow' | 'review' | 'canonical';
  head: ProjectionCheckpointV3;
  evidence_batches: EvidenceBatchV3[];
  extraction_records: ExtractionRecordV3[];
  observations: ObservationRecordV3[];
  conflicts: ObservationConflictV3[];
  transitions: CanonicalTransitionV3[];
  /** Evaluation IDs already consumed by the projection, including no-op evaluations. */
  projected_extraction_ids: StableId[];
  checkpoints: ProjectionCheckpointV3[];
  review_queue: ReviewEntryV3[];
  causal_invalidations: CausalInvalidationV3[];
}

export interface CharacterEngineBundleV3 {
  format: 'character-engine-observation-bundle';
  format_version: typeof CHARACTER_ENGINE_V3_BUNDLE_VERSION;
  exported_at: string;
  aggregate: EngineAggregateV3;
  bundle_hash: string;
}
