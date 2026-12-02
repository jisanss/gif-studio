import { useEffect, useRef, useState } from 'react';
import { MAX_FRAMES } from '../lib/convert';
import type { ClipSettings, QueueItem, Speed, TargetMB, WatermarkPosition } from '../lib/types';
import { DEFAULT_SETTINGS } from '../lib/types';
import { clamp, formatBytes, formatTime } from '../lib/util';
import { isWatermarkActive, watermarkPositionList } from '../lib/watermark';
import MosaicStage from './MosaicStage';
import TrimSlider from './TrimSlider';

interface Props {
  item: QueueItem;
  onSettingsChange: (settings: ClipSettings) => void;
  onApplyAll: (settings: ClipSettings) => void;
  onClose: () => void;
  onConvert: () => void;
}

const SLOW_SPEEDS: Speed[] = [0.25, 0.5, 0.75];
const SPEEDS: Speed[] = [1, 1.25, 1.5, 2];
const POSITION_LABELS: Record<WatermarkPosition, string> = {
  'top-left': '좌측 상단',
  'top-center': '상단 가운데',
  'top-right': '우측 상단',
  'middle-left': '좌측 가운데',
  center: '정가운데',
  'middle-right': '우측 가운데',
  'bottom-left': '좌측 하단',
  'bottom-center': '하단 가운데',
  'bottom-right': '우측 하단',
};
const WATERMARK_COLORS = [
  { value: 'white' as const, label: '화이트' },
  { value: 'black' as const, label: '블랙' },
  { value: 'beige' as const, label: '베이지' },
];
const TARGETS: { value: TargetMB; label: string }[] = [
  { value: 10, label: '10MB' },
  { value: 15, label: '15MB' },
  { value: 20, label: '20MB' },
  { value: 0, label: '원본' },
];

export default function EditorSheet({ item, onSettingsChange, onApplyAll, onClose, onConvert }: Props) {
  const [settings, setSettings] = useState<ClipSettings>(item.settings);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(item.settings.start);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editMode, setEditMode] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const update = (patch: Partial<ClipSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    onSettingsChange(next);
  };

  const seek = (t: number) => {
    const v = videoRef.current;
    const target = clamp(t, 0, item.duration);
    setTime(target);
    if (v) {
      try {
        v.currentTime = target;
      } catch {
        /* ignore */
      }
    }
  };

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.playbackRate = settings.speed;
  }, [settings.speed]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v) {
        setTime(v.currentTime);
        if (v.currentTime >= settings.end - 0.03) {
          try {
            v.currentTime = settings.start;
          } catch {
            /* ignore */
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, settings.start, settings.end]);

  useEffect(() => {
    return () => {
      videoRef.current?.pause();
    };
  }, []);

  const togglePlay = async () => {
    const v = videoRef.current;
    if (!v) return;
    if (playing) {
      v.pause();
      setPlaying(false);
      return;
    }
    if (v.currentTime < settings.start || v.currentTime >= settings.end) {
      seek(settings.start);
    }
    v.playbackRate = settings.speed;
    try {
      await v.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  };

  const duration = item.duration;
  const outDuration = Math.max(0.1, (settings.end - settings.start) / settings.speed);
  const frames = Math.max(1, Math.round(outDuration * settings.fps));
  const framesCapped = frames > MAX_FRAMES;
  const watermarkOn = isWatermarkActive(settings.watermark);
  const scale = Math.min(1, settings.maxRes / Math.max(1, Math.max(item.width, item.height)));
  const outW = Math.max(2, Math.round(item.width * scale));
  const outH = Math.max(2, Math.round(item.height * scale));

  const setPreset = (seconds: number) => {
    const start = settings.start;
    const end = Math.min(duration, start + seconds);
    update({ start: Math.min(start, Math.max(0, duration - 0.3)), end });
    seek(start);
  };

  return (
    <div className="sheet">
      <div className="sheet-head">
        <button className="btn icon ghost" aria-label="닫기" onClick={onClose}>
          ✕
        </button>
        <div className="sheet-title">
          <b>{item.name}</b>
          <span>
            {item.width}×{item.height} · {item.duration > 0 ? formatTime(item.duration) : '길이 확인 필요'}
          </span>
        </div>
        <button
          className="btn small ghost"
          onClick={() => {
            update({
              start: 0,
              end: item.duration,
              speed: 1,
              targetMB: 15,
              autoFace: false,
              regions: [],
              block: 10,
              dither: true,
              maxRes: 720,
              fps: 15,
              watermark: { ...DEFAULT_SETTINGS.watermark },
            });
            setSelectedId(null);
          }}
        >
          초기화
        </button>
      </div>

      <div className="sheet-body">
        <div
          className="stage"
          style={{
            aspectRatio: `${item.width} / ${item.height}`,
            maxWidth: `calc(56vh * ${item.width} / ${item.height})`,
            width: '100%',
            margin: '0 auto',
          }}
        >
          <div className="stage-inner" style={{ aspectRatio: `${item.width} / ${item.height}` }}>
            <video
              ref={videoRef}
              src={item.url}
              playsInline
              muted
              preload="auto"
              onLoadedMetadata={() => {
                const v = videoRef.current;
                if (!v) {
                  seek(settings.start);
                  return;
                }
                // iOS Safari paints nothing for a video that never played, so the
                // first seek would leave the canvas blank. Prime it, then seek.
                Promise.resolve(v.play())
                  .catch(() => undefined)
                  .then(() => {
                    v.pause();
                    seek(settings.start);
                  });
              }}
              onPause={() => setPlaying(false)}
            />
            <MosaicStage
              videoRef={videoRef}
              regions={settings.regions}
              selectedId={selectedId}
              block={settings.block}
              watermark={settings.watermark}
              editMode={editMode}
              playing={playing}
              currentTime={time}
              onRegionsChange={(regions) => update({ regions })}
              onSelect={setSelectedId}
            />
            <span className="stage-hint">
              {editMode ? '손가락으로 영역을 그리세요' : playing ? '미리보기 재생 중' : '모자이크 편집을 켜면 영역을 그릴 수 있어요'}
            </span>
            <span className="stage-badge">
              {time.toFixed(1)}s / {item.duration.toFixed(1)}s
            </span>
          </div>
        </div>

        <div className="play-row">
          <button className="play-btn" onClick={togglePlay} aria-label={playing ? '일시정지' : '재생'}>
            {playing ? (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                <rect x="3" y="2" width="4" height="12" rx="1" />
                <rect x="9" y="2" width="4" height="12" rx="1" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                <path d="M4 2.5v11a1 1 0 0 0 1.5.86l9-5.5a1 1 0 0 0 0-1.72l-9-5.5A1 1 0 0 0 4 2.5Z" />
              </svg>
            )}
          </button>
          <div className="time-read">
            <b>
              {time.toFixed(1)}s
            </b>
            <span>/ {(settings.end - settings.start).toFixed(1)}s 구간</span>
          </div>
          <div style={{ flex: 1 }} />
          <button
            className="btn small ghost"
            onClick={() => {
              update({ start: time, end: Math.min(duration, time + Math.max(0.5, settings.end - settings.start)) });
            }}
          >
            현재 위치를 시작으로
          </button>
        </div>

        <TrimSlider
          duration={duration}
          start={settings.start}
          end={settings.end}
          playhead={time}
          onChange={(start, end) => update({ start, end })}
          onScrub={(t) => {
            videoRef.current?.pause();
            setPlaying(false);
            seek(t);
          }}
        />

        <div className="chips">
          <button className="chip" onClick={() => { update({ start: 0, end: duration }); seek(0); }}>
            전체 구간
          </button>
          {[3, 5, 10].map((s) => (
            <button key={s} className="chip" onClick={() => setPreset(s)}>
              {s}초
            </button>
          ))}
          <button
            className="chip"
            onClick={() => {
              const start = Math.max(0, Math.min(settings.start, settings.end - 0.5));
              update({ start, end: start + Math.min(settings.end - start, 10) });
            }}
          >
            앞 10초
          </button>
        </div>

        <div className="block">
          <div className="block-head">
            <h3>배속</h3>
            <span>GIF 재생 속도</span>
          </div>
          <div className="seg">
            {SLOW_SPEEDS.map((s) => (
              <button key={s} className={settings.speed === s ? 'on' : ''} onClick={() => update({ speed: s })}>
                {s}x
              </button>
            ))}
          </div>
          <div className="seg" style={{ marginTop: 6 }}>
            {SPEEDS.map((s) => (
              <button key={s} className={settings.speed === s ? 'on' : ''} onClick={() => update({ speed: s })}>
                {s}x
              </button>
            ))}
          </div>
          <div className="hint" style={{ marginTop: 8 }}>
            {settings.speed < 1
              ? `${settings.speed}x 슬로우모션 — 결과 길이가 ${(1 / settings.speed).toFixed(1)}배로 늘어나요. 프레임이 많아지면 FPS를 자동으로 낮춰 15MB에 맞춥니다.`
              : '1x가 원본 속도예요. 0.25x·0.5x·0.75x로 느리게 재생할 수 있습니다.'}
          </div>
        </div>

        <div className="block">
          <div className="block-head">
            <h3>목표 용량</h3>
            <span>넘으면 해상도·FPS를 자동으로 낮춰 15MB 이하 최고 화질</span>
          </div>
          <div className="seg">
            {TARGETS.map((t) => (
              <button
                key={t.value}
                className={settings.targetMB === t.value ? 'on' : ''}
                onClick={() => update({ targetMB: t.value })}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="hint" style={{ marginTop: 8 }}>
            {settings.targetMB === 0
              ? '원본 화질 모드 — 용량 제한 없이 설정한 최대 해상도·FPS로 한 번에 변환합니다.'
              : `결과가 ${settings.targetMB}MB를 넘으면 720→640→540→480→360px, 15→12→10→8fps 순으로 자동 조정합니다.`}
          </div>
        </div>

        <div className="block">
          <div className="block-head">
            <h3>화질</h3>
            <span>블로그 첨부용</span>
          </div>
          <div className="seg" style={{ marginBottom: 8 }}>
            {[15, 20, 12, 10].map((f) => (
              <button key={f} className={settings.fps === f ? 'on' : ''} onClick={() => update({ fps: f })}>
                {f}fps
              </button>
            ))}
          </div>
          <div className="seg">
            {[720, 1080, 540].map((r) => (
              <button key={r} className={settings.maxRes === r ? 'on' : ''} onClick={() => update({ maxRes: r })}>
                {r}p
              </button>
            ))}
          </div>
          <div className="row">
            <div className="label">
              디더링
              <small>그라데이션을 부드럽게 (파일이 조금 커져요)</small>
            </div>
            <div
              className={`switch${settings.dither ? ' on' : ''}`}
              role="switch"
              aria-checked={settings.dither}
              onClick={() => update({ dither: !settings.dither })}
            />
          </div>
        </div>

        <div className="block">
          <div className="block-head">
            <h3>워터마크 · 서명</h3>
            <span>블로그 서명처럼 모든 프레임에 새기기</span>
          </div>
          <input
            type="text"
            className="wm-input"
            maxLength={60}
            value={settings.watermark.text}
            aria-label="워터마크 문구"
            placeholder="예: @지선의 하루 · blog.naver.com/zisan"
            onChange={(e) =>
              update({ watermark: { ...settings.watermark, text: e.target.value } })
            }
          />

          <div className="wm-grid">
            <div className="wm-col">
              <span className="wm-label">글자 크기</span>
              <div className="seg">
                {(
                  [
                    { value: 'small' as const, label: '소' },
                    { value: 'medium' as const, label: '중' },
                    { value: 'large' as const, label: '대' },
                  ]
                ).map((s) => (
                  <button
                    key={s.value}
                    className={settings.watermark.size === s.value ? 'on' : ''}
                    onClick={() => update({ watermark: { ...settings.watermark, size: s.value } })}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              <span className="wm-label" style={{ marginTop: 10 }}>
                색상
              </span>
              <div className="wm-colors">
                {WATERMARK_COLORS.map((c) => (
                  <button
                    key={c.value}
                    className={`wm-color${settings.watermark.color === c.value ? ' on' : ''}`}
                    aria-label={c.label}
                    aria-pressed={settings.watermark.color === c.value}
                    onClick={() => update({ watermark: { ...settings.watermark, color: c.value } })}
                  >
                    <span className={`swatch ${c.value}`} />
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="wm-col">
              <span className="wm-label">위치</span>
              <div className="pos-grid" role="group" aria-label="워터마크 위치">
                {watermarkPositionList().map((p) => (
                  <button
                    key={p}
                    type="button"
                    className={`pos-cell${settings.watermark.position === p ? ' on' : ''}`}
                    aria-label={POSITION_LABELS[p]}
                    aria-pressed={settings.watermark.position === p}
                    onClick={() => update({ watermark: { ...settings.watermark, position: p } })}
                  >
                    <span />
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="slider-row">
            <span className="wm-slider-label">투명도</span>
            <input
              type="range"
              min={20}
              max={100}
              step={5}
              aria-label="워터마크 투명도"
              value={settings.watermark.opacity}
              onChange={(e) =>
                update({ watermark: { ...settings.watermark, opacity: Number(e.target.value) } })
              }
            />
            <span className="hint" style={{ width: 38, textAlign: 'right' }}>
              {settings.watermark.opacity}%
            </span>
          </div>
          <div className="slider-row">
            <span className="wm-slider-label">여백</span>
            <input
              type="range"
              min={0}
              max={10}
              step={0.5}
              aria-label="워터마크 여백"
              value={settings.watermark.margin}
              onChange={(e) =>
                update({ watermark: { ...settings.watermark, margin: Number(e.target.value) } })
              }
            />
            <span className="hint" style={{ width: 38, textAlign: 'right' }}>
              {settings.watermark.margin}%
            </span>
          </div>

          <div className="row">
            <div className="label">
              반투명 배경
              <small>밝은 영상에서도 글자가 보이게 뒤판을 깝니다</small>
            </div>
            <div
              className={`switch${settings.watermark.background ? ' on' : ''}`}
              role="switch"
              aria-checked={settings.watermark.background}
              onClick={() =>
                update({ watermark: { ...settings.watermark, background: !settings.watermark.background } })
              }
            />
          </div>
          <div className="row">
            <div className="label">
              그림자
              <small>네이버 블로그 서명 느낌의 은은한 그림자</small>
            </div>
            <div
              className={`switch${settings.watermark.shadow ? ' on' : ''}`}
              role="switch"
              aria-checked={settings.watermark.shadow}
              onClick={() =>
                update({ watermark: { ...settings.watermark, shadow: !settings.watermark.shadow } })
              }
            />
          </div>
          <div className="hint" style={{ marginTop: 6 }}>
            {watermarkOn
              ? '미리보기 위에 바로 보여요. GIF로 만들면 모든 프레임에 같은 위치로 합성됩니다.'
              : '문구를 입력하면 미리보기와 GIF에 바로 얹혀요. 줄바꿈은 Shift+Enter 대신 메모장에서 붙여넣어 주세요.'}
          </div>
        </div>

        <div className="block">
          <div className="block-head">
            <h3>모자이크</h3>
            <span>얼굴·번호판·간판 가리기</span>
          </div>
          <div className="row">
            <div className="label">
              자동 얼굴 모자이크
              <small>온디바이스 AI가 프레임마다 얼굴을 찾아 가립니다</small>
            </div>
            <div
              className={`switch${settings.autoFace ? ' on' : ''}`}
              role="switch"
              aria-checked={settings.autoFace}
              onClick={() => update({ autoFace: !settings.autoFace })}
            />
          </div>
          <div className="row">
            <div className="label">
              영역 직접 편집
              <small>영상을 드래그해 사각 영역 추가 · 이동 · 삭제</small>
            </div>
            <div
              className={`switch${editMode ? ' on' : ''}`}
              role="switch"
              aria-checked={editMode}
              onClick={() => {
                setEditMode(!editMode);
                if (!editMode) setPlaying(false);
                videoRef.current?.pause();
              }}
            />
          </div>
          <div className="slider-row">
            <span className="hint" style={{ width: 64, whiteSpace: 'nowrap' }}>
              픽셀 강도
            </span>
            <input
              type="range"
              min={4}
              max={24}
              step={1}
              aria-label="픽셀 강도"
              value={settings.block}
              onChange={(e) => update({ block: Number(e.target.value) })}
            />
            <span className="hint" style={{ width: 30, textAlign: 'right' }}>
              {settings.block}
            </span>
          </div>
          {settings.regions.length > 0 ? (
            <div className="region-list">
              {settings.regions.map((r, i) => (
                <span className="region-chip" key={r.id}>
                  영역 {i + 1}
                  <button
                    aria-label={`영역 ${i + 1} 삭제`}
                    onClick={() => update({ regions: settings.regions.filter((x) => x.id !== r.id) })}
                  >
                    ✕
                  </button>
                </span>
              ))}
              <button className="chip" onClick={() => update({ regions: [] })}>
                모두 지우기
              </button>
            </div>
          ) : (
            <div className="hint">아직 수동 영역이 없습니다. ‘영역 직접 편집’을 켜고 영상 위를 드래그하세요.</div>
          )}
          {settings.autoFace && (
            <div className="hint" style={{ marginTop: 8 }}>
              자동 얼굴 모자이크는 변환할 때 적용됩니다. 처음 한 번은 감지 모델(약 230KB)을 기기에 내려받아요.
            </div>
          )}
        </div>

        <div className="summary">
          <span>
            결과 길이 <b>{outDuration.toFixed(1)}초</b>
          </span>
          <span>
            프레임 <b>{framesCapped ? `${MAX_FRAMES}장 자동 조정` : `${frames}장`}</b>
          </span>
          <span>
            최대 해상도 <b>{outW}×{outH}</b>
          </span>
          <span>
            목표 <b>{settings.targetMB === 0 ? '원본 화질' : `${settings.targetMB}MB 이하`}</b>
          </span>
          {watermarkOn && (
            <span>
              워터마크 <b>{settings.watermark.text.trim().slice(0, 12)}</b>
            </span>
          )}
        </div>

        <button
          className="btn ghost"
          style={{ width: '100%', marginTop: 10 }}
          onClick={() => onApplyAll(settings)}
        >
          이 설정을 모든 영상에 적용
        </button>
      </div>

      <div className="sheet-foot">
        <button className="btn ghost" onClick={onClose}>
          닫기
        </button>
        <button
          className="btn primary"
          disabled={item.status === 'working' || item.status === 'probing'}
          onClick={() => {
            onConvert();
          }}
        >
          {item.status === 'working' ? '변환 중…' : 'GIF 만들기'}
        </button>
      </div>
    </div>
  );
}
