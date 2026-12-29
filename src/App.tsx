import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Circle,
  Download,
  Loader2,
  Mic,
  MonitorSpeaker,
  Music,
  Pause,
  Play,
  Square,
  Trash2,
} from 'lucide-react';
import {
  decodeBlobToPcm,
  exportPcmAsFormat,
  measurePeakAmplitude,
  triggerFileDownload,
  type PcmAudioData,
} from './audio/encoder';
import {
  AudioRecorderEngine,
  RecorderSessionError,
} from './audio/recorderEngine';
import {
  deleteRecordingFromDb,
  listRecordingsFromDb,
  renameRecordingInDb,
  saveRecordingToDb,
} from './audio/storage';
import { sharedStudioAudioBus } from './audio/studioAudio';
import {
  defaultRecordingName,
  detectBrowserCapabilities,
  formatBytes,
  formatDateShort,
  formatTimer,
  mimeForFormat,
  QUALITY_OPTIONS,
  sanitizeFilename,
  type AudioSourceType,
  type ExportFormat,
  type QualityKbps,
  type RecorderState,
  type RecordingRecord,
} from './audio/types';
import { RecordingPreview } from './components/RecordingPreview';
import { StudioAudioDeck } from './components/StudioAudioDeck';
import { WaveformMeter } from './components/WaveformMeter';

export default function App() {
  const capabilities = useMemo(() => detectBrowserCapabilities(), []);
  const engineRef = useRef<AudioRecorderEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new AudioRecorderEngine();
  }

  const [source, setSource] = useState<AudioSourceType>('studio');
  const [quality, setQuality] = useState<QualityKbps>(192);
  const [defaultFormat, setDefaultFormat] = useState<ExportFormat>('mp3');
  const [recorderState, setRecorderState] = useState<RecorderState>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [encodingProgress, setEncodingProgress] = useState(0);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [trackMutedWarning, setTrackMutedWarning] = useState(false);
  const [recordings, setRecordings] = useState<RecordingRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadingLibrary, setLoadingLibrary] = useState(true);

  const timerRafRef = useRef<number | null>(null);
  const stoppingRef = useRef(false);

  // Load saved local recordings from IndexedDB on mount
  useEffect(() => {
    let mounted = true;
    listRecordingsFromDb()
      .then((items) => {
        if (!mounted) return;
        setRecordings(items);
        if (items.length > 0) {
          setSelectedId(items[0].id);
        }
      })
      .catch(() => {
        // Ignore IndexedDB load errors gracefully; new recordings can still be downloaded
      })
      .finally(() => {
        if (mounted) setLoadingLibrary(false);
      });

    return () => {
      mounted = false;
      if (timerRafRef.current !== null) cancelAnimationFrame(timerRafRef.current);
      engineRef.current?.cleanup();
      sharedStudioAudioBus.dispose();
    };
  }, []);

  // Live timer synced to engine clock
  useEffect(() => {
    const tick = () => {
      if (engineRef.current && (recorderState === 'recording' || recorderState === 'paused')) {
        setElapsedMs(engineRef.current.getElapsedMs());
      }
      if (recorderState === 'recording') {
        timerRafRef.current = requestAnimationFrame(tick);
      }
    };

    if (recorderState === 'recording') {
      timerRafRef.current = requestAnimationFrame(tick);
    } else if (timerRafRef.current !== null) {
      cancelAnimationFrame(timerRafRef.current);
      timerRafRef.current = null;
    }

    return () => {
      if (timerRafRef.current !== null) {
        cancelAnimationFrame(timerRafRef.current);
        timerRafRef.current = null;
      }
    };
  }, [recorderState]);

  const stopAndFinalize = async () => {
    const engine = engineRef.current;
    if (!engine || !engine.isActive() || stoppingRef.current) return;
    stoppingRef.current = true;
    setErrorMessage(null);

    try {
      setRecorderState('encoding');
      setEncodingProgress(8);
      const captured = await engine.stop();
      setAnalyser(null);
      setTrackMutedWarning(false);
      setElapsedMs(captured.durationMs);

      const hasNativeBlob = !!captured.nativeBlob && captured.nativeBlob.size > 0;
      if (captured.durationMs < 250 || (captured.pcm.left.length < 512 && !hasNativeBlob)) {
        setErrorMessage('Recording was too short. Hold Record for at least a second before stopping.');
        setRecorderState('idle');
        setElapsedMs(0);
        return;
      }

      // Recover full uninterrupted audio from MediaRecorder if ScriptProcessorNode
      // was throttled (e.g., recording a background browser tab) or missed signal.
      let finalPcm: PcmAudioData = captured.pcm;
      const pcmDurationMs = (captured.pcm.left.length / Math.max(1, captured.pcm.sampleRate)) * 1000;
      const pcmPeak = measurePeakAmplitude(captured.pcm);
      const pcmLooksDropped =
        hasNativeBlob &&
        (pcmDurationMs < captured.durationMs * 0.85 || (pcmPeak < 0.001 && captured.nativeBlob!.size > 1500));

      let primaryBlob: Blob;
      let primaryFormat: ExportFormat = defaultFormat;
      let primaryMime: string = mimeForFormat(defaultFormat);

      if (
        (defaultFormat === 'm4a' || defaultFormat === 'webm') &&
        captured.nativeBlob
      ) {
        primaryBlob = captured.nativeBlob;
        primaryFormat = captured.nativeFormat;
        primaryMime = captured.nativeMimeType;
        setEncodingProgress(100);
      } else {
        if (pcmLooksDropped && captured.nativeBlob) {
          try {
            const decoded = await decodeBlobToPcm(captured.nativeBlob);
            if (decoded.left.length > 0) {
              const decodedPeak = measurePeakAmplitude(decoded);
              if (
                decoded.left.length > finalPcm.left.length ||
                decodedPeak > pcmPeak
              ) {
                finalPcm = decoded;
              }
            }
          } catch {
            // Keep raw PCM buffer if browser cannot decode native container
          }
        }

        // Encode directly from best available PCM for lossless WAV or true 128–320 kbps MP3
        primaryFormat = defaultFormat === 'wav' ? 'wav' : 'mp3';
        primaryMime = mimeForFormat(primaryFormat);
        primaryBlob = await exportPcmAsFormat(
          finalPcm,
          primaryFormat,
          quality,
          (pct) => setEncodingProgress(pct),
        );
      }

      // Warn honestly if no audio signal was captured at all (e.g., silent tab or muted source)
      const finalPeak =
        primaryFormat === 'mp3' || primaryFormat === 'wav'
          ? measurePeakAmplitude(finalPcm)
          : pcmPeak;
      const silentWarning =
        source === 'external' && finalPeak < 0.001
          ? 'The shared screen/tab produced no audible sound during recording. Make sure audio was playing in the selected tab and "Share tab audio" or "Share system audio" was enabled.'
          : null;

      const id = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const record: RecordingRecord = {
        id,
        name: defaultRecordingName(source),
        createdAt: Date.now(),
        durationMs: captured.durationMs,
        source,
        bitrateKbps: quality,
        sampleRate: finalPcm.sampleRate,
        channels: finalPcm.right ? 2 : 1,
        format: primaryFormat,
        mimeType: primaryMime,
        sizeBytes: primaryBlob.size,
        blob: primaryBlob,
        nativeBlob: captured.nativeBlob ?? undefined,
        nativeMimeType: captured.nativeMimeType,
        nativeFormat: captured.nativeFormat,
      };

      try {
        await saveRecordingToDb(record);
      } catch {
        setErrorMessage(
          'Your recording is ready to download below, but temporary browser storage is full so it may not persist after refreshing.',
        );
      }

      if (silentWarning) {
        setErrorMessage(silentWarning);
      }

      setRecordings((prev) => [record, ...prev]);
      setSelectedId(record.id);
      setElapsedMs(0);
      setRecorderState('idle');
    } catch (err) {
      setAnalyser(null);
      setTrackMutedWarning(false);
      setRecorderState('idle');
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to finalize this recording.',
      );
    } finally {
      stoppingRef.current = false;
      setEncodingProgress(0);
    }
  };

  const handleRecordOrResume = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    setErrorMessage(null);

    if (recorderState === 'paused') {
      engine.resume();
      setRecorderState('recording');
      return;
    }

    if (recorderState !== 'idle') return;

    try {
      setTrackMutedWarning(false);
      setRecorderState('requesting');
      await engine.start(source, quality, {
        onUnexpectedEnd: () => {
          void stopAndFinalize();
        },
        onTrackMuteChange: (muted) => {
          setTrackMutedWarning(muted);
        },
      });
      setAnalyser(engine.getAnalyser());
      setElapsedMs(0);
      setRecorderState('recording');
    } catch (err) {
      setAnalyser(null);
      setTrackMutedWarning(false);
      setRecorderState('idle');
      if (err instanceof RecorderSessionError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Could not start recording.',
        );
      }
    }
  };

  const handlePause = () => {
    const engine = engineRef.current;
    if (!engine || recorderState !== 'recording') return;
    engine.pause();
    setElapsedMs(engine.getElapsedMs());
    setRecorderState('paused');
  };

  const handleRename = (id: string, nextName: string) => {
    const clean = sanitizeFilename(nextName);
    setRecordings((prev) =>
      prev.map((item) => (item.id === id ? { ...item, name: clean } : item)),
    );
    void renameRecordingInDb(id, clean).catch(() => {});
  };

  const handleDelete = (id: string) => {
    setRecordings((prev) => {
      const next = prev.filter((item) => item.id !== id);
      if (selectedId === id) {
        setSelectedId(next[0]?.id ?? null);
      }
      return next;
    });
    void deleteRecordingFromDb(id).catch(() => {});
  };

  const handleQuickDownload = (rec: RecordingRecord) => {
    const fileName = `${sanitizeFilename(rec.name)}.${rec.format}`;
    triggerFileDownload(rec.blob, fileName);
  };

  const selectedRecording = useMemo(
    () => recordings.find((r) => r.id === selectedId) ?? recordings[0] ?? null,
    [recordings, selectedId],
  );

  const isBusy =
    recorderState === 'requesting' ||
    recorderState === 'recording' ||
    recorderState === 'paused' ||
    recorderState === 'encoding';

  const statusText =
    recorderState === 'recording'
      ? 'Recording audio'
      : recorderState === 'paused'
        ? 'Paused'
        : recorderState === 'requesting'
          ? 'Waiting for permission…'
          : recorderState === 'encoding'
            ? `Encoding ${defaultFormat.toUpperCase()} (${encodingProgress}%)`
            : 'Ready';

  const permissionNote =
    source === 'studio'
      ? 'Uses internal Vusani AI Studios audio capture. No microphone or screen-sharing permission needed.'
      : source === 'microphone'
        ? 'Microphone permission is requested only when you tap Record. Audio is never recorded automatically.'
        : capabilities.supportsExternalAudio
          ? 'In the browser prompt, choose a Browser Tab and enable "Share tab audio" — or choose Entire Screen and enable "Share system audio". Only audio is recorded; video is discarded.'
          : 'Your current browser does not support screen/tab audio sharing. Choose Studio Audio or Microphone on this device.';

  return (
    <div className="min-h-screen bg-[#F6F7F6] text-[#0C100E]">
      {/* Compact single-row Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#E0E5E2] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-6 px-4 sm:px-6">
          <a
            href="#recorder"
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0 text-[#0C100E]"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              className="shrink-0"
            >
              <rect x="2" y="8" width="3" height="8" rx="1.5" fill="#0F5F2F" />
              <rect x="7.5" y="4" width="3" height="16" rx="1.5" fill="#0F5F2F" />
              <rect x="13" y="6.5" width="3" height="11" rx="1.5" fill="#0C100E" />
              <rect x="18.5" y="9" width="3" height="6" rx="1.5" fill="#0F5F2F" />
            </svg>
            <span className="text-[15px] font-bold tracking-tight">VUSANI AI STUDIOS</span>
          </a>

          <nav className="hidden items-center gap-6 text-sm font-medium text-[#4A544E] sm:flex">
            <a href="#recorder" className="hover:text-[#0C100E] transition-colors whitespace-nowrap shrink-0">
              Sound Recorder
            </a>
            <a href="#saved" className="hover:text-[#0C100E] transition-colors whitespace-nowrap shrink-0">
              Saved Takes
            </a>
          </nav>

          <a
            href="#saved"
            className="text-xs font-semibold text-[#0F5F2F] hover:text-[#0A4722] transition-colors whitespace-nowrap shrink-0 sm:hidden"
          >
            Saved ({recordings.length})
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-10">
        {/* Page Heading */}
        <div className="mb-6 sm:mb-8">
          <h1
            className="text-2xl font-bold tracking-tight text-[#0C100E] sm:text-3xl"
            style={{ textWrap: 'balance' }}
          >
            Vusani Sound Recorder
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[#4A544E]">
            Audio-only HD recorder. Capture music, studio playback, or microphone and download clean audio files straight to your device.
          </p>
        </div>

        {/* Main 2-column studio layout on desktop, clean vertical stack on Android/mobile */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          {/* Primary Recorder Deck */}
          <section
            id="recorder"
            aria-label="Audio recorder controls"
            className="rounded-2xl border border-[#E0E5E2] bg-white p-5 sm:p-6 lg:col-span-7"
          >
            {/* Audio Source Selector */}
            <div className="mb-4">
              <span className="mb-2 block text-xs font-medium text-[#4A544E]">
                Audio source
              </span>
              <div
                className="grid grid-cols-3 gap-1 rounded-xl bg-[#F6F7F6] p-1 border border-[#E0E5E2]"
                role="tablist"
                aria-label="Select audio recording source"
              >
                {[
                  { id: 'studio' as const, label: 'Studio Audio', icon: Music },
                  { id: 'microphone' as const, label: 'Microphone', icon: Mic },
                  { id: 'external' as const, label: 'Screen Audio', icon: MonitorSpeaker },
                ].map((item) => {
                  const Icon = item.icon;
                  const active = source === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      disabled={isBusy}
                      onClick={() => {
                        setSource(item.id);
                        setErrorMessage(null);
                      }}
                      className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                        active
                          ? 'bg-[#0F5F2F] text-white'
                          : 'text-[#4A544E] hover:text-[#0C100E]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>

              <p className="mt-2 text-xs leading-relaxed text-[#66726B]">
                {permissionNote}
              </p>
            </div>

            {/* Internal Studio Audio Playback Deck */}
            {source === 'studio' && (
              <div className="mb-5">
                <StudioAudioDeck disabled={recorderState === 'encoding'} />
              </div>
            )}

            {/* Live Waveform Level Visualizer */}
            <WaveformMeter
              analyser={analyser}
              active={recorderState === 'recording' || recorderState === 'paused'}
              paused={recorderState === 'paused'}
            />

            {/* Large Tabular Recording Timer */}
            <div className="mt-5 flex flex-col items-center text-center">
              <div
                className="font-mono text-5xl font-semibold tracking-tight tabular-nums text-[#0C100E] sm:text-6xl"
                aria-live="polite"
              >
                {formatTimer(elapsedMs)}
              </div>
              <div className="mt-1.5 text-xs font-medium text-[#4A544E]">
                {statusText}
                {recorderState === 'idle' && (
                  <>
                    <span className="mx-1.5 text-[#C9D2CD]" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{quality} kbps</span>
                    <span className="mx-1.5 text-[#C9D2CD]" aria-hidden="true">·</span>
                    <span>{defaultFormat.toUpperCase()}</span>
                  </>
                )}
              </div>
            </div>

            {/* Encoding Progress Bar */}
            {recorderState === 'encoding' && (
              <div className="mt-4">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E0E5E2]">
                  <div
                    className="h-full rounded-full bg-[#0F5F2F] transition-[width] duration-150"
                    style={{ width: `${encodingProgress}%` }}
                  />
                </div>
              </div>
            )}

            {/* Live Muted Track Warning */}
            {trackMutedWarning && recorderState === 'recording' && (
              <div
                role="status"
                className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  No audio signal is arriving from the shared screen/tab yet. Make sure sound is playing in that tab or window and audio sharing is enabled.
                </span>
              </div>
            )}

            {/* Error Alert */}
            {errorMessage && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3 text-xs leading-relaxed text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Primary Transport Controls: RECORD / PAUSE / STOP */}
            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-12">
              <button
                type="button"
                onClick={() => void handleRecordOrResume()}
                disabled={
                  recorderState === 'recording' ||
                  recorderState === 'requesting' ||
                  recorderState === 'encoding' ||
                  (source === 'external' && !capabilities.supportsExternalAudio)
                }
                className="flex min-h-[56px] items-center justify-center gap-2.5 rounded-xl bg-[#0F5F2F] px-6 py-3 text-sm font-bold tracking-wide text-white transition-colors hover:bg-[#0A4722] active:scale-[0.99] cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 sm:col-span-6"
              >
                {recorderState === 'requesting' || recorderState === 'encoding' ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    {recorderState === 'encoding' ? 'SAVING…' : 'CONNECTING…'}
                  </>
                ) : recorderState === 'paused' ? (
                  <>
                    <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                    RESUME
                  </>
                ) : (
                  <>
                    <Circle className="h-4 w-4 fill-current" aria-hidden="true" />
                    RECORD
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handlePause}
                disabled={recorderState !== 'recording'}
                className="flex min-h-[56px] items-center justify-center gap-2 rounded-xl border border-[#C9D2CD] bg-white px-4 py-3 text-sm font-bold tracking-wide text-[#0C100E] transition-colors hover:border-[#0C100E] hover:bg-[#F6F7F6] cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 sm:col-span-3"
              >
                <Pause className="h-4 w-4" aria-hidden="true" />
                PAUSE
              </button>

              <button
                type="button"
                onClick={() => void stopAndFinalize()}
                disabled={recorderState !== 'recording' && recorderState !== 'paused'}
                className="flex min-h-[56px] items-center justify-center gap-2 rounded-xl bg-[#0C100E] px-4 py-3 text-sm font-bold tracking-wide text-white transition-colors hover:bg-black cursor-pointer disabled:cursor-not-allowed disabled:opacity-35 sm:col-span-3"
              >
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                STOP
              </button>
            </div>

            {/* Divider */}
            <div className="my-6 border-t border-[#E0E5E2]" />

            {/* Audio Quality Selector */}
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#4A544E]">Audio quality</span>
                <span className="text-[11px] text-[#66726B]">
                  {QUALITY_OPTIONS.find((q) => q.kbps === quality)?.description}
                </span>
              </div>
              <div
                className="grid grid-cols-2 gap-2 sm:grid-cols-4"
                role="group"
                aria-label="Select audio bitrate quality"
              >
                {QUALITY_OPTIONS.map((opt) => {
                  const active = quality === opt.kbps;
                  return (
                    <button
                      key={opt.kbps}
                      type="button"
                      disabled={isBusy}
                      onClick={() => setQuality(opt.kbps)}
                      className={`flex min-h-[52px] flex-col items-center justify-center rounded-xl border px-3 py-2 text-center transition-colors cursor-pointer disabled:opacity-50 ${
                        active
                          ? 'border-[#0F5F2F] bg-[#EAF3ED] text-[#0F5F2F]'
                          : 'border-[#E0E5E2] bg-white text-[#0C100E] hover:border-[#C9D2CD]'
                      }`}
                    >
                      <span className="font-mono text-xs font-semibold tabular-nums">
                        {opt.label}
                      </span>
                      <span
                        className={`text-[11px] ${
                          active ? 'text-[#0F5F2F]' : 'text-[#66726B]'
                        }`}
                      >
                        {opt.tier}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Preferred Save Format */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-medium text-[#4A544E]">
                Default file format
              </span>
              <div
                className="inline-flex items-center gap-1 rounded-lg bg-[#F6F7F6] p-1 border border-[#E0E5E2]"
                role="group"
                aria-label="Select default audio file format"
              >
                {(
                  [
                    { id: 'mp3', label: 'MP3' },
                    { id: 'wav', label: 'WAV' },
                    capabilities.supportsMp4Recorder
                      ? { id: 'm4a', label: 'M4A' }
                      : { id: 'webm', label: 'WebM' },
                  ] as Array<{ id: ExportFormat; label: string }>
                ).map((fmt) => (
                  <button
                    key={fmt.id}
                    type="button"
                    disabled={isBusy}
                    onClick={() => setDefaultFormat(fmt.id)}
                    className={`min-h-[34px] rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                      defaultFormat === fmt.id
                        ? 'bg-[#0C100E] text-white'
                        : 'text-[#4A544E] hover:text-[#0C100E]'
                    }`}
                  >
                    {fmt.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* Right Column: Active Preview + Temporary Local Library */}
          <div className="flex flex-col gap-6 lg:col-span-5">
            {selectedRecording ? (
              <RecordingPreview
                recording={selectedRecording}
                selectedQuality={quality}
                supportsMp4Native={capabilities.supportsMp4Recorder}
                onRename={handleRename}
                onDelete={handleDelete}
              />
            ) : (
              <section className="rounded-2xl border border-[#E0E5E2] bg-white p-6">
                <h2 className="text-base font-semibold text-[#0C100E]">
                  Preview & download
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-[#66726B]">
                  When you tap Stop, your audio appears here so you can listen back, name the file, and download it straight to your device for your music player.
                </p>
              </section>
            )}

            {/* Saved Local Takes (IndexedDB) */}
            <section
              id="saved"
              aria-label="Saved local recordings"
              className="rounded-2xl border border-[#E0E5E2] bg-white p-5 sm:p-6"
            >
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-base font-semibold text-[#0C100E]">Saved takes</h2>
                <span className="font-mono text-xs tabular-nums text-[#66726B]">
                  {recordings.length} local
                </span>
              </div>

              {loadingLibrary ? (
                <p className="mt-4 text-xs text-[#66726B]">Loading saved recordings…</p>
              ) : recordings.length === 0 ? (
                <p className="mt-3 text-xs leading-relaxed text-[#66726B]">
                  No saved recordings yet. Takes are stored temporarily in your browser using IndexedDB until you delete them or clear browser data.
                </p>
              ) : (
                <ul className="mt-3 divide-y divide-[#E0E5E2]">
                  {recordings.map((rec) => {
                    const isSelected = selectedRecording?.id === rec.id;
                    return (
                      <li key={rec.id} className="py-3 first:pt-1 last:pb-0">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedId(rec.id)}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div
                              className={`truncate text-sm font-semibold ${
                                isSelected ? 'text-[#0F5F2F]' : 'text-[#0C100E]'
                              }`}
                            >
                              {rec.name}
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-[#66726B]">
                              <span className="font-mono tabular-nums">
                                {formatTimer(rec.durationMs, false)}
                              </span>
                              <span className="mx-1.5" aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums uppercase">
                                {rec.format}
                              </span>
                              <span className="mx-1.5" aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {formatBytes(rec.sizeBytes)}
                              </span>
                              <span className="mx-1.5" aria-hidden="true">·</span>
                              <span>{formatDateShort(rec.createdAt)}</span>
                            </div>
                          </button>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleQuickDownload(rec)}
                              aria-label={`Download ${rec.name}`}
                              className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#0F5F2F] transition-colors hover:bg-[#EAF3ED] cursor-pointer"
                            >
                              <Download className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(rec.id)}
                              aria-label={`Delete ${rec.name}`}
                              className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#66726B] transition-colors hover:bg-[#F6F7F6] hover:text-red-700 cursor-pointer"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </div>
      </main>

      <footer className="mx-auto max-w-5xl px-4 pb-8 pt-2 text-xs text-[#66726B] sm:px-6">
        Vusani AI Studios · Audio-only local recording stored in your browser.
      </footer>
    </div>
  );
}
