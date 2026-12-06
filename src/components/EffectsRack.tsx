import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  Loader2,
  Minus,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BeatEffect,
  CutAnchor,
  EffectType,
  QualityPreset,
  RenderJobStatus,
  SilenceVisualMode,
} from '../shared/beatEngine.ts';
import {
  clamp,
  createDefaultEffect,
  MAX_EFFECTS_IN_CHAIN,
} from '../shared/beatEngine.ts';
import { EFFECT_CATALOG, getEffectMeta } from '../shared/presets.ts';

interface EffectsRackProps {
  effects: BeatEffect[];
  onChange: (next: BeatEffect[]) => void;
  quality: QualityPreset;
  onQualityChange: (q: QualityPreset) => void;
  renderJob: RenderJobStatus | null;
  isRenderCurrent: boolean;
  canRender: boolean;
  isDownloadingMp4: boolean;
  downloadProgress: number;
  onConvertAndDownload: () => void;
  onDownloadMp4: () => void;
  onForceReconvert: () => void;
  onCancelRender: () => void;
}

function summarizeEffect(fx: BeatEffect): string {
  switch (fx.type) {
    case 'swap':
      return `Меняет биты ${fx.xBeat} и ${fx.yBeat} (такт ${fx.barLength})`;
    case 'remove':
      return `Убирает каждый ${fx.period}-й бит`;
    case 'reverse':
      return fx.reverseOrder
        ? 'Всё видео и звук задом наперёд'
        : fx.period === 1
          ? 'Каждый бит в ревёрс'
          : `Ревёрс каждого ${fx.period}-го бита`;
    case 'silence':
      return `${
        fx.visualMode === 'black'
          ? 'Чёрный экран'
          : fx.visualMode === 'freeze'
            ? 'Стоп-кадр'
            : 'Белый экран'
      } · каждый ${fx.period}-й бит`;
    case 'repeat':
      return `Повтор каждого ${fx.period}-го бита ×${fx.times}`;
    case 'cut':
      return `Обрезка ${fx.numerator}/${fx.denominator} · каждый ${fx.period}-й`;
    case 'remap':
      return `Паттерн [${fx.pattern.join(', ')}]`;
    case 'shuffle':
      return fx.chunkSize === 0
        ? `Перемешать всё (seed ${fx.seed})`
        : `Перемешать по ${fx.chunkSize} бита`;
    case 'replace':
      return `Бит ${fx.targetBeat} заменить на бит ${fx.sourceBeat}`;
    case 'speed':
      return `Скорость ${fx.rate}× · каждый ${fx.period}-й`;
    case 'stutter':
      return `Заикание ×${fx.divisions} · каждый ${fx.period}-й`;
  }
}

function formatBytes(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export const EffectsRack: React.FC<EffectsRackProps> = ({
  effects,
  onChange,
  quality,
  onQualityChange,
  renderJob,
  isRenderCurrent,
  canRender,
  isDownloadingMp4,
  downloadProgress,
  onConvertAndDownload,
  onDownloadMp4,
  onForceReconvert,
  onCancelRender,
}) => {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(() => effects[0]?.id ?? null);

  const isRendering = Boolean(
    renderJob && (renderJob.status === 'queued' || renderJob.status === 'processing')
  );
  const readyToDownload = Boolean(
    isRenderCurrent && renderJob?.status === 'done' && renderJob.outputUrl
  );

  const addEffect = (type: EffectType) => {
    if (effects.length >= MAX_EFFECTS_IN_CHAIN) return;
    const created = createDefaultEffect(type);
    onChange([...effects, created]);
    setExpandedId(created.id);
    setPickerOpen(false);
  };

  const updateEffect = (id: string, patch: Partial<BeatEffect>) => {
    onChange(
      effects.map((fx) => (fx.id === id ? ({ ...fx, ...patch } as BeatEffect) : fx))
    );
  };

  const moveEffect = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= effects.length) return;
    const copy = [...effects];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    onChange(copy);
  };

  const removeEffect = (id: string) => {
    onChange(effects.filter((fx) => fx.id !== id));
    if (expandedId === id) setExpandedId(null);
  };

  return (
    <>
      <aside className="flex flex-col bg-[#13161B] border border-white/[0.08] rounded-2xl overflow-hidden h-full">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3.5 border-b border-white/[0.08]">
          <div>
            <h2 className="font-display text-base font-semibold text-white">Эффекты</h2>
            <p className="text-xs text-[#8B93A3]">
              {effects.length === 0
                ? 'Выберите эффект для видео'
                : `Активно: ${effects.filter((e) => e.enabled).length} из ${effects.length}`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {effects.length > 0 && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="min-h-[44px] px-3 text-xs font-medium text-[#8B93A3] hover:text-white rounded-xl hover:bg-white/[0.06] transition-colors cursor-pointer whitespace-nowrap"
              >
                Сброс
              </button>
            )}
            <button
              type="button"
              disabled={effects.length >= MAX_EFFECTS_IN_CHAIN}
              onClick={() => setPickerOpen(true)}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold rounded-xl bg-[#1F242D] hover:bg-[#2A313D] text-white border border-white/[0.1] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40"
            >
              <Plus className="w-4 h-4 text-[#F95738]" />
              Добавить
            </button>
          </div>
        </div>

        {/* Active Effects List */}
        <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06] lg:max-h-[460px]">
          {effects.length === 0 ? (
            <div className="px-4 py-8 text-center">
              <p className="text-sm font-medium text-white">Нет эффектов</p>
              <p className="text-xs text-[#8B93A3] mt-1">
                Нажмите на популярный эффект ниже или «Добавить»
              </p>
              <div className="mt-4 grid grid-cols-2 gap-2">
                {(['swap', 'reverse', 'silence', 'remove'] as EffectType[]).map((t) => {
                  const m = getEffectMeta(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => addEffect(t)}
                      className="min-h-[48px] px-3 py-2 text-xs font-medium bg-[#1A1E25] hover:bg-[#242A34] text-white border border-white/[0.08] rounded-xl transition-colors cursor-pointer text-left"
                    >
                      + {m.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            effects.map((fx, index) => {
              const meta = getEffectMeta(fx.type);
              const isOpen = expandedId === fx.id || effects.length === 1;

              return (
                <div
                  key={fx.id}
                  className={`p-3.5 sm:p-4 transition-opacity ${
                    fx.enabled ? 'opacity-100' : 'opacity-50'
                  }`}
                >
                  {/* Effect Card Header */}
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isOpen && effects.length > 1 ? null : fx.id)}
                      className="flex-1 min-w-0 text-left py-1 cursor-pointer"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs text-[#F95738] tabular-nums">
                          {index + 1}.
                        </span>
                        <span className="text-sm font-semibold text-white truncate">
                          {meta.label}
                        </span>
                        {effects.length > 1 &&
                          (isOpen ? (
                            <ChevronUp className="w-4 h-4 text-[#7D8596] shrink-0" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-[#7D8596] shrink-0" />
                          ))}
                      </div>
                      <p className="text-xs text-[#8B93A3] mt-0.5 truncate">
                        {summarizeEffect(fx)}
                      </p>
                    </button>

                    {/* Touch-friendly 44px action buttons */}
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateEffect(fx.id, { enabled: !fx.enabled })}
                        className="w-10 h-10 sm:w-9 sm:h-9 flex items-center justify-center rounded-lg hover:bg-white/10 text-[#9BA4B5] hover:text-white cursor-pointer"
                        title={fx.enabled ? 'Выключить' : 'Включить'}
                        aria-label={fx.enabled ? 'Выключить эффект' : 'Включить эффект'}
                      >
                        {fx.enabled ? (
                          <Eye className="w-4 h-4" />
                        ) : (
                          <EyeOff className="w-4 h-4" />
                        )}
                      </button>
                      {effects.length > 1 && (
                        <>
                          <button
                            type="button"
                            disabled={index === 0}
                            onClick={() => moveEffect(index, -1)}
                            className="w-10 h-10 sm:w-9 sm:h-9 flex items-center justify-center rounded-lg hover:bg-white/10 text-[#9BA4B5] hover:text-white disabled:opacity-25 cursor-pointer"
                            aria-label="Переместить выше"
                          >
                            <ArrowUp className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={index === effects.length - 1}
                            onClick={() => moveEffect(index, 1)}
                            className="w-10 h-10 sm:w-9 sm:h-9 flex items-center justify-center rounded-lg hover:bg-white/10 text-[#9BA4B5] hover:text-white disabled:opacity-25 cursor-pointer"
                            aria-label="Переместить ниже"
                          >
                            <ArrowDown className="w-4 h-4" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => removeEffect(fx.id)}
                        className="w-10 h-10 sm:w-9 sm:h-9 flex items-center justify-center rounded-lg hover:bg-[#F87171]/15 text-[#9BA4B5] hover:text-[#F87171] cursor-pointer"
                        aria-label="Удалить эффект"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Expanded Touch Controls */}
                  {isOpen && (
                    <div className="mt-3 pt-3 border-t border-white/[0.06] grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {fx.type === 'swap' && (
                        <>
                          <TouchStepper
                            label="Бит X"
                            value={fx.xBeat}
                            min={1}
                            max={fx.barLength}
                            onChange={(v) => updateEffect(fx.id, { xBeat: v })}
                          />
                          <TouchStepper
                            label="Бит Y"
                            value={fx.yBeat}
                            min={1}
                            max={fx.barLength}
                            onChange={(v) => updateEffect(fx.id, { yBeat: v })}
                          />
                          <TouchStepper
                            label="Битов в такте"
                            value={fx.barLength}
                            min={2}
                            max={16}
                            onChange={(v) =>
                              updateEffect(fx.id, {
                                barLength: v,
                                xBeat: Math.min(fx.xBeat, v),
                                yBeat: Math.min(fx.yBeat, v),
                              })
                            }
                          />
                        </>
                      )}

                      {fx.type === 'remove' && (
                        <>
                          <TouchStepper
                            label="Каждый N-й бит"
                            value={fx.period}
                            min={2}
                            max={16}
                            onChange={(v) =>
                              updateEffect(fx.id, {
                                period: v,
                                offset: Math.min(fx.offset, v - 1),
                                count: Math.min(fx.count, v - 1),
                              })
                            }
                          />
                          <TouchStepper
                            label="Начиная с бита"
                            value={fx.offset + 1}
                            min={1}
                            max={fx.period}
                            onChange={(v) => updateEffect(fx.id, { offset: v - 1 })}
                          />
                        </>
                      )}

                      {fx.type === 'reverse' && (
                        <>
                          <TouchStepper
                            label="Каждый N-й (1 = все)"
                            value={fx.period}
                            min={1}
                            max={16}
                            onChange={(v) =>
                              updateEffect(fx.id, {
                                period: v,
                                offset: Math.min(fx.offset, v - 1),
                              })
                            }
                          />
                          <TouchStepper
                            label="Начиная с бита"
                            value={fx.offset + 1}
                            min={1}
                            max={fx.period}
                            onChange={(v) => updateEffect(fx.id, { offset: v - 1 })}
                          />
                          <label className="sm:col-span-2 min-h-[44px] flex items-center gap-3 px-3 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-xs text-[#E4E7ED] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={fx.reverseOrder}
                              onChange={(e) =>
                                updateEffect(fx.id, { reverseOrder: e.target.checked })
                              }
                              className="w-4 h-4 accent-[#F95738]"
                            />
                            <span>Развернуть весь клип с конца к началу</span>
                          </label>
                        </>
                      )}

                      {fx.type === 'silence' && (
                        <>
                          <TouchStepper
                            label="Каждый N-й бит"
                            value={fx.period}
                            min={1}
                            max={16}
                            onChange={(v) =>
                              updateEffect(fx.id, {
                                period: v,
                                offset: Math.min(fx.offset, v - 1),
                              })
                            }
                          />
                          <TouchStepper
                            label="Начиная с бита"
                            value={fx.offset + 1}
                            min={1}
                            max={fx.period}
                            onChange={(v) => updateEffect(fx.id, { offset: v - 1 })}
                          />
                          <div className="sm:col-span-2 grid grid-cols-3 gap-1.5">
                            {(
                              [
                                { v: 'black', label: 'Чёрный экран' },
                                { v: 'freeze', label: 'Стоп-кадр' },
                                { v: 'white', label: 'Белый экран' },
                              ] as { v: SilenceVisualMode; label: string }[]
                            ).map((opt) => (
                              <button
                                key={opt.v}
                                type="button"
                                onClick={() => updateEffect(fx.id, { visualMode: opt.v })}
                                className={`min-h-[44px] px-2 text-xs font-medium rounded-xl border transition-colors cursor-pointer ${
                                  fx.visualMode === opt.v
                                    ? 'bg-[#F95738]/15 border-[#F95738] text-white'
                                    : 'bg-[#0B0D10] border-white/[0.08] text-[#8B93A3]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </>
                      )}

                      {fx.type === 'repeat' && (
                        <>
                          <TouchStepper
                            label="Каждый N-й бит"
                            value={fx.period}
                            min={1}
                            max={16}
                            onChange={(v) =>
                              updateEffect(fx.id, {
                                period: v,
                                offset: Math.min(fx.offset, v - 1),
                              })
                            }
                          />
                          <TouchStepper
                            label="Сколько раз (×)"
                            value={fx.times}
                            min={2}
                            max={8}
                            onChange={(v) => updateEffect(fx.id, { times: v })}
                          />
                          <label className="sm:col-span-2 min-h-[44px] flex items-center gap-3 px-3 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-xs text-[#E4E7ED] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={fx.overwrite}
                              onChange={(e) =>
                                updateEffect(fx.id, { overwrite: e.target.checked })
                              }
                              className="w-4 h-4 accent-[#F95738]"
                            />
                            <span>Сохранять общую длительность (перезаписать следующие)</span>
                          </label>
                        </>
                      )}

                      {fx.type === 'cut' && (
                        <>
                          <TouchStepper
                            label="Каждый N-й бит"
                            value={fx.period}
                            min={1}
                            max={16}
                            onChange={(v) =>
                              updateEffect(fx.id, {
                                period: v,
                                offset: Math.min(fx.offset, v - 1),
                              })
                            }
                          />
                          <TouchStepper
                            label="Оставить 1 / N бита"
                            value={fx.denominator}
                            min={2}
                            max={8}
                            onChange={(v) =>
                              updateEffect(fx.id, {
                                denominator: v,
                                numerator: Math.min(fx.numerator, v - 1),
                              })
                            }
                          />
                          <div className="sm:col-span-2 grid grid-cols-3 gap-1.5">
                            {(
                              [
                                { v: 'start', label: 'Начало' },
                                { v: 'middle', label: 'Середина' },
                                { v: 'end', label: 'Конец' },
                              ] as { v: CutAnchor; label: string }[]
                            ).map((opt) => (
                              <button
                                key={opt.v}
                                type="button"
                                onClick={() => updateEffect(fx.id, { anchor: opt.v })}
                                className={`min-h-[44px] px-2 text-xs font-medium rounded-xl border transition-colors cursor-pointer ${
                                  fx.anchor === opt.v
                                    ? 'bg-[#F95738]/15 border-[#F95738] text-white'
                                    : 'bg-[#0B0D10] border-white/[0.08] text-[#8B93A3]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </>
                      )}

                      {fx.type === 'remap' && (
                        <div className="sm:col-span-2 space-y-2.5">
                          <TouchStepper
                            label="Битов в такте"
                            value={fx.barLength}
                            min={2}
                            max={8}
                            onChange={(v) => updateEffect(fx.id, { barLength: v })}
                          />
                          <div className="flex flex-col gap-1">
                            <span className="text-xs text-[#8B93A3]">
                              Паттерн (0 = чёрный экран, -2 = ревёрс 2-го бита)
                            </span>
                            <input
                              type="text"
                              value={fx.pattern.join(', ')}
                              onChange={(e) => {
                                const nums = e.target.value
                                  .split(/[,\s]+/)
                                  .map((s) => Number(s.trim()))
                                  .filter((n) => Number.isFinite(n))
                                  .map((n) => Math.round(clamp(n, -fx.barLength, fx.barLength)));
                                if (nums.length > 0) {
                                  updateEffect(fx.id, { pattern: nums.slice(0, 16) });
                                }
                              }}
                              className="min-h-[44px] px-3 text-sm font-mono bg-[#0B0D10] border border-white/[0.1] rounded-xl text-white focus:outline-none focus:border-[#F95738]"
                              placeholder="1, 2, -2, 0"
                            />
                          </div>
                        </div>
                      )}

                      {fx.type === 'shuffle' && (
                        <>
                          <TouchStepper
                            label="Размер блока (0 = всё)"
                            value={fx.chunkSize}
                            min={0}
                            max={16}
                            onChange={(v) => updateEffect(fx.id, { chunkSize: v })}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateEffect(fx.id, {
                                seed: Math.floor(Math.random() * 9000) + 100,
                              })
                            }
                            className="min-h-[44px] self-end px-3 text-xs font-medium bg-[#1A1E25] hover:bg-[#242A34] text-white border border-white/[0.1] rounded-xl cursor-pointer"
                          >
                            Перемешать иначе (seed {fx.seed})
                          </button>
                        </>
                      )}

                      {fx.type === 'replace' && (
                        <>
                          <TouchStepper
                            label="Какой бит заменить"
                            value={fx.targetBeat}
                            min={1}
                            max={fx.barLength}
                            onChange={(v) => updateEffect(fx.id, { targetBeat: v })}
                          />
                          <TouchStepper
                            label="На какой бит"
                            value={fx.sourceBeat}
                            min={1}
                            max={fx.barLength}
                            onChange={(v) => updateEffect(fx.id, { sourceBeat: v })}
                          />
                        </>
                      )}

                      {fx.type === 'speed' && (
                        <>
                          <TouchStepper
                            label="Каждый N-й бит"
                            value={fx.period}
                            min={1}
                            max={16}
                            onChange={(v) =>
                              updateEffect(fx.id, {
                                period: v,
                                offset: Math.min(fx.offset, v - 1),
                              })
                            }
                          />
                          <div className="flex flex-col justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#0B0D10] border border-white/[0.08]">
                            <div className="flex justify-between text-xs">
                              <span className="text-[#8B93A3]">Скорость</span>
                              <span className="font-mono text-white">{fx.rate}×</span>
                            </div>
                            <input
                              type="range"
                              min={0.5}
                              max={2.0}
                              step={0.1}
                              value={fx.rate}
                              onChange={(e) =>
                                updateEffect(fx.id, { rate: Number(e.target.value) })
                              }
                              className="w-full accent-[#F95738] h-6"
                            />
                          </div>
                        </>
                      )}

                      {fx.type === 'stutter' && (
                        <>
                          <TouchStepper
                            label="Каждый N-й бит"
                            value={fx.period}
                            min={1}
                            max={16}
                            onChange={(v) =>
                              updateEffect(fx.id, {
                                period: v,
                                offset: Math.min(fx.offset, v - 1),
                              })
                            }
                          />
                          <TouchStepper
                            label="Повторов в бите (×)"
                            value={fx.divisions}
                            min={2}
                            max={8}
                            onChange={(v) => updateEffect(fx.id, { divisions: v })}
                          />
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Simple MP4 Export Footer */}
        <div className="p-4 border-t border-white/[0.08] bg-[#101318] space-y-3">
          {/* Compact Quality Row */}
          <div className="grid grid-cols-3 gap-1 p-1 bg-[#0B0D10] rounded-xl border border-white/[0.06]">
            {(
              [
                { key: 'fast', label: '480p Быстро' },
                { key: 'standard', label: '720p HD' },
                { key: 'high', label: '1080p Макс' },
              ] as const
            ).map((q) => (
              <button
                key={q.key}
                type="button"
                onClick={() => onQualityChange(q.key)}
                className={`min-h-[38px] px-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  quality === q.key
                    ? 'bg-[#1F242D] text-white'
                    : 'text-[#8B93A3] hover:text-white'
                }`}
              >
                {q.label}
              </button>
            ))}
          </div>

          {isRendering && renderJob ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="flex items-center gap-2 text-white font-medium truncate">
                  <Loader2 className="w-4 h-4 animate-spin text-[#F95738] shrink-0" />
                  <span className="truncate">
                    {renderJob.stage || 'Конвертация в MP4…'} ({renderJob.progress}%)
                  </span>
                </span>
                <button
                  type="button"
                  onClick={onCancelRender}
                  className="px-2.5 py-1 text-xs text-[#9BA4B5] hover:text-white bg-white/10 rounded-lg cursor-pointer shrink-0"
                >
                  Отмена
                </button>
              </div>
              <div className="w-full h-2 bg-white/10 rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#F95738] transition-all duration-200"
                  style={{ width: `${Math.max(4, renderJob.progress)}%` }}
                />
              </div>
            </div>
          ) : readyToDownload && renderJob?.outputUrl ? (
            <div className="space-y-2">
              <button
                type="button"
                disabled={isDownloadingMp4}
                onClick={onDownloadMp4}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold rounded-xl bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-60 text-white transition-colors cursor-pointer"
              >
                {isDownloadingMp4 ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Сохранение MP4… {downloadProgress}%
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4" />
                    Скачать готовый MP4 ({formatBytes(renderJob.outputSizeBytes)})
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={isDownloadingMp4}
                onClick={onForceReconvert}
                className="w-full min-h-[40px] text-xs font-medium text-[#8B93A3] hover:text-white transition-colors cursor-pointer"
              >
                Переконвертировать заново
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={!canRender || isDownloadingMp4}
              onClick={onConvertAndDownload}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold rounded-xl bg-[#F95738] hover:bg-[#ff6a4d] disabled:bg-[#2A2F3A] disabled:text-[#6E7787] text-white transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <Download className="w-4 h-4" />
              Конвертировать и скачать MP4
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Bottom Sheet / Desktop Modal for Adding Effects */}
      {pickerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-xs"
          onClick={() => setPickerOpen(false)}
        >
          <div
            className="w-full sm:max-w-lg max-h-[82vh] flex flex-col bg-[#13161B] border-t sm:border border-white/[0.12] rounded-t-3xl sm:rounded-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile drag bar */}
            <div className="sm:hidden w-10 h-1.5 bg-white/20 rounded-full mx-auto mt-3" />

            <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.08]">
              <h3 className="font-display text-base font-semibold text-white">
                Выберите эффект для видео
              </h3>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className="w-10 h-10 flex items-center justify-center rounded-xl text-[#9BA4B5] hover:text-white hover:bg-white/10 cursor-pointer"
                aria-label="Закрыть"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 overflow-y-auto space-y-1.5 pb-[max(1rem,env(safe-area-inset-bottom))]">
              {EFFECT_CATALOG.map((meta) => (
                <button
                  key={meta.type}
                  type="button"
                  onClick={() => addEffect(meta.type)}
                  className="w-full min-h-[58px] text-left px-4 py-3 rounded-xl bg-[#191D25] hover:bg-[#222833] border border-white/[0.06] hover:border-[#F95738]/50 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">{meta.label}</span>
                    <span className="text-xs font-mono text-[#7D8596]">{meta.englishName}</span>
                  </div>
                  <p className="text-xs text-[#9BA4B5] mt-1 leading-snug">{meta.videoBehavior}</p>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

interface TouchStepperProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}

const TouchStepper: React.FC<TouchStepperProps> = ({ label, value, min, max, onChange }) => (
  <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[#0B0D10] border border-white/[0.08]">
    <span className="text-xs text-[#9BA4B5] truncate">{label}</span>
    <div className="flex items-center gap-1 shrink-0">
      <button
        type="button"
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
        className="w-9 h-9 flex items-center justify-center rounded-lg bg-[#1A1E25] hover:bg-[#252B36] text-white disabled:opacity-30 cursor-pointer"
        aria-label={`Уменьшить ${label}`}
      >
        <Minus className="w-4 h-4" />
      </button>
      <span className="w-8 text-center font-mono text-sm font-semibold text-white tabular-nums">
        {value}
      </span>
      <button
        type="button"
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
        className="w-9 h-9 flex items-center justify-center rounded-lg bg-[#1A1E25] hover:bg-[#252B36] text-white disabled:opacity-30 cursor-pointer"
        aria-label={`Увеличить ${label}`}
      >
        <Plus className="w-4 h-4" />
      </button>
    </div>
  </div>
);
