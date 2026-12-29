export type AudioSourceType = 'studio' | 'microphone' | 'external';

export type QualityKbps = 128 | 192 | 256 | 320;

export type ExportFormat = 'mp3' | 'wav' | 'm4a' | 'webm';

export type RecorderState = 'idle' | 'requesting' | 'recording' | 'paused' | 'encoding';

export interface QualityOption {
  kbps: QualityKbps;
  label: string;
  tier: string;
  description: string;
}

export const QUALITY_OPTIONS: QualityOption[] = [
  { kbps: 128, label: '128 kbps', tier: 'Standard', description: 'Clean everyday size' },
  { kbps: 192, label: '192 kbps', tier: 'High', description: 'Balanced music clarity' },
  { kbps: 256, label: '256 kbps', tier: 'HD', description: 'Rich studio detail' },
  { kbps: 320, label: '320 kbps', tier: 'Max HD', description: 'Highest MP3 fidelity' },
];

export interface RecordingRecord {
  id: string;
  name: string;
  createdAt: number;
  durationMs: number;
  source: AudioSourceType;
  bitrateKbps: QualityKbps;
  sampleRate: number;
  channels: number;
  format: ExportFormat;
  mimeType: string;
  sizeBytes: number;
  blob: Blob;
  /** Optional raw MediaRecorder blob retained for native WebM/M4A download if different from primary blob */
  nativeBlob?: Blob;
  nativeMimeType?: string;
  nativeFormat?: 'm4a' | 'webm';
}

export interface BrowserCapabilities {
  supportsMic: boolean;
  supportsExternalAudio: boolean;
  supportsMp4Recorder: boolean;
  supportsWebmOpusRecorder: boolean;
  supportsMediaRecorder: boolean;
  preferredNativeMimeType: string;
  preferredNativeFormat: 'm4a' | 'webm';
  isSecureContext: boolean;
}

export function detectBrowserCapabilities(): BrowserCapabilities {
  const hasMediaDevices = typeof navigator !== 'undefined' && !!navigator.mediaDevices;
  const supportsMic = hasMediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function';
  const supportsExternalAudio =
    hasMediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function';
  const supportsMediaRecorder = typeof MediaRecorder !== 'undefined';

  const mp4Candidates = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4'];
  const webmCandidates = ['audio/webm;codecs=opus', 'audio/webm'];

  let supportsMp4Recorder = false;
  let supportsWebmOpusRecorder = false;
  let preferredNativeMimeType = '';
  let preferredNativeFormat: 'm4a' | 'webm' = 'webm';

  if (supportsMediaRecorder && typeof MediaRecorder.isTypeSupported === 'function') {
    for (const mime of mp4Candidates) {
      if (MediaRecorder.isTypeSupported(mime)) {
        supportsMp4Recorder = true;
        if (!preferredNativeMimeType) {
          preferredNativeMimeType = mime;
          preferredNativeFormat = 'm4a';
        }
        break;
      }
    }
    for (const mime of webmCandidates) {
      if (MediaRecorder.isTypeSupported(mime)) {
        supportsWebmOpusRecorder = true;
        if (!preferredNativeMimeType) {
          preferredNativeMimeType = mime;
          preferredNativeFormat = 'webm';
        }
        break;
      }
    }
    if (!preferredNativeMimeType && MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')) {
      preferredNativeMimeType = 'audio/ogg;codecs=opus';
      preferredNativeFormat = 'webm';
    }
  }

  return {
    supportsMic,
    supportsExternalAudio,
    supportsMp4Recorder,
    supportsWebmOpusRecorder,
    supportsMediaRecorder,
    preferredNativeMimeType,
    preferredNativeFormat,
    isSecureContext: typeof window !== 'undefined' ? window.isSecureContext : true,
  };
}

export function formatTimer(ms: number, showTenths = true): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const tenths = Math.floor((safeMs % 1000) / 100);

  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  const core = hours > 0 ? `${String(hours).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
  return showTenths ? `${core}.${tenths}` : core;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 1 : 2)} MB`;
}

export function formatSourceLabel(source: AudioSourceType): string {
  switch (source) {
    case 'studio':
      return 'Studio Audio';
    case 'microphone':
      return 'Microphone';
    case 'external':
      return 'Screen Audio';
  }
}

export function formatDateShort(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp));
}

export function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80);
  return cleaned || 'Vusani Recording';
}

export function defaultRecordingName(source: AudioSourceType): string {
  const now = new Date();
  const datePart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const timePart = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
  const label =
    source === 'studio' ? 'Studio' : source === 'microphone' ? 'Voice' : 'External';
  return `Vusani ${label} ${datePart} ${timePart}`;
}

export function mimeForFormat(format: ExportFormat): string {
  switch (format) {
    case 'mp3':
      return 'audio/mpeg';
    case 'wav':
      return 'audio/wav';
    case 'm4a':
      return 'audio/mp4';
    case 'webm':
      return 'audio/webm';
  }
}
