import { describe, expect, it } from 'vitest';
import type { MemoryEntry, RetrievalQuery, StableId } from '@character-state-engine/contracts';
import { LexicalRetrievalProvider } from './retrieval-v2.js';

function memory(index: number): MemoryEntry {
  const branch = `branch_${index % 5}` as StableId;
  return {
    schema_version: '1.0.0',
    memory_id: `memory_scale_${index}` as StableId,
    character_id: 'character_scale',
    memory_type: 'episodic',
    status: 'accepted',
    participants: ['character_scale', 'user'],
    event: index % 997 === 0 ? `obsidian compass marker ${index}` : `scene ${index % 20} event ${index}`,
    emotional_meaning: null,
    consequence: null,
    knowledge_scope: { character_scale: 'full' },
    importance: 'medium',
    salience: 0.5,
    recall_cues: [],
    source_event_ids: [`event_scale_${index}` as StableId],
    occurred_at: { message_id: `message_scale_${index}` as StableId, world_time: null },
    created_revision: index + 1,
    last_recalled_revision: null,
    recall_count: 0,
    supersedes: [],
    campaign_id: 'campaign_scale',
    branch_id: branch,
  };
}

describe('long-run retrieval fixture', () => {
  it('keeps 5,000-message memory fixtures isolated across five branches and 20 scenes', async () => {
    const memories = Object.fromEntries(
      Array.from({ length: 5_000 }, (_, index) => {
        const value = memory(index);
        return [value.memory_id, value];
      }),
    );
    const query: RetrievalQuery = {
      query: 'obsidian compass',
      scope: {
        campaign_id: 'campaign_scale',
        branch_id: 'branch_0',
        character_id: 'character_scale',
        character_instance_id: 'instance_scale',
        actor_id: 'character_scale',
      },
      current_revision: 5_001,
      limit: 12,
      candidate_limit: 48,
      include_statuses: ['accepted'],
    };
    const provider = new LexicalRetrievalProvider();
    const first = await provider.retrieve(memories, query);
    const second = await provider.retrieve(memories, query);
    expect(first.memories.map((value) => value.memory_id))
      .toEqual(second.memories.map((value) => value.memory_id));
    expect(first.memories.length).toBeGreaterThan(0);
    expect(first.memories.every((value) => value.branch_id === 'branch_0')).toBe(true);
    expect(first.trace.candidates.some((value) =>
      value.memory.branch_id !== 'branch_0' && value.reason_codes.includes('branch_mismatch')
    )).toBe(true);
  });
});
