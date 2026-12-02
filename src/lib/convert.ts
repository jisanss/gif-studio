import { createGifWriter, inspectGif } from './gif';
import { applyMosaics, detectFaces, loadFaceDetector } from './mosaic';
import type { AttemptInfo, ClipSettings, GifResult, Progress, Rect } from './types';
import { clamp, sleep } from './util';
import { drawWatermark, isWatermarkActive } from './watermark';
import {
  captureByPlayback,
  createVideoElement,
  drawVideoFrame,
  imageDataStats,
  isBlank,
  prepareVideo,
  releaseVideo,
} from './video';

const MB = 1024 * 1024;
const CACHE_BUDGET = 100 * MB;
export const MAX_FRAMES = 900;
const SAMPLE_COUNT = 8;
/** Shorter than this and a "clip" is a mistake, not a GIF. */
const MIN_CLIP_SECONDS = 0.2;
/** Above this share of blank captures, seeking is clearly broken on this device. */
const PLAYBACK_FALLBACK_RATIO = 0.25;

export interface ConvertInput {
  url: string;
  settings: ClipSettings;
  onProgress: (progress: Progress) => void;
  signal?: AbortSignal;
}

function fit(srcW: number, srcH: number, maxDim: number): { w: number; h: number } {
  const scale = Math.min(1, maxDim / Math.max(1, Math.max(srcW, srcH)));
  return {
    w: Math.max(2, Math.round(srcW * scale)),
    h: Math.max(2, Math.round(srcH * scale)),
  };
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
}

/**
 * Frames are kept out of the encoder until something real is in them. A frame that
 * stayed blank after every retry borrows its nearest good neighbour: a held frame is
 * invisible to the eye, a black flash is not. Returns −1 when nothing was captured.
 */
function repairBlankFrames(frames: ImageData[], blank: boolean[]): number {
  const good: number[] = [];
  for (let i = 0; i < blank.length; i++) if (!blank[i]) good.push(i);
  if (!good.length) return -1;
  let repaired = 0;
  for (let i = 0; i < blank.length; i++) {
    if (!blank[i]) continue;
    let nearest = good[0];
    let bestDistance = Infinity;
    for (const g of good) {
      const distance = Math.abs(g - i);
      if (distance < bestDistance) {
        bestDistance = distance;
        nearest = g;
      }
    }
    frames[i] = frames[nearest];
    blank[i] = false;
    repaired++;
  }
  return repaired;
}

export async function convertToGif(input: ConvertInput): Promise<GifResult> {
  const { settings, onProgress, signal } = input;
  const started = performance.now();

  const video = createVideoElement(input.url);
  try {
    return await run(video);
  } finally {
    releaseVideo(video);
  }

  async function run(videoEl: HTMLVideoElement): Promise<GifResult> {
    const duration = await prepareVideo(videoEl);
    checkAborted(signal);

    if (!(duration > 0.05)) {
      throw new Error(
        '영상 길이를 읽지 못했어요. 사진 앱에서 이 영상을 한 번 재생한 뒤 다시 시도해 주세요. (iCloud에만 있는 영상은 먼저 내려받아 주세요)'
      );
    }
    if (duration < MIN_CLIP_SECONDS) {
      throw new Error('0.2초보다 짧은 영상은 GIF로 만들 수 없어요. 조금 더 긴 영상을 골라 주세요.');
    }

    const srcW = videoEl.videoWidth || 640;
    const srcH = videoEl.videoHeight || 360;

    const start = clamp(settings.start, 0, Math.max(0, duration - MIN_CLIP_SECONDS));
    const end = clamp(
      settings.end > 0 ? settings.end : duration,
      start + MIN_CLIP_SECONDS,
      duration
    );
    if (end - start < MIN_CLIP_SECONDS - 0.001) {
      throw new Error('0.2초보다 짧은 구간은 GIF로 만들 수 없어요. 구간을 조금 늘려 주세요.');
    }
    const speed = settings.speed;
    const outDuration = Math.max(0.1, (end - start) / speed);

    // Slow motion multiplies the number of output frames (0.25x = 4x the frames of 1x for
    // the same clip). Lower the frame rate before extraction rather than truncating the
    // clip, so the output still plays for the full slowed-down length.
    const MIN_BASE_FPS = 5;
    let baseFps = clamp(Math.round(settings.fps || 15), MIN_BASE_FPS, 30);
    while (baseFps > MIN_BASE_FPS && Math.round(outDuration * baseFps) > MAX_FRAMES) baseFps--;
    if (Math.round(outDuration * baseFps) > MAX_FRAMES) {
      throw new Error(
        '슬로우모션 결과가 너무 길어요 (최대 약 3분). 구간을 줄이거나 배속을 조금 높여 다시 시도해 주세요.'
      );
    }
    const baseCount = clamp(Math.round(outDuration * baseFps), 2, MAX_FRAMES);
    const frameTime = (index: number, fps: number): number => start + (index / fps) * speed;

    const targetBytes = settings.targetMB === 0 ? 0 : settings.targetMB * MB;

    const cacheDims = fit(srcW, srcH, settings.maxRes);
    const cacheEstimate = baseCount * cacheDims.w * cacheDims.h * 4;
    const useCache = cacheEstimate <= CACHE_BUDGET;

    onProgress({ phase: 'extract', percent: 2, message: '영상을 준비하는 중…', attempt: 0, attempts: 0 });

    const cacheCanvas = document.createElement('canvas');
    cacheCanvas.width = cacheDims.w;
    cacheCanvas.height = cacheDims.h;
    const cacheCtx = cacheCanvas.getContext('2d', { willReadFrequently: true });
    if (!cacheCtx) throw new Error('canvas_unsupported');
    const cacheContext: CanvasRenderingContext2D = cacheCtx;

    // ---- frame cache (also used for face detection and for size estimation) ----
    const cache: ImageData[] = [];
    const cacheBlank: boolean[] = [];
    let captureMode: 'seek' | 'playback' = 'seek';
    let repairedFrames = 0;

    if (useCache) {
      // Test seam: open the app with ?playback=1 (or __gifForcePlayback) to exercise the
      // playback fallback path on a desktop browser.
      const forcePlayback =
        typeof window !== 'undefined' &&
        ((window as unknown as { __gifForcePlayback?: boolean }).__gifForcePlayback === true ||
          new URLSearchParams(window.location.search).get('playback') === '1');

      if (!forcePlayback) {
        for (let i = 0; i < baseCount; i++) {
          checkAborted(signal);
          const ok = await drawVideoFrame(videoEl, cacheCtx, cacheDims.w, cacheDims.h, frameTime(i, baseFps));
          cache.push(cacheCtx.getImageData(0, 0, cacheDims.w, cacheDims.h));
          cacheBlank.push(!ok);
          if (i % 2 === 0) {
            onProgress({
              phase: 'extract',
              percent: 2 + (43 * (i + 1)) / baseCount,
              message: `프레임 추출 ${i + 1}/${baseCount}`,
              attempt: 0,
              attempts: 0,
            });
            await sleep(0);
          }
        }
      } else {
        for (let i = 0; i < baseCount; i++) {
          cache.push(cacheCtx.getImageData(0, 0, cacheDims.w, cacheDims.h));
          cacheBlank.push(true);
        }
      }

      const seekBad = cacheBlank.filter(Boolean).length;
      if (baseCount > 1 && seekBad / baseCount > PLAYBACK_FALLBACK_RATIO) {
        // This device will not draw from a seeked video. Take the frames while it plays.
        onProgress({
          phase: 'extract',
          percent: 46,
          message: '재생하면서 프레임을 다시 잡는 중…',
          attempt: 0,
          attempts: 0,
        });
        const playback = await captureByPlayback({
          video: videoEl,
          ctx: cacheCtx,
          w: cacheDims.w,
          h: cacheDims.h,
          start,
          end: Math.min(end, start + (baseCount / baseFps) * speed),
          count: baseCount,
          signal,
          onProgress: (index) => {
            if (index % 4 === 0) {
              onProgress({
                phase: 'extract',
                percent: 46 + (10 * index) / baseCount,
                message: `재생 캡처 ${index + 1}/${baseCount}`,
                attempt: 0,
                attempts: 0,
              });
            }
          },
        });
        const playbackBad = playback ? playback.blank.filter(Boolean).length : Infinity;
        if (playback && playbackBad < seekBad) {
          captureMode = 'playback';
          for (let i = 0; i < baseCount; i++) {
            if (!playback.blank[i] && playback.frames[i]) {
              cache[i] = playback.frames[i];
              cacheBlank[i] = false;
            }
          }
        }
      }

      repairedFrames = repairBlankFrames(cache, cacheBlank);
      if (repairedFrames < 0) {
        throw new Error(
          '아이폰에서 영상 프레임을 읽지 못했어요. 영상을 조금 다른 구간에서 다시 시도하거나, 사진 앱에서 영상을 한 번 재생한 뒤 다시 열어 주세요.'
        );
      }
    }

    /**
     * A short run of consecutive frames used to predict output size. Delta encoding
     * only pays off on neighbouring frames, so scattered samples would over-estimate
     * the size badly; a consecutive run mirrors what the real encode sees.
     */
    async function samples(): Promise<ImageData[]> {
      const wanted = Math.min(SAMPLE_COUNT, baseCount);
      const first = Math.max(0, Math.min(baseCount - wanted, Math.floor(baseCount * 0.35)));
      const out: ImageData[] = [];
      for (let s = 0; s < wanted; s++) {
        const i = first + s;
        if (cache.length) {
          out.push(cache[clamp(i, 0, cache.length - 1)]);
        } else {
          checkAborted(signal);
          await drawVideoFrame(videoEl, cacheContext, cacheDims.w, cacheDims.h, frameTime(i, baseFps));
          out.push(cacheContext.getImageData(0, 0, cacheDims.w, cacheDims.h));
        }
        if (s % 2 === 1) await sleep(0);
      }
      return out;
    }

    // ---- optional on-device face detection ----
    let faceBoxes: Rect[][] | null = null;
    let faceError: string | undefined;
    if (settings.autoFace) {
      onProgress({ phase: 'face', percent: 46, message: '얼굴 감지 모델을 불러오는 중…', attempt: 0, attempts: 0 });
      try {
        const detector = await loadFaceDetector();
        const detDims = fit(srcW, srcH, 320);
        const detCanvas = document.createElement('canvas');
        detCanvas.width = detDims.w;
        detCanvas.height = detDims.h;
        const detCtx = detCanvas.getContext('2d', { willReadFrequently: true });
        if (!detCtx) throw new Error('canvas_unsupported');
        const srcCanvas = document.createElement('canvas');
        srcCanvas.width = cacheDims.w;
        srcCanvas.height = cacheDims.h;
        const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });

        faceBoxes = [];
        for (let i = 0; i < baseCount; i++) {
          checkAborted(signal);
          if (cache.length && srcCtx) {
            srcCtx.putImageData(cache[i], 0, 0);
            detCtx.drawImage(srcCanvas, 0, 0, detDims.w, detDims.h);
          } else {
            await drawVideoFrame(videoEl, detCtx, detDims.w, detDims.h, frameTime(i, baseFps));
          }
          faceBoxes.push(detectFaces(detector, detCanvas));
          if (i % 2 === 0) {
            onProgress({
              phase: 'face',
              percent: 46 + (12 * (i + 1)) / baseCount,
              message: `얼굴 감지 ${i + 1}/${baseCount}`,
              attempt: 0,
              attempts: 0,
            });
            await sleep(0);
          }
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err;
        faceBoxes = null;
        faceError = '얼굴 감지 모델을 불러오지 못했어요. 수동 모자이크만 적용했습니다.';
      }
    }

    // ---- quality ladder ----
    const resLadder = Array.from(new Set([settings.maxRes, 720, 640, 540, 480, 360]))
      .filter((r) => r <= settings.maxRes)
      .sort((a, b) => b - a);
    const fpsLadder = Array.from(new Set([baseFps, 20, 15, 12, 10, 8]))
      .filter((f) => f <= baseFps)
      .sort((a, b) => b - a);

    const candidates: { res: number; fps: number }[] = [];
    for (const res of resLadder) {
      for (const fps of fpsLadder) {
        candidates.push({ res, fps });
      }
    }

    const frameCanvas = document.createElement('canvas');
    const frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });
    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = cacheDims.w;
    sampleCanvas.height = cacheDims.h;
    const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!frameCtx || !sampleCtx) throw new Error('canvas_unsupported');

    /** One real frame at the candidate's size, mosaic included, ready to quantize. */
    let lastGood: ImageData | null = null;
    const renderFrame = async (index: number, fps: number, w: number, h: number): Promise<void> => {
      if (cache.length) {
        const baseIndex = clamp(Math.round((index * baseFps) / fps), 0, cache.length - 1);
        sampleCtx.putImageData(cache[baseIndex], 0, 0);
        frameCtx.clearRect(0, 0, w, h);
        frameCtx.imageSmoothingEnabled = true;
        frameCtx.imageSmoothingQuality = 'high';
        frameCtx.drawImage(sampleCanvas, 0, 0, w, h);
      } else {
        frameCtx.imageSmoothingEnabled = true;
        frameCtx.imageSmoothingQuality = 'high';
        const ok = await drawVideoFrame(videoEl, frameCtx, w, h, frameTime(index, fps));
        if (!ok) {
          if (lastGood && lastGood.width === w && lastGood.height === h) {
            frameCtx.putImageData(lastGood, 0, 0);
          } else {
            throw new Error(
              '아이폰에서 영상 프레임을 읽지 못했어요. 영상을 조금 다른 구간에서 다시 시도해 주세요.'
            );
          }
        } else {
          lastGood = frameCtx.getImageData(0, 0, w, h);
        }
      }
    };

    const facesForBase = (baseIndex: number): Rect[] => {
      if (!faceBoxes || !faceBoxes.length) return [];
      return faceBoxes[clamp(baseIndex, 0, faceBoxes.length - 1)] || [];
    };

    const mosaicAtBase = (baseIndex: number, w: number): void => {
      const faces = facesForBase(baseIndex);
      if (!faces.length && !settings.regions.length) return;
      const blockPx = Math.max(3, (settings.block * w) / 360);
      applyMosaics(frameCtx, settings.regions, faces, blockPx);
    };

    const mosaic = (index: number, fps: number, w: number): void => {
      mosaicAtBase(Math.round((index * baseFps) / fps), w);
    };

    // ---- watermark / blog signature (burned into every frame) ----
    const watermark = isWatermarkActive(settings.watermark) ? settings.watermark : null;

    /**
     * The last gate: a blank frame never reaches the encoder. The blank test runs on the
     * video pixels before the stamp is drawn, otherwise a white signature on an empty
     * frame would pass for real footage.
     */
    const encodeFrame = (writer: ReturnType<typeof createGifWriter>, w: number, h: number): void => {
      const img = frameCtx.getImageData(0, 0, w, h);
      if (isBlank(imageDataStats(img))) {
        throw new Error('빈 프레임이 잡혀 변환을 멈췄어요. 구간을 조금 옮겨 다시 시도해 주세요.');
      }
      if (watermark) {
        drawWatermark(frameCtx, w, h, watermark);
        writer.addFrame(frameCtx.getImageData(0, 0, w, h).data, w, h);
      } else {
        writer.addFrame(img.data, w, h);
      }
    };

    /**
     * Predicts the GIF size of a candidate by encoding a short run of consecutive
     * frames. The old code extrapolated from a full 720p encode, over-estimated the
     * savings of stepping down and dropped to 8fps with 3MB of budget unused.
     */
    const estimate = async (cand: { res: number; fps: number }, sampleFrames: ImageData[]): Promise<number> => {
      const dims = fit(srcW, srcH, cand.res);
      const count = clamp(Math.round(outDuration * cand.fps), 1, MAX_FRAMES);
      const writer = createGifWriter({ fps: cand.fps, dither: settings.dither });
      frameCanvas.width = dims.w;
      frameCanvas.height = dims.h;
      // Mirror what renderFrame does: output frame i comes from cache slot i*baseFps/fps.
      const first = Math.max(0, Math.min(baseCount - sampleFrames.length, Math.floor(baseCount * 0.35)));
      const step = baseFps / cand.fps;
      for (let i = 0; i < sampleFrames.length; i++) {
        checkAborted(signal);
        const baseIndex = Math.round(first + i * step);
        const sampleIndex = clamp(Math.round((baseIndex - first) / Math.max(0.0001, step)), 0, sampleFrames.length - 1);
        sampleCtx.putImageData(sampleFrames[sampleIndex], 0, 0);
        frameCtx.clearRect(0, 0, dims.w, dims.h);
        frameCtx.imageSmoothingEnabled = true;
        frameCtx.imageSmoothingQuality = 'high';
        frameCtx.drawImage(sampleCanvas, 0, 0, dims.w, dims.h);
        mosaicAtBase(baseIndex, dims.w);
        encodeFrame(writer, dims.w, dims.h);
        if (i % 2 === 1) await sleep(0);
      }
      const bytes = writer.finish().byteLength;
      const perFrame = bytes / Math.max(1, sampleFrames.length);
      return perFrame * count;
    };

    const encodeAt = async (cand: { res: number; fps: number }, attemptIndex: number, attemptTotal: number) => {
      const dims = fit(srcW, srcH, cand.res);
      const count = clamp(Math.round(outDuration * cand.fps), 2, MAX_FRAMES);
      frameCanvas.width = dims.w;
      frameCanvas.height = dims.h;

      const writer = createGifWriter({ fps: cand.fps, dither: settings.dither });
      const base = 58;
      const span = attemptTotal > 0 ? 36 / attemptTotal : 36;
      const attemptStart = base + span * attemptIndex;

      for (let i = 0; i < count; i++) {
        checkAborted(signal);
        frameCtx.clearRect(0, 0, dims.w, dims.h);
        await renderFrame(i, cand.fps, dims.w, dims.h);
        mosaic(i, cand.fps, dims.w);
        encodeFrame(writer, dims.w, dims.h);

        if (i % 2 === 0) {
          onProgress({
            phase: 'encode',
            percent: clamp(attemptStart + (span * (i + 1)) / count, 58, 97),
            message: `${attemptIndex + 1}차 시도 · ${dims.w}×${dims.h} · ${cand.fps}fps · ${i + 1}/${count}`,
            attempt: attemptIndex + 1,
            attempts: attemptTotal,
            width: dims.w,
            height: dims.h,
            fps: cand.fps,
          });
          await sleep(0);
        }
      }

      const bytes = writer.finish();

      // Read the file back before handing it over: right frame count, right timing.
      const structure = inspectGif(bytes);
      const expectedCs = Math.round(outDuration * 100);
      const tolerance = Math.max(6, Math.ceil(count * 0.6) + 2);
      if (structure.frames < 1 || structure.delays.some((d) => d < 2)) {
        throw new Error('GIF 프레임 간격이 비정상이에요. 다시 한 번 변환해 주세요.');
      }
      if (Math.abs(structure.totalDelayCs - expectedCs) > tolerance) {
        throw new Error('GIF 재생 시간이 맞지 않아 변환을 멈췄어요. 다시 한 번 변환해 주세요.');
      }

      const info: AttemptInfo = {
        width: dims.w,
        height: dims.h,
        fps: cand.fps,
        bytes: bytes.byteLength,
        frames: count,
        ok: targetBytes === 0 || bytes.byteLength <= targetBytes,
      };
      return { ...info, data: bytes, writtenFrames: structure.frames };
    };

    // ---- pick the best candidate that should still fit the target ----
    let candidateIndex = 0;
    if (targetBytes > 0 && candidates.length > 1) {
      onProgress({ phase: 'encode', percent: 56, message: '최적 화질을 계산하는 중…', attempt: 0, attempts: 0 });
      const sampleFrames = await samples();
      checkAborted(signal);
      for (let i = 0; i < candidates.length; i++) {
        const predicted = await estimate(candidates[i], sampleFrames);
        candidateIndex = i;
        if (predicted <= targetBytes * 0.94) break;
      }
    }

    const attempts: AttemptInfo[] = [];
    let chosen: (AttemptInfo & { data: Uint8Array; writtenFrames: number }) | null = null;
    let best: (AttemptInfo & { data: Uint8Array; writtenFrames: number }) | null = null;
    const maxAttempts = targetBytes === 0 ? 1 : 3;

    for (let n = 0; n < maxAttempts; n++) {
      const cand = candidates[candidateIndex];
      if (!cand) break;
      onProgress({
        phase: 'encode',
        percent: 58,
        message: `${n + 1}차 시도 준비 · ${cand.res}px · ${cand.fps}fps`,
        attempt: n + 1,
        attempts: maxAttempts,
      });

      const encoded = await encodeAt(cand, n, maxAttempts);
      attempts.push({
        width: encoded.width,
        height: encoded.height,
        fps: encoded.fps,
        bytes: encoded.bytes,
        frames: encoded.frames,
        ok: encoded.ok,
      });

      if (targetBytes === 0 || encoded.bytes <= targetBytes) {
        chosen = encoded;
        break;
      }
      if (!best || encoded.bytes < best.bytes) best = encoded;

      // Step down one candidate at a time, skipping ones the measured size rules out.
      let next = -1;
      for (let j = candidateIndex + 1; j < candidates.length; j++) {
        const c = candidates[j];
        const dims = fit(srcW, srcH, c.res);
        const scale = (dims.w * dims.h * c.fps) / Math.max(1, encoded.width * encoded.height * encoded.fps);
        if (encoded.bytes * scale <= targetBytes * 0.94) {
          next = j;
          break;
        }
      }
      if (next < 0) next = candidateIndex + 1;
      if (next >= candidates.length) break;
      candidateIndex = next;
    }

    if (!chosen) chosen = best;

    if (!chosen) {
      throw new Error('변환에 실패했어요. 영상 길이를 줄여 다시 시도해 주세요.');
    }

    onProgress({ phase: 'finalize', percent: 99, message: 'GIF 마무리 중…', attempt: attempts.length, attempts: attempts.length });

    const blob = new Blob([chosen.data.slice()], { type: 'image/gif' });
    const url = URL.createObjectURL(blob);

    return {
      blob,
      url,
      width: chosen.width,
      height: chosen.height,
      fps: chosen.fps,
      frames: chosen.writtenFrames,
      bytes: chosen.bytes,
      attemptMs: performance.now() - started,
      attempts,
      overTarget: targetBytes > 0 && chosen.bytes > targetBytes,
      targetBytes,
      duration: outDuration,
      captureMode,
      repairedFrames,
      ...(faceError ? { faceError } : {}),
    };
  }
}
