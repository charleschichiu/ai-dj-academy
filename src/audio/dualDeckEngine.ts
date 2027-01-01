import type {
  DualDeckTrackId,
  DualDeckTrackSpec,
} from '../types';
import { DUAL_DECK_TRACKS } from '../data/curriculumBank';

export type DeckKey = 'A' | 'B';

export interface DeckTelemetry {
  playheadSec: number;
  logicalDurationSec: number;
  firstBeatOffsetSec: number;
  cuePointSec: number;
  bpmBase: number;
  bpmEffective: number;
  tempoPct: number;
  pitchBendDir: -1 | 0 | 1;
  isPlaying: boolean;
  barNumber: number; // 1-based from firstBeatOffsetSec
  beatInBar: number; // 1..4
  waveformBuckets: Float32Array;
  transientZoom: Float32Array;
}

export interface DualDeckSnapshot {
  audioTime: number;
  A: DeckTelemetry;
  B: DeckTelemetry;
  crossfader: number;
  channelFaderA: number;
  channelFaderB: number;
  effectiveGainA: number;
  effectiveGainB: number;
  prepAuditionB: boolean;
  phaseErrorMs: number;
  peakLinear: number;
  peakDb: number;
  rmsDb: number;
  clipCount: number;
  isClippingNow: boolean;
}

interface CachedTrackBuffer {
  buffer: AudioBuffer;
  waveformBuckets: Float32Array;
  rawFirstBeatSec: number;
  barDurationSec: number;
  beatDurationSec: number;
}

interface DeckRuntime {
  trackId: DualDeckTrackId;
  spec: DualDeckTrackSpec;
  cached: CachedTrackBuffer;
  trimStartSec: number;
  logicalDurationSec: number;
  firstBeatOffsetSec: number;
  transientZoom: Float32Array;
  playheadSec: number;
  cuePointSec: number;
  tempoPct: number; // -8 .. +8
  pitchBendDir: -1 | 0 | 1;
  isPlaying: boolean;
  anchorAudioTime: number;
  anchorPlayheadSec: number;
  effectiveRate: number;
  source: AudioBufferSourceNode | null;
  auditionTimer: number | null;
  auditionSource: AudioBufferSourceNode | null;
}

const SAMPLE_RATE = 44100;
const RAW_LEADING_SILENCE_SEC = 1.0;
const TOTAL_BARS = 40; // Intro 8 + Groove 16 + Bridge 8 + Outro 8
const CLIP_THRESHOLD_LINEAR = 0.966; // -0.3 dBFS

function createWhiteNoiseArray(length: number): Float32Array {
  const arr = new Float32Array(length);
  let seed = 1337;
  for (let i = 0; i < length; i++) {
    // Deterministic PRNG for reproducible Ground Truth audio renders
    seed = (seed * 16807) % 2147483647;
    arr[i] = (seed / 1073741823.5) - 1;
  }
  return arr;
}

function linearToDb(val: number): number {
  if (val <= 0.00001) return -90;
  return Math.max(-90, Math.round(20 * Math.log10(val) * 10) / 10);
}

interface RbjCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeRbjCoeffs(type: 'lowpass' | 'highpass' | 'bandpass', fc: number, q: number, sr: number): RbjCoeffs {
  const clampedFc = Math.max(20, Math.min(sr * 0.45, fc));
  const clampedQ = Math.max(0.25, q);
  const w0 = (2 * Math.PI * clampedFc) / sr;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const alpha = sinw0 / (2 * clampedQ);
  const a0 = 1 + alpha;
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;

  if (type === 'lowpass') {
    b0 = (1 - cosw0) / 2;
    b1 = 1 - cosw0;
    b2 = (1 - cosw0) / 2;
  } else if (type === 'highpass') {
    b0 = (1 + cosw0) / 2;
    b1 = -(1 + cosw0);
    b2 = (1 + cosw0) / 2;
  } else {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: (-2 * cosw0) / a0,
    a2: (1 - alpha) / a0,
  };
}

function addKickVoice(
  buf: Float32Array,
  sr: number,
  startSample: number,
  accent: number,
  heavy: boolean,
  voicing: 'A' | 'B' = 'A'
): void {
  const bodyLen = Math.min(buf.length - startSample, Math.ceil(0.22 * sr));
  if (bodyLen <= 0) return;

  // Distinct attack punch between Deck A and Deck B (partial phase correlation keeps BOTH equal-power & linear faders within ±2 dB!)
  const f0 = voicing === 'B' ? (heavy ? 170 : 152) : heavy ? 160 : 142;
  const f1 = voicing === 'B' ? (heavy ? 46 : 50) : heavy ? 44 : 48;
  const peak = 0.9 * accent;
  const attackSamples = Math.max(1, Math.round(0.0025 * sr));
  const decaySamples = Math.max(1, bodyLen - attackSamples);
  const seg1End = Math.round((voicing === 'B' ? 0.052 : 0.055) * sr);
  const seg2End = Math.round(0.2 * sr);
  const fMul1 = (f1 / f0) ** (1 / Math.max(1, seg1End));
  const fMul2 = ((voicing === 'B' ? 35 : 34) / f1) ** (1 / Math.max(1, seg2End - seg1End));
  const envMul = (0.001 / Math.max(0.001, peak)) ** (1 / decaySamples);
  const invSr = 1 / sr;
  const twoPi = 2 * Math.PI;
  let phase = 0;
  let freq = f0;
  let env = peak;

  for (let i = 0; i < bodyLen; i++) {
    let curEnv: number;
    if (i < attackSamples) {
      curEnv = 0.001 + (peak - 0.001) * (i / attackSamples);
    } else {
      curEnv = env;
      env *= envMul;
    }
    buf[startSample + i] += Math.sin(phase * twoPi) * curEnv;
    phase += freq * invSr;
    if (phase >= 1) phase -= 1;
    if (i < seg1End) freq *= fMul1;
    else if (i < seg2End) freq *= fMul2;
    else freq = 34;
  }

  // Crisp transient click for clear visual/ear Cue localization
  const clickLen = Math.min(buf.length - startSample, Math.ceil(0.009 * sr));
  if (clickLen <= 0) return;
  const noise = getSharedWhiteNoise(sr);
  const bp = makeRbjCoeffs('bandpass', 2600, 2.0, sr);
  const clickPeak = 0.28 * accent;
  const clickMul = (0.001 / Math.max(0.001, clickPeak)) ** (1 / clickLen);
  let cEnv = clickPeak;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < clickLen; i++) {
    const x0 = noise[i % noise.length];
    const y0 = bp.b0 * x0 + bp.b1 * x1 + bp.b2 * x2 - bp.a1 * y1 - bp.a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    buf[startSample + i] += y0 * cEnv;
    cEnv *= clickMul;
  }
}

function addSnareVoice(buf: Float32Array, sr: number, startSample: number, gainLvl: number, isDnb: boolean): void {
  const invSr = 1 / sr;
  const bodyLen = Math.min(buf.length - startSample, Math.ceil(0.09 * sr));
  if (bodyLen > 0) {
    const bodyPeak = Math.max(0.001, gainLvl * 0.55);
    const fStart = isDnb ? 230 : 190;
    const fEndSample = Math.max(1, Math.round(0.06 * sr));
    const fMul = (125 / fStart) ** (1 / fEndSample);
    const envMul = (0.001 / bodyPeak) ** (1 / bodyLen);
    let freq = fStart;
    let env = bodyPeak;
    let phase = 0;

    for (let i = 0; i < bodyLen; i++) {
      const tri = phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase;
      buf[startSample + i] += tri * env;
      phase += freq * invSr;
      if (phase >= 1) phase -= 1;
      if (i < fEndSample) freq *= fMul;
      env *= envMul;
    }
  }

  const noiseLen = Math.min(buf.length - startSample, Math.ceil(0.12 * sr));
  if (noiseLen > 0) {
    const noise = getSharedWhiteNoise(sr);
    const hp = makeRbjCoeffs('highpass', isDnb ? 1800 : 1350, 0.7071, sr);
    const noisePeak = Math.max(0.001, gainLvl * 0.65);
    const envMul = (0.001 / noisePeak) ** (1 / noiseLen);
    let env = noisePeak;
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;

    for (let i = 0; i < noiseLen; i++) {
      const x0 = noise[i % noise.length];
      const y0 = hp.b0 * x0 + hp.b1 * x1 + hp.b2 * x2 - hp.a1 * y1 - hp.a2 * y2;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
      buf[startSample + i] += y0 * env;
      env *= envMul;
    }
  }
}

function addHatVoice(buf: Float32Array, sr: number, startSample: number, open: boolean, gainLvl: number): void {
  const dur = open ? 0.12 : 0.028;
  const len = Math.min(buf.length - startSample, Math.ceil(dur * sr));
  if (len <= 0) return;

  const noise = getSharedWhiteNoise(sr);
  const hp = makeRbjCoeffs('highpass', open ? 6600 : 8600, 0.7071, sr);
  const peak = Math.max(0.001, gainLvl);
  const envMul = (0.001 / peak) ** (1 / len);
  let env = peak;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  for (let i = 0; i < len; i++) {
    const x0 = noise[i % noise.length];
    const y0 = hp.b0 * x0 + hp.b1 * x1 + hp.b2 * x2 - hp.a1 * y1 - hp.a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    buf[startSample + i] += y0 * env;
    env *= envMul;
  }
}

function addBassVoice(
  buf: Float32Array,
  sr: number,
  startSample: number,
  freq: number,
  dur: number,
  gainLvl: number,
  voicing: 'A' | 'B'
): void {
  const len = Math.min(buf.length - startSample, Math.ceil(dur * sr));
  if (len <= 0) return;

  const invSr = 1 / sr;
  const twoPi = 2 * Math.PI;
  const q = voicing === 'B' ? 3.8 : 2.5;
  const fcStart = voicing === 'B' ? 540 : 400;
  const sweepSamples = Math.max(32, Math.round(Math.max(0.06, dur * 0.8) * sr));
  const attackSamples = Math.max(1, Math.round(0.007 * sr));
  const decaySamples = Math.max(1, len - attackSamples);
  const peak = Math.max(0.001, gainLvl);
  const envMul = (0.001 / peak) ** (1 / decaySamples);
  const fcBlockMul = (140 / fcStart) ** (32 / sweepSamples);
  const isSaw = voicing === 'B';
  const phaseInc = freq * invSr;
  let phase = 0;
  let fc = fcStart;
  let env = peak;
  let coeffs = makeRbjCoeffs('lowpass', fc, q, sr);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  for (let i = 0; i < len; i++) {
    if ((i & 31) === 0 && i > 0) {
      if (i < sweepSamples) fc *= fcBlockMul;
      else fc = 140;
      coeffs = makeRbjCoeffs('lowpass', fc, q, sr);
    }
    const raw = isSaw ? 2 * phase - 1 : phase < 0.5 ? 1 : -1;
    const lp = coeffs.b0 * raw + coeffs.b1 * x1 + coeffs.b2 * x2 - coeffs.a1 * y1 - coeffs.a2 * y2;
    x2 = x1;
    x1 = raw;
    y2 = y1;
    y1 = lp;

    const sub = Math.sin(phase * twoPi) * 0.55;
    let curEnv: number;
    if (i < attackSamples) {
      curEnv = 0.001 + (peak - 0.001) * (i / attackSamples);
    } else {
      curEnv = env;
      env *= envMul;
    }
    buf[startSample + i] += (lp + sub) * curEnv;
    phase += phaseInc;
    if (phase >= 1) phase -= 1;
  }
}

function addStabVoice(
  buf: Float32Array,
  sr: number,
  startSample: number,
  root: number,
  dur: number,
  gainLvl: number,
  voicing: 'A' | 'B'
): void {
  const len = Math.min(buf.length - startSample, Math.ceil(dur * sr));
  if (len <= 0) return;

  const invSr = 1 / sr;
  // Both Voicing A & B strictly use F minor triad (1, minor 3rd, perfect 5th) so matched tracks harmonize cleanly!
  const r1 = 1.1892;
  const r2 = 1.4983;
  const inc0 = root * invSr;
  const inc1 = root * r1 * invSr;
  const inc2 = root * r2 * invSr;
  const fcStart = voicing === 'B' ? 2300 : 1750;
  const fcBlockMul = (380 / fcStart) ** (32 / Math.max(32, len));
  const attackSamples = Math.max(1, Math.round(0.005 * sr));
  const decaySamples = Math.max(1, len - attackSamples);
  const peak = Math.max(0.001, gainLvl);
  const envMul = (0.001 / peak) ** (1 / decaySamples);
  let p0 = 0;
  let p1 = 0;
  let p2 = 0;
  let fc = fcStart;
  let env = peak;
  let coeffs = makeRbjCoeffs('lowpass', fc, 2.8, sr);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  for (let i = 0; i < len; i++) {
    if ((i & 31) === 0 && i > 0) {
      fc *= fcBlockMul;
      coeffs = makeRbjCoeffs('lowpass', fc, 2.8, sr);
    }
    const mix = (2 * p0 - 1) + (2 * p1 - 1) + (2 * p2 - 1);
    p0 += inc0;
    if (p0 >= 1) p0 -= 1;
    p1 += inc1;
    if (p1 >= 1) p1 -= 1;
    p2 += inc2;
    if (p2 >= 1) p2 -= 1;

    const lp = coeffs.b0 * mix + coeffs.b1 * x1 + coeffs.b2 * x2 - coeffs.a1 * y1 - coeffs.a2 * y2;
    x2 = x1;
    x1 = mix;
    y2 = y1;
    y1 = lp;

    let curEnv: number;
    if (i < attackSamples) {
      curEnv = 0.001 + (peak - 0.001) * (i / attackSamples);
    } else {
      curEnv = env;
      env *= envMul;
    }
    buf[startSample + i] += lp * curEnv;
  }
}

const sharedNoiseCache = new Map<number, Float32Array>();
function getSharedWhiteNoise(sr: number): Float32Array {
  let cached = sharedNoiseCache.get(sr);
  if (!cached) {
    cached = createWhiteNoiseArray(sr);
    sharedNoiseCache.set(sr, cached);
  }
  return cached;
}

function renderPhraseBlock(
  spec: DualDeckTrackSpec,
  section: 'introA' | 'introB' | 'groove' | 'bridge' | 'outro',
  sr: number
): Float32Array {
  const beatDur = 60 / spec.bpm;
  const barDur = beatDur * 4;
  const stepDur = beatDur / 4;
  const blockFrames = Math.ceil((4 * barDur + 0.35) * sr);
  const block = new Float32Array(blockFrames);
  const isIntro = section === 'introA' || section === 'introB';
  const isGroove = section === 'groove';
  const isBridge = section === 'bridge';
  const barOffset = section === 'introB' ? 4 : 0;
  const isDnb = spec.style === 'dnb_2step';
  const heavy = spec.style === 'techno';

  for (let localBar = 0; localBar < 4; localBar++) {
    const bar = barOffset + localBar;
    const barStart = localBar * barDur;

    for (let step = 0; step < 16; step++) {
      const startSample = Math.round((barStart + step * stepDur) * sr);
      const isBeat = step % 4 === 0;
      const isDownbeat = step === 0;

      if (isDnb) {
        if (!isBridge && (step === 0 || step === 10)) {
          addKickVoice(block, sr, startSample, isDownbeat ? 1.0 : 0.85, false, spec.voicing);
        }
        if (step === 4 || step === 12) addSnareVoice(block, sr, startSample, isBridge ? 0.28 : 0.62, true);
        if ((isGroove || !isIntro) && (step === 7 || step === 9 || step === 15)) {
          addSnareVoice(block, sr, startSample, 0.16, true);
        }
        if (step % 2 === 0) addHatVoice(block, sr, startSample, step === 6 || step === 14, isIntro ? 0.12 : 0.16);
        if ((isGroove || (isIntro && bar >= 4)) && step === 0) {
          addBassVoice(
            block,
            sr,
            startSample,
            bar % 4 === 3 ? spec.rootFreq * 1.1892 : spec.rootFreq,
            stepDur * 7,
            0.34,
            spec.voicing
          );
        }
        if (isGroove && step === 10) {
          addBassVoice(block, sr, startSample, spec.rootFreq * 1.1892, stepDur * 5, 0.26, spec.voicing);
        }
      } else {
        if (!isBridge && isBeat) addKickVoice(block, sr, startSample, isDownbeat ? 1.0 : 0.92, heavy, spec.voicing);
        if (!isIntro && (step === 4 || step === 12)) addSnareVoice(block, sr, startSample, isBridge ? 0.24 : 0.34, false);
        if (step % 4 === 2) addHatVoice(block, sr, startSample, true, isIntro ? 0.15 : 0.2);
        else if ((isGroove || isBridge) && step % 2 === 1) addHatVoice(block, sr, startSample, false, 0.08);
        // Rhythmic & harmonic complementarity: A drives warm offbeat sub, B adds clean octave-up accent with matched Groove/Intro RMS parity!
        if (isGroove && spec.voicing === 'A' && step % 4 === 2) {
          addBassVoice(block, sr, startSample, spec.rootFreq, stepDur * 1.4, 0.2, 'A');
        } else if (isGroove && spec.voicing === 'B' && step % 4 === 2) {
          addBassVoice(block, sr, startSample, spec.rootFreq * 2, stepDur * 1.3, 0.17, 'B');
        }
      }

      // Interlocking harmonic F-minor stabs: A on even bars (F3), B on odd bars (F4) — zero harmonic clash!
      if ((isGroove || isBridge) && isDownbeat && (spec.voicing === 'A' ? bar % 2 === 0 : bar % 2 === 1)) {
        addStabVoice(
          block,
          sr,
          startSample,
          spec.rootFreq * (spec.voicing === 'B' ? 8 : 4),
          isBridge ? 0.4 : 0.2,
          isBridge ? 0.16 : 0.13,
          spec.voicing
        );
      }
    }
  }

  return block;
}

/**
 * Pure deterministic 40-bar PCM track synthesizer (<20ms on CPU, zero OfflineAudioContext node bloat).
 * Overlap-adds the 5 unique 4-bar phrase blocks onto exact 1.000s raw leading silence, then RMS-balances
 * across pairs and soft-limits peaks cleanly to 0.67 (-3.48 dBFS) so:
 * - Paired A/B tracks share identical perceived loudness (±0.5 dB)
 * - Equal-power Crossfader transitions never false-clip at center (0.707 * 1.34 = 0.947 < 0.966)
 * - Reckless double-full channel fader slams (1.0 + 1.0) still realistically clip (> -0.3 dBFS)!
 */
export function synthesizeTrackPcm(spec: DualDeckTrackSpec, sampleRate = SAMPLE_RATE): Float32Array {
  const beatDur = 60 / spec.bpm;
  const barDur = beatDur * 4;
  const totalDurSec = RAW_LEADING_SILENCE_SEC + TOTAL_BARS * barDur + 1.0;
  const totalFrames = Math.ceil(totalDurSec * sampleRate);
  const out = new Float32Array(totalFrames);

  const blocks = {
    introA: renderPhraseBlock(spec, 'introA', sampleRate),
    introB: renderPhraseBlock(spec, 'introB', sampleRate),
    groove: renderPhraseBlock(spec, 'groove', sampleRate),
    bridge: renderPhraseBlock(spec, 'bridge', sampleRate),
    outro: renderPhraseBlock(spec, 'outro', sampleRate),
  };

  const placements: Array<[number, Float32Array]> = [
    [0, blocks.introA],
    [4, blocks.introB],
    [8, blocks.groove],
    [12, blocks.groove],
    [16, blocks.groove],
    [20, blocks.groove],
    [24, blocks.bridge],
    [28, blocks.bridge],
    [32, blocks.outro],
    [36, blocks.outro],
  ];

  for (const [barStartIdx, blk] of placements) {
    const destStart = Math.round((RAW_LEADING_SILENCE_SEC + barStartIdx * barDur) * sampleRate);
    const copyLen = Math.min(blk.length, out.length - destStart);
    for (let i = 0; i < copyLen; i++) {
      out[destStart + i] += blk[i];
    }
  }

  // RMS-equalized loudness normalization over Intro+Groove (Bars 1..24) + clean peak ceiling at 0.67 (-3.48 dBFS)
  const rmsStart = Math.round(RAW_LEADING_SILENCE_SEC * sampleRate);
  const rmsEnd = Math.min(out.length, Math.round((RAW_LEADING_SILENCE_SEC + 24 * barDur) * sampleRate));
  let sumSq = 0;
  for (let i = rmsStart; i < rmsEnd; i++) {
    sumSq += out[i] * out[i];
  }
  const curRms = Math.sqrt(sumSq / Math.max(1, rmsEnd - rmsStart));
  const targetRms = 0.125; // ~ -18.06 dBFS consistent club headroom across all A/B tracks
  const targetPeak = 0.67; // -3.48 dBFS ceiling

  if (curRms > 0.001) {
    const rmsGain = targetRms / curRms;
    let maxAfter = 0;
    for (let i = 0; i < out.length; i++) {
      const scaled = out[i] * rmsGain;
      // Gentle knee limiter above 0.58 so RMS stays balanced while peaks sit cleanly at <= 0.67
      const abs = Math.abs(scaled);
      let v = scaled;
      if (abs > 0.58) {
        const excess = abs - 0.58;
        const limited = 0.58 + 0.09 * Math.tanh(excess / 0.18);
        v = scaled >= 0 ? limited : -limited;
      }
      out[i] = v;
      const av = Math.abs(v);
      if (av > maxAfter) maxAfter = av;
    }
    if (maxAfter > targetPeak) {
      const trim = targetPeak / maxAfter;
      for (let i = 0; i < out.length; i++) out[i] *= trim;
    }
  }

  return out;
}

/**
 * Tier 2 Dual-Deck DSP Engine (Phase 03).
 * Iron rules:
 * 1. NEVER calls navigator.mediaDevices.getUserMedia.
 * 2. Pure deterministic PCM synthesizer pre-renders structured 40-bar DJ tracks with 1.000s raw leading silence
 *    and RMS-balanced / peak-capped at 0.67 (-3.48 dBFS) for real clipping/headroom physics.
 * 3. Uses independent pre-limiter summing bus + AnalyserNode so safety limiter & Split Cue panning
 *    NEVER attenuate or mask student gain/clipping telemetry (ARCHITECTURE.md §2.2).
 */
class DualDeckEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private safetyLimiter: DynamicsCompressorNode | null = null;
  private preLimiterSum: GainNode | null = null;
  private monoOutGain: GainNode | null = null;
  private splitOutGain: GainNode | null = null;
  private pannerA: StereoPannerNode | null = null;
  private pannerB: StereoPannerNode | null = null;
  private analyser: AnalyserNode | null = null;
  private gainNodeA: GainNode | null = null;
  private gainNodeB: GainNode | null = null;
  private prepAuditionGainB: GainNode | null = null;
  private timeDomainBuf = new Float32Array(2048);

  private bufferCache = new Map<DualDeckTrackId, CachedTrackBuffer>();
  private decks: Record<DeckKey, DeckRuntime | null> = { A: null, B: null };

  private channelFaderA = 1.0;
  private channelFaderB = 0.0;
  private crossfader = 0.0; // -1 (A) .. 0 (center) .. +1 (B)
  private crossfaderCurve: 'thru' | 'equal_power' = 'thru';
  private listenRouting: 'both' | 'A' | 'B' = 'both';
  private splitCue = false; // Pioneer-style Mono Split: Left=A, Right=B (bypassing preLimiterSum attenuation)
  private prepAuditionB = false;
  private volume = 0.78;
  private clipCount = 0;
  private lastClipMs = 0;
  private isClippingNow = false;
  private demoGain: GainNode | null = null;
  private demoSources: AudioBufferSourceNode[] = [];
  private demoTimer: number | null = null;
  private demoSeq = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      this.gainNodeA = this.ctx.createGain();
      this.gainNodeB = this.ctx.createGain();
      this.preLimiterSum = this.ctx.createGain();
      this.preLimiterSum.gain.value = 1.0;

      this.monoOutGain = this.ctx.createGain();
      this.monoOutGain.gain.value = this.splitCue ? 0.0 : 1.0;

      this.splitOutGain = this.ctx.createGain();
      this.splitOutGain.gain.value = this.splitCue ? 1.0 : 0.0;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;

      this.safetyLimiter = this.ctx.createDynamicsCompressor();
      this.safetyLimiter.threshold.value = -2.0;
      this.safetyLimiter.knee.value = 4;
      this.safetyLimiter.ratio.value = 14;
      this.safetyLimiter.attack.value = 0.002;
      this.safetyLimiter.release.value = 0.1;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.prepAuditionGainB = this.ctx.createGain();
      this.prepAuditionGainB.gain.value = 0.0;

      // Telemetry bus (strictly unity mono sum -> analyser)
      this.gainNodeA.connect(this.preLimiterSum);
      this.gainNodeB.connect(this.preLimiterSum);
      this.preLimiterSum.connect(this.analyser);
      this.preLimiterSum.connect(this.monoOutGain);
      this.monoOutGain.connect(this.safetyLimiter);

      // Parallel Split Cue stereo monitor bus (Left=-1 Deck A, Right=+1 Deck B)
      if (typeof this.ctx.createStereoPanner === 'function') {
        this.pannerA = this.ctx.createStereoPanner();
        this.pannerA.pan.value = -1.0;
        this.pannerB = this.ctx.createStereoPanner();
        this.pannerB.pan.value = 1.0;
        this.gainNodeA.connect(this.pannerA);
        this.gainNodeB.connect(this.pannerB);
        this.pannerA.connect(this.splitOutGain);
        this.pannerB.connect(this.splitOutGain);
        this.splitOutGain.connect(this.safetyLimiter);
      }

      this.prepAuditionGainB.connect(this.safetyLimiter);
      this.safetyLimiter.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
      this.applyMixerGains();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public setMasterVolume(val: number): void {
    this.volume = Math.max(0.05, Math.min(1, val));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  public getAudioTime(): number {
    return this.ensureContext().currentTime;
  }

  public getOutputTimestampOffsetSec(): number {
    const ctx = this.ensureContext();
    const base = ctx.baseLatency ?? 0;
    const out = (ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0;
    return base + out;
  }

  public eventTimeToAudioTime(eventTimeStampMs?: number): number {
    const ctx = this.ensureContext();
    if (typeof ctx.getOutputTimestamp === 'function' && typeof eventTimeStampMs === 'number') {
      const ts = ctx.getOutputTimestamp();
      if (
        ts.contextTime &&
        ts.performanceTime &&
        ts.contextTime > 0 &&
        ts.performanceTime > 0 &&
        Math.abs(eventTimeStampMs - ts.performanceTime) < 2000
      ) {
        return ts.contextTime + (eventTimeStampMs - ts.performanceTime) / 1000;
      }
    }
    return ctx.currentTime - this.getOutputTimestampOffsetSec();
  }

  private async renderTrack(spec: DualDeckTrackSpec): Promise<CachedTrackBuffer> {
    const cached = this.bufferCache.get(spec.id);
    if (cached) return cached;

    const beatDur = 60 / spec.bpm;
    const barDur = beatDur * 4;
    const pcm = synthesizeTrackPcm(spec, SAMPLE_RATE);

    const rendered = this.ensureContext().createBuffer(1, pcm.length, SAMPLE_RATE);
    rendered.getChannelData(0).set(pcm);

    const bucketCount = 600;
    const waveformBuckets = new Float32Array(bucketCount);
    const segLen = Math.floor(pcm.length / bucketCount);
    for (let b = 0; b < bucketCount; b++) {
      let peak = 0;
      const start = b * segLen;
      const end = Math.min(pcm.length, start + segLen);
      for (let i = start; i < end; i++) {
        const a = Math.abs(pcm[i]);
        if (a > peak) peak = a;
      }
      waveformBuckets[b] = peak;
    }

    const result: CachedTrackBuffer = {
      buffer: rendered,
      waveformBuckets,
      rawFirstBeatSec: RAW_LEADING_SILENCE_SEC,
      barDurationSec: barDur,
      beatDurationSec: beatDur,
    };
    this.bufferCache.set(spec.id, result);
    return result;
  }

  private extractTransientZoom(buffer: AudioBuffer, trimStartSec: number): Float32Array {
    const ch = buffer.getChannelData(0);
    const zoomBuckets = 300;
    const zoomDurSec = 2.0;
    const out = new Float32Array(zoomBuckets);
    const startSample = Math.floor(trimStartSec * buffer.sampleRate);
    const totalSamples = Math.floor(zoomDurSec * buffer.sampleRate);
    const step = Math.max(1, Math.floor(totalSamples / zoomBuckets));
    for (let b = 0; b < zoomBuckets; b++) {
      let peak = 0;
      const s = startSample + b * step;
      const e = Math.min(ch.length, s + step);
      for (let i = Math.max(0, s); i < e; i++) {
        const a = Math.abs(ch[i]);
        if (a > peak) peak = a;
      }
      out[b] = peak;
    }
    return out;
  }

  public async loadDeck(
    deck: DeckKey,
    trackId: DualDeckTrackId,
    options?: { randomLeadingTrim?: boolean; initialTempoPct?: number; startPlayheadSec?: number }
  ): Promise<{ firstBeatOffsetSec: number; bpm: number }> {
    this.ensureContext();
    this.stopDeckSource(deck);
    const spec = DUAL_DECK_TRACKS[trackId];
    const cached = await this.renderTrack(spec);
    // Randomized trimStartSec in [0.15, 0.65] -> firstBeatOffsetSec in [0.35, 0.85]
    const trimStartSec = options?.randomLeadingTrim ? 0.15 + Math.random() * 0.5 : 0.4;
    const firstBeatOffsetSec = RAW_LEADING_SILENCE_SEC - trimStartSec;
    const tempoPct = Math.max(-8, Math.min(8, options?.initialTempoPct ?? 0));
    const logicalDurationSec = cached.buffer.duration - trimStartSec;
    const initHead = options?.startPlayheadSec ?? 0;

    this.decks[deck] = {
      trackId,
      spec,
      cached,
      trimStartSec,
      logicalDurationSec,
      firstBeatOffsetSec,
      transientZoom: this.extractTransientZoom(cached.buffer, trimStartSec),
      playheadSec: initHead,
      cuePointSec: initHead,
      tempoPct,
      pitchBendDir: 0,
      isPlaying: false,
      anchorAudioTime: 0,
      anchorPlayheadSec: initHead,
      effectiveRate: 1 + tempoPct / 100,
      source: null,
      auditionTimer: null,
      auditionSource: null,
    };

    return { firstBeatOffsetSec, bpm: spec.bpm };
  }

  private computeRate(state: DeckRuntime): number {
    const bend = state.pitchBendDir * 0.035;
    return Math.max(0.85, Math.min(1.15, 1 + state.tempoPct / 100 + bend));
  }

  private getDeckPlayhead(state: DeckRuntime, now: number): number {
    if (!state.isPlaying) return state.playheadSec;
    const elapsed = Math.max(0, now - state.anchorAudioTime);
    return Math.min(state.logicalDurationSec, state.anchorPlayheadSec + elapsed * state.effectiveRate);
  }

  private stopDeckSource(deck: DeckKey): void {
    const state = this.decks[deck];
    if (!state) return;
    if (state.auditionTimer !== null) {
      window.clearTimeout(state.auditionTimer);
      state.auditionTimer = null;
    }
    if (state.auditionSource) {
      try {
        state.auditionSource.stop();
        state.auditionSource.disconnect();
      } catch {
        // Already stopped
      }
      state.auditionSource = null;
    }
    if (state.source) {
      try {
        state.source.stop();
        state.source.disconnect();
      } catch {
        // Already stopped
      }
      state.source = null;
    }
    state.isPlaying = false;
  }

  public stopDemo(): void {
    this.demoSeq += 1;
    if (this.demoTimer !== null) {
      window.clearTimeout(this.demoTimer);
      this.demoTimer = null;
    }
    for (const s of this.demoSources) {
      try {
        s.stop();
        s.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.demoSources = [];
    if (this.demoGain) {
      try {
        this.demoGain.disconnect();
      } catch {
        // Already disconnected
      }
      this.demoGain = null;
    }
  }

  /**
   * Plays an isolated 4-bar real-audio "Correct vs Common Mistake" demonstration for Level 2 skills
   * (CURRICULUM.md §2 Step 2). Routes directly into safetyLimiter so it never contaminates
   * preLimiterSum RMS/clipping telemetry.
   */
  public async playDemoClip(
    skillId: 'DJ-2.1' | 'DJ-2.2' | 'DJ-2.3' | 'DJ-2.4' | 'DJ-2.5',
    variant: 'good' | 'bad' | 'bad_fast' | 'bad_slow',
    onDone?: () => void
  ): Promise<void> {
    this.stopAll();
    const mySeq = this.demoSeq;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const bufA = await this.renderTrack(DUAL_DECK_TRACKS['deck-pulse-124']);
    const bufB = await this.renderTrack(DUAL_DECK_TRACKS['deck-pulse-126']);
    if (mySeq !== this.demoSeq) return;

    const demoBus = ctx.createGain();
    demoBus.gain.value = 1.0;
    demoBus.connect(this.safetyLimiter!);
    this.demoGain = demoBus;

    const now = ctx.currentTime + 0.04;
    const barDurA = bufA.barDurationSec; // ~1.9355s (124 BPM)
    const barDurB = bufB.barDurationSec; // ~1.9048s (126 BPM)
    const totalDur = barDurA * 4;
    const matchRateB = 124 / 126; // exact 124.0 BPM on deck-pulse-126

    const spawn = (
      cached: CachedTrackBuffer,
      startTime: number,
      offsetRawSec: number,
      durationSec: number,
      rate: number,
      gainNode: GainNode
    ) => {
      const src = ctx.createBufferSource();
      src.buffer = cached.buffer;
      src.playbackRate.value = rate;
      src.connect(gainNode);
      src.start(startTime, Math.max(0, offsetRawSec), Math.max(0.1, durationSec));
      this.demoSources.push(src);
    };

    const gA = ctx.createGain();
    const gB = ctx.createGain();
    if (this.splitCue && skillId === 'DJ-2.2' && typeof ctx.createStereoPanner === 'function') {
      const panA = ctx.createStereoPanner();
      const panB = ctx.createStereoPanner();
      panA.pan.value = -1.0;
      panB.pan.value = 1.0;
      gA.connect(panA);
      gB.connect(panB);
      panA.connect(demoBus);
      panB.connect(demoBus);
    } else {
      gA.connect(demoBus);
      gB.connect(demoBus);
    }

    if (skillId === 'DJ-2.1') {
      // Bar 1: Deck A solo count-in (1-2-3-4); Bar 2 Beat 1: Deck B launches!
      gA.gain.setValueAtTime(0.75, now);
      gB.gain.setValueAtTime(0.78, now);
      spawn(bufA, now, bufA.rawFirstBeatSec, totalDur, 1.0, gA);
      // Good: Cue locked right on rawFirstBeatSec. Bad: Cue stuck 500ms early in leading silence!
      const bOffset = variant === 'good' ? bufB.rawFirstBeatSec : bufB.rawFirstBeatSec - 0.5;
      spawn(bufB, now + barDurA, bOffset, totalDur - barDurA, matchRateB, gB);
    } else if (skillId === 'DJ-2.2') {
      // 3-way anchor: Good (124 vs 124), Bad Fast (129 vs 124 rushing), Bad Slow (119 vs 124 dragging)
      gA.gain.setValueAtTime(0.72, now);
      gB.gain.setValueAtTime(0.72, now);
      spawn(bufA, now, bufA.rawFirstBeatSec + barDurA * 2, totalDur, 1.0, gA);
      const bRate =
        variant === 'good'
          ? matchRateB
          : variant === 'bad_slow'
            ? 119 / 126
            : 129 / 126;
      spawn(bufB, now, bufB.rawFirstBeatSec + barDurB * 2, totalDur, bRate, gB);
    } else if (skillId === 'DJ-2.3') {
      // Good: exact 0.0ms phase lock. Bad: true 85ms constant flam/horse-gallop double beat!
      gA.gain.setValueAtTime(0.72, now);
      gB.gain.setValueAtTime(0.72, now);
      spawn(bufA, now, bufA.rawFirstBeatSec + barDurA * 2, totalDur, 1.0, gA);
      const phaseLag = variant === 'good' ? 0 : 0.085;
      spawn(bufB, now + phaseLag, bufB.rawFirstBeatSec + barDurB * 2, totalDur - phaseLag, matchRateB, gB);
    } else if (skillId === 'DJ-2.4') {
      // Good: smooth 4-bar handoff A->B at exact 0.0ms phase lock. Bad: double full-boom then abrupt hard cut!
      if (variant === 'good') {
        gA.gain.setValueAtTime(0.85, now);
        gA.gain.linearRampToValueAtTime(0.01, now + totalDur);
        gB.gain.setValueAtTime(0.01, now);
        gB.gain.linearRampToValueAtTime(0.85, now + totalDur);
      } else {
        gA.gain.setValueAtTime(0.95, now);
        gA.gain.setValueAtTime(0.95, now + barDurA * 2 - 0.02);
        gA.gain.linearRampToValueAtTime(0.0, now + barDurA * 2);
        gB.gain.setValueAtTime(0.95, now);
      }
      spawn(bufA, now, bufA.rawFirstBeatSec + barDurA * 2, totalDur, 1.0, gA);
      spawn(bufB, now, bufB.rawFirstBeatSec + barDurB * 2, totalDur, matchRateB, gB);
    } else {
      // DJ-2.5: Full mix good (Bar 1 solo A -> Beat 1 launch B -> smooth blend) vs bad (late + wrong speed)
      if (variant === 'good') {
        gA.gain.setValueAtTime(0.85, now);
        gA.gain.setValueAtTime(0.85, now + barDurA);
        gA.gain.linearRampToValueAtTime(0.01, now + totalDur);
        gB.gain.setValueAtTime(0.01, now);
        gB.gain.setValueAtTime(0.35, now + barDurA);
        gB.gain.linearRampToValueAtTime(0.85, now + totalDur);
        spawn(bufA, now, bufA.rawFirstBeatSec + barDurA * 2, totalDur, 1.0, gA);
        spawn(bufB, now + barDurA, bufB.rawFirstBeatSec, totalDur - barDurA, matchRateB, gB);
      } else {
        gA.gain.setValueAtTime(0.88, now);
        gB.gain.setValueAtTime(0.88, now + barDurA + 0.18);
        spawn(bufA, now, bufA.rawFirstBeatSec + barDurA * 2, totalDur, 1.0, gA);
        spawn(bufB, now + barDurA + 0.18, bufB.rawFirstBeatSec, totalDur - barDurA - 0.18, 129 / 126, gB);
      }
    }

    this.demoTimer = window.setTimeout(() => {
      this.stopDemo();
      onDone?.();
    }, Math.round((totalDur + 0.15) * 1000));
  }

  public stopAll(): void {
    this.stopDemo();
    this.stopDeckSource('A');
    this.stopDeckSource('B');
    this.prepAuditionB = false;
    this.applyMixerGains();
  }

  public resetClipCounter(): void {
    this.clipCount = 0;
    this.lastClipMs = 0;
    this.isClippingNow = false;
  }

  public playDeck(deck: DeckKey): void {
    const ctx = this.ensureContext();
    const state = this.decks[deck];
    if (!state || state.isPlaying) return;
    this.stopDeckSource(deck);

    const src = ctx.createBufferSource();
    src.buffer = state.cached.buffer;
    state.effectiveRate = this.computeRate(state);
    src.playbackRate.value = state.effectiveRate;

    const targetGain = deck === 'A' ? this.gainNodeA! : this.gainNodeB!;
    src.connect(targetGain);
    if (deck === 'B') {
      src.connect(this.prepAuditionGainB!);
    }

    const offsetRaw = Math.max(0, Math.min(state.cached.buffer.duration - 0.05, state.trimStartSec + state.playheadSec));
    const now = ctx.currentTime + 0.004;
    src.start(now, offsetRaw);
    state.source = src;
    state.isPlaying = true;
    state.anchorAudioTime = now;
    state.anchorPlayheadSec = state.playheadSec;

    src.onended = () => {
      if (state.source === src) {
        state.isPlaying = false;
        state.source = null;
      }
    };
  }

  public pauseDeck(deck: DeckKey): void {
    const ctx = this.ensureContext();
    const state = this.decks[deck];
    if (!state || !state.isPlaying) return;
    state.playheadSec = this.getDeckPlayhead(state, ctx.currentTime);
    this.stopDeckSource(deck);
  }

  private auditionPausedSlice(deck: DeckKey, durationSec = 0.1): void {
    const ctx = this.ensureContext();
    const state = this.decks[deck];
    if (!state || state.isPlaying) return;
    this.stopDeckSource(deck);
    const aud = ctx.createBufferSource();
    aud.buffer = state.cached.buffer;
    aud.playbackRate.value = 1.0;
    aud.connect(this.safetyLimiter!);
    const rawPos = Math.max(0, Math.min(state.cached.buffer.duration - 0.12, state.trimStartSec + state.playheadSec));
    aud.start(ctx.currentTime, rawPos, durationSec);
    state.auditionSource = aud;
    state.auditionTimer = window.setTimeout(() => {
      state.auditionSource = null;
      state.auditionTimer = null;
    }, Math.round(durationSec * 1000) + 25);
  }

  public triggerCue(deck: DeckKey): number {
    const state = this.decks[deck];
    if (!state) return 0;

    if (state.isPlaying) {
      this.stopDeckSource(deck);
      state.playheadSec = state.cuePointSec;
      return state.cuePointSec;
    }

    // Paused: explicitly lock Cue at current playhead and audition a crisp 110ms slice!
    state.cuePointSec = state.playheadSec;
    this.auditionPausedSlice(deck, 0.11);
    return state.cuePointSec;
  }

  public scrubPausedPlayhead(deck: DeckKey, deltaSec: number): number {
    const state = this.decks[deck];
    if (!state || state.isPlaying) return state?.playheadSec ?? 0;
    state.playheadSec = Math.max(0, Math.min(state.logicalDurationSec - 0.2, state.playheadSec + deltaSec));
    this.auditionPausedSlice(deck, 0.09);
    return state.playheadSec;
  }

  public seekAndAuditionPausedPlayhead(deck: DeckKey, targetSec: number, audition = true): number {
    const state = this.decks[deck];
    if (!state || state.isPlaying) return state?.playheadSec ?? 0;
    state.playheadSec = Math.max(0, Math.min(state.logicalDurationSec - 0.2, targetSec));
    if (audition) {
      this.auditionPausedSlice(deck, 0.09);
    }
    return state.playheadSec;
  }

  public seekPausedPlayhead(deck: DeckKey, targetSec: number): number {
    const state = this.decks[deck];
    if (!state || state.isPlaying) return state?.playheadSec ?? 0;
    state.playheadSec = Math.max(0, Math.min(state.logicalDurationSec - 0.2, targetSec));
    state.cuePointSec = state.playheadSec;
    return state.playheadSec;
  }

  public setTempoPct(deck: DeckKey, pct: number): void {
    const ctx = this.ensureContext();
    const state = this.decks[deck];
    if (!state) return;
    const now = ctx.currentTime;
    if (state.isPlaying) {
      state.playheadSec = this.getDeckPlayhead(state, now);
      state.anchorAudioTime = now;
      state.anchorPlayheadSec = state.playheadSec;
    }
    state.tempoPct = Math.max(-8, Math.min(8, pct));
    state.effectiveRate = this.computeRate(state);
    if (state.source && state.isPlaying) {
      state.source.playbackRate.setValueAtTime(state.effectiveRate, now);
    }
  }

  public setPitchBend(deck: DeckKey, dir: -1 | 0 | 1): void {
    const ctx = this.ensureContext();
    const state = this.decks[deck];
    if (!state || state.pitchBendDir === dir) return;
    const now = ctx.currentTime;
    if (state.isPlaying) {
      state.playheadSec = this.getDeckPlayhead(state, now);
      state.anchorAudioTime = now;
      state.anchorPlayheadSec = state.playheadSec;
    }
    state.pitchBendDir = dir;
    state.effectiveRate = this.computeRate(state);
    if (state.source && state.isPlaying) {
      state.source.playbackRate.setValueAtTime(state.effectiveRate, now);
    }
  }

  public setChannelFader(deck: DeckKey, val: number): void {
    const clamped = Math.max(0, Math.min(1, val));
    if (deck === 'A') this.channelFaderA = clamped;
    else this.channelFaderB = clamped;
    this.applyMixerGains();
  }

  public setCrossfader(val: number): void {
    this.crossfader = Math.max(-1, Math.min(1, val));
    this.applyMixerGains();
  }

  public setCrossfaderCurve(curve: 'thru' | 'equal_power'): void {
    this.crossfaderCurve = curve;
    this.applyMixerGains();
  }

  public setListenRouting(mode: 'both' | 'A' | 'B'): void {
    this.listenRouting = mode;
    this.applyMixerGains();
  }

  public setSplitCue(enabled: boolean): void {
    this.splitCue = enabled;
    this.applyMixerGains();
  }

  public getSplitCue(): boolean {
    return this.splitCue;
  }

  public setPrepAuditionB(enabled: boolean): void {
    this.prepAuditionB = enabled;
    this.applyMixerGains();
  }

  /**
   * Re-aligns Deck B's beat-in-bar phase to match Deck A at 0.0ms WITHOUT modifying Deck B's tempoPct.
   * Used in DJ-2.2 (Period Correction) so learners can cleanly verify whether their adjusted BPM
   * still drifts apart or stays rock-solid locked (decoupling Tempo from residual Phase offset).
   */
  public alignPhaseToA(): void {
    const ctx = this.ensureContext();
    const stateA = this.decks.A;
    const stateB = this.decks.B;
    if (!stateA || !stateB) return;

    const wasPlayingB = stateB.isPlaying;
    const syncTime = ctx.currentTime + 0.005;
    const playheadA = stateA.isPlaying ? this.getDeckPlayhead(stateA, syncTime) : stateA.playheadSec;
    const playheadB = stateB.isPlaying ? this.getDeckPlayhead(stateB, syncTime) : stateB.playheadSec;

    const beatsA = (playheadA - stateA.firstBeatOffsetSec) / stateA.cached.beatDurationSec;
    const beatInBarPhase = ((beatsA % 4) + 4) % 4;
    const rawBarB = Math.floor((playheadB - stateB.firstBeatOffsetSec) / stateB.cached.barDurationSec);
    // Keep Deck B in the clean Intro/Groove region (Bars 0..16) so it never runs out of track during practice
    const targetBarB = Math.max(0, Math.min(16, rawBarB < 0 ? 0 : rawBarB));
    const targetPlayheadB = Math.max(
      0,
      Math.min(
        stateB.logicalDurationSec - 1,
        stateB.firstBeatOffsetSec + targetBarB * stateB.cached.barDurationSec + beatInBarPhase * stateB.cached.beatDurationSec
      )
    );

    if (!wasPlayingB) {
      stateB.playheadSec = targetPlayheadB;
      return;
    }

    this.stopDeckSource('B');
    const src = ctx.createBufferSource();
    src.buffer = stateB.cached.buffer;
    stateB.effectiveRate = this.computeRate(stateB);
    src.playbackRate.value = stateB.effectiveRate;
    src.connect(this.gainNodeB!);
    src.connect(this.prepAuditionGainB!);

    const offsetRaw = Math.max(
      0,
      Math.min(stateB.cached.buffer.duration - 0.05, stateB.trimStartSec + targetPlayheadB)
    );
    src.start(syncTime, offsetRaw);
    stateB.source = src;
    stateB.isPlaying = true;
    stateB.playheadSec = targetPlayheadB;
    stateB.anchorAudioTime = syncTime;
    stateB.anchorPlayheadSec = targetPlayheadB;

    src.onended = () => {
      if (stateB.source === src) {
        stateB.isPlaying = false;
        stateB.source = null;
      }
    };
  }

  private getEffectiveGains(): { gainA: number; gainB: number } {
    let xA = 1;
    let xB = 1;
    if (this.crossfaderCurve === 'equal_power') {
      // Real DJ equal-power crossfader curve: -1 => (1,0), 0 => (0.707,0.707), +1 => (0,1)
      const theta = ((this.crossfader + 1) / 2) * (Math.PI / 2);
      xA = Math.cos(theta);
      xB = Math.sin(theta);
    } else {
      // THRU / full-center curve for Channel Fader transitions: at XF=0 both channels pass 100%
      xA = this.crossfader <= 0 ? 1 : 1 - this.crossfader;
      xB = this.crossfader >= 0 ? 1 : 1 + this.crossfader;
    }
    return {
      gainA: this.channelFaderA * xA,
      gainB: this.channelFaderB * xB,
    };
  }

  private applyMixerGains(): void {
    if (!this.ctx || !this.gainNodeA || !this.gainNodeB || !this.prepAuditionGainB) return;
    const { gainA, gainB } = this.getEffectiveGains();
    const outA = this.listenRouting === 'B' ? 0 : gainA;
    const outB = this.listenRouting === 'A' ? 0 : this.prepAuditionB ? 0 : gainB;
    const now = this.ctx.currentTime;
    this.gainNodeA.gain.setTargetAtTime(outA, now, 0.01);
    this.gainNodeB.gain.setTargetAtTime(outB, now, 0.01);
    this.prepAuditionGainB.gain.setTargetAtTime(this.prepAuditionB ? 0.72 : 0, now, 0.01);

    const useSplit = this.splitCue && Boolean(this.pannerA && this.pannerB);
    if (this.monoOutGain && this.splitOutGain) {
      this.monoOutGain.gain.setTargetAtTime(useSplit ? 0.0 : 1.0, now, 0.012);
      this.splitOutGain.gain.setTargetAtTime(useSplit ? 1.0 : 0.0, now, 0.012);
    }
  }

  private buildDeckTelemetry(deck: DeckKey, now: number): DeckTelemetry {
    const state = this.decks[deck];
    if (!state) {
      return {
        playheadSec: 0,
        logicalDurationSec: 1,
        firstBeatOffsetSec: 0.5,
        cuePointSec: 0.5,
        bpmBase: 124,
        bpmEffective: 124,
        tempoPct: 0,
        pitchBendDir: 0,
        isPlaying: false,
        barNumber: 1,
        beatInBar: 1,
        waveformBuckets: new Float32Array(600),
        transientZoom: new Float32Array(300),
      };
    }
    const playheadSec = this.getDeckPlayhead(state, now);
    const beatDur = state.cached.beatDurationSec;
    const relBeats = (playheadSec - state.firstBeatOffsetSec) / beatDur;
    const beatFloor = Math.max(0, Math.floor(relBeats));
    return {
      playheadSec,
      logicalDurationSec: state.logicalDurationSec,
      firstBeatOffsetSec: state.firstBeatOffsetSec,
      cuePointSec: state.cuePointSec,
      bpmBase: state.spec.bpm,
      bpmEffective: Math.round(state.spec.bpm * (1 + state.tempoPct / 100) * 100) / 100,
      tempoPct: state.tempoPct,
      pitchBendDir: state.pitchBendDir,
      isPlaying: state.isPlaying,
      barNumber: Math.floor(beatFloor / 4) + 1,
      beatInBar: (beatFloor % 4) + 1,
      waveformBuckets: state.cached.waveformBuckets,
      transientZoom: state.transientZoom,
    };
  }

  public getSnapshot(): DualDeckSnapshot {
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const A = this.buildDeckTelemetry('A', now);
    const B = this.buildDeckTelemetry('B', now);
    const { gainA, gainB } = this.getEffectiveGains();

    // Pre-limiter peak & RMS metering
    let peakLinear = 0;
    let sumSq = 0;
    if (this.analyser) {
      this.analyser.getFloatTimeDomainData(this.timeDomainBuf);
      for (let i = 0; i < this.timeDomainBuf.length; i++) {
        const v = this.timeDomainBuf[i];
        const a = Math.abs(v);
        if (a > peakLinear) peakLinear = a;
        sumSq += v * v;
      }
    }
    const rmsLinear = Math.sqrt(sumSq / this.timeDomainBuf.length);
    const nowMs = Date.now();
    this.isClippingNow = peakLinear >= CLIP_THRESHOLD_LINEAR;
    if (this.isClippingNow && nowMs - this.lastClipMs > 150) {
      this.clipCount++;
      this.lastClipMs = nowMs;
    }

    // Acoustic phase error of B relative to A's beat grid (wrapped to [-halfBeatMs, +halfBeatMs])
    let phaseErrorMs = 0;
    if (this.decks.A && this.decks.B) {
      const beatA = this.decks.A.cached.beatDurationSec;
      const beatB = this.decks.B.cached.beatDurationSec;
      const fracA = (((A.playheadSec - A.firstBeatOffsetSec) / beatA) % 1 + 1) % 1;
      const fracB = (((B.playheadSec - B.firstBeatOffsetSec) / beatB) % 1 + 1) % 1;
      let diffFrac = fracB - fracA;
      if (diffFrac > 0.5) diffFrac -= 1;
      if (diffFrac < -0.5) diffFrac += 1;
      // Positive => B is further ahead in the beat (hits earlier than A) -> needs Nudge (-)
      phaseErrorMs = Math.round(diffFrac * (beatA / (this.decks.A.effectiveRate || 1)) * 1000 * 10) / 10;
    }

    return {
      audioTime: now,
      A,
      B,
      crossfader: this.crossfader,
      channelFaderA: this.channelFaderA,
      channelFaderB: this.channelFaderB,
      effectiveGainA: gainA,
      effectiveGainB: gainB,
      prepAuditionB: this.prepAuditionB,
      phaseErrorMs,
      peakLinear,
      peakDb: linearToDb(peakLinear),
      rmsDb: linearToDb(rmsLinear),
      clipCount: this.clipCount,
      isClippingNow: this.isClippingNow,
    };
  }
}

export const dualDeckEngine = new DualDeckEngine();
