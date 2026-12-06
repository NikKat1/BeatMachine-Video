import type { BeatEffect, EffectType } from './beatEngine.ts';
import { createEffectId } from './beatEngine.ts';

export interface EffectMeta {
  type: EffectType;
  label: string;
  englishName: string;
  shortDesc: string;
  videoBehavior: string;
  category: 'structure' | 'time' | 'audio-visual';
}

export const EFFECT_CATALOG: EffectMeta[] = [
  {
    type: 'swap',
    label: 'Обмен битов',
    englishName: 'Swap',
    shortDesc: 'Меняет местами два выбранных бита в каждом такте (например, 2-й и 4-й).',
    videoBehavior: 'Синхронно переставляет видеофрагменты и звук местами.',
    category: 'structure',
  },
  {
    type: 'remove',
    label: 'Удаление битов',
    englishName: 'RemoveEveryNth',
    shortDesc: 'Вырезает каждый N-й бит (классический эффект «каждый второй бит пропал»).',
    videoBehavior: 'Жёсткая склейка (jump-cut) видео и аудио без пауз.',
    category: 'structure',
  },
  {
    type: 'reverse',
    label: 'Ревёрс битов',
    englishName: 'Reverse',
    shortDesc: 'Проигрывает каждый N-й бит (или всё видео целиком) задом наперёд.',
    videoBehavior: 'Разворачивает кадры видео (reverse) и аудиодорожку (areverse) синхронно.',
    category: 'time',
  },
  {
    type: 'silence',
    label: 'Тишина (Чёрный экран)',
    englishName: 'Silence',
    shortDesc: 'Заменяет выбранные биты полной тишиной, сохраняя длину и ритм.',
    videoBehavior: 'Вставляет чёрный экран (или стоп-кадр / белый экран) точно туда, где нет звука.',
    category: 'audio-visual',
  },
  {
    type: 'repeat',
    label: 'Повтор битов',
    englishName: 'Repeat',
    shortDesc: 'Повторяет каждый N-й бит заданное число раз подряд.',
    videoBehavior: 'Зацикливает видеоклип и звук выбранного бита с вставкой или перезаписью.',
    category: 'structure',
  },
  {
    type: 'cut',
    label: 'Нарезка долей',
    englishName: 'Cut',
    shortDesc: 'Укорачивает каждый N-й бит до дроби (например, оставляет 1/2 длительности).',
    videoBehavior: 'Усекает кадры видео и звук до заданной доли от начала, центра или конца бита.',
    category: 'time',
  },
  {
    type: 'remap',
    label: 'Ремаппинг паттерна',
    englishName: 'Remap',
    shortDesc: 'Перестраивает такт по формуле (например, [1, 2, -2, 0]).',
    videoBehavior: 'Положительные числа — номер бита, 0 — чёрный экран и тишина, минус — ревёрс.',
    category: 'structure',
  },
  {
    type: 'shuffle',
    label: 'Перемешивание',
    englishName: 'Shuffle / Randomize',
    shortDesc: 'Случайно перемешивает биты внутри блоков по 4/8 или по всему видео.',
    videoBehavior: 'Детерминированно тасует видеофрагменты и аудио по заданному Seed.',
    category: 'structure',
  },
  {
    type: 'replace',
    label: 'Замена бита',
    englishName: 'Replace',
    shortDesc: 'Подменяет один бит в такте копией другого бита из того же такта.',
    videoBehavior: 'Копирует видео и звук бита-источника поверх целевого бита.',
    category: 'structure',
  },
  {
    type: 'speed',
    label: 'Скорость бита',
    englishName: 'Speed',
    shortDesc: 'Ускоряет или замедляет каждый N-й бит от 0.5× до 2.0×.',
    videoBehavior: 'Синхронно изменяет темп видео (setpts) и аудио (atempo).',
    category: 'time',
  },
  {
    type: 'stutter',
    label: 'Заикание (Stutter)',
    englishName: 'Stutter',
    shortDesc: 'Делит бит на доли и быстро повторяет первый микро-фрагмент.',
    videoBehavior: 'Создаёт ритмичный видео- и аудио-глитч в пределах длины бита.',
    category: 'audio-visual',
  },
];

export function getEffectMeta(type: EffectType): EffectMeta {
  return EFFECT_CATALOG.find((m) => m.type === type) ?? EFFECT_CATALOG[0];
}

export interface PresetItem {
  id: string;
  name: string;
  subtitle: string;
  patternPreview: string[];
  effects: Omit<BeatEffect, 'id'>[];
}

export const PRESETS: PresetItem[] = [
  {
    id: 'swap-2-4',
    name: 'Обмен 2 и 4 бита',
    subtitle: 'Классика beat-machine: меняет местами 2-й и 4-й бит в каждом 4-дольном такте.',
    patternPreview: ['1', '4 ⇄', '3', '2 ⇄'],
    effects: [
      { type: 'swap', enabled: true, barLength: 4, xBeat: 2, yBeat: 4, offset: 0 } as Omit<BeatEffect, 'id'>,
    ],
  },
  {
    id: 'missing-every-other',
    name: 'Без каждого второго бита',
    subtitle: 'Знаменитый мем «every other beat is missing» — жёсткий jump-cut монтаж.',
    patternPreview: ['1', '×', '3', '×', '5', '×'],
    effects: [
      { type: 'remove', enabled: true, period: 2, offset: 1, count: 1 } as Omit<BeatEffect, 'id'>,
    ],
  },
  {
    id: 'blackout-every-2nd',
    name: 'Чёрный экран на каждый 2-й бит',
    subtitle: 'Ставит тишину и полностью чёрный экран на каждый второй бит с сохранением ритма.',
    patternPreview: ['1', '■ 0', '3', '■ 0'],
    effects: [
      { type: 'silence', enabled: true, period: 2, offset: 1, visualMode: 'black' } as Omit<BeatEffect, 'id'>,
    ],
  },
  {
    id: 'reverse-every-2nd',
    name: 'Ревёрс каждого 2-го бита',
    subtitle: 'Каждый второй бит проигрывает видео и звук задом наперёд — эффект «качелей».',
    patternPreview: ['1', '2 ◀', '3', '4 ◀'],
    effects: [
      { type: 'reverse', enabled: true, period: 2, offset: 1, reverseOrder: false } as Omit<BeatEffect, 'id'>,
    ],
  },
  {
    id: 'full-reverse',
    name: 'Полный ревёрс клипа',
    subtitle: 'Разворачивает порядок всех битов и каждый фрагмент видео/звука задом наперёд.',
    patternPreview: ['4 ◀', '3 ◀', '2 ◀', '1 ◀'],
    effects: [
      { type: 'reverse', enabled: true, period: 1, offset: 0, reverseOrder: true } as Omit<BeatEffect, 'id'>,
    ],
  },
  {
    id: 'remap-1214',
    name: 'Паттерн [1, 2, -2, 0]',
    subtitle: 'Такт из 1-го бита, 2-го бита, ревёрса 2-го бита и чёрного экрана на 4-м бите.',
    patternPreview: ['1', '2', '2 ◀', '■ 0'],
    effects: [
      { type: 'remap', enabled: true, barLength: 4, pattern: [1, 2, -2, 0] } as Omit<BeatEffect, 'id'>,
    ],
  },
  {
    id: 'shuffle-4',
    name: 'Случайный такт (Shuffle 4)',
    subtitle: 'Перемешивает видеофрагменты внутри каждых 4 битов, сохраняя общий темп.',
    patternPreview: ['3 ?', '1 ?', '4 ?', '2 ?'],
    effects: [
      { type: 'shuffle', enabled: true, chunkSize: 4, seed: 42 } as Omit<BeatEffect, 'id'>,
    ],
  },
  {
    id: 'stutter-4th',
    name: 'DJ-заикание на 4-й бит',
    subtitle: 'Рубит каждый 4-й бит на 4 быстрых повтора видео и звука.',
    patternPreview: ['1', '2', '3', '4 ×4'],
    effects: [
      { type: 'stutter', enabled: true, period: 4, offset: 3, divisions: 4 } as Omit<BeatEffect, 'id'>,
    ],
  },
  {
    id: 'half-cut',
    name: 'Нарезка 50% (Cut)',
    subtitle: 'Оставляет только первую половину каждого 2-го бита, ускоряя монтаж.',
    patternPreview: ['1', '2 ½', '3', '4 ½'],
    effects: [
      {
        type: 'cut',
        enabled: true,
        period: 2,
        offset: 1,
        numerator: 1,
        denominator: 2,
        anchor: 'start',
      } as Omit<BeatEffect, 'id'>,
    ],
  },
  {
    id: 'chaos-combo',
    name: 'Комбо: Обмен + Ревёрс + Блэкаут',
    subtitle: 'Цепочка из 3 эффектов: меняет 2↔4, ревёрсит каждый 3-й и гасит каждый 4-й бит.',
    patternPreview: ['1', '4 ⇄', '3 ◀', '■ 0'],
    effects: [
      { type: 'swap', enabled: true, barLength: 4, xBeat: 2, yBeat: 4, offset: 0 } as Omit<BeatEffect, 'id'>,
      { type: 'reverse', enabled: true, period: 3, offset: 2, reverseOrder: false } as Omit<BeatEffect, 'id'>,
      { type: 'silence', enabled: true, period: 4, offset: 3, visualMode: 'black' } as Omit<BeatEffect, 'id'>,
    ],
  },
];

export function instantiatePreset(preset: PresetItem): BeatEffect[] {
  return preset.effects.map((fx) => ({
    ...fx,
    id: createEffectId(),
  })) as BeatEffect[];
}
