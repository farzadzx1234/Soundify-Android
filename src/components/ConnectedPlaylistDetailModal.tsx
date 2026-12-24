"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowClockwiseIcon,
  BookmarkSimpleIcon,
  CheckIcon,
  CircleNotchIcon,
  DownloadSimpleIcon,
  ListPlusIcon,
  PauseIcon,
  PlayIcon,
  PlaylistIcon,
  ShuffleIcon,
  SoundcloudLogoIcon,
  SpotifyLogoIcon,
  WarningCircleIcon,
  XIcon,
  YoutubeLogoIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { syncAndroidSystemBarsStyle, useTheme } from "@/context/ThemeContext";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import {
  enrichSpotifyTrackCoversNative,
  fetchConnectedPlaylistTracksNative,
  getCachedConnectedPlaylistTracks,
  updateCachedConnectedPlaylistCovers,
  type ConnectedPlatformId,
  type ConnectedPlatformPlaylist,
} from "@/lib/connectedAccounts";
import { createCustomPlaylist, isTrackInCustomPlaylist, useCustomPlaylists } from "@/lib/customPlaylists";
import {
  batchDownloadTracks,
  useActiveDownloads,
  useDownloadedTracks,
} from "@/lib/downloadManager";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { formatDuration, formatPlaylistTotalDuration } from "@/lib/lrc";
import { areTracksSameIdentity } from "@/lib/trackIdentity";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import type { Track } from "@/lib/types";
import { Button } from "./GlassControls";
import { OptimizedTrackImage } from "./OptimizedTrackImage";
import { openPlaylistPicker } from "./PlaylistPickerSheet";
import { PlaylistMosaic } from "./PlaylistMosaic";

interface ConnectedPlaylistDetailModalProps {
  playlist: ConnectedPlatformPlaylist | null;
  onClose: () => void;
  onSavedToLibrary?: (title: string) => void;
}

function getPlatformMeta(source: ConnectedPlatformId, lang: "fa" | "en") {
  if (source === "youtube") {
    return {
      label: lang === "fa" ? "یوتیوب" : "YouTube",
      accent: "#ef4444",
      dotClass: "bg-red-500",
      icon: <YoutubeLogoIcon size={14} weight="fill" aria-hidden="true" />,
    };
  }
  if (source === "soundcloud") {
    return {
      label: lang === "fa" ? "ساندکلود" : "SoundCloud",
      accent: "#f97316",
      dotClass: "bg-orange-500",
      icon: <SoundcloudLogoIcon size={14} weight="fill" aria-hidden="true" />,
    };
  }
  return {
    label: lang === "fa" ? "اسپاتیفای" : "Spotify",
    accent: "#1db954",
    dotClass: "bg-emerald-500",
    icon: <SpotifyLogoIcon size={14} weight="fill" aria-hidden="true" />,
  };
}

interface PlaylistTrackRowProps {
  tr: Track;
  idx: number;
  isCurrent: boolean;
  isRowPlaying: boolean;
  isDownloaded: boolean;
  activePct: number | undefined;
  inPlaylistTitles: string[];
  onPlayRow: (tr: Track, isCurrent: boolean) => void;
  onWarmRow: (tr: Track) => void;
  onAddToPlaylist: (tr: Track) => void;
  onDownloadRow: (tr: Track, isDownloaded: boolean, dlActive: boolean) => void;
  formatNum: (n: number) => string;
  pickText: (en: string, fa: string) => string;
}

const PlaylistTrackRow = React.memo(function PlaylistTrackRow({
  tr,
  idx,
  isCurrent,
  isRowPlaying,
  isDownloaded,
  activePct,
  inPlaylistTitles,
  onPlayRow,
  onWarmRow,
  onAddToPlaylist,
  onDownloadRow,
  formatNum,
  pickText,
}: PlaylistTrackRowProps) {
  const dlActive = activePct !== undefined;
  const inCustomPlaylist = inPlaylistTitles.length > 0;
  return (
    <div
      className={`group flex items-center gap-3 min-h-[58px] px-2.5 py-1.5 rounded-2xl ${
        isCurrent
          ? "bg-indigo-500/12 dark:bg-indigo-500/20"
          : "hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
      }`}
    >
      <button
        type="button"
        onPointerDown={() => {
          if (!isCurrent) onWarmRow(tr);
        }}
        onClick={() => onPlayRow(tr, isCurrent)}
        className="flex items-center gap-3 min-w-0 flex-1 text-start cursor-pointer"
      >
        <span className="w-5 text-center text-[11px] font-bold tabular-nums text-[var(--sf-muted)] shrink-0">
          {isRowPlaying ? (
            <PauseIcon size={14} weight="fill" className="mx-auto text-indigo-500" />
          ) : (
            formatNum(idx + 1)
          )}
        </span>
        <div className="h-11 w-11 rounded-xl overflow-hidden shrink-0 bg-black/10 dark:bg-white/10">
          <OptimizedTrackImage
            src={tr.coverUrl}
            trackId={tr.id}
            trackTitle={tr.title}
            artistName={tr.artistName}
            pageUrl={tr.pageUrl}
            alt=""
            priority={idx < 12}
            size="thumb"
            className="h-full w-full object-cover"
          />
        </div>
        <div className="min-w-0 flex-1">
          <p
            className={`text-xs sm:text-[13px] font-bold truncate ${
              isCurrent ? "text-indigo-600 dark:text-indigo-300" : "text-[var(--sf-text)]"
            }`}
          >
            <bdi>{tr.title}</bdi>
          </p>
          <p className="text-[11px] text-[var(--sf-muted)] truncate">
            <bdi>{tr.artistName}</bdi>
          </p>
        </div>
      </button>

      <span className="text-[11px] font-mono tabular-nums text-[var(--sf-muted)] shrink-0" dir="ltr">
        {formatDuration(tr.durationSec || 0)}
      </span>

      <button
        type="button"
        onClick={() => onAddToPlaylist(tr)}
        aria-label={
          inCustomPlaylist
            ? pickText(
                `In Soundify playlist: ${inPlaylistTitles.join(", ")}`,
                `موجود در پلی‌لیست ساندیفای: ${inPlaylistTitles.join("، ")}`,
              )
            : pickText(`Add ${tr.title} to Soundify playlist`, `افزودن ${tr.title} به پلی‌لیست`)
        }
        title={
          inCustomPlaylist
            ? pickText(
                `Added to: ${inPlaylistTitles.join(", ")}`,
                `اضافه‌شده به: ${inPlaylistTitles.join("، ")}`,
              )
            : pickText("Add to Soundify playlist", "افزودن به پلی‌لیست ساندیفای")
        }
        className={`sf-press relative h-[44px] w-[44px] shrink-0 rounded-full inline-flex items-center justify-center cursor-pointer transition-colors ${
          inCustomPlaylist
            ? "text-emerald-500 bg-emerald-500/12 ring-1 ring-emerald-500/30"
            : "text-[var(--sf-muted)] hover:text-[var(--sf-text)] hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
        }`}
      >
        <ListPlusIcon size={16} weight="bold" aria-hidden="true" />
        {inCustomPlaylist && (
          <span className="absolute -top-0.5 -end-0.5 h-3.5 w-3.5 rounded-full bg-emerald-500 text-white inline-flex items-center justify-center shadow-sm">
            <CheckIcon size={9} weight="bold" aria-hidden="true" />
          </span>
        )}
      </button>

      <button
        type="button"
        onClick={() => onDownloadRow(tr, isDownloaded, dlActive)}
        aria-label={
          isDownloaded
            ? pickText("Downloaded", "دانلود شده")
            : dlActive
              ? pickText(`Downloading ${activePct}%`, `در حال دانلود ${activePct}٪`)
              : pickText(`Download ${tr.title}`, `دانلود ${tr.title}`)
        }
        className={`sf-press relative h-[44px] w-[44px] shrink-0 rounded-full inline-flex items-center justify-center cursor-pointer ${
          isDownloaded
            ? "text-emerald-500"
            : dlActive
              ? "text-indigo-500 bg-indigo-500/12"
              : "text-[var(--sf-muted)] hover:text-[var(--sf-text)] hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
        }`}
      >
        {isDownloaded ? (
          <CheckIcon size={15} weight="bold" aria-hidden="true" />
        ) : dlActive ? (
          <CircleNotchIcon size={15} weight="bold" className="animate-spin" aria-hidden="true" />
        ) : (
          <DownloadSimpleIcon size={16} weight="bold" aria-hidden="true" />
        )}
      </button>
    </div>
  );
});

const EMPTY_STRING_LIST: string[] = [];

export function ConnectedPlaylistDetailModal({
  playlist,
  onClose,
  onSavedToLibrary,
}: ConnectedPlaylistDetailModalProps) {
  const { lang, pickText, formatNum, t } = useI18n();
  const { resolved } = useTheme();
  const { currentTrack, isPlaying, playbackContextId, playTrack, togglePlay, warmTracksForInstantPlay } = usePlayer();
  const { downloadedTracks } = useDownloadedTracks();
  const activeDownloads = useActiveDownloads();
  const customPlaylists = useCustomPlaylists();

  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedForId, setSavedForId] = useState<string | null>(null);
  const [batchQueuedForId, setBatchQueuedForId] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ text: string; tone: "info" | "success" } | null>(null);
  const [listExpandedForId, setListExpandedForId] = useState<string | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const savedNotice = Boolean(playlist && savedForId === playlist.id);
  const batchQueued = Boolean(playlist && batchQueuedForId === playlist.id);
  const isListExpanded = Boolean(playlist && listExpandedForId === playlist.id);

  const {
    sheetRef,
    backdropRef,
    isClosing,
    requestClose: requestAnimatedClose,
    dragHandlers: sheetDragHandlers,
  } = useSmoothSheetMotion({
    reportClosing: false,
    isOpen: Boolean(playlist),
    onDismissComplete: onClose,
  });

  const showTransientNotice = useCallback((text: string, tone: "info" | "success" = "info", durationMs = 3800) => {
    setStatusNotice({ text, tone });
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = window.setTimeout(() => {
      setStatusNotice(null);
      statusTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
      }
    };
  }, []);

  const loadTracks = useCallback(async (pl: ConnectedPlatformPlaylist, isCancelled?: () => boolean) => {
    const cached = getCachedConnectedPlaylistTracks(pl.id);
    if (!isCancelled?.()) {
      setTracks(cached.length > 0 ? cached : []);
      setLoading(true);
      setErrorMsg(null);
    }
    try {
      const res = await fetchConnectedPlaylistTracksNative(pl);
      if (isCancelled?.()) return;
      if (res.tracks.length > 0) {
        const cachedById = new Map<string, string>();
        for (const ct of cached) {
          if (ct.id && ct.coverUrl && ct.coverUrl.trim() && ct.coverUrl !== pl.coverUrl) {
            cachedById.set(ct.id, ct.coverUrl);
          }
        }
        const mergedTracks =
          cachedById.size > 0
            ? res.tracks.map((tr) => {
                const preserved = cachedById.get(tr.id);
                return preserved && (!tr.coverUrl || tr.coverUrl === pl.coverUrl)
                  ? { ...tr, coverUrl: preserved }
                  : tr;
              })
            : res.tracks;
        setTracks(mergedTracks);
        if (cachedById.size > 0) {
          const patchMap: Record<string, string> = {};
          for (const tr of mergedTracks) {
            if (tr.coverUrl && cachedById.has(tr.id)) {
              patchMap[tr.id] = tr.coverUrl;
            }
          }
          if (Object.keys(patchMap).length > 0) {
            updateCachedConnectedPlaylistCovers(pl.id, patchMap);
          }
        }
      } else if (res.ok) {
        setTracks([]);
      } else if (!cached.length) {
        setErrorMsg(
          res.error ||
            pickText(
              "Unable to load tracks right now. Please check your connection or account session.",
              "دریافت آهنگ‌های این پلی‌لیست با خطا مواجه شد. اتصال و وضعیت حساب را بررسی کنید.",
            ),
        );
      }
    } catch (err) {
      if (!isCancelled?.() && !cached.length) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : pickText("Failed to load playlist tracks.", "خطا در دریافت آهنگ‌های پلی‌لیست."),
        );
      }
    } finally {
      if (!isCancelled?.()) setLoading(false);
    }
  }, [pickText]);

  useEffect(() => {
    if (!playlist) return;
    let cancelled = false;
    const cached = getCachedConnectedPlaylistTracks(playlist.id);
    // Defer initial tracklist mount/fetch slightly so the opening glide stays locked at 60/120fps
    const listExpandTimer = window.setTimeout(() => {
      if (!cancelled) {
        setListExpandedForId(playlist.id);
      }
    }, 460);
    const loadDelayMs = cached.length > 0 ? 340 : 60;
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        void loadTracks(playlist, () => cancelled);
      }
    }, loadDelayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.clearTimeout(listExpandTimer);
    };
  }, [loadTracks, playlist]);

  // Seed instant first-paint rows synchronously via render-phase helper when cached tracks exist
  const [prevModalPlaylistId, setPrevModalPlaylistId] = useState<string | null>(playlist?.id ?? null);
  if ((playlist?.id ?? null) !== prevModalPlaylistId) {
    setPrevModalPlaylistId(playlist?.id ?? null);
    if (playlist) {
      const fastCached = getCachedConnectedPlaylistTracks(playlist.id);
      setTracks(fastCached);
      setLoading(fastCached.length === 0);
      setErrorMsg(null);
      setListExpandedForId(null);
    } else {
      setTracks([]);
      setLoading(false);
      setErrorMsg(null);
      setListExpandedForId(null);
    }
  }

  useEffect(() => {
    if (!playlist || tracks.length === 0) return;
    const timer = window.setTimeout(() => {
      warmTracksForInstantPlay?.(tracks, 3);
    }, 520);
    return () => window.clearTimeout(timer);
  }, [playlist, tracks, warmTracksForInstantPlay]);

  // Background non-blocking hydration of Spotify track album covers (runs once per playlist load, batched cleanly)
  const hydratedSpotifyIdsRef = useRef<Set<string>>(new Set());
  const tracksRef = useRef<Track[]>(tracks);
  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);
  useEffect(() => {
    if (!playlist || playlist.source !== "spotify" || loading) return;
    const currentTracks = tracksRef.current;
    if (currentTracks.length === 0) return;
    const pendingIds = currentTracks
      .filter((tr) => !tr.coverUrl || tr.coverUrl === playlist.coverUrl)
      .map((tr) => tr.id.replace(/^ext-spotify-/, "").trim())
      .filter((id) => /^[A-Za-z0-9]{22}$/.test(id) && !hydratedSpotifyIdsRef.current.has(id));
    if (pendingIds.length === 0) return;
    let cancelled = false;
    void (async () => {
      const accumulatedCovers: Record<string, string> = {};
      for (let i = 0; i < pendingIds.length; i += 25) {
        if (cancelled) return;
        const batch = pendingIds.slice(i, i + 25);
        for (const id of batch) hydratedSpotifyIdsRef.current.add(id);
        const covers = await enrichSpotifyTrackCoversNative(batch);
        if (cancelled) return;
        Object.assign(accumulatedCovers, covers);
      }
      if (Object.keys(accumulatedCovers).length > 0 && !cancelled) {
        updateCachedConnectedPlaylistCovers(playlist.id, accumulatedCovers);
        setTracks((prev) =>
          prev.map((tr) => {
            const spId = tr.id.replace(/^ext-spotify-/, "").trim();
            const nextCover = accumulatedCovers[spId];
            return nextCover && (!tr.coverUrl || tr.coverUrl === playlist.coverUrl)
              ? { ...tr, coverUrl: nextCover }
              : tr;
          }),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [playlist, loading]);

  // Keep Android system navigation bar icons legible over light/dark sheets
  useEffect(() => {
    if (!playlist) return;
    const isDarkModal = resolved === "dark";
    syncAndroidSystemBarsStyle(isDarkModal, "NavigationBar");
    return () => {
      const playerExpanded =
        typeof document !== "undefined" &&
        document.documentElement.getAttribute("data-player-expanded") === "true";
      syncAndroidSystemBarsStyle(isDarkModal || playerExpanded, "NavigationBar");
    };
  }, [playlist, resolved]);

  // Dismiss via Android hardware back button (LIFO ensures child PlaylistPickerSheet closes first) & Escape key
  useEffect(() => {
    if (!playlist) return;
    const unregisterBack = registerBackButtonHandler(() => {
      requestAnimatedClose();
      return true;
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
        e.preventDefault();
        requestAnimatedClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unregisterBack();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [requestAnimatedClose, playlist]);

  const contextId = playlist ? `extpl:${playlist.id}` : "";

  const handlePlayRow = useCallback(
    (tr: Track, isCurrentRow: boolean) => {
      void triggerHapticFeedback("tap");
      if (isCurrentRow) {
        togglePlay();
      } else {
        playTrack(tr, tracksRef.current, 0, true, contextId);
      }
    },
    [contextId, playTrack, togglePlay],
  );

  const handleWarmRow = useCallback(
    (tr: Track) => {
      warmTracksForInstantPlay?.([tr], 1);
    },
    [warmTracksForInstantPlay],
  );

  const handleAddToPlaylistRow = useCallback((tr: Track) => {
    openPlaylistPicker(tr);
  }, []);

  const handleDownloadRow = useCallback(
    (tr: Track, isDownloadedRow: boolean, dlActiveRow: boolean) => {
      if (isDownloadedRow) {
        showTransientNotice(
          pickText(`"${tr.title}" is already downloaded`, `آهنگ «${tr.title}» قبلاً دانلود شده است`),
          "success",
          2600,
        );
        return;
      }
      if (!dlActiveRow) {
        showTransientNotice(
          pickText(`Downloading "${tr.title}"…`, `در حال دانلود «${tr.title}»…`),
          "info",
          3000,
        );
        void batchDownloadTracks([tr]);
      }
    },
    [pickText, showTransientNotice],
  );
  const isContextActive = Boolean(
    playlist &&
      currentTrack &&
      playbackContextId === contextId &&
      tracks.some((tr) => areTracksSameIdentity(tr, currentTrack)),
  );
  const isContextPlaying = isContextActive && isPlaying;

  const totalDurationSec = useMemo(
    () => tracks.reduce((sum, tr) => sum + (tr.durationSec || 0), 0),
    [tracks],
  );

  const visibleTracks = useMemo(
    () => (isListExpanded || tracks.length <= 12 ? tracks : tracks.slice(0, 12)),
    [isListExpanded, tracks],
  );

  const downloadedIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const d of downloadedTracks) {
      if (d?.track?.id) s.add(d.track.id);
    }
    return s;
  }, [downloadedTracks]);

  const activeDownloadMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of activeDownloads) {
      if (d?.trackId) map.set(d.trackId, Math.max(0, Math.min(100, Math.round(d.progress || 0))));
    }
    return map;
  }, [activeDownloads]);

  const { downloadedInPlaylistCount, activeInPlaylistCount } = useMemo(() => {
    let dlCount = 0;
    let actCount = 0;
    for (const tr of tracks) {
      if (downloadedIdSet.has(tr.id)) dlCount++;
      if (activeDownloadMap.has(tr.id)) actCount++;
    }
    return { downloadedInPlaylistCount: dlCount, activeInPlaylistCount: actCount };
  }, [activeDownloadMap, downloadedIdSet, tracks]);

  const allPlaylistTracksDownloaded = tracks.length > 0 && downloadedInPlaylistCount >= tracks.length;
  const playlistDownloadActive = activeInPlaylistCount > 0 || (batchQueued && !allPlaylistTracksDownloaded);

  const trackSavedPlaylistMap = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!customPlaylists.length || !tracks.length) return map;
    for (const tr of tracks) {
      const matchedTitles: string[] = [];
      for (const pl of customPlaylists) {
        if (isTrackInCustomPlaylist(pl, tr)) {
          matchedTitles.push(pl.title);
        }
      }
      if (matchedTitles.length > 0) {
        map.set(tr.id, matchedTitles);
      }
    }
    return map;
  }, [customPlaylists, tracks]);

  const coverUrls = useMemo(() => {
    const set = new Set<string>();
    if (playlist?.coverUrl) set.add(playlist.coverUrl);
    for (const tr of tracks) {
      if (tr.coverUrl) set.add(tr.coverUrl);
      if (set.size >= 4) break;
    }
    return Array.from(set);
  }, [playlist, tracks]);

  if (!playlist || typeof document === "undefined") return null;

  const meta = getPlatformMeta(playlist.source, lang);

  const handlePlayAll = () => {
    if (!tracks.length) return;
    void triggerHapticFeedback("tap");
    if (isContextActive) {
      togglePlay();
      return;
    }
    playTrack(tracks[0], tracks, 0, true, contextId);
  };

  const handleShuffle = () => {
    if (!tracks.length) return;
    void triggerHapticFeedback("selection");
    const shuffled = [...tracks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    playTrack(shuffled[0], shuffled, 0, true, contextId);
  };

  const handleSaveToSoundify = () => {
    if (!tracks.length) return;
    void triggerHapticFeedback("tap");
    createCustomPlaylist({
      title: playlist.title,
      description: `${meta.label} · ${playlist.creator}`,
      coverBadge: playlist.title,
      accentColor: meta.accent,
      initialTracks: tracks,
    });
    setSavedForId(playlist.id);
    showTransientNotice(
      pickText(
        `Saved "${playlist.title}" to Soundify playlists`,
        `پلی‌لیست «${playlist.title}» در پلی‌لیست‌های ساندیفای ذخیره شد`,
      ),
      "success",
    );
    onSavedToLibrary?.(playlist.title);
    window.setTimeout(() => setSavedForId((prev) => (prev === playlist.id ? null : prev)), 3000);
  };

  const handleBatchDownload = () => {
    if (!tracks.length) return;
    if (allPlaylistTracksDownloaded) {
      showTransientNotice(
        pickText("All tracks in this playlist are already downloaded", "تمام آهنگ‌های این پلی‌لیست قبلاً دانلود شده‌اند"),
        "success",
      );
      return;
    }
    if (batchQueued || activeInPlaylistCount > 0) {
      showTransientNotice(
        pickText(
          `Downloading (${downloadedInPlaylistCount}/${tracks.length})…`,
          `در حال دانلود (${formatNum(downloadedInPlaylistCount)} از ${formatNum(tracks.length)})…`,
        ),
        "info",
      );
      return;
    }
    void triggerHapticFeedback("tap");
    setBatchQueuedForId(playlist.id);
    const pendingCount = Math.max(1, tracks.length - downloadedInPlaylistCount);
    showTransientNotice(
      pickText(
        `Queued ${pendingCount} tracks for offline download`,
        `دانلود ${formatNum(pendingCount)} آهنگ شروع شد…`,
      ),
      "info",
    );
    void batchDownloadTracks(tracks);
  };

  const modalNode = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={playlist.title}
      data-testid="connected-playlist-detail-modal"
      data-state={isClosing ? "closing" : "open"}
      className="fixed inset-0 z-[150] flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      {/* Dedicated SIBLING dim scrim — NEVER wrap sheetRef inside backdropRef! */}
      <div
        ref={backdropRef}
        data-sheet-backdrop="true"
        aria-hidden="true"
        onClick={() => requestAnimatedClose()}
        className="sf-lg-sheet-backdrop fixed inset-0 bg-black/62"
      />

      <div
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        className="sf-lg-sheet-surface relative z-10 w-full max-w-2xl max-h-[82dvh] sm:max-h-[85dvh] flex flex-col overflow-hidden rounded-t-[28px] sm:rounded-[28px] bg-[#f8f9fc] dark:bg-[#11131b] text-[var(--sf-text)] shadow-[0_24px_70px_rgba(0,0,0,0.5)] border-t border-x sm:border border-black/[0.08] dark:border-white/[0.1] [backface-visibility:hidden]"
      >
        {/* Top Hero Banner with Zero-Cost Tinted Accent Wash + 1:1 Pointer Drag */}
        <div
          {...sheetDragHandlers}
          className="relative overflow-hidden shrink-0 px-4 sm:px-6 pt-3 sm:pt-5 pb-4 border-b border-black/[0.06] dark:border-white/[0.08] touch-none select-none"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundImage: `radial-gradient(ellipse 85% 95% at 50% 0%, ${meta.accent}30, transparent 72%)`,
            }}
          />

          {/* Drag indicator on mobile */}
          <div
            data-testid="connected-playlist-drag-handle"
            className="relative z-10 w-10 h-1 rounded-full bg-black/22 dark:bg-white/28 mx-auto mb-3 sm:hidden cursor-grab active:cursor-grabbing touch-none"
          />

          <div className="relative z-10 flex items-start gap-3.5 sm:gap-4">
            <div className="h-20 w-20 sm:h-24 sm:w-24 rounded-2xl overflow-hidden shadow-lg ring-1 ring-black/10 dark:ring-white/15 shrink-0 bg-black/10 dark:bg-white/10">
              <PlaylistMosaic
                coverUrls={coverUrls}
                tracks={tracks}
                coverText={playlist.title}
                accentColor={meta.accent}
                overlaySize="sm"
                className="h-full w-full"
              />
            </div>

            <div className="min-w-0 flex-1 space-y-1.5 pt-0.5">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-black/[0.06] dark:bg-white/[0.1] border border-black/[0.06] dark:border-white/[0.1] text-[11px] font-bold text-[var(--sf-text)]">
                <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                {meta.icon}
                <span>{meta.label}</span>
              </div>

              <h2 className="text-lg sm:text-xl font-black tracking-tight text-[var(--sf-text)] line-clamp-2 leading-snug">
                {playlist.title}
              </h2>

              <p className="text-xs text-[var(--sf-muted)] font-medium truncate tabular-nums">
                <bdi>{playlist.creator}</bdi>
                {" • "}
                {formatNum(tracks.length || playlist.trackCount)} {t("tracksCount")}
                {totalDurationSec > 0 ? ` • ${formatPlaylistTotalDuration(totalDurationSec, lang)}` : ""}
              </p>
            </div>

            <button
              type="button"
              onClick={() => requestAnimatedClose()}
              aria-label={t("close")}
              className="sf-press h-10 w-10 min-h-[44px] min-w-[44px] shrink-0 rounded-full inline-flex items-center justify-center bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:hover:bg-white/[0.16] text-[var(--sf-text)] cursor-pointer transition-[transform,background-color] duration-150 active:scale-[0.95]"
            >
              <XIcon size={18} weight="bold" aria-hidden="true" />
            </button>
          </div>

          {/* Single-row Primary + Glass Action Bar */}
          <div className="relative z-10 flex items-center gap-2 mt-3.5">
            <Button
              type="button"
              variant="filled"
              disabled={tracks.length === 0}
              onClick={handlePlayAll}
              icon={
                isContextPlaying ? (
                  <PauseIcon size={16} weight="fill" aria-hidden="true" />
                ) : (
                  <PlayIcon size={16} weight="fill" aria-hidden="true" />
                )
              }
              className="flex-1 min-w-0 !h-11 !min-h-[44px] !px-4 text-xs font-bold whitespace-nowrap"
            >
              {isContextPlaying ? t("pause") : pickText("Play", "پخش کن")}
            </Button>

            <Button
              type="button"
              variant="glass"
              disabled={tracks.length === 0}
              onClick={handleShuffle}
              aria-label={t("shuffle")}
              title={t("shuffle")}
              icon={<ShuffleIcon size={16} weight="bold" aria-hidden="true" />}
              className="!h-11 !min-h-[44px] !w-11 sm:!w-auto !p-0 sm:!px-3.5 !gap-0 sm:!gap-2 [&>span:nth-child(2)]:hidden sm:[&>span:nth-child(2)]:inline text-xs font-bold shrink-0"
            >
              {t("shuffle")}
            </Button>

            <Button
              type="button"
              variant="glass"
              disabled={tracks.length === 0}
              onClick={handleSaveToSoundify}
              aria-label={savedNotice ? pickText("Saved", "ذخیره شد") : pickText("Save to Library", "ذخیره در ساندیفای")}
              title={savedNotice ? pickText("Saved", "ذخیره شد") : pickText("Save to Library", "ذخیره در ساندیفای")}
              icon={
                savedNotice ? (
                  <CheckIcon size={16} weight="bold" className="text-emerald-500" aria-hidden="true" />
                ) : (
                  <BookmarkSimpleIcon size={16} weight="bold" aria-hidden="true" />
                )
              }
              className="!h-11 !min-h-[44px] !w-11 sm:!w-auto !p-0 sm:!px-3.5 !gap-0 sm:!gap-2 [&>span:nth-child(2)]:hidden sm:[&>span:nth-child(2)]:inline text-xs font-bold shrink-0"
            >
              {savedNotice ? pickText("Saved", "ذخیره شد") : pickText("Save", "ذخیره")}
            </Button>

            <Button
              type="button"
              variant="glass"
              disabled={tracks.length === 0}
              onClick={handleBatchDownload}
              icon={
                allPlaylistTracksDownloaded ? (
                  <CheckIcon size={16} weight="bold" className="text-emerald-500" aria-hidden="true" />
                ) : playlistDownloadActive ? (
                  <CircleNotchIcon size={16} weight="bold" className="animate-spin text-indigo-400" aria-hidden="true" />
                ) : (
                  <DownloadSimpleIcon size={16} weight="bold" aria-hidden="true" />
                )
              }
              aria-label={
                allPlaylistTracksDownloaded
                  ? pickText("Playlist downloaded", "پلی‌لیست دانلود شده")
                  : playlistDownloadActive
                    ? pickText("Downloading playlist", "در حال دانلود پلی‌لیست")
                    : pickText("Download playlist", "دانلود کل پلی‌لیست")
              }
              title={
                allPlaylistTracksDownloaded
                  ? pickText("Playlist downloaded", "پلی‌لیست دانلود شده")
                  : playlistDownloadActive
                    ? pickText("Downloading playlist", "در حال دانلود پلی‌لیست")
                    : pickText("Download playlist", "دانلود کل پلی‌لیست")
              }
              className={`!h-11 !min-h-[44px] !w-11 !p-0 shrink-0 ${
                allPlaylistTracksDownloaded
                  ? "!border-emerald-500/40"
                  : playlistDownloadActive
                    ? "!border-indigo-400/50"
                    : ""
              }`}
            />
          </div>

          {(statusNotice || activeInPlaylistCount > 0) && (
            <div
              role="status"
              data-testid="playlist-modal-status-banner"
              className={`relative z-10 mt-2.5 flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-[11.5px] font-bold border ${
                statusNotice?.tone === "success" || (allPlaylistTracksDownloaded && !statusNotice)
                  ? "bg-emerald-500/12 border-emerald-500/25 text-emerald-700 dark:text-emerald-300"
                  : "bg-indigo-500/12 border-indigo-500/25 text-indigo-700 dark:text-indigo-300"
              }`}
            >
              <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                {activeInPlaylistCount > 0 && !statusNotice?.tone ? (
                  <CircleNotchIcon size={13} weight="bold" className="animate-spin shrink-0" aria-hidden="true" />
                ) : (
                  <CheckIcon size={13} weight="bold" className="shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">
                  {statusNotice?.text ||
                    pickText(
                      `Downloading playlist (${downloadedInPlaylistCount}/${tracks.length})…`,
                      `در حال دانلود (${formatNum(downloadedInPlaylistCount)} از ${formatNum(tracks.length)} آهنگ)…`,
                    )}
                </span>
              </span>
              {activeInPlaylistCount > 0 && (
                <span className="shrink-0 tabular-nums opacity-85" dir="ltr">
                  {formatNum(downloadedInPlaylistCount)}/{formatNum(tracks.length)}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Tracklist Content Layer (GPU-isolated scroll container + memoized rows) */}
        <div
          style={{ transform: "translate3d(0, 0, 0)", willChange: "scroll-position", contain: "layout style paint" }}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-5 pt-3 mb-[var(--sab,env(safe-area-inset-bottom,0px))] pb-7 space-y-1"
        >
          {loading && tracks.length === 0 ? (
            <div className="space-y-2 py-2" aria-busy="true">
              {[0, 1, 2, 3, 4].map((row) => (
                <div
                  key={row}
                  className="flex items-center gap-3 p-2.5 rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] animate-pulse"
                >
                  <div className="h-11 w-11 rounded-xl bg-black/[0.08] dark:bg-white/[0.1] shrink-0" />
                  <div className="flex-1 space-y-1.5 min-w-0">
                    <div className="h-3.5 w-3/5 rounded-full bg-black/[0.08] dark:bg-white/[0.1]" />
                    <div className="h-3 w-2/5 rounded-full bg-black/[0.05] dark:bg-white/[0.07]" />
                  </div>
                </div>
              ))}
            </div>
          ) : errorMsg && tracks.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-3">
              <WarningCircleIcon size={36} weight="duotone" className="mx-auto text-rose-500" aria-hidden="true" />
              <p className="text-xs sm:text-sm text-[var(--sf-muted)] max-w-sm mx-auto leading-relaxed">
                {errorMsg}
              </p>
              <Button
                type="button"
                variant="glass"
                onClick={() => void loadTracks(playlist)}
                icon={<ArrowClockwiseIcon size={15} weight="bold" aria-hidden="true" />}
              >
                {pickText("Retry", "تلاش مجدد")}
              </Button>
            </div>
          ) : tracks.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-2.5">
              <PlaylistIcon size={36} weight="duotone" className="mx-auto text-[var(--sf-muted)]" aria-hidden="true" />
              <p className="text-xs sm:text-sm font-medium text-[var(--sf-muted)] max-w-sm mx-auto leading-relaxed">
                {pickText("This playlist is currently empty.", "این پلی‌لیست در حال حاضر خالی است.")}
              </p>
              <Button
                type="button"
                variant="glass"
                onClick={() => void loadTracks(playlist)}
                icon={<ArrowClockwiseIcon size={15} weight="bold" aria-hidden="true" />}
              >
                {pickText("Refresh", "بروزرسانی")}
              </Button>
            </div>
          ) : (
            visibleTracks.map((tr, idx) => {
              const isCurrent = currentTrack?.id === tr.id;
              return (
                <PlaylistTrackRow
                  key={`${tr.id}-${idx}`}
                  tr={tr}
                  idx={idx}
                  isCurrent={isCurrent}
                  isRowPlaying={isCurrent && isPlaying}
                  isDownloaded={downloadedIdSet.has(tr.id)}
                  activePct={activeDownloadMap.get(tr.id)}
                  inPlaylistTitles={trackSavedPlaylistMap.get(tr.id) || EMPTY_STRING_LIST}
                  onPlayRow={handlePlayRow}
                  onWarmRow={handleWarmRow}
                  onAddToPlaylist={handleAddToPlaylistRow}
                  onDownloadRow={handleDownloadRow}
                  formatNum={formatNum}
                  pickText={pickText}
                />
              );
            })
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}
