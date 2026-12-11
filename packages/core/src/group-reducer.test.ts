import { describe, expect, it } from 'vitest';
import type {
  ActorState,
  GroupRuntimeState,
  Operation,
  RuntimeState,
  StableId,
  ValidatedTransaction,
} from '@character-state-engine/contracts';
import { ACTOR_USER, pairKey } from '@character-state-engine/contracts';
import {
  canonicalizeGroupState,
  createNeutralPairRelationship,
  groupStateFromSolo,
  setRelationship,
  upsertActor,
} from './group-state.js';
import { applyGroupOperation, replayGroupTransactions } from './group-reducer.js';
import { createUnknownRelationship } from './relationship-model-v2.js';

const canonicalRelationship = () => createUnknownRelationship();

function soloA(): RuntimeState {
  return {
    schema_version: '2.0.0',
    character_id: 'char_a' as StableId,
    revision: 5,
    last_processed_message_id: 'msg_prev' as StableId,
    scene: {
      location_id: 'depot' as StableId,
      time: '12:00',
      danger: 'none',
      danger_cause: null,
      present_character_ids: ['char_a', 'char_b', 'user'] as StableId[],
    },
    relationship: canonicalRelationship(),
    emotion: {
      primary: 'neutral',
      secondary: null,
      intensity: 'none',
      cause: null,
      expires_after_turns: null,
    },
    behavior: {
      openness: 'low',
      initiative: 'low',
      approach: 'observant',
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
  } as RuntimeState;
}

const actorB: ActorState = {
  character_id: 'char_b' as StableId,
  relationship: canonicalRelationship(),
  emotion: {
    primary: 'wary',
    secondary: null,
    intensity: 'moderate',
    cause: null,
    expires_after_turns: null,
  },
  behavior: {
    openness: 'low',
    initiative: 'moderate',
    approach: 'guarded',
    outward_style: 'terse',
    hidden_impulse: null,
  },
  goals: { immediate: null, interpersonal: null, long_term: null },
  working_state: {},
  arc: {},
  inventory: [],
  statuses: [],
};

/** Group: actors A,B; directed pairs A→user, B→user, A→B all neutral & distinct. */
function makeGroup(): GroupRuntimeState {
  let group = groupStateFromSolo(soloA());
  group = upsertActor(group, actorB);
  group = setRelationship(
    group,
    'char_b' as StableId,
    ACTOR_USER,
    createNeutralPairRelationship(0),
  );
  group = setRelationship(
    group,
    'char_a' as StableId,
    'char_b' as StableId,
    createNeutralPairRelationship(0),
  );
  return group;
}

const transaction = {
  transaction_id: 'txn_test',
  source_message_id: 'msg_now',
  events: [{
    event_id: 'event_x',
    event_type: 'relationship_change',
    summary: 'The relationship changed.',
    witnesses: ['char_a', 'user'],
    confidence: 0.9,
  }],
} as unknown as ValidatedTransaction;

const relationshipDelta = (
  actorId: string,
  targetId: string | undefined,
  delta: number,
): Operation =>
  ({
    operation_id: 'op_rel',
    op: 'add_relationship_delta',
    source_event_id: 'event_x',
    reason: 'test',
    evidence_message_ids: ['msg_now'],
    confidence: 0.9,
    actor_id: actorId as StableId,
    ...(targetId ? { target_actor_id: targetId as StableId } : {}),
    payload: { scale: 'trust', delta, novelty_key: 'nk_test' as StableId },
  }) as Operation;

const A_USER = pairKey('char_a' as StableId, ACTOR_USER);
const B_USER = pairKey('char_b' as StableId, ACTOR_USER);
const A_B = pairKey('char_a' as StableId, 'char_b' as StableId);

describe('applyGroupOperation routing & pair isolation (1.5.2 S4)', () => {
  it('routes a relationship delta to A→user without touching B→user or A→B', () => {
    const before = makeGroup();
    const { group } = applyGroupOperation(
      before,
      {},
      relationshipDelta('char_a', 'user', 6),
      transaction,
    );
    // addressed pair changed
    expect(group.relationships[A_USER]!.dimensions.trust).not.toBe(
      before.relationships[A_USER]!.dimensions.trust,
    );
    // other pairs untouched (deep-equal to original)
    expect(group.relationships[B_USER]).toEqual(before.relationships[B_USER]);
    expect(group.relationships[A_B]).toEqual(before.relationships[A_B]);
    // input not mutated
    expect(before.relationships[A_USER]!.dimensions.trust.accumulated_delta).toBe(0);
    // actor A legacy aggregate synced for the actor→user edge
    expect(group.actors['char_a' as StableId]!.relationship.dimensions.trust).not.toEqual(
      before.actors['char_a' as StableId]!.relationship.dimensions.trust,
    );
    // actor B untouched
    expect(group.actors['char_b' as StableId]).toEqual(
      before.actors['char_b' as StableId],
    );
  });

  it('routes a relationship delta to A→B without touching A→user or B→user, and leaves A legacy alone', () => {
    const before = makeGroup();
    const { group } = applyGroupOperation(
      before,
      {},
      relationshipDelta('char_a', 'char_b', 6),
      transaction,
    );
    expect(group.relationships[A_B]!.dimensions.trust).not.toBe(
      before.relationships[A_B]!.dimensions.trust,
    );
    expect(group.relationships[A_USER]).toEqual(before.relationships[A_USER]);
    expect(group.relationships[B_USER]).toEqual(before.relationships[B_USER]);
    // target ≠ user → actor A legacy aggregate NOT synced
    expect(group.actors['char_a' as StableId]!.relationship).toEqual(
      before.actors['char_a' as StableId]!.relationship,
    );
  });

  it('routes relationship status to the directed pair instead of the actor slice', () => {
    const before = makeGroup();
    const operation = {
      operation_id: 'op_relationship_status',
      op: 'set_relationship_status',
      source_event_id: 'event_x',
      reason: 'test',
      evidence_message_ids: ['msg_now'],
      confidence: 0.9,
      actor_id: 'char_a' as StableId,
      target_actor_id: 'char_b' as StableId,
      payload: {
        declared_status: 'custom',
        custom_status: 'Trusted allies',
      },
    } as Operation;

    const { group } = applyGroupOperation(before, {}, operation, transaction);

    expect(group.relationships[A_B]!.declared_status).toBe('custom');
    expect(group.relationships[A_B]!.custom_status).toBe('Trusted allies');
    expect(group.relationships[A_USER]).toEqual(before.relationships[A_USER]);
    expect(group.actors['char_a' as StableId]!.relationship).toEqual(
      before.actors['char_a' as StableId]!.relationship,
    );
  });

  it('lazily creates a missing pair from a neutral default on first delta', () => {
    let before = makeGroup();
    // drop A→B so it is absent
    const { [A_B]: _dropped, ...rest } = before.relationships;
    before = { ...before, relationships: rest };
    expect(before.relationships[A_B]).toBeUndefined();
    const { group } = applyGroupOperation(
      before,
      {},
      relationshipDelta('char_a', 'char_b', 4),
      transaction,
    );
    expect(group.relationships[A_B]).toBeDefined();
    expect(group.relationships[A_USER]).toEqual(before.relationships[A_USER]);
    expect(group.relationships[B_USER]).toEqual(before.relationships[B_USER]);
  });

  it('routes a per-actor op to the addressed actor only, leaving pairs and other actors intact', () => {
    const before = makeGroup();
    const setEmotion = {
      operation_id: 'op_emotion',
      op: 'set_emotion',
      source_event_id: 'event_x',
      reason: 'test',
      evidence_message_ids: ['msg_now'],
      confidence: 0.9,
      actor_id: 'char_b' as StableId,
      payload: {
        primary: 'resolve',
        secondary: null,
        intensity: 'high',
        cause: 'test',
        expires_after_turns: 3,
      },
    } as Operation;
    const { group } = applyGroupOperation(before, {}, setEmotion, transaction);
    expect(group.actors['char_b' as StableId]!.emotion.primary).toBe('resolve');
    expect(group.actors['char_a' as StableId]).toEqual(
      before.actors['char_a' as StableId],
    );
    expect(group.relationships).toEqual(before.relationships);
  });

  it('replays deterministically regardless of relationship/actor key insertion order', () => {
    const txn = (id: string, operations: Operation[]): ValidatedTransaction =>
      ({
        transaction_id: id,
        source_message_id: `msg_${id}`,
        events: [...new Set(operations.map((operation) => operation.source_event_id))]
          .map((eventId) => ({
            event_id: eventId,
            event_type: 'relationship_change',
            summary: 'A replayed group event.',
            witnesses: ['char_a', 'char_b', 'user'],
            confidence: 0.9,
          })),
        operations,
      }) as unknown as ValidatedTransaction;
    const transactions: ValidatedTransaction[] = [
      txn('t1', [
        relationshipDelta('char_a', 'user', 5),
        {
          operation_id: 'op_em',
          op: 'set_emotion',
          source_event_id: 'e',
          reason: 'r',
          evidence_message_ids: ['msg_t1'],
          confidence: 0.9,
          actor_id: 'char_b' as StableId,
          payload: {
            primary: 'resolve',
            secondary: null,
            intensity: 'high',
            cause: 'c',
            expires_after_turns: 2,
          },
        } as Operation,
        relationshipDelta('char_a', 'char_b', 3),
      ]),
      txn('t2', [
        relationshipDelta('char_b', 'user', -2),
        relationshipDelta('char_a', 'char_b', 2),
      ]),
    ];

    const normal = makeGroup();
    // canonically-equal group with reversed insertion order for actors + relationships
    const reversed = {
      ...normal,
      actors: Object.fromEntries(
        Object.entries(normal.actors).reverse(),
      ) as typeof normal.actors,
      relationships: Object.fromEntries(
        Object.entries(normal.relationships).reverse(),
      ) as typeof normal.relationships,
      present_actor_ids: [...normal.present_actor_ids].reverse(),
    };
    // sanity: the two inputs are canonically identical
    expect(canonicalizeGroupState(normal)).toEqual(
      canonicalizeGroupState(reversed),
    );

    const fromNormal = replayGroupTransactions(normal, {}, transactions);
    const fromReversed = replayGroupTransactions(reversed, {}, transactions);
    expect(fromNormal.group).toEqual(fromReversed.group);
    // monotonic revision advanced once per transaction
    expect(fromNormal.group.revision).toBe(normal.revision + transactions.length);
    // replay is idempotent for the same inputs
    const again = replayGroupTransactions(normal, {}, transactions);
    expect(again.group).toEqual(fromNormal.group);
  });

  it('routes a shared op to scene without touching actors or relationships', () => {
    const before = makeGroup();
    const setLocation = {
      operation_id: 'op_loc',
      op: 'set_location',
      source_event_id: 'event_x',
      reason: 'test',
      evidence_message_ids: ['msg_now'],
      confidence: 0.9,
      payload: { location_id: 'north_gate' as StableId },
    } as Operation;
    const { group } = applyGroupOperation(before, {}, setLocation, transaction);
    expect(group.scene.location_id).toBe('north_gate');
    expect(group.actors).toEqual(before.actors);
    expect(group.relationships).toEqual(before.relationships);
  });
});
