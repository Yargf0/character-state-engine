import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  PROPOSAL_SCHEMA_VERSION,
  type EventProposal,
} from '@character-state-engine/contracts';
import { characterFixture, relationshipFixture, stateFixture } from '../test/fixtures.js';
import { defaultDomainRules } from './domain.js';
import { CharacterEngine } from './engine.js';
import { InMemoryStorage } from './storage.js';

describe('narrative digest architecture boundary', () => {
  it('CORE-001 replays a committed head byte-identically with no digest repository', async () => {
    const storage = new InMemoryStorage();
    const relationship = relationshipFixture();
    const core = characterFixture();
    const state = stateFixture();
    const engine = new CharacterEngine(
      storage,
      relationship,
      defaultDomainRules,
    );
    const aggregate = await engine.initialize('instance_digest_replay', core, state);
    const sourceIds = ['msg_user_digest_replay', 'msg_assistant_digest_replay'];
    const proposal: EventProposal = {
      schema_version: PROPOSAL_SCHEMA_VERSION,
      proposal_id: 'proposal_digest_replay',
      character_id: state.character_id,
      base_revision: aggregate.head.revision,
      source_message_ids: sourceIds,
      events: [{
        event_id: 'event_digest_replay',
        event_type: 'behavior_change',
        summary: 'The character decides to find the hidden exit.',
        witnesses: [state.character_id, 'user'],
        confidence: 0.95,
      }],
      operations: [{
        operation_id: 'operation_digest_replay',
        op: 'set_goal',
        source_event_id: 'event_digest_replay',
        reason: 'The immediate goal is explicit.',
        evidence_message_ids: sourceIds,
        confidence: 0.95,
        payload: { horizon: 'immediate', goal: 'Find the hidden exit.' },
      }],
    };
    const committed = await engine.processProposal(
      aggregate.instance_id,
      proposal,
      {
        expectedCharacterId: state.character_id,
        expectedBaseRevision: aggregate.head.revision,
        expectedSourceMessageIds: sourceIds,
        expectedAssistantMessageId: sourceIds[1]!,
      },
    );
    expect(
      committed.status,
      committed.report.issues.map((issue) => `${issue.code}: ${issue.message}`).join('\n'),
    ).toBe('committed');
    const replayed = await engine.inspectAtMessage(
      committed.aggregate,
      sourceIds[1]!,
    );
    expect(replayed?.state).toEqual(committed.aggregate.head.state);
    expect(replayed?.memories).toEqual(committed.aggregate.head.memories);
  });

  it('CORE-002 canonical reducers, replay and validators do not import digests', async () => {
    const root = fileURLToPath(new URL('.', import.meta.url));
    const files = [
      'engine.ts',
      'reducer.ts',
      'group-reducer.ts',
      'validator.ts',
      'campaign/engine.ts',
      'campaign/reducer.ts',
      'campaign/validator.ts',
    ];
    for (const file of files) {
      const source = await readFile(`${root}/${file}`, 'utf8');
      expect(source).not.toMatch(/narrative-digest|NarrativeDigest/);
    }
  });
});
