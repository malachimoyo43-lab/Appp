import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Loader2,
  Pause,
  Play,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  decodeBlobToPcm,
  exportPcmAsFormat,
  triggerFileDownload,
} from '../audio/encoder';
import {
  formatBytes,
  formatSourceLabel,
  formatTimer,
  sanitizeFilename,
  type ExportFormat,
  type QualityKbps,
  type RecordingRecord,
} from '../audio/types';

interface RecordingPreviewProps {
  recording: RecordingRecord;
  selectedQuality: QualityKbps;
  supportsMp4Native: boolean;
  onRename: (id: string, nextName: string) => void;
  onDelete: (id: string) => void;
}

export function RecordingPreview({
  recording,
  selectedQuality,
  supportsMp4Native,
  onRename,
  onDelete,
}: RecordingPreviewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [nameInput, setNameInput] = useState(recording.name);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(recording.durationMs / 1000);
  const [exportFormat, setExportFormat] = useState<ExportFormat>(recording.format);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [downloadedNotice, setDownloadedNotice] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const objectUrl = useMemo(() => URL.createObjectURL(recording.blob), [recording.blob]);

  useEffect(() => {
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [objectUrl]);

  useEffect(() => {
    setNameInput(recording.name);
    setExportFormat(recording.format);
    setIsPlaying(false);
    setCurrentTime(0);
    setAudioDuration(recording.durationMs / 1000);
    setDownloadedNotice(false);
    setExportError(null);
  }, [recording.id, recording.name, recording.format, recording.durationMs]);

  const availableFormats: Array<{ id: ExportFormat; label: string }> = useMemo(() => {
    const list: Array<{ id: ExportFormat; label: string }> = [
      { id: 'mp3', label: 'MP3' },
      { id: 'wav', label: 'WAV' },
    ];
    if (recording.nativeBlob && recording.nativeFormat === 'm4a') {
      list.push({ id: 'm4a', label: 'M4A' });
    } else if (recording.nativeBlob && recording.nativeFormat === 'webm') {
      list.push({ id: 'webm', label: 'WebM' });
    } else if (recording.format === 'm4a' || supportsMp4Native) {
      if (recording.format === 'm4a') list.push({ id: 'm4a', label: 'M4A' });
    } else if (recording.format === 'webm') {
      list.push({ id: 'webm', label: 'WebM' });
    }
    return list;
  }, [recording.format, recording.nativeBlob, recording.nativeFormat, supportsMp4Native]);

  const handleTogglePlayback = async () => {
    const el = audioRef.current;
    if (!el) return;
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
    } else {
      try {
        await el.play();
        setIsPlaying(true);
      } catch {
        setExportError('Audio preview could not start playback in this browser.');
      }
    }
  };

  const handleSeek = (value: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = value;
    setCurrentTime(value);
  };

  const handleToggleMute = () => {
    const el = audioRef.current;
    const next = !isMuted;
    setIsMuted(next);
    if (el) el.muted = next;
  };

  const handleNameBlur = () => {
    const clean = sanitizeFilename(nameInput);
    setNameInput(clean);
    if (clean !== recording.name) {
      onRename(recording.id, clean);
    }
  };

  const handleDownload = async () => {
    setExportError(null);
    setDownloadedNotice(false);
    const baseName = sanitizeFilename(nameInput);
    if (baseName !== recording.name) {
      onRename(recording.id, baseName);
    }

    const fileName = `${baseName}.${exportFormat}`;

    // Fast path: requested format already matches stored blob
    if (exportFormat === recording.format) {
      triggerFileDownload(recording.blob, fileName);
      setDownloadedNotice(true);
      setTimeout(() => setDownloadedNotice(false), 3000);
      return;
    }

    // Fast path: native MediaRecorder stream (M4A or WebM) retained alongside primary blob
    if (
      recording.nativeBlob &&
      ((exportFormat === 'm4a' && recording.nativeFormat === 'm4a') ||
        (exportFormat === 'webm' && recording.nativeFormat === 'webm'))
    ) {
      triggerFileDownload(recording.nativeBlob, fileName);
      setDownloadedNotice(true);
      setTimeout(() => setDownloadedNotice(false), 3000);
      return;
    }

    // Convert cleanly to MP3 or WAV
    try {
      setExporting(true);
      setExportProgress(5);
      const pcm = await decodeBlobToPcm(recording.blob);
      const converted = await exportPcmAsFormat(
        pcm,
        exportFormat,
        recording.bitrateKbps || selectedQuality,
        (pct) => setExportProgress(pct),
      );
      triggerFileDownload(converted, fileName);
      setDownloadedNotice(true);
      setTimeout(() => setDownloadedNotice(false), 3000);
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : 'Could not convert this recording. Try downloading in the original format.',
      );
    } finally {
      setExporting(false);
      setExportProgress(0);
    }
  };

  const safeDuration = Number.isFinite(audioDuration) && audioDuration > 0
    ? audioDuration
    : Math.max(0.1, recording.durationMs / 1000);

  return (
    <section
      aria-label="Recording preview and download"
      className="rounded-2xl border border-[#E0E5E2] bg-white p-5 sm:p-6"
    >
      <audio
        ref={audioRef}
        src={objectUrl}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setAudioDuration(d);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onEnded={() => {
          setIsPlaying(false);
          setCurrentTime(0);
        }}
      />

      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#0C100E]">Preview & download</h2>
          <p className="mt-0.5 text-xs text-[#66726B]">
            {formatSourceLabel(recording.source)}
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{recording.bitrateKbps} kbps</span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {(recording.sampleRate / 1000).toFixed(recording.sampleRate % 1000 === 0 ? 0 : 1)} kHz
            </span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatBytes(recording.sizeBytes)}</span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => onDelete(recording.id)}
          aria-label="Delete recording"
          className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-transparent text-[#66726B] transition-colors hover:border-[#E0E5E2] hover:bg-[#F6F7F6] hover:text-red-700 cursor-pointer"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* File name input */}
      <div className="mt-4">
        <label
          htmlFor="vusani-file-name"
          className="block text-xs font-medium text-[#4A544E] mb-1.5"
        >
          File name
        </label>
        <div className="flex items-center overflow-hidden rounded-xl border border-[#C9D2CD] bg-[#F6F7F6] focus-within:border-[#0F5F2F] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#0F5F2F]/15">
          <input
            id="vusani-file-name"
            type="text"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            onBlur={handleNameBlur}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            placeholder="Enter audio file name"
            className="min-w-0 flex-1 bg-transparent px-3.5 py-2.5 text-sm font-medium text-[#0C100E] outline-none placeholder:text-[#66726B]"
          />
          <span className="border-l border-[#E0E5E2] px-3 py-2.5 font-mono text-xs font-medium text-[#4A544E] shrink-0">
            .{exportFormat}
          </span>
        </div>
      </div>

      {/* Custom playback bar */}
      <div className="mt-4 rounded-xl bg-[#F6F7F6] p-3.5 border border-[#E0E5E2]">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void handleTogglePlayback()}
            aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#0C100E] text-white transition-colors hover:bg-[#0F5F2F] cursor-pointer"
          >
            {isPlaying ? (
              <Pause className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Play className="h-4 w-4 translate-x-0.5" aria-hidden="true" />
            )}
          </button>

          <div className="min-w-0 flex-1">
            <input
              type="range"
              min={0}
              max={safeDuration}
              step={0.05}
              value={Math.min(currentTime, safeDuration)}
              onChange={(e) => handleSeek(Number(e.target.value))}
              aria-label="Seek recording playback"
              className="vusani-slider w-full"
            />
            <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums text-[#4A544E]">
              <span>{formatTimer(currentTime * 1000, false)}</span>
              <span>{formatTimer(safeDuration * 1000, false)}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={isMuted ? 'Unmute preview' : 'Mute preview'}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[#4A544E] transition-colors hover:bg-white hover:text-[#0C100E] cursor-pointer"
          >
            {isMuted ? (
              <VolumeX className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Format selection */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-[#4A544E]">Export format</span>
        <div
          className="inline-flex items-center gap-1 rounded-lg bg-[#F6F7F6] p-1 border border-[#E0E5E2]"
          role="group"
          aria-label="Choose audio download format"
        >
          {availableFormats.map((fmt) => (
            <button
              key={fmt.id}
              type="button"
              onClick={() => setExportFormat(fmt.id)}
              className={`min-h-[34px] rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                exportFormat === fmt.id
                  ? 'bg-[#0C100E] text-white'
                  : 'text-[#4A544E] hover:text-[#0C100E]'
              }`}
            >
              {fmt.label}
            </button>
          ))}
        </div>
      </div>

      {exporting && (
        <div className="mt-3">
          <div className="flex items-center justify-between text-xs text-[#4A544E] mb-1">
            <span>Preparing {exportFormat.toUpperCase()} file…</span>
            <span className="font-mono tabular-nums">{exportProgress}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E0E5E2]">
            <div
              className="h-full rounded-full bg-[#0F5F2F] transition-[width] duration-150"
              style={{ width: `${exportProgress}%` }}
            />
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => void handleDownload()}
        disabled={exporting}
        className="mt-4 flex min-h-[50px] w-full items-center justify-center gap-2 rounded-xl bg-[#0F5F2F] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#0A4722] active:scale-[0.99] cursor-pointer disabled:opacity-60"
      >
        {exporting ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Encoding Audio…
          </>
        ) : downloadedNotice ? (
          <>
            <Check className="h-4 w-4" aria-hidden="true" />
            Saved to Downloads
          </>
        ) : (
          <>
            <Download className="h-4 w-4" aria-hidden="true" />
            DOWNLOAD {exportFormat.toUpperCase()}
          </>
        )}
      </button>

      {exportError && (
        <p className="mt-2.5 text-xs text-red-700" role="alert">
          {exportError}
        </p>
      )}
    </section>
  );
}
