import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// base './' so the build works from any sub-path (GitHub Pages, Netlify, artifact hosting)
export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  test: { globals: true, environment: 'node', include: ['src/tests/**/*.test.ts'] },
});
