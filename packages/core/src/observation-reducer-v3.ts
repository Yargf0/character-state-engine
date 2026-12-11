import type {
  CanonicalTransitionV3,
  CharacterProjectionV3,
  EvidenceBatchV3,
  ObservationRecordV3,
} from '@character-state-engine/contracts';
import { applyHealthTransitionsV3, reduceHealthObservationsV3 } from './health-lifecycle-v3.js';
import { applyInventoryTransitionsV3, reduceInventoryObservationsV3 } from './inventory-lifecycle-v3.js';
import { applySceneTransitionsV3, reduceSceneObservationsV3 } from './scene-lifecycle-v3.js';
import { applyQuestGoalTransitionsV3, reduceQuestGoalObservationsV3 } from './quest-goal-lifecycle-v3.js';
import { applySocialAffectTransitionsV3, reduceSocialAffectObservationsV3 } from './social-affect-lifecycle-v3.js';
import { applyMemoryPolicyTransitionsV3, reduceMemoryPolicyObservationsV3 } from './memory-policy-v3.js';

export async function reduceObservationDomainsV3(
  projection: CharacterProjectionV3,
  observations: readonly ObservationRecordV3[],
  evidenceBatches: readonly EvidenceBatchV3[],
): Promise<CanonicalTransitionV3[]> {
  const [health, inventory, scene, questGoal, socialAffect, memory] = await Promise.all([
    reduceHealthObservationsV3(projection, observations),
    reduceInventoryObservationsV3(projection, observations, evidenceBatches),
    reduceSceneObservationsV3(projection, observations, evidenceBatches),
    reduceQuestGoalObservationsV3(projection, observations, evidenceBatches),
    reduceSocialAffectObservationsV3(projection, observations, evidenceBatches),
    reduceMemoryPolicyObservationsV3(projection, observations, evidenceBatches),
  ]);
  return [...health, ...inventory, ...scene, ...questGoal, ...socialAffect, ...memory];
}

export function applyObservationTransitionsV3(
  projection: CharacterProjectionV3,
  transitions: readonly CanonicalTransitionV3[],
  resultingRevision: number,
): CharacterProjectionV3 {
  let next = applyHealthTransitionsV3(projection, transitions, resultingRevision);
  next = applyInventoryTransitionsV3(next, transitions, resultingRevision);
  next = applySceneTransitionsV3(next, transitions, resultingRevision);
  next = applyQuestGoalTransitionsV3(next, transitions, resultingRevision);
  next = applySocialAffectTransitionsV3(next, transitions, resultingRevision);
  next = applyMemoryPolicyTransitionsV3(next, transitions, resultingRevision);
  return next;
}
