import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type CanonicalTransitionV3,
  type CharacterProjectionV3,
  type EvidenceBatchV3,
  type MemoryPolicyRecordV3,
  type MemoryTransitionActionV3,
  type ObservationRecordV3,
  type StableId,
  type ValueRegistryEntryV3,
} from '@character-state-engine/contracts';
import { observationPredicateV3 } from './predicate-catalog-v3.js';
import { sha256, stableId, stableUnicodeId } from './utils.js';

export const MEMORY_POLICY_RULE_VERSION_V3 = '3.0.0' as const;

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ').trim();
}

function eligible(observation: ObservationRecordV3): boolean {
  if (observation.status !== 'accepted' || observation.polarity !== 'affirmed') return false;
  if (['past', 'future', 'attempted', 'interrupted', 'unknown'].includes(observation.temporal_mode)) return false;
  if (['planned', 'conditional', 'hypothetical', 'uncertain', 'hearsay', 'unknown'].includes(observation.epistemic_mode)) return false;
  return true;
}

function observedMemory(value: unknown): value is MemoryPolicyRecordV3 {
  return typeof value === 'object' && value !== null &&
    'policy' in value && value.policy === 'explicit_request_only' &&
    'provenance' in value && value.provenance === 'observed';
}

function valuesById(batches: readonly EvidenceBatchV3[]): Map<StableId, ValueRegistryEntryV3> {
  return new Map(batches.flatMap((batch) => batch.values).map((value) => [value.value_id, value]));
}

function transition(
  action: MemoryTransitionActionV3,
  observation: ObservationRecordV3,
  preStateHash: string,
): CanonicalTransitionV3 {
  const transitionId = stableId('v3_transition', `memory:${action.type}:${observation.observation_id}:${JSON.stringify(action)}`);
  return {
    schema_version: OBSERVATION_V3_SCHEMA_VERSION,
    transition_id: transitionId,
    domain: 'memory',
    action,
    observation_ids: [observation.observation_id],
    rule_id: action.type === 'memory_open_proposal'
      ? 'memory.propose_from_explicit_request'
      : 'memory.merge_exact_duplicate_evidence',
    rule_version: MEMORY_POLICY_RULE_VERSION_V3,
    pre_state_hash: preStateHash,
    idempotency_key: stableId('v3_idempotency', transitionId),
    committed_revision: null,
  };
}

export async function reduceMemoryPolicyObservationsV3(
  projection: CharacterProjectionV3,
  observations: readonly ObservationRecordV3[],
  evidenceBatches: readonly EvidenceBatchV3[],
): Promise<CanonicalTransitionV3[]> {
  const values = valuesById(evidenceBatches);
  const preStateHash = await sha256(projection);
  const records = memoryPolicyRecordsV3(projection);
  const byContent = new Map(records.map((record) => [record.normalized_content, record]));
  const consumed = new Set(records.flatMap((record) => record.evidence_observation_ids));
  const transitions: CanonicalTransitionV3[] = [];
  for (const observation of observations) {
    if (!eligible(observation) || consumed.has(observation.observation_id)) continue;
    if (observation.subject.kind !== 'actor' || observation.subject.actor_id !== projection.character_id) continue;
    const predicate = observationPredicateV3(observation.predicate_id);
    if (predicate?.domain !== 'memory' || predicate.lifecycle_signal !== 'propose') continue;
    const value = values.get(observation.arguments[0]!);
    if (!value || value.kind !== 'label' || value.span_id !== observation.evidence_ref.span_id) continue;
    const content = value.quote.trim();
    const normalizedContent = normalize(content);
    if (!normalizedContent) continue;
    const duplicate = byContent.get(normalizedContent);
    if (duplicate) {
      transitions.push(transition({
        type: 'memory_merge_duplicate',
        memory_id: duplicate.memory_id,
        observation_id: observation.observation_id,
      }, observation, preStateHash));
      consumed.add(observation.observation_id);
      continue;
    }
    const memory: MemoryPolicyRecordV3 = {
      memory_id: stableUnicodeId('memory_proposal', `${projection.character_id}:${normalizedContent}`),
      actor_id: projection.character_id,
      content,
      normalized_content: normalizedContent,
      status: 'proposed',
      policy: 'explicit_request_only',
      opened_revision: projection.revision + 1,
      updated_revision: projection.revision + 1,
      evidence_observation_ids: [observation.observation_id],
      provenance: 'observed',
    };
    byContent.set(normalizedContent, memory);
    transitions.push(transition({ type: 'memory_open_proposal', memory }, observation, preStateHash));
    consumed.add(observation.observation_id);
  }
  return transitions;
}

export function applyMemoryPolicyTransitionsV3(
  projection: CharacterProjectionV3,
  transitions: readonly CanonicalTransitionV3[],
  resultingRevision: number,
): CharacterProjectionV3 {
  const next = structuredClone(projection);
  for (const entry of transitions) {
    if (entry.domain !== 'memory') continue;
    if (entry.action.type === 'memory_open_proposal') {
      next.memories.records.push({
        ...entry.action.memory,
        opened_revision: resultingRevision,
        updated_revision: resultingRevision,
      });
      continue;
    }
    const action = entry.action;
    const record = next.memories.records.find((candidate): candidate is MemoryPolicyRecordV3 =>
      observedMemory(candidate) && candidate.memory_id === action.memory_id);
    if (!record || record.evidence_observation_ids.includes(action.observation_id)) continue;
    record.evidence_observation_ids.push(action.observation_id);
    record.updated_revision = resultingRevision;
  }
  next.revision = resultingRevision;
  return next;
}

export function memoryPolicyRecordsV3(projection: CharacterProjectionV3): MemoryPolicyRecordV3[] {
  return projection.memories.records.filter(observedMemory);
}
