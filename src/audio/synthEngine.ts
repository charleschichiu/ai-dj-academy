import type { EarJudgeQuestion, StemMix, TrackId } from '../types';
import { TRACK_CATALOG } from '../data/curriculumBank';

/**
 * Deterministic Web Audio API 1.1 Synthesis & Lookahead Scheduler.
 * Iron rules:
 * 1. NEVER calls navigator.mediaDevices.getUserMedia (prevents macOS Bluetooth Beats HFP downgrade).
 * 2. All rhythm scheduling strictly uses AudioContext.currentTime (25ms lookahead, 100ms window).
 * 3. Every playback session routes through its own isolated sessionGain so stopAll() cleanly silences
 *    all pre-scheduled future nodes immediately (zero ghost audio bleed).
 * 4. Launch-the-Drop triggers unquantized at exact user action audioTime (no auto-snap cheating).
 */
export interface PlaybackHandle {
  stop: () => void;
  getBeatAudioTimes: () => number[];
  getDownbeatAudioTimes: () => number[];
  getStartAudioTime: () => number;
  getBpm: () => number;
  setStems: (mix: Partial<StemMix>) => void;
  triggerUnquantizedDrop: () => number;
}

export interface StepVisualCallbackInfo {
  stepIndex: number;
  beatInBar: number; // 1..4
  barIndex: number; // 1..N
  isDownbeat: boolean;
  isBeat: boolean;
  audioTime: number;
}

class StudioSynthEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private saturationCurve: Float32Array<ArrayBuffer> | null = null;
  private activeStopFn: (() => void) | null = null;
  private volume = 0.78;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -2.0;
      this.limiter.knee.value = 6;
      this.limiter.ratio.value = 10;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.12;

      this.masterGain.connect(this.limiter);
      this.limiter.connect(this.ctx.destination);

      this.noiseBuffer = this.createWhiteNoiseBuffer(this.ctx);
      this.saturationCurve = this.createSoftClipCurve();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private createSessionBus(ctx: AudioContext): { bus: GainNode; silence: () => void } {
    const bus = ctx.createGain();
    bus.gain.value = 1.0;
    bus.connect(this.masterGain!);
    let disconnected = false;
    const silence = () => {
      if (disconnected) return;
      disconnected = true;
      const now = ctx.currentTime;
      try {
        bus.gain.cancelScheduledValues(now);
        bus.gain.setValueAtTime(bus.gain.value, now);
        bus.gain.linearRampToValueAtTime(0.0001, now + 0.015);
        window.setTimeout(() => {
          try {
            bus.disconnect();
          } catch {
            // Already disconnected
          }
        }, 30);
      } catch {
        try {
          bus.disconnect();
        } catch {
          // Ignore
        }
      }
    };
    return { bus, silence };
  }

  public async unlock(): Promise<AudioContext> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return ctx;
  }

  public setMasterVolume(val: number): void {
    this.volume = Math.max(0.05, Math.min(1, val));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  public getMasterVolume(): number {
    return this.volume;
  }

  public getPassiveLatencyInfo(): { baseLatencyMs: number; outputLatencyMs: number } {
    const ctx = this.ensureContext();
    const base = (ctx.baseLatency ?? 0) * 1000;
    const out = ((ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0) * 1000;
    return {
      baseLatencyMs: Math.round(base * 10) / 10,
      outputLatencyMs: Math.round(out * 10) / 10,
    };
  }

  /**
   * Maps a DOM event timestamp (performance.now() clock) to the AudioContext output clock,
   * with a sanity bound against synthetic/clock-skewed event timestamps.
   */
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
    const base = ctx.baseLatency ?? 0;
    const out = (ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0;
    return ctx.currentTime - base - out;
  }

  public stopAll(): void {
    if (this.activeStopFn) {
      this.activeStopFn();
      this.activeStopFn = null;
    }
  }

  public triggerEnsembleRimshot(gainLevel = 0.55): number {
    const ctx = this.ensureContext();
    const now = ctx.currentTime + 0.002;
    this.scheduleRimshot(ctx, this.masterGain!, now, gainLevel);
    return now;
  }

  private createWhiteNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 1.0);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private createSoftClipCurve(): Float32Array<ArrayBuffer> {
    const n = 512;
    const buf = new ArrayBuffer(n * 4);
    const curve = new Float32Array(buf);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = Math.tanh(x * 1.9);
    }
    return curve;
  }

  // ==================== DSP Drum & Synth Voices (Routed to Session Bus) ====================

  private scheduleKick(ctx: AudioContext, out: AudioNode, time: number, accent = 1.0, heavyTechno = false): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    if (this.saturationCurve) {
      shaper.curve = this.saturationCurve;
    }

    osc.type = 'sine';
    const startFreq = heavyTechno ? 158 : 138;
    const endFreq = heavyTechno ? 44 : 49;
    osc.frequency.setValueAtTime(startFreq, time);
    osc.frequency.exponentialRampToValueAtTime(endFreq, time + 0.055);
    osc.frequency.exponentialRampToValueAtTime(34, time + (heavyTechno ? 0.24 : 0.19));

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(0.95 * accent, time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.001, time + (heavyTechno ? 0.26 : 0.21));

    osc.connect(shaper);
    shaper.connect(gain);
    gain.connect(out);
    osc.start(time);
    osc.stop(time + 0.29);

    if (this.noiseBuffer) {
      const click = ctx.createBufferSource();
      click.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2400;
      bp.Q.value = 2.0;
      const cGain = ctx.createGain();
      cGain.gain.setValueAtTime(0.24 * accent, time);
      cGain.gain.exponentialRampToValueAtTime(0.001, time + 0.009);
      click.connect(bp);
      bp.connect(cGain);
      cGain.connect(out);
      click.start(time);
      click.stop(time + 0.014);
    }
  }

  private scheduleSnare(ctx: AudioContext, out: AudioNode, time: number, gainLevel = 0.55, tightDnb = false): void {
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(tightDnb ? 225 : 190, time);
    osc.frequency.exponentialRampToValueAtTime(tightDnb ? 135 : 115, time + 0.06);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(gainLevel * 0.55, time);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, time + (tightDnb ? 0.08 : 0.11));
    osc.connect(bodyGain);
    bodyGain.connect(out);
    osc.start(time);
    osc.stop(time + 0.13);

    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = tightDnb ? 1700 : 1250;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(gainLevel * 0.65, time);
      nGain.gain.exponentialRampToValueAtTime(0.001, time + (tightDnb ? 0.11 : 0.15));
      noise.connect(hp);
      hp.connect(nGain);
      nGain.connect(out);
      noise.start(time);
      noise.stop(time + 0.17);
    }
  }

  private scheduleHat(ctx: AudioContext, out: AudioNode, time: number, open = false, gainLevel = 0.22): void {
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = open ? 6500 : 8200;
    const gain = ctx.createGain();
    const dur = open ? 0.14 : 0.032;
    gain.gain.setValueAtTime(gainLevel, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);
    src.connect(hp);
    hp.connect(gain);
    gain.connect(out);
    src.start(time);
    src.stop(time + dur + 0.01);
  }

  private scheduleRimshot(ctx: AudioContext, out: AudioNode, time: number, gainLevel = 0.58): void {
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1680, time);
    osc.frequency.exponentialRampToValueAtTime(480, time + 0.016);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainLevel * 0.72, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.032);
    osc.connect(g);
    g.connect(out);
    osc.start(time);
    osc.stop(time + 0.04);

    if (this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1850;
      bp.Q.value = 3.2;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(gainLevel * 0.48, time);
      ng.gain.exponentialRampToValueAtTime(0.001, time + 0.022);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      src.start(time);
      src.stop(time + 0.03);
    }
  }

  private scheduleDownbeatAccent(ctx: AudioContext, out: AudioNode, time: number): void {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, time);
    osc.frequency.exponentialRampToValueAtTime(660, time + 0.06);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.28, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.09);
    osc.connect(g);
    g.connect(out);
    osc.start(time);
    osc.stop(time + 0.1);
  }

  private scheduleBassNote(
    ctx: AudioContext,
    out: AudioNode,
    time: number,
    freq: number,
    duration: number,
    reese = false,
    gainLevel = 0.42
  ): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = reese ? 4.2 : 2.6;
    filter.frequency.setValueAtTime(reese ? 520 : 420, time);
    filter.frequency.exponentialRampToValueAtTime(reese ? 190 : 140, time + Math.max(0.08, duration * 0.85));

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, time);
    env.gain.linearRampToValueAtTime(gainLevel, time + 0.008);
    env.gain.setValueAtTime(gainLevel * 0.88, time + Math.max(0.02, duration - 0.035));
    env.gain.exponentialRampToValueAtTime(0.001, time + duration);

    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(freq, time);

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq, time);
    const subGain = ctx.createGain();
    subGain.gain.value = 0.65;

    osc1.connect(filter);
    sub.connect(subGain);
    subGain.connect(env);
    filter.connect(env);
    env.connect(out);

    osc1.start(time);
    sub.start(time);
    osc1.stop(time + duration + 0.02);
    sub.stop(time + duration + 0.02);

    if (reese) {
      const osc2 = ctx.createOscillator();
      osc2.type = 'sawtooth';
      osc2.frequency.setValueAtTime(freq * 1.006, time);
      osc2.connect(filter);
      osc2.start(time);
      osc2.stop(time + duration + 0.02);
    }
  }

  private scheduleMinorStab(
    ctx: AudioContext,
    out: AudioNode,
    time: number,
    rootFreq = 174.61,
    duration = 0.24,
    gainLevel = 0.2
  ): void {
    const ratios = [1, 1.1892, 1.4983];
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 3.5;
    filter.frequency.setValueAtTime(2200, time);
    filter.frequency.exponentialRampToValueAtTime(340, time + duration);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, time);
    env.gain.linearRampToValueAtTime(gainLevel, time + 0.005);
    env.gain.exponentialRampToValueAtTime(0.001, time + duration);

    filter.connect(env);
    env.connect(out);

    for (const r of ratios) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(rootFreq * r, time);
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + duration + 0.02);
    }
  }

  private scheduleCrash(ctx: AudioContext, out: AudioNode, time: number, gainLevel = 0.26): void {
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 3800;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainLevel, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.65);
    src.connect(hp);
    hp.connect(g);
    g.connect(out);
    src.start(time);
    src.stop(time + 0.68);
  }

  // ==================== Calibration Player ====================

  public startCalibrationClick(
    totalBeats: number,
    bpm: number,
    onVisualBeat: (beatIdx: number) => void,
    onComplete: (beatAudioTimes: number[]) => void
  ): PlaybackHandle {
    this.stopAll();
    const ctx = this.ensureContext();
    const { bus, silence } = this.createSessionBus(ctx);
    const secPerBeat = 60 / bpm;
    const startAudioTime = ctx.currentTime + 0.18;
    const beatAudioTimes: number[] = [];
    let nextBeat = 0;
    let stopped = false;
    const timers: number[] = [];

    const tick = () => {
      if (stopped) return;
      while (nextBeat < totalBeats && startAudioTime + nextBeat * secPerBeat < ctx.currentTime + 0.12) {
        const t = startAudioTime + nextBeat * secPerBeat;
        beatAudioTimes.push(t);
        const idx = nextBeat;
        this.scheduleRimshot(ctx, bus, t, idx % 4 === 0 ? 0.72 : 0.48);
        const delayMs = Math.max(0, (t - ctx.currentTime) * 1000);
        timers.push(window.setTimeout(() => !stopped && onVisualBeat(idx), delayMs));
        nextBeat++;
      }

      if (nextBeat >= totalBeats) {
        const endDelayMs = Math.max(0, (startAudioTime + totalBeats * secPerBeat - ctx.currentTime + 0.25) * 1000);
        timers.push(
          window.setTimeout(() => {
            if (!stopped) {
              stopped = true;
              silence();
              onComplete([...beatAudioTimes]);
            }
          }, endDelayMs)
        );
        window.clearInterval(intervalId);
      }
    };

    const intervalId = window.setInterval(tick, 25);
    tick();

    const stop = () => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(intervalId);
      timers.forEach((id) => window.clearTimeout(id));
      silence();
    };

    this.activeStopFn = stop;
    return {
      stop,
      getBeatAudioTimes: () => [...beatAudioTimes],
      getDownbeatAudioTimes: () => beatAudioTimes.filter((_, i) => i % 4 === 0),
      getStartAudioTime: () => startAudioTime,
      getBpm: () => bpm,
      setStems: () => {},
      triggerUnquantizedDrop: () => ctx.currentTime,
    };
  }

  // ==================== Main Track & Drop-In Player ====================

  public startTrack(options: {
    trackId: TrackId;
    bpmOverride?: number;
    bars: number;
    stems?: Partial<StemMix>;
    hiHatDenseOverride?: boolean;
    onVisualStep?: (info: StepVisualCallbackInfo) => void;
    onComplete?: (beatAudioTimes: number[], downbeatAudioTimes: number[]) => void;
  }): PlaybackHandle & { sessionBus: GainNode } {
    this.stopAll();
    const ctx = this.ensureContext();
    const { bus, silence } = this.createSessionBus(ctx);
    const spec = TRACK_CATALOG[options.trackId];
    const bpm = options.bpmOverride ?? spec.bpm;
    const secPerStep = 60 / bpm / 4;
    const totalSteps = options.bars * 16;
    const startAudioTime = ctx.currentTime + 0.16;

    const stems: StemMix = {
      kick: true,
      snare: true,
      hat: true,
      bass: true,
      stab: true,
      downbeatAccent: false,
      ...options.stems,
    };

    const beatAudioTimes: number[] = [];
    const downbeatAudioTimes: number[] = [];
    let nextStep = 0;
    let stopped = false;
    const timers: number[] = [];

    const scheduleStep = (stepIdx: number, t: number) => {
      const stepInBar = stepIdx % 16;
      const barIdx = Math.floor(stepIdx / 16);
      const isBeat = stepInBar % 4 === 0;
      const isDownbeat = stepInBar === 0;

      if (isBeat) beatAudioTimes.push(t);
      if (isDownbeat) downbeatAudioTimes.push(t);

      if (stems.downbeatAccent && isDownbeat) {
        this.scheduleDownbeatAccent(ctx, bus, t);
      }

      if (spec.style === 'dnb_2step') {
        if (stems.kick && (stepInBar === 0 || stepInBar === 10)) {
          this.scheduleKick(ctx, bus, t, stepInBar === 0 ? 1.0 : 0.85, false);
        }
        if (stems.snare) {
          if (stepInBar === 4 || stepInBar === 12) {
            this.scheduleSnare(ctx, bus, t, 0.72, true);
          } else if (stepInBar === 7 || stepInBar === 9 || stepInBar === 15) {
            this.scheduleSnare(ctx, bus, t, 0.2, true);
          }
        }
        if (stems.hat) {
          if (options.hiHatDenseOverride || stepInBar % 2 === 0) {
            this.scheduleHat(ctx, bus, t, stepInBar === 6 || stepInBar === 14, stepInBar % 4 === 2 ? 0.22 : 0.13);
          }
        }
        if (stems.bass) {
          if (stepInBar === 0) {
            const freq = barIdx % 4 === 3 ? 51.91 : 43.65;
            this.scheduleBassNote(ctx, bus, t, freq, secPerStep * 7.5, true, 0.44);
          } else if (stepInBar === 10) {
            this.scheduleBassNote(ctx, bus, t, 49.0, secPerStep * 5.2, true, 0.38);
          }
        }
        if (stems.stab && isDownbeat && barIdx % 2 === 0) {
          this.scheduleMinorStab(ctx, bus, t, 174.61, 0.22, 0.16);
        }
      } else if (spec.style === 'techno') {
        if (stems.kick && isBeat) {
          this.scheduleKick(ctx, bus, t, isDownbeat ? 1.0 : 0.92, true);
        }
        if (stems.snare && (stepInBar === 4 || stepInBar === 12)) {
          this.scheduleSnare(ctx, bus, t, 0.32, false);
        }
        if (stems.hat) {
          if (stepInBar % 4 === 2) {
            this.scheduleHat(ctx, bus, t, true, 0.24);
          } else if (options.hiHatDenseOverride || stepInBar % 2 === 1) {
            this.scheduleHat(ctx, bus, t, false, options.hiHatDenseOverride ? 0.2 : 0.11);
          }
        }
        if (stems.bass) {
          const technoNotes = [43.65, 43.65, 51.91, 43.65];
          if (stepInBar % 2 === 1 || stepInBar === 0) {
            const note = technoNotes[Math.floor(stepInBar / 4)];
            this.scheduleBassNote(ctx, bus, t, note, secPerStep * 1.4, false, stepInBar === 0 ? 0.36 : 0.32);
          }
        }
        if (stems.stab && (stepInBar === 0 || (barIdx % 2 === 1 && stepInBar === 6))) {
          this.scheduleMinorStab(ctx, bus, t, 174.61, 0.2, 0.17);
        }
      } else if (spec.style === 'minimal_corrective') {
        if (stems.kick && isBeat) {
          this.scheduleKick(ctx, bus, t, isDownbeat ? 1.05 : 0.82, false);
        }
        if (stems.snare && (stepInBar === 4 || stepInBar === 12)) {
          this.scheduleSnare(ctx, bus, t, 0.35, false);
        }
        if (stems.hat && stepInBar % 4 === 2) {
          this.scheduleHat(ctx, bus, t, false, 0.15);
        }
        if (stems.bass && isDownbeat) {
          this.scheduleBassNote(ctx, bus, t, 43.65, secPerStep * 3.5, false, 0.35);
        }
      } else {
        if (stems.kick && isBeat) {
          this.scheduleKick(ctx, bus, t, isDownbeat ? 1.0 : 0.9, false);
        }
        if (stems.snare && (stepInBar === 4 || stepInBar === 12)) {
          this.scheduleSnare(ctx, bus, t, 0.42, false);
        }
        if (stems.hat) {
          if (stepInBar % 4 === 2) {
            this.scheduleHat(ctx, bus, t, true, 0.21);
          } else if (options.hiHatDenseOverride) {
            this.scheduleHat(ctx, bus, t, false, 0.2);
          } else if (stepInBar % 2 === 1) {
            this.scheduleHat(ctx, bus, t, false, 0.09);
          }
        }
        if (stems.bass && (stepInBar === 0 || stepInBar === 6 || stepInBar === 10 || stepInBar === 14)) {
          const note = barIdx % 4 === 3 && stepInBar >= 10 ? 51.91 : 43.65;
          this.scheduleBassNote(ctx, bus, t, note, secPerStep * 2.2, false, 0.36);
        }
        if (stems.stab && isDownbeat && barIdx % 2 === 0) {
          this.scheduleMinorStab(ctx, bus, t, 174.61, 0.28, 0.18);
        }
      }
    };

    const tick = () => {
      if (stopped) return;
      while (nextStep < totalSteps && startAudioTime + nextStep * secPerStep < ctx.currentTime + 0.1) {
        const t = startAudioTime + nextStep * secPerStep;
        const sIdx = nextStep;
        scheduleStep(sIdx, t);

        if (options.onVisualStep && sIdx % 4 === 0) {
          const delayMs = Math.max(0, (t - ctx.currentTime) * 1000);
          timers.push(
            window.setTimeout(() => {
              if (!stopped) {
                options.onVisualStep!({
                  stepIndex: sIdx,
                  beatInBar: ((sIdx / 4) % 4) + 1,
                  barIndex: Math.floor(sIdx / 16) + 1,
                  isDownbeat: sIdx % 16 === 0,
                  isBeat: true,
                  audioTime: t,
                });
              }
            }, delayMs)
          );
        }
        nextStep++;
      }

      if (nextStep >= totalSteps) {
        const finishMs = Math.max(0, (startAudioTime + totalSteps * secPerStep - ctx.currentTime + 0.2) * 1000);
        timers.push(
          window.setTimeout(() => {
            if (!stopped) {
              stopped = true;
              silence();
              options.onComplete?.([...beatAudioTimes], [...downbeatAudioTimes]);
            }
          }, finishMs)
        );
        window.clearInterval(intervalId);
      }
    };

    const intervalId = window.setInterval(tick, 25);
    tick();

    const stop = () => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(intervalId);
      timers.forEach((id) => window.clearTimeout(id));
      silence();
    };

    /**
     * UNQUANTIZED Launch-the-Drop for DJ-1.2, routed into the isolated sessionBus
     * so stopAll() silences any active drop instantly with zero ghost bleed.
     */
    const triggerUnquantizedDrop = (): number => {
      const now = ctx.currentTime + 0.004;
      const isDnb = spec.style === 'dnb_2step';
      this.scheduleCrash(ctx, bus, now, 0.3);
      if (isDnb) {
        this.scheduleBassNote(ctx, bus, now, 43.65, secPerStep * 7.5, true, 0.52);
        this.scheduleBassNote(ctx, bus, now + secPerStep * 8, 51.91, secPerStep * 3.5, true, 0.48);
        this.scheduleBassNote(ctx, bus, now + secPerStep * 12, 49.0, secPerStep * 3.5, true, 0.46);
        this.scheduleMinorStab(ctx, bus, now, 174.61, 0.28, 0.24);
      } else {
        for (let i = 0; i < 8; i++) {
          const note = i === 5 ? 51.91 : 43.65;
          this.scheduleBassNote(ctx, bus, now + i * secPerStep * 2, note, secPerStep * 1.65, true, 0.46);
        }
        this.scheduleMinorStab(ctx, bus, now, 174.61, 0.3, 0.24);
        this.scheduleMinorStab(ctx, bus, now + secPerStep * 6, 174.61, 0.22, 0.18);
      }
      return now;
    };

    this.activeStopFn = stop;
    return {
      stop,
      sessionBus: bus,
      getBeatAudioTimes: () => [...beatAudioTimes],
      getDownbeatAudioTimes: () => [...downbeatAudioTimes],
      getStartAudioTime: () => startAudioTime,
      getBpm: () => bpm,
      setStems: (mix: Partial<StemMix>) => Object.assign(stems, mix),
      triggerUnquantizedDrop,
    };
  }

  // ==================== Step 2 Right vs Wrong & Ear Judge Clips (Isolated Session Bus) ====================

  public playDemoClip(
    mode: 'steady_good' | 'steady_rush' | 'drop_good' | 'drop_clash',
    trackId: TrackId = 'techno-134',
    onDone?: () => void
  ): PlaybackHandle {
    const spec = TRACK_CATALOG[trackId];
    const secPerBeat = 60 / spec.bpm;
    const isDrop = mode === 'drop_good' || mode === 'drop_clash';
    const handle = this.startTrack({
      trackId,
      bars: 3,
      stems: { bass: !isDrop, stab: !isDrop },
      onComplete: () => onDone?.(),
    });

    const ctx = this.ensureContext();
    const bus = handle.sessionBus;
    const start = handle.getStartAudioTime();

    if (mode === 'steady_good' || mode === 'steady_rush') {
      for (let b = 0; b < 12; b++) {
        const drift = mode === 'steady_rush' ? -(b * 0.011) : 0;
        const t = Math.max(ctx.currentTime + 0.01, start + b * secPerBeat + drift);
        this.scheduleRimshot(ctx, bus, t, 0.6);
      }
    } else {
      const targetTime = start + 4 * secPerBeat;
      const dropTime = mode === 'drop_good' ? targetTime : targetTime + secPerBeat * 2;
      const secPerStep = secPerBeat / 4;
      this.scheduleCrash(ctx, bus, dropTime, 0.28);
      for (let i = 0; i < 8; i++) {
        this.scheduleBassNote(ctx, bus, dropTime + i * secPerStep * 2, i === 5 ? 51.91 : 43.65, secPerStep * 1.65, true, 0.45);
      }
      this.scheduleMinorStab(ctx, bus, dropTime, 174.61, 0.3, 0.23);
    }

    return handle;
  }

  public playEarJudgeQuestion(q: EarJudgeQuestion, onDone?: () => void): PlaybackHandle {
    const isDrop = q.category === 'downbeat_drop';
    const handle = this.startTrack({
      trackId: q.trackId,
      bpmOverride: q.bpm,
      bars: 3,
      stems: { bass: !isDrop, stab: !isDrop },
      onComplete: () => onDone?.(),
    });

    const ctx = this.ensureContext();
    const bus = handle.sessionBus;
    const start = handle.getStartAudioTime();
    const secPerBeat = 60 / q.bpm;
    const secPerStep = secPerBeat / 4;

    if (q.category === 'pulse_stability') {
      for (let b = 0; b < 12; b++) {
        let offset = 0;
        if (q.variant === 'rushing') offset = -(b * 0.011);
        if (q.variant === 'dragging') offset = 0.065 + b * 0.008;
        const t = Math.max(ctx.currentTime + 0.01, start + b * secPerBeat + offset);
        this.scheduleRimshot(ctx, bus, t, 0.6);
      }
    } else {
      const bar2Beat1 = start + 4 * secPerBeat;
      let dropTime = bar2Beat1;
      if (q.variant === 'beat3_wrong') dropTime = bar2Beat1 + secPerBeat * 2;
      if (q.variant === 'early_drop') dropTime = bar2Beat1 - 0.11;
      this.scheduleCrash(ctx, bus, dropTime, 0.28);
      const isDnb = TRACK_CATALOG[q.trackId].style === 'dnb_2step';
      if (isDnb) {
        this.scheduleBassNote(ctx, bus, dropTime, 43.65, secPerStep * 7.5, true, 0.5);
        this.scheduleBassNote(ctx, bus, dropTime + secPerStep * 8, 51.91, secPerStep * 3.5, true, 0.46);
      } else {
        for (let i = 0; i < 8; i++) {
          this.scheduleBassNote(ctx, bus, dropTime + i * secPerStep * 2, 43.65, secPerStep * 1.65, true, 0.44);
        }
      }
      this.scheduleMinorStab(ctx, bus, dropTime, 174.61, 0.28, 0.22);
    }

    return handle;
  }
}

export const synthEngine = new StudioSynthEngine();
