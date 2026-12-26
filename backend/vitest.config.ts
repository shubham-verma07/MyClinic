import { defineConfig } from 'vitest/config';
import { testEnv } from './test/env.js';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['src/**/*.spec.ts'], setupFiles: ['reflect-metadata'] } },
      {
        test: {
          name: 'integration',
          include: ['test/**/*.spec.ts'],
          setupFiles: ['reflect-metadata'],
          globalSetup: ['test/global-setup.ts'],
          env: testEnv,
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
