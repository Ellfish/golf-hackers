import { defineConfig } from 'vite';

// Golf Hackers build config (PLAN.md §2).
export default defineConfig({
  // Relative asset URLs so `dist/` works from any sub-path (e.g. GitHub Pages).
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    // Three.js alone is ~530 kB minified (~133 kB gzip) in one chunk; that is the
    // whole app for now, so raise the warning limit instead of splitting it.
    chunkSizeWarningLimit: 700,
  },
});
