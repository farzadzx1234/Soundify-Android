import type { LyricLine } from "./types";

const TIMESTAMP_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const INLINE_WORD_TS_REGEX = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g;
const BG_VOCAL_LINE_REGEX = /^\[bg:(.*)\]$/i;
const LEADING_DUET_TAG_REGEX = /^(?:\{?\s*v[12]\s*:\s*\}?|\[\s*v[12]\s*:\s*\])\s*/i;
const META_REGEX = /^\[([a-zA-Z]+):(.*)\]$/;

function normalizeLyricRowText(raw: string): string {
  // Collapse inline word-timing tags without splitting or fusing adjacent syllables/words.
  const withoutWordTs = raw.replace(INLINE_WORD_TS_REGEX, "");
  return withoutWordTs.replace(LEADING_DUET_TAG_REGEX, "").replace(/\s{2,}/g, " ").trim();
}

const MUSIC_SYMBOL_ONLY_REGEX = /^(?:[\s\[\]()（）{}•·.,\-–—]*[♪♫♩♬🎵🎶][\s\[\]()（）{}•·.,\-–—♪♫♩♬🎵🎶]*)$/;

/**
 * Returns true for empty lyric cues and music-symbol-only cues (such as YouTube Music's "♪")
 * so they render as instrumental breaks instead of sung lyric text.
 */
export function isInstrumentalLyricText(text?: string | null): boolean {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return true;
  return MUSIC_SYMBOL_ONLY_REGEX.test(trimmed);
}

export function parseLrc(lrcContent: string): LyricLine[] {
  if (!lrcContent || !lrcContent.trim()) return [];
  const lines: LyricLine[] = [];
  let offsetMs = 0;

  for (const raw of lrcContent.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // Handle standalone [bg:...] background vocal lines attached to the preceding timed line (BitChord v1.11.1 parity)
    const standaloneBg = BG_VOCAL_LINE_REGEX.exec(trimmed);
    if (standaloneBg) {
      const bgText = normalizeLyricRowText(standaloneBg[1] || "");
      if (bgText && lines.length > 0) {
        const prev = lines[lines.length - 1];
        prev.bgText = prev.bgText ? `${prev.bgText} · ${bgText}` : bgText;
      }
      continue;
    }

    TIMESTAMP_REGEX.lastIndex = 0;
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;

    while ((match = TIMESTAMP_REGEX.exec(trimmed)) !== null) {
      const m = parseInt(match[1], 10);
      const s = parseInt(match[2], 10);
      const frac = match[3] ?? "0";
      let ms = 0;
      if (frac.length === 1) ms = parseInt(frac, 10) * 100;
      else if (frac.length === 2) ms = parseInt(frac, 10) * 10;
      else ms = parseInt(frac.slice(0, 3), 10);
      timestamps.push(m * 60_000 + s * 1000 + ms);
    }

    if (timestamps.length === 0) {
      const meta = META_REGEX.exec(trimmed);
      if (meta && meta[1].toLowerCase() === "offset") {
        const off = parseInt(meta[2].trim(), 10);
        if (!Number.isNaN(off)) offsetMs = off;
      }
      continue;
    }

    const stripped = trimmed.replace(TIMESTAMP_REGEX, "").trim();
    const inlineBgMatch = BG_VOCAL_LINE_REGEX.exec(stripped);
    if (inlineBgMatch) {
      const bgText = normalizeLyricRowText(inlineBgMatch[1] || "");
      if (bgText) {
        for (const ts of timestamps) {
          lines.push({ timeMs: Math.max(0, ts + offsetMs), text: bgText, isBg: true });
        }
      }
      continue;
    }

    const text = normalizeLyricRowText(stripped);
    for (const ts of timestamps) {
      lines.push({ timeMs: Math.max(0, ts + offsetMs), text });
    }
  }

  lines.sort((a, b) => a.timeMs - b.timeMs);
  return lines;
}

export function isCollapsedLyricTiming(lines: LyricLine[], durationSec?: number): boolean {
  if (lines.length < 3) return false;
  let min = Infinity;
  let max = -Infinity;
  let nearZero = 0;
  const uniqueBuckets = new Set<number>();
  for (const line of lines) {
    const t = line.timeMs;
    if (!Number.isFinite(t) || t < 0) continue;
    if (t < min) min = t;
    if (t > max) max = t;
    if (t <= 1500) nearZero += 1;
    uniqueBuckets.add(Math.floor(t / 100));
  }
  if (uniqueBuckets.size < 3) return true;
  if (nearZero * 2 >= lines.length) return true;
  if (lines.length >= 6 && max - min < 10_000) return true;
  if (typeof durationSec === "number" && durationSec >= 35 && max < 10_000) return true;
  if (typeof durationSec === "number" && durationSec >= 45 && max < durationSec * 1000 * 0.25) return true;
  return false;
}

export function findActiveLyricIndex(lines: LyricLine[], currentTimeMs: number): number {
  if (lines.length === 0) return -1;
  if (isCollapsedLyricTiming(lines)) return -1;
  if (currentTimeMs < lines[0].timeMs) return -1;

  let lo = 0;
  let hi = lines.length - 1;
  let result = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= currentTimeMs) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return result;
}

export function formatLrcTimestamp(timeMs: number): string {
  const clamped = Math.max(0, Math.round(timeMs));
  const mm = String(Math.floor(clamped / 60_000)).padStart(2, "0");
  const ss = String(Math.floor((clamped % 60_000) / 1000)).padStart(2, "0");
  const xx = String(Math.floor((clamped % 1000) / 10)).padStart(2, "0");
  return `[${mm}:${ss}.${xx}]`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = String(whole % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

export function formatPlaylistTotalDuration(
  totalSeconds: number,
  lang: "fa" | "en" = "fa",
): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return "";
  }
  const whole = Math.round(totalSeconds);
  const hours = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const toDigits = (n: number) =>
    lang === "fa"
      ? String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)] || d)
      : String(n);

  if (hours > 0) {
    return lang === "fa"
      ? mins > 0
        ? `${toDigits(hours)} ساعت و ${toDigits(mins)} دقیقه`
        : `${toDigits(hours)} ساعت`
      : mins > 0
        ? `${hours}h ${mins}m`
        : `${hours}h`;
  }
  if (mins > 0) {
    return lang === "fa"
      ? `${toDigits(mins)} دقیقه`
      : `${mins} min`;
  }
  return lang === "fa"
    ? `${toDigits(Math.max(1, secs))} ثانیه`
    : `${Math.max(1, secs)} sec`;
}
