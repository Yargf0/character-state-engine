import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type CanonicalTransitionV3,
  type CharacterProjectionV3,
  type EvidenceBatchV3,
  type ObservationRecordV3,
  type SceneTransitionActionV3,
  type SceneStateRecordV3,
  type StableId,
  type ValueRegistryEntryV3,
} from '@character-state-engine/contracts';
import { observationPredicateV3 } from './predicate-catalog-v3.js';
import { sha256, stableId, stableUnicodeId } from './utils.js';

export const SCENE_LIFECYCLE_RULE_VERSION_V3 = '3.0.1' as const;

function eligible(observation: ObservationRecordV3): boolean {
  if (observation.status !== 'accepted' || observation.polarity !== 'affirmed') return false;
  if (['past', 'future', 'attempted', 'interrupted', 'unknown'].includes(observation.temporal_mode)) return false;
  if (['planned', 'conditional', 'hypothetical', 'uncertain', 'hearsay', 'unknown'].includes(observation.epistemic_mode)) return false;
  return true;
}

function valueRegistry(batches: readonly EvidenceBatchV3[]): Map<StableId, ValueRegistryEntryV3> {
  return new Map(batches.flatMap((batch) => batch.values.map((value) => [value.value_id, value] as const)));
}

export function currentSceneStateV3(projection: CharacterProjectionV3): SceneStateRecordV3 | null {
  return projection.scene.records.at(-1) ?? null;
}

function locationId(label: string): StableId {
  const normalized = label.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '').slice(0, 64);
  return /^[a-z][a-z0-9_]{1,63}$/u.test(normalized)
    ? normalized
    : stableUnicodeId('location', label.normalize('NFKC').toLowerCase());
}

function durationMinutes(value: ValueRegistryEntryV3): number | null {
  if (value.kind !== 'duration') return null;
  const match = value.quote.normalize('NFKC').toLowerCase().match(/(\d+(?:[.,]\d+)?)\s*([\p{L}]+)/u);
  if (!match) return null;
  const amount = Number(match[1]!.replace(',', '.'));
  const unit = match[2]!;
  const multiplier = /^(?:second|seconds|секунд)/u.test(unit) ? 1 / 60
    : /^(?:minute|minutes|минут)/u.test(unit) ? 1
      : /^(?:hour|hours|час)/u.test(unit) ? 60
        : /^(?:day|days|дн)/u.test(unit) ? 1440
          : /^(?:week|weeks|недел)/u.test(unit) ? 10080 : null;
  if (multiplier === null) return null;
  const minutes = Math.round(amount * multiplier);
  return minutes > 0 && minutes <= 525600 ? minutes : null;
}

function advanceClock(time: string, minutes: number): string | null {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(time);
  if (!match) return null;
  const current = Number(match[1]) * 60 + Number(match[2]);
  const next = (current + minutes) % 1440;
  return `${Math.floor(next / 60).toString().padStart(2, '0')}:${(next % 60).toString().padStart(2, '0')}`;
}

export async function reduceSceneObservationsV3(
  projection: CharacterProjectionV3,
  observations: readonly ObservationRecordV3[],
  evidenceBatches: readonly EvidenceBatchV3[],
): Promise<CanonicalTransitionV3[]> {
  const values = valueRegistry(evidenceBatches);
  const preStateHash = await sha256(projection);
  const transitions: CanonicalTransitionV3[] = [];
  const current = currentSceneStateV3(projection);
  let clock = current?.clock_time ?? null;
  let dangerActive = current?.danger_active ?? null;
  for (const observation of observations) {
    if (!eligible(observation)) continue;
    const predicate = observationPredicateV3(observation.predicate_id);
    if (!predicate || !['danger', 'scene'].includes(predicate.domain) || !predicate.lifecycle_signal) continue;
    const value = values.get(observation.arguments[0]!);
    if (!value || value.span_id !== observation.evidence_ref.span_id) continue;
    let action: SceneTransitionActionV3 | null = null;
    const domain: 'danger' | 'scene' = predicate.domain === 'danger' ? 'danger' : 'scene';
    if (predicate.lifecycle_signal === 'set_location' && value.kind === 'label') {
      action = { type: 'scene_set_location', location_id: locationId(value.quote), location_label: value.quote.trim() };
    } else if (predicate.lifecycle_signal === 'set_time' && value.kind === 'clock_time') {
      clock = String(value.normalized_value);
      action = { type: 'scene_set_time', clock_time: clock };
    } else if (predicate.lifecycle_signal === 'advance_time') {
      const minutes = durationMinutes(value);
      if (minutes === null || clock === null) continue;
      const next = advanceClock(clock, minutes);
      if (next === null) continue;
      clock = next;
      action = { type: 'scene_advance_time', minutes };
    } else if (predicate.lifecycle_signal === 'open' && value.kind === 'label') {
      dangerActive = true;
      action = { type: 'scene_set_danger', active: true, cause: value.quote.trim() };
    } else if (predicate.lifecycle_signal === 'resolve' && value.kind === 'label') {
      if (dangerActive !== true) continue;
      dangerActive = false;
      action = { type: 'scene_set_danger', active: false, cause: null };
    }
    if (!action) continue;
    const transitionId = stableId('v3_transition',
      `${domain}:${action.type}:${observation.observation_id}:${JSON.stringify(action)}`);
    const transition: CanonicalTransitionV3 = {
      schema_version: OBSERVATION_V3_SCHEMA_VERSION,
      transition_id: transitionId,
      domain,
      action,
      observation_ids: [observation.observation_id],
      rule_id: `${domain}.${predicate.lifecycle_signal}_from_grounded_observation`,
      rule_version: SCENE_LIFECYCLE_RULE_VERSION_V3,
      pre_state_hash: preStateHash,
      idempotency_key: stableId('v3_idempotency', transitionId),
      committed_revision: null,
    };
    transitions.push(transition);
  }
  return transitions;
}

export function applySceneTransitionsV3(
  projection: CharacterProjectionV3,
  transitions: readonly CanonicalTransitionV3[],
  resultingRevision: number,
): CharacterProjectionV3 {
  const next = structuredClone(projection);
  const relevant = transitions.filter((transition) => transition.domain === 'danger' || transition.domain === 'scene');
  if (relevant.length === 0) {
    next.revision = resultingRevision;
    return next;
  }
  const prior = currentSceneStateV3(next);
  let location = prior?.location_id ?? null;
  let locationLabel = prior?.location_label ?? null;
  let clock = prior?.clock_time ?? null;
  let dangerActive = prior?.danger_active ?? null;
  let dangerCause = prior?.danger_cause ?? null;
  for (const transition of relevant) {
    const action = transition.action;
    if (action.type === 'scene_set_location') {
      location = action.location_id;
      locationLabel = action.location_label;
    } else if (action.type === 'scene_set_time') {
      clock = action.clock_time;
    } else if (action.type === 'scene_advance_time' && clock !== null) {
      clock = advanceClock(clock, action.minutes);
    } else if (action.type === 'scene_set_danger') {
      dangerActive = action.active;
      dangerCause = action.cause;
    }
  }
  const record: SceneStateRecordV3 = {
    record_id: stableId('scene_state', `${resultingRevision}:${relevant.map((entry) => entry.transition_id).join(':')}`),
    location_id: location,
    location_label: locationLabel,
    clock_time: clock,
    danger_active: dangerActive,
    danger_cause: dangerCause,
    updated_revision: resultingRevision,
    evidence_observation_ids: [...new Set(relevant.flatMap((entry) => entry.observation_ids))],
    provenance: 'observed',
  };
  next.scene.records.push(record);
  next.revision = resultingRevision;
  return next;
}
