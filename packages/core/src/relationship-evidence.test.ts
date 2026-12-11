import { describe, expect, it } from 'vitest';
import type {
  RelationshipEvidenceEvent,
  RelationshipSourceRef,
  RelationshipState,
} from '@character-state-engine/contracts';
import {
  applyAcceptedRelationshipEvidence,
  consolidateRelationshipEvidence,
  normalizeRelationshipEvidenceCandidate,
} from './relationship-evidence.js';
import {
  createUnknownRelationship,
  relationshipValueFromNumber,
} from './relationship-model-v2.js';

const source = (id: string, index: number): RelationshipSourceRef => ({
  message_id: id,
  swipe_id: null,
  content_hash: `${id}hash`,
  chronological_index: index,
  timestamp: null,
  chat_binding_id: 'binding_1',
  role: index % 2 ? 'character' : 'user',
});

function candidate(
  eventType: string,
  refs: RelationshipSourceRef[],
  index = 0,
): RelationshipEvidenceEvent {
  const event = normalizeRelationshipEvidenceCandidate({
    raw: {
      event_type: eventType,
      actor: 'character',
      target: 'user',
      summary: `${eventType} happened`,
      psychological_meaning: 'Durable relationship evidence.',
      significance: 'moderate',
      confidence: 0.9,
      impacts: [
        {
          metric: eventType === 'betrayal' ? 'resentment' : 'trust',
          direction: 'increase',
          strength: 'moderate',
        },
      ],
      source_message_ids: refs.map((ref) => ref.message_id),
    },
    jobId: 'job_1',
    chunkId: `chunk_${index}`,
    index,
    characterId: 'character_1',
    sourceRefs: refs,
    now: '2026-07-21T00:00:00.000Z',
  });
  if (!event) throw new Error('fixture rejected');
  return event;
}

describe('Relationship Evidence Ledger', () => {
  it('rejects unsupported types and candidates without exact source refs', () => {
    const ref = source('message_1', 0);
    expect(
      normalizeRelationshipEvidenceCandidate({
        raw: {
          event_type: 'invented_event',
          summary: 'Unsupported',
          psychological_meaning: 'Unsupported',
          significance: 'major',
          confidence: 0.9,
          impacts: [{ metric: 'trust', direction: 'increase', strength: 'major' }],
          source_message_ids: [ref.message_id],
        },
        jobId: 'job_1',
        chunkId: 'chunk_1',
        index: 0,
        characterId: 'character_1',
        sourceRefs: [ref],
      }),
    ).toBeNull();
    expect(
      normalizeRelationshipEvidenceCandidate({
        raw: {
          event_type: 'trust_building',
          summary: 'No exact source',
          psychological_meaning: 'Cannot be attributed.',
          significance: 'major',
          confidence: 0.9,
          impacts: [{ metric: 'trust', direction: 'increase', strength: 'major' }],
          source_message_ids: ['missing'],
        },
        jobId: 'job_1',
        chunkId: 'chunk_1',
        index: 0,
        characterId: 'character_1',
        sourceRefs: [ref],
      }),
    ).toBeNull();
  });

  it('consolidates exact duplicates and links apology to prior harm', () => {
    const harm = candidate('betrayal', [source('message_1', 0)], 0);
    const duplicate = candidate('betrayal', [source('message_1', 0)], 1);
    const apology = candidate('apology', [source('message_2', 1)], 2);
    const consolidated = consolidateRelationshipEvidence([
      apology,
      duplicate,
      harm,
    ]);
    expect(consolidated.map((event) => event.event_type)).toEqual([
      'betrayal',
      'betrayal',
      'apology',
    ]);
    expect(consolidated[1]).toMatchObject({
      status: 'invalidated',
      links: [{ kind: 'duplicate_of', event_id: harm.event_id }],
    });
    expect(consolidated[2]!.links).toContainEqual({
      kind: 'apologizes_for',
      event_id: harm.event_id,
    });
  });

  it('applies only accepted categorical impacts and records evidence IDs', () => {
    const accepted = candidate('trust_building', [source('message_1', 0)], 0);
    accepted.status = 'accepted';
    const rejected = candidate('betrayal', [source('message_2', 1)], 1);
    rejected.status = 'rejected';
    const relationship: RelationshipState = createUnknownRelationship();
    relationship.dimensions.trust = relationshipValueFromNumber(35);
    const result = applyAcceptedRelationshipEvidence(relationship, [
      accepted,
      rejected,
    ]);
    expect(result.dimensions.trust.min).toBe(34);
    expect(result.dimensions.trust.max).toBe(44);
    expect(result.dimensions.trust.evidence_event_ids).toEqual([accepted.event_id]);
    expect(result.dimensions.resentment.state).toBe('unknown');
  });
});
