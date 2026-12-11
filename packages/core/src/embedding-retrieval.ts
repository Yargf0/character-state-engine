// 1.6.3 — optional local-embedding retrieval backend.
//
// A pluggable EmbeddingProvider produces vectors for memory text and queries; an
// EmbeddingVectorAdapter turns those vectors into a VectorSearchAdapter that the
// existing VectorRetrievalProvider / HybridRetrievalProvider already consume.
// Similarity is cosine over an in-memory brute-force index — memory counts stay
// in the low thousands, so no ANN is warranted. Indexes are namespaced per
// provider id + dimension (embeddings from different models are incomparable);
// changing the model produces a fresh namespace and a rebuild.
//
// Tests use a stub provider so vector retrieval can be checked deterministically.
import type {
  MemoryEntry,
  RetrievalIndexMetadata,
  RetrievalQuery,
  StableId,
} from '@character-state-engine/contracts';
import { sha256, stableId } from './utils.js';
import { memoryText } from './retrieval-v2.js';
import type { VectorSearchAdapter, VectorSearchHit } from './retrieval-v2.js';

/**
 * Produces unit-comparable embeddings for a batch of texts. `id` and `dim`
 * define the index namespace; embeddings from providers with a different id or
 * dim are never mixed.
 */
export interface EmbeddingProvider {
  readonly id: string;
  readonly dim: number;
  embed(texts: string[]): Promise<Float32Array[]>;
}

/** Describes a local embedding model for provider selection. */
export interface EmbeddingModelInfo {
  provider_id: string;
  model_id: string;
  dim: number;
  approx_download_mb: number;
  multilingual: boolean;
}

function normalize(vector: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < vector.length; i += 1) sum += vector[i]! * vector[i]!;
  const norm = Math.sqrt(sum);
  if (norm === 0) return vector;
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i += 1) out[i] = vector[i]! / norm;
  return out;
}

function cosine(a: Float32Array, b: Float32Array): number {
  // Both operands are pre-normalized, so the dot product is the cosine.
  const len = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < len; i += 1) dot += a[i]! * b[i]!;
  return dot;
}

interface EmbeddingIndexCache {
  namespace: string;
  canonicalHash: string;
  ids: StableId[];
  vectors: Float32Array[];
}

export const EMBEDDING_CACHE_FORMAT_VERSION = 1 as const;

export interface EmbeddingCacheRecord {
  cache_key: string;
  provider_id: string;
  dimension: number;
  format_version: typeof EMBEDDING_CACHE_FORMAT_VERSION;
  vector: Float32Array;
  created_at: string;
  last_used_at: string;
}

/**
 * Optional persistence seam. Cache failures are deliberately non-fatal: the
 * embedding provider remains the source of recomputable derived data.
 */
export interface EmbeddingCacheStore {
  loadEmbeddingCache(
    cacheKeys: readonly string[],
  ): Promise<EmbeddingCacheRecord[]>;
  saveEmbeddingCache(records: readonly EmbeddingCacheRecord[]): Promise<void>;
}

/**
 * VectorSearchAdapter backed by an EmbeddingProvider with cosine brute-force
 * search. Caches one in-memory index per (namespace, canonical-hash); a changed
 * memory set or a different provider triggers a rebuild.
 */
export class EmbeddingVectorAdapter implements VectorSearchAdapter {
  private cache: EmbeddingIndexCache | null = null;

  constructor(
    private readonly provider: EmbeddingProvider,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly persistentCache?: EmbeddingCacheStore,
  ) {}

  private namespace(): string {
    return `local:${this.provider.id}:${this.provider.dim}`;
  }

  private async cacheKey(text: string): Promise<string> {
    return sha256(`${this.provider.id}|${this.provider.dim}|${text}`);
  }

  private validCachedVector(
    record: EmbeddingCacheRecord | undefined,
  ): record is EmbeddingCacheRecord {
    return Boolean(
      record &&
      record.provider_id === this.provider.id &&
      record.dimension === this.provider.dim &&
      record.format_version === EMBEDDING_CACHE_FORMAT_VERSION &&
      record.vector instanceof Float32Array &&
      record.vector.length === this.provider.dim,
    );
  }

  private async vectors(texts: string[]): Promise<Float32Array[]> {
    const keys = await Promise.all(texts.map((text) => this.cacheKey(text)));
    let persisted = new Map<string, EmbeddingCacheRecord>();
    if (this.persistentCache) {
      try {
        persisted = new Map(
          (await this.persistentCache.loadEmbeddingCache(keys))
            .map((record) => [record.cache_key, record]),
        );
      } catch {
        // CACHE-003: a missing/deleted cache store only causes recomputation.
      }
    }
    const result: Array<Float32Array | undefined> = new Array(texts.length);
    const missingIndices: number[] = [];
    keys.forEach((key, index) => {
      const record = persisted.get(key);
      if (this.validCachedVector(record)) {
        result[index] = record.vector;
      } else {
        missingIndices.push(index);
      }
    });
    if (missingIndices.length > 0) {
      const embedded = await this.provider.embed(
        missingIndices.map((index) => texts[index]!),
      );
      if (embedded.length !== missingIndices.length) {
        throw new Error('EMBEDDING_BATCH_SIZE_MISMATCH');
      }
      const createdAt = this.now();
      const records: EmbeddingCacheRecord[] = [];
      missingIndices.forEach((textIndex, resultIndex) => {
        const vector = embedded[resultIndex];
        if (!vector || vector.length !== this.provider.dim) {
          throw new Error('EMBEDDING_DIMENSION_MISMATCH');
        }
        result[textIndex] = vector;
        records.push({
          cache_key: keys[textIndex]!,
          provider_id: this.provider.id,
          dimension: this.provider.dim,
          format_version: EMBEDDING_CACHE_FORMAT_VERSION,
          vector,
          created_at: createdAt,
          last_used_at: createdAt,
        });
      });
      if (this.persistentCache && records.length > 0) {
        try {
          await this.persistentCache.saveEmbeddingCache(records);
        } catch {
          // Derived cache persistence must never block retrieval.
        }
      }
    }
    return result.map((vector) => vector!);
  }

  async ensureIndex(
    memories: Record<StableId, MemoryEntry>,
    query: RetrievalQuery,
  ): Promise<RetrievalIndexMetadata> {
    const entries = Object.values(memories).sort((a, b) =>
      a.memory_id.localeCompare(b.memory_id),
    );
    const namespace = this.namespace();
    const texts = entries.map((memory) => memoryText(memory, query.actor_names));
    const canonicalHash = await sha256(
      `${namespace}\n${entries.map((memory, index) =>
        `${memory.memory_id}:${texts[index]}`).join('\n')}`,
    );
    if (!this.cache || this.cache.canonicalHash !== canonicalHash) {
      const ids = entries.map((m) => m.memory_id);
      const raw = await this.vectors(texts);
      this.cache = { namespace, canonicalHash, ids, vectors: raw.map(normalize) };
    }
    const builtAt = this.now();
    return {
      index_id: stableId('retrieval_index', `${namespace}:${canonicalHash}`),
      provider: 'vector',
      collection_id: namespace,
      index_version: `${namespace}:${canonicalHash.slice(0, 16)}`,
      scope: query.scope,
      canonical_hash: canonicalHash,
      hash_to_memory_id: {},
      provider_fingerprint: namespace,
      projection_hash_by_memory_id: {},
      item_count: entries.length,
      built_at: builtAt,
      build_id: null,
      build_started_at: null,
      last_successful_build_at: builtAt,
      last_health_check_at: builtAt,
      last_health_status: 'healthy',
      resume_cursor: null,
      status: 'fresh',
      diagnostic_codes: [],
    };
  }

  async query(
    _metadata: RetrievalIndexMetadata,
    text: string,
    limit: number,
  ): Promise<VectorSearchHit[]> {
    if (!this.cache) throw new Error('EMBEDDING_INDEX_NOT_BUILT');
    const [queryVectorRaw] = await this.provider.embed([text]);
    if (!queryVectorRaw) throw new Error('EMBEDDING_QUERY_FAILED');
    const queryVector = normalize(queryVectorRaw);
    const scored = this.cache.ids.map((memoryId, index) => ({
      memory_id: memoryId,
      score: cosine(queryVector, this.cache!.vectors[index]!),
    }));
    scored.sort((a, b) => b.score - a.score || a.memory_id.localeCompare(b.memory_id));
    return scored.slice(0, limit).map((hit, index) => ({
      memory_id: hit.memory_id,
      rank: index + 1,
      score: hit.score,
    }));
  }
}
