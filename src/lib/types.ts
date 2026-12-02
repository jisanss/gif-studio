export type Speed = 1 | 1.25 | 1.5 | 2;
export type TargetMB = 0 | 10 | 15 | 20;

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
};
