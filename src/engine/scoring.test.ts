import { describe, expect, it } from 'vitest';
import { BPM_COMPARE_BANK } from '../data/curriculumBank';
import type { AttemptRecord, SkillProfile } from '../types';
import {
  analyzeTimingTrajectory,
  computeNextReviewState,
  computeStablePassCount,
  evaluateBpmCompare,
  evaluateCalibration,
  evaluateDownbeatDrop,
  evaluateSteadyPulse,
  judgeLiveTap,
} from './scoring';

function makeBeatGrid(bpm: number, count: number, startSec = 1.0): number[] {
  const spb = 60 / bpm;
  return Array.from({ length: count }, (_, i) => startSec + i * spb);
}

describe('evaluateCalibration', () => {
  it('qualifies low-latency MacBook studio monitors (18ms offset, low SD)', () => {
    const beats = makeBeatGrid(120, 16, 1.0);
    const jitter = [0.002, -0.004, 0.003, -0.002, 0.005, -0.003, 0.001, -0.002, 0.004, -0.001, 0.002, -0.003];
    const taps = beats.slice(4).map((b, i) => b + 0.018 + jitter[i]);

    const rec = evaluateCalibration({
      tapAudioTimes: taps,
      beatAudioTimes: beats,
      baseLatencyMs: 5.3,
      outputLatencyMs: 8.2,
      audioOutputType: 'studio_monitors',
    });

    expect(rec.isTimingQualified).toBe(true);
    expect(rec.measuredOffsetMs).toBeGreaterThan(13);
    expect(rec.measuredOffsetMs).toBeLessThan(23);
    expect(rec.measuredSdMs).toBeLessThan(10);
  });

  it('rejects Bluetooth Beats latency (~195ms) from A-tier qualification', () => {
    const beats = makeBeatGrid(120, 16, 1.0);
    const taps = beats.slice(4).map((b, i) => b + 0.195 + (i % 2 === 0 ? 0.014 : -0.012));

    const rec = evaluateCalibration({
      tapAudioTimes: taps,
      beatAudioTimes: beats,
      baseLatencyMs: 10,
      outputLatencyMs: 18,
      audioOutputType: 'unknown',
    });

    expect(rec.isTimingQualified).toBe(false);
    expect(rec.audioOutputType).toBe('bluetooth_a2dp');
    expect(rec.measuredOffsetMs).toBeGreaterThan(170);
  });
});

describe('evaluateSteadyPulse (DJ-1.1)', () => {
  it('passes clean steady tapping after subtracting calibrated offset', () => {
    const beats = makeBeatGrid(124, 20, 1.0);
    const offsetSec = 0.022;
    const taps = beats.map((b, i) => b + offsetSec + (i % 2 === 0 ? 0.008 : -0.007));

    const res = evaluateSteadyPulse({
      tapAudioTimes: taps,
      beatAudioTimes: beats,
      calibratedOffsetMs: 22,
      countedForMastery: true,
    });

    expect(res.passed).toBe(true);
    expect(res.metrics.hitRate).toBe(1);
    expect(res.metrics.timingSdMs).toBeLessThan(15);
    expect(res.detectedErrorCodes).toHaveLength(0);
  });

  it('detects HALF_TEMPO_LOCK and recommends Solo Kick corrective', () => {
    const beats = makeBeatGrid(134, 20, 1.0);
    const taps = beats.filter((_, i) => i % 2 === 0);

    const res = evaluateSteadyPulse({
      tapAudioTimes: taps,
      beatAudioTimes: beats,
      calibratedOffsetMs: 0,
      countedForMastery: true,
    });

    expect(res.passed).toBe(false);
    expect(res.detectedErrorCodes).toContain('HALF_TEMPO_LOCK');
    expect(res.feedback.correctiveAction?.id).toBe('solo_kick');
  });

  it('detects DOUBLE_TEMPO_LOCK when tapping eighth notes', () => {
    const beats = makeBeatGrid(124, 16, 1.0);
    const spb = 60 / 124;
    const taps: number[] = [];
    for (const b of beats) {
      taps.push(b, b + spb / 2);
    }

    const res = evaluateSteadyPulse({
      tapAudioTimes: taps,
      beatAudioTimes: beats,
      calibratedOffsetMs: 0,
      countedForMastery: true,
    });

    expect(res.passed).toBe(false);
    expect(res.detectedErrorCodes).toContain('DOUBLE_TEMPO_LOCK');
    expect(res.feedback.correctiveAction?.id).toBe('solo_kick');
  });

  it('rejects 10Hz spacebar mashing anti-cheat bypass', () => {
    const beats = makeBeatGrid(124, 20, 1.0);
    // Spam taps every 100ms across the track
    const spamTaps: number[] = [];
    for (let t = 1.0; t <= 11.0; t += 0.1) {
      spamTaps.push(t);
    }

    const res = evaluateSteadyPulse({
      tapAudioTimes: spamTaps,
      beatAudioTimes: beats,
      calibratedOffsetMs: 0,
      countedForMastery: true,
    });

    expect(res.passed).toBe(false);
    expect(res.detectedErrorCodes).toContain('DOUBLE_TEMPO_LOCK');
  });

  it('distinguishes tight SD with consistent early NMA bias and recommends recalibration', () => {
    const beats = makeBeatGrid(124, 20, 1.0);
    // Tight SD (~5ms) but consistently 85ms early
    const taps = beats.map((b, i) => b - 0.085 + (i % 2 === 0 ? 0.004 : -0.004));

    const res = evaluateSteadyPulse({
      tapAudioTimes: taps,
      beatAudioTimes: beats,
      calibratedOffsetMs: 0,
      countedForMastery: true,
    });

    expect(res.passed).toBe(false);
    expect(res.detectedErrorCodes).toContain('CONSISTENT_EARLY_BIAS');
    expect(res.feedback.correctiveAction?.id).toBe('recalibrate');
  });
});

describe('evaluateDownbeatDrop (DJ-1.2 Launch-the-Drop)', () => {
  it('passes 8/8 locked Beat-1 drops within ±60ms with 0 Beat-3 confusions', () => {
    const bpm = 134;
    const spb = 60 / bpm;
    const downbeats = Array.from({ length: 9 }, (_, i) => 1.0 + i * spb * 4);
    const triggers = downbeats.slice(1).map((db, i) => db + 0.015 + (i % 2 === 0 ? 0.012 : -0.014));

    const res = evaluateDownbeatDrop({
      triggerAudioTimes: triggers,
      downbeatAudioTimes: downbeats,
      beatDurationSec: spb,
      calibratedOffsetMs: 15,
      countedForMastery: true,
    });

    expect(res.passed).toBe(true);
    expect(res.metrics.hitRate).toBe(1);
    expect(res.metrics.beat3ConfusionCount).toBe(0);
  });

  it('does not leak warmup Beat-4 tap into snareConfusionCount under high 200ms offset on 172 BPM DnB', () => {
    const bpm = 172;
    const spb = 60 / bpm;
    const downbeats = Array.from({ length: 9 }, (_, i) => 1.0 + i * spb * 4);
    // Include a warmup bar Beat-4 tap (3*spb + 200ms offset) plus 8 clean Beat-1 hits (+200ms offset)
    const warmupBeat4Tap = downbeats[0] + spb * 3 + 0.2;
    const triggers = [warmupBeat4Tap, ...downbeats.slice(1).map((db) => db + 0.2)];

    const res = evaluateDownbeatDrop({
      triggerAudioTimes: triggers,
      downbeatAudioTimes: downbeats,
      beatDurationSec: spb,
      calibratedOffsetMs: 200,
      countedForMastery: false,
    });

    expect(res.passed).toBe(true);
    expect(res.metrics.snareConfusionCount).toBe(0);
  });

  it('fails and flags BEAT3_CONFUSION when learner triggers on Beat 3', () => {
    const bpm = 172;
    const spb = 60 / bpm;
    const downbeats = Array.from({ length: 9 }, (_, i) => 1.0 + i * spb * 4);
    const triggers = downbeats.slice(1).map((db) => db + spb * 2);

    const res = evaluateDownbeatDrop({
      triggerAudioTimes: triggers,
      downbeatAudioTimes: downbeats,
      beatDurationSec: spb,
      calibratedOffsetMs: 0,
      countedForMastery: true,
    });

    expect(res.passed).toBe(false);
    expect(res.detectedErrorCodes).toContain('BEAT3_CONFUSION');
    expect(res.metrics.beat3ConfusionCount).toBeGreaterThanOrEqual(7);
    expect(res.feedback.correctiveAction?.id).toBe('accent_110');
  });

  it('detects SNARE_CONFUSION when learner lands on Beat 2/4 snares', () => {
    const bpm = 124;
    const spb = 60 / bpm;
    const downbeats = Array.from({ length: 9 }, (_, i) => 1.0 + i * spb * 4);
    const triggers = downbeats.slice(1).map((db) => db + spb);

    const res = evaluateDownbeatDrop({
      triggerAudioTimes: triggers,
      downbeatAudioTimes: downbeats,
      beatDurationSec: spb,
      calibratedOffsetMs: 0,
      countedForMastery: true,
    });

    expect(res.passed).toBe(false);
    expect(res.detectedErrorCodes).toContain('SNARE_CONFUSION');
    expect(res.feedback.correctiveAction?.id).toBe('solo_kick');
  });
});

describe('evaluateBpmCompare (DJ-1.3 Bluetooth-Safe, 10 questions >=90%)', () => {
  it('passes when 9/10 or 10/10 are answered correctly', () => {
    expect(BPM_COMPARE_BANK).toHaveLength(10);
    const answers = BPM_COMPARE_BANK.map((q) => ({ questionId: q.id, choice: q.correctAnswer }));
    const res = evaluateBpmCompare(BPM_COMPARE_BANK, answers);
    expect(res.passed).toBe(true);
    expect(res.metrics.accuracy).toBe(1);
    expect(res.feedback.countedForMastery).toBe(true);
  });

  it('flags HIHAT_DENSITY_ILLUSION when hi-hat trap questions are missed', () => {
    const answers = BPM_COMPARE_BANK.map((q) => ({
      questionId: q.id,
      choice: q.hiHatTrap ? ('faster' as const) : q.correctAnswer,
    }));
    const res = evaluateBpmCompare(BPM_COMPARE_BANK, answers);
    expect(res.passed).toBe(false);
    expect(res.detectedErrorCodes).toContain('HIHAT_DENSITY_ILLUSION');
  });
});

describe('computeNextReviewState (Dual-Track Spaced Retention)', () => {
  const baseProfile: SkillProfile = {
    skillId: 'DJ-1.1',
    name: '稳定节拍感知与跟拍',
    tier: 'A_low_latency',
    status: 'training',
    currentScaffold: 'L0_blind',
    reviewStage: 0,
    reviewPriority: 100,
    dominantErrorCodes: [],
    attemptIds: [],
  };

  it('schedules A-tier skill for +3d on first mastery and rolls back on failure', () => {
    const now = new Date('2026-12-26T12:00:00.000Z');
    const stage1 = computeNextReviewState(baseProfile, true, now);
    expect(stage1.status).toBe('mastered');
    expect(stage1.reviewStage).toBe(1);
    expect(stage1.nextReviewAt).toBe('2026-12-29T12:00:00.000Z');

    const failedReview = computeNextReviewState({ ...baseProfile, ...stage1 }, false, now);
    expect(failedReview.status).toBe('review_due');
    expect(failedReview.reviewStage).toBe(0);
    expect(failedReview.reviewPriority).toBe(95);
  });

  it('schedules B-tier Bluetooth skill on faster lunch-break cadence (+2d)', () => {
    const now = new Date('2026-12-26T12:00:00.000Z');
    const bProfile: SkillProfile = { ...baseProfile, skillId: 'DJ-1.3', tier: 'B_bluetooth_safe' };
    const stage1 = computeNextReviewState(bProfile, true, now);
    expect(stage1.nextReviewAt).toBe('2026-12-28T12:00:00.000Z');
  });
});

describe('judgeLiveTap (Real-Time Studio Meter)', () => {
  it('classifies DJ-1.1 locked/early/late/off_beat cleanly', () => {
    expect(judgeLiveTap(-12, 'DJ-1.1').grade).toBe('locked');
    expect(judgeLiveTap(-32, 'DJ-1.1').grade).toBe('early');
    expect(judgeLiveTap(38, 'DJ-1.1').grade).toBe('late');
    expect(judgeLiveTap(64, 'DJ-1.1').grade).toBe('off_beat');
  });

  it('uses wider ±60ms window for DJ-1.2 Launch-the-Drop', () => {
    expect(judgeLiveTap(22, 'DJ-1.2').grade).toBe('locked');
    expect(judgeLiveTap(-55, 'DJ-1.2').grade).toBe('early');
    expect(judgeLiveTap(75, 'DJ-1.2').grade).toBe('off_beat');
  });
});

describe('analyzeTimingTrajectory (Zero-Repetition Sample Diagnosis)', () => {
  it('detects progressive rushing drift (first half locked, second half early)', () => {
    const insight = analyzeTimingTrajectory([2, -3, 4, -2, -26, -34, -41, -48], '拍');
    expect(insight.patternCode).toBe('rushing_drift');
    expect(insight.pinpoint).toContain('第 8 拍');
  });

  it('detects slow warm-up lock-in (first 3 shaky, tail very steady)', () => {
    const insight = analyzeTimingTrajectory([-52, 46, -24, 4, -5, 2, -3, 5, -2, 3], '拍');
    expect(insight.patternCode).toBe('slow_warmup');
  });

  it('detects correction overshoot zig-zag swings', () => {
    const insight = analyzeTimingTrajectory([-42, 36, -38, 44, -35, 32], '小节');
    expect(insight.patternCode).toBe('overshoot_zigzag');
  });

  it('pinpoints isolated outlier beats when overall groove is steady', () => {
    const insight = analyzeTimingTrajectory([4, -3, 2, 58, -4, 3, -2, 5], '拍');
    expect(insight.patternCode).toBe('isolated_spikes');
    expect(insight.pinpoint).toContain('第 4 拍');
  });

  it('flags high_jitter instead of steady_locked on high-SD same-side failed runs', () => {
    const insight = analyzeTimingTrajectory([0, 85, 0, 85, 0, 85, 0, 85], '拍');
    expect(insight.patternCode).toBe('high_jitter');
  });

  it('flags systematic_bias instead of isolated_spikes on consistent -85ms early runs', () => {
    const insight = analyzeTimingTrajectory([-82, -88, -84, -86, -83, -87, -85, -85], '拍');
    expect(insight.patternCode).toBe('systematic_bias');
  });
});

describe('computeStablePassCount (1/3 -> 3/3 Automaticity)', () => {
  it('counts only formal countedForMastery blind passes and ignores warmup/practice/fails', () => {
    const base: AttemptRecord = {
      attemptId: 'a1',
      skillId: 'DJ-1.1',
      sessionContext: 'home_focused',
      countedForMastery: true,
      lessonStep: 'transfer_test',
      scaffoldLevel: 'L0_blind',
      trackId: 'techno-134',
      isUnseenTrack: true,
      trackBpm: 134,
      calibrationId: 'cal-1',
      startedAt: '2026-12-27T10:00:00.000Z',
      durationSec: 15,
      rawEvents: [],
      metrics: { hitRate: 1, timingSdMs: 12 },
      passed: true,
      detectedErrorCodes: [],
    };
    const attempts: AttemptRecord[] = [
      base,
      { ...base, attemptId: 'a2', lessonStep: 'delayed_review' },
      { ...base, attemptId: 'a3', lessonStep: 'practice' }, // excluded
      { ...base, attemptId: 'a4', countedForMastery: false }, // excluded (bluetooth warmup)
      { ...base, attemptId: 'a5', passed: false }, // excluded
    ];
    expect(computeStablePassCount(attempts, 'DJ-1.1')).toBe(2);
  });
});

