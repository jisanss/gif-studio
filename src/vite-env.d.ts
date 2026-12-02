/// <reference types="vite/client" />

declare module 'gifenc' {
  export type Palette = number[][];

  export interface WriteFrameOptions {
    palette: Palette;
    delay?: number;
    repeat?: number;
    transparent?: boolean;
    transparentIndex?: number;
    dispose?: number;
    first?: boolean;
  }

  export interface GIFEncoderInstance {
    writeFrame(index: Uint8Array, width: number, height: number, opts?: WriteFrameOptions): void;
    finish(): void;
    bytes(): Uint8Array;
    bytesView(): Uint8Array;
    reset(): void;
  }

  export function GIFEncoder(opts?: { auto?: boolean; initialCapacity?: number }): GIFEncoderInstance;

  export function quantize(
    rgba: Uint8Array | Uint8ClampedArray,
    maxColors: number,
    opts?: {
      format?: 'rgb565' | 'rgb444' | 'rgba4444';
      oneBitAlpha?: boolean | number;
      clearAlpha?: boolean;
      clearAlphaThreshold?: number;
      clearAlphaColor?: number;
    }
  ): Palette;

  export function applyPalette(
    rgba: Uint8Array | Uint8ClampedArray,
    palette: Palette,
    format?: 'rgb565' | 'rgb444' | 'rgba4444'
  ): Uint8Array;

  export function nearestColorIndex(
    colors: Palette,
    pixel: number[],
    distanceFn?: (a: number[], b: number[]) => number
  ): number;
  export function nearestColorIndexWithDistance(
    colors: Palette,
    pixel: number[],
    distanceFn?: (a: number[], b: number[]) => number
  ): [number, number];
  export function prequantize(rgba: Uint8Array | Uint8ClampedArray, opts?: Record<string, unknown>): void;
}

declare const __APP_VERSION__: string;
declare const __BUILD_TIME__: string;
declare const __BUILD_ID__: string;
