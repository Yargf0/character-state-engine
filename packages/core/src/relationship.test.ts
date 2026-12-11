import { describe, expect, it } from 'vitest';
import { createUnknownRelationship, relationshipValueFromLevel } from './relationship-model-v2.js';

describe('relationship status independence', () => {
  it('does not derive status from numeric or categorical qualities', () => {
    const relationship = createUnknownRelationship();
    relationship.dimensions.trust = relationshipValueFromLevel('very_high', 1);
    relationship.dimensions.attachment = relationshipValueFromLevel('very_high', 1);
    relationship.dimensions.resentment = relationshipValueFromLevel('absent', 1);
    expect(relationship.declared_status).toBe('strangers');
  });
});
