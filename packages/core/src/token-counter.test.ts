import { describe, expect, it, vi } from 'vitest';
import { createTokenCounter } from './token-counter.js';

describe('TokenCounter', () => {
  it('labels a supplied tokenizer as exact', async () => {
    const host = vi.fn(async (text: string) => text.split(/\s+/u).filter(Boolean).length);
    const counter = createTokenCounter(host, 'host.tokenizer');
    expect(counter.accuracy).toBe('exact');
    expect(counter.source).toBe('host.tokenizer');
    expect(await counter.count('один два три')).toBe(3);
    expect(host).toHaveBeenCalled();
  });

  it('uses a conservative UTF-8 fallback and labels it approximate', async () => {
    const counter = createTokenCounter();
    expect(counter.accuracy).toBe('approximate');
    expect(counter.source).toBe('utf8_conservative_fallback');
    expect(await counter.count('Привет, мир')).toBeGreaterThan(3);
    const truncated = await counter.truncate('Очень длинная русская строка', 4);
    expect(await counter.count(truncated)).toBeLessThanOrEqual(4);
  });
});
