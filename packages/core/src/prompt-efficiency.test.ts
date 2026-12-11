import { describe, expect, it } from 'vitest';
import { approximateTokenCount } from './token-counter.js';
import { formatPromptValue } from './prompt.js';

describe('NL prompt serialization', () => {
  it('uses at least 10% fewer estimated tokens than JSON fixtures', () => {
    const fixtures = [
      { display_name: 'Alice', role: 'autonomous_character', age: 27 },
      { defense: 'controlled_distance', need: 'agency', attachment_style: 'cautious_but_warm' },
      { current_situation: 'A long conversation in the observatory', unresolved_question: 'Who moved the compass?' },
      { id: 'arc_trust', phase: 'testing_boundaries', next_pressure: 'public_choice' },
    ];
    const reductions = fixtures.map((fixture) => {
      const legacy = approximateTokenCount(JSON.stringify(fixture));
      const natural = approximateTokenCount(formatPromptValue(fixture));
      return 1 - natural / legacy;
    }).sort((left, right) => left - right);
    const median = reductions[Math.floor(reductions.length / 2)]!;
    expect(Math.round(median * 1_000)).toBeGreaterThanOrEqual(100);
  });

  it('is deterministic and contains no JSON object dump', () => {
    const left = formatPromptValue({ z_key: 2, a_key: ['one', 'two'] });
    const right = formatPromptValue({ a_key: ['one', 'two'], z_key: 2 });
    expect(left).toBe(right);
    expect(left).not.toContain('{');
    expect(left).not.toContain('"');
  });
});
