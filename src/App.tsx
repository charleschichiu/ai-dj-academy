import { useEffect, useMemo, useRef, useState } from 'react';
import { synthEngine } from './audio/synthEngine';
import { ArchiveDrawer } from './components/ArchiveDrawer';
import { CalibrationPanel } from './components/CalibrationPanel';
import { HomeStudioTrainer } from './components/HomeStudioTrainer';
import { LunchBreakTrainer } from './components/LunchBreakTrainer';
import { RoadmapDrawer } from './components/RoadmapDrawer';
import { computeNextReviewState, computeStablePassCount } from './engine/scoring';
import { createEmptyArchive, loadArchive, mergeArchives, saveArchive } from './storage/db';
import type { AttemptRecord, CalibrationRecord, ExportArchiveV1, SessionContext, SkillProfile } from './types';

function detectIsSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua);
}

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

  const isSafari = useMemo(() => detectIsSafari(), []);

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
      setLoaded(true);
    });
  }, []);

  const latestCalibration =
    archive.calibrations.length > 0 ? archive.calibrations[archive.calibrations.length - 1] : null;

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
    const is11AlreadyMastered = curr.skills.find((s) => s.skillId === 'DJ-1.1')?.status === 'mastered';
    const effectiveCountedForMastery =
      attempt.countedForMastery && (attempt.skillId !== 'DJ-1.2' || is11AlreadyMastered);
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

    const is11Mastered = updatedSkills.find((s) => s.skillId === 'DJ-1.1')?.status === 'mastered';
    const finalSkills = updatedSkills.map((s) =>
      s.skillId === 'DJ-1.2' && s.status === 'locked' && is11Mastered
        ? { ...s, status: 'diagnostic' as const, reviewPriority: 90 }
        : s
    );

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

  const skill13 = archive.skills.find((s) => s.skillId === 'DJ-1.3')!;

  return (
    <div className="app-shell">
      <header className="studio-topbar">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">
            <img src="./icon.svg" alt="" width={26} height={26} />
          </div>
          <div>
            <h1 className="brand-title">AI DJ Academy · Phase 02</h1>
            <div className="brand-sub">真实 Web Audio 节奏与听觉实战工坊 · 数据 100% 留存本机</div>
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
                synthEngine.stopAll();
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
                synthEngine.stopAll();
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
              synthEngine.stopAll();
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
              stopTrainerRef.current?.();
              synthEngine.stopAll();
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
              stopTrainerRef.current?.();
              synthEngine.stopAll();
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

        {!loaded ? (
          <section className="deck-panel">
            <p className="mono" style={{ color: 'var(--ink-muted)' }}>
              正在加载本机能力档案...
            </p>
          </section>
        ) : scene === 'lunch_quick' ? (
          <LunchBreakTrainer skill13={skill13} onRecordAttempt={handleRecordAttempt} />
        ) : showCalibration ? (
          <CalibrationPanel
            latestCalibration={latestCalibration}
            onCalibrationComplete={handleCalibrationComplete}
            onSwitchToLunch={() => {
              synthEngine.stopAll();
              setScene('lunch_quick');
            }}
            onProceedToPractice={(isBtWarmup) => {
              setBluetoothWarmupMode(isBtWarmup);
              setShowCalibration(false);
            }}
          />
        ) : (
          <HomeStudioTrainer
            skills={archive.skills}
            attempts={archive.attempts}
            calibration={latestCalibration}
            bluetoothWarmupMode={bluetoothWarmupMode}
            stopTrainerRef={stopTrainerRef}
            onRecordAttempt={handleRecordAttempt}
            onOpenCalibration={() => setShowCalibration(true)}
          />
        )}
      </main>

      {showRoadmap && (
        <RoadmapDrawer
          skills={archive.skills}
          attempts={archive.attempts}
          onClose={() => setShowRoadmap(false)}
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
