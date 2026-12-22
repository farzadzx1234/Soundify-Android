import type { Track } from "./types";

export type DiscographyReleaseKind = "album" | "single";

export interface DiscographyClassifiable {
  recordType?: string;
  trackCount?: number;
  title?: string;
  releaseDate?: string;
}

/**
 * Classifies an artist release as a full Album vs a Single / EP.
 * Prefers explicit metadata (`recordType`) and falls back to track count heuristics.
 */
export function classifyArtistRelease(
  release: DiscographyClassifiable,
): DiscographyReleaseKind {
  const rawType = (release.recordType || "").trim().toLowerCase();
  if (rawType.includes("single") || rawType === "ep" || rawType.includes("ep")) {
    return "single";
  }
  if (
    rawType.includes("album") ||
    rawType.includes("compile") ||
    rawType.includes("compilation") ||
    rawType.includes("lp")
  ) {
    return "album";
  }
  const count = typeof release.trackCount === "number" ? release.trackCount : 0;
  if (count >= 5) {
    return "album";
  }
  if (count > 0 && count <= 4) {
    return "single";
  }
  return "single";
}

function parseReleaseSortKey(releaseDate?: string): number {
  if (!releaseDate) return 0;
  const trimmed = releaseDate.trim();
  const ms = Date.parse(trimmed);
  if (!Number.isNaN(ms)) return ms;
  const yearMatch = trimmed.match(/\b(19\d{2}|20\d{2})\b/);
  if (yearMatch) {
    return Date.UTC(parseInt(yearMatch[1], 10), 0, 1);
  }
  return 0;
}

/**
 * Separates artist discography releases into Albums and Singles/EPs,
 * each sorted newest-first by release date while preserving relative order on ties.
 */
export function splitArtistDiscography<T extends DiscographyClassifiable>(
  releases: readonly T[],
): { albums: T[]; singles: T[] } {
  const albums: T[] = [];
  const singles: T[] = [];
  for (const item of releases) {
    if (classifyArtistRelease(item) === "album") {
      albums.push(item);
    } else {
      singles.push(item);
    }
  }
  const byNewest = (a: T, b: T) =>
    parseReleaseSortKey(b.releaseDate) - parseReleaseSortKey(a.releaseDate);
  albums.sort(byNewest);
  singles.sort(byNewest);
  return { albums, singles };
}

/**
 * Formats a concise localized summary for an album/collection detail header.
 */
export function formatDiscographySummary(
  tracks: readonly Track[],
  lang: "fa" | "en",
  formatNum?: (n: number) => string,
): { count: number; totalMinutes: number; label: string } {
  const count = tracks.length;
  const totalSec = tracks.reduce((sum, tr) => sum + (Number(tr.durationSec) || 0), 0);
  const totalMinutes = totalSec > 0 ? Math.max(1, Math.round(totalSec / 60)) : 0;
  const fmt = formatNum || ((n: number) => String(n));
  if (lang === "fa") {
    const tracksText = `${fmt(count)} آهنگ`;
    return {
      count,
      totalMinutes,
      label: totalMinutes > 0 ? `${tracksText} · ${fmt(totalMinutes)} دقیقه` : tracksText,
    };
  }
  const tracksText = `${fmt(count)} ${count === 1 ? "track" : "tracks"}`;
  return {
    count,
    totalMinutes,
    label: totalMinutes > 0 ? `${tracksText} · ${fmt(totalMinutes)} min` : tracksText,
  };
}
