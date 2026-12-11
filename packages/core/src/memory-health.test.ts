import { describe, expect, it } from 'vitest';
import type { MemoryHealthCheckCode } from '@character-state-engine/contracts';
import { buildMemoryHealthReport, type MemoryHealthInput } from './memory-health.js';

function healthy(): MemoryHealthInput {
  return {
    checkedAt: '2026-07-26T10:00:00.000Z',
    provider: 'reachable',
    evaluatorOutcomes: ['succeeded'],
    cadenceBacklog: 0,
    cadenceStagnantTurns: 0,
    reviewBacklog: 0,
    retrieval: {
      embeddingsRequested: false,
      providerAvailable: true,
      fallbackReported: true,
    },
    embeddingIndex: { memoryCount: 0, indexedCount: 0, revisionLag: 0 },
    injectionSnapshots: [],
    duplicateClusters: 0,
    unresolvedContinuityFlags: 0,
    storage: { lastWriteFailed: false, backupOverdue: false },
  };
}

function level(
  input: MemoryHealthInput,
  code: MemoryHealthCheckCode,
) {
  return buildMemoryHealthReport(input).checks.find(
    (check) => check.code === code,
  )?.level;
}

describe('buildMemoryHealthReport', () => {
  it('HEALTH-001 derives every check without a provider call', () => {
    const cases: Array<{
      code: MemoryHealthCheckCode;
      mutate: (input: MemoryHealthInput) => void;
      expected: 'yellow' | 'red';
    }> = [
      {
        code: 'provider_reachable',
        mutate: (input) => { input.provider = 'transport_error'; },
        expected: 'red',
      },
      {
        code: 'evaluator_success_rate',
        mutate: (input) => {
          input.evaluatorOutcomes = ['failed', 'failed', 'succeeded'];
        },
        expected: 'red',
      },
      {
        code: 'cadence_backlog',
        mutate: (input) => {
          input.cadenceBacklog = 2;
          input.cadenceStagnantTurns = 20;
        },
        expected: 'red',
      },
      {
        code: 'review_backlog',
        mutate: (input) => { input.reviewBacklog = 11; },
        expected: 'yellow',
      },
      {
        code: 'retrieval_backend',
        mutate: (input) => {
          input.retrieval = {
            embeddingsRequested: true,
            providerAvailable: false,
            fallbackReported: false,
          };
        },
        expected: 'red',
      },
      {
        code: 'embedding_index_fresh',
        mutate: (input) => {
          input.embeddingIndex = {
            memoryCount: 3,
            indexedCount: 0,
            revisionLag: 0,
          };
        },
        expected: 'red',
      },
      {
        code: 'prompt_budget',
        mutate: (input) => {
          input.injectionSnapshots = [{
            version: '1.0.0',
            assistant_message_id: 'message_1',
            at: input.checkedAt,
            context_limit: 100,
            total_tokens: 101,
            categories: [],
            engine_blocks: [],
            memory_items: [],
            retrieval_snapshot_id: null,
            warnings: ['context_overflow'],
          }];
        },
        expected: 'red',
      },
      {
        code: 'memory_duplicates',
        mutate: (input) => { input.duplicateClusters = 5; },
        expected: 'yellow',
      },
      {
        code: 'continuity_flags',
        mutate: (input) => { input.unresolvedContinuityFlags = 11; },
        expected: 'yellow',
      },
      {
        code: 'storage_health',
        mutate: (input) => { input.storage.lastWriteFailed = true; },
        expected: 'red',
      },
    ];
    for (const item of cases) {
      const input = healthy();
      item.mutate(input);
      expect(level(input, item.code), item.code).toBe(item.expected);
    }
    expect(buildMemoryHealthReport(healthy()).level).toBe('green');
  });
});
