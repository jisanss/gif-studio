/**
 * features-v103.mjs — checks the v1.0.3 additions on the production build.
 *
 *  1. Footer badge shows v1.0.3.
 *  2. 0.5x slow motion: the GIF really plays twice as long, with twice the frames.
 *  3. The watermark appears in the live preview canvas, is burned into the GIF, and can
 *     be pushed to every video in the queue.
 *  4. No page or console errors along the way.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { GifReader } from 'omggif';

const ROOT = path.resolve(import.meta.dirname, '..');
const TMP = path.join(ROOT, 'e2e', 'tmp');
const SHOTS = path.join(ROOT, 'e2e', 'screens');
const PORT = 4176;
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(TMP, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });

const failures = [];
function check(cond, msg, extra) {
  if (cond) {
    console.log(`  PASS ${msg}`);
  } else {
    console.error(`  FAIL ${msg}`, extra ?? '');
    failures.push(msg);
  }
}

const server = spawn(
  path.join(ROOT, 'node_modules', '.bin', 'vite'),
  ['preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'],
  { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
);
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d.toString()));
server.stderr.on('data', (d) => (serverLog += d.toString()));

async function waitForServer() {
  const start = Date.now();
  while (Date.now() - start < 30000) {
    try {
      if ((await fetch(BASE)).ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`preview did not start: ${serverLog}`);
}

function gifInfo(file) {
  const buf = fs.readFileSync(file);
  const reader = new GifReader(buf);
  const W = reader.width;
  const H = reader.height;
  let totalCs = 0;
  for (let i = 0; i < reader.numFrames(); i++) totalCs += reader.frameInfo(i).delay;
  const px = new Uint8Array(W * H * 4);
  for (let i = 0; i < reader.numFrames(); i++) reader.decodeAndBlitFrameRGBA(i, px);
  return { W, H, frames: reader.numFrames(), seconds: totalCs / 100, px, bytes: buf.length };
}

function regionDiff(a, b, w, h, box) {
  let changed = 0;
  let total = 0;
  for (let y = Math.floor(box.y0 * h); y < Math.floor(box.y1 * h); y++) {
    for (let x = Math.floor(box.x0 * w); x < Math.floor(box.x1 * w); x++) {
      const i = (y * w + x) * 4;
      const d =
        Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      total++;
      if (d > 60) changed++;
    }
  }
  return { changed, total, ratio: total ? changed / total : 0 };
}

/** Coarse luminance grid of the preview canvas, to compare before/after typing. */
async function canvasGrid(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('.stage canvas');
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const cells = 16;
    const out = [];
    for (let gy = 0; gy < cells; gy++) {
      for (let gx = 0; gx < cells; gx++) {
        const x0 = Math.floor((gx * canvas.width) / cells);
        const x1 = Math.floor(((gx + 1) * canvas.width) / cells);
        const y0 = Math.floor((gy * canvas.height) / cells);
        const y1 = Math.floor(((gy + 1) * canvas.height) / cells);
        let sum = 0;
        let n = 0;
        for (let y = y0; y < y1; y += 2) {
          for (let x = x0; x < x1; x += 2) {
            const i = (y * canvas.width + x) * 4;
            sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
            n++;
          }
        }
        out.push(n ? sum / n : 0);
      }
    }
    return out;
  });
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch({
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-gl=swiftshader'],
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    acceptDownloads: true,
    locale: 'ko-KR',
  });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });

  await page.goto(BASE, { waitUntil: 'networkidle' });

  // ---------- 1) version ----------
  console.log('\n[1] 버전 배지');
  const badge = await page.locator('.build-pill').innerText();
  check(/v1\.0\.3/.test(badge), `푸터 배지가 v1.0.3 (${badge.trim()})`);

  // ---------- 2) 0.5x slow motion ----------
  console.log('\n[2] 0.5x 저속 재생');
  await page.setInputFiles('input[type=file]', [path.join(ROOT, 'e2e', 'fixtures', 'sample-b.webm')]);
  const slowCard = page.locator('.card').first();
  await slowCard.locator('.status.ready').waitFor({ timeout: 30000 });
  await slowCard.locator('.card-actions .btn', { hasText: '편집' }).click();
  await page.locator('.sheet').waitFor();
  await page.waitForTimeout(400);

  const speeds = await page.locator('.block', { hasText: '배속' }).locator('.seg button').allInnerTexts();
  check(
    ['0.25x', '0.5x', '0.75x', '1x', '1.25x', '1.5x', '2x'].every((s) => speeds.includes(s)),
    `배속 선택지에 0.25x·0.5x·0.75x 포함 (${speeds.join(' / ')})`
  );

  await page.locator('.chip', { hasText: '3초' }).click();
  await page.locator('.block', { hasText: '배속' }).locator('.seg button', { hasText: '0.5x' }).click();
  const slowSummary = await page.locator('.summary').innerText();
  check(slowSummary.includes('6.0초'), '3초 구간 + 0.5x → 결과 길이 6.0초', slowSummary.replace(/\n/g, ' '));
  await page.screenshot({ path: path.join(SHOTS, '13-slowmotion.png'), fullPage: false });

  await page.locator('.sheet-foot .btn.primary', { hasText: 'GIF 만들기' }).click();
  await slowCard.locator('.status.done').waitFor({ timeout: 180000 });
  const [slowDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    slowCard.locator('.result-actions .btn.primary').click(),
  ]);
  const slowPath = path.join(TMP, 'slow-0.5x.gif');
  await slowDownload.saveAs(slowPath);
  const slowInfo = gifInfo(slowPath);
  check(
    slowInfo.seconds > 5.5 && slowInfo.seconds < 6.5,
    `0.5x GIF 재생시간 ${slowInfo.seconds.toFixed(2)}초 (원본 3초의 2배)`,
    `${slowInfo.frames}프레임`
  );
  check(
    slowInfo.frames >= 55 && slowInfo.frames <= 96,
    `0.5x GIF 프레임 ${slowInfo.frames}장 (6초 × 15fps, 정지 구간은 합쳐짐)`
  );
  check(
    slowInfo.frames > 45 && slowInfo.seconds / slowInfo.frames <= 0.1,
    `프레임 간격이 15fps 수준 유지 (평균 ${((slowInfo.seconds / slowInfo.frames) * 1000).toFixed(0)}ms)`
  );

  // ---------- 2b) 0.25x on the real iPhone clip ----------
  console.log('\n[2b] 0.25x 저속 (아이폰 세로 영상)');
  const real = '/workspace/attachments/2026-12-02/IMG_6595-cccd46c0297f4d65aa2541ee7f7e812d.mp4';
  if (fs.existsSync(real)) {
    await page.setInputFiles('input[type=file]', [real]);
    const quarterCard = page.locator('.card', { hasText: 'IMG_6595' });
    await quarterCard.locator('.status.ready').waitFor({ timeout: 60000 });
    await quarterCard.locator('.card-actions .btn', { hasText: '편집' }).click();
    await page.locator('.sheet').waitFor();
    await page.waitForTimeout(600);
    await page.locator('.chip', { hasText: '3초' }).click();
    await page.locator('.block', { hasText: '배속' }).locator('.seg button', { hasText: '0.25x' }).click();
    const qSummary = await page.locator('.summary').innerText();
    check(qSummary.includes('12.0초'), '3초 구간 + 0.25x → 결과 12.0초', qSummary.replace(/\n/g, ' '));
    await page.locator('.sheet-foot .btn.primary', { hasText: 'GIF 만들기' }).click();
    await quarterCard.locator('.status.done').waitFor({ timeout: 420000 });
    const qStats = await quarterCard.locator('.stats').innerText();
    check(/프레임/.test(qStats), `0.25x 아이폰 영상 변환 완료 (${qStats.replace(/\n/g, ' · ')})`);
    const qBytes = await page.evaluate(async (src) => {
      const res = await fetch(src);
      return (await res.arrayBuffer()).byteLength;
    }, await quarterCard.locator('.result-preview img').getAttribute('src'));
    check(qBytes <= 15 * 1024 * 1024, `0.25x 결과도 15MB 이하 (${(qBytes / 1024 / 1024).toFixed(2)}MB)`);
    const [qDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 30000 }),
      quarterCard.locator('.result-actions .btn.primary').click(),
    ]);
    const qPath = path.join(TMP, 'slow-0.25x.gif');
    await qDownload.saveAs(qPath);
    const q = gifInfo(qPath);
    check(
      q.seconds > 11.5 && q.seconds < 12.5,
      `0.25x GIF 재생시간 ${q.seconds.toFixed(2)}초 (원본 3초의 4배)`,
      `${q.frames}프레임 · ${(q.bytes / 1024 / 1024).toFixed(2)}MB`
    );
    await page.screenshot({ path: path.join(SHOTS, '15-slow-quarter.png'), fullPage: false });
  } else {
    console.log('  skip: real iPhone clip not found');
  }

  // ---------- 3) watermark ----------
  console.log('\n[3] 워터마크 · 서명');
  const clip = path.join(ROOT, 'e2e', 'fixtures', 'sample-a.webm');
  await page.setInputFiles('input[type=file]', [clip]);
  const wmCard = page.locator('.card', { hasText: 'sample-a.webm' });
  await wmCard.locator('.status.ready').waitFor({ timeout: 30000 });

  // Reference GIF, same clip, no watermark.
  await wmCard.locator('.card-actions .btn', { hasText: '이 영상만 변환' }).click();
  await wmCard.locator('.status.done').waitFor({ timeout: 180000 });
  const [refDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    wmCard.locator('.result-actions .btn.primary').click(),
  ]);
  const refPath = path.join(TMP, 'wm-ref.gif');
  await refDownload.saveAs(refPath);

  await wmCard.locator('.card-actions .btn', { hasText: '편집' }).click();
  await page.locator('.sheet').waitFor();
  await page.waitForTimeout(600);
  const beforeGrid = await canvasGrid(page);

  const input = page.locator('input[aria-label="워터마크 문구"]');
  await input.fill('지선의 하루');
  await page.locator('.block', { hasText: '워터마크 · 서명' }).locator('button[aria-label="정가운데"]').click();
  await page.waitForTimeout(500);
  const centerGrid = await canvasGrid(page);
  await page.locator('.block', { hasText: '워터마크 · 서명' }).locator('button[aria-label="우측 하단"]').click();
  await page.waitForTimeout(500);
  const afterGrid = await canvasGrid(page);

  const gridDiff = (a, b) => {
    let changed = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 18) changed++;
    return changed;
  };
  const centerChanged = beforeGrid && centerGrid ? gridDiff(beforeGrid, centerGrid) : 0;
  const cornerChanged = beforeGrid && afterGrid ? gridDiff(beforeGrid, afterGrid) : 0;
  check(centerChanged >= 2, `미리보기 캔버스에 워터마크가 실시간으로 그려짐 (중앙 ${centerChanged}칸 변화)`, centerChanged);
  check(
    cornerChanged >= 2,
    `위치를 우측 하단으로 옮기면 미리보기도 따라감 (${cornerChanged}칸 변화)`,
    cornerChanged
  );
  await page.screenshot({ path: path.join(SHOTS, '14-watermark-editor.png'), fullPage: false });

  await page.locator('.sheet-foot .btn.primary', { hasText: 'GIF 만들기' }).click();
  await wmCard.locator('.status.done').waitFor({ timeout: 180000 });
  const [wmDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    wmCard.locator('.result-actions .btn.primary').click(),
  ]);
  const wmPath = path.join(TMP, 'wm-on.gif');
  await wmDownload.saveAs(wmPath);

  const ref = gifInfo(refPath);
  const wm = gifInfo(wmPath);
  check(ref.W === wm.W && ref.H === wm.H, `워터마크 전/후 GIF 크기 동일 (${wm.W}×${wm.H})`);
  const corner = regionDiff(ref.px, wm.px, wm.W, wm.H, { x0: 0.55, x1: 1, y0: 0.62, y1: 1 });
  const middle = regionDiff(ref.px, wm.px, wm.W, wm.H, { x0: 0.25, x1: 0.75, y0: 0.25, y1: 0.6 });
  check(
    corner.ratio > 0.004,
    `GIF 우측 하단에 워터마크 픽셀이 합성됨 (${(corner.ratio * 100).toFixed(2)}% 변경, ${corner.changed}px)`
  );
  check(middle.ratio < 0.001, `워터마크가 없는 영역은 그대로 (${(middle.ratio * 100).toFixed(3)}%)`, middle.ratio);

  // ---------- 4) queue-wide watermark ----------
  console.log('\n[4] 큐 전체 적용');
  await slowCard.locator('.card-actions .btn', { hasText: '편집' }).click();
  await page.locator('.sheet').waitFor();
  await page.waitForTimeout(300);
  check(
    (await page.locator('input[aria-label="워터마크 문구"]').inputValue()) === '',
    '영상마다 설정이 따로 유지됨 (0.5x 카드는 워터마크 없음)'
  );
  await page.locator('input[aria-label="워터마크 문구"]').fill('지선의 하루');
  await page.locator('.sheet .btn.ghost', { hasText: '이 설정을 모든 영상에 적용' }).click();
  await page.waitForTimeout(400);
  const tags = await page.locator('.card .meta-line').allInnerTexts();
  check(tags.length >= 2 && tags.every((t) => t.includes('워터마크')), '모든 카드에 워터마크 설정이 적용됨', tags.length);
  await page.locator('.sheet .btn.ghost', { hasText: '닫기' }).first().click();

  check(pageErrors.length === 0, `페이지 JS 예외 없음 (${pageErrors.length}건)`, pageErrors);
  check(
    consoleErrors.length === 0,
    `콘솔 에러 0건 (${consoleErrors.length}건)`,
    consoleErrors.slice(0, 3)
  );

  fs.writeFileSync(
    path.join(TMP, 'features-v103.json'),
    JSON.stringify({ slowGif: { seconds: slowInfo.seconds, frames: slowInfo.frames }, corner, middle }, null, 2)
  );
} catch (err) {
  console.error('E2E ERROR:', err);
  failures.push(String(err?.message || err));
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}

console.log('\n===== RESULT =====');
console.log(failures.length ? `FAILURES: ${failures.length}` : 'ALL v1.0.3 CHECKS PASSED');
for (const f of failures) console.log(' -', f);
if (failures.length) console.log(serverLog.slice(-1500));
process.exit(failures.length ? 1 : 0);
