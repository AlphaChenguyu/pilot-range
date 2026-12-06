import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@local/pilot-range',
    environment: 'node',
    // Game behaviour tests only: mounted SDK skills ship their own fixtures.
    include: ['assets/**/__tests__/**/*.test.ts'],
  },
});
