import { describe, expect, it } from 'vitest';
import type { NarrativeDigest } from '@character-state-engine/contracts';
import {
  createNarrativeDigest,
  expandNarrativeDigest,
  expandNarrativeDigestHierarchy,
  messagesEligibleForAutoHide,
  narrativeDigestPromptBlocks,
  planDigestBatches,
  planNarrativeDigestWork,
  selectNarrativeContext,
  staleDigestsAfterDivergence,
  stripDigestReasoning,
  supersedeNarrativeDigests,
} from './narrative-digest.js';

function digest(
  id: string,
  messages: string[],
  overrides: Partial<NarrativeDigest> = {},
): NarrativeDigest {
  return {
    contract_version: '1.0.0',
    digest_id: id,
    instance_id: 'instance_a',
    chat_binding_id: 'binding_a',
    status: 'fresh',
    level: 1,
    actor_scope: 'all',
    covered_message_ids: messages,
    covered_digest_ids: [],
    text: `digest ${id}`,
    derived_from_revision: 2,
    guard_flags: [],
    token_estimate: 10,
    superseded_by: null,
    edited_by_user: false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('narrative digest derived layer', () => {
  it('DIG-001 plans deterministic message batches', () => {
    const messages = Array.from({ length: 25 }, (_, index) => ({
      message_id: `m${index}`,
      chronological_index: index,
      text: index === 4 ? '' : `message ${index}`,
      actor_id: null,
    }));
    expect(planDigestBatches(messages, 12).map((batch) => batch.messages.length))
      .toEqual([12, 12]);
  });

  it('DIG-002 strips scratchpads non-greedily and creates a fresh digest', () => {
    const text = stripDigestReasoning(
      '<think>secret</think>\nVisible one.\n\nThoughts: hidden\n\nVisible two.',
    );
    expect(text).toBe('Visible one.\n\nVisible two.');
    const value = createNarrativeDigest({
      instance_id: 'instance_a',
      chat_binding_id: 'binding_a',
      covered_message_ids: ['m2', 'm1', 'm1'],
      text,
      derived_from_revision: 3,
      now: '2026-01-01T00:00:00.000Z',
    });
    expect(value.covered_message_ids).toEqual(['m1', 'm2']);
    expect(value.status).toBe('fresh');
    expect(value.token_estimate).toBeGreaterThan(0);
    const repeated = createNarrativeDigest({
      instance_id: 'instance_a',
      chat_binding_id: 'binding_a',
      covered_message_ids: ['m1', 'm2'],
      text,
      derived_from_revision: 3,
      now: '2027-01-01T00:00:00.000Z',
    });
    expect(repeated.digest_id).toBe(value.digest_id);
    expect(createNarrativeDigest({
      instance_id: 'instance_a',
      chat_binding_id: 'binding_a',
      actor_scope: ['actor_private'],
      covered_message_ids: ['m1', 'm2'],
      text,
      derived_from_revision: 3,
    }).digest_id).not.toBe(value.digest_id);
  });

  it('DIG-003 supersedes reversibly and expands a hierarchy', () => {
    const first = digest('d1', ['m1']);
    const second = digest('d2', ['m2']);
    const parent = digest('d3', [], {
      level: 2,
      covered_digest_ids: ['d1', 'd2'],
    });
    const superseded = supersedeNarrativeDigests([first, second], parent.digest_id);
    expect(superseded.every((item) => item.status === 'superseded')).toBe(true);
    expect(expandNarrativeDigest(
      parent,
      new Map([first, second, parent].map((item) => [item.digest_id, item])),
    )).toEqual(['m1', 'm2']);
    const expanded = expandNarrativeDigestHierarchy(parent, superseded);
    expect(expanded.parent.status).toBe('superseded');
    expect(expanded.children.every((item) => item.status === 'fresh')).toBe(true);
  });

  it('DIG-004 excludes hard-flagged and actor-private digests from prompt', () => {
    const blocks = narrativeDigestPromptBlocks([
      digest('ok', ['m1']),
      digest('bad', ['m2'], { guard_flags: ['PREMATURE_REVELATION'] }),
      digest('private', ['m3'], { actor_scope: ['other'] }),
    ], 'actor');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.text).toBe('digest ok');
    expect(blocks[1]?.text).toContain('does not know');
  });

  it('GROUP-001 collapses adjacent private summaries into one non-leaking gap', () => {
    const blocks = narrativeDigestPromptBlocks([
      digest('visible_before', ['m1'], { chronological_index: 1 }),
      digest('private_one', ['m2'], {
        actor_scope: ['other'],
        chronological_index: 2,
      }),
      digest('private_two', ['m3'], {
        actor_scope: ['other'],
        chronological_index: 3,
      }),
      digest('visible_after', ['m4'], { chronological_index: 4 }),
    ], 'actor');
    expect(blocks.map((block) => block.id)).toEqual([
      'digest:visible_before',
      'digest:gap:private_one:private_two',
      'digest:visible_after',
    ]);
    expect(blocks[1]!.text).not.toContain('digest private');
  });

  it('INVAL-001/002 stales covered and newer-revision digests only', () => {
    const values = staleDigestsAfterDivergence([
      digest('covered', ['m1']),
      digest('newer', ['m2'], { derived_from_revision: 9 }),
      digest('safe', ['m3'], { derived_from_revision: 1 }),
      digest('old', ['m1'], { status: 'superseded' }),
    ], new Set(['m1']), 5, '2026-02-01T00:00:00.000Z');
    expect(values.map((item) => item.status))
      .toEqual(['stale', 'stale', 'fresh', 'superseded']);
  });

  it('HIDE-001 hides only clean covered messages outside the visible tail', () => {
    const messages = Array.from({ length: 8 }, (_, index) => ({
      message_id: `m${index}`,
      chronological_index: index,
    }));
    expect(messagesEligibleForAutoHide(
      messages,
      [digest('d1', ['m0', 'm1', 'm2', 'm3', 'm4', 'm5'])],
      4,
    )).toEqual(['m0', 'm1', 'm2', 'm3']);
    expect(messagesEligibleForAutoHide(
      messages,
      [digest('bad', ['m0'], { guard_flags: ['LOCATION_CONTRADICTION'] })],
      4,
    )).toEqual([]);
    const child = digest('child', ['m0', 'm1'], { status: 'superseded' });
    const parent = digest('parent', [], {
      level: 2,
      covered_digest_ids: ['child'],
    });
    expect(messagesEligibleForAutoHide(messages, [child, parent], 4))
      .toEqual(['m0', 'm1']);
  });

  it('BUDGET-101/102 spills unused caps forward and restores chronology', () => {
    const selection = selectNarrativeContext([
      { id: 'recent', layer: 'recent', text: 'r', token_estimate: 5, chronological_index: 10 },
      { id: 'digest', layer: 'digest', text: 'd', token_estimate: 8, chronological_index: 1 },
      { id: 'retrieved', layer: 'retrieved', text: 'x', token_estimate: 6, chronological_index: 5 },
    ], {
      pinned: 4,
      recent: 6,
      retrieved: 2,
      digest: 1,
      opportunistic: 0,
    }, 19);
    expect(selection.selected.map((item) => item.id))
      .toEqual(['digest', 'retrieved', 'recent']);
    expect(selection.total_tokens).toBe(19);
    expect(selection.tokens_by_layer.digest).toBe(8);
    const pinnedPressure = selectNarrativeContext([
      ...Array.from({ length: 100 }, (_, index) => ({
        id: `p${index}`,
        layer: 'pinned' as const,
        text: 'p',
        token_estimate: 2,
        chronological_index: index,
      })),
      {
        id: 'recent_required',
        layer: 'recent' as const,
        text: 'recent',
        token_estimate: 10,
        chronological_index: 200,
      },
    ], {
      pinned: 20,
      recent: 10,
      retrieved: 0,
      digest: 0,
      opportunistic: 0,
    }, 40);
    expect(pinnedPressure.tokens_by_layer.pinned).toBe(20);
    expect(pinnedPressure.selected.map((item) => item.id))
      .toContain('recent_required');
  });

  it('PERF-001 plans 1000+ messages without losing any eligible source', () => {
    const messages = Array.from({ length: 1_024 }, (_, index) => ({
      message_id: `m${index}`,
      chronological_index: index,
      text: `turn ${index}`,
      actor_id: index % 2 ? 'a' : 'b',
    }));
    const batches = planDigestBatches(messages);
    expect(batches.flatMap((batch) => batch.messages)).toHaveLength(1_024);
    expect(batches).toHaveLength(86);
    const work = planNarrativeDigestWork(messages, []);
    const selection = selectNarrativeContext([
      ...messages.slice(-4).map((message) => ({
        id: message.message_id,
        layer: 'recent' as const,
        text: message.text,
        token_estimate: 10,
        chronological_index: message.chronological_index,
      })),
      {
        id: 'digest_1000',
        layer: 'digest' as const,
        text: 'Earlier arc',
        token_estimate: 40,
        chronological_index: 0,
      },
    ], {
      pinned: 20,
      recent: 40,
      retrieved: 20,
      digest: 60,
      opportunistic: 0,
    }, 120);
    expect({
      calls: work,
      order: selection.selected.map((item) => item.id),
      tokens: selection.total_tokens,
    }).toMatchInlineSnapshot(`
      {
        "calls": {
          "first_uncovered_index": 0,
          "last_uncovered_index": 1023,
          "level_1_calls": 86,
          "level_2_calls": 18,
          "level_3_calls": 4,
          "total_calls": 108,
          "uncovered_messages": 1024,
        },
        "order": [
          "digest_1000",
          "m1020",
          "m1021",
          "m1022",
          "m1023",
        ],
        "tokens": 80,
      }
    `);
  });
});
