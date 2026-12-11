import { expect, it } from 'vitest';
import { characterFixture, relationshipFixture, stateFixture } from '../test/fixtures.js';
import { projectPromptBlocks } from './prompt-projection.js';
import { renderPromptState } from './prompt.js';

it('keeps the chat language instruction in the canonical prompt and its minimum projection', () => {
  const prompt = renderPromptState(
    characterFixture(),
    stateFixture(),
    {},
    relationshipFixture(),
  );
  const instruction = 'Internal state. Reply in the chat language.';

  expect(prompt.text).toContain(`\n${instruction}\n`);
  expect(projectPromptBlocks(prompt.blocks).find((block) => block.id === 'continuity')?.rows)
    .toContainEqual({ kind: 'instruction', labelKey: null, value: instruction, minimum: true });
});
