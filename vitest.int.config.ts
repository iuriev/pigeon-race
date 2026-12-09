import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/integration/**/*.int-spec.ts'],
    passWithNoTests: true,
    pool: 'forks',
    fileParallelism: false,
    maxWorkers: 1,
  },
});
