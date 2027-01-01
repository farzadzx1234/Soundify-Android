"use client";

import { useSyncExternalStore } from "react";
import { analyzeTrackSegment, camelotDistance, clamp, type CamelotKey } from "./autoMixEngine";
import { isNativeAudioAvailable, nativeAudioAnalyzeTrackMixProfile } from "./nativeAudioBridge";
import { getDownloadedTrack } from "./offlineAudioStorage";
import { resolveMediaUrl } from "./api";
import { getVerifiedPlayableStream } from "./verifiedStreamCache";
import { generateFallbackWave } from "./waveform";
import type { Track } from "./types";

export const PLAYLIST_MIX_STORAGE_KEY = "soundify_playlist_mix_v1";
export const TRACK_MIX_PROFILES_STORAGE_KEY = "soundify_track_mix_profiles_v1";
const PLAYLIST_MIX_EVENT = "soundify-playlist-mix-changed";
const TRACK_MIX_PROFILES_EVENT = "soundify-track-mix-profiles-changed";
const MAX_CACHED_PROFILES = 160;
const WAVEFORM_BAR_COUNT = 64;

export type MixTransitionPreset =
  | "auto"
  | "fade"
  | "rise"
  | "blend"
  | "bass-swap"
  | "filter-sweep"
  | "drop-cut";

export type MixVolumeCurve = "equal-power" | "linear" | "smooth-s" | "cut";

export type MixEffectType =
  | "none"
  | "lowpass-out"
  | "highpass-in"
  | "filter-sweep"
  | "echo-tail";

export interface TrackMixProfile {
  trackId: string;
  bpm: number;
  camelotCode: string;
  camelotNum: number;
  camelotLetter: "A" | "B";
  musicalKey: string;
  lufs: number;
  durationSec: number;
  outroStartSec: number;
  outroBars: number[];
  introBars: number[];
  outroBeatsSec: number[];
  introBeatsSec: number[];
  analyzedAt: number;
  isRealPcm: boolean;
}

export interface PlaylistTransitionEq {
  lowSwap: number;       // 0..1 intensity of low-end bass swap
  bassSwapPoint: number; // 0.2..0.8 normalized crossover point
  midDip: number;        // 0..1 vocal mid pocket carve on outgoing track
  highBlend: number;     // -0.5..1 treble sheen adjustment during blend
}

export interface PlaylistTransitionConfig {
  fromTrackId: string;
  toTrackId: string;
  preset: MixTransitionPreset;
  overlapSec: number;       // 1.5..16.0
  outPointSec: number;      // -1 means auto (effectiveDur - overlapSec)
  inPointSec: number;       // 0..30
  beatSnap: boolean;
  tempoSync: boolean;
  volumeCurve: MixVolumeCurve;
  outCurveBalance: number;  // 0.2..1.0
  inCurveBalance: number;   // 0.2..1.0
  eq: PlaylistTransitionEq;
  effect: MixEffectType;
  effectIntensity: number;  // 0..1
  updatedAt: number;
}

export interface PlaylistMixState {
  enabled: boolean;
  transitions: Record<string, PlaylistTransitionConfig>;
}

export interface MixPresetDefinition {
  id: MixTransitionPreset;
  labelFa: string;
  labelEn: string;
  descFa: string;
  descEn: string;
  defaults: Omit<PlaylistTransitionConfig, "fromTrackId" | "toTrackId" | "updatedAt">;
}

export interface HarmonicCompatibility {
  score: number;
  tier: "perfect" | "good" | "fair" | "clash";
  labelFa: string;
  labelEn: string;
  bpmDelta: number;
  camelotDist: number;
}

export interface TransitionCurveSample {
  outGain: number;
  inGain: number;
  outLowDb: number;
  inLowDb: number;
  outMidDb: number;
  outHighDb: number;
  inHighDb: number;
  outLowPassHz: number;
  inHighPassHz: number;
}

const CAMELOT_TO_MUSICAL_KEY: Record<string, string> = {
  "1A": "Abm",
  "2A": "Ebm",
  "3A": "Bbm",
  "4A": "Fm",
  "5A": "Cm",
  "6A": "Gm",
  "7A": "Dm",
  "8A": "Am",
  "9A": "Em",
  "10A": "Bm",
  "11A": "F#m",
  "12A": "C#m",
  "1B": "B",
  "2B": "F#",
  "3B": "Db",
  "4B": "Ab",
  "5B": "Eb",
  "6B": "Bb",
  "7B": "F",
  "8B": "C",
  "9B": "G",
  "10B": "D",
  "11B": "A",
  "12B": "E",
};

export function camelotToMusicalKey(code: string): string {
  const norm = (code || "").trim().toUpperCase();
  return CAMELOT_TO_MUSICAL_KEY[norm] || norm || "Am";
}

export const MIX_TRANSITION_PRESETS: MixPresetDefinition[] = [
  {
    id: "auto",
    labelFa: "خودکار",
    labelEn: "Auto",
    descFa: "تعادل استاندارد و نرم",
    descEn: "Balanced smooth blend",
    defaults: {
      preset: "auto",
      overlapSec: 6.0,
      outPointSec: -1,
      inPointSec: 0,
      beatSnap: true,
      tempoSync: true,
      volumeCurve: "equal-power",
      outCurveBalance: 0.55,
      inCurveBalance: 0.55,
      eq: { lowSwap: 0.55, bassSwapPoint: 0.5, midDip: 0.35, highBlend: 0.15 },
      effect: "none",
      effectIntensity: 0,
    },
  },
  {
    id: "fade",
    labelFa: "فید نرم",
    labelEn: "Fade",
    descFa: "محو آرام و پیوسته",
    descEn: "Gentle constant-power fade",
    defaults: {
      preset: "fade",
      overlapSec: 6.0,
      outPointSec: -1,
      inPointSec: 0,
      beatSnap: true,
      tempoSync: false,
      volumeCurve: "equal-power",
      outCurveBalance: 0.6,
      inCurveBalance: 0.6,
      eq: { lowSwap: 0.2, bassSwapPoint: 0.5, midDip: 0.2, highBlend: 0 },
      effect: "none",
      effectIntensity: 0,
    },
  },
  {
    id: "rise",
    labelFa: "رایز",
    labelEn: "Rise",
    descFa: "ورود تدریجی با فیلتر بالاگذر",
    descEn: "Rising high-pass build",
    defaults: {
      preset: "rise",
      overlapSec: 8.0,
      outPointSec: -1,
      inPointSec: 0,
      beatSnap: true,
      tempoSync: true,
      volumeCurve: "smooth-s",
      outCurveBalance: 0.6,
      inCurveBalance: 0.5,
      eq: { lowSwap: 0.7, bassSwapPoint: 0.55, midDip: 0.3, highBlend: 0.25 },
      effect: "highpass-in",
      effectIntensity: 0.65,
    },
  },
  {
    id: "blend",
    labelFa: "بلند",
    labelEn: "Blend",
    descFa: "همپوشانی طولانی دی‌جی‌طور",
    descEn: "Extended layered DJ blend",
    defaults: {
      preset: "blend",
      overlapSec: 10.0,
      outPointSec: -1,
      inPointSec: 0,
      beatSnap: true,
      tempoSync: true,
      volumeCurve: "equal-power",
      outCurveBalance: 0.55,
      inCurveBalance: 0.55,
      eq: { lowSwap: 0.65, bassSwapPoint: 0.5, midDip: 0.45, highBlend: 0.2 },
      effect: "none",
      effectIntensity: 0,
    },
  },
  {
    id: "bass-swap",
    labelFa: "جابه‌جایی بیس",
    labelEn: "Bass Swap",
    descFa: "سوییچ دقیق بیس روی ضرب",
    descEn: "Clean low-end beat swap",
    defaults: {
      preset: "bass-swap",
      overlapSec: 8.0,
      outPointSec: -1,
      inPointSec: 0,
      beatSnap: true,
      tempoSync: true,
      volumeCurve: "equal-power",
      outCurveBalance: 0.55,
      inCurveBalance: 0.55,
      eq: { lowSwap: 1.0, bassSwapPoint: 0.5, midDip: 0.4, highBlend: 0.1 },
      effect: "none",
      effectIntensity: 0,
    },
  },
  {
    id: "filter-sweep",
    labelFa: "فیلتر سوییپ",
    labelEn: "Filter Sweep",
    descFa: "عبور سینمایی با فیلتر فرکانس",
    descEn: "Sweeping LP/HP filter wash",
    defaults: {
      preset: "filter-sweep",
      overlapSec: 7.0,
      outPointSec: -1,
      inPointSec: 0,
      beatSnap: true,
      tempoSync: true,
      volumeCurve: "smooth-s",
      outCurveBalance: 0.55,
      inCurveBalance: 0.55,
      eq: { lowSwap: 0.6, bassSwapPoint: 0.5, midDip: 0.3, highBlend: 0.2 },
      effect: "filter-sweep",
      effectIntensity: 0.78,
    },
  },
  {
    id: "drop-cut",
    labelFa: "کات روی ضرب",
    labelEn: "Drop Cut",
    descFa: "پرش سریع روی ضرب بعدی",
    descEn: "Punchy cut right on the drop",
    defaults: {
      preset: "drop-cut",
      overlapSec: 2.5,
      outPointSec: -1,
      inPointSec: 0,
      beatSnap: true,
      tempoSync: false,
      volumeCurve: "cut",
      outCurveBalance: 0.5,
      inCurveBalance: 0.5,
      eq: { lowSwap: 0.9, bassSwapPoint: 0.5, midDip: 0.15, highBlend: 0 },
      effect: "none",
      effectIntensity: 0,
    },
  },
];

export function getMixPresetDefinition(preset: MixTransitionPreset): MixPresetDefinition {
  return MIX_TRANSITION_PRESETS.find((p) => p.id === preset) ?? MIX_TRANSITION_PRESETS[0];
}

export function transitionPairKey(fromTrackId: string, toTrackId: string): string {
  return `${fromTrackId}::${toTrackId}`;
}

export function createDefaultTransitionConfig(
  fromTrackId: string,
  toTrackId: string,
  preset: MixTransitionPreset = "auto",
): PlaylistTransitionConfig {
  const def = getMixPresetDefinition(preset).defaults;
  return {
    fromTrackId,
    toTrackId,
    ...def,
    eq: { ...def.eq },
    updatedAt: 0,
  };
}

export function applyPresetToTransition(
  current: PlaylistTransitionConfig,
  preset: MixTransitionPreset,
  preservePositions = true,
): PlaylistTransitionConfig {
  const def = getMixPresetDefinition(preset).defaults;
  return {
    ...current,
    preset,
    overlapSec: clamp(def.overlapSec, 1.5, 16.0),
    outPointSec: preservePositions && current.outPointSec >= 0 ? current.outPointSec : -1,
    inPointSec: preservePositions ? current.inPointSec : def.inPointSec,
    beatSnap: def.beatSnap,
    tempoSync: def.tempoSync,
    volumeCurve: def.volumeCurve,
    outCurveBalance: def.outCurveBalance,
    inCurveBalance: def.inCurveBalance,
    eq: { ...def.eq },
    effect: def.effect,
    effectIntensity: def.effectIntensity,
    updatedAt: Date.now(),
  };
}

function sanitizeTransitionConfig(
  raw: Partial<PlaylistTransitionConfig>,
  fromTrackId: string,
  toTrackId: string,
): PlaylistTransitionConfig {
  const base = createDefaultTransitionConfig(fromTrackId, toTrackId, "auto");
  const preset = MIX_TRANSITION_PRESETS.some((p) => p.id === raw.preset)
    ? (raw.preset as MixTransitionPreset)
    : base.preset;
  const volumeCurve: MixVolumeCurve =
    raw.volumeCurve === "equal-power" ||
    raw.volumeCurve === "linear" ||
    raw.volumeCurve === "smooth-s" ||
    raw.volumeCurve === "cut"
      ? raw.volumeCurve
      : base.volumeCurve;
  const effect: MixEffectType =
    raw.effect === "none" ||
    raw.effect === "lowpass-out" ||
    raw.effect === "highpass-in" ||
    raw.effect === "filter-sweep" ||
    raw.effect === "echo-tail"
      ? raw.effect
      : base.effect;
  return {
    fromTrackId,
    toTrackId,
    preset,
    overlapSec: clamp(Number(raw.overlapSec ?? base.overlapSec), 1.5, 16.0),
    outPointSec:
      typeof raw.outPointSec === "number" && Number.isFinite(raw.outPointSec) && raw.outPointSec >= 0
        ? clamp(raw.outPointSec, 0, 36000)
        : -1,
    inPointSec: clamp(Number(raw.inPointSec ?? 0), 0, 30),
    beatSnap: raw.beatSnap !== undefined ? Boolean(raw.beatSnap) : base.beatSnap,
    tempoSync: raw.tempoSync !== undefined ? Boolean(raw.tempoSync) : base.tempoSync,
    volumeCurve,
    outCurveBalance: clamp(Number(raw.outCurveBalance ?? base.outCurveBalance), 0.2, 1.0),
    inCurveBalance: clamp(Number(raw.inCurveBalance ?? base.inCurveBalance), 0.2, 1.0),
    eq: {
      lowSwap: clamp(Number(raw.eq?.lowSwap ?? base.eq.lowSwap), 0, 1),
      bassSwapPoint: clamp(Number(raw.eq?.bassSwapPoint ?? base.eq.bassSwapPoint), 0.2, 0.8),
      midDip: clamp(Number(raw.eq?.midDip ?? base.eq.midDip), 0, 1),
      highBlend: clamp(Number(raw.eq?.highBlend ?? base.eq.highBlend), -0.5, 1),
    },
    effect,
    effectIntensity: clamp(Number(raw.effectIntensity ?? base.effectIntensity), 0, 1),
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now(),
  };
}

// ---------- Playlist Mix State Store ----------

const EMPTY_MIX_STATE: PlaylistMixState = { enabled: false, transitions: {} };
let cachedMixRaw: string | null = null;
let cachedMixMap: Record<string, PlaylistMixState> = {};

function readAllMixStates(): Record<string, PlaylistMixState> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(PLAYLIST_MIX_STORAGE_KEY) || "";
    if (raw === cachedMixRaw && cachedMixRaw !== null) return cachedMixMap;
    if (!raw) {
      cachedMixRaw = "";
      cachedMixMap = {};
      return cachedMixMap;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      cachedMixRaw = raw;
      cachedMixMap = {};
      return cachedMixMap;
    }
    cachedMixRaw = raw;
    cachedMixMap = parsed as Record<string, PlaylistMixState>;
    return cachedMixMap;
  } catch {
    return {};
  }
}

function writeAllMixStates(map: Record<string, PlaylistMixState>): void {
  if (typeof window === "undefined") return;
  try {
    const serialized = JSON.stringify(map);
    window.localStorage.setItem(PLAYLIST_MIX_STORAGE_KEY, serialized);
    cachedMixRaw = serialized;
    cachedMixMap = map;
    window.dispatchEvent(new CustomEvent(PLAYLIST_MIX_EVENT));
  } catch {
    // Ignore storage quota errors
  }
}

function subscribePlaylistMix(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onLocal = () => onStoreChange();
  const onStorage = (e: StorageEvent) => {
    if (e.key === PLAYLIST_MIX_STORAGE_KEY) {
      cachedMixRaw = null;
      onStoreChange();
    }
  };
  window.addEventListener(PLAYLIST_MIX_EVENT, onLocal);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(PLAYLIST_MIX_EVENT, onLocal);
    window.removeEventListener("storage", onStorage);
  };
}

export function getPlaylistMixState(playlistId: string): PlaylistMixState {
  if (!playlistId) return EMPTY_MIX_STATE;
  return readAllMixStates()[playlistId] ?? EMPTY_MIX_STATE;
}

export function usePlaylistMixState(playlistId: string): PlaylistMixState {
  return useSyncExternalStore(
    subscribePlaylistMix,
    () => getPlaylistMixState(playlistId),
    () => EMPTY_MIX_STATE,
  );
}

export function isPlaylistMixEnabled(playlistId: string): boolean {
  return Boolean(getPlaylistMixState(playlistId).enabled);
}

export function setPlaylistMixEnabled(playlistId: string, enabled: boolean): void {
  if (!playlistId) return;
  const all = { ...readAllMixStates() };
  const prev = all[playlistId] ?? EMPTY_MIX_STATE;
  all[playlistId] = { ...prev, enabled: Boolean(enabled), transitions: { ...prev.transitions } };
  writeAllMixStates(all);
}

export function getPlaylistTransition(
  playlistId: string,
  fromTrackId: string,
  toTrackId: string,
): PlaylistTransitionConfig {
  const key = transitionPairKey(fromTrackId, toTrackId);
  const existing = getPlaylistMixState(playlistId).transitions[key];
  if (existing) {
    return sanitizeTransitionConfig(existing, fromTrackId, toTrackId);
  }
  return createDefaultTransitionConfig(fromTrackId, toTrackId, "auto");
}

export function hasCustomPlaylistTransition(
  playlistId: string,
  fromTrackId: string,
  toTrackId: string,
): boolean {
  const key = transitionPairKey(fromTrackId, toTrackId);
  return Boolean(getPlaylistMixState(playlistId).transitions[key]);
}

export function savePlaylistTransition(
  playlistId: string,
  config: PlaylistTransitionConfig,
): void {
  if (!playlistId || !config.fromTrackId || !config.toTrackId) return;
  const all = { ...readAllMixStates() };
  const prev = all[playlistId] ?? EMPTY_MIX_STATE;
  const key = transitionPairKey(config.fromTrackId, config.toTrackId);
  const sanitized = sanitizeTransitionConfig(
    { ...config, updatedAt: Date.now() },
    config.fromTrackId,
    config.toTrackId,
  );
  all[playlistId] = {
    enabled: prev.enabled,
    transitions: {
      ...prev.transitions,
      [key]: sanitized,
    },
  };
  writeAllMixStates(all);
}

export function resetPlaylistTransition(
  playlistId: string,
  fromTrackId: string,
  toTrackId: string,
): void {
  if (!playlistId) return;
  const all = { ...readAllMixStates() };
  const prev = all[playlistId];
  if (!prev) return;
  const key = transitionPairKey(fromTrackId, toTrackId);
  if (!(key in prev.transitions)) return;
  const nextTransitions = { ...prev.transitions };
  delete nextTransitions[key];
  all[playlistId] = { ...prev, transitions: nextTransitions };
  writeAllMixStates(all);
}

export function parsePlaylistIdFromContext(playbackContextId: string | null | undefined): string | null {
  if (!playbackContextId || !playbackContextId.startsWith("playlist:")) return null;
  const id = playbackContextId.slice("playlist:".length).trim();
  return id || null;
}

export function getActivePlaylistMixTransition(
  playbackContextId: string | null | undefined,
  fromTrackId: string,
  toTrackId: string,
): PlaylistTransitionConfig | null {
  const playlistId = parsePlaylistIdFromContext(playbackContextId);
  if (!playlistId || !fromTrackId || !toTrackId) return null;
  const state = getPlaylistMixState(playlistId);
  if (!state.enabled) return null;
  const key = transitionPairKey(fromTrackId, toTrackId);
  const saved = state.transitions[key];
  if (saved) {
    return sanitizeTransitionConfig(saved, fromTrackId, toTrackId);
  }
  return createDefaultTransitionConfig(fromTrackId, toTrackId, "auto");
}

// ---------- DSP Curve Evaluation (Canvas Preview + Web Audio Engine) ----------

function smoothstep(x: number): number {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

export function evaluateTransitionCurveGains(
  config: Pick<PlaylistTransitionConfig, "volumeCurve" | "outCurveBalance" | "inCurveBalance" | "eq" | "effect" | "effectIntensity">,
  progress: number,
): TransitionCurveSample {
  const p = clamp(progress, 0, 1);
  const outBal = clamp(config.outCurveBalance ?? 0.55, 0.2, 1.0);
  const inBal = clamp(config.inCurveBalance ?? 0.55, 0.2, 1.0);

  // Power shape: higher balance keeps the track louder further into the crossfade
  const pOut = Math.pow(p, 0.65 + outBal * 0.9);
  const pIn = Math.pow(p, Math.max(0.45, 1.45 - inBal * 0.9));

  let outGain = 1;
  let inGain = 0;

  if (config.volumeCurve === "linear") {
    outGain = 1 - pOut;
    inGain = pIn;
  } else if (config.volumeCurve === "smooth-s") {
    const sOut = smoothstep(pOut);
    const sIn = smoothstep(pIn);
    outGain = Math.cos(sOut * Math.PI * 0.5);
    inGain = Math.sin(sIn * Math.PI * 0.5);
  } else if (config.volumeCurve === "cut") {
    const sCut = smoothstep((p - 0.42) / 0.16);
    outGain = 1 - sCut;
    inGain = sCut;
  } else {
    // equal-power default
    outGain = Math.cos(pOut * Math.PI * 0.5);
    inGain = Math.sin(pIn * Math.PI * 0.5);
  }

  const swapPt = clamp(config.eq?.bassSwapPoint ?? 0.5, 0.2, 0.8);
  const swapHalf = 0.06;
  const swapT = smoothstep((p - (swapPt - swapHalf)) / (swapHalf * 2));
  const lowSwap = clamp(config.eq?.lowSwap ?? 0, 0, 1);
  const maxLowCutDb = -24 * lowSwap;

  const outLowDb = maxLowCutDb * swapT;
  const inLowDb = maxLowCutDb * (1 - swapT);

  const midDip = clamp(config.eq?.midDip ?? 0, 0, 1);
  const midDipT = smoothstep((p - 0.35) / 0.55);
  const outMidDb = -9 * midDip * midDipT;

  const highBlend = clamp(config.eq?.highBlend ?? 0, -0.5, 1);
  const outHighDb = highBlend * 4 * (1 - p) - Math.max(0, highBlend) * 6 * p;
  const inHighDb = highBlend * 4 * p;

  const intensity = clamp(config.effectIntensity ?? 0, 0, 1);
  let outLowPassHz = 20000;
  let inHighPassHz = 20;

  if (config.effect === "lowpass-out" && intensity > 0.01) {
    const t = smoothstep(p);
    const minHz = 360 + (1 - intensity) * 4200;
    outLowPassHz = 18000 * Math.pow(minHz / 18000, t);
  } else if (config.effect === "highpass-in" && intensity > 0.01) {
    const t = smoothstep(p);
    const maxHz = 180 + intensity * 2400;
    inHighPassHz = maxHz * Math.pow(20 / maxHz, t);
  } else if (config.effect === "filter-sweep" && intensity > 0.01) {
    const t = smoothstep(p);
    const minLp = 420 + (1 - intensity) * 3800;
    const maxHp = 220 + intensity * 2200;
    outLowPassHz = 18000 * Math.pow(minLp / 18000, t);
    inHighPassHz = maxHp * Math.pow(20 / maxHp, t);
  } else if (config.effect === "echo-tail" && intensity > 0.01) {
    const t = smoothstep(p);
    const minHz = 900 + (1 - intensity) * 4500;
    outLowPassHz = 16000 * Math.pow(minHz / 16000, t);
    // Keep a warm tail slightly longer for echo-wash feel
    outGain = Math.min(1, outGain + intensity * 0.18 * (1 - p) * Math.sin(p * Math.PI));
  }

  return {
    outGain: clamp(outGain, 0, 1),
    inGain: clamp(inGain, 0, 1),
    outLowDb,
    inLowDb,
    outMidDb,
    outHighDb,
    inHighDb,
    outLowPassHz,
    inHighPassHz,
  };
}

// ---------- Harmonic Compatibility, Beat Snap & Smart Sort ----------

export function evaluateHarmonicCompatibility(
  profileA: Pick<TrackMixProfile, "bpm" | "camelotNum" | "camelotLetter" | "camelotCode">,
  profileB: Pick<TrackMixProfile, "bpm" | "camelotNum" | "camelotLetter" | "camelotCode">,
): HarmonicCompatibility {
  const keyA: CamelotKey = {
    code: profileA.camelotCode,
    number: profileA.camelotNum,
    letter: profileA.camelotLetter,
    tonicPc: 0,
    mode: profileA.camelotLetter === "B" ? "major" : "minor",
  };
  const keyB: CamelotKey = {
    code: profileB.camelotCode,
    number: profileB.camelotNum,
    letter: profileB.camelotLetter,
    tonicPc: 0,
    mode: profileB.camelotLetter === "B" ? "major" : "minor",
  };

  const camelotDist = camelotDistance(keyA, keyB);
  const rawDelta = Math.abs(profileA.bpm - profileB.bpm);
  const halfDelta = Math.abs(profileA.bpm - profileB.bpm * 0.5);
  const doubleDelta = Math.abs(profileA.bpm * 0.5 - profileB.bpm);
  const bpmDelta = Number(Math.min(rawDelta, halfDelta, doubleDelta).toFixed(1));
  const bpmPct = bpmDelta / Math.max(60, Math.min(profileA.bpm, profileB.bpm));

  const keyScore = camelotDist === 0 ? 55 : camelotDist === 1 ? 45 : camelotDist === 2 ? 28 : 10;
  const bpmScore = bpmPct <= 0.03 ? 45 : bpmPct <= 0.06 ? 36 : bpmPct <= 0.1 ? 24 : bpmPct <= 0.16 ? 14 : 5;
  const score = Math.min(100, keyScore + bpmScore);

  if (score >= 82) {
    return {
      score,
      tier: "perfect",
      labelFa: "هم‌گام",
      labelEn: "Harmonic Match",
      bpmDelta,
      camelotDist,
    };
  }
  if (score >= 62) {
    return {
      score,
      tier: "good",
      labelFa: "سازگار",
      labelEn: "Compatible",
      bpmDelta,
      camelotDist,
    };
  }
  if (score >= 42) {
    return {
      score,
      tier: "fair",
      labelFa: "متوسط",
      labelEn: "Moderate",
      bpmDelta,
      camelotDist,
    };
  }
  return {
    score,
    tier: "clash",
    labelFa: "تفاوت تمپو",
    labelEn: "Energy Shift",
    bpmDelta,
    camelotDist,
  };
}

export function sortTracksForHarmonicMix(
  tracks: Track[],
  profiles: Record<string, TrackMixProfile>,
): Track[] {
  if (tracks.length <= 2) return [...tracks];
  const remaining = [...tracks];
  const ordered: Track[] = [remaining.shift()!];

  while (remaining.length > 0) {
    const last = ordered[ordered.length - 1];
    const profA = profiles[last.id] ?? getFallbackTrackMixProfile(last);
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < remaining.length; i++) {
      const profB = profiles[remaining[i].id] ?? getFallbackTrackMixProfile(remaining[i]);
      const compat = evaluateHarmonicCompatibility(profA, profB);
      if (compat.score > bestScore) {
        bestScore = compat.score;
        bestIdx = i;
      }
    }
    ordered.push(remaining.splice(bestIdx, 1)[0]);
  }
  return ordered;
}

export function snapTimeToNearestBeat(
  timeSec: number,
  beatsSec: number[],
  beatPeriodSec: number,
  snapThresholdSec = 0.22,
): { timeSec: number; snapped: boolean } {
  if (!Number.isFinite(timeSec)) return { timeSec: 0, snapped: false };
  if (Array.isArray(beatsSec) && beatsSec.length > 0) {
    let bestDist = Infinity;
    let bestBeat = timeSec;
    for (let i = 0; i < beatsSec.length; i++) {
      const d = Math.abs(beatsSec[i] - timeSec);
      if (d < bestDist) {
        bestDist = d;
        bestBeat = beatsSec[i];
      }
    }
    if (bestDist <= snapThresholdSec) {
      return { timeSec: Number(bestBeat.toFixed(3)), snapped: true };
    }
  }
  if (Number.isFinite(beatPeriodSec) && beatPeriodSec > 0.2) {
    const nearest = Math.round(timeSec / beatPeriodSec) * beatPeriodSec;
    if (Math.abs(nearest - timeSec) <= snapThresholdSec) {
      return { timeSec: Number(Math.max(0, nearest).toFixed(3)), snapped: true };
    }
  }
  return { timeSec: Number(Math.max(0, timeSec).toFixed(3)), snapped: false };
}

// ---------- Track Mix Profile Cache & Real PCM Analyzer ----------

const EMPTY_PROFILES: Record<string, TrackMixProfile> = {};
let cachedProfilesRaw: string | null = null;
let cachedProfilesMap: Record<string, TrackMixProfile> = EMPTY_PROFILES;
const inFlightProfileAnalyses = new Map<string, Promise<TrackMixProfile>>();

function readCachedProfiles(): Record<string, TrackMixProfile> {
  if (typeof window === "undefined") return EMPTY_PROFILES;
  try {
    const raw = window.localStorage.getItem(TRACK_MIX_PROFILES_STORAGE_KEY) || "";
    if (raw === cachedProfilesRaw && cachedProfilesRaw !== null) return cachedProfilesMap;
    if (!raw) {
      cachedProfilesRaw = "";
      cachedProfilesMap = EMPTY_PROFILES;
      return cachedProfilesMap;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      cachedProfilesRaw = raw;
      cachedProfilesMap = EMPTY_PROFILES;
      return cachedProfilesMap;
    }
    cachedProfilesRaw = raw;
    cachedProfilesMap = parsed as Record<string, TrackMixProfile>;
    return cachedProfilesMap;
  } catch {
    return EMPTY_PROFILES;
  }
}

function writeCachedProfile(profile: TrackMixProfile): void {
  if (typeof window === "undefined") return;
  try {
    const current = { ...readCachedProfiles() };
    current[profile.trackId] = profile;
    const keys = Object.keys(current);
    if (keys.length > MAX_CACHED_PROFILES) {
      keys.sort((a, b) => (current[a]?.analyzedAt || 0) - (current[b]?.analyzedAt || 0));
      const removeCount = keys.length - MAX_CACHED_PROFILES;
      for (let i = 0; i < removeCount; i++) {
        delete current[keys[i]];
      }
    }
    const serialized = JSON.stringify(current);
    window.localStorage.setItem(TRACK_MIX_PROFILES_STORAGE_KEY, serialized);
    cachedProfilesRaw = serialized;
    cachedProfilesMap = current;
    window.dispatchEvent(new CustomEvent(TRACK_MIX_PROFILES_EVENT, { detail: profile.trackId }));
  } catch {
    // Ignore storage quota errors
  }
}

function subscribeProfiles(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onLocal = () => onStoreChange();
  window.addEventListener(TRACK_MIX_PROFILES_EVENT, onLocal);
  return () => {
    window.removeEventListener(TRACK_MIX_PROFILES_EVENT, onLocal);
  };
}

export function useTrackMixProfiles(): Record<string, TrackMixProfile> {
  return useSyncExternalStore(
    subscribeProfiles,
    readCachedProfiles,
    () => EMPTY_PROFILES,
  );
}

function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

function buildBarsFromRms(pcm: Float32Array, barCount = WAVEFORM_BAR_COUNT): number[] {
  const n = Math.max(1, barCount);
  if (!pcm || pcm.length === 0) return generateFallbackWave(n);
  const blockLen = Math.max(1, Math.floor(pcm.length / n));
  const raw: number[] = new Array(n);
  let maxVal = 0.001;
  for (let b = 0; b < n; b++) {
    const start = b * blockLen;
    const end = b === n - 1 ? pcm.length : Math.min(pcm.length, start + blockLen);
    let sumSq = 0;
    let cnt = 0;
    const stride = Math.max(1, Math.floor((end - start) / 180));
    for (let i = start; i < end; i += stride) {
      const s = pcm[i];
      if (Number.isFinite(s)) {
        sumSq += s * s;
        cnt++;
      }
    }
    const rms = cnt > 0 ? Math.sqrt(sumSq / cnt) : 0;
    raw[b] = rms;
    if (rms > maxVal) maxVal = rms;
  }
  return raw.map((v) => Number(clamp(v / maxVal, 0.08, 1.0).toFixed(3)));
}

function buildFallbackBars(track: Track, role: "outro" | "intro"): number[] {
  if (Array.isArray(track.waveform) && track.waveform.length >= 16) {
    const slice =
      role === "outro"
        ? track.waveform.slice(Math.max(0, track.waveform.length - 36))
        : track.waveform.slice(0, Math.min(track.waveform.length, 36));
    const maxVal = Math.max(...slice.map((v) => Math.abs(v || 0)), 0.01);
    const out: number[] = [];
    for (let i = 0; i < WAVEFORM_BAR_COUNT; i++) {
      const pos = (i / Math.max(1, WAVEFORM_BAR_COUNT - 1)) * (slice.length - 1);
      const lo = Math.floor(pos);
      const hi = Math.min(slice.length - 1, lo + 1);
      const frac = pos - lo;
      const val = Math.abs(slice[lo] || 0) * (1 - frac) + Math.abs(slice[hi] || 0) * frac;
      out.push(Number(clamp(val / maxVal, 0.12, 0.98).toFixed(3)));
    }
    return out;
  }
  const base = generateFallbackWave(WAVEFORM_BAR_COUNT);
  const seed = stableHash(`${track.id}:${role}`);
  return base.map((v, i) => {
    const env = role === "outro" ? (i > 48 ? 1 - ((i - 48) / 16) * 0.65 : 1) : (i < 12 ? 0.35 + (i / 12) * 0.65 : 1);
    const jitter = 0.85 + ((seed + i * 31) % 30) / 100;
    return Number(clamp(v * env * jitter, 0.1, 0.96).toFixed(3));
  });
}

function buildSynthBeats(startSec: number, durationSec: number, bpm: number): number[] {
  const period = 60 / clamp(bpm, 70, 170);
  const beats: number[] = [];
  for (let t = startSec; t <= startSec + durationSec; t += period) {
    beats.push(Number(t.toFixed(3)));
  }
  return beats;
}

export function getFallbackTrackMixProfile(track: Track): TrackMixProfile {
  const cached = readCachedProfiles()[track.id];
  if (cached) return cached;
  const h = stableHash(`${track.id}|${track.title}|${track.artistName}`);
  const genre = (track.genre || "").toLowerCase();
  const baseBpm = genre.includes("trap") || genre.includes("rap")
    ? 92 + (h % 38)
    : genre.includes("electronic") || genre.includes("house") || genre.includes("dance")
      ? 118 + (h % 16)
      : genre.includes("lofi") || genre.includes("ambient") || genre.includes("chill")
        ? 84 + (h % 20)
        : 98 + (h % 32);
  const camelotNum = (h % 12) + 1;
  const camelotLetter: "A" | "B" = h % 2 === 0 ? "A" : "B";
  const camelotCode = `${camelotNum}${camelotLetter}`;
  const durationSec = Number.isFinite(track.durationSec) && track.durationSec > 10 ? track.durationSec : 180;
  const outroStartSec = Math.max(0, durationSec - 28);
  return {
    trackId: track.id,
    bpm: baseBpm,
    camelotCode,
    camelotNum,
    camelotLetter,
    musicalKey: camelotToMusicalKey(camelotCode),
    lufs: -11.5,
    durationSec,
    outroStartSec,
    outroBars: buildFallbackBars(track, "outro"),
    introBars: buildFallbackBars(track, "intro"),
    outroBeatsSec: buildSynthBeats(outroStartSec, Math.min(28, durationSec), baseBpm),
    introBeatsSec: buildSynthBeats(0, Math.min(24, durationSec), baseBpm),
    analyzedAt: 0,
    isRealPcm: false,
  };
}

export function getTrackMixProfile(track: Track): TrackMixProfile {
  return readCachedProfiles()[track.id] ?? getFallbackTrackMixProfile(track);
}

export async function analyzeTrackMixProfileAsync(track: Track): Promise<TrackMixProfile> {
  if (!track?.id) return getFallbackTrackMixProfile(track);
  const cached = readCachedProfiles()[track.id];
  if (cached?.isRealPcm) return cached;

  const existingPromise = inFlightProfileAnalyses.get(track.id);
  if (existingPromise) return existingPromise;

  const work = (async (): Promise<TrackMixProfile> => {
    try {
      // 1. Offline downloaded audio blob (real Web Audio PCM decoding!)
      const dl = await getDownloadedTrack(track.id).catch(() => null);
      if (dl?.audioBlob && typeof window !== "undefined") {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx && typeof dl.audioBlob.arrayBuffer === "function") {
          let ctx: AudioContext | null = null;
          try {
            ctx = new AudioCtx();
            const arr = await dl.audioBlob.arrayBuffer();
            const buf = await ctx.decodeAudioData(arr);
            const ch0 = buf.getChannelData(0);
            const sr = buf.sampleRate;
            const totalDur = buf.duration || track.durationSec || 180;
            const outroWin = Math.min(ch0.length, Math.round(sr * 30));
            const introWin = Math.min(ch0.length, Math.round(sr * 24));
            const outroPcm = ch0.subarray(Math.max(0, ch0.length - outroWin));
            const introPcm = ch0.subarray(0, introWin);
            const segOut = analyzeTrackSegment(outroPcm, sr, "outro", ch0.length);
            const segIn = analyzeTrackSegment(introPcm, sr, "intro", ch0.length);
            const outroStartSec = Number(Math.max(0, totalDur - outroWin / sr).toFixed(2));
            const profile: TrackMixProfile = {
              trackId: track.id,
              bpm: Math.round(segOut.bpm || segIn.bpm || 120),
              camelotCode: segOut.key.code,
              camelotNum: segOut.key.number,
              camelotLetter: segOut.key.letter,
              musicalKey: camelotToMusicalKey(segOut.key.code),
              lufs: segOut.lufs,
              durationSec: Number(totalDur.toFixed(2)),
              outroStartSec,
              outroBars: buildBarsFromRms(outroPcm, WAVEFORM_BAR_COUNT),
              introBars: buildBarsFromRms(introPcm, WAVEFORM_BAR_COUNT),
              outroBeatsSec: segOut.beatsSec.slice(0, 64),
              introBeatsSec: segIn.beatsSec.slice(0, 64),
              analyzedAt: Date.now(),
              isRealPcm: true,
            };
            writeCachedProfile(profile);
            return profile;
          } catch {
            // Fall through to native or fallback
          } finally {
            try {
              await ctx?.close();
            } catch {}
          }
        }
      }

      // 2. Android Native MediaCodec PCM analyzer (for local device files & cached direct streams)
      if (isNativeAudioAvailable()) {
        const verified = getVerifiedPlayableStream(track.id);
        const directUrl =
          track.audioUrl?.startsWith("content://") || track.audioUrl?.startsWith("file://")
            ? track.audioUrl
            : verified?.url || (track.audioUrl && !track.audioUrl.includes("/api/stream/external") ? resolveMediaUrl(track.audioUrl) : "");

        if (
          directUrl &&
          (directUrl.startsWith("http://") ||
            directUrl.startsWith("https://") ||
            directUrl.startsWith("content://") ||
            directUrl.startsWith("file://"))
        ) {
          const nativeRes = await nativeAudioAnalyzeTrackMixProfile({
            url: directUrl,
            durationSec: track.durationSec || 0,
            userAgent: verified?.userAgent,
          });
          if (nativeRes?.ok && nativeRes.bpm > 0) {
            const camelotCode = nativeRes.camelotCode || `${nativeRes.camelotNum || 8}${nativeRes.camelotLetter === "B" ? "B" : "A"}`;
            const profile: TrackMixProfile = {
              trackId: track.id,
              bpm: Math.round(nativeRes.bpm),
              camelotCode,
              camelotNum: nativeRes.camelotNum || 8,
              camelotLetter: nativeRes.camelotLetter === "B" ? "B" : "A",
              musicalKey: camelotToMusicalKey(camelotCode),
              lufs: Number.isFinite(nativeRes.lufs) ? nativeRes.lufs : -12,
              durationSec: nativeRes.durationSec > 10 ? nativeRes.durationSec : track.durationSec || 180,
              outroStartSec: Math.max(0, nativeRes.outroStartSec || 0),
              outroBars: Array.isArray(nativeRes.outroBars) && nativeRes.outroBars.length >= 16 ? nativeRes.outroBars : buildFallbackBars(track, "outro"),
              introBars: Array.isArray(nativeRes.introBars) && nativeRes.introBars.length >= 16 ? nativeRes.introBars : buildFallbackBars(track, "intro"),
              outroBeatsSec: Array.isArray(nativeRes.outroBeatsSec) ? nativeRes.outroBeatsSec : [],
              introBeatsSec: Array.isArray(nativeRes.introBeatsSec) ? nativeRes.introBeatsSec : [],
              analyzedAt: Date.now(),
              isRealPcm: true,
            };
            writeCachedProfile(profile);
            return profile;
          }
        }
      }

      return getFallbackTrackMixProfile(track);
    } finally {
      inFlightProfileAnalyses.delete(track.id);
    }
  })();

  inFlightProfileAnalyses.set(track.id, work);
  return work;
}
