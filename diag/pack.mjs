import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const DOWNLOADS = '/workspace/downloads';

const SRC_FILES = [
  '.gitignore',
  'README.md',
  'index.html',
  'netlify.toml',
  'package-lock.json',
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'e2e/debug.mjs',
  'e2e/layout.mjs',
  'e2e/run.mjs',
  'e2e/iphone-check.mjs',
  'e2e/guards.mjs',
  'e2e/fixtures/frag.mp4',
  'e2e/fixtures/face-source.png',
  'e2e/fixtures/face.webm',
  'e2e/fixtures/noise.webm',
  'e2e/fixtures/sample-a.webm',
  'e2e/fixtures/sample-b.webm',
  'e2e/fixtures/sample-c.mp4',
  'public/diag/clip.mp4',
  'public/icons/apple-touch-icon.png',
  'public/icons/icon-192.png',
  'public/icons/icon-512.png',
  'public/icons/icon-maskable-512.png',
  'public/manifest.webmanifest',
  'public/mediapipe/wasm/vision_wasm_internal.js',
  'public/mediapipe/wasm/vision_wasm_internal.wasm',
  'public/mediapipe/wasm/vision_wasm_module_internal.js',
  'public/mediapipe/wasm/vision_wasm_module_internal.wasm',
  'public/models/blaze_face_short_range.tflite',
  'public/sw.js',
  'src/App.tsx',
  'src/components/DiagPanel.tsx',
  'src/components/EditorSheet.tsx',
  'src/components/MosaicStage.tsx',
  'src/components/QueueCard.tsx',
  'src/components/TrimSlider.tsx',
  'src/lib/build.ts',
  'src/lib/convert.ts',
  'src/lib/gif.ts',
  'src/lib/mosaic.ts',
  'src/lib/selftest.ts',
  'src/lib/types.ts',
  'src/lib/util.ts',
  'src/lib/video.ts',
  'src/main.tsx',
  'src/styles.css',
  'src/vite-env.d.ts',
  'scripts/postbuild.mjs',
  '.github/workflows/deploy-pages.yml',
];

function walk(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(path.join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

// dist -> zip at archive root
const distFiles = {};
for (const rel of walk(DIST)) {
  distFiles[rel] = new Uint8Array(fs.readFileSync(path.join(DIST, rel)));
}
const distZip = zipSync(distFiles, { level: 9 });
fs.writeFileSync(path.join(DOWNLOADS, 'gif-studio-dist.zip'), distZip);
console.log('dist zip', Object.keys(distFiles).length, 'files', (distZip.length / 1048576).toFixed(2), 'MB');

const srcFiles = {};
const missing = [];
for (const rel of SRC_FILES) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) {
    missing.push(rel);
    continue;
  }
  srcFiles[rel] = new Uint8Array(fs.readFileSync(p));
}
const srcZip = zipSync(srcFiles, { level: 6 });
fs.writeFileSync(path.join(DOWNLOADS, 'gif-studio-src.zip'), srcZip);
console.log('src zip', Object.keys(srcFiles).length, 'files', (srcZip.length / 1048576).toFixed(2), 'MB', missing.length ? `missing: ${missing.join(',')}` : '');
