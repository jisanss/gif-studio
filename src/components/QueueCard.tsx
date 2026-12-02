import type { QueueItem } from '../lib/types';
import { formatBytes, formatTime, formatTimeShort } from '../lib/util';
import { isWatermarkActive } from '../lib/watermark';

interface Props {
  item: QueueItem;
  onEdit: () => void;
  onConvert: () => void;
  onRemove: () => void;
  onDownload: () => void;
  onShare: () => void;
}

export default function QueueCard({ item, onEdit, onConvert, onRemove, onDownload, onShare }: Props) {
  const s = item.settings;
  const trimmed = s.end - s.start < item.duration - 0.15;
  const progress = item.progress;
  const percent = Math.round(progress?.percent ?? 0);

  const statusText =
    item.status === 'probing'
      ? '영상 정보를 읽는 중…'
      : item.status === 'working'
        ? progress?.message || '변환 중…'
        : item.status === 'done'
          ? `${formatBytes(item.result?.bytes ?? 0)} · ${item.result?.width}×${item.result?.height} · ${item.result?.fps}fps`
          : item.status === 'error'
            ? item.error || '변환 실패'
            : '변환 대기';

  return (
    <div className={`card${item.status === 'working' ? ' working' : ''}`}>
      <div className="card-main">
        <div className="thumb-wrap">
          {item.thumb ? (
            <img src={item.thumb} alt="" />
          ) : (
            <div style={{ display: 'grid', placeItems: 'center', height: '100%', color: '#4c5568', fontSize: 20 }}>
              ▶
            </div>
          )}
          <span className="dur">{formatTimeShort(item.duration)}</span>
          {trimmed && <span className="preset">{formatTimeShort(s.end - s.start)}</span>}
        </div>
        <div className="meta">
          <div className="fname">{item.name}</div>
          <div className="meta-line">
            <span>
              {item.width}×{item.height}
            </span>
            <span>·</span>
            <span>{formatBytes(item.file.size)}</span>
            <span className="tag">{s.targetMB === 0 ? '원본' : `${s.targetMB}MB`}</span>
            <span className="tag">{s.speed}x</span>
            {(s.autoFace || s.regions.length > 0) && <span className="tag">모자이크</span>}
            {isWatermarkActive(s.watermark) && <span className="tag">워터마크</span>}
          </div>
          <div className="status-row">
            <span className={`status ${item.status}`}>
              <span className="led" />
              {statusText}
            </span>
            {item.status === 'working' && (
              <span style={{ marginLeft: 'auto', color: '#cfc4ff', fontVariantNumeric: 'tabular-nums' }}>{percent}%</span>
            )}
          </div>
        </div>
      </div>

      {item.status === 'working' && progress && (
        <div className="progress-box">
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${percent}%` }} />
          </div>
          <div className="progress-meta">
            <span>{progress.message}</span>
            <span>{percent}%</span>
          </div>
        </div>
      )}

      {item.status === 'done' && item.result && (
        <div className="result">
          <div className="result-preview">
            <img src={item.result.url} alt={`${item.name} GIF 미리보기`} />
          </div>
          <div className="stats">
            <span className="stat ok">{formatBytes(item.result.bytes)}</span>
            <span className="stat">
              {item.result.width}×{item.result.height}
            </span>
            <span className="stat">{item.result.fps}fps</span>
            <span className="stat">{item.result.frames}프레임</span>
            {item.result.attempts.length > 1 && (
              <span className="stat">자동 최적화 {item.result.attempts.length}회</span>
            )}
            {item.result.overTarget && (
              <span className="stat warn">목표 {Math.round(item.result.targetBytes / (1024 * 1024))}MB 초과</span>
            )}
          </div>
          {item.result.faceError && <div className="notice">{item.result.faceError}</div>}
          <div className="result-actions">
            <button className="btn primary" onClick={onDownload}>
              저장
            </button>
            <button className="btn" onClick={onShare}>
              공유
            </button>
          </div>
        </div>
      )}

      <div className="card-actions">
        <button className="btn small ghost" onClick={onEdit} disabled={item.status === 'working'}>
          편집
        </button>
        <button
          className="btn small"
          onClick={onConvert}
          disabled={item.status === 'working' || item.status === 'probing'}
        >
          {item.status === 'done' ? '다시 변환' : '이 영상만 변환'}
        </button>
        <button className="btn small icon danger-ghost" aria-label="삭제" onClick={onRemove}>
          ✕
        </button>
      </div>
    </div>
  );
}
