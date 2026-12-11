import { describe, expect, it } from 'vitest';
import type { MemoryEntry } from '@character-state-engine/contracts';
import { findMemoryDuplicateClusters, previewMemoryMerge } from './memory-maintenance.js';

function memory(id: string, event: string, overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    schema_version: '1.0.0',
    memory_id: id,
    character_id: 'alice',
    memory_type: 'episodic',
    status: 'accepted',
    participants: ['alice', 'user'],
    event,
    emotional_meaning: null,
    consequence: null,
    knowledge_scope: { alice: 'full' },
    importance: 'medium',
    salience: 0.5,
    recall_cues: ['vault'],
    source_event_ids: [`event_${id}`],
    occurred_at: { message_id: `message_${id}`, world_time: null },
    created_revision: 1,
    last_recalled_revision: null,
    recall_count: 0,
    supersedes: [],
    retention: 'normal',
    alias_terms: [],
    superseded_by: null,
    campaign_id: 'campaign_memory_001',
    branch_id: 'branch_memory_001',
    ...overrides,
  };
}

describe('Bulk memory maintenance', () => {
  it('clusters duplicates deterministically without crossing branch scope', () => {
    const values = {
      memory_a: memory('memory_a', 'Alice opened the scarlet vault.'),
      memory_b: memory('memory_b', 'Alice opened the scarlet vault.'),
      memory_other: memory('memory_other', 'Alice opened the scarlet vault.', {
        branch_id: 'branch_memory_other_001',
      }),
    };
    const first = findMemoryDuplicateClusters(values);
    const second = findMemoryDuplicateClusters(values);
    expect(second).toEqual(first);
    expect(first).toHaveLength(1);
    expect(first[0]?.memory_ids).toEqual(['memory_a', 'memory_b']);
    expect(first[0]?.reason_codes).toContain('normalized_text');
  });

  it('builds a conservative merge preview and keeps the strongest retention', () => {
    const preview = previewMemoryMerge([
      memory('memory_a', 'Alice opened the vault.', {
        retention: 'protected',
        knowledge_scope: { alice: 'full', boris: 'rumor' },
      }),
      memory('memory_b', 'The vault door was opened by Alice.', {
        importance: 'critical',
        knowledge_scope: { alice: 'partial', boris: 'unknown' },
      }),
    ], 8);
    expect(preview.merged.created_revision).toBe(8);
    expect(preview.merged.retention).toBe('protected');
    expect(preview.merged.importance).toBe('critical');
    expect(preview.merged.knowledge_scope).toEqual({ alice: 'partial', boris: 'unknown' });
    expect(preview.merged.supersedes).toEqual(['memory_a', 'memory_b']);
    expect(preview.warnings).toContain('MEMORY_MERGE_NO_SHARED_PROVENANCE');
  });

  it('A3-09 treats lexical overlap as a candidate signal, not provenance identity', () => {
    const conflicting = {
      memory_a: memory(
        'memory_a',
        'Alice opened the scarlet vault with the iron key.',
      ),
      memory_b: memory(
        'memory_b',
        'Alice never opened the scarlet vault with the iron key.',
      ),
    };
    const conflictClusters = findMemoryDuplicateClusters(conflicting);
    const conflictPreview = previewMemoryMerge(Object.values(conflicting), 8);

    expect(conflictClusters[0]?.reason_codes).toContain('high_overlap');
    expect(conflictPreview.warnings).toContain('MEMORY_MERGE_NO_SHARED_PROVENANCE');
    expect(conflictPreview.merged.source_event_ids).toEqual([
      'event_memory_a',
      'event_memory_b',
    ]);

    const sharedSource = 'event_vault_opened';
    const paraphrased = {
      memory_c: memory('memory_c', 'Alice opened the scarlet vault.', {
        source_event_ids: [sharedSource],
      }),
      memory_d: memory('memory_d', 'The sealed chamber yielded to her key.', {
        source_event_ids: [sharedSource],
      }),
    };
    const paraphraseClusters = findMemoryDuplicateClusters(paraphrased);
    const paraphrasePreview = previewMemoryMerge(Object.values(paraphrased), 8);

    expect(paraphraseClusters[0]?.reason_codes).toContain('shared_source');
    expect(paraphrasePreview.warnings).not.toContain(
      'MEMORY_MERGE_NO_SHARED_PROVENANCE',
    );
    expect(paraphrasePreview.merged.source_event_ids).toEqual([sharedSource]);
  });

  it('refuses to merge memories from different branches', () => {
    expect(() => previewMemoryMerge([
      memory('memory_a', 'One branch.'),
      memory('memory_b', 'Another branch.', { branch_id: 'branch_other_001' }),
    ], 2)).toThrow('MEMORY_MERGE_SCOPE_MISMATCH');
  });
});
