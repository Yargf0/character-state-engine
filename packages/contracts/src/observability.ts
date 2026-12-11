import type { StableId } from './index.js';

export const INJECTION_SNAPSHOT_VERSION = '1.0.0' as const;

export type InjectionCategory =
  | 'system'
  | 'character_profile'
  | 'references'
  | 'engine'
  | 'examples'
  | 'chat_history'
  | 'other';

export interface InjectionCategoryUsage {
  category: InjectionCategory;
  tokens: number;
  estimated: boolean;
}

/**
 * Persistence-safe prompt packing metadata. Narrative prompt content is
 * deliberately not representable by this contract.
 */
export interface PromptBlockDiagnostic {
  id: string;
  envelopeId: string;
  layer: string;
  status: 'included' | 'omitted' | 'truncated';
  originalTokens: number;
  finalTokens: number;
}

export interface InjectionSnapshot {
  version: typeof INJECTION_SNAPSHOT_VERSION;
  assistant_message_id: StableId;
  at: string;
  context_limit: number | null;
  total_tokens: number;
  categories: InjectionCategoryUsage[];
  engine_blocks: PromptBlockDiagnostic[];
  memory_items: Array<{
    memory_id: StableId;
    layer: string;
    tokens: number;
  }>;
  retrieval_snapshot_id: StableId | null;
  warnings: Array<
    | 'engine_share_high'
    | 'context_overflow'
    | 'blocks_omitted'
    | 'token_count_approximate'
  >;
}

export type MemoryHealthLevel = 'green' | 'yellow' | 'red';

export type MemoryHealthCheckCode =
  | 'provider_reachable'
  | 'evaluator_success_rate'
  | 'cadence_backlog'
  | 'review_backlog'
  | 'retrieval_backend'
  | 'embedding_index_fresh'
  | 'prompt_budget'
  | 'memory_duplicates'
  | 'continuity_flags'
  | 'storage_health';

export interface MemoryHealthCheck {
  code: MemoryHealthCheckCode;
  level: MemoryHealthLevel;
  action: string;
}

export interface MemoryHealthReport {
  level: MemoryHealthLevel;
  checks: MemoryHealthCheck[];
  checked_at: string;
}
