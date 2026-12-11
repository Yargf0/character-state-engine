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
  applyQuestGoalTransitionsV3,
  augmentQuestGoalEvidenceV3,
  emptyCharacterProjectionV3,
  migrateV2AggregateToV3,
  normalizeEvidenceV3,
  projectQuestGoalTransitionsToV2Operations,
  reduceQuestGoalObservationsV3,
  retrievePredicateCandidatesForSpansV3,
} from './index.js';

const participants = [
  { actor_id: 'actor_user', ref: 'user', aliases: ['Yar'], role: 'user' as const },
  { actor_id: 'actor_kiara', ref: 'character', aliases: ['Kiara'], role: 'character' as const },
];

async function evidence(text: string, author: 'user' | 'character' = 'character'): Promise<EvidenceBatchV3> {
  return augmentQuestGoalEvidenceV3(await normalizeEvidenceV3([{
    message_id: `quest_message_${text.length}`, event_kind: 'received', author,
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
      entry.domain === 'quest' || entry.domain === 'goal'),
  };
}

describe('Observation-driven v3 quests/goals', () => {
  it('grounds exact quest, stage, and personal-goal labels without asserting facts', async () => {
    const offered = await evidence('Mara offered the quest: Repair the relay.');
    const stage = await evidence('The quest advanced to calibrate the antenna.');
    const goal = await evidence('My goal is to reach the summit.');
    expect(offered.values).toContainEqual(expect.objectContaining({ kind: 'label', quote: 'Repair the relay' }));
    expect(stage.values).toContainEqual(expect.objectContaining({ kind: 'label', quote: 'calibrate the antenna' }));
    expect(goal.values).toContainEqual(expect.objectContaining({ kind: 'label', quote: 'reach the summit' }));
  });

  it('retrieves every closed quest and goal predicate family', async () => {
    const cases = [
      ['Mara offered the quest: Repair the relay.', 'quest.offered'],
      ['I accepted the quest Repair the relay.', 'quest.accepted'],
      ['The quest advanced to calibrate the antenna.', 'quest.progress.observed'],
      ['I completed the quest Repair the relay.', 'quest.completed'],
      ['I failed the quest Repair the relay.', 'quest.failed'],
      ['My goal is to reach the summit.', 'goal.declared'],
      ['I abandoned my goal to reach the summit.', 'goal.abandoned'],
    ] as const;
    for (const [text, predicateId] of cases) {
      const batch = await evidence(text);
      expect(retrievePredicateCandidatesForSpansV3(batch.spans, domainCatalog())[0]?.predicate_ids)
        .toContain(predicateId);
    }
  });

  it('applies offer, acceptance, stage progress, and completion as a guarded lifecycle', async () => {
    let projection = emptyCharacterProjectionV3('actor_kiara');
    const offered = await evidence('Mara offered the quest: Repair the relay.');
    let transitions = await reduceQuestGoalObservationsV3(projection, [
      observation('obs_offer', 'quest.offered', offered, offered.values[0]!.value_id),
    ], [offered]);
    projection = applyQuestGoalTransitionsV3(projection, transitions, 1);
    expect(projection.quests.records[0]).toMatchObject({ title: 'Repair the relay', status: 'available' });

    const accepted = await evidence('I accepted the quest Repair the relay.');
    transitions = await reduceQuestGoalObservationsV3(projection, [
      observation('obs_accept', 'quest.accepted', accepted, accepted.values[0]!.value_id),
    ], [accepted]);
    projection = applyQuestGoalTransitionsV3(projection, transitions, 2);

    const progress = await evidence('The quest advanced to calibrate the antenna.');
    transitions = await reduceQuestGoalObservationsV3(projection, [
      observation('obs_progress', 'quest.progress.observed', progress, progress.values[0]!.value_id),
    ], [progress]);
    projection = applyQuestGoalTransitionsV3(projection, transitions, 3);

    const completed = await evidence('I completed the quest Repair the relay.');
    transitions = await reduceQuestGoalObservationsV3(projection, [
      observation('obs_complete', 'quest.completed', completed, completed.values[0]!.value_id),
    ], [completed]);
    projection = applyQuestGoalTransitionsV3(projection, transitions, 4);
    expect(projection.quests.records[0]).toMatchObject({
      status: 'completed', stage: 'calibrate the antenna', updated_revision: 4,
    });
  });

  it('sets and abandons only the character own grounded active goal', async () => {
    let projection = emptyCharacterProjectionV3('actor_kiara');
    const declared = await evidence('My goal is to reach the summit.');
    let transitions = await reduceQuestGoalObservationsV3(projection, [
      observation('obs_goal', 'goal.declared', declared, declared.values[0]!.value_id),
    ], [declared]);
    projection = applyQuestGoalTransitionsV3(projection, transitions, 1);
    expect(projection.goals.records[0]).toMatchObject({ label: 'reach the summit', status: 'active', horizon: 'immediate' });

    const abandoned = await evidence('I abandoned my goal to reach the summit.');
    transitions = await reduceQuestGoalObservationsV3(projection, [
      observation('obs_abandon', 'goal.abandoned', abandoned, abandoned.values[0]!.value_id),
    ], [abandoned]);
    projection = applyQuestGoalTransitionsV3(projection, transitions, 2);
    expect(projection.goals.records[0]).toMatchObject({ status: 'abandoned', closed_revision: 2 });

    const userGoal = await evidence('My goal is to open the vault.', 'user');
    expect(await reduceQuestGoalObservationsV3(projection, [
      observation('obs_user_goal', 'goal.declared', userGoal, userGoal.values[0]!.value_id, {
        subject: { kind: 'actor', actor_id: 'actor_user' },
      }),
    ], [userGoal])).toHaveLength(0);
  });

  it('rejects non-actual facts and terminal transitions without an active anchor', async () => {
    const batch = await evidence('I will complete the quest Repair the relay.');
    const projection = emptyCharacterProjectionV3('actor_kiara');
    expect(await reduceQuestGoalObservationsV3(projection, [
      observation('obs_future', 'quest.completed', batch, batch.values[0]!.value_id, {
        temporal_mode: 'future', epistemic_mode: 'planned',
      }),
      observation('obs_no_active', 'quest.completed', batch, batch.values[0]!.value_id),
    ], [batch])).toHaveLength(0);
  });

  it('does not reuse the only active quest when a different grounded title is observed', async () => {
    const projection = emptyCharacterProjectionV3('actor_kiara');
    projection.quests.records.push({
      quest_id: 'repair_relay', title: 'Repair the relay', normalized_title: 'repair the relay',
      status: 'active', stage: null, opened_revision: 0, updated_revision: 0,
      evidence_observation_ids: [], provenance: 'legacy_import',
    });
    const other = await evidence('I completed the quest Rescue the courier.');
    expect(await reduceQuestGoalObservationsV3(projection, [
      observation('obs_wrong_anchor', 'quest.completed', other, other.values[0]!.value_id),
    ], [other])).toHaveLength(0);
  });

  it('imports typed legacy genesis and exposes v2 operations only as shadow comparison', async () => {
    const characterCore = characterFixture();
    const state = stateFixture();
    state.quests = [{ quest_id: 'repair_relay', title: 'Repair relay', status: 'active', stage: 'inspect' }];
    state.goals.immediate = 'reach the summit';
    const checkpoint = {
      checkpoint_id: 'checkpoint_quest_migration', instance_id: 'instance_quest_migration',
      revision: state.revision, state, memories: {}, state_hash: 'fixture_hash',
      created_at: '2026-08-04T00:00:00.000Z',
    };
    const aggregate = {
      instance_id: checkpoint.instance_id, character_core: characterCore, head: checkpoint,
      checkpoints: [checkpoint], records: [], pending: [], processed_message_ids: [],
      processed_proposal_ids: [], processed_event_ids: [], divergent_since_message_id: null,
    } as EngineAggregate;
    const migrated = await migrateV2AggregateToV3(aggregate);
    expect(migrated.head.projected_state.quests.records[0]).toMatchObject({ provenance: 'legacy_import', status: 'active' });
    expect(migrated.head.projected_state.goals.records[0]).toMatchObject({ provenance: 'legacy_import', horizon: 'immediate' });

    const completed = await evidence('I completed the quest Repair relay.');
    const transitions = await reduceQuestGoalObservationsV3(migrated.head.projected_state, [
      observation('obs_project_complete', 'quest.completed', completed, completed.values[0]!.value_id),
    ], [completed]);
    expect(projectQuestGoalTransitionsToV2Operations(migrated.head.projected_state, transitions, {
      source_event_id: 'source_quest', evidence_message_ids: ['message_quest'],
    })).toEqual([expect.objectContaining({ op: 'complete_quest', payload: { quest_id: 'repair_relay' } })]);
  });
});
