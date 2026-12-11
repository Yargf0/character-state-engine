import { describe, expect, it } from 'vitest';
import {
  PREDICATE_CATALOG_V3_VERSION,
  type PredicateCatalogV3,
  type PredicateRetrievalHintsV3,
} from '@character-state-engine/contracts';
import {
  PREDICATE_RETRIEVER_V3_VERSION,
  normalizePredicateRetrievalTextV3,
  retrievePredicateCandidatesV3,
  tokenizePredicateRetrievalTextV3,
} from './predicate-retriever-v3.js';
import { OBSERVATION_PREDICATE_CATALOG_V3 } from './predicate-catalog-v3.js';

function catalog(predicateIds: readonly string[]): PredicateCatalogV3 {
  return {
    catalog_version: PREDICATE_CATALOG_V3_VERSION,
    predicates: predicateIds.map((predicateId) => ({
      predicate_id: predicateId,
      domain: 'health',
      temporal_shape: 'state',
      argument_kinds: [],
      lifecycle_signal: null,
      concept_id: null,
    })),
  };
}

function hints(predicateIds: readonly string[]): PredicateRetrievalHintsV3[] {
  return predicateIds.map((predicateId) => ({
    predicate_id: predicateId,
    aliases_en: ['cold exposure'],
    aliases_ru: ['замерз'],
    negative_aliases: [],
  }));
}

describe('Observation v3 predicate retriever', () => {
  it('normalizes NFKC, case, ё and tokenizes Unicode text', () => {
    expect(normalizePredicateRetrievalTextV3('  ТРЯСЁТ  ')).toBe('  трясет  ');
    expect(tokenizePredicateRetrievalTextV3('Nora: ТРЯСЁТ, déjà-vu 42.')).toEqual([
      'nora', 'трясет', 'déjà', 'vu', '42',
    ]);
  });

  it('uses the fixed score ladder and subtracts a negative-alias penalty', () => {
    const sourceCatalog = catalog(['exact', 'all', 'overlap']);
    const sourceHints: PredicateRetrievalHintsV3[] = [
      { predicate_id: 'exact', aliases_en: ['cold exposure nearby'], aliases_ru: [], negative_aliases: [] },
      { predicate_id: 'all', aliases_en: ['cold exposure'], aliases_ru: [], negative_aliases: [] },
      { predicate_id: 'overlap', aliases_en: ['cold exposure nearby today'], aliases_ru: [], negative_aliases: [] },
    ];
    const exact = retrievePredicateCandidatesV3(
      { span_id: 'span_exact', quote: 'COLD EXPOSURE NEARBY' }, sourceCatalog, sourceHints,
    );
    const penalized = retrievePredicateCandidatesV3(
      { span_id: 'span_negative', quote: 'warning: cold exposure' },
      catalog(['negative']),
      [{ predicate_id: 'negative', aliases_en: ['cold exposure'], aliases_ru: [], negative_aliases: ['warning'] }],
    );

    expect(exact.diagnostics.map((entry) => entry.score)).toEqual([100, 80, 50]);
    expect(exact.diagnostics.map((entry) => entry.predicate_id)).toEqual(['exact', 'all', 'overlap']);
    expect(penalized.diagnostics.find((entry) => entry.predicate_id === 'negative')).toMatchObject({
      score: 20,
      matched_negative_aliases: ['warning'],
    });
  });

  it('sorts ties by stable catalog order and caps each span at three candidates', () => {
    const predicateIds = ['a', 'b', 'c', 'd'];
    const result = retrievePredicateCandidatesV3(
      { span_id: 'span_cap', quote: 'cold exposure nearby' },
      catalog(predicateIds),
      hints(predicateIds),
    );
    expect(result.retriever_version).toBe(PREDICATE_RETRIEVER_V3_VERSION);
    expect(result.predicate_ids).toEqual(['a', 'b', 'c']);
    expect(result.diagnostics).toHaveLength(3);
  });

  it('covers Russian inflection and ranks an explicit resolution above onset', () => {
    const onset = retrievePredicateCandidatesV3(
      { span_id: 'span_hives', quote: 'Сева покрывается крапивницей.' },
      OBSERVATION_PREDICATE_CATALOG_V3,
    );
    const resolved = retrievePredicateCandidatesV3(
      { span_id: 'span_resolved', quote: 'Крапивница исчезла.' },
      OBSERVATION_PREDICATE_CATALOG_V3,
    );

    expect(onset.predicate_ids).toContain('health.symptom.hives');
    expect(resolved.predicate_ids.slice(0, 2)).toEqual([
      'health.change.hives_resolved', 'health.symptom.hives',
    ]);
    expect(resolved.diagnostics.map((entry) => entry.score)).toEqual([80, 20]);
    expect(retrievePredicateCandidatesV3(
      { span_id: 'span_resolved_plural', quote: 'Дыхание и кожа вернулись к норме.' },
      OBSERVATION_PREDICATE_CATALOG_V3,
    ).diagnostics[0]).toMatchObject({
      predicate_id: 'health.change.hives_resolved', score: 80, token_overlap: 1,
    });
  });

  it('retrieves generic cold lifecycle language and exposes environmental negatives', () => {
    const samples = [
      ['She is trembling.', 'health.symptom.cold_shivering'],
      ['I put my hoodie on her.', 'health.treatment.warming'],
      ['She feels warmer.', 'health.change.cold_improving'],
      ['She recovers from cold.', 'health.change.cold_recovered'],
      ['She may get colder.', 'health.condition.cold'],
    ] as const;
    for (const [quote, predicateId] of samples) {
      expect(retrievePredicateCandidatesV3(
        { span_id: `span_${predicateId}`, quote }, OBSERVATION_PREDICATE_CATALOG_V3,
      ).predicate_ids).toContain(predicateId);
    }
    expect(retrievePredicateCandidatesV3(
      { span_id: 'span_environment', quote: 'A cold wind crosses the room.' },
      OBSERVATION_PREDICATE_CATALOG_V3,
    ).diagnostics[0]).toMatchObject({
      predicate_id: 'health.condition.cold',
      matched_negative_aliases: expect.arrayContaining(['cold wind']),
      score: 20,
    });
    expect(retrievePredicateCandidatesV3(
      { span_id: 'span_travel', quote: 'It will be a long, cold walk.' },
      OBSERVATION_PREDICATE_CATALOG_V3,
    ).diagnostics[0]).toMatchObject({
      predicate_id: 'health.condition.cold',
      matched_negative_aliases: expect.arrayContaining(['cold walk']),
      score: 20,
    });
    expect(retrievePredicateCandidatesV3(
      { span_id: 'span_health_effect', quote: 'The cold likely affected her health.' },
      OBSERVATION_PREDICATE_CATALOG_V3,
    ).diagnostics[0]).toMatchObject({
      predicate_id: 'health.condition.cold', matched_alias: 'cold affected health', score: 80,
    });
    const recovered = retrievePredicateCandidatesV3(
      { span_id: 'span_cold_recovered', quote: 'She recovers from cold.' },
      OBSERVATION_PREDICATE_CATALOG_V3,
    );
    expect(recovered.predicate_ids.slice(0, 2)).toEqual([
      'health.change.cold_recovered', 'health.condition.cold',
    ]);
    expect(recovered.diagnostics.slice(0, 2).map((entry) => entry.score)).toEqual([80, 20]);
  });

  it('preserves retrieval_no_candidate without lifecycle metadata', () => {
    const result = retrievePredicateCandidatesV3(
      { span_id: 'span_none', quote: 'The lantern is bright.' },
      catalog(['health.condition.cold']),
      hints(['health.condition.cold']),
    );
    expect(result.predicate_ids).toEqual([]);
    expect(result.diagnostics).toEqual([expect.objectContaining({
      code: 'retrieval_no_candidate', predicate_id: null, score: 0,
    })]);
    expect(JSON.stringify(result)).not.toContain('lifecycle');
  });
});
