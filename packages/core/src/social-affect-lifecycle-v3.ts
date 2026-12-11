import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type BehaviorObservationRecordV3,
  type BehaviorTransitionActionV3,
  type CanonicalTransitionV3,
  type CharacterProjectionV3,
  type EmotionObservationRecordV3,
  type EmotionTransitionActionV3,
  type EvidenceBatchV3,
  type ObservationRecordV3,
  type RelationshipEventRecordV3,
  type RelationshipTransitionActionV3,
  type StableId,
  type SubjectRefV3,
  type ValueRegistryEntryV3,
} from '@character-state-engine/contracts';
import { observationPredicateV3 } from './predicate-catalog-v3.js';
import { sha256, stableId, stableUnicodeId } from './utils.js';

export const SOCIAL_AFFECT_LIFECYCLE_RULE_VERSION_V3 = '3.0.0' as const;

function eligible(observation: ObservationRecordV3): boolean {
  if (observation.status !== 'accepted' || observation.polarity !== 'affirmed') return false;
  if (['past', 'future', 'attempted', 'interrupted', 'unknown'].includes(observation.temporal_mode)) return false;
  if (['planned', 'conditional', 'hypothetical', 'uncertain', 'hearsay', 'unknown'].includes(observation.epistemic_mode)) return false;
  return true;
}

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ').trim();
}

function registries(batches: readonly EvidenceBatchV3[]): {
  values: Map<StableId, ValueRegistryEntryV3>;
  subjects: Map<StableId, SubjectRefV3>;
} {
  const values = new Map<StableId, ValueRegistryEntryV3>();
  const subjects = new Map<StableId, SubjectRefV3>();
  for (const batch of batches) {
    for (const value of batch.values) values.set(value.value_id, value);
    for (const mention of batch.mentions) subjects.set(mention.mention_id, mention.subject);
  }
  return { values, subjects };
}

function observedRecord<T>(value: unknown, key: string): value is T {
  return typeof value === 'object' && value !== null && key in value;
}

function makeTransition(
  domain: 'relationship' | 'emotion' | 'behavior',
  action: RelationshipTransitionActionV3 | EmotionTransitionActionV3 | BehaviorTransitionActionV3,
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
    rule_version: SOCIAL_AFFECT_LIFECYCLE_RULE_VERSION_V3,
    pre_state_hash: preStateHash,
    idempotency_key: stableId('v3_idempotency', transitionId),
    committed_revision: null,
  } as CanonicalTransitionV3;
}

export async function reduceSocialAffectObservationsV3(
  projection: CharacterProjectionV3,
  observations: readonly ObservationRecordV3[],
  evidenceBatches: readonly EvidenceBatchV3[],
): Promise<CanonicalTransitionV3[]> {
  const { values, subjects } = registries(evidenceBatches);
  const preStateHash = await sha256(projection);
  const transitions: CanonicalTransitionV3[] = [];
  const existingObservationIds = new Set([
    ...projection.relationship.records.flatMap((record) =>
      observedRecord<RelationshipEventRecordV3>(record, 'event_id') ? record.evidence_observation_ids : []),
    ...projection.emotion.records.flatMap((record) =>
      observedRecord<EmotionObservationRecordV3>(record, 'emotion_id') ? record.evidence_observation_ids : []),
    ...projection.behavior.records.flatMap((record) =>
      observedRecord<BehaviorObservationRecordV3>(record, 'behavior_id') ? record.evidence_observation_ids : []),
  ]);
  for (const observation of observations) {
    if (!eligible(observation) || existingObservationIds.has(observation.observation_id)) continue;
    if (observation.subject.kind !== 'actor' || observation.subject.actor_id !== projection.character_id) continue;
    const predicate = observationPredicateV3(observation.predicate_id);
    if (!predicate || !['relationship', 'emotion', 'behavior'].includes(predicate.domain) || !predicate.lifecycle_signal) continue;
    if (predicate.domain === 'relationship') {
      const target = subjects.get(observation.arguments[0]!);
      if (!target || target.kind !== 'actor' || target.actor_id === projection.character_id) continue;
      const kind = predicate.lifecycle_signal === 'boundary_violated'
        ? 'boundary_violation'
        : predicate.lifecycle_signal as 'apology' | 'repair_action';
      const event: RelationshipEventRecordV3 = {
        event_id: stableId('relationship_event', `${kind}:${observation.observation_id}`),
        actor_id: projection.character_id,
        target_actor_id: target.actor_id,
        kind,
        observed_revision: projection.revision + 1,
        evidence_observation_ids: [observation.observation_id],
        provenance: 'observed',
      };
      transitions.push(makeTransition('relationship', { type: 'relationship_record_event', event }, observation, predicate.lifecycle_signal, preStateHash));
      continue;
    }
    const value = values.get(observation.arguments[0]!);
    if (!value || value.kind !== 'label' || value.span_id !== observation.evidence_ref.span_id || !value.quote.trim()) continue;
    const label = value.quote.trim();
    if (predicate.domain === 'emotion') {
      const emotion: EmotionObservationRecordV3 = {
        emotion_id: stableUnicodeId('emotion', `${projection.character_id}:${normalize(label)}:${observation.observation_id}`),
        actor_id: projection.character_id,
        label,
        normalized_label: normalize(label),
        observed_revision: projection.revision + 1,
        evidence_observation_ids: [observation.observation_id],
        provenance: 'observed',
      };
      transitions.push(makeTransition('emotion', { type: 'emotion_record_expression', emotion }, observation, predicate.lifecycle_signal, preStateHash));
    } else {
      const behavior: BehaviorObservationRecordV3 = {
        behavior_id: stableUnicodeId('behavior', `${projection.character_id}:${normalize(label)}:${observation.observation_id}`),
        actor_id: projection.character_id,
        label,
        normalized_label: normalize(label),
        observed_revision: projection.revision + 1,
        evidence_observation_ids: [observation.observation_id],
        provenance: 'observed',
      };
      transitions.push(makeTransition('behavior', { type: 'behavior_record_observation', behavior }, observation, predicate.lifecycle_signal, preStateHash));
    }
  }
  return transitions;
}

export function applySocialAffectTransitionsV3(
  projection: CharacterProjectionV3,
  transitions: readonly CanonicalTransitionV3[],
  resultingRevision: number,
): CharacterProjectionV3 {
  const next = structuredClone(projection);
  for (const transition of transitions) {
    if (transition.domain === 'relationship' && transition.action.type === 'relationship_record_event') {
      next.relationship.records.push({ ...transition.action.event, observed_revision: resultingRevision });
    } else if (transition.domain === 'emotion' && transition.action.type === 'emotion_record_expression') {
      next.emotion.records.push({ ...transition.action.emotion, observed_revision: resultingRevision });
    } else if (transition.domain === 'behavior' && transition.action.type === 'behavior_record_observation') {
      next.behavior.records.push({ ...transition.action.behavior, observed_revision: resultingRevision });
    }
  }
  next.revision = resultingRevision;
  return next;
}

export function socialAffectObservedRecordsV3(projection: CharacterProjectionV3): {
  relationship: RelationshipEventRecordV3[];
  emotion: EmotionObservationRecordV3[];
  behavior: BehaviorObservationRecordV3[];
} {
  return {
    relationship: projection.relationship.records.filter((record): record is RelationshipEventRecordV3 =>
      observedRecord<RelationshipEventRecordV3>(record, 'event_id')),
    emotion: projection.emotion.records.filter((record): record is EmotionObservationRecordV3 =>
      observedRecord<EmotionObservationRecordV3>(record, 'emotion_id')),
    behavior: projection.behavior.records.filter((record): record is BehaviorObservationRecordV3 =>
      observedRecord<BehaviorObservationRecordV3>(record, 'behavior_id')),
  };
}
