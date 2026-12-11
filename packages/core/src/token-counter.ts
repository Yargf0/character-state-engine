import type { TokenCounter } from './prompt-packer.js';

/** Conservative emergency estimator. Non-ASCII text costs its UTF-8 bytes. */
export function approximateTokenCount(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(new TextEncoder().encode(text).byteLength / 3));
}

export function createTokenCounter(
  exactCount?: ((text: string) => Promise<number>) | null,
  source = 'provided_tokenizer',
): TokenCounter {
  const count = exactCount
    ? async (text: string) => Math.max(0, Math.ceil(await exactCount(text)))
    : async (text: string) => approximateTokenCount(text);
  return {
    accuracy: exactCount ? 'exact' : 'approximate',
    source: exactCount ? source : 'utf8_conservative_fallback',
    count,
    truncate: async (text, limit) => {
      if (limit <= 0 || !text) return '';
      let low = 0;
      let high = text.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if ((await count(text.slice(0, middle))) <= limit) low = middle;
        else high = middle - 1;
      }
      return text.slice(0, low);
    },
  };
}
