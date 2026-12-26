interface TimingScatterPlotProps {
  errorsMs: number[];
  targetWindowMs: number;
  label: string;
}

export function TimingScatterPlot({ errorsMs, targetWindowMs, label }: TimingScatterPlotProps) {
  if (errorsMs.length === 0) return null;

  const width = 560;
  const height = 116;
  const padX = 28;
  const padY = 16;
  const maxRange = Math.max(95, targetWindowMs + 35);

  const yForMs = (ms: number) => {
    const clamped = Math.max(-maxRange, Math.min(maxRange, ms));
    const norm = (clamped + maxRange) / (2 * maxRange); // 0 = -max (early/top), 1 = +max (late/bottom)
    return padY + norm * (height - padY * 2);
  };

  const zeroY = yForMs(0);
  const bandTop = yForMs(-targetWindowMs);
  const bandBottom = yForMs(targetWindowMs);
  const stepX = errorsMs.length > 1 ? (width - padX * 2) / (errorsMs.length - 1) : 0;

  return (
    <div className="scatter-wrap">
      <div className="scatter-header">
        <span>{label}</span>
        <span className="mono">
          上方 = 抢拍(-ms) · 绿带 = ±{targetWindowMs}ms 咬合区 · 下方 = 拖拍(+ms)
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role="img" aria-label={label}>
        <rect
          x={padX}
          y={bandTop}
          width={width - padX * 2}
          height={bandBottom - bandTop}
          fill="rgba(52, 199, 123, 0.12)"
          rx={4}
        />
        <line
          x1={padX}
          y1={zeroY}
          x2={width - padX}
          y2={zeroY}
          stroke="#465261"
          strokeDasharray="4 4"
          strokeWidth={1}
        />
        {errorsMs.map((err, i) => {
          const cx = errorsMs.length === 1 ? width / 2 : padX + i * stepX;
          const cy = yForMs(err);
          const inBand = Math.abs(err) <= targetWindowMs;
          const fill = inBand ? '#34c77b' : Math.abs(err) <= targetWindowMs * 1.45 ? '#e89b3c' : '#e5484d';
          return (
            <g key={i}>
              <line x1={cx} y1={zeroY} x2={cx} y2={cy} stroke={fill} strokeOpacity={0.35} strokeWidth={1.5} />
              <circle cx={cx} cy={cy} r={4.5} fill={fill}>
                <title>{`第 ${i + 1} 次：${err > 0 ? '+' : ''}${err} ms`}</title>
              </circle>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
