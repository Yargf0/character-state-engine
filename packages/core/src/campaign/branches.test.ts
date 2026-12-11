import { describe, expect, it } from 'vitest';
import type {
  BranchCharacterOverlay,
  CampaignTracker,
  SceneHandoffRecord,
} from '@character-state-engine/contracts';
import { characterFixture, relationshipFixture, stateFixture } from '../../test/fixtures.js';
import { CharacterEngine } from '../engine.js';
import { InMemoryStorage } from '../storage.js';
import { deepClone, sha256 } from '../utils.js';
import { CampaignEngine } from './engine.js';
import { InMemoryCampaignStorage } from './storage.js';

function resourceTracker(
  trackerId: string,
  campaignId: string,
  branchId: string,
  actorId: string,
): CampaignTracker {
  return {
    contract_version: '1.0.0',
    tracker_id: trackerId,
    template_id: 'tracker_template_resource',
    campaign_id: campaignId,
    branch_id: branchId,
    kind: 'resource',
    title: 'Branch cleanup resource',
    status: 'active',
    owner_id: actorId,
    participant_ids: [actorId],
    parent_tracker_id: null,
    prerequisite_tracker_ids: [],
    data: { current: 1, maximum: 1, unit: 'item' },
    source_event_ids: [],
    source_refs: [],
    created_revision: 0,
    updated_revision: 0,
    created_at: '2026-08-10T00:00:00.000Z',
    updated_at: '2026-08-10T00:00:00.000Z',
  };
}

async function setup() {
  const characterStorage = new InMemoryStorage();
  const characterEngine = new CharacterEngine(
    characterStorage,
    relationshipFixture(),
  );
  const core = characterFixture();
  const state = stateFixture();
  state.schema_version = '1.0.0';
  const character = await characterEngine.initialize(
    'instance_branch_mara_001',
    { ...core, schema_version: '1.0.0' },
    state,
  );
  const storage = new InMemoryCampaignStorage();
  await storage.commit({ character_instances: [character] });
  const engine = new CampaignEngine(storage);
  const campaign = await engine.create({
    title: 'Branch isolation test',
    chat_id: 'branch_chat_canonical_001',
    chat_binding_id: 'branch_binding_canonical_001',
    character_id: state.character_id,
    character_instance_id: character.instance_id,
    display_name: core.identity.display_name,
  });
  const overlay: BranchCharacterOverlay = {
    overlay_id: 'branch_overlay_source_001',
    campaign_id: campaign.campaign.campaign_id,
    branch_id: campaign.branch.branch_id,
    character_id: state.character_id,
    character_instance_id: character.instance_id,
    base_character_revision: character.head.revision,
    overlay_revision: 0,
    relationship: deepClone(character.head.state.relationship),
    memories: deepClone(character.head.memories),
    state: { ...deepClone(character.head.state), revision: 0 },
    checkpoints: [],
    records: [],
    pending: [],
    processed_message_ids: [],
    processed_proposal_ids: [],
    processed_event_ids: [],
    divergent_since_message_id: null,
    audit: [],
    applied_event_ids: [],
    updated_at: '2026-07-21T00:00:00.000Z',
  };
  return { storage, engine, campaign, character, overlay };
}

describe('Campaign branch isolation', () => {
  it('starts a fork with no dangling inherited handoff and remains promotable', async () => {
    const { storage, engine, campaign, character, overlay } = await setup();
    const parent = deepClone(campaign.branch);
    parent.head.state.latest_handoff_id = 'parent_handoff_001';
    parent.head.state_hash = await sha256(parent.head.state);
    parent.checkpoints = [deepClone(parent.head)];
    await storage.commit({
      branches: [parent],
      handoffs: [{
        schema_version: '2.0.0',
        handoff_id: 'parent_handoff_001',
        campaign_id: parent.campaign_id,
        branch_id: parent.branch_id,
        scene_id: campaign.scenes[0]!.scene_id,
        proposal: {} as SceneHandoffRecord['proposal'],
        status: 'committed',
        committed_revision: parent.head.revision,
        committed_at: '2026-07-21T00:00:00.000Z',
        rolled_back_at: null,
      }],
    });

    const fork = await engine.fork(campaign.campaign.campaign_id, {
      checkpoint_id: parent.head.checkpoint_id,
      character_overlays: [overlay],
    });

    expect(fork.branch.head.state.latest_handoff_id).toBeNull();
    expect(fork.scenes[0]?.incoming_handoff_id).toBeNull();
    expect(fork.handoffs).toEqual([]);
    await expect(engine.loadBranchSnapshot(
      campaign.campaign.campaign_id,
      fork.branch.branch_id,
    )).resolves.not.toBeNull();
    await expect(engine.diagnose(
      campaign.campaign.campaign_id,
      fork.branch.branch_id,
    )).resolves.toMatchObject({ valid: true });
    const review = await engine.compareBranches(
      campaign.campaign.campaign_id,
      campaign.branch.branch_id,
      fork.branch.branch_id,
    );
    await expect(engine.promoteBranch(
      campaign.campaign.campaign_id,
      fork.branch.branch_id,
      [character],
      review,
    )).resolves.toMatchObject({ branch: { status: 'canonical' } });
  });

  it('keeps draft character state isolated until reviewed promotion', async () => {
    const { storage, engine, campaign, character, overlay } = await setup();
    const fork = await engine.fork(campaign.campaign.campaign_id, {
      checkpoint_id: campaign.branch.head.checkpoint_id,
      character_overlays: [overlay],
    });
    const changed = deepClone(fork.character_overlays[0]!);
    changed.overlay_revision = 1;
    changed.state!.revision = 1;
    changed.state!.goals.immediate = 'Follow the alternate tunnel.';
    changed.updated_at = '2026-07-21T01:00:00.000Z';
    await storage.commit({ character_overlays: [changed] });

    const canonicalBefore = await storage.loadCharacterInstance(character.instance_id);
    expect(canonicalBefore?.head.state.goals.immediate)
      .toBe(character.head.state.goals.immediate);

    const review = await engine.compareBranches(
      campaign.campaign.campaign_id,
      campaign.branch.branch_id,
      fork.branch.branch_id,
    );
    const promoted = await engine.promoteBranch(
      campaign.campaign.campaign_id,
      fork.branch.branch_id,
      [character],
      review,
    );
    const canonicalAfter = await storage.loadCharacterInstance(character.instance_id);
    expect(canonicalAfter?.head.state.goals.immediate).toBe('Follow the alternate tunnel.');
    expect(canonicalAfter?.head.revision).toBe(character.head.revision + 1);
    expect(promoted.branch.status).toBe('canonical');
    expect(promoted.branches.find((value) => value.branch_id === campaign.branch.branch_id)?.status)
      .toBe('superseded');
  });

  it('blocks stale promotion without partial branch or character writes', async () => {
    const { storage, engine, campaign, character, overlay } = await setup();
    const fork = await engine.fork(campaign.campaign.campaign_id, {
      checkpoint_id: campaign.branch.head.checkpoint_id,
      character_overlays: [overlay],
    });
    const staleCharacter = deepClone(character);
    staleCharacter.head.revision += 1;
    staleCharacter.head.state.revision += 1;
    const campaignBytes = JSON.stringify(await storage.loadCampaign(campaign.campaign.campaign_id));
    const branchBytes = JSON.stringify(await storage.loadBranch(fork.branch.branch_id));

    const review = await engine.compareBranches(
      campaign.campaign.campaign_id,
      campaign.branch.branch_id,
      fork.branch.branch_id,
    );
    await expect(engine.promoteBranch(
      campaign.campaign.campaign_id,
      fork.branch.branch_id,
      [staleCharacter],
      review,
    )).rejects.toThrow('CAMPAIGN_PROMOTION_CHARACTER_STALE');
    expect(JSON.stringify(await storage.loadCampaign(campaign.campaign.campaign_id)))
      .toBe(campaignBytes);
    expect(JSON.stringify(await storage.loadBranch(fork.branch.branch_id)))
      .toBe(branchBytes);
    expect((await storage.loadCharacterInstance(character.instance_id))?.head.revision)
      .toBe(character.head.revision);
  });

  it('loads only the selected branch overlays', async () => {
    const { engine, campaign, overlay } = await setup();
    const first = await engine.fork(campaign.campaign.campaign_id, {
      checkpoint_id: campaign.branch.head.checkpoint_id,
      character_overlays: [overlay],
    });
    const second = await engine.fork(campaign.campaign.campaign_id, {
      checkpoint_id: campaign.branch.head.checkpoint_id,
      character_overlays: [overlay],
    });
    expect(first.branch.branch_id).not.toBe(second.branch.branch_id);
    expect(first.character_overlays).toHaveLength(1);
    expect(second.character_overlays).toHaveLength(1);
    expect(first.character_overlays[0]?.branch_id).toBe(first.branch.branch_id);
    expect(second.character_overlays[0]?.branch_id).toBe(second.branch.branch_id);
    expect(first.character_overlays[0]?.overlay_id)
      .not.toBe(second.character_overlays[0]?.overlay_id);
  });

  it('atomically removes tracker proposals and audit for a permanently deleted branch', async () => {
    const { storage, engine, campaign, character, overlay } = await setup();
    const campaignId = campaign.campaign.campaign_id;
    const canonicalBranchId = campaign.branch.branch_id;
    const actorId = character.head.state.character_id;
    const fork = await engine.fork(campaignId, {
      checkpoint_id: campaign.branch.head.checkpoint_id,
      character_overlays: [overlay],
    });
    const draftTracker = resourceTracker(
      'tracker_cleanup_draft',
      campaignId,
      fork.branch.branch_id,
      actorId,
    );
    const draftProposal = await engine.trackerEngine.prepareProposal({
      campaign_id: campaignId,
      branch_id: fork.branch.branch_id,
      tracker_id: draftTracker.tracker_id,
      template_id: draftTracker.template_id,
      source: 'manual',
      after: draftTracker,
      patch: [],
      reason: 'Draft cleanup fixture',
    });
    await engine.trackerEngine.applyProposal(draftProposal.proposal_id);

    const canonicalTracker = resourceTracker(
      'tracker_cleanup_canonical',
      campaignId,
      canonicalBranchId,
      actorId,
    );
    const canonicalProposal = await engine.trackerEngine.prepareProposal({
      campaign_id: campaignId,
      branch_id: canonicalBranchId,
      tracker_id: canonicalTracker.tracker_id,
      template_id: canonicalTracker.template_id,
      source: 'manual',
      after: canonicalTracker,
      patch: [],
      reason: 'Canonical retention fixture',
    });
    await engine.trackerEngine.applyProposal(canonicalProposal.proposal_id);
    await engine.abandonBranch(campaignId, fork.branch.branch_id);

    expect(await storage.listTrackerAudit(campaignId, fork.branch.branch_id)).toHaveLength(1);
    expect(await storage.listTrackerAudit(campaignId, canonicalBranchId)).toHaveLength(1);
    await engine.cleanupBranch(campaignId, fork.branch.branch_id);

    await expect(storage.loadBranch(fork.branch.branch_id)).resolves.toBeNull();
    await expect(storage.loadTrackerProposal(draftProposal.proposal_id)).resolves.toBeNull();
    await expect(storage.listTrackerAudit(campaignId, fork.branch.branch_id)).resolves.toEqual([]);
    await expect(storage.loadTrackerProposal(canonicalProposal.proposal_id)).resolves.not.toBeNull();
    await expect(storage.listTrackerAudit(campaignId, canonicalBranchId)).resolves.toHaveLength(1);
  });
});
