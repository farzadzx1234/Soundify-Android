"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowClockwiseIcon,
  BookmarkSimpleIcon,
  CheckIcon,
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
import {
  fetchConnectedPlaylistTracksNative,
  getCachedConnectedPlaylistTracks,
  type ConnectedPlatformId,
  type ConnectedPlatformPlaylist,
} from "@/lib/connectedAccounts";
import { createCustomPlaylist } from "@/lib/customPlaylists";
import {
  batchDownloadTracks,
  useActiveDownloads,
  useDownloadedTracks,
} from "@/lib/downloadManager";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { formatDuration, formatPlaylistTotalDuration } from "@/lib/lrc";
import { areTracksSameIdentity } from "@/lib/trackIdentity";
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

export function ConnectedPlaylistDetailModal({
  playlist,
  onClose,
  onSavedToLibrary,
}: ConnectedPlaylistDetailModalProps) {
  const { lang, pickText, formatNum, t } = useI18n();
  const { resolved } = useTheme();
  const { currentTrack, isPlaying, playbackContextId, playTrack, togglePlay } = usePlayer();
  const { downloadedTracks } = useDownloadedTracks();
  const activeDownloads = useActiveDownloads();

  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedForId, setSavedForId] = useState<string | null>(null);
  const [batchQueuedForId, setBatchQueuedForId] = useState<string | null>(null);
  const savedNotice = Boolean(playlist && savedForId === playlist.id);
  const batchQueued = Boolean(playlist && batchQueuedForId === playlist.id);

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
        setTracks(res.tracks);
      } else if (!cached.length && !res.ok) {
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
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        void loadTracks(playlist, () => cancelled);
      }
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [loadTracks, playlist]);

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

  const contextId = playlist ? `extpl:${playlist.id}` : "";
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

  const downloadedIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const d of downloadedTracks) {
      if (d?.track?.id) s.add(d.track.id);
    }
    return s;
  }, [downloadedTracks]);

  const activeDownloadIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const d of activeDownloads) {
      if (d?.trackId) s.add(d.trackId);
    }
    return s;
  }, [activeDownloads]);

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
    onSavedToLibrary?.(playlist.title);
    window.setTimeout(() => setSavedForId((prev) => (prev === playlist.id ? null : prev)), 3000);
  };

  const handleBatchDownload = () => {
    if (!tracks.length || batchQueued) return;
    void triggerHapticFeedback("tap");
    setBatchQueuedForId(playlist.id);
    void batchDownloadTracks(tracks);
  };

  const modalNode = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={playlist.title}
      data-testid="connected-playlist-detail-modal"
      className="fixed inset-0 z-[150] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-md p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="sf-sheet-up sm:sf-modal-pop relative w-full max-w-2xl max-h-[90dvh] sm:max-h-[85dvh] flex flex-col overflow-hidden rounded-t-[28px] sm:rounded-[28px] bg-[#f8f9fc] dark:bg-[#11131b] text-[var(--sf-text)] shadow-[0_24px_70px_rgba(0,0,0,0.5)] border-t border-x sm:border border-black/[0.08] dark:border-white/[0.1]"
      >
        {/* Top Hero Banner with Blurred Artwork Backdrop + Scrim */}
        <div className="relative overflow-hidden shrink-0 px-4 sm:px-6 pt-3 sm:pt-5 pb-4 border-b border-black/[0.06] dark:border-white/[0.08]">
          {playlist.coverUrl && (
            <>
              <img
                data-glisse-backdrop=""
                src={playlist.coverUrl}
                alt=""
                aria-hidden="true"
                referrerPolicy="no-referrer"
                className="pointer-events-none absolute inset-0 h-full w-full object-cover scale-125 blur-2xl opacity-30 dark:opacity-35"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/55 via-white/75 to-[#f8f9fc] dark:from-black/35 dark:via-[#11131b]/75 dark:to-[#11131b]"
              />
            </>
          )}

          {/* Drag indicator on mobile */}
          <div className="relative z-10 w-10 h-1 rounded-full bg-black/20 dark:bg-white/25 mx-auto mb-3 sm:hidden" />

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
              onClick={onClose}
              aria-label={t("close")}
              className="sf-press h-10 w-10 min-h-[44px] min-w-[44px] shrink-0 rounded-full inline-flex items-center justify-center bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:hover:bg-white/[0.16] text-[var(--sf-text)] cursor-pointer"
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
              disabled={tracks.length === 0 || batchQueued}
              onClick={handleBatchDownload}
              icon={<DownloadSimpleIcon size={16} weight="bold" aria-hidden="true" />}
              aria-label={pickText("Download playlist", "دانلود کل پلی‌لیست")}
              title={pickText("Download playlist", "دانلود کل پلی‌لیست")}
              className="!h-11 !min-h-[44px] !w-11 !p-0 shrink-0"
            />
          </div>
        </div>

        {/* Tracklist Content Layer (Clean Standard Rows — zero glass-on-glass) */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-3 pb-[max(1.5rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1rem))] space-y-1">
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
            tracks.map((tr, idx) => {
              const isCurrent = currentTrack?.id === tr.id;
              const isRowPlaying = isCurrent && isPlaying;
              const isDownloaded = downloadedIdSet.has(tr.id);
              const dlActive = activeDownloadIdSet.has(tr.id);
              return (
                <div
                  key={`${tr.id}-${idx}`}
                  className={`group flex items-center gap-3 min-h-[58px] px-2.5 py-1.5 rounded-2xl transition-colors ${
                    isCurrent
                      ? "bg-indigo-500/12 dark:bg-indigo-500/20"
                      : "hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("tap");
                      if (isCurrent) {
                        togglePlay();
                      } else {
                        playTrack(tr, tracks, 0, true, contextId);
                      }
                    }}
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
                    onClick={() => openPlaylistPicker(tr)}
                    aria-label={pickText(`Add ${tr.title} to Soundify playlist`, `افزودن ${tr.title} به پلی‌لیست`)}
                    className="sf-press h-9 w-9 shrink-0 rounded-full inline-flex items-center justify-center text-[var(--sf-muted)] hover:text-[var(--sf-text)] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] cursor-pointer"
                  >
                    <ListPlusIcon size={16} weight="bold" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (!isDownloaded && !dlActive) {
                        void batchDownloadTracks([tr]);
                      }
                    }}
                    aria-label={
                      isDownloaded
                        ? pickText("Downloaded", "دانلود شده")
                        : pickText(`Download ${tr.title}`, `دانلود ${tr.title}`)
                    }
                    className={`sf-press h-9 w-9 shrink-0 rounded-full inline-flex items-center justify-center cursor-pointer ${
                      isDownloaded
                        ? "text-emerald-500"
                        : "text-[var(--sf-muted)] hover:text-[var(--sf-text)] hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                    }`}
                  >
                    {isDownloaded ? (
                      <CheckIcon size={15} weight="bold" aria-hidden="true" />
                    ) : (
                      <DownloadSimpleIcon size={16} weight="bold" aria-hidden="true" />
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}
