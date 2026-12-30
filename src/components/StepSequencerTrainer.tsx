import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { synthEngine } from '../audio/synthEngine';
import { SEQUENCER_COMPLETION_CHALLENGES } from '../data/curriculumBank';
import {
  diagnoseSingleRowDiff,
  evaluateBasicSequencer,
  type EvaluationOutcome,
  type SingleRowDiff,
} from '../engine/scoring';
import type {
  AttemptRecord,
  SequencerPattern,
  SessionContext,
  SingleTrackCompletionChallenge,
  SkillProfile,
  StepVelocity,
} from '../types';

interface StepSequencerTrainerProps {
  skillProfile: SkillProfile;
  prereqSatisfied: boolean;
  sessionContext: SessionContext;
  calibratedOffsetMs?: number;
  modalOpen?: boolean;
  stopSignalRef?: React.MutableRefObject<(() => void) | null>;
  onRecordAttempt: (attempt: AttemptRecord) => Promise<void>;
}

type SequencerMode = 'explore' | 'fill' | 'tap' | 'exam';
type StepResolution = 8 | 16;

const DRUM_ROWS: Array<{ row: 0 | 1 | 2 | 3; name: string; role: string; keyHint: string }> = [
  { row: 0, name: 'Kick 底鼓', role: '咚 · 4拍心跳', keyHint: 'A' },
  { row: 1, name: 'Snare 军鼓', role: '哒 · 2/4反拍', keyHint: 'S' },
  { row: 2, name: 'Closed Hat', role: '滋 · 短促推进', keyHint: 'D' },
  { row: 3, name: 'Open Hat', role: '嘶 · 半拍呼吸', keyHint: 'F' },
];

const COLS_8 = [0, 2, 4, 6, 8, 10, 12, 14] as const;
const COLS_16 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] as const;
const LABELS_8 = ['1', '&', '2', '&', '3', '&', '4', '&'] as const;

function makeEmptyGrid(): SequencerPattern {
  return Array.from({ length: 4 }, () => Array.from({ length: 16 }, () => 0 as StepVelocity));
}

function cloneGrid(g: SequencerPattern): SequencerPattern {
  return g.map((row) => [...row]);
}

function makePatternFromCoords(coords: Array<[number, number]>): SequencerPattern {
  const g = makeEmptyGrid();
  for (const [r, c] of coords) g[r][c] = 2;
  return g;
}

function buildCompletionSeed(ch: SingleTrackCompletionChallenge): SequencerPattern {
  const seed = cloneGrid(ch.reference);
  seed[ch.targetRow] = Array.from({ length: 16 }, () => 0 as StepVelocity);
  return seed;
}

// Worked-Example starter beat (8-step 4/4 Techno, pure binary On/Off)
const WORKED_TECHNO_8 = makePatternFromCoords([
  [0, 0], [0, 4], [0, 8], [0, 12],
  [1, 4], [1, 12],
  [2, 0], [2, 4], [2, 8], [2, 12],
  [3, 2], [3, 6], [3, 10], [3, 14],
]);

// Minimal starting anchor for Tap-to-Grid (just Beat 1-4 Closed Hat pulse so user can tap Kick/Snare right in)
const TAP_STARTER_GRID = makePatternFromCoords([
  [2, 0], [2, 2], [2, 4], [2, 6], [2, 8], [2, 10], [2, 12], [2, 14],
]);

function formatStepLabel(col: number, stepCount: StepResolution): string {
  if (stepCount === 8) {
    const idx = Math.floor(col / 2);
    return `第 ${Math.floor(idx / 2) + 1} 拍${idx % 2 === 1 ? ' &' : ''}`;
  }
  return `第 ${col + 1} 格`;
}

export function StepSequencerTrainer({
  skillProfile,
  prereqSatisfied,
  sessionContext,
  calibratedOffsetMs = 0,
  modalOpen = false,
  stopSignalRef,
  onRecordAttempt,
}: StepSequencerTrainerProps) {
  const [mode, setMode] = useState<SequencerMode>(() =>
    skillProfile.status === 'mastered' ? 'tap' : 'explore'
  );
  const [stepCount, setStepCount] = useState<StepResolution>(8);
  const [bpm, setBpm] = useState(134);
  const [grid, setGrid] = useState<SequencerPattern>(() =>
    cloneGrid(skillProfile.status === 'mastered' ? TAP_STARTER_GRID : WORKED_TECHNO_8)
  );
  const [playingId, setPlayingId] = useState<'user' | 'ref' | null>(null);
  const [activeStep, setActiveStep] = useState(-1);

  // Stage 1 (Explore / Worked Example) tiny interactive checklist
  const [auditionedRows, setAuditionedRows] = useState<number[]>([]);
  const [modifiedKickWhilePlaying, setModifiedKickWhilePlaying] = useState(false);
  const [triedBpms, setTriedBpms] = useState<number[]>([134]);

  // Stage 2 (Single-Track Completion) state
  const [fillIdx, setFillIdx] = useState(0);
  const [fillCheck, setFillCheck] = useState<SingleRowDiff | null>(null);

  // Stage 3 (Tap-to-Grid live recording) state
  const [tapTargetRow, setTapTargetRow] = useState<0 | 1 | 2 | 3>(0);
  const [clickEnabled, setClickEnabled] = useState(true);
  const [lastTapMsg, setLastTapMsg] = useState<string | null>(null);
  const [tapFlashCol, setTapFlashCol] = useState<{ row: number; col: number } | null>(null);

  // Stage 4 (MP-1.1a Easy Mastery Exam) state: 3 single-track completions + 1 free 4/4 Techno skeleton
  const [examStep, setExamStep] = useState<0 | 1 | 2 | 3>(0);
  const [savedCompletions, setSavedCompletions] = useState<SequencerPattern[]>(() =>
    SEQUENCER_COMPLETION_CHALLENGES.map(() => makeEmptyGrid())
  );
  const [examTapEnabled, setExamTapEnabled] = useState(false);
  const [outcome, setOutcome] = useState<EvaluationOutcome | null>(null);
  const [examRowScores, setExamRowScores] = useState<Array<{ title: string; acc: number }> | null>(null);
  const [startedMs, setStartedMs] = useState(() => Date.now());

  const gridRef = useRef(grid);
  const bpmRef = useRef(bpm);
  const clickRef = useRef(clickEnabled);
  const stepCountRef = useRef(stepCount);
  const examTapEnabledRef = useRef(examTapEnabled);
  const loopHandleRef = useRef<{
    stop: () => void;
    getNearestStep: (opts: { eventTimeStampMs?: number; calibratedOffsetMs?: number; stepCount: 8 | 16 }) => number;
  } | null>(null);

  useEffect(() => {
    gridRef.current = grid;
  }, [grid]);
  useEffect(() => {
    bpmRef.current = bpm;
  }, [bpm]);
  useEffect(() => {
    clickRef.current = clickEnabled;
  }, [clickEnabled]);
  useEffect(() => {
    stepCountRef.current = stepCount;
  }, [stepCount]);
  useEffect(() => {
    examTapEnabledRef.current = examTapEnabled;
  }, [examTapEnabled]);

  const stopAudio = useCallback(() => {
    loopHandleRef.current = null;
    synthEngine.stopAll();
    setPlayingId(null);
    setActiveStep(-1);
  }, []);

  useEffect(() => {
    if (stopSignalRef) stopSignalRef.current = stopAudio;
    return () => {
      if (stopSignalRef) stopSignalRef.current = null;
      loopHandleRef.current = null;
      synthEngine.stopAll();
    };
  }, [stopAudio, stopSignalRef]);

  const activeCompletionChallenge: SingleTrackCompletionChallenge | null = useMemo(() => {
    if (mode === 'fill') return SEQUENCER_COMPLETION_CHALLENGES[fillIdx];
    if (mode === 'exam' && examStep < 3) return SEQUENCER_COMPLETION_CHALLENGES[examStep];
    return null;
  }, [examStep, fillIdx, mode]);

  const lockedTargetRow: number | null = activeCompletionChallenge ? activeCompletionChallenge.targetRow : null;

  const effectiveStepCount: StepResolution = activeCompletionChallenge ? activeCompletionChallenge.stepCount : stepCount;
  const visibleCols: readonly number[] = effectiveStepCount === 8 ? COLS_8 : COLS_16;

  const switchMode = (nextMode: SequencerMode) => {
    stopAudio();
    setMode(nextMode);
    setOutcome(null);
    setFillCheck(null);
    setLastTapMsg(null);
    setExamRowScores(null);

    if (nextMode === 'explore') {
      setStepCount(8);
      setBpm(134);
      setGrid(cloneGrid(WORKED_TECHNO_8));
    } else if (nextMode === 'fill') {
      const ch = SEQUENCER_COMPLETION_CHALLENGES[fillIdx];
      setStepCount(ch.stepCount);
      setBpm(ch.bpm);
      setGrid(buildCompletionSeed(ch));
    } else if (nextMode === 'tap') {
      setStepCount(8);
      setBpm(128);
      setClickEnabled(true);
      setTapTargetRow(0);
      setGrid(cloneGrid(TAP_STARTER_GRID));
    } else {
      // exam
      const ch0 = SEQUENCER_COMPLETION_CHALLENGES[0];
      setExamStep(0);
      setStepCount(ch0.stepCount);
      setBpm(ch0.bpm);
      setExamTapEnabled(false);
      setGrid(buildCompletionSeed(ch0));
      setSavedCompletions(SEQUENCER_COMPLETION_CHALLENGES.map(() => makeEmptyGrid()));
      setStartedMs(Date.now());
    }
  };

  const loadFillQuestion = (idx: number) => {
    stopAudio();
    const ch = SEQUENCER_COMPLETION_CHALLENGES[idx];
    setFillIdx(idx);
    setFillCheck(null);
    setStepCount(ch.stepCount);
    setBpm(ch.bpm);
    setGrid(buildCompletionSeed(ch));
  };

  const startLoop = useCallback(
    async (source: 'user' | 'ref') => {
      if (playingId === source) {
        stopAudio();
        return;
      }
      await synthEngine.unlock();
      stopAudio();
      setPlayingId(source);

      const refPattern = activeCompletionChallenge?.reference ?? WORKED_TECHNO_8;
      const refBpm = activeCompletionChallenge?.bpm ?? bpmRef.current;

      const handle = synthEngine.startSequencerLoop({
        getGrid: () => {
          if (source === 'ref') return refPattern;
          if (stepCountRef.current === 8) {
            return gridRef.current.map((row) => row.map((v, idx) => (idx % 2 === 1 ? 0 : v)));
          }
          return gridRef.current;
        },
        getBpm: () => (source === 'ref' ? refBpm : bpmRef.current),
        getSwingPct: () => 0,
        getClickEnabled: () =>
          source === 'user' &&
          (mode === 'tap' || (mode === 'exam' && examStep === 3 && examTapEnabledRef.current)) &&
          clickRef.current,
        onStep: (s) => setActiveStep(s),
      });
      loopHandleRef.current = handle;
    },
    [activeCompletionChallenge, examStep, mode, playingId, stopAudio]
  );

  const auditionRow = async (row: 0 | 1 | 2 | 3) => {
    await synthEngine.unlock();
    synthEngine.playSequencerHit(row, 2, bpm >= 160);
    if (mode === 'explore') {
      setAuditionedRows((prev) => (prev.includes(row) ? prev : [...prev, row]));
    }
  };

  const toggleCell = (r: 0 | 1 | 2 | 3, c: number) => {
    if (lockedTargetRow !== null && r !== lockedTargetRow) return;
    const curr = gridRef.current[r]?.[c] ?? 0;
    const nextVal: StepVelocity = curr > 0 ? 0 : 2;
    setGrid((prev) => {
      const next = cloneGrid(prev);
      next[r][c] = nextVal;
      gridRef.current = next;
      return next;
    });
    setFillCheck(null);
    if (mode === 'explore' && r === 0 && playingId === 'user') {
      setModifiedKickWhilePlaying(true);
    }
    if (nextVal > 0 && playingId === null) {
      void synthEngine.unlock().then(() => {
        synthEngine.playSequencerHit(r, 2, bpm >= 160);
      });
    }
  };

  const recordTapHit = useCallback(
    (row: 0 | 1 | 2 | 3, eventTimeStampMs?: number) => {
      if (playingId !== 'user' || !loopHandleRef.current) {
        void startLoop('user');
        setLastTapMsg('已启动循环与节拍器！现在跟着滴答声按空格键（或点击大垫片）敲进网格。');
        return;
      }
      const res = stepCountRef.current;
      const snappedCol = loopHandleRef.current.getNearestStep({
        eventTimeStampMs,
        calibratedOffsetMs: sessionContext === 'home_focused' ? calibratedOffsetMs : 0,
        stepCount: res,
      });

      // Instant sound feedback
      synthEngine.playSequencerHit(row, 2, bpmRef.current >= 160);

      setGrid((prev) => {
        const next = cloneGrid(prev);
        next[row][snappedCol] = 2;
        gridRef.current = next;
        return next;
      });
      setTapFlashCol({ row, col: snappedCol });
      setLastTapMsg(`${DRUM_ROWS[row].name.split(' ')[0]} 已自动吸附落入 ${formatStepLabel(snappedCol, res)}！`);
    },
    [calibratedOffsetMs, playingId, sessionContext, startLoop]
  );

  useEffect(() => {
    if (!tapFlashCol) return;
    const t = window.setTimeout(() => setTapFlashCol(null), 260);
    return () => window.clearTimeout(t);
  }, [tapFlashCol]);

  // Keyboard listener for Tap-to-Grid (Space = active row, A/S/D/F = 4 drum voices directly)
  const tapRecordingActive = (mode === 'tap' || (mode === 'exam' && examStep === 3 && examTapEnabled)) && !modalOpen;

  useEffect(() => {
    if (!tapRecordingActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        recordTapHit(tapTargetRow, e.timeStamp);
        return;
      }
      const k = e.key.toLowerCase();
      if (k === 'a') {
        setTapTargetRow(0);
        recordTapHit(0, e.timeStamp);
      } else if (k === 's') {
        setTapTargetRow(1);
        recordTapHit(1, e.timeStamp);
      } else if (k === 'd') {
        setTapTargetRow(2);
        recordTapHit(2, e.timeStamp);
      } else if (k === 'f') {
        setTapTargetRow(3);
        recordTapHit(3, e.timeStamp);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [recordTapHit, tapRecordingActive, tapTargetRow]);

  const handleBpmPreset = (nextBpm: number) => {
    setBpm(nextBpm);
    if (mode === 'explore') {
      setTriedBpms((prev) => (prev.includes(nextBpm) ? prev : [...prev, nextBpm]));
    }
  };

  const checkCurrentFill = () => {
    const ch = SEQUENCER_COMPLETION_CHALLENGES[fillIdx];
    const diff = diagnoseSingleRowDiff(gridRef.current, ch.reference, ch.targetRow, ch.stepCount);
    setFillCheck(diff);
  };

  const advanceExamStep = () => {
    stopAudio();
    const snapshot = cloneGrid(gridRef.current);

    if (examStep < 3) {
      const updated = [...savedCompletions];
      updated[examStep] = snapshot;
      setSavedCompletions(updated);

      const nextStep = (examStep + 1) as 1 | 2 | 3;
      setExamStep(nextStep);
      if (nextStep < 3) {
        const nextCh = SEQUENCER_COMPLETION_CHALLENGES[nextStep];
        setStepCount(nextCh.stepCount);
        setBpm(nextCh.bpm);
        setGrid(buildCompletionSeed(nextCh));
      } else {
        // Step 3 (final): build 1 pure binary 4/4 Techno skeleton (mouse or Tap-to-Grid!)
        setStepCount(8);
        setBpm(134);
        setGrid(makeEmptyGrid());
        setExamTapEnabled(false);
      }
      return;
    }

    const evalRes = evaluateBasicSequencer({
      challenges: SEQUENCER_COMPLETION_CHALLENGES,
      completions: savedCompletions,
      technoGroove: snapshot,
    });

    const scores = SEQUENCER_COMPLETION_CHALLENGES.map((ch, idx) => ({
      title: DRUM_ROWS[ch.targetRow].name,
      acc: Math.round(diagnoseSingleRowDiff(savedCompletions[idx] ?? makeEmptyGrid(), ch.reference, ch.targetRow, ch.stepCount).accuracy * 100),
    }));
    setExamRowScores(scores);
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
      rawEvents: [{ tAudio: 0, type: 'seq_submit', meta: 'mp11a_exam' }],
      metrics: evalRes.metrics,
      passed: evalRes.passed,
      detectedErrorCodes: evalRes.detectedErrorCodes,
    };
    void onRecordAttempt(att);
  };

  const examTitles = [
    '第 1/4 步 · 单轨填空：补齐底鼓 (Kick)',
    '第 2/4 步 · 单轨填空：补齐反拍军鼓 (Snare)',
    '第 3/4 步 · 单轨填空：补齐反拍开镲 (Open Hat)',
    '第 4/4 步 · 独立搭出 1 段 4/4 Techno 骨架（鼠标点格或空格敲录均可）',
  ];

  const isColPlaying = (col: number): boolean => {
    if (activeStep < 0) return false;
    if (effectiveStepCount === 8) return activeStep === col || activeStep === col + 1;
    return activeStep === col;
  };

  return (
    <section className="deck-panel">
      <div className="panel-header">
        <div>
          <h2>MP-1.1a · 零门槛节奏网格与单轨鼓机（蓝牙安全）</h2>
          <p>
            纯亮 / 灭 2 态开关（无复杂力度与 Swing），先用 <strong>8 格</strong> 听懂 4 种鼓声，再用你练熟的<strong>空格键</strong>直接敲进网格！
          </p>
        </div>
        <div className="row-actions">
          <div className="segmented-switch">
            <button
              id="btn-mp-mode-explore"
              type="button"
              className={`segmented-btn ${mode === 'explore' ? 'active' : ''}`}
              onClick={() => switchMode('explore')}
            >
              1. 改一格听变化
            </button>
            <button
              id="btn-mp-mode-fill"
              type="button"
              className={`segmented-btn ${mode === 'fill' ? 'active' : ''}`}
              onClick={() => switchMode('fill')}
            >
              2. 单轨填空 (3 题)
            </button>
            <button
              id="btn-mp-mode-tap"
              type="button"
              className={`segmented-btn ${mode === 'tap' ? 'active' : ''}`}
              onClick={() => switchMode('tap')}
            >
              3. 按键实时敲录
            </button>
            <button
              id="btn-mp-mode-exam"
              type="button"
              className={`segmented-btn ${mode === 'exam' ? 'active' : ''}`}
              onClick={() => switchMode('exam')}
            >
              4. 轻松达标考
            </button>
          </div>
        </div>
      </div>

      {!prereqSatisfied && (
        <div className="notice-strip amber" style={{ marginBottom: 14 }}>
          <span>
            DJ Level 1（DJ-1.1~1.5）尚未全部通关：你随时可以零压力玩鼓机找节奏直觉，达标考暂记为试玩体验，待 L1 全通后记入正式认证。
          </span>
        </div>
      )}

      {/* Stage 1: Worked Example — Modify 1 Cell & Hear the Difference */}
      {mode === 'explore' && (
        <div className="stage-box" style={{ marginBottom: 14 }}>
          <div className="stage-label">第 1 步 · 完整示范（先改一格听变化，再决定自己写）</div>
          <p style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--ink-primary)' }}>
            下方已经铺好一段现成的 8 格 Techno 鼓组。按播放后，试着完成这 3 个 10 秒小实验：
          </p>
          <div className="mp-check-strip">
            <span className={`mp-check-pill ${auditionedRows.length >= 2 ? 'done' : ''}`}>
              {auditionedRows.length >= 2 ? '✓' : '①'} 点左侧鼓名听清声音 ({auditionedRows.length}/4)
            </span>
            <span className={`mp-check-pill ${modifiedKickWhilePlaying ? 'done' : ''}`}>
              {modifiedKickWhilePlaying ? '✓' : '②'} 播放时关掉/点亮任意 1 格 Kick 听变化
            </span>
            <span className={`mp-check-pill ${triedBpms.length >= 2 ? 'done' : ''}`}>
              {triedBpms.length >= 2 ? '✓' : '③'} 切换 2 个 BPM 曲风预设 ({triedBpms.length}/3)
            </span>
          </div>
          <div className="row-actions" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setGrid(cloneGrid(WORKED_TECHNO_8));
                setBpm(134);
                setStepCount(8);
              }}
            >
              还原默认 4/4 Techno
            </button>
            <button
              id="btn-mp-goto-fill"
              type="button"
              className="btn btn-emerald"
              onClick={() => switchMode('fill')}
            >
              听懂了！进入第 2 步：单轨填空 →
            </button>
          </div>
        </div>
      )}

      {/* Stage 2: Single-Track Completion Problems (3 non-target rows locked!) */}
      {mode === 'fill' && activeCompletionChallenge && (
        <div className="stage-box" style={{ marginBottom: 14 }}>
          <div className="panel-header" style={{ marginBottom: 8 }}>
            <div>
              <div className="stage-label">{activeCompletionChallenge.title}</div>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-primary)' }}>
                {activeCompletionChallenge.prompt}
              </p>
            </div>
            <div className="row-actions">
              {SEQUENCER_COMPLETION_CHALLENGES.map((ch, idx) => (
                <button
                  key={ch.id}
                  id={`btn-fill-q-${idx + 1}`}
                  type="button"
                  className={`btn ${fillIdx === idx ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => loadFillQuestion(idx)}
                >
                  {idx + 1}. {DRUM_ROWS[ch.targetRow].name.split(' ')[0]}
                </button>
              ))}
            </div>
          </div>

          <div className="row-actions">
            <button
              id="btn-fill-play-ref"
              type="button"
              className={`btn ${playingId === 'ref' ? 'btn-amber-active' : 'btn-primary'}`}
              onClick={() => void startLoop('ref')}
            >
              {playingId === 'ref' ? '■ 停止示范' : '▶ 听目标示范'}
            </button>
            <button
              id="btn-fill-play-user"
              type="button"
              className={`btn ${playingId === 'user' ? 'btn-amber-active' : ''}`}
              onClick={() => void startLoop('user')}
            >
              {playingId === 'user' ? '■ 停止我的网格' : '▶ 听我的网格'}
            </button>
            <button
              id="btn-fill-check"
              type="button"
              className="btn btn-emerald"
              onClick={checkCurrentFill}
            >
              核对本轨
            </button>
          </div>

          {fillCheck && (
            <div
              className={`notice-strip ${fillCheck.accuracy >= 1 ? 'emerald' : 'amber'}`}
              style={{ marginTop: 10 }}
            >
              <span>
                {fillCheck.accuracy >= 1 ? (
                  <>
                    <strong>✓ 完全对上了！</strong> {activeCompletionChallenge.explanation}
                  </>
                ) : (
                  <>
                    <strong>还差一点：</strong>
                    {fillCheck.missingCount > 0 ? `漏掉了 ${fillCheck.missingCount} 格` : ''}
                    {fillCheck.missingCount > 0 && fillCheck.extraCount > 0 ? '，且' : ''}
                    {fillCheck.extraCount > 0 ? `多点了 ${fillCheck.extraCount} 格` : ''}。
                    {activeCompletionChallenge.hint}
                  </>
                )}
              </span>
              {fillCheck.accuracy >= 1 && (
                <button
                  id="btn-fill-next"
                  type="button"
                  className="btn btn-emerald"
                  onClick={() => {
                    if (fillIdx < SEQUENCER_COMPLETION_CHALLENGES.length - 1) {
                      loadFillQuestion(fillIdx + 1);
                    } else {
                      switchMode('tap');
                    }
                  }}
                >
                  {fillIdx < SEQUENCER_COMPLETION_CHALLENGES.length - 1
                    ? '进入下一轨 →'
                    : '全部通关！去第 3 步：按键实时敲录 →'}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Stage 3: Tap-to-Grid Live Keyboard Recording */}
      {mode === 'tap' && (
        <div className="stage-box" style={{ marginBottom: 14 }}>
          <div className="stage-label">第 3 步 · 用你练熟的空格键，直接把鼓点敲进网格！</div>
          <p style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--ink-primary)' }}>
            不用心算第几格！选一种鼓声 → 启动循环 → 跟着节拍器按 <strong>Space 空格键</strong>（或直接按 <span className="mono">A / S / D / F</span> 分别敲 4 种鼓），系统自动吸附落格。
          </p>
          <div className="row-actions" style={{ marginBottom: 10 }}>
            {DRUM_ROWS.map((d) => (
              <button
                key={d.row}
                id={`btn-tap-voice-${d.row}`}
                type="button"
                className={`btn ${tapTargetRow === d.row ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => {
                  setTapTargetRow(d.row);
                  void auditionRow(d.row);
                }}
              >
                [{d.keyHint}] {d.name.split(' ')[0]}
              </button>
            ))}
            <button
              id="btn-toggle-click"
              type="button"
              className={`btn ${clickEnabled ? 'btn-amber-active' : 'btn-ghost'}`}
              onClick={() => setClickEnabled((v) => !v)}
            >
              节拍器滴答：{clickEnabled ? '开' : '关'}
            </button>
          </div>
          <div className="row-actions">
            <button
              id="btn-mp-tap-pad"
              type="button"
              className="btn btn-emerald tap-grid-pad"
              onMouseDown={(e) => {
                e.preventDefault();
                recordTapHit(tapTargetRow, e.timeStamp);
              }}
            >
              {playingId === 'user'
                ? `● 按空格键 / 点此敲入「${DRUM_ROWS[tapTargetRow].name}」`
                : '▶ 点此启动循环，准备用空格键敲录'}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setGrid((prev) => {
                  const next = cloneGrid(prev);
                  next[tapTargetRow] = Array.from({ length: 16 }, () => 0 as StepVelocity);
                  gridRef.current = next;
                  return next;
                });
                setLastTapMsg(`已清空 ${DRUM_ROWS[tapTargetRow].name} 这一行，可以重新敲录！`);
              }}
            >
              清空当前鼓行
            </button>
            <button
              id="btn-mp-goto-exam"
              type="button"
              className="btn btn-primary"
              onClick={() => switchMode('exam')}
            >
              去第 4 步：轻松达标考 →
            </button>
          </div>
          {lastTapMsg && (
            <div className="mono" style={{ marginTop: 8, fontSize: 12, color: 'var(--emerald)' }}>
              {lastTapMsg}
            </div>
          )}
        </div>
      )}

      {/* Stage 4: Easy Mastery Exam (MP-1.1a) */}
      {mode === 'exam' && !outcome && (
        <div className="stage-box" style={{ marginBottom: 14 }}>
          <div className="stage-label">{examTitles[examStep]}</div>
          <p style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--ink-primary)' }}>
            {activeCompletionChallenge
              ? activeCompletionChallenge.prompt
              : '请独立搭出一段 4/4 Techno 骨架：Kick 踩满 1、2、3、4 四个主拍，再加上至少 1 层你喜欢的军鼓或踩镲（鼠标点格或开空格实时敲录都可以，无力度/Swing 要求）！'}
          </p>
          <div className="row-actions">
            {activeCompletionChallenge && (
              <button
                id="btn-exam-play-ref"
                type="button"
                className={`btn ${playingId === 'ref' ? 'btn-amber-active' : 'btn-primary'}`}
                onClick={() => void startLoop('ref')}
              >
                {playingId === 'ref' ? '■ 停止示范' : '▶ 听本题目标示范'}
              </button>
            )}
            <button
              id="btn-exam-play-user"
              type="button"
              className={`btn ${playingId === 'user' ? 'btn-amber-active' : ''}`}
              onClick={() => void startLoop('user')}
            >
              {playingId === 'user' ? '■ 停止我的网格' : '▶ 试听我的网格'}
            </button>
            {examStep === 3 && (
              <button
                id="btn-exam-toggle-tap"
                type="button"
                className={`btn ${examTapEnabled ? 'btn-amber-active' : 'btn-ghost'}`}
                onClick={() => setExamTapEnabled((v) => !v)}
              >
                {examTapEnabled ? '空格敲录：已开启 (A/S/D/F)' : '开启空格实时敲录'}
              </button>
            )}
            <button id="btn-seq-next-exam" type="button" className="btn btn-emerald" onClick={advanceExamStep}>
              {examStep < 3 ? `锁定本题，进入第 ${examStep + 2}/4 步 →` : '提交 MP-1.1a 达标评分'}
            </button>
          </div>
          {examStep === 3 && examTapEnabled && (
            <div className="row-actions" style={{ marginTop: 10 }}>
              {DRUM_ROWS.map((d) => (
                <button
                  key={d.row}
                  type="button"
                  className={`btn ${tapTargetRow === d.row ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => setTapTargetRow(d.row)}
                >
                  [{d.keyHint}] {d.name.split(' ')[0]}
                </button>
              ))}
              <button
                type="button"
                className="btn btn-emerald"
                onMouseDown={(e) => {
                  e.preventDefault();
                  recordTapHit(tapTargetRow, e.timeStamp);
                }}
              >
                ● 点此 / 按空格敲入 {DRUM_ROWS[tapTargetRow].name.split(' ')[0]}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Transport, 8/16 Step Switch & Genre BPM Bar */}
      <div className="row-actions" style={{ marginBottom: 12, justifyContent: 'space-between' }}>
        <div className="row-actions">
          {(mode === 'explore' || mode === 'tap') && (
            <button
              id="btn-seq-play"
              type="button"
              className={`btn ${playingId === 'user' ? 'btn-amber-active' : 'btn-primary'}`}
              onClick={() => void startLoop('user')}
            >
              {playingId === 'user' ? '■ 停止播放' : '▶ 播放循环'}
            </button>
          )}
          {!activeCompletionChallenge && (
            <div className="segmented-switch" role="group" aria-label="网格精细度">
              <button
                id="btn-seq-res-8"
                type="button"
                className={`segmented-btn ${stepCount === 8 ? 'active' : ''}`}
                onClick={() => setStepCount(8)}
              >
                8 格入门 (每拍2格)
              </button>
              <button
                id="btn-seq-res-16"
                type="button"
                className={`segmented-btn ${stepCount === 16 ? 'active' : ''}`}
                onClick={() => setStepCount(16)}
              >
                16 格扩展 (每拍4格)
              </button>
            </div>
          )}
          {!activeCompletionChallenge && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setGrid(makeEmptyGrid());
                setLastTapMsg(null);
              }}
            >
              清空网格
            </button>
          )}
        </div>

        {!activeCompletionChallenge && (
          <div className="row-actions">
            <button
              id="btn-bpm-house"
              type="button"
              className={`btn ${bpm === 124 ? 'btn-amber-active' : 'btn-ghost'}`}
              onClick={() => handleBpmPreset(124)}
            >
              House 124
            </button>
            <button
              id="btn-bpm-techno"
              type="button"
              className={`btn ${bpm === 134 ? 'btn-amber-active' : 'btn-ghost'}`}
              onClick={() => handleBpmPreset(134)}
            >
              Techno 134
            </button>
            <button
              id="btn-bpm-dnb"
              type="button"
              className={`btn ${bpm === 172 ? 'btn-amber-active' : 'btn-ghost'}`}
              onClick={() => handleBpmPreset(172)}
            >
              DnB 172
            </button>
            <label className="mono" style={{ fontSize: 12, color: 'var(--ink-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
              BPM {bpm}
              <input
                type="range"
                min={90}
                max={180}
                value={bpm}
                onChange={(e) => setBpm(Number(e.target.value))}
                style={{ width: 92, accentColor: 'var(--amber)' }}
              />
            </label>
          </div>
        )}
      </div>

      {/* Pure Binary On/Off Step Matrix (8-Step Default -> 16-Step Expandable) */}
      <div className="seq-wrap">
        <div className={`seq-grid ${effectiveStepCount === 8 ? 'seq-grid-8' : ''}`}>
          {/* Beat group ruler */}
          <div className="seq-row-label mono" style={{ fontSize: 10, color: 'var(--ink-muted)' }}>
            {effectiveStepCount === 8 ? '4 拍 × 2 格' : '4 拍 × 4 格'}
          </div>
          {[1, 2, 3, 4].map((beatNum) => (
            <div
              key={beatNum}
              className={`seq-beat-group ${effectiveStepCount === 8 ? 'span-2' : ''}`}
            >
              第 {beatNum} 拍
            </div>
          ))}

          {/* Column step labels */}
          <div className="seq-row-label mono">点鼓名试听</div>
          {visibleCols.map((col, idx) => (
            <div
              key={col}
              className={`seq-step-head mono ${col % 4 === 0 ? 'downbeat' : ''} ${isColPlaying(col) ? 'active' : ''}`}
            >
              {effectiveStepCount === 8 ? LABELS_8[idx] : col + 1}
            </div>
          ))}

          {/* 4 Drum Voice Rows */}
          {DRUM_ROWS.map((rowInfo) => {
            const isLockedRow = lockedTargetRow !== null && rowInfo.row !== lockedTargetRow;
            const isTargetRow = lockedTargetRow === rowInfo.row;
            return (
              <div key={rowInfo.row} className="seq-row-contents">
                <button
                  type="button"
                  className={`seq-row-btn mono ${isTargetRow ? 'target-row' : ''} ${isLockedRow ? 'locked-row' : ''}`}
                  onClick={() => void auditionRow(rowInfo.row)}
                  title={`点击试听 ${rowInfo.name}`}
                >
                  <span>
                    {isLockedRow ? '🔒 ' : '🔊 '}
                    {rowInfo.name}
                  </span>
                  <small>{isTargetRow ? '★ 本题只需填这一排' : rowInfo.role}</small>
                </button>
                {visibleCols.map((col) => {
                  const active = (grid[rowInfo.row]?.[col] ?? 0) > 0;
                  const flashed = tapFlashCol?.row === rowInfo.row && tapFlashCol?.col === col;
                  return (
                    <button
                      key={`${rowInfo.row}-${col}`}
                      type="button"
                      disabled={isLockedRow}
                      className={`seq-pad ${col % 4 === 0 ? 'beat-start' : ''} ${active ? 'vel-2' : ''} ${
                        isLockedRow ? 'locked' : ''
                      } ${isTargetRow ? 'target-cell' : ''} ${isColPlaying(col) ? 'playing' : ''} ${
                        flashed ? 'tap-flash' : ''
                      }`}
                      onClick={() => toggleCell(rowInfo.row, col)}
                      aria-label={`${rowInfo.name} ${formatStepLabel(col, effectiveStepCount)} ${active ? '亮' : '灭'}${
                        isLockedRow ? '（已锁定）' : ''
                      }`}
                    >
                      {active ? '●' : ''}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {/* Exam Result Card */}
      {mode === 'exam' && outcome && (
        <div className="result-card" style={{ marginTop: 18 }}>
          <div className="metrics-grid">
            <div className="metric-box">
              <div className="metric-label">3 题单轨填空平均准确</div>
              <div className={`metric-value ${(outcome.metrics.accuracy ?? 0) >= 0.9 ? 'ok' : 'bad'}`}>
                {Math.round((outcome.metrics.accuracy ?? 0) * 100)}%
              </div>
            </div>
            <div className="metric-box">
              <div className="metric-label">4/4 Techno 骨架</div>
              <div className={`metric-value ${outcome.metrics.grooveValid ? 'ok' : 'bad'}`}>
                {outcome.metrics.grooveValid ? '合格' : '未达标'}
              </div>
            </div>
            <div className="metric-box">
              <div className="metric-label">MP-1.1a 判定</div>
              <div className={`metric-value ${outcome.passed ? 'ok' : 'bad'}`}>
                {outcome.passed ? '通关' : '再试一次'}
              </div>
            </div>
          </div>

          {examRowScores && (
            <div className="row-actions" style={{ marginBottom: 12 }}>
              {examRowScores.map((item) => (
                <span
                  key={item.title}
                  className={`status-tag ${item.acc >= 90 ? 'mastered' : 'corrective'}`}
                >
                  {item.title}：{item.acc}%
                </span>
              ))}
            </div>
          )}

          <div className={`coach-card ${outcome.passed ? 'pass' : 'fail'}`}>
            <div className="coach-row">
              <strong>达标标准：</strong>
              <span>{outcome.feedback.feedUp}</span>
            </div>
            <div className="coach-row">
              <strong>本次诊断：</strong>
              <span>{outcome.feedback.feedBack}</span>
            </div>
            <div className="coach-row">
              <strong>下一步建议：</strong>
              <span>{outcome.feedback.feedForward}</span>
            </div>
            <div className="row-actions">
              {!outcome.passed && (
                <button type="button" className="btn btn-primary" onClick={() => switchMode('fill')}>
                  回到「2. 单轨填空」核对漏格
                </button>
              )}
              <button type="button" className="btn btn-ghost" onClick={() => switchMode('exam')}>
                重新挑战 MP-1.1a 达标考
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
