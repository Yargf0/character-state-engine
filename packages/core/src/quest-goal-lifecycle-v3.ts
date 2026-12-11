import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type CanonicalTransitionV3,
  type CharacterProjectionV3,
  type EvidenceBatchV3,
  type GoalHorizonV3,
  type GoalRecordV3,
  type GoalTransitionActionV3,
  type ObservationRecordV3,
  type QuestRecordV3,
  type QuestTransitionActionV3,
  type StableId,
  type ValueRegistryEntryV3,
} from '@character-state-engine/contracts';
import { observationPredicateV3 } from './predicate-catalog-v3.js';
import { sha256, stableId, stableUnicodeId } from './utils.js';

export const QUEST_GOAL_LIFECYCLE_RULE_VERSION_V3 = '3.0.0' as const;

function eligible(observation: ObservationRecordV3): boolean {
  if (observation.status !== 'accepted' || observation.polarity !== 'affirmed') return false;
  if (['past', 'future', 'attempted', 'interrupted', 'unknown'].includes(observation.temporal_mode)) return false;
  if (['planned', 'conditional', 'hypothetical', 'uncertain', 'hearsay', 'unknown'].includes(observation.epistemic_mode)) return false;
  return true;
}

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ').trim();
}

function valueRegistry(batches: readonly EvidenceBatchV3[]): Map<StableId, ValueRegistryEntryV3> {
  return new Map(batches.flatMap((batch) => batch.values.map((value) => [value.value_id, value] as const)));
}

function questId(title: string): StableId {
  return stableUnicodeId('quest', normalize(title));
}

function matchingQuest(
  records: readonly QuestRecordV3[],
  label: string,
  statuses: readonly QuestRecordV3['status'][],
): QuestRecordV3 | null {
  const eligibleRecords = records.filter((record) => statuses.includes(record.status));
  return eligibleRecords.find((record) => record.normalized_title === normalize(label)) ?? null;
}

function goalHorizon(quote: string): GoalHorizonV3 {
  const text = normalize(quote);
  if (/\b(?:long[- ]term|lifelong|eventually)\b/u.test(text) || /(?:долгосрочн|когда-нибудь)/u.test(text)) return 'long_term';
  if (/\b(?:relationship|between us|with you)\b/u.test(text) || /(?:отношени|между нами|с тобой)/u.test(text)) return 'interpersonal';
  return 'immediate';
}

function transition(
  domain: 'quest' | 'goal',
  action: QuestTransitionActionV3 | GoalTransitionActionV3,
  observation: ObservationRecordV3,
  signal: string,
  preStateHash: string,
): CanonicalTransitionV3 {
  const transitionId = stableId('v3_transition', `${domain}:${signal}:${observation.observation_id}:${JSON.stringify(action)}`);
  return {
    schema_version: OBSERVATION_V3_SCHEMA_VERSION,
    transition_id: transitionId,
    domain,
    action,
    observation_ids: [observation.observation_id],
    rule_id: `${domain}.${signal}_from_grounded_observation`,
    rule_version: QUEST_GOAL_LIFECYCLE_RULE_VERSION_V3,
    pre_state_hash: preStateHash,
    idempotency_key: stableId('v3_idempotency', transitionId),
    committed_revision: null,
  } as CanonicalTransitionV3;
}

export async function reduceQuestGoalObservationsV3(
  projection: CharacterProjectionV3,
  observations: readonly ObservationRecordV3[],
  evidenceBatches: readonly EvidenceBatchV3[],
): Promise<CanonicalTransitionV3[]> {
  const values = valueRegistry(evidenceBatches);
  const preStateHash = await sha256(projection);
  const transitions: CanonicalTransitionV3[] = [];
  const quests = structuredClone(projection.quests.records);
  const goals = structuredClone(projection.goals.records);
  for (const observation of observations) {
    if (!eligible(observation)) continue;
    const predicate = observationPredicateV3(observation.predicate_id);
    if (!predicate || !['quest', 'goal'].includes(predicate.domain) || !predicate.lifecycle_signal) continue;
    const value = values.get(observation.arguments[0]!);
    if (!value || value.kind !== 'label' || value.span_id !== observation.evidence_ref.span_id) continue;
    const label = value.quote.trim();
    if (!label) continue;
    if (predicate.domain === 'quest') {
      let action: QuestTransitionActionV3 | null = null;
      if (predicate.lifecycle_signal === 'offer') {
        if (matchingQuest(quests, label, ['available', 'active', 'completed', 'failed'])) continue;
        action = { type: 'quest_open', quest: {
          quest_id: questId(label), title: label, normalized_title: normalize(label), status: 'available', stage: null,
          opened_revision: projection.revision + 1, updated_revision: projection.revision + 1,
          evidence_observation_ids: [observation.observation_id], provenance: 'observed',
        } };
      } else if (predicate.lifecycle_signal === 'start') {
        const existing = matchingQuest(quests, label, ['available', 'active', 'completed', 'failed']);
        if (existing?.status === 'active' || existing?.status === 'completed' || existing?.status === 'failed') continue;
        action = existing?.status === 'available'
          ? { type: 'quest_set_status', quest_id: existing.quest_id, status: 'active' }
          : { type: 'quest_open', quest: {
              quest_id: questId(label), title: label, normalized_title: normalize(label), status: 'active', stage: null,
              opened_revision: projection.revision + 1, updated_revision: projection.revision + 1,
              evidence_observation_ids: [observation.observation_id], provenance: 'observed',
            } };
      } else if (predicate.lifecycle_signal === 'advance') {
        const active = quests.filter((record) => record.status === 'active');
        if (active.length !== 1 || active[0]!.stage === label) continue;
        action = { type: 'quest_set_stage', quest_id: active[0]!.quest_id, stage: label };
      } else if (predicate.lifecycle_signal === 'complete' || predicate.lifecycle_signal === 'fail') {
        const existing = matchingQuest(quests, label, ['active']);
        if (!existing) continue;
        action = {
          type: 'quest_set_status', quest_id: existing.quest_id,
          status: predicate.lifecycle_signal === 'complete' ? 'completed' : 'failed',
        };
      }
      if (!action) continue;
      transitions.push(transition('quest', action, observation, predicate.lifecycle_signal, preStateHash));
      if (action.type === 'quest_open') quests.push(action.quest);
      else {
        const current = quests.find((record) => record.quest_id === action.quest_id);
        if (current && action.type === 'quest_set_status') current.status = action.status;
        if (current && action.type === 'quest_set_stage') current.stage = action.stage;
      }
      continue;
    }
    if (observation.subject.kind !== 'actor' || observation.subject.actor_id !== projection.character_id) continue;
    let action: GoalTransitionActionV3 | null = null;
    const horizon = goalHorizon(observation.evidence_ref.quote);
    if (predicate.lifecycle_signal === 'set') {
      const active = goals.find((goal) => goal.actor_id === projection.character_id && goal.horizon === horizon && goal.status === 'active');
      if (active?.normalized_label === normalize(label)) continue;
      if (active) continue;
      action = { type: 'goal_open', goal: {
        goal_id: stableUnicodeId('goal', `${projection.character_id}:${horizon}:${normalize(label)}:${observation.observation_id}`),
        actor_id: projection.character_id, horizon, label, normalized_label: normalize(label), status: 'active',
        opened_revision: projection.revision + 1, closed_revision: null,
        evidence_observation_ids: [observation.observation_id], provenance: 'observed',
      } };
    } else if (predicate.lifecycle_signal === 'clear') {
      const exact = goals.find((goal) => goal.actor_id === projection.character_id && goal.status === 'active' && goal.normalized_label === normalize(label));
      if (!exact) continue;
      action = { type: 'goal_abandon', goal_id: exact.goal_id };
    }
    if (!action) continue;
    transitions.push(transition('goal', action, observation, predicate.lifecycle_signal, preStateHash));
    if (action.type === 'goal_open') goals.push(action.goal);
    else {
      const current = goals.find((goal) => goal.goal_id === action.goal_id);
      if (current) current.status = 'abandoned';
    }
  }
  return transitions;
}

export function applyQuestGoalTransitionsV3(
  projection: CharacterProjectionV3,
  transitions: readonly CanonicalTransitionV3[],
  resultingRevision: number,
): CharacterProjectionV3 {
  const next = structuredClone(projection);
  for (const transitionEntry of transitions) {
    if (transitionEntry.domain === 'quest') {
      const action = transitionEntry.action;
      if (action.type === 'quest_open') next.quests.records.push({ ...action.quest, opened_revision: resultingRevision, updated_revision: resultingRevision });
      else {
        const quest = next.quests.records.find((record) => record.quest_id === action.quest_id);
        if (!quest) continue;
        if (action.type === 'quest_set_status') quest.status = action.status;
        else quest.stage = action.stage;
        quest.updated_revision = resultingRevision;
        quest.evidence_observation_ids = [...new Set([
          ...quest.evidence_observation_ids, ...transitionEntry.observation_ids,
        ])];
      }
    } else if (transitionEntry.domain === 'goal') {
      const action = transitionEntry.action;
      if (action.type === 'goal_open') next.goals.records.push({ ...action.goal, opened_revision: resultingRevision });
      else {
        const goal = next.goals.records.find((record) => record.goal_id === action.goal_id);
        if (!goal) continue;
        goal.status = 'abandoned';
        goal.closed_revision = resultingRevision;
        goal.evidence_observation_ids = [...new Set([
          ...goal.evidence_observation_ids, ...transitionEntry.observation_ids,
        ])];
      }
    }
  }
  next.revision = resultingRevision;
  return next;
}
