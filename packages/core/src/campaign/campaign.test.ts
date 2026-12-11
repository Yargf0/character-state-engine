import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_SCHEMA_VERSION,
  type CampaignOperation,
  type CampaignProposalContext,
  type SceneHandoffProposal,
  type SourceRef,
} from '@character-state-engine/contracts';
import { CampaignEngine } from './engine.js';
import { InMemoryCampaignStorage } from './storage.js';
import {
  packCampaignPrompt,
  renderCampaignPromptBlocks,
} from './prompt.js';
import { packPrompt, PromptBudgetError } from '../prompt-packer.js';

const sourceRef: SourceRef = {
  message_id: 'message_scene_001',
  chat_binding_id: 'chat_binding_001',
  swipe_id: null,
  content_hash: 'a'.repeat(64),
};

async function setup() {
  const storage = new InMemoryCampaignStorage();
  const engine = new CampaignEngine(storage);
  const snapshot = await engine.create({
    title: 'Prison Rescue',
    description: 'Free Boris without losing campaign truth.',
    chat_id: 'Alice - Gate',
    chat_binding_id: sourceRef.chat_binding_id,
    character_id: 'alice',
    character_instance_id: 'instance_alice',
    display_name: 'Alice',
    scene_title: 'Gate',
    location_id: 'prison_gate',
  });
  const scene = snapshot.scenes[0]!;
  const context: CampaignProposalContext = {
    expected_campaign_id: snapshot.campaign.campaign_id,
    expected_branch_id: snapshot.branch.branch_id,
    expected_scene_id: scene.scene_id,
    expected_base_revision: 0,
    expected_source_refs: [sourceRef],
    expected_source_hash: 'b'.repeat(64),
  };
  return { storage, engine, snapshot, scene, context };
}

function proposal(
  context: CampaignProposalContext,
  operations: CampaignOperation[],
): SceneHandoffProposal {
  return {
    schema_version: CAMPAIGN_SCHEMA_VERSION,
    proposal_id: 'campaign_proposal_001',
    handoff_id: 'campaign_handoff_001',
    campaign_id: context.expected_campaign_id,
    branch_id: context.expected_branch_id,
    scene_id: context.expected_scene_id,
    base_revision: context.expected_base_revision,
    source_refs: context.expected_source_refs,
    source_hash: context.expected_source_hash,
    scene_summary: 'Alice passed the outer gate.',
    events: [
      {
        ledger_version: '1.0.0',
        event_id: 'campaign_event_001',
        identity_key: 'c'.repeat(64),
        event_type: 'gate_passed',
        summary: 'The outer gate was passed.',
        scope: {
          campaign_id: context.expected_campaign_id,
          branch_id: context.expected_branch_id,
          scene_id: context.expected_scene_id,
          character_instance_ids: ['instance_alice'],
        },
        actor_id: 'alice',
        target_ids: [],
        participant_ids: ['alice'],
        witness_ids: ['alice'],
        absent_character_ids: [],
        secrecy: 'public',
        source_refs: context.expected_source_refs.map((ref) => ({
          ...ref,
          chronological_index: 0,
          timestamp: null,
          role: 'character' as const,
        })),
        confidence: 1,
        created_at: '2026-07-20T00:00:00.000Z',
      },
    ],
    relationship_impacts: [],
    operations,
    next_scene_seed: {
      suggested_title: 'Cell Block',
      location_id: 'cell_block',
      present_character_ids: ['alice'],
      immediate_objective_ids: [],
      opening_context: 'Alice enters the cell block.',
    },
  };
}

function operation<T extends CampaignOperation>(
  value: Omit<
    T,
    'operation_id' | 'source_event_id' | 'reason' | 'evidence_source_refs'
  >,
  index: number,
): T {
  return {
    ...value,
    operation_id: `campaign_operation_${index}`,
    source_event_id: 'campaign_event_001',
    reason: 'Explicit scene evidence.',
    evidence_source_refs: [sourceRef],
  } as T;
}

describe('CampaignEngine Alpha', () => {
  it('packs mandatory truth within the hard budget and omits history first', async () => {
    const counter = {
      count: async (text: string) => Math.ceil(text.length / 4),
      truncate: async (text: string, limit: number) => text.slice(0, limit * 4),
    };
    const packed = await packPrompt(
      [{
        id: 'campaign',
        prefix: '',
        suffix: '',
        blocks: [
          {
            id: 'campaign_truth',
            priority: 0,
            mandatory: true,
            text: `[CAMPAIGN TRUTH]\ncritical=true\n${'fact '.repeat(500)}`,
            minimumText: '[CAMPAIGN TRUTH]\ncritical=true',
            softTokenLimit: 160,
          },
          {
            id: 'relevant_campaign_history',
            priority: 4,
            mandatory: false,
            text: `[RELEVANT CAMPAIGN HISTORY]\n${'old '.repeat(500)}`,
            minimumText: '[RELEVANT CAMPAIGN HISTORY]\nold',
            softTokenLimit: 160,
          },
        ],
      }],
      counter,
      80,
      256,
    );

    expect(packed.tokenCount).toBeLessThanOrEqual(80);
    expect(packed.text).toContain('critical=true');
    expect(packed.omittedBlockIds).toContain('relevant_campaign_history');
    expect(packed.diagnostics.responseReserve).toBe(256);
    expect(packed.diagnostics.blocks.map((block) => block.layer)).toEqual([
      'campaign',
      'campaign',
    ]);
  });

  it('fails explicitly when mandatory canonical minimum cannot fit', async () => {
    const counter = {
      count: async (text: string) => Math.ceil(text.length / 4),
      truncate: async (text: string, limit: number) => text.slice(0, limit * 4),
    };
    await expect(packPrompt(
      [{
        id: 'character',
        prefix: '[Character Engine: canonical continuity]',
        suffix: '[/Character Engine]',
        blocks: [{
          id: 'character_core',
          priority: 0,
          mandatory: true,
          text: `[CHARACTER CORE]\n${'required '.repeat(40)}`,
          minimumText: `[CHARACTER CORE]\n${'required '.repeat(20)}`,
          softTokenLimit: 200,
        }],
      }],
      counter,
      12,
    )).rejects.toBeInstanceOf(PromptBudgetError);
  });

  it('creates a campaign around the existing character instance', async () => {
    const { snapshot } = await setup();

    expect(snapshot.branch.head.revision).toBe(0);
    expect(snapshot.scenes[0]?.status).toBe('active');
    expect(
      snapshot.campaign.participants.alice?.character_instance_id,
    ).toBe('instance_alice');
  });

  it('commits a full manual handoff atomically', async () => {
    const { engine, context } = await setup();
    const operations: CampaignOperation[] = [
      operation(
        {
          op: 'set_campaign_flag',
          payload: { flag_id: 'gate_open', value: true },
        },
        1,
      ),
      operation(
        {
          op: 'add_objective',
          payload: {
            objective: {
              objective_id: 'objective_free_boris',
              parent_id: null,
              title: 'Free Boris',
              description: 'Reach the cell and escape.',
              status: 'active',
              prerequisite_ids: [],
              completion_policy: 'manual',
              evidence_event_ids: [],
            },
          },
        },
        2,
      ),
      operation(
        {
          op: 'register_item',
          payload: {
            item: {
              item_id: 'item_prison_key',
              name: 'Prison key',
              condition: null,
              holdings: { alice: 1 },
            },
          },
        },
        3,
      ),
      operation(
        {
          op: 'assert_world_fact',
          payload: {
            fact_id: 'fact_gate_open',
            proposition: 'The outer prison gate is open.',
            subject_ids: ['prison_gate'],
            confidence: 1,
          },
        },
        4,
      ),
      operation(
        {
          op: 'set_character_belief',
          payload: {
            belief_id: 'belief_alice_gate',
            fact_id: 'fact_gate_open',
            knower_id: 'alice',
            proposition: 'Alice knows the outer gate is open.',
            epistemic_status: 'confirmed',
            confidence: 1,
          },
        },
        5,
      ),
      operation(
        {
          op: 'create_unresolved_thread',
          payload: {
            thread_id: 'thread_guard_alarm',
            title: 'Guard alarm',
            description: 'A delayed alarm may expose the escape.',
            urgency: 'high',
            participant_ids: ['alice'],
          },
        },
        6,
      ),
    ];

    const result = await engine.commitHandoff(
      proposal(context, operations),
      context,
      {
        start_message_id: sourceRef.message_id,
        end_message_id: sourceRef.message_id,
        start_index_snapshot: 0,
        end_index_snapshot: 0,
        source_fingerprint: context.expected_source_hash,
      },
    );

    expect(result.snapshot.branch.head.revision).toBe(1);
    expect(result.snapshot.branch.head.state.world.flags.gate_open).toBe(true);
    expect(result.snapshot.branch.head.state.items.item_prison_key?.holdings)
      .toEqual({ alice: 1 });
    expect(result.snapshot.scenes.find((scene) => scene.status === 'planned'))
      .toBeTruthy();
    expect(result.snapshot.handoffs[0]?.status).toBe('committed');
  });

  it('transfers item quantities without changing the total', async () => {
    const { engine, context, snapshot } = await setup();
    await engine.join(snapshot.campaign.campaign_id, {
      chat_id: 'Boris - Cell',
      chat_binding_id: 'chat_binding_boris',
      character_id: 'boris',
      character_instance_id: 'instance_boris',
      display_name: 'Boris',
    });
    const operations: CampaignOperation[] = [
      operation(
        {
          op: 'register_item',
          payload: {
            item: {
              item_id: 'item_lockpicks',
              name: 'Lockpicks',
              condition: null,
              holdings: { alice: 3 },
            },
          },
        },
        1,
      ),
      operation(
        {
          op: 'transfer_item',
          payload: {
            item_id: 'item_lockpicks',
            from_owner_id: 'alice',
            to_owner_id: 'boris',
            quantity: 2,
          },
        },
        2,
      ),
    ];

    const result = await engine.commitHandoff(
      proposal(context, operations),
      context,
      {
        start_message_id: sourceRef.message_id,
        end_message_id: sourceRef.message_id,
        start_index_snapshot: 0,
        end_index_snapshot: 0,
        source_fingerprint: context.expected_source_hash,
      },
    );

    const holdings =
      result.snapshot.branch.head.state.items.item_lockpicks!.holdings;
    expect(holdings).toEqual({ alice: 1, boris: 2 });
    expect(Object.values(holdings).reduce((sum, value) => sum + value, 0))
      .toBe(3);
  });

  it('rejects invalid sequential operations without a partial commit', async () => {
    const { engine, context, snapshot } = await setup();
    const invalid = proposal(context, [
      operation(
        {
          op: 'set_campaign_flag',
          payload: { flag_id: 'must_not_commit', value: true },
        },
        1,
      ),
      operation(
        {
          op: 'transfer_item',
          payload: {
            item_id: 'missing_item',
            from_owner_id: 'alice',
            to_owner_id: 'alice',
            quantity: 1,
          },
        },
        2,
      ),
    ]);

    await expect(
      engine.commitHandoff(invalid, context, {
        start_message_id: sourceRef.message_id,
        end_message_id: sourceRef.message_id,
        start_index_snapshot: 0,
        end_index_snapshot: 0,
        source_fingerprint: context.expected_source_hash,
      }),
    ).rejects.toThrow('CAMPAIGN_ITEM_MISSING');
    const after = await engine.load(snapshot.campaign.campaign_id);
    expect(after?.branch.head.revision).toBe(0);
    expect(after?.branch.head.state.world.flags.must_not_commit).toBeUndefined();
  });

  it('keeps separate campaigns isolated', async () => {
    const { engine, snapshot } = await setup();
    const other = await engine.create({
      title: 'Other Campaign',
      chat_id: 'Alice - Other',
      chat_binding_id: 'chat_binding_other',
      character_id: 'alice',
      character_instance_id: 'instance_alice_other',
      display_name: 'Alice',
    });

    expect(other.campaign.campaign_id).not.toBe(snapshot.campaign.campaign_id);
    expect(other.branch.head.state).not.toBe(snapshot.branch.head.state);
  });

  it('rolls back only the latest handoff with monotonic revision', async () => {
    const { engine, context, snapshot } = await setup();
    await engine.commitHandoff(
      proposal(context, [
        operation(
          {
            op: 'set_campaign_flag',
            payload: { flag_id: 'temporary', value: true },
          },
          1,
        ),
      ]),
      context,
      {
        start_message_id: sourceRef.message_id,
        end_message_id: sourceRef.message_id,
        start_index_snapshot: 0,
        end_index_snapshot: 0,
        source_fingerprint: context.expected_source_hash,
      },
    );

    const result = await engine.rollbackLatest(snapshot.campaign.campaign_id);

    expect(result.snapshot.branch.head.revision).toBe(2);
    expect(result.snapshot.branch.head.state.world.flags.temporary)
      .toBeUndefined();
    expect(result.snapshot.handoffs[0]?.status).toBe('rolled_back');
    expect(result.snapshot.scenes.some((scene) => scene.status === 'stale'))
      .toBe(true);
  });

  it('renders scoped beliefs without turning rumor into truth', async () => {
    const { engine, context } = await setup();
    const result = await engine.commitHandoff(
      proposal(context, [
        operation(
          {
            op: 'set_character_belief',
            payload: {
              belief_id: 'belief_secret_tunnel',
              fact_id: null,
              knower_id: 'alice',
              proposition: 'There may be a secret tunnel.',
              epistemic_status: 'rumor',
              confidence: 0.4,
            },
          },
          1,
        ),
      ]),
      context,
      {
        start_message_id: sourceRef.message_id,
        end_message_id: sourceRef.message_id,
        start_index_snapshot: 0,
        end_index_snapshot: 0,
        source_fingerprint: context.expected_source_hash,
      },
    );
    const blocks = renderCampaignPromptBlocks(
      result.snapshot.campaign,
      result.snapshot.branch,
      result.next_scene,
      result.snapshot.handoffs,
      'alice',
    );
    const packed = await packCampaignPrompt(
      blocks,
      {
        count: async (text) => Math.ceil(text.length / 4),
        truncate: async (text, limit) => text.slice(0, limit * 4),
      },
      2_000,
    );

    expect(packed.text).toContain('You heard that');
    expect(packed.text).not.toContain('RUMOR [');
    expect(packed.text).toContain('There may be a secret tunnel.');
    expect(
      blocks.find((block) => block.id === 'campaign_truth')?.text,
    ).not.toContain('secret tunnel');
  });

  it('supports explicit invalidation and thread expiration in one reviewed transaction', async () => {
    const { engine, context } = await setup();
    const result = await engine.commitHandoff(
      proposal(context, [
        operation(
          {
            op: 'assert_world_fact',
            payload: {
              fact_id: 'fact_false_route',
              proposition: 'The eastern route is open.',
              subject_ids: ['prison'],
              confidence: 0.6,
            },
          },
          1,
        ),
        operation(
          {
            op: 'set_character_belief',
            payload: {
              belief_id: 'belief_false_route',
              fact_id: 'fact_false_route',
              knower_id: 'alice',
              proposition: 'Alice believes the eastern route is open.',
              epistemic_status: 'disputed',
              confidence: 0.5,
            },
          },
          2,
        ),
        operation(
          {
            op: 'invalidate_character_belief',
            payload: { belief_id: 'belief_false_route' },
          },
          3,
        ),
        operation(
          {
            op: 'invalidate_world_fact',
            payload: { fact_id: 'fact_false_route' },
          },
          4,
        ),
        operation(
          {
            op: 'create_unresolved_thread',
            payload: {
              thread_id: 'thread_eastern_route',
              title: 'Check the eastern route',
              description: 'The route may no longer matter.',
              urgency: 'low',
              participant_ids: ['alice'],
            },
          },
          5,
        ),
        operation(
          {
            op: 'expire_unresolved_thread',
            payload: { thread_id: 'thread_eastern_route' },
          },
          6,
        ),
      ]),
      context,
      {
        start_message_id: sourceRef.message_id,
        end_message_id: sourceRef.message_id,
        start_index_snapshot: 0,
        end_index_snapshot: 0,
        source_fingerprint: context.expected_source_hash,
      },
    );

    expect(
      result.snapshot.branch.head.state.facts.fact_false_route
        ?.invalidated_at_revision,
    ).toBe(1);
    expect(
      result.snapshot.branch.head.state.beliefs.belief_false_route
        ?.invalidated_at_revision,
    ).toBe(1);
    expect(
      result.snapshot.branch.head.state.unresolved_threads
        .thread_eastern_route?.status,
    ).toBe('expired');
  });

  it('can roll back the latest handoff after its source becomes stale', async () => {
    const { engine, context, snapshot } = await setup();
    await engine.commitHandoff(
      proposal(context, [
        operation(
          {
            op: 'set_campaign_flag',
            payload: { flag_id: 'stale_change', value: true },
          },
          1,
        ),
      ]),
      context,
      {
        start_message_id: sourceRef.message_id,
        end_message_id: sourceRef.message_id,
        start_index_snapshot: 0,
        end_index_snapshot: 0,
        source_fingerprint: context.expected_source_hash,
      },
    );
    const divergent = await engine.markSourceDivergent(
      snapshot.campaign.campaign_id,
      sourceRef.message_id,
    );
    expect(divergent.handoffs[0]?.status).toBe('stale');

    const rolledBack = await engine.rollbackLatest(
      snapshot.campaign.campaign_id,
    );

    expect(rolledBack.snapshot.branch.head.revision).toBe(2);
    expect(
      rolledBack.snapshot.branch.head.state.world.flags.stale_change,
    ).toBeUndefined();
    expect(
      rolledBack.snapshot.branch.divergent_since_handoff_id,
    ).toBeNull();
  });

  it('diagnoses checkpoint corruption without mutating the campaign', async () => {
    const { engine, storage, snapshot } = await setup();
    const healthy = await engine.diagnose(snapshot.campaign.campaign_id);
    expect(healthy.valid).toBe(true);

    const corrupted = structuredClone(snapshot.branch);
    corrupted.head.state_hash = '0'.repeat(64);
    await storage.commit({ branches: [corrupted] });
    const report = await engine.diagnose(snapshot.campaign.campaign_id);

    expect(report.valid).toBe(false);
    expect(report.issues.map((value) => value.code)).toContain(
      'CAMPAIGN_DIAGNOSTIC_CHECKPOINT_HASH',
    );
  });

  it('survives a 500-scene canonical campaign soak without cross-scene leakage', async () => {
    const storage = new InMemoryCampaignStorage();
    const engine = new CampaignEngine(storage);
    let current = await engine.create({
      title: 'Deep Alpha Soak',
      chat_id: 'soak_chat_0',
      chat_binding_id: 'soak_binding_0',
      character_id: 'alice',
      character_instance_id: 'instance_alice_soak',
      display_name: 'Alice',
    });

    for (let index = 1; index <= 500; index += 1) {
      const scene = current.scenes.find(
        (value) => value.status === 'active',
      )!;
      const binding = current.bindings.find(
        (value) => value.scene_id === scene.scene_id,
      )!;
      const ref: SourceRef = {
        message_id: `soak_message_${index}`,
        chat_binding_id: binding.chat_binding_id,
        swipe_id: null,
        content_hash: index.toString(16).padStart(64, '0'),
      };
      const context: CampaignProposalContext = {
        expected_campaign_id: current.campaign.campaign_id,
        expected_branch_id: current.branch.branch_id,
        expected_scene_id: scene.scene_id,
        expected_base_revision: current.branch.head.revision,
        expected_source_refs: [ref],
        expected_source_hash: (index + 1000)
          .toString(16)
          .padStart(64, '0'),
      };
      const proposalValue: SceneHandoffProposal = {
        schema_version: CAMPAIGN_SCHEMA_VERSION,
        proposal_id: `soak_proposal_${index}`,
        handoff_id: `soak_handoff_${index}`,
        campaign_id: context.expected_campaign_id,
        branch_id: context.expected_branch_id,
        scene_id: context.expected_scene_id,
        base_revision: context.expected_base_revision,
        source_refs: [ref],
        source_hash: context.expected_source_hash,
        scene_summary: `Scene ${index} completed.`,
        events: [
          {
            event_id: `soak_event_${index}`,
            event_type: 'scene_closed',
            summary: `Scene ${index} closed.`,
            participant_ids: ['alice'],
            confidence: 1,
          },
        ],
        operations: [
          {
            operation_id: `soak_operation_${index}`,
            op: 'set_campaign_flag',
            source_event_id: `soak_event_${index}`,
            reason: 'Deterministic soak evidence.',
            evidence_source_refs: [ref],
            payload: {
              flag_id: `soak_flag_${index}`,
              value: index,
            },
          },
        ],
        next_scene_seed: {
          suggested_title: `Scene ${index + 1}`,
          location_id: 'soak_location',
          present_character_ids: ['alice'],
          immediate_objective_ids: [],
          opening_context: `Continue with scene ${index + 1}.`,
        },
      };
      const committed = await engine.commitHandoff(
        proposalValue,
        context,
        {
          start_message_id: ref.message_id,
          end_message_id: ref.message_id,
          start_index_snapshot: index,
          end_index_snapshot: index,
          source_fingerprint: context.expected_source_hash,
        },
      );
      current = await engine.bindPlannedScene(
        committed.snapshot.campaign.campaign_id,
        committed.next_scene.scene_id,
        {
          chat_id: `soak_chat_${index}`,
          chat_binding_id: `soak_binding_${index}`,
          character_id: 'alice',
          character_instance_id: 'instance_alice_soak',
          display_name: 'Alice',
        },
      );
    }

    expect(current.branch.head.revision).toBe(500);
    expect(
      Object.keys(current.branch.head.state.world.flags),
    ).toHaveLength(500);
    expect(current.bindings).toHaveLength(501);
    expect(
      await engine.diagnose(current.campaign.campaign_id),
    ).toMatchObject({ valid: true });
  }, 90_000);

  it('switches between 20 campaigns without mixing canonical state', async () => {
    const storage = new InMemoryCampaignStorage();
    const engine = new CampaignEngine(storage);
    const campaignIds: string[] = [];

    for (let index = 0; index < 20; index += 1) {
      const snapshot = await engine.create({
        title: `Campaign ${index}`,
        chat_id: `multi_chat_${index}`,
        chat_binding_id: `multi_binding_${index}`,
        character_id: `character_${index}`,
        character_instance_id: `instance_multi_${index}`,
        display_name: `Character ${index}`,
      });
      campaignIds.push(snapshot.campaign.campaign_id);
    }

    expect(await engine.list()).toHaveLength(20);
    for (let index = campaignIds.length - 1; index >= 0; index -= 1) {
      const snapshot = await engine.load(campaignIds[index]!);
      expect(snapshot?.campaign.title).toBe(`Campaign ${index}`);
      expect(snapshot?.branch.head.revision).toBe(0);
      expect(snapshot?.branch.head.state.world.flags).toEqual({});
      expect(snapshot?.bindings).toHaveLength(1);
      expect(snapshot?.bindings[0]?.chat_id).toBe(
        `multi_chat_${index}`,
      );
    }
  });

  it('adds query-relevant older handoffs to the low-priority prompt lane', async () => {
    const { engine, context } = await setup();
    const committed = await engine.commitHandoff(
      proposal(context, []),
      context,
      {
        start_message_id: sourceRef.message_id,
        end_message_id: sourceRef.message_id,
        start_index_snapshot: 0,
        end_index_snapshot: 0,
        source_fingerprint: context.expected_source_hash,
      },
    );
    const latest = committed.snapshot.handoffs[0]!;
    const history = Array.from({ length: 5 }, (_, index) => {
      const value = structuredClone(latest);
      value.handoff_id = `historical_handoff_${index}`;
      value.proposal.handoff_id = value.handoff_id;
      value.committed_revision = index;
      value.proposal.scene_summary =
        index === 0
          ? 'The captain promised to inspect the registry records.'
          : `An unrelated corridor scene ${index}.`;
      return value;
    });
    const blocks = renderCampaignPromptBlocks(
      committed.snapshot.campaign,
      committed.snapshot.branch,
      committed.next_scene,
      [...history, latest],
      'alice',
      'What did the captain learn from the registry?',
    );
    const historyBlock = blocks.find(
      (block) => block.id === 'relevant_campaign_history',
    );

    expect(historyBlock?.priority).toBe(4);
    expect(historyBlock?.text).toContain('registry records');
  });

  it('does not project a witnessed fact or scene summary to an absent character', async () => {
    const { engine, context, snapshot } = await setup();
    await engine.join(snapshot.campaign.campaign_id, {
      chat_id: 'Boris - Elsewhere',
      chat_binding_id: 'chat_binding_boris_absent',
      character_id: 'boris',
      character_instance_id: 'instance_boris_absent',
      display_name: 'Boris',
    });
    const secret = proposal(context, [
      operation({
        op: 'assert_world_fact',
        payload: {
          fact_id: 'fact_hidden_key',
          proposition: 'The hidden key is behind the prison registry.',
          subject_ids: ['hidden_key'],
          confidence: 1,
        },
      }, 1),
    ]);
    secret.scene_summary = 'Alice discovered that the hidden key is behind the registry.';
    secret.events[0]!.participant_ids = ['alice', 'boris'];
    secret.events[0]!.witness_ids = ['alice'];
    secret.events[0]!.absent_character_ids = ['boris'];
    const committed = await engine.commitHandoff(secret, context, {
      start_message_id: sourceRef.message_id,
      end_message_id: sourceRef.message_id,
      start_index_snapshot: 0,
      end_index_snapshot: 0,
      source_fingerprint: context.expected_source_hash,
    });
    const projection = {
      events: committed.snapshot.events,
      knowledgeTransfers: committed.snapshot.knowledge_transfers,
      trackerTemplates: committed.snapshot.tracker_templates,
    };
    const alice = renderCampaignPromptBlocks(
      committed.snapshot.campaign,
      committed.snapshot.branch,
      committed.next_scene,
      committed.snapshot.handoffs,
      'alice',
      'hidden key registry',
      projection,
    );
    const boris = renderCampaignPromptBlocks(
      committed.snapshot.campaign,
      committed.snapshot.branch,
      committed.next_scene,
      committed.snapshot.handoffs,
      'boris',
      'hidden key registry',
      projection,
    );
    expect(alice.find((block) => block.id === 'campaign_truth')?.text)
      .toContain('hidden key is behind');
    expect(boris.find((block) => block.id === 'campaign_truth')?.text)
      .not.toContain('hidden key is behind');
    expect(boris.find((block) => block.id === 'latest_handoff')?.text)
      .not.toContain('Alice discovered');
  });
});
