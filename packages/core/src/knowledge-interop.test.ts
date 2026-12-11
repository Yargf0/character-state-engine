import { describe, expect, it } from 'vitest';
import type { EntityAliasRecord, KnowledgeActorScope } from '@character-state-engine/contracts';
import {
  applyKnowledgeImport,
  createNarrativeArc,
  emptyKnowledgeLayer,
  resolveEntity,
  rollbackKnowledgeImport,
  stageKnowledgeImport,
  suggestKnowledgeMaintenance,
} from './index.js';

const scope = (actorIds: string[]): KnowledgeActorScope => ({
  kind: 'actors', actor_ids: actorIds, campaign_id: null,
});

const aliases: EntityAliasRecord[] = [
  { entity_id: 'anna_a', kind: 'character', canonical_name: 'Анна', aliases: ['Аня'], actor_scope: scope(['hero']) },
  { entity_id: 'anna_b', kind: 'character', canonical_name: 'Анна', aliases: ['Аня'], actor_scope: scope(['other']) },
  { entity_id: 'moscow', kind: 'place', canonical_name: 'Москва', aliases: [], actor_scope: { kind: 'global', actor_ids: [], campaign_id: null } },
];

describe('safe knowledge interop', () => {
  it('normalizes Unicode/case, respects actor scope, and sends morphology to review', () => {
    expect(resolveEntity('АНЯ', aliases, scope(['hero']))).toMatchObject({ status: 'matched', entity_id: 'anna_a' });
    expect(resolveEntity('Москве', aliases, scope(['hero']))).toMatchObject({ status: 'review', reason: 'fuzzy_match' });
    expect(resolveEntity('Аня', aliases, scope(['unknown']))).toMatchObject({ status: 'unmatched' });
  });

  it('does not auto-merge ambiguous aliases', () => {
    const globalAliases = aliases.map((entry) => ({ ...entry, actor_scope: { kind: 'global', actor_ids: [], campaign_id: null } as const }));
    expect(resolveEntity('Аня', globalAliases, scope(['hero']))).toMatchObject({ status: 'review', entity_id: null, reason: 'ambiguous_alias' });
  });

  it('stages imports, makes reimport idempotent, and rolls the author layer back', async () => {
    const payload = { entries: [{ id: 'hero', entities: ['Аня'], title: 'Hero', content: 'Анна lives in Moscow.' }] };
    const preview = await stageKnowledgeImport({ sourceType: 'reference_entries', payload, actorScope: scope(['hero']), aliases, importedAt: '2026-01-01T00:00:00.000Z' });
    expect(preview.status).toBe('preview');
    expect(preview.diff[0]?.status).toBe('new');
    expect(preview.entries[0]?.provenance.untrusted).toBe(true);

    const applied = applyKnowledgeImport(emptyKnowledgeLayer(), preview, [preview.entries[0]!.staging_id]);
    const repeated = await stageKnowledgeImport({ sourceType: 'reference_entries', payload, actorScope: scope(['hero']), aliases, importedAt: '2026-01-02T00:00:00.000Z' }, applied.layer);
    expect(repeated.diff[0]?.status).toBe('unchanged');
    expect(applied.layer.entries).toHaveLength(1);

    const rolledBack = rollbackKnowledgeImport(applied.rollback, applied.batch);
    expect(rolledBack.layer.entries).toHaveLength(0);
    expect(rolledBack.batch.status).toBe('rolled_back');
  });

  it('keeps narrative arcs in the explicit author layer', () => {
    const layer = createNarrativeArc(emptyKnowledgeLayer(), {
      title: 'Possible redemption', note: 'Author idea, not a world fact.', status: 'idea', source_entry_ids: [],
    }, '2026-01-01T00:00:00.000Z');
    expect(layer.arcs[0]).toMatchObject({ author_confirmed: true, status: 'idea' });
  });

  it('reports possible contradictions as proposals only', async () => {
    const first = await stageKnowledgeImport({ sourceType: 'notes', payload: ['Анна живёт в старой башне'], actorScope: scope(['hero']), importedAt: '2026-01-01T00:00:00.000Z' });
    const accepted = applyKnowledgeImport(emptyKnowledgeLayer(), first, [first.entries[0]!.staging_id]).layer;
    const second = await stageKnowledgeImport({ sourceType: 'notes', payload: [{ id: 'other', text: 'Анна не живёт в старой башне' }], actorScope: scope(['hero']), importedAt: '2026-01-02T00:00:00.000Z' }, accepted);
    const layer = applyKnowledgeImport(accepted, second, [second.entries[0]!.staging_id]).layer;
    expect(suggestKnowledgeMaintenance(layer)).toContainEqual(expect.objectContaining({ kind: 'possible_contradiction', disposition: 'proposal_only' }));
  });
});
