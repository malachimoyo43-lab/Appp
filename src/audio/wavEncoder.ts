/**
 * Encodes stereo or mono Float32 PCM audio channels into a standard
 * 16-bit signed linear PCM RIFF WAV Blob playable on every music player.
 */
export function encodePcmToWav(
  left: Float32Array,
  right: Float32Array | null,
  sampleRate: number,
): Blob {
  const channels = right ? 2 : 1;
  const frameCount = left.length;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataByteLength = frameCount * blockAlign;
  const totalByteLength = 44 + dataByteLength;

  const buffer = new ArrayBuffer(totalByteLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, 'WAVE');

  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // Audio format = PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // Bits per sample

  writeAscii(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  if (channels === 2 && right) {
    for (let i = 0; i < frameCount; i++) {
      view.setInt16(offset, floatToInt16(left[i]), true);
      offset += 2;
      view.setInt16(offset, floatToInt16(right[i]), true);
      offset += 2;
    }
  } else {
    for (let i = 0; i < frameCount; i++) {
      view.setInt16(offset, floatToInt16(left[i]), true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function floatToInt16(sample: number): number {
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}
