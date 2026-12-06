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
  filename: string;
  totalSize: number;
  chunkSize: number;
  totalChunks: number;
  receivedChunks: Set<number>;
  createdAt: number;
}

const ALLOWED_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi', '.3gp']);
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB total via chunked upload
const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB per chunk (well under 32 MB proxy limit)
const MAX_RANGE_STREAM_BYTES = 4 * 1024 * 1024; // 4 MB per Range response for smooth playback

const videos = new Map<string, StoredVideo>();
const jobs = new Map<string, StoredJob>();
const pendingUploads = new Map<string, PendingUpload>();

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

  if (downloadName) {
    const cleanName = downloadName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const mp4Name = cleanName.toLowerCase().endsWith('.mp4') ? cleanName : `${cleanName}.mp4`;
    res.setHeader('Content-Disposition', `attachment; filename="${mp4Name}"`);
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
    // Cap streaming Range chunk to 4 MB so large videos never hit proxy response size limits
    const end = downloadName
      ? requestedEnd
      : Math.min(requestedEnd, start + MAX_RANGE_STREAM_BYTES - 1, fileSize - 1);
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

        videos.set(id, { meta, filePath: safePath, createdAt: Date.now() });
        res.json(meta);
      } catch (err) {
        fs.rmSync(safePath, { force: true });
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Не удалось обработать видеофайл.',
        });
      }
    });
  });

  // Chunked upload step 1: initialize session (supports large videos up to 2 GB)
  app.post('/api/videos/upload/init', (req, res) => {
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
    const chunkSize = DEFAULT_CHUNK_BYTES;
    const totalChunks = Math.max(1, Math.ceil(totalSize / chunkSize));

    try {
      // Create empty file placeholder
      fs.closeSync(fs.openSync(filePath, 'w'));
    } catch {
      res.status(500).json({ error: 'Не удалось подготовить место для загрузки файла.' });
      return;
    }

    pendingUploads.set(id, {
      id,
      filePath,
      filename,
      totalSize,
      chunkSize,
      totalChunks,
      receivedChunks: new Set<number>(),
      createdAt: Date.now(),
    });

    res.json({ uploadId: id, chunkSize, totalChunks });
  });

  // Chunked upload step 2: write a binary chunk at its exact byte offset (idempotent for retries)
  app.post(
    '/api/videos/upload/chunk/:uploadId',
    express.raw({ type: 'application/octet-stream', limit: '10mb' }),
    async (req, res) => {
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

      const buf = req.body;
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
        const fh = await fs.promises.open(session.filePath, 'r+');
        try {
          await fh.write(buf, 0, buf.length, offset);
        } finally {
          await fh.close();
        }
        session.receivedChunks.add(chunkIndex);
        res.json({ ok: true, receivedCount: session.receivedChunks.size });
      } catch {
        res.status(500).json({ error: 'Ошибка записи фрагмента на сервер.' });
      }
    }
  );

  // Chunked upload step 3: finalize, probe video, analyze beats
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

      videos.set(session.id, { meta, filePath: session.filePath, createdAt: Date.now() });
      res.json(meta);
    } catch (err) {
      fs.rmSync(session.filePath, { force: true });
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Не удалось обработать видеофайл.',
      });
    }
  });

  // Chunked upload cancel / cleanup
  app.delete('/api/videos/upload/:uploadId', (req, res) => {
    const uploadId = req.params.uploadId;
    if (!isValidUuid(uploadId)) {
      res.status(400).json({ error: 'Некорректный ID загрузки.' });
      return;
    }
    const session = pendingUploads.get(uploadId);
    if (session) {
      fs.rmSync(session.filePath, { force: true });
      pendingUploads.delete(uploadId);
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

      videos.set(demo.id, { meta, filePath: demo.filePath, createdAt: Date.now() });
      res.json(meta);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Не удалось создать демо-видео.',
      });
    }
  });

  // Stream uploaded source video with HTTP Range support
  app.get('/api/videos/:id/stream', (req, res) => {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      res.status(400).json({ error: 'Некорректный ID видео.' });
      return;
    }
    const stored = videos.get(id);
    if (!stored) {
      res.status(404).json({ error: 'Видео не найдено.' });
      return;
    }
    streamFileWithRange(req, res, stored.filePath);
  });

  // Start async FFmpeg video beat render job
  app.post('/api/render', (req, res) => {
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

    const stored = videos.get(videoId);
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

    const renderSegments = coalesceSegmentsForRender(transformed);

    const jobId = crypto.randomUUID();
    const outputPath = safeResolve(RENDERS_DIR, `${jobId}.mp4`);
    const abortController = new AbortController();

    const jobStatus: RenderJobStatus = {
      jobId,
      status: 'queued',
      progress: 0,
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
      res.status(404).json({ error: 'Задача рендера не найдена.' });
      return;
    }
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
