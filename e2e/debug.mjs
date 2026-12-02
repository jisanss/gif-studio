import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const server = spawn(path.join(ROOT, 'node_modules', '.bin', 'vite'), ['preview', '--port', '4174', '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT });
await new Promise((r) => setTimeout(r, 1500));

const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, acceptDownloads: true });
const page = await ctx.newPage();
page.on('console', (m) => console.log('CONSOLE', m.type(), m.text()));
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto('http://127.0.0.1:4174', { waitUntil: 'networkidle' });
await page.setInputFiles('input[type=file]', [path.join(ROOT, 'e2e/fixtures/sample-a.webm')]);
await page.waitForSelector('.card .status.ready', { timeout: 20000 });
console.log('ready');
await page.locator('.card-actions .btn', { hasText: '이 영상만 변환' }).click();
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  const txt = await page.locator('.card').first().innerText();
  const prog = await page.locator('.card').first().locator('.progress-fill').count();
  console.log(`t=${2 * (i + 1)}s`, JSON.stringify(txt.replace(/\n/g, ' | ')), 'bar=', prog);
  if (txt.includes('GIF 완성')) break;
}
await page.screenshot({ path: path.join(ROOT, 'e2e/tmp/debug.png'), fullPage: true });
await browser.close();
server.kill();
