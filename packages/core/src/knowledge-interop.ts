import {
  KNOWLEDGE_INTEROP_VERSION,
  type AcceptedKnowledgeLayer,
  type EntityAliasRecord,
  type KnowledgeActorScope,
  type KnowledgeImportBatch,
  type KnowledgeImportDiff,
  type KnowledgeMaintenanceSuggestion,
  type KnowledgeSourceType,
  type StagedKnowledgeEntry,
} from '@character-state-engine/contracts';
import { resolveEntities } from './entity-resolver.js';
import { sha256, stableId } from './utils.js';

export interface StageKnowledgeInput {
  sourceType: KnowledgeSourceType;
  payload: unknown;
  fileName?: string | null;
  actorScope: KnowledgeActorScope;
  aliases?: readonly EntityAliasRecord[];
  importedAt?: string;
}

interface RawEntry { sourceId: string; title: string; content: string; fieldPath: string; entities: string[] }

export function emptyKnowledgeLayer(): AcceptedKnowledgeLayer {
  return { layer_version: KNOWLEDGE_INTEROP_VERSION, entries: [], arcs: [], audit: [] };
}

function parseMaybeJson(payload: unknown): unknown {
  if (typeof payload !== 'string') return payload;
  const value = payload.trim();
  if (!value.startsWith('{') && !value.startsWith('[')) return payload;
  try { return JSON.parse(value) as unknown; } catch { return payload; }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function rawEntries(sourceType: KnowledgeSourceType, input: unknown): RawEntry[] {
  const payload = parseMaybeJson(input);
  if (sourceType === 'reference_entries') {
    const entries = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && 'entries' in payload
        ? payload.entries
        : null;
    if (!Array.isArray(entries)) return [];
    return entries.flatMap((value, index) => {
      if (!value || typeof value !== 'object') return [];
      const entry = value as Record<string, unknown>;
      const content = text(entry.content);
      if (!content) return [];
      const entities = Array.isArray(entry.entities)
        ? entry.entities.filter((entity): entity is string => typeof entity === 'string')
        : [];
      const sourceId = String(entry.id ?? index);
      return [{
        sourceId,
        title: text(entry.title) || 'Entry ' + (index + 1),
        content,
        fieldPath: 'entries.' + index,
        entities,
      }];
    });
  }
  const values = Array.isArray(payload) ? payload : [payload];
  return values.flatMap((value, index) => {
    if (typeof value === 'string') return value.trim() ? [{ sourceId: String(index), title: `Note ${index + 1}`, content: value.trim(), fieldPath: `[${index}]`, entities: [] }] : [];
    if (!value || typeof value !== 'object') return [];
    const entry = value as Record<string, unknown>;
    const content = text(entry.content) || text(entry.text) || text(entry.value);
    return content ? [{ sourceId: String(entry.id ?? index), title: text(entry.title) || `Note ${index + 1}`, content, fieldPath: `[${index}]`, entities: [] }] : [];
  });
}

function sourceKey(entry: Pick<StagedKnowledgeEntry, 'source_type' | 'source_id'>): string {
  return `${entry.source_type}:${entry.source_id}`;
}

export async function stageKnowledgeImport(
  input: StageKnowledgeInput,
  current: AcceptedKnowledgeLayer = emptyKnowledgeLayer(),
): Promise<KnowledgeImportBatch> {
  const importedAt = input.importedAt ?? new Date().toISOString();
  const sourceHash = await sha256({ source_type: input.sourceType, payload: input.payload });
  const entries: StagedKnowledgeEntry[] = [];
  for (const raw of rawEntries(input.sourceType, input.payload)) {
    const contentHash = await sha256(raw.content);
    entries.push({
      staging_version: KNOWLEDGE_INTEROP_VERSION,
      staging_id: stableId('knowledge', `${input.sourceType}:${raw.sourceId}:${contentHash}`),
      source_type: input.sourceType,
      source_id: raw.sourceId,
      source_hash: sourceHash,
      content_hash: contentHash,
      title: raw.title,
      content: raw.content,
      actor_scope: input.actorScope,
      confidence: 1,
      provenance: { imported_at: importedAt, file_name: input.fileName ?? null, field_path: raw.fieldPath, untrusted: true },
      resolved_entities: resolveEntities(raw.entities, input.aliases ?? [], input.actorScope),
    });
  }
  const byKey = new Map(current.entries.map((entry) => [sourceKey(entry), entry]));
  const seen = new Set<string>();
  const diff: KnowledgeImportDiff[] = entries.map((entry) => {
    const key = sourceKey(entry);
    const previous = byKey.get(key);
    const duplicateInBatch = seen.has(key);
    seen.add(key);
    const status = duplicateInBatch ? 'conflict'
      : !previous ? 'new'
        : previous.content_hash === entry.content_hash ? 'unchanged' : 'changed';
    return {
      entry,
      status,
      previous_entry_id: previous?.staging_id ?? null,
      reason: duplicateInBatch ? 'DUPLICATE_SOURCE_ID' : status.toUpperCase(),
    };
  });
  return {
    staging_version: KNOWLEDGE_INTEROP_VERSION,
    batch_id: stableId('knowledge_batch', sourceHash),
    source_type: input.sourceType,
    source_hash: sourceHash,
    created_at: importedAt,
    entries,
    diff,
    status: 'preview',
  };
}

export function applyKnowledgeImport(
  layer: AcceptedKnowledgeLayer,
  batch: KnowledgeImportBatch,
  selectedEntryIds: readonly string[],
): { layer: AcceptedKnowledgeLayer; batch: KnowledgeImportBatch; rollback: AcceptedKnowledgeLayer } {
  if (batch.status !== 'preview') throw new Error('KNOWLEDGE_BATCH_NOT_PREVIEW');
  const selected = new Set(selectedEntryIds);
  const conflicts = batch.diff.filter((item) => selected.has(item.entry.staging_id) && item.status === 'conflict');
  if (conflicts.length > 0) throw new Error('KNOWLEDGE_CONFLICT_REQUIRES_RESOLUTION');
  const accepted = batch.entries.filter((entry) => selected.has(entry.staging_id));
  const keys = new Set(accepted.map(sourceKey));
  const nextEntries = [...layer.entries.filter((entry) => !keys.has(sourceKey(entry))), ...accepted]
    .sort((a, b) => sourceKey(a).localeCompare(sourceKey(b)));
  const timestamp = new Date().toISOString();
  return {
    rollback: structuredClone(layer),
    batch: { ...batch, status: 'applied' },
    layer: {
      ...layer,
      entries: nextEntries,
      audit: [...layer.audit, {
        audit_id: stableId('knowledge_audit', `${batch.batch_id}:${timestamp}`),
        action: 'import_applied', batch_id: batch.batch_id,
        entry_ids: accepted.map((entry) => entry.staging_id), timestamp,
        details: { source_hash: batch.source_hash, selected: accepted.length },
      }],
    },
  };
}

export function rollbackKnowledgeImport(
  rollback: AcceptedKnowledgeLayer,
  batch: KnowledgeImportBatch,
): { layer: AcceptedKnowledgeLayer; batch: KnowledgeImportBatch } {
  const timestamp = new Date().toISOString();
  return {
    batch: { ...batch, status: 'rolled_back' },
    layer: {
      ...structuredClone(rollback),
      audit: [...rollback.audit, {
        audit_id: stableId('knowledge_audit', `${batch.batch_id}:rollback:${timestamp}`),
        action: 'import_rolled_back', batch_id: batch.batch_id,
        entry_ids: batch.entries.map((entry) => entry.staging_id), timestamp,
        details: {},
      }],
    },
  };
}

export function suggestKnowledgeMaintenance(
  layer: AcceptedKnowledgeLayer,
  now = Date.now(),
): KnowledgeMaintenanceSuggestion[] {
  const suggestions: KnowledgeMaintenanceSuggestion[] = [];
  const byHash = new Map<string, StagedKnowledgeEntry[]>();
  for (const entry of layer.entries) byHash.set(entry.content_hash, [...(byHash.get(entry.content_hash) ?? []), entry]);
  for (const entries of byHash.values()) if (entries.length > 1) suggestions.push({
    suggestion_id: stableId('knowledge_maintenance', `duplicate:${entries.map((entry) => entry.staging_id).sort().join(':')}`),
    kind: 'duplicate', entry_ids: entries.map((entry) => entry.staging_id), reason: 'SAME_CONTENT_HASH', confidence: 1, disposition: 'proposal_only',
  });
  for (const entry of layer.entries) {
    if (now - Date.parse(entry.provenance.imported_at) > 180 * 86_400_000) suggestions.push({
      suggestion_id: stableId('knowledge_maintenance', `stale:${entry.staging_id}`),
      kind: 'stale', entry_ids: [entry.staging_id], reason: 'OLDER_THAN_180_DAYS', confidence: 0.8, disposition: 'proposal_only',
    });
  }
  const statement = (value: string) => {
    const normalized = value.normalize('NFKC').toLocaleLowerCase('ru-RU')
      .replaceAll('ё', 'е').replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
    const words = normalized.split(' ').filter(Boolean);
    const negated = words.some((word) => ['не', 'нет', 'никогда', 'not', 'never', 'no'].includes(word));
    return { negated, words: new Set(words.filter((word) => !['не', 'нет', 'никогда', 'not', 'never', 'no'].includes(word))) };
  };
  for (let leftIndex = 0; leftIndex < layer.entries.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < layer.entries.length; rightIndex += 1) {
      const left = layer.entries[leftIndex]!; const right = layer.entries[rightIndex]!;
      const a = statement(left.content); const b = statement(right.content);
      if (a.negated === b.negated || a.words.size < 3 || b.words.size < 3) continue;
      const intersection = [...a.words].filter((word) => b.words.has(word)).length;
      const similarity = intersection / Math.max(a.words.size, b.words.size);
      if (similarity < 0.8) continue;
      suggestions.push({
        suggestion_id: stableId('knowledge_maintenance', `contradiction:${left.staging_id}:${right.staging_id}`),
        kind: 'possible_contradiction', entry_ids: [left.staging_id, right.staging_id],
        reason: 'SIMILAR_STATEMENTS_OPPOSITE_NEGATION', confidence: Math.min(0.85, similarity),
        disposition: 'proposal_only',
      });
    }
  }
  return suggestions;
}
