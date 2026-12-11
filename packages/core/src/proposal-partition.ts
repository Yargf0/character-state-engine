import {
  CONFIDENCE_THRESHOLDS,
  type ConfidenceBand,
  type DomainRulesConfig,
  type EventProposal,
  type Operation,
  type ReviewRoutingPolicy,
} from '@character-state-engine/contracts';
import { stableId } from './utils.js';

export interface ConfidencePartition {
  band: ConfidenceBand;
  minimumConfidence: number;
  proposal: EventProposal;
}

function confidenceBand(confidence: number): ConfidenceBand {
  return confidence >= CONFIDENCE_THRESHOLDS.autoCommit
    ? 'auto_commit'
    : confidence >= CONFIDENCE_THRESHOLDS.review
      ? 'review'
      : 'reject';
}

// Ordinary events in the built-in catalogue request shifts of at most 3 points.
const MAX_ORDINARY_RELATIONSHIP_DELTA = 3;

function isSensitiveEvent(
  eventType: string,
  operations: Operation[],
  domainRules: DomainRulesConfig,
  trustedManualMemoryEdit: boolean,
): boolean {
  if (eventType === 'hostility' || operations.some((operation) =>
    operation.op === 'create_memory' && operation.payload.importance === 'critical',
  )) {
    return true;
  }
  const manualMemoryCorrection = trustedManualMemoryEdit && eventType === 'user_correction' &&
    operations.every((operation) => operation.op === 'update_memory');
  if (
    domainRules.events.some((event) => event.id === eventType && event.significance === 'major') &&
    !manualMemoryCorrection
  ) {
    return true;
  }

  const deltas = new Map<string, number>();
  for (const operation of operations) {
    if (operation.op !== 'add_relationship_delta') continue;
    const { scale, delta } = operation.payload;
    const previous = deltas.get(scale) ?? 0;
    if (previous * delta < 0 || Math.abs(previous + delta) > MAX_ORDINARY_RELATIONSHIP_DELTA) {
      return true;
    }
    deltas.set(scale, previous + delta);
  }
  return false;
}

/**
 * Domain-aware re-banding (1.6-UX S3). Never touches the `reject` band, so the
 * low-confidence safety floor is untouched. Promotion needs *every* op in the
 * unit to be safe; demotion needs *any* op to be sensitive.
 */
function routeBand(
  band: ConfidenceBand,
  eventType: string,
  operations: Operation[],
  domainRules: DomainRulesConfig,
  routing: ReviewRoutingPolicy | undefined,
  trustedManualMemoryEdit: boolean,
): ConfidenceBand {
  if (!routing || band === 'reject') return band;
  const { promoteToAutoCommit, demoteToReview } = routing;
  if (
    operations.some((operation) => demoteToReview?.includes(operation.op)) ||
    (promoteToAutoCommit && isSensitiveEvent(eventType, operations, domainRules, trustedManualMemoryEdit))
  ) {
    return 'review';
  }
  if (
    band === 'review' &&
    promoteToAutoCommit &&
    operations.every((operation) => promoteToAutoCommit.includes(operation.op))
  ) {
    return 'auto_commit';
  }
  return band;
}

/**
 * Splits a structurally valid evaluator proposal into replay-stable units.
 * A source event is the atomic semantic unit: every effect compiled from it
 * stays in the same review/commit partition. Splitting one event by operation
 * domain could commit inventory while rejecting its required memory or
 * relationship consequence, producing a state that never existed in the IR.
 */
export function partitionProposalByConfidence(
  proposal: EventProposal,
  domainRules: DomainRulesConfig,
  routing?: ReviewRoutingPolicy,
  trustedManualMemoryEdit = false,
): ConfidencePartition[] {
  if (proposal.operations.length === 0) {
    const minimumConfidence = proposal.events.length > 0
      ? Math.min(...proposal.events.map((event) => event.confidence))
      : 1;
    return [{
      band: confidenceBand(minimumConfidence),
      minimumConfidence,
      proposal: { ...proposal },
    }];
  }

  const events = new Map(
    proposal.events.map((event) => [event.event_id, event]),
  );
  const groups = new Map<string, Operation[]>();
  for (const operation of proposal.operations) {
    const event = events.get(operation.source_event_id);
    if (!event) continue;
    const key = event.event_id;
    const group = groups.get(key) ?? [];
    group.push(operation);
    groups.set(key, group);
  }

  return [...groups.entries()].map(([key, operations]) => {
    const sourceEvent = events.get(operations[0]!.source_event_id)!;
    const minimumConfidence = Math.min(
      sourceEvent.confidence,
      ...operations.map((operation) => operation.confidence),
    );
    const band = routeBand(
      confidenceBand(minimumConfidence),
      sourceEvent.event_type,
      operations,
      domainRules,
      routing,
      trustedManualMemoryEdit,
    );
    const proposalId = stableId(
      'pp',
      `${proposal.proposal_id}:${key}:${band}`,
    );
    const eventId = stableId(
      'ep',
      `${sourceEvent.event_id}:${key}:${band}`,
    );
    return {
      band,
      minimumConfidence,
      proposal: {
        ...proposal,
        proposal_id: proposalId,
        events: [{
          ...sourceEvent,
          event_id: eventId,
        }],
        operations: operations.map((operation) => ({
          ...operation,
          source_event_id: eventId,
        }) as Operation),
      },
    };
  });
}
