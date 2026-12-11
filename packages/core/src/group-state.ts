/**
 * 1.5.1 — pure transforms over the multi-actor group state.
 *
 * These are deterministic, immutable helpers with no engine/storage coupling.
 * The live-engine wiring, IndexedDB migration and evaluator addressing build on
 * top of them in later steps of 1.5.
 */
import type {
  ActorState,
  GroupRelationships,
  GroupRuntimeState,
  RelationshipState,
  RuntimeState,
  StableId,
} from '@character-state-engine/contracts';
import {
  ACTOR_USER,
  pairKey,
} from '@character-state-engine/contracts';
import { createUnknownRelationship } from './relationship-model-v2.js';

/** Forward projection: a single-actor RuntimeState becomes a one-actor group. */
export function groupStateFromSolo(state: RuntimeState): GroupRuntimeState {
  const actor: ActorState = {
    character_id: state.character_id,
    relationship: state.relationship,
    emotion: state.emotion,
    behavior: state.behavior,
    goals: state.goals,
    working_state: state.working_state,
    arc: state.arc,
    inventory: state.inventory,
    statuses: state.statuses,
  };
  const relationships: GroupRelationships = {
    [pairKey(state.character_id, ACTOR_USER)]: state.relationship,
  };
  return {
    schema_version: state.schema_version,
    revision: state.revision,
    last_processed_message_id: state.last_processed_message_id,
    scene: state.scene,
    world: state.world,
    quests: state.quests,
    actors: { [state.character_id]: actor },
    relationships,
    present_actor_ids: [state.character_id],
  };
}

/**
 * Reverse projection: reconstruct a single-actor RuntimeState for one actor of
 * the group (shared scene/world/quests + that actor's per-actor state + the
 * actor→user relationship edge). Inverse of {@link groupStateFromSolo} for the
 * focal actor.
 */
export function projectGroupToSolo(
  group: GroupRuntimeState,
  actorId: StableId,
): RuntimeState {
  const actor = group.actors[actorId];
  if (!actor) {
    throw new Error('GROUP_ACTOR_NOT_FOUND');
  }
  const relationship = group.relationships[pairKey(actorId, ACTOR_USER)] ?? actor.relationship;
  return {
    schema_version: group.schema_version,
    character_id: actorId,
    revision: group.revision,
    last_processed_message_id: group.last_processed_message_id,
    scene: group.scene,
    relationship,
    emotion: actor.emotion,
    behavior: actor.behavior,
    goals: actor.goals,
    working_state: actor.working_state,
    arc: actor.arc,
    world: group.world,
    inventory: actor.inventory,
    statuses: actor.statuses,
    quests: group.quests,
  };
}

export function upsertActor(
  group: GroupRuntimeState,
  actor: ActorState,
): GroupRuntimeState {
  const present = group.present_actor_ids.includes(actor.character_id)
    ? group.present_actor_ids
    : [...group.present_actor_ids, actor.character_id];
  return {
    ...group,
    actors: { ...group.actors, [actor.character_id]: actor },
    present_actor_ids: present,
  };
}

export function removeActor(
  group: GroupRuntimeState,
  actorId: StableId,
): GroupRuntimeState {
  const { [actorId]: _removed, ...actors } = group.actors;
  return {
    ...group,
    actors,
    present_actor_ids: group.present_actor_ids.filter((id) => id !== actorId),
  };
}

export function setPresentActors(
  group: GroupRuntimeState,
  actorIds: readonly StableId[],
): GroupRuntimeState {
  return { ...group, present_actor_ids: [...new Set(actorIds)] };
}

export function getRelationship(
  group: GroupRuntimeState,
  from: StableId,
  to: StableId,
): RelationshipState | undefined {
  return group.relationships[pairKey(from, to)];
}

/**
 * Neutral, unknown-initialized relationship for a freshly-encountered directed
 * pair (1.5.2 §2 D2). Mirrors the solo `createInitialState` strangers baseline so
 * a new actor→actor edge starts identically to a character→user edge — never
 * seeded from any other pair's values. The persisted-state upgrader fills the
 * optional dimensions with `unknown` and records the seeding as uncertainty.
 */
export function createNeutralPairRelationship(
  _revision = 0,
): RelationshipState {
  return createUnknownRelationship();
}

/**
 * Lazy-create a directed pair (1.5.2 §2 D2): returns the map unchanged when the
 * `from→to` edge already exists (idempotent, referentially stable), otherwise
 * returns a new map with the edge produced by `defaultFactory`. The factory MUST
 * yield a fresh neutral relationship — values are never carried over from any
 * other pair. Operates on the {@link GroupRelationships} map (not the whole
 * group) so the reducer can compose it per-operation.
 */
export function ensurePairRelationship(
  relationships: GroupRelationships,
  from: StableId,
  to: StableId,
  defaultFactory: () => RelationshipState,
): GroupRelationships {
  const key = pairKey(from, to);
  if (relationships[key]) {
    return relationships;
  }
  return { ...relationships, [key]: defaultFactory() };
}

export function setRelationship(
  group: GroupRuntimeState,
  from: StableId,
  to: StableId,
  relationship: RelationshipState,
): GroupRuntimeState {
  return {
    ...group,
    relationships: {
      ...group.relationships,
      [pairKey(from, to)]: relationship,
    },
  };
}

/**
 * Deterministic canonical form: actors, relationships and present_actor_ids are
 * key-sorted so equal states serialize/hash identically regardless of insertion
 * order — required for replay stability.
 */
export function canonicalizeGroupState(
  group: GroupRuntimeState,
): GroupRuntimeState {
  const actors: Record<string, ActorState> = {};
  for (const id of Object.keys(group.actors).sort()) {
    actors[id] = group.actors[id as StableId]!;
  }
  const relationships: GroupRelationships = {};
  for (const key of Object.keys(group.relationships).sort()) {
    relationships[key as keyof GroupRelationships] =
      group.relationships[key as keyof GroupRelationships]!;
  }
  return {
    ...group,
    actors: actors as GroupRuntimeState['actors'],
    relationships,
    present_actor_ids: [...group.present_actor_ids].sort(),
  };
}
