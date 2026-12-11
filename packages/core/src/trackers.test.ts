import { describe, expect, it } from 'vitest';
import type { CampaignTracker, TrackerPatchOperation, TrackerTemplate } from '@character-state-engine/contracts';
import { applyTrackerPatch, validateTrackerInstance, validateTrackerTemplate } from './trackers.js';
import { sha256 } from './utils.js';

async function template(schema: TrackerTemplate['schema']): Promise<TrackerTemplate> {
  return {
    contract_version: '1.0.0',
    template_id: 'tracker_template_custom_test',
    name: 'Nested mission tracker',
    kind: 'custom',
    schema,
    prompt_fields: [{ path: '/mission/progress/current', label: 'Progress' }],
    schema_hash: await sha256(schema),
    source: 'manual',
    created_at: '2026-07-21T00:00:00.000Z',
    updated_at: '2026-07-21T00:00:00.000Z',
  };
}

function tracker(data: CampaignTracker['data']): CampaignTracker {
  return {
    contract_version: '1.0.0',
    tracker_id: 'tracker_custom_test_001',
    template_id: 'tracker_template_custom_test',
    campaign_id: 'campaign_tracker_test_001',
    branch_id: 'branch_tracker_test_001',
    kind: 'custom',
    title: 'Open the nested vault',
    status: 'active',
    owner_id: 'alice',
    participant_ids: ['alice'],
    parent_tracker_id: null,
    prerequisite_tracker_ids: [],
    data,
    source_event_ids: [],
    source_refs: [],
    created_revision: 0,
    updated_revision: 0,
    created_at: '2026-07-21T00:00:00.000Z',
    updated_at: '2026-07-21T00:00:00.000Z',
  };
}

describe('Campaign tracker contracts', () => {
  it('validates flexible nested local JSON Schema templates', async () => {
    const schema = {
      type: 'object',
      additionalProperties: false,
      required: ['mission'],
      properties: {
        mission: {
          type: 'object',
          required: ['progress'],
          properties: {
            progress: { $ref: '#/$defs/progress' },
          },
        },
      },
      $defs: {
        progress: {
          type: 'object',
          required: ['current', 'maximum'],
          properties: {
            current: { type: 'integer', minimum: 0 },
            maximum: { type: 'integer', minimum: 1 },
          },
          additionalProperties: false,
        },
      },
    };
    const value = await template(schema);
    expect(await validateTrackerTemplate(value)).toEqual([]);
    expect(validateTrackerInstance(value, tracker({
      mission: { progress: { current: 2, maximum: 5 } },
    }))).toEqual([]);
    expect(validateTrackerInstance(value, tracker({
      mission: { progress: { current: -1, maximum: 5 } },
    })).map((issue) => issue.keyword)).toContain('minimum');
  });

  it('rejects remote refs and oversized or executable schema features', async () => {
    const remote = await template({ $ref: 'https://example.invalid/schema.json' });
    await expect(validateTrackerTemplate(remote)).rejects.toThrow(
      'TRACKER_SCHEMA_REMOTE_REF_FORBIDDEN',
    );
    const executable = await template({
      type: 'string',
      contentMediaType: 'application/javascript',
    });
    await expect(validateTrackerTemplate(executable)).rejects.toThrow(
      'TRACKER_SCHEMA_KEYWORD_UNSUPPORTED',
    );
    const unsafePattern = await template({ type: 'string', pattern: '^(a+)+(?=b)$' });
    await expect(validateTrackerTemplate(unsafePattern)).rejects.toThrow(
      'TRACKER_SCHEMA_PATTERN_UNSAFE',
    );
    const wrongDialect = await template({
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
    });
    expect((await validateTrackerTemplate(wrongDialect))[0]?.keyword).toBe('$schema');
  });

  it('rejects unsafe or duplicate prompt projection paths', async () => {
    const value = await template({ type: 'object' });
    value.prompt_fields = [{ path: '/__proto__/secret', label: 'Secret' }];
    await expect(validateTrackerTemplate(value)).rejects.toThrow(
      'TRACKER_PATCH_PATH_FORBIDDEN',
    );
    value.prompt_fields = [
      { path: '/status', label: 'Status' },
      { path: '/status', label: 'Duplicate' },
    ];
    expect((await validateTrackerTemplate(value))[0]?.keyword).toBe('uniqueItems');
  });

  it('applies only bounded safe JSON Patch operations', () => {
    const source = { mission: { progress: { current: 1, maximum: 5 } } };
    const patch: TrackerPatchOperation[] = [
      { op: 'test', path: '/mission/progress/current', value: 1 },
      { op: 'replace', path: '/mission/progress/current', value: 2 },
      { op: 'add', path: '/mission/note', value: 'Door opened' },
    ];
    expect(applyTrackerPatch(source, patch)).toEqual({
      mission: { progress: { current: 2, maximum: 5 }, note: 'Door opened' },
    });
    expect(() => applyTrackerPatch(source, [
      { op: 'move', path: '/mission', from: '/other' },
    ] as unknown as TrackerPatchOperation[])).toThrow('TRACKER_PATCH_OPERATION_FORBIDDEN');
    expect(() => applyTrackerPatch(source, [
      { op: 'add', path: '/__proto__/polluted', value: true },
    ])).toThrow('TRACKER_PATCH_PATH_FORBIDDEN');
  });
});
