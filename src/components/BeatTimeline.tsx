import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Minus, Plus, RotateCcw, SlidersHorizontal } from 'lucide-react';
import type {
  BeatGridConfig,
  BeatSegment,
  VideoMetadata,
} from '../shared/beatEngine.ts';
import { clamp, getTotalDuration } from '../shared/beatEngine.ts';

interface BeatTimelineProps {
  video: VideoMetadata;
  grid: BeatGridConfig;
  onGridChange: (next: BeatGridConfig) => void;
  beatTimestamps: number[];
  originalSegments: BeatSegment[];
  transformedSegments: BeatSegment[];
  currentTimeSec: number;
  activePreviewIndex: number;
  isPreviewMode: boolean;
  onSeekOriginal: (timeSec: number) => void;
  onSeekPreviewBeat: (index: number) => void;
}

export const BeatTimeline: React.FC<BeatTimelineProps> = ({
  video,
  grid,
  onGridChange,
  beatTimestamps,
  originalSegments,
  transformedSegments,
  currentTimeSec,
  activePreviewIndex,
  isPreviewMode,
  onSeekOriginal,
  onSeekPreviewBeat,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tapTimesRef = useRef<number[]>([]);
  const [tapHint, setTapHint] = useState<string>('');
  const [settingsOpen, setSettingsOpen] = useState(false);

  const outputDur = getTotalDuration(transformedSegments);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(260, Math.floor(rect.width));
    const h = Math.max(64, Math.floor(rect.height));

    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = '#0D1015';
    ctx.fillRect(0, 0, w, h);

    const dur = Math.max(0.1, video.duration);
    const trimStart = clamp(grid.trimStartSec, 0, dur);
    const trimEnd = clamp(grid.trimEndSec > trimStart ? grid.trimEndSec : dur, trimStart, dur);

    // Waveform bars
    const bins = video.waveform.length;
    if (bins > 0) {
      const barW = w / bins;
      for (let i = 0; i < bins; i++) {
        const amp = video.waveform[i];
        const barH = Math.max(3, amp * (h * 0.76));
        const x = i * barW;
        const t = (i / bins) * dur;
        const inRange = t >= trimStart && t <= trimEnd;
        ctx.fillStyle = inRange ? 'rgba(139, 147, 163, 0.5)' : 'rgba(70, 76, 88, 0.22)';
        ctx.fillRect(x + 0.5, (h - barH) / 2, Math.max(1, barW - 1), barH);
      }
    }

    // Beat markers
    for (let i = 0; i < beatTimestamps.length; i++) {
      const t = beatTimestamps[i];
      const x = (t / dur) * w;
      const isBarStart = i % 4 === 0;
      ctx.strokeStyle = isBarStart
        ? 'rgba(249, 87, 56, 0.65)'
        : 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = isBarStart ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    // Trim mask
    const startX = (trimStart / dur) * w;
    const endX = (trimEnd / dur) * w;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    if (startX > 0) ctx.fillRect(0, 0, startX, h);
    if (endX < w) ctx.fillRect(endX, 0, w - endX, h);

    // Playhead
    const playX = clamp((currentTimeSec / dur) * w, 0, w);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playX, 0);
    ctx.lineTo(playX, h);
    ctx.stroke();
  }, [
    video.waveform,
    video.duration,
    beatTimestamps,
    grid.trimStartSec,
    grid.trimEndSec,
    currentTimeSec,
  ]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    onSeekOriginal(ratio * video.duration);
  };

  const handleTapTempo = () => {
    const now = performance.now();
    const recent = tapTimesRef.current.filter((t) => now - t < 2500);
    recent.push(now);
    tapTimesRef.current = recent.slice(-8);

    if (recent.length >= 2) {
      let sumDiff = 0;
      for (let i = 1; i < recent.length; i++) {
        sumDiff += recent[i] - recent[i - 1];
      }
      const avgMs = sumDiff / (recent.length - 1);
      const bpm = Number(clamp(60000 / avgMs, 40, 240).toFixed(1));
      onGridChange({ ...grid, mode: 'manual', bpm });
      setTapHint(`${bpm}`);
    } else {
      setTapHint('…');
    }
  };

  const offsetMs = Math.round(grid.offsetSec * 1000);
  const visibleMapSegments = transformedSegments.slice(0, 120);

  return (
    <section className="bg-[#13161B] border border-white/[0.08] rounded-2xl overflow-hidden">
      {/* Simple Header with Collapsible Rhythm Tuning */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-white/[0.08]">
        <div className="min-w-0">
          <h2 className="font-display text-sm font-semibold text-white">Карта битов</h2>
          <p className="text-xs font-mono text-[#8B93A3] truncate tabular-nums">
            {originalSegments.length} → {transformedSegments.length} битов · {outputDur.toFixed(1)}с
          </p>
        </div>

        <button
          type="button"
          onClick={() => setSettingsOpen((o) => !o)}
          className="min-h-[44px] inline-flex items-center gap-2 px-3 text-xs font-medium bg-[#1A1E25] hover:bg-[#242A34] text-[#D2D7E0] border border-white/[0.08] rounded-xl transition-colors cursor-pointer shrink-0 whitespace-nowrap"
        >
          <SlidersHorizontal className="w-3.5 h-3.5 text-[#F95738]" />
          <span>Ритм ({grid.mode === 'auto' ? `${video.detectedBpm.toFixed(0)}` : grid.bpm} BPM)</span>
          {settingsOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
      </div>

      {/* Collapsible Rhythm & Trim Settings (Hidden by Default for Clean Mobile UX) */}
      {settingsOpen && (
        <div className="px-4 py-3.5 bg-[#0E1116] border-b border-white/[0.08] space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Auto vs Manual Mode */}
            <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0D10] rounded-xl border border-white/[0.06]">
              <button
                type="button"
                onClick={() => onGridChange({ ...grid, mode: 'auto' })}
                className={`min-h-[38px] text-xs font-medium rounded-lg cursor-pointer ${
                  grid.mode === 'auto' ? 'bg-[#1F242D] text-white' : 'text-[#8B93A3]'
                }`}
              >
                Авто-биты
              </button>
              <button
                type="button"
                onClick={() => onGridChange({ ...grid, mode: 'manual' })}
                className={`min-h-[38px] text-xs font-medium rounded-lg cursor-pointer ${
                  grid.mode === 'manual' ? 'bg-[#1F242D] text-white' : 'text-[#8B93A3]'
                }`}
              >
                Ручной BPM
              </button>
            </div>

            {/* BPM + Tap Tempo */}
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={40}
                max={240}
                step={0.5}
                value={grid.bpm}
                onChange={(e) =>
                  onGridChange({
                    ...grid,
                    mode: 'manual',
                    bpm: clamp(Number(e.target.value) || 120, 40, 240),
                  })
                }
                aria-label="BPM"
                className="min-h-[44px] w-24 px-3 text-xs font-mono bg-[#0B0D10] border border-white/[0.1] rounded-xl text-white focus:outline-none focus:border-[#F95738]"
              />
              <button
                type="button"
                onClick={handleTapTempo}
                className="flex-1 min-h-[44px] px-3 text-xs font-medium bg-[#1A1E25] hover:bg-[#242A34] text-white border border-white/[0.08] rounded-xl cursor-pointer whitespace-nowrap"
              >
                Tap темп {tapHint ? `(${tapHint})` : ''}
              </button>
            </div>

            {/* Offset & Subdivision */}
            <div className="flex items-center justify-between gap-2 px-3 rounded-xl bg-[#0B0D10] border border-white/[0.08]">
              <span className="text-xs text-[#8B93A3]">Сдвиг</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    onGridChange({ ...grid, offsetSec: clamp(grid.offsetSec - 0.02, -2, 2) })
                  }
                  className="w-9 h-9 flex items-center justify-center rounded-lg bg-[#1A1E25] text-white cursor-pointer"
                  aria-label="Сдвиг назад"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono text-xs text-white w-14 text-center tabular-nums">
                  {offsetMs >= 0 ? `+${offsetMs}` : offsetMs}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onGridChange({ ...grid, offsetSec: clamp(grid.offsetSec + 0.02, -2, 2) })
                  }
                  className="w-9 h-9 flex items-center justify-center rounded-lg bg-[#1A1E25] text-white cursor-pointer"
                  aria-label="Сдвиг вперёд"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Subdivision */}
            <div className="grid grid-cols-3 gap-1 p-1 bg-[#0B0D10] rounded-xl border border-white/[0.06]">
              {([0.5, 1, 2] as const).map((sub) => (
                <button
                  key={sub}
                  type="button"
                  onClick={() => onGridChange({ ...grid, subdivision: sub })}
                  className={`min-h-[38px] text-xs font-mono rounded-lg cursor-pointer ${
                    grid.subdivision === sub ? 'bg-[#1F242D] text-white' : 'text-[#8B93A3]'
                  }`}
                >
                  {sub}×
                </button>
              ))}
            </div>
          </div>

          {/* Trim Range Row */}
          <div className="flex flex-wrap items-center gap-2 text-xs pt-1">
            <span className="text-[#8B93A3]">Отрезок видео (сек):</span>
            <input
              type="number"
              min={0}
              max={Math.max(0, video.duration - 0.5)}
              step={0.5}
              value={Number(grid.trimStartSec.toFixed(1))}
              onChange={(e) => {
                const v = clamp(
                  Number(e.target.value) || 0,
                  0,
                  Math.max(0, grid.trimEndSec - 0.5)
                );
                onGridChange({ ...grid, trimStartSec: v });
              }}
              className="min-h-[40px] w-20 px-2.5 font-mono bg-[#0B0D10] border border-white/[0.1] rounded-xl text-white"
              aria-label="Начало отрезка"
            />
            <span className="text-[#6E7787]">—</span>
            <input
              type="number"
              min={0.5}
              max={Number(video.duration.toFixed(1))}
              step={0.5}
              value={Number(grid.trimEndSec.toFixed(1))}
              onChange={(e) => {
                const v = clamp(
                  Number(e.target.value) || video.duration,
                  grid.trimStartSec + 0.5,
                  video.duration
                );
                onGridChange({ ...grid, trimEndSec: v });
              }}
              className="min-h-[40px] w-20 px-2.5 font-mono bg-[#0B0D10] border border-white/[0.1] rounded-xl text-white"
              aria-label="Конец отрезка"
            />
            {(grid.trimStartSec > 0.05 || grid.trimEndSec < video.duration - 0.05) && (
              <button
                type="button"
                onClick={() =>
                  onGridChange({ ...grid, trimStartSec: 0, trimEndSec: video.duration })
                }
                className="min-h-[40px] px-3 inline-flex items-center gap-1.5 rounded-xl bg-[#1A1E25] text-[#D2D7E0] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Всё видео
              </button>
            )}
          </div>
        </div>
      )}

      {/* Compact Waveform + Swipeable Beat Tiles */}
      <div className="p-3 sm:p-4 space-y-3">
        <div className="relative w-full h-16 rounded-xl overflow-hidden border border-white/[0.06] cursor-pointer">
          <canvas ref={canvasRef} onClick={handleCanvasClick} className="w-full h-full block" />
        </div>

        {transformedSegments.length === 0 ? (
          <div className="py-4 text-center text-xs text-[#FCA5A5] bg-[#2A1519]/60 rounded-xl border border-[#F87171]/25">
            Все биты удалены. Измените или отключите эффект удаления.
          </div>
        ) : (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
            {visibleMapSegments.map((seg, idx) => {
              const isActive = isPreviewMode && idx === activePreviewIndex;
              const isSilence = seg.silence;
              const isRev = seg.reverse && !isSilence;
              const isSwapped =
                !isSilence &&
                (seg.tags.includes('swap') ||
                  seg.tags.includes('shuffle') ||
                  seg.tags.includes('remap') ||
                  seg.tags.includes('replace'));
              const isSpeedOrRepeat =
                !isSilence &&
                (seg.speed !== 1 ||
                  seg.tags.includes('repeat') ||
                  seg.tags.includes('stutter') ||
                  seg.tags.includes('cut'));

              let tileClasses =
                'bg-[#1A1E25] border-white/[0.08] text-[#C8CFD9]';
              if (isSilence) {
                tileClasses =
                  seg.silenceVisual === 'white'
                    ? 'bg-white border-white/60 text-black'
                    : 'bg-black border-dashed border-white/30 text-white/55';
              } else if (isRev) {
                tileClasses = 'bg-[#2A1519] border-[#F87171]/40 text-[#FCA5A5]';
              } else if (isSwapped) {
                tileClasses = 'bg-[#261E12] border-[#F59E0B]/40 text-[#FCD34D]';
              } else if (isSpeedOrRepeat) {
                tileClasses = 'bg-[#12222E] border-[#38BDF8]/35 text-[#7DD3FC]';
              }

              return (
                <button
                  key={`${idx}-${seg.originalBeat}-${seg.start}`}
                  type="button"
                  onClick={() => onSeekPreviewBeat(idx)}
                  className={`flex flex-col items-center justify-center min-w-[44px] h-11 px-1.5 rounded-xl border text-xs font-mono tabular-nums transition-colors shrink-0 cursor-pointer ${tileClasses} ${
                    isActive ? 'ring-2 ring-[#F95738]' : ''
                  }`}
                >
                  <span className="leading-none font-semibold">
                    {isSilence ? '■' : seg.originalBeat}
                  </span>
                  <span className="text-[10px] leading-none mt-1 opacity-80">
                    {isSilence
                      ? '0'
                      : isRev
                        ? '◀'
                        : seg.speed !== 1
                          ? `${seg.speed}×`
                          : isSwapped
                            ? '⇄'
                            : idx + 1}
                  </span>
                </button>
              );
            })}
            {transformedSegments.length > visibleMapSegments.length && (
              <span className="px-2 text-xs font-mono text-[#7D8596] whitespace-nowrap shrink-0">
                +{transformedSegments.length - visibleMapSegments.length}
              </span>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
