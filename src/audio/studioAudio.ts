export type StudioTrackId = 'forest-rhodes' | 'night-pulse' | 'acoustic-arp' | 'custom-file';

export interface StudioTrackInfo {
  id: StudioTrackId;
  title: string;
  subtitle: string;
  bpm?: number;
}

export const BUILTIN_STUDIO_TRACKS: StudioTrackInfo[] = [
  { id: 'forest-rhodes', title: 'Forest Rhodes', subtitle: 'Warm studio chords', bpm: 92 },
  { id: 'night-pulse', title: 'Night Pulse', subtitle: 'Deep bass & rhythm', bpm: 108 },
  { id: 'acoustic-arp', title: 'Acoustic Arpeggio', subtitle: 'Plucked harmonic loop', bpm: 100 },
];

/**
 * Shared internal audio bus for Vusani AI Studios playback.
 * Audio routed here plays through device speakers AND feeds an internal
 * MediaStreamDestination so Vusani Sound Recorder captures studio playback
 * directly without microphone bleed or screen-share permissions.
 */
export class StudioAudioBus {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private fileElement: HTMLAudioElement | null = null;
  private fileSource: MediaElementAudioSourceNode | null = null;
  private fileObjectUrl: string | null = null;
  private loopTimer: number | null = null;
  private stepIndex = 0;
  private isPlaying = false;
  private currentTrackId: StudioTrackId = 'forest-rhodes';
  private volume = 0.78;
  private customFileName = '';

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.destination = this.ctx.createMediaStreamDestination();
      // Route both to speakers and to the internal recorder bus
      this.masterGain.connect(this.ctx.destination);
      this.masterGain.connect(this.destination);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    return this.ctx;
  }

  getCaptureStream(): MediaStream {
    this.ensureContext();
    if (!this.destination) {
      throw new Error('Could not initialize internal studio audio bus.');
    }
    return this.destination.stream;
  }

  getAudioContext(): AudioContext {
    return this.ensureContext();
  }

  setVolume(nextVolume: number): void {
    this.volume = Math.max(0, Math.min(1, nextVolume));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  getVolume(): number {
    return this.volume;
  }

  getPlaying(): boolean {
    return this.isPlaying;
  }

  getCurrentTrackId(): StudioTrackId {
    return this.currentTrackId;
  }

  getCustomFileName(): string {
    return this.customFileName;
  }

  loadCustomFile(file: File): string {
    this.stop();
    const ctx = this.ensureContext();

    if (this.fileObjectUrl) {
      URL.revokeObjectURL(this.fileObjectUrl);
      this.fileObjectUrl = null;
    }

    if (!this.fileElement) {
      this.fileElement = new Audio();
      this.fileElement.crossOrigin = 'anonymous';
      this.fileElement.loop = true;
      this.fileSource = ctx.createMediaElementSource(this.fileElement);
      if (this.masterGain) {
        this.fileSource.connect(this.masterGain);
      }
    }

    this.fileObjectUrl = URL.createObjectURL(file);
    this.fileElement.src = this.fileObjectUrl;
    this.fileElement.currentTime = 0;
    this.customFileName = file.name.replace(/\.[^.]+$/, '');
    this.currentTrackId = 'custom-file';
    return this.customFileName;
  }

  async play(trackId?: StudioTrackId): Promise<void> {
    if (trackId) {
      if (this.isPlaying && trackId !== this.currentTrackId) {
        this.stop();
      }
      this.currentTrackId = trackId;
    }

    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    if (this.currentTrackId === 'custom-file') {
      if (!this.fileElement || !this.fileObjectUrl) {
        throw new Error('Choose an audio file first to play through Studio Audio.');
      }
      await this.fileElement.play();
      this.isPlaying = true;
      return;
    }

    if (this.isPlaying) return;
    this.isPlaying = true;
    this.stepIndex = 0;
    this.triggerStep();

    const intervalMs =
      this.currentTrackId === 'forest-rhodes'
        ? 652
        : this.currentTrackId === 'night-pulse'
          ? 277
          : 300;

    this.loopTimer = window.setInterval(() => {
      if (!this.isPlaying) return;
      this.triggerStep();
    }, intervalMs);
  }

  stop(): void {
    this.isPlaying = false;
    if (this.loopTimer !== null) {
      window.clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    if (this.fileElement) {
      this.fileElement.pause();
    }
  }

  dispose(): void {
    this.stop();
    if (this.fileObjectUrl) {
      URL.revokeObjectURL(this.fileObjectUrl);
      this.fileObjectUrl = null;
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
      this.ctx = null;
    }
    this.fileElement = null;
    this.fileSource = null;
    this.masterGain = null;
    this.destination = null;
  }

  private triggerStep(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const step = this.stepIndex++;

    if (this.currentTrackId === 'forest-rhodes') {
      this.playForestRhodesStep(this.ctx, this.masterGain, now, step);
    } else if (this.currentTrackId === 'night-pulse') {
      this.playNightPulseStep(this.ctx, this.masterGain, now, step);
    } else {
      this.playAcousticArpStep(this.ctx, this.masterGain, now, step);
    }
  }

  private playForestRhodesStep(
    ctx: AudioContext,
    dest: AudioNode,
    now: number,
    step: number,
  ): void {
    // Dm9 -> G13 -> Cmaj9 -> A7sus4 chord cycle
    const chords = [
      [146.83, 261.63, 329.63, 440.0],
      [196.0, 246.94, 329.63, 392.0],
      [130.81, 246.94, 293.66, 392.0],
      [110.0, 220.0, 293.66, 329.63],
    ];
    const chordIdx = Math.floor(step / 4) % chords.length;
    const beatInBar = step % 4;
    const chord = chords[chordIdx];

    if (beatInBar === 0 || beatInBar === 2) {
      const duration = beatInBar === 0 ? 1.5 : 1.1;
      const level = beatInBar === 0 ? 0.14 : 0.085;
      for (const freq of chord) {
        this.playWarmKey(ctx, dest, now, freq, duration, level);
      }
    }

    // Soft bass pulse
    if (beatInBar === 0 || beatInBar === 3) {
      this.playBassTone(ctx, dest, now, chord[0] / 2, 0.55, 0.18);
    }

    // Gentle wood rim shaker on off-beats
    if (beatInBar === 1 || beatInBar === 3) {
      this.playSoftHat(ctx, dest, now, 0.035);
    }
  }

  private playNightPulseStep(
    ctx: AudioContext,
    dest: AudioNode,
    now: number,
    step: number,
  ): void {
    const pos = step % 16;
    // Soft kick on 0, 4, 8, 12
    if (pos % 4 === 0) {
      this.playKick(ctx, dest, now, 0.34);
    }
    // Crisp closed hat on even eighths
    if (pos % 2 === 1) {
      this.playSoftHat(ctx, dest, now, 0.05);
    }
    // Syncopated deep bass line
    const bassNotes = [65.41, 65.41, 77.78, 87.31, 65.41, 58.27, 73.42, 65.41];
    if (pos % 2 === 0) {
      const freq = bassNotes[Math.floor(pos / 2) % bassNotes.length];
      this.playBassTone(ctx, dest, now, freq, 0.24, 0.24);
    }
    // Atmospheric pad chord once per 16 steps
    if (pos === 0) {
      this.playWarmKey(ctx, dest, now, 261.63, 3.8, 0.06);
      this.playWarmKey(ctx, dest, now, 311.13, 3.8, 0.055);
      this.playWarmKey(ctx, dest, now, 392.0, 3.8, 0.055);
    }
  }

  private playAcousticArpStep(
    ctx: AudioContext,
    dest: AudioNode,
    now: number,
    step: number,
  ): void {
    // Warm major-pentatonic harp/guitar pattern
    const pattern = [
      220.0, 329.63, 440.0, 493.88, 329.63, 659.25, 493.88, 440.0,
      174.61, 261.63, 349.23, 440.0, 261.63, 523.25, 440.0, 349.23,
    ];
    const freq = pattern[step % pattern.length];
    this.playPluck(ctx, dest, now, freq, 0.9, 0.14);

    if (step % 8 === 0) {
      this.playBassTone(ctx, dest, now, freq / 2, 1.8, 0.15);
    }
  }

  private playWarmKey(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    freq: number,
    duration: number,
    gainPeak: number,
  ): void {
    const osc = ctx.createOscillator();
    const sub = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, startTime);
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq * 2, startTime);

    const subGain = ctx.createGain();
    subGain.gain.value = 0.2;

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1400, startTime);
    filter.frequency.exponentialRampToValueAtTime(480, startTime + duration);

    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(gainPeak, startTime + 0.025);
    env.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);

    osc.connect(filter);
    sub.connect(subGain);
    subGain.connect(filter);
    filter.connect(env);
    env.connect(dest);

    osc.start(startTime);
    sub.start(startTime);
    osc.stop(startTime + duration + 0.05);
    sub.stop(startTime + duration + 0.05);
  }

  private playPluck(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    freq: number,
    duration: number,
    gainPeak: number,
  ): void {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, startTime);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2800, startTime);
    filter.frequency.exponentialRampToValueAtTime(360, startTime + duration * 0.7);

    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(gainPeak, startTime + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0006, startTime + duration);

    osc.connect(filter);
    filter.connect(env);
    env.connect(dest);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.04);
  }

  private playBassTone(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    freq: number,
    duration: number,
    gainPeak: number,
  ): void {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, startTime);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(320, startTime);
    filter.frequency.exponentialRampToValueAtTime(110, startTime + duration);

    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(gainPeak, startTime + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);

    osc.connect(filter);
    filter.connect(env);
    env.connect(dest);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.05);
  }

  private playKick(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    gainPeak: number,
  ): void {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(135, startTime);
    osc.frequency.exponentialRampToValueAtTime(42, startTime + 0.14);

    env.gain.setValueAtTime(gainPeak, startTime);
    env.gain.exponentialRampToValueAtTime(0.0008, startTime + 0.28);

    osc.connect(env);
    env.connect(dest);

    osc.start(startTime);
    osc.stop(startTime + 0.3);
  }

  private playSoftHat(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    gainPeak: number,
  ): void {
    const bufferSize = Math.floor(ctx.sampleRate * 0.045);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 6500;

    const env = ctx.createGain();
    env.gain.setValueAtTime(gainPeak, startTime);
    env.gain.exponentialRampToValueAtTime(0.0006, startTime + 0.04);

    noise.connect(filter);
    filter.connect(env);
    env.connect(dest);

    noise.start(startTime);
    noise.stop(startTime + 0.045);
  }
}

export const sharedStudioAudioBus = new StudioAudioBus();
