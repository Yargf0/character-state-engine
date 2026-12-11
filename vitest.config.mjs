import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@character-state-engine/contracts': fileURLToPath(new URL('./packages/contracts/src/index.ts', import.meta.url)),
      '@character-state-engine/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['examples/**/*.test.ts', 'packages/*/src/**/*.test.ts'],
  },
});
