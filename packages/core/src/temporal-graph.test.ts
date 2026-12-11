import { describe, expect, it } from 'vitest';
import type { CommitRecord, EngineAggregate, MemoryEntry, TemporalGraphReadModel } from '@character-state-engine/contracts';
import { buildTemporalGraph, evaluateTemporalGraphGate, graphAwareRetrievalSignal, retrieveMemories, traverseTemporalGraph } from './index.js';

function aggregate(actor = 'hero'): EngineAggregate {
  const record = (id: string, revision: number, event: string, item: string): CommitRecord => ({
    record_id: id, instance_id: 'instance', transaction_id: `tx_${id}`, proposal_id: `p_${id}`,
    status: 'committed', revision_before: revision - 1, revision_after: revision,
    state_hash_before: `before_${revision}`, state_hash_after: `after_${revision}`,
    checkpoint_before_id: `cp_${revision - 1}`, checkpoint_after_id: `cp_${revision}`,
    source_message_ids: [`m_${revision}`], event_ids: [event], event_id: event,
    event_type: 'acquired', operations: [{ operation_id: `op_${id}`, op: 'add_item', source_event_id: event, reason: 'fixture', evidence_message_ids: [`m_${revision}`], confidence: 1, payload: { item_id: item, name: item, quantity: 1, condition: null } }],
    supersedes_record_ids: [], recorded_at: `2026-01-0${revision}T00:00:00.000Z`,
  });
  const records = [record('r1', 1, 'found_key', 'silver_key'), record('r2', 2, 'opened_vault', 'vault_map')];
  return {
    instance_id: 'instance', character_core: {
      schema_version: '1.1.0', character_id: actor, identity: { name: 'Hero' }, central_drive: '', psychological_engine: {}, values: [], fears: [], contradictions: [], behavioral_expression: {}, voice: {}, agency: {}, boundaries: [],
    },
    head: { checkpoint_id: 'cp_2', instance_id: 'instance', revision: 2, state: {} as never, memories: {}, state_hash: 'head_hash', created_at: '2026-01-02T00:00:00.000Z' },
    checkpoints: [], records, pending: [], processed_message_ids: [], divergent_since_message_id: null,
  };
}

describe('temporal graph experiment', () => {
  it('rebuilds deterministically from accepted records and traverses multi-hop', async () => {
    const first = await buildTemporalGraph({ aggregate: aggregate() });
    const second = await buildTemporalGraph({ aggregate: aggregate() });
    expect(first.graph_hash).toBe(second.graph_hash);
    const result = traverseTemporalGraph(first, { seed_node_ids: ['hero'], max_hops: 2, at_revision: 2, scope: { actor_ids: ['hero'], campaign_id: null, branch_id: null } });
    expect(result.node_ids).toContain('found_key');
    expect(result.node_ids).toContain('silver_key');
  });

  it('applies actor scope before traversal and leaves baseline untouched when disabled', async () => {
    const graph = await buildTemporalGraph({ aggregate: aggregate('secret_actor') });
    expect(traverseTemporalGraph(graph, { seed_node_ids: ['secret_actor'], max_hops: 3, at_revision: null, scope: { actor_ids: ['hero'], campaign_id: null, branch_id: null } }).node_ids).toEqual([]);
    expect(graphAwareRetrievalSignal(['baseline'], graph, { seed_node_ids: ['secret_actor'], max_hops: 3, at_revision: null, scope: { actor_ids: ['hero'], campaign_id: null, branch_id: null } }, false)).toEqual(['baseline']);
  });

  it('matches baseline knowledge scope without leaking across actors or branches', async () => {
    const value = aggregate();
    const memory: MemoryEntry = {
      schema_version: '1.1.0',
      memory_id: 'memory_vault',
      character_id: 'hero',
      memory_type: 'episodic',
      status: 'accepted',
      participants: ['hero'],
      event: 'The silver key opened the vault.',
      emotional_meaning: null,
      consequence: null,
      knowledge_scope: { actor_knows: 'full', actor_unknown: 'unknown' },
      importance: 'high',
      salience: 1,
      recall_cues: ['silver key', 'vault'],
      source_event_ids: ['found_key'],
      occurred_at: { message_id: 'm_1', world_time: null },
      created_revision: 1,
      last_recalled_revision: null,
      recall_count: 0,
      supersedes: [],
      campaign_id: 'campaign_1',
      branch_id: 'branch_1',
    };
    value.head.memories[memory.memory_id] = memory;
    const graph = await buildTemporalGraph({
      aggregate: value,
      campaignId: 'campaign_1',
      branchId: 'branch_1',
    });
    const query = (actorId: string, branchId = 'branch_1') => ({
      seed_node_ids: [memory.memory_id],
      max_hops: 1,
      at_revision: null,
      scope: { actor_ids: [actorId], campaign_id: 'campaign_1', branch_id: branchId },
    });

    expect(retrieveMemories(value.head.memories, {
      actorId: 'actor_knows', query: 'silver vault', currentRevision: 2,
    }).map((entry) => entry.memory.memory_id)).toEqual([memory.memory_id]);
    expect(traverseTemporalGraph(graph, query('actor_knows')).node_ids).toContain(memory.memory_id);

    expect(retrieveMemories(value.head.memories, {
      actorId: 'actor_unknown', query: 'silver vault', currentRevision: 2,
    })).toHaveLength(0);
    expect(traverseTemporalGraph(graph, query('actor_unknown')).node_ids).toEqual([]);
    expect(traverseTemporalGraph(graph, query('actor_knows', 'branch_2')).node_ids).toEqual([]);
  });

  it('requires measured recall gain without extra false positives', () => {
    const gate = evaluateTemporalGraphGate([
      { baseline_node_ids: ['a'], graph_node_ids: ['a', 'b'], expected_node_ids: ['a', 'b'] },
      { baseline_node_ids: ['c'], graph_node_ids: ['c', 'd'], expected_node_ids: ['c', 'd'] },
      { baseline_node_ids: [], graph_node_ids: ['e'], expected_node_ids: ['e'] },
    ]);
    expect(gate.passed).toBe(true);
    expect(gate.gain).toBeGreaterThanOrEqual(0.2);
  });
});
