import { computeNextReviewState, computeStablePassCount } from '../engine/scoring';
import type {
  AttemptRecord,
  CalibrationRecord,
  ExportArchiveV1,
  SkillId,
  SkillProfile,
} from '../types';

const DB_NAME = 'ai-dj-academy-db';
const DB_VERSION = 1;
const STORE_KV = 'kv_store';
const KEY_ARCHIVE = 'learner_archive_v1';

export const SKILL_ORDER: SkillId[] = [
  'DJ-1.1',
  'DJ-1.2',
  'DJ-1.3',
  'DJ-1.4',
  'DJ-1.5',
  'DJ-2.1',
  'DJ-2.2',
  'DJ-2.3',
  'DJ-2.4',
  'DJ-2.5',
  'MP-1.1',
];

export const SKILL_PREREQUISITES: Record<SkillId, SkillId[]> = {
  'DJ-1.1': [],
  'DJ-1.2': ['DJ-1.1'],
  'DJ-1.3': [],
  'DJ-1.4': ['DJ-1.2'],
  'DJ-1.5': ['DJ-1.2'],
  'DJ-2.1': ['DJ-1.2'],
  'DJ-2.2': ['DJ-1.3'],
  'DJ-2.3': ['DJ-2.1', 'DJ-2.2'],
  'DJ-2.4': ['DJ-1.4'],
  'DJ-2.5': ['DJ-2.3', 'DJ-2.4'],
  'MP-1.1': ['DJ-1.1', 'DJ-1.2', 'DJ-1.3', 'DJ-1.4', 'DJ-1.5'],
};

export function createInitialSkills(): SkillProfile[] {
  return [
    {
      skillId: 'DJ-1.1',
      name: '稳定节拍感知与跟拍 (Beat & Pulse)',
      tier: 'A_low_latency',
      status: 'diagnostic',
      currentScaffold: 'L3_full',
      reviewStage: 0,
      reviewPriority: 100,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
    {
      skillId: 'DJ-1.2',
      name: '抓第 1 拍与单键放 Drop (Downbeat & Drop-In)',
      tier: 'A_low_latency',
      status: 'locked',
      currentScaffold: 'L3_full',
      reviewStage: 0,
      reviewPriority: 0,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
    {
      skillId: 'DJ-1.3',
      name: 'BPM 快慢听辨 (Tempo Perception · 蓝牙安全)',
      tier: 'B_bluetooth_safe',
      status: 'training',
      currentScaffold: 'L2_partial',
      reviewStage: 0,
      reviewPriority: 70,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
    {
      skillId: 'DJ-1.4',
      name: '乐句与段落结构识别 (Phrasing & Structure)',
      tier: 'B_bluetooth_safe',
      status: 'locked',
      currentScaffold: 'L3_full',
      reviewStage: 0,
      reviewPriority: 0,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
    {
      skillId: 'DJ-1.5',
      name: '音乐元素与频段听辨 (Stems & Frequency Bands)',
      tier: 'B_bluetooth_safe',
      status: 'locked',
      currentScaffold: 'L3_full',
      reviewStage: 0,
      reviewPriority: 0,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
    {
      skillId: 'DJ-2.1',
      name: '单轨 Cue Point 设置与精准起播',
      tier: 'A_low_latency',
      status: 'locked',
      currentScaffold: 'L3_full',
      reviewStage: 0,
      reviewPriority: 0,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
    {
      skillId: 'DJ-2.2',
      name: '双轨 Tempo 速度匹配 (Period Correction)',
      tier: 'A_low_latency',
      status: 'locked',
      currentScaffold: 'L3_full',
      reviewStage: 0,
      reviewPriority: 0,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
    {
      skillId: 'DJ-2.3',
      name: '手动相位微调与持续锁拍 (Beatmatching)',
      tier: 'A_low_latency',
      status: 'locked',
      currentScaffold: 'L3_full',
      reviewStage: 0,
      reviewPriority: 0,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
    {
      skillId: 'DJ-2.4',
      name: '音量推子与 Crossfader 平滑交接',
      tier: 'A_low_latency',
      status: 'locked',
      currentScaffold: 'L3_full',
      reviewStage: 0,
      reviewPriority: 0,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
    {
      skillId: 'DJ-2.5',
      name: '两首陌生曲目基础混音 (Level 2 阶段大考)',
      tier: 'A_low_latency',
      status: 'locked',
      currentScaffold: 'L3_full',
      reviewStage: 0,
      reviewPriority: 0,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
    {
      skillId: 'MP-1.1',
      name: '步进音序器与风格鼓点编程 (16-Step Drum Machine)',
      tier: 'B_bluetooth_safe',
      status: 'locked',
      currentScaffold: 'L3_full',
      reviewStage: 0,
      reviewPriority: 0,
      stablePassCount: 0,
      dominantErrorCodes: [],
      attemptIds: [],
    },
  ];
}

export function arePrerequisitesMastered(skills: SkillProfile[], skillId: SkillId): boolean {
  const prereqs = SKILL_PREREQUISITES[skillId] ?? [];
  return prereqs.every((preId) => skills.find((s) => s.skillId === preId)?.status === 'mastered');
}

export function applySkillUnlockDag(skills: SkillProfile[]): SkillProfile[] {
  return skills.map((s) => {
    if (s.status !== 'locked') return s;
    if (!arePrerequisitesMastered(skills, s.skillId)) return s;
    return {
      ...s,
      status: s.tier === 'B_bluetooth_safe' ? ('training' as const) : ('diagnostic' as const),
      reviewPriority: s.skillId === 'DJ-2.1' || s.skillId === 'DJ-1.4' || s.skillId === 'DJ-1.5' ? 88 : 80,
    };
  });
}

export function createEmptyArchive(): ExportArchiveV1 {
  return {
    schemaVersion: '1.1',
    exportedAt: new Date().toISOString(),
    learnerId: 'learner_001',
    calibrations: [],
    skills: createInitialSkills(),
    attempts: [],
  };
}

/**
 * Retroactively credits legitimate Bluetooth-immune B-tier passes (`calibrationId === 'bluetooth_immune'`)
 * that were recorded with `countedForMastery: false` on a second device before prerequisites were synced.
 * STRICT ANTI-CHEAT GUARD: NEVER credits A-tier timing skills or non-bluetooth_immune attempts, and NEVER deletes failures.
 */
function reconcileDeferredBTierPasses(
  skillsInput: SkillProfile[],
  attemptsInput: AttemptRecord[]
): { skills: SkillProfile[]; attempts: AttemptRecord[] } {
  let currentSkills = applySkillUnlockDag(skillsInput);
  let currentAttempts = [...attemptsInput];

  for (let iter = 0; iter < 3; iter++) {
    let changed = false;
    const skillMap = new Map(currentSkills.map((s) => [s.skillId, s]));

    currentAttempts = currentAttempts.map((a) => {
      if (a.countedForMastery || !a.passed || a.calibrationId !== 'bluetooth_immune') return a;
      const skill = skillMap.get(a.skillId);
      if (!skill || skill.tier !== 'B_bluetooth_safe') return a;
      if (!arePrerequisitesMastered(currentSkills, a.skillId)) return a;
      changed = true;
      return { ...a, countedForMastery: true };
    });

    currentSkills = currentSkills.map((skill) => {
      const nextStableCount = computeStablePassCount(currentAttempts, skill.skillId);
      if (
        skill.tier === 'B_bluetooth_safe' &&
        nextStableCount > 0 &&
        skill.status !== 'mastered' &&
        skill.status !== 'review_due' &&
        arePrerequisitesMastered(currentSkills, skill.skillId)
      ) {
        const creditedPasses = currentAttempts.filter(
          (a) =>
            a.skillId === skill.skillId &&
            a.countedForMastery &&
            a.passed &&
            a.calibrationId === 'bluetooth_immune'
        );
        const latestPass = creditedPasses[creditedPasses.length - 1];
        const passDate = latestPass ? new Date(latestPass.startedAt) : new Date();
        const promoted = computeNextReviewState(skill, true, Number.isNaN(passDate.getTime()) ? new Date() : passDate);
        changed = true;
        return {
          ...skill,
          ...promoted,
          currentScaffold: 'L0_blind' as const,
          stablePassCount: nextStableCount,
        };
      }
      if (nextStableCount !== skill.stablePassCount) {
        changed = true;
        return { ...skill, stablePassCount: nextStableCount };
      }
      return skill;
    });

    const unlocked = applySkillUnlockDag(currentSkills);
    if (unlocked.some((s, idx) => s.status !== currentSkills[idx].status)) {
      changed = true;
    }
    currentSkills = unlocked;
    if (!changed) break;
  }

  return { skills: currentSkills, attempts: currentAttempts };
}

/**
 * Backward-compatible migration & normalization for v0.2.0/v0.2.1 Schema 1.1 archives.
 * NEVER deletes or overwrites historical attempts or calibrations.
 */
export function normalizeArchive(raw: ExportArchiveV1): ExportArchiveV1 {
  const initialMap = new Map(createInitialSkills().map((s) => [s.skillId, s]));
  const existingMap = new Map((raw.skills ?? []).map((s) => [s.skillId, s]));
  const rawAttempts = Array.isArray(raw.attempts) ? [...raw.attempts] : [];
  const calibrations = Array.isArray(raw.calibrations) ? [...raw.calibrations] : [];

  const hydrated: SkillProfile[] = SKILL_ORDER.map((id) => {
    const def = initialMap.get(id)!;
    const prev = existingMap.get(id);
    if (!prev) {
      return {
        ...def,
        attemptIds: rawAttempts.filter((a) => a.skillId === id).map((a) => a.attemptId),
        stablePassCount: computeStablePassCount(rawAttempts, id),
      };
    }
    const mergedAttemptIds = Array.from(
      new Set([...(prev.attemptIds ?? []), ...rawAttempts.filter((a) => a.skillId === id).map((a) => a.attemptId)])
    );
    return {
      ...def,
      ...prev,
      name: def.name,
      tier: def.tier,
      attemptIds: mergedAttemptIds,
      stablePassCount: computeStablePassCount(rawAttempts, id),
    };
  });

  const reconciled = reconcileDeferredBTierPasses(hydrated, rawAttempts);

  return {
    schemaVersion: '1.1',
    exportedAt: raw.exportedAt ?? new Date().toISOString(),
    learnerId: 'learner_001',
    calibrations,
    skills: reconciled.skills,
    attempts: reconciled.attempts,
  };
}

/**
 * Pure append-only idempotent merge (deduplicated by attemptId / calibration.id).
 * NEVER deletes or overwrites historical failed attempts (AGENTS.md §2.2).
 */
export function mergeArchives(local: ExportArchiveV1, incoming: ExportArchiveV1): ExportArchiveV1 {
  const calMap = new Map<string, CalibrationRecord>();
  for (const c of [...local.calibrations, ...incoming.calibrations]) {
    calMap.set(c.id, c);
  }
  const calibrations = Array.from(calMap.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const attMap = new Map<string, AttemptRecord>();
  for (const a of [...local.attempts, ...incoming.attempts]) {
    const existing = attMap.get(a.attemptId);
    // Preserve credited status if either side already credited the same attemptId
    attMap.set(
      a.attemptId,
      existing && existing.countedForMastery && !a.countedForMastery ? existing : a
    );
  }
  const mergedAttempts = Array.from(attMap.values()).sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const initialMap = new Map(createInitialSkills().map((s) => [s.skillId, s]));
  const localSkillMap = new Map(local.skills.map((s) => [s.skillId, s]));
  const incomingSkillMap = new Map(incoming.skills.map((s) => [s.skillId, s]));

  const skills: SkillProfile[] = SKILL_ORDER.map((id) => {
    const def = initialMap.get(id)!;
    const base = localSkillMap.get(id) ?? incomingSkillMap.get(id) ?? def;
    const other = incomingSkillMap.get(id);
    const mergedAttemptIds = Array.from(
      new Set([
        ...(base.attemptIds ?? []),
        ...(other?.attemptIds ?? []),
        ...mergedAttempts.filter((a) => a.skillId === id).map((a) => a.attemptId),
      ])
    );

    const dominant = Array.from(
      new Set([...(base.dominantErrorCodes ?? []), ...(other?.dominantErrorCodes ?? [])])
    ).slice(-5);
    const pickOther =
      other &&
      (other.reviewStage > base.reviewStage ||
        (other.reviewStage === base.reviewStage &&
          other.status === 'mastered' &&
          base.status !== 'mastered' &&
          base.status !== 'review_due'));

    const chosen = pickOther ? other : base;
    return {
      ...def,
      ...chosen,
      name: def.name,
      tier: def.tier,
      stablePassCount: computeStablePassCount(mergedAttempts, id),
      attemptIds: mergedAttemptIds,
      dominantErrorCodes: dominant,
    };
  });

  const reconciled = reconcileDeferredBTierPasses(skills, mergedAttempts);

  return {
    schemaVersion: '1.1',
    exportedAt: new Date().toISOString(),
    learnerId: 'learner_001',
    calibrations,
    skills: reconciled.skills,
    attempts: reconciled.attempts,
  };
}

export function formatAttemptMetrics(a: AttemptRecord): string {
  const m = a.metrics;
  if (a.skillId === 'DJ-1.3') {
    return `准确率 ${Math.round((m.accuracy ?? 0) * 100)}% (${m.correctItems ?? 0}/${m.totalItems ?? 0})`;
  }
  if (a.skillId === 'DJ-1.4') {
    return `段落 ${Math.round((m.sectionAccuracy ?? 0) * 100)}% / 乐句 ${Math.round((m.phraseBoundaryHitRate ?? 0) * 100)}%`;
  }
  if (a.skillId === 'DJ-1.5') {
    return `元素 ${Math.round((m.stemAccuracy ?? 0) * 100)}% / 冲突 ${Math.round((m.clashAccuracy ?? 0) * 100)}%`;
  }
  if (a.skillId === 'DJ-2.1') {
    return `Cue误差 ${m.cuePointErrorMs ?? '-'}ms / 起播命中 ${Math.round((m.hitRate ?? 0) * 100)}%`;
  }
  if (a.skillId === 'DJ-2.2') {
    return `BPM差 ${m.bpmDelta ?? '-'} / 耗时 ${a.durationSec}s`;
  }
  if (a.skillId === 'DJ-2.3') {
    return `锁拍率 ${Math.round((m.phaseLockRatio ?? 0) * 100)}% / 对齐 ${m.timeToAlignSec ?? '-'}s`;
  }
  if (a.skillId === 'DJ-2.4') {
    return `响度波动 ±${m.maxRmsDeviationDb ?? '-'}dB / 削波 ${m.clipCount ?? 0}次`;
  }
  if (a.skillId === 'DJ-2.5') {
    return `BPM差 ${m.bpmDelta ?? '-'} / 锁拍 ${Math.round((m.phaseLockRatio ?? 0) * 100)}% / 削波 ${m.clipCount ?? 0}次`;
  }
  if (a.skillId === 'MP-1.1') {
    return `听辨还原 ${Math.round((m.accuracy ?? 0) * 100)}% / 编曲骨架 ${m.grooveValid ? '达标' : '待完善'}`;
  }
  return `命中率 ${Math.round((m.hitRate ?? 0) * 100)}%, SD ${m.timingSdMs ?? '-'}ms, 均值 ${m.meanAsynchronyMs ?? '-'}ms`;
}

export function formatMarkdownSummary(archive: ExportArchiveV1): string {
  const latestCal = archive.calibrations[archive.calibrations.length - 1];
  const lines: string[] = [
    `## AI DJ Academy 训练数据摘要（${new Date().toISOString().slice(0, 10)}）`,
    '',
    '### 1. 最新音频延迟校准',
    latestCal
      ? `- 输出方式：\`${latestCal.audioOutputType}\`｜实测偏置：\`${latestCal.measuredOffsetMs} ms\`｜校准稳定度 SD：\`${latestCal.measuredSdMs} ms\`｜A 档考核资格：\`${latestCal.isTimingQualified ? '合格' : '高延迟/蓝牙降级'}\``
      : '- 尚未完成校准',
    '',
    '### 2. 技能掌握状态',
  ];

  for (const s of archive.skills) {
    const stableCount = s.stablePassCount ?? computeStablePassCount(archive.attempts, s.skillId);
    lines.push(
      `- **${s.skillId} ${s.name}**：状态 \`${s.status}\`｜稳固度 \`${Math.min(stableCount, 3)}/3\`（累计盲测通过 ${stableCount} 次）｜支架 \`${s.currentScaffold}\`｜历史练习 \`${s.attemptIds.length}\` 次｜下次复测 \`${s.nextReviewAt ? s.nextReviewAt.slice(0, 10) : '待定'}\``
    );
  }

  lines.push('', '### 3. 最近 8 次实操明细（只增不删）');
  const recent = archive.attempts.slice(-8);
  if (recent.length === 0) {
    lines.push('- 暂无练习记录');
  } else {
    for (const a of recent) {
      lines.push(
        `- \`${a.startedAt.slice(0, 16).replace('T', ' ')}\`｜\`${a.skillId}\`｜${a.lessonStep}｜${a.trackId} (${a.trackBpm} BPM)｜${formatAttemptMetrics(a)}｜${a.passed ? '通过' : '未通过'}${a.countedForMastery ? '' : '（不计正式档）'}${a.detectedErrorCodes.length > 0 ? `｜错因: ${a.detectedErrorCodes.join(', ')}` : ''}`
      );
    }
  }
  return lines.join('\n');
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadArchive(): Promise<ExportArchiveV1> {
  try {
    const db = await openDb();
    try {
      const stored = await new Promise<ExportArchiveV1 | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE_KV, 'readonly');
        const req = tx.objectStore(STORE_KV).get(KEY_ARCHIVE);
        req.onsuccess = () => resolve(req.result as ExportArchiveV1 | undefined);
        req.onerror = () => reject(req.error);
      });
      if (stored && stored.schemaVersion === '1.1') {
        return normalizeArchive(stored);
      }
    } finally {
      db.close();
    }
  } catch {
    // Fall through to localStorage mirror
  }

  try {
    const raw = localStorage.getItem(KEY_ARCHIVE);
    if (raw) {
      const parsed = JSON.parse(raw) as ExportArchiveV1;
      if (parsed.schemaVersion === '1.1') return normalizeArchive(parsed);
    }
  } catch {
    // Ignore
  }
  return createEmptyArchive();
}

export async function saveArchive(archive: ExportArchiveV1): Promise<void> {
  const payload: ExportArchiveV1 = { ...archive, exportedAt: new Date().toISOString() };
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_KV, 'readwrite');
        tx.objectStore(STORE_KV).put(payload, KEY_ARCHIVE);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    // Fallback mirror below
  }
  try {
    localStorage.setItem(KEY_ARCHIVE, JSON.stringify(payload));
  } catch {
    // Ignore quota errors
  }
}
