import { describe, expect, it } from 'vitest';
import {
  PROPOSAL_SCHEMA_VERSION,
  type EventProposal,
  type Operation,
  type ReviewRoutingPolicy,
} from '@character-state-engine/contracts';
import { defaultDomainRules } from './domain.js';
import { partitionProposalByConfidence } from './proposal-partition.js';

const QUIET: ReviewRoutingPolicy = {
  promoteToAutoCommit: [
    'set_emotion',
    'set_behavior',
    'set_time',
    'advance_time',
    'set_location',
    'set_scene_danger',
    'add_relationship_delta',
    'create_memory',
  ],
  demoteToReview: ['set_relationship_flag', 'set_relationship_status'],
};
const STRICT: ReviewRoutingPolicy = {
  demoteToReview: ['set_emotion', 'set_behavior', 'add_relationship_delta'],
};

function unit(id: string, op: string, confidence: number) {
  const event = {
    event_id: `ev_${id}`,
    event_type: 'observation',
    summary: 's',
    witnesses: ['c', 'user'],
    confidence,
  };
  const operation = {
    operation_id: `op_${id}`,
    op,
    source_event_id: `ev_${id}`,
    reason: 'r',
    evidence_message_ids: ['m'],
    confidence,
    payload: {},
  } as unknown as Operation;
  return { event, operation };
}

function proposal(
  units: Array<{ id: string; op: string; confidence: number }>,
): EventProposal {
  const built = units.map((u) => unit(u.id, u.op, u.confidence));
  return {
    schema_version: PROPOSAL_SCHEMA_VERSION,
    proposal_id: 'p',
    character_id: 'c',
    base_revision: 0,
    source_message_ids: ['m'],
    events: built.map((b) => b.event),
    operations: built.map((b) => b.operation),
  } as unknown as EventProposal;
}

function bandOf(
  units: Array<{ id: string; op: string; confidence: number }>,
  routing?: ReviewRoutingPolicy,
) {
  return partitionProposalByConfidence(proposal(units), defaultDomainRules, routing).map(
    (partition) => partition.band,
  );
}

describe('Domain-aware review routing (1.6-UX S3)', () => {
  it('ROUTE-001 Quiet promotes a medium-confidence safe op to auto-commit', () => {
    expect(bandOf([{ id: 'e', op: 'set_emotion', confidence: 0.6 }], QUIET)).toEqual([
      'auto_commit',
    ]);
  });

  it.each([
    { eventType: 'useful_cooperation', deltas: [3], confidence: 0.6, band: 'auto_commit' },
    { eventType: 'kept_promise', deltas: [-5], confidence: 0.9, band: 'review' },
    { eventType: 'kept_promise', deltas: [2, 2], confidence: 0.9, band: 'review' },
    { eventType: 'kept_promise', deltas: [1, -1], confidence: 0.9, band: 'review' },
    { eventType: 'hostility', deltas: [-1], confidence: 0.9, band: 'review' },
  ])('ROUTE-002 Quiet routes $eventType with deltas $deltas to $band', ({ eventType, deltas, confidence, band }) => {
    const input = proposal([{ id: 'r', op: 'add_relationship_delta', confidence }]);
    input.events[0]!.event_type = eventType;
    input.operations = deltas.map((delta, index) => ({
      ...input.operations[0]!,
      op: 'add_relationship_delta',
      operation_id: `op_delta_${index}`,
      payload: { scale: 'trust', delta, novelty_key: `novelty_${index}` },
    }));
    expect(partitionProposalByConfidence(input, defaultDomainRules, QUIET)[0]?.band).toBe(band);
  });

  it('ROUTE-003 mixed safe + sensitive splits into auto-commit and review', () => {
    const bands = bandOf(
      [
        { id: 'e', op: 'set_emotion', confidence: 0.6 },
        { id: 'r', op: 'set_relationship_status', confidence: 0.9 },
      ],
      QUIET,
    );
    expect([...bands].sort()).toEqual(['auto_commit', 'review']);
  });

  it('ROUTE-004 low confidence is never promoted — the reject floor is untouched', () => {
    expect(bandOf([{ id: 'e', op: 'set_emotion', confidence: 0.5 }], QUIET)).toEqual([
      'reject',
    ]);
  });

  it('ROUTE-005 Strict demotes a high-confidence commit to review', () => {
    expect(bandOf([{ id: 'e', op: 'set_emotion', confidence: 0.9 }], STRICT)).toEqual([
      'review',
    ]);
  });

  it('ROUTE-006 without a policy, banding is confidence-only (1.6.0 baseline)', () => {
    expect(bandOf([{ id: 'e', op: 'set_emotion', confidence: 0.6 }])).toEqual(['review']);
    expect(bandOf([{ id: 'e', op: 'set_emotion', confidence: 0.9 }])).toEqual([
      'auto_commit',
    ]);
  });

  it('ROUTE-007 keeps every effect of one semantic source event atomic', () => {
    const input = proposal([{ id: 'frame', op: 'set_emotion', confidence: 0.9 }]);
    input.operations.push({
      ...input.operations[0]!,
      operation_id: 'op_frame_memory',
      op: 'create_memory',
      confidence: 0.9,
      payload: { importance: 'critical' },
    } as Operation);
    const partitions = partitionProposalByConfidence(input, defaultDomainRules, QUIET);
    expect(partitions).toHaveLength(1);
    expect(partitions[0]!.band).toBe('review');
    expect(partitions[0]!.proposal.operations.map((operation) => operation.op).sort()).toEqual([
      'create_memory', 'set_emotion',
    ]);
  });
});
