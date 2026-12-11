import { describe, expect, it } from 'vitest';
import { OPERATION_NAMES } from '@character-state-engine/contracts';
import { defaultDomainRules } from './domain.js';
import { PROMPT_BUDGET_PROFILES } from './prompt.js';

describe.each(defaultDomainRules.events)(
  'domain event definition: $id',
  (definition) => {
    it('has a bounded, internally consistent significance rule', () => {
      expect(definition.id).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
      expect(definition.maxRelationshipDelta).toBeGreaterThanOrEqual(0);
      expect(definition.maxRelationshipDelta).toBeLessThanOrEqual(10);
      expect(new Set(definition.allowedOperations).size).toBe(
        definition.allowedOperations.length,
      );
      if (definition.significance === 'none') {
        expect(definition.allowedOperations).toHaveLength(0);
        expect(definition.maxRelationshipDelta).toBe(0);
      }
    });
  },
);

describe.each(OPERATION_NAMES)('operation ontology: %s', (operationName) => {
  it('is authorized by at least one durable event type', () => {
    expect(
      defaultDomainRules.events.some(
        (definition) =>
          definition.significance !== 'none' &&
          definition.allowedOperations.includes(operationName),
      ),
    ).toBe(true);
  });
});

describe.each(Object.entries(PROMPT_BUDGET_PROFILES))(
  'prompt budget profile: %s',
  (_name, budget) => {
    it('has positive blocks that fit within the total profile', () => {
      expect(budget.totalTokens).toBeGreaterThan(0);
      for (const value of Object.values(budget)) {
        expect(value).toBeGreaterThan(0);
        expect(value).toBeLessThanOrEqual(budget.totalTokens);
      }
    });
  },
);

describe.each(defaultDomainRules.declaredWorldFlags)(
  'declared world flag: %s',
  (flagId) => {
    it('uses a stable identifier', () => {
      expect(flagId).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
    });
  },
);
