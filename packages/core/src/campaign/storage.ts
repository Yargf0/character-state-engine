import type {
  Campaign,
  CampaignBranchAggregate,
  CampaignScene,
  CampaignStorageAdapter,
  CampaignStorageMutation,
  CampaignSummary,
  ChatBinding,
  BranchCharacterOverlay,
  KnowledgeTransfer,
  ObservedEvent,
  SceneHandoffRecord,
  StableId,
  TrackerAuditRecord,
  TrackerProposal,
  TrackerTemplate,
} from '@character-state-engine/contracts';
import { deepClone } from '../utils.js';

export class InMemoryCampaignStorage implements CampaignStorageAdapter {
  readonly campaigns = new Map<StableId, Campaign>();
  readonly branches = new Map<StableId, CampaignBranchAggregate>();
  readonly scenes = new Map<StableId, CampaignScene>();
  readonly handoffs = new Map<StableId, SceneHandoffRecord>();
  readonly bindings = new Map<StableId, ChatBinding>();
  readonly events = new Map<StableId, ObservedEvent>();
  readonly knowledgeTransfers = new Map<StableId, KnowledgeTransfer>();
  readonly characterOverlays = new Map<StableId, BranchCharacterOverlay>();
  readonly trackerTemplates = new Map<StableId, TrackerTemplate>();
  readonly trackerProposals = new Map<StableId, TrackerProposal>();
  readonly trackerAudit = new Map<StableId, TrackerAuditRecord>();
  readonly characterInstances = new Map<StableId, import('@character-state-engine/contracts').EngineAggregate>();

  async loadCharacterInstance(instanceId: StableId): Promise<import('@character-state-engine/contracts').EngineAggregate | null> {
    const value = this.characterInstances.get(instanceId);
    return value ? deepClone(value) : null;
  }

  async loadCampaign(campaignId: StableId): Promise<Campaign | null> {
    const value = this.campaigns.get(campaignId);
    return value ? deepClone(value) : null;
  }

  async listCampaigns(): Promise<CampaignSummary[]> {
    return [...this.campaigns.values()]
      .map((value) => ({
        campaign_id: value.campaign_id,
        title: value.title,
        canonical_branch_id: value.canonical_branch_id,
        participant_count: Object.keys(value.participants).length,
        updated_at: value.updated_at,
      }))
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at));
  }

  async loadBranch(
    branchId: StableId,
  ): Promise<CampaignBranchAggregate | null> {
    const value = this.branches.get(branchId);
    return value ? deepClone(value) : null;
  }

  async listBranches(campaignId: StableId): Promise<CampaignBranchAggregate[]> {
    return [...this.branches.values()]
      .filter((value) => value.campaign_id === campaignId)
      .map(deepClone)
      .sort((left, right) => left.branch_id.localeCompare(right.branch_id));
  }

  async loadScene(sceneId: StableId): Promise<CampaignScene | null> {
    const value = this.scenes.get(sceneId);
    return value ? deepClone(value) : null;
  }

  async listScenes(campaignId: StableId): Promise<CampaignScene[]> {
    return [...this.scenes.values()]
      .filter((value) => value.campaign_id === campaignId)
      .map(deepClone)
      .sort((left, right) => left.started_at.localeCompare(right.started_at));
  }

  async loadHandoff(
    handoffId: StableId,
  ): Promise<SceneHandoffRecord | null> {
    const value = this.handoffs.get(handoffId);
    return value ? deepClone(value) : null;
  }

  async listHandoffs(campaignId: StableId): Promise<SceneHandoffRecord[]> {
    return [...this.handoffs.values()]
      .filter((value) => value.campaign_id === campaignId)
      .map(deepClone)
      .sort((left, right) =>
        left.committed_at.localeCompare(right.committed_at),
      );
  }

  async loadBinding(bindingId: StableId): Promise<ChatBinding | null> {
    const value = this.bindings.get(bindingId);
    return value ? deepClone(value) : null;
  }

  async loadBindingByChatId(chatId: string): Promise<ChatBinding | null> {
    const value = [...this.bindings.values()].find(
      (binding) => binding.chat_id === chatId,
    );
    return value ? deepClone(value) : null;
  }

  async listBindings(campaignId: StableId): Promise<ChatBinding[]> {
    return [...this.bindings.values()]
      .filter((value) => value.campaign_id === campaignId)
      .map(deepClone);
  }

  async loadEvent(eventId: StableId): Promise<ObservedEvent | null> {
    const value = this.events.get(eventId);
    return value ? deepClone(value) : null;
  }

  async listEvents(campaignId: StableId, branchId?: StableId): Promise<ObservedEvent[]> {
    return [...this.events.values()]
      .filter((value) => value.scope.campaign_id === campaignId)
      .filter((value) => !branchId || value.scope.branch_id === branchId)
      .map(deepClone)
      .sort((left, right) => left.created_at.localeCompare(right.created_at));
  }

  async loadKnowledgeTransfer(transferId: StableId): Promise<KnowledgeTransfer | null> {
    const value = this.knowledgeTransfers.get(transferId);
    return value ? deepClone(value) : null;
  }

  async listKnowledgeTransfers(
    campaignId: StableId,
    branchId?: StableId,
    knowerId?: StableId,
  ): Promise<KnowledgeTransfer[]> {
    return [...this.knowledgeTransfers.values()]
      .filter((value) => value.scope.campaign_id === campaignId)
      .filter((value) => !branchId || value.scope.branch_id === branchId)
      .filter((value) => !knowerId || value.knower_id === knowerId)
      .map(deepClone)
      .sort((left, right) => left.created_at.localeCompare(right.created_at));
  }

  async loadCharacterOverlay(overlayId: StableId): Promise<BranchCharacterOverlay | null> {
    const value = this.characterOverlays.get(overlayId);
    return value ? deepClone(value) : null;
  }

  async listCharacterOverlays(
    campaignId: StableId,
    branchId?: StableId,
  ): Promise<BranchCharacterOverlay[]> {
    return [...this.characterOverlays.values()]
      .filter((value) => value.campaign_id === campaignId)
      .filter((value) => !branchId || value.branch_id === branchId)
      .map(deepClone);
  }

  async loadTrackerTemplate(templateId: StableId): Promise<TrackerTemplate | null> {
    const value = this.trackerTemplates.get(templateId);
    return value ? deepClone(value) : null;
  }

  async listTrackerTemplates(): Promise<TrackerTemplate[]> {
    return [...this.trackerTemplates.values()].map(deepClone);
  }

  async loadTrackerProposal(proposalId: StableId): Promise<TrackerProposal | null> {
    const value = this.trackerProposals.get(proposalId);
    return value ? deepClone(value) : null;
  }

  async listTrackerProposals(
    campaignId: StableId,
    branchId?: StableId,
  ): Promise<TrackerProposal[]> {
    return [...this.trackerProposals.values()]
      .filter((value) => value.campaign_id === campaignId)
      .filter((value) => !branchId || value.branch_id === branchId)
      .map(deepClone);
  }

  async listTrackerAudit(
    campaignId: StableId,
    branchId?: StableId,
  ): Promise<TrackerAuditRecord[]> {
    return [...this.trackerAudit.values()]
      .filter((value) => value.campaign_id === campaignId)
      .filter((value) => !branchId || value.branch_id === branchId)
      .map(deepClone);
  }

  async commit(mutation: CampaignStorageMutation): Promise<void> {
    const next = {
      campaigns: new Map(this.campaigns),
      branches: new Map(this.branches),
      scenes: new Map(this.scenes),
      handoffs: new Map(this.handoffs),
      bindings: new Map(this.bindings),
      events: new Map(this.events),
      knowledgeTransfers: new Map(this.knowledgeTransfers),
      characterOverlays: new Map(this.characterOverlays),
      trackerTemplates: new Map(this.trackerTemplates),
      trackerProposals: new Map(this.trackerProposals),
      trackerAudit: new Map(this.trackerAudit),
      characterInstances: new Map(this.characterInstances),
    };
    for (const value of mutation.campaigns ?? []) {
      next.campaigns.set(value.campaign_id, deepClone(value));
    }
    for (const value of mutation.branches ?? []) {
      next.branches.set(value.branch_id, deepClone(value));
    }
    for (const value of mutation.scenes ?? []) {
      next.scenes.set(value.scene_id, deepClone(value));
    }
    for (const value of mutation.handoffs ?? []) {
      next.handoffs.set(value.handoff_id, deepClone(value));
    }
    for (const value of mutation.bindings ?? []) {
      next.bindings.set(value.chat_binding_id, deepClone(value));
    }
    for (const value of mutation.events ?? []) next.events.set(value.event_id, deepClone(value));
    for (const value of mutation.knowledge_transfers ?? []) next.knowledgeTransfers.set(value.transfer_id, deepClone(value));
    for (const value of mutation.character_overlays ?? []) next.characterOverlays.set(value.overlay_id, deepClone(value));
    for (const value of mutation.tracker_templates ?? []) next.trackerTemplates.set(value.template_id, deepClone(value));
    for (const value of mutation.tracker_proposals ?? []) next.trackerProposals.set(value.proposal_id, deepClone(value));
    for (const value of mutation.tracker_audit ?? []) {
      if (next.trackerAudit.has(value.audit_id)) {
        throw new Error('CAMPAIGN_TRACKER_AUDIT_COLLISION');
      }
      next.trackerAudit.set(value.audit_id, deepClone(value));
    }
    for (const value of mutation.character_instances ?? []) next.characterInstances.set(value.instance_id, deepClone(value));
    for (const id of mutation.remove_binding_ids ?? []) {
      next.bindings.delete(id);
    }
    for (const id of mutation.remove_branch_ids ?? []) next.branches.delete(id);
    for (const id of mutation.remove_scene_ids ?? []) next.scenes.delete(id);
    for (const id of mutation.remove_handoff_ids ?? []) next.handoffs.delete(id);
    for (const id of mutation.remove_event_ids ?? []) next.events.delete(id);
    for (const id of mutation.remove_knowledge_transfer_ids ?? []) next.knowledgeTransfers.delete(id);
    for (const id of mutation.remove_overlay_ids ?? []) next.characterOverlays.delete(id);
    for (const id of mutation.remove_tracker_proposal_ids ?? []) next.trackerProposals.delete(id);
    for (const id of mutation.remove_tracker_audit_ids ?? []) next.trackerAudit.delete(id);
    this.campaigns.clear();
    this.branches.clear();
    this.scenes.clear();
    this.handoffs.clear();
    this.bindings.clear();
    this.events.clear();
    this.knowledgeTransfers.clear();
    this.characterOverlays.clear();
    this.trackerTemplates.clear();
    this.trackerProposals.clear();
    this.trackerAudit.clear();
    this.characterInstances.clear();
    for (const [id, value] of next.campaigns) this.campaigns.set(id, value);
    for (const [id, value] of next.branches) this.branches.set(id, value);
    for (const [id, value] of next.scenes) this.scenes.set(id, value);
    for (const [id, value] of next.handoffs) this.handoffs.set(id, value);
    for (const [id, value] of next.bindings) this.bindings.set(id, value);
    for (const [id, value] of next.events) this.events.set(id, value);
    for (const [id, value] of next.knowledgeTransfers) this.knowledgeTransfers.set(id, value);
    for (const [id, value] of next.characterOverlays) this.characterOverlays.set(id, value);
    for (const [id, value] of next.trackerTemplates) this.trackerTemplates.set(id, value);
    for (const [id, value] of next.trackerProposals) this.trackerProposals.set(id, value);
    for (const [id, value] of next.trackerAudit) this.trackerAudit.set(id, value);
    for (const [id, value] of next.characterInstances) this.characterInstances.set(id, value);
  }

  async removeCampaign(campaignId: StableId): Promise<void> {
    const campaign = this.campaigns.get(campaignId);
    if (!campaign) return;
    this.campaigns.delete(campaignId);
    for (const [id, value] of this.branches) {
      if (value.campaign_id === campaignId) this.branches.delete(id);
    }
    for (const [id, value] of this.scenes) {
      if (value.campaign_id === campaignId) this.scenes.delete(id);
    }
    for (const [id, value] of this.handoffs) {
      if (value.campaign_id === campaignId) this.handoffs.delete(id);
    }
    for (const [id, value] of this.bindings) {
      if (value.campaign_id === campaignId) this.bindings.delete(id);
    }
    for (const [id, value] of this.events) {
      if (value.scope.campaign_id === campaignId) this.events.delete(id);
    }
    for (const [id, value] of this.knowledgeTransfers) {
      if (value.scope.campaign_id === campaignId) this.knowledgeTransfers.delete(id);
    }
    for (const [id, value] of this.characterOverlays) {
      if (value.campaign_id === campaignId) this.characterOverlays.delete(id);
    }
    for (const [id, value] of this.trackerProposals) {
      if (value.campaign_id === campaignId) this.trackerProposals.delete(id);
    }
    for (const [id, value] of this.trackerAudit) {
      if (value.campaign_id === campaignId) this.trackerAudit.delete(id);
    }
  }
}
