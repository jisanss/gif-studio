import { BUILD } from './build';
import { convertToGif } from './convert';
import { inspectGif } from './gif';
import { DEFAULT_SETTINGS } from './types';
import { imageDataStats, isBlank } from './video';

export interface DiagLine {
  label: string;
  value: string;
  ok?: boolean;
}

export interface DiagResult {
  ok: boolean;
  lines: DiagLine[];
}

/** Draws the produced GIF's first frame, so the check is on the file, not the capture. */
async function firstFrameOfGif(url: string): Promise<{ mean: number; range: number; w: number; h: number } | null> {
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    /* fall through to the size check */
  }
  if (!img.naturalWidth) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, 64, 64);
  const stats = imageDataStats(ctx.getImageData(0, 0, 64, 64));
  return { mean: stats.mean, range: stats.range, w: img.naturalWidth, h: img.naturalHeight };
}

/**
 * On-device self test: runs the real conversion pipeline on a clip shipped with the app
 * and checks the file that comes out (frame count, timing, first frame not black).
 * This is how the phone itself reports whether capture works, without a real video.
 */
export async function runSelfTest(onProgress?: (message: string) => void): Promise<DiagResult> {
  const lines: DiagLine[] = [];
  const add = (label: string, value: string, ok?: boolean) => {
    lines.push(ok === undefined ? { label, value } : { label, value, ok });
  };

  add('브라우저', navigator.userAgent.replace(/^Mozilla\/5\.0\s*/, '').slice(0, 110));

  const started = performance.now();
  const response = await fetch(`${import.meta.env.BASE_URL}diag/clip.mp4?v=${BUILD.id}`, { cache: 'no-store' });
  if (!response.ok) {
    add('진단 영상', `불러오기 실패 (${response.status})`, false);
    return { ok: false, lines };
  }
  const sourceUrl = URL.createObjectURL(await response.blob());
  let resultUrl = '';

  try {
    const settings = {
      ...DEFAULT_SETTINGS,
      start: 0,
      end: 0,
      maxRes: 360,
      fps: 15,
      targetMB: 0 as const,
      autoFace: false,
      regions: [],
      dither: true,
    };
    const result = await convertToGif({
      url: sourceUrl,
      settings,
      onProgress: (progress) => onProgress?.(progress.message),
    });
    resultUrl = result.url;

    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    const structure = inspectGif(bytes);
    const seconds = result.duration ?? 0;
    const minDelay = structure.delays.length ? Math.min(...structure.delays) * 10 : 0;

    add('변환 시간', `${((performance.now() - started) / 1000).toFixed(1)}초`);
    add('프레임 수', `${structure.frames}장`, structure.frames >= 20);
    add('재생 길이', `${(structure.totalDelayCs / 100).toFixed(2)}초 / 원본 ${seconds.toFixed(2)}초`, Math.abs(structure.totalDelayCs / 100 - seconds) <= 0.3);
    add('최소 프레임 간격', `${minDelay}ms`, minDelay >= 20);
    add('프레임 추출', result.captureMode === 'playback' ? '재생 캡처(폴백)' : '시킹 캡처');
    if (result.repairedFrames) add('복구한 빈 프레임', `${result.repairedFrames}장`, true);

    const first = await firstFrameOfGif(result.url);
    if (!first) {
      add('첫 프레임', 'GIF를 다시 열지 못했어요', false);
    } else {
      add(
        '첫 프레임 밝기',
        `평균 ${first.mean.toFixed(0)} · 편차 ${first.range.toFixed(0)}`,
        !isBlank({ alpha: 255, mean: first.mean, range: first.range })
      );
      add('GIF 크기', `${first.w}×${first.h} · ${(result.bytes / 1024).toFixed(0)}KB`);
    }
  } catch (err) {
    add('변환', (err as Error)?.message || '실패', false);
  } finally {
    URL.revokeObjectURL(sourceUrl);
    if (resultUrl) window.setTimeout(() => URL.revokeObjectURL(resultUrl), 3000);
  }

  return { ok: lines.every((line) => line.ok !== false), lines };
}
