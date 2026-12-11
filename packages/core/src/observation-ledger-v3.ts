import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type CanonicalTransitionV3,
  CHARACTER_ENGINE_V3_BUNDLE_VERSION,
  type CharacterEngineBundleV3,
  type CharacterProjectionV3,
  type EngineAggregate,
  type EngineAggregateV3,
  type EvidenceBatchV3,
  type ExtractionRecordV3,
  type JsonValue,
  type ObservationConflictV3,
  type ObservationRecordV3,
  type Operation,
  type ProjectionCheckpointV3,
  type StableId,
} from '@character-state-engine/contracts';
import { applyObservationTransitionsV3, reduceObservationDomainsV3 } from './observation-reducer-v3.js';
import { sha256, stableId } from './utils.js';

export function emptyCharacterProjectionV3(characterId: StableId): CharacterProjectionV3 {
  return {
    character_id: characterId,
    revision: 0,
    health: { episodes: [] },
    inventory: { records: [] },
    scene: { records: [] },
    quests: { records: [] },
    goals: { records: [] },
    relationship: { records: [] },
    emotion: { records: [] },
    behavior: { records: [] },
    memories: { records: [] },
  };
}

async function ledgerHash(aggregate: Pick<
  EngineAggregateV3,
  'evidence_batches' | 'extraction_records' | 'observations' | 'conflicts' | 'transitions' |
  'projected_extraction_ids' | 'causal_invalidations'
>): Promise<string> {
  return sha256({
    evidence_batches: aggregate.evidence_batches,
    extraction_records: aggregate.extraction_records,
    observations: aggregate.observations,
    conflicts: aggregate.conflicts,
    transitions: aggregate.transitions,
    projected_extraction_ids: aggregate.projected_extraction_ids,
    causal_invalidations: aggregate.causal_invalidations,
  });
}

async function checkpoint(
  instanceId: StableId,
  projection: CharacterProjectionV3,
  ledger_hash: string,
  createdAt: string,
): Promise<ProjectionCheckpointV3> {
  const stateHash = await sha256(projection);
  return {
    checkpoint_id: stableId('v3_checkpoint', `${instanceId}:${projection.revision}:${stateHash}:${ledger_hash}`),
    revision: projection.revision,
    projected_state: structuredClone(projection),
    state_hash: stateHash,
    ledger_hash,
    created_at: createdAt,
  };
}

async function refreshLedgerHead(aggregate: EngineAggregateV3): Promise<void> {
  const previousCheckpointId = aggregate.head.checkpoint_id;
  aggregate.head.ledger_hash = await ledgerHash(aggregate);
  aggregate.head.checkpoint_id = stableId(
    'v3_checkpoint',
    `${aggregate.instance_id}:${aggregate.head.revision}:${aggregate.head.state_hash}:${aggregate.head.ledger_hash}`,
  );
  const checkpointIndex = aggregate.checkpoints.findIndex(
    (candidate) => candidate.checkpoint_id === previousCheckpointId,
  );
  if (checkpointIndex >= 0) aggregate.checkpoints[checkpointIndex] = structuredClone(aggregate.head);
  else aggregate.checkpoints.push(structuredClone(aggregate.head));
}

function invalidAggregate(code: string): never {
  throw new Error(`V3_AGGREGATE_INVALID:${code}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateProjectionShape(value: unknown, characterId: StableId): CharacterProjectionV3 {
  if (!isRecord(value) || value.character_id !== characterId ||
      !Number.isInteger(value.revision) || Number(value.revision) < 0) {
    return invalidAggregate('PROJECTION_SHAPE');
  }
  const domains = {
    health: 'episodes',
    inventory: 'records',
    scene: 'records',
    quests: 'records',
    goals: 'records',
    relationship: 'records',
    emotion: 'records',
    behavior: 'records',
    memories: 'records',
  } as const;
  for (const [domain, collection] of Object.entries(domains)) {
    const slice = value[domain];
    if (!isRecord(slice) || !Array.isArray(slice[collection])) {
      return invalidAggregate('PROJECTION_SHAPE');
    }
  }
  return value as unknown as CharacterProjectionV3;
}

export async function validateEngineAggregateV3(value: unknown): Promise<EngineAggregateV3> {
  if (!isRecord(value) || value.schema_version !== OBSERVATION_V3_SCHEMA_VERSION ||
      typeof value.instance_id !== 'string' || !value.instance_id ||
      typeof value.character_id !== 'string' || !value.character_id ||
      !['shadow', 'review', 'canonical'].includes(String(value.mode))) {
    return invalidAggregate('ROOT_SHAPE');
  }
  const arrayFields = [
    'evidence_batches', 'extraction_records', 'observations', 'conflicts', 'transitions',
    'projected_extraction_ids', 'checkpoints', 'review_queue', 'causal_invalidations',
  ] as const;
  if (arrayFields.some((field) => !Array.isArray(value[field])) || !isRecord(value.head)) {
    return invalidAggregate('ROOT_SHAPE');
  }
  const aggregate = value as unknown as EngineAggregateV3;
  const unique = (values: readonly string[], code: string) => {
    if (values.some((id) => typeof id !== 'string' || !id) || new Set(values).size !== values.length) {
      invalidAggregate(code);
    }
  };
  unique(aggregate.evidence_batches.map((entry) => entry?.batch_id), 'BATCH_IDS');
  unique(aggregate.extraction_records.map((entry) => entry?.extraction_id), 'EXTRACTION_IDS');
  unique(aggregate.observations.map((entry) => entry?.observation_id), 'OBSERVATION_IDS');
  unique(aggregate.conflicts.map((entry) => entry?.conflict_id), 'CONFLICT_IDS');
  unique(aggregate.transitions.map((entry) => entry?.transition_id), 'TRANSITION_IDS');
  unique(aggregate.transitions.map((entry) => entry?.idempotency_key), 'TRANSITION_REPLAY_KEYS');
  unique(aggregate.projected_extraction_ids, 'PROJECTED_EXTRACTION_IDS');
  unique(aggregate.checkpoints.map((entry) => entry?.checkpoint_id), 'CHECKPOINT_IDS');

  const batches = new Map(aggregate.evidence_batches.map((entry) => [entry.batch_id, entry]));
  for (const batch of aggregate.evidence_batches) {
    if (!isRecord(batch) || batch.schema_version !== OBSERVATION_V3_SCHEMA_VERSION ||
        !Array.isArray(batch.source_events) || !Array.isArray(batch.spans) ||
        !Array.isArray(batch.mentions) || !Array.isArray(batch.values)) {
      return invalidAggregate('BATCH_SHAPE');
    }
    const evidenceHash = await sha256({
      sourceEvents: batch.source_events,
      spans: batch.spans,
      mentions: batch.mentions,
      values: batch.values,
    });
    if (evidenceHash !== batch.evidence_hash) return invalidAggregate('EVIDENCE_HASH');
  }
  const extractions = new Map(
    aggregate.extraction_records.map((entry) => [entry.extraction_id, entry]),
  );
  for (const extraction of aggregate.extraction_records) {
    if (!isRecord(extraction) || extraction.schema_version !== OBSERVATION_V3_SCHEMA_VERSION ||
        !batches.has(extraction.batch_id) || !['valid', 'invalid'].includes(extraction.status)) {
      return invalidAggregate('EXTRACTION_REFERENCE');
    }
  }
  const observations = new Map(
    aggregate.observations.map((entry) => [entry.observation_id, entry]),
  );
  for (const observation of aggregate.observations) {
    const batch = batches.get(observation?.evidence_ref?.batch_id);
    if (!isRecord(observation) || observation.schema_version !== OBSERVATION_V3_SCHEMA_VERSION ||
        !extractions.has(observation.extraction_id) || !batch ||
        !batch.spans.some((span) => span.span_id === observation.evidence_ref.span_id) ||
        !batch.source_events.some((event) => event.message_id === observation.evidence_ref.message_id) ||
        observation.supersedes_observation_ids.some((id) => !observations.has(id))) {
      return invalidAggregate('OBSERVATION_REFERENCE');
    }
  }
  if (aggregate.conflicts.some((conflict) =>
    !Array.isArray(conflict.observation_ids) ||
    conflict.observation_ids.some((id) => !observations.has(id)))) {
    return invalidAggregate('CONFLICT_REFERENCE');
  }
  if (aggregate.transitions.some((transition) =>
    transition.schema_version !== OBSERVATION_V3_SCHEMA_VERSION ||
    transition.observation_ids.some((id) => !observations.has(id)) ||
    transition.committed_revision === null ||
    transition.committed_revision < 0 ||
    transition.committed_revision > aggregate.head.revision)) {
    return invalidAggregate('TRANSITION_REFERENCE');
  }
  if (aggregate.projected_extraction_ids.some((id) =>
    !extractions.has(id) || extractions.get(id)?.status !== 'valid')) {
    return invalidAggregate('PROJECTED_EXTRACTION_REFERENCE');
  }
  if (aggregate.review_queue.some((entry) =>
    entry.observation_ids.some((id) => !observations.has(id))) ||
      aggregate.causal_invalidations.some((entry) =>
        entry.invalidated_observation_ids.some((id) => !observations.has(id)))) {
    return invalidAggregate('LEDGER_REFERENCE');
  }

  const projection = validateProjectionShape(aggregate.head.projected_state, aggregate.character_id);
  if (aggregate.head.revision !== projection.revision ||
      await sha256(projection) !== aggregate.head.state_hash ||
      await ledgerHash(aggregate) !== aggregate.head.ledger_hash) {
    return invalidAggregate('HEAD_HASH');
  }
  for (const value of aggregate.checkpoints) {
    const checkpointProjection = validateProjectionShape(value.projected_state, aggregate.character_id);
    const expectedId = stableId(
      'v3_checkpoint',
      `${aggregate.instance_id}:${value.revision}:${value.state_hash}:${value.ledger_hash}`,
    );
    if (value.revision !== checkpointProjection.revision ||
        await sha256(checkpointProjection) !== value.state_hash ||
        value.checkpoint_id !== expectedId) {
      return invalidAggregate('CHECKPOINT_HASH');
    }
  }
  const storedHead = aggregate.checkpoints.find(
    (entry) => entry.checkpoint_id === aggregate.head.checkpoint_id,
  );
  if (!storedHead || await sha256(storedHead) !== await sha256(aggregate.head) ||
      aggregate.head.revision !== Math.max(...aggregate.checkpoints.map((entry) => entry.revision))) {
    return invalidAggregate('HEAD_CHECKPOINT');
  }
  return structuredClone(aggregate);
}

export async function createEngineAggregateV3(
  instanceId: StableId,
  characterId: StableId,
  mode: EngineAggregateV3['mode'] = 'shadow',
  createdAt = new Date().toISOString(),
): Promise<EngineAggregateV3> {
  const projection = emptyCharacterProjectionV3(characterId);
  const emptyLedgerHash = await sha256({
    evidence_batches: [], extraction_records: [], observations: [], conflicts: [], transitions: [],
    projected_extraction_ids: [], causal_invalidations: [],
  });
  const head = await checkpoint(instanceId, projection, emptyLedgerHash, createdAt);
  return {
    schema_version: OBSERVATION_V3_SCHEMA_VERSION,
    instance_id: instanceId,
    character_id: characterId,
    mode,
    head,
    evidence_batches: [],
    extraction_records: [],
    observations: [],
    conflicts: [],
    transitions: [],
    projected_extraction_ids: [],
    checkpoints: [structuredClone(head)],
    review_queue: [],
    causal_invalidations: [],
  };
}

/** Creates a hash-consistent genesis from an explicit imported/test projection. */
export async function createEngineAggregateV3FromProjection(
  instanceId: StableId,
  projection: CharacterProjectionV3,
  mode: EngineAggregateV3['mode'] = 'shadow',
  createdAt = new Date().toISOString(),
): Promise<EngineAggregateV3> {
  const aggregate = await createEngineAggregateV3(
    instanceId, projection.character_id, mode, createdAt,
  );
  const initial = structuredClone(projection);
  const head = await checkpoint(instanceId, initial, aggregate.head.ledger_hash, createdAt);
  aggregate.head = head;
  aggregate.checkpoints = [structuredClone(head)];
  return aggregate;
}

export async function appendObservationEvaluationV3(
  aggregate: EngineAggregateV3,
  batch: EvidenceBatchV3,
  extraction: ExtractionRecordV3,
  observations: readonly ObservationRecordV3[],
  conflicts: readonly ObservationConflictV3[],
): Promise<EngineAggregateV3> {
  const next = structuredClone(aggregate);
  if (!next.evidence_batches.some((entry) => entry.batch_id === batch.batch_id)) {
    next.evidence_batches.push(structuredClone(batch));
  }
  if (!next.extraction_records.some((entry) => entry.extraction_id === extraction.extraction_id)) {
    next.extraction_records.push(structuredClone(extraction));
  }
  const observationsById = new Map(next.observations.map((entry) => [entry.observation_id, entry]));
  for (const observation of observations) observationsById.set(observation.observation_id, structuredClone(observation));
  next.observations = [...observationsById.values()];
  const conflictsById = new Map(next.conflicts.map((entry) => [entry.conflict_id, entry]));
  for (const conflict of conflicts) conflictsById.set(conflict.conflict_id, structuredClone(conflict));
  next.conflicts = [...conflictsById.values()];
  await refreshLedgerHead(next);
  return next;
}

export async function appendEvidenceBatchV3(
  aggregate: EngineAggregateV3,
  batch: EvidenceBatchV3,
): Promise<EngineAggregateV3> {
  if (aggregate.evidence_batches.some((entry) => entry.batch_id === batch.batch_id)) {
    return structuredClone(aggregate);
  }
  const next = structuredClone(aggregate);
  next.evidence_batches.push(structuredClone(batch));
  await refreshLedgerHead(next);
  return next;
}

export async function invalidateEvidenceV3(
  aggregate: EngineAggregateV3,
  messageIds: readonly StableId[],
  reason: EngineAggregateV3['causal_invalidations'][number]['reason'],
  createdAt = new Date().toISOString(),
): Promise<EngineAggregateV3> {
  if (aggregate.mode === 'canonical') {
    throw new Error('V3_CANONICAL_INVALIDATION_REQUIRES_RELEASED_REBUILD');
  }
  const targets = new Set(messageIds);
  const next = structuredClone(aggregate);
  const invalidated = next.observations.filter((observation) =>
    targets.has(observation.evidence_ref.message_id) && observation.status !== 'retracted');
  if (invalidated.length === 0) return next;
  for (const observation of invalidated) {
    observation.status = 'retracted';
    observation.issue_codes.push(`V3_CAUSAL_${reason.toUpperCase()}`);
  }
  const invalidatedIds = new Set(invalidated.map((observation) => observation.observation_id));
  for (const conflict of next.conflicts) {
    if (conflict.observation_ids.some((id) => invalidatedIds.has(id))) conflict.status = 'resolved';
  }
  const invalidationId = stableId(
    'v3_invalidation',
    `${reason}:${[...targets].sort().join(':')}:${[...invalidatedIds].sort().join(':')}`,
  );
  if (!next.causal_invalidations.some((entry) => entry.invalidation_id === invalidationId)) {
    next.causal_invalidations.push({
      invalidation_id: invalidationId,
      source_message_ids: [...targets].sort(),
      invalidated_observation_ids: [...invalidatedIds].sort(),
      reason,
    });
  }
  const invalidatedExtractionIds = new Set(
    invalidated.map((observation) => observation.extraction_id),
  );
  next.projected_extraction_ids = next.projected_extraction_ids.filter((extractionId) =>
    !invalidatedExtractionIds.has(extractionId) || next.observations.some((observation) =>
      observation.extraction_id === extractionId && observation.status === 'accepted'));
  const rebuilt = await replayProjectionAndTransitionsV3(
    next,
    new Set(next.projected_extraction_ids),
  );
  next.transitions = rebuilt.transitions;
  rebuilt.projection.revision = aggregate.head.revision + 1;
  const nextLedgerHash = await ledgerHash(next);
  const nextCheckpoint = await checkpoint(
    next.instance_id,
    rebuilt.projection,
    nextLedgerHash,
    createdAt,
  );
  next.head = nextCheckpoint;
  next.checkpoints.push(structuredClone(nextCheckpoint));
  return next;
}

export async function commitCanonicalTransitionsV3(
  aggregate: EngineAggregateV3,
  transitions: readonly CanonicalTransitionV3[],
  createdAt = new Date().toISOString(),
): Promise<EngineAggregateV3> {
  if (aggregate.mode !== 'canonical') throw new Error('V3_CANONICAL_COMMIT_DISABLED');
  if (transitions.length === 0) return structuredClone(aggregate);
  if (transitions.some((transition) => transition.pre_state_hash !== aggregate.head.state_hash)) {
    throw new Error('V3_PRE_STATE_HASH_MISMATCH');
  }
  const committed = new Set(aggregate.transitions.map((entry) => entry.idempotency_key));
  if (transitions.some((transition) => committed.has(transition.idempotency_key))) {
    throw new Error('V3_TRANSITION_REPLAY_REJECTED');
  }
  const revision = aggregate.head.revision + 1;
  const next = structuredClone(aggregate);
  const applied = transitions.map((transition) => ({
    ...structuredClone(transition),
    committed_revision: revision,
  }));
  const projection = applyObservationTransitionsV3(next.head.projected_state, applied, revision);
  next.transitions.push(...applied);
  const nextLedgerHash = await ledgerHash(next);
  const nextCheckpoint = await checkpoint(next.instance_id, projection, nextLedgerHash, createdAt);
  next.head = nextCheckpoint;
  next.checkpoints.push(structuredClone(nextCheckpoint));
  return next;
}

/**
 * Advance an isolated shadow/review projection while retaining the same
 * transition journal shape used by canonical mode. This never touches a v2
 * aggregate and is deliberately unavailable after canonical cutover.
 */
export async function applyShadowEvaluationV3(
  aggregate: EngineAggregateV3,
  extractionId: StableId,
  transitions: readonly CanonicalTransitionV3[],
  createdAt = new Date().toISOString(),
): Promise<EngineAggregateV3> {
  if (aggregate.mode === 'canonical') throw new Error('V3_SHADOW_APPLY_REJECTED_IN_CANONICAL_MODE');
  const extraction = aggregate.extraction_records.find((entry) => entry.extraction_id === extractionId);
  if (!extraction || extraction.status !== 'valid') throw new Error('V3_PROJECTION_EXTRACTION_INVALID');
  if (aggregate.projected_extraction_ids.includes(extractionId)) return structuredClone(aggregate);
  const committed = new Set(aggregate.transitions.map((entry) => entry.idempotency_key));
  const pending = transitions.filter((transition) => !committed.has(transition.idempotency_key));
  if (pending.some((transition) => transition.pre_state_hash !== aggregate.head.state_hash)) {
    throw new Error('V3_PRE_STATE_HASH_MISMATCH');
  }
  const next = structuredClone(aggregate);
  next.projected_extraction_ids.push(extractionId);
  const revision = pending.length > 0 ? aggregate.head.revision + 1 : aggregate.head.revision;
  const applied = pending.map((transition) => ({
    ...structuredClone(transition),
    committed_revision: revision,
  }));
  const projection = pending.length > 0
    ? applyObservationTransitionsV3(next.head.projected_state, applied, revision)
    : structuredClone(next.head.projected_state);
  next.transitions.push(...applied);
  const nextLedgerHash = await ledgerHash(next);
  const nextCheckpoint = await checkpoint(next.instance_id, projection, nextLedgerHash, createdAt);
  next.head = nextCheckpoint;
  next.checkpoints.push(structuredClone(nextCheckpoint));
  return next;
}

async function replayProjectionAndTransitionsV3(
  aggregate: EngineAggregateV3,
  projectedExtractionIds?: ReadonlySet<StableId>,
): Promise<{ projection: CharacterProjectionV3; transitions: CanonicalTransitionV3[] }> {
  const initial = aggregate.checkpoints[0]?.projected_state
    ? structuredClone(aggregate.checkpoints[0].projected_state)
    : emptyCharacterProjectionV3(aggregate.character_id);
  initial.revision = 0;
  initial.health.episodes = initial.health.episodes.filter((episode) => episode.provenance === 'legacy_import');
  initial.inventory.records = initial.inventory.records.filter((record) => record.provenance === 'legacy_import');
  initial.scene.records = initial.scene.records.filter((record) => record.provenance === 'legacy_import');
  initial.quests.records = initial.quests.records.filter((record) => record.provenance === 'legacy_import');
  initial.goals.records = initial.goals.records.filter((record) => record.provenance === 'legacy_import');
  const keepLegacySocialRecord = (record: unknown): boolean =>
    !(typeof record === 'object' && record !== null && 'provenance' in record && record.provenance === 'observed');
  initial.relationship.records = initial.relationship.records.filter(keepLegacySocialRecord);
  initial.emotion.records = initial.emotion.records.filter(keepLegacySocialRecord);
  initial.behavior.records = initial.behavior.records.filter(keepLegacySocialRecord);
  initial.memories.records = initial.memories.records.filter(keepLegacySocialRecord);
  let projection = initial;
  const extractionOrder = new Map(
    aggregate.extraction_records.map((record, index) => [record.extraction_id, index]),
  );
  const groups = new Map<number, ObservationRecordV3[]>();
  for (const observation of aggregate.observations) {
    if (observation.status !== 'accepted' ||
        (projectedExtractionIds && !projectedExtractionIds.has(observation.extraction_id))) continue;
    const index = extractionOrder.get(observation.extraction_id) ?? Number.MAX_SAFE_INTEGER;
    const group = groups.get(index) ?? [];
    group.push(observation);
    groups.set(index, group);
  }
  const applied: CanonicalTransitionV3[] = [];
  for (const [, observations] of [...groups.entries()].sort(([left], [right]) => left - right)) {
    const transitions = await reduceObservationDomainsV3(projection, observations, aggregate.evidence_batches);
    if (transitions.length === 0) continue;
    const revision = projection.revision + 1;
    const committed = transitions.map((transition) => ({
      ...structuredClone(transition),
      committed_revision: revision,
    }));
    projection = applyObservationTransitionsV3(projection, committed, revision);
    applied.push(...committed);
  }
  return { projection, transitions: applied };
}

/** Deterministic replay consumes stored observations only and never a ModelGateway. */
export async function replayFromObservationsV3(
  aggregate: EngineAggregateV3,
): Promise<CharacterProjectionV3> {
  const replayed = (await replayProjectionAndTransitionsV3(aggregate)).projection;
  replayed.revision = aggregate.head.revision;
  return replayed;
}

export async function migrateV2AggregateToV3(
  aggregate: EngineAggregate,
  mode: EngineAggregateV3['mode'] = 'shadow',
  createdAt = new Date().toISOString(),
): Promise<EngineAggregateV3> {
  const migrated = await createEngineAggregateV3(
    aggregate.instance_id,
    aggregate.character_core.character_id,
    mode,
    createdAt,
  );
  const projection = emptyCharacterProjectionV3(aggregate.character_core.character_id);
  projection.revision = aggregate.head.revision;
  projection.health.episodes = aggregate.head.state.statuses.map((status) => ({
    episode_id: stableId('health_episode_legacy', `${aggregate.instance_id}:${status.status_id}`),
    actor_id: aggregate.character_core.character_id,
    concept_id: status.status_id,
    phase: 'active' as const,
    opened_revision: 0,
    resolved_revision: null,
    evidence_observation_ids: [],
    provenance: 'legacy_import' as const,
  }));
  projection.inventory.records = aggregate.head.state.inventory.map((item) => ({
    record_id: stableId('inventory_custody_legacy', `${aggregate.instance_id}:${item.item_id}`),
    item_id: item.item_id,
    actor_id: aggregate.character_core.character_id,
    label: item.name,
    normalized_label: item.name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim(),
    quantity: item.quantity,
    condition: item.condition,
    status: 'held' as const,
    opened_revision: 0,
    closed_revision: null,
    counterparty: null,
    evidence_observation_ids: [],
    provenance: 'legacy_import' as const,
  }));
  projection.scene.records = [{
    record_id: stableId('scene_state_legacy', aggregate.instance_id),
    location_id: aggregate.head.state.scene.location_id,
    location_label: aggregate.head.state.scene.location_id,
    clock_time: aggregate.head.state.scene.time,
    // The canonical V2 genesis value is structurally safe: `none` with no
    // cause means no danger was active. Other legacy labels (including a
    // cause attached to `none`) have no observation provenance and stay
    // unknown until fresh evidence establishes the first V3 danger state.
    danger_active:
      aggregate.head.state.scene.danger === 'none' &&
      aggregate.head.state.scene.danger_cause === null
        ? false
        : null,
    danger_cause: null,
    updated_revision: 0,
    evidence_observation_ids: [],
    provenance: 'legacy_import' as const,
  }];
  projection.quests.records = aggregate.head.state.quests.map((quest) => ({
    quest_id: quest.quest_id,
    title: quest.title,
    normalized_title: quest.title.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim(),
    status: quest.status === 'completed' || quest.status === 'failed' || quest.status === 'active'
      ? quest.status
      : 'available',
    stage: quest.stage,
    opened_revision: 0,
    updated_revision: 0,
    evidence_observation_ids: [],
    provenance: 'legacy_import' as const,
  }));
  projection.goals.records = Object.entries(aggregate.head.state.goals).flatMap(([horizon, goal]) =>
    goal ? [{
      goal_id: stableId('goal_legacy', `${aggregate.instance_id}:${horizon}:${goal}`),
      actor_id: aggregate.character_core.character_id,
      horizon: horizon as 'immediate' | 'interpersonal' | 'long_term',
      label: goal,
      normalized_label: goal.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim(),
      status: 'active' as const,
      opened_revision: 0,
      closed_revision: null,
      evidence_observation_ids: [],
      provenance: 'legacy_import' as const,
    }] : []);
  const jsonValue = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;
  projection.relationship.records = [jsonValue(aggregate.head.state.relationship)];
  projection.emotion.records = [structuredClone(aggregate.head.state.emotion)];
  projection.behavior.records = [structuredClone(aggregate.head.state.behavior)];
  projection.memories.records = Object.values(aggregate.head.memories).map(jsonValue);
  const nextLedgerHash = await ledgerHash(migrated);
  const migratedHead = await checkpoint(aggregate.instance_id, projection, nextLedgerHash, createdAt);
  migrated.head = migratedHead;
  migrated.checkpoints = [structuredClone(migratedHead)];
  return migrated;
}

export interface LegacyProjectionContextV3 {
  source_event_id: StableId;
  evidence_message_ids: StableId[];
}

/** Shadow comparison only. The adapter does not validate or commit operations. */
export function projectHealthTransitionsToV2Operations(
  projectionBefore: CharacterProjectionV3,
  transitions: readonly CanonicalTransitionV3[],
  context: LegacyProjectionContextV3,
): Operation[] {
  const episodes = new Map(projectionBefore.health.episodes.map((episode) => [episode.episode_id, episode]));
  const operations: Operation[] = [];
  for (const transition of transitions) {
    if (transition.action.type === 'health_open_episode') {
      operations.push({
        operation_id: stableId('operation_v3_shadow', transition.transition_id),
        op: 'add_status',
        source_event_id: context.source_event_id,
        reason: `${transition.rule_id}@${transition.rule_version}`,
        evidence_message_ids: [...context.evidence_message_ids],
        confidence: 1,
        payload: {
          status_id: stableId('status', transition.action.episode.concept_id),
          intensity: 'moderate',
          cause: 'observation_v3',
        },
      });
    } else if (transition.action.type === 'health_resolve_episode') {
      const episode = episodes.get(transition.action.episode_id);
      if (!episode) continue;
      operations.push({
        operation_id: stableId('operation_v3_shadow', transition.transition_id),
        op: 'remove_status',
        source_event_id: context.source_event_id,
        reason: `${transition.rule_id}@${transition.rule_version}`,
        evidence_message_ids: [...context.evidence_message_ids],
        confidence: 1,
        payload: { status_id: stableId('status', episode.concept_id) },
      });
    }
  }
  return operations;
}

/** Shadow comparison only. The adapter does not validate or commit operations. */
export function projectInventoryTransitionsToV2Operations(
  projectionBefore: CharacterProjectionV3,
  transitions: readonly CanonicalTransitionV3[],
  context: LegacyProjectionContextV3,
): Operation[] {
  const records = new Map(projectionBefore.inventory.records.map((record) => [record.record_id, record]));
  const operations: Operation[] = [];
  for (const transition of transitions) {
    if (transition.domain !== 'inventory') continue;
    if (transition.action.type === 'inventory_open_custody') {
      const record = transition.action.record;
      operations.push({
        operation_id: stableId('operation_v3_shadow', transition.transition_id),
        op: 'add_item',
        source_event_id: context.source_event_id,
        reason: `${transition.rule_id}@${transition.rule_version}`,
        evidence_message_ids: [...context.evidence_message_ids],
        confidence: 1,
        payload: {
          item_id: record.item_id,
          name: record.label,
          quantity: record.quantity,
          condition: record.condition,
        },
      });
      records.set(record.record_id, record);
      continue;
    }
    const record = records.get(transition.action.record_id);
    if (!record) continue;
    operations.push({
      operation_id: stableId('operation_v3_shadow', transition.transition_id),
      op: 'remove_item',
      source_event_id: context.source_event_id,
      reason: `${transition.rule_id}@${transition.rule_version}`,
      evidence_message_ids: [...context.evidence_message_ids],
      confidence: 1,
      payload: { item_id: record.item_id, quantity: record.quantity },
    });
  }
  return operations;
}

/** Shadow comparison only. Scene transitions cannot write canonical v2 state. */
export function projectSceneTransitionsToV2Operations(
  transitions: readonly CanonicalTransitionV3[],
  context: LegacyProjectionContextV3,
): Operation[] {
  return transitions.flatMap((transition): Operation[] => {
    if (transition.domain !== 'danger' && transition.domain !== 'scene') return [];
    const base = {
      operation_id: stableId('operation_v3_shadow', transition.transition_id),
      source_event_id: context.source_event_id,
      reason: `${transition.rule_id}@${transition.rule_version}`,
      evidence_message_ids: [...context.evidence_message_ids],
      confidence: 1,
    };
    const action = transition.action;
    if (action.type === 'scene_set_location') return [{
      ...base, op: 'set_location', payload: { location_id: action.location_id },
    }];
    if (action.type === 'scene_set_time') return [{
      ...base, op: 'set_time', payload: { time: action.clock_time },
    }];
    if (action.type === 'scene_advance_time') return [{
      ...base, op: 'advance_time', payload: { minutes: action.minutes },
    }];
    if (action.type === 'scene_set_danger') return [{
      ...base,
      op: 'set_scene_danger',
      payload: { danger: action.active ? 'active' : 'safe', danger_cause: action.cause },
    }];
    return [];
  });
}

/** Shadow comparison only. Quest/goal transitions cannot write canonical v2 state. */
export function projectQuestGoalTransitionsToV2Operations(
  projectionBefore: CharacterProjectionV3,
  transitions: readonly CanonicalTransitionV3[],
  context: LegacyProjectionContextV3,
): Operation[] {
  const quests = new Map(projectionBefore.quests.records.map((quest) => [quest.quest_id, quest]));
  return transitions.flatMap((transition): Operation[] => {
    if (transition.domain !== 'quest' && transition.domain !== 'goal') return [];
    const base = {
      operation_id: stableId('operation_v3_shadow', transition.transition_id),
      source_event_id: context.source_event_id,
      reason: `${transition.rule_id}@${transition.rule_version}`,
      evidence_message_ids: [...context.evidence_message_ids],
      confidence: 1,
    };
    const action = transition.action;
    if (action.type === 'quest_open') {
      quests.set(action.quest.quest_id, action.quest);
      return action.quest.status === 'active' ? [{
        ...base, op: 'start_quest',
        payload: { quest_id: action.quest.quest_id, title: action.quest.title, stage: stableId('stage', 'started') },
      }] : [];
    }
    if (action.type === 'quest_set_status') {
      const quest = quests.get(action.quest_id);
      if (!quest) return [];
      if (action.status === 'active') return [{
        ...base, op: 'start_quest',
        payload: { quest_id: quest.quest_id, title: quest.title, stage: quest.stage ? stableId('stage', quest.stage) : stableId('stage', 'started') },
      }];
      return [{
        ...base,
        op: action.status === 'completed' ? 'complete_quest' : 'fail_quest',
        payload: { quest_id: quest.quest_id },
      }];
    }
    if (action.type === 'quest_set_stage') return [{
      ...base, op: 'advance_quest', payload: { quest_id: action.quest_id, stage: stableId('stage', action.stage) },
    }];
    if (action.type === 'goal_open') return [{
      ...base, op: 'set_goal', payload: { horizon: action.goal.horizon, goal: action.goal.label },
    }];
    if (action.type === 'goal_abandon') {
      const goal = projectionBefore.goals.records.find((record) => record.goal_id === action.goal_id);
      return goal ? [{ ...base, op: 'set_goal', payload: { horizon: goal.horizon, goal: null } }] : [];
    }
    return [];
  });
}

/** Shadow comparison only. No relationship delta or behavior dimensions are inferred. */
export function projectSocialAffectTransitionsToV2Operations(
  transitions: readonly CanonicalTransitionV3[],
  context: LegacyProjectionContextV3,
): Operation[] {
  return transitions.flatMap((transition): Operation[] => {
    if (transition.domain !== 'emotion' || transition.action.type !== 'emotion_record_expression') return [];
    return [{
      operation_id: stableId('operation_v3_shadow', transition.transition_id),
      op: 'set_emotion',
      source_event_id: context.source_event_id,
      reason: `${transition.rule_id}@${transition.rule_version}`,
      evidence_message_ids: [...context.evidence_message_ids],
      confidence: 1,
      payload: {
        primary: transition.action.emotion.label,
        secondary: null,
        intensity: 'moderate',
        cause: 'observation_v3',
        expires_after_turns: 3,
      },
    }];
  });
}

export async function exportCharacterEngineBundleV3(
  aggregate: EngineAggregateV3,
  exportedAt = new Date().toISOString(),
): Promise<CharacterEngineBundleV3> {
  const payload = {
    format: 'character-engine-observation-bundle' as const,
    format_version: CHARACTER_ENGINE_V3_BUNDLE_VERSION,
    exported_at: exportedAt,
    aggregate: structuredClone(aggregate),
  };
  return { ...payload, bundle_hash: await sha256(payload) };
}

export async function importCharacterEngineBundleV3(
  bundle: CharacterEngineBundleV3,
): Promise<EngineAggregateV3> {
  if (bundle.format !== 'character-engine-observation-bundle' ||
      bundle.format_version !== CHARACTER_ENGINE_V3_BUNDLE_VERSION) {
    throw new Error('V3_BUNDLE_FORMAT_UNSUPPORTED');
  }
  const actual = await sha256({
    format: bundle.format,
    format_version: bundle.format_version,
    exported_at: bundle.exported_at,
    aggregate: bundle.aggregate,
  });
  if (actual !== bundle.bundle_hash) throw new Error('V3_BUNDLE_HASH_MISMATCH');
  return validateEngineAggregateV3(bundle.aggregate);
}
