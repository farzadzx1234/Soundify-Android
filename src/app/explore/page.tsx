"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  CompassIcon,
  FireIcon,
  MagnifyingGlassIcon,
  MusicNotesSimpleIcon,
  PlayIcon,
  PauseIcon,
  PlaylistIcon,
  SparkleIcon,
} from "@phosphor-icons/react";
import {
  api,
  getCachedCatalogPlaylists,
  getCachedCatalogTracks,
  getPlaylistDetailHref,
} from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { Glass } from "@/components/GlassControls";
import { PlaylistMosaic } from "@/components/PlaylistMosaic";
import { PullToRefresh } from "@/components/PullToRefresh";
import { VirtualizedTrackGrid } from "@/components/VirtualizedTrackGrid";
import { useDownloadedTracks } from "@/lib/downloadManager";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { FALLBACK_PLAYLISTS, FALLBACK_TRACKS } from "@/lib/fallbackSeedData";
import {
  CONNECTED_ACCOUNTS_CHANGED_EVENT,
  getAllCachedConnectedTracksAsync,
} from "@/lib/connectedAccounts";
import {
  buildWeeklyCrossPlatformMixes,
  createEmptyProfile,
  getCachedWeeklyCrossPlatformMixes,
  type PersonalizedMix,
} from "@/lib/listeningPersonalization";
import { isPlaylistContextPlaying } from "@/lib/trackIdentity";
import type { Playlist, Track } from "@/lib/types";
import { mixes, getCachedDiscoveryMix, getDiscoveryMix, prefetchDiscoveryMixes } from "@/lib/discoveryMixes";

const subscribeToHydration = () => () => {};

function areCatalogListsEquivalent<T extends { id: string; title?: string; coverUrl?: string; coverUrls?: string[] }>(
  prev: T[],
  next: T[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  if (prev.length === 0) return true;
  const indices = [0, Math.floor(prev.length / 2), prev.length - 1];
  for (const idx of indices) {
    const a = prev[idx];
    const b = next[idx];
    if (!a || !b) return false;
    if (a.id !== b.id || a.title !== b.title || a.coverUrl !== b.coverUrl) return false;
    if (a.coverUrls?.[0] !== b.coverUrls?.[0]) return false;
  }
  return true;
}

const EXPLORE_CATEGORIES = [
  { id: "all", label: "All Curations", labelFa: "تمام بخش‌ها" },
  ...mixes,
  { id: "trending", label: "Trending Now", labelFa: "ترندهای برتر" },
  { id: "new", label: "Fresh Drops", labelFa: "تازه‌ترین‌ها" },
  { id: "persian", label: "Persian Wave", labelFa: "موج پارسی" },
  { id: "chill", label: "Midnight & Chill", labelFa: "شبانه و آرامش" },
];

export default function ExplorePage() {
  const { user } = useAuth();
  const { t, pickText, lang, formatNum } = useI18n();
  const { currentTrack, isPlaying, playbackContextId, playTrack, togglePlay } = usePlayer();
  const { downloadedTracks } = useDownloadedTracks();
  const historyReady = React.useSyncExternalStore(subscribeToHydration, () => true, () => false);

  const [deviceTracks, setTracks] = useState<Track[]>(() => getCachedCatalogTracks() ?? []);
  const [devicePlaylists, setPlaylists] = useState<Playlist[]>(() => getCachedCatalogPlaylists() ?? []);
  const tracks = historyReady ? deviceTracks : [];
  const playlists = historyReady ? devicePlaylists : [];
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [loading, setLoading] = useState(false);
  const [mixResult, setMixResult] = useState<{id: string; tracks: Track[]; stale: boolean} | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [connectedVersion, setConnectedVersion] = useState(0);
  const [belowFoldReady, setBelowFoldReady] = useState(false);
  useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        React.startTransition(() => {
          setBelowFoldReady(true);
        });
      });
    });
    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, []);
  useEffect(() => {
    const onConnectedChange = () => setConnectedVersion((n) => n + 1);
    window.addEventListener(CONNECTED_ACCOUNTS_CHANGED_EVENT, onConnectedChange);
    return () => window.removeEventListener(CONNECTED_ACCOUNTS_CHANGED_EVENT, onConnectedChange);
  }, []);
  const mix = mixes.find(m => m.id === selectedCategory);
  useEffect(() => {
    if (!historyReady) return;
    const timer = window.setTimeout(() => {
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (typeof ric === "function") {
        ric.call(window, () => prefetchDiscoveryMixes(["world", "classic-fa"]), { timeout: 1200 });
      } else {
        prefetchDiscoveryMixes(["world", "classic-fa"]);
      }
    }, 900);
    return () => window.clearTimeout(timer);
  }, [historyReady]);
  useEffect(() => {
    if (!mix) return;
    let active = true;
    const update = (force: boolean) => {
      void getDiscoveryMix(mix.id, force, (fresh) => {
        if (active) {
          React.startTransition(() => {
            setMixResult({ id: mix.id, ...fresh });
          });
        }
      }).then((result) => {
        if (active && result) {
          React.startTransition(() => {
            setMixResult({ id: mix.id, ...result });
          });
        }
      });
    };
    update(refresh > 0);
    const resume = () => { if (!document.hidden) update(false); };
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      active = false;
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [mix, refresh]);

  const handleRefresh = async () => {
    setRefresh(n => n + 1);
    try {
      const [tRes, pRes] = await Promise.all([
        api.getTracks(),
        api.getPlaylists(),
      ]);
      setTracks(tRes.tracks);
      setPlaylists(pRes.playlists);
    } catch {
      // Graceful offline fallback
    }
  };

  useEffect(() => {
    let active = true;
    Promise.all([api.getTracks(), api.getPlaylists()])
      .then(([tRes, pRes]) => {
        if (!active) return;
        const nextTracks = tRes.archiveLocked ? [] : (Array.isArray(tRes.tracks) ? tRes.tracks : []);
        const nextPlaylists = pRes.archiveLocked ? [] : (Array.isArray(pRes.playlists) ? pRes.playlists : []);
        React.startTransition(() => {
          setTracks((prev) => (areCatalogListsEquivalent(prev, nextTracks) ? prev : nextTracks));
          setPlaylists((prev) => (areCatalogListsEquivalent(prev, nextPlaylists) ? prev : nextPlaylists));
        });
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    const onServerChanged = () => {
      Promise.all([api.getTracks(), api.getPlaylists()])
        .then(([tRes, pRes]) => {
          if (!active) return;
          setTracks(tRes.archiveLocked ? [] : (Array.isArray(tRes.tracks) ? tRes.tracks : []));
          setPlaylists(pRes.archiveLocked ? [] : (Array.isArray(pRes.playlists) ? pRes.playlists : []));
        })
        .catch(() => {});
    };
    window.addEventListener("soundify-server-changed", onServerChanged);
    return () => {
      active = false;
      window.removeEventListener("soundify-server-changed", onServerChanged);
    };
  }, [user?.id]);

  const filteredTracks = useMemo(() => {
    if (mix) return mixResult?.id === mix.id ? mixResult.tracks : [];
    if (selectedCategory === "trending") {
      return [...tracks].sort((a, b) => (b.playsCount ?? 0) - (a.playsCount ?? 0));
    }
    if (selectedCategory === "new") {
      return [...tracks].sort(
        (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime(),
      );
    }
    if (selectedCategory === "persian") {
      return tracks.filter(
        (tr) =>
          /[\u0600-\u06ff]/.test(`${tr.title || ""} ${tr.artistName || ""} ${tr.titleFa || ""} ${tr.artistNameFa || ""}`),
      );
    }
    if (selectedCategory === "chill") {
      return tracks.filter(
        (tr) =>
          tr.mood.toLowerCase().includes("chill") ||
          tr.mood.toLowerCase().includes("deep") ||
          tr.genre.toLowerCase().includes("acoustic") ||
          tr.genre.toLowerCase().includes("electronic"),
      );
    }
    return tracks;
  }, [selectedCategory, tracks, mix, mixResult]);

  const downloadedTrackItems = useMemo(
    () => downloadedTracks.map((d) => d.track).filter((tr): tr is Track => Boolean(tr && tr.id)),
    [downloadedTracks],
  );

  const [personalizedMixes, setPersonalizedMixes] = useState<PersonalizedMix[]>(() =>
    historyReady ? getCachedWeeklyCrossPlatformMixes(undefined, lang) ?? [] : [],
  );
  const hasWarmWeeklyCacheRef = useRef(personalizedMixes.length > 0);

  // Skip recomputing when a fresh current-week cache is already painted; otherwise parse
  // connected playlists asynchronously in small chunks so 120Hz scrolling stays locked.
  useEffect(() => {
    if (!historyReady) return;
    if (
      refresh === 0 &&
      connectedVersion === 0 &&
      hasWarmWeeklyCacheRef.current &&
      getCachedWeeklyCrossPlatformMixes(undefined, lang) !== null
    ) {
      return;
    }
    let cancelled = false;
    const compute = async () => {
      if (cancelled) return;
      try {
        const likedOnly = tracks.filter((tr) => Boolean(tr.likedByMe));
        const connectedCache = await getAllCachedConnectedTracksAsync(8);
        if (cancelled) return;
        const hasAccountOrExternal = Boolean(user) || connectedCache.tracks.length > 0;
        const nextMixes = hasAccountOrExternal
          ? buildWeeklyCrossPlatformMixes({
              catalogTracks: tracks,
              downloadedTracks: downloadedTrackItems,
              likedTracks: likedOnly,
              externalTracks: connectedCache.tracks,
              externalSources: connectedCache.sources,
              lang,
              forceRefresh: refresh > 0,
              serverOnly: false,
            })
          : buildWeeklyCrossPlatformMixes({
              catalogTracks: tracks,
              downloadedTracks: [],
              likedTracks: likedOnly,
              externalTracks: [],
              externalSources: [],
              lang,
              profileOverride: createEmptyProfile(),
              serverOnly: true,
            });
        if (!cancelled) {
          hasWarmWeeklyCacheRef.current = nextMixes.length > 0;
          React.startTransition(() => {
            setPersonalizedMixes(nextMixes);
          });
        }
      } catch {
        // Keep cached mixes on error
      }
    };

    const delayMs = refresh > 0 ? 0 : 280;
    const timer = window.setTimeout(() => {
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (refresh === 0 && typeof ric === "function") {
        ric.call(window, () => {
          void compute();
        }, { timeout: 800 });
      } else {
        void compute();
      }
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [lang, tracks, downloadedTrackItems, user, historyReady, refresh, connectedVersion]);

  const heroTrack = useMemo(() => {
    return filteredTracks[0] ?? null;
  }, [filteredTracks]);

  const isHeroPlaying = heroTrack && currentTrack?.id === heroTrack.id && isPlaying;

  return (
    <PullToRefresh onRefresh={handleRefresh}>
      <div className="max-w-7xl mx-auto space-y-8">
        {/* Header Banner */}
        <section className="relative overflow-hidden rounded-3xl p-6 sm:p-8 border border-white/12 bg-gradient-to-br from-indigo-950/92 via-purple-950/82 to-[#0b0d14]/95 shadow-2xl">
          <div
            aria-hidden="true"
            className="absolute -top-24 -end-24 w-80 h-80 rounded-full pointer-events-none"
            style={{
              background:
                "radial-gradient(circle, rgba(99,102,241,0.32) 0%, rgba(139,92,246,0.12) 48%, transparent 74%)",
            }}
          />
          <div className="relative z-10 space-y-3 max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-medium bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
              <CompassIcon size={14} weight="bold" />
              <span>{lang === "fa" ? "کاوش و کشف موسیقی" : "Explore & Discovery"}</span>
            </div>
            <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-white">
              {lang === "fa" ? "دنیای بی‌پایان اصوات برگزیده" : "Endless Sonic Discoveries"}
            </h1>
            <p className="text-sm sm:text-base text-zinc-300">
              {lang === "fa"
                ? "ترندهای داغ، پلی‌لیست‌های اختصاصی و تازه‌ترین آثار هنرمندان محبوب را در ساندیفای کشف کنید."
                : "Explore curated charts, fresh trending releases, and exclusive soundscapes tuned for you."}
            </p>

            {heroTrack && (
              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    if (currentTrack?.id === heroTrack.id) {
                      togglePlay();
                    } else {
                      playTrack(heroTrack, filteredTracks);
                    }
                  }}
                  className="sf-btn inline-flex items-center justify-center gap-2.5 h-11 px-6 rounded-full font-bold text-sm text-slate-950 bg-white hover:bg-white/95 active:scale-[0.96] shadow-[0_8px_24px_rgba(255,255,255,0.22)] transition-all cursor-pointer select-none"
                >
                  {isHeroPlaying ? (
                    <PauseIcon size={18} weight="fill" className="text-slate-950 shrink-0" aria-hidden="true" />
                  ) : (
                    <PlayIcon size={18} weight="fill" className="text-slate-950 shrink-0" aria-hidden="true" />
                  )}
                  <span className="tracking-tight">
                    {isHeroPlaying
                      ? lang === "fa"
                        ? "توقف پخش"
                        : "Pause Featured"
                      : lang === "fa"
                        ? "پخش برگزیده امروز"
                        : "Play Spotlight"}
                  </span>
                </button>
                <Link
                  href="/search"
                  className="inline-flex items-center justify-center gap-2 h-11 px-5 rounded-full text-sm font-semibold bg-white/12 hover:bg-white/18 text-white border border-white/22 active:scale-[0.96] transition-all cursor-pointer select-none"
                >
                  <MagnifyingGlassIcon size={17} className="text-white shrink-0" aria-hidden="true" />
                  <span>{t("navSearch")}</span>
                </Link>
              </div>
            )}
          </div>
        </section>

        {/* Personalized Taste Playlists (Made For You) */}
        {personalizedMixes.length > 0 && (
          <section aria-label={pickText("Made For Your Taste", "ساخته‌شده برای سلیقه شما")} className="space-y-3.5">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <h2 className="text-lg sm:text-xl font-extrabold flex items-center gap-2 text-slate-900 dark:text-white">
                <SparkleIcon size={20} weight="fill" className="text-emerald-500" aria-hidden="true" />
                <span>{pickText("Made For Your Taste", "ساخته‌شده برای سلیقه شما")}</span>
              </h2>
              <span className="text-[11.5px] font-semibold text-slate-500 dark:text-zinc-400 tabular-nums shrink-0">
                {pickText("Weekly refresh", "بروزرسانی هفتگی")} • {formatNum(personalizedMixes.length)}
              </span>
            </div>

            <div className="flex gap-3 overflow-x-auto snap-x snap-mandatory scroll-px-4 sm:scroll-px-0 pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:grid sm:grid-cols-3 lg:grid-cols-4 sm:gap-4 sm:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {personalizedMixes.map((mixItem) => {
                const isMixPlaying = isPlaylistContextPlaying({
                  isPlaying,
                  currentTrack,
                  playbackContextId,
                  playlistId: mixItem.id,
                  tracks: mixItem.tracks,
                });
                const mixTitle = lang === "fa" ? mixItem.titleFa : mixItem.title;
                const mixSubtitle = lang === "fa" ? mixItem.subtitleFa : mixItem.subtitle;
                return (
                  <div
                    key={mixItem.id}
                    data-testid="explore-personalized-mix-card"
                    className="sf-scroll-card group w-[calc((100%-0.75rem)/2)] sm:w-auto shrink-0 snap-start rounded-[22px] p-2.5 flex flex-col gap-2.5 bg-white/88 dark:bg-white/[0.05] border border-black/[0.07] dark:border-white/[0.09] shadow-[0_8px_20px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_10px_24px_rgba(0,0,0,0.28)]"
                  >
                    <div className="relative aspect-square w-full overflow-hidden rounded-[15px] shadow-md bg-black/20">
                      <Link href={getPlaylistDetailHref(mixItem.id)} className="block h-full w-full">
                        <PlaylistMosaic
                          coverUrls={mixItem.coverUrls}
                          tracks={mixItem.tracks}
                          coverText={mixTitle}
                          accentColor={mixItem.accentColor}
                          overlaySize="md"
                          reserveCornerAction
                          className="h-full w-full rounded-[15px]"
                          lazy
                        />
                      </Link>
                      <button
                        type="button"
                        onClick={() => {
                          if (mixItem.tracks.length === 0) return;
                          void triggerHapticFeedback("playPause");
                          if (isMixPlaying) {
                            togglePlay();
                          } else {
                            playTrack(mixItem.tracks[0], mixItem.tracks, 0, true, `playlist:${mixItem.id}`);
                          }
                        }}
                        aria-label={`${t("playNow")}: ${mixTitle}`}
                        className="sf-press absolute bottom-2 end-2 flex h-10 w-10 items-center justify-center rounded-full text-slate-950 shadow-[0_6px_16px_rgba(0,0,0,0.45)] cursor-pointer"
                        style={{ backgroundColor: isMixPlaying ? "#10b981" : "#ffffff" }}
                      >
                        {isMixPlaying ? (
                          <PauseIcon size={16} weight="fill" aria-hidden="true" />
                        ) : (
                          <PlayIcon size={16} weight="fill" className="translate-x-[0.5px]" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    <Link href={getPlaylistDetailHref(mixItem.id)} className="min-w-0 space-y-0.5 px-0.5 w-full block">
                      <h3 className="font-bold text-[13.5px] sm:text-sm truncate text-slate-950 dark:text-white">
                        {mixTitle}
                      </h3>
                      <p className="text-[11px] text-[var(--sf-muted)] dark:text-zinc-400 truncate">
                        {mixSubtitle}
                      </p>
                      <span className="inline-block text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400 pt-0.5 tabular-nums">
                        {formatNum(mixItem.tracks.length)} {t("tracksCount")}
                      </span>
                    </Link>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Category Segmented Selector */}
        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-lg sm:text-xl font-bold flex items-center gap-2 text-slate-900 dark:text-white">
              <SparkleIcon size={20} className="text-amber-400" weight="fill" />
              <span>{lang === "fa" ? "دسته‌بندی‌های پیشنهادی" : "Featured Categories"}</span>
            </h2>
            <span className="text-xs text-slate-500 dark:text-zinc-400">
              {formatNum(filteredTracks.length)} {t("tracksCount")}
            </span>
          </div>

          <div className="overflow-x-auto no-scrollbar pb-1 -mx-4 px-4 sm:mx-0 sm:px-0">
            <div className="flex gap-2 min-w-max">
              {EXPLORE_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  data-active={selectedCategory === cat.id ? "true" : "false"}
                  onClick={() => {
                    const nextCat = cat.id;
                    const cached = mixes.some((m) => m.id === nextCat)
                      ? getCachedDiscoveryMix(nextCat)
                      : null;
                    React.startTransition(() => {
                      if (cached && cached.tracks.length > 0) {
                        setMixResult({ id: nextCat, ...cached });
                      }
                      setSelectedCategory(nextCat);
                    });
                  }}
                  className={`sf-tab-pill px-4 py-2 rounded-full text-xs sm:text-sm font-medium transition-all ${
                    selectedCategory === cat.id
                      ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/30 scale-102"
                      : "bg-black/[0.04] dark:bg-white/5 hover:bg-black/[0.08] dark:hover:bg-white/10 text-slate-700 dark:text-zinc-300 border border-black/[0.06] dark:border-white/5"
                  }`}
                >
                  {lang === "fa" ? cat.labelFa : cat.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Virtualized Track Explorer Grid */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg sm:text-xl font-bold flex items-center gap-2 text-slate-900 dark:text-white">
              <FireIcon size={20} className="text-rose-500" weight="fill" />
              <span>{mix ? (lang === "fa" ? mix.labelFa : mix.label) : lang === "fa" ? "آهنگ‌های منتخب" : "Selected Tracks"}</span>
            </h2>
          </div>

          {mix && mixResult?.id === mix.id && mixResult.stale && (
            <p role="status">{lang === "fa" ? "دریافت از دیزر انجام نشد. برای تلاش دوباره صفحه را پایین بکشید." : "Deezer unavailable. Pull down to retry."}</p>
          )}
          {loading || !belowFoldReady || (mix && mixResult?.id !== mix.id) ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="aspect-square rounded-2xl bg-black/[0.04] dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.06]"
                />
              ))}
            </div>
          ) : filteredTracks.length === 0 ? (
            <Glass className="p-8 text-center rounded-3xl border border-black/[0.06] dark:border-white/10">
              <MusicNotesSimpleIcon size={40} className="mx-auto text-zinc-500 mb-3" />
              <p className="text-slate-500 dark:text-zinc-400 text-sm">
                {lang === "fa"
                  ? "آهنگی در این دسته‌بندی یافت نشد."
                  : "No tracks found in this category."}
              </p>
            </Glass>
          ) : (
            <VirtualizedTrackGrid
              tracks={filteredTracks}
              queue={filteredTracks}
            />
          )}
        </section>

        {/* Curated Playlists */}
        {belowFoldReady && playlists.length > 0 && (
          <section className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg sm:text-xl font-extrabold flex items-center gap-2 text-slate-900 dark:text-white">
                <PlaylistIcon size={22} weight="duotone" className="text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
                <span>{t("curatedPlaylists")}</span>
              </h2>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5 sm:gap-4">
              {playlists.slice(0, 8).map((pl) => (
                <Link
                  key={pl.id}
                  href={getPlaylistDetailHref(pl.id)}
                  onClick={() => void triggerHapticFeedback("tap")}
                  className="group sf-content-card rounded-2xl p-2.5 sm:p-3.5 flex flex-col gap-2.5"
                >
                  <div className="relative aspect-square w-full overflow-hidden rounded-xl shadow-md bg-black/20">
                    <PlaylistMosaic
                      coverUrls={pl.coverUrls}
                      coverText={pickText(pl.title, pl.titleFa)}
                      accentColor={pl.accentColor}
                      overlaySize="md"
                      reserveCornerAction
                      className="h-full w-full rounded-xl"
                      lazy
                    />
                    <span
                      aria-hidden="true"
                      className="absolute bottom-2 end-2 flex h-9 w-9 items-center justify-center rounded-full bg-emerald-500 text-slate-950 shadow-[0_6px_16px_rgba(0,0,0,0.45)] transition-transform duration-200 group-hover:scale-105"
                    >
                      <PlayIcon size={17} weight="fill" className="translate-x-[0.5px]" />
                    </span>
                  </div>
                  <div className="min-w-0 space-y-0.5 px-0.5">
                    <h3 className="font-bold text-xs sm:text-sm truncate text-slate-950 dark:text-white">
                      {pickText(pl.title, pl.titleFa)}
                    </h3>
                    <p className="text-[11px] text-[var(--sf-muted)] dark:text-slate-400 truncate">
                      {pickText(pl.description, pl.descriptionFa)}
                    </p>
                    <span className="inline-block text-[10.5px] font-semibold text-indigo-600 dark:text-indigo-400 pt-0.5 tabular-nums">
                      {formatNum(pl.trackCount)} {t("tracksCount")}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        )}
      </div>
    </PullToRefresh>
  );
}
