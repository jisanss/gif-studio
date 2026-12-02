import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { GifReader } from 'omggif';

const BASE = 'https://jisanss.github.io/gif-studio/';
const OUT = '/workspace/downloads';
const TMP = '/workspace/work/gif-studio/e2e/tmp';
const fixture = '/workspace/work/gif-studio/e2e/fixtures/sample-a.webm';

function gifInfo(file) {
  const reader = new GifReader(fs.readFileSync(file));
  const W = reader.width, H = reader.height;
  let cs = 0;
  for (let i = 0; i < reader.numFrames(); i++) cs += reader.frameInfo(i).delay;
  const px = new Uint8Array(W * H * 4);
  for (let i = 0; i < reader.numFrames(); i++) reader.decodeAndBlitFrameRGBA(i, px);
  return { W, H, frames: reader.numFrames(), seconds: cs / 100, px, bytes: fs.statSync(file).size };
}

const failures = [];
const check = (ok, msg, extra) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${msg}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures.push(msg);
};

const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-gl=swiftshader'] });
const context = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true,
  acceptDownloads: true, locale: 'ko-KR',
});
const page = await context.newPage();
const errors = [];
const consoleErrors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  const badge = await page.locator('.build-pill').innerText();
  check(/v1\.0\.3/.test(badge), '라이브 배지 v1.0.3', badge.trim());
  await page.screenshot({ path: path.join(OUT, 'gif-studio-v103-preview.png'), fullPage: true });

  // on-device diagnostic
  await page.locator('.app-foot .text-btn').click();
  await page.locator('.diag-run').click();
  await page.locator('.diag-verdict').waitFor({ timeout: 120000 });
  const verdict = await page.locator('.diag-verdict').innerText();
  const list = (await page.locator('.diag-list').innerText()).replace(/\n/g, ' | ');
  check(/정상/.test(verdict), '라이브 실기 진단 통과', list.slice(0, 180));
  await page.locator('.sheet.diag .sheet-head .btn', { hasText: '닫기' }).click();
  await page.locator('.sheet.diag').waitFor({ state: 'detached', timeout: 10000 });

  // live conversion: 0.5x + watermark
  await page.setInputFiles('input[type=file]', [fixture]);
  const card = page.locator('.card').first();
  await card.locator('.status.ready').waitFor({ timeout: 60000 });
  await card.locator('.card-actions .btn', { hasText: '편집' }).click();
  await page.locator('.sheet').waitFor();
  await page.waitForTimeout(600);
  await page.locator('.chip', { hasText: '3초' }).click();
  await page.locator('.block', { hasText: '배속' }).locator('.seg button', { hasText: '0.5x' }).click();
  await page.locator('input[aria-label="워터마크 문구"]').fill('지선의 하루');
  await page.locator('.block', { hasText: '워터마크 · 서명' }).locator('button[aria-label="우측 하단"]').click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, 'gif-studio-v103-watermark-editor.png'), fullPage: false });
  await page.locator('.sheet-foot .btn.primary', { hasText: 'GIF 만들기' }).click();
  await card.locator('.status.done').waitFor({ timeout: 240000 });
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    card.locator('.result-actions .btn.primary').click(),
  ]);
  const liveGifPath = path.join(TMP, 'live-v103.gif');
  await download.saveAs(liveGifPath);
  const g = gifInfo(liveGifPath);
  check(g.seconds > 5.6 && g.seconds < 6.4, `라이브 변환 0.5x GIF ${g.seconds.toFixed(2)}초`, `${g.frames}프레임 · ${(g.bytes / 1024 / 1024).toFixed(2)}MB`);
  let changed = 0, total = 0;
  for (let y = Math.floor(g.H * 0.62); y < g.H; y++) {
    for (let x = Math.floor(g.W * 0.55); x < g.W; x++) {
      const i = (y * g.W + x) * 4;
      total++;
      // signature plate + white text are clearly brighter than the fixture's dark band
      if (g.px[i] > 200 && g.px[i + 1] > 200 && g.px[i + 2] > 200) changed++;
    }
  }
  check(changed > 50, `라이브 GIF 우측 하단에 워터마크 밝은 픽셀 ${changed}개`, `${((changed / total) * 100).toFixed(2)}%`);
  await page.screenshot({ path: path.join(OUT, 'gif-studio-v103-live-done.png'), fullPage: true });

  check(errors.length === 0, `페이지 예외 없음 (${errors.length})`, errors.join(' / '));
  check(consoleErrors.length === 0, `콘솔 에러 없음 (${consoleErrors.length})`, consoleErrors.slice(0, 2).join(' / '));
} catch (err) {
  console.error('LIVE CHECK ERROR:', err.message);
  failures.push(err.message);
} finally {
  await browser.close();
}
console.log(failures.length ? `\nFAILURES: ${failures.length}` : '\nALL LIVE CHECKS PASSED');
process.exit(failures.length ? 1 : 0);
