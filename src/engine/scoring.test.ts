import { describe, expect, it } from 'vitest';
import { synthesizeTrackPcm } from '../audio/dualDeckEngine';
import { BPM_COMPARE_BANK, DUAL_DECK_TRACKS, SEQUENCER_COMPLETION_CHALLENGES } from '../data/curriculumBank';
import type { AttemptRecord, SectionClassifyQuestion, SequencerChallenge, SequencerPattern, SkillProfile, StemDetectQuestion, FreqClashQuestion } from '../types';
import {
  analyzeTimingTrajectory,
  computeNextReviewState,
  computeSmoothedLoudnessStats,
  computeStablePassCount,
  diagnoseSingleRowDiff,
  evaluateBasicSequencer,
  evaluateBeatmatching,
  evaluateBpmCompare,
  evaluateCalibration,
  evaluateCueAndLaunch,
  evaluateDownbeatDrop,
  evaluateFaderTransition,
  evaluateFirstFullMix,
  evaluateFrequencyBands,
  evaluatePhrasingStructure,
  evaluateSteadyPulse,
  evaluateStepSequencer,
  evaluateTempoMatch,
  getDueReviewSkills,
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

describe('getDueReviewSkills (Dual-Track Due Banner Selector)', () => {
  it('caps at 2 items sorted by reviewPriority and restricts lunch mode to B-tier only', () => {
    const base: SkillProfile = {
      skillId: 'DJ-1.1',
      name: 's',
      tier: 'A_low_latency',
      status: 'mastered',
      currentScaffold: 'L0_blind',
      reviewStage: 1,
      reviewPriority: 40,
      nextReviewAt: '2026-12-26T00:00:00.000Z',
      dominantErrorCodes: [],
      attemptIds: [],
    };
    const skills: SkillProfile[] = [
      { ...base, skillId: 'DJ-1.1', reviewPriority: 60 },
      { ...base, skillId: 'DJ-1.2', reviewPriority: 95, status: 'review_due' },
      { ...base, skillId: 'DJ-1.3', tier: 'B_bluetooth_safe', reviewPriority: 50 },
      { ...base, skillId: 'DJ-1.4', tier: 'B_bluetooth_safe', reviewPriority: 80, nextReviewAt: '2027-02-01T00:00:00.000Z' },
    ];
    const now = new Date('2026-12-27T12:00:00.000Z');
    expect(getDueReviewSkills(skills, 'home_focused', now).map((s) => s.skillId)).toEqual(['DJ-1.2', 'DJ-1.1']);
    expect(getDueReviewSkills(skills, 'lunch_quick', now).map((s) => s.skillId)).toEqual(['DJ-1.3']);
  });
});

describe('Phase 03 Evaluators (DJ-1.4, DJ-1.5, DJ-2.1~2.5, MP-1.1)', () => {
  it('DJ-1.4: passes >=85% section & phrase boundaries, flags FAKEOUT_MISSED & spam', () => {
    const qs: SectionClassifyQuestion[] = [
      { id: 'q1', style: 'techno', bpm: 134, section: 'intro', prompt: '', explanation: '' },
      { id: 'q2', style: 'techno', bpm: 134, section: 'breakdown', prompt: '', explanation: '' },
      { id: 'q3', style: 'techno', bpm: 134, section: 'buildup', fakeout: true, prompt: '', explanation: '' },
      { id: 'q4', style: 'techno', bpm: 134, section: 'drop', prompt: '', explanation: '' },
      { id: 'q5', style: 'dnb_2step', bpm: 172, section: 'outro', prompt: '', explanation: '' },
      { id: 'q6', style: 'dnb_2step', bpm: 172, section: 'drop', prompt: '', explanation: '' },
      { id: 'q7', style: 'techno', bpm: 134, section: 'intro', prompt: '', explanation: '' },
    ];
    const boundaries = [8, 16, 24, 32, 40, 48, 56];
    const pass = evaluatePhrasingStructure({
      sectionQuestions: qs,
      sectionAnswers: qs.map((q) => ({ questionId: q.id, choice: q.section })),
      phraseMarkAudioTimes: boundaries.map((b) => b + 0.2),
      boundaryAudioTimes: boundaries,
      beatDurationSec: 0.44,
    });
    expect(pass.passed).toBe(true);

    const spam = evaluatePhrasingStructure({
      sectionQuestions: qs,
      sectionAnswers: qs.map((q) => ({ questionId: q.id, choice: q.id === 'q3' ? 'breakdown' : q.section })),
      phraseMarkAudioTimes: Array.from({ length: 15 }, (_, i) => i * 4),
      boundaryAudioTimes: boundaries,
      beatDurationSec: 0.44,
    });
    expect(spam.passed).toBe(false);
    expect(spam.detectedErrorCodes).toContain('FAKEOUT_MISSED');
    expect(spam.detectedErrorCodes).toContain('PHRASE_DRIFT_LOST');
  });

  it('DJ-1.5: detects KICK_BASS_CONFUSION and LOW_CLASH_DEAFNESS accurately', () => {
    const stemQs: StemDetectQuestion[] = Array.from({ length: 10 }, (_, i) => ({
      id: `s${i}`,
      style: 'techno',
      bpm: 134,
      action: 'mute',
      targetBand: i === 0 ? 'kick' : 'high',
      prompt: '',
      explanation: '',
    }));
    const clashQs: FreqClashQuestion[] = Array.from({ length: 7 }, (_, i) => ({
      id: `c${i}`,
      style: 'techno',
      bpm: 134,
      clashType: i === 0 ? 'low_clash' : 'clean_blend',
      prompt: '',
      explanation: '',
    }));
    const ok = evaluateFrequencyBands({
      stemQuestions: stemQs,
      stemAnswers: stemQs.map((q) => ({ questionId: q.id, choice: q.targetBand })),
      clashQuestions: clashQs,
      clashAnswers: clashQs.map((q) => ({ questionId: q.id, choice: q.clashType })),
    });
    expect(ok.passed).toBe(true);

    const bad = evaluateFrequencyBands({
      stemQuestions: stemQs,
      stemAnswers: stemQs.map((q, i) => ({ questionId: q.id, choice: i <= 1 ? (i === 0 ? 'bass' : 'mid') : q.targetBand })),
      clashQuestions: clashQs,
      clashAnswers: clashQs.map((q, i) => ({ questionId: q.id, choice: i <= 1 ? (i === 0 ? 'clean_blend' : 'mid_clash') : q.clashType })),
    });
    expect(bad.passed).toBe(false);
    expect(bad.detectedErrorCodes).toContain('KICK_BASS_CONFUSION');
    expect(bad.detectedErrorCodes).toContain('LOW_CLASH_DEAFNESS');
  });

  it('DJ-2.1: validates ±15ms Cue precision and >=4/5 launches within ±35ms after offset subtraction', () => {
    const ok = evaluateCueAndLaunch({
      cuePointSec: 0.508,
      trueFirstBeatSec: 0.5,
      launchAudioErrorsMs: [12, 22, -10, 5, 42], // calibratedOffset=10 -> [2,12,-20,-5,32] all <=35!
      calibratedOffsetMs: 10,
      countedForMastery: true,
    });
    expect(ok.passed).toBe(true);

    const cueBad = evaluateCueAndLaunch({
      cuePointSec: 0.45,
      trueFirstBeatSec: 0.5,
      launchAudioErrorsMs: [0, 0, 0, 0, 0],
      calibratedOffsetMs: 0,
      countedForMastery: true,
    });
    expect(cueBad.passed).toBe(false);
    expect(cueBad.detectedErrorCodes).toContain('CUE_ON_SILENCE');
  });

  it('DJ-2.2: enforces <=0.1 guided and <=0.5 + <=90s blind (ADR-013)', () => {
    expect(
      evaluateTempoMatch({
        rounds: [{ targetBpm: 132, achievedBpm: 132.08, elapsedSec: 30 }],
        blindMode: false,
        countedForMastery: true,
      }).passed
    ).toBe(true);

    // 0.45 BPM delta within 62s MUST pass under ADR-013 (<=0.5 BPM & <=90s)
    expect(
      evaluateTempoMatch({
        rounds: [
          { targetBpm: 132, achievedBpm: 132.45, elapsedSec: 62 },
          { targetBpm: 132, achievedBpm: 131.55, elapsedSec: 55 },
        ],
        blindMode: true,
        countedForMastery: true,
      }).passed
    ).toBe(true);

    // >0.5 BPM delta must still fail
    expect(
      evaluateTempoMatch({
        rounds: [{ targetBpm: 132, achievedBpm: 132.6, elapsedSec: 40 }],
        blindMode: true,
        countedForMastery: true,
      }).passed
    ).toBe(false);

    // >90s timeout + oscillation must fail with TEMPO_TIMEOUT & TEMPO_OSCILLATION
    const slow = evaluateTempoMatch({
      rounds: [
        { targetBpm: 132, achievedBpm: 132.2, elapsedSec: 25 },
        { targetBpm: 136, achievedBpm: 135.8, elapsedSec: 95, signFlips: 5 },
      ],
      blindMode: true,
      countedForMastery: true,
    });
    expect(slow.passed).toBe(false);
    expect(slow.detectedErrorCodes).toContain('TEMPO_TIMEOUT');
    expect(slow.detectedErrorCodes).toContain('TEMPO_OSCILLATION');
  });

  it('DJ-2.3: enforces <=20s alignment, >=85% 16-beat lock ratio, and <=1 wrong-way nudge', () => {
    const samples = Array.from({ length: 240 }, (_, i) => ({
      tSec: i * 0.05,
      phaseErrorMs: i < 40 ? 60 : 12, // aligns at t=2.0s, holds 10s locked (>16 beats @ 132bpm)
    }));
    expect(
      evaluateBeatmatching({ phaseSamples: samples, bpmA: 132, wrongWayNudgeCount: 1, countedForMastery: true }).passed
    ).toBe(true);

    expect(
      evaluateBeatmatching({ phaseSamples: samples, bpmA: 132, wrongWayNudgeCount: 2, countedForMastery: true }).passed
    ).toBe(false);
  });

  it('DJ-2.4: enforces smooth handoff, 0 clips, and <=3dB RMS deviation', () => {
    expect(
      evaluateFaderTransition({
        finalGainA: 0,
        finalGainB: 1,
        clipCount: 0,
        maxRmsDeviationDb: 2.1,
        transitionDurationSec: 8,
        maxSingleStepJump: 0.15,
        hasEnergyDip: false,
        hasCenterSpike: false,
        countedForMastery: true,
      }).passed
    ).toBe(true);

    const clipped = evaluateFaderTransition({
      finalGainA: 0.2,
      finalGainB: 1,
      clipCount: 2,
      maxRmsDeviationDb: 4.5,
      transitionDurationSec: 1.1,
      maxSingleStepJump: 0.8,
      hasEnergyDip: false,
      hasCenterSpike: true,
      countedForMastery: true,
    });
    expect(clipped.passed).toBe(false);
    expect(clipped.detectedErrorCodes).toContain('CENTER_LOUDNESS_SPIKE');
    expect(clipped.detectedErrorCodes).toContain('ABRUPT_FADER_CUT');
    expect(clipped.detectedErrorCodes).toContain('INCOMPLETE_HANDOFF');
  });

  it('DJ-2.5: routes failed sub-metrics precisely to corrective skillId', () => {
    const ok = evaluateFirstFullMix({
      bpmDelta: 0.2,
      phraseBarOffset: 0,
      calibratedLaunchErrorMs: 18,
      phaseLockRatio: 0.92,
      blendBeatsCount: 20,
      clipCount: 0,
      maxRmsDeviationDb: 2.0,
      handoffComplete: true,
      countedForMastery: true,
    });
    expect(ok.passed).toBe(true);

    const phraseFail = evaluateFirstFullMix({
      bpmDelta: 0.1,
      phraseBarOffset: 2,
      calibratedLaunchErrorMs: 10,
      phaseLockRatio: 0.95,
      blendBeatsCount: 24,
      clipCount: 0,
      maxRmsDeviationDb: 1.5,
      handoffComplete: true,
      countedForMastery: true,
    });
    expect(phraseFail.passed).toBe(false);
    expect(phraseFail.feedback.correctiveAction?.targetSkillId).toBe('DJ-1.4');
  });

  it('MP-1.1: validates Techno 4/4 velocity layers and DnB 2-Step ghost snare', () => {
    const techno: SequencerPattern = [
      [3, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0],
      [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0],
      [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1],
      [0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0],
    ];
    const dnb: SequencerPattern = [
      [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 3, 0, 0, 1, 0, 1, 0, 0, 3, 0, 0, 1],
      [2, 0, 1, 0, 2, 0, 1, 0, 2, 0, 1, 0, 2, 0, 1, 0],
      [0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0],
    ];
    const ch: SequencerChallenge[] = [
      { id: 'seq-1', title: 'Techno', style: 'techno', bpm: 134, swingPct: 0, prompt: '', reference: techno, explanation: '' },
      { id: 'seq-2', title: 'DnB', style: 'dnb_2step', bpm: 172, swingPct: 0, prompt: '', reference: dnb, explanation: '' },
    ];
    expect(
      evaluateStepSequencer({ challenges: ch, reconstructions: [techno, dnb], technoGroove: techno, dnbGroove: dnb }).passed
    ).toBe(true);

    const badDnb: SequencerPattern = [
      [3, 0, 0, 0, 2, 0, 0, 0, 0, 0, 2, 0, 2, 0, 0, 0], // 4-on-floor kicks on 4 & 12!
      [0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0], // missing ghost snare
      dnb[2],
      dnb[3],
    ];
    const fail = evaluateStepSequencer({ challenges: ch, reconstructions: [techno, dnb], technoGroove: techno, dnbGroove: badDnb });
    expect(fail.passed).toBe(false);
    expect(fail.detectedErrorCodes).toContain('DNB_FOUR_ON_FLOOR_ERROR');
  });

  it('MP-1.1a: evaluates 8-step single-track completions and pure binary 4/4 Techno groove (ADR-012)', () => {
    const perfectCompletions = SEQUENCER_COMPLETION_CHALLENGES.map((c) => c.reference);
    const pureBinaryTechno: SequencerPattern = [
      [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0], // pure binary On/Off kicks (single velocity = 2!)
      [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0], // snare companion
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    ];
    const pass = evaluateBasicSequencer({
      challenges: SEQUENCER_COMPLETION_CHALLENGES,
      completions: perfectCompletions,
      technoGroove: pureBinaryTechno,
    });
    expect(pass.passed).toBe(true);
    expect(pass.metrics.accuracy).toBe(1);
    expect(pass.detectedErrorCodes).toEqual([]);

    // Missing beat 3 kick -> MISSING_FOUR_ON_FLOOR_KICK
    const missingBeat3: SequencerPattern = [
      [2, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0],
      [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    ];
    const failKick = evaluateBasicSequencer({
      challenges: SEQUENCER_COMPLETION_CHALLENGES,
      completions: perfectCompletions,
      technoGroove: missingBeat3,
    });
    expect(failKick.passed).toBe(false);
    expect(failKick.detectedErrorCodes).toContain('MISSING_FOUR_ON_FLOOR_KICK');

    // Kick-only (no Snare/Hat companion) -> MISSING_COMPANION_LAYER
    const kickOnly: SequencerPattern = [
      [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    ];
    const failComp = evaluateBasicSequencer({
      challenges: SEQUENCER_COMPLETION_CHALLENGES,
      completions: perfectCompletions,
      technoGroove: kickOnly,
    });
    expect(failComp.passed).toBe(false);
    expect(failComp.detectedErrorCodes).toContain('MISSING_COMPANION_LAYER');

    // diagnoseSingleRowDiff counts missing & extra cells precisely on 8-step grid
    const userMissedOneExtraOne: SequencerPattern = [
      [2, 0, 2, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0], // missed step 8, extra step 2
      [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0],
      [2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0],
      [0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0],
    ];
    const diff = diagnoseSingleRowDiff(
      userMissedOneExtraOne,
      SEQUENCER_COMPLETION_CHALLENGES[0].reference,
      0,
      8
    );
    expect(diff.matchedCount).toBe(3);
    expect(diff.missingCount).toBe(1);
    expect(diff.extraCount).toBe(1);
    expect(diff.accuracy).toBe(0.625); // (3 - 0.5) / 4 = 0.625
  });

  it('DJ-2.1: flags CUE_LATE_TRANSIENT and LATE_LAUNCH_REACTION when cue and launch are both late', () => {
    const res = evaluateCueAndLaunch({
      cuePointSec: 0.525,
      trueFirstBeatSec: 0.5,
      launchAudioErrorsMs: [45, 50, 42, 48, 38],
      calibratedOffsetMs: 0,
      countedForMastery: true,
    });
    expect(res.passed).toBe(false);
    expect(res.detectedErrorCodes).toContain('CUE_LATE_TRANSIENT');
    expect(res.detectedErrorCodes).toContain('LATE_LAUNCH_REACTION');
  });

  it('DJ-2.3: flags ALIGNMENT_TOO_SLOW and UNCORRECTED_TEMPO_DRIFT when beats never stabilize', () => {
    const samples = Array.from({ length: 240 }, (_, i) => ({
      tSec: i * 0.05,
      phaseErrorMs: i % 2 === 0 ? 55 : -55,
    }));
    const res = evaluateBeatmatching({ phaseSamples: samples, bpmA: 132, wrongWayNudgeCount: 0, countedForMastery: true });
    expect(res.passed).toBe(false);
    expect(res.detectedErrorCodes).toContain('ALIGNMENT_TOO_SLOW');
    expect(res.detectedErrorCodes).toContain('UNCORRECTED_TEMPO_DRIFT');
  });

  it('DJ-2.4: flags ENERGY_DIP_VALLEY when volume drops mid-handoff', () => {
    const res = evaluateFaderTransition({
      finalGainA: 0,
      finalGainB: 1,
      clipCount: 0,
      maxRmsDeviationDb: 4.1,
      transitionDurationSec: 6,
      maxSingleStepJump: 0.2,
      hasEnergyDip: true,
      hasCenterSpike: false,
      countedForMastery: true,
    });
    expect(res.passed).toBe(false);
    expect(res.detectedErrorCodes).toContain('ENERGY_DIP_VALLEY');
  });

  it('DJ-2.5: routes launch error to DJ-2.1 and clipping/handoff error to DJ-2.4', () => {
    const launchFail = evaluateFirstFullMix({
      bpmDelta: 0.1,
      phraseBarOffset: 0,
      calibratedLaunchErrorMs: 65,
      phaseLockRatio: 0.95,
      blendBeatsCount: 24,
      clipCount: 0,
      maxRmsDeviationDb: 1.5,
      handoffComplete: true,
      countedForMastery: true,
    });
    expect(launchFail.feedback.correctiveAction?.targetSkillId).toBe('DJ-2.1');

    const clipFail = evaluateFirstFullMix({
      bpmDelta: 0.1,
      phraseBarOffset: 0,
      calibratedLaunchErrorMs: 12,
      phaseLockRatio: 0.95,
      blendBeatsCount: 24,
      clipCount: 1,
      maxRmsDeviationDb: 1.5,
      handoffComplete: true,
      countedForMastery: true,
    });
    expect(clipFail.feedback.correctiveAction?.targetSkillId).toBe('DJ-2.4');

    // Equal-sign Cue error (+50ms) and launch error (+50ms) must NOT cancel out (Audit #010 P3 tail #3)
    const cueFail = evaluateFirstFullMix({
      bpmDelta: 0.1,
      phraseBarOffset: 0,
      calibratedLaunchErrorMs: 20,
      cuePointErrorMs: -55,
      phaseLockRatio: 0.95,
      blendBeatsCount: 24,
      clipCount: 0,
      maxRmsDeviationDb: 1.5,
      handoffComplete: true,
      countedForMastery: true,
    });
    expect(cueFail.passed).toBe(false);
    expect(cueFail.detectedErrorCodes).toContain('CUE_ON_SILENCE');
    expect(cueFail.feedback.correctiveAction?.targetSkillId).toBe('DJ-2.1');
  });
});

describe('synthesizeTrackPcm & Level 2 Audio Physics (FB-012 / v0.3.6 Regression)', () => {
  it('renders techno and dnb_2step in <500ms with exact 1.000s silence, no NaN/Inf, and <=0.672 peak ceiling', () => {
    const sr = 44100;
    for (const id of ['deck-pulse-124', 'deck-pulse-126', 'deck-techno-132', 'deck-techno-136', 'deck-dnb-170'] as const) {
      const t0 = performance.now();
      const pcm = synthesizeTrackPcm(DUAL_DECK_TRACKS[id], sr);
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(500);
      expect(pcm.length).toBeGreaterThan(sr * 50);

      let maxAbs = 0;
      let badCount = 0;
      for (let i = 0; i < pcm.length; i++) {
        const v = pcm[i];
        if (!Number.isFinite(v)) badCount++;
        const a = Math.abs(v);
        if (a > maxAbs) maxAbs = a;
      }
      expect(badCount).toBe(0);
      expect(maxAbs).toBeGreaterThan(0.5);
      expect(maxAbs).toBeLessThanOrEqual(0.672);

      // Strictly 0 across [0, 44050)
      let leadingMax = 0;
      for (let i = 0; i < 44050; i++) {
        const a = Math.abs(pcm[i]);
        if (a > leadingMax) leadingMax = a;
      }
      expect(leadingMax).toBe(0);

      // First beat transient energy > 0.2 right at [44100, 44600)
      let beatPeak = 0;
      for (let i = 44100; i < 44600; i++) {
        const a = Math.abs(pcm[i]);
        if (a > beatPeak) beatPeak = a;
      }
      expect(beatPeak).toBeGreaterThan(0.2);
    }
  });

  it('pre-compensates Deck B rootFreq so pitch-matched pairs land at exact F1 (43.65 Hz, <2 cents detune)', () => {
    const pairs: Array<[keyof typeof DUAL_DECK_TRACKS, keyof typeof DUAL_DECK_TRACKS]> = [
      ['deck-pulse-124', 'deck-pulse-126'],
      ['deck-techno-132', 'deck-techno-136'],
      ['deck-dnb-170', 'deck-dnb-174'],
    ];
    for (const [idA, idB] of pairs) {
      const a = DUAL_DECK_TRACKS[idA];
      const b = DUAL_DECK_TRACKS[idB];
      const matchedFreqB = b.rootFreq * (a.bpm / b.bpm);
      expect(Math.abs(matchedFreqB - a.rootFreq)).toBeLessThan(0.05);
    }
  });

  it('maintains RMS parity across BOTH guided & blind A/B pairs and passes DJ-2.4 equal-power & channel handoffs with 0 clips', () => {
    const sr = 44100;
    const pairs: Array<[keyof typeof DUAL_DECK_TRACKS, keyof typeof DUAL_DECK_TRACKS]> = [
      ['deck-pulse-124', 'deck-pulse-126'],
      ['deck-techno-132', 'deck-techno-136'],
    ];

    const measureRmsDb = (pcm: Float32Array, startSec: number, durSec: number) => {
      const s0 = Math.round(startSec * sr);
      const s1 = Math.min(pcm.length, Math.round((startSec + durSec) * sr));
      let sumSq = 0;
      for (let i = s0; i < s1; i++) sumSq += pcm[i] * pcm[i];
      return 20 * Math.log10(Math.max(1e-6, Math.sqrt(sumSq / Math.max(1, s1 - s0))));
    };

    for (const [idA, idB] of pairs) {
      const specA = DUAL_DECK_TRACKS[idA];
      const specB = DUAL_DECK_TRACKS[idB];
      const pcmA = synthesizeTrackPcm(specA, sr);
      const pcmB = synthesizeTrackPcm(specB, sr);

      const barDurA = (4 * 60) / specA.bpm;
      const barDurB = (4 * 60) / specB.bpm;
      const rateB = specA.bpm / specB.bpm;

      // 1. Check Intro+Groove RMS parity (<= 0.8 dB)
      const rmsA = measureRmsDb(pcmA, 1.0 + 2 * barDurA, 8 * barDurA);
      const rmsB = measureRmsDb(pcmB, 1.0 + 2 * barDurB, 8 * barDurB);
      expect(Math.abs(rmsA - rmsB)).toBeLessThanOrEqual(0.8);

      // 2. Simulate full DJ-2.4 transition (1 bar solo A + 4 bars fade + 1 bar solo B)
      const simTransition = (gainFn: (u: number) => [number, number]) => {
        const totalSec = 6 * barDurA;
        const frameStepSec = 0.05;
        const frameSamples = 2048;
        const trace: Array<{ tSec: number; gainA: number; gainB: number; rmsDb: number }> = [];
        let maxPeak = 0;

        for (let t = 0; t < totalSec; t += frameStepSec) {
          const u = Math.max(0, Math.min(1, (t - barDurA) / (4 * barDurA)));
          const [gA, gB] = gainFn(u);
          const startA = Math.round((1.0 + 2 * barDurA + t) * sr);
          const startBFloat = (1.0 + 2 * barDurB + t * rateB) * sr;
          let sumSq = 0;
          for (let k = 0; k < frameSamples; k++) {
            const vA = pcmA[startA + k] ?? 0;
            const idxB = Math.floor(startBFloat + k * rateB);
            const vB = pcmB[idxB] ?? 0;
            const sum = vA * gA + vB * gB;
            const abs = Math.abs(sum);
            if (abs > maxPeak) maxPeak = abs;
            sumSq += sum * sum;
          }
          const rmsDb = 20 * Math.log10(Math.max(1e-6, Math.sqrt(sumSq / frameSamples)));
          trace.push({ tSec: t, gainA: gA, gainB: gB, rmsDb });
        }
        return { maxPeak, stats: computeSmoothedLoudnessStats(trace) };
      };

      // Equal-power crossfader (-1 -> +1): 0 clips (<0.966) AND comfortable maxDevDb <= 2.6 dB!
      const xfRes = simTransition((u) => [Math.cos((u * Math.PI) / 2), Math.sin((u * Math.PI) / 2)]);
      expect(xfRes.maxPeak).toBeLessThan(0.966);
      expect(xfRes.stats.maxDevDb).toBeLessThanOrEqual(2.6);

      // Smooth channel fader handoff (1->0 / 0->1): 0 clips AND maxDevDb <= 2.6 dB!
      const chRes = simTransition((u) => [1 - u, u]);
      expect(chRes.maxPeak).toBeLessThan(0.966);
      expect(chRes.stats.maxDevDb).toBeLessThanOrEqual(2.6);

      // Reckless double-full slam (CH A=1, CH B=1): MUST still realistically clip (>= 0.966)!
      const slamRes = simTransition(() => [1.0, 1.0]);
      expect(slamRes.maxPeak).toBeGreaterThanOrEqual(0.966);
    }
  });
});
