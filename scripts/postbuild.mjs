/**
 * Post-build step that makes dist/ deployable to any static host, including
 * GitHub Pages under a project path (…github.io/gif-studio/):
 *  - 404.html copy of index.html, so a deep link or a refresh lands on the app
 *  - .nojekyll, so Pages serves the folder as-is
 * Vite's `base: './'` already made every asset URL relative.
 */
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve(import.meta.dirname, '..', 'dist');
const index = path.join(dist, 'index.html');
if (!fs.existsSync(index)) {
  console.error('dist/index.html missing — run vite build first');
  process.exit(1);
}
fs.copyFileSync(index, path.join(dist, '404.html'));
fs.writeFileSync(path.join(dist, '.nojekyll'), '');

const html = fs.readFileSync(index, 'utf8');
const asset = html.match(/assets\/index-[\w-]+\.js/);
console.log(`[postbuild] dist ready · ${asset ? asset[0] : 'bundle'} · 404.html + .nojekyll written`);
