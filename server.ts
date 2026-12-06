import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  applyEffectChain,
  buildBeatTimestamps,
  coalesceSegmentsForRender,
  MAX_EFFECTS_IN_CHAIN,
  MAX_OUTPUT_SEGMENTS,
  parseEffectsFromJson,
  timestampsToSegments,
  type BeatGridConfig,
  type QualityPreset,
  type RenderJobStatus,
  type VideoMetadata,
} from './src/shared/beatEngine.ts';
import {
  analyzeAudioAndBeats,
  cleanupOldFiles,
  generateDemoVideo,
  isValidUuid,
  probeVideo,
  RENDERS_DIR,
  renderVideoBeats,
  safeResolve,
  UPLOADS_DIR,
} from './server/videoEngine.ts';

interface StoredVideo {
  meta: VideoMetadata;
  filePath: string;
  createdAt: number;
}

interface StoredJob {
  status: RenderJobStatus;
  outputPath: string;
  downloadFilename: string;
  abortController: AbortController;
  createdAt: number;
}

interface PendingUpload {
  id: string;
  filePath: string;
  fileHandle: fs.promises.FileHandle;
  filename: string;
  totalSize: number;
  chunkSize: number;
  totalChunks: number;
  receivedChunks: Set<number>;
  createdAt: number;
}

const ALLOWED_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi', '.3gp']);
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB total via chunked upload
const MAX_RANGE_STREAM_BYTES = 4 * 1024 * 1024; // 4 MB per Range response for smooth playback

function chooseChunkSize(totalSize: number): number {
  if (totalSize <= 12 * 1024 * 1024) return 1024 * 1024; // 1 MB for small clips
  if (totalSize <= 80 * 1024 * 1024) return 2 * 1024 * 1024; // 2 MB for medium clips
  return 4 * 1024 * 1024; // 4 MB for large videos
}

const videos = new Map<string, StoredVideo>();
const jobs = new Map<string, StoredJob>();
const pendingUploads = new Map<string, PendingUpload>();

function saveStoredVideo(id: string, meta: VideoMetadata, filePath: string): void {
  const entry: StoredVideo = { meta, filePath, createdAt: Date.now() };
  videos.set(id, entry);
  try {
    const metaPath = safeResolve(UPLOADS_DIR, `${id}.meta.json`);
    fs.writeFileSync(metaPath, JSON.stringify({ meta, filePath }), 'utf8');
  } catch {
    // ignore disk cache write failure
  }
}

async function getOrRecoverVideo(id: string): Promise<StoredVideo | null> {
  if (!isValidUuid(id)) return null;
  const cached = videos.get(id);
  if (cached && fs.existsSync(cached.filePath)) {
    return cached;
  }

  // 1. Check persisted .meta.json on disk
  try {
    const metaPath = safeResolve(UPLOADS_DIR, `${id}.meta.json`);
    if (fs.existsSync(metaPath)) {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
        meta?: VideoMetadata;
        filePath?: string;
      };
      if (parsed.meta && parsed.filePath && fs.existsSync(parsed.filePath)) {
        const recovered: StoredVideo = {
          meta: parsed.meta,
          filePath: parsed.filePath,
          createdAt: Date.now(),
        };
        videos.set(id, recovered);
        return recovered;
      }
    }
  } catch {
    // fall through to file scan
  }

  // 2. Check if uploaded video binary exists in UPLOADS_DIR (e.g., uploaded before server restart)
  try {
    const entries = fs.readdirSync(UPLOADS_DIR);
    const match = entries.find((name) => {
      const ext = path.extname(name).toLowerCase();
      return name.startsWith(`${id}.`) && ALLOWED_EXTENSIONS.has(ext);
    });
    if (match) {
      const filePath = safeResolve(UPLOADS_DIR, match);
      const stat = fs.statSync(filePath);
      if (stat.size > 0) {
        const probe = await probeVideo(filePath);
        const analysis = await analyzeAudioAndBeats(filePath, probe.duration, probe.hasAudio);
        const meta: VideoMetadata = {
          id,
          filename: match,
          duration: probe.duration,
          width: probe.width,
          height: probe.height,
          fps: probe.fps,
          hasAudio: probe.hasAudio,
          detectedBpm: analysis.detectedBpm,
          detectedBeats: analysis.detectedBeats,
          waveform: analysis.waveform,
          streamUrl: `/api/videos/${id}/stream`,
        };
        saveStoredVideo(id, meta, filePath);
        return videos.get(id) ?? null;
      }
    }
  } catch {
    // ignore recovery failure
  }

  return null;
}

const chunkUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
});

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.mp4';
    const id = crypto.randomUUID();
    cb(null, `${id}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const isVideoMime = (file.mimetype || '').startsWith('video/');
    if (ALLOWED_EXTENSIONS.has(ext) || isVideoMime) {
      cb(null, true);
    } else {
      cb(new Error('Поддерживаются только видеофайлы (MP4, MOV, WebM, MKV, AVI).'));
    }
  },
});

function streamFileWithRange(req: Request, res: Response, filePath: string, downloadName?: string): void {
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Видеофайл не найден или устарел.' });
    return;
  }

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const contentType =
    ext === '.webm' ? 'video/webm' : ext === '.mov' ? 'video/quicktime' : 'video/mp4';

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('X-File-Size', String(fileSize));

  if (downloadName) {
    const cleanName = downloadName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const mp4Name = cleanName.toLowerCase().endsWith('.mp4') ? cleanName : `${cleanName}.mp4`;
    res.setHeader('X-Download-Filename', mp4Name);
    res.setHeader('Content-Disposition', `inline; filename="${mp4Name}"`);
  }

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }
    const start = Number(match[1]);
    const requestedEnd = match[2] ? Math.min(fileSize - 1, Number(match[2])) : fileSize - 1;
    // Always cap Range chunk to 4 MB so neither video playback nor chunked Blob downloads hit proxy limits
    const end = Math.min(requestedEnd, start + MAX_RANGE_STREAM_BYTES - 1, fileSize - 1);
    if (start >= fileSize || start > end) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // Periodic temp cleanup every 30 minutes
  const cleanupTimer = setInterval(() => {
    cleanupOldFiles();
    const cutoff = Date.now() - 2 * 60 * 60 * 1000;
    for (const [id, v] of videos.entries()) {
      if (v.createdAt < cutoff) videos.delete(id);
    }
    for (const [id, j] of jobs.entries()) {
      if (j.createdAt < cutoff) jobs.delete(id);
    }
    for (const [id, p] of pendingUploads.entries()) {
      if (p.createdAt < cutoff) {
        void p.fileHandle.close().catch(() => {});
        fs.rmSync(p.filePath, { force: true });
        pendingUploads.delete(id);
      }
    }
  }, 30 * 60 * 1000);
  cleanupTimer.unref();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Upload & analyze video
  app.post('/api/videos/upload', (req, res) => {
    upload.single('video')(req, res, async (uploadErr) => {
      if (uploadErr) {
        res.status(400).json({
          error: uploadErr instanceof Error ? uploadErr.message : 'Ошибка загрузки файла.',
        });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Видеофайл не передан.' });
        return;
      }

      const id = path.basename(file.filename, path.extname(file.filename));
      const safePath = safeResolve(UPLOADS_DIR, file.filename);

      try {
        const probe = await probeVideo(safePath);
        const analysis = await analyzeAudioAndBeats(safePath, probe.duration, probe.hasAudio);

        const meta: VideoMetadata = {
          id,
          filename: file.originalname || file.filename,
          duration: probe.duration,
          width: probe.width,
          height: probe.height,
          fps: probe.fps,
          hasAudio: probe.hasAudio,
          detectedBpm: analysis.detectedBpm,
          detectedBeats: analysis.detectedBeats,
          waveform: analysis.waveform,
          streamUrl: `/api/videos/${id}/stream`,
        };

        saveStoredVideo(id, meta, safePath);
        res.json(meta);
      } catch (err) {
        fs.rmSync(safePath, { force: true });
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Не удалось обработать видеофайл.',
        });
      }
    });
  });

  // Chunked upload step 1: initialize session (supports large videos up to 2 GB with persistent FileHandle)
  app.post('/api/videos/upload/init', async (req, res) => {
    const body = req.body as { filename?: unknown; totalSize?: unknown; mimeType?: unknown };
    const filename = String(body.filename ?? 'video.mp4').slice(0, 200);
    const totalSize = Number(body.totalSize ?? 0);
    const mimeType = String(body.mimeType ?? '');

    if (!Number.isFinite(totalSize) || totalSize <= 0) {
      res.status(400).json({ error: 'Пустой файл.' });
      return;
    }
    if (totalSize > MAX_UPLOAD_BYTES) {
      res.status(400).json({ error: 'Файл превышает максимальный размер 2 ГБ.' });
      return;
    }

    const ext = path.extname(filename).toLowerCase();
    const isVideoMime = mimeType.startsWith('video/');
    if (!ALLOWED_EXTENSIONS.has(ext) && !isVideoMime) {
      res.status(400).json({
        error: 'Поддерживаются только видеофайлы (MP4, MOV, WebM, MKV, AVI).',
      });
      return;
    }

    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.mp4';
    const id = crypto.randomUUID();
    const filePath = safeResolve(UPLOADS_DIR, `${id}${safeExt}`);
    const chunkSize = chooseChunkSize(totalSize);
    const totalChunks = Math.max(1, Math.ceil(totalSize / chunkSize));

    let fileHandle: fs.promises.FileHandle;
    try {
      fileHandle = await fs.promises.open(filePath, 'w+');
    } catch {
      res.status(500).json({ error: 'Не удалось подготовить место для загрузки файла.' });
      return;
    }

    pendingUploads.set(id, {
      id,
      filePath,
      fileHandle,
      filename,
      totalSize,
      chunkSize,
      totalChunks,
      receivedChunks: new Set<number>(),
      createdAt: Date.now(),
    });

    res.json({ uploadId: id, chunkSize, totalChunks });
  });

  // Chunked upload step 2: write a binary chunk at its exact byte offset using persistent FileHandle (safe for parallel chunks)
  app.post(
    '/api/videos/upload/chunk/:uploadId',
    express.raw({ type: 'application/octet-stream', limit: '8mb' }),
    (req, res) => {
      const handleChunkBuffer = async (buf: Buffer | undefined) => {
        const uploadId = req.params.uploadId;
        if (!isValidUuid(uploadId)) {
          res.status(400).json({ error: 'Некорректный ID загрузки.' });
          return;
        }

        const session = pendingUploads.get(uploadId);
        if (!session) {
          res.status(404).json({ error: 'Сессия загрузки не найдена или истекла.' });
          return;
        }

        const chunkIndex = Number(req.query.index);
        if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
          res.status(400).json({ error: 'Некорректный индекс части файла.' });
          return;
        }

        if (!Buffer.isBuffer(buf) || buf.length === 0) {
          res.status(400).json({ error: 'Пустой фрагмент данных.' });
          return;
        }

        const offset = chunkIndex * session.chunkSize;
        if (offset + buf.length > session.totalSize + 1024) {
          res.status(400).json({ error: 'Размер фрагмента превышает заявленный размер файла.' });
          return;
        }

        try {
          await session.fileHandle.write(buf, 0, buf.length, offset);
          session.receivedChunks.add(chunkIndex);
          res.json({ ok: true, receivedCount: session.receivedChunks.size });
        } catch {
          res.status(500).json({ error: 'Ошибка записи фрагмента на сервер.' });
        }
      };

      if (Buffer.isBuffer(req.body) && req.body.length > 0) {
        void handleChunkBuffer(req.body);
        return;
      }

      chunkUpload.single('chunk')(req, res, (err) => {
        if (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Ошибка чтения фрагмента файла.',
          });
          return;
        }
        void handleChunkBuffer(req.file?.buffer);
      });
    }
  );

  // Chunked upload step 3: finalize, close file handle, probe video, analyze beats
  app.post('/api/videos/upload/complete/:uploadId', async (req, res) => {
    const uploadId = req.params.uploadId;
    if (!isValidUuid(uploadId)) {
      res.status(400).json({ error: 'Некорректный ID загрузки.' });
      return;
    }

    const session = pendingUploads.get(uploadId);
    if (!session) {
      res.status(404).json({ error: 'Сессия загрузки не найдена.' });
      return;
    }

    if (session.receivedChunks.size < session.totalChunks) {
      res.status(400).json({
        error: `Загружены не все части файла (${session.receivedChunks.size}/${session.totalChunks}).`,
      });
      return;
    }

    pendingUploads.delete(uploadId);
    try {
      await session.fileHandle.close();
    } catch {
      // ignore if already closed
    }

    try {
      const probe = await probeVideo(session.filePath);
      const analysis = await analyzeAudioAndBeats(session.filePath, probe.duration, probe.hasAudio);

      const meta: VideoMetadata = {
        id: session.id,
        filename: session.filename,
        duration: probe.duration,
        width: probe.width,
        height: probe.height,
        fps: probe.fps,
        hasAudio: probe.hasAudio,
        detectedBpm: analysis.detectedBpm,
        detectedBeats: analysis.detectedBeats,
        waveform: analysis.waveform,
        streamUrl: `/api/videos/${session.id}/stream`,
      };

      saveStoredVideo(session.id, meta, session.filePath);
      res.json(meta);
    } catch (err) {
      fs.rmSync(session.filePath, { force: true });
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Не удалось обработать видеофайл.',
      });
    }
  });

  // Chunked upload cancel / cleanup
  app.delete('/api/videos/upload/:uploadId', async (req, res) => {
    const uploadId = req.params.uploadId;
    if (!isValidUuid(uploadId)) {
      res.status(400).json({ error: 'Некорректный ID загрузки.' });
      return;
    }
    const session = pendingUploads.get(uploadId);
    if (session) {
      pendingUploads.delete(uploadId);
      try {
        await session.fileHandle.close();
      } catch {
        // ignore
      }
      fs.rmSync(session.filePath, { force: true });
    }
    res.json({ ok: true });
  });

  // Generate 120 BPM animated rhythmic demo video
  app.post('/api/videos/demo', async (_req, res) => {
    try {
      const demo = await generateDemoVideo();
      const probe = await probeVideo(demo.filePath);
      const analysis = await analyzeAudioAndBeats(demo.filePath, probe.duration, probe.hasAudio);

      const meta: VideoMetadata = {
        id: demo.id,
        filename: demo.filename,
        duration: probe.duration,
        width: probe.width,
        height: probe.height,
        fps: probe.fps,
        hasAudio: probe.hasAudio,
        detectedBpm: analysis.detectedBpm,
        detectedBeats: analysis.detectedBeats,
        waveform: analysis.waveform,
        streamUrl: `/api/videos/${demo.id}/stream`,
      };

      saveStoredVideo(demo.id, meta, demo.filePath);
      res.json(meta);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Не удалось создать демо-видео.',
      });
    }
  });

  // Stream uploaded source video with HTTP Range support
  app.get('/api/videos/:id/stream', async (req, res) => {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      res.status(400).json({ error: 'Некорректный ID видео.' });
      return;
    }
    const stored = await getOrRecoverVideo(id);
    if (!stored) {
      res.status(404).json({ error: 'Видео не найдено.' });
      return;
    }
    streamFileWithRange(req, res, stored.filePath);
  });

  // Start async FFmpeg video beat render job
  app.post('/api/render', async (req, res) => {
    const body = req.body as {
      videoId?: unknown;
      effects?: unknown;
      grid?: Partial<BeatGridConfig>;
      quality?: unknown;
    };

    const videoId = String(body.videoId ?? '');
    if (!isValidUuid(videoId)) {
      res.status(400).json({ error: 'Некорректный ID видео.' });
      return;
    }

    const stored = await getOrRecoverVideo(videoId);
    if (!stored || !fs.existsSync(stored.filePath)) {
      res.status(404).json({ error: 'Исходное видео не найдено. Загрузите файл заново.' });
      return;
    }

    // Validate effects strictly through shared parser
    if (!Array.isArray(body.effects) || body.effects.length > MAX_EFFECTS_IN_CHAIN) {
      res.status(400).json({ error: `Некорректная цепочка эффектов (макс. ${MAX_EFFECTS_IN_CHAIN}).` });
      return;
    }

    const parsed = parseEffectsFromJson(JSON.stringify(body.effects));
    if (parsed.error) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const rawGrid = body.grid ?? {};
    const grid: BeatGridConfig = {
      mode: rawGrid.mode === 'manual' ? 'manual' : 'auto',
      bpm: Number(rawGrid.bpm ?? stored.meta.detectedBpm) || 120,
      offsetSec: Number(rawGrid.offsetSec ?? 0) || 0,
      subdivision:
        rawGrid.subdivision === 0.5 || rawGrid.subdivision === 2 ? rawGrid.subdivision : 1,
      trimStartSec: Number(rawGrid.trimStartSec ?? 0) || 0,
      trimEndSec: Number(rawGrid.trimEndSec ?? stored.meta.duration) || stored.meta.duration,
    };

    const quality: QualityPreset =
      body.quality === 'fast' || body.quality === 'high' ? body.quality : 'standard';

    const timestamps = buildBeatTimestamps(stored.meta.detectedBeats, stored.meta.duration, grid);
    const baseSegments = timestampsToSegments(timestamps);
    const transformed = applyEffectChain(baseSegments, parsed.effects);

    if (transformed.length === 0) {
      res.status(400).json({
        error: 'После применения эффектов не осталось ни одного бита. Ослабьте Remove или проверьте паттерн.',
      });
      return;
    }
    if (transformed.length > MAX_OUTPUT_SEGMENTS) {
      res.status(400).json({
        error: `Слишком много сегментов (${transformed.length}). Сократите диапазон обрезки или повторы.`,
      });
      return;
    }

    // Cancel any existing in-flight render jobs so CPU cores aren't split across old renders
    for (const existing of jobs.values()) {
      if (existing.status.status === 'queued' || existing.status.status === 'processing') {
        existing.abortController.abort();
      }
    }

    const renderSegments = coalesceSegmentsForRender(transformed);

    const jobId = crypto.randomUUID();
    const outputPath = safeResolve(RENDERS_DIR, `${jobId}.mp4`);
    const abortController = new AbortController();

    const jobStatus: RenderJobStatus = {
      jobId,
      status: 'queued',
      progress: 1,
      stage: 'Подготовка сегментов…',
      segmentsTotal: renderSegments.length,
      segmentsDone: 0,
    };

    const baseName = path
      .basename(stored.meta.filename, path.extname(stored.meta.filename))
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40) || 'video';
    const downloadFilename = `${baseName}_beatmachine.mp4`;

    const storedJob: StoredJob = {
      status: jobStatus,
      outputPath,
      downloadFilename,
      abortController,
      createdAt: Date.now(),
    };
    jobs.set(jobId, storedJob);

    res.json(jobStatus);

    // Run FFmpeg render asynchronously
    void (async () => {
      storedJob.status.status = 'processing';
      try {
        const result = await renderVideoBeats({
          jobId,
          inputPath: stored.filePath,
          meta: stored.meta,
          segments: renderSegments,
          quality,
          outputPath,
          abortSignal: abortController.signal,
          onProgress: ({ progress, stage, segmentsDone }) => {
            storedJob.status.progress = progress;
            storedJob.status.stage = stage;
            storedJob.status.segmentsDone = segmentsDone;
          },
        });

        storedJob.status.status = 'done';
        storedJob.status.progress = 100;
        storedJob.status.stage = 'Готово';
        storedJob.status.outputUrl = `/api/jobs/${jobId}/video`;
        storedJob.status.downloadFilename = storedJob.downloadFilename;
        storedJob.status.outputDuration = result.duration;
        storedJob.status.outputSizeBytes = result.sizeBytes;
      } catch (err) {
        if (abortController.signal.aborted) {
          storedJob.status.status = 'cancelled';
          storedJob.status.stage = 'Отменено';
        } else {
          storedJob.status.status = 'error';
          storedJob.status.error =
            err instanceof Error ? err.message : 'Ошибка рендера FFmpeg.';
          storedJob.status.stage = 'Ошибка';
        }
        fs.rmSync(outputPath, { force: true });
      }
    })();
  });

  // Poll render job status
  app.get('/api/jobs/:jobId', (req, res) => {
    const jobId = req.params.jobId;
    if (!isValidUuid(jobId)) {
      res.status(400).json({ error: 'Некорректный ID задачи.' });
      return;
    }
    const storedJob = jobs.get(jobId);
    if (!storedJob) {
      res.status(404).json({ error: 'Задача рендера не найдена или была сброшена. Запустите конвертацию ещё раз.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(storedJob.status);
  });

  // Cancel render job
  app.post('/api/jobs/:jobId/cancel', (req, res) => {
    const jobId = req.params.jobId;
    if (!isValidUuid(jobId)) {
      res.status(400).json({ error: 'Некорректный ID задачи.' });
      return;
    }
    const storedJob = jobs.get(jobId);
    if (!storedJob) {
      res.status(404).json({ error: 'Задача рендера не найдена.' });
      return;
    }
    storedJob.abortController.abort();
    res.json({ ok: true });
  });

  // Stream or download rendered MP4
  app.get('/api/jobs/:jobId/video', (req, res) => {
    const jobId = req.params.jobId;
    if (!isValidUuid(jobId)) {
      res.status(400).json({ error: 'Некорректный ID задачи.' });
      return;
    }
    const storedJob = jobs.get(jobId);
    if (!storedJob || storedJob.status.status !== 'done') {
      res.status(404).json({ error: 'Готовое видео ещё не доступно.' });
      return;
    }
    const download = req.query.download === '1' ? storedJob.downloadFilename : undefined;
    streamFileWithRange(req, res, storedJob.outputPath, download);
  });

  // Vite middleware in dev, static dist in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`BeatMachine Video server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
