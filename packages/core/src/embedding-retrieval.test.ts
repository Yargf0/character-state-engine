import { describe, expect, it, vi } from 'vitest';
import type { MemoryEntry, RetrievalQuery, StableId } from '@character-state-engine/contracts';
import {
  EmbeddingVectorAdapter,
  type EmbeddingCacheRecord,
  type EmbeddingCacheStore,
  type EmbeddingProvider,
} from './embedding-retrieval.js';
import { HybridRetrievalProvider, VectorRetrievalProvider } from './retrieval-v2.js';

// Deterministic stub: a tiny hand-built concept space so paraphrases that share
// a concept land near each other, exercising the semantic path without a real
// model. Each concept maps to one axis of a fixed-dim vector.
const CONCEPTS: Record<string, number> = {
  vault: 0, treasure: 0, sokrovish: 0, // treasure concept
  betray: 1, traitor: 1, predatel: 1, // betrayal concept
  water: 2, drown: 2, voda: 2, // water concept
  sword: 3, mech: 3, klinok: 3, // blade concept
};
const DIM = 4;

function stubEmbed(text: string): Float32Array {
  const vector = new Float32Array(DIM);
  const lower = text.toLocaleLowerCase();
  for (const [term, axis] of Object.entries(CONCEPTS)) {
    if (lower.includes(term)) vector[axis] += 1;
  }
  return vector;
}

function stubProvider(id = 'stub', dim = DIM): EmbeddingProvider {
  return {
    id,
    dim,
    embed: vi.fn(async (texts: string[]) => texts.map(stubEmbed)),
  };
}

class MemoryEmbeddingCache implements EmbeddingCacheStore {
  readonly records = new Map<string, EmbeddingCacheRecord>();

  async loadEmbeddingCache(keys: readonly string[]): Promise<EmbeddingCacheRecord[]> {
    return keys.flatMap((key) => {
      const value = this.records.get(key);
      return value ? [value] : [];
    });
  }

  async saveEmbeddingCache(records: readonly EmbeddingCacheRecord[]): Promise<void> {
    for (const record of records) this.records.set(record.cache_key, record);
  }
}

function memory(id: string, event: string, extra: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    schema_version: '1.0.0',
    memory_id: id as StableId,
    character_id: 'alice' as StableId,
    memory_type: 'episodic',
    status: 'accepted',
    participants: ['alice' as StableId, 'user' as StableId],
    event,
    emotional_meaning: null,
    consequence: null,
    knowledge_scope: { alice: 'full' },
    importance: 'medium',
    salience: 0.5,
    recall_cues: [],
    source_event_ids: [`ev_${id}` as StableId],
    occurred_at: { message_id: `msg_${id}` as StableId, world_time: null },
    created_revision: 2,
    last_recalled_revision: null,
    recall_count: 0,
    supersedes: [],
    retention: 'normal',
    alias_terms: [],
    superseded_by: null,
    campaign_id: 'camp' as StableId,
    branch_id: 'branch' as StableId,
    ...extra,
  };
}

const memories: Record<StableId, MemoryEntry> = {
  m_vault: memory('m_vault', 'The hero hid the treasure in the vault.'),
  m_betray: memory('m_betray', 'His brother turned traitor and betrayed the plan.'),
  m_water: memory('m_water', 'As a child he nearly drowned in deep water.'),
  m_noise: memory('m_noise', 'The cook simmered barley stew for supper.'),
};

const query: RetrievalQuery = {
  query: 'where is the treasure hidden',
  scope: {
    campaign_id: 'camp' as StableId,
    branch_id: 'branch' as StableId,
    character_id: 'alice' as StableId,
    character_instance_id: 'inst' as StableId,
    actor_id: 'alice' as StableId,
  },
  current_revision: 5,
  limit: 3,
  candidate_limit: 10,
  include_statuses: ['accepted', 'active', 'consolidated', 'disputed'],
};

describe('EmbeddingVectorAdapter (1.6.3)', () => {
  it('EMBED-ADAPTER-001 ranks by cosine so a paraphrase surfaces the concept match', async () => {
    const adapter = new EmbeddingVectorAdapter(stubProvider());
    const metadata = await adapter.ensureIndex(memories, query);
    const hits = await adapter.query(metadata, query.query, 3);
    // "treasure hidden" shares the treasure concept only with m_vault.
    expect(hits[0]?.memory_id).toBe('m_vault');
    expect(hits[0]!.score).toBeGreaterThan(0);
  });

  it('EMBED-ADAPTER-002 namespaces per provider id + dim and rebuilds on change', async () => {
    const provider = stubProvider();
    const adapter = new EmbeddingVectorAdapter(provider);
    const first = await adapter.ensureIndex(memories, query);
    // Same memories → cached, embed not called again.
    const embedCalls = (provider.embed as ReturnType<typeof vi.fn>).mock.calls.length;
    const second = await adapter.ensureIndex(memories, query);
    expect(second.canonical_hash).toBe(first.canonical_hash);
    expect((provider.embed as ReturnType<typeof vi.fn>).mock.calls.length).toBe(embedCalls);
    // Changed memory set → new hash + rebuild.
    const grown = { ...memories, m_extra: memory('m_extra', 'A new sword was forged.') };
    const third = await adapter.ensureIndex(grown, query);
    expect(third.canonical_hash).not.toBe(first.canonical_hash);
    expect(first.collection_id).toBe('local:stub:4');
    expect(new EmbeddingVectorAdapter(stubProvider('other', 8))).toBeDefined();
  });

  it('EMBED-ADAPTER-003 drives HybridRetrievalProvider end to end', async () => {
    const provider = new VectorRetrievalProvider(new EmbeddingVectorAdapter(stubProvider()));
    const hybrid = new HybridRetrievalProvider(provider);
    const result = await hybrid.retrieve(memories, query);
    expect(result.trace.provider).toBe('hybrid');
    expect(result.trace.fallback_used).toBe(false);
    expect(result.memories.map((m) => m.memory_id)).toContain('m_vault');
  });

  it('EMBED-ADAPTER-004 falls back to lexical when the model is unavailable', async () => {
    const failing: EmbeddingProvider = {
      id: 'failing',
      dim: DIM,
      embed: async () => {
        throw new Error('MODEL_UNAVAILABLE');
      },
    };
    const hybrid = new HybridRetrievalProvider(
      new VectorRetrievalProvider(new EmbeddingVectorAdapter(failing)),
    );
    const result = await hybrid.retrieve(memories, query);
    expect(result.trace.fallback_used).toBe(true);
    expect(result.trace.fallback_code).toContain('MODEL_UNAVAILABLE');
  });

  it('CACHE-001 reuses persisted vectors across adapter instances', async () => {
    const cache = new MemoryEmbeddingCache();
    const firstProvider = stubProvider();
    await new EmbeddingVectorAdapter(
      firstProvider,
      () => '2026-07-26T00:00:00.000Z',
      cache,
    ).ensureIndex(memories, query);
    expect(firstProvider.embed).toHaveBeenCalledOnce();

    const reopenedProvider = stubProvider();
    await new EmbeddingVectorAdapter(
      reopenedProvider,
      () => '2026-07-26T00:01:00.000Z',
      cache,
    ).ensureIndex(memories, query);
    expect(reopenedProvider.embed).not.toHaveBeenCalled();
  });

  it('CACHE-002 provider id changes produce cache misses instead of mixed vectors', async () => {
    const cache = new MemoryEmbeddingCache();
    await new EmbeddingVectorAdapter(stubProvider('first'), undefined, cache)
      .ensureIndex(memories, query);
    const changed = stubProvider('second');
    await new EmbeddingVectorAdapter(changed, undefined, cache)
      .ensureIndex(memories, query);
    expect(changed.embed).toHaveBeenCalledOnce();
    expect(new Set([...cache.records.values()].map((record) => record.provider_id)))
      .toEqual(new Set(['first', 'second']));
  });

  it('CACHE-003 recomputes when persistent cache access is lost', async () => {
    const unavailable: EmbeddingCacheStore = {
      loadEmbeddingCache: async () => {
        throw new Error('CACHE_STORE_MISSING');
      },
      saveEmbeddingCache: async () => {
        throw new Error('CACHE_STORE_MISSING');
      },
    };
    const provider = stubProvider();
    await expect(new EmbeddingVectorAdapter(provider, undefined, unavailable)
      .ensureIndex(memories, query)).resolves.toMatchObject({ status: 'fresh' });
    expect(provider.embed).toHaveBeenCalledOnce();
  });
});
