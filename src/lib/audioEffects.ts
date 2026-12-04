import {
  nativeAudioGetAudioEffects,
  nativeAudioSetAudioEffects,
  type NativeAudioEffectsConfig,
} from "./nativeAudioBridge";

export const EQ_FREQUENCIES = [60, 230, 910, 3600, 12000] as const;

export const EQ_LABELS = [
  { hz: 60, short: "60Hz", labelFa: "باس عمیق", labelEn: "Sub Bass" },
  { hz: 230, short: "230Hz", labelFa: "باس و گرما", labelEn: "Bass" },
  { hz: 910, short: "910Hz", labelFa: "وکال میانی", labelEn: "Mids" },
  { hz: 3600, short: "3.6kHz", labelFa: "وضوح صدا", labelEn: "Presence" },
  { hz: 12000, short: "12kHz", labelFa: "شفافیت بالا", labelEn: "Air" },
] as const;

export type EqPresetId =
  | "flat"
  | "bass"
  | "rap"
  | "pop"
  | "rock"
  | "vocal"
  | "night"
  | "custom";

export interface EqPresetDefinition {
  id: Exclude<EqPresetId, "custom">;
  labelFa: string;
  labelEn: string;
  bandsDb: [number, number, number, number, number];
}

export const EQ_PRESETS: EqPresetDefinition[] = [
  { id: "flat", labelFa: "استاندارد", labelEn: "Flat", bandsDb: [0, 0, 0, 0, 0] },
  { id: "bass", labelFa: "تقویت بیس", labelEn: "Bass Boost", bandsDb: [6, 4.5, -0.5, 0.5, 1.5] },
  { id: "rap", labelFa: "رپ و هیپ‌هاپ", labelEn: "Hip-Hop", bandsDb: [5.5, 3.5, -1, 2.5, 3] },
  { id: "pop", labelFa: "پاپ", labelEn: "Pop", bandsDb: [-1, 2.5, 4, 2.5, -0.5] },
  { id: "rock", labelFa: "راک", labelEn: "Rock", bandsDb: [4.5, 2, -1.5, 3.5, 4.5] },
  { id: "vocal", labelFa: "وکال شفاف", labelEn: "Vocal", bandsDb: [-2.5, -0.5, 4.5, 4, 1.5] },
  { id: "night", labelFa: "گوش‌دهی شبانه", labelEn: "Late Night", bandsDb: [-1.5, 1.5, 2, 1, -2.5] },
];

export interface AudioEffectsSettings {
  eqEnabled: boolean;
  presetId: EqPresetId;
  bandsDb: [number, number, number, number, number];
  loudnessNormEnabled: boolean;
}

const STORAGE_KEY = "soundify_audio_effects_v1";
export const AUDIO_EFFECTS_EVENT = "soundify-audio-effects-changed";
export const AUDIO_EFFECTS_OPEN_EVENT = "soundify-open-audio-effects";

export const DEFAULT_AUDIO_EFFECTS: AudioEffectsSettings = {
  eqEnabled: false,
  presetId: "flat",
  bandsDb: [0, 0, 0, 0, 0],
  loudnessNormEnabled: false,
};

function clampDb(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-12, Math.min(12, Math.round(n * 2) / 2));
}

export function normalizeBandsDb(bands: unknown): [number, number, number, number, number] {
  const arr = Array.isArray(bands) ? bands : [];
  return [
    clampDb(arr[0] ?? 0),
    clampDb(arr[1] ?? 0),
    clampDb(arr[2] ?? 0),
    clampDb(arr[3] ?? 0),
    clampDb(arr[4] ?? 0),
  ];
}

export function matchPresetId(bands: [number, number, number, number, number]): EqPresetId {
  for (const preset of EQ_PRESETS) {
    const match = preset.bandsDb.every((val, i) => Math.abs(val - bands[i]) < 0.05);
    if (match) return preset.id;
  }
  return "custom";
}

export function getSavedAudioEffectsSettings(): AudioEffectsSettings {
  if (typeof window === "undefined") return { ...DEFAULT_AUDIO_EFFECTS, bandsDb: [...DEFAULT_AUDIO_EFFECTS.bandsDb] };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_EFFECTS, bandsDb: [...DEFAULT_AUDIO_EFFECTS.bandsDb] };
    const parsed = JSON.parse(raw) as Partial<AudioEffectsSettings>;
    const bandsDb = normalizeBandsDb(parsed.bandsDb);
    return {
      eqEnabled: Boolean(parsed.eqEnabled),
      presetId: matchPresetId(bandsDb),
      bandsDb,
      loudnessNormEnabled: Boolean(parsed.loudnessNormEnabled),
    };
  } catch {
    return { ...DEFAULT_AUDIO_EFFECTS, bandsDb: [...DEFAULT_AUDIO_EFFECTS.bandsDb] };
  }
}

export async function saveAndApplyAudioEffectsSettings(
  next: AudioEffectsSettings,
): Promise<AudioEffectsSettings> {
  const bandsDb = normalizeBandsDb(next.bandsDb);
  const normalized: AudioEffectsSettings = {
    eqEnabled: Boolean(next.eqEnabled),
    presetId: next.presetId === "custom" ? matchPresetId(bandsDb) : next.presetId,
    bandsDb,
    loudnessNormEnabled: Boolean(next.loudnessNormEnabled),
  };

  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
      window.dispatchEvent(new CustomEvent(AUDIO_EFFECTS_EVENT, { detail: normalized }));
    } catch {}
  }

  const nativeConfig: NativeAudioEffectsConfig = {
    eqEnabled: normalized.eqEnabled,
    bandsDb: normalized.bandsDb,
    loudnessNormEnabled: normalized.loudnessNormEnabled,
  };
  await nativeAudioSetAudioEffects(nativeConfig);
  return normalized;
}

export async function syncSavedAudioEffectsToNative(): Promise<AudioEffectsSettings> {
  const saved = getSavedAudioEffectsSettings();
  const res = await nativeAudioSetAudioEffects({
    eqEnabled: saved.eqEnabled,
    bandsDb: saved.bandsDb,
    loudnessNormEnabled: saved.loudnessNormEnabled,
  });
  if (res) return saved;
  const fromNative = await nativeAudioGetAudioEffects();
  if (!fromNative) return saved;
  const bandsDb = normalizeBandsDb(fromNative.bandsDb);
  return {
    eqEnabled: Boolean(fromNative.eqEnabled),
    presetId: matchPresetId(bandsDb),
    bandsDb,
    loudnessNormEnabled: Boolean(fromNative.loudnessNormEnabled),
  };
}

export function openAudioEffectsSheet(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(AUDIO_EFFECTS_OPEN_EVENT));
}

export function subscribeAudioEffects(
  listener: (settings: AudioEffectsSettings) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<AudioEffectsSettings>).detail;
    listener(detail ?? getSavedAudioEffectsSettings());
  };
  window.addEventListener(AUDIO_EFFECTS_EVENT, handler);
  return () => window.removeEventListener(AUDIO_EFFECTS_EVENT, handler);
}
