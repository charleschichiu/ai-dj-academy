import { useCallback, useEffect, useRef, useState } from 'react';
import { synthEngine } from '../audio/synthEngine';
import { evaluateCalibration } from '../engine/scoring';
import type { AudioOutputType, CalibrationRecord } from '../types';

interface CalibrationPanelProps {
  latestCalibration: CalibrationRecord | null;
  stopSignalRef?: React.MutableRefObject<(() => void) | null>;
  onCalibrationComplete: (record: CalibrationRecord) => void;
  onSwitchToLunch: () => void;
  onProceedToPractice: (allowBluetoothWarmup: boolean) => void;
}

const OUTPUT_OPTIONS: Array<{ type: AudioOutputType; title: string; note: string }> = [
  { type: 'studio_monitors', title: '居家监听音箱', note: '推荐 · 低延迟低频准' },
  { type: 'wired_headphones', title: '有线耳机 / Beats 插线', note: '推荐 · 3.5mm / USB-C' },
  { type: 'builtin_speakers', title: 'MacBook 内置扬声器', note: '可用 · 低延迟' },
  { type: 'bluetooth_a2dp', title: '蓝牙头戴 Beats（无线）', note: '约 180ms · 建议午休模式' },
];

export function CalibrationPanel({
  latestCalibration,
  stopSignalRef,
  onCalibrationComplete,
  onSwitchToLunch,
  onProceedToPractice,
}: CalibrationPanelProps) {
  const [outputType, setOutputType] = useState<AudioOutputType>(
    latestCalibration?.audioOutputType ?? 'studio_monitors'
  );
  const [running, setRunning] = useState(false);
  const [currentBeat, setCurrentBeat] = useState(-1);
  const [tapCount, setTapCount] = useState(0);
  const [padPressed, setPadPressed] = useState(false);
  const [result, setResult] = useState<CalibrationRecord | null>(latestCalibration);

  const tapsRef = useRef<number[]>([]);
  const totalBeats = 16;

  const stopCalibration = useCallback(() => {
    synthEngine.stopAll();
    setRunning(false);
    setCurrentBeat(-1);
  }, []);

  useEffect(() => {
    if (stopSignalRef) stopSignalRef.current = stopCalibration;
    return () => {
      if (stopSignalRef) stopSignalRef.current = null;
      synthEngine.stopAll();
    };
  }, [stopCalibration, stopSignalRef]);

  const handleTap = useCallback(
    (eventTimeStamp?: number) => {
      if (!running) return;
      const tAudio = synthEngine.eventTimeToAudioTime(eventTimeStamp);
      tapsRef.current.push(tAudio);
      setTapCount(tapsRef.current.length);
      setPadPressed(true);
      window.setTimeout(() => setPadPressed(false), 75);
    },
    [running]
  );

  useEffect(() => {
    if (!running) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        handleTap(e.timeStamp);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [running, handleTap]);

  const startCalibration = async () => {
    await synthEngine.unlock();
    tapsRef.current = [];
    setTapCount(0);
    setCurrentBeat(0);
    setRunning(true);
    const passive = synthEngine.getPassiveLatencyInfo();

    synthEngine.startCalibrationClick(
      totalBeats,
      120,
      (beatIdx) => setCurrentBeat(beatIdx),
      (beatAudioTimes) => {
        setRunning(false);
        setCurrentBeat(-1);
        const rec = evaluateCalibration({
          tapAudioTimes: tapsRef.current,
          beatAudioTimes,
          baseLatencyMs: passive.baseLatencyMs,
          outputLatencyMs: passive.outputLatencyMs,
          audioOutputType: outputType,
        });
        setResult(rec);
        onCalibrationComplete(rec);
      }
    );
  };

  return (
    <section className="deck-panel" id="calibration-panel">
      <div className="panel-header">
        <div>
          <h2>10 秒设备音频延迟校准</h2>
          <p>
            先测准你当前音响/耳机的固定输出延迟，系统才能把「硬件延迟」与「你的真实节奏感」彻底分开。
            <span className="mono">（全程不请求麦克风权限，保护 Beats 立体声音质）</span>
          </p>
        </div>
        {!running && (
          latestCalibration ? (
            <button
              id="btn-skip-cached-cal"
              type="button"
              className="btn btn-ghost"
              onClick={() => onProceedToPractice(!latestCalibration.isTimingQualified)}
            >
              沿用上次校准（{latestCalibration.measuredOffsetMs} ms）直接开练 →
            </button>
          ) : (
            <button
              id="btn-skip-uncalibrated-warmup"
              type="button"
              className="btn btn-ghost"
              onClick={() => onProceedToPractice(true)}
            >
              先跳过校准试玩（热身模式 · 不计正式档案） →
            </button>
          )
        )}
      </div>

      <div className="output-radio-grid" role="radiogroup" aria-label="选择当前听音设备">
        {OUTPUT_OPTIONS.map((opt) => (
          <button
            key={opt.type}
            type="button"
            className={`output-radio ${outputType === opt.type ? 'active' : ''}`}
            onClick={() => setOutputType(opt.type)}
            disabled={running}
          >
            <strong>{opt.title}</strong>
            <small>{opt.note}</small>
          </button>
        ))}
      </div>

      <div className="hardware-stage">
        <div className="beat-leds" aria-label="校准节拍指示灯">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className={`beat-led ${i === 0 ? 'downbeat' : ''} ${
                running && currentBeat >= 0 && currentBeat % 4 === i ? 'active' : ''
              }`}
            >
              {i + 1}
            </div>
          ))}
        </div>

        <button
          id="btn-calibration-pad"
          type="button"
          className={`tactile-pad ${padPressed ? 'pressed' : ''}`}
          onPointerDown={(e) => {
            if (running) {
              handleTap(e.timeStamp);
            } else {
              void startCalibration();
            }
          }}
        >
          <span className="tactile-pad-label">
            {running ? `跟着鼓边敲击 · 第 ${Math.max(1, currentBeat + 1)} / ${totalBeats} 拍` : '点击开始 10 秒校准'}
          </span>
          <span className="tactile-pad-hint mono">
            {running
              ? `按 空格键 或点击此处（前 4 拍热身，已记录 ${tapCount} 次）`
              : '将播放 16 拍清脆 909 Rimshot，跟着稳定敲击即可'}
          </span>
        </button>

        {running && (
          <button type="button" className="btn btn-ghost" onClick={stopCalibration}>
            停止校准
          </button>
        )}
      </div>

      {result && !running && (
        <div style={{ marginTop: 18 }}>
          <div className="metrics-grid">
            <div className="metric-box">
              <div className="metric-label">实测延迟偏置 (Offset)</div>
              <div className={`metric-value ${result.isTimingQualified ? 'ok' : 'warn'}`}>
                {result.measuredOffsetMs > 0 ? '+' : ''}
                {result.measuredOffsetMs} ms
              </div>
            </div>
            <div className="metric-box">
              <div className="metric-label">校准稳定度 (SD)</div>
              <div className={`metric-value ${result.measuredSdMs <= 25 ? 'ok' : 'bad'}`}>
                {result.measuredSdMs} ms
              </div>
            </div>
            <div className="metric-box">
              <div className="metric-label">浏览器底层音频延迟</div>
              <div className="metric-value">
                {Math.round(result.baseLatencyMs + result.outputLatencyMs)} ms
              </div>
            </div>
            <div className="metric-box">
              <div className="metric-label">声学环境评级</div>
              <div className={`metric-value ${result.isTimingQualified ? 'ok' : 'warn'}`} style={{ fontSize: 16 }}>
                {result.isTimingQualified ? 'A 档 · 低延迟合格' : '高延迟 / 蓝牙模式'}
              </div>
            </div>
          </div>

          {result.isTimingQualified ? (
            <div className="notice-strip emerald">
              <span>
                监听链路非常干净！已自动保存你的偏置基线，进入正式训练后将精准扣除硬件延迟。
              </span>
              <button
                id="btn-enter-home-drills"
                type="button"
                className="btn btn-emerald"
                onClick={() => onProceedToPractice(false)}
              >
                进入居家 30 分钟实操 →
              </button>
            </div>
          ) : (
            <div className="coach-card fail">
              <div className="coach-row">
                <strong>检测到高延迟或抖动偏大（常见于蓝牙无线耳机）：</strong>
                <span>
                  无线延迟会污染毫秒级跟拍评分。如果你正在用 Beats 头戴耳机，建议切换至{' '}
                  <strong>家里监听音箱</strong>，或给 Beats 插上自带的 <strong>3.5mm / USB-C 线</strong> 后重新校准；
                  若现在正值午休，推荐直接切到 100% 延迟免疫的午休听觉训练！
                </span>
              </div>
              <div className="row-actions">
                <button type="button" className="btn btn-primary" onClick={onSwitchToLunch}>
                  🎧 一键切换午休蓝牙听觉模式（推荐）
                </button>
                <button type="button" className="btn" onClick={() => void startCalibration()}>
                  切回有线/音箱后重校（10 秒）
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => onProceedToPractice(true)}
                >
                  仍以蓝牙热身试玩（不计入正式能力档案）
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
