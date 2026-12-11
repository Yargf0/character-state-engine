import {
  TRACKER_CONTRACT_VERSION,
  TRACKER_TRIGGER_VERSION,
  type CampaignTracker,
  type JsonValue,
  type ObservedEvent,
  type TrackerPatchOperation,
  type TrackerTemplate,
  type TrackerTrigger,
  type TrackerTriggerEvaluation,
  type TrackerTriggerPredicate,
} from '@character-state-engine/contracts';
import { validateJsonSchema, type SchemaValidationError } from './schema-validator.js';
import { deepClone, sha256, stableStringify } from './utils.js';

export class TrackerValidationError extends Error {
  constructor(
    readonly code: string,
    readonly path: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'TrackerValidationError';
  }
}

function decodePointer(path: string): string[] {
  if (path === '') return [];
  if (!path.startsWith('/')) {
    throw new TrackerValidationError('TRACKER_PATCH_PATH_INVALID', path, 'JSON Pointer must start with /.');
  }
  if (/~(?![01])/u.test(path)) {
    throw new TrackerValidationError('TRACKER_PATCH_PATH_INVALID', path, 'JSON Pointer contains an invalid escape.');
  }
  const parts = path.slice(1).split('/').map((part) =>
    part.replace(/~1/g, '/').replace(/~0/g, '~'),
  );
  if (parts.some((part) => ['__proto__', 'prototype', 'constructor'].includes(part))) {
    throw new TrackerValidationError('TRACKER_PATCH_PATH_FORBIDDEN', path, 'Prototype paths are forbidden.');
  }
  return parts;
}

function pointerValue(root: unknown, path: string): unknown {
  let current = root;
  for (const part of decodePointer(path)) {
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
    } else if (current !== null && typeof current === 'object') {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

function sameValue(left: unknown, right: unknown): boolean {
  return stableStringify(left) === stableStringify(right);
}

export function applyTrackerPatch(
  source: JsonValue,
  patch: readonly TrackerPatchOperation[],
): JsonValue {
  let root = deepClone(source);
  if (patch.length > 128) {
    throw new TrackerValidationError('TRACKER_PATCH_TOO_LARGE', '$.patch', 'A patch may contain at most 128 operations.');
  }
  for (const [index, operation] of patch.entries()) {
    if (!['test', 'add', 'replace', 'remove'].includes(operation.op)) {
      throw new TrackerValidationError('TRACKER_PATCH_OPERATION_FORBIDDEN', `$.patch[${index}]`, 'Patch operation is not allowed.');
    }
    if (
      operation.op !== 'remove' &&
      !Object.prototype.hasOwnProperty.call(operation, 'value')
    ) {
      throw new TrackerValidationError('TRACKER_PATCH_VALUE_MISSING', `$.patch[${index}]`, 'Patch operation value is required.');
    }
    const parts = decodePointer(operation.path);
    if (operation.op === 'test') {
      if (!sameValue(pointerValue(root, operation.path), operation.value)) {
        throw new TrackerValidationError('TRACKER_PATCH_TEST_FAILED', `$.patch[${index}]`, 'Patch test operation failed.');
      }
      continue;
    }
    if (parts.length === 0) {
      if (operation.op === 'remove') {
        throw new TrackerValidationError('TRACKER_PATCH_ROOT_REMOVE_FORBIDDEN', `$.patch[${index}]`, 'Tracker data root cannot be removed.');
      }
      root = deepClone(operation.value);
      continue;
    }
    let parent: unknown = root;
    for (const part of parts.slice(0, -1)) {
      if (Array.isArray(parent)) {
        parent = parent[Number(part)];
      } else if (parent !== null && typeof parent === 'object') {
        parent = (parent as Record<string, unknown>)[part];
      } else {
        parent = undefined;
      }
      if (parent === undefined) {
        throw new TrackerValidationError('TRACKER_PATCH_PARENT_MISSING', `$.patch[${index}]`, 'Patch parent path does not exist.');
      }
    }
    const leaf = parts.at(-1)!;
    if (Array.isArray(parent)) {
      const array = parent as JsonValue[];
      const position = leaf === '-' ? array.length : Number(leaf);
      if (!Number.isInteger(position) || position < 0 || position > array.length) {
        throw new TrackerValidationError('TRACKER_PATCH_INDEX_INVALID', `$.patch[${index}]`, 'Array index is invalid.');
      }
      if (operation.op === 'add') array.splice(position, 0, deepClone(operation.value));
      else if (operation.op === 'replace') {
        if (position >= array.length) throw new TrackerValidationError('TRACKER_PATCH_TARGET_MISSING', `$.patch[${index}]`, 'Replace target does not exist.');
        array[position] = deepClone(operation.value);
      } else {
        if (position >= array.length) throw new TrackerValidationError('TRACKER_PATCH_TARGET_MISSING', `$.patch[${index}]`, 'Remove target does not exist.');
        array.splice(position, 1);
      }
    } else if (parent !== null && typeof parent === 'object') {
      const object = parent as Record<string, JsonValue>;
      if (operation.op === 'replace' && !(leaf in object)) {
        throw new TrackerValidationError('TRACKER_PATCH_TARGET_MISSING', `$.patch[${index}]`, 'Replace target does not exist.');
      }
      if (operation.op === 'remove') {
        if (!(leaf in object)) throw new TrackerValidationError('TRACKER_PATCH_TARGET_MISSING', `$.patch[${index}]`, 'Remove target does not exist.');
        delete object[leaf];
      } else {
        object[leaf] = deepClone(operation.value);
      }
    } else {
      throw new TrackerValidationError('TRACKER_PATCH_PARENT_INVALID', `$.patch[${index}]`, 'Patch parent is not a container.');
    }
  }
  return root;
}

const SUPPORTED_SCHEMA_KEYWORDS = new Set([
  '$schema', '$id', '$defs', '$ref',
  'title', 'description', 'default', 'examples', 'readOnly', 'writeOnly',
  'type', 'const', 'enum', 'anyOf', 'oneOf', 'allOf',
  'minLength', 'maxLength', 'pattern', 'minimum', 'maximum',
  'minItems', 'maxItems', 'uniqueItems', 'items',
  'minProperties', 'maxProperties', 'properties', 'required',
  'additionalProperties',
]);

function inspectTemplateNode(value: unknown, depth = 0): void {
  if (depth > 16) throw new TrackerValidationError('TRACKER_SCHEMA_TOO_DEEP', '$.schema', 'Tracker schema exceeds 16 levels.');
  if (typeof value === 'boolean') return;
  if (value === null || typeof value !== 'object') return;
  const schema = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(schema)) {
    if (!SUPPORTED_SCHEMA_KEYWORDS.has(key)) {
      throw new TrackerValidationError(
        'TRACKER_SCHEMA_KEYWORD_UNSUPPORTED',
        `$.schema.${key}`,
        `${key} is not supported by the CE safe schema subset.`,
      );
    }
    if (key === '$ref' && (typeof child !== 'string' || !child.startsWith('#/'))) {
      throw new TrackerValidationError('TRACKER_SCHEMA_REMOTE_REF_FORBIDDEN', '$.schema.$ref', 'Only local $ref values are allowed.');
    }
    if (key === 'pattern' && typeof child === 'string') {
      if (
        child.length > 256 ||
        child.includes('(?') ||
        /\\[1-9]/u.test(child)
      ) {
        throw new TrackerValidationError(
          'TRACKER_SCHEMA_PATTERN_UNSAFE',
          '$.schema.pattern',
          'Tracker patterns must be short and cannot use lookarounds, named groups, or backreferences.',
        );
      }
      try {
        new RegExp(child, 'u');
      } catch {
        throw new TrackerValidationError('TRACKER_SCHEMA_PATTERN_INVALID', '$.schema.pattern', 'Tracker pattern is invalid.');
      }
    }
    if (['anyOf', 'oneOf', 'allOf'].includes(key)) {
      if (!Array.isArray(child)) {
        throw new TrackerValidationError('TRACKER_SCHEMA_SHAPE_INVALID', `$.schema.${key}`, `${key} must be an array.`);
      }
      child.forEach((candidate) => inspectTemplateNode(candidate, depth + 1));
    } else if (key === 'properties' || key === '$defs') {
      if (!child || typeof child !== 'object' || Array.isArray(child)) {
        throw new TrackerValidationError('TRACKER_SCHEMA_SHAPE_INVALID', `$.schema.${key}`, `${key} must be an object.`);
      }
      Object.values(child as Record<string, unknown>).forEach((candidate) =>
        inspectTemplateNode(candidate, depth + 1),
      );
    } else if (key === 'items' || (key === 'additionalProperties' && typeof child === 'object')) {
      inspectTemplateNode(child, depth + 1);
    }
  }
}

export async function validateTrackerTemplate(
  template: TrackerTemplate,
): Promise<SchemaValidationError[]> {
  if (template.contract_version !== TRACKER_CONTRACT_VERSION) {
    return [{ keyword: 'contract_version', path: '$.contract_version', message: 'unsupported tracker contract version' }];
  }
  if (!template.name.trim() || template.name.length > 160) {
    return [{ keyword: 'name', path: '$.name', message: 'tracker template name must contain 1-160 characters' }];
  }
  if (
    typeof template.schema === 'object' &&
    template.schema !== null &&
    '$schema' in template.schema &&
    template.schema.$schema !== 'https://json-schema.org/draft/2020-12/schema'
  ) {
    return [{ keyword: '$schema', path: '$.schema.$schema', message: 'only JSON Schema 2020-12 is supported' }];
  }
  if (!Array.isArray(template.prompt_fields) || template.prompt_fields.length > 32) {
    return [{ keyword: 'maxItems', path: '$.prompt_fields', message: 'at most 32 prompt fields are allowed' }];
  }
  const promptPaths = new Set<string>();
  for (const [index, field] of template.prompt_fields.entries()) {
    if (
      !field ||
      typeof field.path !== 'string' ||
      field.path.length > 256 ||
      typeof field.label !== 'string' ||
      !field.label.trim() ||
      field.label.length > 80
    ) {
      return [{ keyword: 'prompt_field', path: `$.prompt_fields[${index}]`, message: 'prompt field path or label is invalid' }];
    }
    decodePointer(field.path);
    if (promptPaths.has(field.path)) {
      return [{ keyword: 'uniqueItems', path: `$.prompt_fields[${index}].path`, message: 'prompt field paths must be unique' }];
    }
    promptPaths.add(field.path);
  }
  const serialized = stableStringify(template.schema);
  if (serialized.length > 65_536) {
    return [{ keyword: 'maxLength', path: '$.schema', message: 'tracker schema exceeds 64 KiB' }];
  }
  inspectTemplateNode(template.schema);
  const actualHash = await sha256(template.schema);
  return actualHash === template.schema_hash
    ? []
    : [{ keyword: 'schema_hash', path: '$.schema_hash', message: 'schema hash does not match schema' }];
}

export function validateTrackerInstance(
  template: TrackerTemplate,
  tracker: CampaignTracker,
): SchemaValidationError[] {
  if (tracker.template_id !== template.template_id) {
    return [{ keyword: 'template_id', path: '$.template_id', message: 'tracker uses a different template' }];
  }
  if (stableStringify(tracker.data).length > 262_144) {
    return [{ keyword: 'maxLength', path: '$.data', message: 'tracker data exceeds 256 KiB' }];
  }
  return validateJsonSchema(template.schema, tracker.data);
}

export function trackerPredicateMatches(
  value: JsonValue,
  predicate: TrackerTriggerPredicate,
): boolean {
  const actual = pointerValue(value, predicate.path);
  switch (predicate.comparison) {
    case 'eq': return sameValue(actual, predicate.value);
    case 'ne': return !sameValue(actual, predicate.value);
    case 'lt': return typeof actual === 'number' && typeof predicate.value === 'number' && actual < predicate.value;
    case 'lte': return typeof actual === 'number' && typeof predicate.value === 'number' && actual <= predicate.value;
    case 'gt': return typeof actual === 'number' && typeof predicate.value === 'number' && actual > predicate.value;
    case 'gte': return typeof actual === 'number' && typeof predicate.value === 'number' && actual >= predicate.value;
    case 'contains': return typeof actual === 'string'
      ? actual.includes(String(predicate.value))
      : Array.isArray(actual) && actual.some((item) => sameValue(item, predicate.value));
    case 'in': return Array.isArray(predicate.value) && predicate.value.some((item) => sameValue(actual, item));
  }
}

export function normalizeTrackerTrigger(trigger: TrackerTrigger): TrackerTrigger {
  return {
    ...deepClone(trigger),
    trigger_version: TRACKER_TRIGGER_VERSION,
    clock: trigger.clock ?? 'real_utc',
    event_predicates: deepClone(trigger.event_predicates ?? []),
    once: trigger.once ?? false,
    cooldown_events: Math.max(0, Math.round(trigger.cooldown_events ?? 0)),
    max_fires:
      trigger.max_fires === null || trigger.max_fires === undefined
        ? null
        : Math.max(1, Math.round(trigger.max_fires)),
    fire_count: Math.max(0, Math.round(trigger.fire_count ?? 0)),
    last_fired_event_id: trigger.last_fired_event_id ?? null,
    last_evaluated_at: trigger.last_evaluated_at ?? null,
  };
}

export async function evaluateTrackerTrigger(
  source: TrackerTrigger,
  tracker: CampaignTracker,
  input: {
    event?: ObservedEvent;
    now?: string;
    events_since_last_fire?: number;
  } = {},
): Promise<TrackerTriggerEvaluation> {
  const trigger = normalizeTrackerTrigger(source);
  const maxFires = trigger.max_fires ?? null;
  const reasons: string[] = [];
  const inspected: string[] = [];
  const predicateResults: NonNullable<TrackerTriggerEvaluation['predicate_results']> = [];
  if (!trigger.enabled) reasons.push('TRIGGER_DISABLED');
  if (trigger.once && (trigger.fire_count ?? 0) > 0) reasons.push('TRIGGER_ONCE_ALREADY_FIRED');
  if (maxFires !== null && (trigger.fire_count ?? 0) >= maxFires) {
    reasons.push('TRIGGER_MAX_FIRES_REACHED');
  }
  if (
    (trigger.cooldown_events ?? 0) > 0 &&
    (input.events_since_last_fire ?? Number.POSITIVE_INFINITY) < (trigger.cooldown_events ?? 0)
  ) reasons.push('TRIGGER_COOLDOWN_ACTIVE');
  for (const predicate of trigger.predicates) {
    inspected.push(`tracker:${predicate.path}`);
    const matched = trackerPredicateMatches(tracker.data, predicate);
    predicateResults.push({
      source: 'tracker', path: predicate.path, matched,
      reason_code: matched ? null : 'TRACKER_PREDICATE_MISMATCH',
    });
    if (!matched) reasons.push('TRACKER_PREDICATE_MISMATCH');
  }
  let triggerKey: string | null = null;
  if (trigger.kind === 'event') {
    const event = input.event;
    if (!event) reasons.push('TRIGGER_EVENT_MISSING');
    else {
      if (trigger.event_type !== event.event_type) reasons.push('TRIGGER_EVENT_TYPE_MISMATCH');
      const projection: JsonValue = {
        event_type: event.event_type,
        actor_id: event.actor_id,
        target_ids: [...event.target_ids],
        participant_ids: [...event.participant_ids],
        witness_ids: [...event.witness_ids],
        secrecy: event.secrecy,
        scope: {
          scene_id: event.scope.scene_id,
          character_instance_ids: [...event.scope.character_instance_ids],
        },
      };
      for (const predicate of trigger.event_predicates ?? []) {
        inspected.push(`event:${predicate.path}`);
        const matched = trackerPredicateMatches(projection, predicate);
        predicateResults.push({
          source: 'event', path: predicate.path, matched,
          reason_code: matched ? null : 'EVENT_PREDICATE_MISMATCH',
        });
        if (!matched) reasons.push('EVENT_PREDICATE_MISMATCH');
      }
      triggerKey = await sha256({ trigger_id: trigger.trigger_id, event_id: event.event_id });
      if (trigger.last_fired_key === triggerKey) reasons.push('TRIGGER_EVENT_ALREADY_PROPOSED');
    }
  } else if (trigger.kind === 'time') {
    const now = input.now ?? new Date().toISOString();
    if (!trigger.due_at || trigger.due_at > now) reasons.push('TRIGGER_NOT_DUE');
    if (trigger.due_at) {
      triggerKey = await sha256({
        trigger_id: trigger.trigger_id,
        due_at: trigger.due_at,
        clock: trigger.clock,
      });
      if (trigger.last_fired_key === triggerKey) reasons.push('TRIGGER_TIME_ALREADY_PROPOSED');
    }
  } else {
    triggerKey = await sha256({ trigger_id: trigger.trigger_id, manual: true });
  }
  return {
    matched: reasons.length === 0,
    reason_codes: [...new Set(reasons)],
    inspected_paths: [...new Set(inspected)],
    trigger_key: triggerKey,
    predicate_results: predicateResults,
  };
}
