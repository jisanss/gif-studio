import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { unzipSync } from 'fflate';

const ROOT = path.resolve(import.meta.dirname, '..');
const ZIP = '/workspace/downloads/gif-studio-dist.zip';
const SERVE = path.join(ROOT, 'diag', 'dist-from-zip');
const PORT = 4192;
const BASE = `http://127.0.0.1:${PORT}`;
const VIDEO = '/workspace/attachments/2026-12-02/IMG_6595-cccd46c0297f4d65aa2541ee7f7e812d.mp4';

fs.rmSync(SERVE, { recursive: true, force: true });
const entries = unzipSync(fs.readFileSync(ZIP));
for (const [name, data] of Object.entries(entries)) {
  if (name.endsWith('/')) continue;
  const p = path.join(SERVE, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
}
console.log('unpacked', Object.keys(entries).length, 'entries from the shipped zip');
const html = fs.readFileSync(path.join(SERVE, 'index.html'), 'utf8');
console.log('index.html asset refs:', [...html.matchAll(/assets\/[^"]+/g)].map((m) => m[0]).join(', '));

const server = spawn(path.join(ROOT, 'node_modules', '.bin', 'vite'), ['preview', '--outDir', SERVE, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
try {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(BASE);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE, { waitUntil: 'load' });
  await page.setInputFiles('input[type=file]', VIDEO);
  await page.waitForSelector('.card', { timeout: 60000 });
  await page.waitForFunction(
    () => {
      const s = document.querySelector('.card .status');
      return !!s && !s.classList.contains('probing');
    },
    null,
    { timeout: 60000, polling: 500 }
  );
  console.log('probed:', await page.evaluate(() => [...document.querySelectorAll('.card .meta-line span')].map((e) => e.textContent).join(' ')));
  await page.click('.dock .btn.primary');
  for (let i = 0; i < 300; i++) {
    const state = await page.evaluate(() => {
      const st = document.querySelector('.card .status');
      const msg = document.querySelector('.card .progress-meta span')?.textContent ?? '';
      return { cls: st?.className ?? '', text: st?.textContent ?? '', msg };
    });
    if (i % 10 === 0 || state.cls.includes('done') || state.cls.includes('error')) {
      console.log(`[${i}s] ${state.cls} | ${state.text} | ${state.msg}`);
    }
    if (state.cls.includes('done') || state.cls.includes('error')) break;
    await page.waitForTimeout(1000);
  }
  const stats = await page.evaluate(() => ({
    stats: [...document.querySelectorAll('.result .stats .stat')].map((e) => e.textContent),
    statusText: document.querySelector('.card .status')?.textContent ?? '',
  }));
  console.log('result:', JSON.stringify(stats));
  const b64 = await page.evaluate(async () => {
    const img = document.querySelector('.result-preview img');
    if (!img) return null;
    const res = await fetch(img.src);
    const buf = new Uint8Array(await res.arrayBuffer());
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < buf.length; i += CH) s += String.fromCharCode(...buf.subarray(i, i + CH));
    return btoa(s);
  });
  if (b64) {
    const out = path.join(ROOT, 'diag', 'shipped.gif');
    fs.writeFileSync(out, Buffer.from(b64, 'base64'));
    console.log('saved', out, fs.statSync(out).size, 'bytes');
  }
  console.log('page errors:', errors.length ? errors.join(' | ') : 'none');
} finally {
  await browser.close();
  server.kill('SIGQUIT');
}
