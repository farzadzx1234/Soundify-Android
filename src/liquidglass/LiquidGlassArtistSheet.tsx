"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  CaretLeftIcon,
  CaretRightIcon,
  CircleNotchIcon,
  DotsThreeIcon,
  PauseIcon,
  PlayIcon,
  ShuffleIcon,
  StarIcon,
  UserIcon,
  XIcon,
} from "@phosphor-icons/react";
import { ExplicitBadge } from "@/components/ExplicitBadge";
import { ArtistMotionHeaderOverlay } from "@/components/MotionCoverOverlay";
import { OptimizedTrackImage } from "@/components/OptimizedTrackImage";
import { DownloadButton } from "@/components/DownloadButton";
import { openPlaylistPicker } from "@/components/PlaylistPickerSheet";
import { useI18n } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import { api, externalTracksCache, getCachedCatalogTracks } from "@/lib/api";
import {
  canonicalizeArtistString,
  extractTrueArtist,
  isAggregatorOrGenericChannel,
  toPhoneticSkeleton,
} from "@/lib/artistResolver";
import {
  formatDiscographySummary,
  splitArtistDiscography,
} from "@/lib/artistDiscography";
import { getAllCachedConnectedTracks } from "@/lib/connectedAccounts";
import { isSlowCoverCdn, optimizeCoverUrlForDisplay } from "@/lib/coverUrlOptimizer";
import { useDownloadedTracks } from "@/lib/downloadManager";
import { detectTrackExplicit } from "@/lib/explicitContent";
import { extractTrackReleaseInfo, sortExternalTracksByReleaseDate } from "@/lib/externalSort";
import { FALLBACK_TRACKS } from "@/lib/fallbackSeedData";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { formatDuration } from "@/lib/lrc";
import {
  fetchArtistCollectionTracks,
  getCachedArtistProfileSync,
  lookupArtistProfile,
  setArtistLookupSeed,
  type ArtistPlaylistItem,
  type ArtistProfileResult,
  type ArtistReleaseItem,
} from "@/lib/motionArtwork";
import {
  isYouTubeDirectAvailable,
  searchSoundCloudArtistTracks,
  searchYouTubeArtistTracks,
} from "@/lib/youtubeDirect";
import { areTracksSameIdentity } from "@/lib/trackIdentity";
import type { Track } from "@/lib/types";
import { LiquidGlassPlayPauseGlyph } from "./LiquidGlassGlyphs";
import { rubberBand } from "./motion";

interface LiquidGlassArtistSheetProps {
  artistName: string | null;
  seedTrack?: Track | null;
  onClose: () => void;
}

type SourceFilter = "all" | "spotify" | "youtube" | "soundcloud";

type SelectedCollectionState = {
  kind: "album" | "playlist" | "local-album";
  id: string;
  title: string;
  coverUrl?: string;
  releaseDate?: string;
  recordType?: string;
  tracks: Track[];
  loading: boolean;
};

type DiscographyTab = "all" | "albums" | "singles";

const GENERIC_ALBUM_LABELS = new Set([
  "single",
  "singles",
  "soundcloud",
  "youtube",
  "youtube audio",
  "youtube music",
  "spotify",
  "soundify",
  "soundify offline",
  "offline",
  "unknown",
  "unknown album",
  "اسپاتیفای",
  "یوتیوب",
  "صوتی یوتیوب",
  "یوتیوب موزیک",
  "ساندکلود",
  "تک‌آهنگ",
  "تک آهنگ",
  "ساندیفای",
  "آفلاین ساندیفای",
  "musics-fa",
  "musics-fa archive",
  "music-fa",
  "موزیک فا",
  "موزیک‌فا",
  "آرشیو موزیک فا",
  "آرشیو موزیک‌فا",
  "گلسار موزیک",
  "نکس وان",
  "رز موزیک",
  "تابا موزیک",
  "آپ موزیک",
  "پاپ موزیک",
]);

const PORTAL_WATERMARK_REGEX =
  /(?:موزیک[\s\u200c_-]*فا|musics?[\s_-]*fa|گلسار[\s\u200c_-]*موزیک|نکس[\s\u200c_-]*وان|رز[\s\u200c_-]*موزیک|تابا[\s\u200c_-]*موزیک|آپ[\s\u200c_-]*موزیک|پاپ[\s\u200c_-]*موزیک|golsarmusic|nex1music|rozmusic|tabamusic|upmusics|popmusic|ahangha|آرشیو\s*(?:موزیک|موسیقی))/i;

function isGenericAlbumLabel(raw: string | null | undefined): boolean {
  const clean = (raw || "").trim().toLowerCase();
  if (!clean) return true;
  if (GENERIC_ALBUM_LABELS.has(clean)) return true;
  return PORTAL_WATERMARK_REGEX.test(clean);
}

function resolveTrackSourceBucket(track: Track): "spotify" | "youtube" | "soundcloud" | "other" {
  const src = (track.source || "").toLowerCase();
  const id = (track.id || "").toLowerCase();
  const pageUrl = (track.pageUrl || "").toLowerCase();
  if (src === "spotify" || id.startsWith("ext-spotify") || pageUrl.includes("open.spotify.com")) {
    return "spotify";
  }
  if (src === "soundcloud" || id.startsWith("ext-sc") || id.startsWith("ext-soundcloud") || pageUrl.includes("soundcloud.com")) {
    return "soundcloud";
  }
  if (src === "youtube" || id.startsWith("ext-yt") || id.startsWith("ext-youtube") || pageUrl.includes("youtube.com") || pageUrl.includes("youtu.be")) {
    return "youtube";
  }
  return "other";
}

function isExactCalendarDate(raw: string | undefined | null): boolean {
  if (!raw) return false;
  return /^\d{4}[-/]\d{2}[-/]\d{2}/.test(raw.trim());
}

function mergeTrackMetadata(existing: Track, incoming: Track): Track {
  const existingInfo = extractTrackReleaseInfo(existing);
  const incomingInfo = extractTrackReleaseInfo(incoming);
  const existingCover = existing.coverUrl || "";
  const incomingCover = incoming.coverUrl || "";
  const betterCover =
    existingCover && !isSlowCoverCdn(existingCover)
      ? existingCover
      : incomingCover && !isSlowCoverCdn(incomingCover)
        ? incomingCover
        : existingCover && !existingCover.includes("unsplash")
          ? existingCover
          : incomingCover || existingCover;
  const betterAlbum = !isGenericAlbumLabel(existing.album)
    ? existing.album
    : !isGenericAlbumLabel(incoming.album)
      ? incoming.album
      : existing.album || incoming.album;
  const betterAlbumFa = !isGenericAlbumLabel(existing.albumFa)
    ? existing.albumFa
    : !isGenericAlbumLabel(incoming.albumFa)
      ? incoming.albumFa
      : existing.albumFa || incoming.albumFa;

  const existingHasExact = isExactCalendarDate(existing.releaseDate) || isExactCalendarDate(existing.uploadDate);
  const incomingHasExact = isExactCalendarDate(incoming.releaseDate) || isExactCalendarDate(incoming.uploadDate);
  const preferIncomingDate =
    (incomingHasExact && !existingHasExact) ||
    (incomingInfo.timestampMs !== null &&
      existingInfo.timestampMs === null) ||
    (incomingInfo.source === "metadata" && existingInfo.source !== "metadata");

  return {
    ...existing,
    coverUrl: betterCover,
    album: betterAlbum,
    albumFa: betterAlbumFa,
    durationSec: existing.durationSec > 0 ? existing.durationSec : incoming.durationSec,
    releaseTimestamp: preferIncomingDate
      ? (incoming.releaseTimestamp ?? incomingInfo.timestampMs ?? existing.releaseTimestamp)
      : (existing.releaseTimestamp ?? incoming.releaseTimestamp),
    releaseDate: preferIncomingDate
      ? (incoming.releaseDate || existing.releaseDate)
      : (existing.releaseDate || incoming.releaseDate),
    uploadDate: preferIncomingDate
      ? (incoming.uploadDate || existing.uploadDate)
      : (existing.uploadDate || incoming.uploadDate),
    publishedAt: preferIncomingDate
      ? (incoming.publishedAt || existing.publishedAt)
      : (existing.publishedAt || incoming.publishedAt),
    explicit: Boolean(existing.explicit || existing.isExplicit || incoming.explicit || incoming.isExplicit),
    isExplicit: Boolean(existing.explicit || existing.isExplicit || incoming.explicit || incoming.isExplicit),
  };
}

const COMPILATION_NOISE_RE =
  /\b(?:terbaru|koplo|dangdut|full\s*album|megamix|nonstop|compilation|playlist\s*mix|1\s*hour|2\s*hour|full\s*concert|podcast|interview|reaction)\b/i;

function isValidArtistTrack(track: Track, targetName: string, resolvedAlias?: string): boolean {
  const matched =
    matchesArtist(track, targetName) ||
    Boolean(resolvedAlias && resolvedAlias.trim() && matchesArtist(track, resolvedAlias));
  if (!matched) return false;
  if (typeof track.durationSec === "number" && track.durationSec > 660) return false;
  const combinedTitle = `${track.title || ""} ${track.titleFa || ""}`;
  if (COMPILATION_NOISE_RE.test(combinedTitle)) return false;
  return true;
}

function matchesArtist(track: Track, targetName: string): boolean {
  const cleanTarget = canonicalizeArtistString(targetName);
  const targetSkel = toPhoneticSkeleton(targetName);
  if (!cleanTarget && !targetSkel) return false;

  const targetIsLatinOnly = /^[a-z0-9\s._-]+$/i.test(cleanTarget);
  const escapeReg = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wholeWordRegex =
    cleanTarget.length >= 2 ? new RegExp(`(?:^|\\s)${escapeReg(cleanTarget)}(?:\\s|$)`, "i") : null;

  const candidates = [track.artistName, track.artistNameFa].filter(Boolean);
  for (const candidate of candidates) {
    const cleanCand = canonicalizeArtistString(candidate);
    if (!cleanCand) continue;
    if (cleanCand === cleanTarget) {
      return true;
    }

    // Split multi-artist credits cleanly ("CAPE, JXNDRO, Sayfalse", "Artist - Topic", "A & B")
    const strippedChannel = cleanCand.replace(/\s*-\s*topic$/i, "").replace(/\s+vevo$/i, "").trim();
    const creditParts = strippedChannel
      .split(/[,،&×]|\s+(?:feat\.?|ft\.?|featuring|with|x|و)\s+/i)
      .map((p) => canonicalizeArtistString(p))
      .filter(Boolean);

    if (creditParts.some((part) => part === cleanTarget)) {
      return true;
    }
    if (cleanTarget.includes(" ") && cleanTarget.length >= 4 && wholeWordRegex && wholeWordRegex.test(strippedChannel)) {
      return true;
    }

    // Only apply vowel-dropped phonetic matching across Persian/Arabic <-> Latin boundaries,
    // never to equate unrelated short Latin names (e.g. "KPO" vs "CAPE").
    const candIsLatinOnly = /^[a-z0-9\s._-]+$/i.test(cleanCand);
    if (targetSkel.length >= 3 && (!targetIsLatinOnly || !candIsLatinOnly)) {
      if (creditParts.some((part) => toPhoneticSkeleton(part) === targetSkel)) {
        return true;
      }
    }
  }
  return false;
}

const FOLLOWED_ARTISTS_KEY = "soundify:followed_artists";
const FOLLOWED_ARTISTS_EVENT = "soundify:followed-artists-change";
const EMPTY_FOLLOWED_SNAPSHOT = "[]";

function subscribeFollowedArtists(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => onChange();
  window.addEventListener("storage", handler);
  window.addEventListener(FOLLOWED_ARTISTS_EVENT, handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener(FOLLOWED_ARTISTS_EVENT, handler);
  };
}

function getFollowedArtistsSnapshot(): string {
  try {
    return window.localStorage.getItem(FOLLOWED_ARTISTS_KEY) || EMPTY_FOLLOWED_SNAPSHOT;
  } catch {
    return EMPTY_FOLLOWED_SNAPSHOT;
  }
}

const ARTIST_CATALOG_CACHE_MAX = 40;
const ARTIST_CATALOG_CACHE_TTL_MS = 30 * 60 * 1000;
const artistCatalogCache = new Map<
  string,
  { tracks: Track[]; profile: ArtistProfileResult | null; cachedAt: number }
>();

function readArtistCatalogCache(artistName: string | null | undefined) {
  if (!artistName) return null;
  const key = canonicalizeArtistString(artistName);
  if (!key) return null;
  const hit = artistCatalogCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.cachedAt > ARTIST_CATALOG_CACHE_TTL_MS) {
    artistCatalogCache.delete(key);
    return null;
  }
  return hit;
}

function writeArtistCatalogCache(
  artistName: string,
  tracks: Track[],
  profile: ArtistProfileResult | null,
) {
  const key = canonicalizeArtistString(artistName);
  if (!key || tracks.length === 0) return;
  if (artistCatalogCache.has(key)) {
    artistCatalogCache.delete(key);
  } else if (artistCatalogCache.size >= ARTIST_CATALOG_CACHE_MAX) {
    const oldest = artistCatalogCache.keys().next().value;
    if (oldest !== undefined) artistCatalogCache.delete(oldest);
  }
  artistCatalogCache.set(key, {
    tracks: tracks.slice(0, 60),
    profile,
    cachedAt: Date.now(),
  });
}

function fetchFastArtistTracks(
  url: string,
  mapper: (json: unknown) => Track[],
  timeoutMs = 1800,
): Promise<Track[]> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { signal: controller.signal })
    .then((r) => (r.ok ? r.json() : null))
    .then((json) => (json ? mapper(json) : []))
    .catch(() => [] as Track[])
    .finally(() => window.clearTimeout(timer));
}

export function LiquidGlassArtistSheet({ artistName, seedTrack, onClose }: LiquidGlassArtistSheetProps) {
  const { lang, pickText, t, formatNum } = useI18n();
  const { currentTrack, isPlaying, playTrack, togglePlay, setExpanded } = usePlayer();
  const { downloadedTracks } = useDownloadedTracks();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const backdropParallaxRef = useRef<HTMLDivElement>(null);
  const pullStartYRef = useRef<number | null>(null);
  const collectionTracksCacheRef = useRef<Map<string, Track[]>>(new Map());

  const initialCacheEntry = readArtistCatalogCache(artistName);
  const initialProfileHit =
    initialCacheEntry?.profile ||
    (artistName ? getCachedArtistProfileSync(artistName, seedTrack?.title) : null);

  const [prevArtist, setPrevArtist] = useState<string | null>(artistName);
  const [remoteTracks, setRemoteTracks] = useState<Track[]>(() => initialCacheEntry?.tracks ?? []);
  const [loadingRemote, setLoadingRemote] = useState<boolean>(
    () => Boolean(artistName) && !initialCacheEntry?.tracks?.length,
  );
  const [artistProfile, setArtistProfile] = useState<ArtistProfileResult | null>(
    () => initialProfileHit,
  );
  const [profileLoading, setProfileLoading] = useState<boolean>(
    () => Boolean(artistName) && !initialProfileHit,
  );
  const [heroPhotoFailed, setHeroPhotoFailed] = useState(false);
  const [selectedCollection, setSelectedCollection] = useState<SelectedCollectionState | null>(null);
  const [discographyTab, setDiscographyTab] = useState<DiscographyTab>("all");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [overscrollY, setOverscrollY] = useState(0);
  const [isOverscrolling, setIsOverscrolling] = useState(false);
  const [motionReady, setMotionReady] = useState(false);
  const [visibleTrackLimit, setVisibleTrackLimit] = useState(10);
  const [prevLimitResetKey, setPrevLimitResetKey] = useState("");
  const loadMoreTracksSentinelRef = useRef<HTMLDivElement>(null);

  const followedRaw = useSyncExternalStore(
    subscribeFollowedArtists,
    getFollowedArtistsSnapshot,
    () => EMPTY_FOLLOWED_SNAPSHOT,
  );
  const followedArtists = useMemo(() => {
    try {
      const parsed = JSON.parse(followedRaw);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
    } catch {
      return [] as string[];
    }
  }, [followedRaw]);

  const normalizedArtistKey = artistName ? canonicalizeArtistString(artistName) : "";
  const isFollowed = Boolean(normalizedArtistKey && followedArtists.includes(normalizedArtistKey));

  const handleToggleFollow = () => {
    if (!normalizedArtistKey) return;
    void triggerHapticFeedback("selection");
    const next = followedArtists.includes(normalizedArtistKey)
      ? followedArtists.filter((item) => item !== normalizedArtistKey)
      : [...followedArtists, normalizedArtistKey];
    try {
      window.localStorage.setItem(FOLLOWED_ARTISTS_KEY, JSON.stringify(next));
      window.dispatchEvent(new Event(FOLLOWED_ARTISTS_EVENT));
    } catch {}
  };

  if (artistName !== prevArtist) {
    setPrevArtist(artistName);
    const cacheHit = readArtistCatalogCache(artistName);
    const profileHit =
      cacheHit?.profile ||
      (artistName ? getCachedArtistProfileSync(artistName, seedTrack?.title) : null);
    setRemoteTracks(cacheHit?.tracks ?? []);
    setArtistProfile(profileHit);
    setHeroPhotoFailed(false);
    setSelectedCollection(null);
    setDiscographyTab("all");
    setSourceFilter("all");
    setActionMenuOpen(false);
    setOverscrollY(0);
    setMotionReady(false);
    setVisibleTrackLimit(10);
    setLoadingRemote(Boolean(artistName) && !cacheHit?.tracks?.length);
    setProfileLoading(Boolean(artistName) && !profileHit);
  }

  const isOpen = Boolean(artistName && artistName.trim().length > 0);

  // Delay hero HLS motion video slightly so initial hero & track covers get full bandwidth first
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(() => setMotionReady(true), 650);
    return () => {
      window.clearTimeout(timer);
      setMotionReady(false);
    };
  }, [isOpen, artistName]);

  const limitResetKey = `${artistName ?? ""}|${sourceFilter}|${selectedCollection?.id ?? ""}`;
  if (limitResetKey !== prevLimitResetKey) {
    setPrevLimitResetKey(limitResetKey);
    if (visibleTrackLimit !== 10) {
      setVisibleTrackLimit(10);
    }
  }

  // Expand initial above-the-fold row slice (10 -> 30) right after the slide-in completes
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(() => {
      React.startTransition(() => {
        setVisibleTrackLimit((prev) => (prev < 30 ? 30 : prev));
      });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [isOpen, limitResetKey]);

  useLayoutEffect(() => {
    const dlg = dialogRef.current;
    if (!isOpen || !dlg) return;
    if (!dlg.open) {
      try {
        dlg.showModal();
      } catch {
        dlg.setAttribute("open", "");
      }
      try {
        dlg.focus({ preventScroll: true });
      } catch {}
    }
    return () => {
      if (dlg.open) {
        try {
          dlg.close();
        } catch {}
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    return registerBackButtonHandler(() => {
      if (actionMenuOpen) {
        setActionMenuOpen(false);
        return true;
      }
      if (selectedCollection) {
        setSelectedCollection(null);
        return true;
      }
      onClose();
      return true;
    });
  }, [isOpen, actionMenuOpen, selectedCollection, onClose]);

  useEffect(() => {
    if (!artistName) return;
    let active = true;
    let secondaryTimer: number | null = null;
    let startRaf = 0;

    const loadVerifiedArtistCatalog = async () => {
      try {
        const knownTitles = seedTrack?.title?.trim() ? [seedTrack.title.trim()] : [];
        const seedTitleClean = seedTrack ? pickText(seedTrack.title, seedTrack.titleFa)?.trim() : "";
        const seedAlbumClean = seedTrack ? pickText(seedTrack.album, seedTrack.albumFa)?.trim() : "";
        setArtistLookupSeed(
          artistName,
          seedTitleClean || seedAlbumClean || seedTrack?.id
            ? { title: seedTitleClean, album: seedAlbumClean, trackId: seedTrack?.id }
            : null,
        );

        let resolvedAliasName = "";
        let latestProfile: ArtistProfileResult | null = null;
        const isAmbiguousSingleToken =
          !canonicalizeArtistString(artistName).includes(" ") &&
          canonicalizeArtistString(artistName).length <= 7;
        const mergeTracksIncremental = (incoming: Track[], aliasOverride?: string) => {
          if (!active || incoming.length === 0) return;
          const alias = aliasOverride ?? resolvedAliasName;
          const validIncoming = incoming.filter((tr) => isValidArtistTrack(tr, artistName, alias));
          if (validIncoming.length === 0) return;
          setLoadingRemote(false);
          React.startTransition(() => {
            setRemoteTracks((prev) => {
              const next = [...prev];
              for (const item of validIncoming) {
                const existingIdx = next.findIndex((existing) => existing.id === item.id);
                if (existingIdx >= 0) {
                  next[existingIdx] = mergeTrackMetadata(next[existingIdx], item);
                } else {
                  next.push(item);
                }
              }
              writeArtistCatalogCache(artistName, next, latestProfile);
              return next;
            });
          });
        };

        // 0. Sub-second direct race (iTunes Search + Deezer track search, 1800ms AbortController)
        const encodedArtist = encodeURIComponent(artistName.trim());
        const fastItunesPromise = fetchFastArtistTracks(
          `https://itunes.apple.com/search?term=${encodedArtist}&entity=song&limit=20`,
          (raw) => {
            const items = (raw as { results?: Array<Record<string, unknown>> })?.results;
            if (!Array.isArray(items)) return [];
            return items
              .filter((r) => Boolean(r?.trackId && r?.trackName && r?.artistName))
              .map((r) => {
                const artRaw = String(r.artworkUrl100 || "");
                const coverUrl = artRaw ? artRaw.replace("100x100bb", "600x600bb") : "";
                return {
                  id: `ext-spotify-am-${String(r.trackId)}`,
                  title: String(r.trackName),
                  titleFa: String(r.trackName),
                  artistId: `am-${String(r.artistId || "")}`,
                  artistName: String(r.artistName),
                  artistNameFa: String(r.artistName),
                  artistAvatarColor: "#1DB954",
                  album: String(r.collectionName || "Single"),
                  albumFa: String(r.collectionName || "Single"),
                  genre: String(r.primaryGenreName || "Music"),
                  mood: "All",
                  durationSec: Math.max(0, Math.round(Number(r.trackTimeMillis || 0) / 1000)),
                  coverUrl,
                  audioUrl: "",
                  waveform: [],
                  accentColor: "#6366f1",
                  hasLyrics: false,
                  lyricsSource: "none",
                  likesCount: 0,
                  repostsCount: 0,
                  playsCount: 0,
                  likedByMe: false,
                  repostedByMe: false,
                  createdAt: String(r.releaseDate || new Date().toISOString()),
                  releaseDate: r.releaseDate ? String(r.releaseDate).slice(0, 10) : undefined,
                  explicit: r.trackExplicitness === "explicit",
                  isExplicit: r.trackExplicitness === "explicit",
                  source: "spotify" as const,
                };
              });
          },
          1800,
        ).then((tracks) => {
          mergeTracksIncremental(tracks);
          return tracks;
        });

        const fastDeezerPromise = isYouTubeDirectAvailable()
          ? Promise.resolve([] as Track[])
          : fetchFastArtistTracks(
              `https://api.deezer.com/search/track?q=artist:%22${encodedArtist}%22&limit=20`,
              (raw) => {
                const items = (raw as { data?: Array<Record<string, unknown>> })?.data;
                if (!Array.isArray(items)) return [];
                return items
                  .filter((r) => Boolean(r?.id && r?.title))
                  .map((r) => {
                    const art = (r.artist as Record<string, unknown>) || {};
                    const alb = (r.album as Record<string, unknown>) || {};
                    return {
                      id: `ext-spotify-dz-${String(r.id)}`,
                      title: String(r.title),
                      titleFa: String(r.title),
                      artistId: `dz-${String(art.id || "")}`,
                      artistName: String(art.name || artistName),
                      artistNameFa: String(art.name || artistName),
                      artistAvatarColor: "#1DB954",
                      album: String(alb.title || "Single"),
                      albumFa: String(alb.title || "Single"),
                      genre: "Music",
                      mood: "All",
                      durationSec: Math.max(0, Number(r.duration || 0)),
                      coverUrl: String(alb.cover_big || alb.cover_medium || alb.cover || ""),
                      audioUrl: "",
                      waveform: [],
                      accentColor: "#6366f1",
                      hasLyrics: false,
                      lyricsSource: "none",
                      likesCount: 0,
                      repostsCount: 0,
                      playsCount: 0,
                      likedByMe: false,
                      repostedByMe: false,
                      createdAt: new Date().toISOString(),
                      explicit: Boolean(r.explicit_lyrics),
                      isExplicit: Boolean(r.explicit_lyrics),
                      source: "spotify" as const,
                    };
                  });
              },
              1800,
            ).then((tracks) => {
              mergeTracksIncremental(tracks);
              return tracks;
            });

        // 1. Fetch fast local server catalog + native YouTube artist tracks immediately in parallel
        const localPromise = api.getTracks({ q: artistName, limit: 32 }).then((res) => {
          if (active && Array.isArray(res?.tracks) && res.tracks.length > 0) {
            mergeTracksIncremental(res.tracks);
          }
          return res;
        });

        const ytImmediatePromise = searchYouTubeArtistTracks(artistName, 30).then((ytList) => {
          if (active && Array.isArray(ytList)) {
            mergeTracksIncremental(ytList);
          }
          return ytList;
        });

        // 2. Run global profile lookup in parallel with bounded timeout matching native 3.0s deadline
        const profilePromise = Promise.race([
          lookupArtistProfile(artistName).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3400)),
        ]).then((profile) => {
          if (!active) return null;
          if (profile) {
            latestProfile = profile;
            if (profile.artistName?.trim()) {
              resolvedAliasName = profile.artistName.trim();
            }
            setArtistProfile(profile);
            if (Array.isArray(profile.tracks) && profile.tracks.length > 0) {
              mergeTracksIncremental(profile.tracks, resolvedAliasName);
            }
          }
          setProfileLoading(false);
          return profile;
        });

        // 3. Defer heavier secondary JNI/external platform searches by 160ms so the opening
        // slide-in completes cleanly with zero frame drops.
        const secondaryPromise = new Promise<{
          scArtistDirect: Awaited<ReturnType<typeof searchSoundCloudArtistTracks>> | null;
        }>((resolve) => {
          secondaryTimer = window.setTimeout(() => {
            secondaryTimer = null;
            if (!active) {
              resolve({ scArtistDirect: null });
              return;
            }
            const spPromise = api.searchExternal(artistName, "spotify", 24).then((sp) => {
              if (active && Array.isArray(sp?.results)) {
                mergeTracksIncremental(sp.results);
              }
              return sp;
            });
            const scPromise = searchSoundCloudArtistTracks(artistName, knownTitles, 24).then((scRes) => {
              if (active && scRes?.verifiedCreator && Array.isArray(scRes.tracks)) {
                mergeTracksIncremental(scRes.tracks);
              }
              return scRes;
            });
            void Promise.allSettled([spPromise, scPromise]).then(([, scRes]) => {
              resolve({
                scArtistDirect: scRes.status === "fulfilled" ? scRes.value : null,
              });
            });
          }, 160);
        });

        const [profileRes, , , , ytRes, secRes] = await Promise.allSettled([
          profilePromise,
          localPromise,
          fastItunesPromise,
          fastDeezerPromise,
          ytImmediatePromise,
          secondaryPromise,
        ]);
        if (!active) return;

        // Only run web fallback if native plugin wasn't available at all
        const profileData = profileRes.status === "fulfilled" ? profileRes.value : null;
        if (
          profileData &&
          isAmbiguousSingleToken &&
          Boolean(seedTitleClean) &&
          Array.isArray(profileData.tracks) &&
          profileData.tracks.length >= 2
        ) {
          const verifiedTitleSet = new Set(
            [
              seedTitleClean,
              ...profileData.tracks.map((t) => t.title || ""),
              ...(Array.isArray(profileData.albums) ? profileData.albums.map((a) => a.title || "") : []),
            ]
              .map((s) => canonicalizeArtistString(s))
              .filter(Boolean),
          );
          const profileSpecificName = canonicalizeArtistString(profileData.artistName || "");
          const origArtistCanon = canonicalizeArtistString(artistName);
          const profileIsMoreSpecific =
            Boolean(profileSpecificName) &&
            profileSpecificName !== origArtistCanon &&
            profileSpecificName.includes(" ");

          setRemoteTracks((prev) =>
            prev.filter((tr) => {
              if (tr.id?.startsWith("ext-spotify-am-") || tr.id?.startsWith("ext-spotify-dz-")) {
                return true;
              }
              if (seedTrack && (tr.id === seedTrack.id || areTracksSameIdentity(tr, seedTrack))) {
                return true;
              }
              const trArtCanon = canonicalizeArtistString(tr.artistName || "");
              if (profileIsMoreSpecific && trArtCanon.includes(profileSpecificName)) {
                return true;
              }
              const titleCanon = canonicalizeArtistString(pickText(tr.title, tr.titleFa) || "");
              if (!titleCanon) return false;
              for (const vt of verifiedTitleSet) {
                if (titleCanon === vt || titleCanon.includes(vt) || vt.includes(titleCanon)) {
                  return true;
                }
              }
              return false;
            }),
          );
        }
        const enrichedKnown = Array.from(
          new Set([
            ...knownTitles,
            ...(Array.isArray(profileData?.tracks) ? profileData.tracks.map((t) => t.title) : []),
          ].filter(Boolean)),
        );

        const nativeYtTracks = ytRes.status === "fulfilled" ? ytRes.value : null;
        if (nativeYtTracks === null) {
          const ytFallback = await api.searchExternal(`${artistName} - Topic`, "youtube", 16).catch(() => null);
          if (active && ytFallback?.results) {
            mergeTracksIncremental(ytFallback.results);
          }
        }

        const nativeScResult = secRes.status === "fulfilled" ? secRes.value.scArtistDirect : null;
        if (nativeScResult === null && enrichedKnown.length > 0) {
          const scFallback = await api.searchExternal(artistName, "soundcloud", 16).catch(() => null);
          if (active && scFallback?.results) {
            const normKnown = enrichedKnown.map((kt) => canonicalizeArtistString(kt));
            const verifiedFallback = scFallback.results.filter((tr) => {
              const normT = canonicalizeArtistString(tr.title || "");
              return normKnown.some((kt) => normT === kt || normT.includes(kt) || kt.includes(normT));
            });
            mergeTracksIncremental(verifiedFallback);
          }
        }
      } finally {
        if (active) {
          setProfileLoading(false);
          setLoadingRemote(false);
        }
      }
    };

    startRaf = window.requestAnimationFrame(() => {
      if (active) void loadVerifiedArtistCatalog();
    });

    return () => {
      active = false;
      window.cancelAnimationFrame(startRaf);
      if (secondaryTimer !== null) window.clearTimeout(secondaryTimer);
    };
  }, [artistName, seedTrack, pickText]);

  const resolvedArtistAlias = artistProfile?.artistName?.trim() || "";
  const verifiedDisambigTitles = useMemo(() => {
    const cleanTarget = canonicalizeArtistString(artistName || "");
    const seedTitleClean = seedTrack ? pickText(seedTrack.title, seedTrack.titleFa)?.trim() : "";
    const isAmbiguousSingleToken =
      Boolean(cleanTarget) && !cleanTarget.includes(" ") && cleanTarget.length <= 7;
    if (
      !isAmbiguousSingleToken ||
      !seedTitleClean ||
      !artistProfile?.tracks ||
      artistProfile.tracks.length < 2
    ) {
      return null;
    }
    const titleSet = new Set(
      [
        seedTitleClean,
        ...artistProfile.tracks.map((t) => t.title || ""),
        ...(Array.isArray(artistProfile.albums) ? artistProfile.albums.map((a) => a.title || "") : []),
      ]
        .map((s) => canonicalizeArtistString(s))
        .filter(Boolean),
    );
    const profileSpecificName = canonicalizeArtistString(artistProfile.artistName || "");
    const profileIsMoreSpecific =
      Boolean(profileSpecificName) &&
      profileSpecificName !== cleanTarget &&
      profileSpecificName.includes(" ");
    return { titleSet, profileSpecificName, profileIsMoreSpecific };
  }, [artistName, artistProfile, pickText, seedTrack]);

  // Deterministic, playback-independent discography pool sorted newest release first.
  // Never injects `currentTrack` or `queue` so tapping track #20 never jumps it to #1.
  const artistTracks = useMemo(() => {
    if (!artistName) return [] as Track[];
    const matchesDisambigPool = (tr: Track): boolean => {
      if (!verifiedDisambigTitles) return true;
      if (tr.id?.startsWith("ext-spotify-am-") || tr.id?.startsWith("ext-spotify-dz-")) return true;
      if (seedTrack && (tr.id === seedTrack.id || areTracksSameIdentity(tr, seedTrack))) return true;
      const trArtCanon = canonicalizeArtistString(tr.artistName || "");
      if (
        verifiedDisambigTitles.profileIsMoreSpecific &&
        trArtCanon.includes(verifiedDisambigTitles.profileSpecificName)
      ) {
        return true;
      }
      const titleCanon = canonicalizeArtistString(pickText(tr.title, tr.titleFa) || "");
      if (!titleCanon) return false;
      for (const vt of verifiedDisambigTitles.titleSet) {
        if (titleCanon === vt || titleCanon.includes(vt) || vt.includes(titleCanon)) return true;
      }
      return false;
    };

    const pool: Track[] = [];
    for (const rt of remoteTracks) {
      if (matchesDisambigPool(rt)) pool.push(rt);
    }
    for (const d of downloadedTracks) {
      if (isValidArtistTrack(d.track, artistName, resolvedArtistAlias) && matchesDisambigPool(d.track)) {
        pool.push(d.track);
      }
    }
    for (const cached of getCachedCatalogTracks() ?? []) {
      if (isValidArtistTrack(cached, artistName, resolvedArtistAlias) && matchesDisambigPool(cached)) {
        pool.push(cached);
      }
    }
    for (const ext of getAllCachedConnectedTracks().tracks) {
      if (isValidArtistTrack(ext, artistName, resolvedArtistAlias) && matchesDisambigPool(ext)) {
        pool.push(ext);
      }
    }
    for (const fb of FALLBACK_TRACKS) {
      if (isValidArtistTrack(fb, artistName, resolvedArtistAlias) && matchesDisambigPool(fb)) {
        pool.push(fb);
      }
    }
    externalTracksCache.forEach((tr) => {
      if (isValidArtistTrack(tr, artistName, resolvedArtistAlias) && matchesDisambigPool(tr)) {
        pool.push(tr);
      }
    });
    if (seedTrack && isValidArtistTrack(seedTrack, artistName, resolvedArtistAlias)) {
      pool.push(seedTrack);
    }

    // O(1) dedup via ID + normalized title|artist identity maps (eliminates O(N²) Frame-0 lag)
    const deduped: Track[] = [];
    const idIndexMap = new Map<string, number>();
    const identityIndexMap = new Map<string, number>();
    for (const item of pool) {
      const idKey = item.id || "";
      const normTitle = canonicalizeArtistString(item.title || item.titleFa || "");
      const normArt = canonicalizeArtistString(item.artistName || item.artistNameFa || "");
      const identityKey = normTitle ? `${normTitle}|${normArt}` : "";
      let existingIdx = idKey && idIndexMap.has(idKey) ? idIndexMap.get(idKey)! : -1;
      if (existingIdx < 0 && identityKey && identityIndexMap.has(identityKey)) {
        const candIdx = identityIndexMap.get(identityKey)!;
        if (areTracksSameIdentity(deduped[candIdx], item)) {
          existingIdx = candIdx;
        }
      }
      if (existingIdx >= 0) {
        deduped[existingIdx] = mergeTrackMetadata(deduped[existingIdx], item);
      } else {
        const nextIdx = deduped.length;
        deduped.push(item);
        if (idKey) idIndexMap.set(idKey, nextIdx);
        if (identityKey && !identityIndexMap.has(identityKey)) identityIndexMap.set(identityKey, nextIdx);
      }
    }

    // Enrich undated tracks from official album release dates before newest-first sorting
    const albumDateMap = new Map<string, string>();
    for (const alb of artistProfile?.albums ?? []) {
      const ak = canonicalizeArtistString(alb.title || "");
      const rd = (alb.releaseDate || "").trim();
      if (ak && rd && !albumDateMap.has(ak)) albumDateMap.set(ak, rd);
    }
    const enrichedDeduped = deduped.map((tr) => {
      if (extractTrackReleaseInfo(tr).source === "metadata") return tr;
      const ak = canonicalizeArtistString(tr.album || tr.albumFa || "");
      const rd = ak ? albumDateMap.get(ak) : undefined;
      return rd ? { ...tr, releaseDate: rd } : tr;
    });

    return sortExternalTracksByReleaseDate(enrichedDeduped);
  }, [artistName, artistProfile?.albums, downloadedTracks, pickText, remoteTracks, resolvedArtistAlias, seedTrack, verifiedDisambigTitles]);

  const sourceCounts = useMemo(() => {
    const counts = { spotify: 0, youtube: 0, soundcloud: 0 };
    for (const tr of artistTracks) {
      const bucket = resolveTrackSourceBucket(tr);
      if (bucket === "spotify" || bucket === "youtube" || bucket === "soundcloud") {
        counts[bucket] += 1;
      }
    }
    return counts;
  }, [artistTracks]);

  const localAlbums = useMemo(() => {
    const map = new Map<string, { name: string; coverTrack: Track; tracks: Track[] }>();
    for (const tr of artistTracks) {
      const alb = pickText(tr.album, tr.albumFa)?.trim();
      if (!alb || isGenericAlbumLabel(alb)) continue;
      const existing = map.get(alb);
      if (existing) {
        existing.tracks.push(tr);
      } else {
        map.set(alb, { name: alb, coverTrack: tr, tracks: [tr] });
      }
    }
    return Array.from(map.values());
  }, [artistTracks, pickText]);

  const officialReleases = useMemo(() => {
    const seen = new Set<string>();
    const normalizeReleaseKey = (raw: string) =>
      canonicalizeArtistString(
        (raw || "").replace(/\s*[-–—]\s*(?:single|ep|deluxe(?:\s+edition)?|expanded(?:\s+edition)?)\s*$/i, "").trim(),
      ) || raw.toLowerCase();
    const combined: Array<{
      kind: "album" | "local-album";
      id: string;
      title: string;
      coverUrl: string;
      releaseDate?: string;
      recordType?: string;
      coverTrack?: Track;
      localTracks?: Track[];
    }> = [];

    for (const alb of artistProfile?.albums ?? ([] as ArtistReleaseItem[])) {
      const norm = normalizeReleaseKey(alb.title);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      combined.push({
        kind: "album",
        id: alb.id,
        title: alb.title,
        coverUrl: alb.coverUrl,
        releaseDate: alb.releaseDate,
        recordType: alb.recordType,
      });
    }

    for (const local of localAlbums) {
      const norm = normalizeReleaseKey(local.name);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      combined.push({
        kind: "local-album",
        id: `local:${local.name}`,
        title: local.name,
        coverUrl: local.coverTrack.coverUrl,
        releaseDate: local.coverTrack.releaseDate,
        coverTrack: local.coverTrack,
        localTracks: local.tracks,
      });
    }

    combined.sort((a, b) => {
      const da = (a.releaseDate || "").trim();
      const db = (b.releaseDate || "").trim();
      if (da && db && da !== db) return db.localeCompare(da);
      if (db && !da) return 1;
      if (da && !db) return -1;
      return 0;
    });
    return combined;
  }, [artistProfile?.albums, localAlbums]);

  const { albums: artistAlbums, singles: artistSingles } = useMemo(
    () => splitArtistDiscography(officialReleases),
    [officialReleases],
  );

  const visibleReleases = useMemo(() => {
    if (discographyTab === "albums") return artistAlbums;
    if (discographyTab === "singles") return artistSingles;
    return officialReleases;
  }, [artistAlbums, artistSingles, discographyTab, officialReleases]);

  const artistPlaylists = useMemo(() => {
    if (!artistName) return [] as ArtistPlaylistItem[];
    const list: ArtistPlaylistItem[] = [];
    if (artistTracks.length >= 2) {
      list.push({
        id: "__this-is__",
        title: `This Is ${artistName}`,
        coverUrl: artistProfile?.heroImageUrl || artistTracks[0]?.coverUrl || "",
        trackCount: artistTracks.length,
        creator: lang === "fa" ? "اسپاتیفای · یوتیوب · ساندکلود" : "Spotify · YouTube · SoundCloud",
        source: "spotify-mix",
      });
    }
    for (const pl of artistProfile?.playlists ?? []) {
      list.push(pl);
    }
    return list;
  }, [artistName, artistProfile?.heroImageUrl, artistProfile?.playlists, artistTracks, lang]);

  const displayedTracks = useMemo(() => {
    if (selectedCollection) {
      return selectedCollection.tracks;
    }
    if (sourceFilter === "all") {
      return artistTracks;
    }
    return artistTracks.filter((tr) => resolveTrackSourceBucket(tr) === sourceFilter);
  }, [artistTracks, selectedCollection, sourceFilter]);

  const visibleDisplayedTracks = useMemo(
    () => displayedTracks.slice(0, visibleTrackLimit),
    [displayedTracks, visibleTrackLimit],
  );
  const hasMoreTracksToRender = displayedTracks.length > visibleDisplayedTracks.length;

  useEffect(() => {
    if (!isOpen || !hasMoreTracksToRender) return;
    const el = loadMoreTracksSentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleTrackLimit((prev) => prev + 30);
        }
      },
      { root: scrollRef.current, rootMargin: "240px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isOpen, hasMoreTracksToRender]);

  if (!isOpen || !artistName) return null;

  const realArtistPortrait = !heroPhotoFailed ? artistProfile?.heroImageUrl || "" : "";
  const resolvedTitleArtist = seedTrack ? extractTrueArtist(seedTrack) : null;
  const preferredCanonicalName =
    resolvedArtistAlias &&
    resolvedArtistAlias.toLowerCase() !== artistName.trim().toLowerCase() &&
    canonicalizeArtistString(resolvedArtistAlias).includes(" ")
      ? resolvedArtistAlias
      : artistName;
  const displayArtistName =
    preferredCanonicalName &&
    !isAggregatorOrGenericChannel(preferredCanonicalName) &&
    !PORTAL_WATERMARK_REGEX.test(preferredCanonicalName)
      ? preferredCanonicalName
      : (resolvedTitleArtist?.displayName && !isAggregatorOrGenericChannel(resolvedTitleArtist.displayName)
          ? resolvedTitleArtist.displayName
          : lang === "fa"
            ? "هنرمند"
            : "Artist");
  const heroTrack = artistTracks[0] || seedTrack || null;
  const totalSec = artistTracks.reduce((acc, tr) => acc + (tr.durationSec || 0), 0);
  const totalMin = Math.max(0, Math.round(totalSec / 60));
  const isPlayingArtist =
    Boolean(currentTrack && isPlaying && displayedTracks.some((tr) => areTracksSameIdentity(tr, currentTrack)));

  const openCollection = async (opts: {
    kind: "album" | "playlist" | "local-album";
    id: string;
    title: string;
    coverUrl?: string;
    releaseDate?: string;
    recordType?: string;
    localTracks?: Track[];
  }) => {
    void triggerHapticFeedback("selection");

    if (opts.id === "__this-is__") {
      setSelectedCollection(null);
      setSourceFilter("all");
      if (artistTracks.length > 0) {
        playTrack(artistTracks[0], artistTracks, 0, true, `artist:${artistName}`);
      }
      return;
    }

    if (selectedCollection && selectedCollection.kind === opts.kind && selectedCollection.id === opts.id) {
      setSelectedCollection(null);
      return;
    }

    if (opts.kind === "local-album") {
      setSelectedCollection({
        kind: "local-album",
        id: opts.id,
        title: opts.title,
        coverUrl: opts.coverUrl,
        releaseDate: opts.releaseDate,
        recordType: opts.recordType,
        tracks: sortExternalTracksByReleaseDate(opts.localTracks || []),
        loading: false,
      });
      return;
    }

    const cacheKey = `${opts.kind}:${opts.id}`;
    const cached = collectionTracksCacheRef.current.get(cacheKey);
    if (cached && cached.length > 0) {
      setSelectedCollection({
        kind: opts.kind,
        id: opts.id,
        title: opts.title,
        coverUrl: opts.coverUrl,
        releaseDate: opts.releaseDate,
        recordType: opts.recordType,
        tracks: cached,
        loading: false,
      });
      return;
    }

    setSelectedCollection({
      kind: opts.kind,
      id: opts.id,
      title: opts.title,
      coverUrl: opts.coverUrl,
      releaseDate: opts.releaseDate,
      recordType: opts.recordType,
      tracks: [],
      loading: true,
    });

    const fetched = await fetchArtistCollectionTracks({
      type: opts.kind,
      id: opts.id,
      artistName,
      albumTitle: opts.title,
      coverUrl: opts.coverUrl,
      releaseDate: opts.releaseDate,
    });
    const sortedFetched = opts.kind === "album" ? fetched : sortExternalTracksByReleaseDate(fetched);
    if (sortedFetched.length > 0) {
      collectionTracksCacheRef.current.set(cacheKey, sortedFetched);
    }
    setSelectedCollection((prev) => {
      if (!prev || prev.kind !== opts.kind || prev.id !== opts.id) return prev;
      return {
        ...prev,
        tracks: sortedFetched,
        loading: false,
      };
    });
  };

  const handlePlayAll = (shuffleMode = false) => {
    if (displayedTracks.length === 0) return;
    void triggerHapticFeedback("playPause");
    if (!shuffleMode && isPlayingArtist && currentTrack && displayedTracks.some((t) => t.id === currentTrack.id)) {
      togglePlay();
      return;
    }
    const list = shuffleMode ? [...displayedTracks].sort(() => Math.random() - 0.5) : displayedTracks;
    playTrack(list[0], list, 0, true, `artist:${artistName}`);
  };

  const handleBackdropParallaxScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const backdrop = backdropParallaxRef.current;
    if (!backdrop) return;
    const st = Math.max(0, e.currentTarget.scrollTop);
    const offset = -Math.min(st * 0.55, 280);
    backdrop.style.transform = `translate3d(0, ${offset}px, 0)`;
  };

  const handleScrollTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    if ((scrollRef.current?.scrollTop ?? 0) <= 0) {
      pullStartYRef.current = e.touches[0].clientY;
    } else {
      pullStartYRef.current = null;
    }
  };

  const handleScrollTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const startY = pullStartYRef.current;
    if (startY === null || e.touches.length !== 1) return;
    const scroller = scrollRef.current;
    if (!scroller || scroller.scrollTop > 1) {
      pullStartYRef.current = null;
      return;
    }
    const dy = e.touches[0].clientY - startY;
    if (dy > 4) {
      setIsOverscrolling(true);
      setOverscrollY(rubberBand(dy, 520));
    } else if (overscrollY > 0) {
      setOverscrollY(0);
    }
  };

  const handleScrollTouchEnd = () => {
    pullStartYRef.current = null;
    setIsOverscrolling(false);
    if (overscrollY !== 0) setOverscrollY(0);
  };

  const formatTrackLabel = (count: number) =>
    lang === "fa"
      ? `${formatNum(count)} ${t("tracksCount")}`
      : `${formatNum(count)} ${count === 1 ? "track" : "tracks"}`;

  const topRelease = officialReleases[0] ?? null;

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-modal="true"
      aria-label={artistName}
      onCancel={(e) => {
        e.preventDefault();
        if (actionMenuOpen) {
          setActionMenuOpen(false);
          return;
        }
        if (selectedCollection) {
          setSelectedCollection(null);
          return;
        }
        onClose();
      }}
      className="fixed inset-0 z-[80] m-0 h-dvh w-screen max-w-none max-h-none border-0 p-0 bg-[#f4f4f6] dark:bg-[#09090b] text-slate-950 dark:text-white overflow-hidden flex flex-col sf-lg-artist-sheet-in outline-none focus:outline-none"
    >
      {/* Full-Bleed Edge-to-Edge Real Artist Profile Portrait Dissolving Smoothly into Stage Wash */}
      <div
        ref={backdropParallaxRef}
        className="sf-lg-artist-hero-mask pointer-events-none absolute inset-x-0 top-0 h-[56vh] min-h-[340px] max-h-[520px] will-change-transform [&>div]:!aspect-auto [&>div]:!bg-transparent"
        aria-hidden="true"
      >
        {realArtistPortrait ? (
          <img
            src={realArtistPortrait}
            alt=""
            referrerPolicy="no-referrer"
            loading="eager"
            fetchPriority="high"
            decoding="async"
            onError={() => setHeroPhotoFailed(true)}
            className="h-full w-full object-cover object-top scale-[1.03] saturate-115"
          />
        ) : profileLoading ? (
          <div className="h-full w-full bg-gradient-to-b from-slate-300/60 via-slate-200/30 to-transparent dark:from-white/10 dark:via-white/5 dark:to-transparent" />
        ) : heroTrack ? (
          <OptimizedTrackImage
            src={heroTrack.coverUrl}
            trackId={heroTrack.id}
            trackTitle={heroTrack.title}
            artistName={heroTrack.artistName}
            pageUrl={heroTrack.pageUrl}
            alt=""
            priority
            className="h-full w-full object-cover object-top scale-[1.03] saturate-125"
          />
        ) : (
          <div className="h-full w-full bg-gradient-to-b from-slate-300/60 via-slate-200/30 to-transparent dark:from-white/10 dark:via-white/5 dark:to-transparent" />
        )}
        <ArtistMotionHeaderOverlay
          artistName={artistName}
          active={isOpen && motionReady}
        />
        {/* Multi-stop smootherstep dissolve */}
        <div
          className="hidden dark:block absolute inset-0 z-[3]"
          style={{
            background:
              "linear-gradient(to bottom, rgba(9,9,11,0.34) 0%, rgba(9,9,11,0.06) 28%, rgba(9,9,11,0.38) 60%, rgba(9,9,11,0.84) 82%, #09090b 100%)",
          }}
        />
        <div
          className="block dark:hidden absolute inset-0 z-[3]"
          style={{
            background:
              "linear-gradient(to bottom, rgba(244,244,246,0.28) 0%, rgba(244,244,246,0.08) 28%, rgba(244,244,246,0.52) 60%, rgba(244,244,246,0.90) 82%, #f4f4f6 100%)",
          }}
        />
      </div>

      {/* Floating Frosted Top Controls Over Edge-to-Edge Artwork */}
      <header className="relative z-20 flex items-center justify-between px-4 pt-[max(0.85rem,calc(var(--sat,env(safe-area-inset-top,0px))+0.45rem))] pb-2">
        <button
          type="button"
          onClick={() => {
            void triggerHapticFeedback("selection");
            if (selectedCollection) {
              setSelectedCollection(null);
              return;
            }
            onClose();
          }}
          aria-label={lang === "fa" ? "بازگشت" : "Back"}
          className="sf-lg-pill-glass sf-lg-control-btn h-11 w-11 min-h-[44px] min-w-[44px] rounded-full inline-flex items-center justify-center text-slate-900 dark:text-white cursor-pointer outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40 dark:focus-visible:ring-white/45"
        >
          {lang === "fa" ? (
            <CaretRightIcon size={20} weight="bold" aria-hidden="true" />
          ) : (
            <CaretLeftIcon size={20} weight="bold" aria-hidden="true" />
          )}
        </button>

        <div className="sf-lg-pill-glass inline-flex items-center gap-1 rounded-full p-1">
          <button
            type="button"
            onClick={() => setActionMenuOpen((p) => !p)}
            aria-label="More actions"
            className="sf-lg-control-btn h-9 w-9 rounded-full inline-flex items-center justify-center text-slate-900 dark:text-white cursor-pointer"
          >
            <DotsThreeIcon size={20} weight="bold" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              setExpanded(true);
            }}
            aria-label={t("nowPlaying")}
            className="sf-lg-control-btn h-9 w-9 rounded-full inline-flex items-center justify-center text-slate-900 dark:text-white cursor-pointer"
          >
            <XIcon size={17} weight="bold" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div
        ref={scrollRef}
        onScroll={handleBackdropParallaxScroll}
        onTouchStart={handleScrollTouchStart}
        onTouchMove={handleScrollTouchMove}
        onTouchEnd={handleScrollTouchEnd}
        onTouchCancel={handleScrollTouchEnd}
        className="relative z-10 flex-1 overflow-y-auto px-4 sm:px-6 pb-[max(2.5rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.75rem))]"
      >
        <div
          style={{
            transform: overscrollY !== 0 ? `translate3d(0, ${overscrollY}px, 0)` : undefined,
            transition: isOverscrolling ? "none" : "transform 0.42s cubic-bezier(0.22, 1.35, 0.36, 1)",
          }}
        >
          {/* Spacer letting the full-bleed artist portrait breathe cleanly above the artist title */}
          <div className="h-[22vh] min-h-[155px] sm:h-[26vh]" aria-hidden="true" />

          {/* Centered Display Artist Title + 3-Button Action Row */}
          <section className="mx-auto max-w-2xl flex flex-col items-center text-center pb-6 space-y-5">
            {!realArtistPortrait && !profileLoading && !heroTrack && (
              <div className="h-24 w-24 rounded-full bg-black/10 dark:bg-white/10 flex items-center justify-center ring-1 ring-black/10 dark:ring-white/15">
                <UserIcon size={44} className="text-slate-500 dark:text-white/50" aria-hidden="true" />
              </div>
            )}

            <div className="space-y-1.5 max-w-xl px-2">
              <h1 className="text-3xl sm:text-5xl font-black tracking-tight leading-tight text-slate-950 dark:text-white [text-shadow:0_2px_12px_rgba(0,0,0,0.28)]">
                {displayArtistName}
              </h1>
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-slate-600 dark:text-white/65 tabular-nums">
                {lang === "fa" ? "هنرمند" : "Artist"} · {formatTrackLabel(artistTracks.length)}
                {totalMin > 0 ? ` · ${formatNum(totalMin)} ${lang === "fa" ? "دقیقه" : "min"}` : ""}
              </p>
            </div>

            {/* 3-Button Action Row: 52px Shuffle · 70px Primary Play Circle · 52px Favorite Star */}
            <div className="flex items-center justify-center gap-6">
              <button
                type="button"
                onClick={() => handlePlayAll(true)}
                disabled={displayedTracks.length === 0}
                aria-label={t("shuffle")}
                className="sf-lg-pill-glass sf-lg-control-btn h-[52px] w-[52px] rounded-full inline-flex items-center justify-center text-slate-900 dark:text-white disabled:opacity-40 cursor-pointer"
              >
                <ShuffleIcon size={21} weight="bold" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => handlePlayAll(false)}
                disabled={displayedTracks.length === 0}
                aria-label={isPlayingArtist ? t("pause") : t("play")}
                className="sf-lg-control-btn sf-press h-[70px] w-[70px] rounded-full bg-slate-950 text-white dark:bg-white dark:text-slate-950 inline-flex items-center justify-center shadow-[0_14px_38px_rgba(0,0,0,0.34)] dark:shadow-[0_14px_40px_rgba(255,255,255,0.22)] disabled:opacity-40 cursor-pointer"
              >
                <LiquidGlassPlayPauseGlyph isPlaying={isPlayingArtist} variant="expanded" size={28} />
              </button>

              <button
                type="button"
                onClick={handleToggleFollow}
                aria-pressed={isFollowed}
                aria-label={
                  isFollowed
                    ? lang === "fa"
                      ? "حذف از علاقه‌مندی‌ها"
                      : "Unfollow artist"
                    : lang === "fa"
                      ? "دنبال کردن هنرمند"
                      : "Follow artist"
                }
                className={`sf-lg-control-btn h-[52px] w-[52px] rounded-full inline-flex items-center justify-center cursor-pointer transition-colors ${
                  isFollowed
                    ? "bg-amber-500 text-slate-950 shadow-[0_8px_24px_rgba(245,158,11,0.35)]"
                    : "sf-lg-pill-glass text-slate-900 dark:text-white"
                }`}
              >
                <StarIcon size={21} weight={isFollowed ? "fill" : "bold"} aria-hidden="true" />
              </button>
            </div>
          </section>

          {/* Latest Official Release Spotlight Card */}
          {topRelease && (
            <section className="mx-auto max-w-2xl pb-6">
              <div
                onClick={() => void openCollection(topRelease)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    void openCollection(topRelease);
                  }
                }}
                className="flex items-center gap-3.5 rounded-[22px] p-2.5 pe-4 bg-white/85 dark:bg-white/[0.06] border border-black/[0.07] dark:border-white/[0.11] shadow-[0_10px_28px_rgba(15,23,42,0.06)] dark:shadow-[0_14px_34px_rgba(0,0,0,0.34)] hover:bg-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
              >
                <div className="h-[84px] w-[84px] rounded-[16px] overflow-hidden shrink-0 ring-1 ring-black/10 dark:ring-white/15 bg-black/10 dark:bg-white/5">
                  {topRelease.coverTrack ? (
                    <OptimizedTrackImage
                      src={topRelease.coverTrack.coverUrl}
                      trackId={topRelease.coverTrack.id}
                      trackTitle={topRelease.coverTrack.title}
                      artistName={topRelease.coverTrack.artistName}
                      pageUrl={topRelease.coverTrack.pageUrl}
                      alt={topRelease.title}
                      priority
                      size="card"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <img
                      src={optimizeCoverUrlForDisplay(topRelease.coverUrl, "card")}
                      alt={topRelease.title}
                      referrerPolicy="no-referrer"
                      loading="eager"
                      fetchPriority="high"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  )}
                </div>
                <div className="flex-1 min-w-0 space-y-1 text-start">
                  <p className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-slate-500 dark:text-white/55">
                    {topRelease.releaseDate
                      ? `${(topRelease.recordType || "Release").toUpperCase()} · ${topRelease.releaseDate.slice(0, 4)}`
                      : lang === "fa"
                        ? "جدیدترین و برترین انتشار"
                        : "Latest Release"}
                  </p>
                  <p className="text-base font-extrabold tracking-tight leading-snug line-clamp-2 text-slate-950 dark:text-white">
                    {topRelease.title}
                  </p>
                  <p className="text-xs font-medium text-slate-500 dark:text-white/60 tabular-nums">
                    {topRelease.localTracks
                      ? `${formatTrackLabel(topRelease.localTracks.length)} · ${displayArtistName}`
                      : displayArtistName}
                  </p>
                </div>
                <span className="h-9 w-9 rounded-full sf-lg-pill-glass inline-flex items-center justify-center text-slate-900 dark:text-white shrink-0">
                  <PlayIcon size={15} weight="fill" aria-hidden="true" />
                </span>
              </div>
            </section>
          )}

          {/* Artist Curated Playlists Shelf (This Is Artist + Curated Collections) */}
          {artistPlaylists.length > 0 && (
            <section className="mx-auto max-w-2xl pb-6 space-y-3">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-base font-extrabold tracking-tight text-slate-950 dark:text-white">
                  {lang === "fa" ? "پلی‌لیست‌های هنرمند" : "Artist Playlists"}
                </h2>
              </div>
              <div className="flex gap-3.5 overflow-x-auto pb-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {artistPlaylists.map((pl, idx) => {
                  const activePl = selectedCollection?.kind === "playlist" && selectedCollection.id === pl.id;
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() =>
                        void openCollection({
                          kind: "playlist",
                          id: pl.id,
                          title: pl.title,
                          coverUrl: pl.coverUrl,
                        })
                      }
                      className={`sf-lg-control-btn shrink-0 w-36 text-start rounded-[20px] p-2 border transition-all cursor-pointer ${
                        activePl
                          ? "bg-slate-950 text-white dark:bg-white dark:text-slate-950 border-transparent shadow-md"
                          : "bg-white/80 dark:bg-white/[0.05] border-black/[0.06] dark:border-white/[0.09] hover:bg-white dark:hover:bg-white/[0.08]"
                      }`}
                    >
                      <div className="relative aspect-square w-full rounded-[14px] overflow-hidden mb-2 ring-1 ring-black/10 dark:ring-white/10 bg-black/10 dark:bg-white/5">
                        {pl.coverUrl ? (
                          <img
                            src={optimizeCoverUrlForDisplay(pl.coverUrl, "card")}
                            alt={pl.title}
                            referrerPolicy="no-referrer"
                            loading={idx < 4 ? "eager" : "lazy"}
                            decoding="async"
                            className="h-full w-full object-cover object-top"
                          />
                        ) : (
                          <div className="h-full w-full flex items-center justify-center">
                            <UserIcon size={28} className="opacity-45" aria-hidden="true" />
                          </div>
                        )}
                      </div>
                      <p className="truncate text-xs font-bold">{pl.title}</p>
                      <p className="truncate text-[11px] opacity-65 tabular-nums">
                        {formatTrackLabel(pl.trackCount)}
                      </p>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Discography Split: Albums vs Singles & EPs */}
          {officialReleases.length > 0 && (
            <section className="mx-auto max-w-2xl pb-6 space-y-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <h2 className="text-base font-extrabold tracking-tight text-slate-950 dark:text-white">
                  {lang === "fa" ? "آلبوم‌ها و تک‌آهنگ‌ها" : "Discography"}
                </h2>
                {selectedCollection && (
                  <button
                    type="button"
                    onClick={() => setSelectedCollection(null)}
                    className="text-xs font-bold text-indigo-600 dark:text-indigo-400 cursor-pointer shrink-0"
                  >
                    {lang === "fa" ? "نمایش همه" : "Show all"}
                  </button>
                )}
              </div>

              {artistAlbums.length > 0 && artistSingles.length > 0 && (
                <div
                  role="tablist"
                  aria-label={lang === "fa" ? "فیلتر آثار" : "Discography filter"}
                  className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  {(
                    [
                      { key: "all", label: lang === "fa" ? "همه" : "All", count: officialReleases.length },
                      { key: "albums", label: lang === "fa" ? "آلبوم‌ها" : "Albums", count: artistAlbums.length },
                      { key: "singles", label: lang === "fa" ? "تک‌آهنگ‌ها و EP" : "Singles & EPs", count: artistSingles.length },
                    ] as const
                  ).map((tab) => {
                    const activeTab = discographyTab === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={activeTab}
                        onClick={() => {
                          void triggerHapticFeedback("selection");
                          setDiscographyTab(tab.key);
                        }}
                        className={`shrink-0 min-h-[34px] rounded-full px-3 py-1 text-xs font-bold tabular-nums transition-colors cursor-pointer ${
                          activeTab
                            ? "bg-slate-950 text-white dark:bg-white dark:text-slate-950 shadow-sm"
                            : "bg-white/75 dark:bg-white/[0.07] text-slate-700 dark:text-white/75 border border-black/[0.06] dark:border-white/[0.1]"
                        }`}
                      >
                        {tab.label} ({formatNum(tab.count)})
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex gap-3.5 overflow-x-auto pb-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {visibleReleases.map((alb, idx) => {
                  const activeAlb =
                    selectedCollection?.kind === alb.kind && selectedCollection.id === alb.id;
                  const isAlbum = artistAlbums.some((item) => item.id === alb.id && item.kind === alb.kind);
                  const kindLabel = isAlbum
                    ? lang === "fa" ? "آلبوم" : "Album"
                    : lang === "fa" ? "تک‌آهنگ" : "Single";
                  return (
                    <button
                      key={`${alb.kind}:${alb.id}`}
                      type="button"
                      onClick={() => void openCollection(alb)}
                      className={`sf-lg-control-btn shrink-0 w-36 text-start rounded-[20px] p-2 border transition-all cursor-pointer ${
                        activeAlb
                          ? "bg-slate-950 text-white dark:bg-white dark:text-slate-950 border-transparent shadow-md"
                          : "bg-white/80 dark:bg-white/[0.05] border-black/[0.06] dark:border-white/[0.09] hover:bg-white dark:hover:bg-white/[0.08]"
                      }`}
                    >
                      <div className="relative aspect-square w-full rounded-[14px] overflow-hidden mb-2 ring-1 ring-black/10 dark:ring-white/10">
                        {alb.coverTrack ? (
                          <OptimizedTrackImage
                            src={alb.coverTrack.coverUrl}
                            trackId={alb.coverTrack.id}
                            trackTitle={alb.coverTrack.title}
                            artistName={alb.coverTrack.artistName}
                            pageUrl={alb.coverTrack.pageUrl}
                            alt={alb.title}
                            priority={idx < 4}
                            size="card"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <img
                            src={optimizeCoverUrlForDisplay(alb.coverUrl, "card")}
                            alt={alb.title}
                            referrerPolicy="no-referrer"
                            loading={idx < 4 ? "eager" : "lazy"}
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        )}
                        <span
                          className={`absolute top-1.5 start-1.5 z-10 rounded-full px-2 py-0.5 text-[10px] font-bold backdrop-blur-md ${
                            isAlbum
                              ? "bg-indigo-600/85 text-white"
                              : "bg-black/62 text-white"
                          }`}
                        >
                          {kindLabel}
                        </span>
                      </div>
                      <p className="truncate text-xs font-bold"><bdi>{alb.title}</bdi></p>
                      <p className="truncate text-[11px] opacity-65 tabular-nums">
                        {alb.releaseDate
                          ? `${alb.releaseDate.slice(0, 4)} · ${kindLabel}`
                          : alb.localTracks
                            ? formatTrackLabel(alb.localTracks.length)
                            : kindLabel}
                      </p>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Crisp Album / Collection Detail Header Card */}
          {selectedCollection && (
            <section className="mx-auto max-w-2xl pb-4">
              <div className="rounded-[24px] bg-white/88 dark:bg-white/[0.06] border border-black/[0.07] dark:border-white/[0.11] p-3.5 shadow-[0_10px_28px_rgba(15,23,42,0.06)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.34)] flex flex-col gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="h-16 w-16 shrink-0 rounded-[14px] overflow-hidden bg-black/10 dark:bg-white/10 ring-1 ring-black/10 dark:ring-white/15">
                    {selectedCollection.tracks[0] ? (
                      <OptimizedTrackImage
                        src={selectedCollection.coverUrl || selectedCollection.tracks[0].coverUrl}
                        trackId={selectedCollection.tracks[0].id}
                        trackTitle={selectedCollection.title}
                        artistName={artistName}
                        pageUrl={selectedCollection.tracks[0].pageUrl}
                        alt={selectedCollection.title}
                        priority
                        size="card"
                        className="h-full w-full object-cover"
                      />
                    ) : selectedCollection.coverUrl ? (
                      <img
                        src={optimizeCoverUrlForDisplay(selectedCollection.coverUrl, "card")}
                        alt={selectedCollection.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="h-full w-full flex items-center justify-center">
                        <UserIcon size={24} className="opacity-45" aria-hidden="true" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1 text-start">
                    <span className="inline-flex items-center rounded-full bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 text-[10.5px] font-bold">
                      {selectedCollection.kind === "playlist"
                        ? (lang === "fa" ? "پلی‌لیست" : "Playlist")
                        : selectedCollection.recordType?.toLowerCase().includes("single")
                          ? (lang === "fa" ? "تک‌آهنگ" : "Single")
                          : (lang === "fa" ? "آلبوم" : "Album")}
                    </span>
                    <h3 className="text-base font-extrabold text-slate-950 dark:text-white truncate">
                      <bdi>{selectedCollection.title}</bdi>
                    </h3>
                    <p className="text-[11.5px] font-medium text-slate-600 dark:text-white/65 tabular-nums truncate">
                      {selectedCollection.releaseDate ? `${selectedCollection.releaseDate.slice(0, 4)} · ` : ""}
                      {selectedCollection.loading
                        ? (lang === "fa" ? "در حال دریافت آهنگ‌ها..." : "Loading tracks...")
                        : formatDiscographySummary(selectedCollection.tracks, lang, formatNum).label}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={selectedCollection.loading || selectedCollection.tracks.length === 0}
                    onClick={() => {
                      if (selectedCollection.tracks.length === 0) return;
                      void triggerHapticFeedback("medium");
                      playTrack(
                        selectedCollection.tracks[0],
                        selectedCollection.tracks,
                        0,
                        true,
                        `album:${selectedCollection.id}`,
                      );
                    }}
                    className="sf-press flex-1 min-h-[44px] rounded-full bg-slate-950 text-white dark:bg-white dark:text-slate-950 px-4 text-xs font-extrabold flex items-center justify-center gap-1.5 disabled:opacity-45 cursor-pointer"
                  >
                    <PlayIcon size={15} weight="fill" aria-hidden="true" />
                    <span>
                      {selectedCollection.kind === "playlist"
                        ? (lang === "fa" ? "پخش پلی‌لیست" : "Play Playlist")
                        : selectedCollection.recordType?.toLowerCase().includes("single") ||
                            /\s[-–—]\s*single\s*$/i.test(selectedCollection.title)
                          ? (lang === "fa" ? "پخش" : "Play")
                          : (lang === "fa" ? "پخش آلبوم" : "Play Album")}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={selectedCollection.loading || selectedCollection.tracks.length === 0}
                    onClick={() => {
                      if (selectedCollection.tracks.length === 0) return;
                      void triggerHapticFeedback("medium");
                      const shuffled = [...selectedCollection.tracks].sort(() => Math.random() - 0.5);
                      playTrack(shuffled[0], shuffled, 0, true, `album:${selectedCollection.id}`);
                    }}
                    className="sf-press min-h-[44px] rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-slate-900 dark:text-white px-4 text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-45 cursor-pointer"
                  >
                    <ShuffleIcon size={15} weight="bold" aria-hidden="true" />
                    <span>{lang === "fa" ? "تصادفی" : "Shuffle"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("selection");
                      setSelectedCollection(null);
                    }}
                    aria-label={lang === "fa" ? "بستن آلبوم" : "Close album"}
                    className="sf-press h-11 w-11 min-h-[44px] min-w-[44px] rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-slate-700 dark:text-white/80 flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <XIcon size={17} weight="bold" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Crisp Numbered Top Songs Section */}
          <section className="mx-auto max-w-2xl space-y-2.5">
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-base font-extrabold tracking-tight text-slate-950 dark:text-white truncate">
                  {selectedCollection
                    ? (lang === "fa" ? "آهنگ‌های مجموعه" : "Tracklist")
                    : lang === "fa"
                      ? "برترین آهنگ‌ها"
                      : "Top Tracks"}
                </h2>
                {displayedTracks.length > 0 && (
                  <span className="shrink-0 rounded-full bg-black/[0.06] dark:bg-white/[0.1] px-2 py-0.5 text-[11px] font-bold tabular-nums text-slate-600 dark:text-white/70">
                    {formatNum(displayedTracks.length)}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {selectedCollection && (
                  <button
                    type="button"
                    onClick={() => setSelectedCollection(null)}
                    className="text-xs font-bold text-indigo-600 dark:text-indigo-400 cursor-pointer"
                  >
                    {lang === "fa" ? "همه آهنگ‌ها" : "All tracks"}
                  </button>
                )}
                {(loadingRemote || selectedCollection?.loading) && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-white/55">
                    <CircleNotchIcon size={13} className="animate-spin" aria-hidden="true" />
                    <span>{lang === "fa" ? "در حال بارگذاری..." : "Loading..."}</span>
                  </span>
                )}
              </div>
            </div>

            {!selectedCollection && artistTracks.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {(
                  [
                    { key: "all", label: lang === "fa" ? "همه" : "All", count: artistTracks.length },
                    { key: "spotify", label: "Spotify", count: sourceCounts.spotify },
                    { key: "youtube", label: "YouTube", count: sourceCounts.youtube },
                    { key: "soundcloud", label: "SoundCloud", count: sourceCounts.soundcloud },
                  ] as const
                )
                  .filter((tab) => tab.key === "all" || tab.count > 0)
                  .map((tab) => {
                    const activeTab = sourceFilter === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setSourceFilter(tab.key)}
                        className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold tabular-nums transition-colors cursor-pointer ${
                          activeTab
                            ? "bg-slate-950 text-white dark:bg-white dark:text-slate-950"
                            : "bg-white/75 dark:bg-white/[0.07] text-slate-700 dark:text-white/75 border border-black/[0.06] dark:border-white/[0.1]"
                        }`}
                      >
                        {tab.label} ({formatNum(tab.count)})
                      </button>
                    );
                  })}
              </div>
            )}

            <div className="rounded-[24px] bg-white/85 dark:bg-white/[0.045] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_8px_28px_rgba(15,23,42,0.04)] dark:shadow-[0_10px_32px_rgba(0,0,0,0.3)] divide-y divide-black/[0.05] dark:divide-white/[0.06] overflow-hidden">
              {displayedTracks.length === 0 && !loadingRemote && !selectedCollection?.loading ? (
                <p className="px-4 py-8 text-center text-xs text-slate-500 dark:text-white/60">
                  {lang === "fa" ? "آهنگی برای این خواننده پیدا نشد." : "No tracks found for this artist."}
                </p>
              ) : (
                visibleDisplayedTracks.map((tr, index) => {
                  const isCurr = Boolean(currentTrack && areTracksSameIdentity(currentTrack, tr));
                  const isCurrPlaying = isCurr && isPlaying;
                  const trTitle = pickText(tr.title, tr.titleFa);
                  const isExplicit = detectTrackExplicit(tr);
                  const relYear = extractTrackReleaseInfo(tr).displayYear;
                  return (
                    <div
                      key={tr.id}
                      className={`track-list-row flex items-center gap-3 px-3.5 py-2.5 transition-colors ${
                        isCurr ? "bg-black/[0.05] dark:bg-white/[0.08]" : "hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("selection");
                          if (isCurrPlaying) {
                            togglePlay();
                          } else {
                            playTrack(tr, displayedTracks, 0, true, `artist:${artistName}`);
                          }
                        }}
                        className="flex items-center gap-3 min-w-0 flex-1 text-start cursor-pointer"
                      >
                        <span
                          className={`w-5 text-center text-xs font-bold tabular-nums shrink-0 ${
                            isCurr ? "text-indigo-600 dark:text-white" : "text-slate-400 dark:text-white/40"
                          }`}
                        >
                          {formatNum(index + 1)}
                        </span>
                        <div className="relative h-12 w-12 rounded-[13px] overflow-hidden shrink-0 ring-1 ring-black/10 dark:ring-white/15">
                          <OptimizedTrackImage
                            src={tr.coverUrl}
                            trackId={tr.id}
                            trackTitle={tr.title}
                            artistName={tr.artistName}
                            pageUrl={tr.pageUrl}
                            alt={trTitle}
                            priority={index < 12}
                            size="thumb"
                            className="h-full w-full object-cover"
                          />
                          {isCurr && (
                            <span className="absolute inset-0 bg-black/45 flex items-center justify-center text-white">
                              {isCurrPlaying ? (
                                <PauseIcon size={17} weight="fill" aria-hidden="true" />
                              ) : (
                                <PlayIcon size={17} weight="fill" aria-hidden="true" />
                              )}
                            </span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isExplicit && <ExplicitBadge size="sm" />}
                            <p className={`truncate text-sm ${isCurr ? "font-extrabold" : "font-semibold"}`}>
                              {trTitle}
                            </p>
                          </div>
                          <p className="truncate text-xs text-slate-500 dark:text-white/60 tabular-nums">
                            {(() => {
                              const rawAlb = pickText(tr.album, tr.albumFa)?.trim() || "";
                              const cleanAlb = rawAlb && !isGenericAlbumLabel(rawAlb) ? rawAlb : "";
                              const rawArt = pickText(tr.artistName, tr.artistNameFa)?.trim() || "";
                              const cleanArt =
                                rawArt && !isAggregatorOrGenericChannel(rawArt) && !PORTAL_WATERMARK_REGEX.test(rawArt)
                                  ? rawArt
                                  : displayArtistName;
                              return cleanAlb || cleanArt;
                            })()}
                            {relYear ? ` · ${relYear}` : ""}
                            {tr.durationSec > 0 ? ` · ${formatDuration(tr.durationSec)}` : ""}
                          </p>
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <DownloadButton track={tr} size="sm" variant="ghost" />
                        <button
                          type="button"
                          onClick={() => openPlaylistPicker(tr)}
                          aria-label={t("addToPlaylist")}
                          className="h-9 w-9 rounded-full inline-flex items-center justify-center text-slate-500 dark:text-white/65 hover:bg-black/[0.06] dark:hover:bg-white/10 cursor-pointer"
                        >
                          <DotsThreeIcon size={18} weight="bold" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            {hasMoreTracksToRender && (
              <div ref={loadMoreTracksSentinelRef} className="pt-1 flex justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleTrackLimit((prev) => prev + 30)}
                  className="sf-lg-pill-glass px-4 py-2 rounded-full text-xs font-bold text-slate-800 dark:text-white/85 cursor-pointer"
                >
                  {lang === "fa"
                    ? `نمایش ${formatNum(displayedTracks.length - visibleDisplayedTracks.length)} آهنگ دیگر`
                    : `Show ${formatNum(displayedTracks.length - visibleDisplayedTracks.length)} more tracks`}
                </button>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Quick Action Sheet for Artist */}
      {actionMenuOpen && (
        <div
          className="sf-lg-sheet-backdrop fixed inset-0 z-[90] flex items-start justify-end p-4 pt-16 bg-black/35"
          onClick={() => setActionMenuOpen(false)}
        >
          <div
            className="sf-lg-glass-menu sf-lg-menu-pop relative w-56 rounded-[24px] text-slate-900 dark:text-white divide-y divide-slate-900/10 dark:divide-white/10 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                setActionMenuOpen(false);
                handlePlayAll(false);
              }}
              className="w-full px-4 py-3 text-sm font-semibold text-start hover:bg-slate-900/5 dark:hover:bg-white/10 cursor-pointer"
            >
              {t("play")}
            </button>
            <button
              type="button"
              onClick={() => {
                setActionMenuOpen(false);
                handlePlayAll(true);
              }}
              className="w-full px-4 py-3 text-sm font-semibold text-start hover:bg-slate-900/5 dark:hover:bg-white/10 cursor-pointer"
            >
              {t("shuffle")}
            </button>
            <button
              type="button"
              onClick={() => {
                setActionMenuOpen(false);
                handleToggleFollow();
              }}
              className="w-full px-4 py-3 text-sm font-semibold text-start hover:bg-slate-900/5 dark:hover:bg-white/10 cursor-pointer"
            >
              {isFollowed
                ? lang === "fa"
                  ? "حذف از علاقه‌مندی‌ها"
                  : "Unfollow Artist"
                : lang === "fa"
                  ? "دنبال کردن هنرمند"
                  : "Follow Artist"}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
