import type {
  ChatBackfillConflict,
  CommitRecord,
  EngineAggregate,
  MemoryEntry,
  Operation,
  ProtectedDecision,
  ProtectedRelationshipPatch,
  RelationshipDimensionKey,
  RelationshipProtectedPatch,
  RelationshipState,
  StableId,
} from '@character-state-engine/contracts';
import { OPERATION_NAMES } from '@character-state-engine/contracts';
import { relationshipIssues } from './relationship-model-v2.js';
import { deepClone, sha256, stableId, stableStringify } from './utils.js';

export const PROTECTED_DECISION_LIMIT = 2_000;
export const PROTECTED_DECISION_BYTES_LIMIT = 4_000_000;

export interface ProtectedManifest {
  decisions: ProtectedDecision[];
  conflicts: ChatBackfillConflict[];
  hash: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0);
}

function validBase(value: unknown, characterId: StableId): value is ProtectedDecision {
  if (!isRecord(value)) return false;
  const decision = value as unknown as ProtectedDecision;
  return (
    typeof decision.decision_id === 'string' &&
    decision.decision_id.length > 0 &&
    ['user_confirmed', 'manual_author', 'trusted_package', 'migration'].includes(
      decision.authority,
    ) &&
    decision.character_id === characterId &&
    Number.isInteger(decision.created_revision) &&
    decision.created_revision >= 0 &&
    typeof decision.created_at === 'string' &&
    ['review_approval', 'manual_memory', 'memory_maintenance', 'relationship_editor',
      'opening_card', 'trusted_package', 'migration', 'legacy_inference']
      .includes(decision.source) &&
    stringArray(decision.source_message_ids) &&
    isRecord(decision.source_content_hashes) &&
    Object.entries(decision.source_content_hashes).every(
      ([id, hash]) => Boolean(id) && /^[a-f0-9]{64}$/i.test(hash),
    ) &&
    ['active', 'revoked', 'conflict'].includes(decision.status) &&
    (decision.anchor_assistant_message_id === null ||
      typeof decision.anchor_assistant_message_id === 'string') &&
    (decision.chronological_index === null ||
      (Number.isInteger(decision.chronological_index) && decision.chronological_index >= 0))
  );
}

const RELATIONSHIP_DIMENSIONS = new Set<RelationshipDimensionKey>([
  'warmth', 'trust', 'respect', 'attachment', 'emotional_intimacy',
  'physical_intimacy', 'safety', 'resentment', 'romantic_attraction',
  'sexual_attraction', 'dependency', 'possessiveness', 'power_balance',
]);
const RELATIONSHIP_PATCH_FIELDS = new Set([
  'declared_status', 'history_depth', 'dimension', 'explicit_flags',
  'dimension_locks', 'pinned_facts', 'personality', 'active_conflicts', 'boundaries',
]);

function validRelationshipPatch(value: unknown): boolean {
  if (!isRecord(value) || typeof value.field !== 'string' || !('value' in value)) return false;
  if (!RELATIONSHIP_PATCH_FIELDS.has(value.field)) return false;
  if (
    value.field === 'dimension' &&
    !(typeof value.key === 'string' &&
      RELATIONSHIP_DIMENSIONS.has(value.key as RelationshipDimensionKey) &&
      isRecord(value.value) &&
      stringArray(value.value.evidence_event_ids))
  ) return false;
  if (['declared_status', 'history_depth', 'explicit_flags', 'dimension_locks', 'personality']
    .includes(value.field) && !isRecord(value.value)) return false;
  if (['pinned_facts', 'active_conflicts', 'boundaries'].includes(value.field) &&
    !Array.isArray(value.value)) return false;
  return true;
}

function validMemoryPatchFields(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const allowed = new Set([
    'status', 'retention', 'alias_terms', 'superseded_by',
    'supersedes', 'consequence', 'recall_cues',
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return false;
  if ('status' in value && ![
    'proposed', 'accepted', 'disputed', 'rejected', 'superseded',
    'active', 'consolidated', 'archived', 'invalidated',
  ].includes(String(value.status))) return false;
  if ('retention' in value && value.retention !== undefined && ![
    'normal', 'pinned', 'protected', 'never_compact',
  ].includes(String(value.retention))) return false;
  if ('alias_terms' in value && !stringArray(value.alias_terms)) return false;
  if ('supersedes' in value && !stringArray(value.supersedes)) return false;
  if ('recall_cues' in value && !stringArray(value.recall_cues)) return false;
  if ('superseded_by' in value && value.superseded_by !== null &&
    typeof value.superseded_by !== 'string') return false;
  if ('consequence' in value && value.consequence !== null &&
    typeof value.consequence !== 'string') return false;
  return true;
}

function validMemorySnapshot(value: unknown, characterId: StableId): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.memory_id === 'string' && value.memory_id.length > 0 &&
    value.character_id === characterId &&
    ['episodic', 'semantic', 'canonical'].includes(String(value.memory_type)) &&
    ['proposed', 'accepted', 'disputed', 'rejected', 'superseded',
      'active', 'consolidated', 'archived', 'invalidated'].includes(String(value.status)) &&
    stringArray(value.participants) &&
    typeof value.event === 'string' && value.event.length > 0 &&
    isRecord(value.knowledge_scope) &&
    Object.values(value.knowledge_scope).every((scope) =>
      ['full', 'partial', 'rumor', 'unknown'].includes(String(scope))) &&
    ['low', 'medium', 'high', 'critical'].includes(String(value.importance)) &&
    typeof value.salience === 'number' && Number.isFinite(value.salience) &&
    stringArray(value.recall_cues) &&
    stringArray(value.source_event_ids) &&
    isRecord(value.occurred_at) && typeof value.occurred_at.message_id === 'string' &&
    Number.isInteger(value.created_revision) && Number.isInteger(value.recall_count) &&
    stringArray(value.supersedes)
  );
}

function protectedRelationshipPatch(
  relationship: RelationshipState,
  operation: Operation,
): RelationshipProtectedPatch | null {
  if (operation.op === 'add_relationship_delta') {
    return {
      field: 'dimension',
      key: operation.payload.scale,
      value: deepClone({
        ...relationship.dimensions,
        ...relationship.optional_dimensions,
      }[operation.payload.scale]),
    };
  }
  if (operation.op === 'set_relationship_flag') {
    return { field: 'explicit_flags', value: deepClone(relationship.explicit_flags) };
  }
  if (operation.op === 'set_relationship_status') {
    return {
      field: 'declared_status',
      value: {
        declared_status: relationship.declared_status,
        custom_status: relationship.custom_status,
        status_confidence: relationship.status_confidence,
        status_source: relationship.status_source,
        status_evidence_event_ids: [...relationship.status_evidence_event_ids],
      },
    };
  }
  return null;
}

export function protectedDecisionIssues(
  decisions: readonly ProtectedDecision[] | undefined,
  characterId: StableId,
): string[] {
  if (!decisions) return [];
  if (!Array.isArray(decisions)) return ['PROTECTED_DECISIONS_NOT_ARRAY'];
  const issues: string[] = [];
  if (decisions.length > PROTECTED_DECISION_LIMIT) issues.push('PROTECTED_DECISION_LIMIT');
  if (stableStringify(decisions).length > PROTECTED_DECISION_BYTES_LIMIT) {
    issues.push('PROTECTED_DECISION_SIZE_LIMIT');
  }
  const ids = new Set<string>();
  for (const decision of decisions) {
    if (!validBase(decision, characterId)) {
      issues.push(`PROTECTED_DECISION_BASE_INVALID:${decision.decision_id ?? 'unknown'}`);
      continue;
    }
    if (ids.has(decision.decision_id)) {
      issues.push(`PROTECTED_DECISION_DUPLICATE:${decision.decision_id}`);
    }
    ids.add(decision.decision_id);
    switch (decision.kind) {
      case 'replay_operation':
        if (
          !isRecord(decision.payload) ||
          !isRecord(decision.payload.event) ||
          !isRecord(decision.payload.operation) ||
          typeof decision.payload.event.event_id !== 'string' ||
          typeof decision.payload.operation.operation_id !== 'string' ||
          typeof decision.payload.operation.op !== 'string' ||
          !OPERATION_NAMES.includes(decision.payload.operation.op as (typeof OPERATION_NAMES)[number]) ||
          !stringArray(decision.payload.operation.evidence_message_ids) ||
          decision.payload.operation.source_event_id !== decision.payload.event.event_id
        ) issues.push(`PROTECTED_REPLAY_INVALID:${decision.decision_id}`);
        break;
      case 'memory_snapshot':
        if (!isRecord(decision.payload) ||
          !validMemorySnapshot(decision.payload.memory, characterId)) {
          issues.push(`PROTECTED_MEMORY_INVALID:${decision.decision_id}`);
        }
        break;
      case 'memory_patch':
        if (
          !isRecord(decision.payload) ||
          typeof decision.payload.memory_id !== 'string' ||
          (!decision.payload.deleted && !validMemoryPatchFields(decision.payload.fields)) ||
          (decision.payload.deleted !== undefined && typeof decision.payload.deleted !== 'boolean')
        ) {
          issues.push(`PROTECTED_MEMORY_PATCH_INVALID:${decision.decision_id}`);
        }
        break;
      case 'relationship_patch': {
        if (
          !isRecord(decision.payload) ||
          !Array.isArray(decision.payload.patches) ||
          decision.payload.patches.length > 32 ||
          decision.payload.patches.some((patch) => !validRelationshipPatch(patch))
        ) {
          issues.push(`PROTECTED_RELATIONSHIP_PATCH_INVALID:${decision.decision_id}`);
        }
        break;
      }
      case 'trusted_baseline':
        if (!isRecord(decision.payload) || typeof decision.payload.checkpoint_id !== 'string') {
          issues.push(`PROTECTED_BASELINE_INVALID:${decision.decision_id}`);
        }
        break;
      case 'legacy_resolution':
        if (
          !isRecord(decision.payload) ||
          typeof decision.payload.record_id !== 'string' ||
          !['preserve', 'recalculate'].includes(String(decision.payload.resolution))
        ) {
          issues.push(`PROTECTED_LEGACY_RESOLUTION_INVALID:${decision.decision_id}`);
        }
        break;
      default:
        issues.push('PROTECTED_DECISION_KIND_INVALID');
    }
  }
  return issues;
}

export function protectedDecisionsForRecord(
  aggregate: EngineAggregate,
  record: CommitRecord,
  sourceHashes: Readonly<Record<StableId, string>>,
  chronologicalIndexes: Readonly<Record<StableId, number>>,
): ProtectedDecision[] {
  if (record.decision_authority !== 'user_confirmed') return [];
  const eventById = new Map(
    (record.event_ids ?? [record.event_id]).map((eventId, index) => [
      eventId,
      {
        event_id: eventId,
        event_type: record.event_types?.[index] ?? record.event_type,
        summary: 'Previously confirmed change',
        witnesses: [aggregate.head.state.character_id],
        confidence: 1,
      },
    ]),
  );
  const anchor = record.source_message_ids.at(-1) ?? null;
  return record.operations.flatMap<ProtectedDecision>((operation) => {
    const event = eventById.get(operation.source_event_id);
    if (!event) return [];
    const decisionId = stableId('protected_review', `${record.record_id}:${operation.operation_id}`);
    const base = {
      decision_id: decisionId,
      authority: 'user_confirmed' as const,
      created_at: record.recorded_at,
      created_revision: record.revision_after,
      source: 'review_approval' as const,
      source_message_ids: [...record.source_message_ids],
      source_content_hashes: Object.fromEntries(
        record.source_message_ids
          .filter((id) => sourceHashes[id])
          .map((id) => [id, sourceHashes[id]!]),
      ),
      anchor_assistant_message_id: anchor,
      chronological_index: anchor === null ? null : chronologicalIndexes[anchor] ?? null,
      status: 'active' as const,
      character_id: aggregate.head.state.character_id,
      ...(operation.actor_id ? { actor_id: operation.actor_id } : {}),
      ...(operation.target_actor_id ? { target_actor_id: operation.target_actor_id } : {}),
    };
    const relationshipPatch = protectedRelationshipPatch(
      aggregate.head.state.relationship,
      operation,
    );
    if (relationshipPatch) {
      return [{
        ...base,
        kind: 'relationship_patch',
        payload: { patches: [relationshipPatch] },
      } satisfies ProtectedDecision];
    }
    return [{
      ...base,
      kind: 'replay_operation',
      payload: { event: deepClone(event), operation: deepClone(operation) },
    } satisfies ProtectedDecision];
  });
}

export async function buildProtectedManifest(
  aggregate: EngineAggregate,
  sourceHashes: Readonly<Record<StableId, string>> = {},
  chronologicalIndexes: Readonly<Record<StableId, number>> = {},
): Promise<ProtectedManifest> {
  const characterId = aggregate.head.state.character_id;
  const existing = deepClone(aggregate.protected_decisions ?? []).map((decision) => {
    if (decision.kind !== 'replay_operation') return decision;
    const patch = protectedRelationshipPatch(
      aggregate.head.state.relationship,
      decision.payload.operation,
    );
    return patch
      ? { ...decision, kind: 'relationship_patch' as const, payload: { patches: [patch] } }
      : decision;
  });
  for (const decision of existing) {
    for (const messageId of decision.source_message_ids) {
      if (!decision.source_content_hashes[messageId] && sourceHashes[messageId]) {
        decision.source_content_hashes[messageId] = sourceHashes[messageId]!;
      }
    }
  }
  const issues = protectedDecisionIssues(existing, characterId);
  if (issues.length > 0) throw new Error(issues[0]);
  const decisions = new Map(existing.map((decision) => [decision.decision_id, decision]));
  for (const memory of Object.values(aggregate.head.memories)) {
    const authority = memory.provenance?.authority;
    if (!authority) continue;
    const decision: ProtectedDecision = {
      decision_id: stableId('protected_memory', `${memory.memory_id}:${authority}`),
      authority,
      created_at: aggregate.head.created_at,
      created_revision: memory.created_revision,
      source: memory.provenance?.source === 'character_card_opening_baseline'
        ? 'opening_card'
        : authority === 'trusted_package'
          ? 'trusted_package'
          : authority === 'migration'
            ? 'migration'
            : 'manual_memory',
      source_message_ids: [],
      source_content_hashes: {},
      anchor_assistant_message_id: null,
      chronological_index: null,
      status: 'active',
      character_id: characterId,
      kind: 'memory_snapshot',
      payload: { memory: deepClone(memory) },
    };
    decisions.set(decision.decision_id, decision);
  }
  for (const record of aggregate.records) {
    for (const decision of protectedDecisionsForRecord(
      aggregate,
      record,
      sourceHashes,
      chronologicalIndexes,
    )) decisions.set(decision.decision_id, decision);
  }
  const resolvedLegacy = new Map(
    [...decisions.values()]
      .filter((decision) => decision.kind === 'legacy_resolution')
      .map((decision) => [decision.payload.record_id, decision.payload.resolution]),
  );
  const conflicts: ChatBackfillConflict[] = existing
    .filter(
      (decision) =>
        decision.status === 'active' &&
        decision.source_message_ids.some(
          (id) =>
            !decision.source_content_hashes[id] ||
            !sourceHashes[id] ||
            decision.source_content_hashes[id] !== sourceHashes[id],
        ),
    )
    .map((decision) => ({
      conflict_id: stableId('backfill_protected_source_conflict', decision.decision_id),
      kind: 'protected_source',
      message: 'Не удалось проверить исходное сообщение защищённого решения.',
      blocking: true,
      decision_id: decision.decision_id,
    }));
  for (const conflict of conflicts) {
    if (!conflict.decision_id) continue;
    const decision = decisions.get(conflict.decision_id);
    if (decision) decision.status = 'conflict';
  }
  conflicts.push(...aggregate.records
    .filter(
      (record) =>
        record.status === 'committed' &&
        record.operations.length > 0 &&
        record.decision_authority === undefined &&
        !resolvedLegacy.has(record.record_id),
    )
    .map((record) => ({
      conflict_id: stableId('backfill_legacy_conflict', record.record_id),
      kind: 'legacy_authority',
      message: 'Не удалось определить, было ли изменение подтверждено.',
      blocking: true,
      record_id: record.record_id,
    } satisfies ChatBackfillConflict)));
  const ordered = [...decisions.values()].sort((a, b) =>
    a.created_revision - b.created_revision || a.decision_id.localeCompare(b.decision_id));
  return { decisions: ordered, conflicts, hash: await sha256(ordered) };
}

export function operationSemanticTarget(operation: Operation): string {
  switch (operation.op) {
    case 'add_relationship_delta': return `relationship.dimension:${operation.payload.scale}`;
    case 'set_relationship_flag': return `relationship.flag:${operation.payload.flag_id}`;
    case 'set_relationship_status': return 'relationship.status';
    case 'set_goal': return `goal:${operation.payload.horizon}`;
    case 'set_world_flag': return `world:${operation.payload.flag_id}`;
    case 'add_item': return `inventory:${operation.payload.item_id}`;
    case 'remove_item': return `inventory:${operation.payload.item_id}`;
    case 'add_status': return `status:${operation.payload.status_id}`;
    case 'remove_status': return `status:${operation.payload.status_id}`;
    case 'start_quest': return `quest:${operation.payload.quest_id}`;
    case 'advance_quest': return `quest:${operation.payload.quest_id}`;
    case 'complete_quest': return `quest:${operation.payload.quest_id}`;
    case 'fail_quest': return `quest:${operation.payload.quest_id}`;
    case 'update_memory': return `memory:${operation.payload.memory_id}`;
    case 'set_location': return 'scene.location';
    case 'set_time':
    case 'advance_time': return 'scene.time';
    case 'set_scene_danger': return 'scene.danger';
    case 'set_emotion': return 'emotion';
    case 'set_behavior': return 'behavior';
    case 'create_memory': return `memory.create:${operation.operation_id}`;
  }
}

export function activeReplayDecisionsForTurn(
  decisions: readonly ProtectedDecision[] | undefined,
  assistantMessageId: StableId,
  chronologicalIndex: number,
): Extract<ProtectedDecision, { kind: 'replay_operation' }>[] {
  return (decisions ?? []).filter(
    (decision): decision is Extract<ProtectedDecision, { kind: 'replay_operation' }> =>
      decision.kind === 'replay_operation' &&
      decision.status === 'active' &&
      (decision.anchor_assistant_message_id === assistantMessageId ||
        (decision.anchor_assistant_message_id === null && decision.chronological_index === chronologicalIndex)),
  );
}

export function applyMemoryProtectedDecision(
  memories: Record<StableId, MemoryEntry>,
  decision: ProtectedDecision,
): string | null {
  if (decision.status !== 'active') return null;
  if (decision.kind === 'memory_snapshot') {
    memories[decision.payload.memory.memory_id] = deepClone(decision.payload.memory);
    return null;
  }
  if (decision.kind !== 'memory_patch') return null;
  if (decision.payload.deleted) {
    delete memories[decision.payload.memory_id];
    return null;
  }
  const memory = memories[decision.payload.memory_id];
  if (!memory) return `PROTECTED_MEMORY_TARGET_MISSING:${decision.decision_id}`;
  Object.assign(memory, deepClone(decision.payload.fields ?? {}));
  return null;
}

export function relationshipPatches(
  before: RelationshipState,
  after: RelationshipState,
): RelationshipProtectedPatch[] {
  const patches: RelationshipProtectedPatch[] = [];
  const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
  if (!same(
    [before.declared_status, before.custom_status, before.status_confidence, before.status_source, before.status_evidence_event_ids],
    [after.declared_status, after.custom_status, after.status_confidence, after.status_source, after.status_evidence_event_ids],
  )) patches.push({
    field: 'declared_status',
    value: {
      declared_status: after.declared_status,
      custom_status: after.custom_status,
      status_confidence: after.status_confidence,
      status_source: after.status_source,
      status_evidence_event_ids: deepClone(after.status_evidence_event_ids),
    },
  });
  if (!same(before.history_depth, after.history_depth)) {
    patches.push({ field: 'history_depth', value: deepClone(after.history_depth) });
  }
  for (const key of [...Object.keys(after.dimensions), ...Object.keys(after.optional_dimensions)]) {
    const current = key in after.dimensions
      ? after.dimensions[key as keyof typeof after.dimensions]
      : after.optional_dimensions[key as keyof typeof after.optional_dimensions];
    const previous = key in before.dimensions
      ? before.dimensions[key as keyof typeof before.dimensions]
      : before.optional_dimensions[key as keyof typeof before.optional_dimensions];
    if (!same(previous, current)) patches.push({
      field: 'dimension', key: key as RelationshipDimensionKey, value: deepClone(current),
    });
  }
  for (const field of ['explicit_flags', 'dimension_locks', 'pinned_facts', 'personality', 'active_conflicts', 'boundaries'] as const) {
    if (!same(before[field], after[field])) {
      patches.push({ field, value: deepClone(after[field]) } as RelationshipProtectedPatch);
    }
  }
  return patches;
}

export function applyRelationshipPatches(
  relationship: RelationshipState | undefined,
  patches: readonly RelationshipProtectedPatch[],
): RelationshipState | null {
  if (!relationship) return patches.length === 0 ? null : null;
  const next = deepClone(relationship);
  for (const patch of patches) {
    switch (patch.field) {
      case 'declared_status': Object.assign(next, deepClone(patch.value)); break;
      case 'history_depth': next.history_depth = deepClone(patch.value); break;
      case 'dimension':
        if (patch.key in next.dimensions) {
          next.dimensions[patch.key as keyof typeof next.dimensions] = deepClone(patch.value);
        } else if (patch.key in next.optional_dimensions) {
          next.optional_dimensions[patch.key as keyof typeof next.optional_dimensions] = deepClone(patch.value);
        } else return null;
        break;
      case 'explicit_flags': next.explicit_flags = deepClone(patch.value); break;
      case 'dimension_locks': next.dimension_locks = deepClone(patch.value); break;
      case 'pinned_facts': next.pinned_facts = deepClone(patch.value); break;
      case 'personality': next.personality = deepClone(patch.value); break;
      case 'active_conflicts': next.active_conflicts = deepClone(patch.value); break;
      case 'boundaries': next.boundaries = deepClone(patch.value); break;
    }
  }
  return relationshipIssues(next).length === 0 ? next : null;
}
