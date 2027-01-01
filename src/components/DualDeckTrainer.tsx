import { useCallback, useEffect, useRef, useState } from 'react';
import { dualDeckEngine, type DeckKey, type DualDeckSnapshot } from '../audio/dualDeckEngine';
import {
  evaluateBeatmatching,
  evaluateCueAndLaunch,
  evaluateFaderTransition,
  evaluateFirstFullMix,
  evaluateTempoMatch,
  type EvaluationOutcome,
} from '../engine/scoring';
import type {
  AttemptRecord,
  CalibrationRecord,
  DualDeckTrackId,
  RawTelemetryEvent,
  SkillId,
  SkillProfile,
} from '../types';

type Level2SkillId = 'DJ-2.1' | 'DJ-2.2' | 'DJ-2.3' | 'DJ-2.4' | 'DJ-2.5';

interface DualDeckTrainerProps {
  skillId: Level2SkillId;
  skillProfile: SkillProfile;
  prereqSatisfied: boolean;
  calibration: CalibrationRecord | null;
  bluetoothWarmupMode: boolean;
  isReviewMode?: boolean;
  modalOpen?: boolean;
  stopSignalRef?: React.MutableRefObject<(() => void) | null>;
  onRecordAttempt: (attempt: AttemptRecord) => Promise<void>;
  onNavigateSkill?: (target: SkillId) => void;
}

// Every blind pair is strictly within ±8% Tempo Slider reach (e.g. 132 vs 136 => -2.94% exact match!)
const DECK_PAIRS: Record<
  Level2SkillId,
  { guided: [DualDeckTrackId, DualDeckTrackId]; blind: [DualDeckTrackId, DualDeckTrackId] }
> = {
  'DJ-2.1': { guided: ['deck-pulse-124', 'deck-pulse-126'], blind: ['deck-techno-132', 'deck-techno-136'] },
  'DJ-2.2': { guided: ['deck-pulse-124', 'deck-pulse-126'], blind: ['deck-techno-132', 'deck-techno-136'] },
  'DJ-2.3': { guided: ['deck-pulse-124', 'deck-pulse-126'], blind: ['deck-techno-132', 'deck-techno-136'] },
  'DJ-2.4': { guided: ['deck-pulse-124', 'deck-pulse-126'], blind: ['deck-techno-132', 'deck-techno-136'] },
  'DJ-2.5': { guided: ['deck-pulse-124', 'deck-pulse-126'], blind: ['deck-techno-132', 'deck-techno-136'] },
};

const SKILL_GUIDES: Record<
  Level2SkillId,
  {
    title: string;
    why: string;
    goodLabel: string;
    badLabel: string;
    goalShort: string;
  }
> = {
  'DJ-2.1': {
    title: 'DJ-2.1 · 单轨 Cue Point 定位与第 1 拍精准起播',
    why: '现实 DJ 场景：新歌开头常有一段空白静音。放歌前要先用波形/旋钮把 B 轨停在「第一个底鼓起点」并按 CUE 锁住，再听 A 轨数 1-2-3-4，在下一小节「第 1 拍」准时按下播放起跑！',
    goodLabel: '▶ 听正确示范（Cue 踩准底鼓 · 第 1 拍齐发）',
    badLabel: '▶ 听常见错误（Cue 留在静音区 -500ms 撞车）',
    goalShort: '达标线：Cue 误差 ≤ ±15ms · 连续 5 次第 1 拍起播至少 4 次 ≤ ±35ms',
  },
  'DJ-2.2': {
    title: 'DJ-2.2 · 双轨 Tempo 速度匹配（Period Correction）',
    why: '现实 DJ 场景：两首歌原本 BPM 不同，直接叠放几秒就会越跑越散。用 B 轨 TEMPO 滑块（往左变慢、往右变快）把它的速度精准追齐 Deck A。',
    goodLabel: '▶ 听正确示范（124 vs 124 同速稳咬）',
    badLabel: '▶ 听常见错误（差 5 BPM · 迅速散成马蹄声）',
    goalShort: '达标线：引导 ≤ 0.1 BPM · 盲测纯耳 ≤ 0.3 BPM 且 ≤ 45 秒',
  },
  'DJ-2.3': {
    title: 'DJ-2.3 · 手动相位微调与持续锁拍（Beatmatching）',
    why: '现实 DJ 场景：速度差不多但鼓点错开了半拍，会听见“哒哒”双影。短按 NUDGE -（减速等它）或 NUDGE +（加速追上）把底鼓推重合，并稳住 16 拍不漂移。',
    goodLabel: '▶ 听正确示范（相位重合 · 单底鼓有力）',
    badLabel: '▶ 听常见错误（错位 85ms · 持续马蹄声双影）',
    goalShort: '达标线：20 秒内对齐 · 连续 16 拍内锁拍率 ≥ 85% · 反向误推 ≤ 1 次',
  },
  'DJ-2.4': {
    title: 'DJ-2.4 · 音量推子与 Crossfader 平滑交接',
    why: '现实 DJ 场景：两首歌对齐后，用 4–8 秒匀速「一边推起 B、一边拉下 A」（或慢推 Crossfader），让舞池音量全程稳住——绝不两轨满推炸红灯，也不突然断层。',
    goodLabel: '▶ 听正确示范（进一退一 · 响度平稳丝滑）',
    badLabel: '▶ 听常见错误（双轨爆响 + 突然硬切）',
    goalShort: '达标线：0 次削波 · 平滑响度波动 ≤ ±3 dB · A 拉至 ≤5% 且 B 推至 ≥85%',
  },
  'DJ-2.5': {
    title: 'DJ-2.5 · 第一次完整双曲混音（Level 2 大考）',
    why: '现实 DJ 场景：串起前 4 关的全部实战流程——先在备歌状态给 B 设好 Cue、耳调对速，再切入主输出踩 A 轨第 1 拍起播、锁拍 ≥16 拍并平滑交接！',
    goodLabel: '▶ 听正确示范（完整起播 + 锁拍 + 平滑过渡）',
    badLabel: '▶ 听常见错误（错拍进场 + 未对速撞车）',
    goalShort: '达标线：BPM差 ≤ 0.3 · 第 1 拍起播 ≤ ±40ms · 锁拍 ≥ 85% · 0 削波',
  },
};

function median(values: number[]): number {
  if (values.length === 0) return -18;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

/**
 * Smooths raw 46ms RMS frames into rolling 1.5s energy windows (linear power mean -> dB)
 * so normal kick-drum transient decay never triggers false ±3dB loudness violations.
 */
function computeSmoothedLoudnessStats(
  trace: Array<{ tSec: number; gainA: number; gainB: number; rmsDb: number }>
): { maxDevDb: number; hasSpike: boolean; hasDip: boolean } {
  const active = trace.filter((p) => p.rmsDb > -55);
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

function drawWaveformCanvas(
  canvas: HTMLCanvasElement | null,
  buckets: Float32Array,
  playRatio: number,
  cueRatio: number,
  accentColor: string,
  showCueMarker: boolean,
  beatRatio?: number | null
) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#0d1013';
  ctx.fillRect(0, 0, w, h);

  // Subtle center baseline so leading silence vs kick transient is visually unmistakable
  ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
  ctx.fillRect(0, h / 2, w, 1);

  const mid = h / 2;
  const barW = w / buckets.length;
  for (let i = 0; i < buckets.length; i++) {
    const x = i * barW;
    const raw = buckets[i];
    const amp = raw < 0.01 ? 1 : Math.max(2, raw * (h * 0.45));
    ctx.fillStyle = raw < 0.01 ? '#1e2630' : i / buckets.length <= playRatio ? accentColor : '#4b5a6c';
    ctx.fillRect(x, mid - amp, Math.max(1, barW - 0.3), amp * 2);
  }

  if (typeof beatRatio === 'number' && beatRatio >= 0 && beatRatio <= 1) {
    ctx.fillStyle = 'rgba(52, 199, 123, 0.92)';
    ctx.fillRect(beatRatio * w - 1, 0, 2, h);
  }

  if (showCueMarker) {
    ctx.fillStyle = '#e89b3c';
    ctx.fillRect(Math.max(0, Math.min(w - 2, cueRatio * w)), 0, 2, h);
  }

  ctx.fillStyle = '#f2efe9';
  ctx.fillRect(Math.max(0, Math.min(w - 2, playRatio * w)), 0, 2, h);
}

export function DualDeckTrainer({
  skillId,
  skillProfile,
  prereqSatisfied,
  calibration,
  bluetoothWarmupMode,
  isReviewMode = false,
  modalOpen = false,
  stopSignalRef,
  onRecordAttempt,
  onNavigateSkill,
}: DualDeckTrainerProps) {
  const [stage, setStage] = useState<'guided' | 'blind'>(isReviewMode ? 'blind' : 'guided');
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [snap, setSnap] = useState<DualDeckSnapshot | null>(null);
  const [outcome, setOutcome] = useState<EvaluationOutcome | null>(null);
  const [demoPlaying, setDemoPlaying] = useState<'good' | 'bad' | null>(null);

  // DJ-2.1 state
  const [cueLocked, setCueLocked] = useState(false);
  const [launchErrors, setLaunchErrors] = useState<number[]>([]);
  // DJ-2.2 state
  const [tempoRound, setTempoRound] = useState<0 | 1>(0);
  const [savedTempoRounds, setSavedTempoRounds] = useState<
    Array<{ targetBpm: number; achievedBpm: number; elapsedSec: number; signFlips: number }>
  >([]);
  // DJ-2.3 live locked beats counter
  const [lockedBeatsStreak, setLockedBeatsStreak] = useState(0);
  // DJ-2.5 2-stage workflow
  const [mixStage, setMixStage] = useState<'prep' | 'live'>('prep');
  const [statusTip, setStatusTip] = useState('先听上方「正确 vs 错误」3 秒示范，再点下方按钮加载双轨台！');

  const canvasARef = useRef<HTMLCanvasElement | null>(null);
  const canvasBRef = useRef<HTMLCanvasElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const rewindTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const sessionStartMsRef = useRef<number>(0);
  const activeTrackBRef = useRef<DualDeckTrackId>('deck-pulse-126');
  const launchCooldownRef = useRef(false);
  const draggingWaveBRef = useRef(false);
  const lastDragAuditionMsRef = useRef(0);
  const rawEventsRef = useRef<RawTelemetryEvent[]>([]);
  const tempoSignFlipsRef = useRef(0);
  const lastTempoDeltaSignRef = useRef(0);

  // DJ-2.3 / DJ-2.4 / DJ-2.5 telemetry buffers
  const phaseSamplesRef = useRef<Array<{ tSec: number; phaseErrorMs: number }>>([]);
  const wrongWayNudgesRef = useRef(0);
  const faderTraceRef = useRef<Array<{ tSec: number; gainA: number; gainB: number; rmsDb: number }>>([]);
  const lastGainStepRef = useRef<{ gainA: number; gainB: number }>({ gainA: 1, gainB: 0 });
  const maxSingleStepJumpRef = useRef(0);
  const launchErrorMsRef = useRef(0);
  const launchBarOffsetRef = useRef(0);
  const launchRecordedRef = useRef(false);
  const blendSamplesRef = useRef<Array<{ tSec: number; phaseErrorMs: number }>>([]);
  const lastTickTimeRef = useRef(0);

  const calibratedOffsetMs = calibration?.measuredOffsetMs ?? 0;
  const countedForMastery =
    Boolean(calibration?.isTimingQualified) && !bluetoothWarmupMode && prereqSatisfied;
  const isBlind = stage === 'blind';
  const guide = SKILL_GUIDES[skillId];

  // Zoomed 0–2.0s transient view for DJ-2.1 (both L3 and L0!) and DJ-2.5 prep stage
  const useZoomedB = skillId === 'DJ-2.1' || (skillId === 'DJ-2.5' && mixStage === 'prep');

  const stopSession = useCallback(() => {
    loadSeqRef.current += 1; // invalidate any in-flight async loadDrill
    launchCooldownRef.current = false;
    draggingWaveBRef.current = false;
    setDemoPlaying(null);
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rewindTimerRef.current !== null) {
      window.clearTimeout(rewindTimerRef.current);
      rewindTimerRef.current = null;
    }
    dualDeckEngine.stopAll();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (stopSignalRef) stopSignalRef.current = stopSession;
    return () => {
      mountedRef.current = false;
      if (stopSignalRef) stopSignalRef.current = null;
      stopSession();
    };
  }, [stopSession, stopSignalRef]);

  const startMeterLoop = useCallback(() => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      if (!mountedRef.current) return;
      const s = dualDeckEngine.getSnapshot();
      setSnap(s);

      if (useZoomedB) {
        drawWaveformCanvas(
          canvasBRef.current,
          s.B.transientZoom,
          Math.min(1, s.B.playheadSec / 2.0),
          Math.min(1, s.B.cuePointSec / 2.0),
          '#e89b3c',
          true,
          !isBlind ? Math.min(1, s.B.firstBeatOffsetSec / 2.0) : null
        );
      } else {
        drawWaveformCanvas(
          canvasBRef.current,
          s.B.waveformBuckets,
          s.B.playheadSec / s.B.logicalDurationSec,
          s.B.cuePointSec / s.B.logicalDurationSec,
          '#e89b3c',
          true,
          !isBlind ? s.B.firstBeatOffsetSec / s.B.logicalDurationSec : null
        );
      }
      drawWaveformCanvas(
        canvasARef.current,
        s.A.waveformBuckets,
        s.A.playheadSec / s.A.logicalDurationSec,
        s.A.cuePointSec / s.A.logicalDurationSec,
        '#34c77b',
        false,
        !isBlind ? s.A.firstBeatOffsetSec / s.A.logicalDurationSec : null
      );

      const nowSec = s.audioTime;
      if (nowSec - lastTickTimeRef.current >= 0.048) {
        lastTickTimeRef.current = nowSec;
        if (skillId === 'DJ-2.3' && s.A.isPlaying && s.B.isPlaying) {
          phaseSamplesRef.current.push({ tSec: nowSec, phaseErrorMs: s.phaseErrorMs });
          const tail = phaseSamplesRef.current.slice(-160);
          const lockedTail = tail.filter((p) => Math.abs(p.phaseErrorMs) <= 25).length;
          const approxBeats = Math.floor((lockedTail * 0.05 * s.A.bpmEffective) / 60);
          setLockedBeatsStreak(Math.min(16, approxBeats));
        }
        if (skillId === 'DJ-2.4' && (s.A.isPlaying || s.B.isPlaying)) {
          faderTraceRef.current.push({
            tSec: nowSec,
            gainA: s.effectiveGainA,
            gainB: s.effectiveGainB,
            rmsDb: s.rmsDb,
          });
        }
        if (skillId === 'DJ-2.5' && s.A.isPlaying && s.B.isPlaying && !s.prepAuditionB) {
          faderTraceRef.current.push({
            tSec: nowSec,
            gainA: s.effectiveGainA,
            gainB: s.effectiveGainB,
            rmsDb: s.rmsDb,
          });
          if (s.effectiveGainA >= 0.2 && s.effectiveGainB >= 0.2) {
            blendSamplesRef.current.push({ tSec: nowSec, phaseErrorMs: s.phaseErrorMs });
          }
        }
      }
    }, 25);
  }, [isBlind, skillId, useZoomedB]);

  const handleToggleDemo = async (variant: 'good' | 'bad') => {
    if (demoPlaying === variant) {
      dualDeckEngine.stopDemo();
      setDemoPlaying(null);
      return;
    }
    setDemoPlaying(variant);
    await dualDeckEngine.playDemoClip(skillId, variant, () => {
      if (mountedRef.current) setDemoPlaying(null);
    });
  };

  const loadDrill = async (targetStage: 'guided' | 'blind' = stage, roundIdx: 0 | 1 = 0, tipOverride?: string) => {
    stopSession();
    const mySeq = loadSeqRef.current;
    setLoading(true);
    setOutcome(null);
    dualDeckEngine.resetClipCounter();
    phaseSamplesRef.current = [];
    faderTraceRef.current = [];
    blendSamplesRef.current = [];
    rawEventsRef.current = [];
    wrongWayNudgesRef.current = 0;
    maxSingleStepJumpRef.current = 0;
    tempoSignFlipsRef.current = 0;
    lastTempoDeltaSignRef.current = 0;
    launchRecordedRef.current = false;
    launchErrorMsRef.current = 0;
    launchBarOffsetRef.current = 0;
    launchCooldownRef.current = false;
    setCueLocked(false);
    setLaunchErrors([]);
    setLockedBeatsStreak(0);
    setMixStage('prep');

    const pair = DECK_PAIRS[skillId][targetStage];
    const trackA = pair[0];
    const trackB = pair[1];
    activeTrackBRef.current = trackB;
    const useRandomTrim = skillId === 'DJ-2.1' || skillId === 'DJ-2.5';

    // Choose initial tempo offset squarely in ±3..6 BPM range while staying inside ±8% slider
    let initTempoB = 0;
    if (skillId === 'DJ-2.2') {
      if (targetStage === 'guided') {
        initTempoB = 2.4; // 129.0 vs 124.0 (+5.0 BPM)
      } else {
        initTempoB = roundIdx === 0 ? 1.0 : -6.6; // 137.4 vs 132 (+5.4) | 127.0 vs 132 (-5.0)
      }
    } else if (skillId === 'DJ-2.3') {
      initTempoB = targetStage === 'guided' ? 0.6 : 1.3;
    } else if (skillId === 'DJ-2.5') {
      initTempoB = targetStage === 'guided' ? -1.4 : -0.9;
    }

    const resA = await dualDeckEngine.loadDeck('A', trackA, {
      randomLeadingTrim: false,
      initialTempoPct: 0,
      startPlayheadSec: skillId === 'DJ-2.4' || skillId === 'DJ-2.3' ? 0.6 : 0.4,
    });
    if (!mountedRef.current || mySeq !== loadSeqRef.current) return;

    const resB = await dualDeckEngine.loadDeck('B', trackB, {
      randomLeadingTrim: useRandomTrim,
      initialTempoPct: initTempoB,
      startPlayheadSec: skillId === 'DJ-2.3' ? 0.72 : 0.0,
    });
    if (!mountedRef.current || mySeq !== loadSeqRef.current) return;

    // Align Deck A & B exactly on Bar-3 downbeat in DJ-2.4 so fader handoff starts clean
    if (skillId === 'DJ-2.4') {
      const barDurA = (4 * 60) / resA.bpm;
      const barDurB = (4 * 60) / resB.bpm;
      const neededPct = ((resA.bpm - resB.bpm) / resB.bpm) * 100;
      dualDeckEngine.setTempoPct('B', neededPct);
      dualDeckEngine.seekPausedPlayhead('A', resA.firstBeatOffsetSec + 2 * barDurA);
      dualDeckEngine.seekPausedPlayhead('B', resB.firstBeatOffsetSec + 2 * barDurB);
      dualDeckEngine.setChannelFader('A', 1.0);
      dualDeckEngine.setChannelFader('B', 0.0);
      dualDeckEngine.setCrossfader(0.0);
    } else if (skillId === 'DJ-2.1') {
      dualDeckEngine.setChannelFader('A', 0.85);
      dualDeckEngine.setChannelFader('B', 0.85);
      dualDeckEngine.setCrossfader(0.0);
    } else if (skillId === 'DJ-2.5') {
      dualDeckEngine.setChannelFader('A', 1.0);
      dualDeckEngine.setChannelFader('B', 0.0);
      dualDeckEngine.setCrossfader(0.0);
      dualDeckEngine.setPrepAuditionB(true);
    } else {
      dualDeckEngine.setChannelFader('A', 0.78);
      dualDeckEngine.setChannelFader('B', 0.78);
      dualDeckEngine.setCrossfader(0.0);
    }

    lastGainStepRef.current = {
      gainA: dualDeckEngine.getSnapshot().effectiveGainA,
      gainB: dualDeckEngine.getSnapshot().effectiveGainB,
    };

    sessionStartMsRef.current = Date.now();
    setLoading(false);
    setReady(true);
    setSnap(dualDeckEngine.getSnapshot());
    startMeterLoop();

    if (tipOverride) {
      setStatusTip(tipOverride);
    } else if (skillId === 'DJ-2.1') {
      setStatusTip('步骤 1：直接点击或拖动 B 轨放大波形（或拖动定位条），把白线停在首个底鼓波峰左边缘，再按「CUE」锁定！');
    } else if (skillId === 'DJ-2.2') {
      setStatusTip('步骤 1：点「同时播放 A & B」，再拖 B 轨 TEMPO 滑块（往左拉慢、往右拉快）把速度追齐 A 轨。');
    } else if (skillId === 'DJ-2.3') {
      setStatusTip('步骤 1：点「同时播放 A & B」，轻按 NUDGE - / + 把错拍推重合，稳住连续 16 拍后点提交！');
    } else if (skillId === 'DJ-2.4') {
      setStatusTip('步骤 1：点「同步启动 A & B」，用 4–8 秒匀速「推起 CH B、同时拉下 CH A」，保持不削波后提交。');
    } else {
      setStatusTip('① 备歌阶段（仅你听到 B）：先拖动 B 波形锁好 Cue 并调速度追齐 A，然后点「进入 Master Live」。');
    }
  };

  const commitAttempt = async (evalRes: EvaluationOutcome) => {
    setOutcome(evalRes);
    const s = dualDeckEngine.getSnapshot();
    const att: AttemptRecord = {
      attemptId: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      skillId,
      sessionContext: 'home_focused',
      countedForMastery,
      lessonStep: isReviewMode ? 'delayed_review' : isBlind ? 'transfer_test' : 'practice',
      scaffoldLevel: isBlind ? 'L0_blind' : 'L3_full',
      trackId: activeTrackBRef.current,
      isUnseenTrack: isBlind,
      trackBpm: Math.round(s.A.bpmEffective),
      calibrationId: calibration?.id ?? 'uncalibrated',
      startedAt: new Date(sessionStartMsRef.current).toISOString(),
      durationSec: Math.max(2, Math.round((Date.now() - sessionStartMsRef.current) / 1000)),
      rawEvents: [...rawEventsRef.current.slice(-120)],
      metrics: evalRes.metrics,
      passed: evalRes.passed,
      detectedErrorCodes: evalRes.detectedErrorCodes,
      recommendedCorrective: evalRes.feedback.correctiveAction?.targetSkillId,
    };
    await onRecordAttempt(att);
  };

  const handleScrubDeckB = (deltaSec: number) => {
    dualDeckEngine.scrubPausedPlayhead('B', deltaSec);
    setCueLocked(false);
    setSnap(dualDeckEngine.getSnapshot());
  };

  const handleSeekDeckB = (targetSec: number, audition = true) => {
    dualDeckEngine.seekAndAuditionPausedPlayhead('B', targetSec, audition);
    setCueLocked(false);
    setSnap(dualDeckEngine.getSnapshot());
  };

  const seekFromCanvasPointer = (e: React.PointerEvent<HTMLCanvasElement>, forceAudition: boolean) => {
    if (!useZoomedB || snap?.B.isPlaying) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const targetSec = Math.round(ratio * 2.0 * 1000) / 1000;
    const now = performance.now();
    const shouldAudition = forceAudition || now - lastDragAuditionMsRef.current >= 95;
    if (shouldAudition) lastDragAuditionMsRef.current = now;
    handleSeekDeckB(targetSec, shouldAudition);
  };

  const handleSetCueB = () => {
    const pos = dualDeckEngine.triggerCue('B');
    rawEventsRef.current.push({ tAudio: dualDeckEngine.getAudioTime(), type: 'cue', value: pos });
    setCueLocked(true);
    setSnap(dualDeckEngine.getSnapshot());
    if (skillId === 'DJ-2.1') {
      setStatusTip('Cue 已锁定！步骤 2：点「播放 Deck A」，听清 1-2-3-4 后在每小节「第 1 拍」按空格键发射 B 轨（连踩 5 次）。');
    } else {
      setStatusTip('B 轨 Cue 已锁定！接下来核对速度，准备好后进入 Master Live 实播。');
    }
  };

  const handlePlayBoth = () => {
    dualDeckEngine.stopDemo();
    setDemoPlaying(null);
    const s = dualDeckEngine.getSnapshot();
    if (s.A.isPlaying && s.B.isPlaying) {
      dualDeckEngine.pauseDeck('A');
      dualDeckEngine.pauseDeck('B');
    } else {
      if (!s.A.isPlaying) dualDeckEngine.playDeck('A');
      if (!s.B.isPlaying) dualDeckEngine.playDeck('B');
    }
    setSnap(dualDeckEngine.getSnapshot());
  };

  const handleLaunchPlayB = (eventTimeStamp?: number) => {
    dualDeckEngine.stopDemo();
    setDemoPlaying(null);
    const s = dualDeckEngine.getSnapshot();

    if (skillId === 'DJ-2.1') {
      if (!cueLocked) {
        setStatusTip('⚠ 还没锁 Cue！请先完成步骤 1：点/拖 B 轨波形把白线停在首个底鼓波峰左边缘，再点橙色「CUE」锁定！');
        return;
      }
      if (!s.A.isPlaying) {
        dualDeckEngine.playDeck('A');
        rawEventsRef.current.push({ tAudio: s.audioTime, type: 'play', meta: 'A' });
        setStatusTip('Deck A 已开始播放！跟稳节奏数 1-2-3-4，在每小节「第 1 拍」按空格键（或下方绿色大按钮）发射 B 轨！');
        return;
      }
    }

    // Align event DOM timestamp to output audio clock matching CalibrationPanel
    const tAudio = dualDeckEngine.eventTimeToAudioTime(eventTimeStamp);
    const rateA = 1 + s.A.tempoPct / 100;
    const playheadAAtEvent = s.A.playheadSec + (tAudio - s.audioTime) * rateA;

    if (skillId === 'DJ-2.1') {
      if (launchCooldownRef.current || s.B.isPlaying) return;
      const cuePos = s.B.cuePointSec;
      const beatDur = 60 / s.A.bpmEffective;
      const barDur = beatDur * 4;
      // Wrap strictly modulo 4 beats (1 BAR = DOWNBEAT Beat 1, NOT any beat 1/2/3/4!)
      const relBars = (playheadAAtEvent - s.A.firstBeatOffsetSec) / barDur;
      const norm = ((relBars % 1) + 1) % 1;
      const errFrac = norm > 0.5 ? norm - 1 : norm;
      const rawErrMs = Math.round(errFrac * barDur * 1000 * 10) / 10;

      dualDeckEngine.playDeck('B');
      rawEventsRef.current.push({ tAudio, type: 'play', value: rawErrMs, meta: 'B_launch' });
      const nextList = [...launchErrors, rawErrMs];
      setLaunchErrors(nextList);

      const calErr = Math.round((rawErrMs - calibratedOffsetMs) * 10) / 10;
      const hitTag = isBlind
        ? '已记录（盲测隐藏数值）'
        : Math.abs(calErr) <= 35
          ? `✓ 漂亮锁定 (${calErr > 0 ? '+' : ''}${calErr}ms)`
          : calErr < 0
            ? `偏早抢拍 (${calErr}ms)`
            : `偏晚落拍 (+${calErr}ms)`;

      if (nextList.length >= 5) {
        stopSession();
        const evalRes = evaluateCueAndLaunch({
          cuePointSec: cuePos,
          trueFirstBeatSec: s.B.firstBeatOffsetSec,
          launchAudioErrorsMs: nextList,
          calibratedOffsetMs,
          countedForMastery,
        });
        void commitAttempt(evalRes);
      } else {
        launchCooldownRef.current = true;
        setStatusTip(`第 ${nextList.length}/5 次起播：${hitTag} — 1 秒后自动弹回 Cue 准备下一次！`);
        if (rewindTimerRef.current !== null) window.clearTimeout(rewindTimerRef.current);
        rewindTimerRef.current = window.setTimeout(() => {
          launchCooldownRef.current = false;
          dualDeckEngine.pauseDeck('B');
          dualDeckEngine.seekPausedPlayhead('B', cuePos);
        }, 1000);
      }
      return;
    }

    if (skillId === 'DJ-2.5' && mixStage === 'prep' && !s.prepAuditionB) {
      dualDeckEngine.setPrepAuditionB(true);
    }

    if (skillId === 'DJ-2.5' && mixStage === 'live' && !s.B.isPlaying && !launchRecordedRef.current) {
      const beatDur = 60 / s.A.bpmEffective;
      const barDur = beatDur * 4;
      const barsSinceStart = (playheadAAtEvent - s.A.firstBeatOffsetSec) / barDur;
      const nearestBar = Math.round(barsSinceStart);
      const nearestDownbeatInBar = nearestBar * barDur;
      const actualRel = playheadAAtEvent - s.A.firstBeatOffsetSec;
      launchErrorMsRef.current = (actualRel - nearestDownbeatInBar) * 1000 - calibratedOffsetMs;
      const mod4 = ((nearestBar % 4) + 4) % 4;
      launchBarOffsetRef.current = mod4 === 0 ? 0 : Math.min(mod4, 4 - mod4);
      launchRecordedRef.current = true;
      setStatusTip('已踩下 B 轨起播！现在维持锁拍至少 16 拍并平滑完成 A → B 推子交接。');
    }

    if (s.B.isPlaying) {
      dualDeckEngine.pauseDeck('B');
    } else {
      dualDeckEngine.playDeck('B');
      rawEventsRef.current.push({ tAudio, type: 'play', meta: 'B' });
    }
  };

  const handleNudge = useCallback(
    (dir: -1 | 0 | 1) => {
      if (skillId !== 'DJ-2.3' && skillId !== 'DJ-2.5') return;
      if (dir !== 0) {
        const fresh = dualDeckEngine.getSnapshot();
        // Positive phaseErrorMs means B is already ahead/early -> pressing (+) is wrong direction!
        if ((fresh.phaseErrorMs > 15 && dir > 0) || (fresh.phaseErrorMs < -15 && dir < 0)) {
          wrongWayNudgesRef.current++;
        }
        rawEventsRef.current.push({ tAudio: fresh.audioTime, type: 'nudge', value: dir });
      }
      dualDeckEngine.setPitchBend('B', dir);
    },
    [skillId]
  );

  // Store latest handlers in refs so keyboard effect never thrashes listeners every 25ms
  const launchRef = useRef(handleLaunchPlayB);
  const nudgeRef = useRef(handleNudge);
  useEffect(() => {
    launchRef.current = handleLaunchPlayB;
    nudgeRef.current = handleNudge;
  });

  useEffect(() => {
    if (!ready || outcome || modalOpen) return;
    const onDown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        launchRef.current(e.timeStamp);
      } else if ((skillId === 'DJ-2.3' || skillId === 'DJ-2.5') && e.key === '[') {
        nudgeRef.current(-1);
      } else if ((skillId === 'DJ-2.3' || skillId === 'DJ-2.5') && e.key === ']') {
        nudgeRef.current(1);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if ((skillId === 'DJ-2.3' || skillId === 'DJ-2.5') && (e.key === '[' || e.key === ']')) {
        nudgeRef.current(0);
      }
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
    };
  }, [ready, outcome, modalOpen, skillId]);

  const handleTempoChange = (pct: number) => {
    const s = dualDeckEngine.getSnapshot();
    dualDeckEngine.setTempoPct('B', pct);
    rawEventsRef.current.push({ tAudio: s.audioTime, type: 'tempo', value: pct });
    const nextDelta = dualDeckEngine.getSnapshot().B.bpmEffective - s.A.bpmEffective;
    const sign = nextDelta > 0.05 ? 1 : nextDelta < -0.05 ? -1 : 0;
    if (sign !== 0 && lastTempoDeltaSignRef.current !== 0 && sign !== lastTempoDeltaSignRef.current) {
      tempoSignFlipsRef.current++;
    }
    if (sign !== 0) lastTempoDeltaSignRef.current = sign;
  };

  const trackGainStep = () => {
    const s = dualDeckEngine.getSnapshot();
    const dA = Math.abs(s.effectiveGainA - lastGainStepRef.current.gainA);
    const dB = Math.abs(s.effectiveGainB - lastGainStepRef.current.gainB);
    maxSingleStepJumpRef.current = Math.max(maxSingleStepJumpRef.current, dA, dB);
    lastGainStepRef.current = { gainA: s.effectiveGainA, gainB: s.effectiveGainB };
    rawEventsRef.current.push({ tAudio: s.audioTime, type: 'fader', value: s.effectiveGainB });
  };

  const handleSubmitSkill = () => {
    const s = dualDeckEngine.getSnapshot();
    if (skillId === 'DJ-2.2') {
      const elapsedSec = Math.round((Date.now() - sessionStartMsRef.current) / 1000);
      const roundData = {
        targetBpm: s.A.bpmEffective,
        achievedBpm: s.B.bpmEffective,
        elapsedSec,
        signFlips: tempoSignFlipsRef.current,
      };
      if (isBlind && tempoRound === 0) {
        setSavedTempoRounds([roundData]);
        setTempoRound(1);
        void loadDrill('blind', 1, '第 1 轮已记录！第 2 轮已切换为反方向初始速度（B 轨偏慢），继续纯耳对速。');
        return;
      }
      stopSession();
      const rounds = isBlind ? [...savedTempoRounds, roundData] : [roundData];
      const evalRes = evaluateTempoMatch({ rounds, blindMode: isBlind, countedForMastery });
      void commitAttempt(evalRes);
      return;
    }

    if (skillId === 'DJ-2.3') {
      stopSession();
      const evalRes = evaluateBeatmatching({
        phaseSamples: phaseSamplesRef.current,
        bpmA: s.A.bpmEffective,
        wrongWayNudgeCount: wrongWayNudgesRef.current,
        countedForMastery,
      });
      void commitAttempt(evalRes);
      return;
    }

    if (skillId === 'DJ-2.4' || skillId === 'DJ-2.5') {
      stopSession();
      const trace = faderTraceRef.current;
      const { maxDevDb, hasSpike, hasDip } = computeSmoothedLoudnessStats(trace);
      const activeBlend = trace.filter((p) => p.gainA > 0.08 && p.gainB > 0.08);
      const transDur =
        activeBlend.length >= 2 ? activeBlend[activeBlend.length - 1].tSec - activeBlend[0].tSec : 0;

      if (skillId === 'DJ-2.4') {
        const evalRes = evaluateFaderTransition({
          finalGainA: s.effectiveGainA,
          finalGainB: s.effectiveGainB,
          clipCount: s.clipCount,
          maxRmsDeviationDb: maxDevDb,
          transitionDurationSec: transDur,
          maxSingleStepJump: maxSingleStepJumpRef.current,
          hasEnergyDip: hasDip,
          hasCenterSpike: hasSpike,
          countedForMastery,
        });
        void commitAttempt(evalRes);
        return;
      }

      const bSamples = blendSamplesRef.current;
      const locked = bSamples.filter((p) => Math.abs(p.phaseErrorMs) <= 25).length;
      const lockRatio = bSamples.length > 0 ? locked / bSamples.length : 0;
      const blendBeats =
        bSamples.length >= 2
          ? ((bSamples[bSamples.length - 1].tSec - bSamples[0].tSec) * s.A.bpmEffective) / 60
          : 0;

      const evalRes = evaluateFirstFullMix({
        bpmDelta: Math.abs(s.B.bpmEffective - s.A.bpmEffective),
        phraseBarOffset: launchBarOffsetRef.current,
        calibratedLaunchErrorMs: launchErrorMsRef.current,
        phaseLockRatio: lockRatio,
        blendBeatsCount: blendBeats,
        clipCount: s.clipCount,
        maxRmsDeviationDb: maxDevDb,
        handoffComplete: s.effectiveGainA <= 0.05 && s.effectiveGainB >= 0.85,
        countedForMastery,
      });
      void commitAttempt(evalRes);
    }
  };

  const renderDeckTitle = (deck: DeckKey) => (deck === 'A' ? 'DECK A（正在播的参考曲）' : 'DECK B（待混入的新歌）');
  const peakPct = snap ? Math.max(0, Math.min(100, ((snap.peakDb + 36) / 36) * 100)) : 0;
  const hideTimingCues = isBlind && (skillId === 'DJ-2.1' || skillId === 'DJ-2.2' || skillId === 'DJ-2.5');

  // Live L3 Cue distance helper (hidden in L0 blind!)
  const livePlayheadDiffMs = snap
    ? Math.round((snap.B.playheadSec - snap.B.firstBeatOffsetSec) * 1000)
    : 0;
  const liveCueDiffMs = snap
    ? Math.round((snap.B.cuePointSec - snap.B.firstBeatOffsetSec) * 1000)
    : 0;
  const bpmDiff = snap ? Math.round((snap.B.bpmEffective - snap.A.bpmEffective) * 10) / 10 : 0;

  // Determine active step index for DJ-2.1 visual guide rail
  const dj21Step: 1 | 2 | 3 = !cueLocked ? 1 : !snap?.A.isPlaying ? 2 : 3;

  return (
    <section className="deck-panel">
      <div className="panel-header">
        <div>
          <h2>{guide.title}</h2>
          <p>{guide.goalShort}</p>
        </div>
        <div className="row-actions">
          <div className="segmented-switch">
            <button
              id="btn-l2-stage-guided"
              type="button"
              className={`segmented-btn ${stage === 'guided' ? 'active' : ''}`}
              onClick={() => {
                setStage('guided');
                setTempoRound(0);
                setSavedTempoRounds([]);
                void loadDrill('guided', 0);
              }}
            >
              L3 引导练习
            </button>
            <button
              id="btn-l2-stage-blind"
              type="button"
              className={`segmented-btn ${stage === 'blind' ? 'active' : ''}`}
              onClick={() => {
                setStage('blind');
                setTempoRound(0);
                setSavedTempoRounds([]);
                void loadDrill('blind', 0);
              }}
            >
              L0 陌生盲测考
            </button>
          </div>
          <span className={`status-tag ${skillProfile.status}`}>
            稳固度 {Math.min(skillProfile.stablePassCount ?? 0, 3)}/3
          </span>
        </div>
      </div>

      {/* 9-Step Pedagogy Card: 1-Sentence Purpose + Real-Audio Good vs Bad Demo */}
      <div className="stage-box" style={{ marginBottom: 14 }}>
        <div className="stage-label">本关在练什么 · 先用耳朵听懂「对 vs 错」</div>
        <p style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--ink-primary)' }}>{guide.why}</p>
        <div className="row-actions">
          <button
            id="btn-l2-demo-good"
            type="button"
            className={`btn ${demoPlaying === 'good' ? 'btn-amber-active' : 'btn-emerald'}`}
            onClick={() => void handleToggleDemo('good')}
          >
            {demoPlaying === 'good' ? '■ 停止正确示范' : guide.goodLabel}
          </button>
          <button
            id="btn-l2-demo-bad"
            type="button"
            className={`btn ${demoPlaying === 'bad' ? 'btn-amber-active' : 'btn-ghost'}`}
            onClick={() => void handleToggleDemo('bad')}
          >
            {demoPlaying === 'bad' ? '■ 停止错误示范' : guide.badLabel}
          </button>
        </div>
      </div>

      {!prereqSatisfied && (
        <div className="notice-strip amber" style={{ marginBottom: 12 }}>
          <span>前置技能尚未全部通关：当前可自由上手试玩双轨台，但本次成绩不计入正式能力档案。</span>
        </div>
      )}
      {bluetoothWarmupMode && (
        <div className="notice-strip amber" style={{ marginBottom: 12 }}>
          <span>当前处于蓝牙高延迟环境（C 档热身）：切回有线监听音箱并校准后可正式认证。</span>
        </div>
      )}

      {!ready ? (
        <div className="hardware-stage">
          <button
            id="btn-load-dual-deck"
            type="button"
            className="btn btn-primary"
            disabled={loading}
            onClick={() => void loadDrill(stage, 0)}
          >
            {loading ? '正在合成 40 小节高精度双轨音频…' : '▶ 加载双轨并启动 Tier 2 混音台'}
          </button>
          <small className="mono" style={{ color: 'var(--ink-muted)' }}>
            已刻意隐藏 Sync / EQ / Filter / FX · 100% 手动真实物理控制
          </small>
        </div>
      ) : (
        <div className="tier2-console">
          {/* Live Step-by-Step Interactive Guide Bar */}
          {skillId === 'DJ-2.1' && (
            <div className="l2-step-rail" role="status" aria-label="DJ-2.1 操作步骤">
              <div className={`l2-step-pill ${dj21Step === 1 ? 'active' : 'done'}`}>
                <span className="mono">①</span> 拖 B 轨波形对准首拍 → 点 CUE
              </div>
              <div className={`l2-step-pill ${dj21Step === 2 ? 'active' : dj21Step > 2 ? 'done' : ''}`}>
                <span className="mono">②</span> 播放 Deck A 听 1-2-3-4
              </div>
              <div className={`l2-step-pill ${dj21Step === 3 ? 'active' : ''}`}>
                <span className="mono">③</span> 每小节第 1 拍按空格发 B ({launchErrors.length}/5)
              </div>
            </div>
          )}

          {/* Dynamic Coach Tip Bar */}
          <div className="notice-strip" style={{ marginBottom: 2 }}>
            <span>{statusTip}</span>
          </div>

          <div className="deck-row">
            {(['A', 'B'] as const).map((deck) => {
              const ds = deck === 'A' ? snap?.A : snap?.B;
              const isDeckB = deck === 'B';
              const canScrubB = isDeckB && !ds?.isPlaying && useZoomedB;
              return (
                <div className="deck-card" key={deck}>
                  <div className="deck-card-head">
                    <span className="mono" style={{ color: deck === 'A' ? 'var(--emerald)' : 'var(--amber)', fontWeight: 700 }}>
                      {renderDeckTitle(deck)}
                    </span>
                    <span className="mono" style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                      {hideTimingCues
                        ? '盲测 · 数值已隐藏'
                        : ds
                          ? `Bar ${ds.barNumber}.${ds.beatInBar} · ${ds.bpmEffective.toFixed(1)} BPM`
                          : 'Bar 1.1'}
                    </span>
                  </div>

                  <canvas
                    ref={deck === 'A' ? canvasARef : canvasBRef}
                    width={420}
                    height={74}
                    className={`waveform-canvas ${canScrubB ? 'scrubbable' : ''}`}
                    title={canScrubB ? '直接点击或拖动波形，把白线移到首个底鼓波峰左边缘' : undefined}
                    onPointerDown={(e) => {
                      if (!canScrubB) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      draggingWaveBRef.current = true;
                      seekFromCanvasPointer(e, true);
                    }}
                    onPointerMove={(e) => {
                      if (!draggingWaveBRef.current || !canScrubB) return;
                      seekFromCanvasPointer(e, false);
                    }}
                    onPointerUp={(e) => {
                      if (!draggingWaveBRef.current) return;
                      draggingWaveBRef.current = false;
                      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                        e.currentTarget.releasePointerCapture(e.pointerId);
                      }
                      seekFromCanvasPointer(e, true);
                    }}
                  />

                  {/* Zoomed Waveform Legend & Position Scrub Slider for Deck B */}
                  {isDeckB && useZoomedB && (
                    <div className="scrub-helper-box">
                      <div className="wave-legend mono">
                        {!isBlind && (
                          <span>
                            <i className="dot-green" /> 绿线=第1拍底鼓起点
                          </span>
                        )}
                        <span>
                          <i className="dot-amber" /> 橙线=已锁Cue
                        </span>
                        <span>
                          <i className="dot-white" /> 白线=当前指针（点/拖波形）
                        </span>
                      </div>

                      {!ds?.isPlaying && (
                        <>
                          <label className="mono scrub-slider-row">
                            <span>指针 {(ds?.playheadSec ?? 0).toFixed(3)}s</span>
                            <input
                              id="slider-deckb-scrub"
                              type="range"
                              min={0}
                              max={1.8}
                              step={0.005}
                              value={Math.min(1.8, ds?.playheadSec ?? 0)}
                              onChange={(e) => handleSeekDeckB(Number(e.target.value), true)}
                            />
                          </label>

                          {!isBlind && (
                            <div
                              id="dj21-live-cue-readout"
                              className={`mono cue-live-badge ${
                                cueLocked
                                  ? Math.abs(liveCueDiffMs) <= 15
                                    ? 'ok'
                                    : 'warn'
                                  : Math.abs(livePlayheadDiffMs) <= 15
                                    ? 'ok'
                                    : 'warn'
                              }`}
                            >
                              {cueLocked ? (
                                Math.abs(liveCueDiffMs) <= 15 ? (
                                  `✓ Cue 已精准锁定（误差 ${liveCueDiffMs > 0 ? '+' : ''}${liveCueDiffMs}ms ≤ ±15ms）`
                                ) : (
                                  `⚠ 当前 Cue 误差 ${liveCueDiffMs > 0 ? '+' : ''}${liveCueDiffMs}ms（目标 ≤ ±15ms），微调后再点一次 CUE 更新！`
                                )
                              ) : Math.abs(livePlayheadDiffMs) <= 15 ? (
                                `✓ 白线已对准首个底鼓（${livePlayheadDiffMs > 0 ? '+' : ''}${livePlayheadDiffMs}ms）！现在点下方「CUE」锁定 →`
                              ) : livePlayheadDiffMs < 0 ? (
                                `白线还在静音区（早了 ${Math.abs(livePlayheadDiffMs)}ms），往右移到绿线/波峰起点`
                              ) : (
                                `白线偏晚过头了（+${livePlayheadDiffMs}ms），往左退回到绿线/波峰左边缘`
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  <div className="row-actions">
                    <button
                      id={isDeckB ? 'btn-deck-b-play' : 'btn-deck-a-play'}
                      type="button"
                      className={`btn ${
                        ds?.isPlaying
                          ? 'btn-emerald'
                          : !isDeckB && skillId === 'DJ-2.1' && dj21Step === 2
                            ? 'btn-primary'
                            : 'btn-primary'
                      }`}
                      onClick={() => {
                        if (isDeckB) handleLaunchPlayB();
                        else if (ds?.isPlaying) dualDeckEngine.pauseDeck('A');
                        else {
                          dualDeckEngine.stopDemo();
                          setDemoPlaying(null);
                          dualDeckEngine.playDeck('A');
                          if (skillId === 'DJ-2.1' && cueLocked) {
                            setStatusTip('Deck A 已开始播放！跟稳节奏数 1-2-3-4，在每小节「第 1 拍」按空格键发射 B 轨！');
                          }
                        }
                      }}
                    >
                      {ds?.isPlaying ? '❚❚ PAUSE' : '▶ PLAY'}
                    </button>

                    {isDeckB && (
                      <button
                        id="btn-deck-b-cue"
                        type="button"
                        className={`btn ${skillId === 'DJ-2.1' && dj21Step === 1 ? 'btn-primary' : ''}`}
                        onClick={handleSetCueB}
                      >
                        {cueLocked ? '✓ CUE 已锁' : 'CUE 锁定发令点'}
                      </button>
                    )}

                    {isDeckB && !ds?.isPlaying && useZoomedB && (
                      <>
                        <button
                          id="btn-scrub-m100"
                          type="button"
                          className="btn btn-ghost mono"
                          onClick={() => handleScrubDeckB(-0.1)}
                        >
                          -100ms
                        </button>
                        <button
                          id="btn-scrub-m10"
                          type="button"
                          className="btn btn-ghost mono"
                          onClick={() => handleScrubDeckB(-0.01)}
                        >
                          -10ms
                        </button>
                        <button
                          id="btn-scrub-p10"
                          type="button"
                          className="btn btn-ghost mono"
                          onClick={() => handleScrubDeckB(0.01)}
                        >
                          +10ms
                        </button>
                        <button
                          id="btn-scrub-p100"
                          type="button"
                          className="btn btn-ghost mono"
                          onClick={() => handleScrubDeckB(0.1)}
                        >
                          +100ms
                        </button>
                      </>
                    )}
                  </div>

                  {isDeckB && (skillId === 'DJ-2.2' || skillId === 'DJ-2.3' || skillId === 'DJ-2.5') && (
                    <div className="tempo-strip">
                      <label className="mono" style={{ fontSize: 11, color: 'var(--ink-secondary)' }}>
                        TEMPO {ds ? `${ds.tempoPct >= 0 ? '+' : ''}${ds.tempoPct.toFixed(1)}%` : '0.0%'}（← 往左变慢 · 往右变快 →）
                        <input
                          id="slider-deckb-tempo"
                          type="range"
                          min={-8}
                          max={8}
                          step={0.1}
                          value={ds?.tempoPct ?? 0}
                          onChange={(e) => handleTempoChange(Number(e.target.value))}
                        />
                      </label>
                      {(skillId === 'DJ-2.3' || skillId === 'DJ-2.5') && (
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-ghost mono"
                            onPointerDown={() => handleNudge(-1)}
                            onPointerUp={() => handleNudge(0)}
                            onPointerLeave={() => handleNudge(0)}
                          >
                            NUDGE - [ (减速等它)
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost mono"
                            onPointerDown={() => handleNudge(1)}
                            onPointerUp={() => handleNudge(0)}
                            onPointerLeave={() => handleNudge(0)}
                          >
                            NUDGE + ] (加速追上)
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* DJ-2.1 Tactile Launch Pad & Live Per-Launch Timing Badges */}
          {skillId === 'DJ-2.1' && (
            <div className="stage-box">
              <div className="row-actions" style={{ justifyContent: 'space-between' }}>
                {dj21Step === 2 ? (
                  <button
                    id="btn-dj21-start-a"
                    type="button"
                    className="btn btn-primary tap-grid-pad"
                    onClick={() => {
                      dualDeckEngine.stopDemo();
                      setDemoPlaying(null);
                      dualDeckEngine.playDeck('A');
                      rawEventsRef.current.push({ tAudio: dualDeckEngine.getAudioTime(), type: 'play', meta: 'A' });
                      setStatusTip('Deck A 已开始播放！跟稳节奏数 1-2-3-4，在每小节「第 1 拍」按空格键发射 B 轨！');
                    }}
                  >
                    ▶ 步骤 2：播放 Deck A 准备起跑
                  </button>
                ) : (
                  <button
                    id="btn-dj21-launch-pad"
                    type="button"
                    className={`btn tap-grid-pad ${dj21Step === 3 ? 'btn-emerald' : 'btn-ghost'}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleLaunchPlayB(e.timeStamp);
                    }}
                  >
                    {dj21Step === 3
                      ? `● 步骤 3：踩第 1 拍发射 B 轨（空格键 / 点此 · ${launchErrors.length}/5）`
                      : '先完成步骤 1 锁定 B 轨 Cue 后即可起跑'}
                  </button>
                )}

                <span className="mono" style={{ fontSize: 12, color: 'var(--amber)' }}>
                  进度：{launchErrors.length} / 5 {cueLocked ? '（Cue 已锁）' : '（未锁 Cue）'}
                </span>
              </div>

              {launchErrors.length > 0 && !isBlind && (
                <div className="row-actions" style={{ marginTop: 10 }}>
                  {launchErrors.map((rawErr, i) => {
                    const calErr = Math.round((rawErr - calibratedOffsetMs) * 10) / 10;
                    const ok = Math.abs(calErr) <= 35;
                    return (
                      <span
                        key={i}
                        className={`status-tag ${ok ? 'mastered' : 'corrective'}`}
                      >
                        #{i + 1} {ok ? '✓' : calErr < 0 ? '早' : '晚'} {calErr > 0 ? '+' : ''}
                        {calErr}ms
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* DJ-2.2 Live Guided Tempo Comparison Helper (strictly hidden in L0 blind!) */}
          {skillId === 'DJ-2.2' && snap && (
            <div className={`notice-strip ${!isBlind && Math.abs(bpmDiff) <= 0.1 ? 'emerald' : ''}`}>
              <span className="mono">
                {!isBlind ? (
                  <>
                    Deck A 目标 <strong>{snap.A.bpmEffective.toFixed(1)} BPM</strong> ｜ Deck B 当前{' '}
                    <strong>{snap.B.bpmEffective.toFixed(1)} BPM</strong> ｜{' '}
                    {Math.abs(bpmDiff) <= 0.1
                      ? '✓ 已对齐（≤ 0.1 BPM）！现在点下方「提交评分」'
                      : bpmDiff > 0
                        ? `B 轨偏快 +${bpmDiff.toFixed(1)} BPM → 往左拉慢 TEMPO`
                        : `B 轨偏慢 ${bpmDiff.toFixed(1)} BPM → 往右拉快 TEMPO`}
                  </>
                ) : (
                  'L0 盲测模式：BPM 已隐藏。先点「同时播放 A & B」，用“大胆推快/拉慢听马蹄声变紧还是变散 → 折半回调”的二分法纯耳调齐！'
                )}
              </span>
            </div>
          )}

          {/* DJ-2.3 / DJ-2.5 Live L3 Phase Meter & 16-Beat Lock Tracker */}
          {(skillId === 'DJ-2.3' || skillId === 'DJ-2.5') && !isBlind && snap && (
            <div className={`notice-strip ${Math.abs(snap.phaseErrorMs) <= 25 ? 'emerald' : ''}`}>
              <span className="mono">
                引导相位尺 (L3)：{snap.phaseErrorMs > 0 ? '+' : ''}
                {snap.phaseErrorMs} ms（
                {Math.abs(snap.phaseErrorMs) <= 25
                  ? '✓ 已锁拍！'
                  : snap.phaseErrorMs > 0
                    ? 'B 轨偏早 → 短按 NUDGE - ['
                    : 'B 轨偏晚 → 短按 NUDGE + ]'}
                ）{skillId === 'DJ-2.3' ? ` ｜ 累计锁拍进度：${lockedBeatsStreak}/16 拍` : ''}
              </span>
            </div>
          )}

          {(skillId === 'DJ-2.4' || skillId === 'DJ-2.5') && snap && (
            <div className="mixer-strip">
              <label className="mono fader-box">
                <span>CH A · {Math.round(snap.channelFaderA * 100)}%</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={snap.channelFaderA}
                  onChange={(e) => {
                    dualDeckEngine.setChannelFader('A', Number(e.target.value));
                    trackGainStep();
                  }}
                />
              </label>

              <label className="mono fader-box">
                <span>CROSSFADER · {snap.crossfader.toFixed(2)}</span>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={snap.crossfader}
                  onChange={(e) => {
                    dualDeckEngine.setCrossfader(Number(e.target.value));
                    trackGainStep();
                  }}
                />
              </label>

              <label className="mono fader-box">
                <span>CH B · {Math.round(snap.channelFaderB * 100)}%</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={snap.channelFaderB}
                  onChange={(e) => {
                    dualDeckEngine.setChannelFader('B', Number(e.target.value));
                    trackGainStep();
                  }}
                />
              </label>

              <div className="master-meter-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }} className="mono">
                  <span>MASTER {snap.peakDb.toFixed(1)} dBFS</span>
                  <span style={{ color: snap.clipCount > 0 ? 'var(--vermilion)' : 'var(--emerald)' }}>
                    {snap.isClippingNow ? 'CLIP!' : `削波 ${snap.clipCount}`}
                  </span>
                </div>
                <div className="meter-bar-track">
                  <div
                    className={`meter-bar-fill ${snap.peakDb >= -0.3 ? 'clip' : snap.peakDb >= -6 ? 'warn' : 'ok'}`}
                    style={{ width: `${peakPct}%` }}
                  />
                </div>
              </div>
            </div>
          )}

          <div className="row-actions">
            {(skillId === 'DJ-2.2' || skillId === 'DJ-2.3' || skillId === 'DJ-2.4') && (
              <button
                id="btn-play-both"
                type="button"
                className="btn btn-primary"
                onClick={handlePlayBoth}
              >
                {snap?.A.isPlaying && snap?.B.isPlaying
                  ? '❚❚ 暂停双轨'
                  : skillId === 'DJ-2.4'
                    ? '▶ 同步启动 A & B（已对齐第 3 小节）'
                    : '▶ 同时播放 A & B'}
              </button>
            )}

            {skillId === 'DJ-2.5' && mixStage === 'prep' && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  dualDeckEngine.pauseDeck('B');
                  dualDeckEngine.seekPausedPlayhead('B', dualDeckEngine.getSnapshot().B.cuePointSec);
                  dualDeckEngine.setPrepAuditionB(false);
                  dualDeckEngine.playDeck('A');
                  setMixStage('live');
                  setStatusTip('② Master Live：已切出备歌耳机！听 Deck A 每 4/8 小节第 1 拍起播 B 轨，叠加 ≥16 拍后推子交接到 B。');
                }}
              >
                完成备歌，进入 Master Live 实播混音 →
              </button>
            )}

            {skillId !== 'DJ-2.1' && (
              <button id="btn-l2-submit" type="button" className="btn btn-emerald" onClick={handleSubmitSkill}>
                {skillId === 'DJ-2.2' && isBlind && tempoRound === 0
                  ? '锁定第 1 轮，进入反方向第 2 轮 →'
                  : '停止并提交本次客观评分'}
              </button>
            )}

            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setTempoRound(0);
                setSavedTempoRounds([]);
                void loadDrill(stage, 0);
              }}
            >
              重置音轨
            </button>
          </div>
        </div>
      )}

      {outcome && (
        <div className="result-card" style={{ marginTop: 18 }}>
          <div className="metrics-grid">
            {outcome.metrics.cuePointErrorMs !== undefined && (
              <div className="metric-box">
                <div className="metric-label">Cue 误差 (目标 ≤±15ms)</div>
                <div className={`metric-value ${Math.abs(outcome.metrics.cuePointErrorMs) <= 15 ? 'ok' : 'bad'}`}>
                  {outcome.metrics.cuePointErrorMs > 0 ? '+' : ''}
                  {outcome.metrics.cuePointErrorMs} ms
                </div>
              </div>
            )}
            {outcome.metrics.hitRate !== undefined && (
              <div className="metric-box">
                <div className="metric-label">第 1 拍起播命中 (目标 ≥80%)</div>
                <div className={`metric-value ${outcome.metrics.hitRate >= 0.8 ? 'ok' : 'bad'}`}>
                  {Math.round(outcome.metrics.hitRate * 100)}%
                </div>
              </div>
            )}
            {outcome.metrics.bpmDelta !== undefined && (
              <div className="metric-box">
                <div className="metric-label">BPM 误差 (目标 ≤{isBlind ? '0.3' : '0.1'})</div>
                <div className={`metric-value ${outcome.metrics.bpmDelta <= (isBlind ? 0.3 : 0.1) ? 'ok' : 'bad'}`}>
                  {outcome.metrics.bpmDelta}
                </div>
              </div>
            )}
            {outcome.metrics.phaseLockRatio !== undefined && (
              <div className="metric-box">
                <div className="metric-label">16拍锁拍率 (目标 ≥85%)</div>
                <div className={`metric-value ${outcome.metrics.phaseLockRatio >= 0.85 ? 'ok' : 'bad'}`}>
                  {Math.round(outcome.metrics.phaseLockRatio * 100)}%
                </div>
              </div>
            )}
            {outcome.metrics.maxRmsDeviationDb !== undefined && (
              <div className="metric-box">
                <div className="metric-label">平滑响度波动 (目标 ≤±3dB)</div>
                <div className={`metric-value ${outcome.metrics.maxRmsDeviationDb <= 3 ? 'ok' : 'bad'}`}>
                  ±{outcome.metrics.maxRmsDeviationDb} dB
                </div>
              </div>
            )}
            {outcome.metrics.clipCount !== undefined && (
              <div className="metric-box">
                <div className="metric-label">削波次数 (须为 0)</div>
                <div className={`metric-value ${outcome.metrics.clipCount === 0 ? 'ok' : 'bad'}`}>
                  {outcome.metrics.clipCount} 次
                </div>
              </div>
            )}
          </div>

          <div className={`coach-card ${outcome.passed ? 'pass' : 'fail'}`}>
            <div className="coach-row">
              <strong>核心诊断：</strong>
              <span>{outcome.feedback.feedBack}</span>
            </div>
            <div className="coach-row">
              <strong>怎么改：</strong>
              <span>{outcome.feedback.feedForward}</span>
            </div>
            <div className="row-actions">
              {outcome.feedback.correctiveAction?.targetSkillId && onNavigateSkill && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onNavigateSkill(outcome.feedback.correctiveAction!.targetSkillId!)}
                >
                  {outcome.feedback.correctiveAction.label}
                </button>
              )}
              {outcome.passed && !isBlind && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setStage('blind');
                    setTempoRound(0);
                    setSavedTempoRounds([]);
                    void loadDrill('blind', 0);
                  }}
                >
                  引导已达标！直接冲 L0 陌生盲测认证 →
                </button>
              )}
              {outcome.passed && skillId !== 'DJ-2.5' && onNavigateSkill && (
                <button
                  type="button"
                  className="btn btn-emerald"
                  onClick={() => {
                    const nextMap: Record<string, SkillId> = {
                      'DJ-2.1': 'DJ-2.2',
                      'DJ-2.2': 'DJ-2.3',
                      'DJ-2.3': 'DJ-2.4',
                      'DJ-2.4': 'DJ-2.5',
                    };
                    onNavigateSkill(nextMap[skillId]);
                  }}
                >
                  进入下一关 →
                </button>
              )}
              {outcome.passed && skillId === 'DJ-2.5' && onNavigateSkill && (
                <button type="button" className="btn btn-emerald" onClick={() => onNavigateSkill('MP-1.1')}>
                  去体验基础鼓机彩蛋 (MP-1.1a) →
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
