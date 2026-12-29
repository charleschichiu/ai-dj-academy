import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

const DRUM_ROWS: Array<{ row: 0 | 1 | 2 | 3; name: string; role: string }> = [
  { row: 0, name: 'Kick 底鼓', role: '咚 · 低频主心跳' },
  { row: 1, name: 'Snare 军鼓', role: '哒 · 2/4 拍反击' },
  { row: 2, name: 'Closed Hat', role: '滋 · 短促推节奏' },
  { row: 3, name: 'Open Hat', role: '嘶 · 拉长反拍气' },
];

const VEL_NAMES: Record<StepVelocity, string> = {
  0: '擦除',
  1: 'Ghost 轻敲 (g)',
  2: '标准 (●)',
  3: '重音 (!)',
};

function makeEmptyGrid(): SequencerPattern {
  return Array.from({ length: 4 }, () => Array.from({ length: 16 }, () => 0 as StepVelocity));
}

function cloneGrid(g: SequencerPattern): SequencerPattern {
  return g.map((row) => [...row]);
}

function makePatternFromCoords(coords: Array<[number, number, StepVelocity]>): SequencerPattern {
  const g = makeEmptyGrid();
  for (const [r, c, v] of coords) g[r][c] = v;
  return g;
}

// Reference demo patterns for Lesson 3 (flat vs dynamic) & Lesson 4 (16th-note swing demo)
const DEMO_FLAT_PATTERN = makePatternFromCoords([
  [0, 0, 2], [0, 4, 2], [0, 8, 2], [0, 12, 2],
  [1, 4, 2], [1, 12, 2],
  [2, 0, 2], [2, 1, 2], [2, 2, 2], [2, 3, 2],
  [2, 4, 2], [2, 5, 2], [2, 6, 2], [2, 7, 2],
  [2, 8, 2], [2, 9, 2], [2, 10, 2], [2, 11, 2],
  [2, 12, 2], [2, 13, 2], [2, 14, 2], [2, 15, 2],
]);

const DEMO_DYNAMIC_PATTERN = makePatternFromCoords([
  [0, 0, 3], [0, 4, 2], [0, 8, 2], [0, 12, 2],
  [1, 4, 3], [1, 7, 1], [1, 12, 3], [1, 15, 1],
  [2, 0, 2], [2, 1, 1], [2, 2, 2], [2, 3, 1],
  [2, 4, 2], [2, 5, 1], [2, 6, 2], [2, 7, 1],
  [2, 8, 2], [2, 9, 1], [2, 10, 2], [2, 11, 1],
  [2, 12, 2], [2, 13, 1], [2, 14, 2], [2, 15, 1],
]);

const LESSON_SWING_SEED = makePatternFromCoords([
  [0, 0, 3], [0, 4, 2], [0, 8, 2], [0, 12, 2],
  [1, 4, 2], [1, 12, 2],
  [2, 0, 2], [2, 1, 1], [2, 2, 2], [2, 3, 1],
  [2, 4, 2], [2, 5, 1], [2, 6, 2], [2, 7, 1],
  [2, 8, 2], [2, 9, 1], [2, 10, 2], [2, 11, 1],
  [2, 12, 2], [2, 13, 1], [2, 14, 2], [2, 15, 1],
  [3, 2, 2], [3, 6, 2], [3, 10, 2], [3, 14, 2],
]);

interface GuidedLessonSpec {
  id: number;
  shortTitle: string;
  title: string;
  goal: string;
  defaultBpm: number;
  defaultSwing: number;
  defaultBrush: StepVelocity;
  seedGrid: SequencerPattern;
  guides: Array<{ r: number; c: number; kind: 'normal' | 'accent' | 'ghost' }>;
}

const GUIDED_LESSONS: GuidedLessonSpec[] = [
  {
    id: 0,
    shortTitle: '1. 认识4鼓与16格',
    title: '第 1 课 · 认识 4 种鼓声 & 16 格时钟（4 拍 × 4 格）',
    goal: '先点左侧 4 个鼓名听清各自音色；每拍拆成 4 小格，所以第 1、5、9、13 格就是 4 个主拍。点亮这 4 格底鼓并按播放！',
    defaultBpm: 130,
    defaultSwing: 0,
    defaultBrush: 2,
    seedGrid: makeEmptyGrid(),
    guides: [
      { r: 0, c: 0, kind: 'normal' },
      { r: 0, c: 4, kind: 'normal' },
      { r: 0, c: 8, kind: 'normal' },
      { r: 0, c: 12, kind: 'normal' },
    ],
  },
  {
    id: 1,
    shortTitle: '2. 搭出 Techno 4/4',
    title: '第 2 课 · 逐层搭出第一段 Techno 4/4 律动',
    goal: '底鼓已就位！照虚线框加上两层：① 第 5、13 格 Snare 军鼓（2/4 拍）；② 第 3、7、11、15 格 Open Hat（反拍“嘶”呼吸感）。',
    defaultBpm: 134,
    defaultSwing: 0,
    defaultBrush: 2,
    seedGrid: makePatternFromCoords([
      [0, 0, 2], [0, 4, 2], [0, 8, 2], [0, 12, 2],
    ]),
    guides: [
      { r: 1, c: 4, kind: 'normal' },
      { r: 1, c: 12, kind: 'normal' },
      { r: 3, c: 2, kind: 'normal' },
      { r: 3, c: 6, kind: 'normal' },
      { r: 3, c: 10, kind: 'normal' },
      { r: 3, c: 14, kind: 'normal' },
    ],
  },
  {
    id: 2,
    shortTitle: '3. 标准/重音/Ghost',
    title: '第 3 课 · 听懂三种力度：标准 ● / 重音 ! / Ghost 轻敲 g',
    goal: '先听下方「机器人全标准 vs 重音+Ghost」对比！然后：① 选「重音 !」点第 1 格 Kick；② 选「Ghost g」在 Closed Hat 第 2/4/6/8 格轻点填缝。',
    defaultBpm: 134,
    defaultSwing: 0,
    defaultBrush: 3,
    seedGrid: makePatternFromCoords([
      [0, 0, 2], [0, 4, 2], [0, 8, 2], [0, 12, 2],
      [1, 4, 2], [1, 12, 2],
      [3, 2, 2], [3, 6, 2], [3, 10, 2], [3, 14, 2],
    ]),
    guides: [
      { r: 0, c: 0, kind: 'accent' },
      { r: 2, c: 1, kind: 'ghost' },
      { r: 2, c: 3, kind: 'ghost' },
      { r: 2, c: 5, kind: 'ghost' },
      { r: 2, c: 7, kind: 'ghost' },
    ],
  },
  {
    id: 3,
    shortTitle: '4. BPM 与 Swing',
    title: '第 4 课 · 一听就懂 BPM 曲风速度 & Swing 摇摆度',
    goal: 'Swing 只把「偶数格（2/4/6/8...）」轻微往后推（所以有 16 分音符才听得明显）。试着点 3 个 BPM 曲风预设，再把 Swing 拉到 ≥15% 播放感受摇摆！',
    defaultBpm: 128,
    defaultSwing: 0,
    defaultBrush: 2,
    seedGrid: LESSON_SWING_SEED,
    guides: [],
  },
  {
    id: 4,
    shortTitle: '5. 拆解 2-Step DnB',
    title: '第 5 课 · 把 4/4 变形为你最爱的 172 BPM 2-Step Drum & Bass',
    goal: 'DnB 绝不踩满 4 个底鼓！① 在 Kick 第 1 格（重音 !）和第 11 格（跳跃切分！）点出底鼓；② 用「Ghost 轻敲 g」在 Snare 第 8/10/16 格点出幽灵轻军鼓！',
    defaultBpm: 172,
    defaultSwing: 0,
    defaultBrush: 3,
    seedGrid: makePatternFromCoords([
      [1, 4, 3], [1, 12, 3],
      [2, 0, 2], [2, 2, 1], [2, 4, 2], [2, 6, 1],
      [2, 8, 2], [2, 10, 1], [2, 12, 2], [2, 14, 1],
      [3, 6, 2], [3, 14, 2],
    ]),
    guides: [
      { r: 0, c: 0, kind: 'accent' },
      { r: 0, c: 10, kind: 'normal' },
      { r: 1, c: 7, kind: 'ghost' },
      { r: 1, c: 9, kind: 'ghost' },
      { r: 1, c: 15, kind: 'ghost' },
    ],
  },
];

function computeRowAccuracy(user: SequencerPattern, ref: SequencerPattern, r: number): number {
  let active = 0;
  let score = 0;
  for (let c = 0; c < 16; c++) {
    const u = (user[r]?.[c] ?? 0) > 0;
    const t = (ref[r]?.[c] ?? 0) > 0;
    if (t) {
      active++;
      if (u) score += 1;
    } else if (u) {
      score -= 0.5;
    }
  }
  return active > 0 ? Math.max(0, Math.min(1, score / active)) : 1;
}

export function StepSequencerTrainer({
  skillProfile,
  prereqSatisfied,
  sessionContext,
  stopSignalRef,
  onRecordAttempt,
}: StepSequencerTrainerProps) {
  const [mode, setMode] = useState<'learn' | 'free' | 'exam'>(() =>
    skillProfile.status === 'mastered' ? 'free' : 'learn'
  );
  const [lessonIdx, setLessonIdx] = useState(0);
  const [brush, setBrush] = useState<StepVelocity>(GUIDED_LESSONS[0].defaultBrush);
  const [bpm, setBpm] = useState(GUIDED_LESSONS[0].defaultBpm);
  const [swingPct, setSwingPct] = useState(GUIDED_LESSONS[0].defaultSwing);
  const [grid, setGrid] = useState<SequencerPattern>(() => cloneGrid(GUIDED_LESSONS[0].seedGrid));
  const [playingId, setPlayingId] = useState<'user' | 'ref' | 'demo_flat' | 'demo_dyn' | 'demo_sw0' | 'demo_sw24' | null>(null);
  const [activeStep, setActiveStep] = useState(-1);
  const [hasAuditionedSwing, setHasAuditionedSwing] = useState(false);

  // Exam state: 2 ear-to-grid reconstructions + 2 authored grooves
  const [examStep, setExamStep] = useState<0 | 1 | 2 | 3>(0);
  const [savedRecon0, setSavedRecon0] = useState<SequencerPattern>(() => makeEmptyGrid());
  const [savedRecon1, setSavedRecon1] = useState<SequencerPattern>(() => makeEmptyGrid());
  const [savedTechno, setSavedTechno] = useState<SequencerPattern>(() => makeEmptyGrid());
  const [outcome, setOutcome] = useState<EvaluationOutcome | null>(null);
  const [rowDiag, setRowDiag] = useState<number[] | null>(null);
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

  const loadLesson = (idx: number) => {
    stopAudio();
    const spec = GUIDED_LESSONS[idx];
    setMode('learn');
    setLessonIdx(idx);
    setGrid(cloneGrid(spec.seedGrid));
    setBpm(spec.defaultBpm);
    setSwingPct(spec.defaultSwing);
    setBrush(spec.defaultBrush);
    setHasAuditionedSwing(false);
    setOutcome(null);
  };

  const currentLesson = GUIDED_LESSONS[lessonIdx];

  const lessonPassed = useMemo(() => {
    if (mode !== 'learn') return false;
    if (lessonIdx === 0) {
      return grid[0][0] > 0 && grid[0][4] > 0 && grid[0][8] > 0 && grid[0][12] > 0;
    }
    if (lessonIdx === 1) {
      return (
        grid[0][0] > 0 &&
        grid[0][4] > 0 &&
        grid[0][8] > 0 &&
        grid[0][12] > 0 &&
        grid[1][4] > 0 &&
        grid[1][12] > 0 &&
        grid[3][2] > 0 &&
        grid[3][6] > 0 &&
        grid[3][10] > 0 &&
        grid[3][14] > 0
      );
    }
    if (lessonIdx === 2) {
      const ghostHats = grid[2].filter((v) => v === 1).length;
      return grid[0][0] === 3 && ghostHats >= 2;
    }
    if (lessonIdx === 3) {
      return swingPct >= 15 && hasAuditionedSwing;
    }
    // Lesson 5: 2-Step DnB
    const hasSyncKick = [8, 9, 10, 11].some((c) => grid[0][c] > 0);
    const noFourOnFloor = grid[0][4] === 0 && grid[0][12] === 0;
    const hasGhostSnare = grid[1].some((v) => v === 1);
    return grid[0][0] > 0 && hasSyncKick && noFourOnFloor && grid[1][4] > 0 && grid[1][12] > 0 && hasGhostSnare;
  }, [grid, hasAuditionedSwing, lessonIdx, mode, swingPct]);

  const startLoop = async (source: 'user' | 'ref' | 'demo_flat' | 'demo_dyn' | 'demo_sw0' | 'demo_sw24') => {
    if (playingId === source) {
      stopAudio();
      return;
    }
    await synthEngine.unlock();
    stopAudio();
    setPlayingId(source);
    if (source === 'user' && swingPct >= 15) setHasAuditionedSwing(true);
    if (source === 'demo_sw24') {
      setSwingPct(24);
      setHasAuditionedSwing(true);
    }
    if (source === 'demo_sw0') {
      setSwingPct(0);
    }

    const refChallenge = examStep === 1 ? SEQUENCER_CHALLENGES[1] : SEQUENCER_CHALLENGES[0];
    synthEngine.startSequencerLoop({
      getGrid: () => {
        if (source === 'ref') return refChallenge.reference;
        if (source === 'demo_flat') return DEMO_FLAT_PATTERN;
        if (source === 'demo_dyn') return DEMO_DYNAMIC_PATTERN;
        if (source === 'demo_sw0' || source === 'demo_sw24') return LESSON_SWING_SEED;
        return gridRef.current;
      },
      getBpm: () => {
        if (source === 'ref') return refChallenge.bpm;
        if (source === 'demo_flat' || source === 'demo_dyn') return 134;
        if (source === 'demo_sw0' || source === 'demo_sw24') return 128;
        return bpmRef.current;
      },
      getSwingPct: () => {
        if (source === 'ref') return refChallenge.swingPct;
        if (source === 'demo_sw0') return 0;
        if (source === 'demo_sw24') return 24;
        if (source === 'demo_flat' || source === 'demo_dyn') return 0;
        return swingRef.current;
      },
      onStep: (s) => setActiveStep(s),
    });
  };

  const auditionRow = async (row: 0 | 1 | 2 | 3, vel?: StepVelocity) => {
    await synthEngine.unlock();
    synthEngine.playSequencerHit(row, vel ?? (brush === 0 ? 2 : brush), bpm >= 160);
  };

  const selectBrush = async (nextBrush: StepVelocity) => {
    setBrush(nextBrush);
    if (nextBrush > 0) {
      await synthEngine.unlock();
      // Audition on Snare so the loudness difference (Ghost vs Normal vs Accent) is immediately obvious!
      synthEngine.playSequencerHit(1, nextBrush, bpm >= 160);
    }
  };

  const paintStep = (r: 0 | 1 | 2 | 3, c: number) => {
    const curr = gridRef.current[r]?.[c] ?? 0;
    const nextVal: StepVelocity = brush === 0 ? 0 : curr === brush ? 0 : brush;
    setGrid((prev) => {
      const next = cloneGrid(prev);
      next[r][c] = nextVal;
      gridRef.current = next;
      return next;
    });
    if (nextVal > 0 && playingId === null) {
      void synthEngine.unlock().then(() => {
        synthEngine.playSequencerHit(r, nextVal, bpm >= 160);
      });
    }
  };

  const switchToExam = () => {
    stopAudio();
    setMode('exam');
    setOutcome(null);
    setRowDiag(null);
    setExamStep(0);
    setGrid(makeEmptyGrid());
    setBpm(SEQUENCER_CHALLENGES[0].bpm);
    setSwingPct(0);
    setBrush(2);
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
    const perRow = [0, 1, 2, 3].map((r) => {
      const a0 = computeRowAccuracy(savedRecon0, SEQUENCER_CHALLENGES[0].reference, r);
      const a1 = computeRowAccuracy(savedRecon1, SEQUENCER_CHALLENGES[1].reference, r);
      return Math.round(((a0 + a1) / 2) * 100);
    });
    setRowDiag(perRow);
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

  const guideMap = useMemo(() => {
    const map = new Map<string, 'normal' | 'accent' | 'ghost'>();
    if (mode === 'learn') {
      for (const g of currentLesson.guides) {
        map.set(`${g.r}-${g.c}`, g.kind);
      }
    }
    return map;
  }, [currentLesson.guides, mode]);

  return (
    <section className="deck-panel">
      <div className="panel-header">
        <div>
          <h2>MP-1.1 · 16-Step 鼓机与律动编程（蓝牙安全）</h2>
          <p>
            点左侧任意鼓名可随时试听单音；先走完 <strong>5 课零基础互动阶梯</strong>，再自由玩或冲击认证！
          </p>
        </div>
        <div className="row-actions">
          <div className="segmented-switch">
            <button
              id="btn-mp-mode-learn"
              type="button"
              className={`segmented-btn ${mode === 'learn' ? 'active' : ''}`}
              onClick={() => {
                if (mode !== 'learn') loadLesson(lessonIdx);
              }}
            >
              5 课从零学鼓机
            </button>
            <button
              id="btn-mp-mode-free"
              type="button"
              className={`segmented-btn ${mode === 'free' ? 'active' : ''}`}
              onClick={() => {
                stopAudio();
                setMode('free');
                setOutcome(null);
                setGrid(cloneGrid(SEQUENCER_CHALLENGES[0].reference));
                setBpm(134);
                setSwingPct(0);
              }}
            >
              自由玩鼓机
            </button>
            <button
              id="btn-mp-mode-exam"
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

      {/* Mode 1: 5-Lesson Zero-to-Groove Guided Ladder */}
      {mode === 'learn' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 14 }}>
          <div className="subskill-strip" role="tablist" aria-label="鼓机 5 课教程">
            {GUIDED_LESSONS.map((les) => (
              <button
                key={les.id}
                id={`btn-seq-lesson-${les.id + 1}`}
                type="button"
                className={`subskill-pill ${lessonIdx === les.id ? 'active' : ''}`}
                onClick={() => loadLesson(les.id)}
              >
                {les.shortTitle}
              </button>
            ))}
          </div>

          <div className={`coach-card ${lessonPassed ? 'pass' : ''}`} style={{ borderColor: lessonPassed ? 'var(--emerald)' : 'var(--amber)' }}>
            <div className="coach-row">
              <strong>{currentLesson.title}</strong>
              <span>{currentLesson.goal}</span>
            </div>

            {lessonIdx === 2 && (
              <div className="row-actions">
                <button
                  id="btn-demo-vel-flat"
                  type="button"
                  className={`btn ${playingId === 'demo_flat' ? 'btn-primary' : ''}`}
                  onClick={() => void startLoop('demo_flat')}
                >
                  {playingId === 'demo_flat' ? '■ 停止' : '▶ 对比 A：全是标准力度（机械呆板）'}
                </button>
                <button
                  id="btn-demo-vel-dyn"
                  type="button"
                  className={`btn ${playingId === 'demo_dyn' ? 'btn-emerald' : ''}`}
                  onClick={() => void startLoop('demo_dyn')}
                >
                  {playingId === 'demo_dyn' ? '■ 停止' : '▶ 对比 B：重音 ! + Ghost 轻敲 g（有呼吸感）'}
                </button>
              </div>
            )}

            {lessonIdx === 3 && (
              <div className="row-actions">
                <button
                  id="btn-demo-swing-0"
                  type="button"
                  className={`btn ${playingId === 'demo_sw0' ? 'btn-primary' : ''}`}
                  onClick={() => void startLoop('demo_sw0')}
                >
                  {playingId === 'demo_sw0' ? '■ 停止' : '▶ 对比：Swing 0%（笔直齐步走）'}
                </button>
                <button
                  id="btn-demo-swing-24"
                  type="button"
                  className={`btn ${playingId === 'demo_sw24' ? 'btn-emerald' : ''}`}
                  onClick={() => void startLoop('demo_sw24')}
                >
                  {playingId === 'demo_sw24' ? '■ 停止' : '▶ 对比：Swing 24%（偶数格微延摇摆）'}
                </button>
              </div>
            )}

            {lessonPassed && (
              <div className="row-actions" style={{ marginTop: 4 }}>
                <span className="mono" style={{ color: 'var(--emerald)', fontWeight: 700 }}>
                  ✓ 本课目标已达成！
                </span>
                {lessonIdx < GUIDED_LESSONS.length - 1 ? (
                  <button
                    id="btn-next-seq-lesson"
                    type="button"
                    className="btn btn-emerald"
                    onClick={() => loadLesson(lessonIdx + 1)}
                  >
                    进入第 {lessonIdx + 2} 课 →
                  </button>
                ) : (
                  <button
                    id="btn-finish-seq-lessons"
                    type="button"
                    className="btn btn-emerald"
                    onClick={switchToExam}
                  >
                    🎉 5 课全通！去体验认证挑战 →
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {mode === 'exam' && !prereqSatisfied && (
        <div className="notice-strip amber" style={{ marginBottom: 14 }}>
          <span>
            完成 DJ Level 1 全部 5 关（<code>DJ-1.1~1.5</code>）后即可正式认证记档；现在可随时用 5 课学鼓机或预演挑战。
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
              setSwingPct(0);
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
              setSwingPct(0);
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
            {examStep <= 1 && ' — 先听目标示范，建议按「底鼓 → 军鼓 → 踩镲」逐行还原！'}
          </span>
          {examStep <= 1 && (
            <button type="button" className="btn btn-primary" onClick={() => void startLoop('ref')}>
              {playingId === 'ref' ? '■ 停止示范' : '▶ 听目标示范'}
            </button>
          )}
        </div>
      )}

      {/* Transport + BPM Presets + Swing */}
      <div className="row-actions" style={{ marginBottom: 12 }}>
        <button
          id="btn-play-seq-user"
          type="button"
          className={`btn ${playingId === 'user' ? 'btn-emerald' : 'btn-primary'}`}
          onClick={() => void startLoop('user')}
        >
          {playingId === 'user' ? '■ 停止播放' : '▶ 播放当前网格'}
        </button>

        <label className="volume-control">
          <span className="mono">BPM {bpm}</span>
          <input
            type="range"
            min={116}
            max={176}
            step={1}
            value={bpm}
            onChange={(e) => setBpm(Number(e.target.value))}
          />
        </label>

        {mode !== 'exam' && (
          <div className="row-actions" style={{ gap: 6 }}>
            {[
              { label: 'House 124', val: 124 },
              { label: 'Techno 134', val: 134 },
              { label: 'DnB 172', val: 172 },
            ].map((p) => (
              <button
                key={p.val}
                type="button"
                className={`btn btn-ghost mono ${bpm === p.val ? 'btn-primary' : ''}`}
                style={{ padding: '4px 8px', fontSize: 11 }}
                onClick={() => setBpm(p.val)}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}

        <label className="volume-control" title="延迟偶数 16 分格（2/4/6/8...）产生摇摆律动">
          <span className="mono">Swing {swingPct}%</span>
          <input
            type="range"
            min={0}
            max={35}
            step={1}
            value={swingPct}
            onChange={(e) => {
              const next = Number(e.target.value);
              setSwingPct(next);
              if (next >= 15 && playingId === 'user') setHasAuditionedSwing(true);
            }}
          />
        </label>
      </div>

      {/* Explicit Velocity Brush Selector (replaces opaque 4-click cycle!) */}
      <div className="brush-bar" style={{ marginBottom: 12 }} role="radiogroup" aria-label="力度画笔选择">
        <span className="mono" style={{ fontSize: 11, color: 'var(--ink-secondary)' }}>
          力度画笔（点选即试听强弱）：
        </span>
        {(
          [
            { vel: 2 as StepVelocity, label: '标准 ●（常规）' },
            { vel: 3 as StepVelocity, label: '重音 !（强拍突出）' },
            { vel: 1 as StepVelocity, label: 'Ghost g（极轻填缝）' },
            { vel: 0 as StepVelocity, label: '擦除' },
          ] as const
        ).map((b) => (
          <button
            key={b.vel}
            id={`btn-brush-${b.vel}`}
            type="button"
            className={`btn ${brush === b.vel ? (b.vel === 3 ? 'btn-emerald' : 'btn-primary') : 'btn-ghost'}`}
            style={{ padding: '4px 10px', fontSize: 12 }}
            onClick={() => void selectBrush(b.vel)}
          >
            {b.label}
          </button>
        ))}
      </div>

      {/* 4 x 16 Step Matrix with Beat Groups & Clickable Drum Audition Pads */}
      <div className="seq-wrap">
        <div className="seq-grid">
          <div className="seq-row-label mono" style={{ fontSize: 10 }}>
            点鼓名试听 🔊
          </div>
          {[1, 2, 3, 4].map((beatNum) => (
            <div key={beatNum} className="seq-beat-group mono">
              第 {beatNum} 拍
            </div>
          ))}

          <div className="seq-row-label" />
          {Array.from({ length: 16 }, (_, c) => (
            <div
              key={c}
              className={`seq-step-head mono ${c % 4 === 0 ? 'downbeat' : ''} ${activeStep === c ? 'active' : ''}`}
            >
              {c + 1}
            </div>
          ))}

          {DRUM_ROWS.map((item) => (
            <div key={item.name} className="seq-row-contents">
              <button
                id={`btn-audition-row-${item.row}`}
                type="button"
                className="seq-row-btn mono"
                onClick={() => void auditionRow(item.row)}
                title={`点击试听 ${item.name}`}
              >
                <span>🔊 {item.name}</span>
                <small>{item.role}</small>
              </button>
              {Array.from({ length: 16 }, (_, c) => {
                const v = grid[item.row][c];
                const guide = guideMap.get(`${item.row}-${c}`);
                const showGuide =
                  Boolean(guide) &&
                  (v === 0 || (guide === 'accent' && v !== 3) || (guide === 'ghost' && v !== 1));
                return (
                  <button
                    key={c}
                    type="button"
                    aria-label={`${item.name} 第 ${c + 1} 格 ${VEL_NAMES[v]}`}
                    className={`seq-pad vel-${v} ${c % 4 === 0 ? 'beat-start' : ''} ${activeStep === c ? 'playing' : ''} ${
                      showGuide ? (guide === 'ghost' ? 'guide-target-ghost' : 'guide-target') : ''
                    }`}
                    onClick={() => paintStep(item.row, c)}
                  >
                    {v === 1 ? 'g' : v === 3 ? '!' : v === 2 ? '●' : showGuide ? (guide === 'ghost' ? 'g' : guide === 'accent' ? '!' : '+') : ''}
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

          {rowDiag && (
            <div className="notice-strip" style={{ marginTop: 10 }}>
              <span className="mono">
                分轨还原明细：Kick {rowDiag[0]}% ｜ Snare {rowDiag[1]}% ｜ Closed Hat {rowDiag[2]}% ｜ Open Hat {rowDiag[3]}%
              </span>
            </div>
          )}

          <div className={`coach-card ${outcome.passed ? 'pass' : 'fail'}`} style={{ marginTop: 12 }}>
            <div className="coach-row">
              <strong>核心诊断：</strong>
              <span>{outcome.feedback.feedBack}</span>
            </div>
            <div className="coach-row">
              <strong>怎么改：</strong>
              <span>{outcome.feedback.feedForward}</span>
            </div>
            <div className="row-actions">
              {!outcome.passed && (
                <button type="button" className="btn btn-primary" onClick={() => loadLesson(0)}>
                  回到「5 课从零学鼓机」补强 →
                </button>
              )}
              <button type="button" className="btn btn-ghost" onClick={switchToExam}>
                重新挑战
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
