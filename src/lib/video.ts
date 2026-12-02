import { clamp } from './util';

export interface VideoMeta {
  duration: number;
  width: number;
  height: number;
  thumb: string;
}

/**
 * iOS Safari only decodes real pixels for a `<video>` that lives in the document
 * and has been played once (muted autoplay is allowed). A detached element — or one
 * that never played — hands back black or empty frames on seek, which is exactly what
 * makes a capture flicker. So every capture video is parked in a small, invisible host
 * that is still laid out and painted: 64×64 at 1% opacity. (A 2px `contain: strict`
 * box was small enough for the compositor to skip decoding entirely on iOS.)
 */
const HOST_ID = 'gif-studio-video-host';

function ensureHost(): HTMLElement {
  let host = document.getElementById(HOST_ID);
  if (host) return host;
  host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = [
    'position:fixed',
    'left:0',
    'bottom:0',
    'width:64px',
    'height:64px',
    'overflow:hidden',
    'opacity:0.01',
    'pointer-events:none',
    'z-index:0',
  ].join(';');
  document.body.appendChild(host);
  return host;
}

export function createVideoElement(url: string): HTMLVideoElement {
  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('muted', '');
  video.setAttribute('disablepictureinpicture', '');
  video.preload = 'auto';
  video.autoplay = false;
  video.style.cssText = 'width:64px;height:64px;object-fit:contain;';
  // Every source is a local object URL, so no CORS attribute is set: asking for
  // 'anonymous' on some Safari builds taints the canvas and breaks getImageData.
  ensureHost().appendChild(video);
  video.src = url;
  return video;
}

export function releaseVideo(video: HTMLVideoElement): void {
  try {
    video.pause();
  } catch {
    /* ignore */
  }
  video.removeAttribute('src');
  try {
    video.load();
  } catch {
    /* ignore */
  }
  if (video.parentNode) video.parentNode.removeChild(video);
}

export function waitForEvent(el: HTMLMediaElement, name: string, timeoutMs = 15000): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      el.removeEventListener(name, onEvent);
      el.removeEventListener('error', onError);
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };
    const onEvent = () => finish();
    const onError = () => finish(new Error('video_error'));
    const timer = setTimeout(() => finish(new Error('timeout')), timeoutMs);
    el.addEventListener(name, onEvent, { once: true });
    el.addEventListener('error', onError, { once: true });
  });
}

const nextFrame: (cb: () => void) => void =
  typeof window !== 'undefined' && 'requestAnimationFrame' in window
    ? (cb) => {
        requestAnimationFrame(() => cb());
      }
    : (cb) => setTimeout(cb, 16);

/** Resolves once a video frame has been presented (requestVideoFrameCallback when it works). */
let rvfcUsable: boolean | null = null;

export function waitForVideoFrame(video: HTMLVideoElement, timeoutMs = 400): Promise<void> {
  return new Promise((resolve) => {
    type WithRvfc = HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    const v = video as WithRvfc;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      // Some engines never fire the callback for a paused element after a seek;
      // stop paying the timeout on every frame once that is known.
      if (rvfcUsable === null) rvfcUsable = false;
      finish();
    }, timeoutMs);

    if (rvfcUsable === false || typeof v.requestVideoFrameCallback !== 'function') {
      nextFrame(finish);
      return;
    }
    try {
      v.requestVideoFrameCallback(() => {
        if (rvfcUsable === null) rvfcUsable = true;
        nextFrame(finish);
      });
    } catch {
      rvfcUsable = false;
      nextFrame(finish);
    }
  });
}

const usableDuration = (value: number): boolean => Number.isFinite(value) && value > 0.05;

/**
 * The duration some iPhone clips report is `Infinity`, `NaN` or 0 until the media is
 * actually driven: HEVC `.MOV` from the camera roll, iCloud "optimise storage" files
 * and fragmented MP4 all do this. Without a real duration the trim end collapses to
 * `start + 0.1` and a 0.1 s clip — two frames — is what came out of the app.
 *
 * Seeking far past the end makes Safari materialise the real value; `seekable` is the
 * second opinion. Returns 0 when nothing usable is available, and the caller must then
 * stop with an explanation instead of encoding a two-frame clip.
 */
export async function resolveDuration(video: HTMLVideoElement): Promise<number> {
  if (usableDuration(video.duration)) return video.duration;

  try {
    video.currentTime = 1e7;
    await waitForEvent(video, 'durationchange', 2500).catch(() => undefined);
    await waitForEvent(video, 'seeked', 2500).catch(() => undefined);
  } catch {
    /* ignore */
  }

  let duration = usableDuration(video.duration) ? video.duration : 0;
  if (!duration && video.seekable && video.seekable.length) {
    const end = video.seekable.end(video.seekable.length - 1);
    if (usableDuration(end)) duration = end;
    else if (video.seekable.length && usableDuration(video.seekable.start(0) + end)) {
      duration = end - video.seekable.start(0);
    }
  }

  try {
    video.currentTime = 0;
    await waitForEvent(video, 'seeked', 2000).catch(() => undefined);
  } catch {
    /* ignore */
  }
  return duration;
}

/**
 * Loads metadata and forces the decoder to produce a real frame.
 * The muted play()/pause() pair is what unlocks frame decoding on iOS Safari;
 * a video that has never played draws black on seek.
 * Returns the resolved duration (0 when the device refuses to report one).
 */
export async function prepareVideo(video: HTMLVideoElement): Promise<number> {
  if (!(video.readyState >= 1 && Number.isFinite(video.duration))) {
    try {
      video.load();
    } catch {
      /* ignore */
    }
    if (video.readyState < 1) {
      await waitForEvent(video, 'loadedmetadata');
    }
    if (!Number.isFinite(video.duration)) {
      await waitForEvent(video, 'durationchange', 5000).catch(() => undefined);
    }
  }

  if (video.readyState < 2) {
    await waitForEvent(video, 'loadeddata', 8000).catch(() => undefined);
  }

  try {
    await video.play();
    video.pause();
    if (video.currentTime > 0.001) video.currentTime = 0;
  } catch {
    // Autoplay can be blocked (low power mode). A seek still primes most devices.
    try {
      video.currentTime = 0.001;
      await waitForEvent(video, 'seeked', 3000).catch(() => undefined);
    } catch {
      /* ignore */
    }
  }
  await waitForVideoFrame(video);

  return resolveDuration(video);
}

/** Seek and resolve once the frame at `time` is actually decoded and painted. */
export async function seekTo(video: HTMLVideoElement, time: number): Promise<void> {
  const max = Math.max(0, (Number.isFinite(video.duration) ? video.duration : time) - 0.02);
  const target = clamp(time, 0, max);

  if (Math.abs(video.currentTime - target) < 0.001 && video.readyState >= 2) {
    await waitForVideoFrame(video);
    return;
  }

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, 5000);
    video.addEventListener('seeked', finish, { once: true });
    try {
      video.currentTime = target;
    } catch {
      finish();
    }
  });

  await waitForVideoFrame(video);
}

export interface FrameStats {
  /** Mean alpha, 0–255. */
  alpha: number;
  /** Mean luminance, 0–255. */
  mean: number;
  /** max − min luminance over the sample. */
  range: number;
}

const SAMPLE = 24;

/** Cheap 24×24 sample of whatever was just drawn. */
export function frameStats(source: CanvasImageSource, w: number, h: number): FrameStats {
  const canvas = probeCanvas();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { alpha: 255, mean: 128, range: 128 };
  ctx.clearRect(0, 0, SAMPLE, SAMPLE);
  try {
    ctx.drawImage(source, 0, 0, w, h, 0, 0, SAMPLE, SAMPLE);
  } catch {
    return { alpha: 0, mean: 0, range: 0 };
  }
  return statsOfData(ctx.getImageData(0, 0, SAMPLE, SAMPLE).data);
}

export function statsOfData(data: Uint8ClampedArray | Uint8Array): FrameStats {
  let min = 255;
  let max = 0;
  let alpha = 0;
  let mean = 0;
  const pixels = Math.floor(data.length / 4);
  for (let i = 0; i < data.length; i += 4) {
    alpha += data[i + 3];
    const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    mean += l;
    if (l < min) min = l;
    if (l > max) max = l;
  }
  if (!pixels) return { alpha: 0, mean: 0, range: 0 };
  return { alpha: alpha / pixels, mean: mean / pixels, range: max - min };
}

/**
 * A capture that produced nothing: fully transparent, or pure black with no variation.
 * Real footage — even a night shot — carries noise well above this.
 */
export function isBlank(stats: FrameStats): boolean {
  return stats.alpha < 8 || (stats.mean < 8 && stats.range < 6);
}

export function imageDataStats(img: ImageData): FrameStats {
  const { width, height, data } = img;
  const stepX = Math.max(1, Math.floor(width / SAMPLE));
  const stepY = Math.max(1, Math.floor(height / SAMPLE));
  let min = 255;
  let max = 0;
  let alpha = 0;
  let mean = 0;
  let n = 0;
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const i = (y * width + x) * 4;
      alpha += data[i + 3];
      const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      mean += l;
      if (l < min) min = l;
      if (l > max) max = l;
      n++;
    }
  }
  if (!n) return { alpha: 0, mean: 0, range: 0 };
  return { alpha: alpha / n, mean: mean / n, range: max - min };
}

let probe: HTMLCanvasElement | null = null;
function probeCanvas(): HTMLCanvasElement {
  if (!probe) {
    probe = document.createElement('canvas');
    probe.width = SAMPLE;
    probe.height = SAMPLE;
  }
  return probe;
}

/**
 * Seeks, draws and makes sure a real frame landed on the canvas.
 * Returns false when every attempt still produced a blank capture, so the caller can
 * borrow a neighbouring frame instead of encoding a black one.
 */
export async function drawVideoFrame(
  video: HTMLVideoElement,
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  time: number
): Promise<boolean> {
  const max = Math.max(0, (Number.isFinite(video.duration) ? video.duration : time) - 0.02);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt === 0) {
      await seekTo(video, time);
    } else {
      // Nudge the decoder around the target: a re-seek of a hair earlier forces iOS to
      // re-render, and a later nudge recovers clips whose first frame is a fade-in.
      const offset = attempt === 1 ? -0.04 : attempt === 2 ? 0.05 : -0.1;
      try {
        video.currentTime = clamp(time + offset, 0, max);
        await waitForEvent(video, 'seeked', 2000).catch(() => undefined);
      } catch {
        /* ignore */
      }
      await waitForVideoFrame(video, 300);
    }

    ctx.clearRect(0, 0, w, h);
    try {
      ctx.drawImage(video, 0, 0, w, h);
    } catch {
      /* not ready yet */
    }
    if (!isBlank(frameStats(ctx.canvas, w, h))) return true;

    // Blank capture: retry with a play/pause kick before the next attempt.
    try {
      await video.play();
      video.pause();
    } catch {
      /* ignore */
    }
    await waitForVideoFrame(video, 250);
  }
  return false;
}

export interface PlaybackCapture {
  frames: ImageData[];
  blank: boolean[];
}

/**
 * Last-resort capture: play the clip and take frames from the running decoder, which is
 * exactly the path iOS always renders. Seeking can be refused on some clips (a black
 * first frame forever); playback cannot, so it takes over when seeking fails often.
 */
export async function captureByPlayback(opts: {
  video: HTMLVideoElement;
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  start: number;
  end: number;
  count: number;
  signal?: AbortSignal;
  onProgress?: (index: number) => void;
}): Promise<PlaybackCapture | null> {
  const { video, ctx, w, h, start, end, count } = opts;
  const frames: ImageData[] = new Array(count);
  const blank: boolean[] = new Array(count).fill(true);

  await seekTo(video, start).catch(() => undefined);
  try {
    await video.play();
  } catch {
    return null;
  }

  const span = Math.max(0.1, end - start);
  const deadline = performance.now() + (span + 4) * 1000;

  await new Promise<void>((resolve) => {
    let next = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };

    const grab = (index: number) => {
      ctx.clearRect(0, 0, w, h);
      try {
        ctx.drawImage(video, 0, 0, w, h);
      } catch {
        return;
      }
      const img = ctx.getImageData(0, 0, w, h);
      frames[index] = img;
      blank[index] = isBlank(imageDataStats(img));
    };

    const tick = () => {
      if (opts.signal?.aborted) {
        try {
          video.pause();
        } catch {
          /* ignore */
        }
        finish();
        return;
      }
      const t = video.currentTime;
      const target = Math.min(count - 1, Math.floor(((t - start) / span) * count));
      while (next <= target && next < count) {
        grab(next);
        opts.onProgress?.(next);
        next++;
      }
      if (next >= count || video.ended || t >= end - 0.01 || performance.now() > deadline) {
        try {
          video.pause();
        } catch {
          /* ignore */
        }
        finish();
        return;
      }
      nextFrame(tick);
    };

    video.addEventListener('ended', finish, { once: true });
    nextFrame(tick);
    setTimeout(finish, (span + 5) * 1000);
  });

  try {
    video.pause();
  } catch {
    /* ignore */
  }

  let grabbed = 0;
  for (let i = 0; i < count; i++) {
    if (frames[i]) grabbed++;
    else frames[i] = blankFrame(w, h);
  }
  if (!grabbed) return null;
  return { frames, blank };
}

function blankFrame(w: number, h: number): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  return new ImageData(data, w, h);
}

export async function loadVideoMeta(url: string): Promise<VideoMeta> {
  const video = createVideoElement(url);
  try {
    const duration = await prepareVideo(video);
    const width = video.videoWidth || 640;
    const height = video.videoHeight || 360;

    const thumbTime = Math.min(Math.max(0.1, duration * 0.25), Math.max(0.1, duration - 0.1));

    const scale = Math.min(1, 360 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(2, Math.round(width * scale));
    canvas.height = Math.max(2, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    let thumb = '';
    if (ctx) {
      const ok = await drawVideoFrame(video, ctx, canvas.width, canvas.height, thumbTime);
      if (ok) thumb = canvas.toDataURL('image/jpeg', 0.72);
    }
    return { duration, width, height, thumb };
  } finally {
    releaseVideo(video);
  }
}
