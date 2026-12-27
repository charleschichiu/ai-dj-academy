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

interface DualDeckTrainerProps {
  skillId: 'DJ-2.1' | 'DJ-2.2' | 'DJ-2.3' | 'DJ-2.4' | 'DJ-2.5';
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
  'DJ-2.1' | 'DJ-2.2' | 'DJ-2.3' | 'DJ-2.4' | 'DJ-2.5',
  { guided: [DualDeckTrackId, DualDeckTrackId]; blind: [DualDeckTrackId, DualDeckTrackId] }
> = {
  'DJ-2.1': { guided: ['deck-pulse-124', 'deck-pulse-126'], blind: ['deck-techno-132', 'deck-techno-136'] },
  'DJ-2.2': { guided: ['deck-pulse-124', 'deck-pulse-126'], blind: ['deck-techno-132', 'deck-techno-136'] },
  'DJ-2.3': { guided: ['deck-pulse-124', 'deck-pulse-126'], blind: ['deck-techno-132', 'deck-techno-136'] },
  'DJ-2.4': { guided: ['deck-pulse-124', 'deck-pulse-126'], blind: ['deck-techno-132', 'deck-techno-136'] },
  'DJ-2.5': { guided: ['deck-pulse-124', 'deck-pulse-126'], blind: ['deck-techno-132', 'deck-techno-136'] },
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

  const mid = h / 2;
  const barW = w / buckets.length;
  for (let i = 0; i < buckets.length; i++) {
    const x = i * barW;
    const amp = Math.max(2, buckets[i] * (h * 0.44));
    ctx.fillStyle = i / buckets.length <= playRatio ? accentColor : '#3a4654';
    ctx.fillRect(x, mid - amp, Math.max(1, barW - 0.3), amp * 2);
  }

  if (typeof beatRatio === 'number' && beatRatio >= 0 && beatRatio <= 1) {
    ctx.fillStyle = 'rgba(52, 199, 123, 0.85)';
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

  // DJ-2.1 state
  const [cueLocked, setCueLocked] = useState(false);
  const [launchErrors, setLaunchErrors] = useState<number[]>([]);
  // DJ-2.2 state
  const [tempoRound, setTempoRound] = useState<0 | 1>(0);
  const [savedTempoRounds, setSavedTempoRounds] = useState<
    Array<{ targetBpm: number; achievedBpm: number; elapsedSec: number; signFlips: number }>
  >([]);
  // DJ-2.5 2-stage workflow
  const [mixStage, setMixStage] = useState<'prep' | 'live'>('prep');
  const [statusTip, setStatusTip] = useState('点击「加载双轨并启动」预渲染 40 小节高精度离线音频。');

  const canvasARef = useRef<HTMLCanvasElement | null>(null);
  const canvasBRef = useRef<HTMLCanvasElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const rewindTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const sessionStartMsRef = useRef<number>(0);
  const activeTrackBRef = useRef<DualDeckTrackId>('deck-pulse-126');
  const launchCooldownRef = useRef(false);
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

  const stopSession = useCallback(() => {
    loadSeqRef.current += 1; // invalidate any in-flight async loadDrill
    launchCooldownRef.current = false;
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

      if (skillId === 'DJ-2.1' && !isBlind) {
        drawWaveformCanvas(
          canvasBRef.current,
          s.B.transientZoom,
          Math.min(1, s.B.playheadSec / 2.0),
          Math.min(1, s.B.cuePointSec / 2.0),
          '#e89b3c',
          true,
          Math.min(1, s.B.firstBeatOffsetSec / 2.0)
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
  }, [isBlind, skillId]);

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
      setStatusTip('第 1 步：用 -10ms / +10ms 轻挪 B 轨到首个底鼓波峰左边缘，按「CUE」锁定发令点！');
    } else if (skillId === 'DJ-2.2') {
      setStatusTip('同时播放 A 与 B，拖动 B 轨 Tempo 滑块（用二分法试探快慢）消除马蹄声后点提交。');
    } else if (skillId === 'DJ-2.3') {
      setStatusTip('同时播放 A 与 B：轻按 [ - ] 或 [ + ]（或键盘 [ ]）对齐相位，并微调 Tempo 维持 16 拍不漂移！');
    } else if (skillId === 'DJ-2.4') {
      setStatusTip('双轨已预对齐到第 3 小节起点。播放后在 4–8 秒内用「进一退一」平滑从 A 交接到 B（防削波、防塌陷）。');
    } else {
      setStatusTip('① 备歌阶段（仅你听到 B）：先给 B 设好 Cue 并耳调速度追齐 A，然后点「进入 Master Live」。');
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

  const handleSetCueB = () => {
    const pos = dualDeckEngine.triggerCue('B');
    rawEventsRef.current.push({ tAudio: dualDeckEngine.getAudioTime(), type: 'cue', value: pos });
    setCueLocked(true);
    setStatusTip('Cue 已锁定！现在播放 Deck A，数清 1-2-3-4，在每个小节「第 1 拍」按空格或 PLAY B 触发（连踩 5 次）。');
  };

  const handleLaunchPlayB = (eventTimeStamp?: number) => {
    const s = dualDeckEngine.getSnapshot();
    if (!s.A.isPlaying && skillId === 'DJ-2.1') {
      dualDeckEngine.playDeck('A');
      rawEventsRef.current.push({ tAudio: s.audioTime, type: 'play', meta: 'A' });
      setStatusTip('Deck A 已开始播放！跟稳节奏，在每小节「第 1 拍」按下空格或 PLAY B。');
      return;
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
        setStatusTip(`已记录第 ${nextList.length}/5 次第 1 拍起播，1 秒后自动弹回 Cue 准备下一次！`);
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
      // Restore prep audition if a modal drawer called stopAll() during prep phase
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
      if (e.repeat) return;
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

  const renderDeckTitle = (deck: DeckKey) => (deck === 'A' ? 'DECK A（主输出参考）' : 'DECK B（待混入新歌）');
  const peakPct = snap ? Math.max(0, Math.min(100, ((snap.peakDb + 36) / 36) * 100)) : 0;
  const hideTimingCues = isBlind && (skillId === 'DJ-2.2' || skillId === 'DJ-2.5');

  return (
    <section className="deck-panel">
      <div className="panel-header">
        <div>
          <h2>
            {skillId === 'DJ-2.1' && 'DJ-2.1 · 单轨 Cue Point 定位与第 1 拍精准起播'}
            {skillId === 'DJ-2.2' && 'DJ-2.2 · 双轨 Tempo 速度匹配（Period Correction）'}
            {skillId === 'DJ-2.3' && 'DJ-2.3 · 手动相位微调与持续锁拍（Beatmatching）'}
            {skillId === 'DJ-2.4' && 'DJ-2.4 · 音量推子与 Crossfader 平滑交接'}
            {skillId === 'DJ-2.5' && 'DJ-2.5 · 第一次完整双曲混音（Level 2 大考）'}
          </h2>
          <p>{statusTip}</p>
        </div>
        <div className="row-actions">
          <div className="segmented-switch">
            <button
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
          <div className="deck-row">
            {(['A', 'B'] as const).map((deck) => {
              const ds = deck === 'A' ? snap?.A : snap?.B;
              const isDeckB = deck === 'B';
              return (
                <div className="deck-card" key={deck}>
                  <div className="deck-card-head">
                    <span className="mono" style={{ color: deck === 'A' ? 'var(--emerald)' : 'var(--amber)', fontWeight: 700 }}>
                      {renderDeckTitle(deck)}
                    </span>
                    <span className="mono" style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                      {hideTimingCues
                        ? '盲测 · BPM/小节已隐藏'
                        : ds
                          ? `Bar ${ds.barNumber}.${ds.beatInBar} · ${ds.bpmEffective.toFixed(1)} BPM`
                          : 'Bar 1.1'}
                    </span>
                  </div>

                  <canvas
                    ref={deck === 'A' ? canvasARef : canvasBRef}
                    width={420}
                    height={68}
                    className="waveform-canvas"
                  />

                  <div className="row-actions">
                    <button
                      type="button"
                      className={`btn ${ds?.isPlaying ? 'btn-emerald' : 'btn-primary'}`}
                      onClick={() => {
                        if (isDeckB) handleLaunchPlayB();
                        else if (ds?.isPlaying) dualDeckEngine.pauseDeck('A');
                        else dualDeckEngine.playDeck('A');
                      }}
                    >
                      {ds?.isPlaying ? '❚❚ PAUSE' : '▶ PLAY'}
                    </button>

                    {isDeckB && (
                      <button type="button" className="btn" onClick={handleSetCueB}>
                        CUE
                      </button>
                    )}

                    {isDeckB && !ds?.isPlaying && (skillId === 'DJ-2.1' || skillId === 'DJ-2.5') && (
                      <>
                        <button
                          type="button"
                          className="btn btn-ghost mono"
                          onClick={() => dualDeckEngine.scrubPausedPlayhead('B', -0.01)}
                        >
                          -10ms
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost mono"
                          onClick={() => dualDeckEngine.scrubPausedPlayhead('B', 0.01)}
                        >
                          +10ms
                        </button>
                      </>
                    )}
                  </div>

                  {isDeckB && (skillId === 'DJ-2.2' || skillId === 'DJ-2.3' || skillId === 'DJ-2.5') && (
                    <div className="tempo-strip">
                      <label className="mono" style={{ fontSize: 11, color: 'var(--ink-secondary)' }}>
                        TEMPO {ds ? `${ds.tempoPct >= 0 ? '+' : ''}${ds.tempoPct.toFixed(1)}%` : '0.0%'}
                        <input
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
                            NUDGE - [
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost mono"
                            onPointerDown={() => handleNudge(1)}
                            onPointerUp={() => handleNudge(0)}
                            onPointerLeave={() => handleNudge(0)}
                          >
                            NUDGE + ]
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {(skillId === 'DJ-2.3' || skillId === 'DJ-2.5') && !isBlind && snap && (
            <div className="notice-strip">
              <span className="mono">
                引导相位尺 (L3)：{snap.phaseErrorMs > 0 ? '+' : ''}
                {snap.phaseErrorMs} ms（{Math.abs(snap.phaseErrorMs) <= 25 ? '已锁拍！' : snap.phaseErrorMs > 0 ? 'B 轨偏早 → 轻按 -' : 'B 轨偏晚 → 轻按 +'}）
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
              <button type="button" className="btn btn-emerald" onClick={handleSubmitSkill}>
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

            {skillId === 'DJ-2.1' && (
              <span className="mono" style={{ fontSize: 12, color: 'var(--amber)' }}>
                第 1 拍起播进度：{launchErrors.length} / 5 {cueLocked ? '（Cue 已锁）' : '（请先设 Cue）'}
              </span>
            )}
          </div>
        </div>
      )}

      {outcome && (
        <div style={{ marginTop: 18 }}>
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
                  去体验 16-Step 鼓机彩蛋 (MP-1.1) →
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
