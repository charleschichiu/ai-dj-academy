import { useCallback, useEffect, useRef, useState } from 'react';
import { synthEngine } from '../audio/synthEngine';
import { FREQ_CLASH_BANK, SECTION_CLASSIFY_BANK, STEM_DETECT_BANK } from '../data/curriculumBank';
import {
  evaluateFrequencyBands,
  evaluatePhrasingStructure,
  type EvaluationOutcome,
} from '../engine/scoring';
import type {
  AttemptRecord,
  BandStemChoice,
  ClashChoice,
  SectionTag,
  SessionContext,
  SkillId,
  SkillProfile,
} from '../types';

interface Level1AudioLabProps {
  skillId: 'DJ-1.4' | 'DJ-1.5';
  skillProfile: SkillProfile;
  prereqSatisfied: boolean;
  sessionContext: SessionContext;
  stopSignalRef?: React.MutableRefObject<(() => void) | null>;
  onRecordAttempt: (attempt: AttemptRecord) => Promise<void>;
  onNavigateSkill?: (target: SkillId) => void;
}

const SECTION_OPTIONS: Array<{ value: SectionTag; label: string }> = [
  { value: 'intro', label: 'Intro（极简起歌）' },
  { value: 'breakdown', label: 'Breakdown（抽鼓留白）' },
  { value: 'buildup', label: 'Build-up（蓄力滚奏）' },
  { value: 'drop', label: 'Drop（满能爆发）' },
  { value: 'outro', label: 'Outro（收尾出歌）' },
];

const BAND_OPTIONS: Array<{ value: BandStemChoice; label: string }> = [
  { value: 'kick', label: 'Kick 底鼓瞬态' },
  { value: 'bass', label: 'Sub Bass 持续低音' },
  { value: 'mid', label: 'Mid 中频和弦/军鼓' },
  { value: 'high', label: 'High 高频踩镲' },
];

const CLASH_OPTIONS: Array<{ value: ClashChoice; label: string }> = [
  { value: 'low_clash', label: '低频打架（双贝斯浑浊）' },
  { value: 'mid_clash', label: '中频冲突（和弦/旋律打架）' },
  { value: 'high_clash', label: '高频刺耳（踩镲过密毛刺）' },
  { value: 'clean_blend', label: '干净融合（无明显冲突）' },
];

export function Level1AudioLab({
  skillId,
  skillProfile,
  prereqSatisfied,
  sessionContext,
  stopSignalRef,
  onRecordAttempt,
  onNavigateSkill,
}: Level1AudioLabProps) {
  const [phase, setPhase] = useState<'brief' | 'part1' | 'part2' | 'result'>('brief');
  const [isPlaying, setIsPlaying] = useState(false);
  const [outcome, setOutcome] = useState<EvaluationOutcome | null>(null);
  const [startedMs, setStartedMs] = useState(() => Date.now());

  // DJ-1.4 state
  const [secIdx, setSecIdx] = useState(0);
  const [secAnswers, setSecAnswers] = useState<Array<{ questionId: string; choice: SectionTag }>>([]);
  const [secPicked, setSecPicked] = useState<SectionTag | null>(null);
  const [phraseStyle, setPhraseStyle] = useState<'techno' | 'dnb_2step'>('techno');
  const [markCount, setMarkCount] = useState(0);
  const phraseMarksRef = useRef<number[]>([]);

  // DJ-1.5 live band solo/mute lab state
  const [labActive, setLabActive] = useState(false);
  const [labBands, setLabBands] = useState({ kick: true, bass: true, mid: true, high: true });
  const labBandsRef = useRef(labBands);
  useEffect(() => {
    labBandsRef.current = labBands;
  }, [labBands]);

  // DJ-1.5 quiz state
  const [stemIdx, setStemIdx] = useState(0);
  const [stemAnswers, setStemAnswers] = useState<Array<{ questionId: string; choice: BandStemChoice }>>([]);
  const [stemPicked, setStemPicked] = useState<BandStemChoice | null>(null);
  const [clashIdx, setClashIdx] = useState(0);
  const [clashAnswers, setClashAnswers] = useState<Array<{ questionId: string; choice: ClashChoice }>>([]);
  const [clashPicked, setClashPicked] = useState<ClashChoice | null>(null);

  const stopAll = useCallback(() => {
    synthEngine.stopAll();
    setIsPlaying(false);
    setLabActive(false);
  }, []);

  useEffect(() => {
    if (stopSignalRef) stopSignalRef.current = stopAll;
    return () => {
      if (stopSignalRef) stopSignalRef.current = null;
      synthEngine.stopAll();
    };
  }, [stopAll, stopSignalRef]);

  // ==================== DJ-1.4 Handlers ====================
  const playSectionDemo = async (section: SectionTag, style: 'techno' | 'dnb_2step' = 'techno', fakeout = false) => {
    await synthEngine.unlock();
    stopAll();
    setIsPlaying(true);
    synthEngine.playSectionClip(section, style, fakeout, () => setIsPlaying(false));
  };

  const currentSecQ = SECTION_CLASSIFY_BANK[secIdx];
  const selectSecOption = (choice: SectionTag) => {
    if (secPicked) return;
    stopAll();
    setSecPicked(choice);
    setSecAnswers((prev) => [...prev, { questionId: currentSecQ.id, choice }]);
  };

  const nextSecQ = () => {
    stopAll();
    if (secIdx + 1 < SECTION_CLASSIFY_BANK.length) {
      setSecIdx((i) => i + 1);
      setSecPicked(null);
    } else {
      setPhase('part2');
      phraseMarksRef.current = [];
      setMarkCount(0);
    }
  };

  const startPhraseCatcher = async () => {
    await synthEngine.unlock();
    stopAll();
    phraseMarksRef.current = [];
    setMarkCount(0);
    setIsPlaying(true);
    synthEngine.startPhraseArrangementTrack(
      phraseStyle,
      () => {},
      (boundaryAudioTimes, beatDur) => {
        setIsPlaying(false);
        const evalRes = evaluatePhrasingStructure({
          sectionQuestions: SECTION_CLASSIFY_BANK,
          sectionAnswers: secAnswers,
          phraseMarkAudioTimes: phraseMarksRef.current,
          boundaryAudioTimes,
          beatDurationSec: beatDur,
        });
        setOutcome(evalRes);
        setPhase('result');
        const att: AttemptRecord = {
          attemptId: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          skillId: 'DJ-1.4',
          sessionContext,
          countedForMastery: prereqSatisfied,
          lessonStep: 'transfer_test',
          scaffoldLevel: 'L0_blind',
          trackId: phraseStyle === 'dnb_2step' ? 'dnb-172' : 'techno-134',
          isUnseenTrack: true,
          trackBpm: phraseStyle === 'dnb_2step' ? 172 : 138,
          calibrationId: 'bluetooth_immune',
          startedAt: new Date(startedMs).toISOString(),
          durationSec: Math.max(10, Math.round((Date.now() - startedMs) / 1000)),
          rawEvents: phraseMarksRef.current.map((t) => ({ tAudio: t, type: 'phrase_mark' as const })),
          metrics: evalRes.metrics,
          passed: evalRes.passed,
          detectedErrorCodes: evalRes.detectedErrorCodes,
        };
        void onRecordAttempt(att);
      }
    );
  };

  const markPhraseBoundary = useCallback(
    (timeStamp?: number) => {
      if (!isPlaying) return;
      const tAudio = synthEngine.eventTimeToAudioTime(timeStamp);
      phraseMarksRef.current.push(tAudio);
      setMarkCount(phraseMarksRef.current.length);
    },
    [isPlaying]
  );

  useEffect(() => {
    if (!(skillId === 'DJ-1.4' && phase === 'part2' && isPlaying)) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        markPhraseBoundary(e.timeStamp);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [skillId, phase, isPlaying, markPhraseBoundary]);

  // ==================== DJ-1.5 Handlers ====================
  const toggleBandLab = async () => {
    if (labActive) {
      stopAll();
      return;
    }
    await synthEngine.unlock();
    stopAll();
    setLabActive(true);
    synthEngine.startBandLabLoop(() => labBandsRef.current);
  };

  const currentStemQ = STEM_DETECT_BANK[stemIdx];
  const currentClashQ = FREQ_CLASH_BANK[clashIdx];

  const playStemQ = async () => {
    await synthEngine.unlock();
    stopAll();
    setIsPlaying(true);
    synthEngine.playBandStemQuestion(currentStemQ, () => setIsPlaying(false));
  };

  const playClashQ = async () => {
    await synthEngine.unlock();
    stopAll();
    setIsPlaying(true);
    synthEngine.playFreqClashQuestion(currentClashQ, () => setIsPlaying(false));
  };

  const selectStemChoice = (choice: BandStemChoice) => {
    if (stemPicked) return;
    stopAll();
    setStemPicked(choice);
    setStemAnswers((prev) => [...prev, { questionId: currentStemQ.id, choice }]);
  };

  const nextStemQ = () => {
    stopAll();
    if (stemIdx + 1 < STEM_DETECT_BANK.length) {
      setStemIdx((i) => i + 1);
      setStemPicked(null);
    } else {
      setPhase('part2');
    }
  };

  const selectClashChoice = (choice: ClashChoice) => {
    if (clashPicked) return;
    stopAll();
    setClashPicked(choice);
    setClashAnswers((prev) => [...prev, { questionId: currentClashQ.id, choice }]);
  };

  const nextClashQ = () => {
    stopAll();
    if (clashIdx + 1 < FREQ_CLASH_BANK.length) {
      setClashIdx((i) => i + 1);
      setClashPicked(null);
      return;
    }
    const evalRes = evaluateFrequencyBands({
      stemQuestions: STEM_DETECT_BANK,
      stemAnswers,
      clashQuestions: FREQ_CLASH_BANK,
      clashAnswers,
    });
    setOutcome(evalRes);
    setPhase('result');
    const att: AttemptRecord = {
      attemptId: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      skillId: 'DJ-1.5',
      sessionContext,
      countedForMastery: prereqSatisfied,
      lessonStep: 'transfer_test',
      scaffoldLevel: 'L0_blind',
      trackId: 'techno-134',
      isUnseenTrack: true,
      trackBpm: 134,
      calibrationId: 'bluetooth_immune',
      startedAt: new Date(startedMs).toISOString(),
      durationSec: Math.max(10, Math.round((Date.now() - startedMs) / 1000)),
      rawEvents: [
        ...stemAnswers.map((a, idx) => ({ tAudio: idx, type: 'band_choice' as const, meta: `${a.questionId}:${a.choice}` })),
        ...clashAnswers.map((a, idx) => ({ tAudio: idx + 10, type: 'band_choice' as const, meta: `${a.questionId}:${a.choice}` })),
      ],
      metrics: evalRes.metrics,
      passed: evalRes.passed,
      detectedErrorCodes: evalRes.detectedErrorCodes,
    };
    void onRecordAttempt(att);
  };

  const restartLab = () => {
    stopAll();
    setOutcome(null);
    setStartedMs(Date.now());
    setSecIdx(0);
    setSecAnswers([]);
    setSecPicked(null);
    phraseMarksRef.current = [];
    setMarkCount(0);
    setStemIdx(0);
    setStemAnswers([]);
    setStemPicked(null);
    setClashIdx(0);
    setClashAnswers([]);
    setClashPicked(null);
    setPhase('part1');
  };

  const colorPct = (val: number | undefined, target: number): 'ok' | 'warn' | 'bad' => {
    if (val === undefined) return 'bad';
    if (val >= target) return 'ok';
    if (val >= target - 0.15) return 'warn';
    return 'bad';
  };

  return (
    <section className="deck-panel">
      {!prereqSatisfied && (
        <div className="notice-strip amber" style={{ marginBottom: 14 }}>
          <span>
            前置技能 <strong>DJ-1.2（抓第 1 拍放 Drop）</strong> 尚未正式通关：当前为预演体验模式（不计入正式档案）。
          </span>
        </div>
      )}

      <div className="phase-rail" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        <button
          type="button"
          className={`phase-step ${phase === 'brief' ? 'active' : ''}`}
          onClick={() => {
            stopAll();
            setPhase('brief');
          }}
        >
          <span className="phase-step-num">STEP 1–3</span>
          <strong>{skillId === 'DJ-1.4' ? '5 段落听觉示范' : '实时分轨 Solo/Mute'}</strong>
        </button>
        <button
          type="button"
          className={`phase-step ${phase === 'part1' ? 'active' : ''}`}
          onClick={() => {
            stopAll();
            setStartedMs(Date.now());
            setPhase('part1');
          }}
        >
          <span className="phase-step-num">PART 1</span>
          <strong>{skillId === 'DJ-1.4' ? '段落分类（7 题）' : '元素增减听辨（10 题）'}</strong>
        </button>
        <button
          type="button"
          className={`phase-step ${phase === 'part2' || phase === 'result' ? 'active' : ''}`}
          disabled={
            skillId === 'DJ-1.4'
              ? secAnswers.length < SECTION_CLASSIFY_BANK.length
              : stemAnswers.length < STEM_DETECT_BANK.length
          }
          onClick={() => {
            stopAll();
            setPhase('part2');
          }}
        >
          <span className="phase-step-num">PART 2</span>
          <strong>{skillId === 'DJ-1.4' ? '32 小节乐句抓边考' : '双轨冲突诊断（7 题）'}</strong>
        </button>
      </div>

      {/* BRIEF STAGE */}
      {phase === 'brief' && skillId === 'DJ-1.4' && (
        <div>
          <div className="panel-header">
            <div>
              <h2>DJ-1.4 · 听懂电子音乐的“呼吸与换挡”（蓝牙安全）</h2>
              <p>
                DJ 不是随时乱切歌，而是在每 4/8/16 小节乐句切换点（Phrase）接进下一首。点下方按钮听清 5 种段落特征：
              </p>
            </div>
            <span className={`status-tag ${skillProfile.status}`}>
              稳固度 {Math.min(skillProfile.stablePassCount ?? 0, 3)}/3
            </span>
          </div>

          <div className="row-actions" style={{ marginBottom: 16 }}>
            {SECTION_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className="btn"
                onClick={() => void playSectionDemo(opt.value, 'techno', false)}
              >
                ▶ {opt.label}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void playSectionDemo('buildup', 'dnb_2step', true)}
            >
              ▶ 听 Fakeout 假停顿
            </button>
            {isPlaying && (
              <button type="button" className="btn btn-ghost" onClick={stopAll}>
                停止
              </button>
            )}
          </div>

          <div className="row-actions">
            <button type="button" className="btn btn-primary" onClick={restartLab}>
              听明白了，开始 7 题段落测验 →
            </button>
          </div>
        </div>
      )}

      {phase === 'brief' && skillId === 'DJ-1.5' && (
        <div>
          <div className="panel-header">
            <div>
              <h2>DJ-1.5 · 拆解声音频段与识别“打架”（蓝牙安全）</h2>
              <p>
                实时打开循环，自由开关 4 层声音，亲耳分清「短促底鼓 Kick」和「持续低音 Sub Bass」——这是未来 EQ Bass Swap 的听觉地基。
              </p>
            </div>
            <span className={`status-tag ${skillProfile.status}`}>
              稳固度 {Math.min(skillProfile.stablePassCount ?? 0, 3)}/3
            </span>
          </div>

          <div className="hardware-stage" style={{ marginBottom: 18 }}>
            <div className="row-actions">
              <button
                type="button"
                className={`btn ${labActive ? 'btn-emerald' : 'btn-primary'}`}
                onClick={() => void toggleBandLab()}
              >
                {labActive ? '■ 停止实时分轨' : '▶ 启动 134 BPM 实时分轨台'}
              </button>
            </div>
            <div className="row-actions">
              {(['kick', 'bass', 'mid', 'high'] as const).map((b) => (
                <button
                  key={b}
                  type="button"
                  className={`btn ${labBands[b] ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => setLabBands((prev) => ({ ...prev, [b]: !prev[b] }))}
                >
                  {b === 'kick' && 'Kick 底鼓'}
                  {b === 'bass' && 'Sub Bass'}
                  {b === 'mid' && 'Mid 和弦/军鼓'}
                  {b === 'high' && 'High 踩镲'}
                  ：{labBands[b] ? '开' : '关'}
                </button>
              ))}
            </div>
          </div>

          <div className="row-actions">
            <button type="button" className="btn btn-primary" onClick={restartLab}>
              分清四层声音了，开始听辨考核 →
            </button>
          </div>
        </div>
      )}

      {/* DJ-1.4 PART 1: Section Classification */}
      {phase === 'part1' && skillId === 'DJ-1.4' && (
        <div>
          <div className="panel-header">
            <div>
              <h2>段落分类 · 第 {secIdx + 1} / {SECTION_CLASSIFY_BANK.length} 题</h2>
              <p>{currentSecQ.prompt}</p>
            </div>
            <span className="status-tag">{currentSecQ.style === 'dnb_2step' ? '172 BPM DnB' : '134 BPM Techno'}</span>
          </div>

          <div className="row-actions" style={{ marginBottom: 16 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void playSectionDemo(currentSecQ.section, currentSecQ.style, currentSecQ.fakeout)}
            >
              {isPlaying ? '播放中…' : '▶ 播放本段 4 小节'}
            </button>
            {isPlaying && (
              <button type="button" className="btn btn-ghost" onClick={stopAll}>
                停止
              </button>
            )}
          </div>

          <div className="choice-grid">
            {SECTION_OPTIONS.map((opt) => {
              let cls = 'choice-btn';
              if (secPicked) {
                if (opt.value === currentSecQ.section) cls += ' correct';
                else if (opt.value === secPicked) cls += ' wrong';
              }
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={cls}
                  disabled={Boolean(secPicked)}
                  onClick={() => selectSecOption(opt.value)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {secPicked && (
            <div className={`coach-card ${secPicked === currentSecQ.section ? 'pass' : 'fail'}`} style={{ marginTop: 16 }}>
              <div className="coach-row">
                <strong>{secPicked === currentSecQ.section ? '判断准确：' : '本题解析：'}</strong>
                <span>{currentSecQ.explanation}</span>
              </div>
              <div className="row-actions">
                <button type="button" className="btn btn-primary" onClick={nextSecQ}>
                  {secIdx + 1 < SECTION_CLASSIFY_BANK.length ? '下一题 →' : '进入 Part 2：32 小节乐句抓边 →'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* DJ-1.4 PART 2: 32-Bar Phrase Boundary Catcher */}
      {phase === 'part2' && skillId === 'DJ-1.4' && (
        <div>
          <div className="panel-header">
            <div>
              <h2>32 小节连续乐句抓边（每 4 小节换挡一次，共 7 个切换点）</h2>
              <p>播放中每当听到“能量换挡或新乐器进出”的第 1 拍，轻点大按钮或按空格标记 1 次。</p>
            </div>
            <div className="segmented-switch">
              <button
                type="button"
                className={`segmented-btn ${phraseStyle === 'techno' ? 'active' : ''}`}
                disabled={isPlaying}
                onClick={() => setPhraseStyle('techno')}
              >
                Techno 138
              </button>
              <button
                type="button"
                className={`segmented-btn ${phraseStyle === 'dnb_2step' ? 'active' : ''}`}
                disabled={isPlaying}
                onClick={() => setPhraseStyle('dnb_2step')}
              >
                DnB 172
              </button>
            </div>
          </div>

          <div className="hardware-stage">
            <span className="mono" style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
              {isPlaying
                ? `纯听觉盲测进行中（已隐藏小节计数）· 已标记 ${markCount} 次`
                : '盲测已准备：请完成 7 题分类后从头播放整段 32 小节'}
            </span>
            <button
              type="button"
              className="tactile-pad drop-mode"
              onPointerDown={(e) => {
                if (isPlaying) markPhraseBoundary(e.timeStamp);
                else void startPhraseCatcher();
              }}
            >
              <span className="tactile-pad-label">
                {isPlaying ? 'MARK PHRASE · 听到换挡按空格' : '▶ 开始 32 小节盲测轨道'}
              </span>
              <span className="tactile-pad-hint mono">
                每逢 4 小节段落能量换挡或新乐器进出的第 1 拍标记 1 次（误差 ±1 拍内）
              </span>
            </button>
            {isPlaying && (
              <button type="button" className="btn btn-ghost" onClick={stopAll}>
                中止
              </button>
            )}
          </div>
        </div>
      )}

      {/* DJ-1.5 PART 1: Stem Detection */}
      {phase === 'part1' && skillId === 'DJ-1.5' && (
        <div>
          <div className="panel-header">
            <div>
              <h2>元素增减听辨 · 第 {stemIdx + 1} / {STEM_DETECT_BANK.length} 题</h2>
              <p>{currentStemQ.prompt}</p>
            </div>
            <span className="status-tag">{currentStemQ.action === 'mute' ? '移除元素' : '新增元素'}</span>
          </div>

          <div className="row-actions" style={{ marginBottom: 16 }}>
            <button type="button" className="btn btn-primary" onClick={() => void playStemQ()}>
              {isPlaying ? '播放中…' : '▶ 播放对比（前 2 小节 → 后 2 小节）'}
            </button>
            {isPlaying && (
              <button type="button" className="btn btn-ghost" onClick={stopAll}>
                停止
              </button>
            )}
          </div>

          <div className="choice-grid">
            {BAND_OPTIONS.map((opt) => {
              let cls = 'choice-btn';
              if (stemPicked) {
                if (opt.value === currentStemQ.targetBand) cls += ' correct';
                else if (opt.value === stemPicked) cls += ' wrong';
              }
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={cls}
                  disabled={Boolean(stemPicked)}
                  onClick={() => selectStemChoice(opt.value)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {stemPicked && (
            <div className={`coach-card ${stemPicked === currentStemQ.targetBand ? 'pass' : 'fail'}`} style={{ marginTop: 16 }}>
              <div className="coach-row">
                <strong>{stemPicked === currentStemQ.targetBand ? '耳朵很尖：' : '解析：'}</strong>
                <span>{currentStemQ.explanation}</span>
              </div>
              <div className="row-actions">
                <button type="button" className="btn btn-primary" onClick={nextStemQ}>
                  {stemIdx + 1 < STEM_DETECT_BANK.length ? '下一题 →' : '进入 Part 2：双轨冲突诊断 →'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* DJ-1.5 PART 2: Frequency Clash */}
      {phase === 'part2' && skillId === 'DJ-1.5' && (
        <div>
          <div className="panel-header">
            <div>
              <h2>双轨频段冲突诊断 · 第 {clashIdx + 1} / {FREQ_CLASH_BANK.length} 题</h2>
              <p>{currentClashQ.prompt}</p>
            </div>
            <span className="status-tag">{currentClashQ.style === 'dnb_2step' ? '172 BPM DnB' : '134 BPM Techno'}</span>
          </div>

          <div className="row-actions" style={{ marginBottom: 16 }}>
            <button type="button" className="btn btn-primary" onClick={() => void playClashQ()}>
              {isPlaying ? '播放中…' : '▶ 播放双轨叠加片段'}
            </button>
            {isPlaying && (
              <button type="button" className="btn btn-ghost" onClick={stopAll}>
                停止
              </button>
            )}
          </div>

          <div className="choice-grid">
            {CLASH_OPTIONS.map((opt) => {
              let cls = 'choice-btn';
              if (clashPicked) {
                if (opt.value === currentClashQ.clashType) cls += ' correct';
                else if (opt.value === clashPicked) cls += ' wrong';
              }
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={cls}
                  disabled={Boolean(clashPicked)}
                  onClick={() => selectClashChoice(opt.value)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {clashPicked && (
            <div className={`coach-card ${clashPicked === currentClashQ.clashType ? 'pass' : 'fail'}`} style={{ marginTop: 16 }}>
              <div className="coach-row">
                <strong>{clashPicked === currentClashQ.clashType ? '诊断精准：' : '解析：'}</strong>
                <span>{currentClashQ.explanation}</span>
              </div>
              <div className="row-actions">
                <button type="button" className="btn btn-primary" onClick={nextClashQ}>
                  {clashIdx + 1 < FREQ_CLASH_BANK.length ? '下一题 →' : '查看综合诊断成绩 →'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* RESULT STAGE */}
      {phase === 'result' && outcome && (
        <div>
          <div className="metrics-grid">
            {skillId === 'DJ-1.4' ? (
              <>
                <div className="metric-box">
                  <div className="metric-label">段落分类 (目标 ≥85%)</div>
                  <div className={`metric-value ${colorPct(outcome.metrics.sectionAccuracy, 0.85)}`}>
                    {Math.round((outcome.metrics.sectionAccuracy ?? 0) * 100)}%
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">乐句边界命中 (目标 ≥85%)</div>
                  <div className={`metric-value ${colorPct(outcome.metrics.phraseBoundaryHitRate, 0.85)}`}>
                    {Math.round((outcome.metrics.phraseBoundaryHitRate ?? 0) * 100)}%
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="metric-box">
                  <div className="metric-label">元素增减 (目标 ≥90%)</div>
                  <div className={`metric-value ${colorPct(outcome.metrics.stemAccuracy, 0.9)}`}>
                    {Math.round((outcome.metrics.stemAccuracy ?? 0) * 100)}%
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">双轨冲突诊断 (目标 ≥85%)</div>
                  <div className={`metric-value ${colorPct(outcome.metrics.clashAccuracy, 0.85)}`}>
                    {Math.round((outcome.metrics.clashAccuracy ?? 0) * 100)}%
                  </div>
                </div>
              </>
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
              <button type="button" className="btn" onClick={restartLab}>
                重新挑战
              </button>
              {outcome.passed && onNavigateSkill && (
                <button
                  type="button"
                  className="btn btn-emerald"
                  onClick={() => onNavigateSkill(skillId === 'DJ-1.4' ? 'DJ-1.5' : 'DJ-2.1')}
                >
                  {skillId === 'DJ-1.4' ? '进入下一关：DJ-1.5 频段与冲突 →' : '进入 Level 2：DJ-2.1 双轨混音台 →'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
