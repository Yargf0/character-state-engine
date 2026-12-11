import { beforeAll, expect, it } from 'vitest';
import { playDemo } from './demo.js';

let demo: Awaited<ReturnType<typeof playDemo>>;
beforeAll(async () => {
  demo = await playDemo();
});

it('commits inventory, memory, and trust in the same revision and retrieves the memory', () => {
  const { initial, committed, recalled } = demo;
  const { head } = committed.aggregate;
  expect(head.revision).toBe(initial.head.revision + 1);
  expect(head.state.inventory).toEqual([
    { item_id: 'brass_key', name: 'brass key', quantity: 1, condition: null },
  ]);
  expect(head.state.relationship.dimensions.trust).toMatchObject({ min: 5, max: 5 });
  expect(recalled).toEqual(['guard gave me the brass key']);
});

it('keeps the guard’s secret out of the visitor’s knowledge and flags a premature reveal', () => {
  expect(demo.beliefs).toMatchObject([
    { knower_id: 'visitor', epistemic_status: 'false_belief' },
    { knower_id: 'visitor', epistemic_status: 'rumor' },
  ]);
  expect(demo.secrets).toMatchObject([
    { knows_actor_ids: ['guard'], does_not_know_actor_ids: ['visitor'] },
  ]);
  expect(demo.secretFlags).toMatchObject([{ code: 'PREMATURE_REVELATION' }]);
  expect(demo.keyFlagsBefore).toEqual([]);
});

it('restores the prior state atomically and flags use of the missing key', () => {
  const { initial, committed, rollback, restored, recalledAfter, keyFlagsAfter } = demo;
  const { head } = restored;
  expect(head.revision).toBe(committed.aggregate.head.revision + 1);
  expect(head).toEqual(rollback.aggregate.head);
  expect(head.state).toEqual({ ...initial.head.state, revision: head.revision });
  expect(head.state.relationship.dimensions.trust).toMatchObject({ min: 4, max: 4 });
  expect(head.memories).toEqual(initial.head.memories);
  expect(recalledAfter).toEqual([]);
  expect(restored.records.map(({ status }) => status)).toEqual(['superseded', 'rolled_back']);
  expect(rollback.record).toMatchObject({
    revision_before: committed.aggregate.head.revision,
    revision_after: head.revision,
    supersedes_record_ids: [committed.record?.record_id],
  });
  expect(keyFlagsAfter).toMatchObject([
    { code: 'MISSING_ITEM_USED', canonical_refs: ['/inventory'] },
  ]);
});
