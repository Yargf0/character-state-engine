import {
  RELATIONSHIP_EVIDENCE_LEDGER_VERSION,
  RELATIONSHIP_EVENT_CATALOG_VERSION,
  type RelationshipEvidenceEvent,
  type RelationshipEvidenceImpact,
  type RelationshipEventType,
  type RelationshipImpactStrength,
  type RelationshipDimension,
  type RelationshipOptionalDimension,
  type RelationshipSourceRef,
  type RelationshipState,
  type StableId,
} from '@character-state-engine/contracts';
import { clamp, deepClone, stableId } from './utils.js';
import { replayRelationshipDynamics } from './relationship-dynamics.js';

export const RELATIONSHIP_EVENT_TYPES: readonly RelationshipEventType[] = [
  'trust_building',
  'respect_shown',
  'care_shown',
  'shared_vulnerability',
  'affection_expressed',
  'commitment_declared',
  'boundary_respected',
  'boundary_violated',
  'deception',
  'betrayal',
  'coercion',
  'hostility',
  'apology',
  'repair_action',
  'forgiveness',
  'reconciliation',
  'rivalry',
  'dependency_signal',
] as const;

const IMPACT_TARGETS: readonly (
  | RelationshipDimension
  | RelationshipOptionalDimension
)[] = [
  'warmth',
  'trust',
  'respect',
  'attachment',
  'emotional_intimacy',
  'physical_intimacy',
  'safety',
  'resentment',
  'romantic_attraction',
  'sexual_attraction',
  'dependency',
  'possessiveness',
  'power_balance',
];
const STRENGTHS: readonly RelationshipImpactStrength[] = [
  'minor',
  'moderate',
  'major',
  'critical',
];

export interface RawRelationshipEvidenceCandidate {
  event_type?: unknown;
  actor?: unknown;
  target?: unknown;
  summary?: unknown;
  psychological_meaning?: unknown;
  significance?: unknown;
  confidence?: unknown;
  impacts?: unknown;
  source_message_ids?: unknown;
}

function cleanText(value: unknown, maximum: number): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.trim().replace(/[\u0000-\u001f]+/g, ' ').slice(0, maximum);
}

function normalizeImpact(value: unknown): RelationshipEvidenceImpact | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.metric !== 'string' ||
    !IMPACT_TARGETS.includes(
      record.metric as (typeof IMPACT_TARGETS)[number],
    ) ||
    typeof record.direction !== 'string' ||
    !['increase', 'decrease', 'none'].includes(record.direction) ||
    typeof record.strength !== 'string' ||
    !STRENGTHS.includes(record.strength as RelationshipImpactStrength)
  ) {
    return null;
  }
  return {
    metric: record.metric as RelationshipEvidenceImpact['metric'],
    direction: record.direction as RelationshipEvidenceImpact['direction'],
    strength: record.strength as RelationshipImpactStrength,
  };
}

export function normalizeRelationshipEvidenceCandidate(input: {
  raw: RawRelationshipEvidenceCandidate;
  jobId: StableId;
  chunkId: StableId;
  index: number;
  characterId: StableId;
  sourceRefs: RelationshipSourceRef[];
  now?: string;
}): RelationshipEvidenceEvent | null {
  const type = input.raw.event_type;
  const summary = cleanText(input.raw.summary, 500);
  const meaning = cleanText(input.raw.psychological_meaning, 500);
  const significance = input.raw.significance;
  const confidence = input.raw.confidence;
  if (
    typeof type !== 'string' ||
    !RELATIONSHIP_EVENT_TYPES.includes(type as RelationshipEventType) ||
    !summary ||
    !meaning ||
    typeof significance !== 'string' ||
    !STRENGTHS.includes(significance as RelationshipImpactStrength) ||
    typeof confidence !== 'number' ||
    !Number.isFinite(confidence) ||
    confidence < 0 ||
    confidence > 1 ||
    !['character', 'user'].includes(String(input.raw.actor)) ||
    !['character', 'user'].includes(String(input.raw.target)) ||
    input.raw.actor === input.raw.target ||
    !Array.isArray(input.raw.impacts) ||
    !Array.isArray(input.raw.source_message_ids)
  ) {
    return null;
  }
  const available = new Map(input.sourceRefs.map((ref) => [ref.message_id, ref]));
  const sources = input.raw.source_message_ids
    .filter((id): id is string => typeof id === 'string')
    .map((id) => available.get(id))
    .filter((ref): ref is RelationshipSourceRef => !!ref);
  if (sources.length === 0) return null;
  const impacts = input.raw.impacts
    .map(normalizeImpact)
    .filter((impact): impact is RelationshipEvidenceImpact => !!impact)
    .slice(0, IMPACT_TARGETS.length);
  if (impacts.length === 0) return null;
  const now = input.now ?? new Date().toISOString();
  return {
    ledger_version: RELATIONSHIP_EVIDENCE_LEDGER_VERSION,
    catalog_version: RELATIONSHIP_EVENT_CATALOG_VERSION,
    event_id: stableId(
      'relationship_evidence',
      `${input.jobId}_${input.chunkId}_${input.index}_${sources.map((ref) => ref.message_id).join('_')}`,
    ),
    job_id: input.jobId,
    chunk_id: input.chunkId,
    actor_id:
      input.raw.actor === 'user' ? 'user' : input.characterId,
    target_id:
      input.raw.target === 'character' ? input.characterId : 'user',
    event_type: type as RelationshipEventType,
    summary,
    psychological_meaning: meaning,
    significance: significance as RelationshipImpactStrength,
    confidence,
    impacts,
    novelty_key: `${type}:${String(input.raw.actor)}:${String(input.raw.target)}`,
    source_refs: sources.map(deepClone),
    status: 'candidate',
    manual_reason: null,
    links: [],
    created_at: now,
    updated_at: now,
    accepted_revision: null,
  };
}

function fingerprint(event: RelationshipEvidenceEvent): string {
  return `${event.event_type}|${event.source_refs.map((ref) => ref.message_id).sort().join(',')}|${event.summary.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;
}

function nearDuplicate(
  left: RelationshipEvidenceEvent,
  right: RelationshipEvidenceEvent,
): boolean {
  if (left.event_type !== right.event_type) return false;
  const leftSources = new Set(left.source_refs.map((ref) => ref.message_id));
  if (right.source_refs.some((ref) => leftSources.has(ref.message_id))) {
    return true;
  }
  const words = (value: string) =>
    new Set(
      value
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .split(' ')
        .filter((word) => word.length > 2),
    );
  const leftWords = words(left.summary);
  const rightWords = words(right.summary);
  const overlap = [...leftWords].filter((word) => rightWords.has(word)).length;
  const union = new Set([...leftWords, ...rightWords]).size;
  return union > 0 && overlap / union >= 0.8;
}

export function consolidateRelationshipEvidence(
  input: RelationshipEvidenceEvent[],
): RelationshipEvidenceEvent[] {
  const events = input.map(deepClone).sort((left, right) => {
    const leftIndex = Math.min(...left.source_refs.map((ref) => ref.chronological_index));
    const rightIndex = Math.min(...right.source_refs.map((ref) => ref.chronological_index));
    return leftIndex - rightIndex || left.event_id.localeCompare(right.event_id);
  });
  const seen = new Map<string, RelationshipEvidenceEvent>();
  for (const event of events) {
    const key = fingerprint(event);
    const duplicate =
      seen.get(key) ||
      [...seen.values()].find((candidate) => nearDuplicate(candidate, event));
    if (duplicate) {
      event.status = 'invalidated';
      event.links.push({ kind: 'duplicate_of', event_id: duplicate.event_id });
      continue;
    }
    seen.set(key, event);
    const prior = events.filter(
      (candidate) =>
        candidate !== event &&
        candidate.status !== 'invalidated' &&
        candidate.source_refs[0]!.chronological_index <
          event.source_refs[0]!.chronological_index,
    );
    const harm = [...prior].reverse().find((candidate) =>
      ['boundary_violated', 'deception', 'betrayal', 'coercion', 'hostility'].includes(candidate.event_type),
    );
    if (harm && event.event_type === 'apology') {
      event.links.push({ kind: 'apologizes_for', event_id: harm.event_id });
    } else if (harm && event.event_type === 'repair_action') {
      event.links.push({ kind: 'repairs', event_id: harm.event_id });
    } else if (harm && event.event_type === 'forgiveness') {
      event.links.push({ kind: 'forgives', event_id: harm.event_id });
    } else if (harm && event.event_type === 'reconciliation') {
      event.links.push({ kind: 'reconciles', event_id: harm.event_id });
    }
    const repeated = [...prior].reverse().find(
      (candidate) => candidate.event_type === event.event_type,
    );
    if (repeated) event.links.push({ kind: 'repeats', event_id: repeated.event_id });
    const contradiction = [...prior].reverse().find((candidate) =>
      candidate.impacts.some((leftImpact) =>
        event.impacts.some(
          (rightImpact) =>
            leftImpact.metric === rightImpact.metric &&
            leftImpact.direction !== 'none' &&
            rightImpact.direction !== 'none' &&
            leftImpact.direction !== rightImpact.direction,
        ),
      ),
    );
    if (contradiction) {
      event.links.push({
        kind: 'contradicts',
        event_id: contradiction.event_id,
      });
    }
  }
  return events;
}

export function applyAcceptedRelationshipEvidence(
  relationship: RelationshipState,
  events: RelationshipEvidenceEvent[],
): RelationshipState {
  for (const event of events) {
    if (
      event.status === 'accepted' &&
      event.source_refs.length === 0 &&
      !event.manual_reason?.trim()
    ) {
      throw new Error('RELATIONSHIP_EVIDENCE_SOURCE_REQUIRED');
    }
  }
  return replayRelationshipDynamics(relationship, events).relationship;
}
