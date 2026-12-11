import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETRIEVAL_WEIGHTS,
  type MemoryEntry,
  type RetrievalIndexMetadata,
  type RetrievalQuery,
  type RetrievalWeightsConfig,
  type StableId,
} from '@character-state-engine/contracts';
import {
  HybridRetrievalProvider,
  LexicalRetrievalProvider,
  memoryText,
  memoryTopicTag,
  VectorRetrievalProvider,
  type VectorSearchAdapter,
} from './retrieval-v2.js';

function memory(
  id: StableId,
  event: string,
  options: Partial<MemoryEntry> = {},
): MemoryEntry {
  return {
    schema_version: '1.0.0',
    memory_id: id,
    character_id: 'alice',
    memory_type: 'episodic',
    status: 'accepted',
    participants: ['alice', 'user'],
    event,
    emotional_meaning: null,
    consequence: null,
    knowledge_scope: { alice: 'full' },
    importance: 'medium',
    salience: 0.5,
    recall_cues: [],
    source_event_ids: [`event_${id}`],
    occurred_at: { message_id: `message_${id}`, world_time: null },
    created_revision: 2,
    last_recalled_revision: null,
    recall_count: 0,
    supersedes: [],
    retention: 'normal',
    alias_terms: [],
    superseded_by: null,
    campaign_id: 'campaign_retrieval_001',
    branch_id: 'branch_retrieval_001',
    ...options,
  };
}

const query: RetrievalQuery = {
  query: 'scarlet vault',
  scope: {
    campaign_id: 'campaign_retrieval_001',
    branch_id: 'branch_retrieval_001',
    character_id: 'alice',
    character_instance_id: 'instance_alice',
    actor_id: 'alice',
  },
  current_revision: 10,
  limit: 3,
  candidate_limit: 12,
  include_statuses: ['accepted', 'active', 'consolidated', 'disputed'],
};

class FixedVectorAdapter implements VectorSearchAdapter {
  constructor(
    private readonly hits: Array<{ memory_id: StableId; rank: number; score: number | null }>,
    private readonly failure: Error | null = null,
  ) {}

  async ensureIndex(
    memories: Record<StableId, MemoryEntry>,
    input: RetrievalQuery,
  ): Promise<RetrievalIndexMetadata> {
    if (this.failure) throw this.failure;
    return {
      index_id: 'retrieval_index_test_001',
      provider: 'vector',
      collection_id: 'character-engine:test',
      index_version: 'test-v1',
      scope: input.scope,
      canonical_hash: 'a'.repeat(64),
      hash_to_memory_id: {},
      provider_fingerprint: 'test-provider',
      projection_hash_by_memory_id: {},
      item_count: Object.keys(memories).length,
      built_at: '2026-07-21T00:00:00.000Z',
      build_id: null,
      build_started_at: null,
      last_successful_build_at: '2026-07-21T00:00:00.000Z',
      last_health_check_at: null,
      last_health_status: 'unknown',
      resume_cursor: null,
      status: 'fresh',
      diagnostic_codes: [],
    };
  }

  async query(): Promise<typeof this.hits> {
    return this.hits;
  }
}

describe('Memory retrieval v2', () => {
  const memories = {
    memory_alias: memory('memory_alias', 'Alice remembers the red archive.', {
      alias_terms: ['scarlet vault'],
      importance: 'high',
    }),
    memory_semantic: memory('memory_semantic', 'The vault contains a sealed letter.'),
    memory_other_branch: memory('memory_other_branch', 'The scarlet vault collapsed.', {
      branch_id: 'branch_other_001',
      importance: 'critical',
    }),
    memory_unknown: memory('memory_unknown', 'A scarlet vault exists.', {
      knowledge_scope: { alice: 'unknown' },
    }),
    memory_superseded: memory('memory_superseded', 'Old scarlet vault coordinates.', {
      status: 'superseded',
    }),
  };

  it('uses aliases while excluding another branch, unknown knowledge, and obsolete state', async () => {
    const result = await new LexicalRetrievalProvider().retrieve(memories, query);
    expect(result.memories.map((value) => value.memory_id)).toContain('memory_alias');
    expect(result.memories.map((value) => value.memory_id)).not.toContain('memory_other_branch');
    expect(result.memories.map((value) => value.memory_id)).not.toContain('memory_unknown');
    expect(result.memories.map((value) => value.memory_id)).not.toContain('memory_superseded');
    expect(
      result.trace.candidates.find((value) => value.memory.memory_id === 'memory_other_branch')
        ?.reason_codes,
    ).toContain('branch_mismatch');
  });

  it('TAG-001 builds a deterministic owner-first topic tag', () => {
    const tagged = memory('memory_tagged', 'The sealed letter changed hands.', {
      character_id: 'actor_focus',
      participants: ['actor_zed', 'actor_focus', 'actor_amy', 'actor_zed'],
    });
    const names = {
      actor_zed: 'Zed',
      actor_amy: 'Amy',
      actor_focus: 'Mara',
    };
    expect(memoryTopicTag(tagged, names)).toBe(
      '[Mara, Amy, Zed — sealed letter changed hands]',
    );
    expect(memoryText(tagged, { ...names })).toBe(memoryText(tagged, names));
  });

  it('TAG-002 degrades without known actors or an event label without an empty tag', () => {
    const sparse = memory('memory_sparse', '', {
      character_id: '',
      participants: [],
    });
    expect(memoryTopicTag(sparse, {})).toBe('');
    expect(memoryText(sparse, {})).not.toContain('[ — ]');
  });

  it('fuses lexical and semantic ranks deterministically', async () => {
    const provider = new HybridRetrievalProvider(
      new VectorRetrievalProvider(new FixedVectorAdapter([
        { memory_id: 'memory_semantic', rank: 1, score: 0.91 },
        { memory_id: 'memory_alias', rank: 2, score: 0.83 },
      ])),
    );
    const first = await provider.retrieve(memories, query);
    const second = await provider.retrieve(memories, query);

    expect(first.memories.map((value) => value.memory_id))
      .toEqual(second.memories.map((value) => value.memory_id));
    expect(first.trace.provider).toBe('hybrid');
    expect(first.trace.fallback_used).toBe(false);
    expect(first.trace.candidates.find((value) => value.memory.memory_id === 'memory_semantic')
      ?.reason_codes).toContain('semantic_rank');
  });

  it('falls back to lexical retrieval when Vector Storage is unavailable', async () => {
    const provider = new HybridRetrievalProvider(
      new VectorRetrievalProvider(
        new FixedVectorAdapter([], new Error('VECTOR_HOST_API_UNAVAILABLE')),
      ),
    );
    const result = await provider.retrieve(memories, query);
    expect(result.trace.provider).toBe('hybrid');
    expect(result.trace.fallback_used).toBe(true);
    expect(result.trace.fallback_code).toContain('VECTOR_HOST_API_UNAVAILABLE');
    expect(result.memories.map((value) => value.memory_id)).toContain('memory_alias');
  });

  // 1.6.2 — weights extracted to config; the runtime default must reproduce the
  // pre-1.6.2 scoring byte-for-byte, and every trace stamps its weight set.
  it('RETRIEVAL-WEIGHTS-001 default config reproduces the implicit-default scoring', async () => {
    const implicitDefault = await new LexicalRetrievalProvider().retrieve(memories, query);
    const explicitDefault = await new LexicalRetrievalProvider(
      undefined,
      DEFAULT_RETRIEVAL_WEIGHTS,
    ).retrieve(memories, query);
    const scores = (result: Awaited<ReturnType<LexicalRetrievalProvider['retrieve']>>) =>
      result.trace.candidates
        .map((candidate) => `${candidate.memory.memory_id}:${candidate.final_score}`)
        .sort();
    expect(scores(explicitDefault)).toEqual(scores(implicitDefault));
    expect(implicitDefault.trace.weights_version).toBe('topic-tag-1');
  });

  it('RETRIEVAL-WEIGHTS-002 custom weights change ranking without touching canonical', async () => {
    const keywordOnly: RetrievalWeightsConfig = {
      ...DEFAULT_RETRIEVAL_WEIGHTS,
      contract_version: 'test-keyword-only',
      importance: 0,
      salience: 0,
      recency: 0,
      unresolved: 0,
      pinned: 0,
    };
    const tuned = await new LexicalRetrievalProvider(undefined, keywordOnly).retrieve(
      memories,
      query,
    );
    expect(tuned.trace.weights_version).toBe('test-keyword-only');
    const aliasDefault = (
      await new LexicalRetrievalProvider().retrieve(memories, query)
    ).trace.candidates.find((c) => c.memory.memory_id === 'memory_alias');
    const aliasTuned = tuned.trace.candidates.find(
      (c) => c.memory.memory_id === 'memory_alias',
    );
    // memory_alias is high-importance: zeroing the importance weight lowers its score.
    expect(aliasTuned!.final_score).toBeLessThan(aliasDefault!.final_score);
  });

  it('QUERY-001 preserves the single-query scoring path when sub_queries are absent', async () => {
    const provider = new LexicalRetrievalProvider();
    const absent = await provider.retrieve(memories, query);
    const explicitlyUndefined = await provider.retrieve(memories, {
      ...query,
      sub_queries: undefined,
    });
    const scoring = (result: typeof absent) => result.trace.candidates.map((candidate) => ({
      memory_id: candidate.memory.memory_id,
      lexical_score: candidate.lexical_score,
      final_score: candidate.final_score,
      final_rank: candidate.final_rank,
      included: candidate.included,
      reason_codes: candidate.reason_codes,
    }));
    expect(scoring(explicitlyUndefined)).toEqual(scoring(absent));
    expect(explicitlyUndefined.trace.query_hash).toBe(absent.trace.query_hash);
  });

  it('combines normalized lexical sub-query scores before selection', async () => {
    const weightedMemories = {
      red: memory('red', 'The red signal appeared.'),
      blue: memory('blue', 'The blue signal appeared.'),
    };
    const result = await new LexicalRetrievalProvider().retrieve(weightedMemories, {
      ...query,
      query: 'signal',
      sub_queries: [
        { text: 'red', weight: 1 / 3 },
        { text: 'blue', weight: 2 / 3 },
      ],
      sub_query_weights_version: 'triangular-messages-2-v1',
    });
    const score = (id: string) => result.trace.candidates
      .find((candidate) => candidate.memory.memory_id === id)!.final_score;
    expect(score('blue')).toBeGreaterThan(score('red'));
    expect(result.trace.weights_version).toContain('triangular-messages-2-v1');
  });
});
