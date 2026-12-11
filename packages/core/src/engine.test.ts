import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  EVALUATOR_MEMORY_STATUSES,
  PROPOSAL_SCHEMA_VERSION,
  SUPPORTED_SCHEMA_VERSIONS,
  eventProposalSchema,
  type CharacterCore,
  type DomainRulesConfig,
  type EventProposal,
  type MemoryEntry,
  type MemoryStatus,
  type ProposalContext,
  type ProtectedDecision,
  type RuntimeState,
} from '@character-state-engine/contracts';
import { characterFixture, relationshipFixture, stateFixture } from '../test/fixtures.js';
import { defaultDomainRules } from './domain.js';
import { CharacterEngine } from './engine.js';
import { buildProtectedManifest } from './protected-decisions.js';
import { retrieveMemories } from './memory.js';
import { packPrompt } from './prompt-packer.js';
import { PROMPT_BUDGET_PROFILES, renderPromptState } from './prompt.js';
import { InMemoryStorage, RevisionConflictError } from './storage.js';
import { sha256, stableId } from './utils.js';

class FailOnceStorage extends InMemoryStorage {
  failNextSave = false;

  override async save(aggregate: Parameters<InMemoryStorage['save']>[0]) {
    if (this.failNextSave) {
      this.failNextSave = false;
      throw new Error('SIMULATED_SAVE_FAILURE');
    }
    await super.save(aggregate);
  }
}

class FailAfterSavesStorage extends InMemoryStorage {
  private successfulSavesBeforeFailure: number | null = null;

  failAfter(successfulSaves: number): void {
    this.successfulSavesBeforeFailure = successfulSaves;
  }

  override async save(aggregate: Parameters<InMemoryStorage['save']>[0]) {
    if (this.successfulSavesBeforeFailure !== null) {
      if (this.successfulSavesBeforeFailure === 0) {
        this.successfulSavesBeforeFailure = null;
        throw new Error('SIMULATED_PARTITION_SAVE_FAILURE');
      }
      this.successfulSavesBeforeFailure -= 1;
    }
    await super.save(aggregate);
  }
}

class BackupTrackingStorage extends InMemoryStorage {
  backup: Parameters<InMemoryStorage['save']>[0] | null = null;

  override async saveBackup(
    instanceId: string,
    aggregate: Parameters<InMemoryStorage['save']>[0],
  ): Promise<void> {
    this.backup = structuredClone(aggregate);
    await super.saveBackup(instanceId, aggregate);
  }
}

function trustedContext(candidate: EventProposal): ProposalContext {
  return {
    expectedCharacterId: candidate.character_id,
    expectedBaseRevision: candidate.base_revision,
    expectedSourceMessageIds: [...candidate.source_message_ids],
    expectedAssistantMessageId: candidate.source_message_ids.at(-1)!,
  };
}

function setup() {
  const storage = new InMemoryStorage();
  const relationship = relationshipFixture();
  const core = characterFixture();
  const state = stateFixture();
  const engine = new CharacterEngine(storage, relationship);
  return { storage, relationship, core, state, engine };
}

function relationshipMidpoint(
  state: RuntimeState,
  dimension: keyof RuntimeState['relationship']['dimensions'],
): number | null {
  const value = state.relationship.dimensions[dimension];
  return value.state === 'known' && value.min !== null && value.max !== null
    ? (value.min + value.max) / 2
    : null;
}

function proposal(
  state: RuntimeState,
  sequence: number,
  confidence = 0.95,
): EventProposal {
  const userId = `msg_user_${sequence.toString().padStart(4, '0')}`;
  const assistantId = `msg_assistant_${sequence.toString().padStart(4, '0')}`;
  return {
    schema_version: PROPOSAL_SCHEMA_VERSION,
    proposal_id: `proposal_turn_${sequence.toString().padStart(4, '0')}`,
    character_id: state.character_id,
    base_revision: state.revision,
    source_message_ids: [userId, assistantId],
    events: [
      {
        event_id: `event_turn_${sequence.toString().padStart(4, '0')}`,
        event_type: 'kept_promise',
        summary: 'The user kept a promise under pressure.',
        witnesses: [state.character_id, 'user'],
        confidence,
      },
    ],
    operations: [
      {
        operation_id: `op_trust_${sequence.toString().padStart(4, '0')}`,
        op: 'add_relationship_delta',
        source_event_id: `event_turn_${sequence.toString().padStart(4, '0')}`,
        reason: 'A witnessed promise is relationship evidence.',
        evidence_message_ids: [userId, assistantId],
        confidence,
        payload: {
          scale: 'trust',
          delta: 4,
          novelty_key: 'kept_promise_test',
        },
      },
      {
        operation_id: `op_memory_${sequence.toString().padStart(4, '0')}`,
        op: 'create_memory',
        source_event_id: `event_turn_${sequence.toString().padStart(4, '0')}`,
        reason: 'The promise has durable meaning.',
        evidence_message_ids: [userId, assistantId],
        confidence,
        payload: {
          memory_type: 'episodic',
          participants: [state.character_id, 'user'],
          event: 'The user kept the agreed promise.',
          emotional_meaning: 'Reliability was demonstrated.',
          consequence: 'Trust can grow cautiously.',
          importance: 'high',
          recall_cues: ['promise', 'reliability'],
          knowledge_scope: {
            [state.character_id]: 'full',
            user: 'full',
          },
        },
      },
    ],
  };
}

describe('CharacterEngine', () => {
  it('rejects a stale concurrent commit and keeps the winning snapshot', async () => {
    const { engine, core, state } = setup();
    const initial = await engine.initialize('instance_concurrent_commit', core, state);
    const { instance_id: id, head } = initial;
    const results = await Promise.allSettled([1, 2].map((sequence) => {
      const candidate = proposal(head.state, sequence);
      return engine.processProposal(id, candidate, trustedContext(candidate));
    }));

    const committed = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(committed).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(RevisionConflictError);
    expect(rejected[0]?.reason).toMatchObject({
      expectedRevision: head.revision,
      actualRevision: head.revision + 1,
    });
    expect(committed[0]?.value.status).toBe('committed');
    expect(await engine.load(id)).toEqual(committed[0]?.value.aggregate);
  });

  it('rejects a stale concurrent rollback and keeps the winning snapshot', async () => {
    const { engine, core, state } = setup();
    const { instance_id: id } = await engine.initialize('instance_concurrent_rollback', core, state);
    const candidate = proposal(state, 1);
    const turn = await engine.processProposal(id, candidate, trustedContext(candidate));
    expect(turn.status).toBe('committed');
    const recordId = turn.record!.record_id;

    const results = await Promise.allSettled([
      engine.rollbackTo(id, recordId),
      engine.rollbackTo(id, recordId),
    ]);
    const restored = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(restored).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(RevisionConflictError);
    expect(rejected[0]?.reason).toMatchObject({
      expectedRevision: turn.aggregate.head.revision,
      actualRevision: turn.aggregate.head.revision + 1,
    });
    expect(await engine.load(id)).toEqual(restored[0]?.value.aggregate);
  });

  it('keeps evaluator memory schema and runtime acceptance aligned', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_memory_contract_parity', core, state);
    const schema = new Ajv2020({ allErrors: true, strict: true }).compile(eventProposalSchema);
    const createCandidate = () => proposal(state, 301);
    const createMemory = (candidate: EventProposal) => {
      const operation = candidate.operations.find((entry) => entry.op === 'create_memory');
      if (!operation || operation.op !== 'create_memory') throw new Error('TEST_MEMORY_OPERATION_MISSING');
      return operation.payload;
    };
    const expectParity = (candidate: EventProposal, expected: boolean) => {
      expect(schema(candidate)).toBe(expected);
      expect(engine.validateProposal(candidate, aggregate, trustedContext(candidate)).valid).toBe(expected);
    };

    for (const [length, expected] of [[240, true], [241, false], [500, false]] as const) {
      const candidate = createCandidate();
      createMemory(candidate).event = 'x'.repeat(length);
      expectParity(candidate, expected);
    }
    for (const [count, expected] of [[12, true], [13, false], [20, false]] as const) {
      const candidate = createCandidate();
      createMemory(candidate).recall_cues = Array.from(
        { length: count },
        (_, index) => `cue_${index}`,
      );
      expectParity(candidate, expected);
    }
    for (const [cue, expected] of [['x', false], ['xx', true]] as const) {
      const candidate = createCandidate();
      createMemory(candidate).recall_cues = [cue];
      expectParity(candidate, expected);
    }
    for (const [actorId, expected] of [['actor_valid', true], ['Not Valid', false]] as const) {
      const candidate = createCandidate();
      createMemory(candidate).knowledge_scope = { [actorId]: 'full' };
      expectParity(candidate, expected);
    }

    const seeded = await engine.processProposal(
      aggregate.instance_id,
      proposal(state, 302),
      trustedContext(proposal(state, 302)),
    );
    const memoryId = Object.keys(seeded.aggregate.head.memories)[0]!;
    const statuses: MemoryStatus[] = [
      'proposed', 'accepted', 'disputed', 'rejected', 'superseded',
      'active', 'consolidated', 'archived', 'invalidated',
    ];
    for (const status of statuses) {
      const candidate = proposal(seeded.aggregate.head.state, 303);
      candidate.events[0]!.event_type = 'user_correction';
      candidate.operations = [{
        operation_id: 'op_memory_status_303',
        op: 'update_memory',
        source_event_id: candidate.events[0]!.event_id,
        reason: 'Contract parity fixture.',
        evidence_message_ids: [...candidate.source_message_ids],
        confidence: 0.95,
        payload: { memory_id: memoryId, status, consequence: null, recall_cues: ['status cue'] },
      }] as EventProposal['operations'];
      const expected = EVALUATOR_MEMORY_STATUSES.some((value) => value === status);
      const report = engine.validateProposal(
        candidate,
        seeded.aggregate,
        trustedContext(candidate),
      );
      expect({
        status,
        schema: schema(candidate),
        runtime: report.valid,
      }).toEqual({ status, schema: expected, runtime: expected });
    }
  });

  it('requires trusted authorization for an assistant-only opening source', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_opening_source', core, state);
    const candidate = proposal(state, 41);
    const assistantId = candidate.source_message_ids.at(-1)!;
    candidate.source_message_ids = [assistantId];
    candidate.operations = candidate.operations.map((operation) => ({
      ...operation,
      evidence_message_ids: [assistantId],
    })) as EventProposal['operations'];
    const context = trustedContext(candidate);

    const ordinary = engine.validateProposal(candidate, aggregate, context);
    const recovery = engine.validateProposal(candidate, aggregate, {
      ...context,
      allowAssistantOnlySource: true,
    });

    expect(ordinary.valid).toBe(false);
    expect(ordinary.issues.map((issue) => issue.code)).toContain('SCHEMA_INVALID');
    expect(recovery.issues[0]?.code).toBeUndefined();
    expect(recovery.valid).toBe(true);
  });

  it('commits a valid proposal atomically and creates provenance memory', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_test', core, state);
    const candidate = proposal(state, 42);
    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(result.status).toBe('committed');
    expect(result.aggregate.head.revision).toBe(state.revision + 1);
    expect(relationshipMidpoint(result.aggregate.head.state, 'trust')).toBe(37);
    expect(Object.values(result.aggregate.head.memories)).toHaveLength(1);
    expect(Object.values(result.aggregate.head.memories)[0]?.source_event_ids).toEqual([
      'event_turn_0042',
    ]);
    expect(result.record?.state_hash_before).not.toBe(
      result.record?.state_hash_after,
    );
    expect(result.record?.decision_authority).toBe('automatic');
    expect(result.aggregate.protected_decisions ?? []).toHaveLength(0);
  });

  it('keeps legacy authority ambiguous instead of classifying it as automatic', async () => {
    const { engine, core, state } = setup();
    const initialized = await engine.initialize('instance_legacy_authority', core, state);
    const candidate = proposal(state, 43);
    const committed = await engine.processProposal(
      initialized.instance_id,
      candidate,
      trustedContext(candidate),
    );
    delete committed.aggregate.records[0]!.decision_authority;

    const manifest = await buildProtectedManifest(committed.aggregate);

    expect(manifest.decisions).toHaveLength(0);
    expect(manifest.conflicts).toEqual([
      expect.objectContaining({ kind: 'legacy_authority', blocking: true }),
    ]);
  });

  it('stores a reviewed relationship operation as a field-level protected patch', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_reviewed_relationship', core, state);
    const candidate = proposal(state, 206, 0.6);
    candidate.operations = candidate.operations.filter(
      (operation) => operation.op === 'add_relationship_delta',
    );
    const context = {
      ...trustedContext(candidate),
      forceReview: true,
      chronologicalIndex: 4,
      sourceContentHashes: Object.fromEntries(
        candidate.source_message_ids.map((id) => [id, 'a'.repeat(64)]),
      ),
    };
    const staged = await engine.processProposal(aggregate.instance_id, candidate, context);
    expect(staged.status).toBe('review');
    const approved = await engine.approvePending(
      aggregate.instance_id,
      candidate.proposal_id,
    );
    expect(approved.aggregate.protected_decisions).toContainEqual(
      expect.objectContaining({
        authority: 'user_confirmed',
        kind: 'relationship_patch',
        payload: {
          patches: [expect.objectContaining({ field: 'dimension', key: 'trust' })],
        },
      }),
    );
  });

  it.each(['safety', 'power_balance'] as const)(
    'accepts ordinary deltas for the full Relationship V2 metric %s',
    async (scale) => {
      const { engine, core, state } = setup();
      const aggregate = await engine.initialize(`instance_metric_${scale}`, core, state);
      const candidate = proposal(aggregate.head.state, scale === 'safety' ? 201 : 202);
      candidate.operations = candidate.operations.filter(
        (operation) => operation.op === 'add_relationship_delta',
      );
      const operation = candidate.operations[0];
      if (operation?.op === 'add_relationship_delta') {
        operation.payload.scale = scale;
        operation.payload.delta = 3;
        operation.payload.novelty_key = `novel_${scale}`;
      }
      const before = scale === 'power_balance'
        ? aggregate.head.state.relationship.optional_dimensions[scale].accumulated_delta
        : aggregate.head.state.relationship.dimensions[scale].accumulated_delta;
      const result = await engine.processProposal(
        aggregate.instance_id, candidate, trustedContext(candidate),
      );
      const after = scale === 'power_balance'
        ? result.aggregate.head.state.relationship.optional_dimensions[scale]
        : result.aggregate.head.state.relationship.dimensions[scale];
      expect(result.status).toBe('committed');
      expect(after.accumulated_delta).toBeGreaterThan(before);
    },
  );

  it('refreshes a card-derived Character Core inside the atomic opening baseline', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_opening_core', core, state);
    const sourceSnapshotHash = await sha256('card snapshot');
    const greetingId = 'msg_opening_greeting';
    const cardSourceId = stableId('card_source', sourceSnapshotHash);
    const candidate = proposal(aggregate.head.state, 203);
    candidate.source_message_ids = [cardSourceId, greetingId];
    candidate.events = [];
    candidate.operations = [];
    const refreshedCore: CharacterCore = structuredClone(core);
    refreshedCore.central_drive = 'Authored characterization from the card.';
    const result = await engine.applyOpeningBaseline(aggregate.instance_id, {
      calibrationId: 'opening_baseline_core_test',
      proposal: candidate,
      sourceMessageIds: [greetingId],
      sourceSnapshotHash,
      responseHash: await sha256(candidate),
      parserVersion: 'opening_scene_v2',
      characterCore: refreshedCore,
    });
    expect(result.character_core.central_drive).toBe('Authored characterization from the card.');
    expect(result.head.revision).toBe(aggregate.head.revision + 1);
    expect(result.audit.at(-1)?.details.character_core_refreshed).toBe(true);
  });

  it('MANUAL-002 forces a valid corrected proposal into review without changing revision', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize(
      'instance_manual_response_review',
      core,
      state,
    );
    const candidate = proposal(state, 43);
    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      {
        ...trustedContext(candidate),
        forceReview: true,
      },
    );

    expect(result.status).toBe('review');
    expect(result.aggregate.head.revision).toBe(state.revision);
    expect(result.aggregate.pending).toHaveLength(1);
    expect(relationshipMidpoint(result.aggregate.head.state, 'trust')).toBe(
      relationshipMidpoint(state, 'trust'),
    );
  });

  it('commits observable behavior and scene dashboard changes atomically', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_dashboard', core, state);
    const sourceIds = ['msg_user_dashboard', 'msg_assistant_dashboard'];
    const candidate: EventProposal = {
      schema_version: PROPOSAL_SCHEMA_VERSION,
      proposal_id: 'proposal_dashboard_update',
      character_id: state.character_id,
      base_revision: state.revision,
      source_message_ids: sourceIds,
      events: [
        {
          event_id: 'event_behavior_dashboard',
          event_type: 'behavior_change',
          summary: 'The character takes the lead and searches for the exit.',
          witnesses: [state.character_id, 'user'],
          confidence: 0.95,
        },
        {
          event_id: 'event_scene_dashboard',
          event_type: 'scene_change',
          summary: 'They enter the archive at 21:30 while guards approach.',
          witnesses: [state.character_id, 'user'],
          confidence: 0.95,
        },
      ],
      operations: [
        {
          operation_id: 'operation_dashboard_behavior',
          op: 'set_behavior',
          source_event_id: 'event_behavior_dashboard',
          reason: 'The assistant explicitly leads a methodical search.',
          evidence_message_ids: sourceIds,
          confidence: 0.95,
          payload: {
            openness: 'moderate',
            initiative: 'high',
            approach: 'methodical_search',
            outward_style: 'Leads a careful search for the hidden exit.',
          },
        },
        {
          operation_id: 'operation_dashboard_goal',
          op: 'set_goal',
          source_event_id: 'event_behavior_dashboard',
          reason: 'The immediate intention is explicit.',
          evidence_message_ids: sourceIds,
          confidence: 0.95,
          payload: { horizon: 'immediate', goal: 'Find the hidden exit.' },
        },
        {
          operation_id: 'operation_dashboard_location',
          op: 'set_location',
          source_event_id: 'event_scene_dashboard',
          reason: 'The new location is explicit.',
          evidence_message_ids: sourceIds,
          confidence: 0.95,
          payload: { location_id: 'old_archive' },
        },
        {
          operation_id: 'operation_dashboard_time',
          op: 'set_time',
          source_event_id: 'event_scene_dashboard',
          reason: 'The clock time is explicit.',
          evidence_message_ids: sourceIds,
          confidence: 0.95,
          payload: { time: '21:30' },
        },
        {
          operation_id: 'operation_dashboard_danger',
          op: 'set_scene_danger',
          source_event_id: 'event_scene_dashboard',
          reason: 'Armed guards are explicitly approaching.',
          evidence_message_ids: sourceIds,
          confidence: 0.95,
          payload: { danger: 'high', danger_cause: 'Armed guards are nearby.' },
        },
      ],
    };

    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(result.status).toBe('committed');
    expect(result.aggregate.head.revision).toBe(state.revision + 1);
    expect(result.aggregate.head.state.behavior).toMatchObject({
      initiative: 'high',
      approach: 'methodical_search',
      outward_style: 'Leads a careful search for the hidden exit.',
    });
    expect(result.aggregate.head.state.goals.immediate).toBe('Find the hidden exit.');
    expect(result.aggregate.head.state.scene).toMatchObject({
      location_id: 'old_archive',
      time: '21:30',
      danger: 'high',
      danger_cause: 'Armed guards are nearby.',
    });
  });

  it('keeps the 1.7 continuity side-channel out of pending, audit and storage', async () => {
    const { storage, engine, core, state } = setup();
    const aggregate = await engine.initialize(
      'instance_continuity_side_channel',
      core,
      state,
    );
    const candidate = proposal(state, 145, 0.95);
    const memory = candidate.operations.find(
      (operation) => operation.op === 'create_memory',
    );
    candidate.events.push(
      {
        event_id: 'event_memory_0145',
        event_type: 'kept_promise',
        summary: 'The promise may have durable meaning.',
        witnesses: [state.character_id, 'user'],
        confidence: 0.4,
      },
      {
        event_id: 'event_emotion_0145',
        event_type: 'kept_promise',
        summary: 'The character visibly relaxes after the promise is kept.',
        witnesses: [state.character_id, 'user'],
        confidence: 0.6,
      },
    );
    if (memory) {
      memory.confidence = 0.4;
      memory.source_event_id = 'event_memory_0145';
    }
    candidate.operations.push({
      operation_id: 'op_emotion_0145',
      op: 'set_emotion',
      source_event_id: 'event_emotion_0145',
      reason: 'The character visibly relaxes after the promise is kept.',
      evidence_message_ids: candidate.source_message_ids,
      confidence: 0.6,
      payload: {
        primary: 'relief',
        secondary: null,
        intensity: 'moderate',
        cause: 'The promise was kept.',
        expires_after_turns: 2,
      },
    });
    candidate.continuity_violations = [
      {
        code: 'ABSENT_ACTOR_ACTS',
        detected_by: 'deterministic',
        evidence_message_ids: [candidate.source_message_ids.at(-1)!],
        canonical_refs: ['/scene/present_character_ids'],
        quote: 'PRIVATE CHAT TEXT MUST NOT PERSIST',
        confidence: 1,
        explanation_key: 'continuity.absent_actor_acts',
      },
    ];

    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(result.status).toBe('review');
    expect(result.aggregate.pending[0]?.proposal).not.toHaveProperty(
      'continuity_violations',
    );
    const persisted = await storage.load(aggregate.instance_id);
    expect(JSON.stringify(persisted)).not.toContain(
      'PRIVATE CHAT TEXT MUST NOT PERSIST',
    );
    expect(JSON.stringify(persisted)).not.toContain('continuity_violations');
    // Флаг — side-channel: он не мешает обычной части хода коммититься.
    expect(relationshipMidpoint(result.aggregate.head.state, 'trust')).toBe(37);
  });

  it('partitions mixed confidence so trusted state commits while review and reject stay isolated', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_partitioned_turn', core, state);
    const candidate = proposal(state, 144, 0.95);
    const memory = candidate.operations.find(
      (operation) => operation.op === 'create_memory',
    );
    candidate.events.push(
      {
        event_id: 'event_memory_0144',
        event_type: 'kept_promise',
        summary: 'The promise may have durable meaning.',
        witnesses: [state.character_id, 'user'],
        confidence: 0.4,
      },
      {
        event_id: 'event_emotion_0144',
        event_type: 'kept_promise',
        summary: 'The character visibly relaxes after the promise is kept.',
        witnesses: [state.character_id, 'user'],
        confidence: 0.6,
      },
    );
    if (memory) {
      memory.confidence = 0.4;
      memory.source_event_id = 'event_memory_0144';
    }
    candidate.operations.push({
      operation_id: 'op_emotion_0144',
      op: 'set_emotion',
      source_event_id: 'event_emotion_0144',
      reason: 'The character visibly relaxes after the promise is kept.',
      evidence_message_ids: candidate.source_message_ids,
      confidence: 0.6,
      payload: {
        primary: 'relief',
        secondary: null,
        intensity: 'moderate',
        cause: 'The promise was kept.',
        expires_after_turns: 2,
      },
    });

    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(result.status).toBe('review');
    expect(result.aggregate.head.revision).toBe(state.revision + 1);
    expect(relationshipMidpoint(result.aggregate.head.state, 'trust')).toBe(37);
    expect(Object.keys(result.aggregate.head.memories)).toHaveLength(0);
    expect(result.aggregate.pending).toHaveLength(1);
    expect(result.aggregate.pending[0]?.proposal.operations.map((operation) => operation.op)).toEqual([
      'set_emotion',
    ]);
    expect(result.aggregate.pending[0]?.proposal.base_revision).toBe(
      result.aggregate.head.revision,
    );
    expect(result.aggregate.processed_message_ids).toContain(
      candidate.source_message_ids.at(-1),
    );
    expect(result.aggregate.audit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          decision: 'rejected',
          details: expect.objectContaining({ reason: 'confidence_policy' }),
        }),
      ]),
    );

    const approved = await engine.approvePending(
      aggregate.instance_id,
      result.aggregate.pending[0]!.proposal.proposal_id,
    );
    expect(approved.status).toBe('committed');
    expect(approved.aggregate.head.state.emotion.primary).toBe('relief');
    expect(approved.record?.decision_authority).toBe('user_confirmed');
    expect(approved.aggregate.protected_decisions).toEqual([
      expect.objectContaining({
        authority: 'user_confirmed',
        kind: 'replay_operation',
        payload: expect.objectContaining({
          operation: expect.objectContaining({ op: 'set_emotion' }),
        }),
      }),
    ]);

    const replay = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    expect(replay.status).toBe('rejected');
    expect(replay.report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'PROPOSAL_REPLAY' }),
      ]),
    );
  });

  it('keeps dependent scene operations together at the lower confidence band', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_scene_partition', core, state);
    const sourceIds = ['msg_user_scene_partition', 'msg_assistant_scene_partition'];
    const candidate: EventProposal = {
      schema_version: PROPOSAL_SCHEMA_VERSION,
      proposal_id: 'proposal_scene_partition',
      character_id: state.character_id,
      base_revision: state.revision,
      source_message_ids: sourceIds,
      events: [{
        event_id: 'event_scene_partition',
        event_type: 'location_change',
        summary: 'They reach the archive after twenty minutes.',
        witnesses: [state.character_id, 'user'],
        confidence: 0.95,
      }],
      operations: [
        {
          operation_id: 'operation_scene_location',
          op: 'set_location',
          source_event_id: 'event_scene_partition',
          reason: 'The archive is the explicit destination.',
          evidence_message_ids: sourceIds,
          confidence: 0.95,
          payload: { location_id: 'old_archive' },
        },
        {
          operation_id: 'operation_scene_time',
          op: 'advance_time',
          source_event_id: 'event_scene_partition',
          reason: 'The elapsed time is less certain.',
          evidence_message_ids: sourceIds,
          confidence: 0.6,
          payload: { minutes: 20 },
        },
      ],
    };

    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(result.status).toBe('review');
    expect(result.aggregate.head.revision).toBe(state.revision);
    expect(result.aggregate.pending[0]?.proposal.operations.map((operation) => operation.op)).toEqual([
      'set_location',
      'advance_time',
    ]);
  });

  it('resumes a partitioned proposal deterministically after an interrupted subgroup save', async () => {
    const storage = new FailAfterSavesStorage();
    const relationship = relationshipFixture();
    const core = characterFixture();
    const state = stateFixture();
    const engine = new CharacterEngine(storage, relationship);
    const aggregate = await engine.initialize('instance_partition_resume', core, state);
    const candidate = proposal(state, 145, 0.95);
    const memory = candidate.operations.find(
      (operation) => operation.op === 'create_memory',
    );
    candidate.events.push(
      {
        event_id: 'event_memory_resume_0145',
        event_type: 'kept_promise',
        summary: 'The promise may have durable meaning.',
        witnesses: [state.character_id, 'user'],
        confidence: 0.6,
      },
      {
        event_id: 'event_emotion_resume_0145',
        event_type: 'kept_promise',
        summary: 'The character visibly relaxes after the promise is kept.',
        witnesses: [state.character_id, 'user'],
        confidence: 0.95,
      },
    );
    if (memory) {
      memory.confidence = 0.6;
      memory.source_event_id = 'event_memory_resume_0145';
    }
    candidate.operations.push({
      operation_id: 'op_emotion_0145',
      op: 'set_emotion',
      source_event_id: 'event_emotion_resume_0145',
      reason: 'The character visibly relaxes.',
      evidence_message_ids: candidate.source_message_ids,
      confidence: 0.95,
      payload: {
        primary: 'relief',
        secondary: null,
        intensity: 'moderate',
        cause: 'The promise was kept.',
        expires_after_turns: 2,
      },
    });
    storage.failAfter(1);

    await expect(
      engine.processProposal(
        aggregate.instance_id,
        candidate,
        trustedContext(candidate),
      ),
    ).rejects.toThrow('COMMIT_FAILED');
    const interrupted = (await storage.load(aggregate.instance_id))!;
    expect(interrupted.head.revision).toBe(state.revision + 1);
    expect(relationshipMidpoint(interrupted.head.state, 'trust')).toBe(37);
    expect(interrupted.head.state.emotion.primary).toBe(state.emotion.primary);
    expect(interrupted.processed_message_ids).not.toContain(
      candidate.source_message_ids.at(-1),
    );

    const resumed = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    expect(resumed.status).toBe('review');
    expect(resumed.aggregate.head.revision).toBe(state.revision + 2);
    expect(relationshipMidpoint(resumed.aggregate.head.state, 'trust')).toBe(37);
    expect(resumed.aggregate.head.state.emotion.primary).toBe('relief');
    expect(resumed.aggregate.pending).toHaveLength(1);
  });

  it('reconstructs a processed turn without mutating the current head', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_time_travel', core, state);
    const firstCandidate = proposal(state, 142);
    const first = await engine.processProposal(
      aggregate.instance_id,
      firstCandidate,
      trustedContext(firstCandidate),
    );
    const secondCandidate = proposal(first.aggregate.head.state, 143);
    const second = await engine.processProposal(
      aggregate.instance_id,
      secondCandidate,
      trustedContext(secondCandidate),
    );
    const currentHash = second.aggregate.head.state_hash;

    const historical = await engine.inspectAtMessage(
      second.aggregate,
      firstCandidate.source_message_ids.at(-1)!,
    );

    expect(historical?.revision).toBe(first.aggregate.head.revision);
    expect(historical ? relationshipMidpoint(historical.state, 'trust') : null).toBe(37);
    expect(second.aggregate.head.state_hash).toBe(currentHash);
    expect(relationshipMidpoint(second.aggregate.head.state, 'trust')).toBe(39);
  });

  it('reconstructs checkpoint-only relationship edits after checkpoint compaction', async () => {
    const storage = new InMemoryStorage();
    const relationship = relationshipFixture();
    const core = characterFixture();
    const state = stateFixture();
    const engine = new CharacterEngine(
      storage,
      relationship,
      defaultDomainRules,
      { checkpointInterval: 1, maxCheckpoints: 2 },
    );
    const initial = await engine.initialize('instance_compacted_relationship_edit', core, state);
    const manualRelationship = structuredClone(initial.head.state.relationship);
    manualRelationship.dimensions.respect = {
      ...manualRelationship.dimensions.respect,
      state: 'known', min: 90, max: 100, confidence: 1, level: 'very_high',
    };
    const edited = await engine.applyRelationshipEdit(initial.instance_id, {
      draftId: 'compacted_relationship_edit',
      baseRevision: initial.head.revision,
      relationship: manualRelationship,
      reason: 'Preserve this manual relationship decision through replay.',
    });

    const firstCandidate = proposal(edited.head.state, 144);
    const first = await engine.processProposal(
      initial.instance_id,
      firstCandidate,
      trustedContext(firstCandidate),
    );
    const secondCandidate = proposal(first.aggregate.head.state, 145);
    const second = await engine.processProposal(
      initial.instance_id,
      secondCandidate,
      trustedContext(secondCandidate),
    );
    const thirdCandidate = proposal(second.aggregate.head.state, 146);
    const third = await engine.processProposal(
      initial.instance_id,
      thirdCandidate,
      trustedContext(thirdCandidate),
    );

    expect(third.aggregate.checkpoints).toHaveLength(2);
    const historical = await engine.inspectAtMessage(
      third.aggregate,
      secondCandidate.source_message_ids.at(-1)!,
    );
    expect(historical).not.toBeNull();
    expect(await sha256({ state: historical!.state, memories: historical!.memories }))
      .toBe(historical!.state_hash);
    expect(relationshipMidpoint(historical!.state, 'respect')).toBe(95);

    const legacyGap = structuredClone(third.aggregate);
    const legacyRelationshipEdit = legacyGap.records.find(
      (record) => record.event_type === 'relationship_editor',
    );
    delete legacyRelationshipEdit!.replay;
    await expect(engine.inspectAtMessage(
      legacyGap,
      secondCandidate.source_message_ids.at(-1)!,
    )).rejects.toThrow('REPLAY_AFTER_HASH_MISMATCH');

    const malformedBundle = await engine.exportBundle(initial.instance_id);
    const malformedRelationshipEdit = malformedBundle.payload.records.find(
      (record) => record.event_type === 'relationship_editor',
    );
    delete malformedRelationshipEdit!.replay;
    malformedBundle.payload_hash = await sha256(malformedBundle.payload);
    await expect(engine.importBundle(malformedBundle, {
      targetChatId: 'chat_replay_payload_missing',
    })).rejects.toThrow('EXPORT_REPLAY_PAYLOAD_MISSING');

    const rolledBack = await engine.rollbackTo(
      initial.instance_id,
      second.record!.record_id,
    );
    expect(rolledBack.aggregate.head.revision).toBe(third.aggregate.head.revision + 1);
    expect(relationshipMidpoint(rolledBack.aggregate.head.state, 'respect')).toBe(95);
    expect(await sha256({
      state: rolledBack.aggregate.head.state,
      memories: rolledBack.aggregate.head.memories,
    })).toBe(rolledBack.aggregate.head.state_hash);
  });

  it('rejects invariant-breaking memory maintenance before persistence', async () => {
    const { engine, storage, core, state } = setup();
    const initial = await engine.initialize('instance_maintenance_invariants', core, state);
    const candidate = proposal(initial.head.state, 147);
    const committed = await engine.processProposal(
      initial.instance_id,
      candidate,
      trustedContext(candidate),
    );
    const memory = structuredClone(Object.values(committed.aggregate.head.memories)[0]!);
    memory.memory_type = 'canonical';
    delete memory.provenance;

    await expect(engine.commitMemoryMaintenance(
      initial.instance_id,
      { [memory.memory_id]: memory },
      'Malformed maintenance must not persist.',
    )).rejects.toThrow('MEMORY_MAINTENANCE_INVARIANTS:INVARIANT_CANONICAL_PROVENANCE');
    expect(await storage.load(initial.instance_id)).toEqual(committed.aggregate);
  });

  it.each([
    { forceReview: false, confidence: 0.95 },
    { forceReview: true, confidence: 0.6 },
  ])('handles independent valid units when one operation is invalid (forceReview=$forceReview)', async ({ forceReview, confidence }) => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_atomic', core, state);
    engine.setReviewRouting({ promoteToAutoCommit: ['add_relationship_delta', 'create_memory'] });
    const candidate = proposal(state, 43, confidence);
    candidate.events[0]!.event_type = 'item_transfer';
    const relationshipOperation = candidate.operations.find(
      (operation) => operation.op === 'add_relationship_delta',
    );
    if (relationshipOperation?.op === 'add_relationship_delta') {
      relationshipOperation.payload.delta = 2;
    }
    candidate.events.push({
      event_id: 'event_remove_missing_item',
      event_type: 'item_transfer',
      summary: 'A separate invalid item-removal unit.',
      witnesses: [state.character_id, 'user'],
      confidence: 0.99,
    });
    candidate.operations.push({
      operation_id: 'op_remove_missing_item',
      op: 'remove_item',
      source_event_id: 'event_remove_missing_item',
      reason: 'Invalid test operation.',
      evidence_message_ids: candidate.source_message_ids,
      confidence: 0.99,
      payload: {
        item_id: 'missing_item',
        quantity: 1,
      },
    });
    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      { ...trustedContext(candidate), forceReview },
    );
    expect(result.report.issues.some((item) => item.code === 'PAYLOAD_VALUE')).toBe(true);
    if (forceReview) {
      expect(result.status).toBe('rejected');
      expect(result.aggregate.head.revision).toBe(state.revision);
      return;
    }
    expect(result.status).toBe('partially_committed');
    expect(result.aggregate.head.revision).toBe(state.revision + 1);
    expect(relationshipMidpoint(result.aggregate.head.state, 'trust')).toBe(
      (relationshipMidpoint(state, 'trust') ?? 0) + 2,
    );
    expect(Object.values(result.aggregate.head.memories)).toHaveLength(1);
    expect(
      result.aggregate.audit?.some(
        (entry) => entry.details.diagnostic_code === 'COMMIT_PARTIAL',
      ),
    ).toBe(true);
  });

  it('keeps an event with required operations atomic', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_required_atomic', core, state);
    const candidate = proposal(state, 144);
    candidate.events[0]!.event_type = 'betrayal';
    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(result.status).toBe('rejected');
    expect(result.aggregate.head.revision).toBe(state.revision);
    expect(Object.values(result.aggregate.head.memories)).toHaveLength(0);
    expect(
      result.report.issues.some(
        (item) =>
          item.code === 'EVENT_REQUIRED_OPERATION' ||
          item.code === 'RELATIONSHIP_FLAG_MEANING',
      ),
    ).toBe(true);
  });

  it('queues medium-confidence proposals and commits explicit approval', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_review', core, state);
    const candidate = proposal(state, 44, 0.6);
    const pending = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(pending.status).toBe('review');
    expect(pending.aggregate.pending).toHaveLength(1);
    expect(pending.aggregate.head.revision).toBe(state.revision);

    const approved = await engine.approvePending(
      aggregate.instance_id,
      candidate.proposal_id,
    );
    expect(approved.status).toBe('committed');
    expect(approved.aggregate.pending).toHaveLength(0);
    expect(approved.aggregate.head.revision).toBe(state.revision + 1);
  });

  it('changes relationship status only after an explicit status event is approved', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_status_review', core, state);
    const candidate = proposal(state, 442, 0.6);
    const eventId = 'event_relationship_status_declared_442';
    candidate.events = [{
      event_id: eventId,
      event_type: 'relationship_status_declared',
      summary: 'The character explicitly agreed that they are now partners.',
      witnesses: [state.character_id, 'user'],
      confidence: 0.6,
    }];
    candidate.operations = [{
      operation_id: 'operation_relationship_status_442',
      op: 'set_relationship_status',
      source_event_id: eventId,
      reason: 'The completed turn explicitly names the new relationship.',
      evidence_message_ids: [candidate.source_message_ids.at(-1)!],
      confidence: 0.6,
      payload: { declared_status: 'partners', custom_status: null },
    }];

    const pending = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    expect(pending.status).toBe('review');
    expect(pending.aggregate.head.state.relationship.declared_status).toBe(
      state.relationship.declared_status,
    );

    const approved = await engine.approvePending(
      aggregate.instance_id,
      candidate.proposal_id,
    );
    expect(approved.aggregate.head.state.relationship.declared_status).toBe('partners');
    expect(approved.aggregate.head.state.relationship.status_source).toBe('explicit_fact');
    expect(approved.aggregate.head.state.relationship.status_evidence_event_ids).toEqual([eventId]);
  });

  it('uses 0.65 as the exact auto-commit boundary', async () => {
    const { engine, core, state } = setup();
    const autoAggregate = await engine.initialize(
      'instance_confidence_boundary_auto',
      core,
      state,
    );
    const autoCandidate = proposal(state, 440, 0.65);
    const autoResult = await engine.processProposal(
      autoAggregate.instance_id,
      autoCandidate,
      trustedContext(autoCandidate),
    );
    expect(autoResult.status).toBe('committed');

    const reviewAggregate = await engine.initialize(
      'instance_confidence_boundary_review',
      core,
      state,
    );
    const reviewCandidate = proposal(state, 441, 0.64);
    const reviewResult = await engine.processProposal(
      reviewAggregate.instance_id,
      reviewCandidate,
      trustedContext(reviewCandidate),
    );
    expect(reviewResult.status).toBe('review');
    expect(reviewResult.aggregate.head.revision).toBe(state.revision);
  });

  it('rejects replay and stale revisions without changing state', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_replay', core, state);
    const candidate = proposal(state, 45);
    const first = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    const replay = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(first.status).toBe('committed');
    expect(replay.status).toBe('rejected');
    expect(replay.aggregate.head.revision).toBe(state.revision + 1);
    expect(
      replay.report.issues.some((item) =>
        ['STALE_REVISION', 'PROPOSAL_REPLAY'].includes(item.code),
      ),
    ).toBe(true);
  });

  it('marks a skipped evaluator failure as processed without changing revision', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_skip', core, state);
    const candidate = proposal(state, 52);
    await engine.skipMessage(
      aggregate.instance_id,
      candidate.source_message_ids.at(-1)!,
    );
    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(result.status).toBe('rejected');
    expect(result.aggregate.head.revision).toBe(state.revision);
    expect(result.report.issues[0]?.code).toBe('MESSAGE_REPLAY');
  });

  it.each(['single', 'batch', 'duplicate'] as const)(
    'rejects the entire proposal before partitioning on %s',
    async (scenario) => {
      const { engine, storage, core, state } = setup();
      const aggregate = await engine.initialize('instance_partition_rejection', core, state);
      const candidate = proposal(state, 53);
      const [userId, assistantId] = candidate.source_message_ids as [string, string];
      const memoryEventId = 'event_partition_rejection_memory';
      candidate.events.push({ ...candidate.events[0]!, event_id: memoryEventId });
      const [relationship, memory] = candidate.operations;
      memory!.source_event_id = memoryEventId;
      const context = trustedContext(candidate);

      if (scenario === 'duplicate') {
        memory!.operation_id = relationship!.operation_id;
      } else {
        memory!.evidence_message_ids = ['msg_outside_trusted_window'];
        await engine.skipMessage(aggregate.instance_id, assistantId);
        if (scenario === 'batch') {
          const nextAssistantId = 'msg_assistant_new_in_batch';
          candidate.source_message_ids = [userId, assistantId, 'msg_user_new_in_batch', nextAssistantId];
          context.expectedSourceMessageIds = candidate.source_message_ids;
          context.expectedAssistantMessageIds = [assistantId, nextAssistantId];
          context.expectedAssistantMessageId = nextAssistantId;
        }
      }

      const result = await engine.processProposal(aggregate.instance_id, candidate, context);
      expect(result.status).toBe('rejected');
      expect(result.report.issues[0]?.code).toBe(
        scenario === 'duplicate' ? 'OPERATION_DUPLICATE' : 'MESSAGE_REPLAY',
      );
      expect((await storage.load(aggregate.instance_id))?.head.state_hash).toBe(aggregate.head.state_hash);
      expect(result.aggregate.pending).toHaveLength(0);
    },
  );

  it.each([false, true])('routes a Quiet memory correction by the trusted source (manual=%s)', async (manual) => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_quiet_memory_correction', core, state);
    const original = proposal(state, 54);
    const first = await engine.processProposal(aggregate.instance_id, original, trustedContext(original));
    const memory = Object.values(first.aggregate.head.memories)[0]!;
    engine.setReviewRouting({ promoteToAutoCommit: ['set_emotion'] });
    const candidate = proposal(first.aggregate.head.state, 55);
    candidate.events[0]!.event_type = 'user_correction';
    if (manual) candidate.source_message_ids = ['manual_user_123', 'manual_action_123'];
    candidate.operations = [{
      operation_id: 'op_quiet_memory_correction',
      source_event_id: candidate.events[0]!.event_id,
      op: 'update_memory',
      confidence: 1,
      reason: 'Explicit user correction in Memory Browser.',
      evidence_message_ids: candidate.source_message_ids,
      payload: {
        memory_id: memory.memory_id,
        status: 'disputed',
        consequence: memory.consequence,
        recall_cues: memory.recall_cues,
      },
    }];

    const result = await engine.processProposal(aggregate.instance_id, candidate, trustedContext(candidate));
    expect(result.status).toBe(manual ? 'committed' : 'review');
    expect(result.aggregate.head.memories[memory.memory_id]?.status).toBe(manual ? 'disputed' : memory.status);
  });

  it.each([
    { reviewRouting: { demoteToReview: ['create_memory' as const] }, confidence: 0.95, status: 'review' },
    { reviewRouting: { promoteToAutoCommit: ['create_memory' as const] }, confidence: 0.6, status: 'committed' },
  ])('uses the initial review routing supplied to a new engine ($status)', async ({ reviewRouting, confidence, status }) => {
    const { storage, relationship, core, state } = setup();
    const engine = new CharacterEngine(storage, relationship, defaultDomainRules, { reviewRouting });
    const aggregate = await engine.initialize('instance_initial_review_routing', core, state);
    const candidate = proposal(state, 56, confidence);
    candidate.operations = candidate.operations.filter((operation) => operation.op === 'create_memory');

    const result = await engine.processProposal(aggregate.instance_id, candidate, trustedContext(candidate));
    expect(result.status).toBe(status);
  });

  it('applies diminishing returns to repeated relationship evidence', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_novelty', core, state);
    const firstCandidate = proposal(state, 46);
    const first = await engine.processProposal(
      aggregate.instance_id,
      firstCandidate,
      trustedContext(firstCandidate),
    );
    const secondProposal = proposal(first.aggregate.head.state, 47);
    const second = await engine.processProposal(
      aggregate.instance_id,
      secondProposal,
      trustedContext(secondProposal),
    );

    expect(relationshipMidpoint(first.aggregate.head.state, 'trust')).toBe(37);
    expect(relationshipMidpoint(second.aggregate.head.state, 'trust')).toBe(39);
  });

  it('rolls back an earlier commit without decreasing the revision counter', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_rollback', core, state);
    const firstCandidate = proposal(state, 48);
    const first = await engine.processProposal(
      aggregate.instance_id,
      firstCandidate,
      trustedContext(firstCandidate),
    );
    const secondCandidate = proposal(first.aggregate.head.state, 49);
    const second = await engine.processProposal(
      aggregate.instance_id,
      secondCandidate,
      trustedContext(secondCandidate),
    );
    const rollback = await engine.rollbackTo(
      aggregate.instance_id,
      first.record!.record_id,
    );

    expect(rollback.aggregate.head.revision).toBe(second.aggregate.head.revision + 1);
    expect(relationshipMidpoint(rollback.aggregate.head.state, 'trust')).toBe(
      relationshipMidpoint(state, 'trust'),
    );
    expect(
      rollback.aggregate.records.filter((record) => record.status === 'superseded'),
    ).toHaveLength(2);
    expect(rollback.record.status).toBe('rolled_back');
  });

  it('allows an affected proposal to be evaluated again after rollback', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_rollback_reapply', core, state);
    const candidate = proposal(state, 483);
    const first = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    const rollback = await engine.rollbackTo(
      aggregate.instance_id,
      first.record!.record_id,
    );
    const repeated = {
      ...structuredClone(candidate),
      base_revision: rollback.aggregate.head.revision,
    };

    const reapplied = await engine.processProposal(
      aggregate.instance_id,
      repeated,
      trustedContext(repeated),
    );
    const replay = await engine.processProposal(
      aggregate.instance_id,
      repeated,
      trustedContext(repeated),
    );

    expect(reapplied.status).toBe('committed');
    expect(reapplied.report.issues).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: expect.stringMatching(/PROPOSAL_REPLAY|EVENT_REPLAY/) }),
      ]),
    );
    expect(replay.status).toBe('rejected');
    expect(replay.report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'PROPOSAL_REPLAY' }),
      ]),
    );
  });

  it('replays commits that materialize recall telemetry during rollback', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_rollback_recall_telemetry', core, state);
    const firstCandidate = proposal(state, 480);
    const first = await engine.processProposal(
      aggregate.instance_id,
      firstCandidate,
      trustedContext(firstCandidate),
    );
    const memoryId = Object.keys(first.aggregate.head.memories)[0]!;
    await engine.recordRecallTelemetry(aggregate.instance_id, [memoryId]);
    const secondCandidate = proposal(first.aggregate.head.state, 481);
    const second = await engine.processProposal(
      aggregate.instance_id,
      secondCandidate,
      trustedContext(secondCandidate),
    );
    const thirdCandidate = proposal(second.aggregate.head.state, 482);
    const third = await engine.processProposal(
      aggregate.instance_id,
      thirdCandidate,
      trustedContext(thirdCandidate),
    );

    expect(second.record?.replay?.kind).toBe('checkpoint_replace');
    const rollback = await engine.rollbackTo(
      aggregate.instance_id,
      third.record!.record_id,
    );

    expect(rollback.aggregate.head.revision).toBe(third.aggregate.head.revision + 1);
    expect(rollback.aggregate.head.state_hash).not.toBe(third.aggregate.head.state_hash);
    expect(rollback.aggregate.records.at(-1)?.status).toBe('rolled_back');
  });

  it('round-trips an export with the same canonical hash', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_export', core, state);
    const candidate = proposal(state, 50);
    const committed = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    const bundle = await engine.exportBundle(aggregate.instance_id);
    const imported = await engine.importBundle(bundle, {
      targetChatId: 'chat_export_test',
    });

    expect(imported.head.state_hash).toBe(committed.aggregate.head.state_hash);
    expect(imported.head.revision).toBe(committed.aggregate.head.revision);
  });

  it('restores older logical state into a new revision after verifying the displaced backup', async () => {
    const { engine, storage, core, state } = setup();
    const initial = await engine.initialize('instance_monotonic_restore', core, state);
    const olderBundle = await engine.exportBundle(initial.instance_id);
    const candidate = proposal(initial.head.state, 148);
    const current = await engine.processProposal(
      initial.instance_id,
      candidate,
      trustedContext(candidate),
    );

    const restored = await engine.importBundle(olderBundle, {
      mode: 'restore',
      targetChatId: 'chat_monotonic_restore',
      allowReplace: true,
    });

    expect(restored.head.revision).toBe(current.aggregate.head.revision + 1);
    expect(relationshipMidpoint(restored.head.state, 'trust')).toBe(
      relationshipMidpoint(initial.head.state, 'trust'),
    );
    expect(restored.records.at(-1)).toMatchObject({
      status: 'committed',
      event_type: 'restore',
      revision_before: current.aggregate.head.revision,
      revision_after: current.aggregate.head.revision + 1,
      replay: { format_version: '1.0.0', kind: 'checkpoint_replace' },
    });
    expect(restored.records.find(
      (record) => record.record_id === current.record?.record_id,
    )?.status).toBe('superseded');
    const restoreAudit = restored.audit?.at(-1);
    expect(restoreAudit?.details).toMatchObject({
      source_revision: initial.head.revision,
      displaced_revision: current.aggregate.head.revision,
      displaced_state_hash: current.aggregate.head.state_hash,
    });
    const backupId = String(restoreAudit?.details.pre_restore_backup_id);
    const backup = await storage.loadBackup(backupId);
    expect(backup).toEqual(current.aggregate);
  });

  it('round-trips protected decisions and rejects a malformed sidecar before saving', async () => {
    const { engine, storage, core, state } = setup();
    const aggregate = await engine.initialize('instance_export_protected', core, state);
    const candidate = proposal(state, 205);
    const event = structuredClone(candidate.events[0]!);
    const operation = structuredClone(candidate.operations[0]!);
    aggregate.protected_decisions = [{
      decision_id: 'protected_export_test',
      authority: 'user_confirmed',
      created_at: aggregate.head.created_at,
      created_revision: aggregate.head.revision,
      source: 'review_approval',
      source_message_ids: [...candidate.source_message_ids],
      source_content_hashes: {},
      anchor_assistant_message_id: candidate.source_message_ids.at(-1)!,
      chronological_index: 2,
      status: 'active',
      character_id: state.character_id,
      kind: 'replay_operation',
      payload: { event, operation },
    } satisfies ProtectedDecision];
    await storage.save(aggregate);
    const bundle = await engine.exportBundle(aggregate.instance_id);
    const imported = await engine.importBundle(bundle, {
      targetChatId: 'chat_export_protected',
    });
    expect(imported.protected_decisions).toEqual(aggregate.protected_decisions);

    const malformed = structuredClone(bundle);
    (malformed.payload.protected_decisions![0] as unknown as { payload: unknown }).payload = null;
    malformed.payload_hash = await sha256(malformed.payload);
    const storedBefore = await storage.list();
    await expect(engine.importBundle(malformed, {
      targetChatId: 'chat_export_protected_invalid',
    })).rejects.toThrow('EXPORT_PROTECTED_DECISIONS_INVALID');
    expect(await storage.list()).toEqual(storedBefore);
  });

  it('rejects malformed imports and migrates legacy pending proposals before saving', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_import_migration', core, state);
    await expect(
      engine.importBundle({}, { targetChatId: 'chat_invalid_import' }),
    ).rejects.toThrow('EXPORT_SHAPE_INVALID');

    const candidate = proposal(state, 79, 0.6);
    await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    const bundle = await engine.exportBundle(aggregate.instance_id);
    bundle.format_version = '1.0.0';
    const legacy = bundle.payload.pending[0]!.proposal as EventProposal & {
      event?: EventProposal['events'][number];
      schema_version: string;
    };
    legacy.schema_version = '1.1.0';
    legacy.event = legacy.events[0];
    delete (legacy as Partial<EventProposal>).events;
    for (const operation of legacy.operations) {
      delete (operation as Partial<typeof operation>).source_event_id;
    }
    bundle.payload_hash = await sha256(bundle.payload);

    const migrated = await engine.importBundle(bundle, {
      targetChatId: 'chat_legacy_import',
    });
    expect(migrated.pending[0]?.proposal.schema_version).toBe(
      PROPOSAL_SCHEMA_VERSION,
    );
    expect(migrated.pending[0]?.proposal.events).toHaveLength(1);
    expect(migrated.pending[0]?.proposal.operations[0]?.source_event_id).toBe(
      candidate.events[0]?.event_id,
    );
    expect(migrated.audit?.at(-1)?.decision).toBe('migrated');
  });

  it('rejects a rehashed import with stale custom relationship text before saving', async () => {
    const { engine, storage, core, state } = setup();
    const aggregate = await engine.initialize('instance_custom_status_import', core, state);
    const bundle = await engine.exportBundle(aggregate.instance_id);
    bundle.payload.head.state.relationship.declared_status = 'friends';
    bundle.payload.head.state.relationship.custom_status = 'Stale legacy label';
    bundle.payload.head.state_hash = await sha256({
      state: bundle.payload.head.state,
      memories: bundle.payload.head.memories,
    });
    bundle.payload_hash = await sha256(bundle.payload);
    const storedBefore = await storage.list();

    await expect(engine.importBundle(bundle, {
      targetChatId: 'chat_custom_status_rejected',
    })).rejects.toThrow('EXPORT_CHECKPOINT_INVARIANTS_FAILED');
    expect(await storage.list()).toEqual(storedBefore);
  });

  it('imports a pre-1.5.3 solo bundle whose canonical state is schema 1.0.0 (additive read)', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_compat_150', core, state);
    const bundle = await engine.exportBundle(aggregate.instance_id);
    // Simulate a record written before the 1.1.0 canonical bump.
    bundle.payload.character_core.schema_version = '1.0.0';
    bundle.payload.head.state.schema_version = '1.0.0';
    for (const checkpoint of bundle.payload.checkpoints) {
      checkpoint.state.schema_version = '1.0.0';
      checkpoint.state_hash = await sha256({
        state: checkpoint.state,
        memories: checkpoint.memories,
      });
    }
    bundle.payload.head.state_hash = await sha256({
      state: bundle.payload.head.state,
      memories: bundle.payload.head.memories,
    });
    bundle.payload_hash = await sha256(bundle.payload);

    const imported = await engine.importBundle(bundle, {
      targetChatId: 'chat_compat_150',
    });
    // Old canonical envelopes are accepted but atomically rewritten to 2.4.
    expect(SUPPORTED_SCHEMA_VERSIONS).toContain(
      imported.head.state.schema_version,
    );
    expect(imported.head.state.schema_version).toBe('2.0.0');
    // The new optional group section is absent on solo bundles.
    expect(
      (bundle as { group_payload?: unknown }).group_payload,
    ).toBeUndefined();
  });

  it('rejects legacy-only four-number exports with a recovery instruction', async () => {
    const storage = new BackupTrackingStorage();
    const relationship = relationshipFixture();
    const core = characterFixture();
    const state = stateFixture();
    const engine = new CharacterEngine(storage, relationship);
    const aggregate = await engine.initialize('instance_legacy_only_export', core, state);
    const bundle = await engine.exportBundle(aggregate.instance_id);
    for (const checkpoint of [...bundle.payload.checkpoints, bundle.payload.head]) {
      const raw = checkpoint.state as RuntimeState & Record<string, unknown>;
      raw.relationship = {
        values: { trust: 50, respect: 50, attachment: 50, resentment: 0 },
        tiers: {}, stage: 'strangers', stage_since_revision: raw.revision, flags: {},
      } as unknown as RuntimeState['relationship'];
      delete raw[`relationship_${'v2'}`];
      checkpoint.state_hash = await sha256({
        state: checkpoint.state,
        memories: checkpoint.memories,
      });
    }
    bundle.payload_hash = await sha256(bundle.payload);

    await expect(engine.importBundle(bundle, {
      targetChatId: 'chat_legacy_only_rejected',
    })).rejects.toThrow(
      'RELATIONSHIP_V2_REQUIRED_OPEN_PREVIOUS_VERSION_AND_RUN_RELATIONSHIP_SCAN',
    );
    expect(storage.backup?.head.state.relationship).toEqual(
      bundle.payload.head.state.relationship,
    );
  });

  it('retrieves only accepted memories visible to the active character', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_memory', core, state);
    const candidate = proposal(state, 51);
    const committed = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    const memories = committed.aggregate.head.memories;
    const visible = retrieveMemories(memories, {
      actorId: state.character_id,
      query: 'promise reliability',
      currentRevision: committed.aggregate.head.revision,
    });
    const hidden = retrieveMemories(memories, {
      actorId: 'guard',
      query: 'promise reliability',
      currentRevision: committed.aggregate.head.revision,
    });

    expect(visible).toHaveLength(1);
    expect(hidden).toHaveLength(0);
  });

  it('TX-SEQUENTIAL-001 rejects cumulative inventory removal without mutation', async () => {
    const { engine, storage, core, state } = setup();
    state.inventory.push({
      item_id: 'ammo',
      name: 'Ammo',
      quantity: 5,
      condition: null,
    });
    const aggregate = await engine.initialize('instance_tx_inventory', core, state);
    const persistedBefore = await storage.load(aggregate.instance_id);
    expect(
      persistedBefore?.head.state.inventory.find(
        (item) => item.item_id === 'ammo',
      )?.quantity,
    ).toBe(5);
    const candidate = proposal(state, 60);
    candidate.events[0]!.event_type = 'item_transfer';
    candidate.operations = [1, 2].map((index) => ({
      operation_id: `op_remove_${index}`,
      op: 'remove_item' as const,
      source_event_id: candidate.events[0]!.event_id,
      reason: 'Ammo was spent.',
      evidence_message_ids: [...candidate.source_message_ids],
      confidence: 0.99,
      payload: { item_id: 'ammo', quantity: 4 },
    }));

    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    const persistedAfterFailure = await storage.load(aggregate.instance_id);

    expect(result.status).toBe('rejected');
    expect(result.report.issues).toContainEqual(
      expect.objectContaining({
        code: 'PAYLOAD_VALUE',
        operation_id: 'op_remove_2',
      }),
    );
    expect(
      persistedAfterFailure?.head.state.inventory.find(
        (item) => item.item_id === 'ammo',
      )?.quantity,
    ).toBe(5);
    expect(
      result.aggregate.head.state.inventory.find(
        (item) => item.item_id === 'ammo',
      )?.quantity,
    ).toBe(5);
    expect(result.aggregate.head.revision).toBe(state.revision);
    expect(result.aggregate.records).toHaveLength(0);
  });

  it('TX-SEQUENTIAL-002 rejects advancing a quest completed earlier in the transaction', async () => {
    const { engine, core, state } = setup();
    state.quests.push({
      quest_id: 'quest_escape',
      title: 'Escape',
      status: 'active',
      stage: 'stage_gate',
    });
    const aggregate = await engine.initialize('instance_tx_quest', core, state);
    const candidate = proposal(state, 61);
    candidate.operations = [
      {
        operation_id: 'op_complete_quest',
        op: 'complete_quest',
        source_event_id: candidate.events[0]!.event_id,
        reason: 'The escape succeeded.',
        evidence_message_ids: [...candidate.source_message_ids],
        confidence: 0.99,
        payload: { quest_id: 'quest_escape' },
      },
      {
        operation_id: 'op_advance_completed',
        op: 'advance_quest',
        source_event_id: candidate.events[0]!.event_id,
        reason: 'Invalid follow-up.',
        evidence_message_ids: [...candidate.source_message_ids],
        confidence: 0.99,
        payload: { quest_id: 'quest_escape', stage: 'stage_after' },
      },
    ];

    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(result.status).toBe('rejected');
    expect(result.report.issues).toContainEqual(
      expect.objectContaining({ operation_id: 'op_advance_completed' }),
    );
    expect(result.aggregate.head.state.quests[0]?.status).toBe('active');
  });

  it('TX-SEQUENTIAL-003/004 supports dependent memory and status operations', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_tx_dependencies', core, state);
    const candidate = proposal(state, 62);
    candidate.events[0]!.event_type = 'user_correction';
    const memoryOperation = candidate.operations.find(
      (operation) => operation.op === 'create_memory',
    )!;
    memoryOperation.operation_id = 'op_shared_memory';
    const transactionId = stableId('tx', candidate.proposal_id);
    const memoryId = stableId(
      'mem',
      `${transactionId}_${memoryOperation.operation_id}`,
    );
    candidate.operations = [
      memoryOperation,
      {
        operation_id: 'op_update_created',
        op: 'update_memory',
        source_event_id: candidate.events[0]!.event_id,
        reason: 'The user explicitly disputes one consequence.',
        evidence_message_ids: [...candidate.source_message_ids],
        confidence: 0.99,
        payload: {
          memory_id: memoryId,
          status: 'disputed',
          consequence: 'Needs confirmation.',
          recall_cues: ['promise'],
        },
      },
      {
        operation_id: 'op_add_wound',
        op: 'add_status',
        source_event_id: candidate.events[0]!.event_id,
        reason: 'A temporary wound appeared.',
        evidence_message_ids: [...candidate.source_message_ids],
        confidence: 0.99,
        payload: {
          status_id: 'wounded',
          intensity: 'low',
          cause: 'A scratch.',
        },
      },
      {
        operation_id: 'op_remove_wound',
        op: 'remove_status',
        source_event_id: candidate.events[0]!.event_id,
        reason: 'The scratch was treated.',
        evidence_message_ids: [...candidate.source_message_ids],
        confidence: 0.99,
        payload: { status_id: 'wounded' },
      },
    ];

    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(result.status).toBe('committed');
    expect(result.aggregate.head.memories[memoryId]?.status).toBe('disputed');
    expect(result.aggregate.head.state.statuses).toHaveLength(0);
  });

  it('SOURCE rejects model-controlled message IDs and evidence', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_source_guard', core, state);
    const candidate = proposal(state, 63);
    const context = trustedContext(candidate);
    candidate.source_message_ids[1] = 'msg_assistant_fake';
    candidate.operations[0]!.evidence_message_ids.push('msg_extra_fake');

    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      context,
    );

    expect(result.status).toBe('rejected');
    expect(result.report.issues.map((item) => item.code)).toEqual(
      expect.arrayContaining(['SOURCE_MESSAGE_MISMATCH', 'EVIDENCE_SCOPE']),
    );
    expect(result.aggregate.head.state.last_processed_message_id).toBe(
      state.last_processed_message_id,
    );
  });

  it('ID uniqueness preserves memories when operation IDs repeat across transactions', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_memory_ids', core, state);
    const firstCandidate = proposal(state, 64);
    firstCandidate.operations = firstCandidate.operations
      .filter((operation) => operation.op === 'create_memory')
      .map((operation) => ({ ...operation, operation_id: 'op_memory_repeat' }));
    const first = await engine.processProposal(
      aggregate.instance_id,
      firstCandidate,
      trustedContext(firstCandidate),
    );
    const secondCandidate = proposal(first.aggregate.head.state, 65);
    secondCandidate.operations = secondCandidate.operations
      .filter((operation) => operation.op === 'create_memory')
      .map((operation) => ({ ...operation, operation_id: 'op_memory_repeat' }));
    const second = await engine.processProposal(
      aggregate.instance_id,
      secondCandidate,
      trustedContext(secondCandidate),
    );

    expect(second.status).toBe('committed');
    expect(Object.keys(second.aggregate.head.memories)).toHaveLength(2);
    expect(new Set(Object.keys(second.aggregate.head.memories)).size).toBe(2);
  });

  it('ID-002 rejects a proposal ID reused after a low-confidence rejection', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_proposal_ids', core, state);
    const rejected = proposal(state, 73, 0.2);
    await engine.processProposal(
      aggregate.instance_id,
      rejected,
      trustedContext(rejected),
    );
    const reused = proposal(state, 74);
    reused.proposal_id = rejected.proposal_id;

    const result = await engine.processProposal(
      aggregate.instance_id,
      reused,
      trustedContext(reused),
    );

    expect(result.status).toBe('rejected');
    expect(result.report.issues).toContainEqual(
      expect.objectContaining({ code: 'PROPOSAL_REPLAY' }),
    );
  });

  it('rejects canonical memory from evaluator authority', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_canonical_guard', core, state);
    const candidate = proposal(state, 66);
    const create = candidate.operations.find(
      (operation) => operation.op === 'create_memory',
    );
    if (create?.op === 'create_memory') {
      (create.payload as { memory_type: string }).memory_type = 'canonical';
    }

    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );

    expect(result.status).toBe('rejected');
    expect(result.report.issues.map((item) => item.code)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/SCHEMA_INVALID|CANONICAL_AUTHORITY_REQUIRED/),
      ]),
    );
  });

  it('REVIEW allows concurrent pending proposals and marks an outdated approval stale', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_review_safety', core, state);
    const firstCandidate = proposal(state, 67, 0.6);
    const firstPending = await engine.processProposal(
      aggregate.instance_id,
      firstCandidate,
      trustedContext(firstCandidate),
    );
    const secondCandidate = proposal(state, 68, 0.6);
    const secondPending = await engine.processProposal(
      aggregate.instance_id,
      secondCandidate,
      trustedContext(secondCandidate),
    );
    expect(firstPending.aggregate.pending).toHaveLength(1);
    expect(secondPending.status).toBe('review');
    expect(secondPending.aggregate.pending).toHaveLength(2);

    const approved = await engine.approvePending(
      aggregate.instance_id,
      firstCandidate.proposal_id,
    );
    expect(approved.status).toBe('committed');
    expect(approved.aggregate.pending).toHaveLength(1);

    const stale = await engine.approvePending(
      aggregate.instance_id,
      secondCandidate.proposal_id,
    );
    expect(stale.status).toBe('rejected');
    expect(stale.aggregate.pending[0]?.status).toBe('stale');

    const rejected = await engine.rejectPending(
      aggregate.instance_id,
      secondCandidate.proposal_id,
    );
    expect(rejected.pending).toHaveLength(0);
    expect(rejected.records.at(-1)?.status).toBe('rejected');
  });

  it('REVIEW-001 preserves pending and canonical head when commit storage fails', async () => {
    const storage = new FailOnceStorage();
    const relationship = relationshipFixture();
    const core = characterFixture();
    const state = stateFixture();
    const engine = new CharacterEngine(storage, relationship);
    const aggregate = await engine.initialize(
      'instance_review_failure',
      core,
      state,
    );
    const candidate = proposal(state, 72, 0.6);
    await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    storage.failNextSave = true;

    const result = await engine.approvePending(
      aggregate.instance_id,
      candidate.proposal_id,
    );
    const persisted = await storage.load(aggregate.instance_id);

    expect(result.status).toBe('rejected');
    expect(result.report.issues[0]?.code).toBe('COMMIT_FAILED');
    expect(result.aggregate.pending[0]?.status).toBe('commit_failed');
    expect(persisted?.pending[0]?.status).toBe('commit_failed');
    expect(persisted?.head.revision).toBe(state.revision);
    expect(persisted?.records).toHaveLength(0);
  });

  it('rollback removes superseded records from novelty calculation', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_novelty_rollback', core, state);
    const firstCandidate = proposal(state, 69);
    firstCandidate.operations = firstCandidate.operations.filter(
      (operation) => operation.op === 'add_relationship_delta',
    );
    const first = await engine.processProposal(
      aggregate.instance_id,
      firstCandidate,
      trustedContext(firstCandidate),
    );
    const rollback = await engine.rollbackTo(
      aggregate.instance_id,
      first.record!.record_id,
    );
    const repeated = proposal(rollback.aggregate.head.state, 70);
    repeated.operations = repeated.operations.filter(
      (operation) => operation.op === 'add_relationship_delta',
    );
    const recommitted = await engine.processProposal(
      aggregate.instance_id,
      repeated,
      trustedContext(repeated),
    );

    expect(relationshipMidpoint(recommitted.aggregate.head.state, 'trust')).toBe(
      (relationshipMidpoint(state, 'trust') ?? 0) + 3,
    );
  });

  it('clone import creates independent instances by default', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_clone_source', core, state);
    const bundle = await engine.exportBundle(aggregate.instance_id);
    const first = await engine.importBundle(bundle, {
      targetChatId: 'chat_clone_one',
    });
    const second = await engine.importBundle(bundle, {
      targetChatId: 'chat_clone_two',
    });

    expect(first.instance_id).not.toBe(second.instance_id);
    expect(first.bound_chat_id).toBe('chat_clone_one');
    expect(second.bound_chat_id).toBe('chat_clone_two');

    const candidate = proposal(first.head.state, 71);
    const changed = await engine.processProposal(
      first.instance_id,
      candidate,
      trustedContext(candidate),
    );
    const untouched = await engine.load(second.instance_id);
    expect(changed.aggregate.head.revision).toBe(state.revision + 1);
    expect(untouched?.head.revision).toBe(state.revision);
  });

  it('migrates saved numeric V2 once, creates a backup, and leaves new fields unknown', async () => {
    const storage = new BackupTrackingStorage();
    const relationship = relationshipFixture();
    const core = characterFixture();
    const state = stateFixture();
    const engine = new CharacterEngine(storage, relationship);
    const initialized = await engine.initialize(
      'instance_relationship_v2_migration',
      core,
      state,
    );
    const legacy = structuredClone(initialized);
    const numericV2 = {
      model_version: '2.0.0',
      declared_status: 'custom',
      custom_status: 'Expedition teammates',
      dimensions: {
        warmth: 35,
        trust: 45,
        respect: 60,
        intimacy: 70,
        safety: 25,
        resentment: 10,
      },
      optional_dimensions: {
        dependency: 30,
        power_balance: 80,
      },
      dimension_evidence: { trust: ['event_saved_trust'] },
      explicit_flags: {},
      personality: state.relationship.personality,
      dimension_locks: {},
      active_conflicts: [],
      boundaries: [],
      pinned_facts: [],
      dynamics: state.relationship.dynamics,
    };
    const makeLegacyState = (current: RuntimeState): RuntimeState => {
      const saved = structuredClone(current) as RuntimeState & Record<string, unknown>;
      saved.relationship = {
        values: { trust: 45, respect: 60, attachment: 70, resentment: 10 },
        tiers: {},
        stage: 'established_relationship',
        stage_since_revision: current.revision,
        flags: {},
      } as unknown as RuntimeState['relationship'];
      saved[`relationship_${'v2'}`] = structuredClone(numericV2);
      saved.schema_version = '1.1.0';
      return saved;
    };
    legacy.head.state = makeLegacyState(legacy.head.state);
    legacy.head.state_hash = await sha256({
      state: legacy.head.state,
      memories: legacy.head.memories,
    });
    legacy.checkpoints = [structuredClone(legacy.head)];
    await storage.save(legacy);

    const migrated = await engine.load(legacy.instance_id);
    expect(storage.backup?.head.state).toEqual(legacy.head.state);
    expect(migrated?.head.revision).toBe(legacy.head.revision);
    expect(migrated?.head.state.relationship.model_version).toBe('2.1.0');
    expect(migrated?.head.state.relationship.dimensions.trust).toMatchObject({
      state: 'known', min: 40, max: 50, confidence: 0.45,
      evidence_event_ids: ['event_saved_trust'],
    });
    expect(migrated?.head.state.relationship.dimensions.attachment.state).toBe('unknown');
    expect(migrated?.head.state.relationship.dimensions.physical_intimacy.state).toBe('unknown');
    expect(migrated?.head.state.relationship.history_depth.depth).toBe('unknown');
    expect(migrated?.head.checkpoint_id).not.toBe(legacy.head.checkpoint_id);
    expect((migrated?.head.state as unknown as Record<string, unknown>)[`relationship_${'v2'}`]).toBeUndefined();
    expect(migrated?.audit.at(-1)).toMatchObject({
      record_type: 'migration',
      decision: 'migrated',
      details: { migration: 'relationship_range_model_2_1', backup_created: true },
    });

    const reloaded = await engine.load(legacy.instance_id);
    expect(reloaded?.head.revision).toBe(migrated?.head.revision);
    expect(reloaded?.audit).toHaveLength(migrated?.audit.length ?? 0);
  });

  it('renders complete canonical blocks within every prompt budget profile', async () => {
    const { relationship, core, state } = setup();
    state.statuses.push({
      status_id: 'status_tired',
      intensity: 'low',
      cause: 'Long watch.',
    });
    const expectedBlocks = [
      'CHARACTER CORE',
      'CURRENT BEHAVIOR',
      'SCENE',
      'PRESENT ENTITIES',
      'INVENTORY',
      'HEALTH AND STATUSES',
      'ACTIVE QUESTS',
      'CRITICAL WORLD FLAGS',
      'CONTINUITY CONSTRAINTS',
    ];

    for (const budget of Object.values(PROMPT_BUDGET_PROFILES)) {
      const rendered = renderPromptState(core, state, {}, relationship, '', budget);
      const packed = await packPrompt(
        [{
          id: 'character',
          prefix: '[Character Engine: canonical continuity]',
          suffix: '[/Character Engine]',
          blocks: rendered.blocks,
        }],
        {
          count: async (value) => Math.ceil(value.length / 4),
          truncate: async (value, limit) => value.slice(0, limit * 4),
        },
        budget.totalTokens,
      );
      expect(packed.tokenCount).toBeLessThanOrEqual(budget.totalTokens);
      expect(rendered.blocks.map((block) => block.text.slice(1, block.text.indexOf(']'))))
        .toEqual(expect.arrayContaining(expectedBlocks));
      expect(packed.text).toContain('Central drive:');
      expect(packed.text).toContain('Relationship: status=');
      expect(packed.text).toContain('Location:');
      expect(packed.text).toContain('CONTINUITY CONSTRAINTS');
      expect(packed.text).toContain('[/Character Engine]');
    }
  });

  it('retrieval favors query evidence and excludes unrelated non-critical memories', () => {
    const { state } = setup();
    const memory = (
      memoryId: string,
      event: string,
      cues: string[],
    ): MemoryEntry => ({
      schema_version: '1.0.0',
      memory_id: memoryId,
      character_id: state.character_id,
      memory_type: 'episodic',
      status: 'accepted',
      participants: [state.character_id, 'user'],
      event,
      emotional_meaning: null,
      consequence: null,
      knowledge_scope: { [state.character_id]: 'full' },
      importance: 'high',
      salience: 0.8,
      recall_cues: cues,
      source_event_ids: [`event_${memoryId}`],
      occurred_at: { message_id: `msg_${memoryId}`, world_time: null },
      created_revision: state.revision,
      last_recalled_revision: null,
      recall_count: 0,
      supersedes: [],
    });
    const memories = {
      memory_gate: memory(
        'memory_gate',
        'The user returned to the north gate.',
        ['promise', 'north gate'],
      ),
      memory_cafe: memory(
        'memory_cafe',
        'They discussed coffee in a quiet cafe.',
        ['coffee', 'cafe'],
      ),
    };

    const result = retrieveMemories(memories, {
      actorId: state.character_id,
      query: 'north gate promise',
      currentRevision: state.revision,
    });

    expect(result.map(({ memory: item }) => item.memory_id)).toEqual([
      'memory_gate',
    ]);
  });

  it('enforces event ontology and applies personality relationship modifiers', async () => {
    const { relationship, core, state } = setup();
    const storage = new InMemoryStorage();
    const domain: DomainRulesConfig = structuredClone(defaultDomainRules);
    domain.relationshipModifiers.positive = 0.5;
    const engine = new CharacterEngine(storage, relationship, domain);
    const aggregate = await engine.initialize('instance_domain_rules', core, state);

    const invalid = proposal(state, 73);
    invalid.events[0]!.event_type = 'small_talk';
    invalid.operations = invalid.operations.filter(
      (operation) => operation.op === 'add_relationship_delta',
    );
    const rejected = await engine.processProposal(
      aggregate.instance_id,
      invalid,
      trustedContext(invalid),
    );
    expect(rejected.status).toBe('rejected');
    expect(rejected.report.issues.some((item) => item.code === 'EVENT_OPERATION_FORBIDDEN')).toBe(true);

    const valid = proposal(state, 74);
    valid.operations = valid.operations.filter(
      (operation) => operation.op === 'add_relationship_delta',
    );
    const committed = await engine.processProposal(
      aggregate.instance_id,
      valid,
      trustedContext(valid),
    );
    expect(committed.status).toBe('committed');
    expect(relationshipMidpoint(committed.aggregate.head.state, 'trust')).toBe(
      (relationshipMidpoint(state, 'trust') ?? 0) + 2,
    );
  });

  it('commits several events atomically with operation-level provenance', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_multi_event', core, state);
    const candidate = proposal(state, 75);
    const [userId, assistantId] = candidate.source_message_ids;
    candidate.events = [
      {
        event_id: 'event_item_transfer_75',
        event_type: 'item_transfer',
        summary: 'The user handed Mara a field key.',
        witnesses: [state.character_id, 'user'],
        confidence: 0.98,
      },
      {
        event_id: 'event_secret_reveal_75',
        event_type: 'secret_reveal',
        summary: 'The user revealed where the archive is hidden.',
        witnesses: [state.character_id, 'user'],
        confidence: 0.97,
      },
    ];
    candidate.operations = [
      {
        operation_id: 'op_add_field_key_75',
        op: 'add_item',
        source_event_id: 'event_item_transfer_75',
        reason: 'The transfer was explicit and witnessed.',
        evidence_message_ids: [userId!, assistantId!],
        confidence: 0.98,
        payload: {
          item_id: 'field_key',
          name: 'Field key',
          quantity: 1,
          condition: 'working',
        },
      },
      {
        operation_id: 'op_secret_memory_75',
        op: 'create_memory',
        source_event_id: 'event_secret_reveal_75',
        reason: 'The revealed archive location has durable relevance.',
        evidence_message_ids: [userId!, assistantId!],
        confidence: 0.97,
        payload: {
          memory_type: 'episodic',
          participants: [state.character_id, 'user'],
          event: 'The archive is hidden below the northern control room.',
          emotional_meaning: 'The user trusted Mara with a dangerous secret.',
          consequence: 'Mara can plan a direct route to the archive.',
          importance: 'high',
          recall_cues: ['archive', 'control room', 'secret'],
          knowledge_scope: { [state.character_id]: 'full', user: 'full' },
        },
      },
    ];

    const result = await engine.processProposal(
      aggregate.instance_id,
      candidate,
      trustedContext(candidate),
    );
    expect(result.status).toBe('committed');
    expect(result.record?.event_ids).toEqual([
      'event_item_transfer_75',
      'event_secret_reveal_75',
    ]);
    expect(result.aggregate.head.state.inventory).toContainEqual(
      expect.objectContaining({ item_id: 'field_key', quantity: 1 }),
    );
    expect(Object.values(result.aggregate.head.memories)[0]?.source_event_ids).toEqual([
      'event_secret_reveal_75',
    ]);
  });

  it('ticks temporary emotion through no-change turns and records an audit trail', async () => {
    const { engine, core, state } = setup();
    state.emotion.expires_after_turns = 3;
    const aggregate = await engine.initialize('instance_no_change_ticks', core, state);
    let current = state;
    for (let sequence = 76; sequence <= 78; sequence += 1) {
      const candidate = proposal(current, sequence);
      candidate.events = [];
      candidate.operations = [];
      const result = await engine.processProposal(
        aggregate.instance_id,
        candidate,
        trustedContext(candidate),
      );
      expect(result.status).toBe('no_change');
      current = result.aggregate.head.state;
    }
    const loaded = await engine.load(aggregate.instance_id);
    expect(loaded?.head.revision).toBe(state.revision + 3);
    expect(loaded?.head.state.emotion).toEqual({
      primary: 'neutral',
      secondary: null,
      intensity: 'none',
      cause: null,
      expires_after_turns: null,
    });
    expect(loaded?.audit?.filter((item) => item.decision === 'no_change')).toHaveLength(3);
  });

  it('applies a reviewed relationship assessment without changing arc, goals, or behavior', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize(
      'instance_relationship_calibration',
      core,
      state,
    );

    const beforeArc = structuredClone(state.arc);
    const beforeGoals = structuredClone(state.goals);
    const beforeBehavior = structuredClone(state.behavior);
    const assessedRelationship = structuredClone(state.relationship);
    assessedRelationship.dimensions.trust = {
      state: 'known', min: 81, max: 91, confidence: 0.96,
      level: 'very_high', trend: 'stable', accumulated_delta: 0,
      evidence_event_ids: ['evidence_assessment_trust'],
    };
    assessedRelationship.dimensions.respect = {
      state: 'known', min: 73, max: 83, confidence: 0.96,
      level: 'high', trend: 'stable', accumulated_delta: 0,
      evidence_event_ids: ['evidence_assessment_respect'],
    };
    assessedRelationship.dimensions.attachment = {
      state: 'known', min: 87, max: 97, confidence: 0.96,
      level: 'very_high', trend: 'stable', accumulated_delta: 0,
      evidence_event_ids: ['evidence_assessment_attachment'],
    };
    assessedRelationship.dimensions.resentment = {
      state: 'known', min: 0, max: 8, confidence: 0.96,
      level: 'absent', trend: 'stable', accumulated_delta: 0,
      evidence_event_ids: ['evidence_assessment_resentment'],
    };
    assessedRelationship.declared_status = 'partners';
    assessedRelationship.status_source = 'accepted_model_proposal';
    assessedRelationship.status_confidence = 0.96;
    assessedRelationship.history_depth = {
      depth: 'long_term', confidence: 0.96,
      evidence_event_ids: ['evidence_assessment_history'],
    };
    const calibrated = await engine.applyRelationshipAssessment(
      aggregate.instance_id,
      {
        draftId: 'relationship_draft_test',
        baseRevision: state.revision,
        relationship: assessedRelationship,
        flags: {
          romantic_interest_acknowledged: true,
        },
        summary:
          'The existing history explicitly establishes a mutual long-term partnership.',
        confidence: 0.96,
        sourceMessageCount: 42,
        sourceSnapshotHash: 'a'.repeat(64),
        responseHash: 'b'.repeat(64),
        parserVersion: 'relationship_assessment_levels_v1',
        warningCodes: [],
      },
    );

    expect(calibrated.head.revision).toBe(state.revision + 1);
    expect(relationshipMidpoint(calibrated.head.state, 'trust')).toBe(86);
    expect(relationshipMidpoint(calibrated.head.state, 'respect')).toBe(78);
    expect(relationshipMidpoint(calibrated.head.state, 'attachment')).toBe(92);
    expect(relationshipMidpoint(calibrated.head.state, 'resentment')).toBe(4);
    expect(calibrated.head.state.relationship.declared_status).toBe('partners');
    expect(
      calibrated.head.state.relationship.explicit_flags
        .romantic_interest_acknowledged,
    ).toBe(true);
    expect(calibrated.head.state.arc).toEqual(beforeArc);
    expect(calibrated.head.state.goals).toEqual(beforeGoals);
    expect(calibrated.head.state.behavior).toEqual(beforeBehavior);
    expect(calibrated.audit?.at(-1)).toMatchObject({
      record_type: 'relationship_assessment',
      decision: 'applied',
      resulting_revision: state.revision + 1,
      details: {
        draft_id: 'relationship_draft_test',
        source_message_count: 42,
      },
    });
    expect(await engine.load(aggregate.instance_id)).toEqual(
      calibrated,
    );
  });

  it('keeps relationship assessment atomic when storage save fails', async () => {
    const storage = new FailOnceStorage();
    const relationship = relationshipFixture();
    const core = characterFixture();
    const state = stateFixture();
    const engine = new CharacterEngine(storage, relationship);
    const aggregate = await engine.initialize('instance_relationship_atomic', core, state);
    const hostileRelationship = structuredClone(state.relationship);
    hostileRelationship.dimensions.trust = {
      state: 'known', min: 0, max: 10, confidence: 0.9, level: 'low',
      trend: 'falling', accumulated_delta: -1, evidence_event_ids: [],
    };
    hostileRelationship.declared_status = 'enemies';
    hostileRelationship.status_source = 'accepted_model_proposal';
    hostileRelationship.status_confidence = 0.9;
    storage.failNextSave = true;

    await expect(engine.applyRelationshipAssessment(
      aggregate.instance_id,
      {
        draftId: 'relationship_draft_atomic',
        baseRevision: state.revision,
        relationship: hostileRelationship,
        flags: { major_unresolved_betrayal: true },
        summary: 'Hostile but respectful.',
        confidence: 0.9,
        sourceMessageCount: 10,
        sourceSnapshotHash: 'c'.repeat(64),
        responseHash: 'd'.repeat(64),
        parserVersion: 'relationship_assessment_levels_v1',
        warningCodes: [],
      },
    )).rejects.toThrow('SIMULATED_SAVE_FAILURE');
    expect(await engine.load(aggregate.instance_id)).toEqual(aggregate);
  });

  it('keeps manual Relationship Model v2 edits atomic when storage save fails', async () => {
    const storage = new FailOnceStorage();
    const relationship = relationshipFixture();
    const core = characterFixture();
    const state = stateFixture();
    const engine = new CharacterEngine(storage, relationship);
    const aggregate = await engine.initialize('instance_relationship_editor_atomic', core, state);
    const edited = structuredClone(aggregate.head.state.relationship);
    edited.declared_status = 'enemies';
    edited.status_source = 'manual';
    edited.status_confidence = 1;
    edited.dimensions.respect = {
      ...edited.dimensions.respect,
      state: 'known', min: 90, max: 100, confidence: 1, level: 'very_high',
    };
    storage.failNextSave = true;

    await expect(
      engine.applyRelationshipEdit(aggregate.instance_id, {
        draftId: 'relationship_editor_atomic',
        baseRevision: aggregate.head.revision,
        relationship: edited,
        reason: 'Explicit manual correction.',
      }),
    ).rejects.toThrow('SIMULATED_SAVE_FAILURE');
    expect(await storage.load(aggregate.instance_id)).toEqual(aggregate);
  });

  it('rolls back only relationship state into a new monotonic revision', async () => {
    const storage = new FailOnceStorage();
    const relationship = relationshipFixture();
    const core = characterFixture();
    const state = stateFixture();
    const engine = new CharacterEngine(storage, relationship);
    const initial = await engine.initialize('instance_relationship_rollback', core, state);
    const editedRelationship = structuredClone(initial.head.state.relationship);
    editedRelationship.dimensions.trust = {
      ...editedRelationship.dimensions.trust,
      state: 'known', min: 86, max: 96, confidence: 1, level: 'very_high',
    };
    editedRelationship.declared_status = 'friends';
    editedRelationship.status_source = 'manual';
    editedRelationship.status_confidence = 1;
    const edited = await engine.applyRelationshipEdit(initial.instance_id, {
      draftId: 'relationship_editor_for_rollback',
      baseRevision: initial.head.revision,
      relationship: editedRelationship,
      reason: 'Create a relationship-only rollback target.',
    });
    const beforeOtherDomains = {
      arc: structuredClone(edited.head.state.arc),
      goals: structuredClone(edited.head.state.goals),
      behavior: structuredClone(edited.head.state.behavior),
      memories: structuredClone(edited.head.memories),
    };

    const rolledBack = await engine.rollbackRelationshipToRevision(
      initial.instance_id,
      initial.head.revision,
      'Restore the earlier relationship interpretation.',
    );
    expect(rolledBack.head.revision).toBe(edited.head.revision + 1);
    expect(rolledBack.head.state.relationship.dimensions.trust).toEqual(
      initial.head.state.relationship.dimensions.trust,
    );
    expect({
      arc: rolledBack.head.state.arc,
      goals: rolledBack.head.state.goals,
      behavior: rolledBack.head.state.behavior,
      memories: rolledBack.head.memories,
    }).toEqual(beforeOtherDomains);
    expect(rolledBack.audit?.at(-1)).toMatchObject({
      record_type: 'rollback',
      decision: 'rolled_back',
      details: {
        scope: 'relationship_only',
        target_revision: initial.head.revision,
        revoked_relationship_decisions: 1,
      },
    });
    const protectedEdit = rolledBack.protected_decisions?.find(
      (decision) => decision.source === 'relationship_editor',
    );
    expect(protectedEdit?.status).toBe('revoked');
    const manifest = await buildProtectedManifest(rolledBack);
    expect(manifest.decisions.find(
      (decision) => decision.decision_id === protectedEdit?.decision_id,
    )?.status).toBe('revoked');
    expect(rolledBack.records.at(-1)?.replay).toMatchObject({
      format_version: '1.0.0',
      kind: 'relationship_replace',
    });

    storage.failNextSave = true;
    await expect(
      engine.rollbackRelationshipToRevision(
        initial.instance_id,
        edited.head.revision,
        'This write must fail atomically.',
      ),
    ).rejects.toThrow('SIMULATED_SAVE_FAILURE');
    expect(await storage.load(initial.instance_id)).toEqual(rolledBack);
  });

  it('survives a 500-message deterministic soak without invariant damage', async () => {
    const { engine, core, state } = setup();
    const aggregate = await engine.initialize('instance_soak', core, state);
    let current = state;
    for (let sequence = 1000; sequence < 1500; sequence += 1) {
      const candidate = proposal(current, sequence);
      candidate.operations = candidate.operations.filter(
        (operation) => operation.op === 'add_relationship_delta',
      );
      const result = await engine.processProposal(
        aggregate.instance_id,
        candidate,
        trustedContext(candidate),
      );
      expect(result.status).toBe('committed');
      current = result.aggregate.head.state;
    }
    const loaded = await engine.load(aggregate.instance_id);
    expect(loaded?.head.revision).toBe(state.revision + 500);
    expect(loaded ? relationshipMidpoint(loaded.head.state, 'trust') : null).toBeLessThanOrEqual(100);
    expect(loaded?.records).toHaveLength(500);
    expect(loaded?.checkpoints.length).toBeLessThanOrEqual(22);
  }, 60_000);
});
