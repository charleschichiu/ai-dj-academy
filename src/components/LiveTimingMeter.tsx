import type { LiveTapJudgement } from '../types';

interface LiveTimingMeterProps {
  latest: LiveTapJudgement | null;
  recent: LiveTapJudgement[];
  skillId: 'DJ-1.1' | 'DJ-1.2';
  isPlaying: boolean;
  hiddenForBlindExam: boolean;
}

export function LiveTimingMeter({
  latest,
  recent,
  skillId,
  isPlaying,
  hiddenForBlindExam,
}: LiveTimingMeterProps) {
  if (hiddenForBlindExam) {
    return (
      <div className="live-meter blind-mode" aria-label="盲测模式已隐藏实时标尺">
        <span className="mono" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
          L0 盲测模式：已隐藏实时毫秒标尺与节拍灯，纯靠耳朵完成独立迁移验证
        </span>
      </div>
    );
  }

  const maxRangeMs = 90;
  const clamped = latest ? Math.max(-maxRangeMs, Math.min(maxRangeMs, latest.errorMs)) : 0;
  const needlePct = ((clamped + maxRangeMs) / (maxRangeMs * 2)) * 100;

  const lockHalfPct = ((skillId === 'DJ-1.1' ? 20 : 25) / maxRangeMs) * 50;
  const okHalfPct = ((skillId === 'DJ-1.1' ? 45 : 60) / maxRangeMs) * 50;

  const gradeClass = latest
    ? latest.grade === 'locked'
      ? 'ok'
      : latest.grade === 'off_beat'
        ? 'bad'
        : 'warn'
    : 'idle';

  return (
    <div className="live-meter" aria-live="polite" aria-label="实时毫秒节奏标尺">
      <div className="live-meter-header">
        <span className={`live-grade-badge ${gradeClass}`}>
          {latest ? latest.label : isPlaying ? '等待落键…' : '实时节奏标尺就绪'}
        </span>
        <span className={`live-ms-readout mono ${gradeClass}`}>
          {latest ? `${latest.errorMs > 0 ? '+' : ''}${latest.errorMs} ms` : '0 ms'}
        </span>
      </div>

      <div className="live-gauge-wrap">
        <span className="live-axis-label mono">← 抢拍</span>
        <div className="live-gauge-track">
          {/* Outer amber tolerance band */}
          <div
            className="live-zone-ok"
            style={{
              left: `${50 - okHalfPct}%`,
              width: `${okHalfPct * 2}%`,
            }}
          />
          {/* Inner emerald locked band */}
          <div
            className="live-zone-locked"
            style={{
              left: `${50 - lockHalfPct}%`,
              width: `${lockHalfPct * 2}%`,
            }}
          />
          <div className="live-center-tick" />
          {latest && (
            <div
              className={`live-needle ${gradeClass}`}
              style={{ left: `${needlePct}%` }}
              title={`${latest.errorMs > 0 ? '+' : ''}${latest.errorMs} ms`}
            />
          )}
        </div>
        <span className="live-axis-label mono">拖拍 →</span>
      </div>

      <div className="live-history-strip" aria-label="最近 8 次敲击稳定度">
        <span className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
          近 8 拍
        </span>
        <div className="live-dots">
          {Array.from({ length: 8 }, (_, idx) => {
            const item = recent[recent.length - 8 + idx];
            const dotClass = !item
              ? 'empty'
              : item.grade === 'locked'
                ? 'ok'
                : item.grade === 'off_beat'
                  ? 'bad'
                  : 'warn';
            return (
              <span
                key={idx}
                className={`live-dot ${dotClass}`}
                title={item ? `${item.errorMs > 0 ? '+' : ''}${item.errorMs} ms` : '未采集'}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
