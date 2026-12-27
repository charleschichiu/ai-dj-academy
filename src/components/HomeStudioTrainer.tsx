import { useCallback, useEffect, useRef, useState } from 'react';
import { synthEngine, type PlaybackHandle } from '../audio/synthEngine';
import { TRACK_CATALOG } from '../data/curriculumBank';
import {
  computeStablePassCount,
  evaluateDownbeatDrop,
  evaluateSteadyPulse,
  judgeLiveTap,
  type EvaluationOutcome,
} from '../engine/scoring';
import type {
  AttemptRecord,
  CalibrationRecord,
  LessonStepType,
  LiveTapJudgement,
  RawTelemetryEvent,
  ScaffoldLevel,
  SkillProfile,
  StemMix,
  TrackId,
} from '../types';
import { LiveTimingMeter } from './LiveTimingMeter';
import { TimingScatterPlot } from './TimingScatterPlot';

interface HomeStudioTrainerProps {
  skills: SkillProfile[];
  attempts: AttemptRecord[];
  calibration: CalibrationRecord | null;
  bluetoothWarmupMode: boolean;
  stopTrainerRef: React.MutableRefObject<(() => void) | null>;
  initialSkill?: 'DJ-1.1' | 'DJ-1.2';
  hideWarmupBar?: boolean;
  onRecordAttempt: (attempt: AttemptRecord) => Promise<void>;
  onOpenCalibration: () => void;
  onNavigateSkill?: (skillId: import('../types').SkillId) => void;
}

type StageTab = 'brief' | 'practice' | 'corrective' | 'transfer';
type WarmupPhase = 'idle' | 'pulse' | 'drop' | 'done';

export function HomeStudioTrainer({
  skills,
  attempts,
  calibration,
  bluetoothWarmupMode,
  stopTrainerRef,
  initialSkill = 'DJ-1.1',
  hideWarmupBar = false,
  onRecordAttempt,
  onOpenCalibration,
  onNavigateSkill,
}: HomeStudioTrainerProps) {
  const [activeSkill, setActiveSkill] = useState<'DJ-1.1' | 'DJ-1.2'>(initialSkill);
  const [stage, setStage] = useState<StageTab>('brief');
  const [practiceScaffold, setPracticeScaffold] = useState<'L3_full' | 'L2_partial'>('L3_full');
  const [ensembleAudioOn, setEnsembleAudioOn] = useState(true);
  const [transferTrack, setTransferTrack] = useState<TrackId>('techno-134');
  const [correctivePreset, setCorrectivePreset] = useState<'solo_kick' | 'accent_110'>('solo_kick');

  const [isPlaying, setIsPlaying] = useState(false);
  const [demoPlaying, setDemoPlaying] = useState<string | null>(null);
  const [visualBeat, setVisualBeat] = useState(0); // 1..4
  const [visualBar, setVisualBar] = useState(0);
  const [totalBars, setTotalBars] = useState(6);
  const [padPressed, setPadPressed] = useState(false);
  const [tapCounter, setTapCounter] = useState(0);
  const [latestJudgement, setLatestJudgement] = useState<LiveTapJudgement | null>(null);
  const [recentJudgements, setRecentJudgements] = useState<LiveTapJudgement[]>([]);
  const [lastOutcome, setLastOutcome] = useState<EvaluationOutcome | null>(null);

  // Pre-Session Rhythm Warm-Up Ritual (FB-002, S-SCI-09 Warm-Up Decrement recovery)
  const [warmupPhase, setWarmupPhase] = useState<WarmupPhase>('idle');
  const [warmupSummary, setWarmupSummary] = useState<{
    pulseHitPct: number;
    pulseSdMs: number;
    dropHitPct: number;
    dropMeanMs: number;
  } | null>(null);

  const handleRef = useRef<PlaybackHandle | null>(null);
  const eventsRef = useRef<RawTelemetryEvent[]>([]);
  const startedIsoRef = useRef<string>('');
  const warmupTimerRef = useRef<number | null>(null);
  const warmupPulseStatsRef = useRef<{ pulseHitPct: number; pulseSdMs: number }>({
    pulseHitPct: 0,
    pulseSdMs: 0,
  });
  const runMetaRef = useRef<{
    lessonStep: LessonStepType;
    scaffold: ScaffoldLevel;
    trackId: TrackId;
    isUnseen: boolean;
    bars: number;
  } | null>(null);

  const skill11 = skills.find((s) => s.skillId === 'DJ-1.1')!;
  const skill12 = skills.find((s) => s.skillId === 'DJ-1.2')!;
  const stable11 = computeStablePassCount(attempts, 'DJ-1.1');
  const stable12 = computeStablePassCount(attempts, 'DJ-1.2');
  const calibratedOffsetMs = calibration?.measuredOffsetMs ?? 0;
  const prereqSatisfied = activeSkill === 'DJ-1.1' || skill11.status === 'mastered';
  const countedForMastery = Boolean(calibration?.isTimingQualified) && !bluetoothWarmupMode && prereqSatisfied;

  const isWarmupRunning = warmupPhase === 'pulse' || warmupPhase === 'drop';
  const effectiveModeSkill: 'DJ-1.1' | 'DJ-1.2' =
    warmupPhase === 'pulse' ? 'DJ-1.1' : warmupPhase === 'drop' ? 'DJ-1.2' : activeSkill;

  const stopAudio = useCallback(() => {
    if (warmupTimerRef.current !== null) {
      window.clearTimeout(warmupTimerRef.current);
      warmupTimerRef.current = null;
    }
    synthEngine.stopAll();
    handleRef.current = null;
    setIsPlaying(false);
    setDemoPlaying(null);
    setVisualBeat(0);
    setVisualBar(0);
    setWarmupPhase((prev) => (prev === 'done' ? 'done' : 'idle'));
  }, []);

  useEffect(() => {
    stopTrainerRef.current = stopAudio;
    return () => {
      stopTrainerRef.current = null;
    };
  }, [stopAudio, stopTrainerRef]);

  useEffect(() => {
    return () => {
      if (warmupTimerRef.current !== null) {
        window.clearTimeout(warmupTimerRef.current);
      }
      synthEngine.stopAll();
    };
  }, []);

  // Switch active skill resets stage cleanly
  const selectSkill = (id: 'DJ-1.1' | 'DJ-1.2') => {
    stopAudio();
    setWarmupPhase('idle');
    setActiveSkill(id);
    setStage('brief');
    setLastOutcome(null);
    setLatestJudgement(null);
    setRecentJudgements([]);
    setTransferTrack(id === 'DJ-1.2' ? 'dnb-172' : 'techno-134');
  };

  const handlePadAction = useCallback(
    (eventTimeStamp?: number) => {
      if (!isPlaying || !handleRef.current) return;
      const tAudio = synthEngine.eventTimeToAudioTime(eventTimeStamp);

      setPadPressed(true);
      window.setTimeout(() => setPadPressed(false), 75);

      const startT = handleRef.current.getStartAudioTime();
      const bpm = handleRef.current.getBpm();
      const beatDur = 60 / bpm;
      const barDur = beatDur * 4;
      const correctedT = tAudio - calibratedOffsetMs / 1000;
      const isBlindExam = !isWarmupRunning && stage === 'transfer';

      if (effectiveModeSkill === 'DJ-1.1') {
        if ((isWarmupRunning || (ensembleAudioOn && stage !== 'transfer'))) {
          synthEngine.triggerEnsembleRimshot(0.54);
        }
        eventsRef.current.push({ tAudio, type: 'tap' });
        setTapCounter(eventsRef.current.length);

        if (!isBlindExam) {
          const nearestBeatIdx = Math.max(0, Math.round((correctedT - startT) / beatDur));
          const errMs = (correctedT - (startT + nearestBeatIdx * beatDur)) * 1000;
          const judged = judgeLiveTap(errMs, 'DJ-1.1');
          setLatestJudgement(judged);
          setRecentJudgements((prev) => [...prev.slice(-7), judged]);
        }
      } else {
        // DJ-1.2 or Warmup Phase 2: REAL UNQUANTIZED Launch-the-Drop!
        handleRef.current.triggerUnquantizedDrop();
        eventsRef.current.push({ tAudio, type: 'launch_drop' });
        setTapCounter(eventsRef.current.length);

        if (!isBlindExam) {
          const nearestBarIdx = Math.max(0, Math.round((correctedT - startT) / barDur));
          const errMs = (correctedT - (startT + nearestBarIdx * barDur)) * 1000;
          const judged = judgeLiveTap(errMs, 'DJ-1.2');
          setLatestJudgement(judged);
          setRecentJudgements((prev) => [...prev.slice(-7), judged]);
        }
      }
    },
    [calibratedOffsetMs, effectiveModeSkill, ensembleAudioOn, isPlaying, isWarmupRunning, stage]
  );

  useEffect(() => {
    if (!isPlaying) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        handlePadAction(e.timeStamp);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isPlaying, handlePadAction]);

  const startWarmupRitual = async () => {
    await synthEngine.unlock();
    stopAudio();
    setLastOutcome(null);
    setWarmupSummary(null);
    setLatestJudgement(null);
    setRecentJudgements([]);
    eventsRef.current = [];
    setTapCounter(0);
    setWarmupPhase('pulse');
    setTotalBars(9);
    setIsPlaying(true);

    // Phase 1/2: 9 bars @ 124 BPM (~17.4s: 1 warmup bar + 8 scored bars)
    const pulseHandle = synthEngine.startTrack({
      trackId: 'pulse-124',
      bars: 9,
      stems: { kick: true, snare: true, hat: true, bass: true, stab: true, downbeatAccent: true },
      onVisualStep: (info) => {
        setVisualBeat(info.beatInBar);
        setVisualBar(info.barIndex);
      },
      onComplete: (beatAudioTimes) => {
        // Clear finished handle immediately so trailing taps during the 650ms gap never leak into Phase 2
        handleRef.current = null;
        const tapTimes = eventsRef.current.map((ev) => ev.tAudio);
        const pulseOutcome = evaluateSteadyPulse({
          tapAudioTimes: tapTimes,
          beatAudioTimes,
          calibratedOffsetMs,
          countedForMastery: false,
          warmupBeats: 4,
        });
        warmupPulseStatsRef.current = {
          pulseHitPct: Math.round((pulseOutcome.metrics.hitRate ?? 0) * 100),
          pulseSdMs: pulseOutcome.metrics.timingSdMs ?? 0,
        };

        // Seamlessly transition into Phase 2/2: 9 bars @ 134 BPM (~16.1s: 1 warmup bar + 8 scored bars)
        eventsRef.current = [];
        setTapCounter(0);
        setLatestJudgement(null);
        setRecentJudgements([]);
        setWarmupPhase('drop');
        setTotalBars(9);

        warmupTimerRef.current = window.setTimeout(() => {
          warmupTimerRef.current = null;
          const dropSpec = TRACK_CATALOG['techno-134'];
          const dropHandle = synthEngine.startTrack({
            trackId: 'techno-134',
            bars: 9,
            stems: { kick: true, snare: true, hat: true, bass: false, stab: false, downbeatAccent: true },
            onVisualStep: (info) => {
              setVisualBeat(info.beatInBar);
              setVisualBar(info.barIndex);
            },
            onComplete: (_beats, downbeatAudioTimes) => {
              const dropTaps = eventsRef.current.map((ev) => ev.tAudio);
              const dropOutcome = evaluateDownbeatDrop({
                triggerAudioTimes: dropTaps,
                downbeatAudioTimes,
                beatDurationSec: 60 / dropSpec.bpm,
                calibratedOffsetMs,
                countedForMastery: false,
                warmupBars: 1,
              });
              setIsPlaying(false);
              setVisualBeat(0);
              setVisualBar(0);
              handleRef.current = null;
              setWarmupPhase('done');
              setWarmupSummary({
                ...warmupPulseStatsRef.current,
                dropHitPct: Math.round((dropOutcome.metrics.hitRate ?? 0) * 100),
                dropMeanMs: Math.round(dropOutcome.metrics.meanAsynchronyMs ?? 0),
              });
            },
          });
          handleRef.current = dropHandle;
        }, 650);
      },
    });
    handleRef.current = pulseHandle;
  };

  const startDrill = async (mode: 'practice' | 'corrective' | 'transfer') => {
    await synthEngine.unlock();
    stopAudio();
    setWarmupPhase('idle');
    setLastOutcome(null);
    setLatestJudgement(null);
    setRecentJudgements([]);
    eventsRef.current = [];
    setTapCounter(0);
    startedIsoRef.current = new Date().toISOString();

    let trackId: TrackId = 'pulse-124';
    let bars = 6;
    let scaffold: ScaffoldLevel = practiceScaffold;
    let lessonStep: LessonStepType = practiceScaffold === 'L3_full' ? 'guided' : 'practice';
    let isUnseen = false;
    let stems: Partial<StemMix> =
      activeSkill === 'DJ-1.2'
        ? { kick: true, snare: true, hat: true, bass: false, stab: false, downbeatAccent: practiceScaffold === 'L3_full' }
        : { kick: true, snare: true, hat: true, bass: true, stab: true, downbeatAccent: practiceScaffold === 'L3_full' };

    if (mode === 'corrective') {
      trackId = 'minimal-110';
      bars = 5;
      scaffold = 'L3_full';
      lessonStep = 'corrective';
      stems =
        correctivePreset === 'solo_kick'
          ? { kick: true, snare: false, hat: false, bass: false, stab: false, downbeatAccent: activeSkill === 'DJ-1.2' }
          : { kick: true, snare: true, hat: false, bass: true, stab: false, downbeatAccent: true };
    } else if (mode === 'transfer') {
      trackId = transferTrack;
      bars = activeSkill === 'DJ-1.1' ? 8 : 9;
      scaffold = 'L0_blind';
      lessonStep = 'transfer_test';
      isUnseen = true;
      stems =
        activeSkill === 'DJ-1.2'
          ? { kick: true, snare: true, hat: true, bass: false, stab: false, downbeatAccent: false }
          : { kick: true, snare: true, hat: true, bass: true, stab: true, downbeatAccent: false };
    }

    setTotalBars(bars);
    runMetaRef.current = { lessonStep, scaffold, trackId, isUnseen, bars };
    setIsPlaying(true);

    const spec = TRACK_CATALOG[trackId];
    const handle = synthEngine.startTrack({
      trackId,
      bars,
      stems,
      onVisualStep: (info) => {
        setVisualBeat(info.beatInBar);
        setVisualBar(info.barIndex);
      },
      onComplete: (beatAudioTimes, downbeatAudioTimes) => {
        setIsPlaying(false);
        setVisualBeat(0);
        setVisualBar(0);
        handleRef.current = null;

        const meta = runMetaRef.current!;
        const tapTimes = eventsRef.current.map((ev) => ev.tAudio);
        const outcome =
          activeSkill === 'DJ-1.1'
            ? evaluateSteadyPulse({
                tapAudioTimes: tapTimes,
                beatAudioTimes,
                calibratedOffsetMs,
                countedForMastery,
                warmupBeats: 4,
              })
            : evaluateDownbeatDrop({
                triggerAudioTimes: tapTimes,
                downbeatAudioTimes,
                beatDurationSec: 60 / spec.bpm,
                calibratedOffsetMs,
                countedForMastery,
                warmupBars: 1,
              });

        setLastOutcome(outcome);

        const attempt: AttemptRecord = {
          attemptId: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          skillId: activeSkill,
          sessionContext: 'home_focused',
          countedForMastery,
          lessonStep: meta.lessonStep,
          scaffoldLevel: meta.scaffold,
          trackId: meta.trackId,
          isUnseenTrack: meta.isUnseen,
          trackBpm: spec.bpm,
          calibrationId: calibration?.id ?? 'uncalibrated',
          startedAt: startedIsoRef.current,
          durationSec: Math.round((meta.bars * 4 * 60) / spec.bpm),
          rawEvents: [...eventsRef.current],
          metrics: outcome.metrics,
          passed: outcome.passed,
          detectedErrorCodes: outcome.detectedErrorCodes,
          recommendedCorrective: outcome.feedback.correctiveAction?.id,
        };
        void onRecordAttempt(attempt);
      },
    });
    handleRef.current = handle;
  };

  const playDemo = async (mode: 'steady_good' | 'steady_rush' | 'drop_good' | 'drop_clash') => {
    await synthEngine.unlock();
    stopAudio();
    setDemoPlaying(mode);
    synthEngine.playDemoClip(mode, 'techno-134', () => setDemoPlaying(null));
  };

  const handleCorrectiveJump = (actionId: string) => {
    if (actionId === 'recalibrate') {
      onOpenCalibration();
      return;
    }
    if (actionId === 'solo_kick' || actionId === 'accent_110') {
      setCorrectivePreset(actionId);
      setStage('corrective');
      setLastOutcome(null);
    }
  };

  const showVisualLeds = isWarmupRunning || stage !== 'transfer';

  const getMeanColorClass = (meanMs: number | undefined, sampleCount: number): 'ok' | 'warn' | 'bad' => {
    if (sampleCount === 0 || meanMs === undefined) return 'bad';
    const abs = Math.abs(meanMs);
    if (abs <= 25) return 'ok';
    if (abs <= 40) return 'warn';
    return 'bad';
  };

  const getSdColorClass = (sdMs: number | undefined, sampleCount: number): 'ok' | 'warn' | 'bad' => {
    if (sampleCount < 2 || sdMs === undefined) return 'bad';
    if (sdMs <= 35) return 'ok';
    if (sdMs <= 45) return 'warn';
    return 'bad';
  };

  const getMaxErrColorClass = (maxMs: number | undefined, sampleCount: number): 'ok' | 'warn' | 'bad' => {
    if (sampleCount === 0 || maxMs === undefined) return 'bad';
    if (maxMs <= 80) return 'ok';
    if (maxMs <= 110) return 'warn';
    return 'bad';
  };

  const formatSkillBadge = (skill: SkillProfile, stableCount: number, isSecond: boolean) => {
    if (stableCount >= 3) return '稳固掌握 · 3/3';
    if (skill.status === 'mastered') return `初步通关 · 稳固 ${stableCount}/3`;
    if (isSecond) {
      return skill11.status === 'mastered' ? '已解锁' : '可预演（通 1.1 后认证）';
    }
    return skill.attemptIds.length > 0 ? '训练中' : '首测目标';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {bluetoothWarmupMode && (
        <div className="notice-strip amber">
          <span>
            当前为 <strong>C 档蓝牙热身模式</strong>（延迟未通过 A 档低延迟门禁）：你可以自由试玩手感，
            本次成绩仅留痕、<strong>不计入正式能力档案</strong>。回家接监听音箱或给 Beats 插线后重新校准即可正式通关。
          </span>
          <button type="button" className="btn" onClick={onOpenCalibration}>
            去重新校准
          </button>
        </div>
      )}

      {/* Pre-Session Rhythm Warm-Up Ritual (FB-002, ~35s: 9 bars pulse + 9 bars drop) */}
      {!hideWarmupBar && (
      <section className="warmup-bar" aria-label="课前快速节奏热身">
        <div className="warmup-bar-top">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 14 }}>课前快速节奏热身（防手生）</strong>
              <span className="status-tag">约 35 秒 · 8 小节稳拍 + 8 小节第 1 拍 Drop · 不计正式档</span>
            </div>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--ink-secondary)' }}>
              隔天冷启动前先花 35 秒唤醒身体节奏感，有效避免“前两轮手生漂移”（未来高阶混音课也保留此热身仪式）。
            </p>
          </div>
          <div className="row-actions">
            {isWarmupRunning ? (
              <button type="button" className="btn btn-ghost" onClick={stopAudio}>
                中止热身
              </button>
            ) : (
              <button
                id="btn-start-warmup"
                type="button"
                className="btn btn-primary"
                onClick={() => void startWarmupRitual()}
              >
                ▶ {warmupPhase === 'done' ? '再来一轮热身' : '一键开练热身'}
              </button>
            )}
          </div>
        </div>

        {isWarmupRunning && (
          <div className="hardware-stage" style={{ marginTop: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span className="status-tag mastered">
                {warmupPhase === 'pulse' ? '热身 1/2 · 稳拍跟敲（124 BPM）' : '热身 2/2 · 第 1 拍放 Drop（134 BPM Techno）'}
              </span>
              <span className="mono" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                小节 {visualBar}/{totalBars}
              </span>
            </div>

            <div className="beat-leds" aria-label="热身节拍灯">
              {[1, 2, 3, 4].map((b) => (
                <div
                  key={b}
                  className={`beat-led ${b === 1 ? 'downbeat' : ''} ${visualBeat === b ? 'active' : ''}`}
                >
                  {b}
                </div>
              ))}
            </div>

            <LiveTimingMeter
              latest={latestJudgement}
              recent={recentJudgements}
              skillId={effectiveModeSkill}
              isPlaying={isPlaying}
              hiddenForBlindExam={false}
            />

            <button
              type="button"
              className={`tactile-pad ${warmupPhase === 'drop' ? 'drop-mode' : ''} ${padPressed ? 'pressed' : ''}`}
              onPointerDown={(e) => handlePadAction(e.timeStamp)}
            >
              <span className="tactile-pad-label">
                {warmupPhase === 'pulse' ? 'TAP BEAT · 每拍轻敲空格' : 'LAUNCH DROP · 每小节第 1 拍按空格'}
              </span>
              <span className="tactile-pad-hint mono">
                {warmupPhase === 'pulse'
                  ? `前 4 拍听准速度，随后跟着每一拍稳敲（已敲 ${tapCounter} 下）`
                  : `第 1 小节数清 1-2-3-4，随后每小节第 1 拍放出重低音（已触发 ${tapCounter} 次）`}
              </span>
            </button>
          </div>
        )}

        {warmupPhase === 'done' && warmupSummary && (
          <div className="notice-strip emerald" style={{ marginTop: 12 }}>
            <span>
              <strong>热身完成，手感已上线！</strong> 稳拍命中 {warmupSummary.pulseHitPct}%（SD{' '}
              {warmupSummary.pulseSdMs} ms）· 第 1 拍 Drop 命中 {warmupSummary.dropHitPct}%（平均{' '}
              {warmupSummary.dropMeanMs > 0 ? '+' : ''}
              {warmupSummary.dropMeanMs} ms）。现在可以直接进入下方主训或盲测冲稳固度！
            </span>
            <button type="button" className="btn btn-ghost" onClick={() => setWarmupPhase('idle')}>
              收起
            </button>
          </div>
        )}
      </section>
      )}

      {/* Skill Selector Tabs */}
      <div className="skill-tabs" role="tablist" aria-label="选择居家主线关卡">
        <button
          id="tab-dj-1-1"
          type="button"
          role="tab"
          aria-selected={activeSkill === 'DJ-1.1'}
          className={`skill-tab ${activeSkill === 'DJ-1.1' ? 'active' : ''}`}
          onClick={() => selectSkill('DJ-1.1')}
        >
          <div className="skill-tab-top">
            <span className="skill-code">DJ-1.1 · 第一关</span>
            <span className={`status-tag ${skill11.status}`}>
              {formatSkillBadge(skill11, stable11, false)}
            </span>
          </div>
          <strong>稳定节拍感知与跟拍 (Beat & Pulse)</strong>
          <small style={{ color: 'var(--ink-muted)' }}>
            909 合奏 + 实时节奏标尺 → 陌生 134 BPM Techno 盲测（3 次盲测通过达稳固自动化）
          </small>
        </button>

        <button
          id="tab-dj-1-2"
          type="button"
          role="tab"
          aria-selected={activeSkill === 'DJ-1.2'}
          className={`skill-tab ${activeSkill === 'DJ-1.2' ? 'active' : ''}`}
          onClick={() => selectSkill('DJ-1.2')}
        >
          <div className="skill-tab-top">
            <span className="skill-code">DJ-1.2 · 第二关</span>
            <span className={`status-tag ${skill12.status}`}>
              {formatSkillBadge(skill12, stable12, true)}
            </span>
          </div>
          <strong>抓第 1 拍 · 单键真实放 Drop (Launch the Drop)</strong>
          <small style={{ color: 'var(--ink-muted)' }}>
            无自动吸附 · 踩准第 1 拍轰出 Techno / 172 BPM DnB 重低音 Drop
          </small>
        </button>
      </div>

      {/* Main 9-Step Lesson Deck */}
      <section className="deck-panel">
        <div className="phase-rail" role="tablist" aria-label="9步教学法流程">
          <button
            id="step-brief"
            type="button"
            className={`phase-step ${stage === 'brief' ? 'active' : ''}`}
            onClick={() => {
              stopAudio();
              setStage('brief');
            }}
          >
            <span className="phase-step-num">STEP 1–3</span>
            <strong>目标与正反对比</strong>
          </button>
          <button
            id="step-practice"
            type="button"
            className={`phase-step ${stage === 'practice' ? 'active' : ''}`}
            onClick={() => {
              stopAudio();
              setStage('practice');
            }}
          >
            <span className="phase-step-num">STEP 4–5</span>
            <strong>引导首操与实操</strong>
          </button>
          <button
            id="step-corrective"
            type="button"
            className={`phase-step ${stage === 'corrective' ? 'active' : ''}`}
            onClick={() => {
              stopAudio();
              setStage('corrective');
            }}
          >
            <span className="phase-step-num">STEP 6–7</span>
            <strong>定向纠错微补训</strong>
          </button>
          <button
            id="step-transfer"
            type="button"
            className={`phase-step ${stage === 'transfer' ? 'active' : ''}`}
            onClick={() => {
              stopAudio();
              setStage('transfer');
            }}
          >
            <span className="phase-step-num">STEP 8–9</span>
            <strong>陌生曲盲测通关</strong>
          </button>
        </div>

        {/* STAGE 1: Steps 1-3 Goal, Right vs Wrong Audio Comparison, Minimal Concept */}
        {stage === 'brief' && (
          <div>
            <div className="panel-header">
              <div>
                <h2>
                  {activeSkill === 'DJ-1.1'
                    ? '为什么 DJ 第一步必须练稳拍？'
                    : '为什么 DJ 必须死磕每小节的「数字 1」？'}
                </h2>
                <p>
                  {activeSkill === 'DJ-1.1'
                    ? '混音台本质上是让两首歌的脉动重合。先让你的身体在没有视觉闪灯时也能稳稳锁住底鼓（有效击拍 ≥ 90%、去偏置稳定度 SD ≤ 35 ms）。'
                    : '电子音乐以 4 拍为一小节（1-2-3-4）。无论 Techno 还是 172 BPM DnB，下一首歌永远要精准踩在「第 1 拍」进场，否则重低音就会错位撞车。'}
                </p>
              </div>
            </div>

            <div className="demo-row">
              <div className="demo-box">
                <h3 style={{ color: 'var(--emerald)' }}>
                  {activeSkill === 'DJ-1.1' ? '正确示范：严丝合缝咬合' : '正确示范：踩准第 1 拍轰出 Drop'}
                </h3>
                <p>
                  {activeSkill === 'DJ-1.1'
                    ? '听 909 鼓边敲击与 134 BPM Techno 底鼓合二为一，干净利落。'
                    : '数完 1-2-3-4，在下一小节第 1 拍瞬间放出滚动 Sub Bass，浑然一体。'}
                </p>
                <button
                  id="btn-demo-good"
                  type="button"
                  className="btn btn-emerald"
                  onClick={() => void playDemo(activeSkill === 'DJ-1.1' ? 'steady_good' : 'drop_good')}
                >
                  {demoPlaying === 'steady_good' || demoPlaying === 'drop_good' ? '播放中...' : '▶ 试听正确效果'}
                </button>
              </div>

              <div className="demo-box">
                <h3 style={{ color: 'var(--vermilion)' }}>
                  {activeSkill === 'DJ-1.1' ? '常见错误：持续抢拍马蹄声' : '常见错误：错踩第 3 拍撞车'}
                </h3>
                <p>
                  {activeSkill === 'DJ-1.1'
                    ? '越敲越快，耳朵立刻听到“哒-咚”分裂的双影马蹄声（Trainwreck 前兆）。'
                    : '误把小节中间的第 3 拍当成起点，低音和鼓组重心瞬间颠倒。'}
                </p>
                <button
                  id="btn-demo-bad"
                  type="button"
                  className="btn"
                  onClick={() => void playDemo(activeSkill === 'DJ-1.1' ? 'steady_rush' : 'drop_clash')}
                >
                  {demoPlaying === 'steady_rush' || demoPlaying === 'drop_clash' ? '播放中...' : '▶ 试听错误效果'}
                </button>
              </div>
            </div>

            <div className="notice-strip" style={{ marginBottom: 18 }}>
              <span>
                <strong>最小概念：</strong>
                {activeSkill === 'DJ-1.1'
                  ? '不要靠数秒表，把注意力钉在低频最沉的 Kick（底鼓）瞬态上；引导阶段配实时节奏标尺与 909 合奏音，帮你摸清自己偏早还是偏晚。'
                  : '后台已为你架好同速重低音 Drop 轨并关闭自动吸附（Quantize OFF）。默数“1-2-3-4”，每到新小节第 1 拍果断按空格放出 Drop！'}
              </span>
            </div>

            <div className="row-actions">
              <button
                id="btn-go-practice"
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  stopAudio();
                  setStage('practice');
                }}
              >
                听懂区别了，马上动手实操 →
              </button>
              {demoPlaying && (
                <button type="button" className="btn btn-ghost" onClick={stopAudio}>
                  停止试听
                </button>
              )}
            </div>
          </div>
        )}

        {/* STAGE 2 / 3 / 4: Interactive Hardware Stage */}
        {stage !== 'brief' && (
          <div>
            <div className="panel-header">
              <div>
                <h2>
                  {stage === 'practice' &&
                    (activeSkill === 'DJ-1.1'
                      ? '引导首操 & 独立稳拍（Clear Pulse 124 BPM）'
                      : '引导首操 & 踩第 1 拍放 Drop（Clear Pulse 124 BPM）')}
                  {stage === 'corrective' && '定向纠错专练（Anchor 110 BPM 降速锚点）'}
                  {stage === 'transfer' &&
                    (activeSkill === 'DJ-1.1'
                      ? '陌生曲盲测迁移考（视觉提示与标尺已关闭 · L0）'
                      : '陌生曲盲测放 Drop 终考（视觉提示与标尺已关闭 · L0）')}
                </h2>
                <p>
                  {stage === 'practice' &&
                    (activeSkill === 'DJ-1.1'
                      ? '前 4 拍热身听准速度，随后跟着每一拍稳定敲击空格键（实时标尺会告诉你每次抢/拖了几毫秒）。'
                      : '第 1 小节先数清 1-2-3-4，从第 2 小节起每个「第 1 拍」果断按下空格轰出 Bass Drop！')}
                  {stage === 'corrective' &&
                    '针对检测到的错因切换训练方法：放慢至 110 BPM，支持一键静音高频/军鼓只听底鼓，重塑听觉锚点。'}
                  {stage === 'transfer' &&
                    '首次通过即解锁下一关；累计通过 3 次盲测（建议隔天巩固）即点亮「稳固自动化 3/3」。'}
                </p>
              </div>
            </div>

            {/* Stage-specific real DSP controls */}
            {stage === 'practice' && (
              <div className="row-actions" style={{ marginBottom: 16 }}>
                <div className="segmented-switch" role="group" aria-label="支架级别">
                  <button
                    type="button"
                    className={`segmented-btn ${practiceScaffold === 'L3_full' ? 'active' : ''}`}
                    onClick={() => setPracticeScaffold('L3_full')}
                    disabled={isPlaying}
                  >
                    L3 引导（节拍灯 + 第1拍提示）
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${practiceScaffold === 'L2_partial' ? 'active' : ''}`}
                    onClick={() => setPracticeScaffold('L2_partial')}
                    disabled={isPlaying}
                  >
                    L2 独立（去掉第1拍提示音）
                  </button>
                </div>

                {activeSkill === 'DJ-1.1' && (
                  <button
                    type="button"
                    className={`btn ${ensembleAudioOn ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setEnsembleAudioOn((v) => !v)}
                    disabled={isPlaying}
                  >
                    909 敲击合奏音：{ensembleAudioOn ? '开' : '关'}
                  </button>
                )}
              </div>
            )}

            {stage === 'corrective' && (
              <div className="row-actions" style={{ marginBottom: 16 }}>
                <div className="segmented-switch" role="group" aria-label="纠错模式选择">
                  <button
                    type="button"
                    className={`segmented-btn ${correctivePreset === 'solo_kick' ? 'active' : ''}`}
                    onClick={() => setCorrectivePreset('solo_kick')}
                    disabled={isPlaying}
                  >
                    纯底鼓 Solo（专治倍速/军鼓混淆）
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${correctivePreset === 'accent_110' ? 'active' : ''}`}
                    onClick={() => setCorrectivePreset('accent_110')}
                    disabled={isPlaying}
                  >
                    110 BPM + 第 1 拍重音提示（专治 1/3 拍混淆）
                  </button>
                </div>
              </div>
            )}

            {stage === 'transfer' && (
              <div className="row-actions" style={{ marginBottom: 16 }}>
                <div className="segmented-switch" role="group" aria-label="陌生迁移曲目选择">
                  <button
                    type="button"
                    className={`segmented-btn ${transferTrack === 'techno-134' ? 'active' : ''}`}
                    onClick={() => setTransferTrack('techno-134')}
                    disabled={isPlaying}
                  >
                    Techno · Subterranean 134 BPM（陌生）
                  </button>
                  {activeSkill === 'DJ-1.2' && (
                    <button
                      type="button"
                      className={`segmented-btn ${transferTrack === 'dnb-172' ? 'active' : ''}`}
                      onClick={() => setTransferTrack('dnb-172')}
                      disabled={isPlaying}
                    >
                      DnB · Pressure 172 BPM（2-Step 碎拍挑战）
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Tactile Hardware Pad + Live Timing Meter */}
            <div className="hardware-stage">
              <div className="beat-leds" aria-label="小节节拍灯">
                {[1, 2, 3, 4].map((b) => (
                  <div
                    key={b}
                    className={`beat-led ${b === 1 ? 'downbeat' : ''} ${
                      showVisualLeds && isPlaying && !isWarmupRunning && visualBeat === b ? 'active' : ''
                    } ${!showVisualLeds ? 'blind-hidden' : ''}`}
                  >
                    {showVisualLeds ? b : '·'}
                  </div>
                ))}
                <span className="mono" style={{ fontSize: 12, color: 'var(--ink-muted)', marginLeft: 8 }}>
                  {isPlaying && !isWarmupRunning
                    ? showVisualLeds
                      ? `小节 ${visualBar}/${totalBars}`
                      : '盲测进行中（已隐藏视觉提示）'
                    : '就绪'}
                </span>
              </div>

              <LiveTimingMeter
                latest={isWarmupRunning ? null : latestJudgement}
                recent={isWarmupRunning ? [] : recentJudgements}
                skillId={activeSkill}
                isPlaying={isPlaying && !isWarmupRunning}
                hiddenForBlindExam={stage === 'transfer'}
              />

              <button
                id="btn-main-pad"
                type="button"
                className={`tactile-pad ${activeSkill === 'DJ-1.2' ? 'drop-mode' : ''} ${
                  padPressed && !isWarmupRunning ? 'pressed' : ''
                }`}
                onPointerDown={(e) => {
                  if (isPlaying && !isWarmupRunning) {
                    handlePadAction(e.timeStamp);
                  } else {
                    void startDrill(stage);
                  }
                }}
              >
                <span className="tactile-pad-label">
                  {!(isPlaying && !isWarmupRunning)
                    ? activeSkill === 'DJ-1.1'
                      ? '▶ 开始跟拍训练'
                      : '▶ 开始：踩第 1 拍放 Drop'
                    : activeSkill === 'DJ-1.1'
                      ? 'TAP BEAT · 敲击空格'
                      : 'LAUNCH DROP · 踩第 1 拍轰出低音'}
                </span>
                <span className="tactile-pad-hint mono">
                  {!(isPlaying && !isWarmupRunning)
                    ? '点击开始后，可直接敲击键盘 空格键 (Space) 获得最低输入延迟'
                    : activeSkill === 'DJ-1.1'
                      ? `前 4 拍热身 · 已采集 ${tapCounter} 次敲击`
                      : `第 1 小节数清 1-2-3-4，随后每小节第 1 拍果断按空格（已触发 ${tapCounter} 次）`}
                </span>
              </button>

              <div className="row-actions">
                {isPlaying && !isWarmupRunning ? (
                  <button type="button" className="btn btn-ghost" onClick={stopAudio}>
                    中止本次练习
                  </button>
                ) : (
                  <button
                    id="btn-start-drill"
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void startDrill(stage)}
                  >
                    ▶ {lastOutcome ? '重新跑一次' : '启动音频轨道'}
                  </button>
                )}
              </div>
            </div>

            {/* Step 6-7 Objective Diagnosis (Unified Traffic-Light Colors + Zero-Repetition Trajectory Diagnosis) */}
            {lastOutcome && !isPlaying && (() => {
              const sampleCount = lastOutcome.metrics.perBeatErrorsMs?.length ?? 0;
              return (
              <div style={{ marginTop: 20 }}>
                <div className="metrics-grid">
                  <div className="metric-box">
                    <div className="metric-label">
                      {activeSkill === 'DJ-1.1' ? '有效击拍率 (目标 ≥90%)' : '第 1 拍命中率 (目标 ≥85%)'}
                    </div>
                    <div
                      className={`metric-value ${
                        (lastOutcome.metrics.hitRate ?? 0) >= (activeSkill === 'DJ-1.1' ? 0.9 : 0.85) ? 'ok' : 'bad'
                      }`}
                    >
                      {Math.round((lastOutcome.metrics.hitRate ?? 0) * 100)}%
                    </div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">去偏置稳定度 SD (目标 ≤35ms)</div>
                    <div className={`metric-value ${getSdColorClass(lastOutcome.metrics.timingSdMs, sampleCount)}`}>
                      {sampleCount >= 2 ? `${lastOutcome.metrics.timingSdMs} ms` : '—'}
                    </div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">平均抢/拖拍偏移 (目标 ±25ms 内)</div>
                    <div
                      id="metric-mean-offset"
                      className={`metric-value ${getMeanColorClass(lastOutcome.metrics.meanAsynchronyMs, sampleCount)}`}
                    >
                      {sampleCount > 0
                        ? `${(lastOutcome.metrics.meanAsynchronyMs ?? 0) > 0 ? '+' : ''}${lastOutcome.metrics.meanAsynchronyMs} ms`
                        : '—'}
                    </div>
                  </div>
                  {activeSkill === 'DJ-1.2' ? (
                    <div className="metric-box">
                      <div className="metric-label">第 3 拍反拍混淆 (须为 0)</div>
                      <div
                        className={`metric-value ${
                          (lastOutcome.metrics.beat3ConfusionCount ?? 0) === 0 ? 'ok' : 'bad'
                        }`}
                      >
                        {lastOutcome.metrics.beat3ConfusionCount ?? 0} 次
                      </div>
                    </div>
                  ) : (
                    <div className="metric-box">
                      <div className="metric-label">最大单拍偏差 (目标 ≤80ms)</div>
                      <div className={`metric-value ${getMaxErrColorClass(lastOutcome.metrics.maxErrorMs, sampleCount)}`}>
                        {sampleCount > 0 ? `${lastOutcome.metrics.maxErrorMs} ms` : '—'}
                      </div>
                    </div>
                  )}
                </div>

                {lastOutcome.metrics.perBeatErrorsMs && lastOutcome.metrics.perBeatErrorsMs.length > 0 && (
                  <TimingScatterPlot
                    errorsMs={lastOutcome.metrics.perBeatErrorsMs}
                    targetWindowMs={activeSkill === 'DJ-1.1' ? 35 : 60}
                    label="逐拍偏差分布（已自动扣除你的设备校准偏置）"
                  />
                )}

                <div className={`coach-card ${lastOutcome.passed ? 'pass' : 'fail'}`}>
                  {lastOutcome.feedback.trajectory && (
                    <div className="trajectory-banner">
                      <span className={`status-tag ${lastOutcome.passed ? 'mastered' : 'corrective'}`}>
                        {lastOutcome.passed ? '达标' : '未达标'} · {lastOutcome.feedback.trajectory.headline}
                      </span>
                      {lastOutcome.feedback.trajectory.pinpoint && (
                        <span className="pinpoint-pill mono">{lastOutcome.feedback.trajectory.pinpoint}</span>
                      )}
                    </div>
                  )}
                  <div className="coach-row">
                    <strong>核心诊断：</strong>
                    <span>{lastOutcome.feedback.feedBack}</span>
                  </div>
                  <div className="coach-row">
                    <strong>怎么改：</strong>
                    <span>{lastOutcome.feedback.feedForward}</span>
                  </div>

                  <div className="row-actions" style={{ marginTop: 4 }}>
                    {lastOutcome.feedback.correctiveAction && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => handleCorrectiveJump(lastOutcome.feedback.correctiveAction!.id)}
                      >
                        {lastOutcome.feedback.correctiveAction.label}
                      </button>
                    )}

                    {lastOutcome.passed && stage !== 'transfer' && (
                      <button
                        id="btn-advance-transfer"
                        type="button"
                        className="btn btn-emerald"
                        onClick={() => {
                          setStage('transfer');
                          setLastOutcome(null);
                          setLatestJudgement(null);
                          setRecentJudgements([]);
                        }}
                      >
                        进入陌生曲盲测通关考 →
                      </button>
                    )}

                    {lastOutcome.passed && stage === 'transfer' && activeSkill === 'DJ-1.1' && (
                      <button
                        type="button"
                        className="btn btn-emerald"
                        onClick={() => selectSkill('DJ-1.2')}
                      >
                        进入第二关：DJ-1.2 踩第 1 拍放 Drop →
                      </button>
                    )}

                    {lastOutcome.passed && stage === 'transfer' && activeSkill === 'DJ-1.2' && onNavigateSkill && (
                      <>
                        <button
                          type="button"
                          className="btn btn-emerald"
                          onClick={() => onNavigateSkill('DJ-1.3')}
                        >
                          下一关：DJ-1.3 BPM 听辨 →
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => onNavigateSkill('DJ-2.1')}
                        >
                          直上 Level 2：DJ-2.1 双轨混音台 →
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
              );
            })()}
          </div>
        )}
      </section>
    </div>
  );
}
