import { describe, expect, it } from 'vitest';
import {
  RELATIONSHIP_EVIDENCE_LEDGER_VERSION,
  RELATIONSHIP_EVENT_CATALOG_VERSION,
  type EngineAggregate,
  type RelationshipEvidenceEvent,
} from '@character-state-engine/contracts';
import {
  createUnknownRelationship,
  relationshipValueFromNumber,
} from './relationship-model-v2.js';
import {
  buildRelationshipExplainability,
  exportRelationshipJournal,
} from './relationship-explainability.js';

function baselineRelationship() {
  const relationship = createUnknownRelationship();
  relationship.dimensions.trust = relationshipValueFromNumber(35);
  relationship.dimensions.respect = relationshipValueFromNumber(40);
  relationship.dimensions.attachment = relationshipValueFromNumber(10);
  relationship.dimensions.resentment = relationshipValueFromNumber(0);
  return relationship;
}

function evidence(
  id: string,
  direction: 'increase' | 'decrease',
  index: number,
): RelationshipEvidenceEvent {
  return {
    ledger_version: RELATIONSHIP_EVIDENCE_LEDGER_VERSION,
    catalog_version: RELATIONSHIP_EVENT_CATALOG_VERSION,
    event_id: id,
    job_id: 'job_history',
    chunk_id: 'chunk_history',
    actor_id: 'character_1',
    target_id: 'user',
    event_type: direction === 'increase' ? 'trust_building' : 'deception',
    summary: `Private summary ${id}`,
    psychological_meaning: `Private meaning ${id}`,
    significance: 'moderate',
    confidence: 0.9,
    impacts: [{ metric: 'trust', direction, strength: 'moderate' }],
    novelty_key: id,
    source_refs: [{
      message_id: `message_${index}`,
      swipe_id: null,
      content_hash: `${index}`.padStart(64, '0'),
      chronological_index: index,
      timestamp: null,
      chat_binding_id: 'binding_1',
      role: 'character',
      quote: `Private source quote ${index}`,
    }],
    status: 'accepted',
    manual_reason: null,
    links: [],
    created_at: `2026-07-21T00:00:0${index}.000Z`,
    updated_at: `2026-07-21T00:00:0${index}.000Z`,
    accepted_revision: 2,
  };
}

describe('relationship explainability', () => {
  it('derives evidence, revisions and stale sources without becoming canonical state', () => {
    const relationship = baselineRelationship();
    const aggregate = {
      instance_id: 'instance_history',
      head: { revision: 3 },
      checkpoints: [
        { checkpoint_id: 'before', revision: 1 },
        { checkpoint_id: 'after', revision: 2 },
      ],
      audit: [{
        audit_id: 'audit_manual',
        trace_id: 'trace_manual',
        record_type: 'relationship_editor',
        timestamp: '2026-07-21T00:00:03.000Z',
        source_message_ids: [],
        proposal_id: null,
        event_summary: 'Manual Relationship Model v2 edit',
        confidence: 1,
        validation_issues: [],
        decision: 'applied',
        resulting_revision: 2,
        details: {
          reason: 'Corrected declared status.',
          checkpoint_before_id: 'before',
          checkpoint_after_id: 'after',
        },
      }],
    } as unknown as EngineAggregate;
    const result = buildRelationshipExplainability({
      aggregate,
      relationship,
      events: [evidence('event_for', 'increase', 0), evidence('event_against', 'decrease', 1)],
      staleSourceMessageIds: ['message_1'],
    });

    const trust = result.dimensions.find((item) => item.dimension === 'trust');
    expect(trust?.evidence_for).toEqual(['event_for']);
    expect(trust?.evidence_against).toEqual(['event_against']);
    expect(trust?.provenance).toBe('manual');
    expect(result.timeline.find((item) => item.entry_id === 'event_against')?.stale_source).toBe(true);
    expect(result.revisions[0]).toMatchObject({
      revision_before: 1,
      revision_after: 2,
      reason: 'Corrected declared status.',
    });
  });

  it('marks numeric defaults as a baseline and unknown values as insufficient', () => {
    const relationship = baselineRelationship();
    const result = buildRelationshipExplainability({
      aggregate: {
        instance_id: 'instance_baseline',
        head: { revision: 0 },
        checkpoints: [],
        audit: [],
      } as unknown as EngineAggregate,
      relationship,
      events: [],
    });

    expect(result.dimensions.find((item) => item.dimension === 'trust')?.provenance)
      .toBe('baseline');
    expect(result.dimensions.find((item) => item.dimension === 'romantic_attraction')?.provenance)
      .toBe('insufficient');
  });

  it('redacts narrative text by default and includes it only in explicit private export', () => {
    const relationship = baselineRelationship();
    const aggregate = {
      instance_id: 'instance_export',
      head: { revision: 1 },
      checkpoints: [],
      audit: [],
    } as unknown as EngineAggregate;
    const explainability = buildRelationshipExplainability({
      aggregate,
      relationship,
      events: [evidence('event_private', 'increase', 0)],
    });
    const redacted = exportRelationshipJournal({ explainability });
    expect(redacted.privacy).toBe('redacted');
    expect(JSON.stringify(redacted)).not.toContain('Private summary');
    expect(JSON.stringify(redacted)).not.toContain('Private source quote');
    expect(redacted.private_source_text).toBeUndefined();

    const privateExport = exportRelationshipJournal({
      explainability,
      privacy: 'private',
      privateSourceText: { message_0: 'Actual private chat text.' },
    });
    expect(privateExport.explainability.timeline[0]?.summary).toContain('Private summary');
    expect(privateExport.explainability.timeline[0]?.source_refs[0]?.quote)
      .toContain('Private source quote');
    expect(privateExport.private_source_text?.message_0).toBe('Actual private chat text.');
  });
});
