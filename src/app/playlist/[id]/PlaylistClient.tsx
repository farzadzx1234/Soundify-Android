"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  BookmarkSimpleIcon,
  CheckIcon,
  ClockIcon,
  PauseIcon,
  PencilSimpleIcon,
  PlayIcon,
  PlaylistIcon,
  ShuffleIcon,
  SparkleIcon,
  TrashIcon,
  WaveformIcon,
} from "@phosphor-icons/react";
import { api, getCachedCatalogTracks, getPlaylistDetailHref, resolveMediaUrl } from "@/lib/api";
import { prefetchCoverBatch } from "@/lib/coverCacheManager";
import { optimizeCoverUrlForDisplay } from "@/lib/coverUrlOptimizer";
import { isDeviceLocalOnlyTrack, isPlaylistContextPlaying } from "@/lib/trackIdentity";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { Button, Glass } from "@/components/GlassControls";
import { PlaylistMosaic } from "@/components/PlaylistMosaic";
import { PlaylistMixEditorSheet } from "@/components/PlaylistMixEditorSheet";
import { PlaylistMixTrackList } from "@/components/PlaylistMixTrackList";
import { VirtualizedTrackTable } from "@/components/VirtualizedTrackTable";
import {
  customRecordToPlaylist,
  deleteCustomPlaylist,
  isCorruptedOrBlobCover,
  removeTrackFromCustomPlaylist,
  reorderCustomPlaylistTracks,
  savePersonalizedMixAsCustomPlaylist,
  updateCustomPlaylist,
  updateTrackCoverInCustomPlaylist,
  useCustomPlaylists,
} from "@/lib/customPlaylists";
import {
  getFallbackTrackMixProfile,
  setPlaylistMixEnabled,
  sortTracksForHarmonicMix,
  usePlaylistMixState,
  useTrackMixProfiles,
} from "@/lib/playlistMixTransitions";
import { useDownloadedTracks } from "@/lib/downloadManager";
import { formatPlaylistTotalDuration } from "@/lib/lrc";
import { extractCleanTitleAndArtist } from "@/lib/lyricsCleaner";
import { isMatchingExternalFallback } from "@/lib/externalFallbackMatcher";
import { getDownloadedTrack } from "@/lib/offlineAudioStorage";
import {
  buildPersonalizedMixes,
  getCachedPersonalizedMix,
} from "@/lib/listeningPersonalization";
import type { Playlist, Track } from "@/lib/types";

export default function PlaylistClient() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const queryId = searchParams.get("id");
  const id =
    queryId && queryId.trim()
      ? queryId.trim()
      : params?.id && params.id !== "default"
        ? params.id
        : "";
  const { user } = useAuth();
  const { t, pickText, formatNum, lang } = useI18n();
  const { currentTrack, isPlaying, playbackContextId, playTrack, togglePlay } = usePlayer();
  const { downloadedTracks } = useDownloadedTracks();
  const customPlaylists = useCustomPlaylists();

  const isCustomPlaylist = id.startsWith("cpl-");
  const isMixPlaylist = id.startsWith("mix-");

  const customRecord = useMemo(
    () => (isCustomPlaylist ? customPlaylists.find((p) => p.id === id) ?? null : null),
    [customPlaylists, id, isCustomPlaylist],
  );

  const resolvedMix = useMemo(() => {
    if (!isMixPlaylist) return null;
    const cached = getCachedPersonalizedMix(id);
    if (cached) return cached;
    const catalog = getCachedCatalogTracks() ?? [];
    const dl = downloadedTracks.map((d) => d.track);
    const rebuilt = buildPersonalizedMixes(catalog, dl, [], lang);
    return rebuilt.find((m) => m.id === id) ?? null;
  }, [downloadedTracks, id, isMixPlaylist, lang]);

  const [serverPlaylist, setServerPlaylist] = useState<Playlist | null>(null);
  const [serverTracks, setServerTracks] = useState<Track[]>([]);
  const [notFound, setNotFound] = useState(false);
  const [actionErr, setActionErr] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [coverBadgeDraft, setCoverBadgeDraft] = useState("");
  const [accentDraft, setAccentDraft] = useState("#6366f1");
  const [savedNotice, setSavedNotice] = useState(false);
  const [editorPair, setEditorPair] = useState<{ trackA: Track; trackB: Track } | null>(null);
  const mixState = usePlaylistMixState(id);
  const mixProfiles = useTrackMixProfiles();

  useEffect(() => {
    if (!id || isCustomPlaylist || isMixPlaylist) return;
    let active = true;
    api
      .getPlaylist(id)
      .then((res) => {
        if (!active) return;
        setNotFound(false);
        setServerPlaylist(res.playlist);
        setServerTracks(res.tracks);
      })
      .catch(() => {
        if (active) setNotFound(true);
      });
    return () => {
      active = false;
    };
  }, [id, isCustomPlaylist, isMixPlaylist]);

  // Auto-heal missing/erased covers in custom playlists and pre-cache bounded playlist artwork
  useEffect(() => {
    if (!isCustomPlaylist || !customRecord || customRecord.tracks.length === 0) return;
    const missingTracks = customRecord.tracks.filter(
      (tr) => !isDeviceLocalOnlyTrack(tr) && isCorruptedOrBlobCover(tr.id, tr.coverUrl),
    );
    if (missingTracks.length === 0) return;

    let active = true;
    void (async () => {
      for (const tr of missingTracks.slice(0, 36)) {
        if (!active) break;
        try {
          const dlRec = await getDownloadedTrack(tr.id).catch(() => null);
          if (dlRec?.track?.coverUrl && !isCorruptedOrBlobCover(tr.id, dlRec.track.coverUrl)) {
            updateTrackCoverInCustomPlaylist(customRecord.id, tr.id, dlRec.track.coverUrl);
            continue;
          }
          if (typeof navigator !== "undefined" && navigator.onLine === false) continue;

          const { title: cleanT, artist: cleanA } = extractCleanTitleAndArtist(tr.title, tr.artistName);
          const q = `${cleanA ? `${cleanA} ` : ""}${cleanT}`.trim();
          if (!q) continue;

          const primarySrc = tr.source === "youtube" ? "youtube" : "soundcloud";
          const res = await api.searchExternal(q, primarySrc, 3).catch(() => ({ results: [] as Track[] }));
          let match = res.results?.find(
            (cand) =>
              cand.coverUrl &&
              !isCorruptedOrBlobCover(tr.id, cand.coverUrl) &&
              isMatchingExternalFallback(tr.title, tr.artistName, cand.title, cand.artistName, tr.durationSec, cand.durationSec),
          );
          if (!match) {
            const altSrc = primarySrc === "youtube" ? "soundcloud" : "youtube";
            const altRes = await api.searchExternal(q, altSrc, 3).catch(() => ({ results: [] as Track[] }));
            match = altRes.results?.find(
              (cand) =>
                cand.coverUrl &&
                !isCorruptedOrBlobCover(tr.id, cand.coverUrl) &&
                isMatchingExternalFallback(tr.title, tr.artistName, cand.title, cand.artistName, tr.durationSec, cand.durationSec),
            );
          }
          if (active && match?.coverUrl) {
            updateTrackCoverInCustomPlaylist(customRecord.id, tr.id, match.coverUrl);
          }
        } catch {}
      }
    })();

    return () => {
      active = false;
    };
  }, [customRecord, isCustomPlaylist]);

  const playlist: Playlist | null = isCustomPlaylist
    ? customRecord
      ? customRecordToPlaylist(customRecord)
      : null
    : isMixPlaylist
      ? resolvedMix
        ? {
            id: resolvedMix.id,
            title: resolvedMix.title,
            titleFa: resolvedMix.titleFa,
            description: resolvedMix.subtitle,
            descriptionFa: resolvedMix.subtitleFa,
            ownerId: "soundify-auto",
            isFeatured: false,
            accentColor: resolvedMix.accentColor,
            trackCount: resolvedMix.tracks.length,
            coverUrls: resolvedMix.coverUrls,
            createdAt: new Date().toISOString(),
          }
        : null
      : serverPlaylist;

  const tracks: Track[] = useMemo(
    () =>
      isCustomPlaylist
        ? (customRecord?.tracks ?? [])
        : isMixPlaylist
          ? (resolvedMix?.tracks ?? [])
          : serverTracks,
    [customRecord?.tracks, isCustomPlaylist, isMixPlaylist, resolvedMix?.tracks, serverTracks],
  );

  useEffect(() => {
    if (!tracks.length) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const urls = tracks
      .map((tr) => resolveMediaUrl(tr.coverUrl))
      .filter((u) => Boolean(u && !u.startsWith("data:") && !u.startsWith("blob:")));
    if (urls.length > 0) {
      const timer = window.setTimeout(() => {
        void prefetchCoverBatch(urls, { concurrency: 1, maxItems: 24 });
      }, 2500);
      return () => window.clearTimeout(timer);
    }
  }, [tracks]);

  if (!id || (!isCustomPlaylist && !isMixPlaylist && notFound) || (isCustomPlaylist && !customRecord) || (isMixPlaylist && !resolvedMix)) {
    if (!isCustomPlaylist && !isMixPlaylist && !notFound && !serverPlaylist && id) {
      return <div className="mx-auto max-w-5xl h-80 rounded-3xl sf-content-card animate-pulse" />;
    }
    return (
      <Glass className="mx-auto max-w-2xl rounded-3xl p-12 text-center space-y-3">
        <h1 className="text-xl font-bold">{t("playlistNotFound")}</h1>
        <p className="text-sm opacity-70">
          {lang === "fa"
            ? "این پلی‌لیست در دسترس نیست یا حذف شده است."
            : "This playlist is unavailable or has been removed."}
        </p>
        <Link href="/library" className="inline-block rounded-full bg-indigo-600 px-5 py-2 text-sm font-semibold text-white">
          {t("navLibrary")}
        </Link>
      </Glass>
    );
  }

  if (!playlist) {
    return <div className="mx-auto max-w-5xl h-80 rounded-3xl sf-content-card animate-pulse" />;
  }

  const isOwner =
    isCustomPlaylist ||
    Boolean(!isMixPlaylist && user && (user.id === playlist.ownerId || user.role === "admin"));
  const isPlaylistPlaying = isPlaylistContextPlaying({
    isPlaying,
    currentTrack,
    playbackContextId,
    playlistId: playlist.id,
    tracks,
  });

  const handlePlayAll = () => {
    if (isPlaylistPlaying) {
      togglePlay();
      return;
    }
    if (tracks.length > 0) {
      playTrack(tracks[0], tracks, 0, true, `playlist:${playlist.id}`);
    }
  };

  const handleShuffle = () => {
    if (tracks.length > 0) {
      const shuffled = [...tracks].sort(() => Math.random() - 0.5);
      playTrack(shuffled[0], shuffled, 0, true, `playlist:${playlist.id}`);
    }
  };

  const handleRemove = async (trackId: string) => {
    setActionErr("");
    if (isCustomPlaylist) {
      removeTrackFromCustomPlaylist(playlist.id, trackId);
      if (customRecord?.cloudPlaylistId && !trackId.startsWith("ext-") && !isDeviceLocalOnlyTrack({ id: trackId })) {
        void api.removeTrackFromPlaylist(customRecord.cloudPlaylistId, trackId).catch(() => {});
      }
      return;
    }
    try {
      await api.removeTrackFromPlaylist(playlist.id, trackId);
      setServerTracks((prev) => prev.filter((tr) => tr.id !== trackId));
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : t("actionFailed"));
    }
  };

  const handleSaveRename = (e: React.FormEvent) => {
    e.preventDefault();
    if (!titleDraft.trim() || !isCustomPlaylist || !playlist) return;
    updateCustomPlaylist(playlist.id, {
      title: titleDraft.trim(),
      coverBadge: coverBadgeDraft.trim(),
      accentColor: accentDraft || playlist.accentColor,
    });
    setEditingTitle(false);
  };

  const handleDeleteCustom = () => {
    if (!isCustomPlaylist) return;
    if (customRecord?.cloudPlaylistId) {
      void api.deletePlaylist(customRecord.cloudPlaylistId).catch(() => {});
    }
    deleteCustomPlaylist(playlist.id);
    router.push("/library");
  };

  const handleSaveMixToCustom = () => {
    if (!resolvedMix) return;
    const saved = savePersonalizedMixAsCustomPlaylist(resolvedMix, lang);
    setSavedNotice(true);
    setTimeout(() => {
      setSavedNotice(false);
      router.push(getPlaylistDetailHref(saved.id));
    }, 650);
  };

  const leadArtwork = resolveMediaUrl(
    tracks.find((tr) => tr.coverUrl)?.coverUrl || playlist.coverUrls?.[0] || "",
  );
  const totalSec =
    tracks.reduce(
      (acc, tr) => acc + (Number.isFinite(tr?.durationSec) && tr.durationSec > 0 ? tr.durationSec : 0),
      0,
    ) ||
    playlist.totalDurationSec ||
    0;
  const formattedTotalDuration = formatPlaylistTotalDuration(totalSec, lang);

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-10">
      {actionErr && (
        <p role="alert" className="rounded-2xl bg-rose-500/15 border border-rose-500/30 px-4 py-2.5 text-sm text-rose-600 dark:text-rose-300">
          {actionErr}
        </p>
      )}

      {/* DetailScreen-inspired Full-Bleed Atmospheric Playlist Hero extending cleanly under the transparent floating mobile header */}
      <section className="relative overflow-hidden -mx-4 -mt-[calc(4.4rem+max(0.65rem,var(--sat,env(safe-area-inset-top,0px))))] pt-[calc(5.1rem+max(0.65rem,var(--sat,env(safe-area-inset-top,0px))))] pb-7 px-5 sm:-mx-6 sm:px-9 md:mx-0 md:mt-0 md:rounded-[34px] md:pt-9 sm:pb-8">
        {/* Soft Dynamic Artwork Backdrop Dissolving Into Stage */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden"
        >
          {leadArtwork ? (
            <img
              src={optimizeCoverUrlForDisplay(leadArtwork, "thumb")}
              alt=""
              referrerPolicy="no-referrer"
              decoding="async"
              className="h-full w-full object-cover scale-125 blur-3xl opacity-35 dark:opacity-50 saturate-150"
            />
          ) : (
            <div
              className="h-full w-full opacity-30 blur-3xl scale-125"
              style={{ backgroundColor: playlist.accentColor }}
            />
          )}
          <div
            aria-hidden="true"
            className="absolute inset-0 opacity-20 mix-blend-soft-light"
            style={{ backgroundColor: playlist.accentColor }}
          />
          <div
            className="hidden dark:block absolute inset-0"
            style={{
              background:
                "linear-gradient(to bottom, rgba(9,9,11,0.18) 0%, rgba(9,9,11,0.62) 60%, #09090b 100%)",
            }}
          />
          <div
            className="block dark:hidden absolute inset-0"
            style={{
              background:
                "linear-gradient(to bottom, rgba(244,244,246,0.20) 0%, rgba(244,244,246,0.72) 65%, #f4f4f6 100%)",
            }}
          />
        </div>

        <div className="relative z-10 flex flex-col sm:flex-row items-center sm:items-end gap-6 sm:gap-8 text-center sm:text-start">
          {/* Elevated Continuous-Corner Sleeve */}
          <PlaylistMosaic
            coverUrls={playlist.coverUrls}
            tracks={tracks}
            coverText={
              isCustomPlaylist
                ? editingTitle
                  ? coverBadgeDraft
                  : (playlist.coverBadge ?? pickText(playlist.title, playlist.titleFa))
                : pickText(playlist.title, playlist.titleFa)
            }
            accentColor={editingTitle && isCustomPlaylist ? accentDraft : playlist.accentColor}
            overlaySize="lg"
            className="h-52 w-52 sm:h-56 sm:w-56 shrink-0 rounded-[26px] shadow-[0_24px_60px_rgba(0,0,0,0.38)] dark:shadow-[0_28px_64px_rgba(0,0,0,0.65)] ring-1 ring-black/[0.08] dark:ring-white/20"
          />

          <div className="flex-1 min-w-0 space-y-3 w-full">
            <div className="inline-flex items-center justify-center sm:justify-start gap-2 text-[11px] font-extrabold uppercase tracking-[0.14em] text-slate-600 dark:text-white/65">
              <PlaylistIcon size={14} weight="bold" aria-hidden="true" />
              <span className="tabular-nums">
                {pickText("Playlist", "پلی‌لیست")} • {formatNum(tracks.length)} {t("tracksCount")}
                {formattedTotalDuration ? ` • ${formattedTotalDuration}` : ""}
              </span>
            </div>

            {editingTitle ? (
              <form onSubmit={handleSaveRename} className="space-y-2.5 max-w-md mx-auto sm:mx-0 text-start">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    autoFocus
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    placeholder={pickText("Playlist title", "نام پلی‌لیست")}
                    className="flex-1 rounded-2xl bg-white/85 dark:bg-white/10 border border-black/15 dark:border-white/20 px-4 py-2.5 text-base font-bold text-[var(--sf-text)] focus:outline-none"
                    required
                  />
                  <Button type="submit" variant="filled" className="!min-h-[44px] !px-4 text-xs">
                    <CheckIcon size={16} weight="bold" />
                  </Button>
                </div>
                <input
                  type="text"
                  value={coverBadgeDraft}
                  onChange={(e) => setCoverBadgeDraft(e.target.value)}
                  placeholder={pickText("Spotify-style text on artwork (leave blank to hide)", "متن روی عکس کاور (برای پنهان‌کردن خالی بگذارید)")}
                  className="w-full rounded-2xl bg-white/75 dark:bg-white/10 border border-black/10 dark:border-white/15 px-4 py-2 text-xs font-semibold text-[var(--sf-text)] focus:outline-none"
                />
                <div className="flex items-center gap-2 pt-0.5">
                  <span className="text-[11px] font-semibold opacity-70">
                    {pickText("Cover stripe:", "رنگ کاور:")}
                  </span>
                  {["#6366f1", "#8b5cf6", "#ec4899", "#10b981", "#f59e0b", "#0ea5e9"].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setAccentDraft(c)}
                      aria-label={`Accent ${c}`}
                      className={`h-6 w-6 rounded-full cursor-pointer transition-transform ${
                        accentDraft === c ? "scale-110 ring-2 ring-[var(--sf-text)]" : "opacity-75 hover:opacity-100"
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </form>
            ) : (
              <div className="flex items-center justify-center sm:justify-start gap-2.5">
                <h1 className="text-[28px] sm:text-5xl font-black tracking-tight leading-[1.12] text-slate-950 dark:text-white">
                  {pickText(playlist.title, playlist.titleFa)}
                </h1>
                {isCustomPlaylist && (
                  <button
                    type="button"
                    onClick={() => {
                      setTitleDraft(playlist.title);
                      setCoverBadgeDraft(playlist.coverBadge ?? playlist.title);
                      setAccentDraft(playlist.accentColor || "#6366f1");
                      setEditingTitle(true);
                    }}
                    aria-label={pickText("Edit playlist & cover text", "ویرایش نام و متن روی کاور")}
                    className="sf-lg-pill-glass sf-press h-10 w-10 min-h-[40px] min-w-[40px] rounded-full inline-flex items-center justify-center text-slate-700 dark:text-white/85 cursor-pointer shrink-0"
                  >
                    <PencilSimpleIcon size={16} weight="bold" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}

            {(playlist.description || playlist.descriptionFa) && (
              <p className="text-xs sm:text-sm text-slate-600 dark:text-white/70 leading-relaxed max-w-xl mx-auto sm:mx-0">
                {pickText(playlist.description, playlist.descriptionFa)}
              </p>
            )}

            {/* Signature Stark Action Row (Play + Shuffle + Mix + Inline Delete on one balanced row) */}
            <div className="pt-2 flex flex-nowrap items-center justify-center sm:justify-start gap-2.5 w-full max-w-[380px] sm:max-w-none mx-auto sm:mx-0">
              {tracks.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={handlePlayAll}
                    className="sf-press flex-1 sm:flex-none min-w-[110px] sm:min-w-[152px] h-11 sm:h-[50px] px-4 sm:px-7 rounded-full bg-slate-950 text-white dark:bg-white dark:text-slate-950 font-extrabold text-[13px] sm:text-sm inline-flex items-center justify-center gap-1.5 sm:gap-2 whitespace-nowrap shadow-[0_12px_30px_rgba(0,0,0,0.22)] dark:shadow-[0_12px_30px_rgba(255,255,255,0.16)] cursor-pointer"
                  >
                    {isPlaylistPlaying ? (
                      <PauseIcon size={17} weight="fill" aria-hidden="true" />
                    ) : (
                      <PlayIcon size={17} weight="fill" aria-hidden="true" />
                    )}
                    <span>{isPlaylistPlaying ? t("pause") : t("playNow")}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleShuffle}
                    className="sf-lg-pill-glass sf-press flex-1 sm:flex-none min-w-[96px] h-11 sm:h-[50px] px-4 sm:px-5 rounded-full font-bold text-[13px] sm:text-sm text-slate-900 dark:text-white inline-flex items-center justify-center gap-1.5 sm:gap-2 whitespace-nowrap cursor-pointer"
                  >
                    <ShuffleIcon size={16} weight="bold" aria-hidden="true" />
                    <span className="sm:hidden">{pickText("Shuffle", "تصادفی")}</span>
                    <span className="hidden sm:inline">{t("shuffle")}</span>
                  </button>

                  {tracks.length >= 2 && (
                    <button
                      type="button"
                      onClick={() => setPlaylistMixEnabled(playlist.id, !mixState.enabled)}
                      aria-pressed={mixState.enabled}
                      className={`sf-press h-11 sm:h-[50px] px-4 sm:px-5 rounded-full font-bold text-[13px] sm:text-sm inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0 transition-colors border ${
                        mixState.enabled
                          ? "bg-emerald-500 text-slate-950 border-emerald-400 shadow-[0_8px_24px_rgba(16,185,129,0.28)]"
                          : "sf-lg-pill-glass text-slate-900 dark:text-white border-transparent"
                      }`}
                    >
                      <WaveformIcon size={16} weight="bold" aria-hidden="true" />
                      <span>{pickText("Mix", "میکس")}</span>
                    </button>
                  )}
                </>
              )}

              {isMixPlaylist && resolvedMix && (
                <button
                  type="button"
                  onClick={handleSaveMixToCustom}
                  aria-label={
                    savedNotice
                      ? pickText("Saved!", "ذخیره شد!")
                      : pickText("Save to My Playlists", "ذخیره در پلی‌لیست‌ها")
                  }
                  title={
                    savedNotice
                      ? pickText("Saved!", "ذخیره شد!")
                      : pickText("Save to My Playlists", "ذخیره در پلی‌لیست‌ها")
                  }
                  className="sf-lg-pill-glass sf-press h-12 w-12 sm:h-[50px] sm:w-auto sm:px-5 rounded-full font-bold text-sm text-slate-900 dark:text-white inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer shrink-0"
                >
                  {savedNotice ? (
                    <CheckIcon size={18} weight="bold" className="text-emerald-500" aria-hidden="true" />
                  ) : (
                    <BookmarkSimpleIcon size={18} weight="bold" aria-hidden="true" />
                  )}
                  <span className="hidden sm:inline">
                    {savedNotice
                      ? pickText("Saved!", "ذخیره شد!")
                      : pickText("Save to My Playlists", "ذخیره در پلی‌لیست‌ها")}
                  </span>
                </button>
              )}

              {isCustomPlaylist && (
                <button
                  type="button"
                  onClick={handleDeleteCustom}
                  aria-label={t("deletePlaylist")}
                  title={t("deletePlaylist")}
                  className="sf-press h-12 w-12 sm:h-[50px] sm:w-[50px] shrink-0 rounded-full bg-rose-500/12 hover:bg-rose-500/20 border border-rose-500/25 text-rose-600 dark:text-rose-400 inline-flex items-center justify-center cursor-pointer"
                >
                  <TrashIcon size={18} weight="bold" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Borderless Grouped Tracklist Surface */}
      <section className="rounded-[26px] bg-white/80 dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] p-2.5 sm:p-4 backdrop-blur-xl shadow-[0_8px_30px_rgba(15,23,42,0.04)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.3)]">
        {tracks.length === 0 ? (
          <div className="py-12 text-center space-y-2 opacity-80 text-sm">
            <p className="font-bold">{t("emptyPlaylist")}</p>
            <p className="text-xs text-[var(--sf-muted)]">
              {pickText(
                "Tap the Add to Playlist button on any track in Search, Home, or Library to add songs here.",
                "روی دکمه افزودن به پلی‌لیست در صفحه خانه، جستجو یا کتابخانه بزنید تا آهنگ‌ها به اینجا اضافه شوند.",
              )}
            </p>
          </div>
        ) : (
          <div className="space-y-1">
            <div className="hidden sm:flex items-center justify-between px-4 py-2 text-[11px] font-bold text-[var(--sf-muted)] uppercase tracking-wider border-b border-black/[0.05] dark:border-white/[0.07]">
              <div className="flex items-center gap-3.5 flex-1 min-w-0">
                <span className="w-6 text-center shrink-0">#</span>
                <span className="w-11 shrink-0" aria-hidden="true" />
                <span className="flex-1 min-w-0">{t("playlistTrackTitleCol")}</span>
              </div>
              <div className="flex items-center gap-4 sm:gap-8 shrink-0">
                <span className="hidden sm:block w-24 text-start">{t("albumName")}</span>
                <span className="w-14 sm:w-16 text-end flex items-center justify-end gap-1">
                  <ClockIcon size={13} aria-hidden="true" />
                </span>
                {isOwner && <span className="w-10 shrink-0" aria-hidden="true" />}
              </div>
            </div>

            {mixState.enabled && tracks.length >= 2 && (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 px-3.5 py-2.5">
                <div className="flex items-center gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-200">
                  <WaveformIcon size={15} weight="bold" aria-hidden="true" />
                  <span>
                    {pickText(
                      `Mix Mode active • ${Object.keys(mixState.transitions).length} custom transitions`,
                      `حالت میکس فعال است • ${formatNum(Object.keys(mixState.transitions).length)} اتصال سفارشی`,
                    )}
                  </span>
                </div>
                {isCustomPlaylist && (
                  <button
                    type="button"
                    onClick={() => {
                      const profileMap: Record<string, ReturnType<typeof getFallbackTrackMixProfile>> = {};
                      for (const tr of tracks) {
                        profileMap[tr.id] = mixProfiles[tr.id] ?? getFallbackTrackMixProfile(tr);
                      }
                      const sorted = sortTracksForHarmonicMix(tracks, profileMap);
                      reorderCustomPlaylistTracks(playlist.id, sorted);
                    }}
                    className="sf-press inline-flex items-center gap-1.5 rounded-full bg-white/80 dark:bg-white/10 hover:bg-white dark:hover:bg-white/15 border border-emerald-500/30 px-3 py-1.5 text-[11px] font-bold text-emerald-800 dark:text-emerald-200 cursor-pointer"
                  >
                    <SparkleIcon size={13} weight="bold" aria-hidden="true" />
                    <span>{pickText("Smart BPM & Key Order", "چیدمان هوشمند BPM و گام")}</span>
                  </button>
                )}
              </div>
            )}

            {mixState.enabled && tracks.length >= 2 ? (
              <PlaylistMixTrackList
                playlistId={playlist.id}
                tracks={tracks}
                currentTrack={currentTrack}
                isPlaying={isPlaying}
                isOwner={isOwner}
                onPlayTrack={(tr, allTracks) =>
                  playTrack(tr, allTracks, undefined, undefined, `playlist:${playlist.id}`)
                }
                onRemoveTrack={handleRemove}
                onOpenTransitionEditor={(trackA, trackB) => setEditorPair({ trackA, trackB })}
              />
            ) : (
              <VirtualizedTrackTable
                tracks={tracks}
                currentTrack={currentTrack}
                currentTrackId={currentTrack?.id}
                isPlaying={isPlaying}
                isOwner={isOwner}
                onPlayTrack={(tr, allTracks) =>
                  playTrack(tr, allTracks, undefined, undefined, `playlist:${playlist.id}`)
                }
                onRemoveTrack={handleRemove}
              />
            )}
          </div>
        )}
      </section>

      <PlaylistMixEditorSheet
        key={editorPair ? `${playlist.id}::${editorPair.trackA.id}::${editorPair.trackB.id}` : "closed"}
        isOpen={Boolean(editorPair)}
        playlistId={playlist.id}
        trackA={editorPair?.trackA ?? null}
        trackB={editorPair?.trackB ?? null}
        onClose={() => setEditorPair(null)}
      />
    </div>
  );
}
