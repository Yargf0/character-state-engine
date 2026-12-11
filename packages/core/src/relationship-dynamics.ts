import {
  RELATIONSHIP_DYNAMICS_VERSION,
  type RelationshipDimension,
  type RelationshipDimensionKey,
  type RelationshipEvidenceEvent,
  type RelationshipEvidenceImpact,
  type RelationshipImpactStrength,
  type RelationshipOptionalDimension,
  type RelationshipState,
  type StableId,
} from '@character-state-engine/contracts';
import { clamp, deepClone, stableId } from './utils.js';
import { levelForRange, relationshipValue } from './relationship-model-v2.js';

const BASE_IMPACT: Record<RelationshipImpactStrength, number> = {
  minor: 2,
  moderate: 5,
  major: 10,
  critical: 18,
};

type ImpactTarget = RelationshipDimensionKey;

export interface RelationshipDynamicsDiagnostics {
  applied_event_ids: StableId[];
  locked_targets: ImpactTarget[];
  unknown_targets: RelationshipDimensionKey[];
}

export interface RelationshipDynamicsResult {
  relationship: RelationshipState;
  diagnostics: RelationshipDynamicsDiagnostics;
}

function targets(metric: ImpactTarget): RelationshipDimensionKey[] {
  return [metric];
}

function personalityModifier(
  relationship: RelationshipState,
  target: RelationshipDimensionKey,
  delta: number,
): number {
  const profile = relationship.personality;
  const adverse =
    (target === 'resentment' && delta > 0) ||
    (target !== 'resentment' && delta < 0);
  if (adverse) {
    return 0.75 + profile.betrayal_sensitivity / 100;
  }
  if (target === 'resentment' && delta < 0) {
    return 0.5 + profile.forgiveness_rate / 100;
  }
  if (target === 'trust' || target === 'safety') {
    return 0.5 + profile.trust_rate / 100;
  }
  if (target === 'warmth' || target === 'attachment' || target === 'emotional_intimacy' || target === 'physical_intimacy') {
    return clamp(
      0.75 +
        profile.intimacy_need / 200 -
        profile.attachment_avoidance / 250,
      0.5,
      1.5,
    );
  }
  return 1;
}

function deterministicDelta(
  relationship: RelationshipState,
  target: RelationshipDimensionKey,
  current: number,
  requested: number,
  noveltyCount: number,
  major: boolean,
): number {
  if (requested === 0) return 0;
  const modified =
    requested * personalityModifier(relationship, target, requested);
  const repetitionFactor = 1 / (1 + noveltyCount * (major ? 0.1 : 0.35));
  const distance = requested > 0 ? 100 - current : current;
  const saturationFactor = 0.35 + 0.65 * (distance / 100);
  const adjusted = modified * repetitionFactor * saturationFactor;
  if (Math.abs(adjusted) < 0.75) return 0;
  return Math.sign(adjusted) * Math.max(1, Math.round(Math.abs(adjusted)));
}

function applyImpact(
  relationship: RelationshipState,
  impact: RelationshipEvidenceImpact,
  noveltyCount: number,
  eventId: StableId,
  diagnostics: RelationshipDynamicsDiagnostics,
): void {
  const magnitude = BASE_IMPACT[impact.strength];
  const requested =
    impact.direction === 'increase'
      ? magnitude
      : impact.direction === 'decrease'
        ? -magnitude
        : 0;
  for (const target of targets(impact.metric)) {
    if (relationship.dimension_locks[target] === true) {
      diagnostics.locked_targets.push(target);
      continue;
    }
    const current = relationshipValue(relationship, target);
    if (current.state !== 'known' || current.min === null || current.max === null) {
      current.accumulated_delta += requested;
      current.trend = current.accumulated_delta > 0
        ? 'increasing'
        : current.accumulated_delta < 0
          ? 'decreasing'
          : 'stable';
      if (!current.evidence_event_ids.includes(eventId)) current.evidence_event_ids.push(eventId);
      diagnostics.unknown_targets.push(target);
      continue;
    }
    const center = (current.min + current.max) / 2;
    const delta = deterministicDelta(
      relationship,
      target,
      center,
      requested,
      noveltyCount,
      impact.strength === 'major' || impact.strength === 'critical',
    );
    current.min = clamp(current.min + delta, 0, 100);
    current.max = clamp(current.max + delta, 0, 100);
    if (current.min > current.max) current.min = current.max;
    current.level = levelForRange(current.min, current.max);
    current.accumulated_delta += delta;
    current.trend = delta > 0 ? 'increasing' : delta < 0 ? 'decreasing' : current.trend;
    if (delta !== 0 && !current.evidence_event_ids.includes(eventId)) {
      current.evidence_event_ids.push(eventId);
    }
  }
}

function harmType(event: RelationshipEvidenceEvent): boolean {
  return [
    'boundary_violated',
    'deception',
    'betrayal',
    'coercion',
    'hostility',
  ].includes(event.event_type);
}

function applyConflictDynamics(
  relationship: RelationshipState,
  event: RelationshipEvidenceEvent,
  accepted: RelationshipEvidenceEvent[],
): void {
  if (harmType(event)) {
    const conflictId = stableId('relationship_conflict', event.event_id);
    if (!relationship.active_conflicts.some((item) => item.conflict_id === conflictId)) {
      relationship.active_conflicts.push({
        conflict_id: conflictId,
        summary: event.summary,
        severity: event.significance === 'minor'
          ? 'low'
          : event.significance === 'major'
            ? 'high'
            : event.significance,
        status: 'active',
        repair_requirements: [
          'acknowledge_harm',
          'concrete_repair_action',
          'accepted_forgiveness',
        ],
        evidence_event_ids: [event.event_id],
      });
    }
  }
  if (event.event_type === 'boundary_respected' || event.event_type === 'boundary_violated') {
    const boundaryId = stableId('relationship_boundary', event.novelty_key);
    const existing = relationship.boundaries.find(
      (item) => item.boundary_id === boundaryId,
    );
    if (existing) {
      existing.status = event.event_type === 'boundary_respected'
        ? 'respected'
        : 'violated';
      existing.evidence_event_ids.push(event.event_id);
    } else {
      relationship.boundaries.push({
        boundary_id: boundaryId,
        summary: event.summary,
        status: event.event_type === 'boundary_respected'
          ? 'respected'
          : 'violated',
        evidence_event_ids: [event.event_id],
      });
    }
  }
  for (const link of event.links) {
    if (!['apologizes_for', 'repairs', 'forgives', 'reconciles'].includes(link.kind)) {
      continue;
    }
    const conflict = relationship.active_conflicts.find((item) =>
      item.evidence_event_ids.includes(link.event_id),
    );
    if (!conflict) continue;
    if (!conflict.evidence_event_ids.includes(event.event_id)) {
      conflict.evidence_event_ids.push(event.event_id);
    }
    if (link.kind === 'apologizes_for' && conflict.status === 'active') {
      conflict.status = 'apology_only';
    }
    if (link.kind === 'repairs') {
      conflict.status = 'repair_in_progress';
    }
    if (link.kind === 'forgives' || link.kind === 'reconciles') {
      const repaired = accepted.some(
        (candidate) =>
          candidate.event_type === 'repair_action' &&
          candidate.links.some(
            (candidateLink) =>
              candidateLink.kind === 'repairs' &&
              candidateLink.event_id === link.event_id,
          ),
      );
      const forgiven =
        link.kind === 'forgives' ||
        accepted.some(
          (candidate) =>
            candidate.event_type === 'forgiveness' &&
            candidate.links.some(
              (candidateLink) =>
                candidateLink.kind === 'forgives' &&
                candidateLink.event_id === link.event_id,
            ),
        );
      if (repaired && forgiven) conflict.status = 'resolved';
    }
  }
}

export function replayRelationshipDynamics(
  baseline: RelationshipState,
  events: RelationshipEvidenceEvent[],
): RelationshipDynamicsResult {
  const relationship = deepClone(baseline);
  relationship.dynamics ??= {
    version: RELATIONSHIP_DYNAMICS_VERSION,
    novelty_counts: {},
    applied_event_ids: [],
  };
  relationship.dynamics.version = RELATIONSHIP_DYNAMICS_VERSION;
  const diagnostics: RelationshipDynamicsDiagnostics = {
    applied_event_ids: [],
    locked_targets: [],
    unknown_targets: [],
  };
  const applied = new Set(relationship.dynamics.applied_event_ids);
  const accepted = events
    .filter((event) => event.status === 'accepted')
    .sort((left, right) => {
      const leftIndex = Math.min(...left.source_refs.map((ref) => ref.chronological_index));
      const rightIndex = Math.min(...right.source_refs.map((ref) => ref.chronological_index));
      return leftIndex - rightIndex || left.event_id.localeCompare(right.event_id);
    });
  for (const event of accepted) {
    if (applied.has(event.event_id)) continue;
    const noveltyCount = relationship.dynamics.novelty_counts[event.novelty_key] ?? 0;
    for (const impact of event.impacts) {
      applyImpact(
        relationship,
        impact,
        noveltyCount,
        event.event_id,
        diagnostics,
      );
    }
    applyConflictDynamics(relationship, event, accepted);
    relationship.dynamics.novelty_counts[event.novelty_key] = noveltyCount + 1;
    relationship.dynamics.applied_event_ids.push(event.event_id);
    diagnostics.applied_event_ids.push(event.event_id);
    applied.add(event.event_id);
  }
  return { relationship, diagnostics };
}

export function applyRuntimeRelationshipDelta(
  relationship: RelationshipState,
  metric: RelationshipDimensionKey,
  requestedDelta: number,
  noveltyKey: string,
  eventId: StableId,
  applicationId: StableId = eventId,
  major = false,
): void {
  relationship.dynamics ??= {
    version: RELATIONSHIP_DYNAMICS_VERSION,
    novelty_counts: {},
    applied_event_ids: [],
  };
  // One canonical event may legitimately carry deltas for several independent
  // metrics. Runtime operations therefore need their own idempotency key;
  // deduplicating by event id made the first metric suppress every later one.
  relationship.dynamics.applied_operation_ids ??= [];
  if (relationship.dynamics.applied_operation_ids.includes(applicationId)) return;
  const count = relationship.dynamics.novelty_counts[noveltyKey] ?? 0;
  const runtimeTargets = targets(metric);
  for (const target of runtimeTargets) {
    if (relationship.dimension_locks[target] === true) continue;
    const current = relationshipValue(relationship, target);
    if (current.state !== 'known' || current.min === null || current.max === null) {
      current.accumulated_delta += requestedDelta;
      current.trend = current.accumulated_delta > 0
        ? 'increasing'
        : current.accumulated_delta < 0
          ? 'decreasing'
          : 'stable';
      if (!current.evidence_event_ids.includes(eventId)) current.evidence_event_ids.push(eventId);
      continue;
    }
    const center = (current.min + current.max) / 2;
    const delta = deterministicDelta(
      relationship,
      target,
      center,
      requestedDelta,
      count,
      major,
    );
    current.min = clamp(current.min + delta, 0, 100);
    current.max = clamp(current.max + delta, 0, 100);
    if (current.min > current.max) current.min = current.max;
    current.level = levelForRange(current.min, current.max);
    current.accumulated_delta += delta;
    current.trend = delta > 0 ? 'increasing' : delta < 0 ? 'decreasing' : current.trend;
    if (
      delta !== 0 &&
      !current.evidence_event_ids.includes(eventId)
    ) {
      current.evidence_event_ids.push(eventId);
    }
  }
  relationship.dynamics.novelty_counts[noveltyKey] = count + 1;
  relationship.dynamics.applied_operation_ids.push(applicationId);
  if (!relationship.dynamics.applied_event_ids.includes(eventId)) {
    // Preserve cross-path idempotency: a later evidence-ledger replay of the
    // same event must still see that the runtime path already applied it.
    relationship.dynamics.applied_event_ids.push(eventId);
  }
}
