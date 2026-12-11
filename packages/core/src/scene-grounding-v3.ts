import type {
  EvidenceBatchV3,
  EvidenceSpanV3,
  ValueRegistryEntryV3,
} from '@character-state-engine/contracts';
import { sha256, stableId } from './utils.js';

const WORDS = String.raw`[\p{L}\p{N}][\p{L}\p{N}'’\-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}'’\-]*){0,4}?`;
const END = String.raw`(?=\s+(?:at|by|after|before|while|when|but|and|then|now|в|на|к|до|после|но|и|затем|сейчас)\b|[.,!?;]|$)`;

const LOCATION_PATTERNS = [
  new RegExp(String.raw`\b(?:enter(?:s|ed)?|reach(?:es|ed)?|arriv(?:e|es|ed)\s+at|go(?:es|ne)?\s+to|went\s+to|mov(?:e|es|ed)\s+to|return(?:s|ed)?\s+to|step(?:s|ped)?\s+into)\s+(?:the\s+)?(${WORDS})${END}`, 'giu'),
  new RegExp(String.raw`(?:вош(?:ёл|ел|ла|ли)|приш(?:ёл|ел|ла|ли)|прибыл(?:а|и)?|добрал(?:ся|ась|ись)|переш(?:ёл|ел|ла|ли)|вернул(?:ся|ась|ись))\s+(?:в|на|к)\s+(${WORDS})${END}`, 'giu'),
];

const DANGER_PATTERNS = [
  new RegExp(String.raw`\b((?:the\s+)?${WORDS}\s+(?:is|are)\s+(?:collapsing|burning|flooding|exploding|falling|attacking|armed|dangerous|unsafe))(?=[.,!?;]|$)`, 'giu'),
  new RegExp(String.raw`\b((?:the\s+)?(?:danger|threat|hazard|fire|attack|collapse)\s+(?:is\s+)?(?:over|gone|out|resolved|ended))(?=[.,!?;]|$)`, 'giu'),
  new RegExp(String.raw`((?:опасность|угроза|пожар|атака|обвал)\s+(?:активна|сохраняется|началась|продолжается|миновала|устранена|закончилась|потушен))(?=[.,!?;]|$)`, 'giu'),
];

function normalized(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/ё/gu, 'е').replace(/\s+/gu, ' ').trim();
}

function groundedLabels(span: EvidenceSpanV3): ValueRegistryEntryV3[] {
  const ranges = new Map<string, { start: number; end: number; quote: string }>();
  const add = (relativeStart: number, quote: string): void => {
    const trimmed = quote.trim();
    if (!trimmed || trimmed.length > 100) return;
    const leading = quote.indexOf(trimmed);
    const start = span.start + relativeStart + leading;
    const end = start + trimmed.length;
    ranges.set(`${start}:${end}`, { start, end, quote: trimmed });
  };
  for (const pattern of [...LOCATION_PATTERNS, ...DANGER_PATTERNS]) {
    pattern.lastIndex = 0;
    for (const match of span.quote.matchAll(pattern)) {
      if (!match[1] || match.index === undefined) continue;
      add(match.index + match[0].indexOf(match[1]), match[1]);
    }
  }
  return [...ranges.values()].sort((left, right) => left.start - right.start || left.end - right.end)
    .map((range) => ({
      value_id: stableId('v3_value', `${span.span_id}:${range.start}:${range.end}:label`),
      span_id: span.span_id,
      start: range.start,
      end: range.end,
      quote: range.quote,
      kind: 'label' as const,
      normalized_value: normalized(range.quote),
    }));
}

export async function augmentSceneEvidenceV3(batch: EvidenceBatchV3): Promise<EvidenceBatchV3> {
  const next = structuredClone(batch);
  const existing = new Set(next.values.map((value) => value.value_id));
  for (const value of next.spans.flatMap(groundedLabels)) {
    if (!existing.has(value.value_id)) next.values.push(value);
  }
  const existingMentions = new Set(next.mentions.map((mention) => mention.mention_id));
  for (const value of next.values.filter((entry) => entry.kind === 'label')) {
    const mentionId = stableId('v3_mention', `${value.span_id}:${value.start}:${value.end}:scene`);
    if (existingMentions.has(mentionId)) continue;
    next.mentions.push({
      mention_id: mentionId,
      span_id: value.span_id,
      start: value.start,
      end: value.end,
      quote: value.quote,
      subject: { kind: 'scene', scene_id: 'scene_current' },
      basis: 'exact_ref',
    });
  }
  next.mentions.sort((left, right) =>
    left.span_id.localeCompare(right.span_id) || left.start - right.start || left.end - right.end ||
    left.mention_id.localeCompare(right.mention_id));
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
