export type EffectType =
  | 'swap'
  | 'remove'
  | 'reverse'
  | 'silence'
  | 'repeat'
  | 'cut'
  | 'remap'
  | 'shuffle'
  | 'replace'
  | 'speed'
  | 'stutter';

export type SilenceVisualMode = 'black' | 'freeze' | 'white';
export type CutAnchor = 'start' | 'end' | 'middle';

export interface BaseEffectConfig {
  id: string;
  type: EffectType;
  enabled: boolean;
}

export interface SwapEffectConfig extends BaseEffectConfig {
  type: 'swap';
  barLength: number; // e.g., 4
  xBeat: number; // 1-based index inside bar, e.g., 2
  yBeat: number; // 1-based index inside bar, e.g., 4
  offset: number; // 0-based beat shift
}

export interface RemoveEffectConfig extends BaseEffectConfig {
  type: 'remove';
  period: number; // every Nth beat
  offset: number; // 0-based index inside period (e.g. 1 with period 2 removes 2nd, 4th...)
  count: number; // consecutive beats removed at trigger
}

export interface ReverseEffectConfig extends BaseEffectConfig {
  type: 'reverse';
  period: number; // 1 = all beats, 2 = every 2nd beat
  offset: number;
  reverseOrder: boolean; // also reverse the sequence order of all beats
}

export interface SilenceEffectConfig extends BaseEffectConfig {
  type: 'silence';
  period: number;
  offset: number;
  visualMode: SilenceVisualMode; // 'black' puts black screen where audio is silenced
}

export interface RepeatEffectConfig extends BaseEffectConfig {
  type: 'repeat';
  period: number;
  offset: number;
  times: number; // total plays of that beat (2 = play twice)
  overwrite: boolean; // overwrite following beats instead of inserting
}

export interface CutEffectConfig extends BaseEffectConfig {
  type: 'cut';
  period: number;
  offset: number;
  numerator: number;
  denominator: number;
  anchor: CutAnchor;
}

export interface RemapEffectConfig extends BaseEffectConfig {
  type: 'remap';
  barLength: number;
  pattern: number[]; // 1-based beat index, 0 = black/silence, negative = reversed beat
}

export interface ShuffleEffectConfig extends BaseEffectConfig {
  type: 'shuffle';
  chunkSize: number; // 0 = entire video, 4 = shuffle within each 4-beat bar
  seed: number;
}

export interface ReplaceEffectConfig extends BaseEffectConfig {
  type: 'replace';
  barLength: number;
  targetBeat: number; // 1-based beat to overwrite
  sourceBeat: number; // 1-based beat to copy from
}

export interface SpeedEffectConfig extends BaseEffectConfig {
  type: 'speed';
  period: number;
  offset: number;
  rate: number; // 0.5 to 2.0
}

export interface StutterEffectConfig extends BaseEffectConfig {
  type: 'stutter';
  period: number;
  offset: number;
  divisions: number; // 2, 3, 4, 6, 8
}

export type BeatEffect =
  | SwapEffectConfig
  | RemoveEffectConfig
  | ReverseEffectConfig
  | SilenceEffectConfig
  | RepeatEffectConfig
  | CutEffectConfig
  | RemapEffectConfig
  | ShuffleEffectConfig
  | ReplaceEffectConfig
  | SpeedEffectConfig
  | StutterEffectConfig;

export interface BeatSegment {
  /** Source video start timestamp in seconds */
  start: number;
  /** Source video end timestamp in seconds */
  end: number;
  /** 1-based original beat number (0 for pure silence) */
  originalBeat: number;
  /** True if both video & audio are reversed */
  reverse: boolean;
  /** True if beat is silenced */
  silence: boolean;
  /** Visual fill when silenced ('black' default) */
  silenceVisual: SilenceVisualMode;
  /** Speed multiplier (1.0 normal, >1 faster, <1 slower) */
  speed: number;
  /** Tags describing transformations applied for UI display */
  tags: string[];
}

export interface RenderSegment {
  start: number;
  end: number;
  duration: number;
  reverse: boolean;
  silence: boolean;
  silenceVisual: SilenceVisualMode;
  speed: number;
}

export interface BeatGridConfig {
  mode: 'auto' | 'manual';
  bpm: number;
  offsetSec: number;
  subdivision: 0.5 | 1 | 2;
  trimStartSec: number;
  trimEndSec: number;
}

export interface VideoMetadata {
  id: string;
  filename: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  detectedBpm: number;
  detectedBeats: number[];
  waveform: number[]; // normalized 0..1 amplitude samples across full duration
  streamUrl: string;
}

export type QualityPreset = 'fast' | 'standard' | 'high';

export interface RenderJobStatus {
  jobId: string;
  status: 'queued' | 'processing' | 'done' | 'error' | 'cancelled';
  progress: number; // 0..100
  stage: string;
  segmentsTotal: number;
  segmentsDone: number;
  outputUrl?: string;
  downloadFilename?: string;
  outputDuration?: number;
  outputSizeBytes?: number;
  error?: string;
}

export const MAX_EFFECTS_IN_CHAIN = 16;
export const MAX_OUTPUT_SEGMENTS = 2400;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function createEffectId(): string {
  return `fx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createDefaultEffect(type: EffectType): BeatEffect {
  const id = createEffectId();
  switch (type) {
    case 'swap':
      return { id, type: 'swap', enabled: true, barLength: 4, xBeat: 2, yBeat: 4, offset: 0 };
    case 'remove':
      return { id, type: 'remove', enabled: true, period: 2, offset: 1, count: 1 };
    case 'reverse':
      return { id, type: 'reverse', enabled: true, period: 2, offset: 1, reverseOrder: false };
    case 'silence':
      return { id, type: 'silence', enabled: true, period: 2, offset: 1, visualMode: 'black' };
    case 'repeat':
      return { id, type: 'repeat', enabled: true, period: 4, offset: 0, times: 2, overwrite: false };
    case 'cut':
      return {
        id,
        type: 'cut',
        enabled: true,
        period: 2,
        offset: 0,
        numerator: 1,
        denominator: 2,
        anchor: 'start',
      };
    case 'remap':
      return { id, type: 'remap', enabled: true, barLength: 4, pattern: [1, 2, 1, 4] };
    case 'shuffle':
      return { id, type: 'shuffle', enabled: true, chunkSize: 4, seed: 42 };
    case 'replace':
      return { id, type: 'replace', enabled: true, barLength: 4, targetBeat: 3, sourceBeat: 1 };
    case 'speed':
      return { id, type: 'speed', enabled: true, period: 4, offset: 3, rate: 1.5 };
    case 'stutter':
      return { id, type: 'stutter', enabled: true, period: 4, offset: 3, divisions: 4 };
  }
}

/**
 * Computes active beat boundary timestamps from either auto-detected beats or manual BPM grid,
 * applying subdivision and optional trim range.
 */
export function buildBeatTimestamps(
  detectedBeats: number[],
  duration: number,
  grid: BeatGridConfig
): number[] {
  const safeDuration = Math.max(0.1, duration);
  const trimStart = clamp(grid.trimStartSec, 0, Math.max(0, safeDuration - 0.1));
  const trimEnd = clamp(
    grid.trimEndSec > trimStart + 0.1 ? grid.trimEndSec : safeDuration,
    trimStart + 0.1,
    safeDuration
  );

  let rawBeats: number[] = [];

  if (grid.mode === 'auto' && detectedBeats.length >= 2) {
    rawBeats = detectedBeats.map((t) => clamp(t + grid.offsetSec, 0, safeDuration));
  } else {
    const bpm = clamp(grid.bpm, 40, 260);
    const beatLen = 60 / bpm;
    let t = clamp(grid.offsetSec, -beatLen, safeDuration);
    while (t < 0) t += beatLen;
    while (t < safeDuration - 0.02) {
      rawBeats.push(Number(t.toFixed(4)));
      t += beatLen;
    }
  }

  // Deduplicate and sort
  rawBeats = rawBeats
    .filter((t) => Number.isFinite(t) && t >= 0 && t <= safeDuration)
    .sort((a, b) => a - b);

  // Apply subdivision (0.5 = half-time / merge pairs, 1 = normal, 2 = double-time / split midpoints)
  let subdivided: number[] = [];
  if (grid.subdivision === 0.5) {
    for (let i = 0; i < rawBeats.length; i += 2) {
      subdivided.push(rawBeats[i]);
    }
  } else if (grid.subdivision === 2) {
    for (let i = 0; i < rawBeats.length; i++) {
      subdivided.push(rawBeats[i]);
      if (i + 1 < rawBeats.length) {
        subdivided.push((rawBeats[i] + rawBeats[i + 1]) / 2);
      }
    }
  } else {
    subdivided = rawBeats;
  }

  // Filter to trim range and avoid tiny tail stub segments (<0.16s) near the end of the video
  const inRange = subdivided.filter((t) => t > trimStart + 0.05 && t < trimEnd - 0.16);
  return [trimStart, ...inRange, trimEnd];
}

/**
 * Converts sorted beat boundary timestamps into initial BeatSegments.
 */
export function timestampsToSegments(timestamps: number[]): BeatSegment[] {
  const segments: BeatSegment[] = [];
  for (let i = 0; i < timestamps.length - 1; i++) {
    const start = timestamps[i];
    const end = timestamps[i + 1];
    if (end - start < 0.03) continue;
    segments.push({
      start,
      end,
      originalBeat: segments.length + 1,
      reverse: false,
      silence: false,
      silenceVisual: 'black',
      speed: 1,
      tags: [],
    });
  }
  return segments;
}

function cloneSegment(seg: BeatSegment, extraTag?: string): BeatSegment {
  return {
    ...seg,
    tags: extraTag ? (seg.tags.includes(extraTag) ? [...seg.tags] : [...seg.tags, extraTag]) : [...seg.tags],
  };
}

function applySingleEffect(segments: BeatSegment[], effect: BeatEffect): BeatSegment[] {
  if (!effect.enabled || segments.length === 0) return segments;

  switch (effect.type) {
    case 'swap': {
      const barLen = Math.max(2, Math.round(clamp(effect.barLength, 2, 32)));
      const xIdx = Math.round(clamp(effect.xBeat, 1, barLen)) - 1;
      const yIdx = Math.round(clamp(effect.yBeat, 1, barLen)) - 1;
      const offset = Math.max(0, Math.round(clamp(effect.offset, 0, 32)));
      if (xIdx === yIdx) return segments;

      const out = segments.map((s) => cloneSegment(s));
      for (let base = offset; base < out.length; base += barLen) {
        const a = base + xIdx;
        const b = base + yIdx;
        if (a < out.length && b < out.length) {
          const temp = cloneSegment(out[a], 'swap');
          out[a] = cloneSegment(out[b], 'swap');
          out[b] = temp;
        }
      }
      return out;
    }

    case 'remove': {
      const period = Math.max(2, Math.round(clamp(effect.period, 2, 64)));
      const offset = Math.round(clamp(effect.offset, 0, period - 1));
      const count = Math.round(clamp(effect.count, 1, period - 1));
      const out: BeatSegment[] = [];
      for (let i = 0; i < segments.length; i++) {
        const phase = ((i - offset) % period + period) % period;
        if (phase < count) {
          continue;
        }
        out.push(cloneSegment(segments[i]));
      }
      return out;
    }

    case 'reverse': {
      const period = Math.max(1, Math.round(clamp(effect.period, 1, 64)));
      const offset = Math.round(clamp(effect.offset, 0, Math.max(0, period - 1)));
      let out = segments.map((seg, i) => {
        const phase = ((i - offset) % period + period) % period;
        if (phase === 0) {
          const next = cloneSegment(seg, 'reverse');
          next.reverse = !next.reverse;
          return next;
        }
        return cloneSegment(seg);
      });
      if (effect.reverseOrder) {
        out = out.reverse().map((s) => cloneSegment(s, 'order-rev'));
      }
      return out;
    }

    case 'silence': {
      const period = Math.max(1, Math.round(clamp(effect.period, 1, 64)));
      const offset = Math.round(clamp(effect.offset, 0, Math.max(0, period - 1)));
      const visualMode: SilenceVisualMode =
        effect.visualMode === 'freeze' || effect.visualMode === 'white' ? effect.visualMode : 'black';

      return segments.map((seg, i) => {
        const phase = ((i - offset) % period + period) % period;
        if (phase === 0) {
          const next = cloneSegment(seg, 'silence');
          next.silence = true;
          next.silenceVisual = visualMode;
          next.reverse = false;
          return next;
        }
        return cloneSegment(seg);
      });
    }

    case 'repeat': {
      const period = Math.max(1, Math.round(clamp(effect.period, 1, 64)));
      const offset = Math.round(clamp(effect.offset, 0, Math.max(0, period - 1)));
      const times = Math.round(clamp(effect.times, 2, 8));
      const out: BeatSegment[] = [];

      let i = 0;
      while (i < segments.length && out.length < MAX_OUTPUT_SEGMENTS) {
        const phase = ((i - offset) % period + period) % period;
        if (phase === 0) {
          for (let r = 0; r < times && out.length < MAX_OUTPUT_SEGMENTS; r++) {
            out.push(cloneSegment(segments[i], r > 0 ? 'repeat' : undefined));
          }
          i += effect.overwrite ? times : 1;
        } else {
          out.push(cloneSegment(segments[i]));
          i += 1;
        }
      }
      return out;
    }

    case 'cut': {
      const period = Math.max(1, Math.round(clamp(effect.period, 1, 64)));
      const offset = Math.round(clamp(effect.offset, 0, Math.max(0, period - 1)));
      const den = Math.max(2, Math.round(clamp(effect.denominator, 2, 16)));
      const num = Math.round(clamp(effect.numerator, 1, den - 1));
      const ratio = num / den;

      return segments.map((seg, i) => {
        const phase = ((i - offset) % period + period) % period;
        if (phase !== 0) return cloneSegment(seg);

        const dur = seg.end - seg.start;
        const newDur = Math.max(0.04, dur * ratio);
        let newStart = seg.start;
        let newEnd = seg.start + newDur;

        if (effect.anchor === 'end') {
          newStart = seg.end - newDur;
          newEnd = seg.end;
        } else if (effect.anchor === 'middle') {
          const pad = (dur - newDur) / 2;
          newStart = seg.start + pad;
          newEnd = seg.end - pad;
        }

        const next = cloneSegment(seg, 'cut');
        next.start = newStart;
        next.end = newEnd;
        return next;
      });
    }

    case 'remap': {
      const barLen = Math.max(1, Math.round(clamp(effect.barLength, 1, 16)));
      const rawPattern = Array.isArray(effect.pattern) && effect.pattern.length > 0 ? effect.pattern : [1, 2, 1, 4];
      const pattern = rawPattern.slice(0, 32);
      const out: BeatSegment[] = [];

      for (let base = 0; base < segments.length && out.length < MAX_OUTPUT_SEGMENTS; base += barLen) {
        const bar = segments.slice(base, base + barLen);
        if (bar.length === 0) break;
        const avgDur = bar.reduce((acc, s) => acc + (s.end - s.start), 0) / bar.length;

        for (const token of pattern) {
          if (out.length >= MAX_OUTPUT_SEGMENTS) break;
          const idx = Math.round(token);
          if (idx === 0) {
            out.push({
              start: bar[0].start,
              end: bar[0].start + Math.max(0.05, avgDur),
              originalBeat: 0,
              reverse: false,
              silence: true,
              silenceVisual: 'black',
              speed: 1,
              tags: ['remap', 'silence'],
            });
            continue;
          }
          const absIndex = Math.abs(idx) - 1;
          if (absIndex >= bar.length) continue;
          const picked = cloneSegment(bar[absIndex], 'remap');
          if (idx < 0) {
            picked.reverse = !picked.reverse;
            if (!picked.tags.includes('reverse')) picked.tags.push('reverse');
          }
          out.push(picked);
        }
      }
      return out;
    }

    case 'shuffle': {
      const chunkSize = Math.round(clamp(effect.chunkSize, 0, 64));
      const rng = mulberry32(Math.round(effect.seed || 42));
      const out = segments.map((s) => cloneSegment(s, 'shuffle'));

      const shuffleSlice = (from: number, to: number) => {
        for (let i = to - 1; i > from; i--) {
          const j = from + Math.floor(rng() * (i - from + 1));
          const tmp = out[i];
          out[i] = out[j];
          out[j] = tmp;
        }
      };

      if (chunkSize === 0 || chunkSize >= out.length) {
        shuffleSlice(0, out.length);
      } else {
        for (let start = 0; start < out.length; start += chunkSize) {
          shuffleSlice(start, Math.min(out.length, start + chunkSize));
        }
      }
      return out;
    }

    case 'replace': {
      const barLen = Math.max(2, Math.round(clamp(effect.barLength, 2, 32)));
      const targetIdx = Math.round(clamp(effect.targetBeat, 1, barLen)) - 1;
      const sourceIdx = Math.round(clamp(effect.sourceBeat, 1, barLen)) - 1;
      if (targetIdx === sourceIdx) return segments;

      const out = segments.map((s) => cloneSegment(s));
      for (let base = 0; base < out.length; base += barLen) {
        const t = base + targetIdx;
        const s = base + sourceIdx;
        if (t < out.length && s < out.length) {
          out[t] = cloneSegment(out[s], 'replace');
        }
      }
      return out;
    }

    case 'speed': {
      const period = Math.max(1, Math.round(clamp(effect.period, 1, 64)));
      const offset = Math.round(clamp(effect.offset, 0, Math.max(0, period - 1)));
      const rate = Number(clamp(effect.rate, 0.5, 2.0).toFixed(2));
      if (Math.abs(rate - 1) < 0.01) return segments;

      return segments.map((seg, i) => {
        const phase = ((i - offset) % period + period) % period;
        if (phase === 0) {
          const next = cloneSegment(seg, 'speed');
          next.speed = Number(clamp(next.speed * rate, 0.5, 2.5).toFixed(2));
          return next;
        }
        return cloneSegment(seg);
      });
    }

    case 'stutter': {
      const period = Math.max(1, Math.round(clamp(effect.period, 1, 64)));
      const offset = Math.round(clamp(effect.offset, 0, Math.max(0, period - 1)));
      const divisions = Math.round(clamp(effect.divisions, 2, 8));
      const out: BeatSegment[] = [];

      for (let i = 0; i < segments.length && out.length < MAX_OUTPUT_SEGMENTS; i++) {
        const seg = segments[i];
        const phase = ((i - offset) % period + period) % period;
        if (phase !== 0) {
          out.push(cloneSegment(seg));
          continue;
        }
        const sliceDur = Math.max(0.04, (seg.end - seg.start) / divisions);
        for (let d = 0; d < divisions && out.length < MAX_OUTPUT_SEGMENTS; d++) {
          const next = cloneSegment(seg, 'stutter');
          next.end = Math.min(seg.end, seg.start + sliceDur);
          out.push(next);
        }
      }
      return out;
    }
  }
}

export function applyEffectChain(initialSegments: BeatSegment[], effects: BeatEffect[]): BeatSegment[] {
  let current = initialSegments.slice(0, MAX_OUTPUT_SEGMENTS);
  for (const fx of effects.slice(0, MAX_EFFECTS_IN_CHAIN)) {
    current = applySingleEffect(current, fx);
    if (current.length === 0) break;
  }
  return current.slice(0, MAX_OUTPUT_SEGMENTS);
}

export function getSegmentOutputDuration(seg: Pick<BeatSegment, 'start' | 'end' | 'speed'>): number {
  const raw = Math.max(0.03, seg.end - seg.start);
  const speed = clamp(seg.speed || 1, 0.5, 2.5);
  return raw / speed;
}

export function getTotalDuration(segments: Pick<BeatSegment, 'start' | 'end' | 'speed'>[]): number {
  return segments.reduce((sum, s) => sum + getSegmentOutputDuration(s), 0);
}

/**
 * Video optimization: merges consecutive unmodified contiguous beat segments into single
 * continuous FFmpeg trim ranges so we avoid unnecessary re-slicing & filter graph bloat.
 */
export function coalesceSegmentsForRender(segments: BeatSegment[]): RenderSegment[] {
  const result: RenderSegment[] = [];
  for (const seg of segments) {
    const start = Math.max(0, seg.start);
    const end = Math.max(start + 0.03, seg.end);
    const speed = clamp(seg.speed || 1, 0.5, 2.5);
    const duration = (end - start) / speed;

    const prev = result[result.length - 1];
    const canMergeNormal =
      prev &&
      !prev.silence &&
      !seg.silence &&
      !prev.reverse &&
      !seg.reverse &&
      Math.abs(prev.speed - 1) < 0.005 &&
      Math.abs(speed - 1) < 0.005 &&
      Math.abs(prev.end - start) < 0.004;

    const canMergeBlackSilence =
      prev &&
      prev.silence &&
      seg.silence &&
      prev.silenceVisual === seg.silenceVisual &&
      prev.silenceVisual !== 'freeze';

    if (canMergeNormal) {
      prev.end = end;
      prev.duration = prev.end - prev.start;
    } else if (canMergeBlackSilence) {
      prev.duration += duration;
      prev.end = prev.start + prev.duration;
    } else {
      result.push({
        start,
        end,
        duration,
        reverse: seg.reverse,
        silence: seg.silence,
        silenceVisual: seg.silenceVisual,
        speed,
      });
    }
  }
  return result;
}

/**
 * Serializes effects to clean beat-machine-compatible JSON array (omitting internal UI IDs).
 */
export function serializeEffectsToBeatMachineJson(effects: BeatEffect[]): string {
  const clean = effects
    .filter((fx) => fx.enabled)
    .map((fx) => {
      switch (fx.type) {
        case 'swap':
          return {
            type: 'swap',
            bar_length: fx.barLength,
            x_period: fx.xBeat,
            y_period: fx.yBeat,
            offset: fx.offset,
          };
        case 'remove':
          return { type: 'remove', period: fx.period, offset: fx.offset, count: fx.count };
        case 'reverse':
          return {
            type: 'reverse',
            period: fx.period,
            offset: fx.offset,
            reverse_order: fx.reverseOrder,
          };
        case 'silence':
          return {
            type: 'silence',
            period: fx.period,
            offset: fx.offset,
            visual_mode: fx.visualMode,
          };
        case 'repeat':
          return {
            type: 'repeat',
            period: fx.period,
            offset: fx.offset,
            times: fx.times,
            overwrite: fx.overwrite,
          };
        case 'cut':
          return {
            type: 'cut',
            period: fx.period,
            offset: fx.offset,
            numerator: fx.numerator,
            denominator: fx.denominator,
            anchor: fx.anchor,
          };
        case 'remap':
          return { type: 'remap', bar_length: fx.barLength, pattern: fx.pattern };
        case 'shuffle':
          return { type: 'shuffle', chunk_size: fx.chunkSize, seed: fx.seed };
        case 'replace':
          return {
            type: 'replace',
            bar_length: fx.barLength,
            target_beat: fx.targetBeat,
            source_beat: fx.sourceBeat,
          };
        case 'speed':
          return { type: 'speed', period: fx.period, offset: fx.offset, rate: fx.rate };
        case 'stutter':
          return { type: 'stutter', period: fx.period, offset: fx.offset, divisions: fx.divisions };
      }
    });
  return JSON.stringify(clean, null, 2);
}

/**
 * Parses both BeatMachine Video JSON and original GitHub beat-machine CLI JSON arrays.
 */
export function parseEffectsFromJson(rawJson: string): { effects: BeatEffect[]; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      effects: [],
      error: `Ошибка синтаксиса JSON: ${err instanceof Error ? err.message : 'неверный формат'}`,
    };
  }

  if (!Array.isArray(parsed)) {
    return { effects: [], error: 'JSON должен быть массивом эффектов, например [{"type": "swap", ...}]' };
  }

  if (parsed.length > MAX_EFFECTS_IN_CHAIN) {
    return { effects: [], error: `Максимум ${MAX_EFFECTS_IN_CHAIN} эффектов в цепочке.` };
  }

  const effects: BeatEffect[] = [];

  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item || typeof item !== 'object') {
      return { effects: [], error: `Элемент #${i + 1} должен быть объектом.` };
    }
    const obj = item as Record<string, unknown>;
    const rawType = String(obj.type ?? '').toLowerCase();
    const id = typeof obj.id === 'string' && obj.id ? obj.id : createEffectId();
    const enabled = obj.enabled === undefined ? true : Boolean(obj.enabled);

    switch (rawType) {
      case 'swap': {
        const x = Number(obj.xBeat ?? obj.x_period ?? obj.x ?? 2);
        const y = Number(obj.yBeat ?? obj.y_period ?? obj.y ?? 4);
        const barLen = Number(obj.barLength ?? obj.bar_length ?? Math.max(4, x, y));
        const offset = Number(obj.offset ?? 0);
        effects.push({
          id,
          type: 'swap',
          enabled,
          barLength: Math.round(clamp(barLen, 2, 32)),
          xBeat: Math.round(clamp(x, 1, Math.round(clamp(barLen, 2, 32)))),
          yBeat: Math.round(clamp(y, 1, Math.round(clamp(barLen, 2, 32)))),
          offset: Math.round(clamp(offset, 0, 32)),
        });
        break;
      }
      case 'remove':
      case 'removeeverynth': {
        const period = Math.round(clamp(Number(obj.period ?? 2), 2, 64));
        const offset = Math.round(clamp(Number(obj.offset ?? 1), 0, period - 1));
        const count = Math.round(clamp(Number(obj.count ?? 1), 1, period - 1));
        effects.push({ id, type: 'remove', enabled, period, offset, count });
        break;
      }
      case 'reverse':
      case 'reverseeverynth': {
        const period = Math.round(clamp(Number(obj.period ?? 2), 1, 64));
        const offset = Math.round(clamp(Number(obj.offset ?? (period === 1 ? 0 : 1)), 0, period - 1));
        const reverseOrder = Boolean(obj.reverseOrder ?? obj.reverse_order ?? false);
        effects.push({ id, type: 'reverse', enabled, period, offset, reverseOrder });
        break;
      }
      case 'silence':
      case 'silenceeverynth': {
        const period = Math.round(clamp(Number(obj.period ?? 2), 1, 64));
        const offset = Math.round(clamp(Number(obj.offset ?? 1), 0, period - 1));
        const vm = String(obj.visualMode ?? obj.visual_mode ?? 'black');
        const visualMode: SilenceVisualMode =
          vm === 'freeze' || vm === 'white' ? vm : 'black';
        effects.push({ id, type: 'silence', enabled, period, offset, visualMode });
        break;
      }
      case 'repeat':
      case 'repeateverynth': {
        const period = Math.round(clamp(Number(obj.period ?? 4), 1, 64));
        const offset = Math.round(clamp(Number(obj.offset ?? 0), 0, period - 1));
        const times = Math.round(clamp(Number(obj.times ?? obj.count ?? 2), 2, 8));
        const overwrite = Boolean(obj.overwrite ?? false);
        effects.push({ id, type: 'repeat', enabled, period, offset, times, overwrite });
        break;
      }
      case 'cut':
      case 'cuteverynth': {
        const period = Math.round(clamp(Number(obj.period ?? 2), 1, 64));
        const offset = Math.round(clamp(Number(obj.offset ?? 0), 0, period - 1));
        const denominator = Math.round(clamp(Number(obj.denominator ?? 2), 2, 16));
        const numerator = Math.round(clamp(Number(obj.numerator ?? 1), 1, denominator - 1));
        const rawAnchor = String(obj.anchor ?? 'start');
        const anchor: CutAnchor =
          rawAnchor === 'end' || rawAnchor === 'middle' ? rawAnchor : 'start';
        effects.push({ id, type: 'cut', enabled, period, offset, numerator, denominator, anchor });
        break;
      }
      case 'remap': {
        const barLength = Math.round(clamp(Number(obj.barLength ?? obj.bar_length ?? 4), 1, 16));
        const rawPat = Array.isArray(obj.pattern) ? obj.pattern : [1, 2, 1, 4];
        const pattern = rawPat
          .map((n) => Math.round(clamp(Number(n), -barLength, barLength)))
          .slice(0, 32);
        effects.push({
          id,
          type: 'remap',
          enabled,
          barLength,
          pattern: pattern.length > 0 ? pattern : [1, 2, 1, 4],
        });
        break;
      }
      case 'shuffle':
      case 'randomize': {
        const chunkSize = Math.round(clamp(Number(obj.chunkSize ?? obj.chunk_size ?? 4), 0, 64));
        const seed = Math.round(clamp(Number(obj.seed ?? 42), 1, 999999));
        effects.push({ id, type: 'shuffle', enabled, chunkSize, seed });
        break;
      }
      case 'replace':
      case 'replaceeverynth': {
        const barLength = Math.round(clamp(Number(obj.barLength ?? obj.bar_length ?? 4), 2, 32));
        const targetBeat = Math.round(clamp(Number(obj.targetBeat ?? obj.target_beat ?? 3), 1, barLength));
        const sourceBeat = Math.round(clamp(Number(obj.sourceBeat ?? obj.source_beat ?? 1), 1, barLength));
        effects.push({ id, type: 'replace', enabled, barLength, targetBeat, sourceBeat });
        break;
      }
      case 'speed': {
        const period = Math.round(clamp(Number(obj.period ?? 4), 1, 64));
        const offset = Math.round(clamp(Number(obj.offset ?? 3), 0, period - 1));
        const rate = Number(clamp(Number(obj.rate ?? 1.5), 0.5, 2.0).toFixed(2));
        effects.push({ id, type: 'speed', enabled, period, offset, rate });
        break;
      }
      case 'stutter': {
        const period = Math.round(clamp(Number(obj.period ?? 4), 1, 64));
        const offset = Math.round(clamp(Number(obj.offset ?? 3), 0, period - 1));
        const divisions = Math.round(clamp(Number(obj.divisions ?? 4), 2, 8));
        effects.push({ id, type: 'stutter', enabled, period, offset, divisions });
        break;
      }
      default:
        return {
          effects: [],
          error: `Неизвестный тип эффекта "${rawType}" в элементе #${i + 1}.`,
        };
    }
  }

  return { effects };
}
