import type { JsonValue, StableId } from '@character-state-engine/contracts';

export function deepClone<T>(value: T): T {
  return structuredClone(value);
}

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

export async function sha256(value: unknown): Promise<string> {
  const input = new TextEncoder().encode(stableStringify(value));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export function stableId(prefix: string, source: string): StableId {
  const normalized = `${prefix}_${source}`
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^([^a-z])/, 'x_$1')
    .replace(/_+$/, '');
  const candidate = normalized.length >= 3 ? normalized : `${prefix}_id`;
  if (candidate.length <= 64) {
    return candidate;
  }
  let hash = 0x811c9dc5;
  for (let index = 0; index < candidate.length; index += 1) {
    hash = Math.imul(hash ^ candidate.charCodeAt(index), 0x01000193);
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, '0');
  return `${candidate.slice(0, 55).replace(/_+$/, '')}_${suffix}`;
}

/** Preserves existing ASCII IDs while preventing lossy collisions for Unicode domain values. */
export function stableUnicodeId(prefix: string, source: string): StableId {
  const normalizedSource = source.normalize('NFKC').toLowerCase();
  if (/^[\x00-\x7f]*$/u.test(normalizedSource)) return stableId(prefix, normalizedSource);
  let hash = 0x811c9dc5;
  for (let index = 0; index < normalizedSource.length; index += 1) {
    hash = Math.imul(hash ^ normalizedSource.charCodeAt(index), 0x01000193);
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, '0');
  const asciiHint = normalizedSource.replace(/[^a-z0-9]+/gu, '_').replace(/^_+|_+$/gu, '');
  return stableId(prefix, `${asciiHint || 'unicode'}_${suffix}`);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || ['string', 'boolean'].includes(typeof value)) {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

export function assertNever(value: never): never {
  throw new Error(`Unsupported operation: ${JSON.stringify(value)}`);
}
