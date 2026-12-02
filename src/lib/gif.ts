import { GIFEncoder, applyPalette, nearestColorIndex, quantize } from 'gifenc';

type Palette = number[][];

/**
 * Pixels that did not change from the previous frame are written as the
 * transparent index and left in place (`dispose: 1`). Same trick GIFdot and
 * gifsicle use, and it roughly halves the file for a handheld clip.
 * Kept small so slow gradients do not visibly drift between frames.
 */
const DELTA_TOLERANCE = 4;
const TRANSPARENT_INDEX = 255;

/**
 * Floyd–Steinberg error diffusion onto a 256-color palette.
 * gifenc ships quantize/applyPalette without dithering, so this adds it.
 * Pixels in `skip` stay transparent and carry no error.
 */
export function ditherToIndices(
  rgba: Uint8ClampedArray,
  palette: Palette,
  width: number,
  height: number,
  skip?: Uint8Array | null
): Uint8Array {
  const out = new Uint8Array(width * height);
  const cache = new Int16Array(4096).fill(-1);
  const errR = new Float32Array(width + 2);
  const errG = new Float32Array(width + 2);
  const errB = new Float32Array(width + 2);
  const nextR = new Float32Array(width + 2);
  const nextG = new Float32Array(width + 2);
  const nextB = new Float32Array(width + 2);

  for (let y = 0; y < height; y++) {
    nextR.fill(0);
    nextG.fill(0);
    nextB.fill(0);
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (skip && skip[p]) {
        out[p] = TRANSPARENT_INDEX;
        continue;
      }
      const i = p * 4;
      const r = Math.max(0, Math.min(255, rgba[i] + errR[x + 1]));
      const g = Math.max(0, Math.min(255, rgba[i + 1] + errG[x + 1]));
      const b = Math.max(0, Math.min(255, rgba[i + 2] + errB[x + 1]));

      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      let idx = cache[key];
      if (idx < 0) {
        idx = nearestColorIndex(palette, [r | 0, g | 0, b | 0]);
        cache[key] = idx;
      }
      out[p] = idx;

      const c = palette[idx];
      const er = r - c[0];
      const eg = g - c[1];
      const eb = b - c[2];

      errR[x + 2] += (er * 7) / 16;
      errG[x + 2] += (eg * 7) / 16;
      errB[x + 2] += (eb * 7) / 16;
      nextR[x] += (er * 3) / 16;
      nextG[x] += (eg * 3) / 16;
      nextB[x] += (eb * 3) / 16;
      nextR[x + 1] += (er * 5) / 16;
      nextG[x + 1] += (eg * 5) / 16;
      nextB[x + 1] += (eb * 5) / 16;
      nextR[x + 2] += (er * 1) / 16;
      nextG[x + 2] += (eg * 1) / 16;
      nextB[x + 2] += (eb * 1) / 16;
    }
    errR.set(nextR);
    errG.set(nextG);
    errB.set(nextB);
  }
  return out;
}

export interface GifWriter {
  addFrame(rgba: Uint8ClampedArray, width: number, height: number): void;
  finish(): Uint8Array;
  readonly frameCount: number;
}

/**
 * Structural read-back of an encoded GIF: how many frames really landed and what
 * delay each one carries (in 1/100 s, the unit stored in the file). Used to refuse a
 * result that would play wrong before it ever reaches the user.
 */
export interface GifStructure {
  frames: number;
  delays: number[];
  totalDelayCs: number;
  firstFramePaletteColors: number;
}

export function inspectGif(bytes: Uint8Array): GifStructure {
  const out: GifStructure = { frames: 0, delays: [], totalDelayCs: 0, firstFramePaletteColors: 0 };
  if (bytes.length < 14) return out;
  let i = 6;
  const flags = bytes[i + 4];
  const gctSize = flags & 0x80 ? 2 ** ((flags & 7) + 1) : 0;
  i += 7 + gctSize * 3;

  while (i < bytes.length) {
    const block = bytes[i];
    if (block === 0x3b) break; // trailer
    if (block === 0x21) {
      const label = bytes[i + 1];
      i += 2;
      if (label === 0xf9 && bytes[i] === 4) {
        out.delays.push(bytes[i + 2] | (bytes[i + 3] << 8));
        i += 5;
      }
      // every extension ends with a zero-length terminator we now walk over
      while (i < bytes.length && bytes[i] !== 0) i += 1 + bytes[i];
      i += 1;
      continue;
    }
    if (block === 0x2c) {
      const imgFlags = bytes[i + 9];
      const lctSize = imgFlags & 0x80 ? 2 ** ((imgFlags & 7) + 1) : 0;
      if (out.frames === 0) out.firstFramePaletteColors = lctSize || gctSize;
      out.frames++;
      i += 10 + lctSize * 3 + 1; // descriptor + local table + LZW min code size
      while (i < bytes.length && bytes[i] !== 0) i += 1 + bytes[i];
      i += 1;
      continue;
    }
    break;
  }
  out.totalDelayCs = out.delays.reduce((sum, d) => sum + d, 0);
  return out;
}

/**
 * Per-frame delay in milliseconds.
 *
 * gifenc treats `delay` as milliseconds and converts to hundredths itself
 * (`Math.round(delay / 10)`). Handing it centiseconds — as this file used to —
 * stored a 1/100 s delay for a 15fps frame, so the GIF ran 12× too fast and
 * strobed on iOS Safari. Every value here stays in ms.
 */
function frameDelayMs(index: number, fps: number): number {
  // Accumulate in hundredths so the pattern is 7,6,7,7,6… instead of 7,7,7 (5% slow).
  const next = Math.round(((index + 1) * 100) / fps);
  const prev = Math.round((index * 100) / fps);
  return Math.max(2, next - prev) * 10;
}

export interface GifWriterOptions {
  fps: number;
  dither: boolean;
  /** Skip unchanged pixels (frame delta). On by default. */
  delta?: boolean;
}

/** Streaming looping GIF with a 256-color palette per frame. */
export function createGifWriter(options: GifWriterOptions): GifWriter {
  const { fps, dither } = options;
  const delta = options.delta !== false;
  const gif = GIFEncoder();
  const delayCache = new Map<number, number>();
  const delayFor = (index: number): number => {
    let value = delayCache.get(index);
    if (value === undefined) {
      value = frameDelayMs(index, fps);
      delayCache.set(index, value);
    }
    return value;
  };

  let frames = 0;
  let previous: Uint8ClampedArray | null = null;
  let pendingDelay = 0;
  let lastFrame: { w: number; h: number; palette: Palette } | null = null;

  return {
    get frameCount() {
      return frames;
    },
    addFrame(rgba, width, height) {
      const pixels = width * height;
      const palette = quantize(rgba, 255, { format: 'rgb444' });
      // Index 255 must exist in the table to serve as the transparent slot.
      while (palette.length < 256) palette.push([0, 0, 0]);

      let skip: Uint8Array | null = null;
      if (delta && previous && previous.length === rgba.length) {
        skip = new Uint8Array(pixels);
        let skipped = 0;
        for (let p = 0, i = 0; p < pixels; p++, i += 4) {
          const dr = rgba[i] - previous[i];
          const dg = rgba[i + 1] - previous[i + 1];
          const db = rgba[i + 2] - previous[i + 2];
          if (
            dr <= DELTA_TOLERANCE &&
            dr >= -DELTA_TOLERANCE &&
            dg <= DELTA_TOLERANCE &&
            dg >= -DELTA_TOLERANCE &&
            db <= DELTA_TOLERANCE &&
            db >= -DELTA_TOLERANCE
          ) {
            skip[p] = 1;
            skipped++;
          }
        }
        // A shutter-static frame needs no data at all. Its display time moves to the
        // next frame that does carry pixels, so the clip keeps its real duration.
        if (skipped === pixels) {
          pendingDelay += delayFor(frames);
          frames++;
          previous = new Uint8ClampedArray(rgba);
          return;
        }
      }

      const indices = dither
        ? ditherToIndices(rgba, palette, width, height, skip)
        : applyPalette(rgba, palette, 'rgb444');
      if (skip && !dither) {
        for (let p = 0; p < pixels; p++) if (skip[p]) indices[p] = TRANSPARENT_INDEX;
      }

      gif.writeFrame(indices, width, height, {
        palette,
        delay: delayFor(frames) + pendingDelay,
        repeat: frames === 0 ? 0 : undefined,
        transparent: Boolean(skip),
        transparentIndex: TRANSPARENT_INDEX,
        // 1 = "do not dispose": the previous frame stays on screen, which is what
        // makes transparent deltas work. 2 (restore to background) blinks.
        dispose: 1,
      });
      lastFrame = { w: width, h: height, palette };
      pendingDelay = 0;
      frames++;
      previous = new Uint8ClampedArray(rgba);
    },
    finish() {
      // A clip that ends on a held shot leaves its display time in `pendingDelay`, with
      // no following frame to carry it. Without this, the GIF ends that much earlier
      // (noticeable when a slow-motion tail holds still). A fully transparent frame on
      // top of the last one holds the picture for the rest of the time.
      if (pendingDelay > 0 && lastFrame) {
        const indices = new Uint8Array(lastFrame.w * lastFrame.h).fill(TRANSPARENT_INDEX);
        gif.writeFrame(indices, lastFrame.w, lastFrame.h, {
          palette: lastFrame.palette,
          delay: pendingDelay,
          transparent: true,
          transparentIndex: TRANSPARENT_INDEX,
          dispose: 1,
        });
        pendingDelay = 0;
      }
      gif.finish();
      return gif.bytes();
    },
  };
}
