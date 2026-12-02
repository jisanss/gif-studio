import { useCallback, useRef } from 'react';
import { clamp } from '../lib/util';

interface Props {
  duration: number;
  start: number;
  end: number;
  playhead: number;
  onChange: (start: number, end: number) => void;
  onScrub?: (time: number) => void;
}

const MIN_GAP = 0.25;

export default function TrimSlider({ duration, start, end, playhead, onChange, onScrub }: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<null | 'start' | 'end'>(null);

  const timeAt = useCallback(
    (clientX: number): number => {
      const el = trackRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      return ratio * duration;
    },
    [duration]
  );

  const onPointerDown = (e: React.PointerEvent) => {
    if (duration <= 0) return;
    const t = timeAt(e.clientX);
    const dStart = Math.abs(t - start);
    const dEnd = Math.abs(t - end);
    dragRef.current = dStart <= dEnd ? 'start' : 'end';
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    applyDrag(t);
  };

  const applyDrag = (t: number) => {
    const mode = dragRef.current;
    if (!mode) return;
    if (mode === 'start') {
      const nextStart = clamp(t, 0, Math.max(0, end - MIN_GAP));
      onChange(nextStart, end);
      onScrub?.(nextStart);
    } else {
      const nextEnd = clamp(t, Math.min(duration, start + MIN_GAP), duration);
      onChange(start, nextEnd);
      onScrub?.(nextEnd);
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    applyDrag(timeAt(e.clientX));
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  const pct = (v: number) => `${duration > 0 ? (clamp(v, 0, duration) / duration) * 100 : 0}%`;

  return (
    <div className="trim">
      <div
        className="trim-track"
        ref={trackRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className="trim-rail" />
        <div
          className="trim-selected"
          style={{ left: pct(start), width: `${duration > 0 ? ((end - start) / duration) * 100 : 0}%` }}
        />
        <div className="trim-playhead" style={{ left: pct(playhead) }} />
        <div className="trim-thumb" style={{ left: pct(start) }} />
        <div className="trim-thumb" style={{ left: pct(end) }} />
      </div>
      <div className="trim-labels">
        <span>
          시작 <b>{start.toFixed(1)}s</b>
        </span>
        <span>
          구간 <b>{(end - start).toFixed(1)}s</b>
        </span>
        <span>
          끝 <b>{end.toFixed(1)}s</b>
        </span>
      </div>
    </div>
  );
}
