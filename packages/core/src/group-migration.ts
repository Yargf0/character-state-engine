/**
 * 1.5.3 S4/S5 — solo↔group migration (pure, deterministic given injected ids).
 *
 * solo→group: builds a one-actor {@link GroupAggregate} from a solo instance's
 * canonical head (via {@link groupStateFromSolo}), starting a fresh group at
 * revision 0 with a `group_migration` audit record referencing the source
 * instance/revision. The solo instance is never mutated (memories are cloned,
 * carried read-only for the actor's `character_id` scope).
 *
 * group→solo: projects one actor of a group into a NEW solo instance (via
 * {@link projectGroupToSolo}) with migration provenance; the group is untouched
 * and foreign actors/pairs never leak into the new instance.
 */
import type {
  AuditRecord,
  EngineAggregate,
  GroupAggregate,
  GroupCheckpoint,
  GroupRuntimeState,
  MemoryEntry,
  RuntimeState,
  StableId,
} from '@character-state-engine/contracts';
import { SCHEMA_VERSION } from '@character-state-engine/contracts';
import { groupStateFromSolo, projectGroupToSolo } from './group-state.js';
import { deepClone, sha256 } from './utils.js';

export interface SoloToGroupParams {
  groupBindingId: StableId;
  groupId: StableId;
  boundChatId?: StableId;
  now: string;
  checkpointId: StableId;
  auditId: StableId;
  traceId: StableId;
}

export async function migrateSoloToGroup(
  solo: EngineAggregate,
  params: SoloToGroupParams,
): Promise<GroupAggregate> {
  const projected = groupStateFromSolo(solo.head.state);
  const groupState: GroupRuntimeState = {
    ...projected,
    schema_version: SCHEMA_VERSION,
    revision: 0,
    last_processed_message_id: null,
  };
  const memories: Record<StableId, MemoryEntry> = deepClone(
    solo.head.memories,
  );
  const checkpoint: GroupCheckpoint = {
    checkpoint_id: params.checkpointId,
    group_binding_id: params.groupBindingId,
    revision: 0,
    state: groupState,
    memories,
    state_hash: await sha256({ state: groupState, memories }),
    created_at: params.now,
  };
  const audit: AuditRecord = {
    audit_id: params.auditId,
    trace_id: params.traceId,
    record_type: 'group_migration',
    timestamp: params.now,
    source_message_ids: [],
    proposal_id: null,
    event_summary: `Continued solo instance ${solo.instance_id} (revision ${solo.head.revision}) as group ${params.groupId}.`,
    confidence: null,
    validation_issues: [],
    decision: 'migrated',
    resulting_revision: 0,
    details: {
      direction: 'solo_to_group',
      source_instance_id: solo.instance_id,
      source_revision: solo.head.revision,
    },
  };
  return {
    schema_version: SCHEMA_VERSION,
    group_binding_id: params.groupBindingId,
    group_id: params.groupId,
    ...(params.boundChatId ? { bound_chat_id: params.boundChatId } : {}),
    head: checkpoint,
    checkpoints: [checkpoint],
    records: [],
    processed_message_ids: [],
    audit: [audit],
    present_character_ids: [...groupState.present_actor_ids],
    source_solo_instance_id: solo.instance_id,
  };
}

export interface GroupToSoloParams {
  instanceId: StableId;
  actorId: StableId;
  characterCore: EngineAggregate['character_core'];
  now: string;
  checkpointId: StableId;
  auditId: StableId;
  traceId: StableId;
  boundChatId?: StableId;
}

export async function migrateGroupToSolo(
  group: GroupAggregate,
  params: GroupToSoloParams,
): Promise<EngineAggregate> {
  // Only the focal actor's per-actor state + focus→user edge crosses over.
  const soloState: RuntimeState = {
    ...projectGroupToSolo(group.head.state, params.actorId),
    schema_version: SCHEMA_VERSION,
    revision: 0,
    last_processed_message_id: null,
  };
  // Carry only memories scoped to (or authored by) the focal actor.
  const memories: Record<StableId, MemoryEntry> = {};
  for (const [id, memory] of Object.entries(group.head.memories)) {
    const actorScope = memory.knowledge_scope[params.actorId];
    if (
      actorScope !== 'unknown' &&
      (memory.character_id === params.actorId || actorScope !== undefined)
    ) {
      memories[id as StableId] = deepClone(memory);
    }
  }
  const checkpoint = {
    checkpoint_id: params.checkpointId,
    instance_id: params.instanceId,
    revision: 0,
    state: soloState,
    memories,
    state_hash: await sha256({ state: soloState, memories }),
    created_at: params.now,
  };
  const audit: AuditRecord = {
    audit_id: params.auditId,
    trace_id: params.traceId,
    record_type: 'group_migration',
    timestamp: params.now,
    source_message_ids: [],
    proposal_id: null,
    event_summary: `Split actor ${params.actorId} from group ${group.group_id} into solo instance ${params.instanceId}.`,
    confidence: null,
    validation_issues: [],
    decision: 'migrated',
    resulting_revision: 0,
    details: {
      direction: 'group_to_solo',
      source_group_id: group.group_id,
      source_group_binding_id: group.group_binding_id,
      actor_id: params.actorId,
    },
  };
  return {
    instance_id: params.instanceId,
    ...(params.boundChatId ? { bound_chat_id: params.boundChatId } : {}),
    character_core: params.characterCore,
    head: checkpoint,
    checkpoints: [checkpoint],
    records: [],
    pending: [],
    processed_message_ids: [],
    divergent_since_message_id: null,
    audit: [audit],
  };
}
