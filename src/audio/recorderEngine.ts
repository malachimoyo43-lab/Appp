import { mergeChunks, type PcmAudioData } from './encoder';
import { sharedStudioAudioBus } from './studioAudio';
import {
  detectBrowserCapabilities,
  type AudioSourceType,
  type QualityKbps,
} from './types';

export interface CaptureResult {
  pcm: PcmAudioData;
  nativeBlob: Blob | null;
  nativeMimeType: string;
  nativeFormat: 'm4a' | 'webm';
  durationMs: number;
  channels: number;
  hadSignal: boolean;
}

export class RecorderSessionError extends Error {
  readonly code:
    | 'permission-denied'
    | 'no-device'
    | 'no-audio-track'
    | 'unsupported'
    | 'policy-blocked'
    | 'unknown';
  constructor(
    message: string,
    code:
      | 'permission-denied'
      | 'no-device'
      | 'no-audio-track'
      | 'unsupported'
      | 'policy-blocked'
      | 'unknown',
  ) {
    super(message);
    this.code = code;
  }
}

/**
 * Audio-only capture engine built on Web Audio API + MediaRecorder API.
 *
 * IMPORTANT for Screen / Tab audio (`getDisplayMedia`):
 * Browsers require a video track to establish a screen/tab capture session and
 * WILL mute or terminate the audio track if the video track is stopped early.
 * Therefore we keep the raw `displayKeepAliveStream` silently alive ONLY until
 * recording stops — it is never passed to MediaRecorder, never previewed, and
 * never saved. Only the audio-only stream (`sourceStream`) is recorded.
 */
export class AudioRecorderEngine {
  private sourceStream: MediaStream | null = null;
  private displayKeepAliveStream: MediaStream | null = null;
  private ownsSourceStream = false;
  private audioContext: AudioContext | null = null;
  private ownsAudioContext = false;
  private mediaSourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private silentSink: GainNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private leftChunks: Float32Array[] = [];
  private rightChunks: Float32Array[] = [];
  private channels = 2;
  private sampleRate = 44100;
  private paused = false;
  private active = false;
  private hadSignal = false;
  private startTimestamp = 0;
  private accumulatedMs = 0;
  private onUnexpectedEnd: (() => void) | null = null;
  private onTrackMuteChange: ((muted: boolean) => void) | null = null;
  private nativeMimeType = '';
  private nativeFormat: 'm4a' | 'webm' = 'webm';
  private endedHandled = false;
  private activeSource: AudioSourceType = 'studio';

  getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  getActiveSource(): AudioSourceType {
    return this.activeSource;
  }

  getElapsedMs(): number {
    if (!this.active) return this.accumulatedMs;
    if (this.paused) return this.accumulatedMs;
    return this.accumulatedMs + Math.max(0, performance.now() - this.startTimestamp);
  }

  isPaused(): boolean {
    return this.paused;
  }

  isActive(): boolean {
    return this.active;
  }

  hasReceivedSignal(): boolean {
    return this.hadSignal;
  }

  async start(
    source: AudioSourceType,
    bitrateKbps: QualityKbps,
    callbacks?: {
      onUnexpectedEnd?: () => void;
      onTrackMuteChange?: (muted: boolean) => void;
    },
  ): Promise<void> {
    this.cleanup();
    this.activeSource = source;
    this.onUnexpectedEnd = callbacks?.onUnexpectedEnd ?? null;
    this.onTrackMuteChange = callbacks?.onTrackMuteChange ?? null;
    this.endedHandled = false;
    this.hadSignal = false;

    const caps = detectBrowserCapabilities();

    // Create/resume AudioContext synchronously inside the user gesture BEFORE any await,
    // so Safari / Chrome never leave it stuck in "suspended" state after permission prompts.
    let sharedCtx: AudioContext | null = null;
    if (source === 'studio') {
      sharedCtx = sharedStudioAudioBus.getAudioContext();
      this.audioContext = sharedCtx;
      this.ownsAudioContext = false;
    } else {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioContext = new AudioCtx({ latencyHint: 'interactive' });
      this.ownsAudioContext = true;
      void this.audioContext.resume().catch(() => {});
    }

    let stream: MediaStream;
    let ownsStream = true;

    try {
      if (source === 'studio') {
        stream = sharedStudioAudioBus.getCaptureStream();
        ownsStream = false;
        this.channels = 2;
      } else if (source === 'microphone') {
        if (!caps.supportsMic) {
          throw new RecorderSessionError(
            'Microphone capture is not supported in this browser.',
            'unsupported',
          );
        }
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: { ideal: 2 },
              sampleRate: { ideal: 48000 },
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            },
            video: false,
          });
        } catch (err) {
          throw mapPermissionError(err, 'microphone');
        }
        const settings = stream.getAudioTracks()[0]?.getSettings();
        this.channels = settings?.channelCount === 1 ? 1 : 2;
      } else {
        if (!caps.supportsExternalAudio) {
          throw new RecorderSessionError(
            'Screen/tab audio sharing is not supported in this browser. On Android Chrome, use Microphone or Studio Audio instead.',
            'unsupported',
          );
        }

        const displayStream = await acquireDisplayAudioStream();
        const audioTracks = displayStream.getAudioTracks();
        const videoTracks = displayStream.getVideoTracks();

        if (audioTracks.length === 0) {
          for (const t of displayStream.getTracks()) t.stop();
          throw new RecorderSessionError(
            'No audio track was shared. Please try again: pick a Browser Tab and enable "Share tab audio", or pick Entire Screen and enable "Share system audio".',
            'no-audio-track',
          );
        }

        // Keep the display session (including its minimal video track) alive until Stop so
        // Chrome/Edge/OS do NOT immediately mute or end the audio capture track.
        // We NEVER record, render, or store the video track.
        this.displayKeepAliveStream = displayStream;

        // If the user clicks Chrome's floating "Stop sharing" button, Chrome ends the video track.
        for (const vTrack of videoTracks) {
          vTrack.addEventListener(
            'ended',
            () => {
              this.triggerUnexpectedEnd();
            },
            { once: true },
          );
        }

        // Build a strictly audio-only MediaStream for Web Audio and MediaRecorder
        stream = new MediaStream(audioTracks);
        const settings = audioTracks[0]?.getSettings();
        this.channels = settings?.channelCount === 1 ? 1 : 2;
      }
    } catch (err) {
      this.cleanup();
      throw err;
    }

    this.sourceStream = stream;
    this.ownsSourceStream = ownsStream;

    const primaryTrack = stream.getAudioTracks()[0];
    if (primaryTrack) {
      if (ownsStream) {
        primaryTrack.addEventListener(
          'ended',
          () => {
            this.triggerUnexpectedEnd();
          },
          { once: true },
        );
      }

      if (primaryTrack.muted) {
        this.onTrackMuteChange?.(true);
      }
      primaryTrack.addEventListener('mute', () => {
        if (this.active) this.onTrackMuteChange?.(true);
      });
      primaryTrack.addEventListener('unmute', () => {
        if (this.active) this.onTrackMuteChange?.(false);
      });
    }

    if (!this.audioContext || this.audioContext.state === 'closed') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioContext = new AudioCtx({ latencyHint: 'interactive' });
      this.ownsAudioContext = true;
    }

    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    this.sampleRate = this.audioContext.sampleRate;
    this.mediaSourceNode = this.audioContext.createMediaStreamSource(stream);

    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.78;

    this.leftChunks = [];
    this.rightChunks = [];
    this.recordedChunks = [];

    // Capture PCM directly via ScriptProcessorNode for zero-double-compression MP3/WAV export
    const bufferSize = 4096;
    this.processorNode = this.audioContext.createScriptProcessor(bufferSize, 2, 2);
    this.silentSink = this.audioContext.createGain();
    this.silentSink.gain.value = 0;

    this.processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
      if (!this.active || this.paused) return;
      const inputBuffer = event.inputBuffer;
      const left = inputBuffer.getChannelData(0);
      this.leftChunks.push(new Float32Array(left));
      if (this.channels === 2) {
        const right =
          inputBuffer.numberOfChannels > 1 ? inputBuffer.getChannelData(1) : left;
        this.rightChunks.push(new Float32Array(right));
      }

      if (!this.hadSignal) {
        for (let i = 0; i < left.length; i += 32) {
          if (Math.abs(left[i]) > 0.0015) {
            this.hadSignal = true;
            break;
          }
        }
      }
    };

    this.mediaSourceNode.connect(this.analyser);
    this.analyser.connect(this.processorNode);
    this.processorNode.connect(this.silentSink);
    this.silentSink.connect(this.audioContext.destination);

    // Parallel MediaRecorder capture strictly on the audio-only stream.
    // Runs on a native thread so it keeps capturing crisp screen audio even if you switch tabs!
    this.nativeMimeType = caps.preferredNativeMimeType;
    this.nativeFormat = caps.preferredNativeFormat;

    if (caps.supportsMediaRecorder) {
      try {
        const options: MediaRecorderOptions = {
          audioBitsPerSecond: bitrateKbps * 1000,
        };
        if (this.nativeMimeType) {
          options.mimeType = this.nativeMimeType;
        }
        const recorder = new MediaRecorder(stream, options);
        recorder.ondataavailable = (ev: BlobEvent) => {
          if (ev.data && ev.data.size > 0) {
            this.recordedChunks.push(ev.data);
          }
        };
        recorder.start(250);
        this.mediaRecorder = recorder;
        this.nativeMimeType = recorder.mimeType || this.nativeMimeType || 'audio/webm';
        if (this.nativeMimeType.includes('mp4') || this.nativeMimeType.includes('aac')) {
          this.nativeFormat = 'm4a';
        } else {
          this.nativeFormat = 'webm';
        }
      } catch {
        // Retry with minimal MediaRecorder options before giving up on native stream
        try {
          const fallbackRecorder = new MediaRecorder(stream);
          fallbackRecorder.ondataavailable = (ev: BlobEvent) => {
            if (ev.data && ev.data.size > 0) {
              this.recordedChunks.push(ev.data);
            }
          };
          fallbackRecorder.start(250);
          this.mediaRecorder = fallbackRecorder;
          this.nativeMimeType = fallbackRecorder.mimeType || 'audio/webm';
          this.nativeFormat = this.nativeMimeType.includes('mp4') ? 'm4a' : 'webm';
        } catch {
          this.mediaRecorder = null;
        }
      }
    }

    this.paused = false;
    this.active = true;
    this.accumulatedMs = 0;
    this.startTimestamp = performance.now();
  }

  private triggerUnexpectedEnd(): void {
    if (!this.active || this.endedHandled) return;
    this.endedHandled = true;
    this.onUnexpectedEnd?.();
  }

  pause(): void {
    if (!this.active || this.paused) return;
    this.accumulatedMs += Math.max(0, performance.now() - this.startTimestamp);
    this.paused = true;

    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
      try {
        this.mediaRecorder.pause();
      } catch {
        // Ignore if browser doesn't support pause
      }
    }
  }

  resume(): void {
    if (!this.active || !this.paused) return;
    this.paused = false;
    this.startTimestamp = performance.now();

    if (this.audioContext && this.audioContext.state === 'suspended') {
      void this.audioContext.resume();
    }

    if (this.mediaRecorder && this.mediaRecorder.state === 'paused') {
      try {
        this.mediaRecorder.resume();
      } catch {
        // Ignore if browser doesn't support resume
      }
    }
  }

  async stop(): Promise<CaptureResult> {
    if (!this.active) {
      throw new RecorderSessionError('No active recording to stop.', 'unknown');
    }

    const durationMs = Math.max(0, this.getElapsedMs());
    this.active = false;
    this.paused = false;
    this.onUnexpectedEnd = null;
    this.onTrackMuteChange = null;

    // Wait for MediaRecorder to flush its final audio packet
    let nativeBlob: Blob | null = null;
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      const recorder = this.mediaRecorder;
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 900);
        recorder.addEventListener(
          'stop',
          () => {
            window.clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
        try {
          recorder.requestData?.();
          recorder.stop();
        } catch {
          window.clearTimeout(timer);
          resolve();
        }
      });
    }

    if (this.recordedChunks.length > 0) {
      nativeBlob = new Blob(this.recordedChunks, {
        type: this.nativeMimeType || 'audio/webm',
      });
    }

    const left = mergeChunks(this.leftChunks);
    const right = this.channels === 2 ? mergeChunks(this.rightChunks) : null;
    const sampleRate = this.sampleRate;
    const channels = this.channels;
    const nativeMimeType = this.nativeMimeType || 'audio/webm';
    const nativeFormat = this.nativeFormat;
    const hadSignal = this.hadSignal;

    // Always release ALL microphone & screen-share tracks right after stopping
    this.cleanup();

    return {
      pcm: { left, right, sampleRate },
      nativeBlob,
      nativeMimeType,
      nativeFormat,
      durationMs,
      channels,
      hadSignal,
    };
  }

  cleanup(): void {
    this.active = false;
    this.paused = false;
    this.onUnexpectedEnd = null;
    this.onTrackMuteChange = null;

    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        // Ignore teardown errors
      }
    }
    this.mediaRecorder = null;

    if (this.processorNode) {
      this.processorNode.onaudioprocess = null;
      try {
        this.processorNode.disconnect();
      } catch {
        // Ignore
      }
      this.processorNode = null;
    }

    if (this.silentSink) {
      try {
        this.silentSink.disconnect();
      } catch {
        // Ignore
      }
      this.silentSink = null;
    }

    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // Ignore
      }
      this.analyser = null;
    }

    if (this.mediaSourceNode) {
      try {
        this.mediaSourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.mediaSourceNode = null;
    }

    if (this.sourceStream && this.ownsSourceStream) {
      for (const track of this.sourceStream.getTracks()) {
        track.stop();
      }
    }
    this.sourceStream = null;
    this.ownsSourceStream = false;

    if (this.displayKeepAliveStream) {
      for (const track of this.displayKeepAliveStream.getTracks()) {
        track.stop();
      }
      this.displayKeepAliveStream = null;
    }

    if (this.audioContext && this.ownsAudioContext && this.audioContext.state !== 'closed') {
      void this.audioContext.close().catch(() => {});
    }
    this.audioContext = null;
    this.ownsAudioContext = false;

    this.leftChunks = [];
    this.rightChunks = [];
    this.recordedChunks = [];
  }
}

async function acquireDisplayAudioStream(): Promise<MediaStream> {
  // Rich options encourage Chrome/Edge to offer "Share system audio" on Entire Screen
  // and keep the hidden video track ultra-lightweight.
  const richConstraints = {
    video: {
      width: { ideal: 320, max: 640 },
      height: { ideal: 180, max: 360 },
      frameRate: { ideal: 5, max: 10 },
    },
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 2 },
    },
    systemAudio: 'include',
    surfaceSwitching: 'include',
    selfBrowserSurface: 'exclude',
  } as DisplayMediaStreamOptions;

  try {
    return await navigator.mediaDevices.getDisplayMedia(richConstraints);
  } catch (err) {
    // Retry with simplest universal constraints if browser rejects extended hints
    if (
      err instanceof TypeError ||
      (err instanceof DOMException && err.name === 'OverconstrainedError')
    ) {
      try {
        return await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
      } catch (retryErr) {
        throw mapPermissionError(retryErr, 'external');
      }
    }
    throw mapPermissionError(err, 'external');
  }
}

function mapPermissionError(
  err: unknown,
  source: 'microphone' | 'external',
): RecorderSessionError {
  if (err instanceof DOMException) {
    const lowerMsg = err.message.toLowerCase();

    if (
      source === 'external' &&
      (lowerMsg.includes('permissions policy') ||
        lowerMsg.includes('disallowed by permissions') ||
        lowerMsg.includes('feature policy'))
    ) {
      return new RecorderSessionError(
        'Screen/tab audio capture is blocked inside this embedded preview frame. Open the app directly in its own browser tab to capture screen audio, or use Studio Audio / Microphone here.',
        'policy-blocked',
      );
    }

    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      return new RecorderSessionError(
        source === 'microphone'
          ? 'Microphone access was denied. Allow microphone permission in your browser settings and try again.'
          : 'Screen audio sharing was canceled or denied. When prompted, select a Browser Tab or Entire Screen and turn on "Share audio".',
        'permission-denied',
      );
    }
    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      return new RecorderSessionError(
        source === 'microphone'
          ? 'No microphone was found on this device. Connect a microphone or switch to Studio Audio.'
          : 'No shareable screen or tab audio source was found.',
        'no-device',
      );
    }
    if (err.name === 'NotSupportedError') {
      return new RecorderSessionError(
        source === 'external'
          ? 'This browser does not support screen/tab audio capture. Use Studio Audio or Microphone.'
          : 'Microphone recording is not supported in this browser.',
        'unsupported',
      );
    }
    if (err.name === 'AbortError') {
      return new RecorderSessionError(
        'Permission request was closed before recording started.',
        'permission-denied',
      );
    }
  }

  return new RecorderSessionError(
    err instanceof Error ? err.message : 'Unable to start audio capture.',
    'unknown',
  );
}
