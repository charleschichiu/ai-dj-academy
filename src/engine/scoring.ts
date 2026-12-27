import type {
  AttemptMetrics,
  AttemptRecord,
  BpmCompareQuestion,
  CalibrationRecord,
  ErrorCode,
  FeedbackCardData,
  LiveTapJudgement,
  SkillId,
  SkillProfile,
  TrajectoryInsight,
} from '../types';

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function sampleSd(values: number[]): number {
  if (values.length < 2) return 0;
  const avg = mean(values);
  const variance = values.reduce((acc, v) => acc + (v - avg) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

/**
 * Evaluates 10-second latency calibration (discards first 4 warmup beats).
 * Qualification threshold: |offset| <= 100ms AND SD <= 25ms AND >= 6 valid taps.
 */
export function evaluateCalibration(params: {
  tapAudioTimes: number[];
  beatAudioTimes: number[];
  baseLatencyMs: number;
  outputLatencyMs: number;
  audioOutputType: CalibrationRecord['audioOutputType'];
  deviceLabel?: string;
  userAgent?: string;
}): CalibrationRecord {
  const scoredBeats = params.beatAudioTimes.slice(4);
  const secPerBeat =
    params.beatAudioTimes.length >= 2
      ? params.beatAudioTimes[1] - params.beatAudioTimes[0]
      : 0.5;
  const maxMatchWindow = Math.min(0.35, secPerBeat * 0.48);

  const rawDeltasMs: number[] = [];
  for (const beatT of scoredBeats) {
    let bestDeltaSec = Infinity;
    for (const tapT of params.tapAudioTimes) {
      const delta = tapT - beatT;
      if (Math.abs(delta) < Math.abs(bestDeltaSec)) {
        bestDeltaSec = delta;
      }
    }
    if (Math.abs(bestDeltaSec) <= maxMatchWindow) {
      rawDeltasMs.push(bestDeltaSec * 1000);
    }
  }

  const med = median(rawDeltasMs);
  // Trim extreme glitches > 90ms from median when computing calibration stability
  const trimmed = rawDeltasMs.filter((d) => Math.abs(d - med) <= 90);
  const effectiveOffsetMs = round1(median(trimmed.length >= 4 ? trimmed : rawDeltasMs));
  const effectiveSdMs = round1(sampleSd(trimmed.length >= 4 ? trimmed : rawDeltasMs));

  const totalEstimatedLatency = Math.abs(effectiveOffsetMs) + params.baseLatencyMs + params.outputLatencyMs;
  const isTimingQualified =
    rawDeltasMs.length >= 6 &&
    Math.abs(effectiveOffsetMs) <= 100 &&
    totalEstimatedLatency <= 135 &&
    effectiveSdMs <= 25;

  const inferredType =
    params.audioOutputType !== 'unknown'
      ? params.audioOutputType
      : !isTimingQualified && Math.abs(effectiveOffsetMs) > 100
        ? 'bluetooth_a2dp'
        : 'unknown';

  return {
    id: `cal-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    userAgent: params.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : 'test'),
    audioOutputType: inferredType,
    deviceLabel: params.deviceLabel,
    baseLatencyMs: round1(params.baseLatencyMs),
    outputLatencyMs: round1(params.outputLatencyMs),
    measuredOffsetMs: effectiveOffsetMs,
    measuredSdMs: effectiveSdMs,
    isTimingQualified,
  };
}

export interface EvaluationOutcome {
  passed: boolean;
  metrics: AttemptMetrics;
  detectedErrorCodes: ErrorCode[];
  feedback: FeedbackCardData;
}

/**
 * Real-time studio-grade timing judgment for a single press (used in L3/L2/corrective/warmup,
 * strictly hidden in L0 blind transfer exams per Sweller's Guidance Fading Effect).
 */
export function judgeLiveTap(
  errorMs: number,
  skillId: 'DJ-1.1' | 'DJ-1.2'
): LiveTapJudgement {
  const rounded = Math.round(errorMs);
  const abs = Math.abs(rounded);
  const lockedLimit = skillId === 'DJ-1.1' ? 20 : 25;
  const okLimit = skillId === 'DJ-1.1' ? 45 : 60;

  if (abs <= lockedLimit) {
    return {
      errorMs: rounded,
      grade: 'locked',
      label: 'LOCKED · 精准咬合',
    };
  }
  if (abs <= okLimit) {
    return {
      errorMs: rounded,
      grade: rounded < 0 ? 'early' : 'late',
      label: rounded < 0 ? 'EARLY · 微抢' : 'LATE · 微拖',
    };
  }
  return {
    errorMs: rounded,
    grade: 'off_beat',
    label: rounded < 0 ? '偏早过多' : '偏晚过多',
  };
}

/**
 * Deterministic Trajectory Pattern Analyzer (FB-003):
 * Extracts actionable timing patterns from perBeatErrorsMs[] without repeating summary box numbers.
 */
export function analyzeTimingTrajectory(
  errorsMs: number[],
  unitLabel: '拍' | '小节'
): TrajectoryInsight {
  if (errorsMs.length < 4) {
    return {
      patternCode: 'insufficient_data',
      headline: '有效样本偏少',
      detail: '本轮捕捉到的有效击拍不足，未能形成完整轨迹。',
      actionTip: '先听完热身小节并随重音轻点头，确保每一拍/每小节第 1 拍都有稳定落键。',
    };
  }

  const sd = sampleSd(errorsMs);
  const avg = mean(errorsMs);
  const spikeThreshold = unitLabel === '拍' ? 35 : 42;
  const allSpikes = errorsMs
    .map((err, idx) => ({ idx: idx + 1, err, abs: Math.abs(err) }))
    .filter((item) => item.abs > spikeThreshold)
    .sort((a, b) => b.abs - a.abs);

  const rankedWorst = allSpikes.slice(0, 2);
  const pinpoint =
    rankedWorst.length > 0
      ? `最大偏移落点：${rankedWorst
          .map((w) => `第 ${w.idx} ${unitLabel}（${w.err > 0 ? '拖 ' : '抢 '}${Math.abs(Math.round(w.err))} ms）`)
          .join('、')}`
      : undefined;

  // 0. Systematic tight offset (stable groove shifted early or late — never mislabel as isolated_spikes)
  if (Math.abs(avg) >= 30 && sd <= 28) {
    const early = avg < 0;
    return {
      patternCode: 'systematic_bias',
      headline: early ? '整体恒定抢拍（稳但偏早）' : '整体恒定拖拍（稳但偏晚）',
      pinpoint,
      detail: `每${unitLabel}间隔其实很均匀，但整体重心稳定${early ? '提前' : '滞后'}，常见于神经抢拍习惯（NMA）或设备校准偏置微漂。`,
      actionTip: early
        ? '先快速复核 10 秒延迟校准；敲击时刻意“等听见底鼓下砸再落键”。'
        : '先复核 10 秒延迟校准，确认非蓝牙输出后随底鼓轻点头预备手指。',
    };
  }

  // 1. Slow warm-up lock-in (first 3 beats shaky, remaining very tight)
  if (errorsMs.length >= 7) {
    const headSd = sampleSd(errorsMs.slice(0, 3));
    const tailSd = sampleSd(errorsMs.slice(3));
    if (headSd > 32 && tailSd <= 22) {
      return {
        patternCode: 'slow_warmup',
        headline: '慢热进入型（后程极稳）',
        pinpoint,
        detail: `前 3 ${unitLabel}还在找手感，一旦进入状态后半段咬合非常扎实。`,
        actionTip: '正式开始落键前，先在热身拍里用脚或脖子跟着轻点 4 下，进第一拍就一步到位。',
      };
    }
  }

  // 2. Correction overshoot / zig-zag (check BEFORE half-mean drift so odd-length alternating swings aren't misread as linear drift)
  let zigZags = 0;
  for (let i = 1; i < errorsMs.length; i++) {
    if (errorsMs[i] * errorsMs[i - 1] < 0 && Math.abs(errorsMs[i] - errorsMs[i - 1]) >= 45) {
      zigZags++;
    }
  }
  if (zigZags >= 2 && zigZags / (errorsMs.length - 1) >= 0.35) {
    return {
      patternCode: 'overshoot_zigzag',
      headline: '纠偏过冲震荡（早一拍、晚一拍来回拉扯）',
      pinpoint,
      detail: '发现自己偏早或偏晚后下意识猛拉回来，导致连续几拍在正负之间来回摆动。',
      actionTip: '察觉跑偏时不要猛修正，保持肩膀随底鼓均匀晃动，用 2 拍时间平滑贴回主拍。',
    };
  }

  // 3. Progressive rushing or dragging drift (first half vs second half)
  const mid = Math.floor(errorsMs.length / 2);
  const firstHalfMean = mean(errorsMs.slice(0, mid));
  const secondHalfMean = mean(errorsMs.slice(mid));
  const driftDelta = secondHalfMean - firstHalfMean;

  if (driftDelta <= -20) {
    return {
      patternCode: 'rushing_drift',
      headline: '前稳后抢（后半程越敲越快）',
      pinpoint,
      detail: `前半段贴得很紧，后半程重心明显向前漂移（相对前半段抢早约 ${Math.round(Math.abs(driftDelta))} ms）。`,
      actionTip: '敲到后半段时刻意把注意力拉回底鼓下砸的瞬间，吐一口气放松手腕，等鼓响再落键。',
    };
  }

  if (driftDelta >= 20) {
    return {
      patternCode: 'dragging_drift',
      headline: '后程微拖（注意力轻微滞后）',
      pinpoint,
      detail: `前半段较准，后半程反应逐渐滞后（相对前半段拖晚约 ${Math.round(driftDelta)} ms）。`,
      actionTip: '不要等声音完全消失才按，让手指贴着键帽预备，靠身体律动而非被动反应触发。',
    };
  }

  // 4. High variance / non-linear jitter (NEVER fall through to steady_locked when SD > 35 ms!)
  if (sd > 35) {
    return {
      patternCode: 'high_jitter',
      headline: '拍点起伏偏大（节奏网格未稳）',
      pinpoint,
      detail: '多拍之间快慢起伏较明显，内部时钟尚未与底鼓完全同步。',
      actionTip: '切至 110 BPM 降速纠错轨并打开 909 合奏音，用耳朵听每一次敲击是否与底鼓合为单声。',
    };
  }

  // 5. Broad systematic offset with moderate variance
  if (Math.abs(avg) >= 30) {
    const early = avg < 0;
    return {
      patternCode: 'systematic_bias',
      headline: early ? '重心持续偏早' : '重心持续偏晚',
      pinpoint,
      detail: `整体落点持续偏向主拍${early ? '之前' : '之后'}，导致多拍超出理想咬合窗。`,
      actionTip: early
        ? '放慢半口气，盯住底鼓发声瞬态再落下手指。'
        : '随鼓点轻轻点头预备，在第 4 拍尾声提前将手指悬在键帽上。',
    };
  }

  // 6. Truly sparse isolated spikes while overall groove is tight
  const maxSparseSpikes = Math.max(2, Math.floor(errorsMs.length * 0.35));
  if (allSpikes.length > 0 && allSpikes.length <= maxSparseSpikes) {
    return {
      patternCode: 'isolated_spikes',
      headline: '整体在线，个别节点走神',
      pinpoint,
      detail: '大部分拍点都很干净，失分集中在少数 1–2 个孤立节点。',
      actionTip: '盯着刚才偏离最大的那个位置，心里轻声数“1-2-3-4”防止中途断神。',
    };
  }

  return {
    patternCode: 'steady_locked',
    headline: '全程锁定（无明显漂移）',
    pinpoint,
    detail: '前后半段重心一致，手指与内部节拍器形成稳定闭环。',
    actionTip: '保持这份松弛感，下一步可通过降低视觉辅助或换陌生曲风检验真实迁移力。',
  };
}

/**
 * Counts independent formal blind passes for Automaticity progress (1/3 -> 3/3).
 * Never alters or deletes historical failures.
 */
export function computeStablePassCount(attempts: AttemptRecord[], skillId: SkillId): number {
  return attempts.filter(
    (a) =>
      a.skillId === skillId &&
      a.countedForMastery &&
      a.passed &&
      (a.lessonStep === 'transfer_test' || a.lessonStep === 'delayed_review' || skillId === 'DJ-1.3')
  ).length;
}

/**
 * DJ-1.1: Steady Pulse Tapping Evaluation
 * Criteria ([Agent 教学假设]):
 * - hitRate >= 0.90
 * - calibrated timingSdMs <= 35 ms
 * - maxErrorMs <= 80 ms
 * - no half-tempo or double-tempo lock
 */
export function evaluateSteadyPulse(params: {
  tapAudioTimes: number[];
  beatAudioTimes: number[];
  calibratedOffsetMs: number;
  countedForMastery: boolean;
  warmupBeats?: number;
}): EvaluationOutcome {
  const warmup = params.warmupBeats ?? 4;
  const scoredBeats = params.beatAudioTimes.slice(warmup);
  const secPerBeat =
    params.beatAudioTimes.length >= 2
      ? params.beatAudioTimes[1] - params.beatAudioTimes[0]
      : 0.4838;

  const offsetSec = params.calibratedOffsetMs / 1000;
  const firstScoredBeat = scoredBeats[0] ?? 0;
  // Subtract calibrated offset BEFORE filtering warmup beats so high Bluetooth latency never leaks warmup taps
  const relevantTaps = params.tapAudioTimes
    .map((t) => t - offsetSec)
    .filter((t) => t >= firstScoredBeat - secPerBeat * 0.45)
    .sort((a, b) => a - b);

  // Detect half-tempo / double-tempo / spam-mashing via median Inter-Tap Interval (ITI) and excess tap ratio
  const itis: number[] = [];
  for (let i = 1; i < relevantTaps.length; i++) {
    const diff = relevantTaps[i] - relevantTaps[i - 1];
    if (diff > 0.02 && diff < secPerBeat * 3.0) {
      itis.push(diff);
    }
  }
  const medIti = median(itis);
  const errors: ErrorCode[] = [];
  const excessiveTapSpam = scoredBeats.length > 0 && relevantTaps.length > scoredBeats.length * 1.25;

  if (itis.length >= 4 && medIti >= secPerBeat * 1.72 && medIti <= secPerBeat * 2.35) {
    errors.push('HALF_TEMPO_LOCK');
  } else if ((itis.length >= 4 && medIti <= secPerBeat * 0.62) || excessiveTapSpam) {
    errors.push('DOUBLE_TEMPO_LOCK');
  }

  const matchWindowSec = secPerBeat * 0.45;
  const signedErrorsMs: number[] = [];
  const usedTapIndices = new Set<number>();

  for (const beatT of scoredBeats) {
    let bestIdx = -1;
    let bestErrSec = Infinity;
    for (let i = 0; i < relevantTaps.length; i++) {
      if (usedTapIndices.has(i)) continue;
      const err = relevantTaps[i] - beatT;
      if (Math.abs(err) < Math.abs(bestErrSec)) {
        bestErrSec = err;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1 && Math.abs(bestErrSec) <= matchWindowSec) {
      usedTapIndices.add(bestIdx);
      signedErrorsMs.push(round1(bestErrSec * 1000));
    }
  }

  const hitRate = scoredBeats.length > 0 ? round1((signedErrorsMs.length / scoredBeats.length) * 100) / 100 : 0;
  const meanAsync = round1(mean(signedErrorsMs));
  const sdMs = round1(sampleSd(signedErrorsMs));
  const maxAbsMs = signedErrorsMs.length > 0 ? round1(Math.max(...signedErrorsMs.map((e) => Math.abs(e)))) : 999;

  if (hitRate < 0.9 && !errors.includes('HALF_TEMPO_LOCK')) {
    errors.push('LOW_HIT_RATE');
  }
  if (sdMs > 35) {
    errors.push('HIGH_DRIFT_INSTABILITY');
  }
  if (signedErrorsMs.length >= 4 && meanAsync <= -38) {
    errors.push('CONSISTENT_EARLY_BIAS');
  } else if (signedErrorsMs.length >= 4 && meanAsync >= 38) {
    errors.push('CONSISTENT_LATE_BIAS');
  }

  const passed =
    hitRate >= 0.9 &&
    sdMs <= 35 &&
    maxAbsMs <= 80 &&
    !excessiveTapSpam &&
    !errors.includes('HALF_TEMPO_LOCK') &&
    !errors.includes('DOUBLE_TEMPO_LOCK');

  const trajectory = analyzeTimingTrajectory(signedErrorsMs, '拍');
  const feedback = buildSteadyPulseFeedback({
    passed,
    countedForMastery: params.countedForMastery,
    meanAsync,
    sdMs,
    errors,
    trajectory,
  });

  return {
    passed,
    metrics: {
      hitRate,
      meanAsynchronyMs: meanAsync,
      timingSdMs: sdMs,
      maxErrorMs: maxAbsMs,
      perBeatErrorsMs: signedErrorsMs,
    },
    detectedErrorCodes: errors,
    feedback,
  };
}

function buildSteadyPulseFeedback(args: {
  passed: boolean;
  countedForMastery: boolean;
  meanAsync: number;
  sdMs: number;
  errors: ErrorCode[];
  trajectory: TrajectoryInsight;
}): FeedbackCardData {
  const feedUp = '达标线：击拍 ≥ 90% · 稳定度 SD ≤ 35 ms · 最大单拍 ≤ 80 ms';

  if (args.passed) {
    return {
      passed: true,
      countedForMastery: args.countedForMastery,
      feedUp,
      trajectory: args.trajectory,
      feedBack: args.trajectory.detail,
      feedForward: args.countedForMastery
        ? args.trajectory.actionTip
        : '本次为蓝牙热身（不计正式档），切回低延迟监听再跑一次盲测即可记入稳固度。',
    };
  }

  if (args.errors.includes('HALF_TEMPO_LOCK') || args.errors.includes('DOUBLE_TEMPO_LOCK')) {
    const isDouble = args.errors.includes('DOUBLE_TEMPO_LOCK');
    return {
      passed: false,
      countedForMastery: args.countedForMastery,
      feedUp,
      trajectory: args.trajectory,
      feedBack: isDouble
        ? '锚点翻倍：手指被高频 Hi-Hat 带快，或中途多按了碎拍。'
        : '锚点减半：每两拍才落一次键，漏掉了中间一拍。',
      feedForward: '切「纯底鼓 Solo」静音高频，只听最沉的 Kick 一拍敲一下找回主骨架。',
      correctiveAction: {
        id: 'solo_kick',
        label: '启动「纯底鼓 Solo」专项纠错',
        description: '静音高频打击乐，仅保留清晰 Kick 重构主拍锚点。',
      },
    };
  }

  if (
    (args.errors.includes('CONSISTENT_EARLY_BIAS') || args.errors.includes('CONSISTENT_LATE_BIAS')) &&
    args.sdMs <= 28
  ) {
    const early = args.errors.includes('CONSISTENT_EARLY_BIAS');
    return {
      passed: false,
      countedForMastery: args.countedForMastery,
      feedUp,
      trajectory: args.trajectory,
      feedBack: `节奏本身很稳，只是整体习惯性${early ? '提前抢按' : '延后半拍'}（常见神经提前 NMA 效应或监听偏置微漂）。`,
      feedForward: early
        ? '先快速复核 10 秒延迟校准；敲击时刻意“等听见底鼓下砸再落键”。'
        : '先复核 10 秒延迟校准，确认非蓝牙输出后随底鼓轻点头预备手指。',
      correctiveAction: {
        id: 'recalibrate',
        label: '复核 10 秒延迟校准',
        description: '排除监听延迟漂移后重测即可轻松过关。',
      },
    };
  }

  return {
    passed: false,
    countedForMastery: args.countedForMastery,
    feedUp,
    trajectory: args.trajectory,
    feedBack: args.trajectory.detail,
    feedForward: `${args.trajectory.actionTip}（或切 110 BPM 降速轨配 909 合奏音把漂移压实）`,
    correctiveAction: {
      id: 'accent_110',
      label: '进入 110 BPM 降速稳拍纠错',
      description: '降低速度并开启 909 合奏反馈，先把单拍漂移收紧。',
    },
  };
}

/**
 * DJ-1.2: Downbeat Recognition & Single-Key Unquantized Launch-the-Drop Evaluation
 * Criteria ([Agent 教学假设]):
 * - hitRate >= 0.85 (e.g., >= 7 of 8 bars within ±60ms of Beat 1)
 * - beat3ConfusionCount === 0
 */
export function evaluateDownbeatDrop(params: {
  triggerAudioTimes: number[];
  downbeatAudioTimes: number[];
  beatDurationSec: number;
  calibratedOffsetMs: number;
  countedForMastery: boolean;
  warmupBars?: number;
}): EvaluationOutcome {
  const warmupBars = params.warmupBars ?? 1;
  const targetDownbeats = params.downbeatAudioTimes.slice(warmupBars);
  const offsetSec = params.calibratedOffsetMs / 1000;
  const barDurationSec = params.beatDurationSec * 4;
  const hitWindowSec = 0.06; // ±60ms window per SKILL_MAP DJ-1.2
  const confusionWindowSec = 0.09;

  const firstTarget = targetDownbeats[0] ?? 0;
  // Subtract calibrated offset BEFORE filtering warmup bar triggers!
  const triggers = params.triggerAudioTimes
    .map((t) => t - offsetSec)
    .filter((t) => t >= firstTarget - params.beatDurationSec * 0.5)
    .sort((a, b) => a - b);

  let beat3ConfusionCount = 0;
  let snareConfusionCount = 0;
  const matchedErrorsMs: number[] = [];
  const usedTriggers = new Set<number>();

  for (const t of triggers) {
    let nearestDownbeat = targetDownbeats[0] ?? 0;
    for (const db of targetDownbeats) {
      if (db <= t + 0.12) nearestDownbeat = db;
    }
    const phaseSec = ((t - nearestDownbeat) % barDurationSec + barDurationSec) % barDurationSec;
    const beatPos = phaseSec / params.beatDurationSec;

    if (Math.abs(beatPos - 2) * params.beatDurationSec <= confusionWindowSec) {
      beat3ConfusionCount++;
    } else if (
      Math.abs(beatPos - 1) * params.beatDurationSec <= confusionWindowSec ||
      Math.abs(beatPos - 3) * params.beatDurationSec <= confusionWindowSec
    ) {
      snareConfusionCount++;
    }
  }

  for (const db of targetDownbeats) {
    let bestIdx = -1;
    let bestErr = Infinity;
    for (let i = 0; i < triggers.length; i++) {
      if (usedTriggers.has(i)) continue;
      const err = triggers[i] - db;
      if (Math.abs(err) < Math.abs(bestErr)) {
        bestErr = err;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1 && Math.abs(bestErr) <= hitWindowSec) {
      usedTriggers.add(bestIdx);
      matchedErrorsMs.push(round1(bestErr * 1000));
    }
  }

  const hitRate = targetDownbeats.length > 0 ? round1((matchedErrorsMs.length / targetDownbeats.length) * 100) / 100 : 0;
  const meanAsync = round1(mean(matchedErrorsMs));
  const sdMs = round1(sampleSd(matchedErrorsMs));
  const maxAbsMs = matchedErrorsMs.length > 0 ? round1(Math.max(...matchedErrorsMs.map((e) => Math.abs(e)))) : 999;

  const errors: ErrorCode[] = [];
  if (beat3ConfusionCount > 0) errors.push('BEAT3_CONFUSION');
  if (snareConfusionCount > 0) errors.push('SNARE_CONFUSION');
  if (hitRate < 0.85 && errors.length === 0) errors.push('INCONSISTENT_COUNTING');
  if (matchedErrorsMs.length >= 3 && meanAsync <= -35) errors.push('CONSISTENT_EARLY_BIAS');
  if (matchedErrorsMs.length >= 3 && meanAsync >= 35) errors.push('CONSISTENT_LATE_BIAS');

  const passed = hitRate >= 0.85 && beat3ConfusionCount === 0;
  const trajectory = analyzeTimingTrajectory(matchedErrorsMs, '小节');

  const feedback = buildDownbeatFeedback({
    passed,
    countedForMastery: params.countedForMastery,
    meanAsync,
    beat3ConfusionCount,
    snareConfusionCount,
    trajectory,
  });

  return {
    passed,
    metrics: {
      hitRate,
      meanAsynchronyMs: meanAsync,
      timingSdMs: sdMs,
      maxErrorMs: maxAbsMs,
      beat3ConfusionCount,
      snareConfusionCount,
      perBeatErrorsMs: matchedErrorsMs,
    },
    detectedErrorCodes: errors,
    feedback,
  };
}

function buildDownbeatFeedback(args: {
  passed: boolean;
  countedForMastery: boolean;
  meanAsync: number;
  beat3ConfusionCount: number;
  snareConfusionCount: number;
  trajectory: TrajectoryInsight;
}): FeedbackCardData {
  const feedUp = '达标线：无吸附第 1 拍命中 ≥ 85%（±60 ms 窗）· 第 3 拍误踩 = 0';

  if (args.passed) {
    return {
      passed: true,
      countedForMastery: args.countedForMastery,
      feedUp,
      trajectory: args.trajectory,
      feedBack: `Drop 精准咬合第 1 拍起点。${args.trajectory.detail}`,
      feedForward: args.countedForMastery
        ? '保持“1-2-3-4-落”的身体预备感，可切 172 BPM DnB 或关闭提示灯冲击稳固度 3/3。'
        : '本次为预演或蓝牙热身（不计正式档），完成 DJ-1.1 并在低延迟监听下复测即可正式记入稳固度。',
    };
  }

  if (args.beat3ConfusionCount > 0) {
    return {
      passed: false,
      countedForMastery: args.countedForMastery,
      feedUp,
      trajectory: args.trajectory,
      feedBack: '小节重心颠倒：落点掉在了小节正中（第 3 拍），导致低音进场与鼓组错位。',
      feedForward: '切「110 BPM 重音锚点」，默数“1（重）- 2 - 3 - 4”，听出每 4 拍的“重新起跑感”再落键。',
      correctiveAction: {
        id: 'accent_110',
        label: '启动「第 1 拍重音锚点」纠错',
        description: '降速至 110 BPM 并开启第 1 拍提示音，先稳住 4 个小节重心。',
      },
    };
  }

  if (args.snareConfusionCount > 0) {
    return {
      passed: false,
      countedForMastery: args.countedForMastery,
      feedUp,
      trajectory: args.trajectory,
      feedBack: '军鼓抢戏：手指被第 2/4 拍清脆的 Snare 吸走，偏离了第 1 拍底鼓起点。',
      feedForward: '切「纯底鼓 Solo」先屏蔽军鼓，把“咚（1）- 哒（2）- 咚（3）- 哒（4）”的起点刻进耳朵。',
      correctiveAction: {
        id: 'solo_kick',
        label: '静音军鼓：纯底鼓找第 1 拍',
        description: '屏蔽 Snare 干扰，只听底鼓与第 1 拍锚点重建强拍直觉。',
      },
    };
  }

  const biasHint =
    args.meanAsync <= -30
      ? '落键偏急，常在数到“4”刚过就提前按下。'
      : args.meanAsync >= 30
        ? '反应略慢半拍，听到第 1 拍响起后才补按。'
        : args.trajectory.detail;

  return {
    passed: false,
    countedForMastery: args.countedForMastery,
    feedUp,
    trajectory: args.trajectory,
    feedBack: biasHint,
    feedForward: '第 4 拍时手指贴键悬停、顺势落下；切 110 BPM 重音轨练出条件反射。',
    correctiveAction: {
      id: 'accent_110',
      label: '进入 110 BPM 踩拍重音巩固',
      description: '降低速度建立“数到 4 预备、第 1 拍果断落下”的条件反射。',
    },
  };
}

/**
 * DJ-1.3: BPM Faster/Slower/Same Blind Comparison (100% Bluetooth-Immune)
 * Criteria (SKILL_MAP DJ-1.3 [Agent 教学假设]): accuracy >= 90% (9/10 including ±2 BPM pairs)
 * Note: Coarse Tempo Slider calibration transfers in Phase 03 Tier 2.
 */
export function evaluateBpmCompare(
  questions: BpmCompareQuestion[],
  answers: Array<{ questionId: string; choice: 'slower' | 'same' | 'faster' }>
): EvaluationOutcome {
  let correct = 0;
  let missedHiHatTrap = 0;

  for (const q of questions) {
    const ans = answers.find((a) => a.questionId === q.id);
    if (ans && ans.choice === q.correctAnswer) {
      correct++;
    } else if (q.hiHatTrap) {
      missedHiHatTrap++;
    }
  }

  const total = questions.length;
  const accuracy = total > 0 ? round1((correct / total) * 100) / 100 : 0;
  const errors: ErrorCode[] = [];
  if (missedHiHatTrap > 0) errors.push('HIHAT_DENSITY_ILLUSION');
  if (accuracy < 0.9 && errors.length === 0) errors.push('BPM_DIRECTION_CONFUSION');

  const passed = accuracy >= 0.9;

  const feedback: FeedbackCardData = {
    passed,
    countedForMastery: true,
    feedUp: `目标：隐藏 BPM 数字下，快/慢/相同听辨准确率 ≥ 90%（${total} 题至少对 ${Math.ceil(total * 0.9)} 题，含 ±2 BPM 微差），不被高频 Hi-Hat 密度误导。`,
    feedBack: passed
      ? `听觉雷达已上线！${total} 题答对 ${correct} 题（准确率 ${Math.round(accuracy * 100)}%），成功避开了高频切分干扰并分辨出 ±2 BPM 微差。`
      : missedHiHatTrap > 0
        ? `答对 ${correct}/${total} 题，其中有 ${missedHiHatTrap} 道「高频 Hi-Hat 密度陷阱题」中招——你把更密集的 16 分高频误判成了“BPM 更快”。`
        : `答对 ${correct}/${total} 题（准确率 ${Math.round(accuracy * 100)}%），在 ±2–4 BPM 小差值上还需多听对比。`,
    feedForward: passed
      ? '你已通过 DJ-1.3 听辨方向考核并计入档案（粗调 Tempo 滑块实操将在 Phase 03 双轨台开放）。'
      : '秘诀：听 B 轨时刻意忽略嘶嘶声高频，只用脖子跟着最沉的底鼓（或 DnB 的 2/4 拍军鼓）点头，再比对点头速度！',
    correctiveAction: !passed
      ? {
          id: 'hihat_trap_drill',
          label: '洗牌重测：专注听底鼓对比',
          description: '题目顺序已重新洗牌，刻意锁定 Kick 低频脉冲重新挑战。',
        }
      : undefined,
  };

  return {
    passed,
    metrics: {
      accuracy,
      correctItems: correct,
      totalItems: total,
    },
    detectedErrorCodes: errors,
    feedback,
  };
}

/**
 * Dual-Track Session-Anchored Spaced Retention Scheduler (ADR-008 & CURRICULUM §4.4)
 * - A-tier (home low-latency): +3d (next home session) -> +7d -> +16d -> +30d
 * - B-tier (lunch bluetooth-safe): +2d -> +5d -> +14d -> +30d
 */
export function computeNextReviewState(
  profile: SkillProfile,
  passed: boolean,
  nowDate: Date = new Date()
): Pick<SkillProfile, 'status' | 'reviewStage' | 'nextReviewAt' | 'masteredAt' | 'reviewPriority'> {
  const intervalsDays = profile.tier === 'A_low_latency' ? [3, 7, 16, 30] : [2, 5, 14, 30];

  if (passed) {
    const nextStage = Math.min(4, profile.reviewStage + 1) as 1 | 2 | 3 | 4;
    const days = intervalsDays[nextStage - 1];
    const nextDate = new Date(nowDate.getTime() + days * 24 * 60 * 60 * 1000);
    return {
      status: 'mastered',
      reviewStage: nextStage,
      masteredAt: profile.masteredAt ?? nowDate.toISOString(),
      nextReviewAt: nextDate.toISOString(),
      reviewPriority: Math.max(15, 60 - nextStage * 12),
    };
  }

  // Failed attempt / failed review: roll back 1 stage (never delete history!)
  const rolledStage = Math.max(0, profile.reviewStage - 1) as 0 | 1 | 2 | 3 | 4;
  const retryDays = profile.tier === 'A_low_latency' ? 2 : 1;
  const nextDate = new Date(nowDate.getTime() + retryDays * 24 * 60 * 60 * 1000);
  return {
    status: profile.masteredAt ? 'review_due' : 'corrective',
    reviewStage: rolledStage,
    masteredAt: profile.masteredAt,
    nextReviewAt: nextDate.toISOString(),
    reviewPriority: 95,
  };
}
