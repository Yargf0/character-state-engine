/**
 * Deterministic lexical post-check comparing draft prose against canonical head.
 *
 * Runs on every turn without LLM tokens. Rules are intentionally conservative:
 * when in doubt, stay silent so false positives stay rare.
 *
 * Entrypoints: buildGuardLexicon · checkContinuity · guardStem · splitSentences
 */
import {
  canonicalPointer,
  CONTINUITY_VIOLATIONS_MAX,
  sanitizeContinuityViolations,
  type CommitStatus,
  type ContinuityViolation,
  type ContinuityViolationCode,
  type ContinuityExplanationKey,
  type IntentionalDivergence,
  type Operation,
  type RuntimeState,
  type StableId,
} from '@character-state-engine/contracts';
import {
  FATAL_STATUS_IDS,
  INCAPACITATING_STATUS_IDS,
} from './domain.js';

/** Версия правил: пишется в результат, чтобы флаги были воспроизводимы. */
export const GUARD_RULES_VERSION = '1.2.0';

/**
 * Списки-строки: один литерал минифицируется куда лучше массива строк, а в
 * index.js каждый килобайт на счету. Части склеиваются, потом режутся.
 */
function words(...parts: string[]): string[] {
  return parts.join('').split(' ').filter((word) => word.length > 0);
}

// Все списки — префиксы по НЕстеммированному токену: 'сказала'.startsWith('сказ').
const SPEECH_PREFIXES = words(
    'говор сказ произн шепч шепн шёпот шепот кричи крикн орет отвеч ответ ',
    'спрос спраш бормоч пробормот хмык усмех засмея смеет зовет позвал ',
    'окликн выдохн добав say says said ask asks asked whisper shout repl ',
    'answer mutter murmur call calls called laugh',
);
const ACTOR_ACTION_PREFIXES = words(
    'шагн шага вошл входит встал встае подош подход протян схват взял ',
    'берет поверн двинул кивн ударил вытащ подним поднял садит опустил ',
    'толкн обнял бежит побеж наклон выхват достал step steps stepped walk ',
    'walks walked enter enters entered grab grabs grabbed nod nods nodded ',
    'reach reaches reached stand stands stood turn turns turned',
);
const ITEM_USE_PREFIXES = words(
    'взял берет достал достае вытащ вынул выхват подним поднял сжал сжим ',
    'использ примен воткн вонз режет разрез срез отпер включ нацел навел ',
    'протян держ взмахн замахн ткнул перереза вскрыл вскрыв take takes ',
    'took draw draws drew pull pulls pulled use uses used raise raises ',
    'raised swing swings grip grips hold holds held cut cuts unlock ',
    'unlocks wield wields lift lifts lifted',
);
const MOVEMENT_PREFIXES = words(
    'пошл идут идет иду направ двинул вышл выход верну возвращ повел ',
    'ведет привед добра дошл прибы отправ въеха поеха уеха ушл уход спуст ',
    'подним перебра go goes went head heads headed walk walks walked ',
    'enter enters entered arriv return returns returned leave leaves left ',
    'ride rode drove move moves moved',
);
/**
 * Маркеры «это не происходит здесь и сейчас»: воспоминание, слух, догадка,
 * отрицание, разговор об утрате. При любом из них правило молчит — именно эти
 * случаи и составляют negative-набор golden'а.
 */
const SUPPRESSOR_PREFIXES = words(
    'помн вспомн вспом забы раньше прежде когда-то однажд был была было ',
    'были если мог могл хотел жаль потер утрат слом сгор пропа исчез ',
    'украл отдал никогда больше казал снил мечт представ приснил слух ',
    'говорят рассказыв истори мертв погиб умер похорон убит труп могил ',
    'память памят словно будто как-будто наверн кажет показал приви ',
    'призрак remember remembered recall recalls once used would wish lost ',
    'broken gone destroyed never dream rumor rumour story dead died grave ',
    'ghost seemed imagin if',
);
/** Отрицание/вопрос гасят правило целиком: спорная семантика — молчим. */
const NEGATION_TOKENS: ReadonlySet<string> = new Set([
  'не', 'нет', 'ни', 'без', 'no', 'not', 'never', 'without',
]);

const RU_ENDINGS = words(
    'ами ями ого его ему ому ыми ими ый ий ая яя ое ее ую юю ым им ых их ',
    'ей ой ом ем ах ях ам ям ов ев ы и а я у ю е о ь',
);

/** Усечение падежных окончаний — тот же приём, что в лексическом retrieval. */
export function guardStem(token: string): string {
  if (!/[а-яё]/.test(token)) {
    return token;
  }
  for (const ending of RU_ENDINGS) {
    if (
      token.length - ending.length >= 3 &&
      token.endsWith(ending)
    ) {
      return token.slice(0, token.length - ending.length);
    }
  }
  return token;
}

function tokenize(value: string): string[] {
  return value
    .toLocaleLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((token) => token.length > 0);
}

interface GuardSentence {
  text: string;
  offset: number;
  raw: string[];
  stems: string[];
}

export function splitSentences(text: string): GuardSentence[] {
  const result: GuardSentence[] = [];
  for (const match of text.matchAll(/[^.!?…\n]+[.!?…]*/gu)) {
    const value = match[0];
    if (value.trim().length === 0) {
      continue;
    }
    const raw = tokenize(value);
    if (raw.length === 0) {
      continue;
    }
    result.push({
      text: value.trim(),
      offset: match.index ?? 0,
      raw,
      stems: raw.map(guardStem),
    });
  }
  return result;
}

function hasPrefix(sentence: GuardSentence, prefixes: readonly string[]): boolean {
  return sentence.raw.some((token) =>
    prefixes.some((prefix) => token.startsWith(prefix)),
  );
}

function suppressed(sentence: GuardSentence): boolean {
  if (sentence.text.includes('?')) {
    return true;
  }
  if (sentence.raw.some((token) => NEGATION_TOKENS.has(token))) {
    return true;
  }
  return hasPrefix(sentence, SUPPRESSOR_PREFIXES);
}

/** Позиция вхождения последовательности стеммированных терминов, иначе -1. */
function matchTerms(sentence: GuardSentence, terms: readonly string[]): number {
  if (terms.length === 0) {
    return -1;
  }
  for (let index = 0; index + terms.length <= sentence.stems.length; index += 1) {
    let hit = true;
    for (let offset = 0; offset < terms.length; offset += 1) {
      if (sentence.stems[index + offset] !== terms[offset]) {
        hit = false;
        break;
      }
    }
    if (hit) {
      return index;
    }
  }
  return -1;
}

/** Термин годится, только если он различим: короткие обрывки дают шум. */
function usableTerms(value: string): string[] | null {
  const terms = tokenize(value).map(guardStem);
  if (terms.length === 0 || terms.every((term) => term.length < 3)) {
    return null;
  }
  return terms;
}

interface GuardEntry {
  id: StableId;
  terms: string[];
  refs: string[];
  explanation_key: ContinuityExplanationKey;
}

export interface GuardLexicon {
  rules_version: typeof GUARD_RULES_VERSION;
  revision: number;
  /** Акторы, которые не могут говорить/действовать в этой сцене. */
  absentActors: GuardEntry[];
  /** Предметы, ушедшие из инвентаря и не вернувшиеся. */
  goneItems: GuardEntry[];
  /** Известные локации, отличные от текущей. */
  otherLocations: GuardEntry[];
}

export interface GuardLexiconSource {
  head: { revision: number; state: RuntimeState };
  /** История коммитов: откуда берутся ушедшие предметы и прошлые локации. */
  records?: readonly { operations: Operation[]; status?: CommitStatus }[];
  /** Отображаемые имена и алиасы известных акторов. */
  actorNames?: Readonly<Record<StableId, readonly string[]>>;
  /** Человеческие названия локаций (кампания); в соло обычно пусто. */
  locationNames?: Readonly<Record<StableId, string>>;
}

/**
 * Кэш держится за ОБЪЕКТ head-состояния, а не за строковый ключ: два разных
 * чата легко совпадают по ревизии и размеру истории, и общий строковый ключ
 * выдал бы чужой лексикон. Промах здесь стоит одной дешёвой пересборки,
 * ложное попадание — неверного флага.
 */
let lexiconCache = new WeakMap<
  object,
  { key: string; lexicon: GuardLexicon }
>();

function cacheKey(source: GuardLexiconSource): string {
  return [
    GUARD_RULES_VERSION,
    source.head.revision,
    source.records?.length ?? 0,
    Object.keys(source.actorNames ?? {}).length,
    Object.keys(source.locationNames ?? {}).length,
  ].join(':');
}

/**
 * Лексикон строится лениво и кэшируется по ревизии head: один и тот же ход не
 * пересобирает словарь, а новая ревизия получает свежий.
 */
export function buildGuardLexicon(source: GuardLexiconSource): GuardLexicon {
  const key = cacheKey(source);
  const cached = lexiconCache.get(source.head.state);
  if (cached && cached.key === key) {
    return cached.lexicon;
  }
  const lexicon = computeGuardLexicon(source);
  lexiconCache.set(source.head.state, { key, lexicon });
  return lexicon;
}

/** Только для тестов: сбросить ленивый кэш. */
export function resetGuardLexiconCache(): void {
  lexiconCache = new WeakMap();
}

function computeGuardLexicon(source: GuardLexiconSource): GuardLexicon {
  const state = source.head.state;
  const presentIds = new Set(state.scene.present_character_ids);
  const statusIds = new Set(state.statuses.map((status) => status.status_id));

  const absentActors: GuardEntry[] = [];
  for (const [actorId, names] of Object.entries(source.actorNames ?? {})) {
    const incapacitating = [...statusIds].filter(
      (statusId) =>
        actorId === state.character_id &&
        INCAPACITATING_STATUS_IDS.has(statusId),
    );
    const absent = !presentIds.has(actorId);
    if (incapacitating.length === 0 && !absent) {
      continue;
    }
    const fatal = incapacitating.some((statusId) =>
      FATAL_STATUS_IDS.has(statusId),
    );
    for (const name of names) {
      const terms = usableTerms(name);
      if (!terms) {
        continue;
      }
      absentActors.push({
        id: actorId,
        terms,
        refs:
          incapacitating.length > 0
            ? [canonicalPointer('statuses')]
            : [canonicalPointer('scene', 'present_character_ids')],
        explanation_key: fatal
          ? 'continuity.absent_actor_acts.dead'
          : incapacitating.length > 0
            ? 'continuity.absent_actor_acts'
            : 'continuity.absent_actor_acts.departed',
      });
    }
  }

  const itemNames = new Map<StableId, string>();
  const removedItemIds = new Set<StableId>();
  const rolledBackItems = new Map<StableId, string>();
  const seenLocationIds = new Set<StableId>();
  for (const record of source.records ?? []) {
    if (record.status === 'superseded') {
      // Rollback restores a checkpoint, so it emits no remove_item operation.
      for (const operation of record.operations) {
        if (operation.op === 'add_item') {
          rolledBackItems.set(operation.payload.item_id, operation.payload.name);
        }
      }
      continue;
    }
    if (record.status === 'rejected') {
      continue;
    }
    for (const operation of record.operations) {
      if (operation.op === 'add_item') {
        itemNames.set(operation.payload.item_id, operation.payload.name);
        removedItemIds.delete(operation.payload.item_id);
      } else if (operation.op === 'remove_item') {
        removedItemIds.add(operation.payload.item_id);
      } else if (operation.op === 'set_location') {
        seenLocationIds.add(operation.payload.location_id);
      }
    }
  }
  const heldItemIds = new Set(state.inventory.map((item) => item.item_id));
  const goneItems: GuardEntry[] = [];
  const missingItemIds = new Set([...removedItemIds, ...rolledBackItems.keys()]);
  for (const itemId of missingItemIds) {
    // Предмет вернулся в инвентарь — сверять нечего.
    if (heldItemIds.has(itemId)) {
      continue;
    }
    const terms = usableTerms(itemNames.get(itemId) ?? rolledBackItems.get(itemId) ?? '');
    if (!terms) {
      continue;
    }
    goneItems.push({
      id: itemId,
      terms,
      refs: [canonicalPointer('inventory')],
      explanation_key: 'continuity.missing_item_used',
    });
  }

  const otherLocations: GuardEntry[] = [];
  const locationIds = new Set<StableId>([
    ...seenLocationIds,
    ...Object.keys(source.locationNames ?? {}),
  ]);
  for (const locationId of locationIds) {
    if (locationId === state.scene.location_id) {
      continue;
    }
    const label = source.locationNames?.[locationId] ?? locationId;
    const terms = usableTerms(label.replace(/_/g, ' '));
    if (!terms) {
      continue;
    }
    otherLocations.push({
      id: locationId,
      terms,
      refs: [canonicalPointer('scene', 'location_id')],
      explanation_key: 'continuity.location_contradiction',
    });
  }

  return {
    rules_version: GUARD_RULES_VERSION,
    revision: source.head.revision,
    absentActors: sortEntries(absentActors),
    goneItems: sortEntries(goneItems),
    otherLocations: sortEntries(otherLocations),
  };
}

function sortEntries(entries: GuardEntry[]): GuardEntry[] {
  return entries.sort((left, right) =>
    left.id === right.id
      ? left.terms.join(' ').localeCompare(right.terms.join(' '))
      : left.id.localeCompare(right.id),
  );
}

export interface ContinuityCheckOptions {
  /** Сообщение, к которому привязывается флаг (jump-to-source). */
  messageId: StableId;
  /** 1.8 campaign-derived, read-only beliefs of the focal actor. */
  intentionalDivergences?: readonly IntentionalDivergence[];
}

export type SemanticContinuityCheck = (input: {
  draftText: string;
  messageId: StableId;
  state: Readonly<RuntimeState>;
  epistemic?: readonly IntentionalDivergence[];
  lexicalFlags: readonly ContinuityViolation[];
}) => readonly ContinuityViolation[] | Promise<readonly ContinuityViolation[]>;

interface Hit {
  code: ContinuityViolationCode;
  entry: GuardEntry;
  sentence: GuardSentence;
  position: number;
}

const CLAIM_STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'is', 'of', 'the', 'to',
  'а', 'в', 'и', 'из', 'к', 'на', 'не', 'но', 'о', 'с', 'что', 'это',
]);

function claimTerms(value: string): string[] {
  return [
    ...new Set(
      tokenize(value)
        .filter((token) => !CLAIM_STOP_WORDS.has(token))
        .map(guardStem)
        .filter((term) => term.length >= 3),
    ),
  ];
}

function matchClaim(
  sentence: GuardSentence,
  proposition: string,
  minimumRatio = 0.6,
): number {
  const terms = claimTerms(proposition);
  if (terms.length === 0) return -1;
  const positions = terms
    .map((term) => sentence.stems.indexOf(term))
    .filter((position) => position >= 0);
  const required = terms.length === 1
    ? 1
    : Math.max(2, Math.ceil(terms.length * minimumRatio));
  return positions.length >= required ? Math.min(...positions) : -1;
}

/**
 * Сверка текста ответа с каноном. Тот же текст + тот же head → тот же список
 * (сортировка по code, затем по смещению в тексте).
 */
export function checkContinuity(
  text: string,
  head: { revision: number; state: RuntimeState },
  lexicon: GuardLexicon,
  options: ContinuityCheckOptions,
): ContinuityViolation[] {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return [];
  }
  const sentences = splitSentences(text);
  const hits: Hit[] = [];
  const heldItemIds = new Set(head.state.inventory.map((item) => item.item_id));
  const presentIds = new Set(head.state.scene.present_character_ids);
  const statusIds = new Set(
    head.state.statuses.map((status) => status.status_id),
  );

  for (const sentence of sentences) {
    if (suppressed(sentence)) {
      continue;
    }
    for (const divergence of options.intentionalDivergences ?? []) {
      if (
        divergence.epistemic_status !== 'false_belief' ||
        !divergence.canonical_proposition
      ) {
        continue;
      }
      const truthPosition = matchClaim(
        sentence,
        divergence.canonical_proposition,
      );
      const beliefPosition = matchClaim(
        sentence,
        divergence.believed_proposition,
        0.8,
      );
      if (truthPosition >= 0 && beliefPosition < 0) {
        hits.push({
          code: 'PREMATURE_REVELATION',
          entry: {
            id: divergence.belief_id,
            terms: claimTerms(divergence.canonical_proposition),
            // Runtime and campaign state intentionally remain separate. The
            // scene pointer is the stable runtime anchor for the current prose.
            refs: [canonicalPointer('scene')],
            explanation_key: 'continuity.premature_revelation',
          },
          sentence,
          position: truthPosition,
        });
      }
    }
    const speaks =
      hasPrefix(sentence, SPEECH_PREFIXES) ||
      hasPrefix(sentence, ACTOR_ACTION_PREFIXES);
    const uses = hasPrefix(sentence, ITEM_USE_PREFIXES);
    const moves = hasPrefix(sentence, MOVEMENT_PREFIXES);

    if (speaks) {
      for (const entry of lexicon.absentActors) {
        // Повторная сверка с head: устаревший лексикон не создаёт флаг.
        const stillFlagged =
          !presentIds.has(entry.id) ||
          (entry.id === head.state.character_id &&
            [...statusIds].some((statusId) =>
              INCAPACITATING_STATUS_IDS.has(statusId),
            ));
        if (!stillFlagged) {
          continue;
        }
        const position = matchTerms(sentence, entry.terms);
        if (position >= 0) {
          hits.push({ code: 'ABSENT_ACTOR_ACTS', entry, sentence, position });
        }
      }
    }

    if (uses) {
      for (const entry of lexicon.goneItems) {
        if (heldItemIds.has(entry.id)) {
          continue;
        }
        const position = matchTerms(sentence, entry.terms);
        if (position >= 0) {
          hits.push({ code: 'MISSING_ITEM_USED', entry, sentence, position });
        }
      }
    }

    // Перемещение в этом же предложении — это законный переход, а не разрыв.
    if (!moves) {
      for (const entry of lexicon.otherLocations) {
        if (entry.id === head.state.scene.location_id) {
          continue;
        }
        const position = matchTerms(sentence, entry.terms);
        if (position > 0 && isPresenceMarker(sentence.raw[position - 1])) {
          hits.push({
            code: 'LOCATION_CONTRADICTION',
            entry,
            sentence,
            position,
          });
        }
      }
    }
  }

  return toViolations(hits, options);
}

/** Run an optional verifier after the lexical guard, keeping lexical flags first. */
export async function checkContinuityAsync(
  text: string,
  head: { revision: number; state: RuntimeState },
  lexicon: GuardLexicon,
  options: ContinuityCheckOptions & { semanticCheck?: SemanticContinuityCheck },
): Promise<ContinuityViolation[]> {
  const lexicalFlags = checkContinuity(text, head, lexicon, options);
  const { semanticCheck, intentionalDivergences, messageId } = options;
  if (!semanticCheck || typeof text !== 'string' || !text.trim()) return lexicalFlags;

  const candidates = await semanticCheck({
    draftText: text,
    messageId,
    state: head.state,
    ...(intentionalDivergences ? { epistemic: intentionalDivergences } : {}),
    lexicalFlags,
  });
  const semanticFlags = sanitizeContinuityViolations(candidates, {
    state: head.state,
    trustedMessageIds: [messageId],
    fallbackMessageId: messageId,
  });
  const key = (flag: ContinuityViolation) => JSON.stringify([flag.code, [...flag.canonical_refs].sort()]);
  const seen = new Set(lexicalFlags.map(key));
  const merged = [...lexicalFlags];
  for (const flag of semanticFlags) {
    if (merged.length >= CONTINUITY_VIOLATIONS_MAX) break;
    const identity = key(flag);
    if (seen.has(identity)) continue;
    seen.add(identity);
    merged.push(flag);
  }
  return merged;
}

const PRESENCE_MARKERS: ReadonlySet<string> = new Set([
  'в', 'во', 'на', 'здесь', 'тут', 'in', 'at', 'inside', 'here',
]);

function isPresenceMarker(token: string | undefined): boolean {
  return token !== undefined && PRESENCE_MARKERS.has(token);
}

function toViolations(
  hits: Hit[],
  options: ContinuityCheckOptions,
): ContinuityViolation[] {
  const ordered = hits.sort((left, right) => {
    if (left.code !== right.code) {
      return left.code.localeCompare(right.code);
    }
    if (left.sentence.offset !== right.sentence.offset) {
      return left.sentence.offset - right.sentence.offset;
    }
    return left.position - right.position;
  });
  const seen = new Set<string>();
  const violations: ContinuityViolation[] = [];
  for (const hit of ordered) {
    const key = `${hit.code}:${hit.entry.id}:${hit.sentence.offset}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    violations.push({
      code: hit.code,
      detected_by: 'deterministic',
      evidence_message_ids: [options.messageId],
      canonical_refs: [...hit.entry.refs],
      quote: hit.sentence.text.slice(0, 120),
      confidence: 1,
      explanation_key: hit.entry.explanation_key,
    });
    if (violations.length >= CONTINUITY_VIOLATIONS_MAX) {
      break;
    }
  }
  return violations;
}
