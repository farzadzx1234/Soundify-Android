"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AppleLogoIcon,
  ArrowDownIcon,
  BookmarkSimpleIcon,
  CheckIcon,
  CircleNotchIcon,
  DiscIcon,
  LinkIcon,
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
import {
  api,
  ApiError,
  externalTracksCache,
  extractYouTubeIdClient,
  getPlaylistDetailHref,
  resolveSpotifyTrackStream,
} from "@/lib/api";
import { detectExternalMediaLink } from "@/lib/externalPlaylist";
import { isYouTubeDirectAvailable, prefetchExternalStreamDirect } from "@/lib/youtubeDirect";
import { createCustomPlaylist, linkCloudPlaylistToCustom } from "@/lib/customPlaylists";
import { resolveTrackCoversBatch } from "@/lib/motionArtwork";
import {
  batchDownloadTracks,
  resolveDownloadedTrackId,
  useActiveDownloads,
  useDownloadedTracks,
} from "@/lib/downloadManager";
import { filterSensitiveTracks } from "@/lib/contentFilter";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { formatDuration } from "@/lib/lrc";
import { isPlaylistContextPlaying } from "@/lib/trackIdentity";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { Button, Glass, Input } from "@/components/GlassControls";
import { PlaylistMosaic } from "@/components/PlaylistMosaic";
import { ExternalTrackCard } from "@/components/ExternalTrackCard";
import type { ExternalPlaylistMetadata, Playlist, Track } from "@/lib/types";

interface ExternalPlaylistImporterProps {
  /** Optional external URL pushed automatically (e.g. when pasted into Search input). */
  externalUrl?: string;
  /** Hide the standalone link form when the parent Search input already supplies the URL. */
  hideUrlInput?: boolean;
  onRequestAuth?: () => void;
  onRequestGlobalAccess?: () => void;
  onPlaylistSaved?: (result: { localId: string; cloudId?: string; playlist: Playlist }) => void;
  onClear?: () => void;
}

function canonicalizeCoverUrlForCompare(raw: string | null | undefined): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  if (trimmed.includes("/api/stream/external-cover")) {
    const qIdx = trimmed.indexOf("?");
    if (qIdx >= 0) {
      const inner = new URLSearchParams(trimmed.slice(qIdx + 1)).get("url")?.trim();
      if (inner) return inner;
    }
  }
  return trimmed;
}

export function ExternalPlaylistImporter({
  externalUrl,
  hideUrlInput = false,
  onRequestAuth,
  onRequestGlobalAccess,
  onPlaylistSaved,
  onClear,
}: ExternalPlaylistImporterProps) {
  const { user, openAuthDialog } = useAuth();
  const { pickText, formatNum, t } = useI18n();
  const { currentTrack, isPlaying, isBuffering, playbackContextId, playTrack, togglePlay } = usePlayer();
  const { downloadedTracks } = useDownloadedTracks();
  const activeDownloads = useActiveDownloads();

  const [urlInput, setUrlInput] = useState(externalUrl || "");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loadedPlaylist, setLoadedPlaylist] = useState<ExternalPlaylistMetadata | null>(null);
  const [loadedTracks, setLoadedTracks] = useState<Track[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedLocalId, setSavedLocalId] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [batchDownloading, setBatchDownloading] = useState(false);
  const lastAutoLoadedRef = useRef("");
  const coverEnrichGenRef = useRef(0);

  const loadPlaylistUrl = async (rawUrl: string, forceRefresh = false) => {
    const clean = rawUrl.trim();
    if (!clean) return;
    if (!detectExternalMediaLink(clean)) {
      setErrorMsg(
        pickText(
          "Please paste a valid YouTube, Spotify, SoundCloud, or Apple Music playlist or track URL.",
          "لطفاً لینک معتبر پلی‌لیست یا ترک یوتیوب، اسپاتیفای، ساندکلود یا اپل موزیک را وارد کنید.",
        ),
      );
      return;
    }

    const gen = ++coverEnrichGenRef.current;
    setLoading(true);
    setErrorMsg(null);
    setSavedLocalId(null);
    setSaveFeedback(null);

    try {
      const res = await api.fetchExternalPlaylist(clean, { limit: 80, forceRefresh });
      if (coverEnrichGenRef.current !== gen) return;
      const safeTracks = filterSensitiveTracks(res.tracks || []);
      for (const tr of safeTracks) {
        if (tr?.id) externalTracksCache.set(tr.id, tr);
      }
      setLoadedPlaylist(res.playlist);
      setLoadedTracks(safeTracks);
      if (safeTracks.length === 0) {
        setErrorMsg(
          pickText(
            "No playable tracks were found in this playlist.",
            "آهنگ قابل پخشی در این پلی‌لیست پیدا نشد.",
          ),
        );
      } else {
        // Warm up the first track's stream URL immediately so Play / Play All starts faster
        const firstTrack = safeTracks[0];
        if (firstTrack && isYouTubeDirectAvailable()) {
          const firstYt = extractYouTubeIdClient(firstTrack.pageUrl || firstTrack.audioUrl || firstTrack.id);
          if (firstYt) {
            void prefetchExternalStreamDirect({ videoId: firstYt });
          } else if (firstTrack.pageUrl && firstTrack.pageUrl.includes("soundcloud.com/")) {
            void prefetchExternalStreamDirect({ soundcloudUrl: firstTrack.pageUrl });
          } else if (firstTrack.source === "spotify" || firstTrack.source === "apple") {
            void resolveSpotifyTrackStream(firstTrack).catch(() => {});
          }
        }
        // Detect if the playlist stamped a single shared cover across multiple tracks
        const playlistCoverKey = canonicalizeCoverUrlForCompare(res.playlist?.coverUrl);
        const coverFreq = new Map<string, number>();
        for (const tr of safeTracks) {
          const ck = canonicalizeCoverUrlForCompare(tr.coverUrl);
          if (ck) coverFreq.set(ck, (coverFreq.get(ck) ?? 0) + 1);
        }
        const needCoverTracks = safeTracks.filter((tr) => {
          const ck = canonicalizeCoverUrlForCompare(tr.coverUrl);
          return !ck || (playlistCoverKey && ck === playlistCoverKey) || (coverFreq.get(ck) ?? 0) >= 3;
        });

        if (needCoverTracks.length > 0) {
          void (async () => {
            // Chunk by 24 (matches native plugin limit) with up to 2 concurrent batches
            // so 80+ track playlists populate individual artwork in ~1-2 seconds.
            const chunks: Track[][] = [];
            for (let start = 0; start < needCoverTracks.length; start += 24) {
              chunks.push(needCoverTracks.slice(start, start + 24));
            }
            for (let idx = 0; idx < chunks.length; idx += 2) {
              if (coverEnrichGenRef.current !== gen) return;
              const pair = chunks.slice(idx, idx + 2);
              const maps = await Promise.all(
                pair.map((batch) =>
                  resolveTrackCoversBatch(
                    batch.map((t) => ({ id: t.id, title: t.title, artistName: t.artistName })),
                  ),
                ),
              );
              if (coverEnrichGenRef.current !== gen) return;
              const mergedCovers: Record<string, string> = {};
              for (const m of maps) {
                Object.assign(mergedCovers, m);
              }
              if (Object.keys(mergedCovers).length === 0) continue;

              setLoadedTracks((prev) =>
                prev.map((tr) => {
                  const newCover = mergedCovers[tr.id];
                  if (!newCover) return tr;
                  const updated = { ...tr, coverUrl: newCover };
                  externalTracksCache.set(tr.id, updated);
                  return updated;
                }),
              );
            }
          })();
        }
      }
    } catch (err: unknown) {
      if (
        (err instanceof ApiError && (err.status === 403 || err.code === "GLOBAL_SEARCH_ACCESS_REQUIRED")) ||
        String(err).includes("GLOBAL_SEARCH_ACCESS_REQUIRED")
      ) {
        if (!user) {
          (onRequestAuth ?? openAuthDialog)();
        } else {
          onRequestGlobalAccess?.();
        }
        setErrorMsg(
          pickText(
            "Global music access is required to load external playlists.",
            "برای بارگذاری پلی‌لیست‌های خارجی نیاز به دسترسی پخش جهانی دارید.",
          ),
        );
      } else {
        const rawErr = err instanceof Error ? err.message : "";
        const isServerToolErr =
          /no module named|yt_dlp|yt-dlp|\/usr\/bin\/python|traceback|enoent|spawn\s/i.test(rawErr);
        setErrorMsg(
          isServerToolErr || !rawErr
            ? pickText(
                "Could not load this playlist right now. Please try again in a moment or check the link.",
                "دریافت اطلاعات این پلی‌لیست در حال حاضر امکان‌پذیر نشد. لطفاً لحظاتی دیگر دوباره تلاش کنید یا لینک را بررسی کنید.",
              )
            : rawErr,
        );
      }
      setLoadedPlaylist(null);
      setLoadedTracks([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const clean = (externalUrl || "").trim();
    if (!clean || clean === lastAutoLoadedRef.current || !detectExternalMediaLink(clean)) return;
    lastAutoLoadedRef.current = clean;
    const timer = setTimeout(() => {
      setUrlInput(clean);
      void loadPlaylistUrl(clean);
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalUrl]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    lastAutoLoadedRef.current = urlInput.trim();
    void loadPlaylistUrl(urlInput);
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        setUrlInput(text.trim());
        if (detectExternalMediaLink(text.trim())) {
          lastAutoLoadedRef.current = text.trim();
          void loadPlaylistUrl(text.trim());
        }
      }
    } catch {
      // Clipboard API unavailable in context
    }
  };

  const playlistContextId = loadedPlaylist ? `extpl:${loadedPlaylist.id}` : "";
  const isPlaylistPlaying = isPlaylistContextPlaying({
    isPlaying,
    currentTrack,
    playbackContextId,
    playlistId: playlistContextId || "__none__",
    tracks: loadedTracks,
  });

  const downloadedCount = useMemo(() => {
    if (loadedTracks.length === 0) return 0;
    let count = 0;
    for (const tr of loadedTracks) {
      if (resolveDownloadedTrackId(tr) || downloadedTracks.some((d) => d.trackId === tr.id)) {
        count += 1;
      }
    }
    return count;
  }, [downloadedTracks, loadedTracks]);

  const activePlaylistDownloadCount = useMemo(() => {
    if (loadedTracks.length === 0 || activeDownloads.length === 0) return 0;
    const ids = new Set(loadedTracks.map((t) => t.id));
    return activeDownloads.filter((d) => ids.has(d.trackId)).length;
  }, [activeDownloads, loadedTracks]);

  const totalDurationSec = useMemo(
    () => loadedTracks.reduce((acc, tr) => acc + (tr.durationSec || 0), 0),
    [loadedTracks],
  );

  const handlePlayAll = () => {
    if (loadedTracks.length === 0) return;
    void triggerHapticFeedback("playPause");
    if (isPlaylistPlaying && isBuffering) {
      togglePlay();
      return;
    }
    if (isPlaylistPlaying) {
      togglePlay();
      return;
    }
    playTrack(loadedTracks[0], loadedTracks, 0, true, playlistContextId);
  };

  const handleShuffle = () => {
    if (loadedTracks.length === 0) return;
    void triggerHapticFeedback("selection");
    const shuffled = [...loadedTracks].sort(() => Math.random() - 0.5);
    playTrack(shuffled[0], shuffled, 0, true, playlistContextId);
  };

  const handleDownloadAll = async () => {
    if (loadedTracks.length === 0 || batchDownloading) return;
    void triggerHapticFeedback("selection");
    setBatchDownloading(true);
    try {
      await batchDownloadTracks(loadedTracks);
    } finally {
      setBatchDownloading(false);
    }
  };

  const handleSaveFullPlaylist = async () => {
    if (!loadedPlaylist || loadedTracks.length === 0 || saving || savedLocalId) return;
    void triggerHapticFeedback("selection");
    setSaving(true);
    setSaveFeedback(null);

    try {
      const localRecord = createCustomPlaylist({
        title: loadedPlaylist.title,
        description: loadedPlaylist.descriptionFa || loadedPlaylist.description,
        accentColor: loadedPlaylist.accentColor,
        sourceUrl: loadedPlaylist.sourceUrl,
        initialTracks: loadedTracks,
      });
      setSavedLocalId(localRecord.id);

      let cloudId: string | undefined;
      if (user) {
        try {
          const cloudRes = await api.importExternalPlaylist({
            title: loadedPlaylist.title,
            titleFa: loadedPlaylist.titleFa,
            description: loadedPlaylist.description,
            descriptionFa: loadedPlaylist.descriptionFa,
            accentColor: loadedPlaylist.accentColor,
            sourceUrl: loadedPlaylist.sourceUrl,
            tracks: loadedTracks,
          });
          if (cloudRes?.playlist?.id) {
            cloudId = cloudRes.playlist.id;
            linkCloudPlaylistToCustom(localRecord.id, cloudId);
          }
        } catch {
          // Local offline custom playlist already succeeded cleanly
        }
      }

      setSaveFeedback(
        pickText(
          "Playlist added to Library!",
          "پلی‌لیست کامل به بخش پلی‌لیست‌های شما اضافه شد!",
        ),
      );
      onPlaylistSaved?.({
        localId: localRecord.id,
        cloudId,
        playlist: {
          id: localRecord.id,
          title: localRecord.title,
          titleFa: localRecord.titleFa,
          description: localRecord.description,
          descriptionFa: localRecord.descriptionFa,
          accentColor: localRecord.accentColor,
          isFeatured: false,
          trackCount: loadedTracks.length,
          coverUrls: loadedPlaylist.coverUrls,
        },
      });
    } finally {
      setSaving(false);
    }
  };

  const sourceBadge =
    loadedPlaylist?.source === "youtube"
      ? {
          label: pickText("YouTube", "یوتیوب"),
          icon: <YoutubeLogoIcon size={14} weight="fill" className="text-red-500" aria-hidden="true" />,
          cls: "bg-red-500/12 text-red-500 border-red-500/25",
        }
      : loadedPlaylist?.source === "soundcloud"
        ? {
            label: pickText("SoundCloud", "ساندکلود"),
            icon: <SoundcloudLogoIcon size={14} weight="fill" className="text-orange-500" aria-hidden="true" />,
            cls: "bg-orange-500/12 text-orange-500 border-orange-500/25",
          }
        : loadedPlaylist?.source === "apple"
          ? {
              label: pickText("Apple Music", "اپل موزیک"),
              icon: <AppleLogoIcon size={14} weight="fill" className="text-rose-500" aria-hidden="true" />,
              cls: "bg-rose-500/12 text-rose-500 border-rose-500/25",
            }
          : loadedPlaylist?.source === "deezer"
            ? {
                label: pickText("Deezer", "دیزر"),
                icon: <DiscIcon size={14} weight="fill" className="text-purple-500" aria-hidden="true" />,
                cls: "bg-purple-500/12 text-purple-500 border-purple-500/25",
              }
            : {
                label: pickText("Spotify", "اسپاتیفای"),
                icon: <SpotifyLogoIcon size={14} weight="fill" className="text-emerald-500" aria-hidden="true" />,
                cls: "bg-emerald-500/12 text-emerald-500 border-emerald-500/25",
              };

  return (
    <div className="space-y-4">
      {!hideUrlInput && (
        <Glass className="rounded-3xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-500">
                <LinkIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div>
                <h3 className="text-sm sm:text-base font-extrabold text-[var(--sf-text)]">
                  {pickText("Load Playlist or Track Link", "بارگذاری پلی‌لیست یا ترک با لینک")}
                </h3>
                <p className="text-[11px] text-[var(--sf-muted)]">
                  {pickText(
                    "Paste a YouTube, Spotify, SoundCloud, or Apple Music playlist or single track URL to play, download, or save",
                    "لینک پلی‌لیست یا آهنگ تکی یوتیوب، اسپاتیفای، ساندکلود یا اپل موزیک را وارد کنید تا دقیقاً باز و پخش شود",
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-[10px] font-bold flex-wrap">
              <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 bg-red-500/10 text-red-500">
                <YoutubeLogoIcon size={12} weight="fill" aria-hidden="true" /> YouTube
              </span>
              <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 bg-emerald-500/10 text-emerald-500">
                <SpotifyLogoIcon size={12} weight="fill" aria-hidden="true" /> Spotify
              </span>
              <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 bg-orange-500/10 text-orange-500">
                <SoundcloudLogoIcon size={12} weight="fill" aria-hidden="true" /> SoundCloud
              </span>
              <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 bg-rose-500/10 text-rose-500">
                <AppleLogoIcon size={12} weight="fill" aria-hidden="true" /> Apple Music
              </span>
              <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 bg-purple-500/10 text-purple-500">
                <DiscIcon size={12} weight="fill" aria-hidden="true" /> Deezer
              </span>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5">
            <div className="flex-1 min-w-0">
              <Input
                type="url"
                dir="ltr"
                aria-label={pickText("Playlist or Track URL", "لینک پلی‌لیست یا ترک")}
                placeholder="https://open.spotify.com/... | music.apple.com/... | youtube.com/watch?v=... | soundcloud.com/..."
                value={urlInput}
                onValueChange={setUrlInput}
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="glass"
                onClick={() => void handlePasteClipboard()}
                className="!min-h-[42px] !px-3.5 text-xs font-bold"
              >
                {pickText("Paste", "چسباندن")}
              </Button>
              <Button
                type="submit"
                variant="filled"
                disabled={loading || !urlInput.trim()}
                icon={
                  loading ? (
                    <CircleNotchIcon size={16} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <PlaylistIcon size={16} weight="bold" aria-hidden="true" />
                  )
                }
                className="!min-h-[42px] !px-5 text-xs font-bold"
              >
                {loading
                  ? pickText("Loading...", "در حال دریافت...")
                  : pickText("Load Link", "بارگذاری لینک")}
              </Button>
            </div>
          </form>
        </Glass>
      )}

      {loading && (
        <Glass className="rounded-3xl p-6 text-center space-y-3">
          <CircleNotchIcon size={28} className="mx-auto animate-spin text-emerald-500" aria-hidden="true" />
          <p className="text-xs sm:text-sm font-bold text-[var(--sf-text)]">
            {pickText("Extracting playlist tracks...", "در حال استخراج اطلاعات و آهنگ‌های پلی‌لیست...")}
          </p>
        </Glass>
      )}

      {errorMsg && !loading && (
        <Glass className="rounded-2xl p-4 border border-rose-500/30 bg-rose-500/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <WarningCircleIcon size={20} weight="fill" className="text-rose-500 shrink-0" aria-hidden="true" />
            <p dir="auto" className="text-xs sm:text-sm font-semibold text-rose-600 dark:text-rose-300">{errorMsg}</p>
          </div>
          {onClear && (
            <button
              type="button"
              onClick={onClear}
              aria-label={t("close")}
              className="p-1.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 shrink-0 cursor-pointer"
            >
              <XIcon size={15} aria-hidden="true" />
            </button>
          )}
        </Glass>
      )}

      {loadedPlaylist && loadedTracks.length > 0 && !loading && (
        loadedTracks.length === 1 ? (
          <div className="space-y-2.5 max-w-2xl">
            <div className="flex items-center justify-between gap-2 px-1">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${sourceBadge.cls}`}
              >
                {sourceBadge.icon}
                <span>
                  {sourceBadge.label} • {pickText("Single Track", "تک‌ترک")}
                </span>
              </span>
              {onClear && (
                <button
                  type="button"
                  onClick={onClear}
                  aria-label={t("close")}
                  className="p-1.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 text-[var(--sf-muted)] hover:text-[var(--sf-text)] cursor-pointer"
                >
                  <XIcon size={15} aria-hidden="true" />
                </button>
              )}
            </div>
            <ExternalTrackCard
              track={loadedTracks[0]}
              queue={loadedTracks}
              autoExpand={true}
            />
          </div>
        ) : (
        <div className="space-y-4">
          {/* Curated External Playlist Header */}
          <Glass className="rounded-3xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row items-center sm:items-end gap-4 sm:gap-5">
              <PlaylistMosaic
                coverUrls={loadedPlaylist.coverUrls}
                tracks={loadedTracks}
                className="h-36 w-36 rounded-2xl shadow-xl ring-1 ring-black/10 dark:ring-white/15 shrink-0"
              />
              <div className="flex-1 min-w-0 text-center sm:text-start space-y-1.5">
                <div className="flex items-center justify-center sm:justify-start gap-2 flex-wrap">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${sourceBadge.cls}`}
                  >
                    {sourceBadge.icon}
                    <span>{sourceBadge.label}</span>
                  </span>
                  <span className="text-xs font-semibold text-[var(--sf-muted)] tabular-nums">
                    {formatNum(loadedTracks.length)} {t("tracksCount")}
                    {totalDurationSec > 0 ? ` • ${formatDuration(totalDurationSec)}` : ""}
                  </span>
                </div>

                <h2 className="text-xl sm:text-2xl font-black text-[var(--sf-text)] line-clamp-2">
                  {pickText(loadedPlaylist.title, loadedPlaylist.titleFa)}
                </h2>

                {loadedPlaylist.creator && (
                  <p className="text-xs sm:text-sm text-[var(--sf-muted)] font-medium truncate">
                    {loadedPlaylist.creator}
                  </p>
                )}
              </div>
            </div>

            {/* Symmetrical 2-Row Action Grid */}
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2.5 w-full">
                <button
                  type="button"
                  onClick={handlePlayAll}
                  className="sf-press w-full h-11 min-h-[44px] rounded-full px-4 bg-slate-950 text-white dark:bg-white dark:text-slate-950 inline-flex items-center justify-center gap-2 text-xs font-bold shadow-md cursor-pointer"
                >
                  {isPlaylistPlaying && isBuffering ? (
                    <CircleNotchIcon size={16} className="animate-spin shrink-0" aria-hidden="true" />
                  ) : isPlaylistPlaying ? (
                    <PauseIcon size={16} weight="fill" className="shrink-0" aria-hidden="true" />
                  ) : (
                    <PlayIcon size={16} weight="fill" className="shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">
                    {isPlaylistPlaying ? t("pause") : pickText("Play All", "پخش کامل")}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleShuffle}
                  className="sf-press w-full h-11 min-h-[44px] rounded-full px-4 bg-black/[0.06] dark:bg-white/[0.1] border border-black/[0.08] dark:border-white/[0.14] text-[var(--sf-text)] inline-flex items-center justify-center gap-2 text-xs font-bold cursor-pointer"
                >
                  <ShuffleIcon size={15} weight="bold" className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{t("shuffle")}</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5 w-full">
                <button
                  type="button"
                  onClick={() => void handleDownloadAll()}
                  disabled={batchDownloading && activePlaylistDownloadCount > 0}
                  className="sf-press w-full h-10 min-h-[40px] rounded-2xl px-3 bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.07] dark:border-white/[0.1] text-[var(--sf-text)] inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold disabled:opacity-45 cursor-pointer"
                >
                  {activePlaylistDownloadCount > 0 ? (
                    <CircleNotchIcon size={15} className="animate-spin text-emerald-500 shrink-0" aria-hidden="true" />
                  ) : downloadedCount === loadedTracks.length ? (
                    <CheckIcon size={15} weight="bold" className="text-emerald-500 shrink-0" aria-hidden="true" />
                  ) : (
                    <ArrowDownIcon size={15} weight="bold" className="text-indigo-500 shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">
                    {downloadedCount === loadedTracks.length
                      ? pickText("All Downloaded", "همه دانلود شدند")
                      : activePlaylistDownloadCount > 0
                        ? pickText(
                            `Downloading (${downloadedCount}/${loadedTracks.length})`,
                            `دانلود (${formatNum(downloadedCount)}/${formatNum(loadedTracks.length)})`,
                          )
                        : pickText("Download All", "دانلود همه")}
                  </span>
                </button>

                {savedLocalId ? (
                  <Link
                    href={getPlaylistDetailHref(savedLocalId)}
                    className="w-full h-10 min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 text-[11px] font-bold transition-colors hover:bg-emerald-500/25 truncate"
                  >
                    <CheckIcon size={15} weight="bold" className="shrink-0" aria-hidden="true" />
                    <span className="truncate">{pickText("Saved • Open", "ذخیره شد • باز کردن")}</span>
                  </Link>
                ) : (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveFullPlaylist()}
                    className="sf-press w-full h-10 min-h-[40px] rounded-2xl px-3 bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.07] dark:border-white/[0.1] text-[var(--sf-text)] inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    {saving ? (
                      <CircleNotchIcon size={15} className="animate-spin shrink-0" aria-hidden="true" />
                    ) : (
                      <BookmarkSimpleIcon size={15} weight="bold" className="text-amber-500 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">{pickText("Save Playlist", "ذخیره پلی‌لیست")}</span>
                  </button>
                )}
              </div>
            </div>

            {saveFeedback && (
              <p role="status" className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 text-center">
                {saveFeedback}
              </p>
            )}
          </Glass>

          {/* Individual Track List (Play, Download, Like, Add to Single Playlist) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {loadedTracks.map((tr) => (
              <ExternalTrackCard
                key={tr.id}
                track={tr}
                queue={loadedTracks}
                contextId={playlistContextId}
                compact={true}
                autoExpand={true}
              />
            ))}
          </div>
        </div>
        )
      )}
    </div>
  );
}
