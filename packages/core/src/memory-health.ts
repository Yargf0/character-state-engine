import type {
  InjectionSnapshot,
  MemoryHealthCheck,
  MemoryHealthLevel,
  MemoryHealthReport,
} from '@character-state-engine/contracts';

export interface MemoryHealthInput {
  checkedAt: string;
  provider: 'reachable' | 'transport_error' | 'never_called';
  evaluatorOutcomes: ReadonlyArray<'succeeded' | 'failed'>;
  cadenceBacklog: number;
  cadenceStagnantTurns: number;
  reviewBacklog: number;
  retrieval: {
    embeddingsRequested: boolean;
    providerAvailable: boolean;
    fallbackReported: boolean;
  };
  embeddingIndex: {
    memoryCount: number;
    indexedCount: number;
    revisionLag: number;
  };
  injectionSnapshots: readonly InjectionSnapshot[];
  duplicateClusters: number;
  unresolvedContinuityFlags: number;
  storage: {
    lastWriteFailed: boolean;
    backupOverdue: boolean;
  };
}

const SEVERITY: Record<MemoryHealthLevel, number> = {
  green: 0,
  yellow: 1,
  red: 2,
};

function check(
  code: MemoryHealthCheck['code'],
  level: MemoryHealthLevel,
  action: string,
): MemoryHealthCheck {
  return { code, level, action };
}

export function buildMemoryHealthReport(
  input: MemoryHealthInput,
): MemoryHealthReport {
  const recentOutcomes = input.evaluatorOutcomes.slice(-20);
  const failureRate =
    recentOutcomes.length === 0
      ? 0
      : recentOutcomes.filter((outcome) => outcome === 'failed').length /
        recentOutcomes.length;
  const recentSnapshots = input.injectionSnapshots.slice(-10);
  const highShareCount = recentSnapshots.filter((snapshot) =>
    snapshot.warnings.includes('engine_share_high'),
  ).length;
  const checks: MemoryHealthCheck[] = [
    check(
      'provider_reachable',
      input.provider === 'transport_error'
        ? 'red'
        : input.provider === 'never_called'
          ? 'yellow'
          : 'green',
      input.provider === 'transport_error'
        ? 'check_provider_connection'
        : input.provider === 'never_called'
          ? 'evaluate_one_turn'
          : 'none',
    ),
    check(
      'evaluator_success_rate',
      failureRate > 0.5 ? 'red' : failureRate > 0.2 ? 'yellow' : 'green',
      failureRate > 0.5
        ? 'switch_or_reconfigure_evaluator'
        : failureRate > 0.2
          ? 'review_evaluator_failures'
          : 'none',
    ),
    check(
      'cadence_backlog',
      input.cadenceBacklog > 0 && input.cadenceStagnantTurns >= 20
        ? 'red'
        : input.cadenceBacklog > 5
          ? 'yellow'
          : 'green',
      input.cadenceBacklog > 5 ? 'flush_evaluator_queue' : 'none',
    ),
    check(
      'review_backlog',
      input.reviewBacklog > 10 ? 'yellow' : 'green',
      input.reviewBacklog > 10 ? 'open_review_queue' : 'none',
    ),
    check(
      'retrieval_backend',
      input.retrieval.embeddingsRequested &&
        !input.retrieval.providerAvailable &&
        !input.retrieval.fallbackReported
        ? 'red'
        : input.retrieval.embeddingsRequested &&
            !input.retrieval.providerAvailable
          ? 'yellow'
          : 'green',
      input.retrieval.embeddingsRequested &&
        !input.retrieval.providerAvailable
        ? 'check_embedding_provider'
        : 'none',
    ),
    check(
      'embedding_index_fresh',
      input.embeddingIndex.memoryCount > 0 &&
        input.embeddingIndex.indexedCount === 0
        ? 'red'
        : input.embeddingIndex.revisionLag > 10
          ? 'yellow'
          : 'green',
      input.embeddingIndex.memoryCount > 0 &&
        (input.embeddingIndex.indexedCount === 0 ||
          input.embeddingIndex.revisionLag > 10)
        ? 'rebuild_memory_index'
        : 'none',
    ),
    check(
      'prompt_budget',
      recentSnapshots.some((snapshot) =>
        snapshot.warnings.includes('context_overflow'),
      )
        ? 'red'
        : highShareCount >= 3
          ? 'yellow'
          : 'green',
      recentSnapshots.some((snapshot) =>
        snapshot.warnings.includes('context_overflow'),
      ) || highShareCount >= 3
        ? 'reduce_memory_prompt_limit'
        : 'none',
    ),
    check(
      'memory_duplicates',
      input.duplicateClusters >= 5 ? 'yellow' : 'green',
      input.duplicateClusters >= 5 ? 'review_memory_duplicates' : 'none',
    ),
    check(
      'continuity_flags',
      input.unresolvedContinuityFlags > 10 ? 'yellow' : 'green',
      input.unresolvedContinuityFlags > 10 ? 'review_continuity_flags' : 'none',
    ),
    check(
      'storage_health',
      input.storage.lastWriteFailed
        ? 'red'
        : input.storage.backupOverdue
          ? 'yellow'
          : 'green',
      input.storage.lastWriteFailed
        ? 'check_browser_storage'
        : input.storage.backupOverdue
          ? 'run_backup'
          : 'none',
    ),
  ];
  const level = checks.reduce<MemoryHealthLevel>(
    (worst, current) =>
      SEVERITY[current.level] > SEVERITY[worst] ? current.level : worst,
    'green',
  );
  return { level, checks, checked_at: input.checkedAt };
}
