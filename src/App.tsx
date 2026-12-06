import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Download, Film, Layers, Loader2, Sparkles, Upload } from 'lucide-react';
import {
  applyEffectChain,
  buildBeatTimestamps,
  createDefaultEffect,
  timestampsToSegments,
  type BeatEffect,
  type BeatGridConfig,
  type QualityPreset,
  type RenderJobStatus,
  type VideoMetadata,
} from './shared/beatEngine.ts';
import { instantiatePreset, PRESETS } from './shared/presets.ts';
import { BeatTimeline } from './components/BeatTimeline.tsx';
import { EffectsRack } from './components/EffectsRack.tsx';
import { JsonPipelineView } from './components/JsonPipelineView.tsx';
import { PresetsView } from './components/PresetsView.tsx';
import { VideoStage, type StageMode } from './components/VideoStage.tsx';

type NavTab = 'studio' | 'presets' | 'json';

const DOWNLOAD_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB Range chunks
const PARALLEL_WORKERS = 4; // 4 concurrent HTTP workers

async function downloadMp4ViaBlob(
  outputUrl: string,
  filename: string,
  totalSizeHint: number | undefined,
  onProgress: (percent: number) => void
): Promise<void> {
  const safeName = filename.toLowerCase().endsWith('.mp4') ? filename : `${filename}.mp4`;

  // Fetch chunk 0 first to confirm exact total file size
  const firstEnd =
    totalSizeHint && totalSizeHint > 0
      ? Math.min(totalSizeHint - 1, DOWNLOAD_CHUNK_BYTES - 1)
      : DOWNLOAD_CHUNK_BYTES - 1;

  const firstRes = await fetch(outputUrl, {
    method: 'GET',
    credentials: 'include',
    headers: { Range: `bytes=0-${firstEnd}` },
  });

  if (!firstRes.ok && firstRes.status !== 206) {
    throw new Error(`Ошибка скачивания видео (HTTP ${firstRes.status}).`);
  }

  const firstCt = (firstRes.headers.get('content-type') || '').toLowerCase();
  if (firstCt.includes('text/html')) {
    throw new Error('Вместо видео получен HTML-ответ. Попробуйте обновить страницу.');
  }

  let totalSize = totalSizeHint && totalSizeHint > 0 ? totalSizeHint : 0;
  const contentRange = firstRes.headers.get('content-range');
  if (contentRange) {
    const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange);
    if (m) totalSize = Number(m[1]);
  } else if (totalSize === 0) {
    const lenHeader = Number(firstRes.headers.get('content-length') || 0);
    if (lenHeader > 0) totalSize = lenHeader;
  }

  const firstBuf = await firstRes.arrayBuffer();
  const totalChunks =
    totalSize > 0 ? Math.max(1, Math.ceil(totalSize / DOWNLOAD_CHUNK_BYTES)) : 1;
  const orderedParts = new Array<ArrayBuffer>(totalChunks);
  orderedParts[0] = firstBuf;

  let downloadedBytes = firstBuf.byteLength;
  if (totalSize > 0) {
    onProgress(Math.min(100, Math.round((downloadedBytes / totalSize) * 100)));
  }

  if (firstRes.status !== 200 && totalChunks > 1 && totalSize > firstBuf.byteLength) {
    let nextChunkIdx = 1;
    const workerCount = Math.min(PARALLEL_WORKERS, totalChunks - 1);

    const runDownloadWorker = async () => {
      while (nextChunkIdx < totalChunks) {
        const idx = nextChunkIdx++;
        const start = idx * DOWNLOAD_CHUNK_BYTES;
        const end = Math.min(totalSize - 1, start + DOWNLOAD_CHUNK_BYTES - 1);

        const res = await fetch(outputUrl, {
          method: 'GET',
          credentials: 'include',
          headers: { Range: `bytes=${start}-${end}` },
        });
        if (!res.ok && res.status !== 206) {
          throw new Error(`Ошибка скачивания части ${idx + 1} (HTTP ${res.status}).`);
        }
        const buf = await res.arrayBuffer();
        orderedParts[idx] = buf;
        downloadedBytes += buf.byteLength;
        onProgress(Math.min(100, Math.round((downloadedBytes / totalSize) * 100)));
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runDownloadWorker()));
  }

  const blob = new Blob(orderedParts, { type: 'video/mp4' });
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = safeName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
}

interface UploadProgressState {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  phase: 'uploading' | 'analyzing';
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

async function safeParseJson<T>(res: Response): Promise<T & { error?: string }> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T & { error?: string };
  } catch {
    if (res.status === 413) {
      throw new Error('Размер части запроса превысил лимит прокси. Попробуйте ещё раз.');
    }
    throw new Error(
      res.ok
        ? 'Сервер вернул некорректный ответ.'
        : `Ошибка сервера (HTTP ${res.status}). Попробуйте ещё раз.`
    );
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('studio');
  const [video, setVideo] = useState<VideoMetadata | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const activeUploadIdRef = useRef<string | null>(null);
  const localBlobUrlRef = useRef<string | null>(null);

  const [effects, setEffects] = useState<BeatEffect[]>(() => [createDefaultEffect('swap')]);
  const [grid, setGrid] = useState<BeatGridConfig>({
    mode: 'auto',
    bpm: 120,
    offsetSec: 0,
    subdivision: 1,
    trimStartSec: 0,
    trimEndSec: 12,
  });
  const [quality, setQuality] = useState<QualityPreset>('standard');

  const [stageMode, setStageMode] = useState<StageMode>('preview');
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [activePreviewIndex, setActivePreviewIndex] = useState(0);
  const [seekRequest, setSeekRequest] = useState<{ time: number; seq: number } | null>(null);
  const [previewSeekIndex, setPreviewSeekIndex] = useState<{ index: number; seq: number } | null>(
    null
  );

  const [renderJob, setRenderJob] = useState<RenderJobStatus | null>(null);
  const [renderedSignature, setRenderedSignature] = useState<string>('');
  const [isDownloadingMp4, setIsDownloadingMp4] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const autoDownloadPendingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const currentSignature = useMemo(() => {
    if (!video) return '';
    return JSON.stringify({ id: video.id, effects, grid, quality });
  }, [video, effects, grid, quality]);

  const isRenderCurrent = Boolean(
    renderJob?.status === 'done' &&
      renderJob.outputUrl &&
      renderedSignature !== '' &&
      renderedSignature === currentSignature
  );

  const beatTimestamps = useMemo(() => {
    if (!video) return [];
    return buildBeatTimestamps(video.detectedBeats, video.duration, grid);
  }, [video, grid]);

  const originalSegments = useMemo(() => timestampsToSegments(beatTimestamps), [beatTimestamps]);

  const transformedSegments = useMemo(
    () => applyEffectChain(originalSegments, effects),
    [originalSegments, effects]
  );

  const initVideoState = useCallback((meta: VideoMetadata, localPreviewFile?: File) => {
    if (localBlobUrlRef.current) {
      URL.revokeObjectURL(localBlobUrlRef.current);
      localBlobUrlRef.current = null;
    }
    let streamUrl = meta.streamUrl;
    if (localPreviewFile) {
      // Use direct in-memory Blob URL for instant zero-network playback & scrubbing in the browser
      const localUrl = URL.createObjectURL(localPreviewFile);
      localBlobUrlRef.current = localUrl;
      streamUrl = localUrl;
    }

    setVideo({ ...meta, streamUrl });
    setGrid({
      mode: 'auto',
      bpm: Number(meta.detectedBpm.toFixed(1)),
      offsetSec: 0,
      subdivision: 1,
      trimStartSec: 0,
      trimEndSec: Math.max(0.1, Math.floor(meta.duration * 100) / 100),
    });
    setRenderJob(null);
    setRenderedSignature('');
    autoDownloadPendingRef.current = false;
    setStageMode('preview');
    setCurrentTimeSec(0);
    setActivePreviewIndex(0);
    setUploadError(null);
    setActiveTab('studio');
  }, []);

  const cancelUpload = useCallback(() => {
    uploadAbortRef.current?.abort();
    const uid = activeUploadIdRef.current;
    if (uid) {
      activeUploadIdRef.current = null;
      void fetch(`/api/videos/upload/${uid}`, { method: 'DELETE' }).catch(() => {});
    }
  }, []);

  const uploadVideoFile = useCallback(
    async (file: File) => {
      uploadAbortRef.current?.abort();
      const abortController = new AbortController();
      uploadAbortRef.current = abortController;
      activeUploadIdRef.current = null;

      setUploading(true);
      setUploadError(null);
      setUploadProgress({
        loadedBytes: 0,
        totalBytes: file.size,
        percent: 0,
        phase: 'uploading',
      });

      let uploadId: string | null = null;
      try {
        // Step 1: Initialize chunked upload session
        const initRes = await fetch('/api/videos/upload/init', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: file.name,
            totalSize: file.size,
            mimeType: file.type,
          }),
          signal: abortController.signal,
        });
        const initData = await safeParseJson<{
          uploadId: string;
          chunkSize: number;
          totalChunks: number;
        }>(initRes);
        if (!initRes.ok) {
          throw new Error(initData.error || 'Не удалось начать загрузку видео.');
        }

        uploadId = initData.uploadId;
        activeUploadIdRef.current = uploadId;
        const { chunkSize, totalChunks } = initData;

        // Step 2: Upload chunks in parallel across 4 concurrent workers
        let nextIndex = 0;
        let uploadedBytes = 0;
        const workerCount = Math.min(PARALLEL_WORKERS, totalChunks);

        const runUploadWorker = async () => {
          while (nextIndex < totalChunks) {
            if (abortController.signal.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }
            const index = nextIndex++;
            const start = index * chunkSize;
            const end = Math.min(file.size, start + chunkSize);
            const byteLen = end - start;

            let chunkArrayBuffer: ArrayBuffer;
            try {
              chunkArrayBuffer = await file.slice(start, end).arrayBuffer();
            } catch {
              throw new Error(
                'Не удалось прочитать файл с устройства. Выберите локальный видеофайл из памяти телефона.'
              );
            }

            const memBlob = new Blob([chunkArrayBuffer], { type: 'application/octet-stream' });

            let chunkUploaded = false;
            let lastErr: unknown = null;
            for (let attempt = 0; attempt < 4 && !chunkUploaded; attempt++) {
              try {
                const form = new FormData();
                form.append('chunk', memBlob, `chunk_${index}.bin`);

                const chunkRes = await fetch(
                  `/api/videos/upload/chunk/${uploadId}?index=${index}`,
                  {
                    method: 'POST',
                    credentials: 'include',
                    body: form,
                    signal: abortController.signal,
                  }
                );
                const chunkData = await safeParseJson<{ ok?: boolean }>(chunkRes);
                if (!chunkRes.ok) {
                  throw new Error(chunkData.error || `Ошибка загрузки части ${index + 1}.`);
                }
                chunkUploaded = true;
              } catch (err) {
                if (abortController.signal.aborted) throw err;
                lastErr = err;
                if (attempt < 3) {
                  await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
                }
              }
            }

            if (!chunkUploaded) {
              throw lastErr instanceof Error
                ? lastErr
                : new Error('Сбой сети при передаче фрагмента видео.');
            }

            uploadedBytes = Math.min(file.size, uploadedBytes + byteLen);
            setUploadProgress({
              loadedBytes: uploadedBytes,
              totalBytes: file.size,
              percent: Math.min(99, Math.round((uploadedBytes / Math.max(1, file.size)) * 100)),
              phase: 'uploading',
            });
          }
        };

        await Promise.all(Array.from({ length: workerCount }, () => runUploadWorker()));

        // Step 3: Finalize & analyze beats
        setUploadProgress({
          loadedBytes: file.size,
          totalBytes: file.size,
          percent: 100,
          phase: 'analyzing',
        });

        const completeRes = await fetch(`/api/videos/upload/complete/${uploadId}`, {
          method: 'POST',
          credentials: 'include',
          signal: abortController.signal,
        });
        const meta = await safeParseJson<VideoMetadata>(completeRes);
        if (!completeRes.ok) {
          throw new Error(meta.error || 'Не удалось обработать видеофайл.');
        }

        activeUploadIdRef.current = null;
        initVideoState(meta, file);
      } catch (err) {
        if (uploadId) {
          void fetch(`/api/videos/upload/${uploadId}`, {
            method: 'DELETE',
            credentials: 'include',
          }).catch(() => {});
        }
        activeUploadIdRef.current = null;
        if (err instanceof DOMException && err.name === 'AbortError') {
          setUploadError(null);
        } else {
          const msg = err instanceof Error ? err.message : 'Ошибка загрузки файла.';
          setUploadError(
            msg === 'Failed to fetch'
              ? 'Сбой соединения при загрузке. Проверьте интернет или выберите видео снова.'
              : msg
          );
        }
      } finally {
        setUploading(false);
        setUploadProgress(null);
      }
    },
    [initVideoState]
  );

  const handleGenerateDemo = useCallback(async () => {
    setCreatingDemo(true);
    setUploadError(null);
    try {
      const res = await fetch('/api/videos/demo', { method: 'POST' });
      const data = await safeParseJson<VideoMetadata>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Не удалось создать демо-видео.');
      }
      initVideoState(data);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Ошибка генерации демо-видео.');
    } finally {
      setCreatingDemo(false);
    }
  }, [initVideoState]);

  const handleDownloadReadyMp4 = useCallback(
    async (jobToDownload?: RenderJobStatus | null) => {
      const targetJob = jobToDownload ?? renderJob;
      if (!targetJob?.outputUrl || isDownloadingMp4) return;

      const fallbackBase =
        video?.filename.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_') || 'video';
      const filename = targetJob.downloadFilename || `${fallbackBase}_beatmachine.mp4`;

      setIsDownloadingMp4(true);
      setDownloadProgress(1);
      setUploadError(null);
      try {
        await downloadMp4ViaBlob(
          targetJob.outputUrl,
          filename,
          targetJob.outputSizeBytes,
          (pct) => setDownloadProgress(pct)
        );
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : 'Не удалось сохранить MP4.');
      } finally {
        setIsDownloadingMp4(false);
        setDownloadProgress(0);
      }
    },
    [renderJob, isDownloadingMp4, video?.filename]
  );

  // Poll FFmpeg MP4 conversion status sequentially and auto-download MP4 via Blob when done
  useEffect(() => {
    if (!renderJob || (renderJob.status !== 'queued' && renderJob.status !== 'processing')) {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const jobId = renderJob.jobId;
    let consecutiveFailures = 0;

    const pollOnce = async () => {
      if (cancelled) return;
      try {
        const res = await fetch(`/api/jobs/${jobId}?t=${Date.now()}`, {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
        });

        if (cancelled) return;

        if (!res.ok) {
          if (res.status === 404 || res.status === 400) {
            const errData = await safeParseJson<{ error?: string }>(res);
            const errMsg =
              errData.error || 'Задача конвертации была прервана. Запустите конвертацию ещё раз.';
            autoDownloadPendingRef.current = false;
            setUploadError(errMsg);
            setRenderJob((prev) =>
              prev ? { ...prev, status: 'error', stage: 'Ошибка', error: errMsg } : null
            );
            return;
          }
          consecutiveFailures++;
          if (consecutiveFailures >= 6) {
            const errMsg = 'Потеряна связь с сервером во время конвертации. Попробуйте ещё раз.';
            autoDownloadPendingRef.current = false;
            setUploadError(errMsg);
            setRenderJob((prev) =>
              prev ? { ...prev, status: 'error', stage: 'Ошибка', error: errMsg } : null
            );
            return;
          }
        } else {
          consecutiveFailures = 0;
          const nextStatus = (await res.json()) as RenderJobStatus;
          if (cancelled) return;
          setRenderJob(nextStatus);

          if (nextStatus.status === 'done' && nextStatus.outputUrl) {
            setStageMode('rendered');
            if (autoDownloadPendingRef.current) {
              autoDownloadPendingRef.current = false;
              void handleDownloadReadyMp4(nextStatus);
            }
            return;
          }

          if (nextStatus.status === 'error') {
            autoDownloadPendingRef.current = false;
            setUploadError(nextStatus.error || 'Ошибка конвертации видео.');
            return;
          }

          if (nextStatus.status === 'cancelled') {
            autoDownloadPendingRef.current = false;
            return;
          }
        }
      } catch {
        consecutiveFailures++;
        if (consecutiveFailures >= 8 && !cancelled) {
          const errMsg = 'Сбой сети при ожидании конвертации. Проверьте подключение.';
          autoDownloadPendingRef.current = false;
          setUploadError(errMsg);
          setRenderJob((prev) =>
            prev ? { ...prev, status: 'error', stage: 'Ошибка', error: errMsg } : null
          );
          return;
        }
      }

      if (!cancelled) {
        pollTimerRef.current = window.setTimeout(pollOnce, 450);
      }
    };

    pollTimerRef.current = window.setTimeout(pollOnce, 350);

    return () => {
      cancelled = true;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [renderJob?.jobId, renderJob?.status, handleDownloadReadyMp4]);

  const startConversionJob = useCallback(async () => {
    if (!video || transformedSegments.length === 0) return;

    setActiveTab('studio');
    setUploadError(null);
    autoDownloadPendingRef.current = true;
    const sig = currentSignature;

    try {
      const res = await fetch('/api/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: video.id,
          effects,
          grid,
          quality,
        }),
      });
      const data = await safeParseJson<RenderJobStatus>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Не удалось запустить конвертацию в MP4.');
      }
      setRenderedSignature(sig);
      setRenderJob(data);
    } catch (err) {
      autoDownloadPendingRef.current = false;
      setRenderJob({
        jobId: 'failed',
        status: 'error',
        progress: 0,
        stage: 'Ошибка',
        segmentsTotal: 0,
        segmentsDone: 0,
        error: err instanceof Error ? err.message : 'Ошибка конвертации.',
      });
    }
  }, [video, effects, grid, quality, transformedSegments.length, currentSignature]);

  const handleConvertAndDownload = useCallback(async () => {
    if (!video || transformedSegments.length === 0) return;

    if (isRenderCurrent && renderJob?.outputUrl) {
      void handleDownloadReadyMp4(renderJob);
      return;
    }

    await startConversionJob();
  }, [video, transformedSegments.length, isRenderCurrent, renderJob, handleDownloadReadyMp4, startConversionJob]);

  const handleCancelRender = useCallback(async () => {
    autoDownloadPendingRef.current = false;
    if (!renderJob) return;
    try {
      await fetch(`/api/jobs/${renderJob.jobId}/cancel`, { method: 'POST' });
    } catch {
      // ignore
    }
  }, [renderJob]);

  const isRendering = Boolean(
    renderJob && (renderJob.status === 'queued' || renderJob.status === 'processing')
  );

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void uploadVideoFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void uploadVideoFile(file);
    }
  };

  const handleApplyPreset = (presetEffects: BeatEffect[], mode: 'replace' | 'append') => {
    setEffects((prev) => (mode === 'replace' ? presetEffects : [...prev, ...presetEffects]));
    setActiveTab('studio');
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#0B0D10] text-[#F1F3F6]">
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,.mp4,.mov,.webm,.mkv,.avi"
        onChange={handleFileInputChange}
        className="hidden"
      />

      {/* Top Bar: Non-sticky on mobile (keeps sticky height well under 15%), sticky on desktop */}
      <header className="md:sticky md:top-0 z-30 bg-[#0B0D10]/95 backdrop-blur-md border-b border-white/[0.08]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4 md:gap-8">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('studio')}
            className="font-display text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            BeatMachine Video
          </button>

          {/* Zone 2: Desktop Navigation (3 concise links) */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {(
              [
                { id: 'studio', label: 'Студия' },
                { id: 'presets', label: 'Пресеты' },
                { id: 'json', label: 'JSON' },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                    active
                      ? 'text-white border-[#F95738]'
                      : 'text-[#8B93A3] border-transparent hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="shrink-0">
            {video ? (
              <button
                type="button"
                disabled={isRendering || isDownloadingMp4 || transformedSegments.length === 0}
                onClick={handleConvertAndDownload}
                className={`min-h-[40px] inline-flex items-center gap-1.5 px-3.5 sm:px-4 text-xs font-semibold rounded-xl text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:bg-[#2A2F3A] disabled:text-[#6E7787] disabled:cursor-not-allowed ${
                  isRenderCurrent
                    ? 'bg-[#16A34A] hover:bg-[#15803D]'
                    : 'bg-[#F95738] hover:bg-[#ff6a4d]'
                }`}
              >
                <Download className="w-3.5 h-3.5" />
                {isRendering
                  ? `${renderJob?.progress ?? 0}%`
                  : isDownloadingMp4
                    ? `${downloadProgress}%`
                    : 'Скачать MP4'}
              </button>
            ) : (
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[40px] px-3.5 sm:px-4 text-xs font-semibold rounded-xl bg-[#F95738] hover:bg-[#ff6a4d] disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Загрузить
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content (Extra bottom padding on mobile for Bottom Tab Bar) */}
      <main className="flex-1 pb-24 md:pb-8">
        {activeTab === 'presets' && <PresetsView onApplyPreset={handleApplyPreset} />}

        {activeTab === 'json' && (
          <JsonPipelineView
            effects={effects}
            onApplyEffects={(next) => {
              setEffects(next);
              setActiveTab('studio');
            }}
          />
        )}

        {activeTab === 'studio' && !video && (
          <div className="max-w-[1040px] mx-auto px-4 sm:px-6 py-6 sm:py-12">
            {/* Simple, Clear Intro */}
            <div className="max-w-xl mb-6 sm:mb-8">
              <h1
                className="font-display text-2xl sm:text-4xl font-semibold text-white tracking-tight leading-tight"
                style={{ textWrap: 'balance' }}
              >
                Ремикс видео по битам за пару нажатий
              </h1>
              <p className="text-sm text-[#9BA4B5] mt-2.5 leading-relaxed">
                Меняйте биты местами, включайте ревёрс видео и звука или чёрный экран на тишине —
                и скачивайте готовый MP4.
              </p>
            </div>

            {/* Clean Upload / Demo Card */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              className={`rounded-2xl sm:rounded-3xl border-2 border-dashed p-6 sm:p-12 text-center transition-colors ${
                dragActive
                  ? 'border-[#F95738] bg-[#F95738]/[0.06]'
                  : 'border-white/[0.12] bg-[#13161B]'
              }`}
            >
              {uploading || creatingDemo ? (
                <div className="flex flex-col items-center justify-center py-6 gap-3 max-w-sm mx-auto">
                  <Loader2 className="w-8 h-8 animate-spin text-[#F95738]" />
                  <p className="text-sm font-medium text-white">
                    {creatingDemo
                      ? 'Создаём демо-видео (120 BPM)…'
                      : uploadProgress?.phase === 'analyzing'
                        ? 'Анализируем звук и ищем биты…'
                        : `Загружаем видео… ${uploadProgress?.percent ?? 0}%`}
                  </p>
                  {uploadProgress && !creatingDemo && (
                    <div className="w-full space-y-2">
                      <div className="w-full h-2 bg-white/10 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#F95738] transition-all duration-200"
                          style={{ width: `${Math.max(4, uploadProgress.percent)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-xs font-mono text-[#8B93A3]">
                        <span>
                          {formatMb(uploadProgress.loadedBytes)} /{' '}
                          {formatMb(uploadProgress.totalBytes)}
                        </span>
                        <button
                          type="button"
                          onClick={cancelUpload}
                          className="text-[#D2D7E0] hover:text-white underline cursor-pointer"
                        >
                          Отмена
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-col items-center">
                  <div className="w-14 h-14 rounded-2xl bg-[#1A1E25] border border-white/[0.08] flex items-center justify-center mb-4">
                    <Upload className="w-6 h-6 text-[#F95738]" />
                  </div>
                  <h2 className="font-display text-lg font-semibold text-white">
                    Выберите видео с устройства
                  </h2>
                  <p className="text-xs text-[#8B93A3] mt-1">
                    MP4, MOV, WebM, MKV · до 2 ГБ · экспорт в MP4
                  </p>

                  <div className="mt-6 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 w-full sm:w-auto">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[48px] inline-flex items-center justify-center gap-2 px-6 text-sm font-semibold rounded-xl bg-[#F95738] hover:bg-[#ff6a4d] text-white transition-colors cursor-pointer"
                    >
                      <Film className="w-4 h-4" />
                      Загрузить видео
                    </button>
                    <button
                      type="button"
                      onClick={handleGenerateDemo}
                      className="min-h-[48px] inline-flex items-center justify-center gap-2 px-6 text-sm font-medium rounded-xl bg-[#1A1E25] hover:bg-[#242A34] text-white border border-white/[0.1] transition-colors cursor-pointer"
                    >
                      <Sparkles className="w-4 h-4 text-[#F59E0B]" />
                      Попробовать на демо
                    </button>
                  </div>

                  {uploadError && (
                    <p className="mt-4 text-xs text-[#FCA5A5] bg-[#2A1519] border border-[#F87171]/30 px-3.5 py-2 rounded-xl">
                      {uploadError}
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* 4 One-Tap Starter Presets */}
            <div className="mt-8">
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-display text-sm font-semibold text-[#D2D7E0]">
                  Быстрый старт на демо-видео
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('presets')}
                  className="text-xs text-[#8B93A3] hover:text-white cursor-pointer py-1"
                >
                  Все пресеты →
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {PRESETS.slice(0, 4).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setEffects(instantiatePreset(p));
                      void handleGenerateDemo();
                    }}
                    className="text-left p-4 rounded-2xl bg-[#13161B] border border-white/[0.08] hover:border-[#F95738]/50 transition-colors cursor-pointer"
                  >
                    <div className="text-sm font-semibold text-white">{p.name}</div>
                    <p className="text-xs text-[#8B93A3] mt-1 line-clamp-2">{p.subtitle}</p>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'studio' && video && (
          <div className="max-w-[1440px] mx-auto px-3 sm:px-6 py-3 sm:py-5 space-y-3 sm:space-y-4">
            {/* Compact One-Tap Preset Scroller & Switch Video */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 -mx-1 px-1">
                {PRESETS.slice(0, 5).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setEffects(instantiatePreset(p))}
                    className="min-h-[38px] px-3 text-xs font-medium bg-[#161A21] hover:bg-[#222833] text-[#D2D7E0] hover:text-white border border-white/[0.08] rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {p.name}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[38px] px-3 text-xs font-medium bg-[#161A21] hover:bg-[#222833] text-[#D2D7E0] border border-white/[0.08] rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
              >
                {uploading ? '…' : 'Сменить видео'}
              </button>
            </div>

            {uploading && uploadProgress && (
              <div className="px-4 py-3 rounded-xl bg-[#13161B] border border-white/[0.1] space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-2 text-white font-medium">
                    <Loader2 className="w-4 h-4 animate-spin text-[#F95738]" />
                    {uploadProgress.phase === 'analyzing'
                      ? 'Анализ битов нового видео…'
                      : `Загрузка нового видео: ${uploadProgress.percent}% (${formatMb(uploadProgress.loadedBytes)} / ${formatMb(uploadProgress.totalBytes)})`}
                  </span>
                  <button
                    type="button"
                    onClick={cancelUpload}
                    className="text-xs text-[#9BA4B5] hover:text-white cursor-pointer"
                  >
                    Отмена
                  </button>
                </div>
                <div className="w-full h-1.5 bg-white/10 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#F95738] transition-all duration-200"
                    style={{ width: `${Math.max(4, uploadProgress.percent)}%` }}
                  />
                </div>
              </div>
            )}

            {uploadError && (
              <div className="px-4 py-2.5 rounded-xl bg-[#2A1519] border border-[#F87171]/30 text-xs text-[#FCA5A5]">
                {uploadError}
              </div>
            )}

            {/* Main Studio: Video + Effects */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 items-stretch">
              <div className="lg:col-span-7 flex flex-col">
                <VideoStage
                  video={video}
                  mode={stageMode}
                  onModeChange={setStageMode}
                  transformedSegments={transformedSegments}
                  renderJob={renderJob}
                  isDownloadingMp4={isDownloadingMp4}
                  downloadProgress={downloadProgress}
                  onDownloadMp4={() => void handleDownloadReadyMp4(renderJob)}
                  onCancelRender={handleCancelRender}
                  activePreviewIndex={activePreviewIndex}
                  onActivePreviewIndexChange={setActivePreviewIndex}
                  currentTimeSec={currentTimeSec}
                  onCurrentTimeChange={setCurrentTimeSec}
                  seekRequest={seekRequest}
                  previewSeekIndex={previewSeekIndex}
                />
              </div>

              <div className="lg:col-span-5 flex flex-col">
                <EffectsRack
                  effects={effects}
                  onChange={setEffects}
                  quality={quality}
                  onQualityChange={setQuality}
                  renderJob={renderJob}
                  isRenderCurrent={isRenderCurrent}
                  canRender={transformedSegments.length > 0}
                  isDownloadingMp4={isDownloadingMp4}
                  downloadProgress={downloadProgress}
                  onConvertAndDownload={handleConvertAndDownload}
                  onDownloadMp4={() => void handleDownloadReadyMp4(renderJob)}
                  onForceReconvert={() => void startConversionJob()}
                  onCancelRender={handleCancelRender}
                />
              </div>
            </div>

            {/* Simplified Beat Map & Collapsible Rhythm Settings */}
            <BeatTimeline
              video={video}
              grid={grid}
              onGridChange={setGrid}
              beatTimestamps={beatTimestamps}
              originalSegments={originalSegments}
              transformedSegments={transformedSegments}
              currentTimeSec={currentTimeSec}
              activePreviewIndex={activePreviewIndex}
              isPreviewMode={stageMode === 'preview'}
              onSeekOriginal={(time) => {
                setStageMode('original');
                setSeekRequest((prev) => ({ time, seq: (prev?.seq ?? 0) + 1 }));
              }}
              onSeekPreviewBeat={(index) => {
                setPreviewSeekIndex((prev) => ({ index, seq: (prev?.seq ?? 0) + 1 }));
              }}
            />
          </div>
        )}
      </main>

      {/* Mobile Fixed Bottom Tab Bar (Single Fixed Surface on Mobile -> ~7% Height) */}
      <nav
        aria-label="Основная навигация"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#101318]/95 backdrop-blur-md border-t border-white/[0.1] pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-3 h-15">
          {(
            [
              { id: 'studio', label: 'Студия', Icon: Film },
              { id: 'presets', label: 'Пресеты', Icon: Layers },
              { id: 'json', label: 'JSON', Icon: Code2 },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors ${
                  active ? 'text-[#F95738]' : 'text-[#8B93A3]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-medium leading-none">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
