export type AudioOutputType =
  | 'studio_monitors'
  | 'wired_headphones'
  | 'builtin_speakers'
  | 'bluetooth_a2dp'
  | 'unknown';

export type SessionContext = 'home_focused' | 'lunch_quick';

export type LessonStepType =
  | 'diagnostic'
  | 'guided'
  | 'practice'
  | 'corrective'
  | 'transfer_test'
  | 'delayed_review';

export type ScaffoldLevel = 'L3_full' | 'L2_partial' | 'L1_minimal' | 'L0_blind';

export type SkillStatus =
  | 'locked'
  | 'diagnostic'
  | 'training'
  | 'corrective'
  | 'transfer_pending'
  | 'mastered'
  | 'review_due';

export type SkillId =
  | 'DJ-1.1'
  | 'DJ-1.2'
  | 'DJ-1.3'
  | 'DJ-1.4'
  | 'DJ-1.5'
  | 'DJ-2.1'
  | 'DJ-2.2'
  | 'DJ-2.3'
  | 'DJ-2.4'
  | 'DJ-2.5'
  | 'MP-1.1';

export type TrackId = 'pulse-124' | 'techno-134' | 'dnb-172' | 'minimal-110';

export type DualDeckTrackId =
  | 'deck-pulse-124'
  | 'deck-pulse-126'
  | 'deck-techno-132'
  | 'deck-techno-136'
  | 'deck-dnb-170'
  | 'deck-dnb-174';

export type ErrorCode =
  | 'HALF_TEMPO_LOCK'
  | 'DOUBLE_TEMPO_LOCK'
  | 'CONSISTENT_EARLY_BIAS'
  | 'CONSISTENT_LATE_BIAS'
  | 'HIGH_DRIFT_INSTABILITY'
  | 'LOW_HIT_RATE'
  | 'BEAT3_CONFUSION'
  | 'SNARE_CONFUSION'
  | 'INCONSISTENT_COUNTING'
  | 'HIHAT_DENSITY_ILLUSION'
  | 'BPM_DIRECTION_CONFUSION'
  // DJ-1.4 Phrasing & Structure
  | 'PHRASE_DRIFT_LOST'
  | 'FAKEOUT_MISSED'
  | 'SECTION_ROLE_CONFUSION'
  // DJ-1.5 Frequency Bands & Clashes
  | 'KICK_BASS_CONFUSION'
  | 'LOW_CLASH_DEAFNESS'
  | 'BAND_CHANGE_MISSED'
  // DJ-2.1 Cue & Launch
  | 'CUE_ON_SILENCE'
  | 'CUE_LATE_TRANSIENT'
  | 'LATE_LAUNCH_REACTION'
  | 'EARLY_LAUNCH_RUSH'
  // DJ-2.2 Tempo Matching
  | 'WRONG_TEMPO_DIRECTION'
  | 'TEMPO_OSCILLATION'
  | 'TEMPO_TIMEOUT'
  // DJ-2.3 Beatmatching
  | 'WRONG_NUDGE_DIRECTION'
  | 'UNCORRECTED_TEMPO_DRIFT'
  | 'ALIGNMENT_TOO_SLOW'
  // DJ-2.4 / DJ-2.5 Fader & First Full Mix
  | 'CENTER_LOUDNESS_SPIKE'
  | 'ENERGY_DIP_VALLEY'
  | 'ABRUPT_FADER_CUT'
  | 'INCOMPLETE_HANDOFF'
  | 'PHRASE_BAR_MISMATCH'
  // MP-1.1 Step Sequencer
  | 'SEQ_PATTERN_MISMATCH'
  | 'MISSING_GHOST_OR_VELOCITY'
  | 'DNB_FOUR_ON_FLOOR_ERROR'
  | 'MISSING_FOUR_ON_FLOOR_KICK'
  | 'MISSING_COMPANION_LAYER';

export interface CalibrationRecord {
  id: string;
  timestamp: string;
  userAgent: string;
  audioOutputType: AudioOutputType;
  deviceLabel?: string;
  baseLatencyMs: number;
  outputLatencyMs: number;
  measuredOffsetMs: number;
  measuredSdMs: number;
  isTimingQualified: boolean;
}

export interface RawTelemetryEvent {
  tAudio: number;
  type:
    | 'tap'
    | 'mark_downbeat'
    | 'launch_drop'
    | 'ear_choice'
    | 'phrase_mark'
    | 'section_choice'
    | 'band_choice'
    | 'play'
    | 'cue'
    | 'tempo'
    | 'nudge'
    | 'fader'
    | 'seq_submit';
  value?: number;
  meta?: string;
}

export interface AttemptMetrics {
  hitRate?: number;
  meanAsynchronyMs?: number;
  timingSdMs?: number;
  maxErrorMs?: number;
  beat3ConfusionCount?: number;
  snareConfusionCount?: number;
  accuracy?: number;
  totalItems?: number;
  correctItems?: number;
  perBeatErrorsMs?: number[];
  // DJ-1.4
  sectionAccuracy?: number;
  phraseBoundaryHitRate?: number;
  // DJ-1.5
  stemAccuracy?: number;
  clashAccuracy?: number;
  // DJ-2.1
  cuePointErrorMs?: number;
  // DJ-2.2 / DJ-2.5
  bpmDelta?: number;
  // DJ-2.3 / DJ-2.5
  timeToAlignSec?: number;
  phaseLockRatio?: number;
  wrongWayNudgeCount?: number;
  // DJ-2.4 / DJ-2.5
  maxRmsDeviationDb?: number;
  clipCount?: number;
  phraseBarOffset?: number;
  // MP-1.1
  grooveValid?: boolean;
}

export interface AttemptRecord {
  attemptId: string;
  skillId: SkillId;
  sessionContext: SessionContext;
  countedForMastery: boolean;
  lessonStep: LessonStepType;
  scaffoldLevel: ScaffoldLevel;
  trackId: string;
  isUnseenTrack: boolean;
  trackBpm: number;
  calibrationId: string;
  startedAt: string;
  durationSec: number;
  rawEvents: RawTelemetryEvent[];
  metrics: AttemptMetrics;
  passed: boolean;
  detectedErrorCodes: ErrorCode[];
  recommendedCorrective?: string;
}

export interface SkillProfile {
  skillId: SkillId;
  name: string;
  tier: 'A_low_latency' | 'B_bluetooth_safe';
  status: SkillStatus;
  currentScaffold: ScaffoldLevel;
  masteredAt?: string;
  nextReviewAt?: string;
  reviewStage: 0 | 1 | 2 | 3 | 4;
  reviewPriority: number;
  /** Number of independent low-latency blind passes toward 3/3 automaticity ([Agent 教学假设]) */
  stablePassCount?: number;
  dominantErrorCodes: ErrorCode[];
  attemptIds: string[];
}

export type TapGrade = 'locked' | 'early' | 'late' | 'off_beat';

export interface LiveTapJudgement {
  errorMs: number;
  grade: TapGrade;
  label: string;
  barIndex?: number;
  beatInBar?: number;
}

export type TrajectoryPatternCode =
  | 'steady_locked'
  | 'rushing_drift'
  | 'dragging_drift'
  | 'slow_warmup'
  | 'overshoot_zigzag'
  | 'systematic_bias'
  | 'high_jitter'
  | 'isolated_spikes'
  | 'insufficient_data';

export interface TrajectoryInsight {
  patternCode: TrajectoryPatternCode;
  headline: string;
  pinpoint?: string;
  detail: string;
  actionTip: string;
}

export interface FeedbackCardData {
  passed: boolean;
  countedForMastery: boolean;
  feedUp: string;
  feedBack: string;
  feedForward: string;
  trajectory?: TrajectoryInsight;
  correctiveAction?: {
    id:
      | 'solo_kick'
      | 'accent_110'
      | 'recalibrate'
      | 'hihat_trap_drill'
      | 'retry_guided'
      | 'jump_skill';
    label: string;
    description: string;
    targetSkillId?: SkillId;
  };
}

export interface StemMix {
  kick: boolean;
  snare: boolean;
  hat: boolean;
  bass: boolean;
  stab: boolean;
  downbeatAccent: boolean;
}

export interface TrackSpec {
  id: TrackId;
  title: string;
  genre: string;
  bpm: number;
  style: 'four_on_floor' | 'techno' | 'dnb_2step' | 'minimal_corrective';
  isUnseenTransfer: boolean;
  description: string;
}

export interface EarJudgeQuestion {
  id: string;
  category: 'pulse_stability' | 'downbeat_drop';
  trackId: TrackId;
  bpm: number;
  variant: 'on_beat' | 'rushing' | 'dragging' | 'beat3_wrong' | 'early_drop';
  prompt: string;
  options: Array<{ value: string; label: string }>;
  correctValue: string;
  explanation: string;
}

export interface BpmCompareQuestion {
  id: string;
  bpmA: number;
  bpmB: number;
  style: 'four_on_floor' | 'techno' | 'dnb_2step';
  hiHatTrap: boolean;
  correctAnswer: 'slower' | 'same' | 'faster';
  explanation: string;
}

// ==================== Phase 03 Data Types ====================

export type SectionTag = 'intro' | 'breakdown' | 'buildup' | 'drop' | 'outro';

export interface SectionClassifyQuestion {
  id: string;
  style: 'techno' | 'dnb_2step';
  bpm: number;
  section: SectionTag;
  fakeout?: boolean;
  prompt: string;
  explanation: string;
}

export type BandStemChoice = 'kick' | 'bass' | 'mid' | 'high';
export type ClashChoice = 'low_clash' | 'mid_clash' | 'high_clash' | 'clean_blend';

export interface StemDetectQuestion {
  id: string;
  style: 'four_on_floor' | 'techno' | 'dnb_2step';
  bpm: number;
  action: 'mute' | 'add';
  targetBand: BandStemChoice;
  prompt: string;
  explanation: string;
}

export interface FreqClashQuestion {
  id: string;
  style: 'techno' | 'dnb_2step';
  bpm: number;
  clashType: ClashChoice;
  prompt: string;
  explanation: string;
}

export interface DualDeckTrackSpec {
  id: DualDeckTrackId;
  title: string;
  genre: string;
  bpm: number;
  style: 'four_on_floor' | 'techno' | 'dnb_2step';
  voicing: 'A' | 'B';
  rootFreq: number;
  description: string;
}

/** 0 = off, 1 = ghost (soft), 2 = normal, 3 = accent */
export type StepVelocity = 0 | 1 | 2 | 3;

/** 4 rows: [Kick, Snare, Closed Hat, Open Hat], each length 16 */
export type SequencerPattern = StepVelocity[][];

export interface SequencerChallenge {
  id: string;
  title: string;
  style: 'techno' | 'dnb_2step';
  bpm: number;
  swingPct: number;
  prompt: string;
  reference: SequencerPattern;
  explanation: string;
}

export interface SingleTrackCompletionChallenge {
  id: string;
  title: string;
  targetRow: 0 | 1 | 2 | 3;
  stepCount: 8 | 16;
  bpm: number;
  prompt: string;
  hint: string;
  explanation: string;
  reference: SequencerPattern;
}

export interface ExportArchiveV1 {
  schemaVersion: '1.1';
  exportedAt: string;
  learnerId: 'learner_001';
  calibrations: CalibrationRecord[];
  skills: SkillProfile[];
  attempts: AttemptRecord[];
}
