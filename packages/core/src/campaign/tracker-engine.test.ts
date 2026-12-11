import { describe, expect, it } from 'vitest';
import type { CampaignTracker, ObservedEvent, TrackerTrigger } from '@character-state-engine/contracts';
import { CampaignEngine } from './engine.js';
import { InMemoryCampaignStorage } from './storage.js';
import { deepClone, sha256 } from '../utils.js';

async function setup() {
  const storage = new InMemoryCampaignStorage();
  const engine = new CampaignEngine(storage);
  const snapshot = await engine.create({
    title: 'Tracker test campaign',
    chat_id: 'tracker_chat_001',
    chat_binding_id: 'tracker_binding_001',
    character_id: 'alice',
    character_instance_id: 'instance_alice',
    display_name: 'Alice',
  });
  return { storage, engine, snapshot };
}

function resourceTracker(campaignId: string, branchId: string): CampaignTracker {
  return {
    contract_version: '1.0.0',
    tracker_id: 'tracker_torch_supply_001',
    template_id: 'tracker_template_resource',
    campaign_id: campaignId,
    branch_id: branchId,
    kind: 'resource',
    title: 'Torch supply',
    status: 'active',
    owner_id: 'alice',
    participant_ids: ['alice'],
    parent_tracker_id: null,
    prerequisite_tracker_ids: [],
    data: { current: 3, maximum: 5, unit: 'torches' },
    source_event_ids: [],
    source_refs: [],
    created_revision: 0,
    updated_revision: 0,
    created_at: '2026-07-21T00:00:00.000Z',
    updated_at: '2026-07-21T00:00:00.000Z',
  };
}

describe('CampaignTrackerEngine', () => {
  it('keeps Reject metadata-only and applies tracker changes atomically', async () => {
    const { storage, engine, snapshot } = await setup();
    const tracker = resourceTracker(
      snapshot.campaign.campaign_id,
      snapshot.branch.branch_id,
    );
    const create = await engine.trackerEngine.prepareProposal({
      campaign_id: snapshot.campaign.campaign_id,
      branch_id: snapshot.branch.branch_id,
      tracker_id: tracker.tracker_id,
      template_id: tracker.template_id,
      source: 'manual',
      after: tracker,
      patch: [],
      reason: 'Create reviewed resource tracker.',
    });
    const applied = await engine.trackerEngine.applyProposal(create.proposal_id);
    expect(applied.head.revision).toBe(1);
    expect(applied.head.state.trackers[tracker.tracker_id]?.data).toEqual(tracker.data);
    expect(applied.records).toHaveLength(1);
    expect(applied.records[0]).toMatchObject({
      record_type: 'tracker_apply',
      tracker_proposal_id: create.proposal_id,
      revision_before: 0,
      revision_after: 1,
      checkpoint_before_id: snapshot.branch.head.checkpoint_id,
      checkpoint_after_id: applied.head.checkpoint_id,
    });
    const trackerRecord = applied.records[0]!;
    if (trackerRecord.record_type !== 'tracker_apply') throw new Error('EXPECTED_TRACKER_RECORD');
    expect((await storage.listTrackerAudit(
      snapshot.campaign.campaign_id,
      snapshot.branch.branch_id,
    ))[0]?.audit_id).toBe(trackerRecord.tracker_audit_id);
    await expect(engine.diagnose(snapshot.campaign.campaign_id)).resolves.toMatchObject({ valid: true });

    const changed = deepClone(applied.head.state.trackers[tracker.tracker_id]!);
    changed.data = { current: 2, maximum: 5, unit: 'torches' };
    const reject = await engine.trackerEngine.prepareProposal({
      campaign_id: snapshot.campaign.campaign_id,
      branch_id: snapshot.branch.branch_id,
      tracker_id: tracker.tracker_id,
      template_id: tracker.template_id,
      source: 'manual',
      after: changed,
      patch: [{ op: 'replace', path: '/current', value: 2 }],
      reason: 'Reject this preview.',
    });
    const bytesBefore = JSON.stringify((await engine.load(snapshot.campaign.campaign_id))!.branch);
    await engine.trackerEngine.rejectProposal(reject.proposal_id);
    const bytesAfter = JSON.stringify((await engine.load(snapshot.campaign.campaign_id))!.branch);
    expect(bytesAfter).toBe(bytesBefore);
  });

  it('migrates a legacy tracker head through a monotonic bridge record', async () => {
    const { storage, engine, snapshot } = await setup();
    const legacy = deepClone(snapshot.branch);
    const legacyState = legacy.head.state as unknown as {
      schema_version: string;
      trackers?: unknown;
      tracker_triggers?: unknown;
    };
    legacyState.schema_version = '1.0.0';
    delete legacyState.trackers;
    delete legacyState.tracker_triggers;
    legacy.head.state_hash = await sha256(legacy.head.state);
    legacy.checkpoints = [deepClone(legacy.head)];
    const preservedCheckpoint = JSON.stringify(legacy.checkpoints[0]);
    await storage.commit({ branches: [legacy] });

    const migrated = await engine.trackerEngine.ensureBranchMigrated(
      snapshot.campaign.campaign_id,
      snapshot.branch.branch_id,
    );
    expect(migrated.head.revision).toBe(1);
    expect(migrated.checkpoints).toHaveLength(2);
    expect(JSON.stringify(migrated.checkpoints[0])).toBe(preservedCheckpoint);
    expect(migrated.records).toHaveLength(1);
    expect(migrated.records[0]).toMatchObject({
      record_type: 'migration',
      migration_kind: 'legacy_trackers',
      source_schema_version: '1.0.0',
      target_schema_version: '2.0.0',
      revision_before: 0,
      revision_after: 1,
      checkpoint_before_id: legacy.head.checkpoint_id,
      checkpoint_after_id: migrated.head.checkpoint_id,
    });
    await expect(engine.diagnose(snapshot.campaign.campaign_id)).resolves.toMatchObject({ valid: true });

    const second = await engine.trackerEngine.ensureBranchMigrated(
      snapshot.campaign.campaign_id,
      snapshot.branch.branch_id,
    );
    expect(second.head.revision).toBe(1);
    expect(second.records).toHaveLength(1);
  });

  it('fires event triggers idempotently across reload', async () => {
    const { engine, snapshot } = await setup();
    const tracker = resourceTracker(snapshot.campaign.campaign_id, snapshot.branch.branch_id);
    const create = await engine.trackerEngine.prepareProposal({
      campaign_id: snapshot.campaign.campaign_id,
      branch_id: snapshot.branch.branch_id,
      tracker_id: tracker.tracker_id,
      template_id: tracker.template_id,
      source: 'manual',
      after: tracker,
      patch: [],
      reason: 'Create tracker.',
    });
    await engine.trackerEngine.applyProposal(create.proposal_id);

    const trigger: TrackerTrigger = {
      trigger_id: 'tracker_trigger_torch_used_001',
      tracker_id: tracker.tracker_id,
      kind: 'event',
      event_type: 'torch_used',
      due_at: null,
      predicates: [{ path: '/current', comparison: 'gt', value: 0 }],
      patch: [{ op: 'replace', path: '/current', value: 2 }],
      enabled: true,
      last_fired_key: null,
    };
    const current = (await engine.load(snapshot.campaign.campaign_id))!
      .branch.head.state.trackers[tracker.tracker_id]!;
    const configure = await engine.trackerEngine.prepareProposal({
      campaign_id: snapshot.campaign.campaign_id,
      branch_id: snapshot.branch.branch_id,
      tracker_id: tracker.tracker_id,
      template_id: tracker.template_id,
      source: 'manual',
      after: deepClone(current),
      patch: [],
      trigger_after: trigger,
      reason: 'Configure reviewed event trigger.',
    });
    await engine.trackerEngine.applyProposal(configure.proposal_id);

    const event: ObservedEvent = {
      ledger_version: '1.0.0',
      event_id: 'observed_event_torch_used_001',
      identity_key: 'd'.repeat(64),
      event_type: 'torch_used',
      summary: 'Alice used one torch.',
      scope: {
        campaign_id: snapshot.campaign.campaign_id,
        branch_id: snapshot.branch.branch_id,
        scene_id: snapshot.scenes[0]!.scene_id,
        character_instance_ids: ['instance_alice'],
      },
      actor_id: 'alice',
      target_ids: [],
      participant_ids: ['alice'],
      witness_ids: ['alice'],
      absent_character_ids: [],
      secrecy: 'public',
      source_refs: [],
      confidence: 1,
      created_at: '2026-07-21T00:00:00.000Z',
    };
    const first = await engine.trackerEngine.proposalsForEvent(event);
    const duplicateBeforeApply = await engine.trackerEngine.proposalsForEvent(event);
    expect(first).toHaveLength(1);
    expect(duplicateBeforeApply[0]?.proposal_id).toBe(first[0]?.proposal_id);
    await engine.trackerEngine.applyProposal(first[0]!.proposal_id);

    const reloaded = new CampaignEngine(engine.storage);
    expect(await reloaded.trackerEngine.proposalsForEvent(event)).toHaveLength(0);
    const final = await reloaded.load(snapshot.campaign.campaign_id);
    expect(final?.branch.head.state.trackers[tracker.tracker_id]?.data)
      .toEqual({ current: 2, maximum: 5, unit: 'torches' });
  });

  it('checks due-time triggers only when explicitly requested', async () => {
    const { engine, snapshot } = await setup();
    const tracker = resourceTracker(snapshot.campaign.campaign_id, snapshot.branch.branch_id);
    const create = await engine.trackerEngine.prepareProposal({
      campaign_id: snapshot.campaign.campaign_id,
      branch_id: snapshot.branch.branch_id,
      tracker_id: tracker.tracker_id,
      template_id: tracker.template_id,
      source: 'manual',
      after: tracker,
      patch: [],
      reason: 'Create tracker.',
    });
    await engine.trackerEngine.applyProposal(create.proposal_id);
    const current = (await engine.load(snapshot.campaign.campaign_id))!
      .branch.head.state.trackers[tracker.tracker_id]!;
    const trigger: TrackerTrigger = {
      trigger_id: 'tracker_trigger_time_001',
      tracker_id: tracker.tracker_id,
      kind: 'time',
      event_type: null,
      due_at: '2026-07-21T10:00:00.000Z',
      predicates: [],
      patch: [{ op: 'replace', path: '/current', value: 1 }],
      enabled: true,
      last_fired_key: null,
    };
    const configure = await engine.trackerEngine.prepareProposal({
      campaign_id: snapshot.campaign.campaign_id,
      branch_id: snapshot.branch.branch_id,
      tracker_id: tracker.tracker_id,
      template_id: tracker.template_id,
      source: 'manual',
      after: deepClone(current),
      patch: [],
      trigger_after: trigger,
      reason: 'Configure manual time check.',
    });
    await engine.trackerEngine.applyProposal(configure.proposal_id);
    const before = (await engine.load(snapshot.campaign.campaign_id))!.branch.head.revision;
    const proposals = await engine.trackerEngine.proposalsForDueTime(
      snapshot.campaign.campaign_id,
      snapshot.branch.branch_id,
      '2026-07-21T11:00:00.000Z',
    );
    const after = (await engine.load(snapshot.campaign.campaign_id))!.branch.head.revision;
    expect(proposals).toHaveLength(1);
    expect(after).toBe(before);
  });
});
