/**
 * 1.5.1 — Multi-actor truth model foundation.
 *
 * Additive contracts for group chats: N present actors plus a DIRECTED pairwise
 * relationship graph. Kept decoupled from the single-actor RuntimeState so the
 * existing solo path is untouched; later steps (1.5.2/1.5.3) build projection
 * and migration on top of this.
 */
import type { StableId } from './index.js';
import type {
  AuditRecord,
  CommitRecord,
  MemoryEntry,
  RelationshipState,
  RuntimeState,
} from './index.js';

/** The player is an actor node in the graph but has no internal ActorState. */
export const ACTOR_USER = 'user' as StableId;

/** Per-actor internal state. Shared world facts (scene/world/quests) live on the
 * group, and relationships move to the directed graph. */
export type ActorState = Pick<
  RuntimeState,
  | 'character_id'
  | 'relationship'
  | 'emotion'
  | 'behavior'
  | 'goals'
  | 'working_state'
  | 'arc'
  | 'inventory'
  | 'statuses'
>;

/**
 * 1.5.3 — a persisted checkpoint of a group aggregate (group analogue of
 * {@link import('./index.js').Checkpoint}).
 */
export interface GroupCheckpoint {
  checkpoint_id: StableId;
  group_binding_id: StableId;
  revision: number;
  state: GroupRuntimeState;
  memories: Record<StableId, MemoryEntry>;
  state_hash: string;
  created_at: string;
}

/**
 * 1.5.3 — the persisted record of one group chat: its binding identity, the
 * canonical head, checkpoints/records for replay, and provenance of a solo→group
 * migration. Additive to the solo {@link import('./index.js').EngineAggregate};
 * the solo record is untouched.
 */
export interface GroupAggregate {
  schema_version: RuntimeState['schema_version'];
  group_binding_id: StableId;
  group_id: StableId;
  bound_chat_id?: StableId;
  head: GroupCheckpoint;
  checkpoints: GroupCheckpoint[];
  records: CommitRecord[];
  processed_message_ids: StableId[];
  audit?: AuditRecord[];
  /** Canonical character ids present in this group binding. */
  present_character_ids: StableId[];
  /** Provenance: the solo instance this group was migrated from, if any. */
  source_solo_instance_id?: StableId | null;
}

/**
 * 1.5.3 — persistence port for group aggregates. Kept separate from the solo
 * {@link import('./index.js').StorageAdapter}; existing solo records are never
 * rewritten by the group path.
 */
export interface GroupStorageAdapter {
  saveGroup(aggregate: GroupAggregate): Promise<void>;
  loadGroup(groupBindingId: StableId): Promise<GroupAggregate | null>;
  listGroups(): Promise<StableId[]>;
  removeGroup(groupBindingId: StableId): Promise<void>;
  findGroupByChat(boundChatId: StableId): Promise<GroupAggregate | null>;
}

/** One group chat's canonical state: shared scene/world, N actors, directed graph. */
export interface GroupRuntimeState {
  schema_version: RuntimeState['schema_version'];
  revision: number;
  last_processed_message_id: StableId | null;
  scene: RuntimeState['scene'];
  world: RuntimeState['world'];
  quests: RuntimeState['quests'];
  actors: Record<StableId, ActorState>;
  relationships: GroupRelationships;
  present_actor_ids: StableId[];
}

/**
 * Directed relationship key `from|to` — how actor `from` relates to actor `to`.
 * Directed on purpose: A→B need not equal B→A.
 */
export type RelationshipPairKey = string & { readonly __brand: 'RelationshipPairKey' };

/** All directed relationships in one group chat, keyed by {@link pairKey}. */
export type GroupRelationships = Record<RelationshipPairKey, RelationshipState>;

const PAIR_SEPARATOR = '|';

export function pairKey(from: StableId, to: StableId): RelationshipPairKey {
  return `${from}${PAIR_SEPARATOR}${to}` as RelationshipPairKey;
}

export function parsePairKey(
  key: RelationshipPairKey,
): { from: StableId; to: StableId } {
  const index = key.indexOf(PAIR_SEPARATOR);
  if (index < 0) {
    throw new Error('RELATIONSHIP_PAIR_KEY_INVALID');
  }
  return {
    from: key.slice(0, index) as StableId,
    to: key.slice(index + 1) as StableId,
  };
}

/** Deterministic ordering of pair keys for stable serialization/replay. */
export function canonicalPairKeys(
  relationships: GroupRelationships,
): RelationshipPairKey[] {
  return (Object.keys(relationships) as RelationshipPairKey[]).sort();
}

export function getPairRelationship(
  relationships: GroupRelationships,
  from: StableId,
  to: StableId,
): RelationshipState | undefined {
  return relationships[pairKey(from, to)];
}

/**
 * Solo → group projection of the relationship: the existing single-character
 * The canonical relationship becomes the `character → user` edge. Non-destructive; the
 * caller keeps the original solo aggregate.
 */
export function projectSoloRelationshipToGroup(
  characterId: StableId,
  relationship: RelationshipState,
): GroupRelationships {
  return { [pairKey(characterId, ACTOR_USER)]: relationship };
}

/**
 * 1.5.1 §3 — optional per-operation actor addressing overlay. Kept separate from
 * the strict single-actor proposal schema; the group evaluator path resolves
 * these against sensible defaults (focal character / user).
 */
export interface GroupOperationAddressing {
  actor_id?: StableId;
  target_actor_id?: StableId;
}

/** Which actor an operation applies to (default: the turn's focal character). */
export function resolveOperationActor(
  addressing: GroupOperationAddressing | undefined,
  focalCharacterId: StableId,
): StableId {
  return addressing?.actor_id ?? focalCharacterId;
}

/** The other side of a relationship operation (default: the player). */
export function resolveRelationshipTarget(
  addressing: GroupOperationAddressing | undefined,
): StableId {
  return addressing?.target_actor_id ?? ACTOR_USER;
}

/**
 * Routing domain of an operation in a group:
 * - `relationship` — a directed edge `actor_id → target_actor_id`;
 * - `actor` — a per-actor domain (emotion/behavior/goals/inventory/status/memory);
 * - `shared` — shared scene/world/quests (no addressing).
 * Used by the group binder (addressing defaults/validation) and the group
 * reducer (routing) so both agree on which ops carry which addressing.
 */
export type OperationDomainKind = 'relationship' | 'actor' | 'shared';

const RELATIONSHIP_OPS: ReadonlySet<string> = new Set([
  'add_relationship_delta',
  'set_relationship_flag',
  'set_relationship_status',
]);
const SHARED_OPS: ReadonlySet<string> = new Set([
  'set_location',
  'set_time',
  'advance_time',
  'set_scene_danger',
  'set_world_flag',
  'start_quest',
  'advance_quest',
  'complete_quest',
  'fail_quest',
]);

export function operationDomainKind(op: string): OperationDomainKind {
  if (RELATIONSHIP_OPS.has(op)) {
    return 'relationship';
  }
  if (SHARED_OPS.has(op)) {
    return 'shared';
  }
  return 'actor';
}
