import { useRef, useState } from 'react';
import { FolderOpen, Pause, Play, Volume2 } from 'lucide-react';
import {
  BUILTIN_STUDIO_TRACKS,
  sharedStudioAudioBus,
  type StudioTrackId,
} from '../audio/studioAudio';

interface StudioAudioDeckProps {
  disabled?: boolean;
}

export function StudioAudioDeck({ disabled = false }: StudioAudioDeckProps) {
  const [selectedTrack, setSelectedTrack] = useState<StudioTrackId>(
    sharedStudioAudioBus.getCurrentTrackId(),
  );
  const [isPlaying, setIsPlaying] = useState(sharedStudioAudioBus.getPlaying());
  const [volume, setVolume] = useState(sharedStudioAudioBus.getVolume());
  const [customFileName, setCustomFileName] = useState(
    sharedStudioAudioBus.getCustomFileName(),
  );
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleToggleTrack = async (trackId: StudioTrackId) => {
    setError(null);
    try {
      if (isPlaying && selectedTrack === trackId) {
        sharedStudioAudioBus.stop();
        setIsPlaying(false);
        return;
      }
      setSelectedTrack(trackId);
      await sharedStudioAudioBus.play(trackId);
      setIsPlaying(true);
    } catch (err) {
      setIsPlaying(false);
      setError(err instanceof Error ? err.message : 'Unable to start studio playback.');
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    try {
      const label = sharedStudioAudioBus.loadCustomFile(file);
      setCustomFileName(label);
      setSelectedTrack('custom-file');
      await sharedStudioAudioBus.play('custom-file');
      setIsPlaying(true);
    } catch {
      setError('Could not load that audio file. Choose an MP3, WAV, M4A, or OGG file.');
    }
  };

  const handleVolumeChange = (next: number) => {
    setVolume(next);
    sharedStudioAudioBus.setVolume(next);
  };

  return (
    <div className="rounded-xl bg-[#F6F7F6] p-4 border border-[#E0E5E2]">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-[#0C100E]">
            Studio playback source
          </h3>
          <p className="text-xs text-[#66726B]">
            Play a studio loop or load your own audio track to capture internally.
          </p>
        </div>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={disabled}
          className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-[#C9D2CD] bg-white px-3 py-1.5 text-xs font-medium text-[#0C100E] transition-colors hover:bg-[#EAF3ED] hover:border-[#0F5F2F] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
          Load Audio File
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*"
          onChange={handleFileChange}
          className="hidden"
        />
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {BUILTIN_STUDIO_TRACKS.map((track) => {
          const playingThis = isPlaying && selectedTrack === track.id;
          return (
            <button
              key={track.id}
              type="button"
              onClick={() => void handleToggleTrack(track.id)}
              className={`flex min-h-[48px] items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                playingThis
                  ? 'border-[#0F5F2F] bg-[#0F5F2F] text-white'
                  : 'border-[#E0E5E2] bg-white text-[#0C100E] hover:border-[#0F5F2F]'
              }`}
            >
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold">{track.title}</div>
                <div
                  className={`truncate text-[11px] ${
                    playingThis ? 'text-white/80' : 'text-[#66726B]'
                  }`}
                >
                  {track.subtitle}
                </div>
              </div>
              {playingThis ? (
                <Pause className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <Play className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>

      {customFileName && (
        <button
          type="button"
          onClick={() => void handleToggleTrack('custom-file')}
          className={`mt-2 flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
            isPlaying && selectedTrack === 'custom-file'
              ? 'border-[#0F5F2F] bg-[#0F5F2F] text-white'
              : 'border-[#E0E5E2] bg-white text-[#0C100E] hover:border-[#0F5F2F]'
          }`}
        >
          <span className="truncate text-xs font-medium">
            Loaded file: {customFileName}
          </span>
          {isPlaying && selectedTrack === 'custom-file' ? (
            <Pause className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <Play className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
        </button>
      )}

      <div className="mt-3 flex items-center gap-3">
        <Volume2 className="h-4 w-4 shrink-0 text-[#4A544E]" aria-hidden="true" />
        <input
          type="range"
          min={0}
          max={1}
          step={0.02}
          value={volume}
          onChange={(e) => handleVolumeChange(Number(e.target.value))}
          aria-label="Studio playback volume"
          className="vusani-slider w-full"
        />
        <span className="w-9 text-right font-mono text-[11px] tabular-nums text-[#4A544E]">
          {Math.round(volume * 100)}%
        </span>
      </div>

      {error && (
        <p className="mt-2 text-xs text-red-700" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
