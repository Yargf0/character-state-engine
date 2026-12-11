/**
 * 1.8 Chat Backfill — the deterministic half.
 *
 * Everything here is pure: batch planning, the before/after diff, the
 * idempotency filter and the origin stamp. The model-facing half (prompt,
 * parse, provider) lives in the extension; keeping the decisions that must be
 * reproducible in core is what makes a re-run on the same range provably
 * produce the same plan.
 */
import type {
  ChatBackfillBatch,
  ChatBackfillDiffEntry,
  ChatBackfillTurnRef,
  EngineAggregate,
  MemoryEntry,
  RuntimeState,
  StableId,
} from '@character-state-engine/contracts';
import { stableId } from './utils.js';

/** Batches below 1 make no progress; above 12 the model loses turn attribution. */
export const MIN_BACKFILL_BATCH_SIZE = 1;
export const MAX_BACKFILL_BATCH_SIZE = 12;
export const DEFAULT_BACKFILL_BATCH_SIZE = 4;

export function clampBackfillBatchSize(value: unknown): number {
  const numeric =
    typeof value === 'number' && Number.isFinite(value)
      ? Math.floor(value)
      : DEFAULT_BACKFILL_BATCH_SIZE;
  return Math.min(
    MAX_BACKFILL_BATCH_SIZE,
    Math.max(MIN_BACKFILL_BATCH_SIZE, numeric),
  );
}

/**
 * Split turns into consecutive batches, preserving chronological order.
 *
 * The batch id is derived from its content, not from a counter, so replanning
 * the same range yields the same ids and a resumed job recognises the work it
 * already did instead of redoing it.
 */
export function planChatBackfillBatches(
  jobId: StableId,
  turns: readonly ChatBackfillTurnRef[],
  batchSize: number,
): ChatBackfillBatch[] {
  const size = clampBackfillBatchSize(batchSize);
  const batches: ChatBackfillBatch[] = [];
  for (let offset = 0; offset < turns.length; offset += size) {
    const slice = turns.slice(offset, offset + size);
    if (slice.length === 0) continue;
    const index = batches.length;
    batches.push({
      batch_id: stableId(
        'backfill_batch',
        `${jobId}_${index}_${slice.map((turn) => turn.assistant_message_id).join('_')}`,
      ),
      index,
      turn_indexes: slice.map((turn) => turn.turn_index),
      assistant_message_ids: slice.map((turn) => turn.assistant_message_id),
      status: 'pending',
      attempts: 0,
      error_code: null,
      started_at: null,
      completed_at: null,
      duration_ms: null,
      response_hash: null,
      raw_response: null,
      proposal_ids: [],
      event_ids: [],
      operation_count: 0,
      diagnostic_codes: [],
      prompt_tokens_estimate: null,
    });
  }
  return batches;
}

/**
 * Turns still worth reading: not already folded into the draft, and not already
 * processed by the live evaluator. This is the idempotency gate — re-running a
 * finished range returns an empty list, so no duplicate work can even be
 * proposed, let alone committed.
 */
export function pendingBackfillTurns(
  turns: readonly ChatBackfillTurnRef[],
  processedAssistantMessageIds: readonly StableId[],
): ChatBackfillTurnRef[] {
  const processed = new Set(processedAssistantMessageIds);
  return turns.filter((turn) => !processed.has(turn.assistant_message_id));
}

/**
 * A batch is finished when every turn it covers is already accounted for. Used
 * on resume so a batch interrupted between "model answered" and "job saved"
 * is retried, while a fully applied one is skipped.
 */
export function backfillBatchSatisfied(
  batch: ChatBackfillBatch,
  processedAssistantMessageIds: readonly StableId[],
): boolean {
  const processed = new Set(processedAssistantMessageIds);
  return batch.assistant_message_ids.every((id) => processed.has(id));
}

function relationshipRows(state: RuntimeState): Array<[string, string]> {
  const render = (
    value: RuntimeState['relationship']['dimensions'][keyof RuntimeState['relationship']['dimensions']],
  ) => {
    return value.state === 'known' ? `${value.level} (${value.min}-${value.max})` : value.state;
  };
  return [
    ['status', state.relationship.custom_status ?? state.relationship.declared_status],
    ['history_depth', state.relationship.history_depth.depth],
    ...Object.entries(state.relationship.dimensions).map(
      ([key, value]): [string, string] => [key, render(value)],
    ),
    ...Object.entries(state.relationship.optional_dimensions).map(
      ([key, value]): [string, string] => [key, render(value)],
    ),
  ];
}

function inventoryRows(state: RuntimeState): Map<string, string> {
  return new Map(
    state.inventory.map((item) => [
      item.item_id,
      `${item.name} ×${item.quantity}${item.condition ? ` (${item.condition})` : ''}`,
    ]),
  );
}

function statusRows(state: RuntimeState): Map<string, string> {
  return new Map(
    state.statuses.map((status) => [
      status.status_id,
      `${status.intensity} — ${status.cause}`,
    ]),
  );
}

function questRows(state: RuntimeState): Map<string, string> {
  return new Map(
    state.quests.map((quest) => [
      quest.quest_id,
      `${quest.status} / ${quest.stage}`,
    ]),
  );
}

function pushScalar(
  entries: ChatBackfillDiffEntry[],
  kind: ChatBackfillDiffEntry['kind'],
  field: string,
  before: string,
  after: string,
): void {
  if (before !== after) entries.push({ kind, field, before, after });
}

function pushKeyed(
  entries: ChatBackfillDiffEntry[],
  kind: ChatBackfillDiffEntry['kind'],
  prefix: string,
  before: Map<string, string>,
  after: Map<string, string>,
): void {
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    pushScalar(
      entries,
      kind,
      `${prefix}.${key}`,
      before.get(key) ?? '—',
      after.get(key) ?? '—',
    );
  }
}

/**
 * Field-level before/after for everything the reconstruction can touch.
 *
 * Deliberately flat and stringly-typed: the user reads this, and a nested
 * object diff is unreadable. Absent on one side renders as an em dash rather
 * than as the literal "undefined".
 */
export function chatBackfillDiff(
  before: RuntimeState,
  after: RuntimeState,
  beforeMemories: Record<StableId, MemoryEntry> = {},
  afterMemories: Record<StableId, MemoryEntry> = {},
): ChatBackfillDiffEntry[] {
  const entries: ChatBackfillDiffEntry[] = [];

  pushScalar(entries, 'scene', 'scene.location', before.scene.location_id, after.scene.location_id);
  pushScalar(entries, 'scene', 'scene.time', before.scene.time, after.scene.time);
  pushScalar(entries, 'scene', 'scene.danger', before.scene.danger, after.scene.danger);
  pushScalar(
    entries,
    'scene',
    'scene.danger_cause',
    before.scene.danger_cause ?? '—',
    after.scene.danger_cause ?? '—',
  );

  pushScalar(entries, 'emotion', 'emotion.primary', before.emotion.primary, after.emotion.primary);
  pushScalar(
    entries,
    'emotion',
    'emotion.intensity',
    before.emotion.intensity,
    after.emotion.intensity,
  );
  pushScalar(
    entries,
    'emotion',
    'emotion.cause',
    before.emotion.cause ?? '—',
    after.emotion.cause ?? '—',
  );

  pushScalar(entries, 'behavior', 'behavior.openness', before.behavior.openness, after.behavior.openness);
  pushScalar(
    entries,
    'behavior',
    'behavior.initiative',
    before.behavior.initiative,
    after.behavior.initiative,
  );
  pushScalar(entries, 'behavior', 'behavior.approach', before.behavior.approach, after.behavior.approach);
  pushScalar(
    entries,
    'behavior',
    'behavior.outward_style',
    before.behavior.outward_style,
    after.behavior.outward_style,
  );

  for (const horizon of ['immediate', 'interpersonal', 'long_term'] as const) {
    pushScalar(
      entries,
      'goal',
      `goals.${horizon}`,
      before.goals[horizon] ?? '—',
      after.goals[horizon] ?? '—',
    );
  }

  const beforeRelationship = new Map(relationshipRows(before));
  const afterRelationship = new Map(relationshipRows(after));
  pushKeyed(entries, 'relationship', 'relationship', beforeRelationship, afterRelationship);

  pushKeyed(entries, 'inventory', 'inventory', inventoryRows(before), inventoryRows(after));
  pushKeyed(entries, 'status', 'statuses', statusRows(before), statusRows(after));
  pushKeyed(entries, 'quest', 'quests', questRows(before), questRows(after));

  const beforeFlags = new Map(
    Object.entries(before.world.flags).map(([key, value]) => [key, String(value)]),
  );
  const afterFlags = new Map(
    Object.entries(after.world.flags).map(([key, value]) => [key, String(value)]),
  );
  pushKeyed(entries, 'world', 'world.flags', beforeFlags, afterFlags);

  for (const memoryId of new Set([
    ...Object.keys(beforeMemories),
    ...Object.keys(afterMemories),
  ])) {
    const beforeMemory = beforeMemories[memoryId];
    const afterMemory = afterMemories[memoryId];
    if (beforeMemory?.event !== afterMemory?.event) {
      entries.push({
        kind: 'memory',
        field: `memory.${memoryId}`,
        before: beforeMemory?.event ?? '—',
        after: afterMemory?.event ?? '—',
      });
    }
  }
  return entries;
}

/**
 * Mark every commit record the reconstruction added, so Timeline can label it
 * and `rollbackChatBackfill` knows exactly what it owns.
 *
 * Records written before the run keep whatever origin they had (usually none,
 * meaning live). Mutates a draft aggregate the caller already owns.
 */
export function stampBackfillOrigin(
  draft: EngineAggregate,
  baseRevision: number,
): EngineAggregate {
  for (const record of draft.records) {
    if (record.revision_after > baseRevision) {
      record.origin = 'backfill';
    }
  }
  return draft;
}

/** Commit records this reconstruction produced, oldest first. */
export function backfillRecords(
  aggregate: EngineAggregate,
  baseRevision: number,
): EngineAggregate['records'] {
  return aggregate.records
    .filter(
      (record) =>
        record.origin === 'backfill' && record.revision_after > baseRevision,
    )
    .sort((left, right) => left.revision_after - right.revision_after);
}
