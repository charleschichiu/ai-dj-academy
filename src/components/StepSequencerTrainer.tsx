import { useCallback, useEffect, useRef, useState } from 'react';
import { synthEngine } from '../audio/synthEngine';
import { SEQUENCER_CHALLENGES } from '../data/curriculumBank';
import { evaluateStepSequencer, type EvaluationOutcome } from '../engine/scoring';
import type { AttemptRecord, SequencerPattern, SessionContext, SkillProfile, StepVelocity } from '../types';

interface StepSequencerTrainerProps {
  skillProfile: SkillProfile;
  prereqSatisfied: boolean;
  sessionContext: SessionContext;
  stopSignalRef?: React.MutableRefObject<(() => void) | null>;
  onRecordAttempt: (attempt: AttemptRecord) => Promise<void>;
}

const ROW_LABELS = ['Kick 底鼓', 'Snare 军鼓', 'Closed Hat', 'Open Hat'];

function makeEmptyGrid(): SequencerPattern {
  return Array.from({ length: 4 }, () => Array.from({ length: 16 }, () => 0 as StepVelocity));
}

function cloneGrid(g: SequencerPattern): SequencerPattern {
  return g.map((row) => [...row]);
}

const VEL_NAMES: Record<StepVelocity, string> = {
  0: '关',
  1: 'Ghost 轻',
  2: '标准',
  3: '重音',
};

export function StepSequencerTrainer({
  skillProfile,
  prereqSatisfied,
  sessionContext,
  stopSignalRef,
  onRecordAttempt,
}: StepSequencerTrainerProps) {
  const [mode, setMode] = useState<'free' | 'exam'>('free');
  const [bpm, setBpm] = useState(134);
  const [swingPct, setSwingPct] = useState(0);
  const [grid, setGrid] = useState<SequencerPattern>(() => cloneGrid(SEQUENCER_CHALLENGES[0].reference));
  const [playingId, setPlayingId] = useState<'user' | 'ref' | null>(null);
  const [activeStep, setActiveStep] = useState(-1);

  // Exam state: 2 ear-to-grid reconstructions + 2 authored grooves
  const [examStep, setExamStep] = useState<0 | 1 | 2 | 3>(0);
  const [savedRecon0, setSavedRecon0] = useState<SequencerPattern>(() => makeEmptyGrid());
  const [savedRecon1, setSavedRecon1] = useState<SequencerPattern>(() => makeEmptyGrid());
  const [savedTechno, setSavedTechno] = useState<SequencerPattern>(() => makeEmptyGrid());
  const [outcome, setOutcome] = useState<EvaluationOutcome | null>(null);
  const [startedMs, setStartedMs] = useState(() => Date.now());

  const gridRef = useRef(grid);
  const bpmRef = useRef(bpm);
  const swingRef = useRef(swingPct);
  useEffect(() => {
    gridRef.current = grid;
  }, [grid]);
  useEffect(() => {
    bpmRef.current = bpm;
  }, [bpm]);
  useEffect(() => {
    swingRef.current = swingPct;
  }, [swingPct]);

  const stopAudio = useCallback(() => {
    synthEngine.stopAll();
    setPlayingId(null);
    setActiveStep(-1);
  }, []);

  useEffect(() => {
    if (stopSignalRef) stopSignalRef.current = stopAudio;
    return () => {
      if (stopSignalRef) stopSignalRef.current = null;
      synthEngine.stopAll();
    };
  }, [stopAudio, stopSignalRef]);

  const startLoop = async (source: 'user' | 'ref') => {
    if (playingId === source) {
      stopAudio();
      return;
    }
    await synthEngine.unlock();
    stopAudio();
    setPlayingId(source);
    const refChallenge = examStep === 1 ? SEQUENCER_CHALLENGES[1] : SEQUENCER_CHALLENGES[0];
    synthEngine.startSequencerLoop({
      getGrid: () => (source === 'ref' ? refChallenge.reference : gridRef.current),
      getBpm: () => (source === 'ref' ? refChallenge.bpm : bpmRef.current),
      getSwingPct: () => (source === 'ref' ? refChallenge.swingPct : swingRef.current),
      onStep: (s) => setActiveStep(s),
    });
  };

  const toggleStep = (r: number, c: number) => {
    setGrid((prev) => {
      const next = cloneGrid(prev);
      const curr = next[r][c];
      // Cycle: 0 -> 2 (normal) -> 3 (accent) -> 1 (ghost) -> 0
      const order: Record<StepVelocity, StepVelocity> = { 0: 2, 2: 3, 3: 1, 1: 0 };
      next[r][c] = order[curr];
      return next;
    });
  };

  const switchToExam = () => {
    stopAudio();
    setMode('exam');
    setOutcome(null);
    setExamStep(0);
    setGrid(makeEmptyGrid());
    setBpm(SEQUENCER_CHALLENGES[0].bpm);
    setSwingPct(0);
    setStartedMs(Date.now());
  };

  const advanceExamStep = () => {
    stopAudio();
    const snapshot = cloneGrid(grid);
    if (examStep === 0) {
      setSavedRecon0(snapshot);
      setExamStep(1);
      setGrid(makeEmptyGrid());
      setBpm(SEQUENCER_CHALLENGES[1].bpm);
      return;
    }
    if (examStep === 1) {
      setSavedRecon1(snapshot);
      setExamStep(2);
      setGrid(makeEmptyGrid());
      setBpm(134);
      return;
    }
    if (examStep === 2) {
      setSavedTechno(snapshot);
      setExamStep(3);
      setGrid(makeEmptyGrid());
      setBpm(172);
      return;
    }

    const evalRes = evaluateStepSequencer({
      challenges: SEQUENCER_CHALLENGES,
      reconstructions: [savedRecon0, savedRecon1],
      technoGroove: savedTechno,
      dnbGroove: snapshot,
    });
    setOutcome(evalRes);
    const att: AttemptRecord = {
      attemptId: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      skillId: 'MP-1.1',
      sessionContext,
      countedForMastery: prereqSatisfied,
      lessonStep: 'transfer_test',
      scaffoldLevel: 'L0_blind',
      trackId: 'techno-134',
      isUnseenTrack: true,
      trackBpm: 134,
      calibrationId: 'bluetooth_immune',
      startedAt: new Date(startedMs).toISOString(),
      durationSec: Math.max(15, Math.round((Date.now() - startedMs) / 1000)),
      rawEvents: [{ tAudio: 0, type: 'seq_submit', meta: 'mp11_exam' }],
      metrics: evalRes.metrics,
      passed: evalRes.passed,
      detectedErrorCodes: evalRes.detectedErrorCodes,
    };
    void onRecordAttempt(att);
  };

  const examTitles = [
    '挑战 1/4：盲听还原 Techno 4/4',
    '挑战 2/4：盲听还原 DnB 2-Step',
    '创作 3/4：独立编写 Techno 4/4（需 ≥2 种力度）',
    '创作 4/4：独立编写 DnB 2-Step（需 Ghost 轻军鼓）',
  ];

  return (
    <section className="deck-panel">
      <div className="panel-header">
        <div>
          <h2>MP-1.1 · 16-Step 鼓机与律动编程（蓝牙安全）</h2>
          <p>
            点格子循环切换力度（<code>关 → 标准 → 重音 → Ghost 轻敲</code>），亲手敲出 Techno 4/4 与 DnB 2-Step 骨架。
          </p>
        </div>
        <div className="row-actions">
          <div className="segmented-switch">
            <button
              type="button"
              className={`segmented-btn ${mode === 'free' ? 'active' : ''}`}
              onClick={() => {
                stopAudio();
                setMode('free');
                setOutcome(null);
              }}
            >
              自由玩鼓机
            </button>
            <button
              type="button"
              className={`segmented-btn ${mode === 'exam' ? 'active' : ''}`}
              onClick={switchToExam}
            >
              认证挑战
            </button>
          </div>
          <span className={`status-tag ${skillProfile.status}`}>
            稳固度 {Math.min(skillProfile.stablePassCount ?? 0, 3)}/3
          </span>
        </div>
      </div>

      {mode === 'exam' && !prereqSatisfied && (
        <div className="notice-strip amber" style={{ marginBottom: 14 }}>
          <span>
            完成 DJ Level 1 全部 5 关（<code>DJ-1.1~1.5</code>）后即可正式认证记档；现在可随时自由玩鼓机或预演挑战。
          </span>
        </div>
      )}

      {mode === 'free' && (
        <div className="row-actions" style={{ marginBottom: 14 }}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setGrid(cloneGrid(SEQUENCER_CHALLENGES[0].reference));
              setBpm(134);
            }}
          >
            载入 Techno 4/4 模板
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setGrid(cloneGrid(SEQUENCER_CHALLENGES[1].reference));
              setBpm(172);
            }}
          >
            载入 DnB 2-Step 模板
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setGrid(makeEmptyGrid())}>
            清空网格
          </button>
        </div>
      )}

      {mode === 'exam' && !outcome && (
        <div className="notice-strip" style={{ marginBottom: 14 }}>
          <span>
            <strong>{examTitles[examStep]}</strong>
            {examStep <= 1 && ' — 先点「听目标示范」，再用空白网格还原出鼓点位置。'}
          </span>
          {examStep <= 1 && (
            <button type="button" className="btn btn-primary" onClick={() => void startLoop('ref')}>
              {playingId === 'ref' ? '■ 停止示范' : '▶ 听目标示范'}
            </button>
          )}
        </div>
      )}

      {/* Transport & BPM/Swing */}
      <div className="row-actions" style={{ marginBottom: 14 }}>
        <button
          type="button"
          className={`btn ${playingId === 'user' ? 'btn-emerald' : 'btn-primary'}`}
          onClick={() => void startLoop('user')}
        >
          {playingId === 'user' ? '■ 停止播放' : '▶ 播放当前网格'}
        </button>
        <label className="volume-control">
          <span className="mono">BPM {bpm}</span>
          <input type="range" min={116} max={176} step={1} value={bpm} onChange={(e) => setBpm(Number(e.target.value))} />
        </label>
        <label className="volume-control">
          <span className="mono">Swing {swingPct}%</span>
          <input
            type="range"
            min={0}
            max={35}
            step={1}
            value={swingPct}
            onChange={(e) => setSwingPct(Number(e.target.value))}
          />
        </label>
      </div>

      {/* 4 x 16 Step Matrix */}
      <div className="seq-wrap">
        <div className="seq-grid">
          <div className="seq-row-label" />
          {Array.from({ length: 16 }, (_, c) => (
            <div
              key={c}
              className={`seq-step-head mono ${c % 4 === 0 ? 'downbeat' : ''} ${activeStep === c ? 'active' : ''}`}
            >
              {c + 1}
            </div>
          ))}
          {ROW_LABELS.map((label, r) => (
            <div key={label} className="seq-row-contents">
              <div className="seq-row-label mono">{label}</div>
              {Array.from({ length: 16 }, (_, c) => {
                const v = grid[r][c];
                return (
                  <button
                    key={c}
                    type="button"
                    aria-label={`${label} 第 ${c + 1} 格 ${VEL_NAMES[v]}`}
                    className={`seq-pad vel-${v} ${c % 4 === 0 ? 'beat-start' : ''} ${activeStep === c ? 'playing' : ''}`}
                    onClick={() => toggleStep(r, c)}
                  >
                    {v === 1 ? 'g' : v === 3 ? '!' : ''}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {mode === 'exam' && !outcome && (
        <div className="row-actions" style={{ marginTop: 16 }}>
          <button type="button" className="btn btn-emerald" onClick={advanceExamStep}>
            {examStep < 3 ? '保存当前网格，进入下一步 →' : '提交全部 4 项并评分 →'}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setGrid(makeEmptyGrid())}>
            重置本格
          </button>
        </div>
      )}

      {outcome && (
        <div style={{ marginTop: 16 }}>
          <div className="metrics-grid">
            <div className="metric-box">
              <div className="metric-label">听辨还原准确率 (目标 ≥90%)</div>
              <div className={`metric-value ${(outcome.metrics.accuracy ?? 0) >= 0.9 ? 'ok' : 'bad'}`}>
                {Math.round((outcome.metrics.accuracy ?? 0) * 100)}%
              </div>
            </div>
            <div className="metric-box">
              <div className="metric-label">双风格编曲骨架</div>
              <div className={`metric-value ${outcome.metrics.grooveValid ? 'ok' : 'bad'}`}>
                {outcome.metrics.grooveValid ? '达标' : '待完善'}
              </div>
            </div>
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
              <button type="button" className="btn btn-primary" onClick={switchToExam}>
                重新挑战
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
