import { useCallback, useEffect, useRef, useState } from 'react';
import { synthEngine } from '../audio/synthEngine';
import { BPM_COMPARE_BANK, EAR_JUDGE_BANK } from '../data/curriculumBank';
import { evaluateBpmCompare, type EvaluationOutcome } from '../engine/scoring';
import { arePrerequisitesMastered } from '../storage/db';
import type { AttemptRecord, RawTelemetryEvent, SessionContext, SkillId, SkillProfile } from '../types';
import { Level1AudioLab } from './Level1AudioLab';
import { StepSequencerTrainer } from './StepSequencerTrainer';

export type LunchSubMode = 'ear_judge' | 'bpm_compare' | 'dj_1_4' | 'dj_1_5' | 'mp_1_1';

interface LunchBreakTrainerProps {
  skills: SkillProfile[];
  initialSubMode?: LunchSubMode;
  bpmOnlyMode?: boolean;
  sessionContextOverride?: SessionContext;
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
  stopSignalRef,
  onRecordAttempt,
  onNavigateSkill,
}: LunchBreakTrainerProps) {
  const [subMode, setSubMode] = useState<LunchSubMode>(bpmOnlyMode ? 'bpm_compare' : initialSubMode);
  const childStopRef = useRef<(() => void) | null>(null);

  // Ear Judge state (5 quick Bluetooth-safe questions)
  const [ejIdx, setEjIdx] = useState(0);
  const [ejPlaying, setEjPlaying] = useState(false);
  const [ejChoice, setEjChoice] = useState<string | null>(null);
  const [ejScore, setEjScore] = useState(0);
  const [ejFinished, setEjFinished] = useState(false);

  // DJ-1.3 BPM Compare state (10 questions incl. ±2 BPM, shuffled on retry, formally counted!)
  const [bpmQueue, setBpmQueue] = useState(() => [...BPM_COMPARE_BANK]);
  const [bpmIdx, setBpmIdx] = useState(0);
  const [bpmPlayingWhich, setBpmPlayingWhich] = useState<'A' | 'B' | null>(null);
  const [bpmAnswers, setBpmAnswers] = useState<Array<{ questionId: string; choice: 'slower' | 'same' | 'faster' }>>([]);
  const [bpmRevealedChoice, setBpmRevealedChoice] = useState<'slower' | 'same' | 'faster' | null>(null);
  const [bpmOutcome, setBpmOutcome] = useState<EvaluationOutcome | null>(null);
  const [bpmStartedMs, setBpmStartedMs] = useState<number>(() => Date.now());
  const [bpmSubmitting, setBpmSubmitting] = useState(false);

  const skill13 = skills.find((s) => s.skillId === 'DJ-1.3')!;
  const skill14 = skills.find((s) => s.skillId === 'DJ-1.4')!;
  const skill15 = skills.find((s) => s.skillId === 'DJ-1.5')!;
  const skillMp = skills.find((s) => s.skillId === 'MP-1.1')!;

  const stopAudio = useCallback(() => {
    childStopRef.current?.();
    synthEngine.stopAll();
    setEjPlaying(false);
    setBpmPlayingWhich(null);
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

  // ==================== DJ-1.3 BPM Compare Handlers ====================

  const playBpmSide = async (side: 'A' | 'B') => {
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
      bars: 2,
      hiHatDenseOverride,
      onComplete: () => setBpmPlayingWhich(null),
    });
  };

  const selectBpmChoice = (choice: 'slower' | 'same' | 'faster') => {
    if (bpmRevealedChoice) return;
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
    stopAudio();
    setBpmQueue(shuffleArray(BPM_COMPARE_BANK));
    setBpmIdx(0);
    setBpmAnswers([]);
    setBpmRevealedChoice(null);
    setBpmOutcome(null);
    setBpmStartedMs(Date.now());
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
              MP-1.1 16-Step 鼓机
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

      {/* Sub-mode 2: DJ-1.3 BPM Blind Compare */}
      {activeMode === 'bpm_compare' && (
        <section className="deck-panel">
          {!bpmOutcome ? (
            <>
              <div className="panel-header">
                <div>
                  <h2>
                    DJ-1.3 BPM 盲听对比 · 第 {bpmIdx + 1} / {bpmQueue.length} 题
                  </h2>
                  <p>
                    隐藏所有速度数字：先听 <strong>A 参照轨</strong>，再听 <strong>B 目标轨</strong>，判断 B 的真实速度（注意别被密集 Hi-Hat 骗了！）。
                  </p>
                </div>
                <span className="mono" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  风格：{currentBpmQ.style === 'dnb_2step' ? 'Drum & Bass' : currentBpmQ.style === 'techno' ? 'Techno' : '4/4 Foundation'}
                </span>
              </div>

              <div className="demo-row">
                <div className="demo-box">
                  <h3>A · 参照轨 (Reference)</h3>
                  <p>先听 2 小节建立点头脉动</p>
                  <button
                    id="btn-play-bpm-a"
                    type="button"
                    className={`btn ${bpmPlayingWhich === 'A' ? 'btn-primary' : ''}`}
                    onClick={() => void playBpmSide('A')}
                  >
                    {bpmPlayingWhich === 'A' ? '▶ A 轨播放中...' : '▶ 听 A 轨'}
                  </button>
                </div>

                <div className="demo-box">
                  <h3>B · 目标轨 (Target)</h3>
                  <p>紧接着听 B 轨，感受底鼓快慢</p>
                  <button
                    id="btn-play-bpm-b"
                    type="button"
                    className={`btn ${bpmPlayingWhich === 'B' ? 'btn-primary' : ''}`}
                    onClick={() => void playBpmSide('B')}
                  >
                    {bpmPlayingWhich === 'B' ? '▶ B 轨播放中...' : '▶ 听 B 轨'}
                  </button>
                </div>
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
                      id="btn-next-bpm"
                      type="button"
                      className="btn btn-primary"
                      disabled={bpmSubmitting}
                      onClick={() => void nextBpmQ()}
                    >
                      {bpmIdx + 1 < bpmQueue.length ? '下一题 →' : '提交并计入 DJ-1.3 能力档案'}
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
                  <div className="metric-value ok">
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
                  <button type="button" className="btn btn-primary" onClick={restartBpm}>
                    洗牌再挑战一轮 DJ-1.3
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
          stopSignalRef={childStopRef}
          onRecordAttempt={onRecordAttempt}
        />
      )}
    </div>
  );
}
