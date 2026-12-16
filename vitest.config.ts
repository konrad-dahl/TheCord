import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

// The 200-member group test takes minutes on its own, so the normal run leaves it out. It runs in its own
// workflow (.github/workflows/scale.yml) through `pnpm run test:scale`, which sets E2EE_SCALE=1.
const SCALE_TEST = 'src/__tests__/e2ee-scale-200.test.ts';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/__tests__/setup-limits.ts', './src/__tests__/setup-demo-auth.ts'],
    exclude: process.env.E2EE_SCALE ? [...configDefaults.exclude] : [...configDefaults.exclude, SCALE_TEST],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
