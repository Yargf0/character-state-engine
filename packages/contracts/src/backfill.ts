/**
 * 1.8 Chat Backfill — reconstruction of canonical state from an existing chat.
 *
 * Additive contract: nothing here changes {@link SCHEMA_VERSION} or the export
 * format. A backfill job is a *separate* record; the canonical
 * {@link EngineAggregate} it produces is an ordinary aggregate that any 1.0/1.1
 * reader already understands.
 *
 * The invariant that shapes every type below: the job owns a DRAFT aggregate
 * and never the canonical one. Analysis writes only into `draft`; canonical
 * changes exactly once, in `applyChatBackfill`, and only after the user says so.
 */
import type {
  EngineAggregate,
  EventProposal,
  ProtectedDecision,
  ProviderSnapshot,
  RelationshipState,
  StableId,
} from './index.js';

export const CHAT_BACKFILL_JOB_VERSION = '1.0.0' as const;
export const CHAT_BACKFILL_PROMPT_VERSION = 'chat_backfill_v2' as const;
export const CHAT_BACKFILL_PARSER_VERSION = 'chat_backfill_v1' as const;

/**
 * `fresh` rebuilds state from the character card baseline; `continue` keeps the
 * current canonical state and only reads turns it has not processed yet.
 */
export type ChatBackfillMode = 'fresh' | 'continue';
export type ChatBackfillScope = 'standard' | 'full_rebuild';
export type ChatBackfillApplyStrategy = 'replace' | 'merge_selected';

export interface ChatBackfillConflict {
  conflict_id: StableId;
  kind: 'legacy_authority' | 'protected_source' | 'protected_payload' | 'relationship' | 'pending_review';
  message: string;
  blocking: boolean;
  record_id?: StableId;
  decision_id?: StableId;
  resolution?: 'preserve' | 'recalculate' | 'keep_old' | 'use_rebuild';
}

export interface ChatBackfillRelationshipDraft {
  relationship: RelationshipState;
  source_snapshot_hash: string;
  response_hash: string;
  source_message_count: number;
  completed: boolean;
}

export type ChatBackfillJobStatus =
  | 'planned'
  | 'running'
  | 'paused'
  | 'failed_partial'
  | 'completed_review'
  | 'applied'
  | 'rolled_back'
  | 'cancelling'
  | 'cancelled'
  | 'stale';

export type ChatBackfillBatchStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** One chat message, identified so an edit/swipe/delete is detectable later. */
export interface ChatBackfillSourceRef {
  message_id: StableId;
  role: 'user' | 'character';
  chronological_index: number;
  swipe_id: string | null;
  content_hash: string;
}

/**
 * One reconstruction unit: an assistant reply plus the user message it answers.
 * `user_message_id` is null for an opening message with no preceding user turn.
 */
export interface ChatBackfillTurnRef {
  turn_index: number;
  user_message_id: StableId | null;
  assistant_message_id: StableId;
  source_refs: ChatBackfillSourceRef[];
}

/** Bound on retained raw model text: enough to debug, not a second chat copy. */
export const CHAT_BACKFILL_RAW_RESPONSE_LIMIT = 4_000;

export interface ChatBackfillBatch {
  batch_id: StableId;
  index: number;
  turn_indexes: number[];
  assistant_message_ids: StableId[];
  status: ChatBackfillBatchStatus;
  attempts: number;
  error_code: string | null;
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number | null;
  response_hash: string | null;
  /**
   * Expert diagnostics only. Present when the user asked to keep raw responses;
   * bounded by {@link CHAT_BACKFILL_RAW_RESPONSE_LIMIT}.
   */
  raw_response: string | null;
  proposal_ids: StableId[];
  event_ids: StableId[];
  operation_count: number;
  diagnostic_codes: string[];
  prompt_tokens_estimate: number | null;
}

export type ChatBackfillFindingOutcome =
  | 'committed'
  | 'review'
  | 'rejected'
  | 'dropped';

/** One reconstructed event, permanently tied to the messages that evidence it. */
export interface ChatBackfillFinding {
  turn_index: number;
  assistant_message_id: StableId;
  event_id: StableId;
  event_type: StableId;
  summary: string;
  confidence: number;
  outcome: ChatBackfillFindingOutcome;
  operations: Array<{
    operation_id: StableId;
    op: string;
    label: string;
    reason: string;
  }>;
  source_message_ids: StableId[];
  issue_codes: string[];
}

/** An operation the deterministic layer refused, with the code that refused it. */
export interface ChatBackfillRejection {
  turn_index: number;
  assistant_message_id: StableId;
  op: string;
  reason_code: string;
  detail: string | null;
}

export interface ChatBackfillDiffEntry {
  kind:
    | 'scene'
    | 'emotion'
    | 'behavior'
    | 'goal'
    | 'relationship'
    | 'inventory'
    | 'status'
    | 'quest'
    | 'world'
    | 'memory'
    | 'record'
    | 'audit';
  field: string;
  before: string;
  after: string;
}

export interface ChatBackfillSummary {
  turns_total: number;
  turns_processed: number;
  turns_with_events: number;
  events: number;
  operations: number;
  memories_created: number;
  relationship_deltas: number;
  items_added: number;
  items_removed: number;
  goals_set: number;
  behaviors_set: number;
  revision_before: number;
  revision_after: number;
  diff: ChatBackfillDiffEntry[];
  findings: ChatBackfillFinding[];
  rejections: ChatBackfillRejection[];
  warning_codes: string[];
}

/**
 * A verified pre-analysis backup. `verified` is only true after the bundle was
 * read back and its hashes re-checked — a backup nobody could restore is not a
 * backup, and the run must not start without one.
 */
export interface ChatBackfillBackupRef {
  snapshot_id: StableId;
  created_at: string;
  revision: number;
  state_hash: string;
  verified: boolean;
}

export interface ChatBackfillAppliedRef {
  at: string;
  revision_before: number;
  revision_after: number;
  state_hash_before: string;
  state_hash_after: string;
  applied_record_ids: StableId[];
  /** Selection actually applied; empty means "everything the draft produced". */
  selected_event_ids: StableId[];
}

export interface ChatBackfillAppliedProposal {
  turn_index: number;
  assistant_message_id: StableId;
  proposal: EventProposal;
}

export interface ChatBackfillJob {
  schema_version: typeof CHAT_BACKFILL_JOB_VERSION;
  job_id: StableId;
  chat_binding_id: StableId;
  instance_id: StableId;
  character_id: StableId;
  mode: ChatBackfillMode;
  scope?: ChatBackfillScope;
  /**
   * Additive recovery policy. Unlike ordinary `continue`, this path fills
   * missing non-relationship state while preserving an already calibrated
   * relationship model.
   */
  recovery_mode?: boolean;
  /** Preview runs produce a full draft and summary but may never be applied. */
  preview_only: boolean;
  status: ChatBackfillJobStatus;
  created_at: string;
  updated_at: string;
  /** Inclusive chat indexes chosen by the user. */
  range: { start_index: number; end_index: number };
  batch_size: number;
  keep_raw_responses: boolean;
  source_snapshot_hash: string;
  /** Last chat index present when the plan was created. */
  planned_chat_end_index?: number;
  base_revision: number;
  base_state_hash: string;
  protected_manifest_hash?: string;
  protected_decision_ids?: StableId[];
  protected_manifest?: ProtectedDecision[];
  conflicts?: ChatBackfillConflict[];
  relationship_draft?: ChatBackfillRelationshipDraft | null;
  relationship_operations_excluded?: boolean;
  protected_overrides_applied?: boolean;
  apply_strategy?: ChatBackfillApplyStrategy;
  apply_selection_event_ids?: StableId[];
  turns: ChatBackfillTurnRef[];
  batches: ChatBackfillBatch[];
  request_count: number;
  request_cap: number;
  /** Assistant messages already folded into `draft`; drives idempotent resume. */
  processed_assistant_message_ids: StableId[];
  /**
   * Every proposal the reconstruction applied, chronologically.
   *
   * Kept because "apply only these events" cannot be done by rolling records
   * back — the engine's rollback rewinds to *before* a record and takes
   * everything after it with it. Replaying the chosen subset from the baseline
   * is the only way to honour an arbitrary selection, and it needs no model
   * calls: the proposals are already validated.
   */
  proposals: ChatBackfillAppliedProposal[];
  draft: EngineAggregate | null;
  summary: ChatBackfillSummary | null;
  backup: ChatBackfillBackupRef | null;
  applied: ChatBackfillAppliedRef | null;
  provider: ProviderSnapshot;
  prompt_version: string;
  parser_version: string;
  diagnostics: {
    warning_codes: string[];
    last_error_code: string | null;
    /** Messages whose text/swipe changed since planning; forces a re-analysis. */
    divergent_message_ids: StableId[];
    /** Complete turns that arrived after the last synchronization boundary. */
    pending_turns?: number;
  };
}

export interface ChatBackfillJobStorageAdapter {
  loadChatBackfillJob(jobId: StableId): Promise<ChatBackfillJob | null>;
  saveChatBackfillJob(job: ChatBackfillJob): Promise<void>;
  listChatBackfillJobs(filter?: {
    chat_binding_id?: StableId;
    instance_id?: StableId;
    statuses?: ChatBackfillJobStatus[];
  }): Promise<ChatBackfillJob[]>;
  removeChatBackfillJob(jobId: StableId): Promise<void>;
}

/** Terminal statuses: they do no work by themselves. A rollback may be reopened explicitly. */
export function isTerminalChatBackfillStatus(
  status: ChatBackfillJobStatus,
): boolean {
  return ['applied', 'rolled_back', 'cancelled', 'stale'].includes(status);
}

const CHAT_BACKFILL_TRANSITIONS: Record<
  ChatBackfillJobStatus,
  readonly ChatBackfillJobStatus[]
> = {
  planned: ['running', 'cancelled', 'stale'],
  running: [
    'paused',
    'failed_partial',
    'completed_review',
    'cancelling',
    'stale',
  ],
  paused: ['running', 'cancelling', 'cancelled', 'stale'],
  // "Set aside for later" is available from every reviewable state: a partly
  // failed run and a finished one both still own a draft worth keeping.
  failed_partial: ['running', 'paused', 'cancelling', 'cancelled', 'stale'],
  completed_review: ['applied', 'running', 'paused', 'cancelled', 'stale'],
  applied: ['rolled_back'],
  rolled_back: ['completed_review'],
  cancelling: ['cancelled', 'stale'],
  cancelled: [],
  stale: [],
};

export function canTransitionChatBackfill(
  from: ChatBackfillJobStatus,
  to: ChatBackfillJobStatus,
): boolean {
  return from === to || CHAT_BACKFILL_TRANSITIONS[from].includes(to);
}
