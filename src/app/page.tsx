"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  CaretLeftIcon,
  CaretRightIcon,
  FireIcon,
  LockKeyIcon,
  PauseIcon,
  PlayIcon,
  SignInIcon,
} from "@phosphor-icons/react";
import {
  api,
  clearCatalogCache,
  getCachedCatalogPlaylists,
  getCachedCatalogTracks,
  getPlaylistDetailHref,
  getTrackDetailHref,
} from "@/lib/api";
import {
  FALLBACK_PLAYLISTS,
  FALLBACK_TRACKS,
} from "@/lib/fallbackSeedData";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { OptimizedTrackImage } from "@/components/OptimizedTrackImage";
import { PlaylistMosaic } from "@/components/PlaylistMosaic";
import { PullToRefresh } from "@/components/PullToRefresh";
import { VirtualizedTrackGrid } from "@/components/VirtualizedTrackGrid";
import { useDownloadedTracks } from "@/lib/downloadManager";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import {
  buildPersonalizedMixes,
  classifyTasteStyleFromTrack,
  computeUserTasteProfile,
  getListeningProfile,
  createEmptyProfile,
  getReplayLogStore,
  getStyleDiscoveryQuery,
  getStyleLabel,
  pickPersonalizedHeroTrack,
  scoreTrackForUserTaste,
} from "@/lib/listeningPersonalization";
import { isServerCatalogTrack } from "@/lib/smartMetadataResolver";
import { isPlaylistContextPlaying } from "@/lib/trackIdentity";
import { isYouTubeDirectAvailable, searchYouTubeDirect } from "@/lib/youtubeDirect";
import type { Playlist, Track } from "@/lib/types";

const HYBRID_RECS_CACHE_KEY = "soundify_hybrid_recs_v1";
const HYBRID_RECS_TTL_MS = 30 * 60 * 1000;

function getDailyPlaysScore(tr: Track): number {
  return tr.dailyPlaysCount ?? tr.playsToday ?? tr.todayPlays ?? tr.playsCount ?? 0;
}

class HomeSectionErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(err: unknown) {
    console.warn("HomeSectionErrorBoundary recovered section:", err);
  }

  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

const subscribeToHydration = () => () => {};

export default function HomePage() {
  const { user, loading: authLoading, openAuthDialog } = useAuth();
  const { t, pickText, formatNum, lang } = useI18n();
  const { currentTrack, isPlaying, playbackContextId, playTrack, togglePlay } = usePlayer();
  const { downloadedTracks } = useDownloadedTracks();

  // Never expose bundled fallback archive tracks to guests or locked accounts.
  const historyReady = React.useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [deviceTracks, setTracks] = useState<Track[]>(() => getCachedCatalogTracks() ?? []);
  const [devicePlaylists, setPlaylists] = useState<Playlist[]>(() => getCachedCatalogPlaylists() ?? []);
  const [archiveLockState, setArchiveLockState] = useState<{
    locked: boolean;
    reason?: string;
    errorFa?: string;
    checked: boolean;
  }>({ locked: false, checked: false });
  const tracks = historyReady ? deviceTracks : [];
  const playlists = historyReady ? devicePlaylists : [];
  const [hybridRecs, setHybridRecs] = useState<Track[]>([]);
  const [homePageTab, setHomePageTab] = useState(0);
  const HOME_TRACKS_PER_TAB = 16;
  const trendingSectionRef = useRef<HTMLElement | null>(null);
  const hasCachedCatalogRef = useRef(deviceTracks.length > 0);
  const hybridAnchorRef = useRef<HTMLDivElement | null>(null);
  const [hybridSectionNearViewport, setHybridSectionNearViewport] = useState(
    () => typeof window !== "undefined" && typeof IntersectionObserver === "undefined",
  );

  const safeTracks = useMemo(
    () =>
      (Array.isArray(tracks) ? tracks : []).filter(
        (tr): tr is Track => isServerCatalogTrack(tr),
      ),
    [tracks],
  );

  const userId = user?.id ?? null;
  const canAccessArchive = user?.canAccessArchive;
  const hasUser = Boolean(user);

  useEffect(() => {
    let active = true;
    if (!authLoading && !hasUser) {
      queueMicrotask(() => {
        if (!active) return;
        clearCatalogCache();
        setTracks([]);
        setPlaylists([]);
        setHybridRecs([]);
        setArchiveLockState({ locked: true, reason: "auth_required", checked: true });
      });
      return () => {
        active = false;
      };
    }

    const fetchCatalog = () => {
      if (!hasUser) return;
      api.getTracks()
        .then((tRes) => {
          if (!active) return;
          if (tRes?.archiveLocked) {
            React.startTransition(() => {
              setTracks([]);
              setPlaylists([]);
              setHybridRecs([]);
              setArchiveLockState({
                locked: true,
                reason: tRes.archiveReason,
                errorFa: tRes.errorFa,
                checked: true,
              });
            });
            return;
          }
          React.startTransition(() => {
            setArchiveLockState({ locked: false, checked: true });
            if (Array.isArray(tRes?.tracks)) {
              setTracks(tRes.tracks.filter((tr): tr is Track => isServerCatalogTrack(tr)));
            }
          });
        })
        .catch(() => {});

      api.getPlaylists()
        .then((pRes) => {
          if (!active) return;
          if (pRes?.archiveLocked) {
            React.startTransition(() => {
              setPlaylists([]);
            });
            return;
          }
          if (Array.isArray(pRes?.playlists)) {
            React.startTransition(() => {
              setPlaylists(pRes.playlists.filter((pl): pl is Playlist => Boolean(pl && typeof pl.id === "string" && pl.id)));
            });
          }
        })
        .catch(() => {});
    };

    const onServerChanged = () => {
      fetchCatalog();
    };
    window.addEventListener("soundify-server-changed", onServerChanged);

    let fetchTimer = 0;
    let rafId = 0;
    if (hasUser && !(hasCachedCatalogRef.current && authLoading)) {
      const delayMs = hasCachedCatalogRef.current ? 320 : 140;
      rafId = window.requestAnimationFrame(() => {
        fetchTimer = window.setTimeout(fetchCatalog, delayMs);
      });
    }

    return () => {
      active = false;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (fetchTimer) window.clearTimeout(fetchTimer);
      window.removeEventListener("soundify-server-changed", onServerChanged);
    };
  }, [userId, canAccessArchive, authLoading]);

  const totalTabs = Math.max(1, Math.ceil(safeTracks.length / HOME_TRACKS_PER_TAB));
  const activeTab = Math.min(homePageTab, totalTabs - 1);
  const paginationScrollRef = useRef<HTMLDivElement>(null);
  const hasMountedPaginationRef = useRef(false);

  useEffect(() => {
    if (!hasMountedPaginationRef.current) {
      hasMountedPaginationRef.current = true;
      return;
    }
    const container = paginationScrollRef.current;
    if (!container || container.scrollWidth <= container.clientWidth + 2) return;
    const activeBtn = container.querySelector<HTMLElement>(`[data-page-tab="${activeTab}"]`);
    if (!activeBtn) return;
    const containerRect = container.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    const delta = (btnRect.left + btnRect.width / 2) - (containerRect.left + containerRect.width / 2);
    if (Math.abs(delta) > 4) {
      container.scrollBy({ left: delta, behavior: "smooth" });
    }
  }, [activeTab, totalTabs]);

  const currentTrackId = currentTrack?.id ?? null;

  const userTasteProfile = useMemo(() => {
    if (!user) return null;
    try {
      return computeUserTasteProfile(getListeningProfile(), getReplayLogStore());
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, currentTrackId]);

  const fallbackFeatured = useMemo(() => {
    if (!safeTracks.length) return null;
    return (
      [...safeTracks].sort((a, b) => {
        const diff = getDailyPlaysScore(b) - getDailyPlaysScore(a);
        if (diff !== 0) return diff;
        return (b.playsCount ?? 0) - (a.playsCount ?? 0);
      })[0] ?? safeTracks[0]
    );
  }, [safeTracks]);

  const featured = useMemo(() => {
    if (!safeTracks.length) return null;
    if (user && userTasteProfile) {
      return pickPersonalizedHeroTrack(safeTracks, userTasteProfile, fallbackFeatured);
    }
    return fallbackFeatured;
  }, [safeTracks, user, userTasteProfile, fallbackFeatured]);
  const featuredPlaying = featured && currentTrack?.id === featured.id && isPlaying;

  // Smart Hybrid recommendations: prioritize server catalog tracks matching user's style/volume,
  // and backfill online discoveries (30-min cache) when server coverage is sparse (< 8 tracks).
  const styleMatchedCatalogRecs = useMemo(() => {
    if (!user || !userTasteProfile || userTasteProfile.totalListens < 2) return [];
    const topStyle = userTasteProfile.topStyle;
    const matches = safeTracks
      .filter((tr) => {
        if (!topStyle || topStyle === "unknown") return true;
        return classifyTasteStyleFromTrack(tr) === topStyle;
      })
      .map((tr) => ({ tr, score: scoreTrackForUserTaste(tr, userTasteProfile) }))
      .sort((a, b) => b.score - a.score)
      .map((x) => x.tr);
    return matches.slice(0, 12);
  }, [safeTracks, user, userTasteProfile]);

  useEffect(() => {
    if (hybridSectionNearViewport || typeof IntersectionObserver === "undefined") return;
    const anchor = hybridAnchorRef.current;
    if (!anchor) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setHybridSectionNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: "320px 0px" },
    );
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [hybridSectionNearViewport]);

  useEffect(() => {
    if (!hybridSectionNearViewport || !user || !userTasteProfile || userTasteProfile.totalListens < 2) {
      return;
    }
    const topStyle = userTasteProfile.topStyle;
    if (!topStyle || styleMatchedCatalogRecs.length >= 8) {
      return;
    }
    const topArtistName = userTasteProfile.topArtists[0]?.displayName;
    const cacheSignature = `${user.id}:${topStyle}:${topArtistName || ""}`;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      try {
        const rawCache = window.localStorage.getItem(HYBRID_RECS_CACHE_KEY);
        if (rawCache) {
          const parsed = JSON.parse(rawCache) as { key?: string; ts?: number; tracks?: Track[] };
          if (parsed?.key === cacheSignature && parsed.ts && Date.now() - parsed.ts < HYBRID_RECS_TTL_MS && Array.isArray(parsed.tracks) && parsed.tracks.length > 0) {
            if (!cancelled) setHybridRecs(parsed.tracks);
            return;
          }
        }
      } catch {}

      const q = getStyleDiscoveryQuery(topStyle, topArtistName);
      void (async () => {
        try {
          const online: Track[] = isYouTubeDirectAvailable()
            ? (await searchYouTubeDirect(q, 8).catch(() => [])) || []
            : ((await api.searchExternal(q, "youtube", 8).catch(() => ({ results: [] }))) as { results?: Track[] }).results || [];
          if (cancelled) return;
          const filtered = online.filter((t) => Boolean(t && t.id && !styleMatchedCatalogRecs.some((s) => s.id === t.id))).slice(0, 8);
          setHybridRecs(filtered);
          if (filtered.length > 0) {
            try {
              window.localStorage.setItem(HYBRID_RECS_CACHE_KEY, JSON.stringify({ key: cacheSignature, ts: Date.now(), tracks: filtered }));
            } catch {}
          }
        } catch {
          // Non-blocking background discovery
        }
      })();
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [hybridSectionNearViewport, user, userTasteProfile, styleMatchedCatalogRecs]);

  const hybridTasteShelfTracks = useMemo(() => {
    if (!user || !userTasteProfile || userTasteProfile.totalListens < 2) return [];
    const seen = new Set<string>();
    const combined: Track[] = [];
    const allowOnlineBackfill = Boolean(userTasteProfile.topStyle) && styleMatchedCatalogRecs.length < 8;
    const sourceList = allowOnlineBackfill ? [...styleMatchedCatalogRecs, ...hybridRecs] : styleMatchedCatalogRecs;
    for (const tr of sourceList) {
      if (!tr || !tr.id || seen.has(tr.id)) continue;
      seen.add(tr.id);
      combined.push(tr);
      if (combined.length >= 12) break;
    }
    return combined;
  }, [user, userTasteProfile, styleMatchedCatalogRecs, hybridRecs]);

  // Real Recently Played (2x2 Quick Resume grid): local listening history first, cleanly backfilled from catalog
  const quickResumeTracks = useMemo(() => {
    const byId = new Map(safeTracks.map((tr) => [tr.id, tr]));
    const picked: Track[] = [];
    const seen = new Set<string>();

    if (currentTrackId && (!featured || currentTrackId !== featured.id)) {
      const activeCatalogTrack = byId.get(currentTrackId);
      if (activeCatalogTrack) {
        seen.add(activeCatalogTrack.id);
        picked.push(activeCatalogTrack);
      }
    }

    try {
      const recentEntries = (historyReady ? Object.values(getListeningProfile().tracks) : [])
        .filter((s) => Boolean(s?.trackId))
        .sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0));

      for (const entry of recentEntries) {
        if (picked.length >= 4) break;
        const resolved = byId.get(entry.trackId) ?? entry.trackSnapshot;
        if (!resolved || !resolved.id || seen.has(resolved.id)) continue;
        seen.add(resolved.id);
        picked.push(resolved);
      }
    } catch {
      // ignore storage read errors
    }

    for (const tr of safeTracks) {
      if (picked.length >= 4) break;
      if (featured && tr.id === featured.id) continue;
      if (seen.has(tr.id)) continue;
      seen.add(tr.id);
      picked.push(tr);
    }

    return picked.slice(0, 4);
  }, [safeTracks, featured, currentTrackId, historyReady]);

  const downloadedTrackItems = useMemo(
    () => downloadedTracks.map((d) => d.track).filter((tr): tr is Track => Boolean(tr && tr.id)),
    [downloadedTracks],
  );

  const personalizedMixes = useMemo(() => {
    try {
      const likedOnly = safeTracks.filter((tr) => Boolean(tr.likedByMe));
      if (user) {
        return buildPersonalizedMixes(safeTracks, downloadedTrackItems, likedOnly, lang, undefined, { serverOnly: false });
      }
      return buildPersonalizedMixes(safeTracks, [], likedOnly, lang, historyReady ? undefined : createEmptyProfile(), { serverOnly: true });
    } catch {
      return [];
    }
  }, [lang, safeTracks, downloadedTrackItems, user, historyReady]);

  const handleRefresh = async () => {
    try {
      const [tRes, pRes] = await Promise.allSettled([
        api.getTracks(),
        api.getPlaylists(),
      ]);
      if (tRes.status === "fulfilled" && Array.isArray(tRes.value?.tracks) && tRes.value.tracks.length > 0) {
        setTracks(tRes.value.tracks.filter((tr): tr is Track => Boolean(tr && typeof tr.id === "string" && tr.id)));
      }
      if (pRes.status === "fulfilled" && Array.isArray(pRes.value?.playlists) && pRes.value.playlists.length > 0) {
        setPlaylists(pRes.value.playlists.filter((pl): pl is Playlist => Boolean(pl && typeof pl.id === "string" && pl.id)));
      }
    } catch {
      // ignore
    }
  };

  if (historyReady && !authLoading && !user) {
    return (
      <div className="mx-auto max-w-md py-12 px-4">
        <div className="sf-lg-surface rounded-[28px] p-7 text-center space-y-5 border border-black/[0.08] dark:border-white/[0.12] shadow-xl">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-3xl bg-emerald-500/15 text-emerald-500 ring-1 ring-emerald-500/25">
            <LockKeyIcon size={34} weight="duotone" aria-hidden="true" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-black text-slate-950 dark:text-white">
              {pickText("Sign in to unlock Soundify", "برای باز شدن لیست موزیک‌ها وارد شوید")}
            </h1>
            <p className="text-sm leading-relaxed text-[var(--sf-muted)] dark:text-zinc-300">
              {pickText(
                "The Soundify music list is hidden until you sign in or create an account.",
                "لیست موزیک‌های ساندیفای برای کاربرانی که وارد نشده‌اند مخفی است. برای باز شدن آن وارد حساب کاربری خود شوید یا یک اکانت بسازید.",
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              void triggerHapticFeedback("selection");
              openAuthDialog();
            }}
            className="sf-press w-full inline-flex items-center justify-center gap-2 rounded-full bg-emerald-500 hover:bg-emerald-400 active:scale-[0.97] transition-[transform,background-color] px-6 py-3.5 text-sm font-extrabold text-zinc-950 shadow-lg cursor-pointer"
          >
            <SignInIcon size={18} weight="bold" aria-hidden="true" />
            <span>{pickText("Sign In / Create Account", "ورود / ثبت‌نام")}</span>
          </button>
        </div>
      </div>
    );
  }

  if (historyReady && user && archiveLockState.checked && archiveLockState.locked) {
    const isGlobalClose = archiveLockState.reason === "globally_disabled";
    return (
      <div className="mx-auto max-w-md py-12 px-4">
        <div className="sf-lg-surface rounded-[28px] p-7 text-center space-y-4 border border-amber-500/25 shadow-xl">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-3xl bg-amber-500/15 text-amber-500 ring-1 ring-amber-500/25">
            <LockKeyIcon size={34} weight="duotone" aria-hidden="true" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-black text-slate-950 dark:text-white">
              {isGlobalClose
                ? pickText("Archive Temporarily Closed", "آرشیو ساندیفای موقتاً بسته است")
                : pickText("Archive Access Restricted", "دسترسی به آرشیو محدود شده است")}
            </h1>
            <p className="text-sm leading-relaxed text-[var(--sf-muted)] dark:text-zinc-300">
              {archiveLockState.errorFa ||
                (isGlobalClose
                  ? pickText(
                      "The administrator has temporarily closed access to the Soundify archive for all users.",
                      "دسترسی به آرشیو ساندیفای هم‌اکنون به‌صورت موقت توسط مدیر برای همه کاربران بسته است.",
                    )
                  : pickText(
                      "Your account does not currently have permission to access the Soundify archive.",
                      "دسترسی حساب کاربری شما به آرشیو ساندیفای توسط مدیر غیرفعال شده است.",
                    ))}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <PullToRefresh onRefresh={handleRefresh}>
      <div className="mx-auto max-w-7xl space-y-6 sm:space-y-7">
        {/* Initial Cold-Open Loading Skeleton (only while authenticated catalog fetch is in flight) */}
        {historyReady &&
          !archiveLockState.locked &&
          safeTracks.length === 0 &&
          (authLoading || (Boolean(user) && !archiveLockState.checked)) && (
            <div
              data-testid="home-loading-skeleton"
              aria-busy="true"
              aria-live="polite"
              aria-label={pickText("Loading music catalog...", "در حال بارگذاری آهنگ‌ها...")}
              className="space-y-6 sm:space-y-7"
            >
              <div className="relative overflow-hidden rounded-[26px] sm:rounded-[30px] aspect-[16/10] sm:aspect-[21/9] min-h-[214px] max-h-[268px] sm:max-h-[340px] border border-black/[0.08] dark:border-white/[0.11] bg-slate-200/75 dark:bg-white/[0.06] animate-pulse p-4 sm:p-6 flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 rounded-full bg-white/75 dark:bg-white/[0.12] border border-black/[0.06] dark:border-white/[0.16] px-3.5 py-1.5 text-[11.5px] font-bold text-slate-700 dark:text-white/90">
                    <span className="h-3 w-3 rounded-full border-2 border-emerald-500/35 border-t-emerald-500 animate-spin" aria-hidden="true" />
                    <span>{pickText("Loading songs...", "در حال بارگذاری آهنگ‌ها...")}</span>
                  </span>
                </div>
                <div className="flex items-end justify-between gap-3">
                  <div className="space-y-2.5 flex-1 max-w-[68%]">
                    <div className="h-7 sm:h-9 w-3/4 rounded-full bg-black/[0.08] dark:bg-white/[0.12]" />
                    <div className="h-4 w-2/5 rounded-full bg-black/[0.06] dark:bg-white/[0.09]" />
                  </div>
                  <div className="h-11 w-24 shrink-0 rounded-full bg-black/[0.08] dark:bg-white/[0.14]" />
                </div>
              </div>

              <div className="space-y-3">
                <div className="h-6 w-28 rounded-full bg-black/[0.07] dark:bg-white/[0.08] animate-pulse" />
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
                  {[0, 1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className="flex items-center gap-2.5 h-[58px] px-2 rounded-[18px] bg-white/75 dark:bg-white/[0.045] border border-black/[0.06] dark:border-white/[0.08] animate-pulse"
                    >
                      <div className="h-[42px] w-[42px] shrink-0 rounded-[12px] bg-black/[0.08] dark:bg-white/[0.10]" />
                      <div className="min-w-0 flex-1 space-y-2 pe-1">
                        <div className="h-3 w-4/5 rounded-full bg-black/[0.08] dark:bg-white/[0.10]" />
                        <div className="h-2.5 w-1/2 rounded-full bg-black/[0.06] dark:bg-white/[0.07]" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-3">
                <div className="h-6 w-36 rounded-full bg-black/[0.07] dark:bg-white/[0.08] animate-pulse" />
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
                  {[0, 1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className={`rounded-[22px] p-2.5 space-y-2.5 bg-white/75 dark:bg-white/[0.045] border border-black/[0.06] dark:border-white/[0.08] animate-pulse ${
                        idx >= 2 ? "hidden sm:block" : ""
                      }`}
                    >
                      <div className="aspect-square w-full rounded-[15px] bg-black/[0.08] dark:bg-white/[0.09]" />
                      <div className="space-y-1.5 px-1 pb-1">
                        <div className="h-3.5 w-3/4 rounded-full bg-black/[0.08] dark:bg-white/[0.10]" />
                        <div className="h-2.5 w-1/2 rounded-full bg-black/[0.06] dark:bg-white/[0.07]" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

        {/* 1. Editorial Full-Bleed Hero Spotlight (Concept 1 — Apple Music Liquid Glass Editorial) */}
        {featured && (
          <HomeSectionErrorBoundary>
            <section aria-label={t("heroBadge")}>
              <div className="[contain:layout_paint] group relative overflow-hidden rounded-[26px] sm:rounded-[30px] aspect-[16/10] sm:aspect-[21/9] min-h-[214px] max-h-[268px] sm:max-h-[340px] border border-black/[0.08] dark:border-white/[0.13] shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_16px_38px_rgba(0,0,0,0.34)] bg-[#0b0e14]">
                <img
                  src={featured.coverUrl}
                  alt={pickText(featured.title, featured.titleFa)}
                  decoding="async"
                  fetchPriority="high"
                  onError={(e) => {
                    const img = e.currentTarget as HTMLImageElement;
                    img.onerror = null;
                    img.src = "/icons/icon-192.png";
                  }}
                  className={`absolute inset-0 h-full w-full object-cover object-center transition-transform duration-700 ease-out ${
                    featuredPlaying ? "scale-[1.03]" : "group-hover:scale-[1.02]"
                  }`}
                />

                {/* Smooth cinematic dark scrim for guaranteed WCAG AA contrast over any artwork */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#06080d]/92 via-[#06080d]/38 to-[#06080d]/18"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    background: `radial-gradient(circle at 82% 16%, ${featured.accentColor || "#14b8a6"}33 0%, transparent 52%)`,
                  }}
                />

                <div className="relative z-10 flex h-full flex-col justify-between p-4 sm:p-6">
                  {/* Top-start frosted editorial badge */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center rounded-full bg-black/55 md:bg-black/42 md:backdrop-blur-md border border-white/20 px-3.5 py-1 text-[11.5px] font-bold text-white/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]">
                      {lang === "fa" ? "پیشنهاد امروز" : t("heroBadge")}
                    </span>
                  </div>

                  {/* Bottom row: Title & Artist on start, frosted Play pill on end */}
                  <div className="flex items-end justify-between gap-3">
                    <Link
                      href={getTrackDetailHref(featured.id)}
                      className="min-w-0 flex-1 space-y-1 text-start group/title"
                    >
                      <h2 className="text-[22px] sm:text-[34px] font-black tracking-tight leading-[1.15] text-white line-clamp-2 drop-shadow-[0_2px_10px_rgba(0,0,0,0.45)] group-hover/title:underline decoration-white/40 underline-offset-4">
                        {pickText(featured.title, featured.titleFa)}
                      </h2>
                      <p className="text-[13px] sm:text-[15px] font-semibold text-white/75 truncate">
                        {pickText(featured.artistName, featured.artistNameFa)}
                      </p>
                    </Link>

                    <button
                      type="button"
                      onClick={() => {
                        void triggerHapticFeedback("playPause");
                        if (featuredPlaying) {
                          togglePlay();
                        } else {
                          playTrack(featured, safeTracks);
                        }
                      }}
                      aria-label={featuredPlaying ? t("pause") : t("playNow")}
                      className={`shrink-0 inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-full text-[13.5px] font-bold md:backdrop-blur-xl transition-all active:scale-95 cursor-pointer ${
                        featuredPlaying
                          ? "bg-white text-slate-950 border border-white shadow-[0_10px_24px_rgba(0,0,0,0.35)]"
                          : "bg-white/22 md:bg-white/18 hover:bg-white/26 text-white border border-white/28 shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_10px_24px_rgba(0,0,0,0.35)]"
                      }`}
                    >
                      <span>{featuredPlaying ? t("pause") : lang === "fa" ? "پخش" : "Play"}</span>
                      {featuredPlaying ? (
                        <PauseIcon size={16} weight="fill" aria-hidden="true" />
                      ) : (
                        <PlayIcon size={16} weight="fill" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </HomeSectionErrorBoundary>
        )}

        {/* 2. Recently Played / Quick Resume 2x2 Compact Grid */}
        {quickResumeTracks.length > 0 && (
          <HomeSectionErrorBoundary>
            <section aria-label={pickText("Recently Played", "پخش اخیر")} className="space-y-3">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <h2 className="text-[19px] sm:text-[21px] font-black tracking-tight text-slate-950 dark:text-white">
                  {pickText("Recently Played", "پخش اخیر")}
                </h2>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
                {quickResumeTracks.map((tr) => {
                  const isActiveTrack = currentTrack?.id === tr.id;
                  const isTrackPlaying = isActiveTrack && isPlaying;
                  return (
                    <button
                      key={tr.id}
                      type="button"
                      onClick={() => {
                        void triggerHapticFeedback("playPause");
                        if (isActiveTrack) {
                          togglePlay();
                        } else {
                          playTrack(tr, quickResumeTracks, 0, true);
                        }
                      }}
                      className={`group flex items-center gap-2.5 h-[58px] px-2 rounded-[18px] text-start transition-all active:scale-[0.98] cursor-pointer border ${
                        isActiveTrack
                          ? "bg-emerald-500/[0.12] dark:bg-white/[0.11] border-emerald-500/35 dark:border-white/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                          : "bg-white/88 hover:bg-white dark:bg-white/[0.055] dark:hover:bg-white/[0.095] border-black/[0.07] dark:border-white/[0.09] shadow-[0_4px_14px_rgba(15,23,42,0.04)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)]"
                      }`}
                    >
                      <div className="relative h-[42px] w-[42px] shrink-0 overflow-hidden rounded-[12px] bg-black/15 dark:bg-white/10 shadow-sm">
                        <OptimizedTrackImage
                          priority
                          size="thumb"
                          src={tr.coverUrl}
                          alt={pickText(tr.title, tr.titleFa)}
                          accentColor={tr.accentColor}
                          trackId={tr.id}
                          trackTitle={tr.title}
                          artistName={tr.artistName}
                          pageUrl={tr.pageUrl}
                          audioUri={tr.audioUrl}
                          className="h-full w-full object-cover"
                        />
                        {isTrackPlaying && (
                          <span
                            aria-hidden="true"
                            className="absolute inset-0 flex items-center justify-center bg-black/45 text-white"
                          >
                            <PauseIcon size={14} weight="fill" />
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1 pe-1 flex flex-col items-start">
                        <span
                          dir={/[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(pickText(tr.title, tr.titleFa)) ? "rtl" : "ltr"}
                          className={`block max-w-full text-[13px] font-bold leading-snug truncate ${
                            isActiveTrack
                              ? "text-emerald-700 dark:text-emerald-300"
                              : "text-slate-950 dark:text-white/95"
                          }`}
                        >
                          {pickText(tr.title, tr.titleFa)}
                        </span>
                        <span
                          dir={/[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(pickText(tr.artistName, tr.artistNameFa)) ? "rtl" : "ltr"}
                          className="block max-w-full text-[11px] font-medium text-slate-500 dark:text-zinc-400 truncate"
                        >
                          {pickText(tr.artistName, tr.artistNameFa)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          </HomeSectionErrorBoundary>
        )}

        {/* 3. Made For You — Horizontal Scroll-Snap Editorial Carousel (Mobile) / Grid (Desktop) */}
        {personalizedMixes.length > 0 && (
          <HomeSectionErrorBoundary>
            <section aria-label={pickText("Made For You", "ساخته‌شده برای شما")} className="space-y-3">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <h2 className="text-[19px] sm:text-[21px] font-black tracking-tight text-slate-950 dark:text-white">
                  {pickText("Made For You", "ساخته‌شده برای شما")}
                </h2>
                <span className="hidden sm:inline text-[11.5px] font-semibold text-[var(--sf-muted)]">
                  {pickText("Auto Artist & Daily Mixes", "میکس‌های هوشمند روزانه")}
                </span>
              </div>

              <div className="flex gap-3 overflow-x-auto snap-x snap-mandatory scroll-px-4 sm:scroll-px-0 pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:grid sm:grid-cols-3 lg:grid-cols-4 sm:gap-4 sm:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {personalizedMixes.map((mix, mixIdx) => {
                  const isMixPlaying = isPlaylistContextPlaying({
                    isPlaying,
                    currentTrack,
                    playbackContextId,
                    playlistId: mix.id,
                    tracks: mix.tracks,
                  });
                  return (
                    <div
                      key={mix.id}
                      className="sf-scroll-card group w-[calc((100%-0.75rem)/2)] sm:w-auto shrink-0 snap-start rounded-[22px] p-2.5 flex flex-col gap-2.5 bg-white/88 dark:bg-white/[0.05] border border-black/[0.07] dark:border-white/[0.09] shadow-[0_8px_20px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_10px_24px_rgba(0,0,0,0.28)]"
                    >
                      <div className="relative aspect-square w-full overflow-hidden rounded-[15px] shadow-md bg-black/20">
                        <Link href={getPlaylistDetailHref(mix.id)} className="block h-full w-full">
                          <PlaylistMosaic
                            coverUrls={mix.coverUrls}
                            tracks={mix.tracks}
                            coverText={lang === "fa" ? mix.titleFa : mix.title}
                            accentColor={mix.accentColor}
                            overlaySize="md"
                            reserveCornerAction
                            className="h-full w-full rounded-[15px]"
                            lazy={mixIdx >= 2}
                          />
                        </Link>
                        <button
                          type="button"
                          onClick={() => {
                            if (mix.tracks.length === 0) return;
                            void triggerHapticFeedback("playPause");
                            if (isMixPlaying) {
                              togglePlay();
                            } else {
                              playTrack(mix.tracks[0], mix.tracks, 0, true, `playlist:${mix.id}`);
                            }
                          }}
                          aria-label={`${t("playNow")}: ${lang === "fa" ? mix.titleFa : mix.title}`}
                          className="sf-press absolute bottom-2 end-2 flex h-9 w-9 items-center justify-center rounded-full text-slate-950 shadow-[0_6px_16px_rgba(0,0,0,0.45)] cursor-pointer"
                          style={{ backgroundColor: isMixPlaying ? "#10b981" : "#ffffff" }}
                        >
                          {isMixPlaying ? (
                            <PauseIcon size={15} weight="fill" />
                          ) : (
                            <PlayIcon size={15} weight="fill" className="translate-x-[0.5px]" />
                          )}
                        </button>
                      </div>
                      <Link href={getPlaylistDetailHref(mix.id)} className="min-w-0 space-y-0.5 px-0.5 w-full block">
                        <h3 className="font-bold text-[13.5px] sm:text-sm truncate text-slate-950 dark:text-white">
                          {lang === "fa" ? mix.titleFa : mix.title}
                        </h3>
                        <p className="text-[11px] text-[var(--sf-muted)] dark:text-zinc-400 truncate">
                          {lang === "fa" ? mix.subtitleFa : mix.subtitle}
                        </p>
                      </Link>
                    </div>
                  );
                })}
              </div>
            </section>
          </HomeSectionErrorBoundary>
        )}

        <div ref={hybridAnchorRef} className="h-0 w-full" aria-hidden="true" />

        {/* 3.5 Smart Hybrid Taste Shelf (Logged-in users with listening history) */}
        {hybridTasteShelfTracks.length > 0 && (
          <HomeSectionErrorBoundary>
            <section
              aria-label={pickText("Recommended For Your Taste", "پیشنهاد ویژه سلیقه شما")}
              className="space-y-3"
            >
              <div className="flex items-center justify-between gap-2 px-0.5">
                <h2 className="text-[19px] sm:text-[21px] font-black tracking-tight text-slate-950 dark:text-white">
                  {pickText("Recommended For Your Taste", "پیشنهاد ویژه سلیقه شما")}
                </h2>
                <span className="text-[11.5px] font-semibold text-emerald-600 dark:text-emerald-300 truncate max-w-[44%]">
                  {getStyleLabel(userTasteProfile?.topStyle, lang)}
                </span>
              </div>
              <div className="flex items-stretch gap-3 overflow-x-auto snap-x snap-mandatory scroll-px-4 sm:scroll-px-0 pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:grid sm:grid-cols-3 lg:grid-cols-4 sm:gap-4 sm:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {hybridTasteShelfTracks.slice(0, 8).map((tr) => {
                  const isRowCurrent = currentTrack?.id === tr.id;
                  const isRowPlaying = isRowCurrent && isPlaying;
                  const trTitle = pickText(tr.title, tr.titleFa);
                  const trArtist = pickText(tr.artistName, tr.artistNameFa);
                  return (
                    <button
                      key={`hybrid-${tr.id}`}
                      type="button"
                      onClick={() => {
                        void triggerHapticFeedback("playPause");
                        if (isRowCurrent) {
                          togglePlay();
                        } else {
                          playTrack(tr, hybridTasteShelfTracks, 0, true, "home:taste-hybrid");
                        }
                      }}
                      className="sf-press group w-[152px] sm:w-auto shrink-0 snap-start rounded-[20px] p-2 flex flex-col items-stretch gap-2 text-start bg-white/88 dark:bg-white/[0.05] border border-black/[0.07] dark:border-white/[0.09] shadow-[0_8px_20px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_10px_24px_rgba(0,0,0,0.28)] cursor-pointer transition-[transform,background-color] duration-150 active:scale-[0.97]"
                    >
                      <div className="relative aspect-square w-full shrink-0 overflow-hidden rounded-[14px] bg-black/20">
                        <OptimizedTrackImage
                          src={tr.coverUrl}
                          alt={trTitle}
                          trackId={tr.id}
                          trackTitle={tr.title}
                          artistName={tr.artistName}
                          pageUrl={tr.pageUrl}
                          size="thumb"
                          className="h-full w-full object-cover"
                        />
                        <span
                          className="absolute bottom-2 end-2 z-10 flex h-8 w-8 items-center justify-center rounded-full text-slate-950 shadow-md"
                          style={{ backgroundColor: isRowPlaying ? "#10b981" : "rgba(255,255,255,0.95)" }}
                        >
                          {isRowPlaying ? <PauseIcon size={13} weight="fill" /> : <PlayIcon size={13} weight="fill" className="translate-x-[0.5px]" />}
                        </span>
                      </div>
                      <div className="w-full min-w-0 px-0.5 space-y-0.5">
                        <p className="text-[12.5px] font-bold truncate text-slate-950 dark:text-white"><bdi>{trTitle}</bdi></p>
                        <p className="text-[11px] truncate text-[var(--sf-muted)] dark:text-zinc-400"><bdi>{trArtist}</bdi></p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          </HomeSectionErrorBoundary>
        )}

        {/* Trending Tracks */}
        {safeTracks.length > 0 && (
          <HomeSectionErrorBoundary>
            <section ref={trendingSectionRef} className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-lg sm:text-xl font-extrabold flex items-center gap-2 text-slate-900 dark:text-white">
                  <FireIcon size={22} weight="duotone" className="text-pink-600 dark:text-pink-400" aria-hidden="true" />
                  <span>{t("trendingNow")}</span>
                </h2>
              </div>

              {(() => {
                const pagedTracks = safeTracks.slice(
                  activeTab * HOME_TRACKS_PER_TAB,
                  (activeTab + 1) * HOME_TRACKS_PER_TAB,
                );

                const selectPageTab = (nextIdx: number) => {
                  void triggerHapticFeedback("selection");
                  setHomePageTab(nextIdx);
                  trendingSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                };
                const allPages = Array.from({ length: totalTabs }, (_, i) => i);

                return (
                  <>
                    <VirtualizedTrackGrid
                      tracks={pagedTracks}
                      queue={safeTracks}
                      playlists={playlists}
                      threshold={24}
                      onTrackUpdated={(updated) =>
                        setTracks((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
                      }
                    />

                  {totalTabs > 1 && (
                    <div className="flex justify-center pt-1">
                      <div
                        role="tablist"
                        aria-label={pickText("Home track pages", "صفحات لیست آهنگ‌ها")}
                        className="sf-lg-pagination-glass inline-flex items-center gap-1 rounded-full p-1 max-w-full"
                      >
                        <button
                          type="button"
                          disabled={activeTab === 0}
                          onClick={() => selectPageTab(Math.max(0, activeTab - 1))}
                          aria-label={pickText("Previous page", "صفحه قبلی")}
                          className="sf-lg-control-btn shrink-0 h-8 w-8 rounded-full flex items-center justify-center text-slate-700 dark:text-zinc-200 disabled:opacity-35 cursor-pointer disabled:cursor-default active:scale-95 transition-transform"
                        >
                          {lang === "fa" ? (
                            <CaretRightIcon size={15} weight="bold" aria-hidden="true" />
                          ) : (
                            <CaretLeftIcon size={15} weight="bold" aria-hidden="true" />
                          )}
                        </button>

                        <div
                          ref={paginationScrollRef}
                          data-testid="home-pagination-scroll"
                          className="flex items-center gap-1 overflow-x-auto no-scrollbar scroll-smooth touch-pan-x max-w-[min(228px,calc(100vw-136px))] sm:max-w-[360px] px-1"
                          style={
                            totalTabs > 5
                              ? {
                                  WebkitMaskImage:
                                    "linear-gradient(to right, transparent 0%, black 12px, black calc(100% - 12px), transparent 100%)",
                                  maskImage:
                                    "linear-gradient(to right, transparent 0%, black 12px, black calc(100% - 12px), transparent 100%)",
                                }
                              : undefined
                          }
                        >
                          {allPages.map((idx) => {
                            const isActive = idx === activeTab;
                            return (
                              <button
                                key={idx}
                                type="button"
                                role="tab"
                                data-page-tab={idx}
                                aria-selected={isActive}
                                onClick={() => selectPageTab(idx)}
                                className={`sf-lg-control-btn shrink-0 h-8 min-w-[32px] px-2.5 rounded-full text-xs font-bold tabular-nums transition-[transform,color,background-color] duration-150 active:scale-95 cursor-pointer select-none ${
                                  isActive
                                    ? "sf-lg-tab-lens-pill text-slate-950 dark:text-white shadow-sm"
                                    : "text-slate-600 dark:text-zinc-400 hover:text-slate-950 dark:hover:text-white"
                                }`}
                              >
                                {formatNum(idx + 1)}
                              </button>
                            );
                          })}
                        </div>

                        <button
                          type="button"
                          disabled={activeTab >= totalTabs - 1}
                          onClick={() => selectPageTab(Math.min(totalTabs - 1, activeTab + 1))}
                          aria-label={pickText("Next page", "صفحه بعدی")}
                          className="sf-lg-control-btn shrink-0 h-8 w-8 rounded-full flex items-center justify-center text-slate-700 dark:text-zinc-200 disabled:opacity-35 cursor-pointer disabled:cursor-default active:scale-95 transition-transform"
                        >
                          {lang === "fa" ? (
                            <CaretLeftIcon size={15} weight="bold" aria-hidden="true" />
                          ) : (
                            <CaretRightIcon size={15} weight="bold" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              );
            })()}
          </section>
          </HomeSectionErrorBoundary>
        )}
      </div>
    </PullToRefresh>
  );
}
