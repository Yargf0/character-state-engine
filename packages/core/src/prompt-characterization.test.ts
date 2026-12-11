import { describe, expect, it } from 'vitest';
import type { MemoryEntry } from '@character-state-engine/contracts';
import { characterFixture, relationshipFixture, stateFixture } from '../test/fixtures.js';
import { PROMPT_BUDGET_PROFILES, renderPromptState } from './prompt.js';

/**
 * 1.5.2 S8 — solo-prompt characterization. Locks the exact rendered solo prompt
 * so the multi-actor work (and future changes) cannot silently alter the
 * single-actor path. Uses the standalone archive fixtures for a stable input.
 */
describe('solo prompt characterization (1.5.2 S8)', () => {
  it('renders the canonical solo prompt byte-for-byte', () => {
    const core = characterFixture();
    const state = stateFixture();
    const relationship = relationshipFixture();
    const rendered = renderPromptState(
      core,
      state,
      {},
      relationship,
      '',
      PROMPT_BUDGET_PROFILES.balanced24B,
    );
    expect(rendered.text).toMatchSnapshot();
  });

  it('GAP-SOLO-001 hides unknown memory text and marks only an interior gap', () => {
    const core = characterFixture();
    const state = stateFixture();
    const relationship = relationshipFixture();
    const memory = (
      id: string,
      event: string,
      scope: 'full' | 'unknown',
      revision: number,
    ): MemoryEntry => ({
      schema_version: state.schema_version,
      memory_id: id,
      character_id: state.character_id,
      memory_type: 'episodic',
      status: 'active',
      participants: [state.character_id],
      event,
      emotional_meaning: null,
      consequence: null,
      knowledge_scope: { [state.character_id]: scope },
      importance: 'medium',
      salience: 0.5,
      recall_cues: [],
      source_event_ids: [`event_${id}`],
      occurred_at: { message_id: `message_${id}`, world_time: null },
      created_revision: revision,
      last_recalled_revision: null,
      recall_count: 0,
      supersedes: [],
    });
    const rendered = renderPromptState(
      core,
      state,
      {},
      relationship,
      '',
      PROMPT_BUDGET_PROFILES.balanced24B,
      [
        memory('visible_1', 'The character entered the depot', 'full', 1),
        memory('hidden', 'HIDDEN SOLO SECRET', 'unknown', 2),
        memory('visible_2', 'The character returned after dark', 'full', 3),
      ],
    );
    expect(rendered.text.match(/Chronological gap/g)).toHaveLength(1);
    expect(rendered.text).not.toContain('HIDDEN SOLO SECRET');
    expect(rendered.memories.map((entry) => entry.memory_id)).toEqual([
      'visible_1',
      'visible_2',
    ]);
  });
});
