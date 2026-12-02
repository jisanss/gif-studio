export type Speed = 0.25 | 0.5 | 0.75 | 1 | 1.25 | 1.5 | 2;
export type TargetMB = 0 | 10 | 15 | 20;

export type WatermarkSize = 'small' | 'medium' | 'large';
export type WatermarkColor = 'white' | 'black' | 'beige';
export type WatermarkPosition =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'middle-left'
  | 'center'
  | 'middle-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';

/** Blog signature / watermark burned onto every frame of the GIF. */
export interface Watermark {
  text: string;
  size: WatermarkSize;
  /** 20–100 (%). Text and background both fade with it. */
  opacity: number;
  color: WatermarkColor;
  /** Soft translucent plate behind the text. */
  background: boolean;
  shadow: boolean;
  position: WatermarkPosition;
  /** Distance from the edge, in % of the shorter side (0–10). */
  margin: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Region extends Rect {
  id: string;
}

export interface ClipSettings {
  start: number;
  end: number;
  speed: Speed;
  targetMB: TargetMB;
  autoFace: boolean;
  regions: Region[];
  block: number;
  dither: boolean;
  maxRes: number;
  fps: number;
  watermark: Watermark;
}

export interface AttemptInfo {
  width: number;
  height: number;
  fps: number;
  bytes: number;
  frames: number;
  ok: boolean;
}

export interface GifResult {
  blob: Blob;
  url: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  bytes: number;
  attemptMs: number;
  attempts: AttemptInfo[];
  overTarget: boolean;
  targetBytes: number;
  /** Length of the produced GIF in seconds. */
  duration?: number;
  /** How the pixels were taken from the video. */
  captureMode?: 'seek' | 'playback';
  /** Blank captures that were replaced by a neighbouring frame. */
  repairedFrames?: number;
  faceError?: string;
}

export type ItemStatus = 'probing' | 'ready' | 'working' | 'done' | 'error' | 'canceled';

export interface Progress {
  phase: 'extract' | 'face' | 'encode' | 'finalize';
  percent: number;
  message: string;
  attempt: number;
  attempts: number;
  width?: number;
  height?: number;
  fps?: number;
}

export interface QueueItem {
  id: string;
  file: File;
  url: string;
  name: string;
  duration: number;
  width: number;
  height: number;
  thumb: string;
  settings: ClipSettings;
  status: ItemStatus;
  progress: Progress | null;
  result: GifResult | null;
  error: string | null;
  include: boolean;
}

export const DEFAULT_SETTINGS: Omit<ClipSettings, 'start' | 'end'> = {
  speed: 1,
  targetMB: 15,
  autoFace: false,
  regions: [],
  block: 10,
  dither: true,
  maxRes: 720,
  fps: 15,
  watermark: {
    text: '',
    size: 'medium',
    opacity: 85,
    color: 'white',
    background: true,
    shadow: true,
    position: 'bottom-right',
    margin: 3.5,
  },
};
