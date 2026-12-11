import {
  CAMPAIGN_SCHEMA_VERSION,
  SCHEMA_VERSION,
  type BranchCharacterOverlay,
  type AuditRecord,
  type Campaign,
  type CampaignBranchAggregate,
  type CampaignCheckpoint,
  type CampaignCommitRecord,
  type CampaignHandoffCommitRecord,
  type CampaignDiagnosticIssue,
  type CampaignDiagnosticReport,
  type CampaignParticipant,
  type CampaignProposalContext,
  type CampaignRuntimeState,
  type CampaignScene,
  type CampaignStorageAdapter,
  type CampaignSummary,
  type CampaignTransaction,
  type CampaignValidationReport,
  type ChatBinding,
  type Checkpoint,
  type EngineAggregate,
  type KnowledgeTransfer,
  type NextSceneSeed,
  type ObservedEvent,
  type SceneHandoffProposal,
  type SceneHandoffRecord,
  type SceneRange,
  type StableId,
  type TrackerProposal,
  type TrackerTemplate,
} from '@character-state-engine/contracts';
import { deepClone, sha256, stableId } from '../utils.js';
import {
  createKnowledgeTransfer,
  directKnowledgeForWitnesses,
} from '../event-ledger.js';
import {
  applyCampaignTransaction,
  assertCampaignInvariants,
} from './reducer.js';
import { validateSceneHandoffProposal } from './validator.js';
import { CampaignTrackerEngine } from './tracker-engine.js';
import {
  buildEpistemicTriggerEvents,
  deriveEpistemicReveals,
  type EpistemicRevealTransition,
} from './epistemic-snapshot.js';

function isHandoffCommitRecord(
  record: CampaignCommitRecord,
): record is CampaignHandoffCommitRecord {
  return record.record_type === 'handoff' || record.record_type === 'rollback';
}

export interface CampaignParticipantInput {
  character_id: StableId;
  character_instance_id: StableId;
  display_name: string;
}

export interface CampaignBindingInput extends CampaignParticipantInput {
  chat_id: string;
  chat_binding_id: StableId;
}

export interface CreateCampaignInput extends CampaignBindingInput {
  title: string;
  description?: string | null;
  scene_title?: string;
  location_id?: StableId;
}

export interface CampaignSnapshot {
  campaign: Campaign;
  branch: CampaignBranchAggregate;
  branches: CampaignBranchAggregate[];
  scenes: CampaignScene[];
  handoffs: SceneHandoffRecord[];
  bindings: ChatBinding[];
  events: ObservedEvent[];
  knowledge_transfers: KnowledgeTransfer[];
  character_overlays: BranchCharacterOverlay[];
  tracker_templates: TrackerTemplate[];
  tracker_proposals: TrackerProposal[];
}

export interface ForkCampaignInput {
  parent_branch_id?: StableId;
  checkpoint_id: StableId;
  character_overlays: BranchCharacterOverlay[];
  title?: string;
}

export interface BranchComparison {
  campaign_id: StableId;
  left_branch_id: StableId;
  right_branch_id: StableId;
  fork_checkpoint_id: StableId | null;
  revision_delta: number;
  left_revision: number;
  right_revision: number;
  left_state_hash: string;
  right_state_hash: string;
  left_projection_hash: string;
  right_projection_hash: string;
  state_changes: Array<{ path: string; left: unknown; right: unknown }>;
  shared_event_ids: StableId[];
  left_only_event_ids: StableId[];
  right_only_event_ids: StableId[];
  relationship_conflicts: StableId[];
  storage_bytes: { left: number; right: number };
}

export interface BranchCleanupPreview {
  branch_id: StableId;
  removable: boolean;
  blocking_branch_ids: StableId[];
  remove_counts: {
    scenes: number;
    handoffs: number;
    bindings: number;
    events: number;
    knowledge_transfers: number;
    overlays: number;
  };
}

function jsonDiff(
  left: unknown,
  right: unknown,
  path = '',
  output: Array<{ path: string; left: unknown; right: unknown }> = [],
): Array<{ path: string; left: unknown; right: unknown }> {
  if (JSON.stringify(left) === JSON.stringify(right)) return output;
  if (
    left && right && typeof left === 'object' && typeof right === 'object' &&
    !Array.isArray(left) && !Array.isArray(right)
  ) {
    const keys = new Set([
      ...Object.keys(left as Record<string, unknown>),
      ...Object.keys(right as Record<string, unknown>),
    ]);
    for (const key of [...keys].sort()) {
      jsonDiff(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
        `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`,
        output,
      );
    }
    return output;
  }
  output.push({ path: path || '/', left: deepClone(left), right: deepClone(right) });
  return output;
}

export interface HandoffCommitResult {
  snapshot: CampaignSnapshot;
  report: CampaignValidationReport;
  next_scene: CampaignScene;
  record: CampaignCommitRecord;
  /** 1.8 derived transition; not persisted as a second source of truth. */
  epistemic_reveals: EpistemicRevealTransition[];
  /** Transient derived events for the existing reviewable tracker engine. */
  epistemic_trigger_events: ObservedEvent[];
}

export interface CampaignRollbackResult {
  snapshot: CampaignSnapshot;
  record: CampaignCommitRecord;
}

async function checkpoint(
  state: CampaignRuntimeState,
): Promise<CampaignCheckpoint> {
  const copy = deepClone(state);
  const stateHash = await sha256(copy);
  return {
    checkpoint_id: stableId(
      'campaign_checkpoint',
      `${state.campaign_id}_${state.branch_id}_${state.revision}_${stateHash}`,
    ),
    campaign_id: state.campaign_id,
    branch_id: state.branch_id,
    revision: state.revision,
    state: copy,
    state_hash: stateHash,
    created_at: new Date().toISOString(),
  };
}

function activeScene(
  scenes: CampaignScene[],
  bindingId?: StableId,
): CampaignScene | null {
  return (
    scenes.find(
      (scene) =>
        scene.status === 'active' &&
        (!bindingId || scene.chat_binding_id === bindingId),
    ) ?? null
  );
}

export class CampaignEngine {
  readonly trackerEngine: CampaignTrackerEngine;

  constructor(readonly storage: CampaignStorageAdapter) {
    this.trackerEngine = new CampaignTrackerEngine(storage);
  }

  async list(): Promise<CampaignSummary[]> {
    return this.storage.listCampaigns();
  }

  async load(campaignId: StableId): Promise<CampaignSnapshot | null> {
    const campaign = await this.storage.loadCampaign(campaignId);
    if (!campaign) return null;
    return this.loadBranchSnapshot(campaignId, campaign.canonical_branch_id);
  }

  async loadBranchSnapshot(
    campaignId: StableId,
    branchId: StableId,
  ): Promise<CampaignSnapshot | null> {
    const loadedCampaign = await this.storage.loadCampaign(campaignId);
    if (!loadedCampaign) return null;
    const branch = await this.trackerEngine.ensureBranchMigrated(campaignId, branchId);
    const campaign = deepClone(loadedCampaign);
    if (campaign.schema_version !== CAMPAIGN_SCHEMA_VERSION) {
      campaign.schema_version = CAMPAIGN_SCHEMA_VERSION;
      await this.storage.commit({ campaigns: [campaign] });
    }
    if (!branch || branch.campaign_id !== campaignId) throw new Error('CAMPAIGN_BRANCH_NOT_FOUND');
    const [branches, scenes, handoffs, bindings, events, knowledge, overlays, templates, proposals] = await Promise.all([
      this.storage.listBranches(campaignId),
      this.storage.listScenes(campaignId),
      this.storage.listHandoffs(campaignId),
      this.storage.listBindings(campaignId),
      this.storage.listEvents(campaignId),
      this.storage.listKnowledgeTransfers(campaignId),
      this.storage.listCharacterOverlays(campaignId, branchId),
      this.storage.listTrackerTemplates(),
      this.storage.listTrackerProposals(campaignId, branchId),
    ]);
    return {
      campaign,
      branch,
      branches,
      scenes: scenes.filter((value) => value.branch_id === branchId),
      handoffs: handoffs.filter((value) => value.branch_id === branchId),
      bindings: bindings.filter((value) => value.branch_id === branchId),
      events: events.filter((value) => branch.event_ids.includes(value.event_id)),
      knowledge_transfers: knowledge.filter((value) => branch.knowledge_transfer_ids.includes(value.transfer_id)),
      character_overlays: overlays,
      tracker_templates: templates,
      tracker_proposals: proposals,
    };
  }

  async loadByChatId(chatId: string): Promise<CampaignSnapshot | null> {
    const binding = await this.storage.loadBindingByChatId(chatId);
    return binding
      ? this.loadBranchSnapshot(binding.campaign_id, binding.branch_id)
      : null;
  }

  async create(input: CreateCampaignInput): Promise<CampaignSnapshot> {
    const title = input.title.trim();
    if (!title || title.length > 140) {
      throw new Error('CAMPAIGN_TITLE_INVALID');
    }
    if (await this.storage.loadBindingByChatId(input.chat_id)) {
      throw new Error('CHAT_ALREADY_BOUND_TO_CAMPAIGN');
    }
    const now = new Date().toISOString();
    const campaignId = stableId(
      'campaign',
      `${title}_${input.chat_binding_id}_${Date.now()}`,
    );
    const branchId = stableId('campaign_branch', `${campaignId}_canonical`);
    const sceneId = stableId('campaign_scene', `${campaignId}_initial`);
    const participant: CampaignParticipant = {
      character_id: input.character_id,
      character_instance_id: input.character_instance_id,
      display_name: input.display_name.trim().slice(0, 140) || input.character_id,
      joined_at: now,
    };
    const campaign: Campaign = {
      schema_version: CAMPAIGN_SCHEMA_VERSION,
      campaign_id: campaignId,
      title,
      description: input.description?.trim().slice(0, 2_000) || null,
      canonical_branch_id: branchId,
      participants: { [participant.character_id]: participant },
      created_at: now,
      updated_at: now,
    };
    const state: CampaignRuntimeState = {
      schema_version: CAMPAIGN_SCHEMA_VERSION,
      campaign_id: campaignId,
      branch_id: branchId,
      revision: 0,
      world: { flags: {}, locations: {} },
      objectives: {},
      items: {},
      facts: {},
      beliefs: {},
      unresolved_threads: {},
      trackers: {},
      tracker_triggers: {},
      latest_handoff_id: null,
    };
    const head = await checkpoint(state);
    const branch: CampaignBranchAggregate = {
      schema_version: CAMPAIGN_SCHEMA_VERSION,
      campaign_id: campaignId,
      branch_id: branchId,
      parent_branch_id: null,
      forked_from_revision: 0,
      fork_checkpoint_id: null,
      status: 'canonical',
      head,
      checkpoints: [head],
      records: [],
      processed_proposal_ids: [],
      processed_event_ids: [],
      event_ids: [],
      knowledge_transfer_ids: [],
      overlay_ids: [],
      divergent_since_handoff_id: null,
    };
    const scene: CampaignScene = {
      scene_id: sceneId,
      campaign_id: campaignId,
      branch_id: branchId,
      chat_binding_id: input.chat_binding_id,
      title: input.scene_title?.trim().slice(0, 140) || 'Scene 1',
      objective_ids: [],
      status: 'active',
      range: null,
      local_state: {
        location_id: input.location_id ?? 'unknown_location',
        present_character_ids: [input.character_id],
        immediate_danger: null,
        scene_goal: null,
      },
      incoming_handoff_id: null,
      outgoing_handoff_id: null,
      started_at: now,
      closed_at: null,
    };
    const binding: ChatBinding = {
      chat_binding_id: input.chat_binding_id,
      chat_id: input.chat_id,
      campaign_id: campaignId,
      branch_id: branchId,
      scene_id: sceneId,
      character_id: input.character_id,
      character_instance_id: input.character_instance_id,
      created_at: now,
      last_verified_at: now,
    };
    await this.storage.commit({
      campaigns: [campaign],
      branches: [branch],
      scenes: [scene],
      bindings: [binding],
    });
    return (await this.loadBranchSnapshot(campaignId, branchId))!;
  }

  async join(
    campaignId: StableId,
    input: CampaignBindingInput & {
      scene_title?: string;
      location_id?: StableId;
    },
  ): Promise<CampaignSnapshot> {
    const snapshot = await this.requireSnapshot(campaignId);
    if (await this.storage.loadBindingByChatId(input.chat_id)) {
      throw new Error('CHAT_ALREADY_BOUND_TO_CAMPAIGN');
    }
    const campaign = deepClone(snapshot.campaign);
    const existing = campaign.participants[input.character_id];
    if (
      existing &&
      existing.character_instance_id !== input.character_instance_id
    ) {
      throw new Error('CAMPAIGN_CHARACTER_INSTANCE_CONFLICT');
    }
    const now = new Date().toISOString();
    campaign.participants[input.character_id] = existing ?? {
      character_id: input.character_id,
      character_instance_id: input.character_instance_id,
      display_name: input.display_name.trim().slice(0, 140) || input.character_id,
      joined_at: now,
    };
    campaign.updated_at = now;
    const sceneId = stableId(
      'campaign_scene',
      `${campaignId}_${input.chat_binding_id}_${Date.now()}`,
    );
    const scene: CampaignScene = {
      scene_id: sceneId,
      campaign_id: campaignId,
      branch_id: campaign.canonical_branch_id,
      chat_binding_id: input.chat_binding_id,
      title: input.scene_title?.trim().slice(0, 140) || 'Joined scene',
      objective_ids: [],
      status: 'active',
      range: null,
      local_state: {
        location_id: input.location_id ?? 'unknown_location',
        present_character_ids: [input.character_id],
        immediate_danger: null,
        scene_goal: null,
      },
      incoming_handoff_id: snapshot.branch.head.state.latest_handoff_id,
      outgoing_handoff_id: null,
      started_at: now,
      closed_at: null,
    };
    const binding: ChatBinding = {
      chat_binding_id: input.chat_binding_id,
      chat_id: input.chat_id,
      campaign_id: campaignId,
      branch_id: campaign.canonical_branch_id,
      scene_id: sceneId,
      character_id: input.character_id,
      character_instance_id: input.character_instance_id,
      created_at: now,
      last_verified_at: now,
    };
    await this.storage.commit({
      campaigns: [campaign],
      scenes: [scene],
      bindings: [binding],
    });
    return (await this.load(campaignId))!;
  }

  async fork(
    campaignId: StableId,
    input: ForkCampaignInput,
  ): Promise<CampaignSnapshot> {
    const campaign = await this.storage.loadCampaign(campaignId);
    if (!campaign) throw new Error('CAMPAIGN_NOT_FOUND');
    const parentBranchId = input.parent_branch_id ?? campaign.canonical_branch_id;
    const parent = await this.requireBranchSnapshot(campaignId, parentBranchId);
    if (!['canonical', 'draft'].includes(parent.branch.status)) {
      throw new Error('CAMPAIGN_BRANCH_FORK_SOURCE_READ_ONLY');
    }
    if (parent.branches.length >= 12) throw new Error('CAMPAIGN_BRANCH_QUOTA_EXCEEDED');
    const sourceCheckpoint = parent.branch.checkpoints.find(
      (value) => value.checkpoint_id === input.checkpoint_id,
    );
    if (!sourceCheckpoint) throw new Error('CAMPAIGN_FORK_CHECKPOINT_MISSING');
    const now = new Date().toISOString();
    const branchId = stableId(
      'campaign_branch',
      `${campaignId}:${parentBranchId}:${sourceCheckpoint.checkpoint_id}:${Date.now()}:${crypto.randomUUID()}`,
    );
    const state = deepClone(sourceCheckpoint.state);
    state.schema_version = CAMPAIGN_SCHEMA_VERSION;
    state.branch_id = branchId;
    state.trackers ??= {};
    state.tracker_triggers ??= {};
    state.latest_handoff_id = null;
    for (const tracker of Object.values(state.trackers)) tracker.branch_id = branchId;
    const head = await checkpoint(state);
    const eventsAfterCheckpoint = new Set(
      parent.branch.records
        .filter(isHandoffCommitRecord)
        .filter((record) => record.revision_after > sourceCheckpoint.revision)
        .flatMap((record) => record.transaction.events.map((event) => event.event_id)),
    );
    const inheritedEventIds = parent.branch.event_ids.filter(
      (eventId) => !eventsAfterCheckpoint.has(eventId),
    );
    const inheritedKnowledgeIds = parent.knowledge_transfers
      .filter((transfer) => transfer.created_revision <= sourceCheckpoint.revision)
      .map((transfer) => transfer.transfer_id);
    const overlays = input.character_overlays.map((source) => {
      if (
        source.campaign_id !== campaignId ||
        source.branch_id !== parentBranchId
      ) {
        throw new Error('CAMPAIGN_FORK_OVERLAY_SCOPE_MISMATCH');
      }
      const state = source.state ? deepClone(source.state) : undefined;
      if (state) {
        state.revision = 0;
        state.relationship = deepClone(source.relationship);
        state.relationship = deepClone(source.relationship);
      }
      return {
        ...deepClone(source),
        overlay_id: stableId('branch_overlay', `${branchId}:${source.character_instance_id}`),
        branch_id: branchId,
        overlay_revision: 0,
        ...(state ? { state } : {}),
        checkpoints: [],
        records: [],
        pending: [],
        processed_message_ids: [],
        processed_proposal_ids: [],
        processed_event_ids: [],
        divergent_since_message_id: null,
        audit: [],
        memories: Object.fromEntries(
          Object.entries(source.memories).map(([id, memory]) => [id, {
            ...deepClone(memory),
            campaign_id: campaignId,
            branch_id: branchId,
          }]),
        ),
        updated_at: now,
      } satisfies BranchCharacterOverlay;
    });
    const branch: CampaignBranchAggregate = {
      schema_version: CAMPAIGN_SCHEMA_VERSION,
      campaign_id: campaignId,
      branch_id: branchId,
      parent_branch_id: parentBranchId,
      forked_from_revision: sourceCheckpoint.revision,
      fork_checkpoint_id: sourceCheckpoint.checkpoint_id,
      status: 'draft',
      head,
      checkpoints: [head],
      records: [],
      processed_proposal_ids: [],
      processed_event_ids: [...inheritedEventIds],
      event_ids: [...inheritedEventIds],
      knowledge_transfer_ids: [...inheritedKnowledgeIds],
      overlay_ids: overlays.map((value) => value.overlay_id),
      divergent_since_handoff_id: null,
    };
    const sourceScene = activeScene(parent.scenes) ?? parent.scenes.at(-1);
    const scene: CampaignScene = {
      scene_id: stableId('campaign_scene', `${branchId}:fork`),
      campaign_id: campaignId,
      branch_id: branchId,
      chat_binding_id: null,
      title: (input.title?.trim() || `Draft from revision ${sourceCheckpoint.revision}`).slice(0, 140),
      objective_ids: sourceScene ? [...sourceScene.objective_ids] : [],
      status: 'planned',
      range: null,
      local_state: sourceScene
        ? deepClone(sourceScene.local_state)
        : {
            location_id: 'unknown_location',
            present_character_ids: [],
            immediate_danger: null,
            scene_goal: null,
          },
      incoming_handoff_id: null,
      outgoing_handoff_id: null,
      started_at: now,
      closed_at: null,
    };
    await this.storage.commit({
      branches: [branch],
      scenes: [scene],
      character_overlays: overlays,
    });
    return (await this.loadBranchSnapshot(campaignId, branchId))!;
  }

  async attachDraftScene(
    campaignId: StableId,
    branchId: StableId,
    sceneId: StableId,
    input: CampaignBindingInput,
  ): Promise<CampaignSnapshot> {
    const snapshot = await this.requireBranchSnapshot(campaignId, branchId);
    if (snapshot.branch.status !== 'draft') throw new Error('CAMPAIGN_BRANCH_NOT_DRAFT');
    if (await this.storage.loadBindingByChatId(input.chat_id)) throw new Error('CHAT_ALREADY_BOUND_TO_CAMPAIGN');
    const source = snapshot.scenes.find((value) => value.scene_id === sceneId);
    if (!source || source.status !== 'planned' || source.chat_binding_id) {
      throw new Error('CAMPAIGN_PLANNED_SCENE_UNAVAILABLE');
    }
    const now = new Date().toISOString();
    const scene = deepClone(source);
    scene.status = 'active';
    scene.chat_binding_id = input.chat_binding_id;
    scene.started_at = now;
    if (!scene.local_state.present_character_ids.includes(input.character_id)) {
      scene.local_state.present_character_ids.push(input.character_id);
    }
    const binding: ChatBinding = {
      chat_binding_id: input.chat_binding_id,
      chat_id: input.chat_id,
      campaign_id: campaignId,
      branch_id: branchId,
      scene_id: sceneId,
      character_id: input.character_id,
      character_instance_id: input.character_instance_id,
      created_at: now,
      last_verified_at: now,
    };
    await this.storage.commit({ scenes: [scene], bindings: [binding] });
    return (await this.loadBranchSnapshot(campaignId, branchId))!;
  }

  async compareBranches(
    campaignId: StableId,
    leftBranchId: StableId,
    rightBranchId: StableId,
  ): Promise<BranchComparison> {
    const [left, right] = await Promise.all([
      this.requireBranchSnapshot(campaignId, leftBranchId),
      this.requireBranchSnapshot(campaignId, rightBranchId),
    ]);
    const leftEvents = new Set(left.branch.event_ids);
    const rightEvents = new Set(right.branch.event_ids);
    const leftOverlays = new Map(left.character_overlays.map((value) => [value.character_instance_id, value]));
    const rightOverlays = new Map(right.character_overlays.map((value) => [value.character_instance_id, value]));
    const relationshipConflicts = [...new Set([...leftOverlays.keys(), ...rightOverlays.keys()])]
      .filter((id) => JSON.stringify(leftOverlays.get(id)?.relationship) !== JSON.stringify(rightOverlays.get(id)?.relationship));
    const serializedLeft = JSON.stringify({ branch: left.branch, overlays: left.character_overlays });
    const serializedRight = JSON.stringify({ branch: right.branch, overlays: right.character_overlays });
    return {
      campaign_id: campaignId,
      left_branch_id: leftBranchId,
      right_branch_id: rightBranchId,
      fork_checkpoint_id:
        left.branch.parent_branch_id === rightBranchId
          ? left.branch.fork_checkpoint_id ?? null
          : right.branch.parent_branch_id === leftBranchId
            ? right.branch.fork_checkpoint_id ?? null
            : null,
      revision_delta: right.branch.head.revision - left.branch.head.revision,
      left_revision: left.branch.head.revision,
      right_revision: right.branch.head.revision,
      left_state_hash: left.branch.head.state_hash,
      right_state_hash: right.branch.head.state_hash,
      left_projection_hash: await sha256({
        branch: left.branch,
        character_overlays: left.character_overlays,
      }),
      right_projection_hash: await sha256({
        branch: right.branch,
        character_overlays: right.character_overlays,
      }),
      state_changes: jsonDiff(left.branch.head.state, right.branch.head.state).slice(0, 1_000),
      shared_event_ids: [...leftEvents].filter((id) => rightEvents.has(id)),
      left_only_event_ids: [...leftEvents].filter((id) => !rightEvents.has(id)),
      right_only_event_ids: [...rightEvents].filter((id) => !leftEvents.has(id)),
      relationship_conflicts: relationshipConflicts,
      storage_bytes: { left: serializedLeft.length, right: serializedRight.length },
    };
  }

  async abandonBranch(campaignId: StableId, branchId: StableId): Promise<CampaignSnapshot> {
    const snapshot = await this.requireBranchSnapshot(campaignId, branchId);
    if (snapshot.branch.status !== 'draft') throw new Error('CAMPAIGN_BRANCH_NOT_DRAFT');
    const branch = deepClone(snapshot.branch);
    branch.status = 'abandoned';
    const scenes = snapshot.scenes.map((source) => {
      const scene = deepClone(source);
      if (['planned', 'active'].includes(scene.status)) scene.status = 'abandoned';
      return scene;
    });
    await this.storage.commit({ branches: [branch], scenes });
    return (await this.loadBranchSnapshot(campaignId, branchId))!;
  }

  async promoteBranch(
    campaignId: StableId,
    branchId: StableId,
    currentCharacters: EngineAggregate[],
    review: BranchComparison,
  ): Promise<CampaignSnapshot> {
    const candidate = await this.requireBranchSnapshot(campaignId, branchId);
    if (candidate.branch.status !== 'draft') throw new Error('CAMPAIGN_BRANCH_NOT_DRAFT');
    const canonical = await this.requireBranchSnapshot(
      campaignId,
      candidate.campaign.canonical_branch_id,
    );
    if (
      review.campaign_id !== campaignId ||
      review.left_branch_id !== canonical.branch.branch_id ||
      review.right_branch_id !== branchId ||
      review.left_revision !== canonical.branch.head.revision ||
      review.right_revision !== candidate.branch.head.revision ||
      review.left_state_hash !== canonical.branch.head.state_hash ||
      review.right_state_hash !== candidate.branch.head.state_hash ||
      review.left_projection_hash !== await sha256({
        branch: canonical.branch,
        character_overlays: canonical.character_overlays,
      }) ||
      review.right_projection_hash !== await sha256({
        branch: candidate.branch,
        character_overlays: candidate.character_overlays,
      })
    ) {
      throw new Error('CAMPAIGN_BRANCH_REVIEW_STALE');
    }
    const characters = new Map(currentCharacters.map((value) => [value.instance_id, value]));
    const updatedCharacters: EngineAggregate[] = [];
    const now = new Date().toISOString();
    for (const overlay of candidate.character_overlays) {
      if ((overlay.pending ?? []).length > 0) {
        throw new Error('CAMPAIGN_PROMOTION_PENDING_CHARACTER_REVIEW');
      }
      if (overlay.divergent_since_message_id) {
        throw new Error('CAMPAIGN_PROMOTION_DIVERGENT_CHARACTER');
      }
      const source = characters.get(overlay.character_instance_id);
      if (!source) throw new Error('CAMPAIGN_PROMOTION_CHARACTER_MISSING');
      if (source.head.revision !== overlay.base_character_revision) {
        throw new Error('CAMPAIGN_PROMOTION_CHARACTER_STALE');
      }
      const aggregate = deepClone(source);
      const state = deepClone(aggregate.head.state);
      state.schema_version = SCHEMA_VERSION;
      state.revision += 1;
      const projectedState = overlay.state ?? state;
      for (const [key, value] of Object.entries(projectedState)) {
        if (key !== 'revision' && key !== 'schema_version') {
          (state as unknown as Record<string, unknown>)[key] = deepClone(value);
        }
      }
      state.relationship = deepClone(overlay.relationship);
      state.relationship = deepClone(overlay.relationship);
      const memories = deepClone(overlay.memories);
      const stateHash = await sha256({ state, memories });
      const after: Checkpoint = {
        checkpoint_id: stableId('cp_branch_promotion', `${aggregate.instance_id}:${state.revision}:${stateHash}`),
        instance_id: aggregate.instance_id,
        revision: state.revision,
        state,
        memories,
        state_hash: stateHash,
        created_at: now,
      };
      aggregate.head = after;
      aggregate.checkpoints.push(after);
      aggregate.processed_message_ids = [...new Set([
        ...aggregate.processed_message_ids,
        ...(overlay.processed_message_ids ?? []),
      ])];
      aggregate.processed_proposal_ids = [...new Set([
        ...(aggregate.processed_proposal_ids ?? []),
        ...(overlay.processed_proposal_ids ?? []),
      ])];
      aggregate.processed_event_ids = [...new Set([
        ...(aggregate.processed_event_ids ?? []),
        ...(overlay.processed_event_ids ?? []),
      ])];
      const audit: AuditRecord = {
        audit_id: stableId('audit_branch_promotion', `${branchId}:${aggregate.instance_id}:${state.revision}`),
        trace_id: stableId('trace_branch_promotion', `${branchId}:${aggregate.instance_id}`),
        record_type: 'maintenance',
        timestamp: now,
        source_message_ids: [],
        proposal_id: branchId,
        event_summary: 'Campaign branch promoted to canonical.',
        confidence: 1,
        validation_issues: [],
        decision: 'applied',
        resulting_revision: state.revision,
        details: {
          campaign_id: campaignId,
          branch_id: branchId,
          base_character_revision: overlay.base_character_revision,
          draft_record_count: overlay.records?.length ?? 0,
          draft_event_count: overlay.processed_event_ids?.length ?? 0,
        },
      };
      aggregate.audit = [...(aggregate.audit ?? []), audit];
      updatedCharacters.push(aggregate);
    }
    const campaign = deepClone(candidate.campaign);
    const newCanonical = deepClone(candidate.branch);
    const oldCanonical = deepClone(canonical.branch);
    newCanonical.status = 'canonical';
    oldCanonical.status = 'superseded';
    campaign.canonical_branch_id = branchId;
    campaign.updated_at = now;
    await this.storage.commit({
      campaigns: [campaign],
      branches: [oldCanonical, newCanonical],
      character_instances: updatedCharacters,
    });
    return (await this.loadBranchSnapshot(campaignId, branchId))!;
  }

  async previewBranchCleanup(
    campaignId: StableId,
    branchId: StableId,
  ): Promise<BranchCleanupPreview> {
    const snapshot = await this.requireBranchSnapshot(campaignId, branchId);
    const children = snapshot.branches.filter((value) => value.parent_branch_id === branchId);
    return {
      branch_id: branchId,
      removable:
        ['abandoned', 'superseded'].includes(snapshot.branch.status) &&
        children.length === 0,
      blocking_branch_ids: children.map((value) => value.branch_id),
      remove_counts: {
        scenes: snapshot.scenes.length,
        handoffs: snapshot.handoffs.length,
        bindings: snapshot.bindings.length,
        events: snapshot.branch.event_ids.length,
        knowledge_transfers: snapshot.branch.knowledge_transfer_ids.length,
        overlays: snapshot.branch.overlay_ids.length,
      },
    };
  }

  async cleanupBranch(campaignId: StableId, branchId: StableId): Promise<void> {
    const snapshot = await this.requireBranchSnapshot(campaignId, branchId);
    const preview = await this.previewBranchCleanup(campaignId, branchId);
    if (!preview.removable) throw new Error('CAMPAIGN_BRANCH_CLEANUP_BLOCKED');
    const trackerAudit = await this.storage.listTrackerAudit(campaignId, branchId);
    const otherEventIds = new Set(
      snapshot.branches
        .filter((value) => value.branch_id !== branchId)
        .flatMap((value) => value.event_ids),
    );
    const otherKnowledgeIds = new Set(
      snapshot.branches
        .filter((value) => value.branch_id !== branchId)
        .flatMap((value) => value.knowledge_transfer_ids),
    );
    await this.storage.commit({
      remove_branch_ids: [branchId],
      remove_scene_ids: snapshot.scenes.map((value) => value.scene_id),
      remove_handoff_ids: snapshot.handoffs.map((value) => value.handoff_id),
      remove_binding_ids: snapshot.bindings.map((value) => value.chat_binding_id),
      remove_event_ids: snapshot.branch.event_ids.filter((id) => !otherEventIds.has(id)),
      remove_knowledge_transfer_ids: snapshot.branch.knowledge_transfer_ids.filter((id) => !otherKnowledgeIds.has(id)),
      remove_overlay_ids: snapshot.branch.overlay_ids,
      remove_tracker_proposal_ids: snapshot.tracker_proposals.map((value) => value.proposal_id),
      remove_tracker_audit_ids: trackerAudit.map((value) => value.audit_id),
    });
  }

  validateHandoff(
    proposal: SceneHandoffProposal,
    context: CampaignProposalContext,
    snapshot: CampaignSnapshot,
  ): CampaignValidationReport {
    const scene = snapshot.scenes.find(
      (candidate) => candidate.scene_id === proposal.scene_id,
    );
    if (!scene) {
      return {
        valid: false,
        issues: [
          {
            code: 'CAMPAIGN_SCENE_MISSING',
            path: '$.scene_id',
            message: 'Campaign scene does not exist.',
          },
        ],
      };
    }
    return validateSceneHandoffProposal(
      proposal,
      context,
      snapshot.campaign,
      snapshot.branch,
      scene,
    );
  }

  async commitHandoff(
    proposal: SceneHandoffProposal,
    context: CampaignProposalContext,
    range: SceneRange,
  ): Promise<HandoffCommitResult> {
    const snapshot = await this.requireBranchSnapshot(
      proposal.campaign_id,
      proposal.branch_id,
    );
    if (!['canonical', 'draft'].includes(snapshot.branch.status)) {
      throw new Error('CAMPAIGN_BRANCH_NOT_WRITABLE');
    }
    const report = this.validateHandoff(proposal, context, snapshot);
    if (!report.valid || !report.transaction) {
      throw new Error(
        `CAMPAIGN_HANDOFF_REJECTED:${report.issues.map((value) => value.code).join(',')}`,
      );
    }
    const events = report.transaction.events;
    const now = new Date().toISOString();
    const branch = deepClone(snapshot.branch);
    const before = branch.head;
    const nextState = applyCampaignTransaction(
      before.state,
      report.transaction,
      snapshot.campaign,
    );
    nextState.latest_handoff_id = proposal.handoff_id;
    const after = await checkpoint(nextState);
    const record: CampaignCommitRecord = {
      record_id: stableId(
        'campaign_record',
        `${report.transaction.transaction_id}_${after.revision}`,
      ),
      campaign_id: proposal.campaign_id,
      branch_id: proposal.branch_id,
      scene_id: proposal.scene_id,
      handoff_id: proposal.handoff_id,
      record_type: 'handoff',
      status: 'committed',
      rollback_of_record_id: null,
      transaction: deepClone(report.transaction),
      revision_before: before.revision,
      revision_after: after.revision,
      state_hash_before: before.state_hash,
      state_hash_after: after.state_hash,
      checkpoint_before_id: before.checkpoint_id,
      checkpoint_after_id: after.checkpoint_id,
      recorded_at: now,
    };
    branch.head = after;
    branch.checkpoints.push(after);
    branch.records.push(record);
    branch.processed_proposal_ids.push(proposal.proposal_id);
    branch.processed_event_ids.push(
      ...events.map((event) => event.event_id),
    );
    branch.event_ids = [...new Set([
      ...branch.event_ids,
      ...events.map((event) => event.event_id),
    ])];
    const directKnowledge = (
      await Promise.all(
        events.map((event) =>
          directKnowledgeForWitnesses(event, after.revision),
        ),
      )
    ).flat();
    const existingTransferIds = new Set(branch.knowledge_transfer_ids);
    const directNewKnowledge = directKnowledge.filter(
      (transfer) => !existingTransferIds.has(transfer.transfer_id),
    );
    const beliefKnowledge = await Promise.all(
      report.transaction.operations
        .filter((operation) => operation.op === 'set_character_belief')
        .map(async (operation) => {
          if (operation.op !== 'set_character_belief') throw new Error('UNREACHABLE');
          const sourceEvent = events.find(
            (event) => event.event_id === operation.source_event_id,
          );
          const status = operation.payload.epistemic_status;
          const acquisition: KnowledgeTransfer['acquisition'] =
            status === 'false_belief'
              ? 'false_belief'
              : status === 'rumor'
                ? 'rumor'
                : status === 'confirmed' && sourceEvent?.witness_ids.includes(operation.payload.knower_id)
                  ? 'direct'
                  : status === 'confirmed'
                    ? 'told'
                    : 'inference';
          return createKnowledgeTransfer({
            event_id: sourceEvent?.event_id ?? null,
            scope: sourceEvent?.scope ?? {
              campaign_id: proposal.campaign_id,
              branch_id: proposal.branch_id,
              scene_id: proposal.scene_id,
              character_instance_ids: [],
            },
            knower_id: operation.payload.knower_id,
            source_character_id: sourceEvent?.actor_id ?? null,
            acquisition,
            proposition: operation.payload.proposition,
            confidence: operation.payload.confidence,
            source_refs: sourceEvent?.source_refs ?? [],
            created_revision: after.revision,
            invalidated_at_revision: null,
          }, now);
        }),
    );
    const newKnowledge = [...directNewKnowledge, ...beliefKnowledge].filter(
      (transfer, index, values) =>
        !existingTransferIds.has(transfer.transfer_id) &&
        values.findIndex((candidate) => candidate.transfer_id === transfer.transfer_id) === index,
    );
    branch.knowledge_transfer_ids = [...new Set([
      ...branch.knowledge_transfer_ids,
      ...newKnowledge.map((transfer) => transfer.transfer_id),
    ])];
    const changedCharacters: EngineAggregate[] = [];
    const changedOverlays: BranchCharacterOverlay[] = [];
    for (const impact of report.transaction.relationship_impacts) {
      const visible = impact.event_ids.every((eventId) => {
        const event = events.find((candidate) => candidate.event_id === eventId);
        return !!event &&
          !event.absent_character_ids.includes(impact.character_id) &&
          event.witness_ids.includes(impact.character_id);
      });
      if (!visible) throw new Error('CAMPAIGN_RELATIONSHIP_KNOWLEDGE_REQUIRED');
      if (branch.status === 'draft') {
        const source = snapshot.character_overlays.find(
          (overlay) => overlay.character_instance_id === impact.character_instance_id,
        );
        if (!source) throw new Error('CAMPAIGN_RELATIONSHIP_OVERLAY_MISSING');
        if (source.overlay_revision !== impact.base_revision) {
          throw new Error('CAMPAIGN_RELATIONSHIP_OVERLAY_STALE');
        }
        const overlay = deepClone(source);
        overlay.relationship = deepClone(impact.after);
        overlay.relationship = deepClone(impact.after);
        overlay.overlay_revision += 1;
        if (overlay.state) {
          overlay.state.revision = overlay.overlay_revision;
          overlay.state.relationship = deepClone(impact.after);
          overlay.state.relationship = deepClone(impact.after);
          const stateHash = await sha256({ state: overlay.state, memories: overlay.memories });
          overlay.checkpoints ??= [];
          overlay.checkpoints.push({
            checkpoint_id: stableId(
              'cp_branch_campaign_relationship',
              `${overlay.overlay_id}:${overlay.overlay_revision}:${stateHash}`,
            ),
            instance_id: overlay.character_instance_id,
            revision: overlay.overlay_revision,
            state: deepClone(overlay.state),
            memories: deepClone(overlay.memories),
            state_hash: stateHash,
            created_at: now,
          });
        }
        overlay.applied_event_ids = [...new Set([
          ...overlay.applied_event_ids,
          ...impact.event_ids,
        ])];
        overlay.updated_at = now;
        const recordedImpact = record.transaction.relationship_impacts.find(
          (candidate) => candidate.character_instance_id === impact.character_instance_id,
        );
        if (recordedImpact) recordedImpact.applied_overlay_revision = overlay.overlay_revision;
        changedOverlays.push(overlay);
      } else {
        const source = await this.storage.loadCharacterInstance(
          impact.character_instance_id,
        );
        if (!source) throw new Error('CAMPAIGN_RELATIONSHIP_CHARACTER_MISSING');
        if (source.head.revision !== impact.base_revision) {
          throw new Error('CAMPAIGN_RELATIONSHIP_CHARACTER_STALE');
        }
        const aggregate = deepClone(source);
        const state = deepClone(aggregate.head.state);
        state.schema_version = SCHEMA_VERSION;
        state.revision += 1;
        state.relationship = deepClone(impact.after);
        state.relationship = deepClone(impact.after);
        const memories = deepClone(aggregate.head.memories);
        const stateHash = await sha256({ state, memories });
        const characterCheckpoint: Checkpoint = {
          checkpoint_id: stableId('cp_campaign_relationship', `${aggregate.instance_id}:${state.revision}:${stateHash}`),
          instance_id: aggregate.instance_id,
          revision: state.revision,
          state,
          memories,
          state_hash: stateHash,
          created_at: now,
        };
        aggregate.head = characterCheckpoint;
        aggregate.checkpoints.push(characterCheckpoint);
        aggregate.audit = [...(aggregate.audit ?? []), {
          audit_id: stableId('audit_campaign_relationship', `${proposal.proposal_id}:${aggregate.instance_id}`),
          trace_id: stableId('trace_campaign_relationship', proposal.proposal_id),
          record_type: 'relationship_evidence',
          timestamp: now,
          source_message_ids: proposal.source_refs.map((ref) => ref.message_id),
          proposal_id: proposal.proposal_id,
          event_summary: impact.reason,
          confidence: 1,
          validation_issues: [],
          decision: 'applied',
          resulting_revision: state.revision,
          details: {
            campaign_id: proposal.campaign_id,
            branch_id: proposal.branch_id,
            event_count: impact.event_ids.length,
          },
        }];
        const recordedImpact = record.transaction.relationship_impacts.find(
          (candidate) => candidate.character_instance_id === impact.character_instance_id,
        );
        if (recordedImpact) recordedImpact.applied_revision = state.revision;
        changedCharacters.push(aggregate);
      }
    }
    const scene = deepClone(
      snapshot.scenes.find(
        (candidate) => candidate.scene_id === proposal.scene_id,
      )!,
    );
    scene.status = 'closed';
    scene.range = deepClone(range);
    scene.outgoing_handoff_id = proposal.handoff_id;
    scene.closed_at = now;
    const nextScene = this.nextScene(
      proposal.campaign_id,
      proposal.branch_id,
      proposal.handoff_id,
      proposal.next_scene_seed,
      now,
    );
    const handoff: SceneHandoffRecord = {
      schema_version: CAMPAIGN_SCHEMA_VERSION,
      handoff_id: proposal.handoff_id,
      campaign_id: proposal.campaign_id,
      branch_id: proposal.branch_id,
      scene_id: proposal.scene_id,
      proposal: {
        ...deepClone(proposal),
        events: deepClone(events),
        relationship_impacts: deepClone(report.transaction.relationship_impacts),
      },
      status: 'committed',
      committed_revision: after.revision,
      committed_at: now,
      rolled_back_at: null,
    };
    const campaign = deepClone(snapshot.campaign);
    campaign.updated_at = now;
    await this.storage.commit({
      campaigns: [campaign],
      branches: [branch],
      scenes: [scene, nextScene],
      handoffs: [handoff],
      events: events.filter(
        (event) => !snapshot.events.some((stored) => stored.event_id === event.event_id),
      ),
      knowledge_transfers: newKnowledge,
      character_overlays: changedOverlays,
      character_instances: changedCharacters,
    });
    const epistemicReveals = deriveEpistemicReveals(
      before.state,
      after.state,
    );
    const epistemicTriggerEvents = await buildEpistemicTriggerEvents(
      epistemicReveals,
      {
        campaign_id: proposal.campaign_id,
        branch_id: proposal.branch_id,
        scene_id: proposal.scene_id,
      },
      events.flatMap((event) => event.source_refs),
      now,
    );
    return {
      snapshot: (await this.loadBranchSnapshot(
        proposal.campaign_id,
        proposal.branch_id,
      ))!,
      report,
      next_scene: nextScene,
      record,
      epistemic_reveals: epistemicReveals,
      epistemic_trigger_events: epistemicTriggerEvents,
    };
  }

  async bindPlannedScene(
    campaignId: StableId,
    sceneId: StableId,
    input: CampaignBindingInput,
  ): Promise<CampaignSnapshot> {
    const snapshot = await this.requireSnapshot(campaignId);
    const scene = deepClone(
      snapshot.scenes.find((value) => value.scene_id === sceneId),
    );
    if (!scene || scene.status !== 'planned' || scene.chat_binding_id) {
      throw new Error('CAMPAIGN_PLANNED_SCENE_UNAVAILABLE');
    }
    const participant = snapshot.campaign.participants[input.character_id];
    if (
      !participant ||
      participant.character_instance_id !== input.character_instance_id
    ) {
      throw new Error('CAMPAIGN_PARTICIPANT_INSTANCE_MISMATCH');
    }
    if (await this.storage.loadBindingByChatId(input.chat_id)) {
      throw new Error('CHAT_ALREADY_BOUND_TO_CAMPAIGN');
    }
    const now = new Date().toISOString();
    const binding: ChatBinding = {
      chat_binding_id: input.chat_binding_id,
      chat_id: input.chat_id,
      campaign_id: campaignId,
      branch_id: snapshot.campaign.canonical_branch_id,
      scene_id: sceneId,
      character_id: input.character_id,
      character_instance_id: input.character_instance_id,
      created_at: now,
      last_verified_at: now,
    };
    scene.chat_binding_id = input.chat_binding_id;
    scene.status = 'active';
    scene.started_at = now;
    if (!scene.local_state.present_character_ids.includes(input.character_id)) {
      scene.local_state.present_character_ids.push(input.character_id);
    }
    await this.storage.commit({ scenes: [scene], bindings: [binding] });
    return (await this.load(campaignId))!;
  }

  async markSourceDivergent(
    campaignId: StableId,
    messageId: StableId,
    branchId?: StableId,
  ): Promise<CampaignSnapshot> {
    const campaign = await this.storage.loadCampaign(campaignId);
    if (!campaign) throw new Error('CAMPAIGN_NOT_FOUND');
    const snapshot = await this.requireBranchSnapshot(
      campaignId,
      branchId ?? campaign.canonical_branch_id,
    );
    const handoff = [...snapshot.handoffs]
      .reverse()
      .find(
        (value) =>
          value.status === 'committed' &&
          value.proposal.source_refs.some(
            (ref) => ref.message_id === messageId,
          ),
      );
    if (!handoff) return snapshot;
    const branch = deepClone(snapshot.branch);
    branch.divergent_since_handoff_id ??= handoff.handoff_id;
    const changedHandoff = deepClone(handoff);
    changedHandoff.status = 'stale';
    const scenes = snapshot.scenes
      .filter(
        (scene) =>
          scene.scene_id === handoff.scene_id ||
          scene.incoming_handoff_id === handoff.handoff_id,
      )
      .map((scene) => ({ ...deepClone(scene), status: 'divergent' as const }));
    await this.storage.commit({
      branches: [branch],
      handoffs: [changedHandoff],
      scenes,
    });
    return (await this.loadBranchSnapshot(campaignId, snapshot.branch.branch_id))!;
  }

  async abandonPlannedScene(
    campaignId: StableId,
    sceneId: StableId,
    branchId?: StableId,
  ): Promise<CampaignSnapshot> {
    const campaign = await this.storage.loadCampaign(campaignId);
    if (!campaign) throw new Error('CAMPAIGN_NOT_FOUND');
    const snapshot = await this.requireBranchSnapshot(
      campaignId,
      branchId ?? campaign.canonical_branch_id,
    );
    const scene = deepClone(
      snapshot.scenes.find((candidate) => candidate.scene_id === sceneId),
    );
    if (!scene || scene.status !== 'planned' || scene.chat_binding_id) {
      throw new Error('CAMPAIGN_PLANNED_SCENE_UNAVAILABLE');
    }
    scene.status = 'abandoned';
    await this.storage.commit({ scenes: [scene] });
    return (await this.loadBranchSnapshot(campaignId, snapshot.branch.branch_id))!;
  }

  async diagnose(
    campaignId: StableId,
    branchId?: StableId,
  ): Promise<CampaignDiagnosticReport> {
    const campaignRecord = await this.storage.loadCampaign(campaignId);
    if (!campaignRecord) throw new Error('CAMPAIGN_NOT_FOUND');
    const snapshot = await this.requireBranchSnapshot(
      campaignId,
      branchId ?? campaignRecord.canonical_branch_id,
    );
    const trackerAudit = await this.storage.listTrackerAudit(
      campaignId,
      snapshot.branch.branch_id,
    );
    const issues: CampaignDiagnosticIssue[] = [];
    const add = (
      severity: CampaignDiagnosticIssue['severity'],
      code: string,
      message: string,
      entityId: StableId | null = null,
    ) =>
      issues.push({
        severity,
        code,
        message,
        entity_id: entityId,
      });
    const { campaign, branch, scenes, handoffs, bindings } = snapshot;
    if (
      campaign.campaign_id !== branch.campaign_id ||
      (branch.status === 'canonical' && campaign.canonical_branch_id !== branch.branch_id)
    ) {
      add(
        'error',
        'CAMPAIGN_DIAGNOSTIC_SCOPE_MISMATCH',
        'Campaign and canonical branch scope do not match.',
        branch.branch_id,
      );
    }
    for (const code of assertCampaignInvariants(
      branch.head.state,
      campaign,
      branch.branch_id,
    )) {
      add(
        'error',
        code,
        'Campaign head violates a runtime invariant.',
        branch.head.checkpoint_id,
      );
    }
    const checkpointById = new Map(
      branch.checkpoints.map((value) => [value.checkpoint_id, value]),
    );
    if ((await sha256(branch.head.state)) !== branch.head.state_hash) {
      add(
        'error',
        'CAMPAIGN_DIAGNOSTIC_CHECKPOINT_HASH',
        'Branch head hash does not match its state.',
        branch.head.checkpoint_id,
      );
    }
    for (const value of branch.checkpoints) {
      if (
        value.campaign_id !== campaign.campaign_id ||
        value.branch_id !== branch.branch_id ||
        value.state.campaign_id !== campaign.campaign_id ||
        value.state.branch_id !== branch.branch_id
      ) {
        add(
          'error',
          'CAMPAIGN_DIAGNOSTIC_CHECKPOINT_SCOPE',
          'Checkpoint belongs to a different campaign or branch.',
          value.checkpoint_id,
        );
      }
      if ((await sha256(value.state)) !== value.state_hash) {
        add(
          'error',
          'CAMPAIGN_DIAGNOSTIC_CHECKPOINT_HASH',
          'Checkpoint hash does not match its state.',
          value.checkpoint_id,
        );
      }
    }
    if (
      !checkpointById.has(branch.head.checkpoint_id) ||
      checkpointById.get(branch.head.checkpoint_id)?.state_hash !==
        branch.head.state_hash
    ) {
      add(
        'error',
        'CAMPAIGN_DIAGNOSTIC_HEAD_MISSING',
        'Branch head is not represented by its checkpoint history.',
        branch.head.checkpoint_id,
      );
    }
    const recordIds = new Set<StableId>();
    const recordedRevisions = new Set<number>();
    const proposalsById = new Map(
      snapshot.tracker_proposals.map((proposal) => [proposal.proposal_id, proposal]),
    );
    const trackerAuditById = new Map(trackerAudit.map((audit) => [audit.audit_id, audit]));
    for (const record of branch.records) {
      const before = checkpointById.get(record.checkpoint_before_id);
      const after = checkpointById.get(record.checkpoint_after_id);
      const duplicate =
        recordIds.has(record.record_id) || recordedRevisions.has(record.revision_after);
      recordIds.add(record.record_id);
      recordedRevisions.add(record.revision_after);
      let kindInvalid = false;
      if (isHandoffCommitRecord(record)) {
        kindInvalid =
          record.transaction.campaign_id !== campaign.campaign_id ||
          record.transaction.branch_id !== branch.branch_id;
      } else if (record.record_type === 'tracker_apply') {
        const proposal = proposalsById.get(record.tracker_proposal_id);
        const audit = trackerAuditById.get(record.tracker_audit_id);
        kindInvalid =
          !proposal ||
          !audit ||
          proposal.tracker_id !== record.tracker_id ||
          proposal.template_id !== record.tracker_template_id ||
          audit.proposal_id !== record.tracker_proposal_id ||
          audit.decision !== 'applied' ||
          audit.revision_after !== record.revision_after;
      } else {
        kindInvalid =
          record.migration_kind !== 'legacy_trackers' ||
          record.target_schema_version !== CAMPAIGN_SCHEMA_VERSION ||
          record.source_schema_version.length === 0;
      }
      if (
        duplicate ||
        record.campaign_id !== campaign.campaign_id ||
        record.branch_id !== branch.branch_id ||
        !before ||
        !after ||
        before.revision !== record.revision_before ||
        after.revision !== record.revision_after ||
        before.state_hash !== record.state_hash_before ||
        after.state_hash !== record.state_hash_after ||
        record.revision_after !== record.revision_before + 1 ||
        kindInvalid
      ) {
        add(
          'error',
          'CAMPAIGN_DIAGNOSTIC_RECORD_CHAIN',
          'Commit record does not match its checkpoints.',
          record.record_id,
        );
      }
    }
    for (const value of branch.checkpoints) {
      if (
        value.revision > branch.forked_from_revision &&
        value.revision <= branch.head.revision &&
        !recordedRevisions.has(value.revision)
      ) {
        add(
          'error',
          'CAMPAIGN_DIAGNOSTIC_RECORD_MISSING',
          'A canonical campaign revision has no journal record.',
          value.checkpoint_id,
        );
      }
    }
    const sceneById = new Map(
      scenes.map((value) => [value.scene_id, value]),
    );
    const handoffById = new Map(
      handoffs.map((value) => [value.handoff_id, value]),
    );
    const bindingIds = new Set<StableId>();
    const chatIds = new Set<string>();
    for (const binding of bindings) {
      if (
        bindingIds.has(binding.chat_binding_id) ||
        chatIds.has(binding.chat_id)
      ) {
        add(
          'error',
          'CAMPAIGN_DIAGNOSTIC_BINDING_DUPLICATE',
          'Binding IDs and chat IDs must be unique.',
          binding.chat_binding_id,
        );
      }
      bindingIds.add(binding.chat_binding_id);
      chatIds.add(binding.chat_id);
      const scene = sceneById.get(binding.scene_id);
      const participant =
        campaign.participants[binding.character_id];
      if (
        !scene ||
        scene.chat_binding_id !== binding.chat_binding_id ||
        !participant ||
        participant.character_instance_id !==
          binding.character_instance_id
      ) {
        add(
          'error',
          'CAMPAIGN_DIAGNOSTIC_BINDING_ORPHAN',
          'Binding does not match a scene and campaign participant.',
          binding.chat_binding_id,
        );
      }
    }
    for (const scene of scenes) {
      if (
        scene.chat_binding_id &&
        !bindingIds.has(scene.chat_binding_id)
      ) {
        add(
          'error',
          'CAMPAIGN_DIAGNOSTIC_SCENE_BINDING_MISSING',
          'Scene references a missing chat binding.',
          scene.scene_id,
        );
      }
      for (const handoffId of [
        scene.incoming_handoff_id,
        scene.outgoing_handoff_id,
      ]) {
        if (handoffId && !handoffById.has(handoffId)) {
          add(
            'error',
            'CAMPAIGN_DIAGNOSTIC_SCENE_HANDOFF_MISSING',
            'Scene references a missing handoff.',
            scene.scene_id,
          );
        }
      }
      for (const characterId of scene.local_state
        .present_character_ids) {
        if (!campaign.participants[characterId]) {
          add(
            'warning',
            'CAMPAIGN_DIAGNOSTIC_SCENE_PARTICIPANT_UNKNOWN',
            'Scene references a character that is not a campaign participant.',
            scene.scene_id,
          );
        }
      }
    }
    for (const handoff of handoffs) {
      if (
        !sceneById.has(handoff.scene_id) ||
        handoff.proposal.handoff_id !== handoff.handoff_id ||
        handoff.proposal.campaign_id !== campaign.campaign_id ||
        handoff.proposal.branch_id !== branch.branch_id
      ) {
        add(
          'error',
          'CAMPAIGN_DIAGNOSTIC_HANDOFF_SCOPE',
          'Handoff scope or source scene is inconsistent.',
          handoff.handoff_id,
        );
      }
    }
    const plannedCount = scenes.filter(
      (scene) => scene.status === 'planned',
    ).length;
    if (plannedCount > 1) {
      add(
        'info',
        'CAMPAIGN_DIAGNOSTIC_MULTIPLE_PLANNED_SCENES',
        `${plannedCount} scenes are waiting for chat binding.`,
      );
    }
    return {
      campaign_id: campaign.campaign_id,
      branch_id: branch.branch_id,
      checked_at: new Date().toISOString(),
      valid: !issues.some((value) => value.severity === 'error'),
      issues,
      counts: {
        participants: Object.keys(campaign.participants).length,
        scenes: scenes.length,
        bindings: bindings.length,
        handoffs: handoffs.length,
        checkpoints: branch.checkpoints.length,
        records: branch.records.length,
      },
    };
  }

  async rollbackLatest(
    campaignId: StableId,
    branchId?: StableId,
  ): Promise<CampaignRollbackResult> {
    const campaign = await this.storage.loadCampaign(campaignId);
    if (!campaign) throw new Error('CAMPAIGN_NOT_FOUND');
    const snapshot = await this.requireBranchSnapshot(
      campaignId,
      branchId ?? campaign.canonical_branch_id,
    );
    const target = [...snapshot.branch.records]
      .reverse()
      .filter(isHandoffCommitRecord)
      .find(
        (record) =>
          record.record_type === 'handoff' &&
          record.handoff_id === snapshot.branch.head.state.latest_handoff_id,
      );
    if (!target) throw new Error('CAMPAIGN_ROLLBACK_TARGET_MISSING');
    const beforeTarget = snapshot.branch.checkpoints.find(
      (value) => value.checkpoint_id === target.checkpoint_before_id,
    );
    const handoff = snapshot.handoffs.find(
      (value) => value.handoff_id === target.handoff_id,
    );
    if (
      !beforeTarget ||
      !handoff ||
      !['committed', 'stale'].includes(handoff.status)
    ) {
      throw new Error('CAMPAIGN_ROLLBACK_TARGET_INVALID');
    }
    const branch = deepClone(snapshot.branch);
    const previousHandoff = [...branch.records]
      .filter(isHandoffCommitRecord)
      .filter(
        (record) =>
          record.record_type === 'handoff' &&
          record.revision_after < target.revision_after,
      )
      .at(-1);
    const reverted = deepClone(beforeTarget.state);
    reverted.revision = branch.head.revision + 1;
    reverted.latest_handoff_id = previousHandoff?.handoff_id ?? null;
    const after = await checkpoint(reverted);
    const now = new Date().toISOString();
    const changedCharacters: EngineAggregate[] = [];
    const changedOverlays: BranchCharacterOverlay[] = [];
    const reversedImpacts = [] as CampaignTransaction['relationship_impacts'];
    for (const impact of target.transaction.relationship_impacts ?? []) {
      if (branch.status === 'draft') {
        const source = snapshot.character_overlays.find(
          (overlay) => overlay.character_instance_id === impact.character_instance_id,
        );
        if (!source) throw new Error('CAMPAIGN_ROLLBACK_OVERLAY_MISSING');
        if (
          impact.applied_overlay_revision === null ||
          impact.applied_overlay_revision === undefined ||
          JSON.stringify(source.relationship) !== JSON.stringify(impact.after)
        ) {
          throw new Error('CAMPAIGN_ROLLBACK_RELATIONSHIP_STALE');
        }
        const overlay = deepClone(source);
        const baseRevision = overlay.overlay_revision;
        overlay.relationship = deepClone(impact.before);
        overlay.relationship = deepClone(impact.before);
        overlay.overlay_revision += 1;
        if (overlay.state) {
          overlay.state.revision = overlay.overlay_revision;
          overlay.state.relationship = deepClone(impact.before);
          overlay.state.relationship = deepClone(impact.before);
          const stateHash = await sha256({ state: overlay.state, memories: overlay.memories });
          overlay.checkpoints ??= [];
          overlay.checkpoints.push({
            checkpoint_id: stableId(
              'cp_branch_campaign_relationship_rollback',
              `${target.record_id}:${overlay.overlay_id}:${overlay.overlay_revision}:${stateHash}`,
            ),
            instance_id: overlay.character_instance_id,
            revision: overlay.overlay_revision,
            state: deepClone(overlay.state),
            memories: deepClone(overlay.memories),
            state_hash: stateHash,
            created_at: now,
          });
        }
        overlay.applied_event_ids = overlay.applied_event_ids.filter(
          (eventId) => !impact.event_ids.includes(eventId),
        );
        overlay.updated_at = now;
        changedOverlays.push(overlay);
        reversedImpacts.push({
          ...deepClone(impact),
          base_revision: baseRevision,
          before: deepClone(impact.after),
          after: deepClone(impact.before),
          reason: `Rollback: ${impact.reason}`,
          applied_revision: null,
          applied_overlay_revision: overlay.overlay_revision,
        });
      } else {
        const source = await this.storage.loadCharacterInstance(
          impact.character_instance_id,
        );
        if (!source) throw new Error('CAMPAIGN_ROLLBACK_CHARACTER_MISSING');
        if (
          impact.applied_revision === null ||
          impact.applied_revision === undefined ||
          JSON.stringify(source.head.state.relationship) !== JSON.stringify(impact.after)
        ) {
          throw new Error('CAMPAIGN_ROLLBACK_RELATIONSHIP_STALE');
        }
        const aggregate = deepClone(source);
        const baseRevision = aggregate.head.revision;
        const state = deepClone(aggregate.head.state);
        state.schema_version = SCHEMA_VERSION;
        state.revision += 1;
        state.relationship = deepClone(impact.before);
        state.relationship = deepClone(impact.before);
        const memories = deepClone(aggregate.head.memories);
        const stateHash = await sha256({ state, memories });
        const characterCheckpoint: Checkpoint = {
          checkpoint_id: stableId(
            'cp_campaign_relationship_rollback',
            `${target.record_id}:${aggregate.instance_id}:${state.revision}:${stateHash}`,
          ),
          instance_id: aggregate.instance_id,
          revision: state.revision,
          state,
          memories,
          state_hash: stateHash,
          created_at: now,
        };
        aggregate.head = characterCheckpoint;
        aggregate.checkpoints.push(characterCheckpoint);
        aggregate.audit = [...(aggregate.audit ?? []), {
          audit_id: stableId(
            'audit_campaign_relationship_rollback',
            `${target.record_id}:${aggregate.instance_id}:${state.revision}`,
          ),
          trace_id: stableId('trace_campaign_relationship_rollback', target.record_id),
          record_type: 'relationship_evidence',
          timestamp: now,
          source_message_ids: target.transaction.source_refs.map((ref) => ref.message_id),
          proposal_id: target.transaction.proposal_id,
          event_summary: `Rolled back campaign relationship impact: ${impact.reason}`,
          confidence: 1,
          validation_issues: [],
          decision: 'applied',
          resulting_revision: state.revision,
          details: {
            campaign_id: campaignId,
            branch_id: branch.branch_id,
            rollback_of_record_id: target.record_id,
          },
        }];
        changedCharacters.push(aggregate);
        reversedImpacts.push({
          ...deepClone(impact),
          base_revision: baseRevision,
          before: deepClone(impact.after),
          after: deepClone(impact.before),
          reason: `Rollback: ${impact.reason}`,
          applied_revision: state.revision,
          applied_overlay_revision: null,
        });
      }
    }
    const rollbackTransaction: CampaignTransaction = {
      schema_version: CAMPAIGN_SCHEMA_VERSION,
      transaction_id: stableId(
        'campaign_tx_rollback',
        `${target.record_id}_${after.revision}`,
      ),
      proposal_id: stableId(
        'campaign_proposal_rollback',
        `${target.record_id}_${after.revision}`,
      ),
      campaign_id: campaignId,
      branch_id: branch.branch_id,
      scene_id: target.scene_id,
      base_revision: branch.head.revision,
      events: [],
      relationship_impacts: reversedImpacts,
      operations: [],
      source_refs: deepClone(target.transaction.source_refs),
      source_hash: target.transaction.source_hash,
      created_at: now,
    };
    const record: CampaignCommitRecord = {
      record_id: stableId(
        'campaign_record_rollback',
        `${target.record_id}_${after.revision}`,
      ),
      campaign_id: campaignId,
      branch_id: branch.branch_id,
      scene_id: target.scene_id,
      handoff_id: target.handoff_id,
      record_type: 'rollback',
      status: 'committed',
      rollback_of_record_id: target.record_id,
      transaction: rollbackTransaction,
      revision_before: branch.head.revision,
      revision_after: after.revision,
      state_hash_before: branch.head.state_hash,
      state_hash_after: after.state_hash,
      checkpoint_before_id: branch.head.checkpoint_id,
      checkpoint_after_id: after.checkpoint_id,
      recorded_at: now,
    };
    branch.head = after;
    if (
      branch.divergent_since_handoff_id === target.handoff_id
    ) {
      branch.divergent_since_handoff_id = null;
    }
    branch.checkpoints.push(after);
    branch.records.push(record);
    branch.processed_proposal_ids = branch.processed_proposal_ids.filter(
      (proposalId) => proposalId !== target.transaction.proposal_id,
    );
    branch.processed_proposal_ids.push(rollbackTransaction.proposal_id);
    const rolledBackEventIds = new Set(
      target.transaction.events.map((event) => event.event_id),
    );
    branch.processed_event_ids = branch.processed_event_ids.filter(
      (eventId) => !rolledBackEventIds.has(eventId),
    );
    const changedHandoff = deepClone(handoff);
    changedHandoff.status = 'rolled_back';
    changedHandoff.rolled_back_at = now;
    const scenes = snapshot.scenes
      .filter(
        (scene) =>
          scene.incoming_handoff_id === target.handoff_id ||
          scene.scene_id === target.scene_id,
      )
      .map((scene) => {
        const changed = deepClone(scene);
        changed.status =
          scene.scene_id === target.scene_id ? 'active' : 'stale';
        if (scene.scene_id === target.scene_id) {
          changed.outgoing_handoff_id = null;
          changed.closed_at = null;
        }
        return changed;
      });
    const changedCampaign = deepClone(snapshot.campaign);
    changedCampaign.updated_at = now;
    await this.storage.commit({
      campaigns: [changedCampaign],
      branches: [branch],
      handoffs: [changedHandoff],
      scenes,
      character_instances: changedCharacters,
      character_overlays: changedOverlays,
    });
    return {
      snapshot: (await this.loadBranchSnapshot(campaignId, branch.branch_id))!,
      record,
    };
  }

  private nextScene(
    campaignId: StableId,
    branchId: StableId,
    handoffId: StableId,
    seed: NextSceneSeed,
    now: string,
  ): CampaignScene {
    return {
      scene_id: stableId(
        'campaign_scene',
        `${handoffId}_${seed.suggested_title}`,
      ),
      campaign_id: campaignId,
      branch_id: branchId,
      chat_binding_id: null,
      title: seed.suggested_title.trim().slice(0, 140),
      objective_ids: [...new Set(seed.immediate_objective_ids)],
      status: 'planned',
      range: null,
      local_state: {
        location_id: seed.location_id,
        present_character_ids: [...new Set(seed.present_character_ids)],
        immediate_danger: null,
        scene_goal: seed.opening_context.trim().slice(0, 1_000),
      },
      incoming_handoff_id: handoffId,
      outgoing_handoff_id: null,
      started_at: now,
      closed_at: null,
    };
  }

  private async requireSnapshot(
    campaignId: StableId,
  ): Promise<CampaignSnapshot> {
    const value = await this.load(campaignId);
    if (!value) throw new Error('CAMPAIGN_NOT_FOUND');
    return value;
  }

  private async requireBranchSnapshot(
    campaignId: StableId,
    branchId: StableId,
  ): Promise<CampaignSnapshot> {
    const value = await this.loadBranchSnapshot(campaignId, branchId);
    if (!value) throw new Error('CAMPAIGN_NOT_FOUND');
    return value;
  }
}

export { activeScene };
