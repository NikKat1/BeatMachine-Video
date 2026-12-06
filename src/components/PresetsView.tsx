import React from 'react';
import { Play, Plus } from 'lucide-react';
import type { BeatEffect } from '../shared/beatEngine.ts';
import { instantiatePreset, PRESETS, type PresetItem } from '../shared/presets.ts';

interface PresetsViewProps {
  onApplyPreset: (effects: BeatEffect[], mode: 'replace' | 'append') => void;
}

export const PresetsView: React.FC<PresetsViewProps> = ({ onApplyPreset }) => {
  const handleSelect = (preset: PresetItem, mode: 'replace' | 'append') => {
    onApplyPreset(instantiatePreset(preset), mode);
  };

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="mb-6">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white tracking-tight">
          Готовые пресеты
        </h1>
        <p className="text-sm text-[#8B93A3] mt-1.5 max-w-xl">
          Нажмите «Применить», чтобы сразу включить эффект для вашего видео.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
        {PRESETS.map((preset) => (
          <article
            key={preset.id}
            className="flex flex-col justify-between bg-[#13161B] border border-white/[0.08] rounded-2xl p-4 sm:p-5"
          >
            <div>
              <h2 className="font-display text-base font-semibold text-white">{preset.name}</h2>
              <p className="text-xs text-[#8B93A3] mt-1.5 leading-relaxed">{preset.subtitle}</p>

              <div className="mt-4 flex items-center gap-1.5">
                {preset.patternPreview.map((cell, i) => {
                  const isBlack = cell.includes('■');
                  const isRemoved = cell === '×';
                  const isRev = cell.includes('◀');
                  const isSwap = cell.includes('⇄') || cell.includes('?');

                  let cls = 'bg-[#1A1E25] border-white/[0.08] text-[#D2D7E0]';
                  if (isBlack) cls = 'bg-black border-dashed border-white/25 text-white/60';
                  else if (isRemoved)
                    cls = 'bg-[#0B0D10] border-white/[0.05] text-[#555D6D] line-through';
                  else if (isRev) cls = 'bg-[#2A1519] border-[#F87171]/40 text-[#FCA5A5]';
                  else if (isSwap) cls = 'bg-[#261E12] border-[#F59E0B]/40 text-[#FCD34D]';

                  return (
                    <div
                      key={`${preset.id}-${i}`}
                      className={`flex-1 h-9 rounded-lg border flex items-center justify-center font-mono text-xs tabular-nums ${cls}`}
                    >
                      {cell}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 pt-3.5 border-t border-white/[0.06] grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleSelect(preset, 'append')}
                className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 text-xs font-medium text-[#D2D7E0] bg-[#1A1E25] hover:bg-[#242A34] border border-white/[0.08] rounded-xl transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Добавить
              </button>
              <button
                type="button"
                onClick={() => handleSelect(preset, 'replace')}
                className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 text-xs font-semibold text-white bg-[#F95738] hover:bg-[#ff6a4d] rounded-xl transition-colors cursor-pointer whitespace-nowrap"
              >
                <Play className="w-4 h-4" />
                Применить
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
};
