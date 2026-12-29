import { encodePcmToWav } from './wavEncoder';
import type { ExportFormat, QualityKbps } from './types';

export interface PcmAudioData {
  left: Float32Array;
  right: Float32Array | null;
  sampleRate: number;
}

/**
 * Resamples audio linearly when the hardware AudioContext runs at a non-standard
 * rate for MPEG-1 Layer III (only 32000, 44100, and 48000 Hz are valid in LAME).
 */
export function normalizeForMp3SampleRate(pcm: PcmAudioData): PcmAudioData {
  if (pcm.sampleRate === 48000 || pcm.sampleRate === 44100 || pcm.sampleRate === 32000) {
    return pcm;
  }

  const targetRate = pcm.sampleRate > 46000 ? 48000 : 44100;
  const left = resampleLinear(pcm.left, pcm.sampleRate, targetRate);
  const right = pcm.right ? resampleLinear(pcm.right, pcm.sampleRate, targetRate) : null;
  return { left, right, sampleRate: targetRate };
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input;
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[idx] ?? 0;
    const s1 = input[Math.min(idx + 1, input.length - 1)] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

export function mergeChunks(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

export function measurePeakAmplitude(pcm: PcmAudioData): number {
  let peak = 0;
  const step = Math.max(1, Math.floor(pcm.left.length / 50000));
  for (let i = 0; i < pcm.left.length; i += step) {
    const abs = Math.abs(pcm.left[i]);
    if (abs > peak) peak = abs;
  }
  if (pcm.right) {
    for (let i = 0; i < pcm.right.length; i += step) {
      const abs = Math.abs(pcm.right[i]);
      if (abs > peak) peak = abs;
    }
  }
  return peak;
}

export function encodePcmToMp3(
  pcm: PcmAudioData,
  kbps: QualityKbps,
  onProgress?: (percent: number) => void,
): Promise<Blob> {
  const ready = normalizeForMp3SampleRate(pcm);
  const leftCopy = ready.left.slice();
  const rightCopy = ready.right ? ready.right.slice() : null;

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./mp3Worker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (
      event: MessageEvent<
        | { type: 'progress'; progress: number }
        | { type: 'done'; buffer: ArrayBuffer }
        | { type: 'error'; message: string }
      >,
    ) => {
      const msg = event.data;
      if (msg.type === 'progress') {
        onProgress?.(msg.progress);
      } else if (msg.type === 'done') {
        onProgress?.(100);
        worker.terminate();
        resolve(new Blob([msg.buffer], { type: 'audio/mpeg' }));
      } else if (msg.type === 'error') {
        worker.terminate();
        reject(new Error(msg.message));
      }
    };

    worker.onerror = () => {
      worker.terminate();
      reject(new Error('Could not start the MP3 encoder. Try WAV or WebM format instead.'));
    };

    const transfers: Transferable[] = [leftCopy.buffer];
    if (rightCopy) transfers.push(rightCopy.buffer);

    worker.postMessage(
      {
        left: leftCopy.buffer,
        right: rightCopy ? rightCopy.buffer : null,
        sampleRate: ready.sampleRate,
        kbps,
      },
      transfers,
    );
  });
}

export async function decodeBlobToPcm(blob: Blob): Promise<PcmAudioData> {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    const left = decoded.getChannelData(0).slice();
    const right = decoded.numberOfChannels > 1 ? decoded.getChannelData(1).slice() : null;
    return {
      left,
      right,
      sampleRate: decoded.sampleRate,
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

export async function exportPcmAsFormat(
  pcm: PcmAudioData,
  format: ExportFormat,
  kbps: QualityKbps,
  onProgress?: (percent: number) => void,
): Promise<Blob> {
  if (format === 'wav') {
    onProgress?.(100);
    return encodePcmToWav(pcm.left, pcm.right, pcm.sampleRate);
  }
  return encodePcmToMp3(pcm, kbps, onProgress);
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  // Keep URL alive briefly for mobile/Android download managers to finish reading
  setTimeout(() => {
    anchor.remove();
    URL.revokeObjectURL(url);
  }, 4000);
}
