/**
 * iphone-check.mjs — real-device-shaped verification for GIF 스튜디오.
 *
 * Runs the production build in Chromium and WebKit (the engine iOS Safari uses),
 * converts the same iPhone clip 지선 님 sent, and reads the produced GIF back with
 * omggif: frame count, per-frame delay, first-frame brightness.
 *
 *   node e2e/iphone-check.mjs            # both engines, default clips
 *   node e2e/iphone-check.mjs --webkit   # one engine
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { GifReader } from 'omggif';

const ROOT = path.resolve(import.meta.dirname, '..');
const TMP = path.join(ROOT, 'e2e', 'tmp');
const PORT = 4174;
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(TMP, { recursive: true });

const only = process.argv.includes('--webkit') ? ['webkit'] : process.argv.includes('--chromium') ? ['chromium'] : ['chromium', 'webkit'];
const REAL_VIDEO = path.resolve('/workspace/attachments/2026-12-02/IMG_6595-cccd46c0297f4d65aa2541ee7f7e812d.mp4');
const FRAG_VIDEO = path.join(ROOT, 'e2e', 'fixtures', 'frag.mp4');

const server = spawn(
  path.join(ROOT, 'node_modules', '.bin', 'vite'),
  ['preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'],
  { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
);
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

async function waitForServer() {
  const start = Date.now();
  while (Date.now() - start < 30000) {
    try {
      const res = await fetch(BASE);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`preview failed: ${log}`);
}

function readGif(file) {
  const reader = new GifReader(fs.readFileSync(file));
  const frames = [];
  const W = reader.width;
  const H = reader.height;
  for (let i = 0; i < reader.numFrames(); i++) {
    const info = reader.frameInfo(i);
    const px = new Uint8Array(W * H * 4);
    reader.decodeAndBlitFrameRGBA(i, px);
    let min = 255;
    let max = 0;
    let alpha = 0;
    for (let p = 0; p < px.length; p += 4) {
      const l = 0.2126 * px[p] + 0.7152 * px[p + 1] + 0.0722 * px[p + 2];
      if (l < min) min = l;
      if (l > max) max = l;
      alpha += px[p + 3];
    }
    frames.push({ delayMs: info.delay * 10, min, max, alpha: alpha / (W * H) });
  }
  return { W, H, frames };
}

async function convertIn(engine, { file, label, query = '', settings }) {
  const browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-gl=swiftshader'] });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    acceptDownloads: true,
    locale: 'ko-KR',
    userAgent:
      engine === 'webkit'
        ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
        : undefined,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + query, { waitUntil: 'networkidle' });

  await page.setInputFiles('input[type=file]', file);
  await page.locator('.card .status.ready').first().waitFor({ timeout: 60000 });
  const card = page.locator('.card').first();
  const metaText = await card.innerText();

  if (settings) {
    await card.locator('.card-actions .btn', { hasText: '편집' }).click();
    // settings: {fps, ...} handled by the UI below if needed
    await page.locator('.sheet').waitFor();
  }

  const started = Date.now();
  await page.locator('.dock .btn.primary, .card-actions .btn', { hasText: '변환' }).first().click();
  await page.locator('.card .status.done').first().waitFor({ timeout: 300000 });
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);

  const stats = await card.locator('.stats').innerText();
  const out = path.join(TMP, `${label}-${engine}.gif`);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120000 }),
    card.locator('.result-actions .btn.primary').click(),
  ]);
  await download.saveAs(out);
  const info = readGif(out);
  await browser.close();
  return { out, info, stats, metaText, elapsed, errors, bytes: fs.statSync(out).size };
}

await waitForServer();
const report = [];
for (const engine of only) {
  for (const test of [
    { label: 'real-iphone-clip', file: REAL_VIDEO },
    { label: 'fragmented-mp4', file: FRAG_VIDEO },
    { label: 'playback-fallback', file: REAL_VIDEO, query: '?playback=1' },
  ]) {
    if (!fs.existsSync(test.file)) {
      console.log(`skip ${test.label}: missing ${test.file}`);
      continue;
    }
    try {
      const r = await convertIn(engine, test);
      const delays = r.info.frames.map((f) => f.delayMs);
      const minDelay = Math.min(...delays);
      const first = r.info.frames[0];
      const black = first.max < 8 && first.alpha > 200;
      const total = delays.reduce((a, b) => a + b, 0) / 1000;
      console.log(`\n[${engine}] ${test.label}`);
      console.log(`  ${r.info.W}×${r.info.H} · ${r.info.frames.length} frames · total ${total.toFixed(2)}s · minDelay ${minDelay}ms · ${(r.bytes / 1048576).toFixed(2)}MB · ${r.elapsed}s`);
      console.log(`  first frame: mean-range ${first.min.toFixed(0)}–${first.max.toFixed(0)} ${black ? 'BLACK!' : 'ok'}`);
      console.log(`  stats: ${r.stats.replace(/\n/g, ' | ')}`);
      if (r.errors.length) console.log(`  page errors: ${r.errors.join(' / ')}`);
      report.push({ engine, ...test, frames: r.info.frames, total, minDelay, black, bytes: r.bytes, elapsed: r.elapsed, out: r.out, errors: r.errors });
    } catch (err) {
      console.error(`\n[${engine}] ${test.label} FAILED: ${err.message}`);
      report.push({ engine, ...test, error: err.message });
    }
  }
}
server.kill();
fs.writeFileSync(path.join(TMP, 'iphone-check.json'), JSON.stringify(report, null, 2));
console.log('\nwrote', path.join(TMP, 'iphone-check.json'));
const bad = report.filter((r) => r.error || r.black || r.minDelay < 20 || r.frames < 5);
console.log(bad.length ? `\n${bad.length} problem(s)` : '\nall checks passed');
process.exit(bad.length ? 1 : 0);
