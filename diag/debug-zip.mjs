import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const SERVE = path.join(ROOT, 'diag', 'dist-from-zip');
const PORT = 4194;
const BASE = `http://127.0.0.1:${PORT}`;
const VIDEO = '/workspace/attachments/2026-12-02/IMG_6595-cccd46c0297f4d65aa2541ee7f7e812d.mp4';

const server = spawn(path.join(ROOT, 'node_modules', '.bin', 'vite'), ['preview', '--outDir', SERVE, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let slog = '';
server.stdout.on('data', (d) => (slog += d));
server.stderr.on('data', (d) => (slog += d));

const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const logs = [];
try {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(BASE);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => logs.push('PAGEERROR ' + e.message));
  page.on('requestfailed', (r) => logs.push('REQFAIL ' + r.url() + ' ' + (r.failure()?.errorText || '')));
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  console.log('body:', (await page.evaluate(() => document.body.innerText)).slice(0, 160).replace(/\n/g, ' | '));
  console.log('has input:', await page.evaluate(() => !!document.querySelector('input[type=file]')));
  await page.setInputFiles('input[type=file]', VIDEO);
  await page.waitForTimeout(5000);
  console.log('cards:', await page.evaluate(() => document.querySelectorAll('.card').length));
  console.log('status:', await page.evaluate(() => document.querySelector('.card .status')?.textContent ?? 'none'));
  console.log('logs:\n' + logs.slice(0, 25).join('\n'));
  console.log('server:', slog.split('\n').slice(0, 4).join(' | '));
} finally {
  await browser.close();
  server.kill('SIGQUIT');
}
