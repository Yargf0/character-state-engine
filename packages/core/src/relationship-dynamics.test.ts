import { describe, expect, it } from 'vitest';
import {
  RELATIONSHIP_EVIDENCE_LEDGER_VERSION,
  RELATIONSHIP_EVENT_CATALOG_VERSION,
  type RelationshipEvidenceEvent,
  type RelationshipEvidenceImpact,
} from '@character-state-engine/contracts';
import { createUnknownRelationship, relationshipValueFromLevel } from './relationship-model-v2.js';
import {
  applyRuntimeRelationshipDelta,
  replayRelationshipDynamics,
} from './relationship-dynamics.js';

const baseline = () => {
  const relationship = createUnknownRelationship();
  relationship.dimensions.warmth = relationshipValueFromLevel('low', 0.8);
  relationship.dimensions.trust = relationshipValueFromLevel('moderate', 0.8);
  relationship.dimensions.respect = relationshipValueFromLevel('moderate', 0.8);
  relationship.dimensions.attachment = relationshipValueFromLevel('low', 0.8);
  relationship.dimensions.emotional_intimacy = relationshipValueFromLevel('low', 0.8);
  relationship.dimensions.safety = relationshipValueFromLevel('moderate', 0.8);
  relationship.dimensions.resentment = relationshipValueFromLevel('absent', 0.8);
  return relationship;
};

function event(
  id: string,
  index: number,
  impacts: RelationshipEvidenceImpact[],
  options: Partial<RelationshipEvidenceEvent> = {},
): RelationshipEvidenceEvent {
  return {
    ledger_version: RELATIONSHIP_EVIDENCE_LEDGER_VERSION,
    catalog_version: RELATIONSHIP_EVENT_CATALOG_VERSION,
    event_id: id,
    job_id: 'job_dynamics',
    chunk_id: 'chunk_dynamics',
    actor_id: 'character_1',
    target_id: 'user',
    event_type: 'trust_building',
    summary: id,
    psychological_meaning: 'Golden deterministic dynamics fixture.',
    significance: 'moderate',
    confidence: 1,
    impacts,
    novelty_key: options.novelty_key ?? id,
    source_refs: [
      {
        message_id: `message_${index}`,
        swipe_id: null,
        content_hash: `${index}`.padStart(64, '0'),
        chronological_index: index,
        timestamp: null,
        chat_binding_id: 'binding_1',
        role: 'character',
      },
    ],
    status: 'accepted',
    manual_reason: null,
    links: [],
    created_at: '2026-07-21T00:00:00.000Z',
    updated_at: '2026-07-21T00:00:00.000Z',
    accepted_revision: null,
    ...options,
  };
}

describe('Deterministic Relationship Dynamics', () => {
  it('REL-DYN-001 applies two relationship metrics from the same event once each', () => {
    const current = baseline();

    applyRuntimeRelationshipDelta(
      current,
      'trust',
      -8,
      'novelty_trust',
      'event_boundary_violation',
      'operation_trust',
    );
    applyRuntimeRelationshipDelta(
      current,
      'resentment',
      8,
      'novelty_resentment',
      'event_boundary_violation',
      'operation_resentment',
    );

    expect(current.dimensions.trust.min).toBeLessThan(31);
    expect(current.dimensions.resentment.max).toBeGreaterThan(5);
    expect(current.dynamics.applied_event_ids).toEqual(['event_boundary_violation']);
    expect(current.dynamics.applied_operation_ids).toEqual([
      'operation_trust',
      'operation_resentment',
    ]);

    const afterFirstApplication = structuredClone(current);
    applyRuntimeRelationshipDelta(
      current,
      'trust',
      -8,
      'novelty_trust',
      'event_boundary_violation',
      'operation_trust',
    );
    applyRuntimeRelationshipDelta(
      current,
      'resentment',
      8,
      'novelty_resentment',
      'event_boundary_violation',
      'operation_resentment',
    );
    expect(current).toEqual(afterFirstApplication);
  });

  it('applies sparse impacts and respects dimension locks', () => {
    const current = baseline();
    current.dimension_locks.respect = true;
    const result = replayRelationshipDynamics(current, [
      event('event_sparse', 0, [
        { metric: 'trust', direction: 'increase', strength: 'moderate' },
        { metric: 'respect', direction: 'increase', strength: 'critical' },
      ]),
    ]);

    expect(result.relationship.dimensions.trust.min).toBeGreaterThan(31);
    // Sparse impacts touch only the listed dimensions: safety keeps its seeded
    // value (1.6.2 F2: trust 35 - resentment 0), it is not moved by a trust impact.
    expect(result.relationship.dimensions.safety).toEqual(current.dimensions.safety);
    expect(result.relationship.dimensions.respect).toEqual(current.dimensions.respect);
    expect(result.diagnostics.locked_targets).toContain('respect');
  });

  it('uses personality, diminishing returns, saturation and major-event retention', () => {
    const receptive = baseline();
    receptive.personality.trust_rate = 100;
    const guarded = baseline();
    guarded.personality.trust_rate = 0;
    const one = event('event_personality', 0, [
      { metric: 'trust', direction: 'increase', strength: 'major' },
    ]);
    expect(
      replayRelationshipDynamics(receptive, [one]).relationship.dimensions.trust.max ?? 0,
    ).toBeGreaterThan(
      replayRelationshipDynamics(guarded, [one]).relationship.dimensions.trust.max ?? 0,
    );

    const repeatedMinor = Array.from({ length: 8 }, (_, index) =>
      event(
        `event_minor_${index}`,
        index,
        [{ metric: 'warmth', direction: 'increase', strength: 'minor' }],
        { novelty_key: 'same_compliment' },
      ),
    );
    const repeatedMajor = Array.from({ length: 8 }, (_, index) =>
      event(
        `event_major_${index}`,
        index,
        [{ metric: 'warmth', direction: 'increase', strength: 'major' }],
        { novelty_key: 'same_major_support', significance: 'major' },
      ),
    );
    const minorGain =
      (replayRelationshipDynamics(baseline(), repeatedMinor).relationship.dimensions.warmth.max ?? 0) - 30;
    const majorGain =
      (replayRelationshipDynamics(baseline(), repeatedMajor).relationship.dimensions.warmth.max ?? 0) - 30;
    expect(majorGain).toBeGreaterThan(minorGain);

    const longRun = replayRelationshipDynamics(
      baseline(),
      Array.from({ length: 200 }, (_, index) =>
        event(
          `event_cap_${index}`,
          index,
          [{ metric: 'trust', direction: 'increase', strength: 'critical' }],
          { novelty_key: `major_${index}`, significance: 'critical' },
        ),
      ),
    );
    expect(longRun.relationship.dimensions.trust.max).toBe(100);
  });

  it('A3-02 keeps direct major operations in parity with evidence replay', () => {
    const direct = baseline();
    direct.dimensions.trust = relationshipValueFromLevel('very_high', 0.8);
    direct.dynamics.novelty_counts.repeated_support = 2;
    const replayBaseline = structuredClone(direct);

    applyRuntimeRelationshipDelta(
      direct,
      'trust',
      10,
      'repeated_support',
      'event_major_support',
      'operation_major_support',
      true,
    );
    const replayed = replayRelationshipDynamics(replayBaseline, [
      event(
        'event_major_support',
        0,
        [{ metric: 'trust', direction: 'increase', strength: 'major' }],
        { novelty_key: 'repeated_support', significance: 'major' },
      ),
    ]).relationship;

    expect(direct.dimensions.trust).toEqual(replayed.dimensions.trust);
    expect(direct.dynamics.novelty_counts.repeated_support).toBe(
      replayed.dynamics.novelty_counts.repeated_support,
    );
    expect(direct.dynamics.applied_event_ids).toEqual(
      replayed.dynamics.applied_event_ids,
    );
  });

  it('is deterministic by source chronology and never infers unknown attraction', () => {
    const first = event('event_first', 0, [
      { metric: 'trust', direction: 'increase', strength: 'moderate' },
    ]);
    const second = event('event_second', 1, [
      { metric: 'resentment', direction: 'increase', strength: 'major' },
      { metric: 'romantic_attraction', direction: 'increase', strength: 'major' },
    ]);
    const chronological = replayRelationshipDynamics(baseline(), [first, second]);
    const permuted = replayRelationshipDynamics(baseline(), [second, first]);

    expect(permuted.relationship).toEqual(chronological.relationship);
    expect(
      chronological.relationship.optional_dimensions.romantic_attraction,
    ).toMatchObject({ state: 'unknown', min: null, max: null });
    expect(chronological.diagnostics.unknown_targets).toContain(
      'romantic_attraction',
    );
  });

  it('requires concrete repair before forgiveness can resolve harm', () => {
    const harm = event(
      'event_harm',
      0,
      [{ metric: 'resentment', direction: 'increase', strength: 'major' }],
      { event_type: 'betrayal', significance: 'major' },
    );
    const apology = event(
      'event_apology',
      1,
      [{ metric: 'resentment', direction: 'decrease', strength: 'minor' }],
      {
        event_type: 'apology',
        links: [{ kind: 'apologizes_for', event_id: harm.event_id }],
      },
    );
    const forgiveness = event(
      'event_forgiveness',
      2,
      [{ metric: 'resentment', direction: 'decrease', strength: 'moderate' }],
      {
        event_type: 'forgiveness',
        links: [{ kind: 'forgives', event_id: harm.event_id }],
      },
    );
    const withoutRepair = replayRelationshipDynamics(baseline(), [
      harm,
      apology,
      forgiveness,
    ]);
    expect(withoutRepair.relationship.active_conflicts[0]?.status).toBe(
      'apology_only',
    );

    const repair = event(
      'event_repair',
      2,
      [{ metric: 'trust', direction: 'increase', strength: 'major' }],
      {
        event_type: 'repair_action',
        links: [{ kind: 'repairs', event_id: harm.event_id }],
      },
    );
    forgiveness.source_refs[0]!.chronological_index = 3;
    const repaired = replayRelationshipDynamics(baseline(), [
      harm,
      apology,
      repair,
      forgiveness,
    ]);
    expect(repaired.relationship.active_conflicts[0]?.status).toBe('resolved');
  });
});
