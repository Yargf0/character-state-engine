import { describe, expect, it } from 'vitest';
import type {
  ChatBackfillTurnRef,
  EngineAggregate,
  MemoryEntry,
  RuntimeState,
} from '@character-state-engine/contracts';
import {
  backfillBatchSatisfied,
  backfillRecords,
  chatBackfillDiff,
  clampBackfillBatchSize,
  pendingBackfillTurns,
  planChatBackfillBatches,
  stampBackfillOrigin,
} from './backfill.js';
import { createUnknownRelationship } from './relationship-model-v2.js';

function turn(index: number): ChatBackfillTurnRef {
  return {
    turn_index: index,
    user_message_id: `msg_user_${index}`,
    assistant_message_id: `msg_assistant_${index}`,
    source_refs: [
      {
        message_id: `msg_user_${index}`,
        role: 'user',
        chronological_index: index * 2,
        swipe_id: null,
        content_hash: `hash_user_${index}`,
      },
      {
        message_id: `msg_assistant_${index}`,
        role: 'character',
        chronological_index: index * 2 + 1,
        swipe_id: null,
        content_hash: `hash_assistant_${index}`,
      },
    ],
  };
}

function state(overrides: Partial<RuntimeState> = {}): RuntimeState {
  return {
    schema_version: '2.0.0',
    character_id: 'alice',
    revision: 1,
    last_processed_message_id: null,
    scene: {
      location_id: 'tavern',
      time: '20:00',
      danger: 'none',
      danger_cause: null,
      present_character_ids: ['alice'],
    },
    relationship: createUnknownRelationship(),
    emotion: {
      primary: 'calm',
      secondary: null,
      intensity: 'low',
      cause: null,
      expires_after_turns: null,
    },
    behavior: {
      openness: 'moderate',
      initiative: 'moderate',
      approach: 'reserved',
      outward_style: 'quiet',
      hidden_impulse: null,
    },
    goals: { immediate: null, interpersonal: null, long_term: null },
    working_state: {},
    arc: {},
    world: { flags: {} },
    inventory: [],
    statuses: [],
    quests: [],
    ...overrides,
  };
}

describe('chat backfill planning (1.8)', () => {
  it('BACKFILL-CORE-001 splits turns into consecutive batches in order', () => {
    const turns = [turn(0), turn(1), turn(2), turn(3), turn(4)];
    const batches = planChatBackfillBatches('backfill_job_a', turns, 2);

    expect(batches).toHaveLength(3);
    expect(batches[0]!.turn_indexes).toEqual([0, 1]);
    expect(batches[1]!.turn_indexes).toEqual([2, 3]);
    expect(batches[2]!.turn_indexes).toEqual([4]);
    expect(batches.every((batch) => batch.status === 'pending')).toBe(true);
  });

  it('BACKFILL-CORE-002 derives batch ids from content, so replanning is stable', () => {
    const turns = [turn(0), turn(1), turn(2)];
    const first = planChatBackfillBatches('backfill_job_a', turns, 2);
    const second = planChatBackfillBatches('backfill_job_a', turns, 2);

    expect(second.map((batch) => batch.batch_id)).toEqual(
      first.map((batch) => batch.batch_id),
    );
  });

  it('BACKFILL-CORE-003 clamps the batch size to a workable range', () => {
    expect(clampBackfillBatchSize(0)).toBe(1);
    expect(clampBackfillBatchSize(99)).toBe(12);
    expect(clampBackfillBatchSize(undefined)).toBe(4);
    expect(clampBackfillBatchSize(Number.NaN)).toBe(4);
  });

  it('BACKFILL-CORE-004 skips turns that were already processed', () => {
    const turns = [turn(0), turn(1), turn(2)];
    const pending = pendingBackfillTurns(turns, ['msg_assistant_1']);

    expect(pending.map((item) => item.turn_index)).toEqual([0, 2]);
  });

  it('BACKFILL-CORE-005 treats a batch whose turns are all accounted for as done', () => {
    const [batch] = planChatBackfillBatches('backfill_job_a', [turn(0), turn(1)], 2);

    expect(backfillBatchSatisfied(batch!, ['msg_assistant_0'])).toBe(false);
    expect(
      backfillBatchSatisfied(batch!, ['msg_assistant_0', 'msg_assistant_1']),
    ).toBe(true);
  });
});

describe('chat backfill diff (1.8)', () => {
  it('BACKFILL-CORE-010 reports only fields that actually changed', () => {
    const before = state();
    const after = state({
      scene: { ...before.scene, location_id: 'cellar', danger: 'high' },
      goals: { ...before.goals, immediate: 'secure obedience' },
    });

    const diff = chatBackfillDiff(before, after);
    const fields = diff.map((entry) => entry.field);

    expect(fields).toContain('scene.location');
    expect(fields).toContain('scene.danger');
    expect(fields).toContain('goals.immediate');
    expect(fields).not.toContain('emotion.primary');
    expect(diff.find((entry) => entry.field === 'goals.immediate')).toMatchObject(
      { before: '—', after: 'secure obedience' },
    );
  });

  it('BACKFILL-CORE-011 shows inventory arrivals and departures by item', () => {
    const before = state({
      inventory: [{ item_id: 'iron_key', name: 'Iron key', quantity: 1, condition: null }],
    });
    const after = state({
      inventory: [{ item_id: 'silver_ring', name: 'Silver ring', quantity: 1, condition: null }],
    });

    const diff = chatBackfillDiff(before, after);

    expect(diff.find((entry) => entry.field === 'inventory.iron_key')?.after).toBe('—');
    expect(diff.find((entry) => entry.field === 'inventory.silver_ring')?.before).toBe('—');
  });

  it('BACKFILL-CORE-012 lists newly created memories', () => {
    const memory: MemoryEntry = {
      schema_version: '1.1.0',
      memory_id: 'mem_threat',
      character_id: 'alice',
      memory_type: 'episodic',
      status: 'active',
      participants: ['alice', 'user'],
      event: 'The player threatened her with a knife',
      emotional_meaning: null,
      consequence: null,
      knowledge_scope: { alice: 'full' },
      importance: 'critical',
      salience: 1,
      recall_cues: ['knife'],
      source_event_ids: [],
      occurred_at: { message_id: 'msg_assistant_3', world_time: null },
      created_revision: 4,
      last_recalled_revision: null,
      recall_count: 0,
      supersedes: [],
    };

    const diff = chatBackfillDiff(state(), state(), {}, { mem_threat: memory });

    expect(diff).toContainEqual({
      kind: 'memory',
      field: 'memory.mem_threat',
      before: '—',
      after: 'The player threatened her with a knife',
    });

    const removed = chatBackfillDiff(state(), state(), { mem_threat: memory }, {});
    expect(removed).toContainEqual({
      kind: 'memory',
      field: 'memory.mem_threat',
      before: 'The player threatened her with a knife',
      after: '—',
    });
  });
});

describe('chat backfill provenance (1.8)', () => {
  function aggregateWithRecords(): EngineAggregate {
    return {
      instance_id: 'instance_a',
      character_core: {} as EngineAggregate['character_core'],
      head: {} as EngineAggregate['head'],
      checkpoints: [],
      pending: [],
      processed_message_ids: [],
      divergent_since_message_id: null,
      records: [
        { record_id: 'record_live', revision_after: 3 },
        { record_id: 'record_new_a', revision_after: 4 },
        { record_id: 'record_new_b', revision_after: 5 },
      ] as EngineAggregate['records'],
    };
  }

  it('BACKFILL-CORE-020 marks only records the reconstruction added', () => {
    const stamped = stampBackfillOrigin(aggregateWithRecords(), 3);

    expect(stamped.records[0]!.origin).toBeUndefined();
    expect(stamped.records[1]!.origin).toBe('backfill');
    expect(stamped.records[2]!.origin).toBe('backfill');
  });

  it('BACKFILL-CORE-021 lists reconstruction records oldest first', () => {
    const stamped = stampBackfillOrigin(aggregateWithRecords(), 3);

    expect(backfillRecords(stamped, 3).map((record) => record.record_id)).toEqual([
      'record_new_a',
      'record_new_b',
    ]);
  });
});
