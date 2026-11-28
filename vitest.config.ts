import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('.', import.meta.url));

// Strict modules: 95% lines, 90% branches.
const strict = { lines: 95, branches: 90 };

export default defineConfig({
  resolve: {
    alias: { '@': root },
  },
  // tsconfig.json keeps `jsx: "preserve"` for Next.js, which compiles JSX itself. Tests need JSX
  // compiled, so Vite's transform uses React's automatic runtime here.
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    environment: 'node',
    // `npm run test:ci` runs the fast-check properties at 500 runs under coverage. Alone, the
    // slowest takes about 3 s; with the whole suite running in parallel it passes 5 s, the default.
    testTimeout: 30_000,
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    setupFiles: ['test/setup/fc.ts'],
    coverage: {
      provider: 'v8',
      include: ['lib/**/*.ts', 'app/api/**/route.ts'],
      thresholds: {
        'lib/deadlines/**': strict,
        'lib/ics/**': strict,
        'lib/extraction/money.ts': strict,
        'lib/recurring/**': strict,
        // Rest of lib/ (strict modules above also satisfy this).
        'lib/**/*.ts': { lines: 85 },
        // Route handlers.
        'app/api/**/route.ts': { lines: 80 },
      },
    },
  },
});
