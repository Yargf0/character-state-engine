import type {
  RetrievalCandidate,
  RetrievalQuery,
  StableId,
} from '@character-state-engine/contracts';
import type { VectorSearchHit } from './retrieval-v2.js';

export function normalizedSubQueries(
  query: RetrievalQuery,
): Array<{ text: string; weight: number }> {
  const usable = (query.sub_queries ?? []).filter(
    (item) => item.text.trim() && Number.isFinite(item.weight) && item.weight > 0,
  );
  const total = usable.reduce((sum, item) => sum + item.weight, 0);
  return total > 0
    ? usable.map((item) => ({ text: item.text, weight: item.weight / total }))
    : [];
}

export async function weightedLexicalCandidates(
  query: RetrievalQuery,
  run: (text: string) => Promise<RetrievalCandidate[]>,
): Promise<RetrievalCandidate[]> {
  const subQueries = normalizedSubQueries(query);
  if (subQueries.length === 0) return run(query.query);
  const runs = await Promise.all(subQueries.map(({ text }) => run(text)));
  const maxima = runs.map((candidates) =>
    Math.max(0, ...candidates.map((candidate) => candidate.final_score)));
  return runs[0]!.map((template, candidateIndex) => {
    const candidates = runs.map((candidateRun) => candidateRun[candidateIndex]!);
    const score = candidates.reduce((sum, candidate, queryIndex) => {
      const maximum = maxima[queryIndex]!;
      const normalized = maximum > 0
        ? Math.max(0, candidate.final_score) / maximum
        : 0;
      return sum + subQueries[queryIndex]!.weight * normalized;
    }, 0);
    return {
      ...template,
      lexical_score: score,
      final_score: score,
      reason_codes: [...new Set(candidates.flatMap((candidate) =>
        candidate.reason_codes))],
    };
  });
}

export async function weightedVectorHits(
  query: RetrievalQuery,
  run: (text: string) => Promise<VectorSearchHit[]>,
): Promise<VectorSearchHit[]> {
  const subQueries = normalizedSubQueries(query);
  if (subQueries.length === 0) return run(query.query);
  const runs = await Promise.all(subQueries.map(({ text }) => run(text)));
  const combined = new Map<StableId, number>();
  runs.forEach((hits, queryIndex) => {
    const finiteScores = hits
      .map((hit) => hit.score)
      .filter((score): score is number => score !== null && Number.isFinite(score));
    const minimum = finiteScores.length > 0 ? Math.min(...finiteScores) : 0;
    const maximum = finiteScores.length > 0 ? Math.max(...finiteScores) : 0;
    for (const hit of hits) {
      const normalized = hit.score !== null && maximum > minimum
        ? (hit.score - minimum) / (maximum - minimum)
        : (1 / (60 + Math.max(1, hit.rank))) / (1 / 61);
      combined.set(
        hit.memory_id,
        (combined.get(hit.memory_id) ?? 0) +
          subQueries[queryIndex]!.weight * normalized,
      );
    }
  });
  return [...combined.entries()]
    .sort((left, right) =>
      right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, query.candidate_limit)
    .map(([memoryId, score], index) => ({
      memory_id: memoryId,
      rank: index + 1,
      score,
    }));
}
