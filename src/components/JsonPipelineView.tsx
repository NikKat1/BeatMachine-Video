import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Upload } from 'lucide-react';
import type { BeatEffect } from '../shared/beatEngine.ts';
import {
  parseEffectsFromJson,
  serializeEffectsToBeatMachineJson,
} from '../shared/beatEngine.ts';
import { EFFECT_CATALOG } from '../shared/presets.ts';

interface JsonPipelineViewProps {
  effects: BeatEffect[];
  onApplyEffects: (next: BeatEffect[]) => void;
}

export const JsonPipelineView: React.FC<JsonPipelineViewProps> = ({
  effects,
  onApplyEffects,
}) => {
  const [text, setText] = useState(() => serializeEffectsToBeatMachineJson(effects));
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [appliedNotice, setAppliedNotice] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setText(serializeEffectsToBeatMachineJson(effects));
    setError(null);
  }, [effects]);

  const handleApply = () => {
    const parsed = parseEffectsFromJson(text);
    if (parsed.error) {
      setError(parsed.error);
      return;
    }
    setError(null);
    onApplyEffects(parsed.effects);
    setAppliedNotice(true);
    setTimeout(() => setAppliedNotice(false), 1800);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'beatmachine_effects.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result ?? '');
      setText(content);
      const parsed = parseEffectsFromJson(content);
      if (parsed.error) setError(parsed.error);
      else setError(null);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="mb-6">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white tracking-tight">
          JSON-конвейер
        </h1>
        <p className="text-sm text-[#8B93A3] mt-1.5 max-w-xl">
          Совместимо с <span className="font-mono text-[#D2D7E0]">beat-machine</span>. Вставьте JSON
          цепочки эффектов или сохраните свой пресет.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
        <div className="lg:col-span-7 bg-[#13161B] border border-white/[0.08] rounded-2xl overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-white/[0.08]">
            <span className="text-xs font-mono text-[#9BA4B5]">effects.json</span>
            <div className="flex items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportFile}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-medium bg-[#1A1E25] hover:bg-[#242A34] text-[#D2D7E0] rounded-xl border border-white/[0.08] cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Импорт
              </button>
              <button
                type="button"
                onClick={handleDownloadJson}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-medium bg-[#1A1E25] hover:bg-[#242A34] text-[#D2D7E0] rounded-xl border border-white/[0.08] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Файл
              </button>
              <button
                type="button"
                onClick={handleCopy}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-medium bg-[#1A1E25] hover:bg-[#242A34] text-[#D2D7E0] rounded-xl border border-white/[0.08] cursor-pointer"
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-[#34D399]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copied ? 'Ок' : 'Копия'}
              </button>
            </div>
          </div>

          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
            spellCheck={false}
            rows={12}
            className="w-full p-4 bg-[#0B0D10] text-xs font-mono text-[#E4E7ED] leading-relaxed focus:outline-none resize-y"
          />

          {error && (
            <div className="px-4 py-2.5 bg-[#2A1519] border-t border-[#F87171]/30 text-xs text-[#FCA5A5]">
              {error}
            </div>
          )}

          <div className="p-3 sm:p-4 border-t border-white/[0.08] bg-[#101318]">
            <button
              type="button"
              onClick={handleApply}
              className="w-full sm:w-auto min-h-[46px] px-5 text-sm font-semibold rounded-xl bg-[#F95738] hover:bg-[#ff6a4d] text-white transition-colors cursor-pointer"
            >
              {appliedNotice ? 'Применено' : 'Применить в студию'}
            </button>
          </div>
        </div>

        <div className="lg:col-span-5 bg-[#13161B] border border-white/[0.08] rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-white/[0.08]">
            <h2 className="font-display text-sm font-semibold text-white">
              Доступные типы эффектов
            </h2>
          </div>
          <div className="divide-y divide-white/[0.06] max-h-[420px] overflow-y-auto">
            {EFFECT_CATALOG.map((item) => (
              <div key={item.type} className="px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-[#F95738]">
                    &quot;{item.type}&quot;
                  </span>
                  <span className="text-xs text-[#D2D7E0]">{item.label}</span>
                </div>
                <p className="text-xs text-[#8B93A3] mt-1 leading-relaxed">
                  {item.videoBehavior}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
