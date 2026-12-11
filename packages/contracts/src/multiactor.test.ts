import { describe, expect, it } from 'vitest';
import type { RelationshipState, StableId } from './index.js';
import {
  ACTOR_USER,
  canonicalPairKeys,
  getPairRelationship,
  pairKey,
  parsePairKey,
  projectSoloRelationshipToGroup,
  operationDomainKind,
  resolveOperationActor,
  resolveRelationshipTarget,
  type GroupRelationships,
} from './multiactor.js';

const a = 'char_a' as StableId;
const b = 'char_b' as StableId;
const relationship = { marker: 'canonical' } as unknown as RelationshipState;

describe('multi-actor pairwise relationship foundation', () => {
  it('builds and parses a directed pair key', () => {
    const key = pairKey(a, b);
    expect(key).toBe('char_a|char_b');
    expect(parsePairKey(key)).toEqual({ from: a, to: b });
  });

  it('treats A→B and B→A as distinct edges', () => {
    expect(pairKey(a, b)).not.toBe(pairKey(b, a));
  });

  it('orders pair keys deterministically', () => {
    const map = {
      [pairKey(b, a)]: relationship,
      [pairKey(a, b)]: relationship,
      [pairKey(a, ACTOR_USER)]: relationship,
    } as GroupRelationships;
    expect(canonicalPairKeys(map)).toEqual([
      'char_a|char_b',
      'char_a|user',
      'char_b|char_a',
    ]);
  });

  it('projects a solo relationship into the character→user edge', () => {
    const group = projectSoloRelationshipToGroup(a, relationship);
    expect(Object.keys(group)).toEqual(['char_a|user']);
    expect(getPairRelationship(group, a, ACTOR_USER)).toBe(relationship);
    expect(getPairRelationship(group, ACTOR_USER, a)).toBeUndefined();
  });

  it('rejects a malformed pair key', () => {
    expect(() => parsePairKey('nosep' as never)).toThrow(
      'RELATIONSHIP_PAIR_KEY_INVALID',
    );
  });

  it('resolves operation addressing with defaults', () => {
    expect(resolveOperationActor(undefined, a)).toBe(a);
    expect(resolveOperationActor({}, a)).toBe(a);
    expect(resolveOperationActor({ actor_id: b }, a)).toBe(b);
    expect(resolveRelationshipTarget(undefined)).toBe(ACTOR_USER);
    expect(resolveRelationshipTarget({ target_actor_id: b })).toBe(b);
  });

  it('classifies operations into routing domains', () => {
    expect(operationDomainKind('add_relationship_delta')).toBe('relationship');
    expect(operationDomainKind('set_relationship_flag')).toBe('relationship');
    expect(operationDomainKind('set_relationship_status')).toBe('relationship');
    expect(operationDomainKind('set_emotion')).toBe('actor');
    expect(operationDomainKind('create_memory')).toBe('actor');
    expect(operationDomainKind('add_item')).toBe('actor');
    expect(operationDomainKind('set_location')).toBe('shared');
    expect(operationDomainKind('set_world_flag')).toBe('shared');
    expect(operationDomainKind('advance_quest')).toBe('shared');
  });
});
