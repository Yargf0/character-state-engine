import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type CanonicalTransitionV3,
  type CharacterProjectionV3,
  type HealthEpisodePhaseV3,
  type HealthEpisodeV3,
  type ObservationRecordV3,
  type StableId,
} from '@character-state-engine/contracts';
import { observationPredicateV3 } from './predicate-catalog-v3.js';
import { sha256, stableId } from './utils.js';

export const HEALTH_LIFECYCLE_RULE_VERSION_V3 = '3.0.2' as const;

interface DesiredEpisode {
  actor_id: StableId;
  concept_id: string;
  phase: HealthEpisodePhaseV3 | 'absent';
  observation_ids: StableId[];
  first_observation_id: StableId;
}

function episodeKey(actorId: StableId, conceptId: string): string {
  return `${actorId}:${conceptId}`;
}

function eligibleForCurrentLifecycle(
  observation: ObservationRecordV3,
  characterId: StableId,
): boolean {
  if (observation.status !== 'accepted' || observation.subject.kind !== 'actor') return false;
  if (observation.subject.actor_id !== characterId) return false;
  if (['past', 'future', 'attempted', 'interrupted', 'unknown'].includes(observation.temporal_mode)) return false;
  if (['planned', 'conditional', 'hypothetical', 'uncertain', 'hearsay', 'unknown'].includes(observation.epistemic_mode)) return false;
  return true;
}

function phaseAfterSignal(
  current: HealthEpisodePhaseV3 | 'absent',
  signal: string,
  polarity: ObservationRecordV3['polarity'],
): HealthEpisodePhaseV3 | 'absent' {
  const effective = polarity === 'negated' && (signal === 'onset' || signal === 'symptom')
    ? 'resolved'
    : signal;
  if (effective === 'onset' || effective === 'symptom') return 'active';
  if (effective === 'treatment') return current === 'absent' || current === 'resolved' ? current : 'treating';
  if (effective === 'improving') return current === 'absent' || current === 'resolved' ? current : 'recovering';
  if (effective === 'resolved') return current === 'absent' ? 'absent' : 'resolved';
  return current;
}

export async function reduceHealthObservationsV3(
  projection: CharacterProjectionV3,
  observations: readonly ObservationRecordV3[],
): Promise<CanonicalTransitionV3[]> {
  const existing = new Map(
    projection.health.episodes
      .filter((episode) => episode.phase !== 'resolved')
      .map((episode) => [episodeKey(episode.actor_id, episode.concept_id), episode]),
  );
  const desired = new Map<string, DesiredEpisode>();
  for (const observation of observations) {
    if (!eligibleForCurrentLifecycle(observation, projection.character_id) || observation.subject.kind !== 'actor') continue;
    const predicate = observationPredicateV3(observation.predicate_id);
    if (!predicate || predicate.domain !== 'health' || !predicate.concept_id || !predicate.lifecycle_signal) continue;
    const key = episodeKey(observation.subject.actor_id, predicate.concept_id);
    const prior = desired.get(key);
    const current = prior?.phase ?? existing.get(key)?.phase ?? 'absent';
    const next = phaseAfterSignal(current, predicate.lifecycle_signal, observation.polarity);
    desired.set(key, {
      actor_id: observation.subject.actor_id,
      concept_id: predicate.concept_id,
      phase: next,
      observation_ids: [...(prior?.observation_ids ?? []), observation.observation_id],
      first_observation_id: prior?.first_observation_id ?? observation.observation_id,
    });
  }

  const preStateHash = await sha256(projection);
  const transitions: CanonicalTransitionV3[] = [];
  for (const [key, target] of [...desired.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const current = existing.get(key);
    if (!current && target.phase !== 'absent' && target.phase !== 'resolved') {
      const episode: HealthEpisodeV3 = {
        episode_id: stableId('health_episode', `${key}:${target.first_observation_id}`),
        actor_id: target.actor_id,
        concept_id: target.concept_id,
        phase: target.phase,
        opened_revision: projection.revision + 1,
        resolved_revision: null,
        evidence_observation_ids: [...target.observation_ids],
        provenance: 'observed',
      };
      const transitionId = stableId('v3_transition', `health:open:${episode.episode_id}:${target.observation_ids.join(':')}`);
      transitions.push({
        schema_version: OBSERVATION_V3_SCHEMA_VERSION,
        transition_id: transitionId,
        domain: 'health',
        action: { type: 'health_open_episode', episode },
        observation_ids: [...target.observation_ids],
        rule_id: 'health.open_from_observed_onset',
        rule_version: HEALTH_LIFECYCLE_RULE_VERSION_V3,
        pre_state_hash: preStateHash,
        idempotency_key: stableId('v3_idempotency', transitionId),
        committed_revision: null,
      });
      continue;
    }
    if (!current || target.phase === 'absent' || current.phase === target.phase) continue;
    const resolving = target.phase === 'resolved';
    const transitionId = stableId('v3_transition', `health:${target.phase}:${current.episode_id}:${target.observation_ids.join(':')}`);
    transitions.push({
      schema_version: OBSERVATION_V3_SCHEMA_VERSION,
      transition_id: transitionId,
      domain: 'health',
      action: resolving
        ? { type: 'health_resolve_episode', episode_id: current.episode_id }
        : {
            type: 'health_set_phase',
            episode_id: current.episode_id,
            phase: target.phase as Exclude<HealthEpisodePhaseV3, 'resolved'>,
          },
      observation_ids: [...target.observation_ids],
      rule_id: resolving ? 'health.resolve_from_explicit_resolution' : `health.phase.${target.phase}`,
      rule_version: HEALTH_LIFECYCLE_RULE_VERSION_V3,
      pre_state_hash: preStateHash,
      idempotency_key: stableId('v3_idempotency', transitionId),
      committed_revision: null,
    });
  }
  return transitions;
}

export function applyHealthTransitionsV3(
  projection: CharacterProjectionV3,
  transitions: readonly CanonicalTransitionV3[],
  resultingRevision: number,
): CharacterProjectionV3 {
  const next = structuredClone(projection);
  for (const transition of transitions) {
    if (transition.domain !== 'health') continue;
    const action = transition.action;
    if (action.type === 'health_open_episode') {
      if (!next.health.episodes.some((episode) => episode.episode_id === action.episode.episode_id)) {
        next.health.episodes.push(structuredClone(action.episode));
      }
      continue;
    }
    const episode = next.health.episodes.find((entry) => entry.episode_id === action.episode_id);
    if (!episode) throw new Error(`V3_HEALTH_EPISODE_NOT_FOUND:${action.episode_id}`);
    episode.evidence_observation_ids = [...new Set([
      ...episode.evidence_observation_ids,
      ...transition.observation_ids,
    ])];
    if (action.type === 'health_resolve_episode') {
      episode.phase = 'resolved';
      episode.resolved_revision = resultingRevision;
    } else {
      episode.phase = action.phase;
      episode.resolved_revision = null;
    }
  }
  next.health.episodes.sort((left, right) => left.episode_id.localeCompare(right.episode_id));
  next.revision = resultingRevision;
  return next;
}
