import {
  COMMIT_REPLAY_FORMAT_VERSION,
  SCHEMA_VERSION,
  EXPORT_FORMAT_VERSION,
  RELATIONSHIP_MODEL_VERSION,
  PROPOSAL_SCHEMA_VERSION,
  withoutContinuityViolations,
  type AuditRecord,
  type CharacterCore,
  type Checkpoint,
  type CommitRecord,
  type EngineAggregate,
  type DomainRulesConfig,
  type DecisionAuthority,
  type EventProposal,
  type ExportBundle,
  type MemoryEntry,
  type Operation,
  type PendingReview,
  type ProtectedDecision,
  type ProtectedMemoryPatch,
  type PromptBudgetConfig,
  type ProposalContext,
  type RelationshipConfig,
  type RelationshipState,
  type ReviewRoutingPolicy,
  type RuntimeState,
  type StableId,
  type StorageAdapter,
  type ValidationReport,
} from '@character-state-engine/contracts';
import { defaultDomainRules } from './domain.js';
import { applyOperationToDraft, applyTransaction } from './reducer.js';
import {
  relationshipIssues,
  upgradePersistedRelationship,
} from './relationship-model-v2.js';
import { projectPromptState, renderPromptState, type PromptRenderResult } from './prompt.js';
import {
  partitionProposalByConfidence,
  type ConfidencePartition,
} from './proposal-partition.js';
import { RevisionConflictError } from './storage.js';
import { assertRuntimeInvariants, validateEventProposal } from './validator.js';
import { deepClone, sha256, stableId } from './utils.js';
import {
  protectedDecisionIssues,
  protectedDecisionsForRecord,
  relationshipPatches,
} from './protected-decisions.js';

export type ProcessStatus =
  | 'committed'
  | 'partially_committed'
  | 'review'
  | 'rejected'
  | 'no_change';

function assertProtectedSidecar(aggregate: EngineAggregate): void {
  const issues = protectedDecisionIssues(
    aggregate.protected_decisions,
    aggregate.head.state.character_id,
  );
  if (issues.length > 0) {
    throw new Error(`PROTECTED_DECISIONS_INVALID:${issues[0]}`);
  }
}

export interface ProcessResult {
  status: ProcessStatus;
  aggregate: EngineAggregate;
  report: ValidationReport;
  record?: CommitRecord;
}

export interface RollbackResult {
  aggregate: EngineAggregate;
  record: CommitRecord;
}

export interface ImportBundleOptions {
  mode?: 'clone' | 'restore';
  targetChatId?: StableId;
  allowReplace?: boolean;
}

export interface EngineOptions {
  checkpointInterval?: number;
  maxCheckpoints?: number;
  reviewRouting?: ReviewRoutingPolicy | null;
}

export interface RelationshipCalibration {
  draftId: StableId;
  baseRevision: number;
  relationship: RelationshipState;
  flags: Partial<Record<StableId, boolean>>;
  summary: string;
  confidence: number;
  sourceMessageCount: number;
  sourceSnapshotHash: string;
  responseHash: string;
  parserVersion: string;
  warningCodes: string[];
  evidenceEventIds?: StableId[];
  sourceMessageIds?: StableId[];
  replaceEvidenceEventIds?: boolean;
}

export interface OpeningBaselineCalibration {
  calibrationId: StableId;
  proposal: EventProposal;
  sourceMessageIds: StableId[];
  sourceSnapshotHash: string;
  responseHash: string;
  parserVersion: string;
  characterCore?: CharacterCore;
}

const OPENING_BASELINE_OPERATIONS = new Set([
  'set_emotion',
  'set_location',
  'set_time',
  'set_scene_danger',
  'set_goal',
  'set_behavior',
  'create_memory',
]);

const OPENING_CARD_MEMORY_SOURCE = 'character_card_opening_baseline';

export interface RelationshipEdit {
  draftId: StableId;
  baseRevision: number;
  relationship: RelationshipState;
  reason: string;
}

interface CommitAuthorityContext {
  authority: DecisionAuthority;
  sourceContentHashes?: Record<StableId, string>;
  chronologicalIndex?: number;
}

async function createCheckpoint(
  instanceId: StableId,
  state: RuntimeState,
  memories: Record<StableId, MemoryEntry>,
): Promise<Checkpoint> {
  const snapshot = {
    state: deepClone(state),
    memories: deepClone(memories),
  };
  const stateHash = await sha256(snapshot);
  return {
    checkpoint_id: stableId(
      'cp',
      `${instanceId}_${state.revision}_${stateHash.slice(0, 12)}`,
    ),
    instance_id: instanceId,
    revision: state.revision,
    state: snapshot.state,
    memories: snapshot.memories,
    state_hash: stateHash,
    created_at: new Date().toISOString(),
  };
}

function relationshipSourceFromPersistedState(state: RuntimeState): unknown {
  const raw = state as unknown as Record<string, unknown>;
  const canonical = raw.relationship as Record<string, unknown> | undefined;
  if (canonical?.model_version) return canonical;
  return raw[`relationship_${'v2'}`];
}

export function upgradeRuntimeRelationshipState(state: RuntimeState): RuntimeState {
  const next = deepClone(state) as RuntimeState & Record<string, unknown>;
  next.relationship = upgradePersistedRelationship(
    relationshipSourceFromPersistedState(state),
  );
  delete next[`relationship_${'v2'}`];
  next.schema_version = SCHEMA_VERSION;
  return next;
}

export async function upgradeAggregateRelationshipState(
  aggregate: EngineAggregate,
): Promise<EngineAggregate> {
  const working = deepClone(aggregate);
  const all = new Map<string, Checkpoint>();
  for (const checkpoint of [...working.checkpoints, working.head]) {
    all.set(checkpoint.checkpoint_id, checkpoint);
  }
  const checkpointIds = new Map<string, string>();
  const upgraded = new Map<string, Checkpoint>();
  for (const [oldId, checkpoint] of all) {
    const state = upgradeRuntimeRelationshipState(checkpoint.state);
    const next = await createCheckpoint(working.instance_id, state, checkpoint.memories);
    next.created_at = checkpoint.created_at;
    checkpointIds.set(oldId, next.checkpoint_id);
    upgraded.set(oldId, next);
  }
  working.head = upgraded.get(working.head.checkpoint_id)!;
  working.checkpoints = working.checkpoints.map(
    (checkpoint) => upgraded.get(checkpoint.checkpoint_id)!,
  );
  working.character_core.schema_version = SCHEMA_VERSION;
  const forbiddenAuditKeys = new Set([
    'stage', 'trust', 'respect', 'attachment', 'resentment', 'values', 'tiers',
  ]);
  working.audit = (working.audit ?? []).map((entry) => {
    const details = Object.fromEntries(
      Object.entries(entry.details ?? {})
        .filter(([key]) => !forbiddenAuditKeys.has(key))
        .map(([key, value]) => [
          key,
          key.startsWith('checkpoint_') && typeof value === 'string'
            ? checkpointIds.get(value) ?? value
            : value,
        ]),
    );
    return { ...entry, details };
  });
  return working;
}

function rejectedReport(code: string, message: string): ValidationReport {
  return {
    valid: false,
    confidence_band: 'reject',
    minimum_confidence: 0,
    issues: [{ code, path: '$', message }],
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasRuntimeShape(value: unknown): value is RuntimeState {
  if (!isObject(value) || !isObject(value.relationship)) {
    return false;
  }
  const relationship = value.relationship;
  const hasCurrentRelationship =
    isObject(relationship.dimensions) &&
    isObject(relationship.optional_dimensions);
  const hasConvertibleRelationship =
    isObject(relationship[`val${'ues'}`]);
  return (
    typeof value.character_id === 'string' &&
    Number.isInteger(value.revision) &&
    (hasCurrentRelationship || hasConvertibleRelationship) &&
    Array.isArray(value.inventory) &&
    Array.isArray(value.statuses) &&
    Array.isArray(value.quests)
  );
}

function validCommitReplayShape(value: unknown): boolean {
  if (
    !isObject(value) ||
    value.format_version !== COMMIT_REPLAY_FORMAT_VERSION ||
    typeof value.kind !== 'string'
  ) {
    return false;
  }
  if (value.kind === 'operations') return true;
  if (value.kind === 'relationship_replace') return isObject(value.relationship);
  if (value.kind === 'memory_updates') {
    return isObject(value.updates) && Object.values(value.updates).every(
      (memory) => memory === null || isObject(memory),
    );
  }
  return value.kind === 'checkpoint_replace' &&
    hasRuntimeShape(value.state) && isObject(value.memories);
}

function assertImportComplexity(value: unknown): void {
  const pending: Array<{ value: unknown; depth: number }> = [
    { value, depth: 0 },
  ];
  let nodes = 0;
  while (pending.length > 0) {
    const current = pending.pop()!;
    nodes += 1;
    if (nodes > 200_000 || current.depth > 32) {
      throw new Error('EXPORT_COMPLEXITY_LIMIT');
    }
    if (
      typeof current.value === 'string' &&
      current.value.length > 100_000
    ) {
      throw new Error('EXPORT_STRING_LIMIT');
    }
    if (Array.isArray(current.value)) {
      if (current.value.length > 20_000) {
        throw new Error('EXPORT_ARRAY_LIMIT');
      }
      for (const item of current.value) {
        pending.push({ value: item, depth: current.depth + 1 });
      }
    } else if (isObject(current.value)) {
      const entries = Object.entries(current.value);
      if (entries.length > 20_000) {
        throw new Error('EXPORT_OBJECT_LIMIT');
      }
      for (const [key, child] of entries) {
        if (key.length > 128) {
          throw new Error('EXPORT_KEY_LIMIT');
        }
        pending.push({ value: child, depth: current.depth + 1 });
      }
    }
  }
}

function assertExportEnvelope(value: unknown): asserts value is ExportBundle {
  assertImportComplexity(value);
  if (!isObject(value) || !isObject(value.payload)) {
    throw new Error('EXPORT_SHAPE_INVALID');
  }
  const payload = value.payload;
  const head = payload.head;
  if (
    value.format !== 'character-engine-export' ||
    typeof value.format_version !== 'string' ||
    typeof value.exported_at !== 'string' ||
    typeof value.payload_hash !== 'string' ||
    typeof payload.instance_id !== 'string' ||
    !isObject(head) ||
    typeof head.instance_id !== 'string' ||
    typeof head.state_hash !== 'string' ||
    !hasRuntimeShape(head.state) ||
    !isObject(head.memories) ||
    !Array.isArray(payload.checkpoints) ||
    !Array.isArray(payload.records) ||
    !Array.isArray(payload.pending) ||
    !Array.isArray(payload.processed_message_ids) ||
    (payload.audit !== undefined && !Array.isArray(payload.audit))
  ) {
    throw new Error('EXPORT_SHAPE_INVALID');
  }
  for (const checkpoint of payload.checkpoints) {
    if (
      !isObject(checkpoint) ||
      typeof checkpoint.instance_id !== 'string' ||
      typeof checkpoint.state_hash !== 'string' ||
      !hasRuntimeShape(checkpoint.state) ||
      !isObject(checkpoint.memories)
    ) {
      throw new Error('EXPORT_SHAPE_INVALID');
    }
  }
  if (
    payload.records.some(
      (record) =>
        !isObject(record) ||
        typeof record.instance_id !== 'string' ||
        typeof record.record_id !== 'string' ||
        typeof record.proposal_id !== 'string' ||
        !Array.isArray(record.source_message_ids) ||
        !Array.isArray(record.operations) ||
        (record.replay !== undefined && !validCommitReplayShape(record.replay)),
    ) ||
    payload.pending.some(
      (pending) =>
        !isObject(pending) ||
        !isObject(pending.proposal) ||
        !isObject(pending.context),
    )
  ) {
    throw new Error('EXPORT_SHAPE_INVALID');
  }
  if (
    Array.isArray(payload.audit) &&
    payload.audit.some(
      (entry) =>
        !isObject(entry) ||
        typeof entry.audit_id !== 'string' ||
        typeof entry.timestamp !== 'string' ||
        !Array.isArray(entry.validation_issues),
    )
  ) {
    throw new Error('EXPORT_AUDIT_INVALID');
  }
}

export class CharacterEngine {
  /** 1.6-UX S3 — domain-aware review routing; null = confidence-only (1.6.0). */
  private reviewRouting: ReviewRoutingPolicy | null;

  constructor(
    private readonly storage: StorageAdapter,
    private readonly relationshipConfig: RelationshipConfig,
    private readonly domainRules: DomainRulesConfig = defaultDomainRules,
    private readonly options: EngineOptions = {},
  ) {
    this.reviewRouting = options.reviewRouting ?? null;
  }

  /**
   * 1.6-UX S3 — install the active review-routing policy. The controller sets
   * this from the UI mode and intervention level; the engine only routes, it
   * never gains new write rights. Passing null restores confidence-only banding.
   */
  setReviewRouting(policy: ReviewRoutingPolicy | null): void {
    this.reviewRouting = policy;
  }

  async initialize(
    instanceId: StableId,
    characterCore: CharacterCore,
    initialState: RuntimeState,
    memories: Record<StableId, MemoryEntry> = {},
  ): Promise<EngineAggregate> {
    const existing = await this.storage.load(instanceId);
    if (existing) {
      return existing;
    }
    if (characterCore.character_id !== initialState.character_id) {
      throw new Error('Character Core and runtime state target different characters.');
    }
    const normalizedState = deepClone(initialState);
    normalizedState.schema_version = SCHEMA_VERSION;
    const normalizedCore = deepClone(characterCore);
    normalizedCore.schema_version = SCHEMA_VERSION;
    if (relationshipIssues(normalizedState.relationship).length > 0) {
      throw new Error('RELATIONSHIP_STATE_INVALID');
    }
    const issues = assertRuntimeInvariants(normalizedState, memories);
    if (issues.length > 0) {
      throw new Error(`Invalid initial state: ${issues.map((item) => item.code).join(', ')}`);
    }
    const head = await createCheckpoint(instanceId, normalizedState, memories);
    const aggregate: EngineAggregate = {
      instance_id: instanceId,
      character_core: normalizedCore,
      head,
      checkpoints: [head],
      records: [],
      pending: [],
      processed_message_ids: normalizedState.last_processed_message_id
        ? [normalizedState.last_processed_message_id]
        : [],
      processed_proposal_ids: [],
      processed_event_ids: [],
      divergent_since_message_id: null,
      audit: [],
    };
    await this.storage.save(aggregate);
    return deepClone(aggregate);
  }

  async load(instanceId: StableId): Promise<EngineAggregate | null> {
    const aggregate = await this.storage.load(instanceId);
    if (!aggregate) {
      return null;
    }
    const actualHash = await sha256({
      state: aggregate.head.state,
      memories: aggregate.head.memories,
    });
    if (actualHash !== aggregate.head.state_hash) {
      throw new Error('HEAD_HASH_MISMATCH');
    }
    if (
      aggregate.head.state.relationship.model_version !== RELATIONSHIP_MODEL_VERSION ||
      aggregate.head.state.schema_version !== SCHEMA_VERSION ||
      aggregate.character_core.schema_version !== SCHEMA_VERSION ||
      aggregate.checkpoints.some(
        (checkpoint) => checkpoint.state.schema_version !== SCHEMA_VERSION,
      )
    ) {
      await this.storage.saveBackup?.(instanceId, deepClone(aggregate));
      const working = await upgradeAggregateRelationshipState(aggregate);
      this.appendAudit(working, {
        record_type: 'migration',
        source_message_ids: [],
        proposal_id: null,
        event_summary: 'Relationship model upgraded to canonical range state',
        confidence: 1,
        validation_issues: [],
        decision: 'migrated',
        resulting_revision: working.head.revision,
        details: {
          migration: 'relationship_range_model_2_1',
          backup_created: true,
        },
      });
      await this.storage.save(working, { expectedRevision: aggregate.head.revision });
      return deepClone(working);
    }
    return aggregate;
  }

  async applyRelationshipAssessment(
    instanceId: StableId,
    calibration: RelationshipCalibration,
    commitGuard: () => boolean = () => true,
  ): Promise<EngineAggregate> {
    const aggregate = await this.storage.load(instanceId);
    if (!aggregate) {
      throw new Error('INSTANCE_NOT_FOUND');
    }
    if (
      relationshipIssues(calibration.relationship).length > 0 ||
      !Number.isFinite(calibration.confidence) ||
      calibration.confidence < 0 ||
      calibration.confidence > 1 ||
      !Number.isInteger(calibration.sourceMessageCount) ||
      calibration.sourceMessageCount < 0 ||
      calibration.baseRevision !== aggregate.head.revision ||
      !/^[a-f0-9]{64}$/i.test(calibration.sourceSnapshotHash) ||
      !/^[a-f0-9]{64}$/i.test(calibration.responseHash) ||
      !calibration.parserVersion.trim() ||
      !calibration.draftId.trim()
    ) {
      throw new Error('RELATIONSHIP_CALIBRATION_INVALID');
    }
    for (const [flag, enabled] of Object.entries(calibration.flags)) {
      if (
        !this.domainRules.declaredRelationshipFlags.includes(flag) ||
        typeof enabled !== 'boolean'
      ) {
        throw new Error('RELATIONSHIP_CALIBRATION_FLAG_INVALID');
      }
    }

    const working = deepClone(aggregate);
    const state = deepClone(working.head.state);
    const relationship = deepClone(calibration.relationship);
    if (relationship.status_source === 'model_proposal') {
      relationship.status_source = 'accepted_model_proposal';
    }
    for (const [flag, enabled] of Object.entries(
      calibration.flags,
    )) {
      if (enabled !== undefined) {
        relationship.explicit_flags[flag] = enabled;
      }
    }
    state.relationship = relationship;
    if (calibration.evidenceEventIds) {
      if (calibration.replaceEvidenceEventIds) {
        const allowed = new Set(calibration.evidenceEventIds);
        for (const value of [
          ...Object.values(relationship.dimensions),
          ...Object.values(relationship.optional_dimensions),
        ]) {
          value.evidence_event_ids = value.evidence_event_ids.filter((id) => allowed.has(id));
        }
        relationship.flag_evidence_event_ids = relationship.flag_evidence_event_ids.filter((id) =>
          allowed.has(id),
        );
      }
    }
    state.revision += 1;

    const invariantIssues = assertRuntimeInvariants(
      state,
      working.head.memories,
    );
    if (invariantIssues.length > 0) {
      throw new Error(
        `RELATIONSHIP_CALIBRATION_INVARIANTS:${invariantIssues
          .map((issue) => issue.code)
          .join(',')}`,
      );
    }
    const checkpointBefore = working.head;
    if (
      !working.checkpoints.some(
        (candidate) => candidate.checkpoint_id === checkpointBefore.checkpoint_id,
      )
    ) {
      working.checkpoints.push(deepClone(checkpointBefore));
    }
    const checkpoint = await createCheckpoint(
      working.instance_id,
      state,
      working.head.memories,
    );
    working.head = checkpoint;
    working.checkpoints.push(checkpoint);
    this.compactCheckpoints(working);
    const eventId = stableId('event_relationship_assessment', calibration.draftId);
    const record: CommitRecord = {
      record_id: stableId('record_relationship_assessment', `${eventId}:${checkpoint.revision}`),
      instance_id: working.instance_id,
      transaction_id: stableId('tx_relationship_assessment', eventId),
      proposal_id: stableId('proposal_relationship_assessment', calibration.draftId),
      status: 'committed',
      revision_before: checkpointBefore.revision,
      revision_after: checkpoint.revision,
      state_hash_before: checkpointBefore.state_hash,
      state_hash_after: checkpoint.state_hash,
      checkpoint_before_id: checkpointBefore.checkpoint_id,
      checkpoint_after_id: checkpoint.checkpoint_id,
      source_message_ids: [...new Set(calibration.sourceMessageIds ?? [])],
      event_ids: [eventId],
      event_types: ['relationship_assessment'],
      event_id: eventId,
      event_type: 'relationship_assessment',
      operations: [],
      replay: {
        format_version: COMMIT_REPLAY_FORMAT_VERSION,
        kind: 'relationship_replace',
        relationship: deepClone(checkpoint.state.relationship),
      },
      supersedes_record_ids: [],
      recorded_at: checkpoint.created_at,
      decision_authority: 'automatic',
    };
    working.records.push(record);
    this.appendAudit(working, {
      record_type: calibration.evidenceEventIds?.length
        ? 'relationship_evidence'
        : 'relationship_assessment',
      source_message_ids: [...new Set(calibration.sourceMessageIds ?? [])],
      proposal_id: null,
      event_summary: null,
      confidence: calibration.confidence,
      validation_issues: [],
      decision: 'applied',
      resulting_revision: checkpoint.revision,
      details: {
        draft_id: calibration.draftId,
        parser_version: calibration.parserVersion,
        source_snapshot_hash: calibration.sourceSnapshotHash,
        response_hash: calibration.responseHash,
        warning_codes: calibration.warningCodes.join(','),
        checkpoint_before_id: checkpointBefore.checkpoint_id,
        checkpoint_after_id: checkpoint.checkpoint_id,
        declared_status: calibration.relationship.declared_status,
        history_depth: calibration.relationship.history_depth.depth,
        source_message_count: calibration.sourceMessageCount,
        evidence_event_ids: (calibration.evidenceEventIds ?? []).join(','),
      },
    });
    this.assertCommitAllowed(commitGuard);
    assertProtectedSidecar(working);
    await this.storage.save(working, { expectedRevision: aggregate.head.revision });
    return deepClone(working);
  }

  /**
   * Applies the model-assisted opening baseline through the ordinary proposal
   * validator, then commits only the explicitly allowed baseline fields and up
   * to three grounded card memories. Card context is represented by a transient trusted source;
   * the durable audit keeps the real greeting message plus the card snapshot
   * hash, so a card scan never pretends that card prose was a chat message.
   */
  async applyOpeningBaseline(
    instanceId: StableId,
    calibration: OpeningBaselineCalibration,
    commitGuard: () => boolean = () => true,
  ): Promise<EngineAggregate> {
    const aggregate = await this.storage.load(instanceId);
    if (!aggregate) throw new Error('INSTANCE_NOT_FOUND');
    if (
      !/^[a-z][a-z0-9_]{2,63}$/.test(calibration.calibrationId) ||
      calibration.sourceMessageIds.length !== 1 ||
      !/^[a-z][a-z0-9_]{2,63}$/.test(calibration.sourceMessageIds[0] ?? '') ||
      calibration.proposal.source_message_ids.length !== 2 ||
      calibration.proposal.source_message_ids[0] !==
        stableId('card_source', calibration.sourceSnapshotHash) ||
      calibration.proposal.source_message_ids.at(-1) !==
        calibration.sourceMessageIds[0] ||
      !/^[a-f0-9]{64}$/i.test(calibration.sourceSnapshotHash) ||
      !/^[a-f0-9]{64}$/i.test(calibration.responseHash) ||
      calibration.parserVersion !== 'opening_scene_v2'
    ) {
      throw new Error('OPENING_BASELINE_INVALID');
    }
    if (
      calibration.characterCore &&
      (
        calibration.characterCore.character_id !== aggregate.character_core.character_id ||
        calibration.characterCore.schema_version !== SCHEMA_VERSION
      )
    ) {
      throw new Error('OPENING_BASELINE_CHARACTER_CORE_INVALID');
    }
    const report = validateEventProposal(
      calibration.proposal,
      aggregate,
      {
        expectedCharacterId: aggregate.head.state.character_id,
        expectedBaseRevision: aggregate.head.revision,
        expectedSourceMessageIds: calibration.proposal.source_message_ids,
        expectedAssistantMessageId:
          calibration.proposal.source_message_ids.at(-1)!,
        expectedAssistantMessageIds: [
          calibration.proposal.source_message_ids.at(-1)!,
        ],
      },
      this.domainRules,
    );
    const transaction = report.transaction;
    if (
      !report.valid ||
      !transaction ||
      (transaction.operations.length === 0 && !calibration.characterCore) ||
      transaction.operations.filter(
        (operation) => operation.op === 'create_memory',
      ).length > 3 ||
      transaction.operations.some(
        (operation) =>
          !OPENING_BASELINE_OPERATIONS.has(operation.op) ||
          operation.confidence < 0.65 ||
          (operation.op === 'set_goal' && operation.payload.horizon !== 'immediate'),
      )
    ) {
      const codes = report.issues.map((issue) => issue.code).join(',');
      throw new Error(`OPENING_BASELINE_INVALID${codes ? `:${codes}` : ''}`);
    }

    const working = deepClone(aggregate);
    if (calibration.characterCore) {
      working.character_core = deepClone(calibration.characterCore);
    }
    const state = deepClone(working.head.state);
    const memories = deepClone(working.head.memories);
    const existingMemoryIds = new Set(Object.keys(memories));
    for (const operation of transaction.operations) {
      applyOperationToDraft(
        state,
        memories,
        operation,
        transaction,
        working.records,
        this.domainRules,
      );
    }
    // A baseline memory is authored canon from the character card, not an
    // episode observed during this chat. Preserve that distinction for the UI,
    // retrieval, backfill and provenance audits.
    for (const [memoryId, memory] of Object.entries(memories)) {
      if (existingMemoryIds.has(memoryId)) continue;
      memory.memory_type = 'canonical';
      memory.status = 'active';
      memory.provenance = {
        authority: 'manual_author',
        source: OPENING_CARD_MEMORY_SOURCE,
      };
    }
    state.revision += 1;
    const invariantIssues = assertRuntimeInvariants(state, memories);
    if (invariantIssues.length > 0) {
      throw new Error(
        `OPENING_BASELINE_INVARIANTS:${invariantIssues
          .map((issue) => issue.code)
          .join(',')}`,
      );
    }
    const checkpointBefore = working.head;
    if (
      !working.checkpoints.some(
        (candidate) =>
          candidate.checkpoint_id === checkpointBefore.checkpoint_id,
      )
    ) {
      working.checkpoints.push(deepClone(checkpointBefore));
    }
    const checkpoint = await createCheckpoint(
      working.instance_id,
      state,
      memories,
    );
    working.head = checkpoint;
    working.checkpoints.push(checkpoint);
    this.compactCheckpoints(working);
    const recordEventId = transaction.event_id || stableId(
      'event_opening_baseline',
      calibration.calibrationId,
    );
    const record: CommitRecord = {
      record_id: stableId('record_opening_baseline', `${calibration.calibrationId}:${checkpoint.revision}`),
      instance_id: working.instance_id,
      transaction_id: transaction.transaction_id,
      proposal_id: transaction.proposal_id,
      status: 'committed',
      revision_before: checkpointBefore.revision,
      revision_after: checkpoint.revision,
      state_hash_before: checkpointBefore.state_hash,
      state_hash_after: checkpoint.state_hash,
      checkpoint_before_id: checkpointBefore.checkpoint_id,
      checkpoint_after_id: checkpoint.checkpoint_id,
      source_message_ids: [...calibration.sourceMessageIds],
      event_ids: transaction.events.length
        ? transaction.events.map((event) => event.event_id)
        : [recordEventId],
      event_types: transaction.events.length
        ? transaction.events.map((event) => event.event_type)
        : ['opening_baseline'],
      event_id: recordEventId,
      event_type: transaction.event_type || 'opening_baseline',
      operations: deepClone(transaction.operations),
      replay: {
        format_version: COMMIT_REPLAY_FORMAT_VERSION,
        kind: 'checkpoint_replace',
        state: deepClone(checkpoint.state),
        memories: deepClone(checkpoint.memories),
      },
      supersedes_record_ids: [],
      recorded_at: checkpoint.created_at,
      decision_authority: 'automatic',
    };
    working.records.push(record);
    this.appendAudit(working, {
      record_type: 'maintenance',
      source_message_ids: [...calibration.sourceMessageIds],
      proposal_id: calibration.proposal.proposal_id,
      event_summary: 'Opening baseline from character card and greeting',
      confidence: report.minimum_confidence,
      validation_issues: [],
      decision: 'applied',
      resulting_revision: checkpoint.revision,
      details: {
        kind: 'opening_baseline',
        calibration_id: calibration.calibrationId,
        parser_version: calibration.parserVersion,
        source_snapshot_hash: calibration.sourceSnapshotHash,
        response_hash: calibration.responseHash,
        operations: transaction.operations.map((operation) => operation.op).join(','),
        opening_memory_count: transaction.operations.filter(
          (operation) => operation.op === 'create_memory',
        ).length,
        character_core_refreshed: Boolean(calibration.characterCore),
        checkpoint_before_id: checkpointBefore.checkpoint_id,
        checkpoint_after_id: checkpoint.checkpoint_id,
      },
    });
    this.assertCommitAllowed(commitGuard);
    assertProtectedSidecar(working);
    await this.storage.save(working, { expectedRevision: aggregate.head.revision });
    return deepClone(working);
  }

  async applyRelationshipEdit(
    instanceId: StableId,
    edit: RelationshipEdit,
    commitGuard: () => boolean = () => true,
  ): Promise<EngineAggregate> {
    const aggregate = await this.storage.load(instanceId);
    if (!aggregate) throw new Error('INSTANCE_NOT_FOUND');
    if (
      edit.baseRevision !== aggregate.head.revision ||
      !edit.draftId.trim() ||
      !edit.reason.trim() ||
      relationshipIssues(edit.relationship).length > 0
    ) {
      throw new Error('RELATIONSHIP_EDITOR_DRAFT_INVALID');
    }
    const working = deepClone(aggregate);
    const checkpointBefore = deepClone(working.head);
    const beforeRelationship = deepClone(working.head.state.relationship);
    const state = deepClone(working.head.state);
    state.relationship = deepClone(edit.relationship);
    state.revision += 1;
    const invariantIssues = assertRuntimeInvariants(
      state,
      working.head.memories,
    );
    if (invariantIssues.length > 0) {
      throw new Error(
        `RELATIONSHIP_EDITOR_INVARIANTS:${invariantIssues
          .map((issue) => issue.code)
          .join(',')}`,
      );
    }
    const checkpoint = await createCheckpoint(
      working.instance_id,
      state,
      working.head.memories,
    );
    if (
      !working.checkpoints.some(
        (candidate) =>
          candidate.checkpoint_id === checkpointBefore.checkpoint_id,
      )
    ) {
      working.checkpoints.push(checkpointBefore);
    }
    working.head = checkpoint;
    working.checkpoints.push(checkpoint);
    this.compactCheckpoints(working);
    const patches = relationshipPatches(beforeRelationship, edit.relationship);
    if (patches.length > 0) {
      const decision: ProtectedDecision = {
        decision_id: stableId('protected_relationship_edit', edit.draftId),
        authority: 'manual_author',
        created_at: checkpoint.created_at,
        created_revision: checkpoint.revision,
        source: 'relationship_editor',
        source_message_ids: [],
        source_content_hashes: {},
        anchor_assistant_message_id: null,
        chronological_index: null,
        status: 'active',
        character_id: state.character_id,
        kind: 'relationship_patch',
        payload: { patches },
      };
      working.protected_decisions = [
        ...(working.protected_decisions ?? []).filter(
          (candidate) => candidate.decision_id !== decision.decision_id,
        ),
        decision,
      ];
    }
    const eventId = stableId('event_relationship_edit', edit.draftId);
    const record: CommitRecord = {
      record_id: stableId('record_relationship_edit', `${eventId}:${checkpoint.revision}`),
      instance_id: working.instance_id,
      transaction_id: stableId('tx_relationship_edit', eventId),
      proposal_id: stableId('proposal_relationship_edit', edit.draftId),
      status: 'committed',
      revision_before: checkpointBefore.revision,
      revision_after: checkpoint.revision,
      state_hash_before: checkpointBefore.state_hash,
      state_hash_after: checkpoint.state_hash,
      checkpoint_before_id: checkpointBefore.checkpoint_id,
      checkpoint_after_id: checkpoint.checkpoint_id,
      source_message_ids: [],
      event_ids: [eventId],
      event_types: ['relationship_editor'],
      event_id: eventId,
      event_type: 'relationship_editor',
      operations: [],
      replay: {
        format_version: COMMIT_REPLAY_FORMAT_VERSION,
        kind: 'relationship_replace',
        relationship: deepClone(checkpoint.state.relationship),
      },
      supersedes_record_ids: [],
      recorded_at: checkpoint.created_at,
      decision_authority: 'manual_author',
    };
    working.records.push(record);
    this.appendAudit(working, {
      record_type: 'relationship_editor',
      source_message_ids: [],
      proposal_id: null,
      event_summary: 'Manual Relationship Model v2 edit',
      confidence: 1,
      validation_issues: [],
      decision: 'applied',
      resulting_revision: checkpoint.revision,
      details: {
        draft_id: edit.draftId,
        reason: edit.reason.trim().slice(0, 500),
        checkpoint_before_id: checkpointBefore.checkpoint_id,
        checkpoint_after_id: checkpoint.checkpoint_id,
        before_hash: await sha256(beforeRelationship ?? null),
        after_hash: await sha256(edit.relationship),
      },
    });
    this.assertCommitAllowed(commitGuard);
    assertProtectedSidecar(working);
    await this.storage.save(working, { expectedRevision: aggregate.head.revision });
    return deepClone(working);
  }

  async rollbackRelationshipToRevision(
    instanceId: StableId,
    targetRevision: number,
    reason: string,
    commitGuard: () => boolean = () => true,
  ): Promise<EngineAggregate> {
    const aggregate = await this.storage.load(instanceId);
    if (!aggregate) throw new Error('INSTANCE_NOT_FOUND');
    if (!Number.isInteger(targetRevision) || targetRevision < 0 || !reason.trim()) {
      throw new Error('RELATIONSHIP_ROLLBACK_INVALID');
    }
    const target = [...aggregate.checkpoints]
      .filter(
        (checkpoint) =>
          checkpoint.revision === targetRevision &&
          checkpoint.state.relationship,
      )
      .sort((left, right) => right.created_at.localeCompare(left.created_at))[0];
    if (!target || target.revision === aggregate.head.revision) {
      throw new Error('RELATIONSHIP_ROLLBACK_TARGET_NOT_FOUND');
    }
    const working = deepClone(aggregate);
    const checkpointBefore = deepClone(working.head);
    const state = deepClone(working.head.state);
    state.relationship = deepClone(target.state.relationship);
    state.revision += 1;
    const invariantIssues = assertRuntimeInvariants(state, working.head.memories);
    if (invariantIssues.length > 0) {
      throw new Error(
        `RELATIONSHIP_ROLLBACK_INVARIANTS:${invariantIssues
          .map((issue) => issue.code)
          .join(',')}`,
      );
    }
    const checkpoint = await createCheckpoint(
      working.instance_id,
      state,
      working.head.memories,
    );
    if (
      !working.checkpoints.some(
        (candidate) => candidate.checkpoint_id === checkpointBefore.checkpoint_id,
      )
    ) {
      working.checkpoints.push(checkpointBefore);
    }
    working.head = checkpoint;
    working.checkpoints.push(checkpoint);
    this.compactCheckpoints(working);
    const revokedDecisionIds: StableId[] = [];
    for (const decision of working.protected_decisions ?? []) {
      if (
        decision.kind === 'relationship_patch' &&
        decision.status === 'active' &&
        decision.created_revision > targetRevision &&
        decision.created_revision <= checkpointBefore.revision
      ) {
        decision.status = 'revoked';
        revokedDecisionIds.push(decision.decision_id);
      }
    }
    const eventId = stableId(
      'event_relationship_rollback',
      `${instanceId}:${targetRevision}:${checkpoint.revision}`,
    );
    const record: CommitRecord = {
      record_id: stableId('record_relationship_rollback', `${eventId}:${checkpoint.revision}`),
      instance_id: working.instance_id,
      transaction_id: stableId('tx_relationship_rollback', eventId),
      proposal_id: stableId('proposal_relationship_rollback', eventId),
      status: 'rolled_back',
      revision_before: checkpointBefore.revision,
      revision_after: checkpoint.revision,
      state_hash_before: checkpointBefore.state_hash,
      state_hash_after: checkpoint.state_hash,
      checkpoint_before_id: checkpointBefore.checkpoint_id,
      checkpoint_after_id: checkpoint.checkpoint_id,
      source_message_ids: [],
      event_ids: [eventId],
      event_types: ['relationship_rollback'],
      event_id: eventId,
      event_type: 'relationship_rollback',
      operations: [],
      replay: {
        format_version: COMMIT_REPLAY_FORMAT_VERSION,
        kind: 'relationship_replace',
        relationship: deepClone(checkpoint.state.relationship),
      },
      supersedes_record_ids: [],
      recorded_at: checkpoint.created_at,
      decision_authority: 'manual_author',
    };
    working.records.push(record);
    this.appendAudit(working, {
      record_type: 'rollback',
      source_message_ids: [],
      proposal_id: null,
      event_summary: `Relationship-only rollback to r${targetRevision}`,
      confidence: 1,
      validation_issues: [],
      decision: 'rolled_back',
      resulting_revision: checkpoint.revision,
      details: {
        scope: 'relationship_only',
        reason: reason.trim().slice(0, 500),
        target_revision: targetRevision,
        revoked_relationship_decisions: revokedDecisionIds.length,
        checkpoint_before_id: checkpointBefore.checkpoint_id,
        checkpoint_after_id: checkpoint.checkpoint_id,
      },
    });
    this.assertCommitAllowed(commitGuard);
    assertProtectedSidecar(working);
    await this.storage.save(working, { expectedRevision: aggregate.head.revision });
    return deepClone(working);
  }

  validateProposal(
    proposal: unknown,
    aggregate: EngineAggregate,
    context: ProposalContext,
  ): ValidationReport {
    return validateEventProposal(
      proposal,
      aggregate,
      context,
      this.domainRules,
    );
  }

  async processProposal(
    instanceId: StableId,
    proposal: unknown,
    context: ProposalContext,
    commitGuard: () => boolean = () => true,
  ): Promise<ProcessResult> {
    // 1.7: разрывы непрерывности — side-channel для UI. Снимаем их на входе,
    // чтобы ни pending-очередь, ни трейсы, ни reducer их не видели (в quote
    // лежит текст чата).
    proposal = withoutContinuityViolations(proposal);
    const aggregate = await this.requireAggregate(instanceId);
    this.assertCommitAllowed(commitGuard);
    if (aggregate.divergent_since_message_id) {
      return {
        status: 'rejected',
        aggregate,
        report: rejectedReport(
          'STATE_DIVERGENT',
          'The chat changed after a commit. Run Repair before processing new events.',
        ),
      };
    }
    let proposalForProcessing = proposal;
    let contextForProcessing = context;
    let report = validateEventProposal(
      proposal,
      aggregate,
      context,
      this.domainRules,
    );
    const operationScopedFailure =
      !report.valid &&
      report.issues.length > 0 &&
      report.issues.every((entry) => entry.operation_id && entry.code !== 'OPERATION_DUPLICATE');
    const staleRevisionOnly = report.issues.length === 1 && report.issues[0]?.code === 'STALE_REVISION';
    const assistantMessageIds = context.expectedAssistantMessageIds ?? [context.expectedAssistantMessageId];
    const canPartition = report.valid || operationScopedFailure || staleRevisionOnly;
    if (canPartition && assistantMessageIds.some((id) => aggregate.processed_message_ids.includes(id))) {
      return {
        status: 'rejected',
        aggregate,
        report: rejectedReport('MESSAGE_REPLAY', 'Source message was already processed.'),
      };
    }
    // Memory Browser supplies a trusted synthetic source pair for a manual action.
    const manualActionTimestamp = /^manual_action_(\d+)$/u.exec(context.expectedAssistantMessageId)?.[1];
    const trustedManualMemoryEdit = manualActionTimestamp !== undefined &&
      context.expectedSourceMessageIds.length === 2 &&
      context.expectedSourceMessageIds[0] === `manual_user_${manualActionTimestamp}`;
    const confidencePartitions = canPartition
      ? partitionProposalByConfidence(
          proposal as EventProposal,
          this.domainRules,
          this.reviewRouting ?? undefined,
          trustedManualMemoryEdit,
        )
      : [];
    if (!context.forceReview && operationScopedFailure && confidencePartitions.length > 1) {
      return this.processConfidencePartitions(
        aggregate,
        proposal as EventProposal,
        context,
        report,
        confidencePartitions,
        commitGuard,
      );
    }
    if (staleRevisionOnly && confidencePartitions.length > 0) {
      const staleProposal = proposal as EventProposal;
      const hasDurablePartition = confidencePartitions.some(({ proposal: partition }) =>
        aggregate.processed_proposal_ids?.includes(partition.proposal_id)
      );
      if (
        hasDurablePartition &&
        !aggregate.processed_proposal_ids?.includes(staleProposal.proposal_id)
      ) {
        proposalForProcessing = {
          ...deepClone(staleProposal),
          base_revision: aggregate.head.revision,
        };
        contextForProcessing = {
          ...deepClone(context),
          expectedBaseRevision: aggregate.head.revision,
        };
        report = validateEventProposal(
          proposalForProcessing,
          aggregate,
          contextForProcessing,
          this.domainRules,
        );
      }
    }
    if (!report.valid || !report.transaction) {
      this.appendAudit(aggregate, {
        record_type: 'validation',
        source_message_ids: [...context.expectedSourceMessageIds],
        proposal_id: this.readProposalId(proposal),
        event_summary: null,
        confidence: null,
        validation_issues: report.issues,
        decision: 'rejected',
        resulting_revision: aggregate.head.revision,
        details: {},
      });
      this.assertCommitAllowed(commitGuard);
      await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
      return { status: 'rejected', aggregate, report };
    }
    const partitions = confidencePartitions;
    if (
      !contextForProcessing.forceReview &&
      partitions.length > 1 &&
      new Set(partitions.map((partition) => partition.band)).size > 1
    ) {
      return this.processConfidencePartitions(
        aggregate,
        proposalForProcessing as EventProposal,
        contextForProcessing,
        report,
        partitions,
        commitGuard,
      );
    }
    // Single effective band here (mixed bands returned above). With routing off
    // this equals report.confidence_band; routing may promote/demote it (S3).
    const effectiveBand = contextForProcessing.forceReview
      ? 'review'
      : partitions[0]?.band ?? report.confidence_band;
    if (effectiveBand === 'reject') {
      this.markMessages(aggregate, assistantMessageIds);
      this.markProcessed(aggregate, report.transaction);
      this.appendAudit(aggregate, {
        record_type: 'validation',
        source_message_ids: report.transaction.source_message_ids,
        proposal_id: report.transaction.proposal_id,
        event_summary: report.transaction.events.map((event) => event.summary).join(' | '),
        confidence: report.minimum_confidence,
        validation_issues: report.issues,
        decision: 'rejected',
        resulting_revision: aggregate.head.revision,
        details: { reason: 'confidence_policy' },
      });
      this.assertCommitAllowed(commitGuard);
      await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
      return { status: 'rejected', aggregate, report };
    }
    if (effectiveBand === 'review') {
      if (!aggregate.pending.some((item) => item.proposal.proposal_id === report.transaction?.proposal_id)) {
        aggregate.pending.push({
          proposal: deepClone(proposalForProcessing as EventProposal),
          context: deepClone(contextForProcessing),
          status: 'awaiting_review',
          issues: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        this.appendAudit(aggregate, {
          record_type: 'review',
          source_message_ids: report.transaction.source_message_ids,
          proposal_id: report.transaction.proposal_id,
          event_summary: report.transaction.events.map((event) => event.summary).join(' | '),
          confidence: report.minimum_confidence,
          validation_issues: [],
          decision: 'waiting_review',
          resulting_revision: aggregate.head.revision,
          details: {},
        });
        this.markMessages(aggregate, assistantMessageIds);
        this.assertCommitAllowed(commitGuard);
        await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
      }
      return { status: 'review', aggregate, report };
    }
    if (report.transaction.operations.length === 0) {
      const committed = await this.commitValidatedSafely(
        aggregate,
        report,
        undefined,
        commitGuard,
      );
      return committed.status === 'committed'
        ? { ...committed, status: 'no_change' }
        : committed;
    }
    return this.commitValidatedSafely(
      aggregate,
      report,
      undefined,
      commitGuard,
    );
  }

  private async processConfidencePartitions(
    aggregate: EngineAggregate,
    originalProposal: EventProposal,
    originalContext: ProposalContext,
    originalReport: ValidationReport,
    partitions: ConfidencePartition[],
    commitGuard: () => boolean,
  ): Promise<ProcessResult> {
    let working = aggregate;
    let lastRecord: CommitRecord | undefined;
    let committed = false;
    let waitingReview = false;
    let validationRejected = false;
    const order = { auto_commit: 0, review: 1, reject: 2 } as const;
    const ordered = [...partitions].sort(
      (left, right) => order[left.band] - order[right.band],
    );

    for (const partition of ordered) {
      const proposalId = partition.proposal.proposal_id;
      const alreadyCommitted =
        working.processed_proposal_ids?.includes(proposalId) ||
        working.records.some(
          (record) =>
            record.status !== 'superseded' &&
            record.proposal_id === proposalId,
        );
      const alreadyPending = working.pending.some(
        (pending) => pending.proposal.proposal_id === proposalId,
      );
      if (alreadyCommitted) {
        committed ||= partition.band === 'auto_commit';
        continue;
      }
      if (alreadyPending) {
        waitingReview = true;
        continue;
      }

      const rebasedProposal: EventProposal = {
        ...deepClone(partition.proposal),
        base_revision: working.head.revision,
      };
      const partitionContext: ProposalContext = {
        ...deepClone(originalContext),
        expectedBaseRevision: working.head.revision,
        // The original interaction is marked processed once all partitions
        // are durably recorded. Subcommits must not block sibling partitions.
        expectedAssistantMessageIds: [],
      };
      const report = validateEventProposal(
        rebasedProposal,
        working,
        partitionContext,
        this.domainRules,
      );
      if (!report.valid || !report.transaction) {
        validationRejected = true;
        this.appendAudit(working, {
          record_type: 'validation',
          source_message_ids: rebasedProposal.source_message_ids,
          proposal_id: proposalId,
          event_summary: rebasedProposal.events.map((event) => event.summary).join(' | ') || null,
          confidence: partition.minimumConfidence,
          validation_issues: report.issues,
          decision: 'rejected',
          resulting_revision: working.head.revision,
          details: {
            partitioned: true,
            reason: 'partition_validation',
            diagnostic_code: 'VALIDATION_UNIT_REJECTED',
            unit_id: proposalId,
          },
        });
        continue;
      }

      if (partition.band === 'auto_commit') {
        const result = await this.commitValidatedSafely(
          working,
          report,
          undefined,
          commitGuard,
        );
        working = result.aggregate;
        if (result.status === 'committed') {
          committed = true;
          lastRecord = result.record;
        } else {
          throw new Error(
            result.report.issues[0]?.code ?? 'PARTITION_COMMIT_FAILED',
          );
        }
        continue;
      }

      if (partition.band === 'review') {
        const timestamp = new Date().toISOString();
        working.pending.push({
          proposal: rebasedProposal,
          context: partitionContext,
          status: 'awaiting_review',
          issues: [],
          created_at: timestamp,
          updated_at: timestamp,
        });
        this.appendAudit(working, {
          record_type: 'review',
          source_message_ids: rebasedProposal.source_message_ids,
          proposal_id: proposalId,
          event_summary: rebasedProposal.events.map((event) => event.summary).join(' | ') || null,
          confidence: partition.minimumConfidence,
          validation_issues: [],
          decision: 'waiting_review',
          resulting_revision: working.head.revision,
          details: { partitioned: true },
        });
        waitingReview = true;
        continue;
      }

      this.markProcessed(working, rebasedProposal);
      this.appendAudit(working, {
        record_type: 'validation',
        source_message_ids: rebasedProposal.source_message_ids,
        proposal_id: proposalId,
        event_summary: rebasedProposal.events.map((event) => event.summary).join(' | ') || null,
        confidence: partition.minimumConfidence,
        validation_issues: [],
        decision: 'rejected',
        resulting_revision: working.head.revision,
        details: { partitioned: true, reason: 'confidence_policy' },
      });
    }

    this.markMessages(
      working,
      originalContext.expectedAssistantMessageIds ?? [originalContext.expectedAssistantMessageId],
    );
    this.markProcessed(working, originalProposal);
    if (committed && validationRejected) {
      this.appendAudit(working, {
        record_type: 'commit',
        source_message_ids: originalProposal.source_message_ids,
        proposal_id: originalProposal.proposal_id,
        event_summary: null,
        confidence: originalReport.minimum_confidence,
        validation_issues: [],
        decision: 'committed',
        resulting_revision: working.head.revision,
        details: {
          diagnostic_code: 'COMMIT_PARTIAL',
          rejected_validation_unit: true,
        },
      });
    }
    this.assertCommitAllowed(commitGuard);
    await this.storage.save(working, { expectedRevision: working.head.revision });

    return {
      status: committed && validationRejected
        ? 'partially_committed'
        : waitingReview
          ? 'review'
          : committed
            ? 'committed'
            : 'rejected',
      aggregate: working,
      report: originalReport,
      ...(lastRecord ? { record: lastRecord } : {}),
    };
  }

  async approvePending(
    instanceId: StableId,
    proposalId: StableId,
    selectedOperationIds?: StableId[],
    commitGuard: () => boolean = () => true,
  ): Promise<ProcessResult> {
    const aggregate = await this.requireAggregate(instanceId);
    const pending = aggregate.pending.find(
      (item) => item.proposal.proposal_id === proposalId,
    );
    if (!pending) {
      return {
        status: 'rejected',
        aggregate,
        report: rejectedReport('PENDING_NOT_FOUND', 'Pending proposal does not exist.'),
      };
    }
    const selected = selectedOperationIds
      ? new Set(selectedOperationIds)
      : null;
    const reviewedProposal: EventProposal = {
      ...deepClone(pending.proposal),
      events: pending.proposal.events.map((event) => ({
        ...event,
        confidence: 1,
      })),
      operations: pending.proposal.operations
        .filter((operation) => !selected || selected.has(operation.operation_id))
        .map((operation) => ({ ...operation, confidence: 1 }) as Operation),
    };
    const report = validateEventProposal(
      reviewedProposal,
      aggregate,
      pending.context,
      this.domainRules,
    );
    if (!report.valid || !report.transaction) {
      pending.status = report.issues.some(
        (item) => item.code === 'STALE_REVISION',
      )
        ? 'stale'
        : 'commit_failed';
      pending.issues = deepClone(report.issues);
      pending.updated_at = new Date().toISOString();
      this.appendAudit(aggregate, {
        record_type: 'review',
        source_message_ids: pending.context.expectedSourceMessageIds,
        proposal_id: pending.proposal.proposal_id,
        event_summary: pending.proposal.events.map((event) => event.summary).join(' | ') || null,
        confidence: null,
        validation_issues: report.issues,
        decision: 'failed',
        resulting_revision: aggregate.head.revision,
        details: { pending_status: pending.status },
      });
      this.assertCommitAllowed(commitGuard);
      await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
      return { status: 'rejected', aggregate, report };
    }
    pending.status = 'approved';
    pending.updated_at = new Date().toISOString();
    return this.commitValidatedSafely(
      aggregate,
      report,
      pending,
      commitGuard,
      {
        authority: 'user_confirmed',
        ...(pending.context.sourceContentHashes
          ? { sourceContentHashes: pending.context.sourceContentHashes }
          : {}),
        ...(pending.context.chronologicalIndex !== undefined
          ? { chronologicalIndex: pending.context.chronologicalIndex }
          : {}),
      },
    );
  }

  async rejectPending(
    instanceId: StableId,
    proposalId: StableId,
    commitGuard: () => boolean = () => true,
  ): Promise<EngineAggregate> {
    const aggregate = await this.requireAggregate(instanceId);
    const pending = aggregate.pending.find(
      (item) => item.proposal.proposal_id === proposalId,
    );
    if (pending) {
      const assistantSources = pending.context.expectedAssistantMessageIds ?? [pending.context.expectedAssistantMessageId];
      for (const source of assistantSources) {
        if (source && !aggregate.processed_message_ids.includes(source)) {
          aggregate.processed_message_ids.push(source);
        }
      }
      this.recordRejectedProposal(aggregate, pending);
      this.appendAudit(aggregate, {
        record_type: 'review',
        source_message_ids: pending.context.expectedSourceMessageIds,
        proposal_id: pending.proposal.proposal_id,
        event_summary: pending.proposal.events.map((event) => event.summary).join(' | ') || null,
        confidence: null,
        validation_issues: pending.issues,
        decision: 'rejected',
        resulting_revision: aggregate.head.revision,
        details: { action: 'manual_reject' },
      });
      aggregate.processed_proposal_ids ??= [];
      if (
        !aggregate.processed_proposal_ids.includes(
          pending.proposal.proposal_id,
        )
      ) {
        aggregate.processed_proposal_ids.push(
          pending.proposal.proposal_id,
        );
      }
      aggregate.processed_event_ids ??= [];
      for (const event of pending.proposal.events) {
        if (!aggregate.processed_event_ids.includes(event.event_id)) {
          aggregate.processed_event_ids.push(event.event_id);
        }
      }
      aggregate.pending = aggregate.pending.filter(
        (item) => item.proposal.proposal_id !== proposalId,
      );
      this.assertCommitAllowed(commitGuard);
      await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
    }
    return aggregate;
  }

  async skipMessage(
    instanceId: StableId,
    messageId: StableId,
    commitGuard: () => boolean = () => true,
  ): Promise<EngineAggregate> {
    return this.skipMessages(instanceId, [messageId], commitGuard);
  }

  async skipMessages(
    instanceId: StableId,
    messageIds: StableId[],
    commitGuard: () => boolean = () => true,
  ): Promise<EngineAggregate> {
    const aggregate = await this.requireAggregate(instanceId);
    let changed = false;
    for (const messageId of messageIds) {
      if (!aggregate.processed_message_ids.includes(messageId)) {
        aggregate.processed_message_ids.push(messageId);
        changed = true;
      }
    }
    if (changed) {
      this.assertCommitAllowed(commitGuard);
      await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
    }
    return aggregate;
  }

  async rollbackTo(
    instanceId: StableId,
    recordId: StableId,
    commitGuard: () => boolean = () => true,
  ): Promise<RollbackResult> {
    const aggregate = await this.requireAggregate(instanceId);
    const target = aggregate.records.find((record) => record.record_id === recordId);
    if (!target || target.status !== 'committed') {
      throw new Error('ROLLBACK_TARGET_NOT_FOUND');
    }
    const before = await this.reconstructBeforeRecord(aggregate, target);
    const affected = aggregate.records.filter(
      (record) =>
        record.status === 'committed' &&
        record.revision_after >= target.revision_after,
    );
    const current = aggregate.head;
    const restoredState = deepClone(before.state);
    restoredState.revision = current.revision + 1;
    restoredState.last_processed_message_id = before.state.last_processed_message_id;
    const restored = await createCheckpoint(
      instanceId,
      restoredState,
      before.memories,
    );
    for (const record of affected) {
      record.status = 'superseded';
    }
    for (const decision of aggregate.protected_decisions ?? []) {
      if (
        decision.status === 'active' &&
        decision.created_revision >= target.revision_after
      ) {
        decision.status = 'revoked';
      }
    }
    const rollbackRecord: CommitRecord = {
      record_id: stableId('record_rollback', `${target.record_id}_${restored.revision}`),
      instance_id: instanceId,
      transaction_id: stableId('tx_rollback', `${target.transaction_id}_${restored.revision}`),
      proposal_id: stableId('rollback', target.proposal_id),
      status: 'rolled_back',
      revision_before: current.revision,
      revision_after: restored.revision,
      state_hash_before: current.state_hash,
      state_hash_after: restored.state_hash,
      checkpoint_before_id: current.checkpoint_id,
      checkpoint_after_id: restored.checkpoint_id,
      source_message_ids: [...target.source_message_ids],
      event_id: stableId('event_rollback', target.event_id),
      event_type: 'rollback',
      operations: [],
      replay: {
        format_version: COMMIT_REPLAY_FORMAT_VERSION,
        kind: 'checkpoint_replace',
        state: deepClone(restored.state),
        memories: deepClone(restored.memories),
      },
      supersedes_record_ids: affected.map((record) => record.record_id),
      recorded_at: new Date().toISOString(),
    };
    const affectedMessages = new Set(
      affected.flatMap((record) => record.source_message_ids),
    );
    aggregate.processed_message_ids = aggregate.processed_message_ids.filter(
      (messageId) => !affectedMessages.has(messageId),
    );
    aggregate.head = restored;
    aggregate.checkpoints.push(restored);
    this.compactCheckpoints(aggregate);
    aggregate.records.push(rollbackRecord);
    const affectedProposalIds = new Set(
      affected.map((record) => record.proposal_id),
    );
    const affectedEventIds = new Set(
      affected.flatMap(
        (record) => record.event_ids ?? [record.event_id],
      ),
    );
    aggregate.processed_proposal_ids = (
      aggregate.processed_proposal_ids ?? []
    ).filter((proposalId) => !affectedProposalIds.has(proposalId));
    aggregate.processed_event_ids = (
      aggregate.processed_event_ids ?? []
    ).filter((eventId) => !affectedEventIds.has(eventId));
    aggregate.pending = [];
    aggregate.divergent_since_message_id = null;
    this.appendAudit(aggregate, {
      record_type: 'rollback',
      source_message_ids: rollbackRecord.source_message_ids,
      proposal_id: rollbackRecord.proposal_id,
      event_summary: `Rollback ${target.event_type}`,
      confidence: null,
      validation_issues: [],
      decision: 'rolled_back',
      resulting_revision: restored.revision,
      details: { superseded_records: affected.length },
    });
    this.assertCommitAllowed(commitGuard);
    await this.storage.save(aggregate, { expectedRevision: current.revision });
    return { aggregate, record: rollbackRecord };
  }

  private async replayRecord(
    beforeState: RuntimeState,
    beforeMemories: Record<StableId, MemoryEntry>,
    record: CommitRecord,
    prior: CommitRecord[],
  ): Promise<{ state: RuntimeState; memories: Record<StableId, MemoryEntry>; stateHash: string }> {
    if (
      record.revision_before !== beforeState.revision ||
      record.revision_after <= record.revision_before
    ) {
      throw new Error(`REPLAY_REVISION_GAP:${record.record_id}`);
    }
    const beforeHash = await sha256({ state: beforeState, memories: beforeMemories });
    if (beforeHash !== record.state_hash_before) {
      throw new Error(`REPLAY_BEFORE_HASH_MISMATCH:${record.record_id}`);
    }
    const replay = record.replay;
    if (replay && replay.format_version !== COMMIT_REPLAY_FORMAT_VERSION) {
      throw new Error(`REPLAY_FORMAT_UNSUPPORTED:${record.record_id}`);
    }

    let state: RuntimeState;
    let memories: Record<StableId, MemoryEntry>;
    if (!replay || replay.kind === 'operations') {
      const events = (record.event_ids ?? [record.event_id]).map(
        (eventId, index) => ({
          event_id: eventId,
          event_type: record.event_types?.[index] ?? record.event_type,
          summary: record.event_type,
          witnesses: [beforeState.character_id],
          confidence: 1,
        }),
      );
      const reduced = applyTransaction(
        beforeState,
        beforeMemories,
        {
          schema_version: SCHEMA_VERSION,
          transaction_id: record.transaction_id,
          proposal_id: record.proposal_id,
          character_id: beforeState.character_id,
          base_revision: beforeState.revision,
          source_message_id:
            record.source_message_ids.at(-1) ?? 'message_unknown',
          source_message_ids: record.source_message_ids,
          events,
          event_id: record.event_id,
          event_type: record.event_type,
          policy: 'all_or_nothing',
          operations: record.operations,
          created_at: record.recorded_at,
        },
        this.relationshipConfig,
        prior,
        this.domainRules,
      );
      state = reduced.state;
      memories = reduced.memories;
    } else if (replay.kind === 'relationship_replace') {
      state = deepClone(beforeState);
      state.relationship = deepClone(replay.relationship);
      state.revision = record.revision_after;
      memories = deepClone(beforeMemories);
    } else if (replay.kind === 'memory_updates') {
      state = deepClone(beforeState);
      state.revision = record.revision_after;
      memories = deepClone(beforeMemories);
      for (const [memoryId, memory] of Object.entries(replay.updates)) {
        if (memory === null) delete memories[memoryId];
        else memories[memoryId] = deepClone(memory);
      }
    } else {
      state = deepClone(replay.state);
      memories = deepClone(replay.memories);
    }
    if (state.revision !== record.revision_after) {
      throw new Error(`REPLAY_RESULT_REVISION_MISMATCH:${record.record_id}`);
    }
    const invariantIssues = assertRuntimeInvariants(state, memories);
    if (invariantIssues.length > 0) {
      throw new Error(`REPLAY_INVARIANTS_FAILED:${record.record_id}:${invariantIssues[0]!.code}`);
    }
    const stateHash = await sha256({ state, memories });
    if (stateHash !== record.state_hash_after) {
      throw new Error(`REPLAY_AFTER_HASH_MISMATCH:${record.record_id}`);
    }
    return { state, memories, stateHash };
  }

  private async reconstructBeforeRecord(
    aggregate: EngineAggregate,
    target: CommitRecord,
  ): Promise<Checkpoint> {
    const base = [...aggregate.checkpoints]
      .filter((checkpoint) => checkpoint.revision <= target.revision_before)
      .sort((left, right) => right.revision - left.revision)[0];
    if (!base) {
      throw new Error('ROLLBACK_CHECKPOINT_NOT_FOUND');
    }
    let state = deepClone(base.state);
    let memories = deepClone(base.memories);
    let stateHash = await sha256({ state, memories });
    if (stateHash !== base.state_hash) {
      throw new Error('ROLLBACK_BASE_HASH_MISMATCH');
    }
    const replayed: CommitRecord[] = aggregate.records
      .filter(
        (record) =>
          record.status !== 'rejected' &&
          record.revision_after > base.revision &&
          record.revision_after <= target.revision_before,
      )
      .sort((left, right) => left.revision_after - right.revision_after);
    const prior: CommitRecord[] = aggregate.records.filter(
      (record) =>
        record.status !== 'rejected' &&
        record.revision_after <= base.revision,
    );
    for (const record of replayed) {
      const replayResult = await this.replayRecord(
        state,
        memories,
        record,
        prior,
      );
      state = replayResult.state;
      memories = replayResult.memories;
      stateHash = replayResult.stateHash;
      prior.push(record);
    }
    if (
      state.revision !== target.revision_before ||
      stateHash !== target.state_hash_before
    ) {
      throw new Error(`REPLAY_TARGET_MISMATCH:${target.record_id}`);
    }
    return {
      checkpoint_id: stableId(
        'cp_reconstructed',
        `${aggregate.instance_id}_${target.record_id}`,
      ),
      instance_id: aggregate.instance_id,
      revision: target.revision_before,
      state,
      memories,
      state_hash: stateHash,
      created_at: new Date().toISOString(),
    };
  }

  /** Reconstructs the exact committed head associated with a processed message. */
  async inspectAtMessage(
    aggregate: EngineAggregate,
    messageId: StableId,
  ): Promise<Checkpoint | null> {
    const target = aggregate.records
      .filter(
        (record) =>
          record.status === 'committed' &&
          record.source_message_ids.includes(messageId),
      )
      .sort((left, right) => right.revision_after - left.revision_after)[0];
    if (!target) return null;
    const before = await this.reconstructBeforeRecord(aggregate, target);
    const replayed = await this.replayRecord(
      before.state,
      before.memories,
      target,
      aggregate.records.filter(
        (record) =>
          record.status === 'committed' &&
          record.revision_after < target.revision_after,
      ),
    );
    return {
      checkpoint_id: target.checkpoint_after_id,
      instance_id: aggregate.instance_id,
      revision: target.revision_after,
      state: replayed.state,
      memories: replayed.memories,
      state_hash: replayed.stateHash,
      created_at: target.recorded_at,
    };
  }

  async markDivergent(
    instanceId: StableId,
    messageId: StableId,
  ): Promise<EngineAggregate> {
    const aggregate = await this.requireAggregate(instanceId);
    aggregate.divergent_since_message_id ??= messageId;
    await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
    return aggregate;
  }

  async repair(
    instanceId: StableId,
    commitGuard: () => boolean = () => true,
  ): Promise<EngineAggregate> {
    const aggregate = await this.requireAggregate(instanceId);
    const divergentId = aggregate.divergent_since_message_id;
    if (!divergentId) {
      return aggregate;
    }
    const affected = aggregate.records.find(
      (record) =>
        record.status === 'committed' &&
        record.source_message_ids.includes(divergentId),
    );
    if (!affected) {
      aggregate.divergent_since_message_id = null;
      this.assertCommitAllowed(commitGuard);
      await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
      return aggregate;
    }
    return (
      await this.rollbackTo(
        instanceId,
        affected.record_id,
        commitGuard,
      )
    ).aggregate;
  }

  async commitMemoryMaintenance(
    instanceId: StableId,
    updates: Record<StableId, MemoryEntry | null>,
    reason: string,
    commitGuard: () => boolean = () => true,
  ): Promise<{ aggregate: EngineAggregate; record: CommitRecord }> {
    const source = await this.requireAggregate(instanceId);
    const working = deepClone(source);
    const before = working.head;
    const memories = deepClone(before.memories);
    const entries = Object.entries(updates);
    if (!entries.length || entries.length > 1_000) {
      throw new Error('MEMORY_MAINTENANCE_UPDATE_COUNT_INVALID');
    }
    for (const [memoryId, memory] of entries) {
      if (memory === null) {
        delete memories[memoryId];
        continue;
      }
      if (
        memory.memory_id !== memoryId ||
        memory.character_id !== before.state.character_id
      ) {
        throw new Error('MEMORY_MAINTENANCE_SCOPE_INVALID');
      }
      memories[memoryId] = deepClone(memory);
    }
    const state = deepClone(before.state);
    state.revision += 1;
    const invariantIssues = assertRuntimeInvariants(state, memories);
    if (invariantIssues.length > 0) {
      throw new Error(
        `MEMORY_MAINTENANCE_INVARIANTS:${invariantIssues
          .map((issue) => issue.code)
          .join(',')}`,
      );
    }
    const after = await createCheckpoint(instanceId, state, memories);
    const timestamp = new Date().toISOString();
    const eventId = stableId(
      'event_memory_maintenance',
      `${instanceId}:${after.revision}:${reason}`,
    );
    const record: CommitRecord = {
      record_id: stableId('record_memory_maintenance', `${eventId}:${after.revision}`),
      instance_id: instanceId,
      transaction_id: stableId('tx_memory_maintenance', eventId),
      proposal_id: stableId('proposal_memory_maintenance', eventId),
      status: 'committed',
      revision_before: before.revision,
      revision_after: after.revision,
      state_hash_before: before.state_hash,
      state_hash_after: after.state_hash,
      checkpoint_before_id: before.checkpoint_id,
      checkpoint_after_id: after.checkpoint_id,
      source_message_ids: [],
      event_ids: [eventId],
      event_types: ['memory_maintenance'],
      event_id: eventId,
      event_type: 'memory_maintenance',
      operations: [],
      replay: {
        format_version: COMMIT_REPLAY_FORMAT_VERSION,
        kind: 'memory_updates',
        updates: deepClone(updates),
      },
      supersedes_record_ids: [],
      recorded_at: timestamp,
    };
    working.head = after;
    working.checkpoints.push(after);
    working.records.push(record);
    record.decision_authority = 'manual_author';
    working.protected_decisions ??= [];
    for (const [memoryId, memory] of entries) {
      const decisionId = stableId(
        'protected_memory_maintenance',
        `${record.record_id}:${memoryId}`,
      );
      const base = {
        decision_id: decisionId,
        authority: 'manual_author' as const,
        created_at: timestamp,
        created_revision: after.revision,
        source: 'memory_maintenance' as const,
        source_message_ids: [] as StableId[],
        source_content_hashes: {} as Record<StableId, string>,
        anchor_assistant_message_id: null,
        chronological_index: null,
        status: 'active' as const,
        character_id: after.state.character_id,
      };
      const previous = before.memories[memoryId];
      let decision: ProtectedDecision;
      if (memory === null) {
        decision = { ...base, kind: 'memory_patch', payload: { memory_id: memoryId, deleted: true } };
      } else if (!previous) {
        decision = { ...base, kind: 'memory_snapshot', payload: { memory: deepClone(memory) } };
      } else {
        const fields: NonNullable<ProtectedMemoryPatch['payload']['fields']> = {};
        for (const field of [
          'status', 'retention', 'alias_terms', 'superseded_by',
          'supersedes', 'consequence', 'recall_cues',
        ] as const) {
          if (JSON.stringify(previous[field]) !== JSON.stringify(memory[field])) {
            Object.assign(fields, { [field]: deepClone(memory[field]) });
          }
        }
        if (Object.keys(fields).length === 0) continue;
        decision = {
          ...base,
          kind: 'memory_patch',
          payload: { memory_id: memoryId, fields },
        };
      }
      working.protected_decisions = working.protected_decisions.filter(
        (candidate) => candidate.decision_id !== decisionId,
      );
      working.protected_decisions.push(decision);
    }
    this.appendAudit(working, {
      record_type: 'maintenance',
      source_message_ids: [],
      proposal_id: record.proposal_id,
      event_summary: reason.slice(0, 500),
      confidence: 1,
      validation_issues: [],
      decision: 'applied',
      resulting_revision: after.revision,
      details: { memory_update_count: entries.length },
    });
    this.compactCheckpoints(working);
    this.assertCommitAllowed(commitGuard);
    assertProtectedSidecar(working);
    await this.storage.save(working, { expectedRevision: before.revision });
    return { aggregate: working, record };
  }

  renderPrompt(
    aggregate: EngineAggregate,
    query = '',
    budget?: PromptBudgetConfig,
    selectedMemories?: MemoryEntry[],
  ): PromptRenderResult {
    return renderPromptState(
      aggregate.character_core,
      aggregate.head.state,
      aggregate.head.memories,
      this.relationshipConfig,
      query,
      budget,
      selectedMemories,
    );
  }

  projectPrompt(
    aggregate: EngineAggregate,
    query = '',
    budget?: PromptBudgetConfig,
    selectedMemories?: MemoryEntry[],
  ) {
    return projectPromptState(
      aggregate.character_core,
      aggregate.head.state,
      aggregate.head.memories,
      this.relationshipConfig,
      query,
      budget,
      selectedMemories,
    );
  }

  async exportBundle(instanceId: StableId): Promise<ExportBundle> {
    const aggregate = await this.requireAggregate(instanceId);
    const payload = deepClone(aggregate);
    return {
      format: 'character-engine-export',
      format_version: EXPORT_FORMAT_VERSION,
      exported_at: new Date().toISOString(),
      payload,
      payload_hash: await sha256(payload),
    };
  }

  private async saveVerifiedPreRestoreBackup(
    existing: EngineAggregate,
  ): Promise<StableId> {
    if (!this.storage.saveVerifiedBackup || !this.storage.loadBackup) {
      throw new Error('IMPORT_VERIFIED_BACKUP_UNAVAILABLE');
    }
    const expectedHash = await sha256(existing);
    const backupId = await this.storage.saveVerifiedBackup(
      existing.instance_id,
      deepClone(existing),
    );
    const verified = await this.storage.loadBackup(backupId);
    if (
      !verified ||
      verified.instance_id !== existing.instance_id ||
      await sha256(verified) !== expectedHash
    ) {
      throw new Error('IMPORT_PRE_RESTORE_BACKUP_VERIFY_FAILED');
    }
    return backupId;
  }

  private async prepareMonotonicRestore(
    existing: EngineAggregate,
    imported: EngineAggregate,
    backupId: StableId,
    sourcePayloadHash: string,
  ): Promise<EngineAggregate> {
    const working = deepClone(existing);
    const before = deepClone(existing.head);
    const sourceRevision = imported.head.revision;
    const state = deepClone(imported.head.state);
    state.revision = Math.max(before.revision, sourceRevision) + 1;
    const after = await createCheckpoint(
      working.instance_id,
      state,
      imported.head.memories,
    );
    const supersededRecordIds: StableId[] = [];
    for (const record of working.records) {
      if (record.status === 'committed') {
        record.status = 'superseded';
        supersededRecordIds.push(record.record_id);
      }
    }
    const eventId = stableId(
      'event_restore',
      `${working.instance_id}:${after.revision}:${sourcePayloadHash}`,
    );
    const restoreRecord: CommitRecord = {
      record_id: stableId('record_restore', `${eventId}:${after.revision}`),
      instance_id: working.instance_id,
      transaction_id: stableId('tx_restore', eventId),
      proposal_id: stableId('proposal_restore', sourcePayloadHash),
      status: 'committed',
      revision_before: before.revision,
      revision_after: after.revision,
      state_hash_before: before.state_hash,
      state_hash_after: after.state_hash,
      checkpoint_before_id: before.checkpoint_id,
      checkpoint_after_id: after.checkpoint_id,
      source_message_ids: [],
      event_ids: [eventId],
      event_types: ['restore'],
      event_id: eventId,
      event_type: 'restore',
      operations: [],
      replay: {
        format_version: COMMIT_REPLAY_FORMAT_VERSION,
        kind: 'checkpoint_replace',
        state: deepClone(after.state),
        memories: deepClone(after.memories),
      },
      supersedes_record_ids: supersededRecordIds,
      recorded_at: after.created_at,
      decision_authority: 'user_confirmed',
    };
    working.character_core = deepClone(imported.character_core);
    working.head = after;
    if (!working.checkpoints.some(
      (checkpoint) => checkpoint.checkpoint_id === before.checkpoint_id,
    )) {
      working.checkpoints.push(before);
    }
    working.checkpoints.push(after);
    this.compactCheckpoints(working);
    working.records.push(restoreRecord);
    working.pending = [];
    working.processed_message_ids = [...imported.processed_message_ids];
    working.processed_proposal_ids = [...(imported.processed_proposal_ids ?? [])];
    working.processed_event_ids = [...(imported.processed_event_ids ?? [])];
    working.divergent_since_message_id = imported.divergent_since_message_id;
    working.protected_decisions = deepClone(imported.protected_decisions ?? []);
    working.recall_telemetry = deepClone(imported.recall_telemetry ?? {});
    if (imported.bound_chat_id === undefined) {
      delete working.bound_chat_id;
    } else {
      working.bound_chat_id = imported.bound_chat_id;
    }
    this.appendAudit(working, {
      record_type: 'import',
      source_message_ids: [],
      proposal_id: restoreRecord.proposal_id,
      event_summary: 'Verified monotonic restore',
      confidence: 1,
      validation_issues: [],
      decision: 'imported',
      resulting_revision: after.revision,
      details: {
        mode: 'restore',
        source_revision: sourceRevision,
        source_state_hash: imported.head.state_hash,
        source_payload_hash: sourcePayloadHash,
        pre_restore_backup_id: backupId,
        displaced_revision: before.revision,
        displaced_state_hash: before.state_hash,
        pending_entries_dropped: imported.pending.length,
      },
    });
    assertProtectedSidecar(working);
    return working;
  }

  async importBundle(
    input: unknown,
    options: ImportBundleOptions = {},
  ): Promise<EngineAggregate> {
    assertExportEnvelope(input);
    const bundle = input;
    if (
      bundle.format !== 'character-engine-export' ||
      !['1.0.0', '1.2.0', '2.0.0', EXPORT_FORMAT_VERSION].includes(bundle.format_version)
    ) {
      throw new Error('EXPORT_FORMAT_UNSUPPORTED');
    }
    if (
      bundle.payload.checkpoints.length > 1_000 ||
      bundle.payload.records.length > 2_000 ||
      bundle.payload.pending.length > 100 ||
      Object.keys(bundle.payload.head.memories).length > 10_000
    ) {
      throw new Error('EXPORT_LIMIT_EXCEEDED');
    }
    const actualHash = await sha256(bundle.payload);
    if (actualHash !== bundle.payload_hash) {
      throw new Error('EXPORT_HASH_MISMATCH');
    }
    const protectedIssues = protectedDecisionIssues(
      bundle.payload.protected_decisions,
      bundle.payload.head.state.character_id,
    );
    if (protectedIssues.length > 0) {
      throw new Error(`EXPORT_PROTECTED_DECISIONS_INVALID:${protectedIssues[0]}`);
    }
    const headHash = await sha256({
      state: bundle.payload.head.state,
      memories: bundle.payload.head.memories,
    });
    if (headHash !== bundle.payload.head.state_hash) {
      throw new Error('EXPORT_HEAD_HASH_MISMATCH');
    }
    if (
      bundle.payload.head.instance_id !== bundle.payload.instance_id ||
      bundle.payload.checkpoints.some(
        (checkpoint) => checkpoint.instance_id !== bundle.payload.instance_id,
      ) ||
      bundle.payload.records.some(
        (record) => record.instance_id !== bundle.payload.instance_id,
      )
    ) {
      throw new Error('EXPORT_INSTANCE_SCOPE_MISMATCH');
    }
    for (const checkpoint of bundle.payload.checkpoints) {
      const checkpointHash = await sha256({
        state: checkpoint.state,
        memories: checkpoint.memories,
      });
      if (checkpointHash !== checkpoint.state_hash) {
        throw new Error('EXPORT_CHECKPOINT_HASH_MISMATCH');
      }
    }
    const needsRelationshipUpgrade =
      bundle.payload.head.state.relationship.model_version !== RELATIONSHIP_MODEL_VERSION ||
      bundle.payload.head.state.schema_version !== SCHEMA_VERSION ||
      bundle.payload.character_core.schema_version !== SCHEMA_VERSION ||
      bundle.payload.checkpoints.some(
        (checkpoint) =>
          checkpoint.state.relationship.model_version !== RELATIONSHIP_MODEL_VERSION ||
          checkpoint.state.schema_version !== SCHEMA_VERSION,
      );
    if (needsRelationshipUpgrade) {
      await this.storage.saveBackup?.(
        bundle.payload.instance_id,
        deepClone(bundle.payload),
      );
    }
    let imported: EngineAggregate;
    try {
      imported = needsRelationshipUpgrade
        ? await upgradeAggregateRelationshipState(deepClone(bundle.payload))
        : deepClone(bundle.payload);
    } catch (error) {
      if (error instanceof Error && error.message === 'RELATIONSHIP_V2_REQUIRED') {
        throw new Error(
          'RELATIONSHIP_V2_REQUIRED_OPEN_PREVIOUS_VERSION_AND_RUN_RELATIONSHIP_SCAN',
        );
      }
      throw error;
    }
    for (const checkpoint of imported.checkpoints) {
      if (assertRuntimeInvariants(checkpoint.state, checkpoint.memories).length > 0) {
        throw new Error('EXPORT_CHECKPOINT_INVARIANTS_FAILED');
      }
    }
    if (
      bundle.payload.pending.some(
        (pending) =>
          !pending.context ||
          !pending.status ||
          pending.context.expectedCharacterId !==
            imported.head.state.character_id,
      )
    ) {
      throw new Error('EXPORT_PENDING_INVALID');
    }
    const issues = assertRuntimeInvariants(
      imported.head.state,
      imported.head.memories,
    );
    if (issues.length > 0) {
      throw new Error('EXPORT_INVARIANTS_FAILED');
    }
    for (const record of imported.records) {
      const replay = record.replay;
      if (
        bundle.format_version === EXPORT_FORMAT_VERSION &&
        record.status !== 'rejected' &&
        record.revision_after > record.revision_before &&
        !replay
      ) {
        throw new Error('EXPORT_REPLAY_PAYLOAD_MISSING');
      }
      if (replay?.kind === 'relationship_replace' && relationshipIssues(
        replay.relationship,
      ).length > 0) {
        throw new Error('EXPORT_REPLAY_RELATIONSHIP_INVALID');
      }
      if (replay?.kind === 'memory_updates') {
        for (const [memoryId, memory] of Object.entries(replay.updates)) {
          if (
            memory !== null &&
            (memory.memory_id !== memoryId ||
              memory.character_id !== imported.head.state.character_id)
          ) {
            throw new Error('EXPORT_REPLAY_MEMORY_INVALID');
          }
        }
      }
      if (replay?.kind === 'checkpoint_replace') {
        if (
          replay.state.revision !== record.revision_after ||
          assertRuntimeInvariants(replay.state, replay.memories).length > 0 ||
          await sha256({ state: replay.state, memories: replay.memories }) !==
            record.state_hash_after
        ) {
          throw new Error('EXPORT_REPLAY_CHECKPOINT_INVALID');
        }
      }
    }
    const mode = options.mode ?? 'clone';
    if (bundle.format_version === '1.0.0') {
      for (const pending of imported.pending) {
        const legacy = pending.proposal as EventProposal & {
          event?: EventProposal['events'][number];
        };
        if (!Array.isArray(legacy.events) && legacy.event) {
          legacy.events = [legacy.event];
          delete legacy.event;
        }
        legacy.schema_version = PROPOSAL_SCHEMA_VERSION;
        const fallbackEventId =
          legacy.events[0]?.event_id ??
          stableId('event_migrated', legacy.proposal_id);
        legacy.operations = legacy.operations.map((operation) => ({
          ...operation,
          source_event_id:
            operation.source_event_id ?? fallbackEventId,
        }));
      }
      for (const record of imported.records) {
        record.event_ids ??= [record.event_id];
        record.event_types ??= [record.event_type];
        record.operations = record.operations.map((operation) => ({
          ...operation,
          source_event_id:
            operation.source_event_id ?? record.event_id,
        }));
      }
    }
    for (const pending of imported.pending) {
      const report = validateEventProposal(
        pending.proposal,
        imported,
        pending.context,
        this.domainRules,
      );
      if (!report.valid || !report.transaction) {
        throw new Error('EXPORT_PENDING_INVALID');
      }
    }
    imported.audit ??= [];
    imported.processed_proposal_ids ??= imported.records.map(
      (record) => record.proposal_id,
    );
    imported.processed_event_ids ??= imported.records.flatMap(
      (record) => record.event_ids ?? [record.event_id],
    );
    let expectedRevision: number | undefined;
    if (mode === 'clone') {
      if (!options.targetChatId) {
        throw new Error('IMPORT_TARGET_CHAT_REQUIRED');
      }
      const newInstanceId = stableId(
        'instance',
        `${imported.instance_id}_${options.targetChatId}_${Date.now()}`,
      );
      if (await this.storage.load(newInstanceId)) {
        throw new Error('IMPORT_INSTANCE_COLLISION');
      }
      imported.instance_id = newInstanceId;
      imported.head.instance_id = newInstanceId;
      for (const checkpoint of imported.checkpoints) {
        checkpoint.instance_id = newInstanceId;
      }
      for (const record of imported.records) {
        record.instance_id = newInstanceId;
      }
      imported.bound_chat_id = options.targetChatId;
    } else {
      const existing = await this.storage.load(imported.instance_id);
      if (existing && !options.allowReplace) {
        throw new Error('IMPORT_INSTANCE_COLLISION');
      }
      if (options.targetChatId) {
        imported.bound_chat_id = options.targetChatId;
      }
      if (existing) {
        expectedRevision = existing.head.revision;
        const backupId = await this.saveVerifiedPreRestoreBackup(existing);
        imported = await this.prepareMonotonicRestore(
          existing,
          imported,
          backupId,
          bundle.payload_hash,
        );
      }
    }
    if (!(mode === 'restore' && imported.records.at(-1)?.event_type === 'restore')) {
      this.appendAudit(imported, {
      record_type:
        bundle.format_version === EXPORT_FORMAT_VERSION
          ? 'import'
          : 'migration',
      source_message_ids: [],
      proposal_id: null,
      event_summary: null,
      confidence: null,
      validation_issues: [],
      decision:
        bundle.format_version === EXPORT_FORMAT_VERSION
          ? 'imported'
          : 'migrated',
      resulting_revision: imported.head.revision,
      details: {
        mode,
        source_format_version: bundle.format_version,
      },
      });
    }
    await this.storage.save(imported, expectedRevision === undefined ? undefined : { expectedRevision });
    return deepClone(imported);
  }

  async recordEvaluatorError(
    instanceId: StableId,
    context: ProposalContext,
    errorCode: string,
    commitGuard: () => boolean = () => true,
  ): Promise<EngineAggregate> {
    const aggregate = await this.requireAggregate(instanceId);
    this.appendAudit(aggregate, {
      record_type: 'error',
      source_message_ids: [...context.expectedSourceMessageIds],
      proposal_id: null,
      event_summary: null,
      confidence: null,
      validation_issues: [],
      decision: 'failed',
      resulting_revision: aggregate.head.revision,
      details: { error_code: errorCode.slice(0, 120) },
    });
    this.assertCommitAllowed(commitGuard);
    await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
    return aggregate;
  }

  async recordRecallTelemetry(
    instanceId: StableId,
    memoryIds: StableId[],
    commitGuard: () => boolean = () => true,
  ): Promise<EngineAggregate> {
    const aggregate = await this.requireAggregate(instanceId);
    aggregate.recall_telemetry ??= {};
    for (const memoryId of new Set(memoryIds)) {
      if (!aggregate.head.memories[memoryId]) {
        continue;
      }
      const current = aggregate.recall_telemetry[memoryId] ?? {
        last_recalled_revision: aggregate.head.revision,
        recall_count: 0,
      };
      aggregate.recall_telemetry[memoryId] = {
        last_recalled_revision: aggregate.head.revision,
        recall_count: current.recall_count + 1,
      };
    }
    this.assertCommitAllowed(commitGuard);
    await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
    return aggregate;
  }

  private readProposalId(proposal: unknown): StableId | null {
    if (
      proposal &&
      typeof proposal === 'object' &&
      'proposal_id' in proposal &&
      typeof (proposal as { proposal_id?: unknown }).proposal_id === 'string'
    ) {
      return (proposal as { proposal_id: string }).proposal_id;
    }
    return null;
  }

  private markMessages(aggregate: EngineAggregate, messageIds: StableId[]): void {
    for (const id of messageIds) {
      if (!aggregate.processed_message_ids.includes(id)) {
        aggregate.processed_message_ids.push(id);
      }
    }
  }

  private markProcessed(
    aggregate: EngineAggregate,
    proposal: Pick<EventProposal, 'proposal_id' | 'events'>,
  ): void {
    aggregate.processed_proposal_ids ??= [];
    if (!aggregate.processed_proposal_ids.includes(proposal.proposal_id)) {
      aggregate.processed_proposal_ids.push(proposal.proposal_id);
    }
    aggregate.processed_event_ids ??= [];
    for (const { event_id } of proposal.events) {
      if (!aggregate.processed_event_ids.includes(event_id)) {
        aggregate.processed_event_ids.push(event_id);
      }
    }
  }

  private appendAudit(
    aggregate: EngineAggregate,
    value: Omit<AuditRecord, 'audit_id' | 'trace_id' | 'timestamp'>,
  ): void {
    aggregate.audit ??= [];
    const timestamp = new Date().toISOString();
    const seed = `${value.proposal_id ?? 'none'}_${timestamp}_${aggregate.audit.length}`;
    aggregate.audit.push({
      ...deepClone(value),
      audit_id: stableId('audit', seed),
      trace_id: stableId('trace', value.proposal_id ?? seed),
      timestamp,
    });
  }

  private recordRejectedProposal(
    aggregate: EngineAggregate,
    pending: PendingReview,
  ): void {
    const head = aggregate.head;
    const proposal = pending.proposal;
    aggregate.records.push({
      record_id: stableId(
        'record_rejected',
        `${proposal.proposal_id}_${head.revision}`,
      ),
      instance_id: aggregate.instance_id,
      transaction_id: stableId('tx', proposal.proposal_id),
      proposal_id: proposal.proposal_id,
      status: 'rejected',
      revision_before: head.revision,
      revision_after: head.revision,
      state_hash_before: head.state_hash,
      state_hash_after: head.state_hash,
      checkpoint_before_id: head.checkpoint_id,
      checkpoint_after_id: head.checkpoint_id,
      source_message_ids: [...pending.context.expectedSourceMessageIds],
      event_ids: proposal.events.map((event) => event.event_id),
      event_types: proposal.events.map((event) => event.event_type),
      event_id:
        proposal.events[0]?.event_id ??
        stableId('event_rejected', proposal.proposal_id),
      event_type: proposal.events[0]?.event_type ?? 'no_change',
      operations: deepClone(proposal.operations),
      supersedes_record_ids: [],
      recorded_at: new Date().toISOString(),
    });
  }

  private async commitValidatedSafely(
    aggregate: EngineAggregate,
    report: ValidationReport,
    pending?: PendingReview,
    commitGuard: () => boolean = () => true,
    authority: CommitAuthorityContext = { authority: 'automatic' },
  ): Promise<ProcessResult> {
    try {
      return await this.commitValidated(aggregate, report, commitGuard, authority);
    } catch (error) {
      if (
        error instanceof RevisionConflictError ||
        (error instanceof Error && error.message === 'COMMIT_CONTEXT_STALE')
      ) {
        throw error;
      }
      const failed = rejectedReport(
        'COMMIT_FAILED',
        'Validated transaction could not be committed safely.',
      );
      if (pending) {
        pending.status = 'commit_failed';
        pending.issues = deepClone(failed.issues);
        pending.updated_at = new Date().toISOString();
        this.appendAudit(aggregate, {
          record_type: 'error',
          source_message_ids: pending.context.expectedSourceMessageIds,
          proposal_id: pending.proposal.proposal_id,
          event_summary: pending.proposal.events.map((event) => event.summary).join(' | ') || null,
          confidence: null,
          validation_issues: failed.issues,
          decision: 'failed',
          resulting_revision: aggregate.head.revision,
          details: { phase: 'commit' },
        });
        this.assertCommitAllowed(commitGuard);
        await this.storage.save(aggregate, { expectedRevision: aggregate.head.revision });
      }
      return { status: 'rejected', aggregate, report: failed };
    }
  }

  private async commitValidated(
    aggregate: EngineAggregate,
    report: ValidationReport,
    commitGuard: () => boolean,
    authority: CommitAuthorityContext = { authority: 'automatic' },
  ): Promise<ProcessResult> {
    const transaction = report.transaction;
    if (!transaction) {
      throw new Error('VALIDATED_TRANSACTION_MISSING');
    }
    const working = deepClone(aggregate);
    const before = working.head;
    const reduced = applyTransaction(
      before.state,
      before.memories,
      transaction,
      this.relationshipConfig,
      working.records,
      this.domainRules,
    );
    let recallTelemetryChanged = false;
    for (const [memoryId, telemetry] of Object.entries(
      working.recall_telemetry ?? {},
    )) {
      const memory = reduced.memories[memoryId];
      if (memory) {
        recallTelemetryChanged ||=
          memory.last_recalled_revision !== telemetry.last_recalled_revision ||
          memory.recall_count < telemetry.recall_count;
        memory.last_recalled_revision = telemetry.last_recalled_revision;
        memory.recall_count = Math.max(
          memory.recall_count,
          telemetry.recall_count,
        );
      }
    }
    const after = await createCheckpoint(
      working.instance_id,
      reduced.state,
      reduced.memories,
    );
    const record: CommitRecord = {
      record_id: stableId(
        'record',
        `${transaction.transaction_id}_${after.revision}`,
      ),
      instance_id: working.instance_id,
      transaction_id: transaction.transaction_id,
      proposal_id: transaction.proposal_id,
      status: 'committed',
      revision_before: before.revision,
      revision_after: after.revision,
      state_hash_before: before.state_hash,
      state_hash_after: after.state_hash,
      checkpoint_before_id: before.checkpoint_id,
      checkpoint_after_id: after.checkpoint_id,
      source_message_ids: [...transaction.source_message_ids],
      event_id: transaction.event_id,
      event_type: transaction.event_type,
      event_ids: transaction.events.map((event) => event.event_id),
      event_types: transaction.events.map((event) => event.event_type),
      operations: deepClone(transaction.operations),
      replay: recallTelemetryChanged
        ? {
            format_version: COMMIT_REPLAY_FORMAT_VERSION,
            kind: 'checkpoint_replace',
            state: deepClone(after.state),
            memories: deepClone(after.memories),
          }
        : {
            format_version: COMMIT_REPLAY_FORMAT_VERSION,
            kind: 'operations',
          },
      supersedes_record_ids: [],
      recorded_at: new Date().toISOString(),
      decision_authority: authority.authority,
    };
    working.head = after;
    const checkpointInterval = Math.max(
      1,
      this.options.checkpointInterval ?? 25,
    );
    if (after.revision % checkpointInterval === 0) {
      working.checkpoints.push(after);
    }
    this.compactCheckpoints(working);
    working.records.push(record);
    if (authority.authority === 'user_confirmed') {
      working.protected_decisions ??= [];
      const anchor = transaction.assistant_message_ids?.at(-1) ?? transaction.source_message_id;
      for (const decision of protectedDecisionsForRecord(
        working,
        record,
        authority.sourceContentHashes ?? {},
        authority.chronologicalIndex === undefined
          ? {}
          : { [anchor]: authority.chronologicalIndex },
      )) {
        const decisionId = decision.decision_id;
        working.protected_decisions = working.protected_decisions.filter(
          (candidate) => candidate.decision_id !== decisionId,
        );
        working.protected_decisions.push(decision);
      }
    }
    this.markProcessed(working, transaction);
    working.pending = working.pending.filter(
      (item) => item.proposal.proposal_id !== transaction.proposal_id,
    );
    this.markMessages(
      working,
      transaction.assistant_message_ids ?? [transaction.source_message_id],
    );
    this.appendAudit(working, {
      record_type:
        transaction.operations.length === 0 ? 'maintenance' : 'commit',
      source_message_ids: transaction.source_message_ids,
      proposal_id: transaction.proposal_id,
      event_summary:
        transaction.events.map((event) => event.summary).join(' | ') || null,
      confidence: report.minimum_confidence,
      validation_issues: report.issues,
      decision:
        transaction.operations.length === 0 ? 'no_change' : 'committed',
      resulting_revision: after.revision,
      details: { operation_count: transaction.operations.length },
    });
    this.assertCommitAllowed(commitGuard);
    assertProtectedSidecar(working);
    await this.storage.save(working, { expectedRevision: before.revision });
    return { status: 'committed', aggregate: working, report, record };
  }

  private compactCheckpoints(aggregate: EngineAggregate): void {
    const maximum = Math.max(2, this.options.maxCheckpoints ?? 80);
    const unique = new Map(
      aggregate.checkpoints.map((checkpoint) => [
        checkpoint.checkpoint_id,
        checkpoint,
      ]),
    );
    const ordered = [...unique.values()].sort(
      (left, right) => left.revision - right.revision,
    );
    if (ordered.length <= maximum) {
      aggregate.checkpoints = ordered;
      return;
    }
    const initial = ordered[0];
    const tail = ordered.slice(-(maximum - 1));
    aggregate.checkpoints = initial
      ? [
          initial,
          ...tail.filter(
            (checkpoint) =>
              checkpoint.checkpoint_id !== initial.checkpoint_id,
          ),
        ]
      : tail;
  }

  private assertCommitAllowed(commitGuard: () => boolean): void {
    if (!commitGuard()) {
      throw new Error('COMMIT_CONTEXT_STALE');
    }
  }

  private async requireAggregate(instanceId: StableId): Promise<EngineAggregate> {
    const aggregate = await this.storage.load(instanceId);
    if (!aggregate) {
      throw new Error('ENGINE_INSTANCE_NOT_FOUND');
    }
    return aggregate;
  }
}
