import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      '**/vite.config.{mjs,js,ts,mts}',
      '**/vitest.config.{mjs,js,ts,mts}',
      // apps/api runs its own Vitest from its own node_modules (nx test api).
      '!apps/api/**',
    ],
  },
});
