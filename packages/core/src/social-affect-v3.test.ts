import { describe, expect, it } from 'vitest';
import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type EvidenceBatchV3,
  type ObservationRecordV3,
  type StableId,
} from '@character-state-engine/contracts';
import {
  OBSERVATION_PREDICATE_CATALOG_V3,
  applySocialAffectTransitionsV3,
  augmentSocialAffectEvidenceV3,
  emptyCharacterProjectionV3,
  normalizeEvidenceV3,
  projectSocialAffectTransitionsToV2Operations,
  reduceSocialAffectObservationsV3,
  retrievePredicateCandidatesForSpansV3,
  socialAffectObservedRecordsV3,
} from './index.js';

const participants = [
  { actor_id: 'actor_user', ref: 'user', aliases: ['Yar'], role: 'user' as const },
  { actor_id: 'actor_kiara', ref: 'character', aliases: ['Kiara'], role: 'character' as const },
];

async function evidence(text: string, author: 'user' | 'character' = 'character'): Promise<EvidenceBatchV3> {
  return augmentSocialAffectEvidenceV3(await normalizeEvidenceV3([{
    message_id: `social_message_${text.length}`, event_kind: 'received', author,
    text, chronological_index: 1, replaces_message_id: null,
  }], { participants, created_at: '2026-08-04T00:00:00.000Z' }));
}

function observation(
  id: StableId,
  predicateId: string,
  batch: EvidenceBatchV3,
  argument: StableId,
  overrides: Partial<ObservationRecordV3> = {},
): ObservationRecordV3 {
  const span = batch.spans[0]!;
  return {
    schema_version: OBSERVATION_V3_SCHEMA_VERSION,
    observation_id: id,
    extraction_id: `extraction_${id}`,
    predicate_id: predicateId,
    subject: { kind: 'actor', actor_id: 'actor_kiara' },
    arguments: [argument],
    polarity: 'affirmed', temporal_mode: 'completed', epistemic_mode: 'observed',
    evidence_ref: {
      batch_id: batch.batch_id, span_id: span.span_id, message_id: span.message_id,
      start: span.start, end: span.end, quote: span.quote, quote_hash: span.quote_hash,
    },
    status: 'accepted', supersedes_observation_ids: [], issue_codes: [], ...overrides,
  };
}

function domainCatalog() {
  return {
    ...OBSERVATION_PREDICATE_CATALOG_V3,
    predicates: OBSERVATION_PREDICATE_CATALOG_V3.predicates.filter((entry) =>
      entry.domain === 'relationship' || entry.domain === 'emotion' || entry.domain === 'behavior'),
  };
}

describe('Observation-driven v3 relationship/emotion/behavior', () => {
  it('grounds exact emotion and outward behavior labels without inferring state', async () => {
    const emotion = await evidence('I feel relieved.');
    const behavior = await evidence('I paced by the door.');
    expect(emotion.values).toContainEqual(expect.objectContaining({ kind: 'label', quote: 'relieved' }));
    expect(behavior.values).toContainEqual(expect.objectContaining({ kind: 'label', quote: 'paced by the door' }));
  });

  it('retrieves every closed relationship, emotion, and behavior predicate family', async () => {
    const cases = [
      ['I apologized to Yar.', 'relationship.apology'],
      ["I violated the boundary of Yar.", 'relationship.boundary_violated'],
      ['I made amends with Yar.', 'relationship.repair_action'],
      ['I feel afraid.', 'emotion.expressed'],
      ['I paced by the door.', 'behavior.observed'],
    ] as const;
    for (const [text, predicateId] of cases) {
      const batch = await evidence(text);
      expect(retrievePredicateCandidatesForSpansV3(batch.spans, domainCatalog())[0]?.predicate_ids)
        .toContain(predicateId);
    }
  });

  it('records explicit social events toward the grounded target without numeric relationship inference', async () => {
    let projection = emptyCharacterProjectionV3('actor_kiara');
    for (const [id, text, predicateId, kind] of [
      ['obs_apology', 'I apologized to Yar.', 'relationship.apology', 'apology'],
      ['obs_boundary', 'I violated the boundary of Yar.', 'relationship.boundary_violated', 'boundary_violation'],
      ['obs_repair', 'I made amends with Yar.', 'relationship.repair_action', 'repair_action'],
    ] as const) {
      const batch = await evidence(text);
      const target = batch.mentions.find((entry) =>
        entry.subject.kind === 'actor' && entry.subject.actor_id === 'actor_user')!;
      const transitions = await reduceSocialAffectObservationsV3(projection, [
        observation(id, predicateId, batch, target.mention_id),
      ], [batch]);
      projection = applySocialAffectTransitionsV3(projection, transitions, projection.revision + 1);
      expect(socialAffectObservedRecordsV3(projection).relationship.at(-1)).toMatchObject({
        kind, actor_id: 'actor_kiara', target_actor_id: 'actor_user', provenance: 'observed',
      });
      expect(projectSocialAffectTransitionsToV2Operations(transitions, {
        source_event_id: 'source_social', evidence_message_ids: [batch.spans[0]!.message_id],
      })).toEqual([]);
    }
  });

  it('records explicit emotion and behavior but rejects wrong-owner and non-actual evidence', async () => {
    let projection = emptyCharacterProjectionV3('actor_kiara');
    const emotion = await evidence('I feel relieved.');
    let transitions = await reduceSocialAffectObservationsV3(projection, [
      observation('obs_emotion', 'emotion.expressed', emotion, emotion.values[0]!.value_id),
    ], [emotion]);
    expect(projectSocialAffectTransitionsToV2Operations(transitions, {
      source_event_id: 'source_emotion', evidence_message_ids: [emotion.spans[0]!.message_id],
    })).toEqual([expect.objectContaining({ op: 'set_emotion', payload: expect.objectContaining({ primary: 'relieved' }) })]);
    projection = applySocialAffectTransitionsV3(projection, transitions, 1);

    const behavior = await evidence('I paced by the door.');
    transitions = await reduceSocialAffectObservationsV3(projection, [
      observation('obs_behavior', 'behavior.observed', behavior, behavior.values[0]!.value_id),
    ], [behavior]);
    projection = applySocialAffectTransitionsV3(projection, transitions, 2);
    const records = socialAffectObservedRecordsV3(projection);
    expect(records.emotion[0]).toMatchObject({ label: 'relieved', observed_revision: 1 });
    expect(records.behavior[0]).toMatchObject({ label: 'paced by the door', observed_revision: 2 });

    expect(await reduceSocialAffectObservationsV3(projection, [
      observation('obs_future', 'emotion.expressed', emotion, emotion.values[0]!.value_id, {
        temporal_mode: 'future', epistemic_mode: 'planned',
      }),
      observation('obs_user', 'behavior.observed', behavior, behavior.values[0]!.value_id, {
        subject: { kind: 'actor', actor_id: 'actor_user' },
      }),
    ], [emotion, behavior])).toHaveLength(0);
  });

  it('deduplicates an already projected observation by provenance identity', async () => {
    let projection = emptyCharacterProjectionV3('actor_kiara');
    const emotion = await evidence('I feel afraid.');
    const observed = observation('obs_same', 'emotion.expressed', emotion, emotion.values[0]!.value_id);
    const first = await reduceSocialAffectObservationsV3(projection, [observed], [emotion]);
    projection = applySocialAffectTransitionsV3(projection, first, 1);
    expect(await reduceSocialAffectObservationsV3(projection, [observed], [emotion])).toHaveLength(0);
  });
});
