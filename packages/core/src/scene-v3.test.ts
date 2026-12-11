import { describe, expect, it } from 'vitest';
import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type EngineAggregate,
  type EvidenceBatchV3,
  type ObservationRecordV3,
  type StableId,
} from '@character-state-engine/contracts';
import { characterFixture, stateFixture } from '../test/fixtures.js';
import {
  OBSERVATION_PREDICATE_CATALOG_V3,
  applySceneTransitionsV3,
  augmentSceneEvidenceV3,
  currentSceneStateV3,
  emptyCharacterProjectionV3,
  migrateV2AggregateToV3,
  normalizeEvidenceV3,
  projectSceneTransitionsToV2Operations,
  reduceSceneObservationsV3,
  retrievePredicateCandidatesForSpansV3,
  stableId,
  stableUnicodeId,
} from './index.js';

const participants = [
  { actor_id: 'actor_user', ref: 'user', aliases: ['Yar'], role: 'user' as const },
  { actor_id: 'actor_kiara', ref: 'character', aliases: ['Kiara'], role: 'character' as const },
];

async function evidence(text: string): Promise<EvidenceBatchV3> {
  return augmentSceneEvidenceV3(await normalizeEvidenceV3([{
    message_id: `scene_message_${text.length}`, event_kind: 'received', author: 'character',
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
    polarity: 'affirmed',
    temporal_mode: 'completed',
    epistemic_mode: 'observed',
    evidence_ref: {
      batch_id: batch.batch_id, span_id: span.span_id, message_id: span.message_id,
      start: span.start, end: span.end, quote: span.quote, quote_hash: span.quote_hash,
    },
    status: 'accepted', supersedes_observation_ids: [], issue_codes: [], ...overrides,
  };
}

function sceneCatalog() {
  return {
    ...OBSERVATION_PREDICATE_CATALOG_V3,
    predicates: OBSERVATION_PREDICATE_CATALOG_V3.predicates.filter((entry) =>
      entry.domain === 'danger' || entry.domain === 'scene'),
  };
}

describe('Observation-driven v3 danger/location/time', () => {
  it('preserves ASCII IDs and keeps distinct Unicode labels collision-free', () => {
    expect(stableUnicodeId('location', 'north gate')).toBe(stableId('location', 'north gate'));
    expect(stableUnicodeId('location', 'северные ворота')).not.toBe(
      stableUnicodeId('location', 'южные ворота'),
    );
  });

  it('migrates the canonical v2 none danger value as inactive legacy genesis', async () => {
    const characterCore = characterFixture();
    const state = stateFixture();
    state.scene.danger = 'none';
    state.scene.danger_cause = null;
    const checkpoint = {
      checkpoint_id: 'checkpoint_scene_migration', instance_id: 'instance_scene_migration',
      revision: state.revision, state, memories: {}, state_hash: 'fixture_hash',
      created_at: '2026-08-04T00:00:00.000Z',
    };
    const aggregate = {
      instance_id: checkpoint.instance_id, character_core: characterCore,
      head: checkpoint, checkpoints: [checkpoint], records: [], pending: [],
      processed_message_ids: [], processed_proposal_ids: [], processed_event_ids: [],
      divergent_since_message_id: null,
    } as EngineAggregate;

    const migrated = await migrateV2AggregateToV3(aggregate);
    expect(currentSceneStateV3(migrated.head.projected_state)).toMatchObject({
      danger_active: false, danger_cause: null, provenance: 'legacy_import',
    });

    state.scene.danger = 'unknown';
    const migratedUnknown = await migrateV2AggregateToV3(aggregate);
    expect(currentSceneStateV3(migratedUnknown.head.projected_state)?.danger_active).toBeNull();
  });

  it('grounds exact location, danger, clock, and duration values without asserting facts', async () => {
    const location = await evidence('We entered the north gate.');
    const danger = await evidence('The bridge is collapsing.');
    const time = await evidence('The current time is 09:30. Fifteen minutes did not pass.');

    expect(location.values).toContainEqual(expect.objectContaining({ kind: 'label', quote: 'north gate' }));
    expect(danger.values).toContainEqual(expect.objectContaining({ kind: 'label', quote: 'The bridge is collapsing' }));
    expect(danger.mentions).toContainEqual(expect.objectContaining({
      quote: 'The bridge is collapsing', subject: { kind: 'scene', scene_id: 'scene_current' },
    }));
    expect(time.values).toContainEqual(expect.objectContaining({ kind: 'clock_time', quote: '09:30' }));
  });

  it('retrieves all closed scene predicate families', async () => {
    const cases = [
      ['The bridge is collapsing.', 'danger.active.observed'],
      ['The danger is over.', 'danger.resolved.observed'],
      ['We entered the north gate.', 'scene.location.current'],
      ['The time is 09:30.', 'scene.time.clock'],
      ['15 minutes passed.', 'scene.time.elapsed'],
    ] as const;
    for (const [text, predicateId] of cases) {
      const batch = await evidence(text);
      expect(retrievePredicateCandidatesForSpansV3(batch.spans, sceneCatalog())[0]?.predicate_ids)
        .toContain(predicateId);
    }
  });

  it('projects grounded location, clock, elapsed time, and danger lifecycle deterministically', async () => {
    let projection = emptyCharacterProjectionV3('actor_kiara');
    projection.scene.records.push({
      record_id: 'scene_fixture', location_id: null, location_label: null,
      clock_time: '09:00', danger_active: null, danger_cause: null,
      updated_revision: 0, evidence_observation_ids: [], provenance: 'legacy_import',
    });
    const location = await evidence('We entered the north gate.');
    const locationValue = location.values.find((entry) => entry.kind === 'label')!;
    let transitions = await reduceSceneObservationsV3(projection, [
      observation('obs_location', 'scene.location.current', location, locationValue.value_id),
    ], [location]);
    projection = applySceneTransitionsV3(projection, transitions, 1);

    const elapsed = await evidence('15 minutes passed.');
    const duration = elapsed.values.find((entry) => entry.kind === 'duration')!;
    transitions = await reduceSceneObservationsV3(projection, [
      observation('obs_elapsed', 'scene.time.elapsed', elapsed, duration.value_id),
    ], [elapsed]);
    projection = applySceneTransitionsV3(projection, transitions, 2);

    const danger = await evidence('The bridge is collapsing.');
    const dangerValue = danger.values.find((entry) => entry.kind === 'label')!;
    transitions = await reduceSceneObservationsV3(projection, [
      observation('obs_danger', 'danger.active.observed', danger, dangerValue.value_id),
    ], [danger]);
    projection = applySceneTransitionsV3(projection, transitions, 3);

    const resolved = await evidence('The danger is over.');
    const resolvedValue = resolved.values.find((entry) => entry.kind === 'label')!;
    transitions = await reduceSceneObservationsV3(projection, [
      observation('obs_resolved', 'danger.resolved.observed', resolved, resolvedValue.value_id),
    ], [resolved]);
    projection = applySceneTransitionsV3(projection, transitions, 4);

    expect(currentSceneStateV3(projection)).toMatchObject({
      location_id: 'north_gate', location_label: 'north gate', clock_time: '09:15',
      danger_active: false, danger_cause: null, updated_revision: 4,
    });
  });

  it('does not mutate from future, attempted, uncertain, negated, or ungrounded scene facts', async () => {
    const batch = await evidence('We will enter the north gate.');
    const label = batch.values.find((entry) => entry.kind === 'label');
    const projection = emptyCharacterProjectionV3('actor_kiara');
    if (label) {
      expect(await reduceSceneObservationsV3(projection, [
        observation('obs_future_scene', 'scene.location.current', batch, label.value_id, {
          temporal_mode: 'future', epistemic_mode: 'planned',
        }),
        observation('obs_attempted_scene', 'scene.location.current', batch, label.value_id, {
          temporal_mode: 'attempted',
        }),
        observation('obs_uncertain_scene', 'scene.location.current', batch, label.value_id, {
          epistemic_mode: 'uncertain',
        }),
        observation('obs_negated_scene', 'scene.location.current', batch, label.value_id, {
          polarity: 'negated',
        }),
      ], [batch])).toHaveLength(0);
    }
    expect(await reduceSceneObservationsV3(projection, [
      observation('obs_missing_scene', 'scene.location.current', batch, 'missing'),
    ], [batch])).toHaveLength(0);
  });

  it('requires known clock state for elapsed duration and active danger for resolution', async () => {
    const elapsed = await evidence('15 minutes passed.');
    const duration = elapsed.values.find((entry) => entry.kind === 'duration')!;
    const resolved = await evidence('The danger is over.');
    const label = resolved.values.find((entry) => entry.kind === 'label')!;
    const projection = emptyCharacterProjectionV3('actor_kiara');

    expect(await reduceSceneObservationsV3(projection, [
      observation('obs_elapsed_without_clock', 'scene.time.elapsed', elapsed, duration.value_id),
    ], [elapsed])).toHaveLength(0);
    expect(await reduceSceneObservationsV3(projection, [
      observation('obs_resolution_without_danger', 'danger.resolved.observed', resolved, label.value_id),
    ], [resolved])).toHaveLength(0);
  });

  it('projects scene transitions to v2 comparison operations without committing them', async () => {
    const batch = await evidence('We entered the north gate.');
    const label = batch.values.find((entry) => entry.kind === 'label')!;
    const transitions = await reduceSceneObservationsV3(emptyCharacterProjectionV3('actor_kiara'), [
      observation('obs_projection_scene', 'scene.location.current', batch, label.value_id),
    ], [batch]);
    const operations = projectSceneTransitionsToV2Operations(transitions, {
      source_event_id: 'source_scene', evidence_message_ids: ['scene_message'],
    });

    expect(operations).toEqual([expect.objectContaining({
      op: 'set_location', payload: { location_id: 'north_gate' },
    })]);
  });
});
