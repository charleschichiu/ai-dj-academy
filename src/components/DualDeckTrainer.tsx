import { useCallback, useEffect, useRef, useState } from 'react';
import { dualDeckEngine, type DeckKey, type DualDeckSnapshot } from '../audio/dualDeckEngine';
import {
  computeSmoothedLoudnessStats,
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
    why: '现实 DJ 场景：新歌开头常有一段空白静音。放歌前要先用波形/滑轨把 B 轨停在「第一个底鼓起点」并按 CUE 锁住，再听 A 轨数 1-2-3-4，在下一小节「第 1 拍」准时按下播放起跑！',
    goodLabel: '▶ 听正确示范（Cue 踩准底鼓 · 第 1 拍齐发）',
    badLabel: '▶ 听常见错误（Cue 留在静音区 -500ms 撞车）',
    goalShort: '达标线：Cue 误差 ≤ ±15ms · 连续 5 次第 1 拍起播至少 4 次 ≤ ±35ms',
  },
  'DJ-2.2': {
    title: 'DJ-2.2 · 双轨 Tempo 速度匹配（Period Correction）',
    why: '核心规律：① 速度一致（BPM 相同）≠ 拍头重合！拖完 TEMPO 滑块松手后会自动齐头重跑（也可按空格键手动齐头），若 4 小节依然咬成一锤不散即调齐；② 听不出谁快谁慢时，打开下方「🎧 左耳 A / 右耳 B 分耳监听」，先故意把 B 推到明显太快（听出“右先左后”），再只往左一点点拉慢夹逼！',
    goodLabel: '▶ ① 同速稳咬（124 vs 124）',
    badLabel: '▶ ② B 偏快抢跑（129 vs 124）',
    goalShort: '达标线：引导 ≤ 0.1 BPM · 盲测纯耳 ≤ 0.5 BPM 且首次播放后 ≤ 90 秒（ADR-013）',
  },
  'DJ-2.3': {
    title: 'DJ-2.3 · 手动相位微调与持续锁拍（Beatmatching）',
    why: '现实 DJ 场景：演出中不能随便停下重播。如果两轨底鼓错开出现“哒哒”双影，先短按 NUDGE -（减速等它）或 NUDGE +（加速追上）把拍子推重合；如果对齐后 2 秒又慢慢飘走，微调 TEMPO 滑块根治漂移并稳住连续 16 拍！',
    goodLabel: '▶ 听正确示范（相位重合 · 单底鼓有力）',
    badLabel: '▶ 听常见错误（错位 85ms · 持续马蹄声双影）',
    goalShort: '达标线：20 秒内对齐 · 连续 16 拍锁拍率 ≥ 85%（±25ms）· 反向误推 ≤ 1 次',
  },
  'DJ-2.4': {
    title: 'DJ-2.4 · 音量推子与 Crossfader 平滑交接',
    why: '现实 DJ 场景：两首歌对齐后，可选「通道推子（进一退一：推 B 同时拉 A）」或「Crossfader 交叉推子（从 -1 匀速滑到 +1）」在 4–8 秒内完成交接——全程不炸红灯削波、也不突然塌陷。',
    goodLabel: '▶ 听正确示范（进一退一 · 响度平稳丝滑）',
    badLabel: '▶ 听常见错误（双轨爆响 + 突然硬切）',
    goalShort: '达标线：0 次削波 · 平滑响度波动 ≤ ±3 dB · A 拉至 ≤5% 且 B 推至 ≥85%',
  },
  'DJ-2.5': {
    title: 'DJ-2.5 · 第一次完整双曲混音（Level 2 大考）',
    why: '现实 DJ 场景：串起前 4 关的全部实战流程——① 备歌阶段锁好 B 轨 Cue 并对速；② 进入实播，踩 A 轨第 1 拍发射 B 轨、推起 CH B 维持锁拍 ≥ 16 拍，再平稳拉空 CH A！',
    goodLabel: '▶ 听正确示范（完整起播 + 锁拍 + 平滑过渡）',
    badLabel: '▶ 听常见错误（错拍进场 + 未对速撞车）',
    goalShort: '达标线：Cue≤±25ms · BPM差 ≤ 0.3 · 第 1 拍起播 ≤ ±40ms · 锁拍 ≥ 85% · 0 削波',
  },
};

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
  const [demoPlaying, setDemoPlaying] = useState<'good' | 'bad' | 'bad_fast' | 'bad_slow' | null>(null);

  // DJ-2.1 state
  const [cueLocked, setCueLocked] = useState(false);
  const [launchErrors, setLaunchErrors] = useState<number[]>([]);
  // DJ-2.2 state
  const [tempoRound, setTempoRound] = useState<0 | 1>(0);
  const [savedTempoRounds, setSavedTempoRounds] = useState<
    Array<{ targetBpm: number; achievedBpm: number; elapsedSec: number; signFlips: number }>
  >([]);
  const [listenMode, setListenMode] = useState<'both' | 'A' | 'B'>('both');
  const [splitCue, setSplitCue] = useState(false);
  const [autoResyncOnRelease, setAutoResyncOnRelease] = useState(true);
  // DJ-2.3 live contiguous locked beats counter
  const [lockedBeatsStreak, setLockedBeatsStreak] = useState(0);
  // DJ-2.4 fader method toggle (Channel Fader vs Equal-Power Crossfader)
  const [faderMode, setFaderMode] = useState<'channel' | 'crossfader'>('channel');
  // DJ-2.5 2-stage workflow + live blend beats progress
  const [mixStage, setMixStage] = useState<'prep' | 'live'>('prep');
  const [blendBeatsProgress, setBlendBeatsProgress] = useState(0);
  const [statusTip, setStatusTip] = useState('先听上方示范对比，再点下方按钮加载双轨台！');

  const canvasARef = useRef<HTMLCanvasElement | null>(null);
  const canvasBRef = useRef<HTMLCanvasElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const rewindTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const sessionStartMsRef = useRef<number>(0);
  const timerStartedRef = useRef(false);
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
  const cueErrMsRef = useRef(0);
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

  const markPlayTimerStarted = () => {
    if (!timerStartedRef.current) {
      timerStartedRef.current = true;
      sessionStartMsRef.current = Date.now();
    }
  };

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
      dualDeckEngine.setSplitCue(false);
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
          // True contiguous trailing streak within ±25ms (matches scoring.ts!)
          const buf = phaseSamplesRef.current;
          let contiguousSec = 0;
          if (buf.length > 0 && Math.abs(buf[buf.length - 1].phaseErrorMs) <= 25) {
            let k = buf.length - 1;
            while (k > 0 && Math.abs(buf[k - 1].phaseErrorMs) <= 25) k--;
            contiguousSec = Math.max(0, buf[buf.length - 1].tSec - buf[k].tSec);
          }
          const approxBeats = Math.floor((contiguousSec * s.A.bpmEffective) / 60);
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
            const bs = blendSamplesRef.current;
            if (bs.length >= 2) {
              const beats = Math.floor(((bs[bs.length - 1].tSec - bs[0].tSec) * s.A.bpmEffective) / 60);
              setBlendBeatsProgress(Math.min(16, beats));
            }
          }
        }
      }
    }, 25);
  }, [isBlind, skillId, useZoomedB]);

  const handleToggleDemo = async (variant: 'good' | 'bad' | 'bad_fast' | 'bad_slow') => {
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

  const applyDj24FaderMode = (nextMode: 'channel' | 'crossfader') => {
    setFaderMode(nextMode);
    if (nextMode === 'channel') {
      dualDeckEngine.setCrossfaderCurve('thru');
      dualDeckEngine.setCrossfader(0.0);
      dualDeckEngine.setChannelFader('A', 1.0);
      dualDeckEngine.setChannelFader('B', 0.0);
      setStatusTip('通道推子模式：播放后在 4–8 秒内匀速「推起 CH B、同步拉下 CH A」（切勿两根同时推满 100%）。');
    } else {
      dualDeckEngine.setCrossfaderCurve('equal_power');
      dualDeckEngine.setChannelFader('A', 1.0);
      dualDeckEngine.setChannelFader('B', 1.0);
      dualDeckEngine.setCrossfader(-1.0);
      setStatusTip('Crossfader 交叉推子模式（等功率防削波）：播放后把 CROSSFADER 从 -1.00 匀速滑到 +1.00！');
    }
    const fresh = dualDeckEngine.getSnapshot();
    lastGainStepRef.current = { gainA: fresh.effectiveGainA, gainB: fresh.effectiveGainB };
    setSnap(fresh);
  };

  const loadDrill = async (targetStage: 'guided' | 'blind' = stage, roundIdx: 0 | 1 = 0, tipOverride?: string) => {
    stopSession();
    const mySeq = loadSeqRef.current;
    setLoading(true);
    setOutcome(null);
    dualDeckEngine.resetClipCounter();
    dualDeckEngine.setListenRouting('both');
    dualDeckEngine.setCrossfaderCurve('thru');
    if (skillId === 'DJ-2.2') {
      dualDeckEngine.setSplitCue(splitCue);
    } else {
      dualDeckEngine.setSplitCue(false);
      setSplitCue(false);
    }
    setListenMode('both');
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
    cueErrMsRef.current = 0;
    launchBarOffsetRef.current = 0;
    launchCooldownRef.current = false;
    timerStartedRef.current = false;
    setCueLocked(false);
    setLaunchErrors([]);
    setLockedBeatsStreak(0);
    setBlendBeatsProgress(0);
    setMixStage('prep');

    const pair = DECK_PAIRS[skillId][targetStage];
    const trackA = pair[0];
    const trackB = pair[1];
    activeTrackBRef.current = trackB;
    const useRandomTrim = skillId === 'DJ-2.1' || skillId === 'DJ-2.5';

    // Choose physically reachable initial tempo offsets per skill (FB-012)
    let initTempoB = 0;
    if (skillId === 'DJ-2.2') {
      if (targetStage === 'guided') {
        initTempoB = 2.4; // 129.0 vs 124.0 (+5.0 BPM)
      } else {
        initTempoB = roundIdx === 0 ? 1.0 : -6.6; // 137.4 vs 132 (+5.4) | 127.0 vs 132 (-5.0)
      }
    } else if (skillId === 'DJ-2.3') {
      // Gently drifting inside ±3.5% Pitch Bend reach: guided +0.5 BPM, blind +1.2 BPM
      initTempoB = targetStage === 'guided' ? -1.2 : -2.05;
    } else if (skillId === 'DJ-2.5') {
      // Guided genuinely requires tempo matching (+2.6 BPM); blind +2.8 BPM
      initTempoB = targetStage === 'guided' ? 0.5 : -0.9;
    }

    const resA = await dualDeckEngine.loadDeck('A', trackA, {
      randomLeadingTrim: false,
      initialTempoPct: 0,
      startPlayheadSec: skillId === 'DJ-2.2' || skillId === 'DJ-2.3' || skillId === 'DJ-2.4' ? 0.6 : 0.4,
    });
    if (!mountedRef.current || mySeq !== loadSeqRef.current) return;

    const resB = await dualDeckEngine.loadDeck('B', trackB, {
      randomLeadingTrim: useRandomTrim,
      initialTempoPct: initTempoB,
      startPlayheadSec: skillId === 'DJ-2.2' ? 0.6 : skillId === 'DJ-2.3' ? 0.72 : 0.0,
    });
    if (!mountedRef.current || mySeq !== loadSeqRef.current) return;

    // Pre-match Deck B's tempo to Deck A in DJ-2.1 (not testing tempo!) so Beat-1 launch locks with 0ms drift!
    if (skillId === 'DJ-2.1') {
      const neededPct = ((resA.bpm - resB.bpm) / resB.bpm) * 100;
      dualDeckEngine.setTempoPct('B', neededPct);
      dualDeckEngine.setChannelFader('A', 0.85);
      dualDeckEngine.setChannelFader('B', 0.85);
      dualDeckEngine.setCrossfader(0.0);
    } else if (skillId === 'DJ-2.2') {
      // Align BOTH decks to Bar 3 Beat 1 (exact 0.0ms initial phase!) so speed drift is crystal clear!
      const barDurA = (4 * 60) / resA.bpm;
      const barDurB = (4 * 60) / resB.bpm;
      dualDeckEngine.seekPausedPlayhead('A', resA.firstBeatOffsetSec + 2 * barDurA);
      dualDeckEngine.seekPausedPlayhead('B', resB.firstBeatOffsetSec + 2 * barDurB);
      dualDeckEngine.setChannelFader('A', 0.78);
      dualDeckEngine.setChannelFader('B', 0.78);
      dualDeckEngine.setCrossfader(0.0);
    } else if (skillId === 'DJ-2.4') {
      const barDurA = (4 * 60) / resA.bpm;
      const barDurB = (4 * 60) / resB.bpm;
      const neededPct = ((resA.bpm - resB.bpm) / resB.bpm) * 100;
      dualDeckEngine.setTempoPct('B', neededPct);
      dualDeckEngine.seekPausedPlayhead('A', resA.firstBeatOffsetSec + 2 * barDurA);
      dualDeckEngine.seekPausedPlayhead('B', resB.firstBeatOffsetSec + 2 * barDurB);
      if (faderMode === 'crossfader') {
        dualDeckEngine.setCrossfaderCurve('equal_power');
        dualDeckEngine.setChannelFader('A', 1.0);
        dualDeckEngine.setChannelFader('B', 1.0);
        dualDeckEngine.setCrossfader(-1.0);
      } else {
        dualDeckEngine.setCrossfaderCurve('thru');
        dualDeckEngine.setChannelFader('A', 1.0);
        dualDeckEngine.setChannelFader('B', 0.0);
        dualDeckEngine.setCrossfader(0.0);
      }
    } else if (skillId === 'DJ-2.5') {
      dualDeckEngine.setCrossfaderCurve('thru');
      dualDeckEngine.setChannelFader('A', 1.0);
      dualDeckEngine.setChannelFader('B', 0.0);
      dualDeckEngine.setCrossfader(0.0);
      dualDeckEngine.setPrepAuditionB(true);
    } else {
      // DJ-2.3: both start at Bar 3 (A at exact Beat 1, B +110ms ahead) so Nudge - immediately tightens it!
      const barDurA = (4 * 60) / resA.bpm;
      const barDurB = (4 * 60) / resB.bpm;
      dualDeckEngine.seekPausedPlayhead('A', resA.firstBeatOffsetSec + 2 * barDurA);
      dualDeckEngine.seekPausedPlayhead('B', resB.firstBeatOffsetSec + 2 * barDurB + 0.11);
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
      setStatusTip('步骤 1：点「同时播放 A & B」（或按空格），建议开启「🎧 左耳 A / 右耳 B 分耳监听」；拖完 TEMPO 松手会自动齐头重听！');
    } else if (skillId === 'DJ-2.3') {
      setStatusTip('步骤 1：点「同时播放 A & B」，先短按 NUDGE - / + 把双影推重合，若 2 秒后又飘走就微调 TEMPO，稳住 16 拍提交！');
    } else if (skillId === 'DJ-2.4') {
      setStatusTip(
        faderMode === 'crossfader'
          ? 'Crossfader 模式（等功率）：点「同步启动 A & B」后，用 4–8 秒把 CROSSFADER 从 -1.00 匀速滑到 +1.00！'
          : '通道推子模式：点「同步启动 A & B」后，用 4–8 秒匀速「推起 CH B、同时拉下 CH A」（防削波、防塌陷）。'
      );
    } else {
      setStatusTip('① 备歌阶段（仅你听到 B）：先拖 B 波形锁定 Cue 并调 TEMPO 追齐 A，然后点「进入 Master Live」。');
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
      markPlayTimerStarted();
      if (!s.A.isPlaying) dualDeckEngine.playDeck('A');
      if (!s.B.isPlaying) dualDeckEngine.playDeck('B');
    }
    setSnap(dualDeckEngine.getSnapshot());
  };

  const handleResyncPhase = (autoTriggered = false) => {
    dualDeckEngine.stopDemo();
    setDemoPlaying(null);
    dualDeckEngine.alignPhaseToA();
    setSnap(dualDeckEngine.getSnapshot());
    setStatusTip(
      autoTriggered
        ? '✓ 松手已自动对齐拍头（BPM 不变）！听接下来 4 拍：如果稳咬成一锤不散就是调齐了；如果又散开继续微调！'
        : '✓ 已把 B 轨拍头重新对齐 A 轨（BPM 保持不变）！听 4 拍：若右耳抢先=B太快（往左拉慢），若左耳先响=B太慢（往右拉快）！'
    );
  };

  const handleListenMode = (mode: 'both' | 'A' | 'B') => {
    setListenMode(mode);
    dualDeckEngine.setListenRouting(mode);
  };

  const handleToggleSplitCue = () => {
    const next = !splitCue;
    setSplitCue(next);
    dualDeckEngine.setSplitCue(next);
    if (next && listenMode !== 'both') {
      setListenMode('both');
      dualDeckEngine.setListenRouting('both');
    }
    setStatusTip(
      next
        ? '🎧 左右分耳监听已开启（左耳 A · 右耳 B）：现在点击上方「② B 偏快 / ③ B 偏慢」示范或直接播放，立刻听清哪边先响！'
        : '已切回中央合听（A+B 混在中间）。听不出谁快谁慢时可随时重新开启左右分耳。'
    );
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
        markPlayTimerStarted();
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
      const buttonErrMs = (actualRel - nearestDownbeatInBar) * 1000 - calibratedOffsetMs;
      const cueErrMs = (s.B.cuePointSec - s.B.firstBeatOffsetSec) * 1000;
      // Track button timing and Cue accuracy separately so equal-sign errors can never cancel (Audit #010)
      launchErrorMsRef.current = buttonErrMs;
      cueErrMsRef.current = cueErrMs;
      const mod4 = ((nearestBar % 4) + 4) % 4;
      launchBarOffsetRef.current = mod4 === 0 ? 0 : Math.min(mod4, 4 - mod4);
      launchRecordedRef.current = true;
      setStatusTip('已踩下 B 轨起播！立刻把 CH B 慢慢推起至可听（当前默认为 0%），双轨稳锁叠加 ≥16 拍后再拉空 CH A！');
    }

    if (s.B.isPlaying) {
      dualDeckEngine.pauseDeck('B');
    } else {
      markPlayTimerStarted();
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
  const resyncRef = useRef(handleResyncPhase);
  const playBothRef = useRef(handlePlayBoth);
  useEffect(() => {
    launchRef.current = handleLaunchPlayB;
    nudgeRef.current = handleNudge;
    resyncRef.current = handleResyncPhase;
    playBothRef.current = handlePlayBoth;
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
        if (skillId === 'DJ-2.2') {
          const cur = dualDeckEngine.getSnapshot();
          if (cur.A.isPlaying && cur.B.isPlaying) {
            resyncRef.current(false);
          } else {
            playBothRef.current();
          }
        } else {
          launchRef.current(e.timeStamp);
        }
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

  const handleTempoRelease = () => {
    if (skillId !== 'DJ-2.2' || !autoResyncOnRelease) return;
    const s = dualDeckEngine.getSnapshot();
    if (s.A.isPlaying && s.B.isPlaying) {
      handleResyncPhase(true);
    }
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
      const elapsedSec = timerStartedRef.current
        ? Math.round((Date.now() - sessionStartMsRef.current) / 1000)
        : 1;
      const roundData = {
        targetBpm: s.A.bpmEffective,
        achievedBpm: s.B.bpmEffective,
        elapsedSec,
        signFlips: tempoSignFlipsRef.current,
      };
      if (isBlind && tempoRound === 0) {
        setSavedTempoRounds([roundData]);
        setTempoRound(1);
        void loadDrill('blind', 1, '第 1 轮已记录！第 2 轮已切换为反方向初始速度（B 轨偏慢），点「同时播放 A & B」继续纯耳对速。');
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
        cuePointErrorMs: cueErrMsRef.current,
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
  // Strictly hide BPM & Bar readouts across ALL Level 2 skills in L0 blind exam (FB-012)
  const hideTimingCues = isBlind;

  // Live L3 Cue distance helper (hidden in L0 blind!)
  const livePlayheadDiffMs = snap
    ? Math.round((snap.B.playheadSec - snap.B.firstBeatOffsetSec) * 1000)
    : 0;
  const liveCueDiffMs = snap
    ? Math.round((snap.B.cuePointSec - snap.B.firstBeatOffsetSec) * 1000)
    : 0;
  const bpmDiff = snap ? Math.round((snap.B.bpmEffective - snap.A.bpmEffective) * 100) / 100 : 0;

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
            {demoPlaying === 'good' ? '■ 停止示范' : guide.goodLabel}
          </button>
          {skillId === 'DJ-2.2' ? (
            <>
              <button
                id="btn-l2-demo-bad-fast"
                type="button"
                className={`btn ${demoPlaying === 'bad_fast' ? 'btn-amber-active' : 'btn-ghost'}`}
                onClick={() => void handleToggleDemo('bad_fast')}
              >
                {demoPlaying === 'bad_fast' ? '■ 停止示范' : '▶ ② B 偏快抢跑（129 vs 124）'}
              </button>
              <button
                id="btn-l2-demo-bad-slow"
                type="button"
                className={`btn ${demoPlaying === 'bad_slow' ? 'btn-amber-active' : 'btn-ghost'}`}
                onClick={() => void handleToggleDemo('bad_slow')}
              >
                {demoPlaying === 'bad_slow' ? '■ 停止示范' : '▶ ③ B 偏慢掉队（119 vs 124）'}
              </button>
              <button
                id="btn-dj22-demo-split"
                type="button"
                className={`btn ${splitCue ? 'btn-amber-active' : 'btn-ghost'}`}
                onClick={handleToggleSplitCue}
              >
                {splitCue ? '🎧 分耳已开（左 A / 右 B）' : '🎧 开启左 A / 右 B 分耳听示范'}
              </button>
            </>
          ) : (
            <button
              id="btn-l2-demo-bad"
              type="button"
              className={`btn ${demoPlaying === 'bad' ? 'btn-amber-active' : 'btn-ghost'}`}
              onClick={() => void handleToggleDemo('bad')}
            >
              {demoPlaying === 'bad' ? '■ 停止错误示范' : guide.badLabel}
            </button>
          )}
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
          {/* Live Step-by-Step Interactive Guide Bar for DJ-2.1 */}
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
                          ? `Bar ${ds.barNumber}.${ds.beatInBar} · ${ds.bpmEffective.toFixed(2)} BPM`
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
                      className={`btn ${ds?.isPlaying ? 'btn-emerald' : 'btn-primary'}`}
                      onClick={() => {
                        if (isDeckB) handleLaunchPlayB();
                        else if (ds?.isPlaying) dualDeckEngine.pauseDeck('A');
                        else {
                          dualDeckEngine.stopDemo();
                          setDemoPlaying(null);
                          markPlayTimerStarted();
                          dualDeckEngine.playDeck('A');
                          rawEventsRef.current.push({ tAudio: dualDeckEngine.getAudioTime(), type: 'play', meta: 'A' });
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
                        TEMPO {ds ? `${ds.tempoPct >= 0 ? '+' : ''}${ds.tempoPct.toFixed(2)}%` : '0.00%'}（← 往左变慢 · 往右变快 →）
                        <input
                          id="slider-deckb-tempo"
                          type="range"
                          min={-8}
                          max={8}
                          step={0.05}
                          value={ds?.tempoPct ?? 0}
                          onChange={(e) => handleTempoChange(Number(e.target.value))}
                          onPointerUp={handleTempoRelease}
                          onTouchEnd={handleTempoRelease}
                          onKeyUp={(e) => {
                            if (e.key.startsWith('Arrow')) handleTempoRelease();
                          }}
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
                      markPlayTimerStarted();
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

          {/* DJ-2.2 Decoupled Tempo Verification Controls: Split Cue + Auto-Resync + L3 Live Drift Gauge */}
          {skillId === 'DJ-2.2' && snap && (() => {
            const driftMsPerBeat = (60 / snap.A.bpmEffective - 60 / snap.B.bpmEffective) * 1000;
            const clampedPhase = Math.max(-120, Math.min(120, snap.phaseErrorMs));
            const needleLeftPct = 50 + (clampedPhase / 120) * 46;
            const driftStatus =
              Math.abs(bpmDiff) <= 0.1 ? 'locked' : bpmDiff > 0 ? 'fast' : 'slow';

            return (
              <div className="stage-box" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="row-actions" style={{ justifyContent: 'space-between' }}>
                  <div className="row-actions">
                    <button
                      id="btn-dj22-resync-phase"
                      type="button"
                      className="btn btn-primary"
                      onClick={() => handleResyncPhase(false)}
                    >
                      ↻ 对齐拍头重听（空格）
                    </button>
                    <button
                      id="btn-dj22-split-cue"
                      type="button"
                      className={`btn ${splitCue ? 'btn-amber-active' : 'btn-ghost'}`}
                      onClick={handleToggleSplitCue}
                    >
                      {splitCue ? '🎧 左耳 A / 右耳 B（已开启）' : '🎧 开启左 A / 右 B 分耳监听'}
                    </button>
                    <button
                      id="btn-dj22-auto-resync"
                      type="button"
                      className={`btn ${autoResyncOnRelease ? 'btn-emerald' : 'btn-ghost'}`}
                      onClick={() => setAutoResyncOnRelease((prev) => !prev)}
                    >
                      {autoResyncOnRelease ? '✓ 松手自动齐头：开' : '松手自动齐头：关'}
                    </button>
                  </div>
                  <div className="segmented-switch" role="group" aria-label="听音通道切换">
                    <button
                      id="btn-dj22-listen-both"
                      type="button"
                      className={`segmented-btn ${listenMode === 'both' ? 'active' : ''}`}
                      onClick={() => handleListenMode('both')}
                    >
                      合听 A+B
                    </button>
                    <button
                      id="btn-dj22-listen-a"
                      type="button"
                      className={`segmented-btn ${listenMode === 'A' ? 'active' : ''}`}
                      onClick={() => handleListenMode('A')}
                    >
                      仅听 A
                    </button>
                    <button
                      id="btn-dj22-listen-b"
                      type="button"
                      className={`segmented-btn ${listenMode === 'B' ? 'active' : ''}`}
                      onClick={() => handleListenMode('B')}
                    >
                      仅听 B
                    </button>
                  </div>
                </div>

                {splitCue && (
                  <div className="notice-strip amber">
                    <span className="mono">
                      🎧 分耳读法（左耳 = 参考曲 A ｜ 右耳 = 待调曲 B）：听出「右先左后」= B 抢跑（往左拉慢 TEMPO）；听出「左先右后」= B 掉队（往右拉快 TEMPO）！
                    </span>
                  </div>
                )}

                {!isBlind ? (
                  <div className="drift-meter-box" id="dj22-l3-drift-gauge">
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8,
                        fontSize: 12,
                      }}
                      className="mono"
                    >
                      <span>
                        Deck A <strong>{snap.A.bpmEffective.toFixed(2)}</strong> ｜ Deck B{' '}
                        <strong>{snap.B.bpmEffective.toFixed(2)}</strong> BPM
                      </span>
                      <span
                        style={{
                          color:
                            driftStatus === 'locked'
                              ? 'var(--emerald)'
                              : driftStatus === 'fast'
                                ? 'var(--amber)'
                                : '#66b3ff',
                          fontWeight: 700,
                        }}
                      >
                        {driftStatus === 'locked'
                          ? `✓ 速度已咬死（≤ 0.1 BPM · 每拍漂移 ${Math.abs(driftMsPerBeat).toFixed(1)} ms）！听 4 拍不散即可提交`
                          : driftStatus === 'fast'
                            ? `⏩ B 偏快 +${bpmDiff.toFixed(2)} BPM（每拍抢跑 +${Math.abs(driftMsPerBeat).toFixed(1)} ms）→ 往左拉慢`
                            : `⏪ B 偏慢 ${bpmDiff.toFixed(2)} BPM（每拍掉队 -${Math.abs(driftMsPerBeat).toFixed(1)} ms）→ 往右拉快`}
                      </span>
                    </div>
                    <div className="drift-meter-track" aria-label="实时相位漂移方向条">
                      <div className="drift-meter-zone" />
                      <div className="drift-meter-center" />
                      <div
                        className={`drift-meter-needle ${driftStatus}`}
                        style={{ left: `${needleLeftPct}%` }}
                      />
                    </div>
                    <div className="drift-meter-scale mono">
                      <span>← B 落后掉队（往右拉快）</span>
                      <span>居中不动 = 同速稳咬</span>
                      <span>B 超前抢跑（往左拉慢）→</span>
                    </div>
                  </div>
                ) : (
                  <div className="notice-strip">
                    <span className="mono">
                      L0 盲测模式：BPM 与漂移表已隐藏（达标线：≤ 0.5 BPM · 首次播放后 ≤ 90 秒）。推荐打开「🎧 左 A / 右 B 分耳监听」，先故意推快确认右耳抢先，再单向往左一点点拉慢夹逼，松手自动齐头重听！
                    </span>
                  </div>
                )}
              </div>
            );
          })()}

          {/* DJ-2.3 / DJ-2.5 Live L3 Phase Meter & True Contiguous 16-Beat Lock Tracker */}
          {(skillId === 'DJ-2.3' || skillId === 'DJ-2.5') && !isBlind && snap && (
            <div className={`notice-strip ${Math.abs(snap.phaseErrorMs) <= 25 ? 'emerald' : ''}`}>
              <span className="mono">
                引导相位尺 (L3)：{snap.phaseErrorMs > 0 ? '+' : ''}
                {snap.phaseErrorMs} ms（
                {Math.abs(snap.phaseErrorMs) <= 25
                  ? '✓ 已锁拍！若 2 秒后又飘走请微调 TEMPO'
                  : snap.phaseErrorMs > 0
                    ? 'B 轨偏早 → 短按 NUDGE - ['
                    : 'B 轨偏晚 → 短按 NUDGE + ]'}
                ）
                {skillId === 'DJ-2.3'
                  ? ` ｜ 当前连续稳锁：${lockedBeatsStreak}/16 拍`
                  : mixStage === 'live'
                    ? ` ｜ 双轨叠加进度：${blendBeatsProgress}/16 拍`
                    : ''}
              </span>
            </div>
          )}

          {/* DJ-2.4 Explicit Channel Fader vs Equal-Power Crossfader Mode Switch */}
          {skillId === 'DJ-2.4' && (
            <div className="row-actions" style={{ justifyContent: 'space-between' }}>
              <span className="mono" style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                选择交接方式（真实混音台两种标准曲线）：
              </span>
              <div className="segmented-switch" role="group" aria-label="交接推子模式">
                <button
                  id="btn-dj24-mode-channel"
                  type="button"
                  className={`segmented-btn ${faderMode === 'channel' ? 'active' : ''}`}
                  onClick={() => applyDj24FaderMode('channel')}
                >
                  通道推子 (CH A/B 进一退一)
                </button>
                <button
                  id="btn-dj24-mode-xf"
                  type="button"
                  className={`segmented-btn ${faderMode === 'crossfader' ? 'active' : ''}`}
                  onClick={() => applyDj24FaderMode('crossfader')}
                >
                  Crossfader 交叉推子 (等功率)
                </button>
              </div>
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
                  disabled={skillId === 'DJ-2.4' && faderMode === 'crossfader'}
                  value={snap.channelFaderA}
                  onChange={(e) => {
                    dualDeckEngine.setChannelFader('A', Number(e.target.value));
                    trackGainStep();
                  }}
                />
              </label>

              <label className="mono fader-box">
                <span>
                  CROSSFADER · {snap.crossfader.toFixed(2)}
                  {(skillId === 'DJ-2.4' && faderMode === 'channel') || skillId === 'DJ-2.5' ? ' (THRU锁定)' : ''}
                </span>
                <input
                  id="slider-crossfader"
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  disabled={(skillId === 'DJ-2.4' && faderMode === 'channel') || skillId === 'DJ-2.5'}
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
                  disabled={skillId === 'DJ-2.4' && faderMode === 'crossfader'}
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
                id="btn-dj25-enter-live"
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  if (!cueLocked) {
                    setStatusTip('⚠ 还没给 B 轨锁定 Cue！请先拖动 B 波形到首个底鼓波峰左边缘并点「CUE」锁定，再进入 Master Live。');
                    return;
                  }
                  dualDeckEngine.stopDemo();
                  setDemoPlaying(null);
                  dualDeckEngine.pauseDeck('B');
                  dualDeckEngine.seekPausedPlayhead('B', dualDeckEngine.getSnapshot().B.cuePointSec);
                  dualDeckEngine.setPrepAuditionB(false);
                  dualDeckEngine.playDeck('A');
                  sessionStartMsRef.current = Date.now();
                  timerStartedRef.current = true;
                  setMixStage('live');
                  setStatusTip('② Master Live：已切出备歌耳机！踩 Deck A 每 4/8 小节第 1 拍按空格发射 B 轨，然后立刻推起 CH B 叠加 ≥16 拍并拉空 CH A！');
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

      {outcome && (() => {
        const cueTargetMs = skillId === 'DJ-2.5' ? 25 : 15;
        const bpmTarget = skillId === 'DJ-2.2' ? (isBlind ? 0.5 : 0.1) : 0.3;
        return (
        <div className="result-card" style={{ marginTop: 18 }}>
          <div className="metrics-grid">
            {outcome.metrics.cuePointErrorMs !== undefined && (
              <div className="metric-box">
                <div className="metric-label">Cue 误差 (目标 ≤±{cueTargetMs}ms)</div>
                <div className={`metric-value ${Math.abs(outcome.metrics.cuePointErrorMs) <= cueTargetMs ? 'ok' : 'bad'}`}>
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
                <div className="metric-label">BPM 误差 (目标 ≤{bpmTarget})</div>
                <div className={`metric-value ${outcome.metrics.bpmDelta <= bpmTarget ? 'ok' : 'bad'}`}>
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
        );
      })()}
    </section>
  );
}
