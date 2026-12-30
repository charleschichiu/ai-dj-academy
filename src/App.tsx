import { useEffect, useMemo, useRef, useState } from 'react';
import { dualDeckEngine } from './audio/dualDeckEngine';
import { synthEngine } from './audio/synthEngine';
import { ArchiveDrawer } from './components/ArchiveDrawer';
import { CalibrationPanel } from './components/CalibrationPanel';
import { DualDeckTrainer } from './components/DualDeckTrainer';
import { HomeStudioTrainer } from './components/HomeStudioTrainer';
import { Level1AudioLab } from './components/Level1AudioLab';
import { LunchBreakTrainer } from './components/LunchBreakTrainer';
import { RoadmapDrawer } from './components/RoadmapDrawer';
import { StepSequencerTrainer } from './components/StepSequencerTrainer';
import { computeNextReviewState, computeStablePassCount, getDueReviewSkills } from './engine/scoring';
import {
  applySkillUnlockDag,
  arePrerequisitesMastered,
  createEmptyArchive,
  loadArchive,
  mergeArchives,
  saveArchive,
} from './storage/db';
import type {
  AttemptRecord,
  CalibrationRecord,
  ExportArchiveV1,
  SessionContext,
  SkillId,
  SkillProfile,
} from './types';

function detectIsSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua);
}

type HomeChapter = 'L1' | 'L2' | 'MP';

export default function App() {
  const [archive, setArchive] = useState<ExportArchiveV1>(() => createEmptyArchive());
  const archiveRef = useRef<ExportArchiveV1>(archive);
  const stopTrainerRef = useRef<(() => void) | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [scene, setScene] = useState<SessionContext>('home_focused');
  const [showCalibration, setShowCalibration] = useState(true);
  const [bluetoothWarmupMode, setBluetoothWarmupMode] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const [showRoadmap, setShowRoadmap] = useState(false);
  const [volume, setVolume] = useState(0.78);
  const [dismissSafariBanner, setDismissSafariBanner] = useState(false);

  // Home Studio Phase 03 Chapter & Skill Navigation
  const [homeChapter, setHomeChapter] = useState<HomeChapter>('L1');
  const [selectedSkill, setSelectedSkill] = useState<SkillId>('DJ-1.1');
  const [reviewTargetSkill, setReviewTargetSkill] = useState<SkillId | null>(null);

  const isSafari = useMemo(() => detectIsSafari(), []);

  const stopAllAudio = () => {
    stopTrainerRef.current?.();
    synthEngine.stopAll();
    dualDeckEngine.stopAll();
  };

  const commitArchive = async (next: ExportArchiveV1) => {
    archiveRef.current = next;
    setArchive(next);
    await saveArchive(next);
  };

  useEffect(() => {
    void loadArchive().then((data) => {
      archiveRef.current = data;
      setArchive(data);
      if (data.calibrations.length > 0) {
        const latest = data.calibrations[data.calibrations.length - 1];
        setBluetoothWarmupMode(!latest.isTimingQualified);
      }
      // Smart landing: if DJ-1.2 is mastered, default to next unmastered skill (DJ-1.3 or DJ-2.1)
      const s12 = data.skills.find((s) => s.skillId === 'DJ-1.2');
      const s13 = data.skills.find((s) => s.skillId === 'DJ-1.3');
      if (s12?.status === 'mastered') {
        if (s13?.status !== 'mastered') {
          setHomeChapter('L1');
          setSelectedSkill('DJ-1.3');
        } else {
          setHomeChapter('L2');
          setSelectedSkill('DJ-2.1');
        }
      }
      setLoaded(true);
    });
  }, []);

  const latestCalibration =
    archive.calibrations.length > 0 ? archive.calibrations[archive.calibrations.length - 1] : null;

  const dueReviews = useMemo(
    () => getDueReviewSkills(archive.skills, scene),
    [archive.skills, scene]
  );

  const navigateToSkill = (skillId: SkillId, asReview = false) => {
    stopAllAudio();
    setReviewTargetSkill(asReview ? skillId : null);
    if (scene === 'lunch_quick' && (skillId === 'DJ-1.3' || skillId === 'DJ-1.4' || skillId === 'DJ-1.5' || skillId === 'MP-1.1')) {
      setSelectedSkill(skillId);
      return;
    }
    setScene('home_focused');
    setShowCalibration(false);
    setSelectedSkill(skillId);
    if (skillId.startsWith('DJ-1.')) setHomeChapter('L1');
    else if (skillId.startsWith('DJ-2.')) setHomeChapter('L2');
    else setHomeChapter('MP');
  };

  const handleCalibrationComplete = async (record: CalibrationRecord) => {
    const curr = archiveRef.current;
    const next: ExportArchiveV1 = {
      ...curr,
      calibrations: [...curr.calibrations, record],
    };
    await commitArchive(next);
  };

  const handleRecordAttempt = async (attempt: AttemptRecord) => {
    const curr = archiveRef.current;
    const prereqOk = arePrerequisitesMastered(curr.skills, attempt.skillId);
    const effectiveCountedForMastery = attempt.countedForMastery && prereqOk;
    const normalizedAttempt: AttemptRecord = {
      ...attempt,
      countedForMastery: effectiveCountedForMastery,
    };
    const nextAttempts = [...curr.attempts, normalizedAttempt];

    const updatedSkills: SkillProfile[] = curr.skills.map((skill) => {
      if (skill.skillId !== normalizedAttempt.skillId) return skill;

      const attemptIds = [...skill.attemptIds, normalizedAttempt.attemptId];
      const stablePassCount = computeStablePassCount(nextAttempts, skill.skillId);
      const dominantErrorCodes = Array.from(
        new Set([...skill.dominantErrorCodes, ...normalizedAttempt.detectedErrorCodes])
      ).slice(-5);

      // Bluetooth C-tier or prereq-preview attempts are recorded append-only and NEVER mutate formal mastery!
      if (!effectiveCountedForMastery) {
        return { ...skill, attemptIds, stablePassCount };
      }

      const isTransferOrReview =
        normalizedAttempt.lessonStep === 'transfer_test' ||
        normalizedAttempt.lessonStep === 'delayed_review' ||
        skill.tier === 'B_bluetooth_safe';

      if (isTransferOrReview) {
        const nextReview = computeNextReviewState(skill, normalizedAttempt.passed);
        return {
          ...skill,
          ...nextReview,
          stablePassCount,
          currentScaffold: normalizedAttempt.passed ? 'L0_blind' : skill.currentScaffold,
          dominantErrorCodes,
          attemptIds,
        };
      }

      // Protect already-mastered skills from being downgraded by optional warmup/practice runs
      if (skill.status === 'mastered') {
        return {
          ...skill,
          stablePassCount,
          dominantErrorCodes,
          attemptIds,
        };
      }

      return {
        ...skill,
        status: (normalizedAttempt.passed ? 'transfer_pending' : 'corrective') as SkillProfile['status'],
        currentScaffold: (normalizedAttempt.passed ? 'L1_minimal' : skill.currentScaffold) as SkillProfile['currentScaffold'],
        stablePassCount,
        dominantErrorCodes,
        attemptIds,
      };
    });

    const finalSkills = applySkillUnlockDag(updatedSkills);

    const next: ExportArchiveV1 = {
      ...curr,
      skills: finalSkills,
      attempts: nextAttempts,
    };
    await commitArchive(next);
  };

  const handleImportMerge = async (incoming: ExportArchiveV1) => {
    const merged = mergeArchives(archiveRef.current, incoming);
    await commitArchive(merged);
  };

  const handleVolumeChange = (v: number) => {
    setVolume(v);
    synthEngine.setMasterVolume(v);
    dualDeckEngine.setMasterVolume(v);
  };

  const envCapsuleText = !latestCalibration
    ? '未校准 · 点击 10 秒测延迟'
    : latestCalibration.isTimingQualified
      ? `低延迟监听 · ${latestCalibration.measuredOffsetMs}ms`
      : `蓝牙/高延迟 · ${latestCalibration.measuredOffsetMs}ms`;

  const envLedClass = !latestCalibration
    ? ''
    : latestCalibration.isTimingQualified
      ? 'ok'
      : 'warn';

  const getSkill = (id: SkillId) => archive.skills.find((s) => s.skillId === id)!;

  return (
    <div className="app-shell">
      <header className="studio-topbar">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">
            <img src="./icon.svg" alt="" width={26} height={26} />
          </div>
          <div>
            <h1 className="brand-title">AI DJ Academy · Phase 03</h1>
            <div className="brand-sub">零基础 DJ 双轨混音与制作工坊 · 数据 100% 留存本机</div>
          </div>
        </div>

        <div className="topbar-controls">
          <div className="segmented-switch" role="tablist" aria-label="双场景模式切换">
            <button
              id="btn-scene-home"
              type="button"
              role="tab"
              aria-selected={scene === 'home_focused'}
              className={`segmented-btn ${scene === 'home_focused' ? 'active' : ''}`}
              onClick={() => {
                stopAllAudio();
                setScene('home_focused');
              }}
            >
              居家深度 · 30min
            </button>
            <button
              id="btn-scene-lunch"
              type="button"
              role="tab"
              aria-selected={scene === 'lunch_quick'}
              className={`segmented-btn ${scene === 'lunch_quick' ? 'active' : ''}`}
              onClick={() => {
                stopAllAudio();
                setScene('lunch_quick');
              }}
            >
              午休轻练 · 蓝牙友好
            </button>
          </div>

          <button
            id="btn-env-capsule"
            type="button"
            className="env-capsule"
            onClick={() => {
              stopAllAudio();
              setScene('home_focused');
              setShowCalibration(true);
            }}
            title="查看或重新执行 10 秒音频延迟校准"
          >
            <span className={`led-dot ${envLedClass}`} />
            <span className="mono">{envCapsuleText}</span>
          </button>

          <label className="volume-control" title="调整主输出音量（午休办公建议调低）">
            <span>音量</span>
            <input
              id="input-master-volume"
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
            />
          </label>

          <button
            id="btn-open-roadmap"
            type="button"
            className="btn"
            onClick={() => {
              stopAllAudio();
              setShowRoadmap(true);
            }}
          >
            课程路线图
          </button>

          <button
            id="btn-open-archive"
            type="button"
            className="btn"
            onClick={() => {
              stopAllAudio();
              setShowArchive(true);
            }}
          >
            档案 ({archive.attempts.length})
          </button>
        </div>
      </header>

      <main className="main-container">
        {isSafari && !dismissSafariBanner && (
          <div className="notice-strip amber">
            <span>
              检测到你正在使用 Safari：Safari 连续 7 天未打开可能会清理本地缓存，且不支持后续阶段的真控制器 MIDI 联调。
              建议在 MacBook 上使用 <strong>Microsoft Edge</strong> 打开并一键安装到程序坞（Dock）。
            </span>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setDismissSafariBanner(true)}
            >
              知道了
            </button>
          </div>
        )}

        {/* Dual-Track Spaced Review Banner (max 2 due items per CURRICULUM §4.4) */}
        {loaded && dueReviews.length > 0 && (
          <div className="notice-strip amber" role="region" aria-label="到期复测提醒">
            <span>
              <strong>到期复测（今日最多 2 项）：</strong>
              {dueReviews.map((s) => `${s.skillId} ${s.name.split(' (')[0]}`).join('、')}
            </span>
            <div className="row-actions">
              {dueReviews.map((s) => (
                <button
                  key={s.skillId}
                  type="button"
                  className="btn btn-primary"
                  onClick={() => navigateToSkill(s.skillId, true)}
                >
                  复测 {s.skillId}
                </button>
              ))}
            </div>
          </div>
        )}

        {!loaded ? (
          <section className="deck-panel">
            <p className="mono" style={{ color: 'var(--ink-muted)' }}>
              正在加载本机能力档案...
            </p>
          </section>
        ) : scene === 'lunch_quick' ? (
          <LunchBreakTrainer
            key={`lunch-${selectedSkill}`}
            skills={archive.skills}
            initialSubMode={
              selectedSkill === 'DJ-1.3'
                ? 'bpm_compare'
                : selectedSkill === 'DJ-1.4'
                  ? 'dj_1_4'
                  : selectedSkill === 'DJ-1.5'
                    ? 'dj_1_5'
                    : selectedSkill === 'MP-1.1'
                      ? 'mp_1_1'
                      : 'ear_judge'
            }
            modalOpen={showRoadmap || showArchive}
            stopSignalRef={stopTrainerRef}
            onRecordAttempt={handleRecordAttempt}
            onNavigateSkill={(id) => navigateToSkill(id)}
          />
        ) : showCalibration ? (
          <CalibrationPanel
            latestCalibration={latestCalibration}
            stopSignalRef={stopTrainerRef}
            onCalibrationComplete={handleCalibrationComplete}
            onSwitchToLunch={() => {
              stopAllAudio();
              setScene('lunch_quick');
            }}
            onProceedToPractice={(isBtWarmup) => {
              setBluetoothWarmupMode(isBtWarmup);
              setShowCalibration(false);
            }}
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Phase 03 Unified 3-Chapter Navigation Bar (resolves FB-006!) */}
            <div className="chapter-nav" role="tablist" aria-label="居家学习章节">
              <button
                id="chapter-l1"
                type="button"
                role="tab"
                aria-selected={homeChapter === 'L1'}
                className={`btn ${homeChapter === 'L1' ? 'btn-primary' : ''}`}
                onClick={() => {
                  stopAllAudio();
                  setHomeChapter('L1');
                  if (!selectedSkill.startsWith('DJ-1.')) setSelectedSkill('DJ-1.3');
                }}
              >
                Level 1 · 听觉与节奏基座 (DJ-1.1~1.5)
              </button>
              <button
                id="chapter-l2"
                type="button"
                role="tab"
                aria-selected={homeChapter === 'L2'}
                className={`btn ${homeChapter === 'L2' ? 'btn-primary' : ''}`}
                onClick={() => {
                  stopAllAudio();
                  setHomeChapter('L2');
                  if (!selectedSkill.startsWith('DJ-2.')) setSelectedSkill('DJ-2.1');
                }}
              >
                Level 2 · 第一次双轨混音 (DJ-2.1~2.5)
              </button>
              <button
                id="chapter-mp"
                type="button"
                role="tab"
                aria-selected={homeChapter === 'MP'}
                className={`btn ${homeChapter === 'MP' ? 'btn-primary' : ''}`}
                onClick={() => {
                  stopAllAudio();
                  setHomeChapter('MP');
                  setSelectedSkill('MP-1.1');
                }}
              >
                制作彩蛋 · 基础鼓机 (MP-1.1a)
              </button>
            </div>

            {/* Level 1 Sub-skill Pills */}
            {homeChapter === 'L1' && (
              <>
                <div className="subskill-strip" role="tablist" aria-label="Level 1 关卡">
                  {(['DJ-1.1', 'DJ-1.3', 'DJ-1.4', 'DJ-1.5'] as const).map((id) => {
                    const isPadGroup = id === 'DJ-1.1';
                    const active = isPadGroup
                      ? selectedSkill === 'DJ-1.1' || selectedSkill === 'DJ-1.2'
                      : selectedSkill === id;
                    const s = getSkill(id);
                    const mastered = isPadGroup
                      ? getSkill('DJ-1.1').status === 'mastered' && getSkill('DJ-1.2').status === 'mastered'
                      : s.status === 'mastered';
                    return (
                      <button
                        key={id}
                        id={`pill-${id.toLowerCase().replace('.', '-')}`}
                        type="button"
                        className={`subskill-pill ${mastered ? 'mastered' : ''} ${active ? 'active' : ''}`}
                        onClick={() => navigateToSkill(id)}
                      >
                        <span className="pill-dot" />
                        {id === 'DJ-1.1' && 'DJ-1.1 / 1.2 稳拍与放 Drop'}
                        {id === 'DJ-1.3' && 'DJ-1.3 BPM 盲听'}
                        {id === 'DJ-1.4' && 'DJ-1.4 乐句与段落'}
                        {id === 'DJ-1.5' && 'DJ-1.5 频段与冲突'}
                      </button>
                    );
                  })}
                </div>

                {(selectedSkill === 'DJ-1.1' || selectedSkill === 'DJ-1.2') && (
                  <HomeStudioTrainer
                    key={selectedSkill}
                    skills={archive.skills}
                    attempts={archive.attempts}
                    calibration={latestCalibration}
                    bluetoothWarmupMode={bluetoothWarmupMode}
                    stopTrainerRef={stopTrainerRef}
                    initialSkill={selectedSkill === 'DJ-1.2' ? 'DJ-1.2' : 'DJ-1.1'}
                    onRecordAttempt={handleRecordAttempt}
                    onOpenCalibration={() => setShowCalibration(true)}
                    onNavigateSkill={(target) => navigateToSkill(target)}
                  />
                )}

                {selectedSkill === 'DJ-1.3' && (
                  <LunchBreakTrainer
                    skills={archive.skills}
                    bpmOnlyMode
                    sessionContextOverride="home_focused"
                    stopSignalRef={stopTrainerRef}
                    onRecordAttempt={handleRecordAttempt}
                    onNavigateSkill={(target) => navigateToSkill(target)}
                  />
                )}

                {(selectedSkill === 'DJ-1.4' || selectedSkill === 'DJ-1.5') && (
                  <Level1AudioLab
                    key={selectedSkill}
                    skillId={selectedSkill}
                    skillProfile={getSkill(selectedSkill)}
                    prereqSatisfied={arePrerequisitesMastered(archive.skills, selectedSkill)}
                    sessionContext="home_focused"
                    stopSignalRef={stopTrainerRef}
                    onRecordAttempt={handleRecordAttempt}
                    onNavigateSkill={(target) => navigateToSkill(target)}
                  />
                )}
              </>
            )}

            {/* Level 2 Dual-Deck Sub-skill Pills */}
            {homeChapter === 'L2' && (
              <>
                <div className="subskill-strip" role="tablist" aria-label="Level 2 关卡">
                  {(['DJ-2.1', 'DJ-2.2', 'DJ-2.3', 'DJ-2.4', 'DJ-2.5'] as const).map((id) => {
                    const s = getSkill(id);
                    return (
                      <button
                        key={id}
                        id={`pill-${id.toLowerCase().replace('.', '-')}`}
                        type="button"
                        className={`subskill-pill ${s.status === 'mastered' ? 'mastered' : ''} ${selectedSkill === id ? 'active' : ''}`}
                        onClick={() => navigateToSkill(id)}
                      >
                        <span className="pill-dot" />
                        {id === 'DJ-2.1' && 'DJ-2.1 Cue 与起播'}
                        {id === 'DJ-2.2' && 'DJ-2.2 Tempo 对速'}
                        {id === 'DJ-2.3' && 'DJ-2.3 相位锁拍'}
                        {id === 'DJ-2.4' && 'DJ-2.4 推子交接'}
                        {id === 'DJ-2.5' && 'DJ-2.5 首次混音大考'}
                      </button>
                    );
                  })}
                </div>

                <DualDeckTrainer
                  key={`${selectedSkill}-${reviewTargetSkill === selectedSkill ? 'rev' : 'std'}`}
                  skillId={
                    selectedSkill.startsWith('DJ-2.')
                      ? (selectedSkill as 'DJ-2.1' | 'DJ-2.2' | 'DJ-2.3' | 'DJ-2.4' | 'DJ-2.5')
                      : 'DJ-2.1'
                  }
                  skillProfile={getSkill(selectedSkill.startsWith('DJ-2.') ? selectedSkill : 'DJ-2.1')}
                  prereqSatisfied={arePrerequisitesMastered(
                    archive.skills,
                    selectedSkill.startsWith('DJ-2.') ? selectedSkill : 'DJ-2.1'
                  )}
                  calibration={latestCalibration}
                  bluetoothWarmupMode={bluetoothWarmupMode}
                  isReviewMode={reviewTargetSkill === selectedSkill}
                  modalOpen={showRoadmap || showArchive}
                  stopSignalRef={stopTrainerRef}
                  onRecordAttempt={handleRecordAttempt}
                  onNavigateSkill={(target) => navigateToSkill(target)}
                />
              </>
            )}

            {/* Production Tasting Gate MP-1.1a */}
            {homeChapter === 'MP' && (
              <StepSequencerTrainer
                skillProfile={getSkill('MP-1.1')}
                prereqSatisfied={arePrerequisitesMastered(archive.skills, 'MP-1.1')}
                sessionContext="home_focused"
                calibratedOffsetMs={latestCalibration?.measuredOffsetMs ?? 0}
                modalOpen={showRoadmap || showArchive}
                stopSignalRef={stopTrainerRef}
                onRecordAttempt={handleRecordAttempt}
              />
            )}
          </div>
        )}
      </main>

      {showRoadmap && (
        <RoadmapDrawer
          skills={archive.skills}
          attempts={archive.attempts}
          onClose={() => setShowRoadmap(false)}
          onJumpSkill={(id) => navigateToSkill(id)}
        />
      )}

      {showArchive && (
        <ArchiveDrawer
          archive={archive}
          onClose={() => setShowArchive(false)}
          onImportMerge={handleImportMerge}
        />
      )}
    </div>
  );
}
