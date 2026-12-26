import { useCallback, useEffect, useRef, useState } from 'react';
import { synthEngine, type PlaybackHandle } from '../audio/synthEngine';
import { TRACK_CATALOG } from '../data/curriculumBank';
import { evaluateDownbeatDrop, evaluateSteadyPulse, type EvaluationOutcome } from '../engine/scoring';
import type {
  AttemptRecord,
  CalibrationRecord,
  LessonStepType,
  RawTelemetryEvent,
  ScaffoldLevel,
  SkillProfile,
  StemMix,
  TrackId,
} from '../types';
import { TimingScatterPlot } from './TimingScatterPlot';

interface HomeStudioTrainerProps {
  skills: SkillProfile[];
  calibration: CalibrationRecord | null;
  bluetoothWarmupMode: boolean;
  onRecordAttempt: (attempt: AttemptRecord) => Promise<void>;
  onOpenCalibration: () => void;
}

type StageTab = 'brief' | 'practice' | 'corrective' | 'transfer';

export function HomeStudioTrainer({
  skills,
  calibration,
  bluetoothWarmupMode,
  onRecordAttempt,
  onOpenCalibration,
}: HomeStudioTrainerProps) {
  const [activeSkill, setActiveSkill] = useState<'DJ-1.1' | 'DJ-1.2'>('DJ-1.1');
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
  const [liveDropStatus, setLiveDropStatus] = useState<string>('');
  const [lastOutcome, setLastOutcome] = useState<EvaluationOutcome | null>(null);

  const handleRef = useRef<PlaybackHandle | null>(null);
  const eventsRef = useRef<RawTelemetryEvent[]>([]);
  const startedIsoRef = useRef<string>('');
  const runMetaRef = useRef<{
    lessonStep: LessonStepType;
    scaffold: ScaffoldLevel;
    trackId: TrackId;
    isUnseen: boolean;
    bars: number;
  } | null>(null);

  const skill11 = skills.find((s) => s.skillId === 'DJ-1.1')!;
  const skill12 = skills.find((s) => s.skillId === 'DJ-1.2')!;
  const calibratedOffsetMs = calibration?.measuredOffsetMs ?? 0;
  const prereqSatisfied = activeSkill === 'DJ-1.1' || skill11.status === 'mastered';
  const countedForMastery = Boolean(calibration?.isTimingQualified) && !bluetoothWarmupMode && prereqSatisfied;

  const stopAudio = useCallback(() => {
    synthEngine.stopAll();
    handleRef.current = null;
    setIsPlaying(false);
    setDemoPlaying(null);
    setVisualBeat(0);
    setVisualBar(0);
    setLiveDropStatus('');
  }, []);

  useEffect(() => {
    return () => synthEngine.stopAll();
  }, []);

  // Switch active skill resets stage cleanly
  const selectSkill = (id: 'DJ-1.1' | 'DJ-1.2') => {
    stopAudio();
    setActiveSkill(id);
    setStage('brief');
    setLastOutcome(null);
    setTransferTrack(id === 'DJ-1.2' ? 'dnb-172' : 'techno-134');
  };

  const handlePadAction = useCallback(
    (eventTimeStamp?: number) => {
      if (!isPlaying || !handleRef.current) return;
      const tAudio = synthEngine.eventTimeToAudioTime(eventTimeStamp);

      setPadPressed(true);
      window.setTimeout(() => setPadPressed(false), 75);

      if (activeSkill === 'DJ-1.1') {
        if (ensembleAudioOn && stage !== 'transfer') {
          synthEngine.triggerEnsembleRimshot(0.54);
        }
        eventsRef.current.push({ tAudio, type: 'tap' });
        setTapCounter(eventsRef.current.length);
      } else {
        // DJ-1.2: REAL UNQUANTIZED Launch-the-Drop!
        handleRef.current.triggerUnquantizedDrop();
        eventsRef.current.push({ tAudio, type: 'launch_drop' });
        setTapCounter(eventsRef.current.length);

        // Compute error relative to mathematically nearest bar downbeat (handles early triggers >100ms accurately)
        const startT = handleRef.current.getStartAudioTime();
        const barDur = (4 * 60) / handleRef.current.getBpm();
        const correctedT = tAudio - calibratedOffsetMs / 1000;
        const nearestBarIdx = Math.max(0, Math.round((correctedT - startT) / barDur));
        const nearestDb = startT + nearestBarIdx * barDur;
        const correctedErrMs = Math.round((correctedT - nearestDb) * 1000);
        if (Math.abs(correctedErrMs) <= 60) {
          setLiveDropStatus(`Drop 咬合！(${correctedErrMs > 0 ? '+' : ''}${correctedErrMs} ms)`);
        } else {
          setLiveDropStatus(`Drop 偏位 (${correctedErrMs > 0 ? '+' : ''}${correctedErrMs} ms) — 听听错拍撞车感`);
        }
      }
    },
    [activeSkill, calibratedOffsetMs, ensembleAudioOn, isPlaying, stage]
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

  const startDrill = async (mode: 'practice' | 'corrective' | 'transfer') => {
    await synthEngine.unlock();
    stopAudio();
    setLastOutcome(null);
    eventsRef.current = [];
    setTapCounter(0);
    setLiveDropStatus('');
    startedIsoRef.current = new Date().toISOString();

    let trackId: TrackId = 'pulse-124';
    let bars = activeSkill === 'DJ-1.1' ? 6 : 6; // DJ-1.1: 24 beats (4 warmup + 20 scored); DJ-1.2: 6 bars (1 warmup + 5 scored) or 9 bars in transfer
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
      bars = activeSkill === 'DJ-1.1' ? 8 : 9; // 32 beats (4 warmup + 28 scored) or 9 bars (1 warmup + 8 scored)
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

  const showVisualLeds = stage !== 'transfer';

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
              {skill11.status === 'mastered' ? '已通关' : skill11.attemptIds.length > 0 ? '训练中' : '首测目标'}
            </span>
          </div>
          <strong>稳定节拍感知与跟拍 (Beat & Pulse)</strong>
          <small style={{ color: 'var(--ink-muted)' }}>
            909 Rimshot 真实合奏反馈 → 陌生 134 BPM Techno 盲测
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
              {skill12.status === 'mastered'
                ? '已通关'
                : skill11.status === 'mastered'
                  ? '已解锁'
                  : '可预演（通过 1.1 正式认证）'}
            </span>
          </div>
          <strong>抓第 1 拍 · 单键真实放 Drop (Launch the Drop)</strong>
          <small style={{ color: 'var(--ink-muted)' }}>
            关闭自动吸附 · 踩准第 1 拍轰出 Techno / 172 BPM DnB 重低音 Drop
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
                  ? '不要靠数秒表，把注意力钉在低频最沉的 Kick（底鼓）瞬态上；引导阶段开启 909 合奏音，敲准就能听出融合感。'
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
                      ? '陌生曲盲测迁移考（视觉节拍灯已关闭 · L0）'
                      : '陌生曲盲测放 Drop 终考（视觉节拍灯已关闭 · L0）')}
                </h2>
                <p>
                  {stage === 'practice' &&
                    (activeSkill === 'DJ-1.1'
                      ? '前 4 拍热身听准速度，随后跟着每一拍稳定敲击 空格键 / 大按键（共 6 小节）。'
                      : '第 1 小节先数清 1-2-3-4，从第 2 小节起每个「第 1 拍」果断按下空格轰出 Bass Drop！')}
                  {stage === 'corrective' &&
                    '针对检测到的错因切换训练方法：放慢至 110 BPM，支持一键静音高频/军鼓只听底鼓，重塑听觉锚点。'}
                  {stage === 'transfer' &&
                    '真实 DJ 能力必须在没练过的曲目和无辅助提示下稳定复现。通过本测试即正式通关并排入间隔复测！'}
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

            {/* Tactile Hardware Pad */}
            <div className="hardware-stage">
              <div className="beat-leds" aria-label="小节节拍灯">
                {[1, 2, 3, 4].map((b) => (
                  <div
                    key={b}
                    className={`beat-led ${b === 1 ? 'downbeat' : ''} ${
                      showVisualLeds && isPlaying && visualBeat === b ? 'active' : ''
                    } ${!showVisualLeds ? 'blind-hidden' : ''}`}
                  >
                    {showVisualLeds ? b : '·'}
                  </div>
                ))}
                <span className="mono" style={{ fontSize: 12, color: 'var(--ink-muted)', marginLeft: 8 }}>
                  {isPlaying
                    ? showVisualLeds
                      ? `小节 ${visualBar}/${totalBars}`
                      : '盲测进行中（已隐藏视觉提示）'
                    : '就绪'}
                </span>
              </div>

              <button
                id="btn-main-pad"
                type="button"
                className={`tactile-pad ${activeSkill === 'DJ-1.2' ? 'drop-mode' : ''} ${
                  padPressed ? 'pressed' : ''
                }`}
                onPointerDown={(e) => {
                  if (isPlaying) {
                    handlePadAction(e.timeStamp);
                  } else {
                    void startDrill(stage);
                  }
                }}
              >
                <span className="tactile-pad-label">
                  {!isPlaying
                    ? activeSkill === 'DJ-1.1'
                      ? '▶ 开始跟拍训练'
                      : '▶ 开始：踩第 1 拍放 Drop'
                    : activeSkill === 'DJ-1.1'
                      ? 'TAP BEAT · 敲击空格'
                      : 'LAUNCH DROP · 踩第 1 拍轰出低音'}
                </span>
                <span className="tactile-pad-hint mono">
                  {!isPlaying
                    ? '点击开始后，可直接敲击键盘 空格键 (Space) 获得最低输入延迟'
                    : activeSkill === 'DJ-1.1'
                      ? `前 4 拍热身 · 已采集 ${tapCounter} 次敲击`
                      : liveDropStatus || `第 1 小节数清 1-2-3-4，随后每小节第 1 拍果断按空格（已触发 ${tapCounter} 次）`}
                </span>
              </button>

              <div className="row-actions">
                {isPlaying ? (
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

            {/* Step 6-7 Objective Diagnosis & Three-Part Feedback Card */}
            {lastOutcome && !isPlaying && (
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
                    <div className="metric-label">去偏置稳定度 SD (越小越稳)</div>
                    <div
                      className={`metric-value ${
                        (lastOutcome.metrics.timingSdMs ?? 999) <= 35 ? 'ok' : 'bad'
                      }`}
                    >
                      {lastOutcome.metrics.timingSdMs ?? '—'} ms
                    </div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">平均抢/拖拍偏移 (Mean)</div>
                    <div className="metric-value">
                      {(lastOutcome.metrics.meanAsynchronyMs ?? 0) > 0 ? '+' : ''}
                      {lastOutcome.metrics.meanAsynchronyMs ?? '—'} ms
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
                      <div
                        className={`metric-value ${
                          (lastOutcome.metrics.maxErrorMs ?? 999) <= 80 ? 'ok' : 'warn'
                        }`}
                      >
                        {lastOutcome.metrics.maxErrorMs ?? '—'} ms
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
                  <div className="coach-row">
                    <strong>目标标准 (Feed Up)：</strong>
                    <span>{lastOutcome.feedback.feedUp}</span>
                  </div>
                  <div className="coach-row">
                    <strong>客观诊断 (Feed Back)：</strong>
                    <span>{lastOutcome.feedback.feedBack}</span>
                  </div>
                  <div className="coach-row">
                    <strong>下一步行动 (Feed Forward)：</strong>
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
                        解锁并进入第二关：DJ-1.2 踩第 1 拍放 Drop →
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
