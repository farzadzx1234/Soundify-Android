"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CaretLeftIcon, CaretRightIcon, UserIcon, UsersThreeIcon, XIcon } from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { getCachedCatalogTracks } from "@/lib/api";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import { canonicalizeArtistString } from "@/lib/artistResolver";
import { optimizeCoverUrlForDisplay } from "@/lib/coverUrlOptimizer";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { lookupArtistProfile } from "@/lib/motionArtwork";
import { searchSoundCloudDirect, searchYouTubeArtistTracks } from "@/lib/youtubeDirect";
import type { Track } from "@/lib/types";

const MAX_AVATAR_CACHE = 100;
const AVATAR_STORAGE_KEY = "soundify_artist_avatars_v1";
const artistAvatarCache = new Map<string, string>();
let avatarCacheHydrated = false;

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

  // 2. Native full artist profile lookup (Deezer + Spotify portrait/album fallback)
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

  return (
    <span className="relative h-11 w-11 shrink-0 overflow-hidden rounded-full bg-gradient-to-br from-indigo-500/20 to-emerald-500/20 dark:from-white/[0.14] dark:to-white/[0.06] ring-1 ring-black/[0.08] dark:ring-white/[0.16] inline-flex items-center justify-center text-[var(--sf-text)]">
      <UserIcon size={18} weight="fill" aria-hidden="true" className={isLoaded ? "opacity-0" : "opacity-90"} />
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
  const { lang, dir, t, formatNum } = useI18n();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const isClosingRef = useRef(false);
  const dragRef = useRef<{ pointerId: number; startY: number; startTime: number; active: boolean } | null>(null);

  const [sheetVisible, setSheetVisible] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [avatarMap, setAvatarMap] = useState<Record<string, string>>({});
  const artistsKey = artists && artists.length > 0 ? artists.join("\u0001") : "";
  const [prevArtistsKey, setPrevArtistsKey] = useState(artistsKey);

  if (artistsKey !== prevArtistsKey) {
    setPrevArtistsKey(artistsKey);
    setIsClosing(false);
    setSheetVisible(false);
  }

  const isOpen = Boolean(artists && artists.length > 0);

  const isMobileViewport = useCallback(
    () => typeof window !== "undefined" && window.innerWidth < 640,
    [],
  );

  const prefersReducedMotion = useCallback(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  // Promote picker into the browser Top Layer via showModal() so it ALWAYS sits above Now Playing <dialog>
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

  // Race multiple fast platform sources in parallel so whichever artist image arrives FIRST renders immediately
  useEffect(() => {
    if (!artistsKey) return;
    hydrateAvatarCache();
    const names = artistsKey.split("\u0001").filter(Boolean);
    let cancelled = false;
    const cancelFns: Array<() => void> = [];

    const initialHits: Record<string, string> = {};
    const toFetch: string[] = [];
    const catalog = getCachedCatalogTracks() || [];

    for (const name of names) {
      const k = canonicalizeArtistString(name) || name.toLowerCase();
      const cached = artistAvatarCache.get(k);
      if (cached) {
        initialHits[name] = cached;
        continue;
      }
      // Instant 0ms local catalog match before hitting network
      const localMatch = catalog.find((tr) => {
        const a = canonicalizeArtistString(tr.artistName || "");
        const aFa = canonicalizeArtistString(tr.artistNameFa || "");
        return Boolean(tr.coverUrl && (a === k || aFa === k || a.includes(k)));
      });
      if (localMatch?.coverUrl) {
        const clean = isUsableAvatarUrl(localMatch.coverUrl);
        if (clean) {
          initialHits[name] = clean;
        }
      }
      toFetch.push(name);
    }

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      if (Object.keys(initialHits).length > 0) {
        setAvatarMap((prev) => ({ ...prev, ...initialHits }));
      }
      for (const name of toFetch) {
        const k = canonicalizeArtistString(name) || name.toLowerCase();
        const cancelOne = fetchFastestArtistAvatar(name, (url) => {
          if (cancelled) return;
          setCachedAvatar(k, url);
          setAvatarMap((prev) => (prev[name] === url ? prev : { ...prev, [name]: url }));
        });
        cancelFns.push(cancelOne);
      }
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      for (const fn of cancelFns) fn();
    };
  }, [artistsKey]);

  useEffect(() => {
    if (!artistsKey) {
      isClosingRef.current = false;
      return;
    }
    isClosingRef.current = false;
    if (sheetRef.current) {
      sheetRef.current.style.transition = "";
      sheetRef.current.style.transform = "";
    }
    if (backdropRef.current) {
      backdropRef.current.style.transition = "";
      backdropRef.current.style.opacity = "";
    }
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setSheetVisible(true);
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [artistsKey]);

  const requestClose = useCallback(
    (afterClose?: () => void) => {
      if (isClosingRef.current) return;
      isClosingRef.current = true;
      setIsClosing(true);
      setSheetVisible(false);
      const reduced = prefersReducedMotion();
      const exitMs = reduced ? 140 : 200;
      const mobile = isMobileViewport();
      if (sheetRef.current) {
        sheetRef.current.style.transition = reduced
          ? `opacity ${exitMs}ms cubic-bezier(0.23, 1, 0.32, 1)`
          : mobile
            ? `transform ${exitMs}ms cubic-bezier(0.32, 0.72, 0, 1)`
            : `transform ${exitMs}ms cubic-bezier(0.32, 0.72, 0, 1), opacity ${exitMs}ms cubic-bezier(0.23, 1, 0.32, 1)`;
        sheetRef.current.style.transform = reduced
          ? "translate3d(0, 0, 0)"
          : mobile
            ? "translate3d(0, 100%, 0)"
            : "translate3d(0, 14px, 0) scale(0.97)";
        if (reduced || !mobile) {
          sheetRef.current.style.opacity = "0";
        }
      }
      if (backdropRef.current) {
        backdropRef.current.style.transition = `opacity ${exitMs}ms cubic-bezier(0.23, 1, 0.32, 1)`;
        backdropRef.current.style.opacity = "0";
      }
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        isClosingRef.current = false;
        const dlg = dialogRef.current;
        if (dlg?.open) {
          try {
            dlg.close();
          } catch {}
        }
        onClose();
        afterClose?.();
      }, exitMs);
    },
    [isMobileViewport, onClose, prefersReducedMotion],
  );

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    return registerBackButtonHandler(() => {
      requestClose();
      return true;
    });
  }, [isOpen, requestClose]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isClosingRef.current || e.button !== 0 || !isMobileViewport() || dragRef.current) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, [role='button']")) return;
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startTime: performance.now(),
      active: true,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    if (sheetRef.current) sheetRef.current.style.transition = "none";
    if (backdropRef.current) backdropRef.current.style.transition = "none";
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !drag.active || e.pointerId !== drag.pointerId) return;
    const rawDy = e.clientY - drag.startY;
    const dy = rawDy < 0 ? -(Math.abs(rawDy) * 0.25) / (1 + Math.abs(rawDy) / 180) : rawDy;
    if (sheetRef.current) {
      sheetRef.current.style.transform = `translate3d(0, ${dy}px, 0)`;
    }
    if (backdropRef.current && rawDy >= 0) {
      const progress = Math.min(1, rawDy / 320);
      backdropRef.current.style.opacity = String(Math.max(0.18, 1 - progress * 0.72));
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    const elapsed = Math.max(1, performance.now() - drag.startTime);
    const rawDy = e.clientY - drag.startY;
    const velocity = rawDy > 0 ? rawDy / elapsed : 0;
    if (rawDy > 72 || (rawDy > 22 && velocity > 0.11)) {
      requestClose();
      return;
    }
    if (sheetRef.current) {
      sheetRef.current.style.transition = "transform 280ms cubic-bezier(0.32, 0.72, 0, 1)";
      sheetRef.current.style.transform = "translate3d(0, 0, 0)";
    }
    if (backdropRef.current) {
      backdropRef.current.style.transition = "opacity 200ms cubic-bezier(0.23, 1, 0.32, 1)";
      backdropRef.current.style.opacity = "1";
    }
  };

  if (!isOpen || !artists) return null;

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-modal="true"
      aria-label={lang === "fa" ? "انتخاب خواننده" : "Select Artist"}
      data-testid="artist-picker-sheet"
      data-state={isClosing ? "closing" : sheetVisible ? "open" : "opening"}
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
      className="sf-artist-picker-dialog fixed inset-0 z-[170] m-0 h-dvh w-screen max-w-none max-h-none border-0 bg-transparent p-0 outline-none overflow-hidden"
    >
      <div
        ref={backdropRef}
        style={{
          opacity: sheetVisible ? 1 : 0,
          transition: isClosing
            ? "opacity 200ms cubic-bezier(0.23, 1, 0.32, 1)"
            : "opacity 220ms cubic-bezier(0.23, 1, 0.32, 1)",
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            requestClose();
          }
        }}
        className="flex h-full w-full items-end sm:items-center justify-center bg-black/62 p-0 sm:p-4"
      >
        <div
          ref={sheetRef}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          style={{
            transition: isClosing
              ? undefined
              : "transform 280ms cubic-bezier(0.32, 0.72, 0, 1)",
          }}
          className={`relative w-full max-w-md overflow-hidden rounded-t-[30px] sm:rounded-[28px] bg-[#f8f9fc]/98 dark:bg-[#141620]/96 text-[var(--sf-text)] shadow-[0_24px_70px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.18)] border-t border-x sm:border border-black/[0.08] dark:border-white/[0.14] will-change-transform [contain:layout_style_paint] [backface-visibility:hidden] touch-pan-x select-none pb-[max(2.75rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.5rem))] sm:pb-5 ${
            sheetVisible
              ? "translate-y-0 sm:scale-100 opacity-100"
              : "translate-y-full sm:translate-y-3 sm:scale-[0.97] opacity-100 sm:opacity-0"
          }`}
        >
          <div className="w-10 h-1 rounded-full bg-black/20 dark:bg-white/25 mx-auto mt-2.5 sm:hidden" />

          <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-3 border-b border-black/[0.06] dark:border-white/[0.08]">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="h-9 w-9 shrink-0 rounded-2xl bg-indigo-500/12 dark:bg-white/[0.09] text-indigo-600 dark:text-white inline-flex items-center justify-center">
                <UsersThreeIcon size={18} weight="duotone" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="text-[15px] font-black tracking-tight text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "انتخاب خواننده" : "Choose Artist"}
                </h2>
                <p className="text-[11px] font-medium text-[var(--sf-muted)] tabular-nums">
                  {lang === "fa"
                    ? `${formatNum(artists.length)} هنرمند در این آهنگ`
                    : `${artists.length} artists on this track`}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => requestClose()}
              aria-label={t("close")}
              className="h-10 w-10 min-h-[44px] min-w-[44px] shrink-0 rounded-full inline-flex items-center justify-center bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:hover:bg-white/[0.16] text-[var(--sf-text)] transition-[transform,background-color] duration-150 active:scale-[0.94] cursor-pointer"
            >
              <XIcon size={17} weight="bold" aria-hidden="true" />
            </button>
          </div>

          <div className="px-3 py-2.5 max-h-[55dvh] overflow-y-auto space-y-1.5">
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
                className="w-full min-h-[58px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl bg-black/[0.03] hover:bg-black/[0.06] dark:bg-white/[0.055] dark:hover:bg-white/[0.11] border border-black/[0.04] dark:border-white/[0.07] text-start transition-[transform,background-color] duration-150 active:scale-[0.97] cursor-pointer"
              >
                <span className="flex items-center gap-3 min-w-0">
                  <ArtistPickerAvatar name={name} url={avatarMap[name]} />
                  <span className="text-[14px] font-bold text-[var(--sf-text)] truncate">
                    <bdi>{name}</bdi>
                  </span>
                </span>
                {dir === "rtl" ? (
                  <CaretLeftIcon size={16} weight="bold" className="text-[var(--sf-muted)] shrink-0" aria-hidden="true" />
                ) : (
                  <CaretRightIcon size={16} weight="bold" className="text-[var(--sf-muted)] shrink-0" aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
        </div>
      </div>
    </dialog>
  );
}
