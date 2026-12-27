import { describe, expect, it } from 'vitest';
import type { AttemptRecord, ExportArchiveV1 } from '../types';
import { createEmptyArchive, formatMarkdownSummary, mergeArchives, normalizeArchive } from './db';

function makeAttempt(id: string, skillId: AttemptRecord['skillId'], passed: boolean, startedAt: string): AttemptRecord {
  return {
    attemptId: id,
    skillId,
    sessionContext: skillId === 'DJ-1.3' ? 'lunch_quick' : 'home_focused',
    countedForMastery: true,
    lessonStep: 'transfer_test',
    scaffoldLevel: 'L0_blind',
    trackId: 'pulse-124',
    isUnseenTrack: true,
    trackBpm: 124,
    calibrationId: 'cal-1',
    startedAt,
    durationSec: 20,
    rawEvents: [],
    metrics: { hitRate: passed ? 0.95 : 0.65, timingSdMs: passed ? 18 : 52 },
    passed,
    detectedErrorCodes: passed ? [] : ['HIGH_DRIFT_INSTABILITY'],
  };
}

describe('mergeArchives (Append-Only Idempotent Multi-Device Merge)', () => {
  it('merges attempts across MacBook and lunch device without duplicating or losing failed history', () => {
    const mac = createEmptyArchive();
    mac.attempts.push(makeAttempt('att-1', 'DJ-1.1', false, '2026-12-26T10:00:00.000Z'));
    mac.skills[0].attemptIds.push('att-1');

    const lunch = createEmptyArchive();
    lunch.attempts.push(
      makeAttempt('att-1', 'DJ-1.1', false, '2026-12-26T10:00:00.000Z'), // duplicate
      makeAttempt('att-2', 'DJ-1.3', true, '2026-12-26T12:30:00.000Z')
    );
    lunch.skills[2].status = 'mastered';
    lunch.skills[2].reviewStage = 1;
    lunch.skills[2].attemptIds.push('att-2');

    const merged = mergeArchives(mac, lunch);
    expect(merged.attempts).toHaveLength(2);
    expect(merged.attempts.map((a) => a.attemptId)).toEqual(['att-1', 'att-2']);
    expect(merged.skills.find((s) => s.skillId === 'DJ-1.1')?.attemptIds).toEqual(['att-1']);
    expect(merged.skills.find((s) => s.skillId === 'DJ-1.3')?.status).toBe('mastered');

    // Re-merging same payload is idempotent
    const mergedAgain = mergeArchives(merged, lunch);
    expect(mergedAgain.attempts).toHaveLength(2);
  });

  it('unlocks DJ-1.2 automatically when merged archive brings mastered DJ-1.1', () => {
    const local = createEmptyArchive();
    const incoming = createEmptyArchive();
    incoming.skills[0].status = 'mastered';
    incoming.skills[0].reviewStage = 1;

    const merged = mergeArchives(local, incoming);
    expect(merged.skills.find((s) => s.skillId === 'DJ-1.1')?.status).toBe('mastered');
    expect(merged.skills.find((s) => s.skillId === 'DJ-1.2')?.status).toBe('diagnostic');
  });

  it('migrates legacy v0.2.1 3-skill Schema 1.1 archive intact and unlocks DJ-1.4, DJ-1.5, DJ-2.1', () => {
    const legacy: ExportArchiveV1 = {
      schemaVersion: '1.1',
      exportedAt: '2026-12-27T13:16:00.000Z',
      learnerId: 'learner_001',
      calibrations: [
        {
          id: 'cal-home',
          timestamp: '2026-12-27T12:50:00.000Z',
          userAgent: 'Edge',
          audioOutputType: 'studio_monitors',
          baseLatencyMs: 5.3,
          outputLatencyMs: 12.1,
          measuredOffsetMs: -60.9,
          measuredSdMs: 13.4,
          isTimingQualified: true,
        },
      ],
      skills: [
        {
          skillId: 'DJ-1.1',
          name: '稳定节拍感知与跟拍',
          tier: 'A_low_latency',
          status: 'mastered',
          currentScaffold: 'L0_blind',
          reviewStage: 1,
          reviewPriority: 48,
          nextReviewAt: '2026-12-30T13:00:00.000Z',
          dominantErrorCodes: [],
          attemptIds: ['p1', 'p2', 'p3'],
        },
        {
          skillId: 'DJ-1.2',
          name: '抓第 1 拍',
          tier: 'A_low_latency',
          status: 'mastered',
          currentScaffold: 'L0_blind',
          reviewStage: 2,
          reviewPriority: 36,
          nextReviewAt: '2027-01-03T13:00:00.000Z',
          dominantErrorCodes: [],
          attemptIds: ['d1', 'd2', 'd3', 'd4'],
        },
        {
          skillId: 'DJ-1.3',
          name: 'BPM 听辨',
          tier: 'B_bluetooth_safe',
          status: 'training',
          currentScaffold: 'L2_partial',
          reviewStage: 0,
          reviewPriority: 70,
          dominantErrorCodes: [],
          attemptIds: [],
        },
      ],
      attempts: [
        makeAttempt('p1', 'DJ-1.1', true, '2026-12-27T12:55:00.000Z'),
        makeAttempt('p2', 'DJ-1.1', true, '2026-12-27T12:56:00.000Z'),
        makeAttempt('p3', 'DJ-1.1', true, '2026-12-27T12:57:00.000Z'),
        makeAttempt('d1', 'DJ-1.2', false, '2026-12-27T13:13:00.000Z'),
        makeAttempt('d2', 'DJ-1.2', true, '2026-12-27T13:14:00.000Z'),
        makeAttempt('d3', 'DJ-1.2', true, '2026-12-27T13:15:00.000Z'),
        makeAttempt('d4', 'DJ-1.2', true, '2026-12-27T13:16:00.000Z'),
      ],
    };

    const migrated = normalizeArchive(legacy);
    expect(migrated.attempts).toHaveLength(7);
    expect(migrated.calibrations).toHaveLength(1);
    expect(migrated.skills).toHaveLength(11);
    expect(migrated.skills.find((s) => s.skillId === 'DJ-1.1')?.stablePassCount).toBe(3);
    expect(migrated.skills.find((s) => s.skillId === 'DJ-1.2')?.stablePassCount).toBe(3);
    expect(migrated.skills.find((s) => s.skillId === 'DJ-1.4')?.status).toBe('training');
    expect(migrated.skills.find((s) => s.skillId === 'DJ-1.5')?.status).toBe('training');
    expect(migrated.skills.find((s) => s.skillId === 'DJ-2.1')?.status).toBe('diagnostic');
    expect(migrated.skills.find((s) => s.skillId === 'DJ-2.2')?.status).toBe('locked');
    expect(migrated.skills.find((s) => s.skillId === 'DJ-2.3')?.status).toBe('locked');
    expect(migrated.skills.find((s) => s.skillId === 'DJ-2.4')?.status).toBe('locked');
    expect(migrated.skills.find((s) => s.skillId === 'DJ-2.5')?.status).toBe('locked');
    expect(migrated.skills.find((s) => s.skillId === 'MP-1.1')?.status).toBe('locked');
  });

  it('generates clean Markdown summary containing metrics and non-deleted failures', () => {
    const arch = createEmptyArchive();
    arch.attempts.push(makeAttempt('att-fail', 'DJ-1.1', false, '2026-12-26T10:00:00.000Z'));
    const md = formatMarkdownSummary(arch);
    expect(md).toContain('AI DJ Academy 训练数据摘要');
    expect(md).toContain('HIGH_DRIFT_INSTABILITY');
    expect(md).toContain('未通过');
  });
});
