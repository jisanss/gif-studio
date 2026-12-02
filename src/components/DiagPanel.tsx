import { useState } from 'react';
import { BUILD } from '../lib/build';
import { runSelfTest, type DiagResult } from '../lib/selftest';

interface Props {
  onClose: () => void;
}

/**
 * 실기 진단 — runs the whole conversion pipeline on a clip that ships with the app and
 * reports what the produced GIF actually contains. It answers the one question a
 * desktop test cannot: does this phone, on this build, decode and capture video?
 */
export default function DiagPanel({ onClose }: Props) {
  const [running, setRunning] = useState(false);
  const [step, setStep] = useState('');
  const [result, setResult] = useState<DiagResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setRunning(true);
    setResult(null);
    setError(null);
    setStep('준비 중…');
    try {
      const res = await runSelfTest((message) => setStep(message));
      setResult(res);
    } catch (err) {
      setError((err as Error)?.message || '진단에 실패했어요');
    } finally {
      setRunning(false);
      setStep('');
    }
  };

  return (
    <div className="sheet diag">
      <div className="sheet-head">
        <div className="sheet-title">
          <b>실기 진단</b>
          <span>
            v{BUILD.version} · 빌드 {BUILD.id}
          </span>
        </div>
        <button className="btn ghost small" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="sheet-body">
        <p className="diag-lead">
          앱에 들어 있는 2.5초 테스트 영상을 실제 변환 파이프라인으로 GIF로 만들고, 나온 파일의 프레임
          수·재생 시간·첫 프레임 밝기를 확인합니다. 아이폰에서 초록불이면 이 빌드는 정상이에요.
        </p>

        <button className="btn primary diag-run" onClick={start} disabled={running}>
          {running ? '진단 중…' : result ? '다시 진단' : '진단 시작 (약 5초)'}
        </button>

        {running && <div className="diag-step">{step}</div>}
        {error && <div className="diag-error">{error}</div>}

        {result && (
          <>
            <div className={`diag-verdict ${result.ok ? 'ok' : 'bad'}`}>
              {result.ok ? '정상 — 이 빌드는 아이폰에서 프레임을 제대로 잡습니다' : '문제 있음 — 아래 항목을 확인해 주세요'}
            </div>
            <ul className="diag-list">
              {result.lines.map((line) => (
                <li key={line.label} className={line.ok === undefined ? '' : line.ok ? 'ok' : 'bad'}>
                  <span className="diag-label">{line.label}</span>
                  <span className="diag-value">{line.value}</span>
                </li>
              ))}
            </ul>
          </>
        )}

        <p className="diag-foot">
          빌드 번호가 <b>v1.0.2</b>가 아니면 예전 배포를 열고 있는 거예요. 사파리 주소창의 주소를 새 배포
          주소로 바꾸고, 홈 화면 아이콘도 새로 추가해 주세요.
        </p>
      </div>
    </div>
  );
}
