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

export type SkillId = 'DJ-1.1' | 'DJ-1.2' | 'DJ-1.3';

export type TrackId = 'pulse-124' | 'techno-134' | 'dnb-172' | 'minimal-110';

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
  | 'BPM_DIRECTION_CONFUSION';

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
  type: 'tap' | 'mark_downbeat' | 'launch_drop' | 'ear_choice';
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
}

export interface AttemptRecord {
  attemptId: string;
  skillId: SkillId;
  sessionContext: SessionContext;
  countedForMastery: boolean;
  lessonStep: LessonStepType;
  scaffoldLevel: ScaffoldLevel;
  trackId: TrackId;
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
    id: 'solo_kick' | 'accent_110' | 'recalibrate' | 'hihat_trap_drill' | 'retry_guided';
    label: string;
    description: string;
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

export interface ExportArchiveV1 {
  schemaVersion: '1.1';
  exportedAt: string;
  learnerId: 'learner_001';
  calibrations: CalibrationRecord[];
  skills: SkillProfile[];
  attempts: AttemptRecord[];
}
