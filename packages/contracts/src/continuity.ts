/**
 * Continuity Guard — side-channel contract for draft-vs-state conflicts.
 *
 * Violations НИКОГДА не попадают в reducer и не мутируют canonical state: это
 * отдельный канал «движок сверил прозу с каноном», который читает только UI.
 * Вывод оценщика (контур B) untrusted до `sanitizeContinuityViolations`.
 *
 * Ориентир: CONTINUITY_VIOLATION_CODES · resolveCanonicalPointer ·
 * canonicalPointer · normalizeContinuityExplanationKey ·
 * sanitizeContinuityViolations · withoutContinuityViolations
 */
import type { RuntimeState, StableId } from './index.js';

/** Fixed v1 continuity violation classes. */
export const CONTINUITY_VIOLATION_CODES = [
  'ABSENT_ACTOR_ACTS',
  'MISSING_ITEM_USED',
  'STATUS_CONTRADICTION',
  'CONFLICT_IGNORED',
  'KNOWLEDGE_LEAK',
  'PREMATURE_REVELATION',
  'LOCATION_CONTRADICTION',
] as const;

export type ContinuityViolationCode =
  (typeof CONTINUITY_VIOLATION_CODES)[number];

/** Контур A — детерминированный пост-чек ядра; контур B — оценщик. */
export type ContinuityDetector = 'deterministic' | 'evaluator';

/**
 * Ключи i18n, а не свободный текст модели: объяснение флага собирает UI, чтобы
 * ни одна строка от LLM не попала на экран как «объяснение движка».
 */
export const CONTINUITY_EXPLANATION_KEYS = [
  'continuity.absent_actor_acts',
  'continuity.absent_actor_acts.dead',
  'continuity.absent_actor_acts.departed',
  'continuity.missing_item_used',
  'continuity.missing_item_used.destroyed',
  'continuity.missing_item_used.transferred',
  'continuity.status_contradiction',
  'continuity.conflict_ignored',
  'continuity.knowledge_leak',
  'continuity.knowledge_leak.rumor_as_fact',
  'continuity.premature_revelation',
  'continuity.location_contradiction',
] as const;

export type ContinuityExplanationKey =
  (typeof CONTINUITY_EXPLANATION_KEYS)[number];

/** Цитата из ответа — только для UI, в персистентные трейсы не уходит. */
export const CONTINUITY_QUOTE_MAX_LENGTH = 120;
/** Верхняя граница списка на один ход: флаг мягкий, простыня — не флаг. */
export const CONTINUITY_VIOLATIONS_MAX = 8;
const CANONICAL_REFS_MAX = 8;
const CANONICAL_REF_MAX_LENGTH = 200;
const EVIDENCE_IDS_MAX = 8;

export interface ContinuityViolation {
  code: ContinuityViolationCode;
  detected_by: ContinuityDetector;
  /** Привязка к реальным сообщениям чата (jump-to-source). */
  evidence_message_ids: StableId[];
  /** JSON-pointer'ы затронутых полей canonical head. */
  canonical_refs: string[];
  /** ≤120 символов ответа. Только UI — не персистить. */
  quote?: string;
  /** Контур A всегда 1; контур B — оценка модели. */
  confidence: number;
  explanation_key: ContinuityExplanationKey;
}

const EXPLANATION_KEY_SET: ReadonlySet<string> = new Set(
  CONTINUITY_EXPLANATION_KEYS,
);
const VIOLATION_CODE_SET: ReadonlySet<string> = new Set(
  CONTINUITY_VIOLATION_CODES,
);

/** Базовый ключ класса: ABSENT_ACTOR_ACTS → continuity.absent_actor_acts. */
export function defaultContinuityExplanationKey(
  code: ContinuityViolationCode,
): ContinuityExplanationKey {
  return `continuity.${code.toLowerCase()}` as ContinuityExplanationKey;
}

/**
 * Ключ модели принимается, только если он известен И принадлежит своему классу;
 * иначе — базовый ключ класса. Модель не может подсунуть чужое объяснение.
 */
export function normalizeContinuityExplanationKey(
  code: ContinuityViolationCode,
  value: unknown,
): ContinuityExplanationKey {
  const base = defaultContinuityExplanationKey(code);
  if (
    typeof value === 'string' &&
    EXPLANATION_KEY_SET.has(value) &&
    (value === base || value.startsWith(`${base}.`))
  ) {
    return value as ContinuityExplanationKey;
  }
  return base;
}

export function isContinuityViolationCode(
  value: unknown,
): value is ContinuityViolationCode {
  return typeof value === 'string' && VIOLATION_CODE_SET.has(value);
}

/** RFC 6901: собрать указатель с экранированием сегментов. */
export function canonicalPointer(
  ...segments: Array<string | number>
): string {
  return segments
    .map(
      (segment) =>
        `/${String(segment).replace(/~/g, '~0').replace(/\//g, '~1')}`,
    )
    .join('');
}

/**
 * RFC 6901 lookup по canonical head. `found: false` — указатель не существует:
 * такой violation отбрасывается (карантин), но proposal не валит.
 */
export function resolveCanonicalPointer(
  root: unknown,
  pointer: string,
): { found: boolean; value: unknown } {
  if (typeof pointer !== 'string') {
    return { found: false, value: undefined };
  }
  if (pointer === '') {
    return { found: true, value: root };
  }
  if (!pointer.startsWith('/')) {
    return { found: false, value: undefined };
  }
  let current: unknown = root;
  for (const rawSegment of pointer.slice(1).split('/')) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9]\d*)$/.test(segment)) {
        return { found: false, value: undefined };
      }
      const index = Number(segment);
      if (index >= current.length) {
        return { found: false, value: undefined };
      }
      current = current[index];
      continue;
    }
    if (
      current === null ||
      typeof current !== 'object' ||
      !Object.prototype.hasOwnProperty.call(current, segment)
    ) {
      return { found: false, value: undefined };
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return { found: true, value: current };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export interface ContinuityBindingContext {
  /** Canonical head, по которому проверяются `canonical_refs`. */
  state: RuntimeState;
  /** Сообщения окна взаимодействия — единственные доверенные ID. */
  trustedMessageIds: readonly StableId[];
  /** Куда перепривязать флаг, если модель назвала чужие ID (политика 0.5.1). */
  fallbackMessageId: StableId;
  /**
   * 1.8 — read-only campaign projection for the focal actor. This is derived
   * from CharacterBelief and never becomes a RuntimeState writable source.
   */
  intentional_divergences?: readonly IntentionalDivergence[];
}

export interface IntentionalDivergence {
  belief_id: StableId;
  fact_id: StableId | null;
  knower_id: StableId;
  epistemic_status: 'false_belief' | 'rumor';
  believed_proposition: string;
  /** Canonical campaign truth, when the belief references an active fact. */
  canonical_proposition: string | null;
  valid_from_revision: number;
}

/**
 * Приведение `continuity_violations` из ответа оценщика к контракту.
 * Всё сомнительное отбрасывается ТИХО и по-одному: мусорный флаг никогда не
 * валит остальной proposal.
 */
export function sanitizeContinuityViolations(
  value: unknown,
  context: ContinuityBindingContext,
): ContinuityViolation[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const trusted = new Set(context.trustedMessageIds);
  const seen = new Set<string>();
  const result: ContinuityViolation[] = [];
  for (const candidate of value) {
    if (result.length >= CONTINUITY_VIOLATIONS_MAX) {
      break;
    }
    if (!isRecord(candidate) || !isContinuityViolationCode(candidate.code)) {
      continue;
    }
    const code = candidate.code;
    const confidence = candidate.confidence;
    if (typeof confidence !== 'number' || !Number.isFinite(confidence)) {
      continue;
    }
    const canonicalRefs = Array.isArray(candidate.canonical_refs)
      ? candidate.canonical_refs.filter(
          (ref): ref is string =>
            typeof ref === 'string' &&
            ref.length > 0 &&
            ref.length <= CANONICAL_REF_MAX_LENGTH &&
            resolveCanonicalPointer(context.state, ref).found,
        )
      : [];
    const uniqueRefs = [...new Set(canonicalRefs)].slice(0, CANONICAL_REFS_MAX);
    if (uniqueRefs.length === 0) {
      continue;
    }
    const key = `${code} ${uniqueRefs.join(' ')}`;
    if (seen.has(key)) {
      continue;
    }
    // Перепривязка по политике 0.5.1: чужие ID отбрасываются, а не принимаются
    // на веру; пустой остаток указывает на ответ этого хода.
    const evidence = Array.isArray(candidate.evidence_message_ids)
      ? [
          ...new Set(
            candidate.evidence_message_ids.filter(
              (id): id is StableId => typeof id === 'string' && trusted.has(id),
            ),
          ),
        ].slice(0, EVIDENCE_IDS_MAX)
      : [];
    const quote =
      typeof candidate.quote === 'string' && candidate.quote.trim().length > 0
        ? candidate.quote.trim().slice(0, CONTINUITY_QUOTE_MAX_LENGTH)
        : undefined;
    seen.add(key);
    result.push({
      code,
      // Модель не может объявить себя детерминированным контуром.
      detected_by: 'evaluator',
      evidence_message_ids:
        evidence.length > 0 ? evidence : [context.fallbackMessageId],
      canonical_refs: uniqueRefs,
      ...(quote === undefined ? {} : { quote }),
      confidence: Math.min(1, Math.max(0, confidence)),
      explanation_key: normalizeContinuityExplanationKey(
        code,
        candidate.explanation_key,
      ),
    });
  }
  return result;
}

/** Снять цитаты чата перед любым персистом (инвариант приватности). */
export function redactContinuityViolations(
  violations: readonly ContinuityViolation[],
): ContinuityViolation[] {
  return violations.map(({ quote: _quote, ...rest }) => ({ ...rest }));
}

/**
 * Убрать side-channel из proposal перед движком: в pending-очередь, трейсы и
 * reducer уходит только то, что меняет canonical state.
 */
export function withoutContinuityViolations(proposal: unknown): unknown {
  if (!isRecord(proposal) || !('continuity_violations' in proposal)) {
    return proposal;
  }
  const { continuity_violations: _violations, ...rest } = proposal;
  return rest;
}
