import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'diag');
const PORT = 4188;
const BASE = `http://127.0.0.1:${PORT}`;
const VIDEO = process.argv[2] || '/workspace/attachments/2026-12-02/IMG_6595-cccd46c0297f4d65aa2541ee7f7e812d.mp4';
const NAME = process.argv[3] || 'repro';

const server = spawn(path.join(ROOT, 'node_modules', '.bin', 'vite'), ['preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

async function waitServer() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(BASE);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server timeout: ' + log);
}

const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
try {
  await waitServer();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(BASE, { waitUntil: 'load' });
  await page.setInputFiles('input[type=file]', VIDEO);
  await page.waitForSelector('.card', { timeout: 30000 });
  await page.waitForFunction(() => {
    const s = document.querySelector('.card .status');
    return s && !s.classList.contains('probing');
  }, { timeout: 60000 });
  console.log('probed:', await page.evaluate(() => [...document.querySelectorAll('.card .meta-line span')].map((e) => e.textContent).join(' ')));

  await page.click('.dock .btn.primary');
  const t0 = Date.now();
  let last = '';
  for (let i = 0; i < 300; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const s = await page.evaluate(() => {
      const card = document.querySelector('.card');
      const st = card?.querySelector('.status');
      return {
        cls: st?.className ?? '',
        text: card?.querySelector('.status-row')?.textContent?.trim() ?? '',
        msg: card?.querySelector('.progress-meta span')?.textContent ?? '',
        err: card?.querySelector('.status.error')?.textContent ?? '',
      };
    });
    const line = `${s.cls} | ${s.text} | ${s.msg}`;
    if (line !== last) { console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, line); last = line; }
    if (s.cls.includes('done') || s.cls.includes('error')) break;
  }

  const stats = await page.evaluate(() => ({
    stats: [...document.querySelectorAll('.result .stats .stat')].map((e) => e.textContent),
    notice: document.querySelector('.notice')?.textContent ?? null,
    statusText: document.querySelector('.card .status')?.textContent ?? '',
  }));
  console.log('stats:', JSON.stringify(stats));

  if (stats.stats.length) {
    const b64 = await page.evaluate(async () => {
      const img = document.querySelector('.result-preview img');
      const res = await fetch(img.src);
      const buf = new Uint8Array(await res.arrayBuffer());
      let s = '';
      const CH = 0x8000;
      for (let i = 0; i < buf.length; i += CH) s += String.fromCharCode(...buf.subarray(i, i + CH));
      return btoa(s);
    });
    const file = path.join(OUT, `${NAME}.gif`);
    fs.writeFileSync(file, Buffer.from(b64, 'base64'));
    console.log('saved', file, fs.statSync(file).size, 'bytes');
  }
  if (errors.length) console.log('ERRORS:\n' + errors.join('\n'));
} finally {
  await browser.close();
  server.kill('SIGQUIT');
}
