import type {
  AuditRecord,
  EngineAggregate,
  JsonPrimitive,
  RelationshipDimension,
  RelationshipEvidenceEvent,
  RelationshipEvidenceImpact,
  RelationshipOptionalDimension,
  RelationshipRangeValue,
  RelationshipSourceRef,
  RelationshipState,
  StableId,
} from '@character-state-engine/contracts';
import { deepClone } from './utils.js';

export const RELATIONSHIP_JOURNAL_VERSION = '1.0.0' as const;

export type RelationshipExplainableDimension =
  | RelationshipDimension
  | RelationshipOptionalDimension;

export interface RelationshipDimensionExplanation {
  dimension: RelationshipExplainableDimension;
  current_value: RelationshipRangeValue;
  evidence_for: StableId[];
  evidence_against: StableId[];
  provenance: 'baseline' | 'insufficient' | 'evidence' | 'assessed' | 'manual';
}

export interface RelationshipTimelineEntry {
  entry_id: StableId;
  kind: 'evidence' | 'assessment' | 'manual_override' | 'rollback';
  timestamp: string;
  revision_before: number | null;
  revision_after: number | null;
  event_type: string;
  summary: string;
  psychological_meaning: string | null;
  status: string;
  impacts: RelationshipEvidenceImpact[];
  links: RelationshipEvidenceEvent['links'];
  source_refs: RelationshipSourceRef[];
  stale_source: boolean;
  reason: string | null;
}

export interface RelationshipRevisionExplanation {
  audit_id: StableId;
  kind: RelationshipTimelineEntry['kind'];
  timestamp: string;
  revision_before: number | null;
  revision_after: number;
  checkpoint_before_id: string | null;
  checkpoint_after_id: string | null;
  reason: string | null;
}

export interface RelationshipExplainability {
  version: typeof RELATIONSHIP_JOURNAL_VERSION;
  instance_id: StableId;
  current_revision: number;
  dimensions: RelationshipDimensionExplanation[];
  timeline: RelationshipTimelineEntry[];
  revisions: RelationshipRevisionExplanation[];
  conflicts: RelationshipState['active_conflicts'];
  boundaries: RelationshipState['boundaries'];
}

export interface RelationshipJournalExport {
  format: 'character-engine-relationship-journal';
  version: typeof RELATIONSHIP_JOURNAL_VERSION;
  privacy: 'redacted' | 'private';
  exported_at: string;
  explainability: RelationshipExplainability;
  private_source_text?: Record<StableId, string>;
}

const RELATIONSHIP_AUDIT_TYPES = new Set<AuditRecord['record_type']>([
  'relationship_assessment',
  'relationship_evidence',
  'relationship_editor',
  'rollback',
]);

function targets(
  impact: RelationshipEvidenceImpact,
): RelationshipExplainableDimension[] {
  return [impact.metric];
}

function auditKind(record: AuditRecord): RelationshipTimelineEntry['kind'] {
  if (record.record_type === 'relationship_editor') return 'manual_override';
  if (record.record_type === 'rollback') return 'rollback';
  return 'assessment';
}

function stringDetail(
  details: Record<string, JsonPrimitive>,
  key: string,
): string | null {
  const value = details[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

function auditRevisionBefore(
  aggregate: EngineAggregate,
  audit: AuditRecord,
): number | null {
  const checkpointId = stringDetail(audit.details, 'checkpoint_before_id');
  if (checkpointId) {
    return aggregate.checkpoints.find(
      (checkpoint) => checkpoint.checkpoint_id === checkpointId,
    )?.revision ?? null;
  }
  return audit.resulting_revision === null
    ? null
    : Math.max(0, audit.resulting_revision - 1);
}

export function buildRelationshipExplainability(input: {
  aggregate: EngineAggregate;
  relationship: RelationshipState;
  events: RelationshipEvidenceEvent[];
  staleSourceMessageIds?: Iterable<StableId>;
}): RelationshipExplainability {
  const stale = new Set(input.staleSourceMessageIds ?? []);
  const accepted = input.events
    .filter((event) => event.status === 'accepted')
    .sort((left, right) => {
      const leftIndex = Math.min(...left.source_refs.map((ref) => ref.chronological_index));
      const rightIndex = Math.min(...right.source_refs.map((ref) => ref.chronological_index));
      return leftIndex - rightIndex || left.event_id.localeCompare(right.event_id);
    });
  const latestRelationshipAudit = [...(input.aggregate.audit ?? [])]
    .filter((record) => RELATIONSHIP_AUDIT_TYPES.has(record.record_type))
    .sort((left, right) => right.timestamp.localeCompare(left.timestamp))[0];
  const dimensions: RelationshipDimensionExplanation[] = [
    ...Object.entries(input.relationship.dimensions),
    ...Object.entries(input.relationship.optional_dimensions),
  ].map(([dimension, currentValue]) => {
    const relevant = accepted.filter((event) =>
      event.impacts.some((impact) => targets(impact).includes(
        dimension as RelationshipExplainableDimension,
      )),
    );
    return {
      dimension: dimension as RelationshipExplainableDimension,
      current_value: currentValue as RelationshipDimensionExplanation['current_value'],
      evidence_for: relevant
        .filter((event) => event.impacts.some(
          (impact) => targets(impact).includes(dimension as RelationshipExplainableDimension) &&
            impact.direction === 'increase',
        ))
        .map((event) => event.event_id),
      evidence_against: relevant
        .filter((event) => event.impacts.some(
          (impact) => targets(impact).includes(dimension as RelationshipExplainableDimension) &&
            impact.direction === 'decrease',
        ))
        .map((event) => event.event_id),
      provenance:
        latestRelationshipAudit?.record_type === 'relationship_editor'
          ? 'manual'
          : relevant.length > 0
            ? 'evidence'
            : latestRelationshipAudit?.record_type === 'relationship_assessment'
              ? 'assessed'
              : currentValue.state === 'known'
                ? 'baseline'
                : 'insufficient',
    };
  });
  const evidenceTimeline: RelationshipTimelineEntry[] = input.events
    .filter((event) => event.status !== 'candidate')
    .map((event) => ({
      entry_id: event.event_id,
      kind: 'evidence',
      timestamp: event.created_at,
      revision_before:
        event.accepted_revision === null ? null : Math.max(0, event.accepted_revision - 1),
      revision_after: event.accepted_revision,
      event_type: event.event_type,
      summary: event.summary,
      psychological_meaning: event.psychological_meaning,
      status: event.status,
      impacts: deepClone(event.impacts),
      links: deepClone(event.links),
      source_refs: deepClone(event.source_refs),
      stale_source: event.source_refs.some((source) => stale.has(source.message_id)),
      reason: event.manual_reason,
    }));
  const relevantAudit = (input.aggregate.audit ?? []).filter(
    (record) =>
      RELATIONSHIP_AUDIT_TYPES.has(record.record_type) &&
      record.resulting_revision !== null,
  );
  const revisions: RelationshipRevisionExplanation[] = relevantAudit.map((record) => ({
    audit_id: record.audit_id,
    kind: auditKind(record),
    timestamp: record.timestamp,
    revision_before: auditRevisionBefore(input.aggregate, record),
    revision_after: record.resulting_revision!,
    checkpoint_before_id: stringDetail(record.details, 'checkpoint_before_id'),
    checkpoint_after_id: stringDetail(record.details, 'checkpoint_after_id'),
    reason: stringDetail(record.details, 'reason'),
  }));
  const auditTimeline: RelationshipTimelineEntry[] = relevantAudit.map((record) => ({
    entry_id: record.audit_id,
    kind: auditKind(record),
    timestamp: record.timestamp,
    revision_before: auditRevisionBefore(input.aggregate, record),
    revision_after: record.resulting_revision,
    event_type: record.record_type,
    summary: record.event_summary ?? record.record_type,
    psychological_meaning: null,
    status: record.decision,
    impacts: [],
    links: [],
    source_refs: [],
    stale_source: record.source_message_ids.some((messageId) => stale.has(messageId)),
    reason: stringDetail(record.details, 'reason'),
  }));
  return {
    version: RELATIONSHIP_JOURNAL_VERSION,
    instance_id: input.aggregate.instance_id,
    current_revision: input.aggregate.head.revision,
    dimensions,
    timeline: [...evidenceTimeline, ...auditTimeline].sort(
      (left, right) =>
        left.timestamp.localeCompare(right.timestamp) ||
        left.entry_id.localeCompare(right.entry_id),
    ),
    revisions,
    conflicts: deepClone(input.relationship.active_conflicts),
    boundaries: deepClone(input.relationship.boundaries),
  };
}

export function exportRelationshipJournal(input: {
  explainability: RelationshipExplainability;
  privacy?: 'redacted' | 'private';
  privateSourceText?: Record<StableId, string>;
  exportedAt?: string;
}): RelationshipJournalExport {
  const privacy = input.privacy ?? 'redacted';
  const explainability = deepClone(input.explainability);
  if (privacy === 'redacted') {
    for (const entry of explainability.timeline) {
      entry.summary = `[${entry.event_type}]`;
      entry.psychological_meaning = null;
      entry.reason = null;
      for (const source of entry.source_refs) delete source.quote;
    }
  }
  return {
    format: 'character-engine-relationship-journal',
    version: RELATIONSHIP_JOURNAL_VERSION,
    privacy,
    exported_at: input.exportedAt ?? new Date().toISOString(),
    explainability,
    ...(privacy === 'private' && input.privateSourceText
      ? { private_source_text: deepClone(input.privateSourceText) }
      : {}),
  };
}
