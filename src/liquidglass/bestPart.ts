import type { LyricLine, Track } from "@/lib/types";

export interface BestPartResult {
  seconds: number;
  source: "waveform" | "lyrics" | "fallback";
}

const MIN_SONG_SEC = 45;
const SKIP_HEAD_SEC = 18;
const SKIP_TAIL_SEC = 16;

function normalizeLyricLine(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();
}

function findWaveformBestPart(waveform: number[] | undefined, durationSec: number): number | null {
  if (!Array.isArray(waveform) || waveform.length < 16 || durationSec < MIN_SONG_SEC) {
    return null;
  }

  const len = waveform.length;
  const startBin = Math.max(2, Math.floor(len * 0.2));
  const endBin = Math.min(len - 3, Math.floor(len * 0.78));
  if (endBin <= startBin) return null;

  let maxVal = 0;
  for (let i = 0; i < len; i++) {
    const v = Number(waveform[i]);
    if (Number.isFinite(v) && v > maxVal) maxVal = v;
  }
  if (maxVal <= 0) return null;

  // Sustained 5-bin energy cluster beats an isolated transient spike
  let bestBin = -1;
  let bestScore = -1;
  for (let i = startBin; i <= endBin; i++) {
    let sum = 0;
    let count = 0;
    for (let offset = -1; offset <= 3; offset++) {
      const idx = i + offset;
      if (idx >= 0 && idx < len) {
        const val = Number(waveform[idx]);
        if (Number.isFinite(val) && val > 0) {
          sum += val;
          count++;
        }
      }
    }
    const avg = count > 0 ? sum / count : 0;
    if (avg > bestScore) {
      bestScore = avg;
      bestBin = i;
    }
  }

  if (bestBin < 0) return null;

  // Walk slightly backward to catch the drop entrance rather than mid-chorus
  let entranceBin = bestBin;
  const threshold = bestScore * 0.78;
  while (entranceBin > startBin && Number(waveform[entranceBin - 1] || 0) >= threshold && bestBin - entranceBin < 3) {
    entranceBin--;
  }

  const sec = Math.round((entranceBin / len) * durationSec);
  const clamped = Math.max(SKIP_HEAD_SEC, Math.min(Math.floor(durationSec - SKIP_TAIL_SEC), sec));
  return Number.isFinite(clamped) && clamped >= SKIP_HEAD_SEC ? clamped : null;
}

function findLyricsChorusBestPart(lyrics: LyricLine[] | undefined, durationSec: number): number | null {
  if (!Array.isArray(lyrics) || lyrics.length < 4 || durationSec < MIN_SONG_SEC) {
    return null;
  }

  const timed = lyrics.filter((l) => Number.isFinite(l.timeMs) && l.timeMs >= 0 && l.text.trim().length > 0);
  if (timed.length < 4) return null;

  const keys = timed.map((l) => normalizeLyricLine(l.text));
  const counts = new Map<string, number>();
  for (const k of keys) {
    if (k.length >= 4) {
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }

  let most = 0;
  for (const c of counts.values()) {
    if (c > most) most = c;
  }
  if (most < 2) return null;

  const limitSec = durationSec > 0 ? durationSec - SKIP_TAIL_SEC : Number.MAX_SAFE_INTEGER;
  const firstIdx = timed.findIndex((line, i) => {
    const tSec = line.timeMs / 1000;
    return counts.get(keys[i]) === most && tSec >= SKIP_HEAD_SEC && tSec <= limitSec;
  });
  if (firstIdx < 0) return null;

  // Walk back to the opening line of the chorus block (up to 4 lines back)
  let startIdx = firstIdx;
  while (startIdx - 1 >= 0 && firstIdx - startIdx < 4) {
    const prevCount = counts.get(keys[startIdx - 1]) || 0;
    if (prevCount < 2 || prevCount < most - 1) break;
    if (timed[startIdx - 1].timeMs / 1000 < SKIP_HEAD_SEC) break;
    startIdx--;
  }

  const snapSec = Math.max(SKIP_HEAD_SEC, Math.round(Math.max(0, timed[startIdx].timeMs / 1000 - 0.3)));
  return snapSec <= limitSec ? snapSec : null;
}

/**
 * Deterministic "Best Part" detector native audio/lyric drop detector:
 * 1) Prefers sustained chorus energy clusters in waveform data
 * 2) Falls back to repeated synced-lyric chorus detection
 * 3) Falls back cleanly to ~35% into tracks >= 45s (hidden on short interludes)
 */
export function computeBestPartSeconds(
  track: Partial<Pick<Track, "waveform" | "durationSec">> | null | undefined,
  durationSec: number,
  lyrics?: LyricLine[],
): BestPartResult | null {
  const safeDuration = Math.max(0, Number.isFinite(durationSec) && durationSec > 0 ? durationSec : track?.durationSec || 0);
  if (safeDuration < MIN_SONG_SEC) {
    return null;
  }

  const waveformHit = findWaveformBestPart(track?.waveform, safeDuration);
  if (waveformHit !== null) {
    return { seconds: waveformHit, source: "waveform" };
  }

  const lyricsHit = findLyricsChorusBestPart(lyrics, safeDuration);
  if (lyricsHit !== null) {
    return { seconds: lyricsHit, source: "lyrics" };
  }

  const fallback = Math.min(
    Math.floor(safeDuration - SKIP_TAIL_SEC),
    Math.max(SKIP_HEAD_SEC + 2, Math.round(safeDuration * 0.35)),
  );
  if (fallback <= SKIP_HEAD_SEC || fallback >= safeDuration - 10) {
    return null;
  }
  return { seconds: fallback, source: "fallback" };
}
