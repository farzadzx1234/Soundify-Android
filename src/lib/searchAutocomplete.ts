import {
  canonicalizeArtistString,
  getKnownArtistDictionary,
  toPhoneticSkeleton,
} from "./artistResolver";
import { detectExternalMediaLink } from "./externalPlaylist";
import type { Track } from "./types";

export interface SearchAutocompleteSuggestion {
  id: string;
  kind: "artist" | "track" | "recent" | "playlist";
  label: string;
  subtitle?: string;
  secondaryLabel?: string;
  artworkUrl?: string;
  artistKey?: string;
  query: string;
  preferredExtKind?: "tracks" | "playlists";
}

interface BuildAutocompleteParams {
  query: string;
  recentSearches?: readonly string[];
  catalogTracks?: readonly Track[];
  lang?: "fa" | "en";
  canSearchPlaylists?: boolean;
  limit?: number;
}

/**
 * Generates instant (<2ms, zero-network) bilingual Finglish & Persian autocomplete
 * suggestions matching artists, recent searches, local catalog tracks, and quick
 * playlist queries directly beneath the search bar.
 */
export function buildLiveAutocompleteSuggestions({
  query,
  recentSearches = [],
  catalogTracks = [],
  lang = "fa",
  canSearchPlaylists = false,
  limit = 6,
}: BuildAutocompleteParams): SearchAutocompleteSuggestion[] {
  const cleanRaw = (query || "").trim();
  if (cleanRaw.length < 2 || detectExternalMediaLink(cleanRaw)) {
    return [];
  }

  const normQ = canonicalizeArtistString(cleanRaw);
  const compactQ = normQ.replace(/\s+/g, "");
  const skelQ = toPhoneticSkeleton(cleanRaw);
  if (!normQ && !skelQ) {
    return [];
  }

  const scored: Array<{ score: number; item: SearchAutocompleteSuggestion }> = [];
  const seenKeys = new Set<string>();
  const artistCoverMap = new Map<string, string>();
  for (const tr of catalogTracks) {
    const cover = (tr.coverUrl || "").trim();
    if (!cover) continue;
    const normEn = canonicalizeArtistString(tr.artistName || "");
    const normFa = canonicalizeArtistString(tr.artistNameFa || "");
    if (normEn && !artistCoverMap.has(normEn)) artistCoverMap.set(normEn, cover);
    if (normFa && !artistCoverMap.has(normFa)) artistCoverMap.set(normFa, cover);
  }

  const pushUnique = (score: number, item: SearchAutocompleteSuggestion) => {
    const dedupeKey = `${item.kind}:${item.preferredExtKind || "tracks"}:${canonicalizeArtistString(item.query)}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    scored.push({ score, item });
  };

  // 1. Recent searches matching prefix or substring
  for (const recent of recentSearches) {
    const cleanRecent = recent.trim();
    if (!cleanRecent) continue;
    const normRecent = canonicalizeArtistString(cleanRecent);
    if (!normRecent || normRecent === normQ) continue;
    if (normRecent.startsWith(normQ)) {
      pushUnique(95, {
        id: `recent:${normRecent}`,
        kind: "recent",
        label: cleanRecent,
        subtitle: lang === "fa" ? "جستجوی اخیر" : "Recent search",
        query: cleanRecent,
      });
    } else if (normRecent.includes(normQ)) {
      pushUnique(72, {
        id: `recent:${normRecent}`,
        kind: "recent",
        label: cleanRecent,
        subtitle: lang === "fa" ? "جستجوی اخیر" : "Recent search",
        query: cleanRecent,
      });
    }
  }

  // 2. Bilingual Known Artists (Finglish + Persian + aliases + phonetic skeleton)
  let topArtist: { label: string; query: string; score: number } | null = null;
  for (const entry of getKnownArtistDictionary()) {
    const candidates = [entry.en, entry.fa, ...entry.aliases];
    let bestScore = 0;
    for (const rawCand of candidates) {
      const normCand = canonicalizeArtistString(rawCand);
      if (!normCand) continue;
      const compactCand = normCand.replace(/\s+/g, "");
      if (normCand === normQ || compactCand === compactQ) {
        bestScore = Math.max(bestScore, 110);
      } else if (normCand.startsWith(normQ) || compactCand.startsWith(compactQ)) {
        bestScore = Math.max(bestScore, 100);
      } else if (normCand.split(" ").some((tok) => tok.startsWith(normQ))) {
        bestScore = Math.max(bestScore, 88);
      } else if (compactQ.length >= 3 && compactCand.includes(compactQ)) {
        bestScore = Math.max(bestScore, 76);
      } else if (skelQ.length >= 3) {
        const skelCand = toPhoneticSkeleton(rawCand);
        if (skelCand.startsWith(skelQ)) {
          bestScore = Math.max(bestScore, 82);
        } else if (skelQ.length >= 4 && skelCand.includes(skelQ)) {
          bestScore = Math.max(bestScore, 68);
        }
      }
    }
    if (bestScore > 0) {
      const hasDistinctFa = entry.fa && entry.fa.trim().toLowerCase() !== entry.en.trim().toLowerCase();
      const label = lang === "fa" && hasDistinctFa ? entry.fa : entry.en;
      const altName = lang === "fa" && hasDistinctFa ? entry.en : hasDistinctFa ? entry.fa : "";
      const subtitle = altName
        ? `${altName} · ${lang === "fa" ? "هنرمند" : "Artist"}`
        : lang === "fa"
          ? "هنرمند"
          : "Artist";
      const searchQuery = entry.en || entry.fa;
      const artworkUrl =
        artistCoverMap.get(canonicalizeArtistString(entry.en || "")) ||
        artistCoverMap.get(canonicalizeArtistString(entry.fa || "")) ||
        undefined;
      pushUnique(bestScore, {
        id: `artist:${entry.key}`,
        kind: "artist",
        label,
        subtitle,
        secondaryLabel: altName || undefined,
        artworkUrl,
        artistKey: entry.key,
        query: searchQuery,
      });
      if (!topArtist || bestScore > topArtist.score) {
        topArtist = { label, query: searchQuery, score: bestScore };
      }
    }
  }

  // 3. Cached local catalog tracks matching title or artist
  let addedTracks = 0;
  for (const tr of catalogTracks) {
    if (addedTracks >= 3) break;
    const title = (lang === "fa" ? tr.titleFa || tr.title : tr.title || tr.titleFa || "").trim();
    const artist = (lang === "fa" ? tr.artistNameFa || tr.artistName : tr.artistName || tr.artistNameFa || "").trim();
    if (!title) continue;
    const normTitle = canonicalizeArtistString(title);
    const normArt = canonicalizeArtistString(artist);
    const score =
      normTitle.startsWith(normQ)
        ? 90
        : normTitle.includes(normQ)
          ? 70
          : normArt.startsWith(normQ)
            ? 62
            : 0;
    if (score > 0) {
      pushUnique(score, {
        id: `track:${tr.id}`,
        kind: "track",
        label: title,
        subtitle: artist ? `${artist} · ${lang === "fa" ? "آهنگ" : "Track"}` : (lang === "fa" ? "آهنگ" : "Track"),
        secondaryLabel: artist || undefined,
        artworkUrl: (tr.coverUrl || "").trim() || undefined,
        query: `${artist ? `${artist} ` : ""}${title}`.trim(),
      });
      addedTracks += 1;
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const finalItems = scored.slice(0, canSearchPlaylists && topArtist ? Math.max(1, limit - 1) : limit).map((e) => e.item);

  // 4. Quick Global Playlist shortcut for the top matched artist
  if (canSearchPlaylists && topArtist && topArtist.score >= 82 && finalItems.length < limit) {
    finalItems.push({
      id: `playlist-shortcut:${canonicalizeArtistString(topArtist.query)}`,
      kind: "playlist",
      label: lang === "fa" ? `پلی‌لیست‌های ${topArtist.label}` : `${topArtist.label} Playlists`,
      subtitle: lang === "fa" ? "جستجو در پلی‌لیست‌های جهانی" : "Search global playlists",
      query: topArtist.query,
      preferredExtKind: "playlists",
    });
  }

  return finalItems.slice(0, limit);
}
