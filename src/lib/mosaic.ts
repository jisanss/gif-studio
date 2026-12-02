import { FaceDetector, FilesetResolver } from '@mediapipe/tasks-vision';
import type { Region, Rect } from './types';
import { clamp } from './util';

let detectorPromise: Promise<FaceDetector> | null = null;

export function faceModelAvailable(): boolean {
  return typeof WebAssembly !== 'undefined';
}

/** Loads the on-device MediaPipe face detector once per session. */
export function loadFaceDetector(): Promise<FaceDetector> {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      const base = import.meta.env.BASE_URL || '/';
      const fileset = await FilesetResolver.forVisionTasks(`${base}mediapipe/wasm`);
      return FaceDetector.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: `${base}models/blaze_face_short_range.tflite`,
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        minDetectionConfidence: 0.4,
        minSuppressionThreshold: 0.3,
      });
    })().catch((err) => {
      detectorPromise = null;
      throw err;
    });
  }
  return detectorPromise;
}

let lastTimestamp = 0;

/** Runs detection on a canvas and returns normalized boxes with a safety margin. */
export function detectFaces(detector: FaceDetector, canvas: HTMLCanvasElement): Rect[] {
  // MediaPipe VIDEO mode needs strictly increasing timestamps, across conversions too.
  lastTimestamp = Math.max(lastTimestamp + 1, Math.round(performance.now()));
  const result = detector.detectForVideo(canvas, lastTimestamp);
  const w = canvas.width;
  const h = canvas.height;
  const boxes: Rect[] = [];
  for (const det of result.detections || []) {
    const box = det.boundingBox;
    if (!box) continue;
    const mx = box.width * 0.12;
    const my = box.height * 0.16;
    const x = clamp((box.originX - mx) / w, 0, 1);
    const y = clamp((box.originY - my) / h, 0, 1);
    const bw = clamp((box.width + mx * 2) / w, 0.01, 1 - x);
    const bh = clamp((box.height + my * 2) / h, 0.01, 1 - y);
    boxes.push({ x, y, w: bw, h: bh });
  }
  return boxes;
}

let tempCanvas: HTMLCanvasElement | null = null;

function getTempCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (!tempCanvas) tempCanvas = document.createElement('canvas');
  const ctx = tempCanvas.getContext('2d');
  if (!ctx) throw new Error('canvas_unsupported');
  return { canvas: tempCanvas, ctx };
}

/** Pixelates one normalized rectangle in place. */
export function pixelateRect(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  blockPx: number
): void {
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const sx = Math.round(rect.x * cw);
  const sy = Math.round(rect.y * ch);
  const sw = Math.round(rect.w * cw);
  const sh = Math.round(rect.h * ch);
  if (sw < 2 || sh < 2) return;

  const block = Math.max(3, Math.round(blockPx));
  const smallW = Math.max(1, Math.round(sw / block));
  const smallH = Math.max(1, Math.round(sh / block));

  const { canvas: tmp, ctx: tctx } = getTempCanvas();
  if (tmp.width !== smallW || tmp.height !== smallH) {
    tmp.width = smallW;
    tmp.height = smallH;
  }
  tctx.imageSmoothingEnabled = true;
  tctx.clearRect(0, 0, smallW, smallH);
  tctx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, smallW, smallH);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, smallW, smallH, sx, sy, smallW * block, smallH * block);
  ctx.restore();
}

export function applyMosaics(
  ctx: CanvasRenderingContext2D,
  regions: Region[],
  faces: Rect[],
  blockPx: number
): void {
  for (const r of faces) pixelateRect(ctx, r, blockPx);
  for (const r of regions) pixelateRect(ctx, r, blockPx);
}

export function drawRegionOutline(
  ctx: CanvasRenderingContext2D,
  region: Region,
  selected: boolean
): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  const x = region.x * w;
  const y = region.y * h;
  const rw = region.w * w;
  const rh = region.h * h;
  ctx.save();
  ctx.lineWidth = selected ? 2 : 1.5;
  ctx.strokeStyle = selected ? '#ff5c9d' : 'rgba(255,255,255,0.75)';
  ctx.setLineDash(selected ? [] : [6, 4]);
  ctx.strokeRect(x, y, rw, rh);
  ctx.restore();
}
