import { computeStablePassCount } from '../engine/scoring';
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
      dominantErrorCodes: [],
      attemptIds: [],
    },
  ];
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
    attMap.set(a.attemptId, a);
  }
  const attempts = Array.from(attMap.values()).sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const skillOrder: SkillId[] = ['DJ-1.1', 'DJ-1.2', 'DJ-1.3'];
  const initialMap = new Map(createInitialSkills().map((s) => [s.skillId, s]));
  const localSkillMap = new Map(local.skills.map((s) => [s.skillId, s]));
  const incomingSkillMap = new Map(incoming.skills.map((s) => [s.skillId, s]));

  const skills: SkillProfile[] = skillOrder.map((id) => {
    const base = localSkillMap.get(id) ?? incomingSkillMap.get(id) ?? initialMap.get(id)!;
    const other = incomingSkillMap.get(id);
    const mergedAttemptIds = Array.from(
      new Set([
        ...base.attemptIds,
        ...(other?.attemptIds ?? []),
        ...attempts.filter((a) => a.skillId === id).map((a) => a.attemptId),
      ])
    );

    const dominant = Array.from(new Set([...base.dominantErrorCodes, ...(other?.dominantErrorCodes ?? [])])).slice(-5);
    const pickOther =
      other &&
      ((other.status === 'mastered' && base.status !== 'mastered') ||
        other.reviewStage > base.reviewStage);

    const stablePassCount = computeStablePassCount(attempts, id);

    return {
      ...(pickOther ? other : base),
      stablePassCount,
      attemptIds: mergedAttemptIds,
      dominantErrorCodes: dominant,
    };
  });

  const is11Mastered = skills.find((s) => s.skillId === 'DJ-1.1')?.status === 'mastered';
  const normalizedSkills = skills.map((s) =>
    s.skillId === 'DJ-1.2' && s.status === 'locked' && is11Mastered
      ? { ...s, status: 'diagnostic' as const, reviewPriority: 90 }
      : s
  );

  return {
    schemaVersion: '1.1',
    exportedAt: new Date().toISOString(),
    learnerId: 'learner_001',
    calibrations,
    skills: normalizedSkills,
    attempts,
  };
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
      const m = a.metrics;
      const metricStr =
        a.skillId === 'DJ-1.3'
          ? `准确率 ${Math.round((m.accuracy ?? 0) * 100)}% (${m.correctItems}/${m.totalItems})`
          : `命中率 ${Math.round((m.hitRate ?? 0) * 100)}%, SD ${m.timingSdMs ?? '-'}ms, 均值 ${m.meanAsynchronyMs ?? '-'}ms`;
      lines.push(
        `- \`${a.startedAt.slice(0, 16).replace('T', ' ')}\`｜\`${a.skillId}\`｜${a.lessonStep}｜${a.trackId} (${a.trackBpm} BPM)｜${metricStr}｜${a.passed ? '通过' : '未通过'}${a.countedForMastery ? '' : '（不计正式档）'}${a.detectedErrorCodes.length > 0 ? `｜错因: ${a.detectedErrorCodes.join(', ')}` : ''}`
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
        return stored;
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
      if (parsed.schemaVersion === '1.1') return parsed;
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
