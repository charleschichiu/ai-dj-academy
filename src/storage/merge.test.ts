import { describe, expect, it } from 'vitest';
import type { AttemptRecord } from '../types';
import { createEmptyArchive, formatMarkdownSummary, mergeArchives } from './db';

function makeAttempt(id: string, skillId: 'DJ-1.1' | 'DJ-1.3', passed: boolean, startedAt: string): AttemptRecord {
  return {
    attemptId: id,
    skillId,
    sessionContext: skillId === 'DJ-1.3' ? 'lunch_quick' : 'home_focused',
    countedForMastery: true,
    lessonStep: 'practice',
    scaffoldLevel: 'L2_partial',
    trackId: 'pulse-124',
    isUnseenTrack: false,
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

  it('generates clean Markdown summary containing metrics and non-deleted failures', () => {
    const arch = createEmptyArchive();
    arch.attempts.push(makeAttempt('att-fail', 'DJ-1.1', false, '2026-12-26T10:00:00.000Z'));
    const md = formatMarkdownSummary(arch);
    expect(md).toContain('AI DJ Academy 训练数据摘要');
    expect(md).toContain('HIGH_DRIFT_INSTABILITY');
    expect(md).toContain('未通过');
  });
});
