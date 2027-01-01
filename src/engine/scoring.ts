import type {
  AttemptMetrics,
  AttemptRecord,
  BpmCompareQuestion,
  CalibrationRecord,
  ErrorCode,
  FeedbackCardData,
  FreqClashQuestion,
  LiveTapJudgement,
  SectionClassifyQuestion,
  SequencerChallenge,
  SequencerPattern,
  SessionContext,
  SingleTrackCompletionChallenge,
  SkillId,
  SkillProfile,
  StemDetectQuestion,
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

const B_TIER_SKILLS = new Set<SkillId>(['DJ-1.3', 'DJ-1.4', 'DJ-1.5', 'MP-1.1']);

/**
 * Counts independent formal blind passes for Automaticity progress (1/3 -> 3/3).
 * Never alters or deletes historical failures.
 */
export function computeStablePassCount(attempts: AttemptRecord[], skillId: SkillId): number {
  const isBTier = B_TIER_SKILLS.has(skillId);
  return attempts.filter(
    (a) =>
      a.skillId === skillId &&
      a.countedForMastery &&
      a.passed &&
      (isBTier || a.lessonStep === 'transfer_test' || a.lessonStep === 'delayed_review')
  ).length;
}

/**
 * Due Spaced Review Selector (CURRICULUM.md §4.4):
 * - Home session: returns up to 2 due skills (A-tier or B-tier), sorted by reviewPriority desc.
 * - Lunch break: returns up to 2 due B-tier (Bluetooth-safe) skills only.
 */
export function getDueReviewSkills(
  skills: SkillProfile[],
  scene: SessionContext,
  nowDate: Date = new Date()
): SkillProfile[] {
  const nowMs = nowDate.getTime();
  return skills
    .filter((s) => {
      if (s.status !== 'mastered' && s.status !== 'review_due') return false;
      if (!s.nextReviewAt) return false;
      if (scene === 'lunch_quick' && s.tier !== 'B_bluetooth_safe') return false;
      const dueMs = new Date(s.nextReviewAt).getTime();
      return !Number.isNaN(dueMs) && dueMs <= nowMs;
    })
    .sort((a, b) => b.reviewPriority - a.reviewPriority)
    .slice(0, 2);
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
      ? '已正式解锁双轨调速训练（Level 2 · DJ-2.2）！可直接进入双播放器用耳朵驯服 BPM。'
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
 * DJ-1.4: Phrasing & Song Structure Evaluation (B-tier Bluetooth-Safe)
 * Criteria (SKILL_MAP DJ-1.4 [Agent 教学假设]):
 * - sectionAccuracy >= 0.85 (>= 6/7)
 * - phraseBoundaryHitRate >= 0.85 (>= 6/7 internal boundaries within ±1 beat)
 */
export function evaluatePhrasingStructure(params: {
  sectionQuestions: SectionClassifyQuestion[];
  sectionAnswers: Array<{ questionId: string; choice: SectionClassifyQuestion['section'] }>;
  phraseMarkAudioTimes: number[];
  boundaryAudioTimes: number[];
  beatDurationSec: number;
}): EvaluationOutcome {
  let correctSections = 0;
  let fakeoutMissed = false;
  for (const q of params.sectionQuestions) {
    const ans = params.sectionAnswers.find((a) => a.questionId === q.id);
    if (ans && ans.choice === q.section) {
      correctSections++;
    } else if (q.fakeout) {
      fakeoutMissed = true;
    }
  }
  const secTotal = params.sectionQuestions.length;
  const sectionAccuracy = secTotal > 0 ? round1((correctSections / secTotal) * 100) / 100 : 0;

  // Match phrase marks within ±1 beat, guarding against spam-mashing
  const tolSec = params.beatDurationSec * 1.0;
  const bTotal = params.boundaryAudioTimes.length;
  const excessiveSpam = bTotal > 0 && params.phraseMarkAudioTimes.length > bTotal * 1.4;
  const usedMarks = new Set<number>();
  let matchedBoundaries = 0;
  for (const bTime of params.boundaryAudioTimes) {
    let bestIdx = -1;
    let bestErr = Infinity;
    for (let i = 0; i < params.phraseMarkAudioTimes.length; i++) {
      if (usedMarks.has(i)) continue;
      const err = Math.abs(params.phraseMarkAudioTimes[i] - bTime);
      if (err < bestErr) {
        bestErr = err;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1 && bestErr <= tolSec) {
      usedMarks.add(bestIdx);
      matchedBoundaries++;
    }
  }
  const phraseBoundaryHitRate = bTotal > 0 ? round1((matchedBoundaries / bTotal) * 100) / 100 : 0;

  const errors: ErrorCode[] = [];
  if (fakeoutMissed) errors.push('FAKEOUT_MISSED');
  if (sectionAccuracy < 0.85) errors.push('SECTION_ROLE_CONFUSION');
  if (phraseBoundaryHitRate < 0.85 || excessiveSpam) errors.push('PHRASE_DRIFT_LOST');

  const passed = sectionAccuracy >= 0.85 && phraseBoundaryHitRate >= 0.85 && !excessiveSpam;

  return {
    passed,
    metrics: {
      sectionAccuracy,
      phraseBoundaryHitRate,
      correctItems: correctSections + matchedBoundaries,
      totalItems: secTotal + bTotal,
    },
    detectedErrorCodes: errors,
    feedback: {
      passed,
      countedForMastery: true,
      feedUp: '达标线：段落分类 ≥ 85% · 32 小节乐句边界标记 ≥ 85%（误差 ≤ ±1 拍，无乱按）',
      feedBack: passed
        ? '你已经能听懂电子音乐的“呼吸周期”，不再只盯着单拍死数了。'
        : excessiveSpam
          ? '检测到过多标记点击，请只在“新乐器进出或能量明显换挡”的小节第 1 拍按 1 下。'
          : fakeoutMissed
            ? '被 Drop 前的留白 Fakeout 骗到了——短暂停顿不等于进入 Breakdown。'
            : sectionAccuracy < 0.85
              ? '段落功能还有混淆（重点区分抽掉底鼓的 Breakdown 与滚动升压的 Build-up）。'
              : '乐句边界稍有跟丢，试着用“1-2-3-4 / 2-2-3-4 / 3-2-3-4 / 4-2-3-4”在心里默数每 4 小节的变化点。',
      feedForward: passed
        ? '已解锁推子平滑交接课（DJ-2.4）与音乐结构感地基，继续收尾 Level 1 或直上双轨台！'
        : '重新听一遍示范里的“Intro → Breakdown → Build-up → Drop”能量对比，数清每 4 小节第 1 拍的换挡感。',
    },
  };
}

/**
 * DJ-1.5: Stems & Frequency Band Conflict Evaluation (B-tier Bluetooth-Safe)
 * Criteria (SKILL_MAP DJ-1.5 [Agent 教学假设]):
 * - stemAccuracy >= 0.90 (>= 9/10)
 * - clashAccuracy >= 0.85 (>= 6/7)
 */
export function evaluateFrequencyBands(params: {
  stemQuestions: StemDetectQuestion[];
  stemAnswers: Array<{ questionId: string; choice: StemDetectQuestion['targetBand'] }>;
  clashQuestions: FreqClashQuestion[];
  clashAnswers: Array<{ questionId: string; choice: FreqClashQuestion['clashType'] }>;
}): EvaluationOutcome {
  let stemCorrect = 0;
  let kickBassErrors = 0;
  for (const q of params.stemQuestions) {
    const ans = params.stemAnswers.find((a) => a.questionId === q.id);
    if (ans && ans.choice === q.targetBand) {
      stemCorrect++;
    } else if (
      ans &&
      ((q.targetBand === 'kick' && ans.choice === 'bass') || (q.targetBand === 'bass' && ans.choice === 'kick'))
    ) {
      kickBassErrors++;
    }
  }

  let clashCorrect = 0;
  let lowClashMissed = 0;
  for (const q of params.clashQuestions) {
    const ans = params.clashAnswers.find((a) => a.questionId === q.id);
    if (ans && ans.choice === q.clashType) {
      clashCorrect++;
    } else if (q.clashType === 'low_clash') {
      lowClashMissed++;
    }
  }

  const stemAccuracy =
    params.stemQuestions.length > 0 ? round1((stemCorrect / params.stemQuestions.length) * 100) / 100 : 0;
  const clashAccuracy =
    params.clashQuestions.length > 0 ? round1((clashCorrect / params.clashQuestions.length) * 100) / 100 : 0;

  const errors: ErrorCode[] = [];
  if (kickBassErrors > 0) errors.push('KICK_BASS_CONFUSION');
  if (lowClashMissed > 0) errors.push('LOW_CLASH_DEAFNESS');
  if (stemAccuracy < 0.9 && kickBassErrors === 0) errors.push('BAND_CHANGE_MISSED');

  const passed = stemAccuracy >= 0.9 && clashAccuracy >= 0.85;

  return {
    passed,
    metrics: {
      stemAccuracy,
      clashAccuracy,
      correctItems: stemCorrect + clashCorrect,
      totalItems: params.stemQuestions.length + params.clashQuestions.length,
    },
    detectedErrorCodes: errors,
    feedback: {
      passed,
      countedForMastery: true,
      feedUp: '达标线：单元素增减 ≥ 90% · 双轨频段冲突诊断 ≥ 85%',
      feedBack: passed
        ? '低/中/高频的分离听觉已经成形——这正是后续 Level 3 做干净 Bass Swap 的核心耳朵。'
        : lowClashMissed > 0
          ? '漏判了低频双轨打架：双 Bass 叠加时听感会发“闷、糊、喘不过气”，而不是更劲爆。'
          : kickBassErrors > 0
            ? '把底鼓瞬态（Kick）与持续低音（Bass）混在了一起：Kick 是短促的“咚！”，Bass 是铺底的“嗡—”。'
            : '有个别中高频细微增减没抓住，切换上方实时 Solo/Mute 按钮反复听对比最有效。',
      feedForward: passed
        ? 'Level 1 全部 5 关若已达成，音乐制作分支 16-Step 鼓机（MP-1.1）也会自动为你解锁！'
        : '回到实时分轨台单独开关 Kick 与 Sub Bass 各听 2 小节，再重新挑战频段盲测。',
    },
  };
}

/**
 * DJ-2.1: Cue Point Placement & Beat-1 Launch Precision
 * Criteria (SKILL_MAP DJ-2.1 [Agent 教学假设]):
 * - |cuePointErrorMs| <= 15 ms relative to true randomized first beat
 * - >= 4 of 5 launches within ±35 ms after subtracting calibratedOffsetMs
 */
export function evaluateCueAndLaunch(params: {
  cuePointSec: number;
  trueFirstBeatSec: number;
  launchAudioErrorsMs: number[];
  calibratedOffsetMs: number;
  countedForMastery: boolean;
}): EvaluationOutcome {
  const cuePointErrorMs = round1((params.cuePointSec - params.trueFirstBeatSec) * 1000);
  const absCueErr = Math.abs(cuePointErrorMs);
  const correctedLaunches = params.launchAudioErrorsMs.map((e) => round1(e - params.calibratedOffsetMs));
  const goodLaunches = correctedLaunches.filter((e) => Math.abs(e) <= 35).length;
  const totalLaunches = correctedLaunches.length;
  const hitRate = totalLaunches > 0 ? round1((goodLaunches / totalLaunches) * 100) / 100 : 0;
  const meanAsync = round1(mean(correctedLaunches));
  const sdMs = round1(sampleSd(correctedLaunches));

  const errors: ErrorCode[] = [];
  if (cuePointErrorMs < -15) errors.push('CUE_ON_SILENCE');
  if (cuePointErrorMs > 15) errors.push('CUE_LATE_TRANSIENT');
  if (goodLaunches < 4 && totalLaunches > 0) {
    if (meanAsync > 20) errors.push('LATE_LAUNCH_REACTION');
    else if (meanAsync < -20) errors.push('EARLY_LAUNCH_RUSH');
  }

  const passed = absCueErr <= 15 && totalLaunches >= 5 && goodLaunches >= 4;

  return {
    passed,
    metrics: {
      cuePointErrorMs,
      hitRate,
      meanAsynchronyMs: meanAsync,
      timingSdMs: sdMs,
      correctItems: goodLaunches,
      totalItems: totalLaunches,
      perBeatErrorsMs: correctedLaunches,
    },
    detectedErrorCodes: errors,
    feedback: {
      passed,
      countedForMastery: params.countedForMastery,
      feedUp: '达标线：Cue 定位 ≤ ±15 ms · 连续 5 次踩 Deck A 第 1 拍起播至少 4 次落入 ±35 ms',
      feedBack: passed
        ? '发令枪设得极准，起播落点几乎零迟疑——两首歌的第一拍已经能同时砸响。'
        : absCueErr > 15
          ? cuePointErrorMs < 0
            ? 'Cue 点停在了静音前导区，按下播放时会慢半拍才出声。'
            : 'Cue 点压进了底鼓响起之后，切掉了最关键的瞬态冲击力。'
          : meanAsync > 20
            ? '听到第 1 拍响起后才按下 Play，物理反应总是慢了约半口气。'
            : '手指偏急，经常在数到“4”刚过就抢按了 Play。',
      feedForward:
        absCueErr > 15
          ? '暂停后用 -10ms / +10ms 微调键，盯住第一道锐利底鼓波峰的左边缘再按 Cue 锁定。'
          : '默数“1-2-3-4-落！”，在第 4 拍把手指轻轻压在键面，卡在下一小节起点果断触发。',
    },
  };
}

/**
 * DJ-2.2: Dual-Deck Tempo Matching (Period Correction)
 * Criteria (SKILL_MAP DJ-2.2 + user-approved ADR-013):
 * - Guided (blindMode=false): |bpmDelta| <= 0.1
 * - Blind Transfer (blindMode=true): |bpmDelta| <= 0.5 AND elapsedSec <= 90 across all rounds
 */
export function evaluateTempoMatch(params: {
  rounds: Array<{ targetBpm: number; achievedBpm: number; elapsedSec: number; signFlips?: number }>;
  blindMode: boolean;
  countedForMastery: boolean;
}): EvaluationOutcome {
  const rawDeltas = params.rounds.map((r) => Math.abs(r.achievedBpm - r.targetBpm));
  const rawMaxDelta = rawDeltas.length > 0 ? Math.max(...rawDeltas) : 99;
  const maxDelta = round1(rawMaxDelta);
  const maxElapsed = params.rounds.length > 0 ? Math.max(...params.rounds.map((r) => r.elapsedSec)) : 999;
  const totalFlips = params.rounds.reduce((acc, r) => acc + (r.signFlips ?? 0), 0);

  const deltaLimit = params.blindMode ? 0.5 : 0.1;
  const timeLimitSec = 90;
  const passed =
    params.rounds.length > 0 &&
    rawMaxDelta <= deltaLimit + 1e-6 &&
    (!params.blindMode || maxElapsed <= timeLimitSec);

  const errors: ErrorCode[] = [];
  if (totalFlips >= 4) errors.push('TEMPO_OSCILLATION');
  if (params.blindMode && maxElapsed > timeLimitSec) errors.push('TEMPO_TIMEOUT');
  if (!passed && errors.length === 0) errors.push('WRONG_TEMPO_DIRECTION');

  return {
    passed,
    metrics: {
      bpmDelta: round1(maxDelta),
    },
    detectedErrorCodes: errors,
    feedback: {
      passed,
      countedForMastery: params.countedForMastery,
      feedUp: params.blindMode
        ? '盲测达标线（ADR-013）：隐藏 BPM 下双轨误差 ≤ 0.5 BPM 且单轮耗时 ≤ 90 秒'
        : '引导达标线：精确对速误差 ≤ 0.1 BPM',
      feedBack: passed
        ? `纯靠耳朵稳稳锁定两首歌的速度差（≤ ${deltaLimit} BPM），已完全具备进入 DJ-2.3 实战微调的听觉底子！`
        : totalFlips >= 4
          ? '推杆来回过冲拉扯太频繁，越调越难听出哪边更快。'
          : maxElapsed > timeLimitSec
            ? '方向感对了但耗时超过 90 秒，可用夹逼法更果断地一步步逼近。'
            : '速度还没完全追齐，两轨底鼓每过 4–8 拍仍会明显散开。',
      feedForward:
        '打开「🎧 左耳 A / 右耳 B 分耳监听」+「松手自动齐头」：先故意把 B 推到明显太快（右先左后），再只往左一点点拉慢，直到左右两耳彻底咬成单锤！',
    },
  };
}

/**
 * DJ-2.3: Manual Phase Alignment & Beatmatching
 * Criteria (SKILL_MAP DJ-2.3 [Agent 教学假设]):
 * - timeToAlignSec <= 20 (first moment 10 consecutive 50ms samples stay within |Δphase| <= 25ms)
 * - best continuous 16-beat window starting at/after alignment has phaseLockRatio >= 0.85
 * - wrongWayNudgeCount <= 1
 */
export function evaluateBeatmatching(params: {
  phaseSamples: Array<{ tSec: number; phaseErrorMs: number }>;
  bpmA: number;
  wrongWayNudgeCount: number;
  countedForMastery: boolean;
}): EvaluationOutcome {
  const samples = params.phaseSamples;
  const window16BeatSec = (16 * 60) / params.bpmA;

  // First time 10 consecutive samples (~0.5s) stay within ±25ms
  let alignIdx = -1;
  let streak = 0;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i].phaseErrorMs) <= 25) {
      streak++;
      if (streak >= 10) {
        alignIdx = i - 9;
        break;
      }
    } else {
      streak = 0;
    }
  }

  const t0 = samples.length > 0 ? samples[0].tSec : 0;
  const timeToAlignSec = alignIdx >= 0 ? round1(samples[alignIdx].tSec - t0) : 999;

  // Best continuous 16-beat lock ratio starting at or after alignment
  let bestLockRatio = 0;
  if (alignIdx >= 0) {
    for (let start = alignIdx; start < samples.length; start++) {
      const endSec = samples[start].tSec + window16BeatSec;
      const lastAvailableSec = samples[samples.length - 1].tSec;
      if (endSec > lastAvailableSec + 0.15) break;

      let totalInWin = 0;
      let lockedInWin = 0;
      for (let j = start; j < samples.length && samples[j].tSec <= endSec; j++) {
        totalInWin++;
        if (Math.abs(samples[j].phaseErrorMs) <= 25) lockedInWin++;
      }
      if (totalInWin > 0) {
        const ratio = lockedInWin / totalInWin;
        if (ratio > bestLockRatio) bestLockRatio = ratio;
      }
    }
  }
  const phaseLockRatio = round1(bestLockRatio * 100) / 100;

  const errors: ErrorCode[] = [];
  if (params.wrongWayNudgeCount > 1) errors.push('WRONG_NUDGE_DIRECTION');
  if (timeToAlignSec > 20) errors.push('ALIGNMENT_TOO_SLOW');
  if (phaseLockRatio < 0.85) errors.push('UNCORRECTED_TEMPO_DRIFT');

  const passed =
    timeToAlignSec <= 20 &&
    phaseLockRatio >= 0.85 &&
    params.wrongWayNudgeCount <= 1;

  return {
    passed,
    metrics: {
      timeToAlignSec: timeToAlignSec === 999 ? undefined : timeToAlignSec,
      phaseLockRatio,
      wrongWayNudgeCount: params.wrongWayNudgeCount,
    },
    detectedErrorCodes: errors,
    feedback: {
      passed,
      countedForMastery: params.countedForMastery,
      feedUp: '达标线：20 秒内消除马蹄声 · 连续 16 拍锁拍占比 ≥ 85%（±25 ms）· 推反方向 ≤ 1 次',
      feedBack: passed
        ? '两轨底鼓已经融成一整面厚实鼓面，手动相位微调与持续锁拍非常稳定。'
        : params.wrongWayNudgeCount > 1
          ? '多次往反方向轻推，把原本快贴上的拍子又拉散了。'
          : timeToAlignSec > 20
            ? '进入锁拍偏慢，需要更果断地用试探轻推确认快慢方向。'
            : '刚对齐没几拍又朝固定方向滑走——这说明底层 BPM 速度还有细微差距。',
      feedForward:
        phaseLockRatio < 0.85
          ? '不要光靠 Pitch Bend 硬拽：对齐后若总往同一侧跑，立刻轻推 0.2%–0.5% Tempo 推杆根治漂移。'
          : '用「0.2 秒试探法」：轻按一下 [+] 加速，若马蹄声变紧就继续追，变散立刻换 [-]。',
    },
  };
}

/**
 * Smooths raw 46ms RMS frames into rolling 1.5s energy windows (linear power mean -> dB).
 * Trims ONLY leading/trailing pre-play silence and integrates EVERY inter-beat frame inside
 * the active window (fixes FB-012 P0-7 +3.4dB false baseline inflation).
 */
export function computeSmoothedLoudnessStats(
  trace: Array<{ tSec: number; gainA: number; gainB: number; rmsDb: number }>
): { maxDevDb: number; hasSpike: boolean; hasDip: boolean } {
  const firstActive = trace.findIndex((p) => p.rmsDb > -55);
  if (firstActive < 0) {
    return { maxDevDb: 0, hasSpike: false, hasDip: false };
  }
  let lastActive = trace.length - 1;
  while (lastActive > firstActive && trace[lastActive].rmsDb <= -55) {
    lastActive--;
  }
  const active = trace.slice(firstActive, lastActive + 1);
  if (active.length < 6) {
    return { maxDevDb: 0, hasSpike: false, hasDip: false };
  }

  const windowSec = 1.5;
  const smoothed: Array<{ rmsDb: number; gainA: number; gainB: number }> = [];
  let start = 0;
  for (let i = 0; i < active.length; i++) {
    while (active[i].tSec - active[start].tSec > windowSec && start < i) {
      start++;
    }
    if (active[i].tSec - active[start].tSec >= 0.9 || i === active.length - 1) {
      let sumPow = 0;
      for (let j = start; j <= i; j++) {
        sumPow += 10 ** (active[j].rmsDb / 10);
      }
      const avgDb = 10 * Math.log10(Math.max(1e-9, sumPow / (i - start + 1)));
      smoothed.push({ rmsDb: avgDb, gainA: active[i].gainA, gainB: active[i].gainB });
    }
  }

  if (smoothed.length === 0) {
    return { maxDevDb: 0, hasSpike: false, hasDip: false };
  }

  const soloA = smoothed.filter((s) => s.gainA >= 0.75 && s.gainB <= 0.08).map((s) => s.rmsDb);
  const baseline = soloA.length >= 2 ? median(soloA.slice(0, 4)) : median(smoothed.slice(0, 4).map((s) => s.rmsDb));

  let maxDevDb = 0;
  let hasSpike = false;
  let hasDip = false;
  for (const s of smoothed) {
    const diff = s.rmsDb - baseline;
    if (Math.abs(diff) > maxDevDb) maxDevDb = Math.abs(diff);
    if (diff > 3.0) hasSpike = true;
    if (diff < -3.5) hasDip = true;
  }
  return { maxDevDb, hasSpike, hasDip };
}

/**
 * DJ-2.4: Channel Fader / Crossfader Smooth Loudness Handoff
 * Criteria (SKILL_MAP DJ-2.4 [Agent 教学假设]):
 * - handoffComplete: finalGainA <= 0.05 && finalGainB >= 0.85
 * - clipCount === 0 (Peak < -0.3 dBFS)
 * - maxRmsDeviationDb <= 3.0 relative to baselineRmsDb
 * - smooth: transitionDurationSec >= 2.0 && maxSingleStepJump <= 0.65
 */
export function evaluateFaderTransition(params: {
  finalGainA: number;
  finalGainB: number;
  clipCount: number;
  maxRmsDeviationDb: number;
  transitionDurationSec: number;
  maxSingleStepJump: number;
  hasEnergyDip: boolean;
  hasCenterSpike: boolean;
  countedForMastery: boolean;
}): EvaluationOutcome {
  const handoffComplete = params.finalGainA <= 0.05 && params.finalGainB >= 0.85;
  const smooth = params.transitionDurationSec >= 2.0 && params.maxSingleStepJump <= 0.65;

  const errors: ErrorCode[] = [];
  if (params.clipCount > 0 || params.hasCenterSpike) errors.push('CENTER_LOUDNESS_SPIKE');
  if (params.hasEnergyDip) errors.push('ENERGY_DIP_VALLEY');
  if (!smooth) errors.push('ABRUPT_FADER_CUT');
  if (!handoffComplete) errors.push('INCOMPLETE_HANDOFF');

  const passed =
    handoffComplete &&
    params.clipCount === 0 &&
    params.maxRmsDeviationDb <= 3.0 &&
    smooth;

  return {
    passed,
    metrics: {
      clipCount: params.clipCount,
      maxRmsDeviationDb: round1(params.maxRmsDeviationDb),
    },
    detectedErrorCodes: errors,
    feedback: {
      passed,
      countedForMastery: params.countedForMastery,
      feedUp: '达标线：完整 A→B 交接 · 0 次削波 · 响度波动 ≤ ±3.0 dB · 平滑推拉无骤切',
      feedBack: passed
        ? '响度弧线平稳丝滑，没有中点爆音也没有突然塌陷，听众只会自然沉浸进下一首歌。'
        : params.clipCount > 0 || params.hasCenterSpike
          ? '双推子同时推太满，中点能量暴涨甚至顶红削波。'
          : params.hasEnergyDip
            ? '先把旧歌拉得太低才推新歌，中间出现了明显“音量塌陷谷”。'
            : !smooth
              ? '切换动作太急，听起来像生硬硬切而非平滑交接。'
              : '还没完成完整交接（需把旧轨 A 彻底归零，并把新轨 B 推足）。',
      feedForward: '记住“进一退一”黄金节奏：每推高 B 轨两成，同步轻拉回 A 轨两成，保持电平表稳稳落在绿黄区。',
    },
  };
}

/**
 * DJ-2.5: First Full Two-Track Mix Capstone (Level 2 Exam)
 * Criteria (SKILL_MAP DJ-2.5 [Agent 教学假设]):
 * - bpmDelta <= 0.3
 * - phraseBarOffset === 0
 * - |calibratedLaunchErrorMs| <= 40
 * - phaseLockRatio >= 0.85 during dual-deck blend (>= 16 beats)
 * - clipCount === 0
 * - maxRmsDeviationDb <= 3.0
 * - handoffComplete === true
 */
export function evaluateFirstFullMix(params: {
  bpmDelta: number;
  phraseBarOffset: number;
  calibratedLaunchErrorMs: number;
  cuePointErrorMs?: number;
  phaseLockRatio: number;
  blendBeatsCount: number;
  clipCount: number;
  maxRmsDeviationDb: number;
  handoffComplete: boolean;
  countedForMastery: boolean;
}): EvaluationOutcome {
  const errors: ErrorCode[] = [];
  let targetSkillId: SkillId | undefined;
  let routeLabel = '';

  const cueErrMs = params.cuePointErrorMs ?? 0;
  const absCueErr = Math.abs(cueErrMs);
  if (absCueErr > 25) {
    errors.push(cueErrMs < 0 ? 'CUE_ON_SILENCE' : 'CUE_LATE_TRANSIENT');
    targetSkillId = 'DJ-2.1';
    routeLabel = '回到 DJ-2.1 精校 Cue 点';
  }
  if (Math.abs(params.calibratedLaunchErrorMs) > 40) {
    errors.push('LATE_LAUNCH_REACTION');
    if (!targetSkillId) {
      targetSkillId = 'DJ-2.1';
      routeLabel = '回到 DJ-2.1 练起播落点';
    }
  }
  if (params.phraseBarOffset !== 0) {
    errors.push('PHRASE_BAR_MISMATCH');
    if (!targetSkillId) {
      targetSkillId = 'DJ-1.4';
      routeLabel = '回到 DJ-1.4 巩固乐句边界';
    }
  }
  if (params.bpmDelta > 0.3) {
    errors.push('WRONG_TEMPO_DIRECTION');
    if (!targetSkillId) {
      targetSkillId = 'DJ-2.2';
      routeLabel = '回到 DJ-2.2 精调对速';
    }
  }
  if (params.phaseLockRatio < 0.85 || params.blendBeatsCount < 16) {
    errors.push('UNCORRECTED_TEMPO_DRIFT');
    if (!targetSkillId) {
      targetSkillId = 'DJ-2.3';
      routeLabel = '回到 DJ-2.3 强化持续锁拍';
    }
  }
  if (params.clipCount > 0 || params.maxRmsDeviationDb > 3.0 || !params.handoffComplete) {
    errors.push(params.clipCount > 0 ? 'CENTER_LOUDNESS_SPIKE' : 'INCOMPLETE_HANDOFF');
    if (!targetSkillId) {
      targetSkillId = 'DJ-2.4';
      routeLabel = '回到 DJ-2.4 优化推子交接';
    }
  }

  const passed =
    absCueErr <= 25 &&
    params.bpmDelta <= 0.3 &&
    params.phraseBarOffset === 0 &&
    Math.abs(params.calibratedLaunchErrorMs) <= 40 &&
    params.blendBeatsCount >= 16 &&
    params.phaseLockRatio >= 0.85 &&
    params.clipCount === 0 &&
    params.maxRmsDeviationDb <= 3.0 &&
    params.handoffComplete;

  return {
    passed,
    metrics: {
      ...(params.cuePointErrorMs !== undefined ? { cuePointErrorMs: round1(params.cuePointErrorMs) } : {}),
      bpmDelta: round1(params.bpmDelta),
      phraseBarOffset: params.phraseBarOffset,
      meanAsynchronyMs: round1(params.calibratedLaunchErrorMs),
      phaseLockRatio: round1(params.phaseLockRatio * 100) / 100,
      clipCount: params.clipCount,
      maxRmsDeviationDb: round1(params.maxRmsDeviationDb),
    },
    detectedErrorCodes: errors,
    feedback: {
      passed,
      countedForMastery: params.countedForMastery,
      feedUp: '终考线：Cue≤±25ms · BPM差≤0.3 · 乐句对齐=0小节 · 起播≤±40ms · ≥16拍叠加锁拍≥85% · 0削波 · 完整交接',
      feedBack: passed
        ? '恭喜完成你人生中第一次零 Sync、零辅助线的真实双曲无缝混音！你已经具备了最核心的 DJ 控场闭环能力。'
        : errors.includes('CUE_ON_SILENCE') || errors.includes('CUE_LATE_TRANSIENT')
          ? '备歌阶段 B 轨 Cue 点偏离首个底鼓瞬态超过 ±25ms，导致起播基准偏移。'
          : errors.includes('LATE_LAUNCH_REACTION')
            ? '新歌起播瞬间略偏离第 1 拍，一进场就带出轻微错拍双影。'
            : errors.includes('PHRASE_BAR_MISMATCH')
              ? '没有踩在目标乐句第 1 小节起点进场，导致两首曲子的段落换挡错位。'
              : errors.includes('WRONG_TEMPO_DIRECTION')
                ? '底层速度还没调齐，叠加时两首歌逐渐越跑越散。'
                : errors.includes('UNCORRECTED_TEMPO_DRIFT')
                  ? params.blendBeatsCount < 16
                    ? '双轨同时可听的叠加时间不足 16 拍（4 小节），还没来得及展示稳定锁拍。'
                    : '叠加期间相位锁拍不够稳，出现短暂跑拍马蹄声。'
                  : '推子交接过程出现响度失衡、削波或未完全拉下旧轨。',
      feedForward: passed
        ? '记入档案并排入 3 天后复测！接下来可以去午休体验基础鼓机（MP-1.1a），或准备迈向 Phase 04 完整控制器（EQ/Filter/耳机监听）。'
        : `不必从头盲刷，点击下方定向补训短板：${routeLabel}，修完再回来一口气拿下终考。`,
      correctiveAction:
        !passed && targetSkillId
          ? {
              id: 'jump_skill',
              label: routeLabel,
              description: '按根因精准跳回对应子技能补训',
              targetSkillId,
            }
          : undefined,
    },
  };
}

function scorePatternMatch(user: SequencerPattern, ref: SequencerPattern): number {
  let activeTotal = 0;
  let score = 0;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 16; c++) {
      const u = (user[r]?.[c] ?? 0) > 0;
      const t = (ref[r]?.[c] ?? 0) > 0;
      if (t) {
        activeTotal++;
        if (u) score += 1;
      } else if (u) {
        score -= 0.5;
      }
    }
  }
  return activeTotal > 0 ? Math.max(0, Math.min(1, score / activeTotal)) : 0;
}

/**
 * MP-1.1: 16-Step Drum Machine & Genre Groove Programming (B-tier Bluetooth-Safe)
 * Criteria (SKILL_MAP MP-1.1 [Agent 教学假设]):
 * - Mean ear-to-grid reconstruction accuracy across challenges >= 0.90
 * - Valid user-authored Techno 4/4 groove (kicks on 0,4,8,12; hats active; >=2 velocity levels)
 * - Valid user-authored DnB 2-Step groove (kick on 0 + syncopated kick on 8..11, NO kick on 4/12,
 *   backbeat snares on 4 & 12, >=1 ghost snare vel===1, active hats)
 */
export function evaluateStepSequencer(params: {
  challenges: SequencerChallenge[];
  reconstructions: SequencerPattern[];
  technoGroove: SequencerPattern;
  dnbGroove: SequencerPattern;
}): EvaluationOutcome {
  const scores = params.challenges.map((ch, idx) =>
    scorePatternMatch(params.reconstructions[idx] ?? [], ch.reference)
  );
  const accuracy = scores.length > 0 ? round1(mean(scores) * 100) / 100 : 0;

  // Validate Techno 4/4 groove
  const tKick = params.technoGroove[0] ?? [];
  const tHats = [...(params.technoGroove[2] ?? []), ...(params.technoGroove[3] ?? [])];
  const tVels = new Set(params.technoGroove.flat().filter((v) => v > 0));
  const technoOk =
    tKick[0] > 0 &&
    tKick[4] > 0 &&
    tKick[8] > 0 &&
    tKick[12] > 0 &&
    tHats.some((v) => v > 0) &&
    tVels.size >= 2;

  // Validate DnB 2-Step groove
  const dKick = params.dnbGroove[0] ?? [];
  const dSnare = params.dnbGroove[1] ?? [];
  const dHats = [...(params.dnbGroove[2] ?? []), ...(params.dnbGroove[3] ?? [])];
  const hasSyncKick = [8, 9, 10, 11].some((step) => dKick[step] > 0);
  const dnbFourOnFloor = dKick[4] > 0 && dKick[12] > 0;
  const hasGhostSnare = dSnare.some((v) => v === 1);
  const dnbOk =
    dKick[0] > 0 &&
    hasSyncKick &&
    !dnbFourOnFloor &&
    dSnare[4] > 0 &&
    dSnare[12] > 0 &&
    hasGhostSnare &&
    dHats.some((v) => v > 0);

  const grooveValid = technoOk && dnbOk;
  const errors: ErrorCode[] = [];
  if (accuracy < 0.9) errors.push('SEQ_PATTERN_MISMATCH');
  if (dnbFourOnFloor) errors.push('DNB_FOUR_ON_FLOOR_ERROR');
  if (!technoOk || (!dnbOk && !dnbFourOnFloor)) errors.push('MISSING_GHOST_OR_VELOCITY');

  const passed = accuracy >= 0.9 && grooveValid;

  return {
    passed,
    metrics: {
      accuracy,
      grooveValid,
    },
    detectedErrorCodes: errors,
    feedback: {
      passed,
      countedForMastery: true,
      feedUp: '达标线：听辨还原 ≥ 90% · 独立编出含力度层次的 4/4 Techno 与含 Ghost Snare 的 2-Step DnB',
      feedBack: passed
        ? '你已经亲手拆解并重建了 Techno 与 DnB 最核心的鼓组骨架——回头再去听和混音这两种风格会通透很多！'
        : dnbFourOnFloor
          ? 'DnB 2-Step 里底鼓铺成了四拍踩满（4/4），少了经典碎拍的“切分跳跃感”。'
          : !hasGhostSnare
            ? 'DnB 鼓组缺少幽灵轻军鼓（Ghost Snare，轻敲力度 1），少了滚动摇摆感。'
            : accuracy < 0.9
              ? '听辨还原格子还有几处错位，先单独循环听底鼓落点再补军鼓和高频踩镲。'
              : 'Techno 需在 1/5/9/13 格放底鼓并至少使用 2 种不同力度层次。',
      feedForward: passed
        ? '已完成制作分支首课 MP-1.1！继续自由玩鼓机尝试 Swing 律动，或回到 DJ 主线推进 Level 2。'
        : '建议先回到「5 课从零学鼓机」用画笔工具（标准 / 重音 ! / Ghost 轻敲 g）复习力度与 2-Step 第 11 格切分底鼓，再回来挑战！',
    },
  };
}

export interface SingleRowDiff {
  accuracy: number;
  matchedCount: number;
  targetCount: number;
  missingCount: number;
  extraCount: number;
}

/**
 * Pure binary On/Off diff for a single target drum row (8-step or 16-step grid).
 */
export function diagnoseSingleRowDiff(
  user: SequencerPattern,
  ref: SequencerPattern,
  targetRow: 0 | 1 | 2 | 3,
  stepCount: 8 | 16 = 8
): SingleRowDiff {
  const stride = stepCount === 8 ? 2 : 1;
  let targetCount = 0;
  let matchedCount = 0;
  let missingCount = 0;
  let extraCount = 0;
  let score = 0;

  for (let c = 0; c < 16; c += stride) {
    const u = (user[targetRow]?.[c] ?? 0) > 0;
    const t = (ref[targetRow]?.[c] ?? 0) > 0;
    if (t) {
      targetCount++;
      if (u) {
        matchedCount++;
        score += 1;
      } else {
        missingCount++;
      }
    } else if (u) {
      extraCount++;
      score -= 0.5;
    }
  }

  const accuracy = targetCount > 0 ? Math.max(0, Math.min(1, score / targetCount)) : extraCount === 0 ? 1 : 0;
  return {
    accuracy: round1(accuracy * 100) / 100,
    matchedCount,
    targetCount,
    missingCount,
    extraCount,
  };
}

/**
 * MP-1.1a: Zero-Barrier Basic Rhythm Grid & Single-Track Completion (ADR-012 Option A)
 * - Pure binary On/Off (NO velocity brush, NO Swing, NO 172 BPM 2-Step Ghost Snare).
 * - Mean accuracy across 3 single-track 8-step completion challenges >= 0.90.
 * - Valid user-authored 4/4 Techno skeleton: Kicks on Beats 1, 2, 3, 4 (steps 0, 4, 8, 12)
 *   + at least 1 companion layer hit (Snare, Closed Hat, or Open Hat).
 */
export function evaluateBasicSequencer(params: {
  challenges: SingleTrackCompletionChallenge[];
  completions: SequencerPattern[];
  technoGroove: SequencerPattern;
}): EvaluationOutcome {
  const diffs = params.challenges.map((ch, idx) =>
    diagnoseSingleRowDiff(params.completions[idx] ?? [], ch.reference, ch.targetRow, ch.stepCount)
  );
  const accuracy = diffs.length > 0 ? round1(mean(diffs.map((d) => d.accuracy)) * 100) / 100 : 0;

  const tKick = params.technoGroove[0] ?? [];
  const hasFourOnFloor = tKick[0] > 0 && tKick[4] > 0 && tKick[8] > 0 && tKick[12] > 0;
  const hasCompanion = [1, 2, 3].some((row) => (params.technoGroove[row] ?? []).some((v) => v > 0));
  const grooveValid = hasFourOnFloor && hasCompanion;

  const errors: ErrorCode[] = [];
  if (accuracy < 0.9) errors.push('SEQ_PATTERN_MISMATCH');
  if (!hasFourOnFloor) errors.push('MISSING_FOUR_ON_FLOOR_KICK');
  if (!hasCompanion) errors.push('MISSING_COMPANION_LAYER');

  const passed = accuracy >= 0.9 && grooveValid;

  return {
    passed,
    metrics: {
      accuracy,
      grooveValid,
    },
    detectedErrorCodes: errors,
    feedback: {
      passed,
      countedForMastery: true,
      feedUp: '达标线：3 题单轨填空平均 ≥ 90% · 独立搭出 1 段 4/4 Techno 骨架（4 拍底鼓 + 至少 1 层军鼓或踩镲）',
      feedBack: passed
        ? '你已经用最直观的方式打通了“听见节奏 → 落到网格”的闭环，以后无论是做歌还是听混音结构都会清晰很多！'
        : !hasFourOnFloor
          ? '最后的 4/4 Techno 骨架缺少完整的 4 拍底鼓（第 1、2、3、4 拍起点都要亮起底鼓）。'
          : !hasCompanion
            ? '底鼓已经站稳了，但还需要加上至少一层伴奏鼓（比如 2/4 拍军鼓，或者 "&" 反拍开镲）。'
            : '单轨填空里有几格还没对齐目标鼓点，重点留意每题锁定其余 3 轨后空出的那一排。',
      feedForward: passed
        ? 'MP-1.1a 零门槛鼓机通关！可以去「按键实时敲进网格」把玩 16 格节奏，或回到 DJ 主线继续推进 Level 2 双轨混音。'
        : '回到「2. 单轨填空」逐题听目标示范核对漏点/多点格子，或去「3. 实时敲录」用空格键直接敲出底鼓！',
    },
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
