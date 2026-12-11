import { describe, expect, it } from 'vitest';
import type {
  ActorState,
  GroupRelationships,
  RelationshipState,
  RuntimeState,
  StableId,
} from '@character-state-engine/contracts';
import { ACTOR_USER, pairKey } from '@character-state-engine/contracts';
import {
  canonicalizeGroupState,
  createNeutralPairRelationship,
  ensurePairRelationship,
  getRelationship,
  groupStateFromSolo,
  projectGroupToSolo,
  removeActor,
  setPresentActors,
  setRelationship,
  upsertActor,
} from './group-state.js';
import { createUnknownRelationship } from './relationship-model-v2.js';

type MarkedRelationship = RelationshipState & { marker: string };
const rel = (marker: string): MarkedRelationship => ({
  ...createUnknownRelationship(),
  marker,
});

function soloState(id: string): RuntimeState {
  return {
    schema_version: '2.0.0',
    character_id: id as StableId,
    revision: 3,
    last_processed_message_id: 'msg_1' as StableId,
    scene: {
      location_id: 'loc' as StableId,
      time: '12:00',
      danger: 'none',
      danger_cause: null,
      present_character_ids: [id as StableId],
    },
    relationship: rel('solo'),
    emotion: { primary: 'calm', secondary: null, intensity: 'low', cause: null, expires_after_turns: null },
    behavior: { openness: 'low', initiative: 'low', approach: 'observant', outward_style: '', hidden_impulse: null },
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
  relationship: rel('actor_b'),
  emotion: { primary: 'wary', secondary: null, intensity: 'moderate', cause: null, expires_after_turns: null },
  behavior: { openness: 'low', initiative: 'moderate', approach: 'guarded', outward_style: '', hidden_impulse: null },
  goals: { immediate: null, interpersonal: null, long_term: null },
  working_state: {},
  arc: {},
  inventory: [],
  statuses: [],
};

describe('group-state pure transforms (1.5.1)', () => {
  it('projects a solo state into a one-actor group with a character→user edge', () => {
    const group = groupStateFromSolo(soloState('char_a'));
    expect(group.present_actor_ids).toEqual(['char_a']);
    expect(Object.keys(group.actors)).toEqual(['char_a']);
    expect(group.scene.location_id).toBe('loc');
    expect(getRelationship(group, 'char_a' as StableId, ACTOR_USER)?.marker).toBe('solo');
  });

  it('always projects the sole canonical relationship into the graph', () => {
    const group = groupStateFromSolo(soloState('char_a'));
    expect(Object.keys(group.relationships)).toEqual([
      pairKey('char_a' as StableId, ACTOR_USER),
    ]);
  });

  it('adds and removes actors immutably', () => {
    const base = groupStateFromSolo(soloState('char_a'));
    const withB = upsertActor(base, actorB);
    expect(withB.present_actor_ids).toEqual(['char_a', 'char_b']);
    expect(base.present_actor_ids).toEqual(['char_a']); // original untouched
    const removed = removeActor(withB, 'char_b' as StableId);
    expect(Object.keys(removed.actors)).toEqual(['char_a']);
    expect(removed.present_actor_ids).toEqual(['char_a']);
  });

  it('sets directed pairwise relationships independently', () => {
    let group = groupStateFromSolo(soloState('char_a'));
    group = upsertActor(group, actorB);
    group = setRelationship(group, 'char_a' as StableId, 'char_b' as StableId, rel('a_to_b'));
    group = setRelationship(group, 'char_b' as StableId, 'char_a' as StableId, rel('b_to_a'));
    expect(getRelationship(group, 'char_a' as StableId, 'char_b' as StableId)?.marker).toBe('a_to_b');
    expect(getRelationship(group, 'char_b' as StableId, 'char_a' as StableId)?.marker).toBe('b_to_a');
  });

  it('round-trips solo → group → solo for the focal actor', () => {
    const solo = soloState('char_a');
    const back = projectGroupToSolo(groupStateFromSolo(solo), 'char_a' as StableId);
    expect(back).toEqual(solo);
  });

  it('throws when projecting an unknown actor', () => {
    const group = groupStateFromSolo(soloState('char_a'));
    expect(() => projectGroupToSolo(group, 'char_x' as StableId)).toThrow(
      'GROUP_ACTOR_NOT_FOUND',
    );
  });

  it('dedupes present actors', () => {
    const group = setPresentActors(groupStateFromSolo(soloState('char_a')), [
      'char_a' as StableId,
      'char_a' as StableId,
      'char_b' as StableId,
    ]);
    expect(group.present_actor_ids).toEqual(['char_a', 'char_b']);
  });

  it('lazily creates a directed pair only when absent (idempotent)', () => {
    const empty: GroupRelationships = {};
    const factory = () => rel('neutral');
    const withEdge = ensurePairRelationship(
      empty,
      'char_a' as StableId,
      'char_b' as StableId,
      factory,
    );
    expect(withEdge).not.toBe(empty); // new map on creation
    expect(empty).toEqual({}); // original untouched
    expect(
      withEdge[pairKey('char_a' as StableId, 'char_b' as StableId)],
    ).toEqual(rel('neutral'));

    // second call for the same edge is a no-op: same reference, factory not run
    let calls = 0;
    const countingFactory = () => {
      calls += 1;
      return rel('should_not_be_used');
    };
    const again = ensurePairRelationship(
      withEdge,
      'char_a' as StableId,
      'char_b' as StableId,
      countingFactory,
    );
    expect(again).toBe(withEdge);
    expect(calls).toBe(0);
  });

  it('never carries relationship values from another pair when creating a pair', () => {
    const relationships: GroupRelationships = {
      [pairKey('char_a' as StableId, 'char_b' as StableId)]:
        rel('a_to_b_strong'),
    };
    // creating b→a must use the neutral factory, not copy a→b
    const created = ensurePairRelationship(
      relationships,
      'char_b' as StableId,
      'char_a' as StableId,
      () => createNeutralPairRelationship(0),
    );
    const bToA = created[pairKey('char_b' as StableId, 'char_a' as StableId)];
    const aToB = created[pairKey('char_a' as StableId, 'char_b' as StableId)];
    expect(aToB).toEqual(rel('a_to_b_strong')); // untouched
    expect(bToA).not.toEqual(aToB);
    // neutral factory: unknown-initialized optional dimensions, strangers stage
    expect(bToA?.optional_dimensions.romantic_attraction.state).toBe('unknown');
    expect(bToA?.optional_dimensions.sexual_attraction.state).toBe('unknown');
    expect(bToA?.declared_status).toBe('strangers');
  });

  it('produces independent neutral relationships (no shared references)', () => {
    const first = createNeutralPairRelationship(0);
    const second = createNeutralPairRelationship(0);
    expect(first).not.toBe(second);
    expect(first.dimensions).not.toBe(second.dimensions);
    first.dimensions.trust.accumulated_delta = 99;
    expect(second.dimensions.trust.accumulated_delta).toBe(0);
  });

  it('canonicalizes key order deterministically', () => {
    let group = groupStateFromSolo(soloState('char_b'));
    group = upsertActor(group, { ...actorB, character_id: 'char_a' as StableId });
    group = setRelationship(group, 'char_b' as StableId, 'char_a' as StableId, rel('x'));
    group = setRelationship(group, 'char_a' as StableId, 'char_b' as StableId, rel('y'));
    const canonical = canonicalizeGroupState(group);
    expect(Object.keys(canonical.actors)).toEqual(['char_a', 'char_b']);
    expect(Object.keys(canonical.relationships)).toEqual([
      pairKey('char_a' as StableId, 'char_b' as StableId),
      pairKey('char_b' as StableId, 'char_a' as StableId),
      pairKey('char_b' as StableId, ACTOR_USER),
    ]);
    expect(canonical.present_actor_ids).toEqual(['char_a', 'char_b']);
  });
});
