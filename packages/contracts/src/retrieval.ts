import type { MemoryEntry, StableId } from './index.js';

export const RETRIEVAL_CONTRACT_VERSION = '2.3.0' as const;

export type TokenCountAccuracy = 'exact' | 'approximate' | 'unknown';

/**
 * 1.6.2 — lexical retrieval scoring weights, extracted from the previously
 * hard-coded formula in retrieval-v2.ts so they can be tuned by metric
 * (scripts/tune_retrieval.mjs) against the 1.6.1 golden set rather than by eye.
 *
 * `contract_version` labels the weight set; it is stamped onto every
 * RetrievalTrace (`weights_version`) so past traces stay explainable after a
 * retune. Weights affect retrieval ranking ONLY — never canonical state. The
 * runtime default reproduces the pre-1.6.2 scoring byte-for-byte; changing the
 * default is a separate commit that also rewrites benchmarks BASELINE.json.
 */
export interface RetrievalWeightsConfig {
  contract_version: string;
  keyword: number;
  phrase: number;
  participant: number;
  importance: number;
  salience: number;
  recency: number;
  unresolved: number;
  pinned: number;
  /** Inclusion threshold on the final lexical score. */
  threshold: number;
}

/** Frozen default = the exact pre-1.6.2 hard-coded values (retrieval-v2.ts). */
export const DEFAULT_RETRIEVAL_WEIGHTS: RetrievalWeightsConfig = {
  contract_version: 'topic-tag-1',
  keyword: 0.3,
  phrase: 0.15,
  participant: 0.1,
  importance: 0.15,
  salience: 0.1,
  recency: 0.08,
  unresolved: 0.07,
  pinned: 0.05,
  threshold: 0.15,
};

export type MemoryRetention =
  | 'normal'
  | 'pinned'
  | 'protected'
  | 'never_compact';

export interface RetrievalScope {
  campaign_id: StableId | null;
  branch_id: StableId | null;
  character_id: StableId;
  character_instance_id: StableId | null;
  actor_id: StableId;
}

export interface RetrievalQuery {
  query: string;
  /**
   * 1.7.5 — independently scored query fragments. When absent, providers use
   * `query` through the legacy single-query path without extra normalization.
   */
  sub_queries?: Array<{
    text: string;
    weight: number;
  }>;
  /** Identifies the host-side weighting policy and configured message window. */
  sub_query_weights_version?: string;
  /**
   * Optional display names available to the host. Stable ids remain the
   * deterministic fallback and old callers do not need to populate this map.
   */
  actor_names?: Record<StableId, string>;
  scope: RetrievalScope;
  current_revision: number;
  limit: number;
  candidate_limit: number;
  include_statuses: MemoryEntry['status'][];
}

export type RetrievalReasonCode =
  | 'lexical_term_match'
  | 'lexical_phrase_match'
  | 'participant_match'
  | 'semantic_rank'
  | 'graph_traversal'
  | 'importance_boost'
  | 'salience_boost'
  | 'recency_boost'
  | 'unresolved_boost'
  | 'pinned_boost'
  | 'diversity_selected'
  | 'below_threshold'
  | 'duplicate_source'
  | 'scope_mismatch'
  | 'knowledge_scope_mismatch'
  | 'branch_mismatch'
  | 'obsolete'
  | 'token_budget';

export interface RetrievalCandidate {
  memory: MemoryEntry;
  lexical_score: number | null;
  vector_score: number | null;
  vector_rank: number | null;
  final_score: number;
  final_rank: number | null;
  included: boolean;
  token_cost: number;
  reason_codes: RetrievalReasonCode[];
}

export interface RetrievalTrace {
  contract_version: typeof RETRIEVAL_CONTRACT_VERSION;
  /** 1.6.2 — id of the lexical weight set used, for explainable past traces. */
  weights_version: string;
  provider: 'lexical' | 'vector' | 'hybrid';
  fallback_used: boolean;
  fallback_code: string | null;
  index_version: string | null;
  query_hash: string;
  token_count_accuracy: TokenCountAccuracy;
  token_count_source: string;
  candidates: RetrievalCandidate[];
  created_at: string;
}

export interface RetrievalResult {
  memories: MemoryEntry[];
  trace: RetrievalTrace;
}

/**
 * Redacted, persistence-safe record of one retrieval decision. Runtime memory
 * contents deliberately live in RetrievalResult only.
 */
export interface RetrievalSnapshot {
  contract_version: typeof RETRIEVAL_CONTRACT_VERSION;
  snapshot_id: StableId;
  turn_key: string;
  origin: 'generation' | 'evaluator_only';
  scope: RetrievalScope;
  canonical_revision: number;
  query_hash: string;
  token_count_accuracy: TokenCountAccuracy;
  token_count_source: string;
  /** 1.6.2 — weight set behind this decision (optional for pre-1.6.2 records). */
  weights_version?: string;
  provider: 'lexical' | 'vector' | 'hybrid';
  fallback_code: string | null;
  index_id: StableId | null;
  selected_memory_ids: StableId[];
  candidates: Array<{
    memory_id: StableId;
    included: boolean;
    lexical_score: number | null;
    vector_score: number | null;
    vector_rank: number | null;
    final_rank: number | null;
    token_cost: number;
    reason_codes: RetrievalReasonCode[];
  }>;
  created_at: string;
}

export interface RetrievalProvider {
  readonly id: 'lexical' | 'vector' | 'hybrid';
  retrieve(
    memories: Record<StableId, MemoryEntry>,
    query: RetrievalQuery,
  ): Promise<RetrievalResult>;
}

export interface RetrievalIndexMetadata {
  index_id: StableId;
  provider: 'vector';
  collection_id: string;
  index_version: string;
  scope: RetrievalScope;
  canonical_hash: string;
  hash_to_memory_id: Record<string, StableId>;
  provider_fingerprint: string;
  projection_hash_by_memory_id: Record<StableId, string>;
  item_count: number;
  built_at: string;
  build_id: StableId | null;
  build_started_at: string | null;
  last_successful_build_at: string | null;
  last_health_check_at: string | null;
  last_health_status: 'healthy' | 'unhealthy' | 'unknown';
  resume_cursor: number | null;
  status: 'fresh' | 'stale' | 'unavailable' | 'building';
  diagnostic_codes: string[];
}

export interface MemoryDuplicateCluster {
  cluster_id: StableId;
  memory_ids: StableId[];
  reason_codes: Array<'normalized_text' | 'shared_source' | 'high_overlap'>;
}

export interface MemoryMergePreview {
  source_memory_ids: StableId[];
  merged: MemoryEntry;
  warnings: string[];
}
