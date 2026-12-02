import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { zipSync } from 'fflate';
import DiagPanel from './components/DiagPanel';
import EditorSheet from './components/EditorSheet';
import QueueCard from './components/QueueCard';
import { BUILD } from './lib/build';
import { convertToGif } from './lib/convert';
import type { ClipSettings, GifResult, QueueItem } from './lib/types';
import { DEFAULT_SETTINGS } from './lib/types';
import { downloadBlob, safeFileName, uid } from './lib/util';
import { loadVideoMeta } from './lib/video';

const MB = 1024 * 1024;

export default function App() {
  const [items, setItems] = useState<QueueItem[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);

  const itemsRef = useRef<QueueItem[]>(items);
  itemsRef.current = items;
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3400);
  }, []);

  useEffect(() => {
    return () => {
      window.clearTimeout(toastTimer.current);
      for (const item of itemsRef.current) {
        URL.revokeObjectURL(item.url);
        if (item.result) URL.revokeObjectURL(item.result.url);
      }
    };
  }, []);

  const patch = useCallback((id: string, changes: Partial<QueueItem>) => {
    setItems((prev) => {
      const next = prev.map((it) => (it.id === id ? { ...it, ...changes } : it));
      itemsRef.current = next;
      return next;
    });
  }, []);

  const addFiles = useCallback(
    (fileList: FileList | File[]) => {
      const files = Array.from(fileList).filter(
        (f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|ogv|avi|3gp)$/i.test(f.name)
      );
      if (!files.length) {
        showToast('동영상 파일만 불러올 수 있어요');
        return;
      }

      const fresh: QueueItem[] = files.map((file) => ({
        id: uid(),
        file,
        url: URL.createObjectURL(file),
        name: file.name,
        duration: 0,
        width: 0,
        height: 0,
        thumb: '',
        settings: { ...DEFAULT_SETTINGS, start: 0, end: 0 },
        status: 'probing',
        progress: null,
        result: null,
        error: null,
        include: true,
      }));

      setItems((prev) => {
        const next = [...prev, ...fresh];
        itemsRef.current = next;
        return next;
      });

      for (const item of fresh) {
        loadVideoMeta(item.url)
          .then((meta) => {
            const end = meta.duration > 10 ? 10 : meta.duration;
            patch(item.id, {
              duration: meta.duration,
              width: meta.width,
              height: meta.height,
              thumb: meta.thumb,
              status: 'ready',
              settings: { ...item.settings, start: 0, end: Number(end.toFixed(2)) },
            });
          })
          .catch(() => {
            patch(item.id, {
              status: 'error',
              error: '이 영상은 브라우저에서 읽을 수 없어요 (MP4 / MOV / WebM 권장)',
            });
          });
      }

      if (files.length > 1) showToast(`${files.length}개 영상을 큐에 담았어요`);
    },
    [patch, showToast]
  );

  const removeItem = useCallback((id: string) => {
    setItems((prev) => {
      const target = prev.find((it) => it.id === id);
      if (target) {
        URL.revokeObjectURL(target.url);
        if (target.result) URL.revokeObjectURL(target.result.url);
      }
      const next = prev.filter((it) => it.id !== id);
      itemsRef.current = next;
      return next;
    });
    setEditingId((cur) => (cur === id ? null : cur));
  }, []);

  const convertOne = useCallback(
    async (id: string): Promise<'done' | 'error' | 'aborted'> => {
      const item = itemsRef.current.find((it) => it.id === id);
      if (!item) return 'error';
      const controller = new AbortController();
      abortRef.current = controller;

      if (item.result) URL.revokeObjectURL(item.result.url);
      patch(id, {
        status: 'working',
        error: null,
        result: null,
        progress: { phase: 'extract', percent: 0, message: '변환을 준비하는 중…', attempt: 0, attempts: 0 },
      });

      try {
        const result: GifResult = await convertToGif({
          url: item.url,
          settings: item.settings,
          signal: controller.signal,
          onProgress: (progress) => patch(id, { progress }),
        });
        patch(id, { status: 'done', result, progress: null });
        return 'done';
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          patch(id, { status: 'ready', progress: null });
          return 'aborted';
        }
        console.error('convert failed', err);
        const raw = (err as Error)?.message || '';
        const message =
          raw === 'video_error'
            ? '영상을 읽지 못했어요'
            : /[가-힣]/.test(raw)
              ? raw
              : '변환 중 문제가 생겼어요. 구간을 짧게 다시 시도해 주세요.';
        patch(id, { status: 'error', error: message, progress: null });
        return 'error';
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [patch]
  );

  const startBatch = useCallback(
    async (ids?: string[]) => {
      if (runningRef.current) return;
      const targets =
        ids ??
        itemsRef.current.filter((it) => it.status === 'ready' || it.status === 'error').map((it) => it.id);
      if (!targets.length) {
        showToast('변환할 영상이 없어요');
        return;
      }
      runningRef.current = true;
      setRunning(true);
      let done = 0;
      let failed = 0;
      for (const id of targets) {
        const outcome = await convertOne(id);
        if (outcome === 'aborted') break;
        if (outcome === 'done') done++;
        else failed++;
      }
      runningRef.current = false;
      setRunning(false);
      if (done + failed > 0) {
        showToast(failed ? `${done}개 완성 · ${failed}개 실패` : `${done}개 GIF 완성!`);
      }
    },
    [convertOne, showToast]
  );

  const cancelRun = useCallback(() => {
    abortRef.current?.abort();
    showToast('변환을 멈췄어요');
  }, [showToast]);

  const downloadResult = useCallback((item: QueueItem) => {
    if (!item.result) return;
    downloadBlob(item.result.blob, safeFileName(item.name));
  }, []);

  const shareResult = useCallback(
    async (item: QueueItem) => {
      if (!item.result) return;
      const file = new File([item.result.blob], safeFileName(item.name), { type: 'image/gif' });
      const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
      if (nav.canShare?.({ files: [file] }) && nav.share) {
        try {
          await nav.share({ files: [file], title: 'GIF 스튜디오' });
        } catch {
          /* user canceled */
        }
      } else {
        downloadResult(item);
        showToast('이 브라우저는 공유를 지원하지 않아 저장했어요');
      }
    },
    [downloadResult, showToast]
  );

  const doneItems = useMemo(() => items.filter((it) => it.status === 'done' && it.result), [items]);
  const pendingCount = useMemo(
    () => items.filter((it) => it.status === 'ready' || it.status === 'error').length,
    [items]
  );

  const saveAllZip = useCallback(async () => {
    const list = itemsRef.current.filter((it) => it.result);
    if (!list.length) return;
    const files: Record<string, Uint8Array> = {};
    let index = 1;
    for (const item of list) {
      const buffer = new Uint8Array(await item.result!.blob.arrayBuffer());
      let name = safeFileName(item.name, `gif-${index}`);
      let n = index;
      while (files[name]) {
        name = safeFileName(item.name).replace(/\.gif$/, `-${n}.gif`);
        n++;
      }
      files[name] = buffer;
      index++;
    }
    const zipped = zipSync(files, { level: 0 });
    const blob = new Blob([zipped.buffer as ArrayBuffer], { type: 'application/zip' });
    downloadBlob(blob, `gif-studio-${list.length}개.zip`);
    showToast(`${list.length}개 GIF를 ZIP으로 저장했어요`);
  }, [showToast]);

  const shareAll = useCallback(async () => {
    const list = itemsRef.current.filter((it) => it.result);
    if (!list.length) return;
    const files = await Promise.all(
      list.map(
        async (item, index) =>
          new File([item.result!.blob], safeFileName(item.name, `gif-${index + 1}`), { type: 'image/gif' })
      )
    );
    const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
    if (nav.canShare?.({ files }) && nav.share) {
      try {
        await nav.share({ files, title: 'GIF 스튜디오' });
      } catch {
        /* user canceled */
      }
    } else {
      await saveAllZip();
      showToast('여러 파일 공유가 안 되는 브라우저라 ZIP으로 저장했어요');
    }
  }, [saveAllZip, showToast]);

  const editing = editingId ? items.find((it) => it.id === editingId) ?? null : null;

  const updateSettings = useCallback(
    (id: string, settings: ClipSettings) => {
      patch(id, { settings });
    },
    [patch]
  );

  const applySettingsToAll = useCallback(
    (settings: ClipSettings) => {
      setItems((prev) => {
        const next = prev.map((it) => {
          const start = Math.min(it.settings.start, Math.max(0, it.duration - 0.3));
          const end = Math.min(it.duration || settings.end, Math.max(start + 0.3, it.settings.end));
          return { ...it, settings: { ...settings, start, end } };
        });
        itemsRef.current = next;
        return next;
      });
      showToast('모든 영상에 설정을 적용했어요');
    },
    [showToast]
  );

  return (
    <>
      <div className="app">
        <header className="topbar">
          <div className="logo">
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="2.5" y="4.5" width="19" height="15" rx="3.5" stroke="white" strokeWidth="1.8" />
              <path d="M10 9.2l5 2.8-5 2.8V9.2Z" fill="white" />
            </svg>
          </div>
          <div>
            <div className="brand-name">GIF 스튜디오</div>
            <div className="brand-sub">블로그용 고화질 GIF 메이커</div>
          </div>
          <div className="privacy">
            <span className="dot" />기기에서만 처리
          </div>
        </header>

        <section className="hero">
          <h1>
            여러 동영상을
            <br />
            한 번에 <em>고화질 GIF</em>로
          </h1>
          <p>
            아이폰 사파리에서 바로. 구간 자르기 · 슬로우모션 · 블로그 서명 워터마크 · 얼굴 모자이크까지 넣고,
            15MB 이하로 자동 최적화해
            블로그에 올리세요. 영상은 서버로 전송되지 않습니다.
          </p>
        </section>

        <div
          className={`picker${dragging ? ' dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            addFiles(e.dataTransfer.files);
          }}
        >
          <input
            type="file"
            accept="video/*,.mp4,.mov,.webm,.m4v"
            multiple
            aria-label="동영상 불러오기"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <div className="plus">＋</div>
          <strong>동영상 불러오기</strong>
          <span>여러 개를 한 번에 선택해도 됩니다 · MP4 / MOV / WebM</span>
        </div>

        {items.length === 0 ? (
          <div className="empty">
            <div className="tips">
              <div className="tip">
                <b>15MB 자동</b>
                <span>용량 넘으면 화질 단계별 자동 조정</span>
              </div>
              <div className="tip">
                <b>얼굴 모자이크</b>
                <span>온디바이스 감지 + 직접 영역 지정</span>
              </div>
              <div className="tip">
                <b>일괄 변환</b>
                <span>여러 영상을 한 번에 GIF로</span>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="section-head">
              <h2>변환 큐</h2>
              <span className="count-pill">{items.length}</span>
              <div className="spacer" />
              <button
                className="text-btn danger"
                onClick={() => {
                  if (runningRef.current) {
                    showToast('변환 중에는 비울 수 없어요');
                    return;
                  }
                  for (const item of itemsRef.current) {
                    URL.revokeObjectURL(item.url);
                    if (item.result) URL.revokeObjectURL(item.result.url);
                  }
                  setItems([]);
                  itemsRef.current = [];
                }}
              >
                모두 지우기
              </button>
            </div>
            <div className="queue">
              {items.map((item) => (
                <QueueCard
                  key={item.id}
                  item={item}
                  onEdit={() => setEditingId(item.id)}
                  onConvert={() => startBatch([item.id])}
                  onRemove={() => removeItem(item.id)}
                  onDownload={() => downloadResult(item)}
                  onShare={() => shareResult(item)}
                />
              ))}
            </div>
            <div className="empty" style={{ paddingTop: 16 }}>
              사파리 공유 메뉴 → ‘홈 화면에 추가’로 설치하면 앱처럼 전체 화면으로 쓸 수 있어요.
            </div>
          </>
        )}

        <footer className="app-foot">
          <span className="build-pill">
            v{BUILD.version} · {BUILD.id}
          </span>
          <button className="text-btn" onClick={() => setDiagOpen(true)}>
            실기 진단
          </button>
        </footer>
      </div>

      {(pendingCount > 0 || running || doneItems.length > 0) && (
        <div className="dock">
          <div className="dock-inner">
            {running ? (
              <button className="btn primary" onClick={cancelRun}>
                변환 중지
              </button>
            ) : pendingCount > 0 ? (
              <button className="btn primary" onClick={() => startBatch()}>
                전체 일괄 변환 ({pendingCount})
              </button>
            ) : null}
            {doneItems.length > 0 && (
              <>
                <button className="btn" onClick={saveAllZip}>
                  전체 저장
                </button>
                <button className="btn" onClick={shareAll}>
                  전체 공유
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {editing && (
        <EditorSheet
          item={editing}
          onSettingsChange={(settings) => updateSettings(editing.id, settings)}
          onApplyAll={applySettingsToAll}
          onClose={() => setEditingId(null)}
          onConvert={() => {
            setEditingId(null);
            startBatch([editing.id]);
          }}
        />
      )}

      {diagOpen && <DiagPanel onClose={() => setDiagOpen(false)} />}

      {toast && <div className="toast">{toast}</div>}
    </>
  );
}
