import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { unzipSync } from 'fflate';
import { GifReader } from 'omggif';

const ROOT = path.resolve(import.meta.dirname, '..');
const SHOTS = path.join(ROOT, 'e2e', 'screens');
const TMP = path.join(ROOT, 'e2e', 'tmp');
const PORT = 4173;
const BASE = `http://127.0.0.1:${PORT}`;
const MB = 1024 * 1024;

fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });


function decodeGif(file) {
  const reader = new GifReader(fs.readFileSync(file));
  const W = reader.width;
  const H = reader.height;
  const px = new Uint8Array(W * H * 4);
  reader.decodeAndBlitFrameRGBA(0, px);
  return { W, H, px };
}

const failures = [];
const results = [];
function check(cond, msg, extra) {
  if (cond) {
    console.log(`  PASS ${msg}`);
    results.push({ ok: true, msg, extra });
  } else {
    console.error(`  FAIL ${msg}`, extra ?? '');
    failures.push(msg);
    results.push({ ok: false, msg, extra });
  }
}

async function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('preview server did not start');
}

const server = spawn(
  path.join(ROOT, 'node_modules', '.bin', 'vite'),
  ['preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'],
  { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
);
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d.toString()));
server.stderr.on('data', (d) => (serverLog += d.toString()));

let browser;
try {
  await waitForServer(BASE);
  console.log('preview server ready:', BASE);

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
  page.on('pageerror', (e) => {
    pageErrors.push(e.message);
    console.error('PAGE EXCEPTION:', e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('CONSOLE ERROR:', m.text());
  });

  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(SHOTS, '01-home.png'), fullPage: true });
  check((await page.locator('.hero h1').innerText()).includes('고화질 GIF'), '홈 화면이 한국어로 렌더링됨');

  // ---------- 1) batch conversion of two videos ----------
  console.log('\n[1] 두 영상 일괄 변환');
  const fixtureA = path.join(ROOT, 'e2e', 'fixtures', 'sample-a.webm');
  const fixtureB = path.join(ROOT, 'e2e', 'fixtures', 'sample-b.webm');
  await page.setInputFiles('input[type=file]', [fixtureA, fixtureB]);
  await page.locator('.card .status.ready').first().waitFor({ timeout: 30000 });
  await page.waitForFunction(() => document.querySelectorAll('.card .status.ready').length === 2, null, {
    timeout: 30000,
  });
  check(true, '영상 2개가 큐에 추가되고 변환 대기 상태가 됨');
  await page.screenshot({ path: path.join(SHOTS, '02-queue.png'), fullPage: true });

  const batchBtn = page.locator('.dock .btn.primary', { hasText: '전체 일괄 변환' });
  check((await batchBtn.innerText()).includes('2'), '일괄 변환 버튼이 2개를 표시함');
  await batchBtn.click();

  await page.waitForFunction(() => document.querySelectorAll('.card .status.done').length === 2, null, {
    timeout: 180000,
  });
  check(true, '두 영상이 자동으로 순차 변환되어 모두 완료됨');

  const info = await page.$$eval('.card', (cards) =>
    cards.map((c) => {
      const stats = c.querySelector('.stats')?.textContent || '';
      const img = c.querySelector('.result-preview img');
      return { stats, w: img?.naturalWidth || 0, h: img?.naturalHeight || 0, src: img?.getAttribute('src') || '' };
    })
  );
  const blobs = [];
  for (const item of info) {
    const data = await page.evaluate(async (src) => {
      const res = await fetch(src);
      const buf = new Uint8Array(await res.arrayBuffer());
      let binary = '';
      for (let i = 0; i < buf.length; i += 1) binary += String.fromCharCode(buf[i]);
      return { size: buf.length, b64: btoa(binary), type: res.headers.get('content-type') };
    }, item.src);
    blobs.push(data);
  }
  check(blobs.length === 2 && blobs.every((b) => b.size > 1000 && b.size <= 15 * MB), '두 GIF 모두 15MB 이하로 생성됨', blobs.map((b) => b.size));
  check(info.every((i) => i.w > 0 && i.h > 0), '결과 미리보기 이미지가 실제 GIF로 로드됨', info.map((i) => `${i.w}x${i.h}`));
  const header = Buffer.from(blobs[0].b64, 'base64').subarray(0, 6).toString('latin1');
  check(header === 'GIF89a' || header === 'GIF87a', `첫 결과가 유효한 GIF 파일 (${header})`);
  await page.screenshot({ path: path.join(SHOTS, '03-batch-done.png'), fullPage: true });

  // individual download
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.locator('.card').first().locator('.result-actions .btn.primary').click(),
  ]);
  const single = path.join(TMP, 'single.gif');
  await download.saveAs(single);
  check(download.suggestedFilename().endsWith('.gif'), `개별 저장 파일명: ${download.suggestedFilename()}`);
  check(fs.statSync(single).size > 1000, '개별 저장된 GIF 파일이 실제로 내려받아짐');

  // batch zip save
  const [zipDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.locator('.dock .btn', { hasText: '전체 저장' }).click(),
  ]);
  const zipPath = path.join(TMP, 'all.zip');
  await zipDownload.saveAs(zipPath);
  const zipEntries = Object.entries(unzipSync(fs.readFileSync(zipPath)));
  check(zipEntries.length === 2, `전체 저장 ZIP에 GIF ${zipEntries.length}개 포함`, zipEntries.map(([k]) => k));
  check(
    zipEntries.every(([, v]) => v.length > 1000 && Buffer.from(v.slice(0, 6)).toString('latin1').startsWith('GIF')),
    'ZIP 안의 파일이 모두 GIF'
  );

  // 전체 공유 (headless에서는 ZIP 저장으로 폴백)
  const [shareDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.locator('.dock .btn', { hasText: '전체 공유' }).click(),
  ]);
  const sharePath = path.join(TMP, 'share.zip');
  await shareDownload.saveAs(sharePath);
  const shareEntries = Object.entries(unzipSync(fs.readFileSync(sharePath)));
  check(
    shareDownload.suggestedFilename().endsWith('.zip') && shareEntries.length === 2,
    `전체 공유 폴백(ZIP) 동작: ${shareDownload.suggestedFilename()} · ${shareEntries.length}개`
  );

  // ---------- 2) 15MB auto optimization ----------
  console.log('\n[2] 15MB 자동 최적화');
  await page.setInputFiles('input[type=file]', [path.join(ROOT, 'e2e', 'fixtures', 'noise.webm')]);
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 3, null, { timeout: 15000 });
  const noiseCard = page.locator('.card').nth(2);
  await noiseCard.locator('.status.ready').waitFor({ timeout: 30000 });
  await noiseCard.locator('.card-actions .btn', { hasText: '이 영상만 변환' }).click();
  await noiseCard.locator('.status.done').waitFor({ timeout: 240000 });
  const noiseSrc = await noiseCard.locator('.result-preview img').getAttribute('src');
  const noiseData = await page.evaluate(async (src) => {
    const res = await fetch(src);
    const buf = new Uint8Array(await res.arrayBuffer());
    let binary = '';
    for (let i = 0; i < buf.length; i += 1) binary += String.fromCharCode(buf[i]);
    return { size: buf.length, b64: btoa(binary) };
  }, noiseSrc);
  const noiseStats = await noiseCard.locator('.stats').innerText();
  check(noiseData.size <= 15 * MB, `노이즈 영상도 ${(noiseData.size / MB).toFixed(2)}MB ≤ 15MB`, noiseStats);
  // Size is now predicted before the full encode, so one cheaper pass is the norm.
  // The check keeps the intent: the app found a setting under 15MB by itself.
  check(
    /자동 최적화 [1-9]회/.test(noiseStats) || /8fps|10fps|12fps/.test(noiseStats),
    '노이즈 영상은 목표에 맞춰 해상도/FPS를 자동으로 낮춤',
    noiseStats
  );
  await page.screenshot({ path: path.join(SHOTS, '04-optimized.png'), fullPage: true });

  // ---------- 3) manual mosaic ----------
  console.log('\n[3] 수동 모자이크');
  await page.locator('.card').first().locator('.card-actions .btn', { hasText: '편집' }).click();
  await page.locator('.sheet').waitFor();
  await page.locator('.stage video').waitFor();
  await page.waitForTimeout(600);

  const editRow = page.locator('.row', { hasText: '영역 직접 편집' }).locator('.switch');
  await editRow.click();
  await page.locator('.stage').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const overlay = page.locator('.overlay');
  const box = await overlay.boundingBox();
  console.log('  overlay box', box, 'pointerEvents', await overlay.evaluate((el) => getComputedStyle(el).pointerEvents));
  const x0 = box.x + box.width * 0.2;
  const y0 = box.y + box.height * 0.3;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x0 + box.width * 0.45, y0 + box.height * 0.3, { steps: 8 });
  await page.mouse.up();
  const region = await page.locator('.region').first().evaluate((el) => ({
    left: parseFloat(el.style.left) / 100,
    top: parseFloat(el.style.top) / 100,
    w: parseFloat(el.style.width) / 100,
    h: parseFloat(el.style.height) / 100,
  }));
  check(region.w > 0.2 && region.h > 0.15, '드래그로 모자이크 영역이 생성됨', region);
  await page.screenshot({ path: path.join(SHOTS, '05-editor-mosaic.png'), fullPage: false });

  // pixel strength
  await page.locator('.slider-row input[type=range]').fill('22');
  await page.locator('.sheet-foot .btn.primary', { hasText: 'GIF 만들기' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.card .status.done').length === 3, null, {
    timeout: 240000,
  });
  const mosaicCard = page.locator('.card').first();
  await mosaicCard.locator('.status.done').waitFor({ timeout: 60000 });
  const [mosaicDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    mosaicCard.locator('.result-actions .btn.primary').click(),
  ]);
  const mosaicPath = path.join(TMP, 'mosaic.gif');
  await mosaicDownload.saveAs(mosaicPath);
  const mosaicBuf = fs.readFileSync(mosaicPath);
  const reader = new GifReader(mosaicBuf);
  const W = reader.width;
  const H = reader.height;
  const pixels = new Uint8Array(W * H * 4);
  reader.decodeAndBlitFrameRGBA(0, pixels);

  const rx = Math.floor(region.left * W);
  const ry = Math.floor(region.top * H);
  const rw = Math.floor(region.w * W);
  const rh = Math.floor(region.h * H);
  let uniformPatches = 0;
  let sampled = 0;
  const patch = 8;
  for (let py = ry + 12; py + patch < ry + rh - 12; py += patch * 3) {
    for (let px = rx + 12; px + patch < rx + rw - 12; px += patch * 3) {
      const first = [pixels[(py * W + px) * 4], pixels[(py * W + px) * 4 + 1], pixels[(py * W + px) * 4 + 2]];
      let uniform = true;
      for (let y = py; y < py + patch && uniform; y++) {
        for (let x = px; x < px + patch; x++) {
          const i = (y * W + x) * 4;
          if (pixels[i] !== first[0] || pixels[i + 1] !== first[1] || pixels[i + 2] !== first[2]) {
            uniform = false;
            break;
          }
        }
      }
      sampled++;
      if (uniform) uniformPatches++;
    }
  }
  check(
    sampled > 10 && uniformPatches / sampled > 0.7,
    `GIF 모자이크 영역이 픽셀 블록으로 균일해짐 (${uniformPatches}/${sampled} 패치, ${W}x${H})`,
    { region, sampled, uniformPatches }
  );

  // ---------- 4) auto face mosaic (real detection, on/off diff) ----------
  console.log('\n[4] 자동 얼굴 모자이크 (실제 얼굴 감지 검증)');
  const faceVideo = path.join(ROOT, 'e2e', 'fixtures', 'face.webm');
  await page.setInputFiles('input[type=file]', [faceVideo]);
  const faceCard = page.locator('.card', { hasText: 'face.webm' });
  await faceCard.locator('.status.ready').waitFor({ timeout: 30000 });
  await faceCard.locator('.card-actions .btn', { hasText: '이 영상만 변환' }).click();
  await faceCard.locator('.status.done').waitFor({ timeout: 180000 });
  const [offDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    faceCard.locator('.result-actions .btn.primary').click(),
  ]);
  const offPath = path.join(TMP, 'face-off.gif');
  await offDownload.saveAs(offPath);

  await faceCard.locator('.card-actions .btn', { hasText: '편집' }).click();
  await page.locator('.sheet').waitFor();
  await page.waitForTimeout(400);
  await page.locator('.row', { hasText: '자동 얼굴 모자이크' }).locator('.switch').click();
  await page.screenshot({ path: path.join(SHOTS, '06-editor-face.png'), fullPage: false });
  await page.locator('.sheet-foot .btn.primary', { hasText: 'GIF 만들기' }).click();
  await faceCard.locator('.status.working').waitFor({ timeout: 20000 }).catch(() => {});
  await faceCard.locator('.status.done').waitFor({ timeout: 240000 });
  const [onDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    faceCard.locator('.result-actions .btn.primary').click(),
  ]);
  const onPath = path.join(TMP, 'face-on.gif');
  await onDownload.saveAs(onPath);

  const bodyText = await page.locator('body').innerText();
  check(!bodyText.includes('얼굴 감지 모델을 불러오지 못했어요'), '얼굴 감지 모델이 정상 로드됨(폴백 메시지 없음)');

  const fa = decodeGif(offPath);
  const fb = decodeGif(onPath);
  check(fa.W === fb.W && fa.H === fb.H, `비교용 GIF 크기 동일 (${fa.W}x${fa.H})`);
  const bw = 16;
  let changed = 0;
  let total = 0;
  let minX = 1, minY = 1, maxX = 0, maxY = 0;
  for (let by = 0; by + bw <= fa.H; by += bw) {
    for (let bx = 0; bx + bw <= fa.W; bx += bw) {
      let sum = 0;
      for (let y = by; y < by + bw; y++) {
        for (let x = bx; x < bx + bw; x++) {
          const i = (y * fa.W + x) * 4;
          sum += Math.abs(fa.px[i] - fb.px[i]) + Math.abs(fa.px[i + 1] - fb.px[i + 1]) + Math.abs(fa.px[i + 2] - fb.px[i + 2]);
        }
      }
      const mean = sum / (bw * bw * 3);
      total++;
      if (mean > 14) {
        changed++;
        minX = Math.min(minX, bx / fa.W);
        maxX = Math.max(maxX, (bx + bw) / fa.W);
        minY = Math.min(minY, by / fa.H);
        maxY = Math.max(maxY, (by + bw) / fa.H);
      }
    }
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  check(
    changed > 3 && changed / total > 0.02,
    `자동 모자이크로 바뀐 영역이 실제로 존재 (${changed}/${total} 블록, bbox x ${minX.toFixed(2)}~${maxX.toFixed(2)} y ${minY.toFixed(2)}~${maxY.toFixed(2)})`
  );
  check(
    cx > 0.25 && cx < 0.75 && cy > 0.05 && cy < 0.8,
    `바뀐 영역이 화면 중앙 얼굴 위치에 몰려 있음 (중심 ${cx.toFixed(2)}, ${cy.toFixed(2)})`
  );

  const faceOffSize = fs.statSync(offPath).size;
  const faceOnSize = fs.statSync(onPath).size;
  check(faceOnSize > 0 && faceOffSize > 0, `자동 얼굴 모자이크 on/off GIF 생성 (${(faceOnSize / 1024).toFixed(0)}KB / ${(faceOffSize / 1024).toFixed(0)}KB)`);
  check(pageErrors.length === 0, `페이지 JS 예외 없음 (${pageErrors.length}건)`, pageErrors);

  // ---------- 5) MP4 conversion ----------
  console.log('\n[5] MP4 파일 변환');
  await page.setInputFiles('input[type=file]', [path.join(ROOT, 'e2e', 'fixtures', 'sample-c.mp4')]);
  const mp4Card = page.locator('.card', { hasText: 'sample-c.mp4' });
  await mp4Card.locator('.status.ready').waitFor({ timeout: 20000 });
  const mp4Meta = await mp4Card.locator('.meta-line').innerText();
  check(mp4Meta.includes('480×480'), 'MP4 메타데이터(480×480)를 읽음', mp4Meta);
  await mp4Card.locator('.card-actions .btn', { hasText: '이 영상만 변환' }).click();
  await mp4Card.locator('.status.done').waitFor({ timeout: 180000 });
  const mp4Stats = await mp4Card.locator('.stats').innerText();
  check(mp4Stats.includes('fps'), 'MP4(H.264)도 GIF로 변환 완료', mp4Stats);

  // ---------- 6) trim + speed ----------
  console.log('\n[6] 영상별 트림·배속 설정');
  const bCard = page.locator('.card', { hasText: 'sample-b.webm' });
  await bCard.locator('.card-actions .btn', { hasText: '편집' }).click();
  await page.locator('.sheet').waitFor();
  await page.waitForTimeout(300);
  await page.locator('.chip', { hasText: '3초' }).click();
  await page.locator('.seg button', { hasText: '2x' }).click();
  const summary = await page.locator('.summary').innerText();
  check(summary.includes('1.5초') && /2[0-9]장/.test(summary), '트림 3초 + 2배속 → 결과 1.5초·약 23프레임', summary.replace(/\n/g, ' '));
  await page.screenshot({ path: path.join(SHOTS, '08-editor-trim.png'), fullPage: false });
  await page.locator('.sheet-foot .btn.primary', { hasText: 'GIF 만들기' }).click();
  await bCard.locator('.status.done').waitFor({ timeout: 120000 });
  const [trimDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    bCard.locator('.result-actions .btn.primary').click(),
  ]);
  const trimPath = path.join(TMP, 'trim.gif');
  await trimDownload.saveAs(trimPath);
  const trimReader = new GifReader(fs.readFileSync(trimPath));
  check(
    trimReader.numFrames() >= 20 && trimReader.numFrames() <= 25,
    `2배속 GIF 프레임 수 ${trimReader.numFrames()} (15fps × 1.5초)`
  );
  check(trimReader.width === 405 && trimReader.height === 720, `세로 영상 405×720 유지`, `${trimReader.width}x${trimReader.height}`);

  // ---------- 7) auto-face model failure fallback ----------
  console.log('\n[7] 얼굴 감지 모델 실패 시 폴백');
  const ctx2 = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    acceptDownloads: true,
    serviceWorkers: 'block',
  });
  const page2 = await ctx2.newPage();
  await ctx2.route('**/models/*.tflite', (route) => route.abort());
  await page2.goto(BASE, { waitUntil: 'networkidle' });
  await page2.setInputFiles('input[type=file]', [path.join(ROOT, 'e2e', 'fixtures', 'sample-a.webm')]);
  const fbCard = page2.locator('.card').first();
  await fbCard.locator('.status.ready').waitFor({ timeout: 30000 });
  await fbCard.locator('.card-actions .btn', { hasText: '편집' }).click();
  await page2.locator('.sheet').waitFor();
  await page2.waitForTimeout(300);
  await page2.locator('.row', { hasText: '자동 얼굴 모자이크' }).locator('.switch').click();
  await page2.locator('.sheet-foot .btn.primary', { hasText: 'GIF 만들기' }).click();
  await fbCard.locator('.status.done').waitFor({ timeout: 180000 });
  const notice = await fbCard.locator('.notice').innerText().catch(() => '');
  check(notice.includes('불러오지 못했어요'), '모델 로드 실패해도 변환은 완료되고 안내 문구가 표시됨', notice);
  await page2.screenshot({ path: path.join(SHOTS, '09-face-fallback.png'), fullPage: false });
  await ctx2.close();

  await page.screenshot({ path: path.join(SHOTS, '07-final.png'), fullPage: true });

  fs.writeFileSync(
    path.join(ROOT, 'e2e', 'report.json'),
    JSON.stringify({ when: new Date().toISOString(), results, failures, pageErrors }, null, 2)
  );
} catch (err) {
  console.error('E2E ERROR:', err);
  failures.push(String(err?.message || err));
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}

console.log('\n===== RESULT =====');
console.log(failures.length ? `FAILURES: ${failures.length}` : 'ALL CHECKS PASSED');
for (const f of failures) console.log(' -', f);
if (serverLog && failures.length) console.log('--- server log ---\n', serverLog.slice(-2000));
process.exit(failures.length ? 1 : 0);
