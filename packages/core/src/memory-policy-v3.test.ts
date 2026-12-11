import { describe, expect, it } from 'vitest';
import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type EvidenceBatchV3,
  type ObservationRecordV3,
  type StableId,
} from '@character-state-engine/contracts';
import {
  OBSERVATION_PREDICATE_CATALOG_V3,
  applyMemoryPolicyTransitionsV3,
  augmentMemoryPolicyEvidenceV3,
  emptyCharacterProjectionV3,
  memoryPolicyRecordsV3,
  normalizeEvidenceV3,
  reduceMemoryPolicyObservationsV3,
  retrievePredicateCandidatesForSpansV3,
} from './index.js';

const participants = [
  { actor_id: 'actor_user', ref: 'user', aliases: ['Yar'], role: 'user' as const },
  { actor_id: 'actor_kiara', ref: 'character', aliases: ['Kiara'], role: 'character' as const },
];

async function evidence(text: string, index = 1): Promise<EvidenceBatchV3> {
  return augmentMemoryPolicyEvidenceV3(await normalizeEvidenceV3([{
    message_id: `memory_message_${index}`,
    event_kind: 'received',
    author: 'user',
    text,
    chronological_index: index,
    replaces_message_id: null,
  }], { participants, created_at: '2026-08-04T00:00:00.000Z' }), 'actor_kiara');
}

function observation(
  id: StableId,
  batch: EvidenceBatchV3,
  overrides: Partial<ObservationRecordV3> = {},
): ObservationRecordV3 {
  const span = batch.spans[0]!;
  const value = batch.values.find((entry) => entry.span_id === span.span_id && entry.kind === 'label')!;
  return {
    schema_version: OBSERVATION_V3_SCHEMA_VERSION,
    observation_id: id,
    extraction_id: `extraction_${id}`,
    predicate_id: 'memory.record_requested',
    subject: { kind: 'actor', actor_id: 'actor_kiara' },
    arguments: [value.value_id],
    polarity: 'affirmed',
    temporal_mode: 'completed',
    epistemic_mode: 'observed',
    evidence_ref: {
      batch_id: batch.batch_id,
      span_id: span.span_id,
      message_id: span.message_id,
      start: span.start,
      end: span.end,
      quote: span.quote,
      quote_hash: span.quote_hash,
    },
    status: 'accepted',
    supersedes_observation_ids: [],
    issue_codes: [],
    ...overrides,
  };
}

const catalog = {
  ...OBSERVATION_PREDICATE_CATALOG_V3,
  predicates: OBSERVATION_PREDICATE_CATALOG_V3.predicates.filter((entry) => entry.domain === 'memory'),
};

describe('Observation-driven v3 memory policy and exact deduplication', () => {
  it('grounds exact requested content and retrieves the closed predicate in English and Russian', async () => {
    for (const [text, expected] of [
      ['Please remember that the vault code is 7319.', 'the vault code is 7319'],
      ['Пожалуйста, запомни, что встреча у маяка в полночь.', 'встреча у маяка в полночь'],
    ] as const) {
      const batch = await evidence(text);
      expect(batch.values).toContainEqual(expect.objectContaining({ kind: 'label', quote: expected }));
      expect(retrievePredicateCandidatesForSpansV3(batch.spans, catalog)[0]?.predicate_ids)
        .toContain('memory.record_requested');
    }
  });

  it('opens only a review proposal with exact content and no inferred memory semantics', async () => {
    const batch = await evidence('Remember that the vault code is 7319.');
    const projection = emptyCharacterProjectionV3('actor_kiara');
    const transitions = await reduceMemoryPolicyObservationsV3(
      projection, [observation('obs_memory_open', batch)], [batch],
    );
    expect(transitions).toHaveLength(1);
    expect(transitions[0]).toMatchObject({
      domain: 'memory',
      action: { type: 'memory_open_proposal' },
      rule_id: 'memory.propose_from_explicit_request',
    });
    const next = applyMemoryPolicyTransitionsV3(projection, transitions, 1);
    expect(memoryPolicyRecordsV3(next)).toEqual([{
      memory_id: expect.any(String),
      actor_id: 'actor_kiara',
      content: 'the vault code is 7319',
      normalized_content: 'the vault code is 7319',
      status: 'proposed',
      policy: 'explicit_request_only',
      opened_revision: 1,
      updated_revision: 1,
      evidence_observation_ids: ['obs_memory_open'],
      provenance: 'observed',
    }]);
    expect(memoryPolicyRecordsV3(next)[0]).not.toHaveProperty('importance');
    expect(memoryPolicyRecordsV3(next)[0]).not.toHaveProperty('emotional_meaning');
    expect(memoryPolicyRecordsV3(next)[0]).not.toHaveProperty('consequence');
  });

  it('merges only exact normalized duplicates and keeps distinct content separate', async () => {
    let projection = emptyCharacterProjectionV3('actor_kiara');
    const firstBatch = await evidence('Remember that the vault code is 7319.', 1);
    let transitions = await reduceMemoryPolicyObservationsV3(
      projection, [observation('obs_memory_first', firstBatch)], [firstBatch],
    );
    projection = applyMemoryPolicyTransitionsV3(projection, transitions, 1);

    const duplicateBatch = await evidence('Please remember that THE   VAULT CODE IS 7319.', 2);
    transitions = await reduceMemoryPolicyObservationsV3(
      projection, [observation('obs_memory_duplicate', duplicateBatch)], [duplicateBatch],
    );
    expect(transitions).toEqual([expect.objectContaining({
      action: expect.objectContaining({ type: 'memory_merge_duplicate', observation_id: 'obs_memory_duplicate' }),
    })]);
    projection = applyMemoryPolicyTransitionsV3(projection, transitions, 2);
    expect(memoryPolicyRecordsV3(projection)).toHaveLength(1);
    expect(memoryPolicyRecordsV3(projection)[0]!.evidence_observation_ids)
      .toEqual(['obs_memory_first', 'obs_memory_duplicate']);

    const distinctBatch = await evidence('Remember that the vault code is 7320.', 3);
    transitions = await reduceMemoryPolicyObservationsV3(
      projection, [observation('obs_memory_distinct', distinctBatch)], [distinctBatch],
    );
    projection = applyMemoryPolicyTransitionsV3(projection, transitions, 3);
    expect(memoryPolicyRecordsV3(projection)).toHaveLength(2);
  });

  it('rejects wrong-owner and non-actual requests without inventing a proposal', async () => {
    const batch = await evidence('Remember that the vault code is 7319.');
    const projection = emptyCharacterProjectionV3('actor_kiara');
    expect(await reduceMemoryPolicyObservationsV3(projection, [
      observation('obs_memory_wrong_owner', batch, { subject: { kind: 'actor', actor_id: 'actor_user' } }),
      observation('obs_memory_future', batch, { temporal_mode: 'future', epistemic_mode: 'planned' }),
      observation('obs_memory_negated', batch, { polarity: 'negated' }),
    ], [batch])).toEqual([]);
  });

  it('does not retrieve ordinary recollection or memory questions as requests', async () => {
    for (const text of ['I remember that the vault code is 7319.', 'Do you remember the vault code?']) {
      const batch = await evidence(text);
      expect(batch.values.filter((entry) => entry.kind === 'label')).toEqual([]);
      const candidates = retrievePredicateCandidatesForSpansV3(batch.spans, catalog)[0]!;
      expect(candidates.predicate_ids.length === 0 || candidates.diagnostics.some((entry) =>
        entry.predicate_id === 'memory.record_requested' && entry.matched_negative_aliases.length > 0)).toBe(true);
    }
  });
});
