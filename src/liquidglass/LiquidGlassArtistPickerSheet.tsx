"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CaretLeftIcon, CaretRightIcon, UsersThreeIcon, XIcon } from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { getCachedCatalogTracks } from "@/lib/api";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import { canonicalizeArtistString } from "@/lib/artistResolver";
import { getAllCachedConnectedTracks } from "@/lib/connectedAccounts";
import { optimizeCoverUrlForDisplay } from "@/lib/coverUrlOptimizer";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { lookupArtistProfile, setArtistLookupSeed } from "@/lib/motionArtwork";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import { searchSoundCloudDirect, searchYouTubeArtistTracks } from "@/lib/youtubeDirect";
import type { Track } from "@/lib/types";

const MAX_AVATAR_CACHE = 100;
const AVATAR_STORAGE_KEY = "soundify_artist_avatars_v1";
const artistAvatarCache = new Map<string, string>();
let avatarCacheHydrated = false;

const MONOGRAM_GRADIENTS = [
  "from-indigo-500/85 to-violet-600/85",
  "from-emerald-500/85 to-teal-600/85",
  "from-rose-500/85 to-pink-600/85",
  "from-amber-500/85 to-orange-600/85",
  "from-sky-500/85 to-blue-600/85",
  "from-fuchsia-500/85 to-purple-600/85",
];

function getArtistMonogramStyle(name: string): { letter: string; gradient: string } {
  const clean = (name || "").trim();
  const letter = clean ? Array.from(clean)[0].toUpperCase() : "♪";
  let hash = 0;
  for (let i = 0; i < clean.length; i++) {
    hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  }
  return {
    letter,
    gradient: MONOGRAM_GRADIENTS[hash % MONOGRAM_GRADIENTS.length],
  };
}

function hydrateAvatarCache() {
  if (avatarCacheHydrated || typeof window === "undefined") return;
  avatarCacheHydrated = true;
  try {
    const raw = window.localStorage.getItem(AVATAR_STORAGE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw) as Record<string, string>;
    for (const [k, v] of Object.entries(obj)) {
      if (k && typeof v === "string" && /^https?:\/\//i.test(v)) {
        artistAvatarCache.set(k, v);
      }
    }
  } catch {}
}

function setCachedAvatar(key: string, url: string) {
  if (!key || !url) return;
  if (artistAvatarCache.size >= MAX_AVATAR_CACHE) {
    const oldest = artistAvatarCache.keys().next().value;
    if (oldest !== undefined) artistAvatarCache.delete(oldest);
  }
  artistAvatarCache.set(key, url);
  if (typeof window !== "undefined") {
    try {
      const obj: Record<string, string> = {};
      for (const [k, v] of artistAvatarCache.entries()) obj[k] = v;
      window.localStorage.setItem(AVATAR_STORAGE_KEY, JSON.stringify(obj));
    } catch {}
  }
}

function isUsableAvatarUrl(raw: string | undefined | null): string {
  const s = (raw || "").trim();
  if (!s) return "";
  if (s.includes("default_avatar") || s.includes("/artist//")) return "";
  if (!/^https?:\/\//i.test(s) && !s.startsWith("/api/")) return "";
  return optimizeCoverUrlForDisplay(s, "thumb") || s;
}

/**
 * Races multiple lightweight sources and resolves with whichever valid artist avatar/cover loads FIRST.
 */
function fetchFastestArtistAvatar(artistName: string, onFound: (url: string) => void): () => void {
  let settled = false;
  const emit = (rawUrl: string | undefined | null) => {
    if (settled) return;
    const clean = isUsableAvatarUrl(rawUrl);
    if (!clean) return;
    settled = true;
    onFound(clean);
  };

  // 1. Direct lightweight Deezer artist/track image lookup (fastest when reachable)
  const q = encodeURIComponent(artistName.trim());
  fetch(`https://api.deezer.com/search/artist?q=${q}&limit=1`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      const item = data?.data?.[0];
      emit(item?.picture_medium || item?.picture_big || item?.picture);
    })
    .catch(() => {});

  // 2. Native full artist profile lookup (also pre-warms Artist Sheet cache!)
  lookupArtistProfile(artistName)
    .then((res) => {
      emit(res?.heroImageUrl || res?.albums?.[0]?.coverUrl || res?.tracks?.[0]?.coverUrl);
    })
    .catch(() => {});

  // 3. Fast native YouTube Music artist track cover fallback
  searchYouTubeArtistTracks(artistName, 1)
    .then((tracks) => {
      emit(tracks?.[0]?.coverUrl);
    })
    .catch(() => {});

  // 4. Fast native SoundCloud track cover fallback
  searchSoundCloudDirect(artistName, 1)
    .then((tracks) => {
      emit(tracks?.[0]?.coverUrl);
    })
    .catch(() => {});

  return () => {
    settled = true;
  };
}

function ArtistPickerAvatar({ name, url }: { name: string; url?: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const showImg = Boolean(url && url !== failedUrl);
  const isLoaded = Boolean(url && url === loadedUrl);
  const monogram = getArtistMonogramStyle(name);

  return (
    <span
      className={`relative h-[52px] w-[52px] shrink-0 overflow-hidden rounded-full bg-gradient-to-br ${monogram.gradient} ring-1 ring-black/10 dark:ring-white/20 inline-flex items-center justify-center text-white`}
    >
      <span
        aria-hidden="true"
        className={`text-[19px] font-black tracking-tight select-none transition-opacity duration-200 ${
          isLoaded ? "opacity-0" : "opacity-100"
        }`}
      >
        {monogram.letter}
      </span>
      {showImg && (
        <img
          src={url}
          alt={name}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setLoadedUrl(url!)}
          onError={() => setFailedUrl(url!)}
          className={`absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-200 ${
            isLoaded ? "opacity-100" : "opacity-0"
          }`}
        />
      )}
    </span>
  );
}

interface LiquidGlassArtistPickerSheetProps {
  artists: string[] | null;
  seedTrack: Track | null;
  onSelectArtist: (artistName: string, seedTrack: Track | null) => void;
  onClose: () => void;
}

export function LiquidGlassArtistPickerSheet({
  artists,
  seedTrack,
  onSelectArtist,
  onClose,
}: LiquidGlassArtistPickerSheetProps) {
  const { lang, dir, t, formatNum, pickText } = useI18n();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [avatarMap, setAvatarMap] = useState<Record<string, string>>({});
  const artistsKey = artists && artists.length > 0 ? artists.join("\u0001") : "";
  const isOpen = Boolean(artists && artists.length > 0);

  // Promote picker into the browser Top Layer via showModal() BEFORE useSmoothSheetMotion
  // so WAAPI never initializes against a display:none <dialog>.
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

  const {
    sheetRef,
    backdropRef,
    isClosing,
    requestClose,
    dragHandlers,
  } = useSmoothSheetMotion({
    isOpen,
    reportClosing: false,
    scrollSelector: "[data-artist-picker-scroll]",
    onDismissComplete: onClose,
    dialogRef,
  });

  // O(1) Frame-0 cached avatar lookup ONLY — never scan connected/catalog arrays during sheet open.
  const syncAvatars = useMemo(() => {
    if (!artistsKey) return {} as Record<string, string>;
    hydrateAvatarCache();
    const names = artistsKey.split("\u0001").filter(Boolean);
    const hits: Record<string, string> = {};
    for (const name of names) {
      const k = canonicalizeArtistString(name) || name.toLowerCase();
      const cached = artistAvatarCache.get(k);
      if (cached) {
        hits[name] = cached;
      }
    }
    return hits;
  }, [artistsKey]);

  const seedTitle = seedTrack ? pickText(seedTrack.title, seedTrack.titleFa)?.trim() : "";
  const seedCover = seedTrack?.coverUrl
    ? optimizeCoverUrlForDisplay(seedTrack.coverUrl, "thumb") || seedTrack.coverUrl
    : "";

  // Defer local catalog scan + parallel network avatar/profile prefetch by 260ms so the
  // 120Hz slide-up glides as a single locked GPU texture with zero main-thread jank.
  useEffect(() => {
    if (!artistsKey) return;
    hydrateAvatarCache();
    const names = artistsKey.split("\u0001").filter(Boolean);
    let cancelled = false;
    const cancelFns: Array<() => void> = [];

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const missingNames: string[] = [];
      for (const name of names) {
        const k = canonicalizeArtistString(name) || name.toLowerCase();
        if (!artistAvatarCache.has(k)) {
          missingNames.push(name);
        }
      }

      if (missingNames.length > 0) {
        const localPool = [
          ...(getCachedCatalogTracks() ?? []),
          ...getAllCachedConnectedTracks().tracks,
        ];
        const localBatch: Record<string, string> = {};
        for (const name of missingNames) {
          const k = canonicalizeArtistString(name) || name.toLowerCase();
          const match = localPool.find((tr) => {
            if (!tr?.coverUrl) return false;
            const a = canonicalizeArtistString(tr.artistName || "");
            const aFa = canonicalizeArtistString(tr.artistNameFa || "");
            return a === k || aFa === k || (k.length >= 3 && (a.includes(k) || aFa.includes(k)));
          });
          if (match?.coverUrl) {
            const clean = isUsableAvatarUrl(match.coverUrl);
            if (clean) {
              localBatch[name] = clean;
            }
          }
        }
        if (Object.keys(localBatch).length > 0) {
          setAvatarMap((prev) => ({ ...localBatch, ...prev }));
        }
      }

      for (const name of names) {
        const k = canonicalizeArtistString(name) || name.toLowerCase();
        // Pre-seed artist lookup for faster handoff when user taps an artist
        if (seedTitle || seedTrack?.id) {
          setArtistLookupSeed(name, {
            title: seedTitle || undefined,
            album: seedTrack?.album?.trim() || undefined,
            trackId: seedTrack?.id,
          });
        }
        const cancelOne = fetchFastestArtistAvatar(name, (url) => {
          if (cancelled) return;
          setCachedAvatar(k, url);
          setAvatarMap((prev) => (prev[name] === url ? prev : { ...prev, [name]: url }));
        });
        cancelFns.push(cancelOne);
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      for (const fn of cancelFns) fn();
    };
  }, [artistsKey, seedTitle, seedTrack?.album, seedTrack?.id]);

  useEffect(() => {
    if (!isOpen) return;
    return registerBackButtonHandler(() => {
      requestClose();
      return true;
    });
  }, [isOpen, requestClose]);

  if (!isOpen || !artists) return null;

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-modal="true"
      aria-label={lang === "fa" ? "انتخاب خواننده" : "Select Artist"}
      data-testid="artist-picker-sheet"
      data-state={isClosing ? "closing" : "open"}
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
      className="sf-artist-picker-dialog fixed inset-0 z-[170] m-0 h-dvh w-screen max-w-none max-h-none border-0 bg-transparent p-0 outline-none overflow-hidden"
    >
      <div className="flex h-full w-full items-end sm:items-center justify-center p-0 sm:p-4">
        {/* Dedicated SIBLING dim scrim — NEVER wrap sheetRef inside backdropRef! */}
        <div
          ref={backdropRef}
          data-sheet-backdrop="true"
          aria-hidden="true"
          onClick={() => requestClose()}
          className="sf-lg-sheet-backdrop fixed inset-0 bg-black/60"
        />
        <div
          ref={sheetRef}
          onClick={(e) => e.stopPropagation()}
          {...dragHandlers}
          className="sf-lg-sheet-surface relative z-10 w-full max-w-md overflow-hidden rounded-t-[30px] sm:rounded-[28px] bg-[#f8f9fc]/98 dark:bg-[#141620]/97 text-[var(--sf-text)] shadow-[0_24px_70px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.2)] border-t border-x sm:border border-black/[0.08] dark:border-white/[0.14] [backface-visibility:hidden] touch-none select-none pb-[max(2.75rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.5rem))] sm:pb-5"
        >
          {/* Draggable grabber + context header */}
          <div data-sheet-drag-handle="true" className="touch-none cursor-grab active:cursor-grabbing">
            <div className="pt-2.5 pb-1 sm:hidden flex justify-center">
              <div className="w-10 h-1 rounded-full bg-black/20 dark:bg-white/30" />
            </div>

            <div className="flex items-center justify-between gap-3 px-5 pt-3.5 pb-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
              <div className="flex items-center gap-3 min-w-0">
                {seedCover ? (
                  <img
                    src={seedCover}
                    alt=""
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="h-11 w-11 shrink-0 rounded-xl object-cover ring-1 ring-black/10 dark:ring-white/20"
                  />
                ) : (
                  <span className="h-11 w-11 shrink-0 rounded-xl bg-gradient-to-br from-indigo-500/20 to-fuchsia-500/20 dark:from-white/[0.12] dark:to-white/[0.06] ring-1 ring-black/[0.08] dark:ring-white/[0.16] text-indigo-600 dark:text-white inline-flex items-center justify-center">
                    <UsersThreeIcon size={20} weight="duotone" aria-hidden="true" />
                  </span>
                )}
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <h2 className="text-[16px] font-black tracking-tight text-[var(--sf-text)] truncate">
                      {lang === "fa" ? "انتخاب خواننده" : "Choose Artist"}
                    </h2>
                    <span className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold tabular-nums bg-black/[0.06] dark:bg-white/[0.11] text-[var(--sf-muted)]">
                      {lang === "fa"
                        ? `${formatNum(artists.length)} هنرمند`
                        : `${artists.length}`}
                    </span>
                  </div>
                  <p className="text-[12px] font-medium text-[var(--sf-muted)] truncate">
                    {seedTitle ? (
                      <bdi>{seedTitle}</bdi>
                    ) : lang === "fa" ? (
                      "برای مشاهده صفحه هر هنرمند انتخاب کنید"
                    ) : (
                      "Pick an artist to open their page"
                    )}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => requestClose()}
                aria-label={t("close")}
                className="h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 rounded-full inline-flex items-center justify-center bg-black/[0.06] hover:bg-black/[0.11] dark:bg-white/[0.1] dark:hover:bg-white/[0.17] text-[var(--sf-text)] transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.94] cursor-pointer"
              >
                <XIcon size={17} weight="bold" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div
            data-artist-picker-scroll="true"
            className="px-4 py-3 max-h-[55dvh] overflow-y-auto overscroll-contain space-y-2 touch-pan-y"
          >
            {artists.map((name, idx) => (
              <button
                key={`${name}-${idx}`}
                type="button"
                data-testid={`artist-picker-option-${idx}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void triggerHapticFeedback("selection");
                  requestClose(() => onSelectArtist(name, seedTrack));
                }}
                className="w-full min-h-[70px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[20px] bg-black/[0.035] hover:bg-black/[0.065] dark:bg-white/[0.055] dark:hover:bg-white/[0.11] border border-black/[0.05] dark:border-white/[0.08] text-start transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.975] cursor-pointer"
              >
                <span className="flex items-center gap-3.5 min-w-0">
                  <ArtistPickerAvatar name={name} url={avatarMap[name] || syncAvatars[name]} />
                  <span className="min-w-0 flex flex-col gap-0.5">
                    <span className="text-[15px] font-bold tracking-tight text-[var(--sf-text)] truncate">
                      <bdi>{name}</bdi>
                    </span>
                    <span className="text-[11.5px] font-medium text-[var(--sf-muted)] truncate">
                      {lang === "fa"
                        ? "مشاهده صفحه هنرمند و آهنگ‌ها"
                        : "View artist & songs"}
                    </span>
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className="h-8 w-8 shrink-0 rounded-full inline-flex items-center justify-center bg-black/[0.055] dark:bg-white/[0.09] text-[var(--sf-muted)]"
                >
                  {dir === "rtl" ? (
                    <CaretLeftIcon size={15} weight="bold" />
                  ) : (
                    <CaretRightIcon size={15} weight="bold" />
                  )}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </dialog>
  );
}
