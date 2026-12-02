import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};
const builtAt = new Date();
const buildId = builtAt.toISOString().slice(0, 16).replace(/[-:T]/g, '');

export default defineConfig({
  // Relative base: the same dist works at a domain root (Netlify) and under a
  // project path (GitHub Pages /<repo>/) without rebuilding.
  base: './',
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(builtAt.toISOString()),
    __BUILD_ID__: JSON.stringify(buildId),
  },
  server: { host: true, port: 4173 },
  preview: { host: true, port: 4173 },
  build: { target: 'es2020', chunkSizeWarningLimit: 1600 },
});
