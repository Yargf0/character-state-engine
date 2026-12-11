import type { MemoryEntry, StableId } from '@character-state-engine/contracts';

const IMPORTANCE_WEIGHT: Record<MemoryEntry['importance'], number> = {
  low: 0.15,
  medium: 0.4,
  high: 0.7,
  critical: 1,
};

export interface RetrievalOptions {
  actorId: StableId;
  query: string;
  currentRevision: number;
  limit?: number;
}

export interface RetrievedMemory {
  memory: MemoryEntry;
  score: number;
}

function terms(value: string): Set<string> {
  return new Set(
    value
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}_]+/u)
      .filter((item) => item.length >= 2),
  );
}

function phrases(value: string): Set<string> {
  const ordered = [
    ...value
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}_]+/u)
      .filter((item) => item.length >= 2),
  ];
  return new Set(
    ordered.slice(0, -1).map((item, index) => `${item} ${ordered[index + 1]}`),
  );
}

export function retrieveMemories(
  memories: Record<StableId, MemoryEntry>,
  options: RetrievalOptions,
): RetrievedMemory[] {
  const queryTerms = terms(options.query);
  const queryPhrases = phrases(options.query);
  const ranked = Object.values(memories)
    .filter((memory) => ['accepted', 'active'].includes(memory.status))
    .filter((memory) => {
      const scope = memory.knowledge_scope[options.actorId];
      return scope !== undefined && scope !== 'unknown';
    })
    .map((memory) => {
      const memoryTerms = terms(
        [memory.event, memory.emotional_meaning, memory.consequence, ...memory.recall_cues]
          .filter(Boolean)
          .join(' '),
      );
      const memoryPhrases = phrases(
        [memory.event, memory.emotional_meaning, memory.consequence]
          .filter(Boolean)
          .join(' '),
      );
      const overlap = [...queryTerms].filter((term) => memoryTerms.has(term)).length;
      const keyword = queryTerms.size === 0 ? 0 : overlap / queryTerms.size;
      const phraseOverlap = [...queryPhrases].filter((phrase) =>
        memoryPhrases.has(phrase),
      ).length;
      const phraseScore =
        queryPhrases.size === 0 ? 0 : phraseOverlap / queryPhrases.size;
      const entityMatch = memory.participants.some((participant) =>
        queryTerms.has(participant.toLocaleLowerCase()),
      )
        ? 1
        : 0;
      const age = Math.max(0, options.currentRevision - memory.created_revision);
      const recency = 1 / (1 + age / 25);
      const unresolved =
        memory.status === 'active' ||
        /unresolved|unfinished|pending|\u043e\u043f\u0430\u0441|\u043d\u0435\u0440\u0435\u0448/iu.test(
          memory.consequence ?? '',
        )
          ? 0.12
          : 0;
      const hasQuerySignal =
        queryTerms.size === 0 ||
        overlap > 0 ||
        phraseOverlap > 0 ||
        entityMatch > 0;
      const score =
        !hasQuerySignal
          ? 0
          : 0.34 * keyword +
            0.16 * phraseScore +
            0.1 * entityMatch +
            0.18 * IMPORTANCE_WEIGHT[memory.importance] +
            0.1 * Math.max(0, Math.min(1, memory.salience)) +
            0.12 * recency +
            unresolved;
      return { memory, score };
    })
    .filter((result) => result.score >= 0.15)
    .sort((left, right) => right.score - left.score);
  const limit = options.limit ?? 5;
  const selected: RetrievedMemory[] = [];
  const sourceUse = new Map<string, number>();
  for (const candidate of ranked) {
    const source = candidate.memory.source_event_ids[0] ?? candidate.memory.memory_id;
    const repetitions = sourceUse.get(source) ?? 0;
    if (repetitions >= 2 && ranked.length > limit) {
      continue;
    }
    selected.push(candidate);
    sourceUse.set(source, repetitions + 1);
    if (selected.length >= limit) {
      break;
    }
  }
  return selected;
}
