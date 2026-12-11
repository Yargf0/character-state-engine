import type {
  EvidenceBatchV3,
  EvidenceSpanV3,
  ValueRegistryEntryV3,
} from '@character-state-engine/contracts';
import { sha256, stableId } from './utils.js';

const ITEM = String.raw`[\p{L}\p{N}][\p{L}\p{N}'’\-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}'’\-]*){0,4}`;
const ITEM_LAZY = String.raw`[\p{L}\p{N}][\p{L}\p{N}'’\-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}'’\-]*){0,4}?`;
const ARTICLE = String.raw`(?:a|an|the|my|her|his|their|your|our)\s+`;
const END = String.raw`(?=\s+(?:to|from|in|into|inside|on|onto|with|for|but|and|while|after|before|now)\b|[.,!?;]|$)`;

/**
 * Domain-scoped lexical grounding. These expressions only nominate exact
 * source ranges for the model to reference; they never assert possession or
 * produce a transition.
 */
const INVENTORY_ENTITY_PATTERNS = [
  new RegExp(String.raw`\b(?:have|has|had)\s+(?!not\b)(?:${ARTICLE})?(${ITEM})${END}`, 'giu'),
  new RegExp(String.raw`\b(?:carry|carries|carried|hold|holds|held|keep|keeps|kept|possess|possesses|possessed|receive|receives|received|take|takes|took|find|finds|found|grab|grabs|grabbed|pick\s+up|picks\s+up|picked\s+up)\s+(?:${ARTICLE})?(${ITEM})${END}`, 'giu'),
  new RegExp(String.raw`\b(?:give|gives|gave|hand|hands|handed|pass|passes|passed|return|returns|returned|transfer|transfers|transferred)\s+(?:${ARTICLE})?(${ITEM})\s+to\b`, 'giu'),
  new RegExp(String.raw`\b(?:lose|loses|lost|drop|drops|dropped|leave|leaves|left|destroy|destroys|destroyed|burn|burns|burned|burnt|shatter|shatters|shattered)\s+(?:${ARTICLE})?(${ITEM})${END}`, 'giu'),
  new RegExp(String.raw`(?:держит|несёт|несет|взял|взяла|подобрал|подобрала|получил|получила|передал|передала|отдал|отдала|вернул|вернула|потерял|потеряла|уронил|уронила|оставил|оставила|уничтожил|уничтожила|сжёг|сожгла|разбил|разбила)\s+(${ITEM_LAZY})(?=\s+(?:мне|тебе|вам|ему|ей|им|в|на|из|для|но|и|пока|после|до|[A-ZА-ЯЁ][\p{L}\p{N}'’\-]*)|[.,!?;]|$)`, 'gu'),
];

function normalizedEntity(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

function entityValues(span: EvidenceSpanV3): ValueRegistryEntryV3[] {
  const ranges = new Map<string, { start: number; end: number; quote: string }>();
  const add = (relativeStart: number, quote: string): void => {
    const trimmed = quote.trim();
    if (trimmed.length === 0 || trimmed.length > 80) return;
    const leading = quote.indexOf(trimmed);
    const start = span.start + relativeStart + leading;
    const end = start + trimmed.length;
    ranges.set(`${start}:${end}`, { start, end, quote: trimmed });
  };
  for (const pattern of INVENTORY_ENTITY_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of span.quote.matchAll(pattern)) {
      const quote = match[1];
      if (!quote || match.index === undefined) continue;
      const relativeStart = match.index + match[0].indexOf(quote);
      add(relativeStart, quote);
    }
  }
  for (const match of span.quote.matchAll(/["“«]([^"”»]{1,80})["”»]/gu)) {
    if (match.index === undefined || !match[1]) continue;
    add(match.index + 1, match[1]);
  }
  return [...ranges.values()]
    .sort((left, right) => left.start - right.start || left.end - right.end)
    .map((range) => ({
      value_id: stableId('v3_value', `${span.span_id}:${range.start}:${range.end}:entity`),
      span_id: span.span_id,
      start: range.start,
      end: range.end,
      quote: range.quote,
      kind: 'entity' as const,
      normalized_value: normalizedEntity(range.quote),
    }));
}

export async function augmentInventoryEvidenceV3(batch: EvidenceBatchV3): Promise<EvidenceBatchV3> {
  const next = structuredClone(batch);
  const existing = new Set(next.values.map((value) => value.value_id));
  for (const value of next.spans.flatMap(entityValues)) {
    if (!existing.has(value.value_id)) next.values.push(value);
  }
  next.values.sort((left, right) =>
    left.span_id.localeCompare(right.span_id) || left.start - right.start || left.kind.localeCompare(right.kind));
  next.evidence_hash = await sha256({
    sourceEvents: next.source_events,
    spans: next.spans,
    mentions: next.mentions,
    values: next.values,
  });
  return next;
}
