import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const server = spawn(path.join(ROOT, 'node_modules', '.bin', 'vite'), ['preview', '--port', '4175', '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT });
await new Promise((r) => setTimeout(r, 1800));

const browser = await chromium.launch({ args: ['--no-sandbox'] });
let bad = 0;
for (const [w, h, label] of [[320, 568, 'iPhone SE'], [390, 844, 'iPhone 14'], [430, 932, 'iPhone 15 Pro Max']]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, acceptDownloads: true });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:4175', { waitUntil: 'networkidle' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.setInputFiles('input[type=file]', [path.join(ROOT, 'e2e/fixtures/sample-b.webm')]);
  await page.waitForSelector('.card .status.ready', { timeout: 30000 });
  const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.locator('.card-actions .btn', { hasText: '편집' }).click();
  await page.locator('.sheet').waitFor();
  await page.waitForTimeout(400);
  const overflow3 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.screenshot({ path: path.join(ROOT, `e2e/tmp/layout-${w}.png`) });
  const dockVisible = await page.locator('.dock').count();
  console.log(`${label} ${w}x${h}: overflow home=${overflow} queue=${overflow2} editor=${overflow3} dock=${dockVisible}`);
  if (overflow > 0 || overflow2 > 0 || overflow3 > 0) bad++;
  await ctx.close();
}
await browser.close();
server.kill();
process.exit(bad ? 1 : 0);
