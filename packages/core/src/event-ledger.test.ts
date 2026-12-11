import { describe, expect, it } from 'vitest';
import type { MessageSourceRef, ObservedEvent } from '@character-state-engine/contracts';
import {
  canCharacterKnowEvent,
  createKnowledgeTransfer,
  directKnowledgeForWitnesses,
  resolveObservedEvent,
} from './event-ledger.js';

const source: MessageSourceRef = {
  message_id: 'message_event_001',
  chat_binding_id: 'chat_binding_event_001',
  swipe_id: null,
  content_hash: 'a'.repeat(64),
  chronological_index: 4,
  timestamp: null,
  role: 'character',
};

const candidate = {
  event_type: 'secret_revealed',
  summary: 'Alice revealed the location of the hidden key.',
  scope: {
    campaign_id: 'campaign_event_001',
    branch_id: 'branch_event_001',
    scene_id: 'scene_event_001',
    character_instance_ids: ['instance_alice'],
  },
  actor_id: 'alice',
  target_ids: ['user'],
  participant_ids: ['alice', 'user'],
  witness_ids: ['alice', 'user'],
  absent_character_ids: ['boris'],
  secrecy: 'restricted' as const,
  source_refs: [source],
  confidence: 0.95,
};

describe('Observed event ledger', () => {
  it('deduplicates the same source span across evaluators', async () => {
    const first = await resolveObservedEvent([], candidate);
    const second = await resolveObservedEvent([first.event], {
      ...candidate,
      summary: 'A differently worded summary of the same evidence.',
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.event.event_id).toBe(first.event.event_id);
    expect(second.event.identity_key).toBe(first.event.identity_key);
  });

  it('rejects reuse of an event id for different evidence', async () => {
    const first = await resolveObservedEvent([], {
      ...candidate,
      event_id: 'observed_event_fixed_001',
    });

    await expect(resolveObservedEvent([first.event], {
      ...candidate,
      event_id: 'observed_event_fixed_001',
      event_type: 'different_event',
    })).rejects.toThrow('OBSERVED_EVENT_IDENTITY_COLLISION');
  });

  it('does not grant knowledge to an absent character without transfer', async () => {
    const { event } = await resolveObservedEvent([], candidate);
    const direct = await directKnowledgeForWitnesses(event, 3);
    expect(direct.map((value) => value.knower_id)).toEqual(['alice', 'user']);
    expect(canCharacterKnowEvent(event, direct, 'boris', 3)).toBe(false);

    const told = await createKnowledgeTransfer({
      event_id: event.event_id,
      scope: event.scope,
      knower_id: 'boris',
      source_character_id: 'alice',
      acquisition: 'told',
      proposition: event.summary,
      confidence: 0.8,
      source_refs: event.source_refs,
      created_revision: 4,
      invalidated_at_revision: null,
    });
    expect(canCharacterKnowEvent(event, [...direct, told], 'boris', 3)).toBe(false);
    expect(canCharacterKnowEvent(event, [...direct, told], 'boris', 4)).toBe(true);
  });

  it('never treats an absent id that is also listed as witness as direct knowledge', async () => {
    const { event } = await resolveObservedEvent([], {
      ...candidate,
      witness_ids: ['alice', 'boris'],
    });
    expect((event as ObservedEvent).witness_ids).toEqual(['alice']);
  });

  it('does not turn rumor, inference, or false belief into canonical event knowledge', async () => {
    const { event } = await resolveObservedEvent([], candidate);
    const baseTransfer = {
      event_id: event.event_id,
      scope: event.scope,
      knower_id: 'boris',
      source_character_id: 'alice',
      proposition: 'A distorted version of the event.',
      confidence: 0.5,
      source_refs: event.source_refs,
      created_revision: 1,
      invalidated_at_revision: null,
    } as const;
    for (const acquisition of ['rumor', 'inference', 'false_belief'] as const) {
      const transfer = await createKnowledgeTransfer({ ...baseTransfer, acquisition });
      expect(canCharacterKnowEvent(event, [transfer], 'boris', 1)).toBe(false);
    }
    const told = await createKnowledgeTransfer({ ...baseTransfer, acquisition: 'told' });
    expect(canCharacterKnowEvent(event, [told], 'boris', 1)).toBe(true);
  });
});
