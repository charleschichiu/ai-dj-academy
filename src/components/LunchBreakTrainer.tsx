import { useCallback, useEffect, useRef, useState } from 'react';
import { synthEngine } from '../audio/synthEngine';
import {
  BPM_COMPARE_BANK,
  BPM_RAMP_BANK,
  BPM_TRAP_CORRECTIVE_BANK,
  EAR_JUDGE_BANK,
} from '../data/curriculumBank';
import { evaluateBpmCompare, type EvaluationOutcome } from '../engine/scoring';
import { arePrerequisitesMastered } from '../storage/db';
import type { AttemptRecord, RawTelemetryEvent, SessionContext, SkillId, SkillProfile } from '../types';
import { Level1AudioLab } from './Level1AudioLab';
import { StepSequencerTrainer } from './StepSequencerTrainer';

export type LunchSubMode = 'ear_judge' | 'bpm_compare' | 'dj_1_4' | 'dj_1_5' | 'mp_1_1';
type BpmStage = 'demo' | 'ramp' | 'exam' | 'corrective';

interface LunchBreakTrainerProps {
  skills: SkillProfile[];
  initialSubMode?: LunchSubMode;
  bpmOnlyMode?: boolean;
  sessionContextOverride?: SessionContext;
  modalOpen?: boolean;
  stopSignalRef?: React.MutableRefObject<(() => void) | null>;
  onRecordAttempt: (attempt: AttemptRecord) => Promise<void>;
  onNavigateSkill?: (target: SkillId) => void;
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function LunchBreakTrainer({
  skills,
  initialSubMode = 'ear_judge',
  bpmOnlyMode = false,
  sessionContextOverride = 'lunch_quick',
  modalOpen = false,
  stopSignalRef,
  onRecordAttempt,
  onNavigateSkill,
}: LunchBreakTrainerProps) {
  const [subMode, setSubMode] = useState<LunchSubMode>(bpmOnlyMode ? 'bpm_compare' : initialSubMode);
  const childStopRef = useRef<(() => void) | null>(null);

  const skill13 = skills.find((s) => s.skillId === 'DJ-1.3')!;
  const skill14 = skills.find((s) => s.skillId === 'DJ-1.4')!;
  const skill15 = skills.find((s) => s.skillId === 'DJ-1.5')!;
  const skillMp = skills.find((s) => s.skillId === 'MP-1.1')!;

  // Ear Judge state (5 quick Bluetooth-safe questions)
  const [ejIdx, setEjIdx] = useState(0);
  const [ejPlaying, setEjPlaying] = useState(false);
  const [ejChoice, setEjChoice] = useState<string | null>(null);
  const [ejScore, setEjScore] = useState(0);
  const [ejFinished, setEjFinished] = useState(false);

  // DJ-1.3 9-Step 3-Stage state: Demo -> Guided Ramp (6) -> Blind Exam (10) + Corrective (4)
  const [bpmStage, setBpmStage] = useState<BpmStage>(() =>
    skill13.status === 'mastered' ? 'exam' : 'demo'
  );
  const [bpmDemoTag, setBpmDemoTag] = useState<string | null>(null);
  const [bpmDemoPhase, setBpmDemoPhase] = useState<'A' | 'B' | null>(null);
  const [bpmQueue, setBpmQueue] = useState(() => [...BPM_COMPARE_BANK]);
  const [bpmIdx, setBpmIdx] = useState(0);
  const [bpmPlayingWhich, setBpmPlayingWhich] = useState<'A' | 'B' | 'AB_A' | 'AB_B' | 'SOLO_A' | 'SOLO_B' | null>(null);
  const [bpmAnswers, setBpmAnswers] = useState<Array<{ questionId: string; choice: 'slower' | 'same' | 'faster' }>>([]);
  const [bpmRevealedChoice, setBpmRevealedChoice] = useState<'slower' | 'same' | 'faster' | null>(null);
  const [bpmOutcome, setBpmOutcome] = useState<EvaluationOutcome | null>(null);
  const [bpmPracticeSummary, setBpmPracticeSummary] = useState<{ correct: number; total: number; stage: 'ramp' | 'corrective' } | null>(null);
  const [bpmStartedMs, setBpmStartedMs] = useState<number>(() => Date.now());
  const [bpmSubmitting, setBpmSubmitting] = useState(false);

  const stopAudio = useCallback(() => {
    childStopRef.current?.();
    synthEngine.stopAll();
    setEjPlaying(false);
    setBpmPlayingWhich(null);
    setBpmDemoTag(null);
    setBpmDemoPhase(null);
  }, []);

  useEffect(() => {
    if (stopSignalRef) stopSignalRef.current = stopAudio;
    return () => {
      if (stopSignalRef) stopSignalRef.current = null;
      synthEngine.stopAll();
    };
  }, [stopAudio, stopSignalRef]);

  const currentEj = EAR_JUDGE_BANK[ejIdx];
  const currentBpmQ = bpmQueue[bpmIdx];

  // ==================== Ear Judge Handlers ====================

  const playEj = async () => {
    await synthEngine.unlock();
    stopAudio();
    setEjPlaying(true);
    synthEngine.playEarJudgeQuestion(currentEj, () => setEjPlaying(false));
  };

  const selectEjOption = (val: string) => {
    if (ejChoice) return;
    stopAudio();
    setEjChoice(val);
    if (val === currentEj.correctValue) {
      setEjScore((s) => s + 1);
    }
  };

  const nextEj = () => {
    stopAudio();
    if (ejIdx + 1 < EAR_JUDGE_BANK.length) {
      setEjIdx((i) => i + 1);
      setEjChoice(null);
    } else {
      setEjFinished(true);
    }
  };

  const restartEj = () => {
    stopAudio();
    setEjIdx(0);
    setEjChoice(null);
    setEjScore(0);
    setEjFinished(false);
  };

  // ==================== DJ-1.3 BPM Compare Handlers (9-Step + Seamless A->B) ====================

  const startBpmStage = (nextStage: BpmStage, shuffleExam = false) => {
    stopAudio();
    setBpmStage(nextStage);
    setBpmIdx(0);
    setBpmAnswers([]);
    setBpmRevealedChoice(null);
    setBpmOutcome(null);
    setBpmPracticeSummary(null);
    setBpmStartedMs(Date.now());
    if (nextStage === 'ramp') {
      setBpmQueue([...BPM_RAMP_BANK]);
    } else if (nextStage === 'corrective') {
      setBpmQueue([...BPM_TRAP_CORRECTIVE_BANK]);
    } else if (nextStage === 'exam') {
      setBpmQueue(shuffleExam ? shuffleArray(BPM_COMPARE_BANK) : [...BPM_COMPARE_BANK]);
    }
  };

  const playBpmDemo = async (
    tag: string,
    opts: { style: 'four_on_floor' | 'techno' | 'dnb_2step'; bpmA: number; bpmB: number; hiHatTrap?: boolean; soloKick?: boolean }
  ) => {
    await synthEngine.unlock();
    stopAudio();
    setBpmDemoTag(tag);
    synthEngine.playBpmABSequence({
      ...opts,
      barsPerSide: 2,
      onPhase: (phase) => {
        setBpmDemoPhase(phase);
        if (phase === null) setBpmDemoTag(null);
      },
    });
  };

  const playBpmAB = async (soloKick = false) => {
    if (!currentBpmQ) return;
    await synthEngine.unlock();
    stopAudio();
    synthEngine.playBpmABSequence({
      style: currentBpmQ.style,
      bpmA: currentBpmQ.bpmA,
      bpmB: currentBpmQ.bpmB,
      hiHatTrap: currentBpmQ.hiHatTrap,
      soloKick,
      barsPerSide: 2,
      onPhase: (phase) => {
        if (!phase) setBpmPlayingWhich(null);
        else if (soloKick) setBpmPlayingWhich(phase === 'A' ? 'SOLO_A' : 'SOLO_B');
        else setBpmPlayingWhich(phase === 'A' ? 'AB_A' : 'AB_B');
      },
    });
  };

  const playBpmSide = async (side: 'A' | 'B') => {
    if (!currentBpmQ) return;
    await synthEngine.unlock();
    stopAudio();
    setBpmPlayingWhich(side);
    const trackId =
      currentBpmQ.style === 'dnb_2step'
        ? 'dnb-172'
        : currentBpmQ.style === 'techno'
          ? 'techno-134'
          : 'pulse-124';
    const bpm = side === 'A' ? currentBpmQ.bpmA : currentBpmQ.bpmB;
    const hiHatDenseOverride = side === 'B' && currentBpmQ.hiHatTrap;

    synthEngine.startTrack({
      trackId,
      bpmOverride: bpm,
      bars: 4,
      hiHatDenseOverride,
      onComplete: () => setBpmPlayingWhich(null),
    });
  };

  const selectBpmChoice = (choice: 'slower' | 'same' | 'faster') => {
    if (bpmRevealedChoice || !currentBpmQ) return;
    stopAudio();
    setBpmRevealedChoice(choice);
    setBpmAnswers((prev) => [...prev, { questionId: currentBpmQ.id, choice }]);
  };

  const nextBpmQ = async () => {
    if (bpmSubmitting) return;
    stopAudio();
    if (bpmIdx + 1 < bpmQueue.length) {
      setBpmIdx((i) => i + 1);
      setBpmRevealedChoice(null);
      return;
    }

    // Practice Ramp or Corrective Micro-Drill: show coaching summary without polluting formal exam stats
    if (bpmStage === 'ramp' || bpmStage === 'corrective') {
      const correct = bpmQueue.filter((q) => {
        const ans = bpmAnswers.find((a) => a.questionId === q.id);
        return ans?.choice === q.correctAnswer;
      }).length;
      setBpmPracticeSummary({ correct, total: bpmQueue.length, stage: bpmStage });
      return;
    }

    setBpmSubmitting(true);
    try {
      const outcome = evaluateBpmCompare(bpmQueue, bpmAnswers);
      setBpmOutcome(outcome);

      const rawEvents: RawTelemetryEvent[] = bpmAnswers.map((a, idx) => ({
        tAudio: idx,
        type: 'ear_choice',
        meta: `${a.questionId}:${a.choice}`,
      }));

      const elapsedSec = Math.max(5, Math.round((Date.now() - bpmStartedMs) / 1000));
      const attempt: AttemptRecord = {
        attemptId: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        skillId: 'DJ-1.3',
        sessionContext: sessionContextOverride,
        countedForMastery: true,
        lessonStep: 'transfer_test',
        scaffoldLevel: 'L0_blind',
        trackId: 'techno-134',
        isUnseenTrack: true,
        trackBpm: 134,
        calibrationId: 'bluetooth_immune',
        startedAt: new Date(bpmStartedMs).toISOString(),
        durationSec: elapsedSec,
        rawEvents,
        metrics: outcome.metrics,
        passed: outcome.passed,
        detectedErrorCodes: outcome.detectedErrorCodes,
        recommendedCorrective: outcome.feedback.correctiveAction?.id,
      };
      await onRecordAttempt(attempt);
    } finally {
      setBpmSubmitting(false);
    }
  };

  const restartBpm = () => {
    startBpmStage('exam', true);
  };

  const activeMode = bpmOnlyMode ? 'bpm_compare' : subMode;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {!bpmOnlyMode && (
        <>
          <div className="notice-strip emerald">
            <span>
              <strong>午休轻练模式（100% 蓝牙 Beats 延迟免疫）</strong>：无需延迟校准、纯鼠标轻点不吵同事。
              全部 B 档听觉课与 16-Step 鼓机都在这里随时开玩！
            </span>
          </div>

          <div className="subskill-strip" role="tablist" aria-label="午休蓝牙安全任务池">
            <button
              id="tab-ear-judge"
              type="button"
              role="tab"
              aria-selected={activeMode === 'ear_judge'}
              className={`subskill-pill ${activeMode === 'ear_judge' ? 'active' : ''}`}
              onClick={() => {
                stopAudio();
                setSubMode('ear_judge');
              }}
            >
              <span className="pill-dot" />
              耳朵裁判（热身 5 题）
            </button>
            <button
              id="tab-dj-1-3"
              type="button"
              role="tab"
              aria-selected={activeMode === 'bpm_compare'}
              className={`subskill-pill ${skill13.status === 'mastered' ? 'mastered' : ''} ${activeMode === 'bpm_compare' ? 'active' : ''}`}
              onClick={() => {
                stopAudio();
                setSubMode('bpm_compare');
              }}
            >
              <span className="pill-dot" />
              DJ-1.3 BPM 盲听
            </button>
            <button
              id="tab-lunch-dj-1-4"
              type="button"
              role="tab"
              aria-selected={activeMode === 'dj_1_4'}
              className={`subskill-pill ${skill14.status === 'mastered' ? 'mastered' : ''} ${activeMode === 'dj_1_4' ? 'active' : ''}`}
              onClick={() => {
                stopAudio();
                setSubMode('dj_1_4');
              }}
            >
              <span className="pill-dot" />
              DJ-1.4 乐句与段落
            </button>
            <button
              id="tab-lunch-dj-1-5"
              type="button"
              role="tab"
              aria-selected={activeMode === 'dj_1_5'}
              className={`subskill-pill ${skill15.status === 'mastered' ? 'mastered' : ''} ${activeMode === 'dj_1_5' ? 'active' : ''}`}
              onClick={() => {
                stopAudio();
                setSubMode('dj_1_5');
              }}
            >
              <span className="pill-dot" />
              DJ-1.5 频段与冲突
            </button>
            <button
              id="tab-lunch-mp-1-1"
              type="button"
              role="tab"
              aria-selected={activeMode === 'mp_1_1'}
              className={`subskill-pill ${skillMp.status === 'mastered' ? 'mastered' : ''} ${activeMode === 'mp_1_1' ? 'active' : ''}`}
              onClick={() => {
                stopAudio();
                setSubMode('mp_1_1');
              }}
            >
              <span className="pill-dot" />
              MP-1.1a 基础鼓机
            </button>
          </div>
        </>
      )}

      {/* Sub-mode 1: Ear Judge */}
      {activeMode === 'ear_judge' && (
        <section className="deck-panel">
          {!ejFinished ? (
            <>
              <div className="panel-header">
                <div>
                  <h2>
                    耳朵裁判 · 第 {ejIdx + 1} / {EAR_JUDGE_BANK.length} 题
                  </h2>
                  <p>{currentEj.prompt}</p>
                </div>
                <span className="mono" style={{ fontSize: 13, color: 'var(--amber)' }}>
                  当前答对：{ejScore} / {ejIdx + (ejChoice ? 1 : 0)}
                </span>
              </div>

              <div className="row-actions" style={{ marginBottom: 18 }}>
                <button id="btn-play-ej" type="button" className="btn btn-primary" onClick={() => void playEj()}>
                  {ejPlaying ? '▶ 播放示范片段中...' : '▶ 播放本题目音频片段'}
                </button>
                {ejPlaying && (
                  <button type="button" className="btn btn-ghost" onClick={stopAudio}>
                    停止
                  </button>
                )}
              </div>

              <div className="choice-list">
                {currentEj.options.map((opt) => {
                  let cls = 'choice-btn';
                  if (ejChoice) {
                    if (opt.value === currentEj.correctValue) cls += ' correct';
                    else if (opt.value === ejChoice) cls += ' wrong';
                  }
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className={cls}
                      disabled={Boolean(ejChoice)}
                      onClick={() => selectEjOption(opt.value)}
                    >
                      <span>{opt.label}</span>
                      {ejChoice && opt.value === currentEj.correctValue && (
                        <span className="mono" style={{ color: 'var(--emerald)' }}>
                          正确答案
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {ejChoice && (
                <div className={`coach-card ${ejChoice === currentEj.correctValue ? 'pass' : 'fail'}`} style={{ marginTop: 16 }}>
                  <div className="coach-row">
                    <strong>{ejChoice === currentEj.correctValue ? '听得很准！' : '差一点：'}</strong>
                    <span>{currentEj.explanation}</span>
                  </div>
                  <div className="row-actions">
                    <button id="btn-next-ej" type="button" className="btn btn-primary" onClick={nextEj}>
                      {ejIdx + 1 < EAR_JUDGE_BANK.length ? '下一题 →' : '查看本组总结'}
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="coach-card pass">
              <h2 style={{ margin: 0 }}>午休耳朵热身完成：{ejScore} / {EAR_JUDGE_BANK.length} 题正确</h2>
              <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>
                耳朵已经进入状态！继续顺手刷完 <strong>DJ-1.3 BPM 盲听</strong> 或 <strong>DJ-1.4 / 1.5</strong>，收尾 Level 1。
              </p>
              <div className="row-actions">
                <button type="button" className="btn btn-primary" onClick={() => setSubMode('bpm_compare')}>
                  继续挑战：DJ-1.3 BPM 盲听 →
                </button>
                <button type="button" className="btn btn-ghost" onClick={restartEj}>
                  再练一组
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Sub-mode 2: DJ-1.3 BPM Blind Compare (9-Step 3-Stage + Seamless A->B) */}
      {activeMode === 'bpm_compare' && (
        <section className="deck-panel">
          <div className="panel-header">
            <div>
              <h2>
                DJ-1.3 BPM 速度盲听对比
                {bpmStage === 'demo' && ' · ① 示范与破除错觉'}
                {bpmStage === 'ramp' && ` · ② 阶梯热身（第 ${bpmIdx + 1} / ${bpmQueue.length} 题）`}
                {bpmStage === 'corrective' && ` · 专项纠错：高频陷阱破冰（第 ${bpmIdx + 1} / ${bpmQueue.length} 题）`}
                {bpmStage === 'exam' && !bpmOutcome && ` · ③ 正式盲听考（第 ${bpmIdx + 1} / ${bpmQueue.length} 题）`}
              </h2>
              <p>
                {bpmStage === 'demo'
                  ? '为什么人耳容易把密集踩镲听成“更快”？先听 3 组无缝 A→B 对比，再用“纯底鼓验证”拆穿高频错觉。'
                  : '优先点「A → B 无缝连播」零间隔切换对比！别听上方嘶嘶的 Hi-Hat，死死咬住底鼓（或 DnB 第 2/4 拍军鼓）的脉冲间隔。'}
              </p>
            </div>
            <div className="row-actions">
              <span className={`status-tag ${skill13.status}`}>
                稳固度 {Math.min(skill13.stablePassCount ?? 0, 3)}/3
              </span>
            </div>
          </div>

          <div className="subskill-strip" style={{ marginBottom: 16 }}>
            <button
              id="btn-bpm-stage-demo"
              type="button"
              className={`subskill-pill ${bpmStage === 'demo' ? 'active' : ''}`}
              onClick={() => startBpmStage('demo')}
            >
              1. 破除错觉示范
            </button>
            <button
              id="btn-bpm-stage-ramp"
              type="button"
              className={`subskill-pill ${bpmStage === 'ramp' ? 'active' : ''}`}
              onClick={() => startBpmStage('ramp')}
            >
              2. 阶梯热身 (6 题 · ±10→±4)
            </button>
            <button
              id="btn-bpm-stage-exam"
              type="button"
              className={`subskill-pill ${bpmStage === 'exam' ? 'active' : ''}`}
              onClick={() => startBpmStage('exam', false)}
            >
              3. 正式盲听考 (10 题 · ≥90%)
            </button>
            {bpmStage === 'corrective' && (
              <span className="status-tag corrective">专项纠错中</span>
            )}
          </div>

          {bpmStage === 'demo' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="demo-row">
                <div className="demo-box">
                  <h3>真加速（124 → 134 BPM · +10）</h3>
                  <p>2 小节 A 无缝切入 2 小节 B，感受底鼓推背感。</p>
                  <button
                    type="button"
                    className={`btn ${bpmDemoTag === 'fast' ? 'btn-primary' : ''}`}
                    onClick={() =>
                      void playBpmDemo('fast', { style: 'four_on_floor', bpmA: 124, bpmB: 134 })
                    }
                  >
                    {bpmDemoTag === 'fast' ? `▶ 播放中（${bpmDemoPhase ?? 'A'} 轨）` : '▶ 听 A → B 真加速'}
                  </button>
                </div>

                <div className="demo-box">
                  <h3>真减速（136 → 126 BPM · -10）</h3>
                  <p>无缝切入 B 轨瞬间，感受每拍空间拉宽放松。</p>
                  <button
                    type="button"
                    className={`btn ${bpmDemoTag === 'slow' ? 'btn-primary' : ''}`}
                    onClick={() =>
                      void playBpmDemo('slow', { style: 'techno', bpmA: 136, bpmB: 126 })
                    }
                  >
                    {bpmDemoTag === 'slow' ? `▶ 播放中（${bpmDemoPhase ?? 'A'} 轨）` : '▶ 听 A → B 真减速'}
                  </button>
                </div>
              </div>

              <div className="demo-box" style={{ borderColor: 'var(--amber)' }}>
                <h3>⚠️ 高频密度陷阱（同速 130 → 130 BPM + 密集 16 分 Hi-Hat）</h3>
                <p>
                  很多新手听到 B 轨高频“嘶嘶嘶”变密就误判为更快。先听完整版，再点右侧<strong>「静音 Hi-Hat 只听底鼓」</strong>亲耳验证两轨完全同速！
                </p>
                <div className="row-actions">
                  <button
                    id="btn-demo-hihat-trap"
                    type="button"
                    className={`btn ${bpmDemoTag === 'trap_full' ? 'btn-primary' : ''}`}
                    onClick={() =>
                      void playBpmDemo('trap_full', {
                        style: 'techno',
                        bpmA: 130,
                        bpmB: 130,
                        hiHatTrap: true,
                        soloKick: false,
                      })
                    }
                  >
                    {bpmDemoTag === 'trap_full'
                      ? `▶ 完整版（${bpmDemoPhase ?? 'A'} 轨）`
                      : '▶ 听完整版（含高频陷阱）'}
                  </button>
                  <button
                    id="btn-demo-hihat-solo"
                    type="button"
                    className={`btn ${bpmDemoTag === 'trap_solo' ? 'btn-emerald' : ''}`}
                    onClick={() =>
                      void playBpmDemo('trap_solo', {
                        style: 'techno',
                        bpmA: 130,
                        bpmB: 130,
                        hiHatTrap: true,
                        soloKick: true,
                      })
                    }
                  >
                    {bpmDemoTag === 'trap_solo'
                      ? `▶ 纯底鼓（${bpmDemoPhase ?? 'A'} 轨）`
                      : '🎧 静音 Hi-Hat 只听底鼓（验证同速）'}
                  </button>
                  {bpmDemoTag && (
                    <button type="button" className="btn btn-ghost" onClick={stopAudio}>
                      停止
                    </button>
                  )}
                </div>
              </div>

              <div className="row-actions">
                <button
                  id="btn-start-bpm-ramp"
                  type="button"
                  className="btn btn-primary"
                  onClick={() => startBpmStage('ramp')}
                >
                  下一步：进入 6 题阶梯热身（±10 → ±4 BPM） →
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => startBpmStage('exam', false)}
                >
                  直接进入正式 10 题盲听考 →
                </button>
              </div>
            </div>
          ) : bpmPracticeSummary ? (
            <div className="coach-card pass">
              <h2 style={{ margin: 0 }}>
                {bpmPracticeSummary.stage === 'corrective' ? '高频陷阱专项破冰完成' : '阶梯热身完成'}：
                {bpmPracticeSummary.correct} / {bpmPracticeSummary.total} 题正确
              </h2>
              <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>
                耳朵已经校准到“只盯底鼓/2-4 拍军鼓、屏蔽高频踩镲”的状态！现在直接用「A → B 无缝连播」拿下正式 10 题盲听考（不降标，≥ 90% 通关）。
              </p>
              <div className="row-actions">
                <button
                  type="button"
                  className="btn btn-emerald"
                  onClick={() => startBpmStage('exam', false)}
                >
                  立即挑战：正式 10 题盲听考 (DJ-1.3) →
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => startBpmStage(bpmPracticeSummary.stage)}
                >
                  再练一遍本组热身
                </button>
              </div>
            </div>
          ) : !bpmOutcome ? (
            <>
              <div className="notice-strip" style={{ marginBottom: 14 }}>
                <span className="mono">
                  风格：{currentBpmQ.style === 'dnb_2step' ? 'Drum & Bass（盯紧 2/4 拍 Snare）' : currentBpmQ.style === 'techno' ? 'Techno（盯紧 4/4 底鼓 Kick）' : '4/4 Foundation（盯紧底鼓 Kick）'}
                </span>
                {bpmPlayingWhich && (
                  <span className="mono" style={{ color: 'var(--amber)', fontWeight: 700 }}>
                    {bpmPlayingWhich === 'AB_A' && '▶ 正在播 A 参照轨（即将无缝切入 B）...'}
                    {bpmPlayingWhich === 'AB_B' && '▶ 已无缝切入 B 目标轨（感受快/慢）!'}
                    {bpmPlayingWhich === 'SOLO_A' && '🎧 纯底鼓核验 · A 轨'}
                    {bpmPlayingWhich === 'SOLO_B' && '🎧 纯底鼓核验 · B 轨'}
                    {bpmPlayingWhich === 'A' && '▶ 单听 A 轨（4 小节）...'}
                    {bpmPlayingWhich === 'B' && '▶ 单听 B 轨（4 小节）...'}
                  </span>
                )}
              </div>

              <div className="row-actions" style={{ marginBottom: 14 }}>
                <button
                  id="btn-play-bpm-ab"
                  type="button"
                  className={`btn ${bpmPlayingWhich === 'AB_A' || bpmPlayingWhich === 'AB_B' ? 'btn-emerald' : 'btn-primary'}`}
                  onClick={() => void playBpmAB(false)}
                >
                  {bpmPlayingWhich === 'AB_A'
                    ? '▶ A → B 连播中（当前：A 参照轨）'
                    : bpmPlayingWhich === 'AB_B'
                      ? '▶ A → B 连播中（当前：B 目标轨！）'
                      : '▶ A → B 无缝连播对比（零间隔 · 推荐）'}
                </button>
                <button
                  id="btn-play-bpm-a"
                  type="button"
                  className={`btn ${bpmPlayingWhich === 'A' ? 'btn-primary' : ''}`}
                  onClick={() => void playBpmSide('A')}
                >
                  {bpmPlayingWhich === 'A' ? '▶ A 轨播放中...' : '单听 A（4 小节）'}
                </button>
                <button
                  id="btn-play-bpm-b"
                  type="button"
                  className={`btn ${bpmPlayingWhich === 'B' ? 'btn-primary' : ''}`}
                  onClick={() => void playBpmSide('B')}
                >
                  {bpmPlayingWhich === 'B' ? '▶ B 轨播放中...' : '单听 B（4 小节）'}
                </button>
                {bpmPlayingWhich && (
                  <button type="button" className="btn btn-ghost" onClick={stopAudio}>
                    停止
                  </button>
                )}
              </div>

              <div className="choice-list">
                {(
                  [
                    { value: 'slower', label: 'B 轨比 A 轨更慢 (Slower)' },
                    { value: 'same', label: '两轨速度完全相同 (Same BPM)' },
                    { value: 'faster', label: 'B 轨比 A 轨更快 (Faster)' },
                  ] as const
                ).map((opt) => {
                  let cls = 'choice-btn';
                  if (bpmRevealedChoice) {
                    if (opt.value === currentBpmQ.correctAnswer) cls += ' correct';
                    else if (opt.value === bpmRevealedChoice) cls += ' wrong';
                  }
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className={cls}
                      disabled={Boolean(bpmRevealedChoice)}
                      onClick={() => selectBpmChoice(opt.value)}
                    >
                      <span>{opt.label}</span>
                      {bpmRevealedChoice && opt.value === currentBpmQ.correctAnswer && (
                        <span className="mono" style={{ color: 'var(--emerald)' }}>
                          A: {currentBpmQ.bpmA} / B: {currentBpmQ.bpmB} BPM
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {bpmRevealedChoice && (
                <div
                  className={`coach-card ${bpmRevealedChoice === currentBpmQ.correctAnswer ? 'pass' : 'fail'}`}
                  style={{ marginTop: 16 }}
                >
                  <div className="coach-row">
                    <strong>解析：</strong>
                    <span>{currentBpmQ.explanation}</span>
                  </div>
                  <div className="row-actions">
                    <button
                      id="btn-verify-solo-kick"
                      type="button"
                      className={`btn ${bpmPlayingWhich === 'SOLO_A' || bpmPlayingWhich === 'SOLO_B' ? 'btn-emerald' : ''}`}
                      onClick={() => void playBpmAB(true)}
                    >
                      {bpmPlayingWhich === 'SOLO_A' || bpmPlayingWhich === 'SOLO_B'
                        ? `🎧 纯底鼓核验中（${bpmPlayingWhich === 'SOLO_A' ? 'A' : 'B'} 轨）`
                        : '🎧 静音 Hi-Hat，纯底鼓 A→B 核验'}
                    </button>
                    <button
                      id="btn-next-bpm"
                      type="button"
                      className="btn btn-primary"
                      disabled={bpmSubmitting}
                      onClick={() => void nextBpmQ()}
                    >
                      {bpmIdx + 1 < bpmQueue.length
                        ? '下一题 →'
                        : bpmStage === 'exam'
                          ? '提交并计入 DJ-1.3 能力档案'
                          : '查看本组热身总结'}
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div>
              <div className="metrics-grid">
                <div className="metric-box">
                  <div className="metric-label">DJ-1.3 听辨准确率 (目标 ≥90%)</div>
                  <div className={`metric-value ${bpmOutcome.passed ? 'ok' : 'bad'}`}>
                    {Math.round((bpmOutcome.metrics.accuracy ?? 0) * 100)}%
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">答对题数</div>
                  <div className={`metric-value ${bpmOutcome.passed ? 'ok' : 'bad'}`}>
                    {bpmOutcome.metrics.correctItems} / {bpmOutcome.metrics.totalItems}
                  </div>
                </div>
              </div>

              <div className={`coach-card ${bpmOutcome.passed ? 'pass' : 'fail'}`}>
                <div className="coach-row">
                  <strong>核心诊断：</strong>
                  <span>{bpmOutcome.feedback.feedBack}</span>
                </div>
                <div className="coach-row">
                  <strong>下一步行动：</strong>
                  <span>{bpmOutcome.feedback.feedForward}</span>
                </div>
                <div className="row-actions">
                  {!bpmOutcome.passed && bpmOutcome.detectedErrorCodes.includes('HIHAT_DENSITY_ILLUSION') && (
                    <button
                      id="btn-bpm-corrective-trap"
                      type="button"
                      className="btn btn-primary"
                      onClick={() => startBpmStage('corrective')}
                    >
                      启动「高频陷阱专项破冰」（4 题 · 含纯底鼓核验）
                    </button>
                  )}
                  {!bpmOutcome.passed && !bpmOutcome.detectedErrorCodes.includes('HIHAT_DENSITY_ILLUSION') && (
                    <button
                      id="btn-bpm-corrective-ramp"
                      type="button"
                      className="btn btn-primary"
                      onClick={() => startBpmStage('ramp')}
                    >
                      启动「阶梯方向锚定」（±10 → ±4 BPM · 6 题）
                    </button>
                  )}
                  <button type="button" className="btn btn-ghost" onClick={restartBpm}>
                    洗牌重考正式 10 题 DJ-1.3
                  </button>
                  {bpmOutcome.passed && onNavigateSkill && (
                    <button type="button" className="btn btn-emerald" onClick={() => onNavigateSkill('DJ-1.4')}>
                      进入下一关：DJ-1.4 乐句与段落 →
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {activeMode === 'dj_1_4' && (
        <Level1AudioLab
          key="lunch-1.4"
          skillId="DJ-1.4"
          skillProfile={skill14}
          prereqSatisfied={arePrerequisitesMastered(skills, 'DJ-1.4')}
          sessionContext={sessionContextOverride}
          stopSignalRef={childStopRef}
          onRecordAttempt={onRecordAttempt}
          onNavigateSkill={onNavigateSkill}
        />
      )}

      {activeMode === 'dj_1_5' && (
        <Level1AudioLab
          key="lunch-1.5"
          skillId="DJ-1.5"
          skillProfile={skill15}
          prereqSatisfied={arePrerequisitesMastered(skills, 'DJ-1.5')}
          sessionContext={sessionContextOverride}
          stopSignalRef={childStopRef}
          onRecordAttempt={onRecordAttempt}
          onNavigateSkill={onNavigateSkill}
        />
      )}

      {activeMode === 'mp_1_1' && (
        <StepSequencerTrainer
          skillProfile={skillMp}
          prereqSatisfied={arePrerequisitesMastered(skills, 'MP-1.1')}
          sessionContext={sessionContextOverride}
          modalOpen={modalOpen}
          stopSignalRef={childStopRef}
          onRecordAttempt={onRecordAttempt}
        />
      )}
    </div>
  );
}
