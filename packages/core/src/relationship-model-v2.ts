import {
  RELATIONSHIP_DYNAMICS_VERSION,
  RELATIONSHIP_MODEL_VERSION,
  type RelationshipDeclaredStatus,
  type RelationshipDimension,
  type RelationshipDimensionKey,
  type RelationshipLevel,
  type RelationshipOptionalDimension,
  type RelationshipRangeValue,
  type RelationshipState,
  type RuntimeState,
  type StableId,
} from '@character-state-engine/contracts';
import { clamp, deepClone } from './utils.js';

export const RELATIONSHIP_STATUS_PRESETS: readonly RelationshipDeclaredStatus[] = [
  'strangers',
  'acquaintances',
  'friends',
  'family',
  'dating',
  'partners',
  'spouses',
  'ex_partners',
  'rivals',
  'enemies',
  'allies',
  'custom',
] as const;

export const RELATIONSHIP_LEVEL_RANGES: Readonly<
  Record<Exclude<RelationshipLevel, 'unknown'>, { min: number; max: number }>
> = {
  absent: { min: 0, max: 5 },
  low: { min: 6, max: 30 },
  moderate: { min: 31, max: 65 },
  high: { min: 66, max: 85 },
  very_high: { min: 86, max: 100 },
};

export const RELATIONSHIP_DIMENSIONS: readonly RelationshipDimension[] = [
  'warmth',
  'trust',
  'respect',
  'attachment',
  'emotional_intimacy',
  'physical_intimacy',
  'safety',
  'resentment',
] as const;

export const RELATIONSHIP_OPTIONAL_DIMENSIONS: readonly RelationshipOptionalDimension[] = [
  'romantic_attraction',
  'sexual_attraction',
  'dependency',
  'possessiveness',
  'power_balance',
] as const;

export function unknownRelationshipValue(
  evidenceEventIds: StableId[] = [],
): RelationshipRangeValue {
  return {
    state: 'unknown',
    min: null,
    max: null,
    confidence: 0,
    level: 'unknown',
    trend: 'stable',
    accumulated_delta: 0,
    evidence_event_ids: [...new Set(evidenceEventIds)],
  };
}

export function relationshipValueFromLevel(
  level: RelationshipLevel,
  confidence: number,
  evidenceEventIds: StableId[] = [],
): RelationshipRangeValue {
  if (level === 'unknown') return unknownRelationshipValue(evidenceEventIds);
  const range = RELATIONSHIP_LEVEL_RANGES[level];
  return {
    state: 'known',
    min: range.min,
    max: range.max,
    confidence: clamp(confidence, 0, 1),
    level,
    trend: 'stable',
    accumulated_delta: 0,
    evidence_event_ids: [...new Set(evidenceEventIds)],
  };
}

export function relationshipValueFromNumber(
  value: number,
  evidenceEventIds: StableId[] = [],
): RelationshipRangeValue {
  const center = clamp(Math.round(value), 0, 100);
  return {
    state: 'known',
    min: clamp(center - 5, 0, 100),
    max: clamp(center + 5, 0, 100),
    confidence: 0.45,
    level: levelForRange(center, center),
    trend: 'stable',
    accumulated_delta: 0,
    evidence_event_ids: [...new Set(evidenceEventIds)],
  };
}

export function levelForRange(min: number, max: number): Exclude<RelationshipLevel, 'unknown'> {
  const center = (min + max) / 2;
  if (center <= 5) return 'absent';
  if (center <= 30) return 'low';
  if (center <= 65) return 'moderate';
  if (center <= 85) return 'high';
  return 'very_high';
}

export function createUnknownRelationship(): RelationshipState {
  const dimensions = Object.fromEntries(
    RELATIONSHIP_DIMENSIONS.map((dimension) => [dimension, unknownRelationshipValue()]),
  ) as Record<RelationshipDimension, RelationshipRangeValue>;
  const optionalDimensions = Object.fromEntries(
    RELATIONSHIP_OPTIONAL_DIMENSIONS.map((dimension) => [dimension, unknownRelationshipValue()]),
  ) as Record<RelationshipOptionalDimension, RelationshipRangeValue>;
  return {
    model_version: RELATIONSHIP_MODEL_VERSION,
    declared_status: 'strangers',
    custom_status: null,
    status_confidence: 0,
    status_evidence_event_ids: [],
    status_source: 'unknown',
    history_depth: {
      depth: 'unknown',
      confidence: 0,
      evidence_event_ids: [],
    },
    dimensions,
    optional_dimensions: optionalDimensions,
    explicit_flags: {},
    flag_evidence_event_ids: [],
    active_conflicts: [],
    boundaries: [],
    personality: {
      trust_rate: 50,
      betrayal_sensitivity: 50,
      forgiveness_rate: 50,
      attachment_anxiety: 50,
      attachment_avoidance: 50,
      intimacy_need: 50,
      autonomy_need: 50,
      jealousy_tendency: 50,
      control_tendency: 50,
      care_preference: 'mixed',
    },
    dimension_locks: {},
    pinned_facts: [],
    dynamics: {
      version: RELATIONSHIP_DYNAMICS_VERSION,
      novelty_counts: {},
      applied_event_ids: [],
      applied_operation_ids: [],
    },
  };
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** Upgrade a persisted numeric V2 object. It intentionally never reads the old four-value state. */
export function upgradePersistedRelationship(input: unknown): RelationshipState {
  const source = object(input);
  if (!source) throw new Error('RELATIONSHIP_V2_REQUIRED');
  if (source.model_version === RELATIONSHIP_MODEL_VERSION) {
    const current = deepClone(source as unknown as RelationshipState);
    if (relationshipIssues(current).length > 0) throw new Error('RELATIONSHIP_STATE_INVALID');
    return current;
  }
  const oldDimensions = object(source.dimensions);
  const oldOptionals = object(source.optional_dimensions);
  if (!oldDimensions || typeof oldDimensions.trust !== 'number') {
    throw new Error('RELATIONSHIP_V2_REQUIRED');
  }
  const oldEvidence = object(source.dimension_evidence) ?? {};
  const evidence = (key: string): StableId[] =>
    Array.isArray(oldEvidence[key])
      ? (oldEvidence[key] as unknown[]).filter((id): id is string => typeof id === 'string')
      : [];
  const next = createUnknownRelationship();
  for (const [nextKey, oldKey] of [
    ['warmth', 'warmth'],
    ['trust', 'trust'],
    ['respect', 'respect'],
    ['emotional_intimacy', 'intimacy'],
    ['safety', 'safety'],
    ['resentment', 'resentment'],
  ] as const) {
    const value = oldDimensions[oldKey];
    if (typeof value === 'number') {
      next.dimensions[nextKey] = relationshipValueFromNumber(value, evidence(oldKey));
    }
  }
  for (const key of ['romantic_attraction', 'sexual_attraction', 'dependency', 'power_balance'] as const) {
    const value = oldOptionals?.[key];
    if (typeof value === 'number') next.optional_dimensions[key] = relationshipValueFromNumber(value);
    if (value === 'not_applicable') {
      next.optional_dimensions[key] = {
        ...unknownRelationshipValue(),
        state: 'not_applicable',
      };
    }
  }
  next.declared_status = RELATIONSHIP_STATUS_PRESETS.includes(
    source.declared_status as RelationshipDeclaredStatus,
  ) ? source.declared_status as RelationshipDeclaredStatus : 'custom';
  next.custom_status = typeof source.custom_status === 'string' ? source.custom_status : null;
  next.status_confidence = 0.45;
  next.status_source = 'model_proposal';
  next.explicit_flags = object(source.explicit_flags) as Record<string, boolean> ?? {};
  next.flag_evidence_event_ids = Array.isArray(source.flag_evidence_event_ids)
    ? source.flag_evidence_event_ids.filter((id): id is string => typeof id === 'string')
    : [];
  next.active_conflicts = Array.isArray(source.active_conflicts) ? deepClone(source.active_conflicts) as RelationshipState['active_conflicts'] : [];
  next.boundaries = Array.isArray(source.boundaries) ? deepClone(source.boundaries) as RelationshipState['boundaries'] : [];
  next.pinned_facts = Array.isArray(source.pinned_facts) ? deepClone(source.pinned_facts) as RelationshipState['pinned_facts'] : [];
  const personality = object(source.personality);
  if (personality) next.personality = deepClone(personality) as unknown as RelationshipState['personality'];
  const locks = object(source.dimension_locks);
  if (locks) next.dimension_locks = deepClone(locks) as RelationshipState['dimension_locks'];
  const dynamics = object(source.dynamics);
  if (dynamics) {
    next.dynamics = {
      ...next.dynamics,
      ...deepClone(dynamics) as Partial<RelationshipState['dynamics']>,
      version: RELATIONSHIP_DYNAMICS_VERSION,
    };
  }
  return next;
}

export function ensureRelationship(state: Pick<RuntimeState, 'relationship'>): RelationshipState {
  return state.relationship;
}

export function setDeclaredRelationshipStatus(
  relationship: RelationshipState,
  status: RelationshipDeclaredStatus,
  customStatus: string | null = null,
  source: RelationshipState['status_source'] = 'manual',
  confidence = 1,
  evidenceEventIds: StableId[] = [],
): void {
  relationship.declared_status = status;
  relationship.custom_status = status === 'custom' ? customStatus?.trim() || null : null;
  relationship.status_source = source;
  relationship.status_confidence = clamp(confidence, 0, 1);
  relationship.status_evidence_event_ids = [...new Set(evidenceEventIds)];
}

export function applyRelationshipStatusPreset(
  current: RelationshipState,
  status: RelationshipDeclaredStatus,
  customStatus: string | null = null,
): RelationshipState {
  const next = deepClone(current);
  setDeclaredRelationshipStatus(next, status, customStatus);
  return next;
}

export function relationshipValue(
  relationship: RelationshipState,
  dimension: RelationshipDimensionKey,
): RelationshipRangeValue {
  return dimension in relationship.dimensions
    ? relationship.dimensions[dimension as RelationshipDimension]
    : relationship.optional_dimensions[dimension as RelationshipOptionalDimension];
}

export function relationshipIssues(relationship: RelationshipState): string[] {
  const issues: string[] = [];
  if (relationship.model_version !== RELATIONSHIP_MODEL_VERSION) issues.push('MODEL_VERSION');
  if (!RELATIONSHIP_STATUS_PRESETS.includes(relationship.declared_status)) issues.push('STATUS');
  if (
    (relationship.declared_status === 'custom' && !relationship.custom_status?.trim()) ||
    (relationship.declared_status !== 'custom' && relationship.custom_status !== null)
  ) issues.push('CUSTOM_STATUS');
  if (relationship.status_confidence < 0 || relationship.status_confidence > 1) issues.push('STATUS_CONFIDENCE');
  const allKeys: RelationshipDimensionKey[] = [
    ...RELATIONSHIP_DIMENSIONS,
    ...RELATIONSHIP_OPTIONAL_DIMENSIONS,
  ];
  for (const key of allKeys) {
    const value = relationshipValue(relationship, key);
    if (!value) {
      issues.push(`MISSING_${key}`);
      continue;
    }
    if (value.confidence < 0 || value.confidence > 1) issues.push(`CONFIDENCE_${key}`);
    if (value.state === 'known') {
      if (value.min === null || value.max === null || value.min < 0 || value.max > 100 || value.min > value.max || value.level === 'unknown') {
        issues.push(`RANGE_${key}`);
      }
    } else if (value.min !== null || value.max !== null || value.level !== 'unknown') {
      issues.push(`UNKNOWN_RANGE_${key}`);
    }
  }
  return issues;
}
