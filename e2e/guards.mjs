/**
 * guards.mjs — negative and UI checks for the iPhone-capture safety nets.
 *
 *  1. A page where the canvas can never receive video pixels (the worst case of what
 *     iOS does when it refuses to decode) must end in a clear error, never in a GIF.
 *  2. The on-device self test must pass on the built app.
 *  3. The build badge must show the current version, so a stale deploy is visible.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4175;
const BASE = `http://127.0.0.1:${PORT}`;
const VIDEO = path.resolve('/workspace/attachments/2026-12-02/IMG_6595-cccd46c0297f4d65aa2541ee7f7e812d.mp4');

const server = spawn(
  path.join(ROOT, 'node_modules', '.bin', 'vite'),
  ['preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'],
  { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
);
await new Promise((resolve, reject) => {
  const started = Date.now();
  const tick = async () => {
    try {
      if ((await fetch(BASE)).ok) return resolve();
    } catch {}
    if (Date.now() - started > 30000) return reject(new Error('preview did not start'));
    setTimeout(tick, 250);
  };
  tick();
});

const browser = await chromium.launch({
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-gl=swiftshader'],
});
const results = [];
const check = (ok, name, extra) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`);
  results.push({ ok, name, extra });
};

// ---------- 1) capture impossible → must refuse, not emit a black GIF ----------
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ko-KR' });
  await context.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      const src = args[0];
      if (src && (src instanceof HTMLVideoElement || src instanceof HTMLImageElement)) return;
      return original.apply(this, args);
    };
  });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.setInputFiles('input[type=file]', VIDEO);
  await page.locator('.card .status.ready').first().waitFor({ timeout: 60000 });
  await page.locator('.card').first().locator('.card-actions .btn', { hasText: '변환' }).click();
  await page.locator('.card .status.error, .card .status.done').first().waitFor({ timeout: 180000 });
  const cls = await page.locator('.card .status').first().getAttribute('class');
  const text = await page.locator('.card').first().innerText();
  check(cls?.includes('error'), '화면을 못 그리는 기기에서는 검은 GIF 대신 오류로 멈춤', text.split('\n').slice(0, 6).join(' / '));
  check(!(await page.locator('.card .result-preview img').count()), '빈 GIF 파일이 만들어지지 않음');
  await page.screenshot({ path: path.join(ROOT, 'e2e', 'screens', '10-capture-guard.png'), fullPage: true });
  await context.close();
}

// ---------- 2) self test passes on the built app ----------
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ko-KR' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE, { waitUntil: 'networkidle' });
  const badge = await page.locator('.build-pill').innerText();
  check(/v1\.0\.2/.test(badge), '푸터에 빌드 배지가 보임', badge);
  await page.locator('.app-foot .text-btn').click();
  await page.locator('.diag-run').click();
  await page.locator('.diag-verdict').waitFor({ timeout: 120000 });
  const verdict = await page.locator('.diag-verdict').innerText();
  const list = await page.locator('.diag-list').innerText();
  check(/정상/.test(verdict), '실기 자가진단 통과', list.replace(/\n/g, ' | '));
  check(errors.length === 0, '진단 중 페이지 예외 없음', errors.join(' / '));
  await page.screenshot({ path: path.join(ROOT, 'e2e', 'screens', '11-self-test.png'), fullPage: true });
  await context.close();
}

// ---------- 3) iOS-style "duration not reported" must not collapse to 2 frames ----------
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ko-KR' });
  await context.addInitScript(() => {
    // duration and currentTime live on HTMLMediaElement, not HTMLVideoElement.
    const proto = HTMLMediaElement.prototype;
    const dur = Object.getOwnPropertyDescriptor(proto, 'duration');
    const cur = Object.getOwnPropertyDescriptor(proto, 'currentTime');
    Object.defineProperty(proto, 'duration', {
      configurable: true,
      get() {
        if (this.__durFixed) return dur.get.call(this);
        const real = dur.get.call(this);
        return Number.isFinite(real) ? NaN : real; // HEVC .MOV / iCloud clip on iOS
      },
    });
    Object.defineProperty(proto, 'currentTime', {
      configurable: true,
      get() {
        return cur.get.call(this);
      },
      set(value) {
        if (value > 1e6) {
          this.__durFixed = true;
          const real = dur.get.call(this);
          cur.set.call(this, Math.max(0, real - 0.05));
          this.dispatchEvent(new Event('durationchange'));
          this.dispatchEvent(new Event('seeked'));
          return;
        }
        cur.set.call(this, value);
      },
    });
  });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.setInputFiles('input[type=file]', VIDEO);
  await page.locator('.card .status.ready').first().waitFor({ timeout: 90000 });
  const meta = await page.locator('.card').first().innerText();
  await page.locator('.card').first().locator('.card-actions .btn', { hasText: '변환' }).click();
  await page.locator('.card .status.done, .card .status.error').first().waitFor({ timeout: 240000 });
  const text = await page.locator('.card').first().innerText();
  const frames = Number((text.match(/(\d+)프레임/) || [])[1] || 0);
  check(frames > 100, '길이를 안 알려주는 영상도 2프레임이 아니라 전체 길이로 변환', `${frames}프레임 · ${text.split('\n').slice(0, 8).join(' / ')}`);
  await page.screenshot({ path: path.join(ROOT, 'e2e', 'screens', '12-duration-guard.png'), fullPage: true });
  await context.close();
}

await browser.close();
server.kill();
const bad = results.filter((r) => !r.ok);
console.log(bad.length ? `\n${bad.length} failed` : '\nall guard checks passed');
process.exit(bad.length ? 1 : 0);
