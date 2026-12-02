import type { Watermark, WatermarkColor, WatermarkPosition } from './types';
import { clamp } from './util';

/**
 * Blog signature stamp, drawn after the video frame (and after the mosaic) so it is
 * burned into every encoded frame exactly as the user sees it in the preview.
 *
 * Everything is sized from the shorter side of the canvas, so the same settings look
 * identical in the preview canvas (CSS pixels × dpr) and in the final 360–1080px GIF.
 */
const FONT_STACK =
  "'Apple SD Gothic Neo', 'Noto Sans KR', 'Malgun Gothic', 'Nanum Gothic', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

const SIZE_RATIO: Record<Watermark['size'], number> = {
  small: 0.03,
  medium: 0.042,
  large: 0.058,
};

const COLORS: Record<WatermarkColor, { fill: string; plate: string; shadow: string }> = {
  white: { fill: '255,255,255', plate: '0,0,0', shadow: '0,0,0' },
  black: { fill: '20,20,22', plate: '255,255,255', shadow: '255,255,255' },
  beige: { fill: '243,232,214', plate: '32,27,20', shadow: '0,0,0' },
};

const POSITIONS: WatermarkPosition[] = [
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'center',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
];

export function isWatermarkActive(watermark?: Watermark | null): boolean {
  return Boolean(watermark && watermark.text.trim());
}

export function watermarkPositionList(): WatermarkPosition[] {
  return POSITIONS;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/** Draws the stamp onto `ctx` at its current size. No-op for empty text. */
export function drawWatermark(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  watermark?: Watermark | null
): void {
  if (!watermark || !isWatermarkActive(watermark) || w < 8 || h < 8) return;

  const lines = watermark.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3);
  if (!lines.length) return;

  const opacity = clamp(watermark.opacity, 5, 100) / 100;
  const shortSide = Math.min(w, h);
  const fontPx = Math.max(8, Math.round(shortSide * SIZE_RATIO[watermark.size]));
  const lineHeight = fontPx * 1.26;
  const padX = fontPx * 0.5;
  const padY = fontPx * 0.3;
  const colors = COLORS[watermark.color];

  ctx.save();
  ctx.font = `700 ${fontPx}px ${FONT_STACK}`;
  ctx.textBaseline = 'top';

  const widths = lines.map((line) => ctx.measureText(line).width);
  const textW = Math.max(...widths);
  const blockW = textW + (watermark.background ? padX * 2 : 0);
  const blockH = (lines.length - 1) * lineHeight + fontPx + (watermark.background ? padY * 2 : 0);

  const margin = clamp((watermark.margin / 100) * shortSide, 0, shortSide * 0.15);
  const position = watermark.position;
  const horizontal = position.endsWith('-left') ? 'left' : position.endsWith('-right') ? 'right' : 'center';
  const vertical = position.startsWith('top') ? 'top' : position.startsWith('bottom') ? 'bottom' : 'middle';

  const left =
    horizontal === 'left'
      ? margin
      : horizontal === 'right'
        ? w - margin - blockW
        : (w - blockW) / 2;
  const top =
    vertical === 'top'
      ? margin
      : vertical === 'bottom'
        ? h - margin - blockH
        : (h - blockH) / 2;

  if (watermark.background) {
    ctx.fillStyle = `rgba(${colors.plate},${(opacity * 0.42).toFixed(3)})`;
    roundedRect(ctx, left, top, blockW, blockH, fontPx * 0.4);
    ctx.fill();
  }

  if (watermark.shadow) {
    ctx.shadowColor = `rgba(${colors.shadow},${(opacity * 0.55).toFixed(3)})`;
    ctx.shadowBlur = Math.max(2, fontPx * 0.3);
    ctx.shadowOffsetY = Math.max(1, fontPx * 0.08);
  }
  ctx.fillStyle = `rgba(${colors.fill},${opacity.toFixed(3)})`;
  ctx.textAlign = 'left';

  const textLeft = watermark.background ? left + padX : left;
  const textTop = watermark.background ? top + padY : top;
  for (let i = 0; i < lines.length; i++) {
    const lineLeft =
      horizontal === 'center' ? textLeft + (textW - widths[i]) / 2 : horizontal === 'right' ? textLeft + textW - widths[i] : textLeft;
    ctx.fillText(lines[i], lineLeft, textTop + i * lineHeight);
  }

  ctx.restore();
}
