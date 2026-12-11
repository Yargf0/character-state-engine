/**
 * 1.5.2 S4 — live group reducer.
 *
 * Routes a single validated operation into the multi-actor {@link GroupRuntimeState}
 * by projecting the addressed actor to a solo {@link RuntimeState} slice, reusing
 * the existing single-actor domain logic ({@link applyOperationToDraft}) and
 * writing back only the affected fields. No domain rule is duplicated here.
 *
 * Routing (see {@link operationDomainKind}):
 * - `actor`        → the addressed actor's per-actor domains (emotion/behavior/
 *                    goals/inventory/statuses/working_state/arc) and memories;
 * - `relationship` → the directed pair `relationships[pairKey(actor, target)]`
 *                    (lazily created neutral), independent of every other pair;
 * - `shared`       → scene/world/quests on the group.
 */
import type {
  ActorState,
  CommitRecord,
  DomainRulesConfig,
  GroupRuntimeState,
  MemoryEntry,
  Operation,
  RelationshipState,
  RuntimeState,
  StableId,
  ValidatedTransaction,
} from '@character-state-engine/contracts';
import {
  ACTOR_USER,
  operationDomainKind,
  pairKey,
  resolveRelationshipTarget,
} from '@character-state-engine/contracts';
import { defaultDomainRules } from './domain.js';
import {
  canonicalizeGroupState,
  createNeutralPairRelationship,
  projectGroupToSolo,
} from './group-state.js';
import { applyOperationToDraft } from './reducer.js';
import { deepClone } from './utils.js';

export interface ReducedGroupState {
  group: GroupRuntimeState;
  memories: Record<StableId, MemoryEntry>;
}

/** Deterministic actor to anchor a shared-domain slice (result is actor-independent). */
function anchorActorId(group: GroupRuntimeState): StableId {
  const ids = Object.keys(group.actors).sort();
  if (ids.length === 0) {
    throw new Error('GROUP_HAS_NO_ACTORS');
  }
  return ids[0] as StableId;
}

function actorFromSlice(slice: RuntimeState): ActorState {
  return {
    character_id: slice.character_id,
    relationship: slice.relationship,
    emotion: slice.emotion,
    behavior: slice.behavior,
    goals: slice.goals,
    working_state: slice.working_state,
    arc: slice.arc,
    inventory: slice.inventory,
    statuses: slice.statuses,
  };
}

/**
 * Apply one operation to a group state, returning a new group + memories. The
 * operation's `actor_id`/`target_actor_id` are expected to have been resolved by
 * the trusted binder (1.5.2 S3); this reducer trusts and routes them.
 */
export function applyGroupOperation(
  currentGroup: GroupRuntimeState,
  currentMemories: Record<StableId, MemoryEntry>,
  operation: Operation,
  transaction: ValidatedTransaction,
  records: CommitRecord[] = [],
  domainRules: DomainRulesConfig = defaultDomainRules,
): ReducedGroupState {
  const group = deepClone(currentGroup);
  const memories = deepClone(currentMemories);
  const kind = operationDomainKind(operation.op);

  if (kind === 'shared') {
    const slice = projectGroupToSolo(group, anchorActorId(group));
    applyOperationToDraft(slice, memories, operation, transaction, records, domainRules);
    group.scene = slice.scene;
    group.world = slice.world;
    group.quests = slice.quests;
    return { group, memories };
  }

  const actorId = operation.actor_id;
  if (!actorId) {
    throw new Error('GROUP_OPERATION_MISSING_ACTOR');
  }

  if (kind === 'relationship') {
    const targetId = resolveRelationshipTarget({
      ...(operation.target_actor_id
        ? { target_actor_id: operation.target_actor_id }
        : {}),
    });
    const key = pairKey(actorId, targetId);
    const existingPair = group.relationships[key];
    const slice = projectGroupToSolo(group, actorId);
    const pair: RelationshipState = existingPair
      ? deepClone(existingPair)
      : createNeutralPairRelationship(group.revision);
    slice.relationship = pair;
    applyOperationToDraft(slice, memories, operation, transaction, records, domainRules);
    group.relationships[key] = slice.relationship;
    // Keep the actor's legacy aggregate in sync for the actor→user edge (solo parity).
    if (targetId === ACTOR_USER) {
      const actor = group.actors[actorId];
      if (actor) {
        group.actors[actorId] = { ...actor, relationship: slice.relationship };
      }
    }
    return { group, memories };
  }

  // Per-actor domain (including memory ops, which write into `memories`).
  const slice = projectGroupToSolo(group, actorId);
  applyOperationToDraft(slice, memories, operation, transaction, records, domainRules);
  group.actors[actorId] = actorFromSlice(slice);
  return { group, memories };
}

/**
 * 1.5.2 S5 — deterministic group replay. Folds every operation of every
 * transaction, in transaction order, through {@link applyGroupOperation}, bumping
 * a monotonic group revision per transaction. The result is canonicalized
 * (key-sorted) so the reconstructed state is independent of relationship/actor
 * key insertion order — the group analogue of solo replay determinism.
 */
export function replayGroupTransactions(
  initialGroup: GroupRuntimeState,
  initialMemories: Record<StableId, MemoryEntry>,
  transactions: readonly ValidatedTransaction[],
  domainRules: DomainRulesConfig = defaultDomainRules,
): ReducedGroupState {
  let group = initialGroup;
  let memories = initialMemories;
  for (const transaction of transactions) {
    for (const operation of transaction.operations) {
      const reduced = applyGroupOperation(
        group,
        memories,
        operation,
        transaction,
        [],
        domainRules,
      );
      group = reduced.group;
      memories = reduced.memories;
    }
    group = { ...group, revision: group.revision + 1 };
  }
  return { group: canonicalizeGroupState(group), memories };
}
