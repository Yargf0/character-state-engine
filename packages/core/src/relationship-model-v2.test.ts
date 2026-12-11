import { describe, expect, it } from 'vitest';
import {
  applyRelationshipStatusPreset,
  createUnknownRelationship,
  relationshipIssues,
  relationshipValueFromLevel,
  upgradePersistedRelationship,
} from './relationship-model-v2.js';

describe('canonical relationship ranges', () => {
  it('starts unknown instead of inventing neutral values', () => {
    const relationship = createUnknownRelationship();
    expect(relationship.dimensions.trust).toMatchObject({
      state: 'unknown', min: null, max: null, level: 'unknown', confidence: 0,
    });
    expect(relationship.dimensions.physical_intimacy.state).toBe('unknown');
    expect(relationship.history_depth.depth).toBe('unknown');
    expect(relationshipIssues(relationship)).toEqual([]);
  });

  it('maps model vocabulary to deterministic ranges', () => {
    expect(relationshipValueFromLevel('absent', 0.8)).toMatchObject({ min: 0, max: 5 });
    expect(relationshipValueFromLevel('moderate', 0.8)).toMatchObject({ min: 31, max: 65 });
    expect(relationshipValueFromLevel('very_high', 0.8)).toMatchObject({ min: 86, max: 100 });
  });

  it('upgrades saved numeric V2 only and leaves new dimensions unknown', () => {
    const migrated = upgradePersistedRelationship({
      model_version: '2.0.0',
      declared_status: 'custom',
      custom_status: 'expedition teammates',
      dimensions: { warmth: 70, trust: 45, respect: 80, intimacy: 65, safety: 35, resentment: 8 },
      optional_dimensions: { dependency: 'unknown', power_balance: 90 },
      explicit_flags: {},
    });
    expect(migrated.dimensions.trust).toMatchObject({ min: 40, max: 50, confidence: 0.45 });
    expect(migrated.dimensions.attachment.state).toBe('unknown');
    expect(migrated.dimensions.physical_intimacy.state).toBe('unknown');
    expect(migrated.history_depth.depth).toBe('unknown');
    expect(migrated.custom_status).toBe('expedition teammates');
    expect(relationshipIssues(migrated)).toEqual([]);
  });

  it('rejects a four-value-only state instead of treating it as V2', () => {
    expect(() => upgradePersistedRelationship({
      values: { trust: 50, respect: 50, attachment: 50, resentment: 0 },
    })).toThrow('RELATIONSHIP_V2_REQUIRED');
  });

  it('changes explicit status without rewriting independent qualities', () => {
    const current = createUnknownRelationship();
    current.dimensions.trust = relationshipValueFromLevel('low', 0.9);
    current.dimensions.respect = relationshipValueFromLevel('high', 0.9);
    current.optional_dimensions.power_balance = relationshipValueFromLevel('very_high', 0.9);
    const before = structuredClone(current.dimensions);
    const changed = applyRelationshipStatusPreset(current, 'custom', 'expedition teammates');
    expect(changed.custom_status).toBe('expedition teammates');
    expect(changed.dimensions).toEqual(before);
    expect(current.declared_status).toBe('strangers');
  });

  it('rejects custom status text for every non-custom declared status', () => {
    const relationship = createUnknownRelationship();
    relationship.custom_status = 'Stale legacy label';

    expect(relationshipIssues(relationship)).toContain('CUSTOM_STATUS');

    relationship.declared_status = 'custom';
    expect(relationshipIssues(relationship)).toEqual([]);
    relationship.custom_status = null;
    expect(relationshipIssues(relationship)).toContain('CUSTOM_STATUS');
  });
});
