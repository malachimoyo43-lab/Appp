import { Mp3Encoder } from '@breezystack/lamejs';

interface EncodeRequest {
  left: ArrayBuffer;
  right: ArrayBuffer | null;
  sampleRate: number;
  kbps: number;
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<EncodeRequest>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
}

const workerScope = globalThis as unknown as WorkerScope;

function floatToInt16Buffer(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

workerScope.onmessage = (event: MessageEvent<EncodeRequest>) => {
  try {
    const { left: leftBuf, right: rightBuf, sampleRate, kbps } = event.data;
    const leftFloat = new Float32Array(leftBuf);
    const rightFloat = rightBuf ? new Float32Array(rightBuf) : null;

    // LAME supports MPEG-1 sample rates 32000, 44100, 48000 natively.
    const validSampleRate =
      sampleRate === 48000 || sampleRate === 44100 || sampleRate === 32000
        ? sampleRate
        : 44100;

    const channels = rightFloat ? 2 : 1;
    const leftInt16 = floatToInt16Buffer(leftFloat);
    const rightInt16 = rightFloat ? floatToInt16Buffer(rightFloat) : undefined;

    const encoder = new Mp3Encoder(channels, validSampleRate, kbps);
    const frameSize = 1152;
    const chunks: Uint8Array[] = [];
    const total = leftInt16.length;
    let lastReported = -1;

    for (let i = 0; i < total; i += frameSize) {
      const leftChunk = leftInt16.subarray(i, i + frameSize);
      const encoded =
        channels === 2 && rightInt16
          ? encoder.encodeBuffer(leftChunk, rightInt16.subarray(i, i + frameSize))
          : encoder.encodeBuffer(leftChunk);

      if (encoded.length > 0) {
        chunks.push(encoded);
      }

      const progress = Math.min(99, Math.round((i / Math.max(1, total)) * 100));
      if (progress !== lastReported && (progress % 5 === 0 || progress >= 95)) {
        lastReported = progress;
        workerScope.postMessage({ type: 'progress', progress });
      }
    }

    const tail = encoder.flush();
    if (tail.length > 0) {
      chunks.push(tail);
    }

    let totalBytes = 0;
    for (const c of chunks) totalBytes += c.byteLength;

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }

    workerScope.postMessage(
      { type: 'done', buffer: merged.buffer },
      [merged.buffer],
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'MP3 encoding failed.';
    workerScope.postMessage({ type: 'error', message });
  }
};
