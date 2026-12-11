import {
  DEFAULT_RETRIEVAL_WEIGHTS,
  RETRIEVAL_CONTRACT_VERSION,
  type MemoryEntry,
  type RetrievalCandidate,
  type RetrievalIndexMetadata,
  type RetrievalProvider,
  type RetrievalQuery,
  type RetrievalResult,
  type RetrievalWeightsConfig,
  type StableId,
} from '@character-state-engine/contracts';
import { sha256 } from './utils.js';
import { createTokenCounter } from './token-counter.js';
import type { TokenCounter } from './prompt-packer.js';

const IMPORTANCE_WEIGHT: Record<MemoryEntry['importance'], number> = {
  low: 0.15,
  medium: 0.4,
  high: 0.7,
  critical: 1,
};

/** Semantic ranking is RRF-based, not lexical-weight tuned. */
const VECTOR_WEIGHTS_VERSION = 'vector-semantic';
const SUB_QUERY_WEIGHTS_VERSION = 'triangular-q1';
const TOPIC_LABEL_WORD_LIMIT = 6;
const TOPIC_STOP_WORDS = new Set([
  'a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on',
  'or', 'the', 'to', 'was', 'were', 'with',
  'а', 'без', 'был', 'была', 'были', 'в', 'во', 'для', 'и', 'из', 'к',
  'на', 'о', 'от', 'по', 'с', 'со', 'у',
]);

function terms(value: string): Set<string> {
  return new Set(
    value.toLocaleLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((item) => item.length >= 2),
  );
}

function phrases(value: string): Set<string> {
  const values = [...terms(value)];
  return new Set(values.slice(0, -1).map((item, index) => `${item} ${values[index + 1]}`));
}

function actorName(
  actorId: StableId,
  actorNames: Readonly<Record<StableId, string>>,
): string {
  const displayName = actorNames[actorId]?.trim();
  // Stable ids stay atomic when the host has no canonical display name. Turning
  // `char_hero` into two common words would make every memory match "hero".
  return displayName || actorId.trim();
}

function fallbackEventLabel(event: string): string {
  const words = event
    .match(/[\p{L}\p{N}_-]+/gu)
    ?.map((word) => word.trim())
    .filter((word) => word.length > 1 && !TOPIC_STOP_WORDS.has(word.toLocaleLowerCase()))
    ?? [];
  const meaningful = words.slice(0, TOPIC_LABEL_WORD_LIMIT);
  if (meaningful.length > 0) return meaningful.join(' ');
  return event.trim().split(/\s+/u).filter(Boolean).slice(0, TOPIC_LABEL_WORD_LIMIT).join(' ');
}

/**
 * Deterministic retrieval-only prefix. It formats canonical memory fields and
 * optional host-provided display names; it never mutates canonical state.
 */
export function memoryTopicTag(
  memory: MemoryEntry,
  actorNames: Readonly<Record<StableId, string>> = {},
  eventLabel?: string | null,
): string {
  const owner = memory.character_id?.trim();
  const others = [...new Set(memory.participants.filter((id) => id && id !== owner))]
    .sort((left, right) => left.localeCompare(right));
  const actorIds = owner ? [owner, ...others] : others;
  const actors = actorIds.map((id) => actorName(id, actorNames)).filter(Boolean);
  const label = eventLabel?.trim() || fallbackEventLabel(memory.event);
  if (actors.length > 0 && label) return `[${actors.join(', ')} — ${label}]`;
  if (actors.length > 0) return `[${actors.join(', ')}]`;
  if (label) return `[${label}]`;
  return '';
}

export function memoryText(
  memory: MemoryEntry,
  actorNames: Readonly<Record<StableId, string>> = {},
): string {
  const topicTag = memoryTopicTag(memory, actorNames);
  return [
    topicTag,
    memory.event,
    memory.emotional_meaning,
    memory.consequence,
    ...(memory.recall_cues ?? []),
    ...(memory.alias_terms ?? []),
  ].filter(Boolean).join(' ');
}

function scopeReason(memory: MemoryEntry, query: RetrievalQuery): RetrievalCandidate['reason_codes'][number] | null {
  if (memory.character_id !== query.scope.character_id) return 'scope_mismatch';
  if (memory.campaign_id && memory.campaign_id !== query.scope.campaign_id) return 'scope_mismatch';
  if (memory.branch_id && memory.branch_id !== query.scope.branch_id) return 'branch_mismatch';
  if (!query.include_statuses.includes(memory.status)) return 'obsolete';
  const knowledge = memory.knowledge_scope[query.scope.actor_id];
  if (!knowledge || knowledge === 'unknown') return 'knowledge_scope_mismatch';
  if (['superseded', 'invalidated', 'rejected', 'archived'].includes(memory.status)) return 'obsolete';
  return null;
}

async function lexicalCandidatesForText(
  memories: Record<StableId, MemoryEntry>,
  query: RetrievalQuery,
  counter: TokenCounter,
  weights: RetrievalWeightsConfig,
): Promise<RetrievalCandidate[]> {
  const queryTerms = terms(query.query);
  const queryPhrases = phrases(query.query);
  return Promise.all(Object.values(memories).map(async (memory) => {
    const blocked = scopeReason(memory, query);
    const reasons: RetrievalCandidate['reason_codes'] = blocked ? [blocked] : [];
    if (!query.include_statuses.includes(memory.status) && !blocked) reasons.push('obsolete');
    const text = memoryText(memory, query.actor_names);
    const memoryTerms = terms(text);
    const memoryPhrases = phrases(text);
    const overlap = [...queryTerms].filter((term) => memoryTerms.has(term)).length;
    const phraseOverlap = [...queryPhrases].filter((phrase) => memoryPhrases.has(phrase)).length;
    const keyword = queryTerms.size ? overlap / queryTerms.size : 0;
    const phraseScore = queryPhrases.size ? phraseOverlap / queryPhrases.size : 0;
    const participant = memory.participants.some((value) => queryTerms.has(value.toLocaleLowerCase())) ? 1 : 0;
    const age = Math.max(0, query.current_revision - memory.created_revision);
    const recency = 1 / (1 + age / 25);
    const unresolved = memory.status === 'active' || /unresolved|unfinished|pending|\u043e\u043f\u0430\u0441|\u043d\u0435\u0440\u0435\u0448/iu.test(memory.consequence ?? '') ? 1 : 0;
    const pinned = ['pinned', 'protected', 'never_compact'].includes(memory.retention ?? 'normal') ? 1 : 0;
    if (overlap) reasons.push('lexical_term_match');
    if (phraseOverlap) reasons.push('lexical_phrase_match');
    if (participant) reasons.push('participant_match');
    if (memory.importance !== 'low') reasons.push('importance_boost');
    if (memory.salience > 0.5) reasons.push('salience_boost');
    if (recency > 0.5) reasons.push('recency_boost');
    if (unresolved) reasons.push('unresolved_boost');
    if (pinned) reasons.push('pinned_boost');
    const hasSignal = queryTerms.size === 0 || overlap || phraseOverlap || participant || pinned;
    const score = blocked || reasons.includes('obsolete') || !hasSignal
      ? 0
      : weights.keyword * keyword + weights.phrase * phraseScore + weights.participant * participant +
        weights.importance * IMPORTANCE_WEIGHT[memory.importance] + weights.salience * Math.max(0, Math.min(1, memory.salience)) +
        weights.recency * recency + weights.unresolved * unresolved + weights.pinned * pinned;
    if (score < weights.threshold && !blocked && !reasons.includes('obsolete')) reasons.push('below_threshold');
    return {
      memory,
      lexical_score: score,
      vector_score: null,
      vector_rank: null,
      final_score: score,
      final_rank: null,
      included: false,
      token_cost: Math.max(1, await counter.count(text)),
      reason_codes: [...new Set(reasons)],
    };
  }));
}

function hasSubQueries(query: RetrievalQuery): boolean {
  return Boolean(query.sub_queries?.some(
    (item) => item.text.trim() && Number.isFinite(item.weight) && item.weight > 0,
  ));
}

async function lexicalCandidates(
  memories: Record<StableId, MemoryEntry>,
  query: RetrievalQuery,
  counter: TokenCounter,
  weights: RetrievalWeightsConfig,
): Promise<RetrievalCandidate[]> {
  // QUERY-001: the old single-query code path is intentionally untouched.
  if (!hasSubQueries(query)) {
    return lexicalCandidatesForText(memories, query, counter, weights);
  }
  const { weightedLexicalCandidates } = await import('./weighted-retrieval.js');
  return weightedLexicalCandidates(query, (text) => {
    const singleQuery: RetrievalQuery = { ...query, query: text };
    delete singleQuery.sub_queries;
    return lexicalCandidatesForText(memories, singleQuery, counter, weights);
  });
}

function queryHashInput(query: RetrievalQuery): string | {
  query: string;
  sub_queries: Array<{ text: string; weight: number }>;
  sub_query_weights_version: string | null;
} {
  return !hasSubQueries(query)
    ? query.query
    : {
        query: query.query,
        sub_queries: query.sub_queries!,
        sub_query_weights_version: query.sub_query_weights_version ?? null,
      };
}

function weightsVersion(base: string, query: RetrievalQuery): string {
  const count = query.sub_queries?.length ?? 0;
  const subQueryVersion = query.sub_query_weights_version ??
    `${SUB_QUERY_WEIGHTS_VERSION}x${count}`;
  return hasSubQueries(query) ? `${base}+${subQueryVersion}` : base;
}

function selectDiverse(candidates: RetrievalCandidate[], limit: number, threshold = 0.15): RetrievalCandidate[] {
  const ranked = candidates
    .filter((value) => value.final_score >= threshold && !value.reason_codes.some((reason) => ['scope_mismatch', 'branch_mismatch', 'knowledge_scope_mismatch', 'obsolete'].includes(reason)))
    .sort((left, right) => right.final_score - left.final_score || left.memory.memory_id.localeCompare(right.memory.memory_id));
  const selected = new Set<StableId>();
  const sourceCount = new Map<StableId, number>();
  for (const candidate of ranked) {
    const source = candidate.memory.source_event_ids[0] ?? candidate.memory.memory_id;
    const count = sourceCount.get(source) ?? 0;
    if (count >= 2 && ranked.length > limit) {
      candidate.reason_codes.push('duplicate_source');
      continue;
    }
    selected.add(candidate.memory.memory_id);
    candidate.reason_codes.push('diversity_selected');
    sourceCount.set(source, count + 1);
    if (selected.size >= limit) break;
  }
  let rank = 0;
  for (const candidate of candidates.sort((left, right) => right.final_score - left.final_score)) {
    candidate.included = selected.has(candidate.memory.memory_id);
    candidate.final_rank = candidate.included ? ++rank : null;
  }
  return candidates;
}

export class LexicalRetrievalProvider implements RetrievalProvider {
  readonly id = 'lexical' as const;
  readonly weights: RetrievalWeightsConfig;

  constructor(
    private counter: TokenCounter = createTokenCounter(),
    weights: RetrievalWeightsConfig = DEFAULT_RETRIEVAL_WEIGHTS,
  ) {
    this.weights = weights;
  }

  setTokenCounter(counter: TokenCounter): void {
    this.counter = counter;
  }

  async retrieve(
    memories: Record<StableId, MemoryEntry>,
    query: RetrievalQuery,
  ): Promise<RetrievalResult> {
    const candidates = selectDiverse(
      await lexicalCandidates(memories, query, this.counter, this.weights),
      query.limit,
      this.weights.threshold,
    );
    return {
      memories: candidates.filter((value) => value.included).map((value) => value.memory),
      trace: {
        contract_version: RETRIEVAL_CONTRACT_VERSION,
        weights_version: weightsVersion(this.weights.contract_version, query),
        provider: 'lexical',
        fallback_used: false,
        fallback_code: null,
        index_version: null,
        query_hash: await sha256(queryHashInput(query)),
        token_count_accuracy: this.counter.accuracy ?? 'approximate',
        token_count_source: this.counter.source ?? 'legacy_counter',
        candidates,
        created_at: new Date().toISOString(),
      },
    };
  }
}

export interface VectorSearchHit {
  memory_id: StableId;
  rank: number;
  score: number | null;
}

export interface VectorSearchAdapter {
  ensureIndex(
    memories: Record<StableId, MemoryEntry>,
    query: RetrievalQuery,
  ): Promise<RetrievalIndexMetadata>;
  query(
    metadata: RetrievalIndexMetadata,
    text: string,
    limit: number,
  ): Promise<VectorSearchHit[]>;
}

export class VectorRetrievalProvider implements RetrievalProvider {
  readonly id = 'vector' as const;

  constructor(
    private readonly adapter: VectorSearchAdapter,
    private counter: TokenCounter = createTokenCounter(),
  ) {}

  setTokenCounter(counter: TokenCounter): void {
    this.counter = counter;
  }

  async retrieve(
    memories: Record<StableId, MemoryEntry>,
    query: RetrievalQuery,
  ): Promise<RetrievalResult> {
    const metadata = await this.adapter.ensureIndex(memories, query);
    let hits: VectorSearchHit[];
    if (!hasSubQueries(query)) {
      hits = await this.adapter.query(metadata, query.query, query.candidate_limit);
    } else {
      const { weightedVectorHits } = await import('./weighted-retrieval.js');
      hits = await weightedVectorHits(
        query,
        (text) => this.adapter.query(metadata, text, query.candidate_limit),
      );
    }
    const hitById = new Map(hits.map((value) => [value.memory_id, value]));
    const candidates = await Promise.all(Object.values(memories).map(async (memory) => {
      const blocked = scopeReason(memory, query);
      const hit = hitById.get(memory.memory_id);
      const rankScore = hit ? 1 / (60 + Math.max(1, hit.rank)) : 0;
      const reasons: RetrievalCandidate['reason_codes'] = blocked
        ? [blocked]
        : hit
          ? ['semantic_rank']
          : ['below_threshold'];
      return {
        memory,
        lexical_score: null,
        vector_score: hit?.score ?? null,
        vector_rank: hit?.rank ?? null,
        final_score: blocked ? 0 : rankScore * 20,
        final_rank: null,
        included: false,
        token_cost: Math.max(
          1,
          await this.counter.count(memoryText(memory, query.actor_names)),
        ),
        reason_codes: reasons,
      } satisfies RetrievalCandidate;
    }));
    selectDiverse(candidates, query.limit);
    return {
      memories: candidates.filter((value) => value.included).map((value) => value.memory),
      trace: {
        contract_version: RETRIEVAL_CONTRACT_VERSION,
        weights_version: weightsVersion(VECTOR_WEIGHTS_VERSION, query),
        provider: 'vector',
        fallback_used: false,
        fallback_code: null,
        index_version: metadata.index_version,
        query_hash: await sha256(queryHashInput(query)),
        token_count_accuracy: this.counter.accuracy ?? 'approximate',
        token_count_source: this.counter.source ?? 'legacy_counter',
        candidates,
        created_at: new Date().toISOString(),
      },
    };
  }
}

export class HybridRetrievalProvider implements RetrievalProvider {
  readonly id = 'hybrid' as const;
  private readonly lexical: LexicalRetrievalProvider;

  constructor(
    private readonly vector: VectorRetrievalProvider,
    counter: TokenCounter = createTokenCounter(),
    weights: RetrievalWeightsConfig = DEFAULT_RETRIEVAL_WEIGHTS,
  ) {
    this.lexical = new LexicalRetrievalProvider(counter, weights);
  }

  setTokenCounter(counter: TokenCounter): void {
    this.lexical.setTokenCounter(counter);
    this.vector.setTokenCounter(counter);
  }

  async retrieve(
    memories: Record<StableId, MemoryEntry>,
    query: RetrievalQuery,
  ): Promise<RetrievalResult> {
    const lexical = await this.lexical.retrieve(memories, { ...query, limit: query.candidate_limit });
    let vector: RetrievalResult;
    try {
      vector = await this.vector.retrieve(memories, { ...query, limit: query.candidate_limit });
    } catch (error) {
      lexical.trace.provider = 'hybrid';
      lexical.trace.fallback_used = true;
      lexical.trace.fallback_code = error instanceof Error ? error.message.slice(0, 160) : 'VECTOR_UNAVAILABLE';
      lexical.trace.candidates = selectDiverse(lexical.trace.candidates, query.limit);
      lexical.memories = lexical.trace.candidates.filter((value) => value.included).map((value) => value.memory);
      return lexical;
    }
    const lexicalById = new Map(lexical.trace.candidates.map((value) => [value.memory.memory_id, value]));
    const vectorById = new Map(vector.trace.candidates.map((value) => [value.memory.memory_id, value]));
    const lexicalRank = new Map(
      [...lexical.trace.candidates]
        .sort((a, b) => (b.lexical_score ?? 0) - (a.lexical_score ?? 0))
        .map((value, index) => [value.memory.memory_id, index + 1]),
    );
    const candidates = Object.values(memories).map((memory) => {
      const left = lexicalById.get(memory.memory_id)!;
      const right = vectorById.get(memory.memory_id)!;
      const leftRank = lexicalRank.get(memory.memory_id);
      const rightRank = right.vector_rank;
      const rrf = (leftRank ? 1 / (60 + leftRank) : 0) + (rightRank ? 1 / (60 + rightRank) : 0);
      return {
        ...left,
        vector_score: right.vector_score,
        vector_rank: right.vector_rank,
        final_score: rrf * 20,
        reason_codes: [...new Set([...left.reason_codes, ...right.reason_codes])],
      } satisfies RetrievalCandidate;
    });
    selectDiverse(candidates, query.limit);
    return {
      memories: candidates.filter((value) => value.included).map((value) => value.memory),
      trace: {
        contract_version: RETRIEVAL_CONTRACT_VERSION,
        weights_version: lexical.trace.weights_version,
        provider: 'hybrid',
        fallback_used: false,
        fallback_code: null,
        index_version: vector.trace.index_version,
        query_hash: lexical.trace.query_hash,
        token_count_accuracy: lexical.trace.token_count_accuracy,
        token_count_source: lexical.trace.token_count_source,
        candidates,
        created_at: new Date().toISOString(),
      },
    };
  }
}
