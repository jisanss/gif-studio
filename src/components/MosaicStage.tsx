import { useCallback, useEffect, useRef } from 'react';
import { drawRegionOutline, pixelateRect } from '../lib/mosaic';
import type { Region, Watermark } from '../lib/types';
import { clamp, uid } from '../lib/util';
import { drawWatermark } from '../lib/watermark';

interface Props {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  regions: Region[];
  selectedId: string | null;
  block: number;
  watermark: Watermark;
  editMode: boolean;
  playing: boolean;
  currentTime: number;
  onRegionsChange: (regions: Region[]) => void;
  onSelect: (id: string | null) => void;
}

type Drag =
  | null
  | {
      mode: 'new' | 'move' | 'resize';
      id: string;
      startX: number;
      startY: number;
      origin: Region;
    };

export default function MosaicStage({
  videoRef,
  regions,
  selectedId,
  block,
  watermark,
  editMode,
  playing,
  currentTime,
  onRegionsChange,
  onSelect,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const regionsRef = useRef(regions);
  const blockRef = useRef(block);
  const selectedRef = useRef(selectedId);
  const dragRef = useRef<Drag>(null);

  regionsRef.current = regions;
  blockRef.current = block;
  selectedRef.current = selectedId;

  const watermarkRef = useRef(watermark);
  watermarkRef.current = watermark;

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video || video.readyState < 2 || !video.videoWidth) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(video, 0, 0, w, h);

    const blockPx = Math.max(3, (blockRef.current * w) / 360);
    for (const r of regionsRef.current) {
      pixelateRect(ctx, r, blockPx);
    }
    // Stamp on top of the mosaic, exactly where the encoder will put it.
    drawWatermark(ctx, w, h, watermarkRef.current);
    for (const r of regionsRef.current) {
      drawRegionOutline(ctx, r, r.id === selectedRef.current);
    }
  }, [videoRef]);

  useEffect(() => {
    if (!playing) {
      draw();
      return;
    }
    let raf = 0;
    const tick = () => {
      draw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, draw, regions, block, selectedId, currentTime, watermark]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onFrame = () => draw();
    video.addEventListener('seeked', onFrame);
    video.addEventListener('loadeddata', onFrame);
    return () => {
      video.removeEventListener('seeked', onFrame);
      video.removeEventListener('loadeddata', onFrame);
    };
  }, [videoRef, draw]);

  const pointAt = (e: React.PointerEvent): { x: number; y: number } => {
    const el = overlayRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1),
      y: clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1),
    };
  };

  const hitTest = (x: number, y: number): Region | null => {
    for (let i = regions.length - 1; i >= 0; i--) {
      const r = regions[i];
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return r;
    }
    return null;
  };

  const handleDown = (e: React.PointerEvent) => {
    if (!editMode) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-del]')) return;
    e.preventDefault();
    const p = pointAt(e);
    const hit = hitTest(p.x, p.y);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

    if (hit) {
      onSelect(hit.id);
      const nearCorner = p.x > hit.x + hit.w - 0.07 && p.y > hit.y + hit.h - 0.07;
      dragRef.current = {
        mode: nearCorner ? 'resize' : 'move',
        id: hit.id,
        startX: p.x,
        startY: p.y,
        origin: { ...hit },
      };
      return;
    }

    const fresh: Region = { id: uid(), x: p.x, y: p.y, w: 0.001, h: 0.001 };
    onRegionsChange([...regions, fresh]);
    onSelect(fresh.id);
    dragRef.current = { mode: 'new', id: fresh.id, startX: p.x, startY: p.y, origin: fresh };
  };

  const handleMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const p = pointAt(e);
    const list = regionsRef.current;
    const item = list.find((r) => r.id === drag.id);
    if (!item) return;

    let next: Region = item;
    if (drag.mode === 'new') {
      next = {
        ...item,
        x: Math.min(drag.startX, p.x),
        y: Math.min(drag.startY, p.y),
        w: Math.max(0.001, Math.abs(p.x - drag.startX)),
        h: Math.max(0.001, Math.abs(p.y - drag.startY)),
      };
    } else if (drag.mode === 'move') {
      const dx = p.x - drag.startX;
      const dy = p.y - drag.startY;
      next = {
        ...item,
        x: clamp(drag.origin.x + dx, 0, 1 - item.w),
        y: clamp(drag.origin.y + dy, 0, 1 - item.h),
      };
    } else {
      next = {
        ...item,
        w: clamp(p.x - item.x, 0.02, 1 - item.x),
        h: clamp(p.y - item.y, 0.02, 1 - item.y),
      };
    }
    onRegionsChange(list.map((r) => (r.id === next.id ? next : r)));
  };

  const handleUp = () => {
    const drag = dragRef.current;
    if (drag?.mode === 'new') {
      const item = regionsRef.current.find((r) => r.id === drag.id);
      if (item && (item.w < 0.02 || item.h < 0.02)) {
        onRegionsChange(regionsRef.current.filter((r) => r.id !== drag.id));
        onSelect(null);
      }
    }
    dragRef.current = null;
  };

  return (
    <>
      <canvas ref={canvasRef} />
      <div
        className="overlay"
        ref={overlayRef}
        style={{ pointerEvents: editMode ? 'auto' : 'none' }}
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerUp={handleUp}
        onPointerCancel={handleUp}
      >
        {regions.map((r, i) => {
          const selected = r.id === selectedId;
          return (
            <div
              key={r.id}
              className={`region${selected ? ' selected' : ''}`}
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`,
              }}
            >
              <span
                style={{
                  position: 'absolute',
                  left: 0,
                  top: -18,
                  fontSize: 10,
                  padding: '1px 5px',
                  borderRadius: 4,
                  background: 'rgba(0,0,0,.6)',
                  color: '#fff',
                }}
              >
                {i + 1}
              </span>
              {selected && (
                <>
                  <span className="handle" />
                  <button
                    type="button"
                    className="del"
                    data-del="1"
                    aria-label="영역 삭제"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRegionsChange(regions.filter((x) => x.id !== r.id));
                      onSelect(null);
                    }}
                  >
                    ✕
                  </button>
                </>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
