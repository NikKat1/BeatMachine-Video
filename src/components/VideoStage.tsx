import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  BeatSegment,
  RenderJobStatus,
  VideoMetadata,
} from '../shared/beatEngine.ts';
import { getSegmentOutputDuration, getTotalDuration } from '../shared/beatEngine.ts';

export type StageMode = 'original' | 'preview' | 'rendered';

interface VideoStageProps {
  video: VideoMetadata;
  mode: StageMode;
  onModeChange: (mode: StageMode) => void;
  transformedSegments: BeatSegment[];
  renderJob: RenderJobStatus | null;
  isDownloadingMp4: boolean;
  downloadProgress: number;
  onDownloadMp4: () => void;
  onCancelRender: () => void;
  activePreviewIndex: number;
  onActivePreviewIndexChange: (index: number) => void;
  currentTimeSec: number;
  onCurrentTimeChange: (sec: number) => void;
  seekRequest: { time: number; seq: number } | null;
  previewSeekIndex: { index: number; seq: number } | null;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const mins = Math.floor(sec / 60);
  const secs = Math.floor(sec % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatBytes(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export const VideoStage: React.FC<VideoStageProps> = ({
  video,
  mode,
  onModeChange,
  transformedSegments,
  renderJob,
  isDownloadingMp4,
  downloadProgress,
  onDownloadMp4,
  onCancelRender,
  activePreviewIndex,
  onActivePreviewIndexChange,
  currentTimeSec,
  onCurrentTimeChange,
  seekRequest,
  previewSeekIndex,
}) => {
  const sourceVideoRef = useRef<HTMLVideoElement | null>(null);
  const renderedVideoRef = useRef<HTMLVideoElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [previewProgressSec, setPreviewProgressSec] = useState(0);
  const [renderedTimeSec, setRenderedTimeSec] = useState(0);

  const isPlayingRef = useRef(false);
  const modeRef = useRef<StageMode>(mode);
  const segmentsRef = useRef<BeatSegment[]>(transformedSegments);
  const segIndexRef = useRef(0);
  const segStartedWallRef = useRef(0);
  const lastSeekSeqRef = useRef(0);
  const lastPreviewSeqRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  modeRef.current = mode;
  segmentsRef.current = transformedSegments;

  const totalPreviewDuration = getTotalDuration(transformedSegments);
  const currentSeg = transformedSegments[activePreviewIndex] ?? null;
  const isBlackout =
    mode === 'preview' &&
    isPlaying &&
    Boolean(currentSeg?.silence && currentSeg.silenceVisual === 'black');
  const isWhiteout =
    mode === 'preview' &&
    isPlaying &&
    Boolean(currentSeg?.silence && currentSeg.silenceVisual === 'white');
  const isReversingNow =
    mode === 'preview' && isPlaying && Boolean(currentSeg?.reverse && !currentSeg?.silence);

  const enterPreviewSegment = (index: number) => {
    const vid = sourceVideoRef.current;
    const segs = segmentsRef.current;
    if (!vid || segs.length === 0) return;

    const clamped = Math.max(0, Math.min(segs.length - 1, index));
    const seg = segs[clamped];
    segIndexRef.current = clamped;
    segStartedWallRef.current = performance.now();
    onActivePreviewIndexChange(clamped);

    if (seg.silence) {
      vid.pause();
      if (seg.silenceVisual === 'freeze') {
        vid.currentTime = seg.start;
      }
      vid.muted = true;
    } else if (seg.reverse) {
      vid.pause();
      vid.muted = true;
      vid.currentTime = Math.max(0, seg.end - 0.01);
    } else {
      vid.muted = isMuted;
      vid.playbackRate = Math.max(0.5, Math.min(2.5, seg.speed || 1));
      if (Math.abs(vid.currentTime - seg.start) > 0.08) {
        vid.currentTime = seg.start;
      }
      if (vid.paused) {
        void vid.play().catch(() => {});
      }
    }
  };

  useEffect(() => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const srcVid = sourceVideoRef.current;
    const renVid = renderedVideoRef.current;
    if (srcVid) {
      srcVid.pause();
      srcVid.playbackRate = 1;
      srcVid.muted = isMuted;
    }
    if (renVid) {
      renVid.pause();
    }
  }, [mode, video.id]);

  useEffect(() => {
    const srcVid = sourceVideoRef.current;
    if (srcVid && !(mode === 'preview' && (currentSeg?.silence || currentSeg?.reverse))) {
      srcVid.muted = isMuted;
    }
    if (renderedVideoRef.current) {
      renderedVideoRef.current.muted = isMuted;
    }
  }, [isMuted, mode, currentSeg?.silence, currentSeg?.reverse]);

  useEffect(() => {
    if (!seekRequest || seekRequest.seq === lastSeekSeqRef.current) return;
    lastSeekSeqRef.current = seekRequest.seq;
    if (mode === 'original' && sourceVideoRef.current) {
      sourceVideoRef.current.currentTime = seekRequest.time;
      onCurrentTimeChange(seekRequest.time);
    }
  }, [seekRequest, mode, onCurrentTimeChange]);

  useEffect(() => {
    if (!previewSeekIndex || previewSeekIndex.seq === lastPreviewSeqRef.current) return;
    lastPreviewSeqRef.current = previewSeekIndex.seq;
    if (mode !== 'preview') {
      onModeChange('preview');
    }
    segIndexRef.current = previewSeekIndex.index;
    onActivePreviewIndexChange(previewSeekIndex.index);

    let acc = 0;
    for (let i = 0; i < previewSeekIndex.index && i < transformedSegments.length; i++) {
      acc += getSegmentOutputDuration(transformedSegments[i]);
    }
    setPreviewProgressSec(acc);

    const seg = transformedSegments[previewSeekIndex.index];
    if (seg && sourceVideoRef.current) {
      sourceVideoRef.current.currentTime = seg.reverse ? seg.end : seg.start;
      onCurrentTimeChange(seg.start);
      if (isPlayingRef.current) {
        enterPreviewSegment(previewSeekIndex.index);
      }
    }
  }, [previewSeekIndex]);

  useEffect(() => {
    if (mode !== 'preview' || !isPlaying) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    const tick = () => {
      if (!isPlayingRef.current || modeRef.current !== 'preview') return;
      const vid = sourceVideoRef.current;
      const segs = segmentsRef.current;
      if (!vid || segs.length === 0) return;

      const idx = segIndexRef.current;
      const seg = segs[idx];
      if (!seg) {
        isPlayingRef.current = false;
        setIsPlaying(false);
        vid.pause();
        return;
      }

      const elapsedSec = (performance.now() - segStartedWallRef.current) / 1000;
      const segDur = getSegmentOutputDuration(seg);

      if (seg.reverse && !seg.silence) {
        const targetT = Math.max(seg.start, seg.end - elapsedSec * (seg.speed || 1));
        if (Math.abs(vid.currentTime - targetT) > 0.025) {
          vid.currentTime = targetT;
        }
        onCurrentTimeChange(targetT);
      } else if (!seg.silence) {
        onCurrentTimeChange(vid.currentTime);
      }

      let acc = 0;
      for (let i = 0; i < idx; i++) acc += getSegmentOutputDuration(segs[i]);
      setPreviewProgressSec(acc + Math.min(elapsedSec, segDur));

      if (elapsedSec >= segDur) {
        const nextIdx = idx + 1;
        if (nextIdx >= segs.length) {
          isPlayingRef.current = false;
          setIsPlaying(false);
          vid.pause();
          segIndexRef.current = 0;
          onActivePreviewIndexChange(0);
          setPreviewProgressSec(0);
          return;
        }
        enterPreviewSegment(nextIdx);
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [mode, isPlaying]);

  const togglePlay = () => {
    if (mode === 'rendered') {
      const vid = renderedVideoRef.current;
      if (!vid) return;
      if (vid.paused) {
        void vid.play().catch(() => {});
        setIsPlaying(true);
      } else {
        vid.pause();
        setIsPlaying(false);
      }
      return;
    }

    if (mode === 'original') {
      const vid = sourceVideoRef.current;
      if (!vid) return;
      if (vid.paused) {
        vid.playbackRate = 1;
        vid.muted = isMuted;
        void vid.play().catch(() => {});
        setIsPlaying(true);
      } else {
        vid.pause();
        setIsPlaying(false);
      }
      return;
    }

    if (transformedSegments.length === 0) return;
    if (isPlayingRef.current) {
      isPlayingRef.current = false;
      setIsPlaying(false);
      sourceVideoRef.current?.pause();
    } else {
      isPlayingRef.current = true;
      setIsPlaying(true);
      const startIdx =
        segIndexRef.current >= transformedSegments.length ? 0 : segIndexRef.current;
      enterPreviewSegment(startIdx);
    }
  };

  const resetPlayhead = () => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    if (mode === 'rendered' && renderedVideoRef.current) {
      renderedVideoRef.current.pause();
      renderedVideoRef.current.currentTime = 0;
      setRenderedTimeSec(0);
      return;
    }
    if (sourceVideoRef.current) {
      sourceVideoRef.current.pause();
      sourceVideoRef.current.currentTime = 0;
    }
    segIndexRef.current = 0;
    onActivePreviewIndexChange(0);
    setPreviewProgressSec(0);
    onCurrentTimeChange(0);
  };

  const isRendering =
    renderJob && (renderJob.status === 'queued' || renderJob.status === 'processing');
  const hasRenderedVideo = renderJob?.status === 'done' && Boolean(renderJob.outputUrl);

  return (
    <section className="flex flex-col bg-[#13161B] border border-white/[0.08] rounded-2xl overflow-hidden">
      {/* Clean Mode Switch */}
      <div className="flex items-center justify-between gap-3 px-3 sm:px-4 py-2.5 border-b border-white/[0.08]">
        <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 bg-[#0B0D10] rounded-xl border border-white/[0.06] w-full sm:w-auto">
          <button
            type="button"
            onClick={() => onModeChange('preview')}
            className={`min-h-[38px] px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'preview'
                ? 'bg-[#1F242D] text-white'
                : 'text-[#8B93A3] hover:text-white'
            }`}
          >
            Превью
          </button>
          <button
            type="button"
            onClick={() => onModeChange('original')}
            className={`min-h-[38px] px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'original'
                ? 'bg-[#1F242D] text-white'
                : 'text-[#8B93A3] hover:text-white'
            }`}
          >
            Оригинал
          </button>
          <button
            type="button"
            disabled={!hasRenderedVideo}
            onClick={() => hasRenderedVideo && onModeChange('rendered')}
            className={`min-h-[38px] px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
              !hasRenderedVideo
                ? 'text-[#4E5666] cursor-not-allowed'
                : mode === 'rendered'
                  ? 'bg-[#16A34A] text-white cursor-pointer'
                  : 'text-[#8B93A3] hover:text-white cursor-pointer'
            }`}
          >
            Готовое MP4
          </button>
        </div>

        <div className="hidden sm:flex items-center gap-2 text-xs font-mono text-[#8B93A3] truncate">
          <span className="truncate max-w-[160px] text-[#D2D7E0]">{video.filename}</span>
          <span aria-hidden="true">·</span>
          <span>{video.detectedBpm.toFixed(0)} BPM</span>
        </div>
      </div>

      {/* Video Viewport (tap to play/pause) */}
      <div
        onClick={togglePlay}
        className="relative aspect-video w-full bg-black flex items-center justify-center overflow-hidden cursor-pointer select-none"
      >
        <video
          ref={sourceVideoRef}
          src={video.streamUrl}
          playsInline
          preload="auto"
          onTimeUpdate={(e) => {
            if (mode === 'original') {
              onCurrentTimeChange(e.currentTarget.currentTime);
            }
          }}
          onEnded={() => {
            if (mode === 'original') setIsPlaying(false);
          }}
          className={`w-full h-full object-contain ${mode === 'rendered' ? 'hidden' : 'block'}`}
        />

        {hasRenderedVideo && renderJob?.outputUrl && (
          <video
            ref={renderedVideoRef}
            key={renderJob.jobId}
            src={renderJob.outputUrl}
            playsInline
            onTimeUpdate={(e) => setRenderedTimeSec(e.currentTarget.currentTime)}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            className={`w-full h-full object-contain ${mode === 'rendered' ? 'block' : 'hidden'}`}
          />
        )}

        {/* Black/White Silence Preview */}
        {isBlackout && (
          <div className="absolute inset-0 bg-black flex items-center justify-center pointer-events-none">
            <span className="font-mono text-xs text-white/45">Чёрный экран · тишина</span>
          </div>
        )}
        {isWhiteout && (
          <div className="absolute inset-0 bg-white flex items-center justify-center pointer-events-none">
            <span className="font-mono text-xs text-black/45">Белый экран · тишина</span>
          </div>
        )}

        {/* Subtle Center Play Icon when Paused */}
        {!isPlaying && !isRendering && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/20 pointer-events-none">
            <div className="w-14 h-14 rounded-full bg-black/70 border border-white/20 flex items-center justify-center text-white">
              <Play className="w-6 h-6 ml-0.5" />
            </div>
          </div>
        )}

        {/* Active Beat Corner Indicator */}
        {mode === 'preview' && currentSeg && isPlaying && (
          <div className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-black/75 text-xs font-mono text-white/90 flex items-center gap-2 pointer-events-none">
            <span>
              Бит {activePreviewIndex + 1}/{transformedSegments.length}
            </span>
            {isReversingNow && <span className="text-[#FF6B6B]">◀ Ревёрс</span>}
          </div>
        )}

        {/* Render Progress Overlay */}
        {isRendering && renderJob && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/85 to-transparent p-4 pt-8"
          >
            <div className="flex items-center justify-between gap-3 mb-2">
              <div className="flex items-center gap-2 text-xs font-medium text-white truncate">
                <Loader2 className="w-4 h-4 animate-spin text-[#F95738] shrink-0" />
                <span className="truncate">
                  {renderJob.stage || 'Конвертация в MP4…'} ({renderJob.progress}%)
                </span>
              </div>
              <button
                type="button"
                onClick={onCancelRender}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-white/85 bg-white/15 rounded-lg cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
                Отмена
              </button>
            </div>
            <div className="w-full h-1.5 bg-white/15 rounded-full overflow-hidden">
              <div
                className="h-full bg-[#F95738] transition-all duration-200"
                style={{ width: `${Math.max(4, renderJob.progress)}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Touch-Friendly Transport Controls */}
      <div className="flex items-center justify-between gap-2 px-3 sm:px-4 py-2.5 border-t border-white/[0.08] bg-[#101318]">
        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="w-11 h-11 rounded-xl bg-[#F95738] hover:bg-[#ff6a4d] text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
            aria-label={isPlaying ? 'Пауза' : 'Воспроизвести'}
          >
            {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
          </button>

          <button
            type="button"
            onClick={resetPlayhead}
            className="w-11 h-11 rounded-xl bg-[#1A1E25] hover:bg-[#232933] text-[#C8CFD9] flex items-center justify-center transition-colors cursor-pointer shrink-0"
            aria-label="В начало"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setIsMuted((m) => !m)}
            className="w-11 h-11 rounded-xl bg-[#1A1E25] hover:bg-[#232933] text-[#C8CFD9] flex items-center justify-center transition-colors cursor-pointer shrink-0"
            aria-label={isMuted ? 'Включить звук' : 'Выключить звук'}
          >
            {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <div className="ml-1 font-mono text-xs text-[#D2D7E0] tabular-nums whitespace-nowrap">
            {mode === 'preview' ? (
              <>
                {formatTime(previewProgressSec)}{' '}
                <span className="text-[#6E7787]">/ {formatTime(totalPreviewDuration)}</span>
              </>
            ) : mode === 'rendered' ? (
              <>
                {formatTime(renderedTimeSec)}{' '}
                <span className="text-[#6E7787]">
                  / {formatTime(renderJob?.outputDuration ?? totalPreviewDuration)}
                </span>
              </>
            ) : (
              <>
                {formatTime(currentTimeSec)}{' '}
                <span className="text-[#6E7787]">/ {formatTime(video.duration)}</span>
              </>
            )}
          </div>
        </div>

        {/* Direct MP4 Download Button when Ready (Uses chunked Blob download, never navigates iframe) */}
        {hasRenderedVideo && renderJob?.outputUrl ? (
          <button
            type="button"
            disabled={isDownloadingMp4}
            onClick={onDownloadMp4}
            className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold rounded-xl bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isDownloadingMp4 ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{downloadProgress}%</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                <span>MP4 {formatBytes(renderJob.outputSizeBytes)}</span>
              </>
            )}
          </button>
        ) : renderJob?.status === 'error' ? (
          <span className="text-xs text-[#F87171] truncate max-w-[160px]" title={renderJob.error}>
            Ошибка рендера
          </span>
        ) : null}
      </div>
    </section>
  );
};
