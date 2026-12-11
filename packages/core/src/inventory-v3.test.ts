import { describe, expect, it } from 'vitest';
import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type EvidenceBatchV3,
  type ObservationRecordV3,
  type StableId,
} from '@character-state-engine/contracts';
import {
  OBSERVATION_PREDICATE_CATALOG_V3,
  applyInventoryTransitionsV3,
  augmentInventoryEvidenceV3,
  emptyCharacterProjectionV3,
  normalizeEvidenceV3,
  projectInventoryTransitionsToV2Operations,
  reduceInventoryObservationsV3,
  retrievePredicateCandidatesForSpansV3,
} from './index.js';

const participants = [
  { actor_id: 'actor_user', ref: 'user', aliases: ['Yar'], role: 'user' as const },
  { actor_id: 'actor_kiara', ref: 'character', aliases: ['Kiara'], role: 'character' as const },
];

async function evidence(text: string): Promise<EvidenceBatchV3> {
  return augmentInventoryEvidenceV3(await normalizeEvidenceV3([{
    message_id: `message_${text.length}`,
    event_kind: 'received',
    author: 'character',
    text,
    chronological_index: 1,
    replaces_message_id: null,
  }], { participants, created_at: '2026-08-04T00:00:00.000Z' }));
}

function observation(
  id: StableId,
  predicateId: string,
  batch: EvidenceBatchV3,
  arguments_: StableId[],
  overrides: Partial<ObservationRecordV3> = {},
): ObservationRecordV3 {
  const span = batch.spans[0]!;
  return {
    schema_version: OBSERVATION_V3_SCHEMA_VERSION,
    observation_id: id,
    extraction_id: `extraction_${id}`,
    predicate_id: predicateId,
    subject: { kind: 'actor', actor_id: 'actor_kiara' },
    arguments: arguments_,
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

describe('Observation-driven v3 inventory/custody', () => {
  it('grounds unquoted multi-word physical items without asserting a fact', async () => {
    const batch = await evidence('I picked up the brass key.');
    const entity = batch.values.find((value) => value.kind === 'entity');

    expect(entity).toMatchObject({ quote: 'brass key', normalized_value: 'brass key' });
    expect(batch.source_events[0]?.text.slice(entity!.start, entity!.end)).toBe('brass key');
  });

  it('does not register a negated have-clause as an item phrase', async () => {
    const batch = await evidence('I have not handed it to you yet.');
    const entities = batch.values.filter((value) => value.kind === 'entity').map((value) => value.quote);

    expect(entities).toContain('it');
    expect(entities).not.toContain('not handed it');
  });

  it('retrieves possession, transfer, loss, and destruction candidates', async () => {
    const texts = [
      ['I picked up the brass key.', 'inventory.possession.observed'],
      ['I handed the brass key to you.', 'inventory.transfer.completed'],
      ['I lost the brass key.', 'inventory.loss.observed'],
      ['I destroyed the brass key.', 'inventory.destruction.observed'],
      ['I will pick up the brass key.', 'inventory.possession.observed'],
    ] as const;
    for (const [text, predicateId] of texts) {
      const batch = await evidence(text);
      const inventoryCatalog = {
        ...OBSERVATION_PREDICATE_CATALOG_V3,
        predicates: OBSERVATION_PREDICATE_CATALOG_V3.predicates.filter((entry) => entry.domain === 'inventory'),
      };
      const candidates = retrievePredicateCandidatesForSpansV3(batch.spans, inventoryCatalog);
      expect(candidates[0]?.predicate_ids).toContain(predicateId);
    }
  });

  it('opens custody and closes it on a completed transfer with grounded recipient provenance', async () => {
    const acquired = await evidence('I picked up the brass key.');
    const acquiredEntity = acquired.values.find((value) => value.kind === 'entity')!;
    let projection = emptyCharacterProjectionV3('actor_kiara');
    const opened = await reduceInventoryObservationsV3(projection, [
      observation('obs_acquired', 'inventory.possession.observed', acquired, [acquiredEntity.value_id]),
    ], [acquired]);
    projection = applyInventoryTransitionsV3(projection, opened, 1);

    const handed = await evidence('I handed the brass key to you.');
    const handedEntity = handed.values.find((value) => value.kind === 'entity')!;
    const recipient = handed.mentions.find((mention) => mention.quote.toLowerCase() === 'you')!;
    const closed = await reduceInventoryObservationsV3(projection, [
      observation('obs_handed', 'inventory.transfer.completed', handed, [
        handedEntity.value_id, recipient.mention_id,
      ]),
    ], [handed]);
    projection = applyInventoryTransitionsV3(projection, closed, 2);

    expect(projection.inventory.records).toHaveLength(1);
    expect(projection.inventory.records[0]).toMatchObject({
      label: 'brass key', status: 'transferred', closed_revision: 2,
      counterparty: { kind: 'actor', actor_id: 'actor_user' },
    });
    expect(projection.inventory.records[0]?.evidence_observation_ids).toEqual([
      'obs_acquired', 'obs_handed',
    ]);
  });

  it('does not mutate custody from future, attempted, uncertain, third-party, or unregistered facts', async () => {
    const batch = await evidence('I will pick up the brass key.');
    const entity = batch.values.find((value) => value.kind === 'entity')!;
    const base = observation('obs_future', 'inventory.possession.observed', batch, [entity.value_id]);
    const projection = emptyCharacterProjectionV3('actor_kiara');
    const transitions = await reduceInventoryObservationsV3(projection, [
      { ...base, temporal_mode: 'future', epistemic_mode: 'planned' },
      { ...base, observation_id: 'obs_attempt', temporal_mode: 'attempted' },
      { ...base, observation_id: 'obs_uncertain', epistemic_mode: 'uncertain' },
      { ...base, observation_id: 'obs_other', subject: { kind: 'third_party', mention_id: 'm', label: 'Alice' } },
      { ...base, observation_id: 'obs_bad_ref', arguments: ['missing'] },
    ], [batch]);
    expect(transitions).toHaveLength(0);
  });

  it('rejects ambiguous and self-directed transfer recipients', async () => {
    const acquired = await evidence('I picked up the brass key.');
    const acquiredEntity = acquired.values.find((value) => value.kind === 'entity')!;
    let projection = emptyCharacterProjectionV3('actor_kiara');
    projection = applyInventoryTransitionsV3(projection, await reduceInventoryObservationsV3(projection, [
      observation('obs_acquired_guard', 'inventory.possession.observed', acquired, [acquiredEntity.value_id]),
    ], [acquired]), 1);

    const handed = await evidence('I handed the brass key to Kiara.');
    const entity = handed.values.find((value) => value.kind === 'entity')!;
    const self = handed.mentions.find((mention) =>
      mention.subject.kind === 'actor' && mention.subject.actor_id === 'actor_kiara')!;
    const ambiguous = structuredClone(handed);
    ambiguous.mentions.push({
      mention_id: 'mention_ambiguous', span_id: ambiguous.spans[0]!.span_id,
      start: ambiguous.spans[0]!.start, end: ambiguous.spans[0]!.start + 6,
      quote: 'Kiara', subject: { kind: 'ambiguous', candidate_refs: ['actor_kiara', 'actor_other'] },
      basis: 'ambiguous_alias',
    });

    expect(await reduceInventoryObservationsV3(projection, [
      observation('obs_self_transfer', 'inventory.transfer.completed', handed, [entity.value_id, self.mention_id]),
    ], [handed])).toHaveLength(0);
    expect(await reduceInventoryObservationsV3(projection, [
      observation('obs_ambiguous_transfer', 'inventory.transfer.completed', ambiguous, [
        entity.value_id, 'mention_ambiguous',
      ]),
    ], [ambiguous])).toHaveLength(0);
  });

  it('resolves an item pronoun only when exactly one active custody record exists', async () => {
    const acquired = await evidence('I picked up the brass key.');
    const acquiredEntity = acquired.values.find((value) => value.kind === 'entity')!;
    let projection = emptyCharacterProjectionV3('actor_kiara');
    const opened = await reduceInventoryObservationsV3(projection, [
      observation('obs_pronoun_open', 'inventory.possession.observed', acquired, [acquiredEntity.value_id]),
    ], [acquired]);
    projection = applyInventoryTransitionsV3(projection, opened, 1);

    const handed = await evidence('I handed it to you.');
    const pronoun = handed.values.find((value) => value.kind === 'entity' && value.quote === 'it')!;
    const recipient = handed.mentions.find((mention) => mention.quote.toLowerCase() === 'you')!;
    const closed = await reduceInventoryObservationsV3(projection, [
      observation('obs_pronoun_close', 'inventory.transfer.completed', handed, [
        pronoun.value_id, recipient.mention_id,
      ]),
    ], [handed]);

    expect(closed[0]).toMatchObject({
      domain: 'inventory',
      action: { type: 'inventory_close_custody', status: 'transferred' },
    });
  });

  it('projects typed custody transitions to legacy operations only for shadow comparison', async () => {
    const batch = await evidence('I picked up the brass key.');
    const entity = batch.values.find((value) => value.kind === 'entity')!;
    const projection = emptyCharacterProjectionV3('actor_kiara');
    const transitions = await reduceInventoryObservationsV3(projection, [
      observation('obs_project', 'inventory.possession.observed', batch, [entity.value_id]),
    ], [batch]);
    const operations = projectInventoryTransitionsToV2Operations(projection, transitions, {
      source_event_id: 'event_1', evidence_message_ids: ['message_1'],
    });

    expect(operations).toEqual([expect.objectContaining({
      op: 'add_item',
      payload: expect.objectContaining({ name: 'brass key', quantity: 1 }),
    })]);
  });
});
