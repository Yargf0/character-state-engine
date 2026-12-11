import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type EvidenceBatchV3,
  type ExtractionRecordV3,
  type FactSelectionV3,
  type MentionRegistryEntryV3,
  type ObservationConflictV3,
  type ObservationRecordV3,
  type PredicateCatalogV3,
  type StableId,
  type SpanDecisionV3,
} from '@character-state-engine/contracts';
import { analyzeObservationQualifiersV3 } from './qualifier-v3.js';
import { stableId, stableStringify } from './utils.js';

export interface ExtractionValidationV3 {
  valid: boolean;
  issue_codes: string[];
}

export interface BoundObservationBatchV3 {
  observations: ObservationRecordV3[];
  issue_codes: string[];
}

export interface ConflictResolutionV3 {
  observations: ObservationRecordV3[];
  conflicts: ObservationConflictV3[];
  transition_eligible: ObservationRecordV3[];
}

const OPERATION_LIKE = /^(?:add_|remove_|set_|complete_|fail_|start_|advance_|create_|update_)/u;

function facts(decision: SpanDecisionV3): FactSelectionV3[] {
  return decision[0] === 'facts' ? decision[1] : [];
}

export function validateExtractionDecisionsV3(
  batch: EvidenceBatchV3,
  decisions: readonly SpanDecisionV3[],
  catalog: PredicateCatalogV3,
): ExtractionValidationV3 {
  const issues = new Set<string>();
  if (decisions.length !== batch.spans.length) issues.add('V3_EXTRACTION_COVERAGE_INVALID');
  const predicates = new Map(catalog.predicates.map((entry) => [entry.predicate_id, entry]));
  const mentions = new Map(batch.mentions.map((entry) => [entry.mention_id, entry]));
  const values = new Map(batch.values.map((entry) => [entry.value_id, entry]));

  for (let index = 0; index < batch.spans.length; index += 1) {
    const span = batch.spans[index]!;
    const decision = decisions[index];
    if (!decision) continue;
    if (decision[0] === 'facts' && decision[1].length === 0) {
      issues.add('V3_EXTRACTION_EMPTY_FACTS');
    }
    for (const [predicateId, mentionId, argumentRefs] of facts(decision)) {
      const predicate = predicates.get(predicateId);
      if (!predicate || OPERATION_LIKE.test(predicateId)) {
        issues.add('V3_EXTRACTION_PREDICATE_INVALID');
        continue;
      }
      const mention = mentions.get(mentionId);
      if (!mention || mention.span_id !== span.span_id) {
        issues.add('V3_EXTRACTION_SUBJECT_INVALID');
      }
      if (argumentRefs.length !== predicate.argument_kinds.length) {
        issues.add('V3_EXTRACTION_ARGUMENT_ARITY_INVALID');
        continue;
      }
      for (let argumentIndex = 0; argumentIndex < argumentRefs.length; argumentIndex += 1) {
        const ref = argumentRefs[argumentIndex]!;
        const expected = predicate.argument_kinds[argumentIndex]!;
        if (expected === 'mention') {
          const argumentMention = mentions.get(ref);
          if (!argumentMention || argumentMention.span_id !== span.span_id) {
            issues.add('V3_EXTRACTION_ARGUMENT_REF_INVALID');
          }
        } else {
          const value = values.get(ref);
          if (!value || value.span_id !== span.span_id || value.kind !== expected) {
            issues.add('V3_EXTRACTION_ARGUMENT_REF_INVALID');
          }
        }
      }
    }
  }
  return { valid: issues.size === 0, issue_codes: [...issues].sort() };
}

function quarantineReason(
  mention: MentionRegistryEntryV3,
  spanStyle: EvidenceBatchV3['spans'][number]['style'],
): string | null {
  if (spanStyle === 'ooc') return 'V3_OBSERVATION_OOC';
  if (mention.subject.kind === 'ambiguous') return 'V3_OBSERVATION_AMBIGUOUS_SUBJECT';
  return null;
}

export function bindExtractionToObservationsV3(
  batch: EvidenceBatchV3,
  extraction: ExtractionRecordV3,
  catalog: PredicateCatalogV3,
): BoundObservationBatchV3 {
  const validation = validateExtractionDecisionsV3(batch, extraction.decisions, catalog);
  if (!validation.valid || extraction.status !== 'valid') {
    return { observations: [], issue_codes: validation.issue_codes.length > 0
      ? validation.issue_codes
      : ['V3_EXTRACTION_RECORD_INVALID'] };
  }
  const predicates = new Map(catalog.predicates.map((entry) => [entry.predicate_id, entry]));
  const mentions = new Map(batch.mentions.map((entry) => [entry.mention_id, entry]));
  const observations: ObservationRecordV3[] = [];
  for (let spanIndex = 0; spanIndex < batch.spans.length; spanIndex += 1) {
    const span = batch.spans[spanIndex]!;
    const decision = extraction.decisions[spanIndex]!;
    if (decision[0] === 'unsupported') continue;
    for (let factIndex = 0; factIndex < decision[1].length; factIndex += 1) {
      const [predicateId, mentionId, argumentRefs] = decision[1][factIndex]!;
      const predicate = predicates.get(predicateId)!;
      const mention = mentions.get(mentionId)!;
      const qualifiers = analyzeObservationQualifiersV3(span, mention, predicate);
      const reason = quarantineReason(mention, span.style);
      const observationId = stableId(
        'v3_observation',
        `${extraction.extraction_id}:${span.span_id}:${factIndex}:${stableStringify(decision[1][factIndex])}`,
      );
      observations.push({
        schema_version: OBSERVATION_V3_SCHEMA_VERSION,
        observation_id: observationId,
        extraction_id: extraction.extraction_id,
        predicate_id: predicateId,
        subject: structuredClone(mention.subject),
        arguments: [...argumentRefs],
        polarity: qualifiers.polarity,
        temporal_mode: qualifiers.temporal_mode,
        epistemic_mode: qualifiers.epistemic_mode,
        evidence_ref: {
          batch_id: batch.batch_id,
          span_id: span.span_id,
          message_id: span.message_id,
          start: span.start,
          end: span.end,
          quote: span.quote,
          quote_hash: span.quote_hash,
        },
        status: reason ? 'quarantined' : 'accepted',
        supersedes_observation_ids: [],
        issue_codes: reason ? [reason] : [],
      });
    }
  }
  return { observations, issue_codes: [] };
}

function subjectKey(observation: ObservationRecordV3): string {
  switch (observation.subject.kind) {
    case 'actor': return `actor:${observation.subject.actor_id}`;
    case 'scene': return `scene:${observation.subject.scene_id}`;
    case 'third_party': return `third:${observation.subject.mention_id}`;
    case 'group': return `group:${observation.subject.actor_ids.join(',')}`;
    case 'ambiguous': return `ambiguous:${observation.subject.candidate_refs.join(',')}`;
  }
}

function transitionEligible(observation: ObservationRecordV3): boolean {
  if (observation.status !== 'accepted' || observation.subject.kind !== 'actor') return false;
  if (['past', 'future', 'attempted', 'interrupted', 'unknown'].includes(observation.temporal_mode)) return false;
  if (
    [
      'direct_claim',
      'planned',
      'conditional',
      'hypothetical',
      'uncertain',
      'hearsay',
      'unknown',
    ].includes(observation.epistemic_mode)
  ) return false;
  return true;
}

export function resolveObservationConflictsV3(
  input: readonly ObservationRecordV3[],
): ConflictResolutionV3 {
  const observations = input.map((observation) => structuredClone(observation));
  const conflicts: ObservationConflictV3[] = [];
  const groups = new Map<string, ObservationRecordV3[]>();
  for (const observation of observations) {
    if (observation.status !== 'accepted') continue;
    if (observation.subject.kind === 'ambiguous') {
      observation.status = 'quarantined';
      observation.issue_codes.push('V3_CONFLICT_AMBIGUOUS_SUBJECT');
      continue;
    }
    if (observation.polarity === 'unknown' || observation.temporal_mode === 'unknown' || observation.epistemic_mode === 'unknown') {
      observation.status = 'quarantined';
      observation.issue_codes.push('V3_CONFLICT_UNKNOWN_QUALIFIER');
      conflicts.push({
        conflict_id: stableId('v3_conflict', `${observation.observation_id}:unknown`),
        observation_ids: [observation.observation_id],
        conflict_key: `${subjectKey(observation)}:${observation.predicate_id}`,
        reason: 'unknown_qualifier',
        status: 'open',
      });
      continue;
    }
    const key = `${subjectKey(observation)}:${observation.predicate_id}`;
    const group = groups.get(key) ?? [];
    group.push(observation);
    groups.set(key, group);
  }

  for (const [key, group] of groups) {
    const corrections = group.filter((entry) => entry.epistemic_mode === 'correction');
    if (corrections.length > 0) {
      const correction = corrections[corrections.length - 1]!;
      const superseded = group.filter((entry) => entry.observation_id !== correction.observation_id);
      correction.supersedes_observation_ids.push(...superseded.map((entry) => entry.observation_id));
      for (const entry of superseded) entry.status = 'superseded';
      continue;
    }
    const polarities = new Set(group.filter(transitionEligible).map((entry) => entry.polarity));
    if (polarities.size <= 1) continue;
    for (const entry of group) {
      entry.status = 'quarantined';
      entry.issue_codes.push('V3_CONFLICT_OPPOSITE_POLARITY');
    }
    conflicts.push({
      conflict_id: stableId('v3_conflict', `${key}:${group.map((entry) => entry.observation_id).join(':')}`),
      observation_ids: group.map((entry) => entry.observation_id),
      conflict_key: key,
      reason: 'opposite_polarity',
      status: 'open',
    });
  }
  return {
    observations,
    conflicts,
    transition_eligible: observations.filter(transitionEligible),
  };
}

export function extractionIdV3(
  batchId: StableId,
  decisions: readonly SpanDecisionV3[],
  versionKey = '',
): StableId {
  return stableId('v3_extraction', `${batchId}:${versionKey}:${stableStringify(decisions)}`);
}
