import { useEffect, useRef } from 'react';

interface WaveformMeterProps {
  analyser: AnalyserNode | null;
  active: boolean;
  paused: boolean;
}

export function WaveformMeter({ analyser, active, paused }: WaveformMeterProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const barCount = 48;
    const smoothed = new Float32Array(barCount);
    const freqData = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
    let rafId = 0;

    const drawFrame = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(1, Math.round(rect.width * dpr));
      const targetH = Math.max(1, Math.round(rect.height * dpr));

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Subtle center baseline
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fillRect(0, Math.round(h / 2) - Math.max(1, dpr * 0.5), w, Math.max(1, dpr));

      if (active && !paused && analyser && freqData) {
        analyser.getByteFrequencyData(freqData);
        const usableBins = Math.min(freqData.length, 96);
        for (let i = 0; i < barCount; i++) {
          const binStart = Math.floor((i / barCount) * usableBins);
          const binEnd = Math.max(binStart + 1, Math.floor(((i + 1) / barCount) * usableBins));
          let sum = 0;
          for (let b = binStart; b < binEnd; b++) {
            sum += freqData[b];
          }
          const avg = sum / ((binEnd - binStart) * 255);
          // Slight center emphasis gives studio meter symmetry while remaining 100% signal-driven
          const shaped = Math.pow(avg, 0.85);
          smoothed[i] = smoothed[i] * 0.58 + shaped * 0.42;
        }
      } else {
        for (let i = 0; i < barCount; i++) {
          smoothed[i] *= 0.82;
        }
      }

      const padX = Math.round(w * 0.03);
      const drawW = w - padX * 2;
      const step = drawW / barCount;
      const barW = Math.max(2 * dpr, Math.floor(step * 0.56));
      const maxHalfH = h * 0.42;
      const minHalfH = 2.5 * dpr;
      const midY = h / 2;

      for (let i = 0; i < barCount; i++) {
        const level = smoothed[i];
        const halfH = Math.max(minHalfH, level * maxHalfH);
        const x = Math.round(padX + i * step + (step - barW) / 2);

        if (!active) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
        } else if (paused) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
        } else if (level > 0.72) {
          ctx.fillStyle = '#4ADE80';
        } else if (level > 0.12) {
          ctx.fillStyle = '#1E8E49';
        } else {
          ctx.fillStyle = 'rgba(30, 142, 73, 0.42)';
        }

        const r = Math.min(barW / 2, 3 * dpr);
        drawRoundedRect(ctx, x, midY - halfH, barW, halfH * 2, r);
      }

      if (active) {
        rafId = requestAnimationFrame(drawFrame);
      } else {
        // Settle idle decay smoothly a few frames
        const stillVisible = smoothed.some((v) => v > 0.01);
        if (stillVisible) {
          rafId = requestAnimationFrame(drawFrame);
        }
      }
    };

    drawFrame();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [analyser, active, paused]);

  return (
    <div className="w-full overflow-hidden rounded-xl bg-[#0C100E] px-2 py-3 sm:px-3">
      <canvas
        ref={canvasRef}
        className="block h-[76px] w-full sm:h-[88px]"
        aria-label="Live audio input level visualizer"
      />
    </div>
  );
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.fill();
}
