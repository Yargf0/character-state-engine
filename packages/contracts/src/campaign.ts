import type {
  BranchCharacterOverlay,
  JsonPrimitive,
  KnowledgeTransfer,
  ObservedEvent,
  StableId,
  TrackerAuditRecord,
  TrackerProposal,
  TrackerTemplate,
  CampaignTracker,
  RelationshipState,
} from './index.js';

export const CAMPAIGN_SCHEMA_VERSION = '2.0.0' as const;
export const CAMPAIGN_EXPORT_FORMAT_VERSION = '3.1.0' as const;

export interface SourceRef {
  message_id: StableId;
  chat_binding_id: StableId;
  swipe_id: StableId | null;
  content_hash: string;
}

export interface SceneRange {
  start_message_id: StableId;
  end_message_id: StableId;
  start_index_snapshot: number;
  end_index_snapshot: number;
  source_fingerprint: string;
}

export interface CampaignParticipant {
  character_id: StableId;
  character_instance_id: StableId;
  display_name: string;
  joined_at: string;
}

export interface Campaign {
  schema_version: typeof CAMPAIGN_SCHEMA_VERSION;
  campaign_id: StableId;
  title: string;
  description: string | null;
  canonical_branch_id: StableId;
  participants: Record<StableId, CampaignParticipant>;
  created_at: string;
  updated_at: string;
}

export interface CampaignObjective {
  objective_id: StableId;
  parent_id: StableId | null;
  title: string;
  description: string;
  status:
    | 'locked'
    | 'available'
    | 'active'
    | 'completed'
    | 'failed'
    | 'abandoned';
  prerequisite_ids: StableId[];
  completion_policy: 'manual' | 'all_children' | 'validated_event';
  evidence_event_ids: StableId[];
}

export interface CampaignItem {
  item_id: StableId;
  name: string;
  condition: string | null;
  holdings: Record<StableId, number>;
}

export interface WorldFact {
  fact_id: StableId;
  proposition: string;
  subject_ids: StableId[];
  confidence: number;
  source_event_ids: StableId[];
  source_refs: SourceRef[];
  valid_from_revision: number;
  invalidated_at_revision: number | null;
}

export interface CharacterBelief {
  belief_id: StableId;
  fact_id: StableId | null;
  knower_id: StableId;
  proposition: string;
  epistemic_status:
    | 'confirmed'
    | 'partial'
    | 'rumor'
    | 'false_belief'
    | 'disputed'
    | 'unknown';
  confidence: number;
  source_event_ids: StableId[];
  source_refs: SourceRef[];
  valid_from_revision: number;
  invalidated_at_revision: number | null;
}

export interface UnresolvedThread {
  thread_id: StableId;
  title: string;
  description: string;
  status: 'open' | 'resolved' | 'expired';
  urgency: 'low' | 'medium' | 'high' | 'critical';
  participant_ids: StableId[];
  source_event_ids: StableId[];
  resolution_event_ids: StableId[];
}

export interface CampaignRuntimeState {
  schema_version: typeof CAMPAIGN_SCHEMA_VERSION;
  campaign_id: StableId;
  branch_id: StableId;
  revision: number;
  world: {
    flags: Record<StableId, JsonPrimitive>;
    locations: Record<StableId, string>;
  };
  objectives: Record<StableId, CampaignObjective>;
  items: Record<StableId, CampaignItem>;
  facts: Record<StableId, WorldFact>;
  beliefs: Record<StableId, CharacterBelief>;
  unresolved_threads: Record<StableId, UnresolvedThread>;
  trackers: Record<StableId, CampaignTracker>;
  tracker_triggers: Record<StableId, import('./trackers.js').TrackerTrigger>;
  latest_handoff_id: StableId | null;
}

export interface CampaignCheckpoint {
  checkpoint_id: StableId;
  campaign_id: StableId;
  branch_id: StableId;
  revision: number;
  state: CampaignRuntimeState;
  state_hash: string;
  created_at: string;
}

export type CampaignEvent = ObservedEvent;

interface CampaignOperationBase<TName extends string, TPayload> {
  operation_id: StableId;
  op: TName;
  source_event_id: StableId;
  reason: string;
  evidence_source_refs: SourceRef[];
  payload: TPayload;
}

export type CampaignOperation =
  | CampaignOperationBase<
      'set_campaign_flag',
      { flag_id: StableId; value: JsonPrimitive }
    >
  | CampaignOperationBase<
      'set_location_state',
      { location_id: StableId; state: string }
    >
  | CampaignOperationBase<
      'add_objective',
      { objective: CampaignObjective }
    >
  | CampaignOperationBase<
      'set_objective_status',
      {
        objective_id: StableId;
        status: CampaignObjective['status'];
      }
    >
  | CampaignOperationBase<
      'register_item',
      { item: CampaignItem }
    >
  | CampaignOperationBase<
      'transfer_item',
      {
        item_id: StableId;
        from_owner_id: StableId;
        to_owner_id: StableId;
        quantity: number;
      }
    >
  | CampaignOperationBase<
      'assert_world_fact',
      {
        fact_id: StableId;
        proposition: string;
        subject_ids: StableId[];
        confidence: number;
      }
    >
  | CampaignOperationBase<
      'invalidate_world_fact',
      { fact_id: StableId }
    >
  | CampaignOperationBase<
      'set_character_belief',
      {
        belief_id: StableId;
        fact_id: StableId | null;
        knower_id: StableId;
        proposition: string;
        epistemic_status: CharacterBelief['epistemic_status'];
        confidence: number;
      }
    >
  | CampaignOperationBase<
      'invalidate_character_belief',
      { belief_id: StableId }
    >
  | CampaignOperationBase<
      'create_unresolved_thread',
      {
        thread_id: StableId;
        title: string;
        description: string;
        urgency: UnresolvedThread['urgency'];
        participant_ids: StableId[];
      }
    >
  | CampaignOperationBase<
      'resolve_unresolved_thread',
      { thread_id: StableId }
    >
  | CampaignOperationBase<
      'expire_unresolved_thread',
      { thread_id: StableId }
    >;

export interface CampaignTransaction {
  schema_version: typeof CAMPAIGN_SCHEMA_VERSION;
  transaction_id: StableId;
  proposal_id: StableId;
  campaign_id: StableId;
  branch_id: StableId;
  scene_id: StableId;
  base_revision: number;
  events: CampaignEvent[];
  relationship_impacts: CampaignRelationshipImpact[];
  operations: CampaignOperation[];
  source_refs: SourceRef[];
  source_hash: string;
  created_at: string;
}

export interface CampaignRevisionRecordBase {
  record_id: StableId;
  campaign_id: StableId;
  branch_id: StableId;
  status: 'committed';
  revision_before: number;
  revision_after: number;
  state_hash_before: string;
  state_hash_after: string;
  checkpoint_before_id: StableId;
  checkpoint_after_id: StableId;
  recorded_at: string;
}

export interface CampaignHandoffCommitRecord extends CampaignRevisionRecordBase {
  record_type: 'handoff' | 'rollback';
  scene_id: StableId;
  handoff_id: StableId;
  rollback_of_record_id: StableId | null;
  transaction: CampaignTransaction;
}

export interface CampaignTrackerApplyRecord extends CampaignRevisionRecordBase {
  record_type: 'tracker_apply';
  tracker_proposal_id: StableId;
  tracker_audit_id: StableId;
  tracker_id: StableId;
  tracker_template_id: StableId;
}

export interface CampaignMigrationRecord extends CampaignRevisionRecordBase {
  record_type: 'migration';
  migration_id: StableId;
  migration_kind: 'legacy_trackers';
  source_schema_version: string;
  target_schema_version: typeof CAMPAIGN_SCHEMA_VERSION;
}

export type CampaignCommitRecord =
  | CampaignHandoffCommitRecord
  | CampaignTrackerApplyRecord
  | CampaignMigrationRecord;

export interface CampaignBranchAggregate {
  schema_version: typeof CAMPAIGN_SCHEMA_VERSION;
  campaign_id: StableId;
  branch_id: StableId;
  parent_branch_id: StableId | null;
  forked_from_revision: number;
  fork_checkpoint_id?: StableId | null;
  status: 'draft' | 'canonical' | 'superseded' | 'abandoned';
  head: CampaignCheckpoint;
  checkpoints: CampaignCheckpoint[];
  records: CampaignCommitRecord[];
  processed_proposal_ids: StableId[];
  processed_event_ids: StableId[];
  event_ids: StableId[];
  knowledge_transfer_ids: StableId[];
  overlay_ids: StableId[];
  divergent_since_handoff_id: StableId | null;
}

export interface ChatBinding {
  chat_binding_id: StableId;
  chat_id: string;
  campaign_id: StableId;
  branch_id: StableId;
  scene_id: StableId;
  character_id: StableId;
  character_instance_id: StableId;
  created_at: string;
  last_verified_at: string;
}

export interface SceneRuntimeState {
  location_id: StableId;
  present_character_ids: StableId[];
  immediate_danger: string | null;
  scene_goal: string | null;
}

export interface CampaignScene {
  scene_id: StableId;
  campaign_id: StableId;
  branch_id: StableId;
  chat_binding_id: StableId | null;
  title: string;
  objective_ids: StableId[];
  status:
    | 'planned'
    | 'active'
    | 'closed'
    | 'stale'
    | 'divergent'
    | 'abandoned';
  range: SceneRange | null;
  local_state: SceneRuntimeState;
  incoming_handoff_id: StableId | null;
  outgoing_handoff_id: StableId | null;
  started_at: string;
  closed_at: string | null;
}

export interface NextSceneSeed {
  suggested_title: string;
  location_id: StableId;
  present_character_ids: StableId[];
  immediate_objective_ids: StableId[];
  opening_context: string;
}

export interface CampaignRelationshipImpact {
  character_id: StableId;
  character_instance_id: StableId;
  event_ids: StableId[];
  base_revision: number;
  before: RelationshipState;
  after: RelationshipState;
  reason: string;
  /** Filled only after the impact is committed to canonical character state. */
  applied_revision: number | null;
  /** Filled only after the impact is committed to a draft branch overlay. */
  applied_overlay_revision: number | null;
}

export interface SceneHandoffProposal {
  schema_version: typeof CAMPAIGN_SCHEMA_VERSION;
  proposal_id: StableId;
  handoff_id: StableId;
  campaign_id: StableId;
  branch_id: StableId;
  scene_id: StableId;
  base_revision: number;
  source_refs: SourceRef[];
  source_hash: string;
  scene_summary: string;
  events: CampaignEvent[];
  relationship_impacts: CampaignRelationshipImpact[];
  operations: CampaignOperation[];
  next_scene_seed: NextSceneSeed;
}

export interface CampaignProposalContext {
  expected_campaign_id: StableId;
  expected_branch_id: StableId;
  expected_scene_id: StableId;
  expected_base_revision: number;
  expected_source_refs: SourceRef[];
  expected_source_hash: string;
}

export interface SceneHandoffRecord {
  schema_version: typeof CAMPAIGN_SCHEMA_VERSION;
  handoff_id: StableId;
  campaign_id: StableId;
  branch_id: StableId;
  scene_id: StableId;
  proposal: SceneHandoffProposal;
  status: 'committed' | 'rolled_back' | 'stale';
  committed_revision: number;
  committed_at: string;
  rolled_back_at: string | null;
}

export interface CampaignValidationIssue {
  code: string;
  path: string;
  message: string;
  operation_id?: StableId;
}

export interface CampaignValidationReport {
  valid: boolean;
  issues: CampaignValidationIssue[];
  transaction?: CampaignTransaction;
}

export interface CampaignExportBundle {
  format: 'character-engine-campaign-export';
  format_version: typeof CAMPAIGN_EXPORT_FORMAT_VERSION;
  exported_at: string;
  campaign: Campaign;
  branches: CampaignBranchAggregate[];
  scenes: CampaignScene[];
  handoffs: SceneHandoffRecord[];
  bindings: ChatBinding[];
  events: ObservedEvent[];
  knowledge_transfers: KnowledgeTransfer[];
  character_overlays: BranchCharacterOverlay[];
  tracker_templates: TrackerTemplate[];
  tracker_proposals: TrackerProposal[];
  tracker_audit: TrackerAuditRecord[];
  character_instances: import('./index.js').EngineAggregate[];
  payload_hash: string;
}

export interface CampaignSummary {
  campaign_id: StableId;
  title: string;
  canonical_branch_id: StableId;
  participant_count: number;
  updated_at: string;
}

export interface CampaignDiagnosticIssue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  entity_id: StableId | null;
}

export interface CampaignDiagnosticReport {
  campaign_id: StableId;
  branch_id: StableId;
  checked_at: string;
  valid: boolean;
  issues: CampaignDiagnosticIssue[];
  counts: {
    participants: number;
    scenes: number;
    bindings: number;
    handoffs: number;
    checkpoints: number;
    records: number;
  };
}

export interface CampaignStorageMutation {
  character_instances?: import('./index.js').EngineAggregate[];
  campaigns?: Campaign[];
  branches?: CampaignBranchAggregate[];
  scenes?: CampaignScene[];
  handoffs?: SceneHandoffRecord[];
  bindings?: ChatBinding[];
  events?: ObservedEvent[];
  knowledge_transfers?: KnowledgeTransfer[];
  character_overlays?: BranchCharacterOverlay[];
  tracker_templates?: TrackerTemplate[];
  tracker_proposals?: TrackerProposal[];
  tracker_audit?: TrackerAuditRecord[];
  remove_binding_ids?: StableId[];
  remove_branch_ids?: StableId[];
  remove_scene_ids?: StableId[];
  remove_handoff_ids?: StableId[];
  remove_event_ids?: StableId[];
  remove_knowledge_transfer_ids?: StableId[];
  remove_overlay_ids?: StableId[];
  remove_tracker_proposal_ids?: StableId[];
  remove_tracker_audit_ids?: StableId[];
}

export interface CampaignStorageAdapter {
  loadCharacterInstance(instanceId: StableId): Promise<import('./index.js').EngineAggregate | null>;
  loadCampaign(campaignId: StableId): Promise<Campaign | null>;
  listCampaigns(): Promise<CampaignSummary[]>;
  loadBranch(branchId: StableId): Promise<CampaignBranchAggregate | null>;
  listBranches(campaignId: StableId): Promise<CampaignBranchAggregate[]>;
  loadScene(sceneId: StableId): Promise<CampaignScene | null>;
  listScenes(campaignId: StableId): Promise<CampaignScene[]>;
  loadHandoff(handoffId: StableId): Promise<SceneHandoffRecord | null>;
  listHandoffs(campaignId: StableId): Promise<SceneHandoffRecord[]>;
  loadBinding(bindingId: StableId): Promise<ChatBinding | null>;
  loadBindingByChatId(chatId: string): Promise<ChatBinding | null>;
  listBindings(campaignId: StableId): Promise<ChatBinding[]>;
  loadEvent(eventId: StableId): Promise<ObservedEvent | null>;
  listEvents(campaignId: StableId, branchId?: StableId): Promise<ObservedEvent[]>;
  loadKnowledgeTransfer(transferId: StableId): Promise<KnowledgeTransfer | null>;
  listKnowledgeTransfers(
    campaignId: StableId,
    branchId?: StableId,
    knowerId?: StableId,
  ): Promise<KnowledgeTransfer[]>;
  loadCharacterOverlay(overlayId: StableId): Promise<BranchCharacterOverlay | null>;
  listCharacterOverlays(
    campaignId: StableId,
    branchId?: StableId,
  ): Promise<BranchCharacterOverlay[]>;
  loadTrackerTemplate(templateId: StableId): Promise<TrackerTemplate | null>;
  listTrackerTemplates(): Promise<TrackerTemplate[]>;
  loadTrackerProposal(proposalId: StableId): Promise<TrackerProposal | null>;
  listTrackerProposals(
    campaignId: StableId,
    branchId?: StableId,
  ): Promise<TrackerProposal[]>;
  listTrackerAudit(campaignId: StableId, branchId?: StableId): Promise<TrackerAuditRecord[]>;
  commit(mutation: CampaignStorageMutation): Promise<void>;
  removeCampaign(campaignId: StableId): Promise<void>;
}
