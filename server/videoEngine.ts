import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  QualityPreset,
  RenderSegment,
  VideoMetadata,
} from '../src/shared/beatEngine.ts';
import { clamp } from '../src/shared/beatEngine.ts';

export const WORKSPACE_DIR = path.join(os.tmpdir(), 'beatmachine-video-studio');
export const UPLOADS_DIR = path.join(WORKSPACE_DIR, 'uploads');
export const RENDERS_DIR = path.join(WORKSPACE_DIR, 'renders');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(RENDERS_DIR, { recursive: true });

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(id: string): boolean {
  return UUID_V4_RE.test(id);
}

export function safeResolve(baseDir: string, filename: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, filename);
  if (!resolved.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid path outside storage directory');
  }
  return resolved;
}

export function runProcess(
  bin: string,
  args: string[],
  options?: { abortSignal?: AbortSignal; maxBufferBytes?: number }
): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(bin, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutLen = 0;
    const maxBuf = options?.maxBufferBytes ?? 80 * 1024 * 1024;
    let stderrStr = '';

    const onAbort = () => {
      child.kill('SIGKILL');
      reject(new Error('Process cancelled'));
    };

    if (options?.abortSignal) {
      if (options.abortSignal.aborted) {
        child.kill('SIGKILL');
        reject(new Error('Process cancelled'));
        return;
      }
      options.abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutLen + chunk.length <= maxBuf) {
        stdoutChunks.push(chunk);
        stdoutLen += chunk.length;
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrStr += chunk.toString('utf8');
      if (stderrStr.length > 32000) {
        stderrStr = stderrStr.slice(-16000);
      }
    });

    child.on('error', (err) => {
      options?.abortSignal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      options?.abortSignal?.removeEventListener('abort', onAbort);
      if (code === 0) {
        resolve({ stdout: Buffer.concat(stdoutChunks), stderr: stderrStr });
      } else {
        reject(new Error(`${bin} exited with code ${code}: ${stderrStr.slice(-500)}`));
      }
    });
  });
}

export interface ProbeInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export async function probeVideo(filePath: string): Promise<ProbeInfo> {
  const { stdout } = await runProcess('ffprobe', [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);

  const parsed = JSON.parse(stdout.toString('utf8')) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      duration?: string;
    }>;
  };

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  if (!videoStream) {
    throw new Error('Файл не содержит видеопотока');
  }

  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(parsed.format?.duration ?? videoStream.duration ?? 0);
  if (!Number.isFinite(duration) || duration <= 0.1) {
    throw new Error('Не удалось определить длительность видео');
  }

  const width = Math.max(64, Number(videoStream.width ?? 1280));
  const height = Math.max(64, Number(videoStream.height ?? 720));

  let fps = 30;
  const rateStr = videoStream.avg_frame_rate && videoStream.avg_frame_rate !== '0/0'
    ? videoStream.avg_frame_rate
    : videoStream.r_frame_rate ?? '30/1';
  const [numStr, denStr] = rateStr.split('/');
  const num = Number(numStr);
  const den = Number(denStr || '1');
  if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
    fps = clamp(num / den, 12, 60);
  }

  return {
    duration,
    width,
    height,
    fps: Number(fps.toFixed(2)),
    hasAudio: Boolean(audioStream),
  };
}

/**
 * Real audio DSP beat detector + waveform extractor:
 * Decodes mono 22050Hz PCM, computes energy onset strength envelope,
 * runs tempo-weighted autocorrelation for BPM (72..176 BPM), and snaps beat
 * markers onto local transient peaks.
 */
export async function analyzeAudioAndBeats(
  filePath: string,
  duration: number,
  hasAudio: boolean
): Promise<{ detectedBpm: number; detectedBeats: number[]; waveform: number[] }> {
  const waveformBins = 240;
  const fallbackGrid = (bpm: number) => {
    const step = 60 / bpm;
    const beats: number[] = [];
    for (let t = 0; t < duration - 0.05; t += step) {
      beats.push(Number(t.toFixed(4)));
    }
    return {
      detectedBpm: bpm,
      detectedBeats: beats,
      waveform: Array.from({ length: waveformBins }, () => 0.08),
    };
  };

  if (!hasAudio) {
    return fallbackGrid(120);
  }

  const sampleRate = 22050;
  // Cap analysis at first 6 minutes to keep RAM bounded
  const analyzeDur = Math.min(duration, 360);
  let pcm: Buffer;
  try {
    const { stdout } = await runProcess(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        filePath,
        '-t',
        analyzeDur.toFixed(2),
        '-vn',
        '-ac',
        '1',
        '-ar',
        String(sampleRate),
        '-f',
        's16le',
        'pipe:1',
      ],
      { maxBufferBytes: 40 * 1024 * 1024 }
    );
    pcm = stdout;
  } catch {
    return fallbackGrid(120);
  }

  const totalSamples = Math.floor(pcm.length / 2);
  if (totalSamples < sampleRate * 0.5) {
    return fallbackGrid(120);
  }

  // 1. Build waveform preview peaks (240 bins)
  const samplesPerBin = Math.max(1, Math.floor(totalSamples / waveformBins));
  const rawWaveform = new Float32Array(waveformBins);
  let maxPeak = 1e-6;
  for (let b = 0; b < waveformBins; b++) {
    const start = b * samplesPerBin;
    const end = Math.min(totalSamples, start + samplesPerBin);
    let sumSq = 0;
    let peak = 0;
    for (let i = start; i < end; i++) {
      const s = Math.abs(pcm.readInt16LE(i * 2)) / 32768;
      sumSq += s * s;
      if (s > peak) peak = s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    const val = rms * 0.65 + peak * 0.35;
    rawWaveform[b] = val;
    if (val > maxPeak) maxPeak = val;
  }
  const waveform = Array.from(rawWaveform, (v) => Number(clamp(v / maxPeak, 0.04, 1).toFixed(3)));

  // If almost completely silent audio, return default 120 BPM
  if (maxPeak < 0.004) {
    return {
      detectedBpm: 120,
      detectedBeats: fallbackGrid(120).detectedBeats,
      waveform,
    };
  }

  // 2. Compute onset strength envelope (frame=512, hop=256 => ~86.13 Hz)
  const hop = 256;
  const frameSize = 512;
  const envRate = sampleRate / hop;
  const numFrames = Math.max(1, Math.floor((totalSamples - frameSize) / hop));
  const energies = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const base = f * hop;
    let e = 0;
    for (let j = 0; j < frameSize; j++) {
      const s = pcm.readInt16LE((base + j) * 2) / 32768;
      e += s * s;
    }
    energies[f] = Math.log1p(100 * (e / frameSize));
  }

  // Half-wave rectified first difference + local adaptive baseline removal
  const onset = new Float32Array(numFrames);
  for (let f = 1; f < numFrames; f++) {
    const diff = energies[f] - energies[f - 1];
    onset[f] = diff > 0 ? diff : 0;
  }

  const smoothWin = 12;
  const filteredOnset = new Float32Array(numFrames);
  let onsetMax = 1e-6;
  for (let f = 0; f < numFrames; f++) {
    const lo = Math.max(0, f - smoothWin);
    const hi = Math.min(numFrames - 1, f + smoothWin);
    let mean = 0;
    for (let k = lo; k <= hi; k++) mean += onset[k];
    mean /= hi - lo + 1;
    const v = Math.max(0, onset[f] - mean * 0.85);
    filteredOnset[f] = v;
    if (v > onsetMax) onsetMax = v;
  }
  for (let f = 0; f < numFrames; f++) {
    filteredOnset[f] /= onsetMax;
  }

  // 3. Autocorrelation for tempo estimation (72..176 BPM)
  const minBpm = 72;
  const maxBpm = 176;
  const minLag = Math.max(1, Math.floor((60 * envRate) / maxBpm));
  const maxLag = Math.min(Math.floor(numFrames / 2), Math.ceil((60 * envRate) / minBpm));

  let bestLag = Math.round((60 * envRate) / 120);
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    const limit = numFrames - lag;
    for (let f = 0; f < limit; f++) {
      corr += filteredOnset[f] * filteredOnset[f + lag];
    }
    corr /= Math.max(1, limit);

    // Add harmonic reinforcement at 2x lag to prefer true beat period
    let harmonic = 0;
    if (lag * 2 < numFrames) {
      const lim2 = numFrames - lag * 2;
      for (let f = 0; f < lim2; f++) {
        harmonic += filteredOnset[f] * filteredOnset[f + lag * 2];
      }
      harmonic /= Math.max(1, lim2);
    }

    const candBpm = (60 * envRate) / lag;
    // Subtle log-normal preference centered around 118 BPM
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(candBpm / 118) / 0.55, 2));
    const score = (corr + 0.5 * harmonic) * (0.7 + 0.3 * prior);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  const detectedBpm = Number(clamp((60 * envRate) / bestLag, 60, 200).toFixed(1));
  const beatPeriodFrames = (60 * envRate) / detectedBpm;

  // 4. Phase alignment across [0 .. beatPeriodFrames)
  const phaseSteps = Math.max(12, Math.round(beatPeriodFrames));
  let bestPhase = 0;
  let bestPhaseScore = -1;
  for (let p = 0; p < phaseSteps; p++) {
    const startFrame = (p / phaseSteps) * beatPeriodFrames;
    let score = 0;
    let count = 0;
    for (let pos = startFrame; pos < numFrames; pos += beatPeriodFrames) {
      const idx = Math.round(pos);
      if (idx >= 0 && idx < numFrames) {
        score += filteredOnset[idx];
        count++;
      }
    }
    if (count > 0 && score / count > bestPhaseScore) {
      bestPhaseScore = score / count;
      bestPhase = startFrame;
    }
  }

  // 5. Snap each beat locally (±45ms) onto strongest transient peak
  const snapRadius = Math.max(1, Math.round(0.045 * envRate));
  const detectedBeats: number[] = [];
  for (let pos = bestPhase; pos < numFrames; pos += beatPeriodFrames) {
    const center = Math.round(pos);
    let peakIdx = center;
    let peakVal = filteredOnset[center] ?? 0;
    for (let d = -snapRadius; d <= snapRadius; d++) {
      const idx = center + d;
      if (idx >= 0 && idx < numFrames && filteredOnset[idx] > peakVal * 1.08) {
        peakVal = filteredOnset[idx];
        peakIdx = idx;
      }
    }
    const sec = peakIdx / envRate;
    if (sec < duration - 0.04) {
      detectedBeats.push(Number(sec.toFixed(4)));
    }
  }

  // If video is longer than analyzed window, extend remaining grid at detectedBpm
  if (duration > analyzeDur && detectedBeats.length > 0) {
    const step = 60 / detectedBpm;
    let t = detectedBeats[detectedBeats.length - 1] + step;
    while (t < duration - 0.04) {
      detectedBeats.push(Number(t.toFixed(4)));
      t += step;
    }
  }

  return {
    detectedBpm,
    detectedBeats: detectedBeats.length >= 2 ? detectedBeats : fallbackGrid(detectedBpm).detectedBeats,
    waveform,
  };
}

/**
 * Generates a vibrant 12-second 120 BPM rhythmic demo video (24 beats) using FFmpeg lavfi.
 * Every beat 1-2-3-4 has a distinct bass/chord pitch and visual kinetic pulse so
 * Swap, Reverse, Silence (Black Screen), Remove, and Stutter are unmistakably clear!
 */
export async function generateDemoVideo(): Promise<{
  id: string;
  filePath: string;
  filename: string;
}> {
  const id = crypto.randomUUID();
  const filename = 'demo_120bpm_beatmachine.mp4';
  const filePath = safeResolve(UPLOADS_DIR, `${id}.mp4`);

  // 120 BPM => 0.5s per beat, 12 seconds => 24 crisp beats (6 bars of 4 beats)
  // Audio formula: punchy kick + distinct harmonic tone per beat in bar (C, E, G, A#)
  const monoExpr =
    "0.42*sin(2*PI*(55+95*exp(-18*mod(t,0.5)))*mod(t,0.5))*exp(-7*mod(t,0.5))" +
    "+0.28*sin(2*PI*(220+65*floor(mod(t/0.5,4)))*t)*exp(-4.5*mod(t,0.5))" +
    "+0.12*sin(2*PI*(440+130*floor(mod(t/0.5,4)))*t)*exp(-6*mod(t,0.5))";

  // Video: animated testsrc2 with rhythmic hue shift & brightness beat pulse every 0.5s
  const videoFilter =
    "testsrc2=size=960x540:rate=30:duration=12," +
    "hue=H='90*floor(t*2)+18*t'," +
    "eq=brightness='0.14*exp(-12*mod(t\\,0.5))':saturation=1.35," +
    "format=yuv420p";

  await runProcess('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    videoFilter,
    '-f',
    'lavfi',
    '-i',
    `aevalsrc='${monoExpr}|${monoExpr}':s=44100:d=12`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    filePath,
  ]);

  return { id, filePath, filename };
}

function buildAtempoChain(speed: number): string {
  const s = clamp(speed, 0.5, 2.5);
  if (Math.abs(s - 1) < 0.005) return '';
  if (s <= 2.0) {
    return `,atempo=${s.toFixed(4)}`;
  }
  const half = s / 2.0;
  return `,atempo=2.0,atempo=${half.toFixed(4)}`;
}

function computeTargetDimensions(
  srcW: number,
  srcH: number,
  srcFps: number,
  quality: QualityPreset
): { width: number; height: number; fps: number; preset: string; crf: string } {
  const maxHeight = quality === 'fast' ? 480 : quality === 'standard' ? 720 : 1080;
  const scale = srcH > maxHeight ? maxHeight / srcH : 1;
  // Ensure even dimensions for H.264 yuv420p
  let width = Math.max(128, Math.round((srcW * scale) / 2) * 2);
  let height = Math.max(128, Math.round((srcH * scale) / 2) * 2);
  if (width > 1920) {
    const wScale = 1920 / width;
    width = 1920;
    height = Math.max(128, Math.round((height * wScale) / 2) * 2);
  }
  const fps =
    quality === 'high' ? Math.round(clamp(srcFps, 24, 60)) : Math.round(clamp(srcFps, 24, 30));
  const preset = quality === 'fast' ? 'ultrafast' : quality === 'standard' ? 'veryfast' : 'fast';
  const crf = quality === 'fast' ? '23' : quality === 'standard' ? '20' : '18';

  return { width, height, fps, preset, crf };
}

export interface RenderVideoOptions {
  jobId: string;
  inputPath: string;
  meta: Pick<VideoMetadata, 'width' | 'height' | 'fps' | 'hasAudio'>;
  segments: RenderSegment[];
  quality: QualityPreset;
  outputPath: string;
  abortSignal?: AbortSignal;
  onProgress: (info: { progress: number; stage: string; segmentsDone: number }) => void;
}

/**
 * Video-optimized batched FFmpeg beat renderer:
 * - Fast input keyframe seeking per segment (-ss before -i)
 * - Exact A/V sync via per-segment trim/apad matching output duration
 * - Silence inserts pure black screen (or freeze/white) + exact silent stereo audio
 * - Reverse reverses both video frames and audio cleanly with monotonic PTS reset
 * - Batched MPEG-TS chunk rendering + zero-reencode concat join (+faststart)
 */
export async function renderVideoBeats(options: RenderVideoOptions): Promise<{
  duration: number;
  sizeBytes: number;
}> {
  const { jobId, inputPath, meta, segments, quality, outputPath, abortSignal, onProgress } = options;

  if (segments.length === 0) {
    throw new Error('После применения эффектов не осталось ни одного бита для рендера.');
  }

  const target = computeTargetDimensions(meta.width, meta.height, meta.fps, quality);
  const jobWorkDir = safeResolve(RENDERS_DIR, `work_${jobId}`);
  fs.mkdirSync(jobWorkDir, { recursive: true });

  const BATCH_SIZE = 16;
  const totalBatches = Math.ceil(segments.length / BATCH_SIZE);
  const chunkFiles: string[] = [];

  try {
    let segmentsDone = 0;

    for (let b = 0; b < totalBatches; b++) {
      if (abortSignal?.aborted) {
        throw new Error('Рендер отменён пользователем');
      }

      const batch = segments.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE);
      onProgress({
        progress: Math.min(92, Math.round((segmentsDone / segments.length) * 90) + 2),
        stage: `Рендер блока ${b + 1} из ${totalBatches} (${target.width}×${target.height} @ ${target.fps}fps)…`,
        segmentsDone,
      });

      const inputArgs: string[] = [];
      const filterLines: string[] = [];
      const concatPairs: string[] = [];
      let nextInputIndex = 0;

      for (let i = 0; i < batch.length; i++) {
        const seg = batch[i];
        const rawDur = Math.max(0.035, seg.end - seg.start);
        const speed = clamp(seg.speed || 1, 0.5, 2.5);
        const outDur = Math.max(0.035, seg.duration || rawDur / speed);
        const outDurStr = outDur.toFixed(4);
        const vLabel = `v${i}`;
        const aLabel = `a${i}`;

        if (seg.silence) {
          if (seg.silenceVisual === 'freeze') {
            const idx = nextInputIndex++;
            inputArgs.push('-ss', seg.start.toFixed(4), '-t', '0.15', '-i', inputPath);
            filterLines.push(
              `[${idx}:v]scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease,` +
                `pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,` +
                `fps=${target.fps},format=yuv420p,tpad=stop_mode=clone:stop_duration=${outDurStr},` +
                `trim=duration=${outDurStr},setpts=PTS-STARTPTS[${vLabel}]`
            );
          } else {
            const color = seg.silenceVisual === 'white' ? 'white' : 'black';
            filterLines.push(
              `color=c=${color}:s=${target.width}x${target.height}:r=${target.fps}:d=${outDurStr},` +
                `format=yuv420p,setsar=1,setpts=PTS-STARTPTS[${vLabel}]`
            );
          }

          filterLines.push(
            `aevalsrc=0|0:s=44100:d=${outDurStr},aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,` +
              `asetpts=PTS-STARTPTS[${aLabel}]`
          );
          concatPairs.push(`[${vLabel}][${aLabel}]`);
          continue;
        }

        // Normal, reversed, or speed-modified video+audio beat
        const idx = nextInputIndex++;
        // Slight padding on input read to guarantee enough frames for reverse/speed, then exact trim
        const readDur = rawDur + 0.04;
        inputArgs.push('-ss', seg.start.toFixed(4), '-t', readDur.toFixed(4), '-i', inputPath);

        const speedV = Math.abs(speed - 1) >= 0.005 ? `,setpts=(PTS-STARTPTS)/${speed.toFixed(4)}` : '';
        const revV = seg.reverse ? ',reverse,setpts=PTS-STARTPTS' : '';

        filterLines.push(
          `[${idx}:v]trim=duration=${rawDur.toFixed(4)},setpts=PTS-STARTPTS,` +
            `scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease,` +
            `pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,` +
            `fps=${target.fps},format=yuv420p${revV}${speedV},` +
            `tpad=stop_mode=clone:stop_duration=0.1,trim=duration=${outDurStr},setpts=PTS-STARTPTS[${vLabel}]`
        );

        if (meta.hasAudio) {
          const revA = seg.reverse ? ',areverse,asetpts=PTS-STARTPTS' : '';
          const speedA = buildAtempoChain(speed);
          filterLines.push(
            `[${idx}:a]atrim=duration=${rawDur.toFixed(4)},asetpts=PTS-STARTPTS,` +
              `aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo${revA}${speedA},` +
              `apad=whole_dur=${outDurStr},atrim=0:${outDurStr},asetpts=PTS-STARTPTS[${aLabel}]`
          );
        } else {
          filterLines.push(
            `aevalsrc=0|0:s=44100:d=${outDurStr},aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,` +
              `asetpts=PTS-STARTPTS[${aLabel}]`
          );
        }

        concatPairs.push(`[${vLabel}][${aLabel}]`);
      }

      if (batch.length === 1) {
        filterLines.push(`[v0]null[vout]`);
        filterLines.push(`[a0]anull[aout]`);
      } else {
        filterLines.push(`${concatPairs.join('')}concat=n=${batch.length}:v=1:a=1[vout][aout]`);
      }

      const filterScriptPath = safeResolve(jobWorkDir, `filter_${b}.txt`);
      fs.writeFileSync(filterScriptPath, filterLines.join(';\n'), 'utf8');

      const chunkPath = safeResolve(jobWorkDir, `chunk_${String(b).padStart(4, '0')}.ts`);
      chunkFiles.push(chunkPath);

      await runProcess(
        'ffmpeg',
        [
          '-y',
          '-v',
          'error',
          ...inputArgs,
          '-filter_complex_script',
          filterScriptPath,
          '-map',
          '[vout]',
          '-map',
          '[aout]',
          '-c:v',
          'libx264',
          '-profile:v',
          'main',
          '-level',
          '4.0',
          '-preset',
          target.preset,
          '-crf',
          target.crf,
          '-pix_fmt',
          'yuv420p',
          '-r',
          String(target.fps),
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ar',
          '44100',
          '-ac',
          '2',
          '-f',
          'mpegts',
          chunkPath,
        ],
        { abortSignal }
      );

      segmentsDone += batch.length;
    }

    // Final instant stream-copy concatenation into faststart MP4
    onProgress({
      progress: 95,
      stage: 'Финальная сборка MP4 без перекодирования…',
      segmentsDone: segments.length,
    });

    const concatListPath = safeResolve(jobWorkDir, 'concat_list.txt');
    const concatContent = chunkFiles
      .map((fp) => `file '${fp.replace(/'/g, "'\\''")}'`)
      .join('\n');
    fs.writeFileSync(concatListPath, concatContent, 'utf8');

    await runProcess(
      'ffmpeg',
      [
        '-y',
        '-v',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatListPath,
        '-c',
        'copy',
        '-bsf:a',
        'aac_adtstoasc',
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        outputPath,
      ],
      { abortSignal }
    );

    const stats = fs.statSync(outputPath);
    const outProbe = await probeVideo(outputPath);

    onProgress({
      progress: 100,
      stage: 'Готово',
      segmentsDone: segments.length,
    });

    return {
      duration: outProbe.duration,
      sizeBytes: stats.size,
    };
  } finally {
    // Always remove intermediate chunk directory
    fs.rmSync(jobWorkDir, { recursive: true, force: true });
  }
}

/**
 * Periodically removes temporary uploads/renders older than maxAgeMs.
 */
export function cleanupOldFiles(maxAgeMs = 2 * 60 * 60 * 1000): void {
  const now = Date.now();
  for (const dir of [UPLOADS_DIR, RENDERS_DIR]) {
    try {
      const entries = fs.readdirSync(dir);
      for (const entry of entries) {
        const full = path.join(dir, entry);
        try {
          const stat = fs.statSync(full);
          if (now - stat.mtimeMs > maxAgeMs) {
            fs.rmSync(full, { recursive: true, force: true });
          }
        } catch {
          // ignore race
        }
      }
    } catch {
      // ignore
    }
  }
}
