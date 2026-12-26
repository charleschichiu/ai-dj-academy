import type {
  AttemptMetrics,
  BpmCompareQuestion,
  CalibrationRecord,
  ErrorCode,
  FeedbackCardData,
  SkillProfile,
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

  const feedback = buildSteadyPulseFeedback({
    passed,
    countedForMastery: params.countedForMastery,
    hitRate,
    meanAsync,
    sdMs,
    maxAbsMs,
    errors,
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
  hitRate: number;
  meanAsync: number;
  sdMs: number;
  maxAbsMs: number;
  errors: ErrorCode[];
}): FeedbackCardData {
  const feedUp = '目标：有效击拍率 ≥ 90%，稳定度 SD ≤ 35 ms，最大单拍偏差 ≤ 80 ms，不出现倍速、半速或乱按误锁。';

  if (args.passed) {
    return {
      passed: true,
      countedForMastery: args.countedForMastery,
      feedUp,
      feedBack: `表现达标！有效击拍 ${Math.round(args.hitRate * 100)}%，去偏置稳定度 SD = ${args.sdMs} ms，平均偏移 ${args.meanAsync > 0 ? '+' : ''}${args.meanAsync} ms。你的内部节拍器已经稳稳咬住了底鼓。`,
      feedForward: args.countedForMastery
        ? '直接进入下一环节（降低视觉辅助或切换陌生 Techno 音轨检验迁移能力）。'
        : '本次为蓝牙热身模式（不计入正式档案）；回家切到监听音箱完成低延迟验证即可正式解锁。',
    };
  }

  if (args.errors.includes('HALF_TEMPO_LOCK') || args.errors.includes('DOUBLE_TEMPO_LOCK')) {
    const isDouble = args.errors.includes('DOUBLE_TEMPO_LOCK');
    return {
      passed: false,
      countedForMastery: args.countedForMastery,
      feedUp,
      feedBack: isDouble
        ? '检测到「倍速/过密敲击」：你敲击的频率远高于主拍（可能是被高频 Hi-Hat 带跑，或连续多按了多余拍点）。'
        : '检测到「半速误锁」：你每两拍才敲一次，把小节的一半当成了一整拍。',
      feedForward: '不要硬重复原曲！点击下方进入「纯底鼓 Solo 纠错」：静音高频打击乐，只盯住最沉的 Kick 每拍单次敲击找回主骨架。',
      correctiveAction: {
        id: 'solo_kick',
        label: '启动「纯底鼓 Solo」专项纠错',
        description: '切至 110 BPM 并静音 Hi-Hat/Snare，仅保留清晰 Kick 瞬态重构主拍锚点。',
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
      feedBack: `好消息：你的节奏稳定性其实很出色（SD = ${args.sdMs} ms），但整体恒定${early ? '偏早' : '偏晚'}了 ${Math.abs(args.meanAsync)} ms（类似心理学中的感觉运动提前 NMA 效应或设备校准微偏）。`,
      feedForward: early
        ? '建议先复核 10 秒延迟校准；实操时试着“等听见底鼓砸出来的那一瞬间”再落键，而不是凭预判提前抢按。'
        : '建议先复核 10 秒延迟校准，确认未误连蓝牙设备后，随重音轻点头提前预备手指。',
      correctiveAction: {
        id: 'recalibrate',
        label: '重新做 10 秒延迟校准',
        description: '排除监听环境或校准偏置漂移，再回来重测即可轻松达标。',
      },
    };
  }

  return {
    passed: false,
    countedForMastery: args.countedForMastery,
    feedUp,
    feedBack: `当前有效击拍 ${Math.round(args.hitRate * 100)}%，稳定度 SD = ${args.sdMs} ms（目标 ≤ 35 ms），最大偏差 ${args.maxAbsMs} ms，敲击间隔存在明显漂移。`,
    feedForward: '放慢速度建立手感最有效：切至 110 BPM 降速纠错轨，打开 909 Rimshot 合奏提示，用耳朵听每一次敲击是否与底鼓合成单一清脆声。',
    correctiveAction: {
      id: 'accent_110',
      label: '进入 110 BPM 降速稳拍纠错',
      description: '降低速度并开启 909 合奏反馈，先在低速把 SD 压到 25 ms 以内。',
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

  const feedback = buildDownbeatFeedback({
    passed,
    countedForMastery: params.countedForMastery,
    hitRate,
    matchedCount: matchedErrorsMs.length,
    totalBars: targetDownbeats.length,
    meanAsync,
    sdMs,
    beat3ConfusionCount,
    snareConfusionCount,
    errors,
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
  hitRate: number;
  matchedCount: number;
  totalBars: number;
  meanAsync: number;
  sdMs: number;
  beat3ConfusionCount: number;
  snareConfusionCount: number;
  errors: ErrorCode[];
}): FeedbackCardData {
  const feedUp = '目标：在无 Quantize 自动吸附下，连续小节第 1 拍命中率 ≥ 85%（±60 ms 窗内），且 0 次误踩第 3 拍。';

  if (args.passed) {
    return {
      passed: true,
      countedForMastery: args.countedForMastery,
      feedUp,
      feedBack: `漂亮！${args.totalBars} 个小节精准踩中 ${args.matchedCount} 次第 1 拍（命中率 ${Math.round(args.hitRate * 100)}%，0 次反拍混淆，稳定度 SD = ${args.sdMs} ms）。Drop 进场严丝合缝！`,
      feedForward: args.countedForMastery
        ? '你已经建立了 DJ 最核心的“抓数字 1”肌肉直觉，接下来切换陌生 172 BPM DnB 或关闭视觉灯完成迁移认证！'
        : '本次为预演或蓝牙热身模式（不计入正式能力档案）；请先在低延迟监听下通关 DJ-1.1，再完成本关正式认证。',
    };
  }

  if (args.beat3ConfusionCount > 0) {
    return {
      passed: false,
      countedForMastery: args.countedForMastery,
      feedUp,
      feedBack: `检测到 ${args.beat3ConfusionCount} 次「第 3 拍反拍混淆」：你在小节正中间放出了 Drop，导致乐句重心完全颠倒。`,
      feedForward: '切入「110 BPM 第 1 拍重音提示」纠错：每次默数“1（重音）- 2 - 3 - 4”，刻意留意小节起点低音与和弦的“重新开始感”。',
      correctiveAction: {
        id: 'accent_110',
        label: '启动「第 1 拍重音锚点」纠错',
        description: '降速至 110 BPM 并叠加清晰的 Beat 1 提示音，连续找准 4 个小节后再撤除提示。',
      },
    };
  }

  if (args.snareConfusionCount > 0) {
    return {
      passed: false,
      countedForMastery: args.countedForMastery,
      feedUp,
      feedBack: `检测到 ${args.snareConfusionCount} 次「Snare 抢戏误踩」：你的落点偏向了第 2 或第 4 拍的军鼓，而非第 1 拍底鼓。`,
      feedForward: '进入「纯底鼓 Solo + 第 1 拍重音」纠错，先屏蔽军鼓干扰，确认“咚（1）- 哒（2）- 咚（3）- 哒（4）”中第 1 拍的位置。',
      correctiveAction: {
        id: 'solo_kick',
        label: '静音军鼓：纯底鼓找第 1 拍',
        description: '暂时拿掉 Snare，只听 Kick 与第 1 拍重音建立强拍直觉。',
      },
    };
  }

  return {
    passed: false,
    countedForMastery: args.countedForMastery,
    feedUp,
    feedBack: `本次踩中 ${args.matchedCount}/${args.totalBars} 次（命中率 ${Math.round(args.hitRate * 100)}%，平均偏移 ${args.meanAsync > 0 ? '+' : ''}${args.meanAsync} ms），部分 Drop 落点超出 ±60 ms 咬合窗口。`,
    feedForward: '默数“1 - 2 - 3 - 4 - 落！”，在第 4 拍时把手指悬停就位，进入 110 BPM 重音模式把稳定度练扎实。',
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
