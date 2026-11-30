import { getApiToken, isExternalTrack, resolveMediaUrl } from "./api";
import { cleanTitleString, extractCleanTitleAndArtist, normalizePersianChars } from "./lyricsCleaner";
import type { Track } from "./types";

const RESOLVED_META_CACHE_KEY = "soundify_smart_meta_cache_v1";

interface CachedResolvedMeta {
  title: string;
  artistName: string;
  coverUrl?: string;
  updatedAt: number;
}

const memoryMetaCache = new Map<string, CachedResolvedMeta>();
const inFlightMetaRepairs = new Map<string, Promise<Track>>();

const PERSIAN_AND_ARABIC_DIGITS: Record<string, string> = {
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
};

export function toLatinDigits(input: string): string {
  return (input || "").replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_AND_ARABIC_DIGITS[ch] ?? ch);
}

/**
 * Returns true ONLY for server-backed catalog tracks (never device-local,
 * downloaded synthetic files, or client temporary stubs).
 */
export function isServerCatalogTrack(track: Track | null | undefined): boolean {
  if (!track || typeof track !== "object" || typeof track.id !== "string" || !track.id.trim()) {
    return false;
  }
  const id = track.id.trim();
  if (
    id.startsWith("device-") ||
    id.startsWith("local-") ||
    id.startsWith("web-local-") ||
    id.startsWith("offline-")
  ) {
    return false;
  }
  const artistId = (track.artistId || "").trim().toLowerCase();
  if (artistId === "local-device" || artistId === "offline") {
    return false;
  }
  if ((track.uploadedBy || "").trim().toLowerCase() === "device") {
    return false;
  }
  const albumLower = (track.album || "").trim().toLowerCase();
  const genreLower = (track.genre || "").trim().toLowerCase();
  if (
    albumLower === "soundify offline" ||
    albumLower === "local music" ||
    (albumLower === "local" && genreLower === "local")
  ) {
    return false;
  }
  const audioUrl = (track.audioUrl || "").trim().toLowerCase();
  if (
    audioUrl.startsWith("content://") ||
    audioUrl.startsWith("file://") ||
    audioUrl.startsWith("blob:")
  ) {
    return false;
  }
  // Exclude external playback stubs that are not native Soundify server tracks
  if (id.startsWith("ext-") && (isExternalTrack(track) || !audioUrl.includes("/api/tracks/"))) {
    return false;
  }
  return true;
}

export function isCorruptedTrackTitle(title?: string | null): boolean {
  const raw = toLatinDigits((title || "").trim());
  if (!raw) return true;
  if (/^\d{4,}$/.test(raw)) return true; // Pure numeric track IDs like "1936590329" / "۱۹۳۶۵۹۰۳۲۹"
  if (/^[0-9a-f]{8,}$/i.test(raw)) return true;
  if (/^(?:ext|sc|yt|sp)[-_:\s]+\d{4,}$/i.test(raw)) return true;
  if (/^ext-(?:youtube|soundcloud|spotify)-.+$/i.test(raw)) return true;
  if (/^(?:track|external track|audio track|song|soundify|spotify stream|spotify track|youtube music|youtube stream|youtube audio|soundcloud track|soundcloud stream)\s*#?\d*$/i.test(raw)) return true;
  if (/^(?:https?:\/\/|www\.)/i.test(raw)) return true;
  return false;
}

export function isGenericArtistName(artist?: string | null): boolean {
  const norm = normalizePersianChars(toLatinDigits((artist || "").trim())).toLowerCase();
  if (!norm) return true;
  return new Set([
    "artist",
    "unknown",
    "unknown artist",
    "<unknown>",
    "soundcloud artist",
    "soundcloud",
    "youtube",
    "spotify",
    "soundify",
    "soundify live lyrics",
    "device file",
    "فایل گوشی",
    "فایل دستگاه",
    "هنرمند",
    "هنرمند ناشناس",
    "نامشخص",
  ]).has(norm);
}

export function isMissingOrFallbackCover(coverUrl?: string | null): boolean {
  const raw = (coverUrl || "").trim().toLowerCase();
  if (!raw) return true;
  if (raw.includes("/images/logo-icon.png") || raw.includes("/images/default")) return true;
  if (
    raw.includes("images.unsplash.com/photo-1511671782779") ||
    raw.includes("images.unsplash.com/photo-1470225620780") ||
    raw.includes("images.unsplash.com/photo-1514525253161")
  ) {
    return true;
  }
  return false;
}

export function extractSoundCloudNumericId(track: Partial<Track>): string | null {
  const candidates = [track.id, track.pageUrl, track.audioUrl, track.title];
  for (const rawCandidate of candidates) {
    if (!rawCandidate || typeof rawCandidate !== "string") continue;
    const latin = toLatinDigits(rawCandidate).trim();
    const apiMatch = latin.match(/api\.soundcloud\.com\/tracks\/(\d{5,})/i);
    if (apiMatch) return apiMatch[1];
    const extMatch = latin.match(/ext-soundcloud-(\d{5,})/i);
    if (extMatch) return extMatch[1];
    if (
      /^(?:\d{6,})$/.test(latin.replace(/\.(?:mp3|m4a|aac|ogg|opus|wav|flac)$/i, "")) &&
      (track.source === "soundcloud" ||
        track.id?.includes("soundcloud") ||
        track.album === "Soundify Offline" ||
        track.artistName === "Artist" ||
        latin.length >= 8)
    ) {
      return latin.replace(/\.(?:mp3|m4a|aac|ogg|opus|wav|flac)$/i, "");
    }
  }
  return null;
}

/**
 * Strips watermark clutter (-dl.IR, ~UpMusic, 320kbps, file extensions)
 * and splits embedded `Artist - Title` cleanly.
 */
export function sanitizeTrackTitleAndArtist(track: Track): Track {
  let nextTitle = (track.title || "").trim();
  let nextArtist = (track.artistName || "").trim();

  // Strip audio extensions, bitrate tags, and download site watermarks in order
  nextTitle = nextTitle
    .replace(/\.(?:mp3|m4a|aac|ogg|opus|wav|flac)$/i, "")
    .replace(/\[(?:128|320|mp3|flac|official[^\]]*)\]/gi, "")
    .replace(/\((?:128|320|mp3|flac|official[^)]*)\)/gi, "")
    .replace(/(?:-|~|\|)\s*(?:upmusic|nex1music|rozmusic|tabamusic|musics-?fa|golsarmusic|ahang|[\w.-]+\.ir)\s*$/i, "")
    .replace(/_+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  // Handle "Title by Artist" pattern returned by oEmbed or filenames
  const byMatch = nextTitle.match(/^(.+?)\s+by\s+(.+)$/i);
  if (byMatch && (isGenericArtistName(nextArtist) || normalizePersianChars(byMatch[2]).toLowerCase() === normalizePersianChars(nextArtist).toLowerCase())) {
    nextTitle = byMatch[1].trim();
    if (isGenericArtistName(nextArtist)) {
      nextArtist = byMatch[2].trim();
    }
  }

  // Split "Artist - Title" when artist placeholder is generic
  if (isGenericArtistName(nextArtist) && nextTitle.includes(" - ")) {
    const { title: parsedTitle, artist: parsedArtist } = extractCleanTitleAndArtist(nextTitle, "");
    if (parsedTitle && parsedArtist && !isGenericArtistName(parsedArtist)) {
      nextTitle = parsedTitle;
      nextArtist = parsedArtist;
    }
  } else {
    const cleaned = cleanTitleString(nextTitle);
    if (cleaned && cleaned.length >= 2 && !isCorruptedTrackTitle(cleaned)) {
      nextTitle = cleaned;
    }
  }

  if (nextTitle === track.title && nextArtist === track.artistName) {
    return track;
  }

  return {
    ...track,
    title: nextTitle || track.title,
    titleFa: isCorruptedTrackTitle(track.titleFa) || track.titleFa === track.title ? (nextTitle || track.title) : track.titleFa,
    artistName: nextArtist || track.artistName,
    artistNameFa: isGenericArtistName(track.artistNameFa) || track.artistNameFa === track.artistName ? (nextArtist || track.artistName) : track.artistNameFa,
  };
}

export function needsSmartMetadataRepair(track: Partial<Track> | null | undefined): boolean {
  if (!track) return false;
  return (
    isCorruptedTrackTitle(track.title) ||
    isGenericArtistName(track.artistName) ||
    isMissingOrFallbackCover(track.coverUrl)
  );
}

function readLocalMetaCache(trackId: string): CachedResolvedMeta | null {
  const mem = memoryMetaCache.get(trackId);
  if (mem) return mem;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(RESOLVED_META_CACHE_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw) as Record<string, CachedResolvedMeta>;
    const entry = obj[trackId];
    if (entry && Date.now() - entry.updatedAt < 14 * 24 * 60 * 60 * 1000) {
      memoryMetaCache.set(trackId, entry);
      return entry;
    }
  } catch {}
  return null;
}

function writeLocalMetaCache(trackId: string, entry: CachedResolvedMeta): void {
  memoryMetaCache.set(trackId, entry);
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(RESOLVED_META_CACHE_KEY);
    const obj = raw ? (JSON.parse(raw) as Record<string, CachedResolvedMeta>) : {};
    const keys = Object.keys(obj);
    if (keys.length > 250) {
      keys.sort((a, b) => (obj[a]?.updatedAt || 0) - (obj[b]?.updatedAt || 0));
      for (const oldKey of keys.slice(0, 60)) delete obj[oldKey];
    }
    obj[trackId] = entry;
    window.localStorage.setItem(RESOLVED_META_CACHE_KEY, JSON.stringify(obj));
  } catch {}
}

function tokensMatchLoosely(expected: string, candidate: string): boolean {
  const norm = (s: string) =>
    normalizePersianChars(s || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((tok) => tok.length >= 2);
  const expTokens = norm(expected);
  const candSet = new Set(norm(candidate));
  if (expTokens.length === 0 || candSet.size === 0) return false;
  let hits = 0;
  for (const tok of expTokens) {
    if (candSet.has(tok)) hits++;
  }
  return hits >= Math.max(1, Math.ceil(expTokens.length * 0.6));
}

async function fetchSoundCloudOembed(targetUrl: string): Promise<{ title?: string; artist?: string; coverUrl?: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(targetUrl)}`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
    const artist = (data.author_name || "").trim();
    let title = (data.title || "").trim();
    if (artist && title.toLowerCase().endsWith(` by ${artist.toLowerCase()}`)) {
      title = title.slice(0, title.length - artist.length - 4).trim();
    }
    const coverUrl = data.thumbnail_url ? data.thumbnail_url.replace("-large.", "-t500x500.") : undefined;
    if (!title && !artist && !coverUrl) return null;
    return { title: title || undefined, artist: artist || undefined, coverUrl };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBackendExternalMetadata(params: {
  id?: string;
  pageUrl?: string;
  soundcloudId?: string;
  q?: string;
}): Promise<{ title?: string; artistName?: string; coverUrl?: string; pageUrl?: string } | null> {
  const qs = new URLSearchParams();
  if (params.id) qs.set("id", params.id);
  if (params.pageUrl) qs.set("url", params.pageUrl);
  if (params.soundcloudId) qs.set("soundcloudId", params.soundcloudId);
  if (params.q) qs.set("q", params.q);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);
  try {
    const token = getApiToken();
    const res = await fetch(resolveMediaUrl(`/api/external/metadata?${qs.toString()}`), {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      title?: string;
      artistName?: string;
      coverUrl?: string;
      pageUrl?: string;
    };
    return data || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchItunesArtworkAndTags(title: string, artist: string): Promise<{ title?: string; artist?: string; coverUrl?: string } | null> {
  const term = `${artist && !isGenericArtistName(artist) ? `${artist} ` : ""}${title}`.trim();
  if (term.length < 3 || isCorruptedTrackTitle(title)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=5`,
      { signal: controller.signal },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      results?: Array<{ trackName?: string; artistName?: string; artworkUrl100?: string }>;
    };
    const list = Array.isArray(data?.results) ? data.results : [];
    for (const item of list) {
      if (!item?.trackName || !item?.artworkUrl100) continue;
      if (!tokensMatchLoosely(title, item.trackName)) continue;
      if (artist && !isGenericArtistName(artist) && item.artistName && !tokensMatchLoosely(artist, item.artistName)) {
        continue;
      }
      return {
        title: item.trackName,
        artist: item.artistName,
        coverUrl: item.artworkUrl100.replace("100x100bb", "600x600bb"),
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Automatically heals corrupted/numeric titles (e.g. "1936590329" -> "Be Zendegi Etebar Ni"),
 * generic placeholder artists ("Artist" -> "Poori"), and missing/fallback covers.
 */
export async function resolveSmartTrackMetadata(track: Track): Promise<Track> {
  const structurallyCleaned = sanitizeTrackTitleAndArtist(track);

  const cached = readLocalMetaCache(track.id);
  if (cached) {
    const merged: Track = {
      ...structurallyCleaned,
      title: isCorruptedTrackTitle(structurallyCleaned.title) ? cached.title : structurallyCleaned.title,
      titleFa: isCorruptedTrackTitle(structurallyCleaned.titleFa) ? cached.title : (structurallyCleaned.titleFa || cached.title),
      artistName: isGenericArtistName(structurallyCleaned.artistName) ? cached.artistName : structurallyCleaned.artistName,
      artistNameFa: isGenericArtistName(structurallyCleaned.artistNameFa) ? cached.artistName : (structurallyCleaned.artistNameFa || cached.artistName),
      coverUrl:
        cached.coverUrl && isMissingOrFallbackCover(structurallyCleaned.coverUrl)
          ? cached.coverUrl
          : structurallyCleaned.coverUrl,
    };
    if (!needsSmartMetadataRepair(merged)) {
      return merged;
    }
  }

  if (!needsSmartMetadataRepair(structurallyCleaned)) {
    return structurallyCleaned;
  }

  const existingPromise = inFlightMetaRepairs.get(track.id);
  if (existingPromise) return existingPromise;

  const repairPromise = (async (): Promise<Track> => {
    let working = { ...structurallyCleaned };
    const scNumericId = extractSoundCloudNumericId(working);

    // 1. SoundCloud oEmbed (handles numeric IDs like 1936590329 cleanly!)
    if (scNumericId || (working.pageUrl && working.pageUrl.includes("soundcloud.com/"))) {
      const targetUrl =
        working.pageUrl && working.pageUrl.includes("soundcloud.com/")
          ? working.pageUrl
          : `https://api.soundcloud.com/tracks/${scNumericId}`;
      const scMeta = await fetchSoundCloudOembed(targetUrl);
      if (scMeta) {
        if (scMeta.title && isCorruptedTrackTitle(working.title)) {
          working.title = scMeta.title;
          working.titleFa = scMeta.title;
        }
        if (scMeta.artist && isGenericArtistName(working.artistName)) {
          working.artistName = scMeta.artist;
          working.artistNameFa = scMeta.artist;
        }
        if (scMeta.coverUrl && isMissingOrFallbackCover(working.coverUrl)) {
          working.coverUrl = scMeta.coverUrl;
        }
        working.pageUrl = working.pageUrl || targetUrl;
      }
    }

    // 2. Backend metadata lookup fallback (for Iran/filtered environments or non-SoundCloud tracks)
    if (needsSmartMetadataRepair(working)) {
      const backendMeta = await fetchBackendExternalMetadata({
        id: working.id,
        pageUrl: working.pageUrl,
        soundcloudId: scNumericId || undefined,
        q: !isCorruptedTrackTitle(working.title) ? `${isGenericArtistName(working.artistName) ? "" : `${working.artistName} `}${working.title}`.trim() : undefined,
      });
      if (backendMeta) {
        if (backendMeta.title && isCorruptedTrackTitle(working.title)) {
          working.title = backendMeta.title;
          working.titleFa = backendMeta.title;
        }
        if (backendMeta.artistName && isGenericArtistName(working.artistName)) {
          working.artistName = backendMeta.artistName;
          working.artistNameFa = backendMeta.artistName;
        }
        if (backendMeta.coverUrl && isMissingOrFallbackCover(working.coverUrl)) {
          working.coverUrl = resolveMediaUrl(backendMeta.coverUrl);
        }
        if (backendMeta.pageUrl && !working.pageUrl) {
          working.pageUrl = backendMeta.pageUrl;
        }
      }
    }

    // 3. iTunes Search enrichment for clean missing cover / canonical artist when title is known
    if (!isCorruptedTrackTitle(working.title) && (isMissingOrFallbackCover(working.coverUrl) || isGenericArtistName(working.artistName))) {
      const itunesMeta = await fetchItunesArtworkAndTags(working.title, working.artistName);
      if (itunesMeta) {
        if (itunesMeta.artist && isGenericArtistName(working.artistName)) {
          working.artistName = itunesMeta.artist;
          working.artistNameFa = itunesMeta.artist;
        }
        if (itunesMeta.coverUrl && isMissingOrFallbackCover(working.coverUrl)) {
          working.coverUrl = itunesMeta.coverUrl;
        }
      }
    }

    working = sanitizeTrackTitleAndArtist(working);

    if (!isCorruptedTrackTitle(working.title) && !isGenericArtistName(working.artistName)) {
      writeLocalMetaCache(track.id, {
        title: working.title,
        artistName: working.artistName,
        coverUrl: !isMissingOrFallbackCover(working.coverUrl) ? working.coverUrl : undefined,
        updatedAt: Date.now(),
      });
    }
    return working;
  })().finally(() => {
    inFlightMetaRepairs.delete(track.id);
  });

  inFlightMetaRepairs.set(track.id, repairPromise);
  return repairPromise;
}
