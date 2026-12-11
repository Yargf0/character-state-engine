import type {
  EntityAliasRecord,
  EntityResolution,
  EntityResolutionCandidate,
  KnowledgeActorScope,
} from '@character-state-engine/contracts';

const RU_ENDINGS = [
  'иями', 'ями', 'ами', 'ого', 'ему', 'ому', 'ими', 'ыми',
  'ах', 'ях', 'ов', 'ев', 'ей', 'ом', 'ем', 'ам', 'ям', 'ы', 'и', 'а', 'я', 'у', 'ю', 'е', 'о',
] as const;

export function normalizeEntityName(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('ru-RU')
    .replaceAll('ё', 'е')
    .replace(/[\p{P}\p{S}_]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function morphologicalKey(value: string): string {
  return normalizeEntityName(value)
    .split(' ')
    .map((word) => {
      if (word.length < 5) return word;
      const ending = RU_ENDINGS.find((candidate) =>
        word.endsWith(candidate) && word.length - candidate.length >= 3,
      );
      return ending ? word.slice(0, -ending.length) : word;
    })
    .join(' ');
}

function scopeAllows(record: KnowledgeActorScope, requested: KnowledgeActorScope): boolean {
  if (record.kind === 'global') return true;
  if (record.kind === 'campaign') {
    return requested.campaign_id !== null && record.campaign_id === requested.campaign_id;
  }
  return record.actor_ids.some((id) => requested.actor_ids.includes(id));
}

function candidate(
  record: EntityAliasRecord,
  match: EntityResolutionCandidate['match'],
): EntityResolutionCandidate {
  return {
    entity_id: record.entity_id,
    canonical_name: record.canonical_name,
    match,
    confidence: match === 'exact' ? 1 : match === 'normalized' ? 0.96 : 0.72,
  };
}

export function resolveEntity(
  query: string,
  registry: readonly EntityAliasRecord[],
  scope: KnowledgeActorScope,
): EntityResolution {
  const visible = registry.filter((record) => scopeAllows(record.actor_scope, scope));
  const normalized = normalizeEntityName(query);
  const exact = visible.filter((record) =>
    [record.canonical_name, ...record.aliases].some((name) => name === query),
  );
  const normalizedMatches = exact.length > 0 ? [] : visible.filter((record) =>
    [record.canonical_name, ...record.aliases]
      .some((name) => normalizeEntityName(name) === normalized),
  );
  const fuzzy = exact.length > 0 || normalizedMatches.length > 0 ? [] : visible.filter((record) =>
    [record.canonical_name, ...record.aliases]
      .some((name) => morphologicalKey(name) === morphologicalKey(query)),
  );
  const matches = exact.length > 0 ? exact : normalizedMatches.length > 0 ? normalizedMatches : fuzzy;
  const matchType: EntityResolutionCandidate['match'] = exact.length > 0
    ? 'exact'
    : normalizedMatches.length > 0 ? 'normalized' : 'morphological';
  const candidates = matches
    .map((record) => candidate(record, matchType))
    .sort((a, b) => a.entity_id.localeCompare(b.entity_id));

  if (candidates.length === 0) {
    return { query, status: 'unmatched', entity_id: null, candidates, reason: 'no_match' };
  }
  if (candidates.length === 1 && matchType !== 'morphological') {
    return {
      query,
      status: 'matched',
      entity_id: candidates[0]!.entity_id,
      candidates,
      reason: 'unique_exact',
    };
  }
  return {
    query,
    status: 'review',
    entity_id: null,
    candidates,
    reason: candidates.length > 1 ? 'ambiguous_alias' : 'fuzzy_match',
  };
}

export function resolveEntities(
  queries: readonly string[],
  registry: readonly EntityAliasRecord[],
  scope: KnowledgeActorScope,
): EntityResolution[] {
  return [...new Set(queries.map((query) => query.trim()).filter(Boolean))]
    .map((query) => resolveEntity(query, registry, scope));
}
