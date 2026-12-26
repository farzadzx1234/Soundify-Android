"use client";

import React, { useEffect, useState } from "react";
import {
  ArrowUpLeftIcon,
  ArrowUpRightIcon,
  CaretLeftIcon,
  CaretRightIcon,
  ClockCounterClockwiseIcon,
  MusicNotesSimpleIcon,
  PlaylistIcon,
} from "@phosphor-icons/react";
import { canonicalizeArtistString } from "@/lib/artistResolver";
import { getAllCachedConnectedTracks } from "@/lib/connectedAccounts";
import { optimizeCoverUrlForDisplay } from "@/lib/coverUrlOptimizer";
import { getDataSaverEnabled } from "@/lib/dataSaver";
import { lookupArtistProfile } from "@/lib/motionArtwork";
import type { SearchAutocompleteSuggestion } from "@/lib/searchAutocomplete";
import { searchYouTubeArtistTracks } from "@/lib/youtubeDirect";

const MAX_AVATAR_CACHE = 100;
const AVATAR_STORAGE_KEY = "soundify_artist_avatars_v1";
const avatarMemoryCache = new Map<string, string>();
let cacheHydrated = false;

function hydrateAvatarCache() {
  if (cacheHydrated || typeof window === "undefined") return;
  cacheHydrated = true;
  try {
    const raw = window.localStorage.getItem(AVATAR_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, string>;
    for (const [k, v] of Object.entries(parsed)) {
      if (k && typeof v === "string" && /^https?:\/\//i.test(v)) {
        avatarMemoryCache.set(k, v);
      }
    }
  } catch {}
}

function readCachedAvatar(query: string, artistKey?: string): string {
  hydrateAvatarCache();
  const keyNorm = canonicalizeArtistString(query);
  return (
    (artistKey && avatarMemoryCache.get(artistKey)) ||
    (keyNorm && avatarMemoryCache.get(keyNorm)) ||
    ""
  );
}

function writeCachedAvatar(key: string, url: string) {
  if (!key || !url) return;
  hydrateAvatarCache();
  if (avatarMemoryCache.size >= MAX_AVATAR_CACHE) {
    const oldest = avatarMemoryCache.keys().next().value;
    if (oldest !== undefined) avatarMemoryCache.delete(oldest);
  }
  avatarMemoryCache.set(key, url);
  if (typeof window !== "undefined") {
    try {
      const obj: Record<string, string> = {};
      for (const [k, v] of avatarMemoryCache.entries()) obj[k] = v;
      window.localStorage.setItem(AVATAR_STORAGE_KEY, JSON.stringify(obj));
    } catch {}
  }
}

function normalizeUsableAvatar(raw: string | undefined | null): string {
  const s = (raw || "").trim();
  if (!s || s.includes("default_avatar") || s.includes("/artist//")) return "";
  if (!/^https?:\/\//i.test(s) && !s.startsWith("/api/")) return "";
  return optimizeCoverUrlForDisplay(s, "thumb") || s;
}

function findConnectedArtistCover(query: string, label: string): string {
  try {
    const targetQ = canonicalizeArtistString(query);
    const targetL = canonicalizeArtistString(label);
    if (!targetQ && !targetL) return "";
    const tracks = getAllCachedConnectedTracks().tracks;
    for (const tr of tracks) {
      const cover = normalizeUsableAvatar(tr.coverUrl);
      if (!cover) continue;
      const aEn = canonicalizeArtistString(tr.artistName || "");
      const aFa = canonicalizeArtistString(tr.artistNameFa || "");
      if (
        (targetQ && (aEn === targetQ || aEn.includes(targetQ) || aFa === targetQ)) ||
        (targetL && (aEn === targetL || aFa === targetL || aFa.includes(targetL)))
      ) {
        return cover;
      }
    }
  } catch {}
  return "";
}

function ArtistSuggestionAvatar({
  label,
  query,
  artworkUrl,
  artistKey,
}: {
  label: string;
  query: string;
  artworkUrl?: string;
  artistKey?: string;
}) {
  const lookupKey = artistKey || canonicalizeArtistString(query.trim());
  const immediateUrl =
    readCachedAvatar(query, artistKey) ||
    normalizeUsableAvatar(artworkUrl) ||
    findConnectedArtistCover(query, label);
  const [fetched, setFetched] = useState<{ key: string; url: string } | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const resolvedUrl = immediateUrl || (fetched?.key === lookupKey ? fetched.url : "");

  useEffect(() => {
    if (immediateUrl || getDataSaverEnabled()) {
      return;
    }
    const cleanQ = query.trim();
    if (!cleanQ) return;

    let cancelled = false;
    const controller = new AbortController();
    const emit = (rawUrl: string | undefined | null) => {
      if (cancelled || controller.signal.aborted) return;
      const clean = normalizeUsableAvatar(rawUrl);
      if (!clean) return;
      cancelled = true;
      writeCachedAvatar(lookupKey, clean);
      setFetched({ key: lookupKey, url: clean });
    };

    const timer = window.setTimeout(() => {
      // 1. Native CORS-free artist profile lookup (real artist portrait first!)
      lookupArtistProfile(cleanQ)
        .then((res) => {
          emit(res?.heroImageUrl || res?.albums?.[0]?.coverUrl || res?.tracks?.[0]?.coverUrl);
        })
        .catch(() => {});

      // 2. Native CORS-free YouTube Music artist artwork fallback
      searchYouTubeArtistTracks(cleanQ, 1)
        .then((tracks) => {
          emit(tracks?.[0]?.coverUrl);
        })
        .catch(() => {});

      // 3. Lightweight web fallback (when reachable)
      fetch(`https://api.deezer.com/search/artist?q=${encodeURIComponent(cleanQ)}&limit=1`, {
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          const item = data?.data?.[0];
          emit(item?.picture_medium || item?.picture_big || item?.picture);
        })
        .catch(() => {});
    }, 160);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [immediateUrl, lookupKey, query]);

  const initial = (label || "").trim() ? Array.from((label || "").trim())[0].toUpperCase() : "♪";
  const showImg = Boolean(resolvedUrl && resolvedUrl !== failedUrl);
  const isLoaded = Boolean(resolvedUrl && resolvedUrl === loadedUrl);

  return (
    <span className="relative inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center overflow-hidden rounded-full bg-slate-900/[0.07] dark:bg-white/[0.08] text-slate-700 dark:text-white/80 ring-1 ring-black/[0.06] dark:ring-white/[0.10]">
      <span
        aria-hidden="true"
        className={`select-none text-[15px] font-bold leading-none transition-opacity duration-200 ${
          isLoaded ? "opacity-0" : "opacity-100"
        }`}
      >
        {initial}
      </span>
      {showImg && (
        <img
          src={resolvedUrl}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={() => setLoadedUrl(resolvedUrl)}
          onError={() => setFailedUrl(resolvedUrl)}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
            isLoaded ? "opacity-100" : "opacity-0"
          }`}
        />
      )}
    </span>
  );
}

function TrackSuggestionThumb({ artworkUrl }: { artworkUrl?: string }) {
  const [failed, setFailed] = useState(false);
  const clean = !failed ? normalizeUsableAvatar(artworkUrl) : "";
  return (
    <span className="relative inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center overflow-hidden rounded-[11px] bg-slate-900/[0.07] dark:bg-white/[0.08] text-slate-600 dark:text-zinc-300 ring-1 ring-black/[0.06] dark:ring-white/[0.10]">
      {clean ? (
        <img
          src={clean}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <MusicNotesSimpleIcon size={18} weight="regular" aria-hidden="true" />
      )}
    </span>
  );
}

export interface SearchAutocompletePanelProps {
  suggestions: readonly SearchAutocompleteSuggestion[];
  isFa: boolean;
  onSelect: (item: SearchAutocompleteSuggestion) => void;
}

export function SearchAutocompletePanel({
  suggestions,
  isFa,
  onSelect,
}: SearchAutocompletePanelProps) {
  const RowCaretIcon = isFa ? CaretLeftIcon : CaretRightIcon;
  const RecentArrowIcon = isFa ? ArrowUpLeftIcon : ArrowUpRightIcon;

  const getSecondaryLine = (item: SearchAutocompleteSuggestion): string => {
    if (item.kind === "artist") {
      if (isFa) return item.secondaryLabel ? `هنرمند · ${item.secondaryLabel}` : "هنرمند";
      return item.secondaryLabel ? `Artist · ${item.secondaryLabel}` : "Artist";
    }
    if (item.kind === "track") {
      if (isFa) return item.secondaryLabel ? `آهنگ · ${item.secondaryLabel}` : "آهنگ";
      return item.secondaryLabel ? `Song · ${item.secondaryLabel}` : "Song";
    }
    if (item.kind === "recent") {
      return isFa ? "جستجوی اخیر" : "Recent search";
    }
    return item.subtitle || (isFa ? "جستجو در پلی‌لیست‌های جهانی" : "Search global playlists");
  };

  return (
    <div
      role="listbox"
      aria-label={isFa ? "پیشنهادهای جستجو" : "Search suggestions"}
      className="sf-autocomplete-in relative mt-2 rounded-[20px] border border-slate-900/[0.06] dark:border-white/[0.07] bg-slate-900/[0.03] dark:bg-white/[0.035] px-1.5 py-1"
    >
      {suggestions.map((item, idx) => {
        const isRecent = item.kind === "recent";
        return (
          <React.Fragment key={item.id}>
            {idx > 0 && (
              <div
                aria-hidden="true"
                className="ms-[60px] me-2.5 h-px bg-slate-900/[0.055] dark:bg-white/[0.06]"
              />
            )}
            <button
              type="button"
              role="option"
              aria-selected={false}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
              onClick={() => onSelect(item)}
              className={`group w-full ${
                isRecent ? "min-h-[48px]" : "min-h-[56px]"
              } rounded-[14px] px-2 py-2 flex items-center gap-3 text-start transition-[transform,background-color] duration-[150ms] ease-out active:scale-[0.985] hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.05] cursor-pointer`}
            >
              {item.kind === "artist" ? (
                <ArtistSuggestionAvatar
                  label={item.label}
                  query={item.query}
                  artworkUrl={item.artworkUrl}
                  artistKey={item.artistKey}
                />
              ) : item.kind === "track" ? (
                <TrackSuggestionThumb artworkUrl={item.artworkUrl} />
              ) : item.kind === "playlist" ? (
                <span className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-[11px] bg-slate-900/[0.06] dark:bg-white/[0.07] text-emerald-600 dark:text-emerald-400 ring-1 ring-black/[0.05] dark:ring-white/[0.08]">
                  <PlaylistIcon size={19} weight="regular" aria-hidden="true" />
                </span>
              ) : (
                <span className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-slate-900/[0.06] dark:bg-white/[0.07] text-slate-500 dark:text-zinc-400">
                    <ClockCounterClockwiseIcon size={17} weight="regular" aria-hidden="true" />
                  </span>
                </span>
              )}

              <div className="min-w-0 flex-1">
                <p className="truncate text-[14.5px] font-semibold leading-snug text-slate-950 dark:text-white">
                  <bdi>{item.label}</bdi>
                </p>
                <p className="mt-0.5 truncate text-[12px] font-normal text-slate-500 dark:text-zinc-400">
                  <bdi>{getSecondaryLine(item)}</bdi>
                </p>
              </div>

              {isRecent ? (
                <RecentArrowIcon
                  size={14}
                  weight="regular"
                  aria-hidden="true"
                  className="shrink-0 text-slate-400/70 dark:text-zinc-500/80"
                />
              ) : (
                <RowCaretIcon
                  size={14}
                  weight="regular"
                  aria-hidden="true"
                  className="shrink-0 text-slate-400/70 dark:text-zinc-500/80"
                />
              )}
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
}
