"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import {
  ArrowCircleDownIcon,
  ArrowLineDownIcon,
  BookmarkSimpleIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckCircleIcon,
  CheckSquareIcon,
  CircleNotchIcon,
  ClockCounterClockwiseIcon,
  DeviceMobileIcon,
  FolderOpenIcon,
  HeartIcon,
  HardDriveIcon,
  LinkIcon,
  ListDashesIcon,
  ListPlusIcon,
  MagnifyingGlassIcon,
  MicrophoneStageIcon,
  PlayIcon,
  PlaylistIcon,
  PlusIcon,
  RepeatIcon,
  ShuffleIcon,
  SquareIcon,
  SquaresFourIcon,
  TrashIcon,
  TrophyIcon,
  UserCircleIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { api, getPlaylistDetailHref } from "@/lib/api";
import { openReplayModal } from "@/lib/listeningPersonalization";
import { useAuth } from "@/context/AuthContext";
import { useI18n, type TranslationKey } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { useDownloadedTracks, useActiveDownloads } from "@/lib/downloadManager";
import { exportTrackToDeviceStorage, getExportedTrackIds, listAllDeviceMusicTracks } from "@/lib/mediaExport";
import { isAndroidNative } from "@/lib/androidBridge";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import { buildPersonalizedMixes } from "@/lib/listeningPersonalization";
import {
  createCustomPlaylist,
  customRecordToPlaylist,
  deleteCustomPlaylist,
  savePersonalizedMixAsCustomPlaylist,
  useCustomPlaylists,
} from "@/lib/customPlaylists";
import { openPlaylistPicker } from "@/components/PlaylistPickerSheet";
import { formatDuration, formatPlaylistTotalDuration } from "@/lib/lrc";
import { Button, Glass, Input } from "@/components/GlassControls";
import { PlaylistMosaic } from "@/components/PlaylistMosaic";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ConnectedPlatformsHub } from "@/components/ConnectedPlatformsHub";
import { OptimizedTrackImage } from "@/components/OptimizedTrackImage";
import { VirtualizedRowList } from "@/components/VirtualizedRowList";
import { VirtualizedTrackGrid } from "@/components/VirtualizedTrackGrid";
import { ExternalPlaylistImporter } from "@/components/ExternalPlaylistImporter";
import type { Playlist, Track } from "@/lib/types";

type LibraryTab = "downloaded" | "local" | "liked" | "reposts" | "playlists" | "history";

const LIBRARY_GRID_PER_PAGE = 16;

function formatStorageSize(
  bytes: number,
  t?: (key: TranslationKey) => string,
  formatNum?: (num: number) => string,
): string {
  const fn = (n: number) => (formatNum ? formatNum(n) : String(n));
  const kbUnit = t ? t("kilobytes") : "KB";
  const mbUnit = t ? t("megabytes") : "MB";
  const gbUnit = t ? t("gigabytes") : "GB";

  if (!bytes || bytes <= 0) return `0 ${mbUnit}`;
  if (bytes < 1024 * 1024) return `${fn(Math.round(bytes / 102.4) / 10)} ${kbUnit}`;
  if (bytes < 1024 * 1024 * 1024) return `${fn(Math.round(bytes / (102.4 * 1024)) / 10)} ${mbUnit}`;
  return `${fn(Math.round(bytes / (10.24 * 1024 * 1024)) / 100)} ${gbUnit}`;
}

export default function LibraryPage() {
  const { user, openAuthDialog } = useAuth();
  const { t, pickText, formatNum, lang } = useI18n();
  const { playTrack, currentTrack, isPlaying, isBuffering, togglePlay } = usePlayer();
  const {
    downloadedTracks,
    totalSizeBytes,
    batchDeleteTracks,
  } = useDownloadedTracks();
  const activeDownloads = useActiveDownloads();

  const [tab, setTab] = useState<LibraryTab>("downloaded");
  const hasManuallySwitchedTab = useRef(false);
  const [likedTracks, setLikedTracks] = useState<Track[]>([]);
  const [repostedTracks, setRepostedTracks] = useState<Track[]>([]);
  const [historyTracks, setHistoryTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const customPlaylists = useCustomPlaylists();
  const customPlaylistTrackIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const pl of customPlaylists) {
      for (const tr of pl.tracks) {
        if (tr?.id) ids.add(tr.id);
      }
    }
    return ids;
  }, [customPlaylists]);
  const [newPlaylistTitle, setNewPlaylistTitle] = useState("");
  const [newPlaylistDesc, setNewPlaylistDesc] = useState("");
  const [newPlaylistCoverBadge, setNewPlaylistCoverBadge] = useState("");
  const [newPlaylistAccent, setNewPlaylistAccent] = useState("#6366f1");
  const [createPlaylistOpen, setCreatePlaylistOpen] = useState(false);
  const [importPlaylistLinkOpen, setImportPlaylistLinkOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [playlistPendingDelete, setPlaylistPendingDelete] = useState<{ id: string; title: string; isCustom: boolean } | null>(null);
  const {
    sheetRef: plDeleteSheetRef,
    backdropRef: plDeleteBackdropRef,
    requestClose: requestClosePlDelete,
    dragHandlers: plDeleteDragHandlers,
  } = useSmoothSheetMotion({
    isOpen: Boolean(playlistPendingDelete),
    onDismissComplete: () => setPlaylistPendingDelete(null),
  });
  const [actionErr, setActionErr] = useState("");
  const [confirmDeleteSelected, setConfirmDeleteSelected] = useState(false);

  // Downloaded tab local search, view mode, device export & batch selection
  const [downloadSearchQuery, setDownloadSearchQuery] = useState("");
  const [downloadViewMode, setDownloadViewMode] = useState<"list" | "grid">("list");
  const [downloadGridPage, setDownloadGridPage] = useState(0);
  const [activeGridPage, setActiveGridPage] = useState(0);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedTrackIds, setSelectedTrackIds] = useState<Set<string>>(new Set());
  const [exportedTrackIds, setExportedTrackIds] = useState<Set<string>>(() => getExportedTrackIds());
  const [exportAllRunning, setExportAllRunning] = useState(false);
  const [exportToast, setExportToast] = useState<{ message: string; type: "success" | "error" } | null>(null);
  const [trackPendingDelete, setTrackPendingDelete] = useState<{ track: Track; trackId: string } | null>(null);
  const {
    sheetRef: trDeleteSheetRef,
    backdropRef: trDeleteBackdropRef,
    requestClose: requestCloseTrDelete,
    dragHandlers: trDeleteDragHandlers,
  } = useSmoothSheetMotion({
    isOpen: Boolean(trackPendingDelete),
    onDismissComplete: () => setTrackPendingDelete(null),
  });
  const [localDeviceTracks, setLocalDeviceTracks] = useState<Track[]>([]);
  const [localLoading, setLocalLoading] = useState(false);
  const [localPermissionDenied, setLocalPermissionDenied] = useState(false);
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const localFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadLocalDeviceTracks = React.useCallback(async () => {
    if (!isAndroidNative()) return;
    setLocalLoading(true);
    try {
      const res = await listAllDeviceMusicTracks();
      setLocalPermissionDenied(res.permissionDenied);
      setLocalDeviceTracks(res.tracks);
    } finally {
      setLocalLoading(false);
    }
  }, []);

  const handleLocalFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const picked: Track[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file) continue;
      const objUrl = URL.createObjectURL(file);
      const cleanName = file.name.replace(/\.[^.]+$/, "");
      picked.push({
        id: `web-local-${file.name}-${file.size}-${i}`,
        title: cleanName,
        titleFa: cleanName,
        artistId: "local-device",
        artistName: pickText("Device File", "فایل گوشی"),
        artistNameFa: "فایل دستگاه",
        artistAvatarColor: "#10b981",
        album: "Local",
        albumFa: "آهنگ‌های دستگاه",
        genre: "Local",
        mood: "Device",
        durationSec: 180,
        audioUrl: objUrl,
        coverUrl: "/images/logo-icon.png",
        accentColor: "#10b981",
        waveform: [0.35, 0.6, 0.75, 0.5, 0.82, 0.6, 0.44, 0.72, 0.5, 0.68],
        hasLyrics: false,
        lyricsSource: "none",
        playsCount: 0,
        likesCount: 0,
        repostsCount: 0,
        likedByMe: false,
        repostedByMe: false,
        uploadedBy: "device",
        createdAt: new Date().toISOString(),
      });
    }
    if (picked.length > 0) {
      setLocalDeviceTracks((prev) => {
        const existing = new Set(prev.map((t) => t.id));
        return [...picked.filter((p) => !existing.has(p.id)), ...prev];
      });
    }
    e.target.value = "";
  };

  useEffect(() => {
    if (!trackPendingDelete && !playlistPendingDelete) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setTrackPendingDelete(null);
        setPlaylistPendingDelete(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [trackPendingDelete, playlistPendingDelete]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    Promise.all([
      api.getTracks({ liked: true }),
      api.getTracks({ reposted: true }),
      api.getPlaylists(true),
      api.getHistory(),
    ])
      .then(([liked, reposts, pls, hist]) => {
        if (!active) return;
        setLikedTracks(liked.tracks);
        setRepostedTracks(reposts.tracks);
        setPlaylists(pls.playlists);
        setHistoryTracks(hist.tracks);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [user]);

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newPlaylistTitle.trim();
    if (!title) return;
    setCreating(true);
    setActionErr("");
    try {
      createCustomPlaylist({
        title,
        description: newPlaylistDesc.trim(),
        coverBadge: newPlaylistCoverBadge.trim() || title,
        accentColor: newPlaylistAccent,
      });
      setNewPlaylistTitle("");
      setNewPlaylistDesc("");
      setNewPlaylistCoverBadge("");
      setCreatePlaylistOpen(false);
      setExportToast({
        message: pickText(
          `Created playlist "${title}"`,
          `پلی‌لیست اختصاصی «${title}» ساخته شد.`,
        ),
        type: "success",
      });
      setTimeout(() => setExportToast(null), 3000);
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : t("actionFailed"));
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmDeletePlaylist = async () => {
    if (!playlistPendingDelete) return;
    const { id, isCustom } = playlistPendingDelete;
    setPlaylistPendingDelete(null);
    setActionErr("");
    if (isCustom) {
      const targetRec = customPlaylists.find((cp) => cp.id === id);
      if (targetRec?.cloudPlaylistId) {
        void api.deletePlaylist(targetRec.cloudPlaylistId).catch(() => {});
      }
      deleteCustomPlaylist(id);
      return;
    }
    try {
      await api.deletePlaylist(id);
      setPlaylists((prev) => prev.filter((pl) => pl.id !== id));
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : t("actionFailed"));
    }
  };



  const handleToggleSelectTrack = (trackId: string) => {
    setSelectedTrackIds((prev) => {
      const next = new Set(prev);
      if (next.has(trackId)) {
        next.delete(trackId);
      } else {
        next.add(trackId);
      }
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedTrackIds.size === filteredDownloadedTracks.length) {
      setSelectedTrackIds(new Set());
    } else {
      setSelectedTrackIds(new Set(filteredDownloadedTracks.map((r) => r.trackId)));
    }
  };

  const handleDeleteSelected = async () => {
    if (selectedTrackIds.size === 0) return;
    if (!confirmDeleteSelected) {
      setConfirmDeleteSelected(true);
      setTimeout(() => setConfirmDeleteSelected(false), 4000);
      return;
    }
    setConfirmDeleteSelected(false);
    const ids = Array.from(selectedTrackIds);
    await batchDeleteTracks(ids);
    setSelectedTrackIds(new Set());
  };

  const handleExportAll = async () => {
    if (exportAllRunning || filteredDownloadedTracks.length === 0) return;
    setExportAllRunning(true);
    let newlySavedCount = 0;
    let alreadySavedCount = 0;
    try {
      for (const rec of filteredDownloadedTracks) {
        try {
          const res = await exportTrackToDeviceStorage(rec.track, rec.audioBlob);
          if (res.success) {
            if (res.alreadyExists) {
              alreadySavedCount++;
            } else {
              newlySavedCount++;
            }
            setExportedTrackIds((prev) => new Set(prev).add(rec.trackId));
          }
        } catch {}
      }
      if (newlySavedCount > 0) {
        setExportToast({ message: t("exportAllSuccess"), type: "success" });
        setTimeout(() => setExportToast(null), 4000);
      } else if (alreadySavedCount > 0) {
        setExportToast({
          message: pickText(
            "All tracks are already saved in your Music/Soundify folder",
            "همه آهنگ‌ها قبلاً در پوشه Music/Soundify گوشی ذخیره شده‌اند و نسخه تکراری ایجاد نشد.",
          ),
          type: "success",
        });
        setTimeout(() => setExportToast(null), 4000);
      } else {
        setExportToast({ message: t("saveToDeviceError"), type: "error" });
        setTimeout(() => setExportToast(null), 4000);
      }
    } finally {
      setExportAllRunning(false);
    }
  };

  const handleExportSelected = async () => {
    if (exportAllRunning || selectedTrackIds.size === 0) return;
    setExportAllRunning(true);
    let newlySavedCount = 0;
    let alreadySavedCount = 0;
    try {
      const targets = filteredDownloadedTracks.filter((r) => selectedTrackIds.has(r.trackId));
      for (const rec of targets) {
        try {
          const res = await exportTrackToDeviceStorage(rec.track, rec.audioBlob);
          if (res.success) {
            if (res.alreadyExists) {
              alreadySavedCount++;
            } else {
              newlySavedCount++;
            }
            setExportedTrackIds((prev) => new Set(prev).add(rec.trackId));
          }
        } catch {}
      }
      if (newlySavedCount > 0) {
        setExportToast({ message: t("exportAllSuccess"), type: "success" });
        setTimeout(() => setExportToast(null), 4000);
      } else if (alreadySavedCount > 0) {
        setExportToast({
          message: pickText(
            "Selected tracks are already saved on device storage",
            "آهنگ‌های انتخاب‌شده قبلاً یک‌بار روی گوشی ذخیره شده‌اند.",
          ),
          type: "success",
        });
        setTimeout(() => setExportToast(null), 4000);
      } else {
        setExportToast({ message: t("saveToDeviceError"), type: "error" });
        setTimeout(() => setExportToast(null), 4000);
      }
    } finally {
      setExportAllRunning(false);
    }
  };

  const handlePlayDownloadedTrack = (track: Track) => {
    if (currentTrack?.id === track.id) {
      togglePlay();
    } else {
      playTrack(track, filteredDownloadedTrackObjects);
    }
  };

  const handleTrackUpdated = (updated: Track) => {
    if (tab === "liked") {
      setLikedTracks((prev) =>
        updated.likedByMe ? prev.map((tr) => (tr.id === updated.id ? updated : tr)) : prev.filter((tr) => tr.id !== updated.id),
      );
    } else if (tab === "reposts") {
      setRepostedTracks((prev) =>
        updated.repostedByMe ? prev.map((tr) => (tr.id === updated.id ? updated : tr)) : prev.filter((tr) => tr.id !== updated.id),
      );
    } else if (tab === "history") {
      setHistoryTracks((prev) => prev.map((tr) => (tr.id === updated.id ? updated : tr)));
    }
  };

  // Filter downloaded tracks by search query
  const filteredDownloadedTracks = !downloadSearchQuery.trim()
    ? downloadedTracks
    : downloadedTracks.filter((rec) => {
        const q = downloadSearchQuery.trim().toLowerCase();
        const title = (rec.track.title || "").toLowerCase();
        const titleFa = (rec.track.titleFa || "").toLowerCase();
        const artist = (rec.track.artistName || "").toLowerCase();
        const artistFa = (rec.track.artistNameFa || "").toLowerCase();
        return title.includes(q) || titleFa.includes(q) || artist.includes(q) || artistFa.includes(q);
      });

  const filteredDownloadedTrackObjects = filteredDownloadedTracks.map((r) => r.track);

  const renderGridPagination = (
    totalItems: number,
    page: number,
    onSelectPage: (next: number) => void,
    scrollElementId: string,
    ariaLabel: string,
  ) => {
    const totalPages = Math.max(1, Math.ceil(totalItems / LIBRARY_GRID_PER_PAGE));
    if (totalPages <= 1) return null;
    const activePage = Math.min(page, totalPages - 1);
    const maxButtons = 5;
    let startPage = Math.max(0, activePage - Math.floor(maxButtons / 2));
    const endPage = Math.min(totalPages, startPage + maxButtons);
    if (endPage - startPage < maxButtons) {
      startPage = Math.max(0, endPage - maxButtons);
    }
    const visiblePages = Array.from({ length: endPage - startPage }, (_, i) => startPage + i);
    const selectTab = (nextIdx: number) => {
      void triggerHapticFeedback("selection");
      onSelectPage(nextIdx);
      if (typeof document !== "undefined") {
        document.getElementById(scrollElementId)?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    };

    return (
      <div className="flex justify-center pt-2">
        <div
          role="tablist"
          aria-label={ariaLabel}
          className="sf-lg-static-pill inline-flex items-center gap-1 rounded-full p-1"
        >
          <button
            type="button"
            disabled={activePage === 0}
            onClick={() => selectTab(Math.max(0, activePage - 1))}
            aria-label={pickText("Previous page", "صفحه قبلی")}
            className="sf-lg-control-btn h-8 w-8 rounded-full flex items-center justify-center text-slate-700 dark:text-zinc-200 disabled:opacity-35 cursor-pointer disabled:cursor-default"
          >
            {lang === "fa" ? (
              <CaretRightIcon size={15} weight="bold" aria-hidden="true" />
            ) : (
              <CaretLeftIcon size={15} weight="bold" aria-hidden="true" />
            )}
          </button>

          {visiblePages.map((idx) => {
            const isActive = idx === activePage;
            return (
              <button
                key={idx}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => selectTab(idx)}
                className={`sf-lg-control-btn h-8 min-w-[32px] px-2.5 rounded-full text-xs font-bold tabular-nums transition-all cursor-pointer select-none ${
                  isActive
                    ? "sf-lg-tab-lens-pill text-slate-950 dark:text-white shadow-sm"
                    : "text-slate-600 dark:text-zinc-400 hover:text-slate-950 dark:hover:text-white"
                }`}
              >
                {formatNum(idx + 1)}
              </button>
            );
          })}

          <button
            type="button"
            disabled={activePage >= totalPages - 1}
            onClick={() => selectTab(Math.min(totalPages - 1, activePage + 1))}
            aria-label={pickText("Next page", "صفحه بعدی")}
            className="sf-lg-control-btn h-8 w-8 rounded-full flex items-center justify-center text-slate-700 dark:text-zinc-200 disabled:opacity-35 cursor-pointer disabled:cursor-default"
          >
            {lang === "fa" ? (
              <CaretLeftIcon size={15} weight="bold" aria-hidden="true" />
            ) : (
              <CaretRightIcon size={15} weight="bold" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    );
  };

  const personalizedMixes = React.useMemo(
    () =>
      buildPersonalizedMixes(
        [],
        downloadedTracks.map((r) => r.track),
        likedTracks,
        lang,
      ),
    [downloadedTracks, lang, likedTracks],
  );

  const activeTracks: Track[] =
    tab === "downloaded"
      ? filteredDownloadedTrackObjects
      : tab === "liked"
        ? likedTracks
        : tab === "reposts"
          ? repostedTracks
          : historyTracks;

  const downloadTotalPages = Math.max(1, Math.ceil(filteredDownloadedTrackObjects.length / LIBRARY_GRID_PER_PAGE));
  const activeDownloadGridPage = Math.min(downloadGridPage, downloadTotalPages - 1);
  const pagedDownloadTracks = filteredDownloadedTrackObjects.slice(
    activeDownloadGridPage * LIBRARY_GRID_PER_PAGE,
    (activeDownloadGridPage + 1) * LIBRARY_GRID_PER_PAGE,
  );

  const activeTracksTotalPages = Math.max(1, Math.ceil(activeTracks.length / LIBRARY_GRID_PER_PAGE));
  const activeLibraryGridPage = Math.min(activeGridPage, activeTracksTotalPages - 1);
  const pagedActiveTracks = activeTracks.slice(
    activeLibraryGridPage * LIBRARY_GRID_PER_PAGE,
    (activeLibraryGridPage + 1) * LIBRARY_GRID_PER_PAGE,
  );

  const handlePlayAll = () => {
    if (activeTracks.length > 0) {
      playTrack(activeTracks[0], activeTracks);
    }
  };

  const handleShuffle = () => {
    if (activeTracks.length > 0) {
      const shuffled = [...activeTracks].sort(() => Math.random() - 0.5);
      playTrack(shuffled[0], shuffled);
    }
  };

  const isGuestTabLocked = !user && tab !== "downloaded" && tab !== "local" && tab !== "playlists";

  const handleRefresh = async () => {
    try {
      if (user) {
        const [liked, reposts, pls, hist] = await Promise.all([
          api.getTracks({ liked: true }),
          api.getTracks({ reposted: true }),
          api.getPlaylists(true),
          api.getHistory(),
        ]);
        setLikedTracks(liked.tracks);
        setRepostedTracks(reposts.tracks);
        setPlaylists(pls.playlists);
        setHistoryTracks(hist.tracks);
      }
    } catch {
      // non-fatal
    }
  };

  return (
    <PullToRefresh onRefresh={handleRefresh}>
      <div className="mx-auto max-w-7xl w-full overflow-x-hidden space-y-5 sf-fade-up px-1 sm:px-2">
        {/* Apple Music HIG Clean Library Header */}
        <header className="space-y-4 pt-1 sm:pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0 space-y-0.5">
              <h1 className="text-[24px] sm:text-3xl font-black text-[var(--sf-text)] tracking-tight leading-tight">
                {t("libraryTitle")}
              </h1>
              <p className="text-xs text-[var(--sf-muted)] font-medium truncate">
                {user ? (
                  <bdi className="font-semibold text-[var(--sf-muted)]">{user.displayName}</bdi>
                ) : (
                  t("guestAccount")
                )}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <Button
                type="button"
                variant="glass"
                onClick={() => openReplayModal()}
                icon={<TrophyIcon size={16} weight="duotone" className="text-amber-500" aria-hidden="true" />}
                className="sf-lg-static-pill !min-h-[40px] !px-3.5 text-xs font-bold"
                title="Soundify Replay"
              >
                {lang === "fa" ? "خلاصه گوش‌دادن" : "Replay"}
              </Button>

              {/* Quick Play & Shuffle actions for current section (44pt Apple HIG touch targets) */}
              {tab !== "playlists" && !isGuestTabLocked && activeTracks.length > 0 && !selectMode && (
                <>
                  <Button
                    type="button"
                    variant="filled"
                    onClick={handlePlayAll}
                    icon={<PlayIcon size={16} weight="fill" aria-hidden="true" />}
                    className="!min-h-[40px] !px-4 text-xs font-bold"
                  >
                    {t("playNow")}
                  </Button>
                  <Button
                    type="button"
                    variant="glass"
                    onClick={handleShuffle}
                    icon={<ShuffleIcon size={16} weight="bold" aria-hidden="true" />}
                    aria-label={t("shuffle")}
                    className="!min-h-[40px] !w-[40px] !p-0 text-xs font-bold"
                  />
                </>
              )}
            </div>
          </div>

          {/* Apple Music / Spotify Filter Chips */}
          <div className="w-full max-w-full overflow-x-auto no-scrollbar scroll-smooth" role="tablist" aria-label={t("libraryTitle")}>
            <div className="flex items-center gap-2 min-w-max py-0.5">
              {[
                {
                  id: "downloaded" as const,
                  label: t("downloadedTracksTab"),
                  count: downloadedTracks.length,
                  icon: <ArrowCircleDownIcon size={15} weight="bold" />,
                },
                {
                  id: "local" as const,
                  label: pickText("My Songs", "آهنگ‌های من"),
                  count: localDeviceTracks.length,
                  icon: <DeviceMobileIcon size={15} weight="bold" />,
                },
                {
                  id: "playlists" as const,
                  label: t("playlistsTab"),
                  count: customPlaylists.length + playlists.length,
                  icon: <PlaylistIcon size={15} weight="bold" />,
                },
                {
                  id: "liked" as const,
                  label: t("likedTracksTab"),
                  count: likedTracks.length,
                  icon: <HeartIcon size={15} weight="bold" />,
                },
                {
                  id: "reposts" as const,
                  label: t("repostsTab"),
                  count: repostedTracks.length,
                  icon: <RepeatIcon size={15} weight="bold" />,
                },
                {
                  id: "history" as const,
                  label: t("historyTab"),
                  count: historyTracks.length,
                  icon: <ClockCounterClockwiseIcon size={15} weight="bold" />,
                },
              ].map((tabItem) => {
                const isActive = tab === tabItem.id;
                return (
                  <button
                    key={tabItem.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => {
                      hasManuallySwitchedTab.current = true;
                      setTab(tabItem.id);
                      setSelectMode(false);
                      setSelectedTrackIds(new Set());
                      if (tabItem.id === "local" && isAndroidNative() && localDeviceTracks.length === 0 && !localPermissionDenied) {
                        void loadLocalDeviceTracks();
                      }
                    }}
                    data-active={isActive ? "true" : "false"}
                    className={`sf-tab-pill min-h-[40px] px-3.5 py-1.5 rounded-full flex items-center gap-1.5 text-xs sm:text-[13px] font-bold transition-all cursor-pointer select-none active:scale-95 shrink-0 ${
                      isActive
                        ? "bg-indigo-600 text-white shadow-sm shadow-indigo-500/25 border border-indigo-500"
                        : "bg-black/[0.04] dark:bg-white/[0.06] hover:bg-black/[0.08] dark:hover:bg-white/[0.1] text-[var(--sf-muted)] hover:text-[var(--sf-text)] border border-black/[0.06] dark:border-white/[0.08]"
                    }`}
                  >
                    <span className={isActive ? "text-white" : "text-indigo-500 dark:text-indigo-400"}>
                      {tabItem.icon}
                    </span>
                    <span>{tabItem.label}</span>
                    {tabItem.count !== undefined && tabItem.count > 0 && (
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums leading-none ${
                          isActive
                            ? "bg-white/20 text-white"
                            : "bg-black/[0.06] dark:bg-white/[0.1] text-[var(--sf-text)]"
                        }`}
                      >
                        {formatNum(tabItem.count)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </header>

        {actionErr && (
          <p role="alert" className="rounded-2xl bg-rose-500/15 border border-rose-500/30 px-4 py-2.5 text-sm text-rose-600 dark:text-rose-300">
            {actionErr}
          </p>
        )}

        {/* Guest Lock Banner for Cloud Tabs */}
        {isGuestTabLocked ? (
          <Glass className="rounded-3xl p-8 sm:p-10 text-center space-y-4 max-w-md mx-auto">
            <div className="flex h-12 w-12 mx-auto items-center justify-center rounded-2xl bg-indigo-500/12 text-indigo-500 border border-indigo-500/20">
              <UserCircleIcon size={28} weight="bold" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h2 className="text-lg font-bold">{t("loginRequired")}</h2>
              <p className="text-xs text-[var(--sf-muted)]">
                {t("guestAccount")} — {t("loginRequired")}
              </p>
            </div>
            <div className="pt-2 flex justify-center gap-2.5">
              <Button
                type="button"
                variant="filled"
                onClick={openAuthDialog}
                icon={<UserCircleIcon size={18} aria-hidden="true" />}
              >
                {t("signIn")}
              </Button>
              <Button
                type="button"
                variant="glass"
                onClick={() => {
                  hasManuallySwitchedTab.current = true;
                  setTab("downloaded");
                }}
                icon={<ArrowCircleDownIcon size={18} aria-hidden="true" />}
              >
                {t("downloadedTracksTab")}
              </Button>
            </div>
          </Glass>
        ) : tab === "downloaded" ? (
          /* Downloaded Tracks Section with Minimal Unified Sub-bar */
          <div id="sf-library-downloads-top" className="space-y-4">
            {activeDownloads.length > 0 && (
              <div className="sf-content-card rounded-[24px] p-4 space-y-2.5 border border-emerald-500/25">
                <div className="flex items-center justify-between">
                  <span className="font-extrabold text-xs sm:text-sm flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-emerald-500 animate-ping" />
                    {pickText("Active Downloads", "دانلودهای در حال انجام")} ({formatNum(activeDownloads.length)})
                  </span>
                </div>
                <div className="space-y-2 divide-y divide-black/[0.04] dark:divide-white/[0.06]">
                  {activeDownloads.map((dl) => (
                    <div key={dl.trackId} className="pt-2 first:pt-0 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold truncate max-w-[200px] sm:max-w-md">
                          {dl.track ? pickText(dl.track.title, dl.track.titleFa) : dl.trackId}
                        </span>
                        <span className="tabular-nums font-black text-emerald-500" dir="ltr">
                          {dl.progress}%
                        </span>
                      </div>
                      <div className="w-full bg-black/[0.06] dark:bg-white/[0.08] h-1.5 rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full bg-emerald-500 dark:bg-emerald-400 transition-all duration-300"
                          style={{ width: `${Math.max(3, dl.progress)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Clean Minimal Search & Action Strip (Spotify / Apple Music Design) */}
            {downloadedTracks.length > 0 && (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 py-1">
                <div className="flex items-center gap-2.5 flex-1">
                  <div className="relative flex-1 max-w-md">
                    <Input
                      aria-label={t("searchDownloadedPlaceholder")}
                      placeholder={t("searchDownloadedPlaceholder")}
                      value={downloadSearchQuery}
                      onValueChange={setDownloadSearchQuery}
                      icon={<MagnifyingGlassIcon size={15} aria-hidden="true" />}
                    />
                  </div>
                  <div className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/[0.03] dark:bg-white/[0.04] text-[11px] font-semibold text-[var(--sf-muted)] shrink-0 border border-black/[0.04] dark:border-white/[0.05]">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />
                    <span>{formatNum(filteredDownloadedTracks.length)} {t("tracksCount")}</span>
                    <span>•</span>
                    <span className="tabular-nums text-[var(--sf-text)] font-bold">{formatStorageSize(totalSizeBytes, t, formatNum)}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-2 w-full sm:w-auto shrink-0">
                  {/* Export All to Device Button (shows concise label on all screen sizes, zero empty capsule) */}
                  {!selectMode && filteredDownloadedTracks.length > 0 && (
                    <Button
                      type="button"
                      variant="glass"
                      onClick={() => void handleExportAll()}
                      disabled={exportAllRunning}
                      icon={
                        exportAllRunning ? (
                          <CircleNotchIcon size={16} className="animate-spin text-emerald-500" aria-hidden="true" />
                        ) : (
                          <ArrowLineDownIcon size={16} weight="bold" aria-hidden="true" />
                        )
                      }
                      className="sf-lg-static-pill !min-h-[40px] !px-3.5 text-xs font-bold"
                      title={t("exportAllToDevice")}
                    >
                      {exportAllRunning ? t("exportingToDevice") : pickText("Save to Phone", "ذخیره در گوشی")}
                    </Button>
                  )}

                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      variant={selectMode ? "filled" : "glass"}
                      onClick={() => {
                        setSelectMode(!selectMode);
                        setSelectedTrackIds(new Set());
                        setConfirmDeleteSelected(false);
                      }}
                      className={`${selectMode ? "" : "sf-lg-static-pill "}!min-h-[40px] !px-3.5 text-xs font-bold`}
                    >
                      {selectMode ? t("cancelSelect") : t("selectMode")}
                    </Button>

                    {/* View Mode Toggle (List / Grid) anchored on far trailing edge */}
                    {!selectMode && (
                      <div className="sf-lg-static-pill inline-flex h-10 items-center rounded-full p-1">
                        <button
                          type="button"
                          onClick={() => setDownloadViewMode("list")}
                          aria-label={t("viewModeList")}
                          title={t("viewModeList")}
                          className={`h-8 w-8 rounded-full flex items-center justify-center transition-all cursor-pointer ${
                            downloadViewMode === "list"
                              ? "bg-white text-zinc-950 dark:bg-white dark:text-zinc-950 shadow-sm"
                              : "text-[var(--sf-muted)] hover:text-[var(--sf-text)]"
                          }`}
                        >
                          <ListDashesIcon size={16} weight="bold" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDownloadViewMode("grid")}
                          aria-label={t("viewModeGrid")}
                          title={t("viewModeGrid")}
                          className={`h-8 w-8 rounded-full flex items-center justify-center transition-all cursor-pointer ${
                            downloadViewMode === "grid"
                              ? "bg-white text-zinc-950 dark:bg-white dark:text-zinc-950 shadow-sm"
                              : "text-[var(--sf-muted)] hover:text-[var(--sf-text)]"
                          }`}
                        >
                          <SquaresFourIcon size={16} weight="bold" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Contextual Batch Action Bar when selectMode is Active */}
            {selectMode && filteredDownloadedTracks.length > 0 && (
              <div className="sf-content-card flex flex-wrap items-center justify-between gap-2 p-3 rounded-[22px] border border-black/[0.08] dark:border-white/[0.12] sf-fade-up">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={handleSelectAll}
                    icon={
                      selectedTrackIds.size === filteredDownloadedTracks.length && filteredDownloadedTracks.length > 0 ? (
                        <CheckSquareIcon size={17} weight="fill" className="text-emerald-500" aria-hidden="true" />
                      ) : (
                        <SquareIcon size={17} aria-hidden="true" />
                      )
                    }
                    className="!min-h-[36px] !px-2.5 text-xs font-bold"
                  >
                    {t("selectAll")}
                  </Button>
                  <span className="text-xs font-bold text-[var(--sf-muted)]">
                    ({formatNum(selectedTrackIds.size)} / {formatNum(filteredDownloadedTracks.length)})
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 w-full sm:w-auto">
                  {selectedTrackIds.size > 0 && (
                    <>
                      <Button
                        type="button"
                        variant="glass"
                        onClick={() => void handleExportSelected()}
                        disabled={exportAllRunning}
                        icon={
                          exportAllRunning ? (
                            <CircleNotchIcon size={14} className="animate-spin text-indigo-500" />
                          ) : (
                            <ArrowLineDownIcon size={14} weight="bold" />
                          )
                        }
                        className="!min-h-[34px] !px-3 text-xs font-semibold shrink-0"
                        title={t("saveToDevice")}
                      >
                        {exportAllRunning
                          ? t("exportingToDevice")
                          : `${t("saveToDevice")} (${formatNum(selectedTrackIds.size)})`}
                      </Button>

                      <Button
                        type="button"
                        variant="filled"
                        destructive
                        onClick={() => void handleDeleteSelected()}
                        icon={<TrashIcon size={14} aria-hidden="true" />}
                        className="!min-h-[34px] !px-3 text-xs font-semibold shrink-0"
                      >
                        {confirmDeleteSelected
                          ? pickText(
                              `Confirm Delete (${formatNum(selectedTrackIds.size)})`,
                              `تایید حذف (${formatNum(selectedTrackIds.size)})`,
                            )
                          : `${t("deleteSelected")} (${formatNum(selectedTrackIds.size)})`}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            )}

            {downloadedTracks.length === 0 ? (
              <div className="sf-content-card rounded-[26px] p-8 sm:p-10 text-center space-y-4 max-w-md mx-auto border border-black/[0.06] dark:border-white/[0.08]">
                <div className="flex h-12 w-12 mx-auto items-center justify-center rounded-2xl bg-black/[0.05] dark:bg-white/[0.08] text-[var(--sf-text)] border border-black/[0.06] dark:border-white/[0.1]">
                  <ArrowCircleDownIcon size={26} weight="duotone" aria-hidden="true" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-base font-bold text-[var(--sf-text)]">{t("downloadedTracksTab")}</h2>
                  <p className="text-xs text-[var(--sf-muted)] leading-relaxed">
                    {t("noDownloadedTracks")}
                  </p>
                </div>
                <div className="pt-1 flex justify-center">
                  <Link
                    href="/search"
                    className="sf-press inline-flex min-h-[44px] items-center justify-center gap-2 rounded-full bg-slate-950 text-white dark:bg-white dark:text-slate-950 px-5 py-2 text-xs font-bold shadow-sm active:scale-[0.97] transition-all"
                  >
                    <MagnifyingGlassIcon size={15} weight="bold" aria-hidden="true" />
                    <span>{pickText("Discover & Download Music", "جستجو و دانلود آهنگ")}</span>
                  </Link>
                </div>
              </div>
            ) : filteredDownloadedTracks.length === 0 ? (
              <Glass className="rounded-3xl p-8 text-center space-y-2 max-w-md mx-auto">
                <p className="text-sm font-semibold">{t("noOfflineMatch")}</p>
              </Glass>
            ) : selectMode ? (
              /* Multi-select Batch Management Table / List (Bidirectional Windowed) */
              <VirtualizedRowList
                items={filteredDownloadedTracks}
                rowHeight={68}
                overscan={4}
                threshold={16}
                className="rounded-2xl sf-content-card border border-black/[0.06] dark:border-white/[0.08] shadow-sm"
                innerClassName="divide-y divide-black/[0.04] dark:divide-white/[0.05]"
                getKey={(record) => record.trackId}
                renderItem={(record) => {
                  const isChecked = selectedTrackIds.has(record.trackId);
                  const trackTitle = pickText(record.track.title, record.track.titleFa);
                  const artistTitle = pickText(record.track.artistName, record.track.artistNameFa);
                  const isExported = exportedTrackIds.has(record.trackId);
                  const hasLyrics = Boolean(record.lyrics?.lines && record.lyrics.lines.length > 0);

                  return (
                    <div
                      onClick={() => handleToggleSelectTrack(record.trackId)}
                      className={`h-[68px] flex items-center justify-between gap-3 px-3 sm:px-4 cursor-pointer transition-colors ${
                        isChecked
                          ? "bg-emerald-500/10 dark:bg-emerald-500/12"
                          : "hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleSelectTrack(record.trackId);
                          }}
                          aria-label={isChecked ? "Deselect" : "Select"}
                          className="shrink-0 p-1 text-slate-700 dark:text-slate-200"
                        >
                          {isChecked ? (
                            <CheckSquareIcon size={20} weight="fill" className="text-emerald-500" />
                          ) : (
                            <SquareIcon size={20} className="text-[var(--sf-muted)]" />
                          )}
                        </button>

                        <div className="h-11 w-11 rounded-xl overflow-hidden bg-slate-800 shrink-0 shadow-sm">
                          <OptimizedTrackImage
                            src={record.track.coverUrl}
                            trackId={record.trackId}
                            trackTitle={record.track.title}
                            artistName={record.track.artistName}
                            pageUrl={record.track.pageUrl}
                            audioUri={record.track.audioUrl}
                            accentColor={record.track.accentColor}
                            alt={trackTitle}
                            className="h-full w-full object-cover"
                          />
                        </div>

                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-sm truncate">{trackTitle}</p>
                          <div className="flex items-center gap-2 text-xs text-[var(--sf-muted)] truncate">
                            <span className="truncate">{artistTitle}</span>
                            {hasLyrics && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] text-indigo-400 font-semibold shrink-0">
                                <MicrophoneStageIcon size={11} weight="fill" />
                                <span>{t("hasLyricsBadge")}</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs font-semibold tabular-nums text-[var(--sf-muted)]">
                          {formatStorageSize(record.sizeBytes || 0, t, formatNum)}
                        </span>
                        {isExported && (
                          <span title={t("savedToDeviceBadge")}>
                            <HardDriveIcon
                              size={13}
                              weight="bold"
                              className="text-emerald-500 dark:text-emerald-400 ms-1 shrink-0"
                              aria-label={t("savedToDeviceBadge")}
                            />
                          </span>
                        )}
                      </div>
                    </div>
                  );
                }}
              />
            ) : downloadViewMode === "list" ? (
              /* Apple Music / Spotify Sleek Scannable Row List (Bidirectional Viewport Windowed) */
              <VirtualizedRowList
                items={filteredDownloadedTracks}
                rowHeight={72}
                overscan={4}
                threshold={16}
                className="rounded-[24px] sf-content-card border border-black/[0.06] dark:border-white/[0.09] shadow-sm"
                innerClassName="divide-y divide-black/[0.04] dark:divide-white/[0.06]"
                getKey={(record) => record.trackId}
                renderItem={(record) => {
                  const trackTitle = pickText(record.track.title, record.track.titleFa);
                  const artistTitle = pickText(record.track.artistName, record.track.artistNameFa);
                  const isCurrent = currentTrack?.id === record.trackId;
                  const isExported = exportedTrackIds.has(record.trackId);
                  const hasLyrics = Boolean(record.lyrics?.lines && record.lyrics.lines.length > 0);
                  const inPlaylist = customPlaylistTrackIds.has(record.trackId);

                  return (
                    <div
                      onClick={() => handlePlayDownloadedTrack(record.track)}
                      className={`sf-scroll-row sf-row-press group h-[72px] flex items-center justify-between gap-2.5 px-3 sm:px-4 cursor-pointer select-none ${
                        isCurrent
                          ? "bg-emerald-500/[0.09] dark:bg-emerald-500/[0.12]"
                          : "hover:bg-black/[0.025] dark:hover:bg-white/[0.035]"
                      }`}
                    >
                      {/* Leading: Crisp 48x48 Album Art */}
                      <div className="relative h-12 w-12 rounded-xl overflow-hidden bg-black/[0.08] dark:bg-white/[0.08] shrink-0 shadow-sm ring-1 ring-black/5 dark:ring-white/10 pointer-events-none">
                        <OptimizedTrackImage
                          src={record.track.coverUrl}
                          trackId={record.trackId}
                          trackTitle={record.track.title}
                          artistName={record.track.artistName}
                          pageUrl={record.track.pageUrl}
                          audioUri={record.track.audioUrl}
                          accentColor={record.track.accentColor}
                          alt={trackTitle}
                          className="h-full w-full object-cover"
                        />
                        {isCurrent && (
                          <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
                            {isBuffering ? (
                              <CircleNotchIcon size={16} className="animate-spin text-white" aria-hidden="true" />
                            ) : isPlaying ? (
                              <span className="flex items-end gap-0.5 h-3.5 w-3" aria-hidden="true">
                                <span className="w-0.5 h-full bg-emerald-400 rounded-full animate-pulse" />
                                <span className="w-0.5 h-2/3 bg-emerald-400 rounded-full animate-pulse delay-75" />
                                <span className="w-0.5 h-4/5 bg-emerald-400 rounded-full animate-pulse delay-150" />
                              </span>
                            ) : (
                              <PlayIcon size={14} weight="fill" className="text-white" />
                            )}
                          </div>
                        )}
                      </div>

                      {/* Center: Clean Scannable Title & Subtitle */}
                      <div className="min-w-0 flex-1 space-y-0.5 text-start">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <p
                            className={`truncate text-sm leading-snug font-bold ${
                              isCurrent
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-[var(--sf-text)]"
                            }`}
                          >
                            {trackTitle}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--sf-muted)] truncate">
                          <span className="truncate">{artistTitle}</span>
                          {record.track.durationSec > 0 && (
                            <>
                              <span className="shrink-0 opacity-60">•</span>
                              <span className="shrink-0 font-semibold tabular-nums">
                                {formatDuration(record.track.durationSec)}
                              </span>
                            </>
                          )}
                          <span className="shrink-0 opacity-60">•</span>
                          <span className="shrink-0 font-semibold tabular-nums">
                            {formatStorageSize(record.sizeBytes || 0, t, formatNum)}
                          </span>

                          {hasLyrics && (
                            <span title={t("hasLyricsBadge")}>
                              <MicrophoneStageIcon
                                size={12}
                                weight="fill"
                                className="text-emerald-400 ms-0.5 shrink-0"
                                aria-label={t("hasLyricsBadge")}
                              />
                            </span>
                          )}

                          {isExported && (
                            <span title={t("savedToDeviceBadge")}>
                              <HardDriveIcon
                                size={12}
                                weight="bold"
                                className="text-emerald-500 dark:text-emerald-400 ms-0.5 shrink-0"
                                aria-label={t("savedToDeviceBadge")}
                              />
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Trailing: Add to Playlist & Direct Delete */}
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openPlaylistPicker(record.track);
                          }}
                          aria-label={`${t("addToPlaylist")} ${trackTitle}`}
                          title={t("addToPlaylist")}
                          className={`sf-press h-9 w-9 min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                            inPlaylist
                              ? "bg-emerald-500/15 text-emerald-500 ring-1 ring-emerald-500/35"
                              : "bg-black/[0.04] dark:bg-white/[0.06] text-[var(--sf-text)]/80 hover:bg-black/[0.08] dark:hover:bg-white/[0.12]"
                          }`}
                        >
                          <ListPlusIcon size={17} weight="bold" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setTrackPendingDelete({ track: record.track, trackId: record.trackId });
                          }}
                          aria-label={`${pickText("Remove download", "حذف دانلود")} ${trackTitle}`}
                          className="sf-press h-9 w-9 min-h-[36px] min-w-[36px] rounded-full bg-rose-500/[0.08] flex items-center justify-center text-rose-500 hover:bg-rose-500/15 transition-colors cursor-pointer"
                        >
                          <TrashIcon size={17} weight="bold" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                }}
              />
            ) : (
              <div className="space-y-4">
                <VirtualizedTrackGrid
                  tracks={pagedDownloadTracks}
                  queue={filteredDownloadedTrackObjects}
                  playlists={playlists}
                  threshold={24}
                  onTrackUpdated={handleTrackUpdated}
                />
                {renderGridPagination(
                  filteredDownloadedTrackObjects.length,
                  activeDownloadGridPage,
                  setDownloadGridPage,
                  "sf-library-downloads-top",
                  pickText("Downloaded track pages", "صفحات آهنگ‌های دانلودشده"),
                )}
              </div>
            )}
          </div>
        ) : tab === "local" ? (
          /* My Songs — Local Device Audio Files */
          <div className="space-y-4">
            <input
              ref={localFileInputRef}
              type="file"
              accept="audio/*"
              multiple
              className="hidden"
              onChange={handleLocalFilePick}
            />
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
              <div className="relative flex-1 max-w-md">
                <Input
                  aria-label={pickText("Search my device songs", "جستجو در آهنگ‌های گوشی")}
                  placeholder={pickText("Search my device songs...", "جستجو در آهنگ‌های گوشی...")}
                  value={localSearchQuery}
                  onValueChange={setLocalSearchQuery}
                  icon={<MagnifyingGlassIcon size={15} aria-hidden="true" />}
                />
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {isAndroidNative() ? (
                  <Button
                    type="button"
                    variant="glass"
                    onClick={() => void loadLocalDeviceTracks()}
                    disabled={localLoading}
                    icon={
                      localLoading ? (
                        <CircleNotchIcon size={15} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <DeviceMobileIcon size={15} weight="bold" aria-hidden="true" />
                      )
                    }
                    className="!min-h-[40px] !px-3.5 text-xs font-bold"
                  >
                    {pickText("Rescan Phone", "اسکن مجدد گوشی")}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="glass"
                    onClick={() => localFileInputRef.current?.click()}
                    icon={<FolderOpenIcon size={15} weight="bold" aria-hidden="true" />}
                    className="!min-h-[40px] !px-3.5 text-xs font-bold"
                  >
                    {pickText("Add Audio Files", "انتخاب فایل صوتی")}
                  </Button>
                )}
              </div>
            </div>

            {localLoading ? (
              <div className="sf-content-card rounded-[26px] p-8 text-center space-y-3 max-w-md mx-auto">
                <CircleNotchIcon size={28} className="animate-spin mx-auto text-[var(--sf-muted)]" />
                <p className="text-xs font-semibold text-[var(--sf-muted)]">
                  {pickText("Scanning device music library...", "در حال اسکن آهنگ‌های حافظه گوشی...")}
                </p>
              </div>
            ) : localPermissionDenied ? (
              <div className="sf-content-card rounded-[26px] p-8 text-center space-y-4 max-w-md mx-auto border border-black/[0.06] dark:border-white/[0.08]">
                <DeviceMobileIcon size={30} className="mx-auto text-[var(--sf-muted)]" />
                <div className="space-y-1">
                  <h2 className="text-base font-bold">{pickText("Audio Permission Required", "دسترسی به فایل‌های صوتی لازم است")}</h2>
                  <p className="text-xs text-[var(--sf-muted)] leading-relaxed">
                    {pickText(
                      "Allow Soundify to read audio files stored on your phone so they appear in My Songs.",
                      "برای نمایش آهنگ‌های ذخیره شده در حافظه گوشی، دسترسی خواندن فایل‌های صوتی را تایید کنید.",
                    )}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="filled"
                  onClick={() => void loadLocalDeviceTracks()}
                >
                  {pickText("Grant Permission", "تایید دسترسی")}
                </Button>
              </div>
            ) : localDeviceTracks.length === 0 ? (
              <div className="sf-content-card rounded-[26px] p-8 text-center space-y-4 max-w-md mx-auto border border-black/[0.06] dark:border-white/[0.08]">
                <DeviceMobileIcon size={30} className="mx-auto text-[var(--sf-muted)]" />
                <div className="space-y-1">
                  <h2 className="text-base font-bold">{pickText("My Songs", "آهنگ‌های من")}</h2>
                  <p className="text-xs text-[var(--sf-muted)] leading-relaxed">
                    {isAndroidNative()
                      ? pickText("No local music files found on this device.", "آهنگ صوتی دیگری در حافظه گوشی پیدا نشد.")
                      : pickText("Pick MP3, M4A, or FLAC files from your device to play them here.", "فایل‌های صوتی (MP3, M4A, FLAC) خود را برای پخش انتخاب کنید.")}
                  </p>
                </div>
                {!isAndroidNative() && (
                  <Button
                    type="button"
                    variant="filled"
                    onClick={() => localFileInputRef.current?.click()}
                    icon={<FolderOpenIcon size={16} weight="bold" aria-hidden="true" />}
                  >
                    {pickText("Choose Audio Files", "انتخاب آهنگ از دستگاه")}
                  </Button>
                )}
              </div>
            ) : (() => {
              const filteredLocal = localDeviceTracks.filter((tr) => {
                const q = localSearchQuery.trim().toLowerCase();
                if (!q) return true;
                return (
                  tr.title.toLowerCase().includes(q) ||
                  tr.artistName.toLowerCase().includes(q) ||
                  (tr.album || "").toLowerCase().includes(q)
                );
              });
              return (
                <VirtualizedRowList
                  items={filteredLocal}
                  rowHeight={68}
                  overscan={4}
                  threshold={16}
                  className="sf-content-card rounded-[24px] border border-black/[0.06] dark:border-white/[0.08]"
                  innerClassName="divide-y divide-black/[0.04] dark:divide-white/[0.05]"
                  getKey={(tr) => tr.id}
                  renderItem={(tr) => {
                    const active = currentTrack?.id === tr.id;
                    const inPlaylist = customPlaylistTrackIds.has(tr.id);
                    return (
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (active) {
                            togglePlay();
                          } else {
                            void playTrack(tr, filteredLocal);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            if (active) {
                              togglePlay();
                            } else {
                              void playTrack(tr, filteredLocal);
                            }
                          }
                        }}
                        className="w-full h-[68px] flex items-center justify-between gap-3 px-3.5 text-start hover:bg-black/[0.03] dark:hover:bg-white/[0.05] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="h-11 w-11 rounded-xl overflow-hidden bg-black/[0.08] dark:bg-white/[0.08] shrink-0">
                            <OptimizedTrackImage
                              src={tr.coverUrl}
                              alt={tr.title}
                              trackId={tr.id}
                              trackTitle={tr.title}
                              artistName={tr.artistName}
                              audioUri={tr.audioUrl}
                              className="h-full w-full object-cover"
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className={`text-sm font-bold truncate ${active ? "text-emerald-500" : "text-[var(--sf-text)]"}`}>
                              {tr.title}
                            </p>
                            <p className="text-xs text-[var(--sf-muted)] truncate">
                              {tr.artistName}
                              {tr.album ? ` • ${tr.album}` : ""}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs tabular-nums text-[var(--sf-muted)]" dir="ltr">
                            {formatDuration(tr.durationSec)}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openPlaylistPicker(tr);
                            }}
                            aria-label={`${t("addToPlaylist")} ${tr.title}`}
                            title={t("addToPlaylist")}
                            className={`sf-press h-9 w-9 min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                              inPlaylist
                                ? "bg-emerald-500/15 text-emerald-500 ring-1 ring-emerald-500/35"
                                : "bg-black/[0.04] dark:bg-white/[0.06] text-[var(--sf-text)]/80 hover:bg-black/[0.08] dark:hover:bg-white/[0.12]"
                            }`}
                          >
                            <ListPlusIcon size={17} weight="bold" aria-hidden="true" />
                          </button>
                          <span className="h-9 w-9 rounded-full bg-black/[0.06] dark:bg-white/[0.1] flex items-center justify-center text-[var(--sf-text)]">
                            {active && isBuffering ? (
                              <CircleNotchIcon size={16} className="animate-spin" />
                            ) : (
                              <PlayIcon size={15} weight="fill" />
                            )}
                          </span>
                        </div>
                      </div>
                    );
                  }}
                />
              );
            })()}
          </div>
        ) : tab === "playlists" ? (
        /* Playlists Section (Spotify-style Custom Playlists + Smart Artist Mixes) */
        <div className="space-y-6">
          {/* Header + Create Custom Playlist + Import Link CTAs */}
          <div className="flex items-center justify-between gap-2.5 flex-wrap">
            <h2 className="text-base sm:text-lg font-extrabold text-[var(--sf-text)]">
              {pickText("Your Playlists", "پلی‌لیست‌های اختصاصی شما")}
            </h2>
            <div className="flex items-center gap-2">
              <Link
                href="/settings#backup-sync"
                className="sf-press inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-full bg-black/[0.05] hover:bg-black/[0.08] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] px-3 text-xs font-bold text-[var(--sf-text)] shrink-0"
                title={pickText("Backup & Sync", "پشتیبان‌گیری و همگام‌سازی")}
              >
                <HardDriveIcon size={15} weight="bold" className="text-sky-500" aria-hidden="true" />
                <span>{pickText("Backup", "پشتیبان")}</span>
              </Link>
              <Button
                type="button"
                variant="glass"
                onClick={() => {
                  setImportPlaylistLinkOpen((prev) => !prev);
                  setCreatePlaylistOpen(false);
                }}
                icon={<LinkIcon size={16} weight="bold" className="text-emerald-500" aria-hidden="true" />}
                className="!min-h-[40px] !px-3.5 text-xs font-bold"
              >
                {pickText("Import URL", "لینک پلی‌لیست")}
              </Button>
              <Button
                type="button"
                variant="filled"
                onClick={() => {
                  setCreatePlaylistOpen((prev) => !prev);
                  setImportPlaylistLinkOpen(false);
                }}
                icon={<PlusIcon size={17} weight="bold" aria-hidden="true" />}
                className="!min-h-[40px] !px-4 text-xs font-bold"
              >
                {pickText("New Playlist", "پلی‌لیست جدید")}
              </Button>
            </div>
          </div>

          {importPlaylistLinkOpen && (
            <ExternalPlaylistImporter
              onRequestAuth={openAuthDialog}
              onPlaylistSaved={({ cloudId, playlist: savedPl }) => {
                if (cloudId) {
                  setPlaylists((prev) =>
                    prev.some((p) => p.id === cloudId) ? prev : [{ ...savedPl, id: cloudId }, ...prev],
                  );
                }
              }}
            />
          )}

          <div className="sf-collapse" data-open={createPlaylistOpen ? "true" : "false"}>
            <div className="sf-collapse-inner">
              <Glass className="rounded-3xl p-4 sm:p-5 space-y-3 mb-2">
                <form onSubmit={(e) => void handleCreatePlaylist(e)} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <Input
                      aria-label={t("createPlaylist")}
                      placeholder={pickText("Playlist name (e.g. Workout Mix)", "نام پلی‌لیست (مثلاً میکس باشگاه)")}
                      value={newPlaylistTitle}
                      onValueChange={setNewPlaylistTitle}
                    />
                    <Input
                      aria-label={pickText("Cover overlay text", "متن روی کاور")}
                      placeholder={pickText("Cover text (optional, Spotify-style)", "متن روی عکس کاور (اختیاری)")}
                      value={newPlaylistCoverBadge}
                      onValueChange={setNewPlaylistCoverBadge}
                    />
                    <Input
                      aria-label={pickText("Playlist description", "توضیحات پلی‌لیست")}
                      placeholder={pickText("Optional description...", "توضیح کوتاه (اختیاری)")}
                      value={newPlaylistDesc}
                      onValueChange={setNewPlaylistDesc}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--sf-muted)]">
                        {pickText("Color:", "رنگ:")}
                      </span>
                      {["#6366f1", "#8b5cf6", "#ec4899", "#10b981", "#f59e0b", "#0ea5e9"].map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setNewPlaylistAccent(c)}
                          aria-label={`Select playlist accent ${c}`}
                          className={`h-6 w-6 rounded-full cursor-pointer transition-transform ${
                            newPlaylistAccent === c ? "scale-110 ring-2 ring-[var(--sf-text)] ring-offset-2 ring-offset-transparent" : "opacity-75 hover:opacity-100"
                          }`}
                          style={{ backgroundColor: c }}
                        />
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setCreatePlaylistOpen(false)}
                        className="!min-h-[38px] text-xs"
                      >
                        {pickText("Cancel", "لغو")}
                      </Button>
                      <Button
                        type="submit"
                        variant="filled"
                        disabled={creating || !newPlaylistTitle.trim()}
                        icon={<PlusIcon size={16} aria-hidden="true" />}
                        className="!min-h-[38px] !px-5 text-xs font-bold"
                      >
                        {t("create")}
                      </Button>
                    </div>
                  </div>
                </form>
              </Glass>
            </div>
          </div>

          {customPlaylists.length === 0 && playlists.length === 0 ? (
            <Glass className="rounded-3xl p-8 sm:p-10 text-center space-y-3">
              <PlaylistIcon size={44} weight="duotone" className="mx-auto text-indigo-500/80" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-base font-bold text-[var(--sf-text)]">
                  {pickText("Create your first Spotify-style playlist", "اولین پلی‌لیست اختصاصی خود را بسازید")}
                </p>
                <p className="text-xs text-[var(--sf-muted)] max-w-md mx-auto">
                  {pickText(
                    "Mix YouTube, SoundCloud, Spotify, and downloaded tracks together — online or offline.",
                    "آهنگ‌های یوتیوب، ساندکلود، اسپاتیفای و فایل‌های دانلودشده خود را در پلی‌لیست‌های دلخواهتان جمع کنید.",
                  )}
                </p>
              </div>
              <Button
                type="button"
                variant="filled"
                onClick={() => setCreatePlaylistOpen(true)}
                icon={<PlusIcon size={17} weight="bold" aria-hidden="true" />}
              >
                {pickText("Create Playlist", "ساخت پلی‌لیست")}
              </Button>
            </Glass>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
              {customPlaylists.map((rec, idx) => {
                const pl = customRecordToPlaylist(rec);
                return (
                  <div
                    key={pl.id}
                    className="sf-scroll-card group sf-content-card rounded-2xl p-2.5 sm:p-3 flex flex-col gap-2"
                  >
                    <Link href={getPlaylistDetailHref(pl.id)} className="block aspect-square w-full overflow-hidden rounded-xl shadow-md bg-black/20">
                      <PlaylistMosaic
                        coverUrls={pl.coverUrls}
                        tracks={rec.tracks}
                        coverText={pl.coverBadge ?? pickText(pl.title, pl.titleFa)}
                        accentColor={pl.accentColor}
                        overlaySize="md"
                        className="h-full w-full rounded-xl"
                        lazy={idx >= 6}
                      />
                    </Link>
                    <div className="flex items-center justify-between gap-2 min-w-0 px-0.5">
                      <Link href={getPlaylistDetailHref(pl.id)} className="min-w-0 flex-1">
                        <h3 className="font-extrabold text-xs sm:text-sm truncate group-hover:text-indigo-500 transition-colors">
                          {pickText(pl.title, pl.titleFa)}
                        </h3>
                        <p className="text-[11px] text-[var(--sf-muted)] tabular-nums truncate">
                          {formatNum(pl.trackCount)} {t("tracksCount")}
                          {pl.totalDurationSec ? ` • ${formatPlaylistTotalDuration(pl.totalDurationSec, lang)}` : ""}
                        </p>
                      </Link>
                      <button
                        type="button"
                        onClick={() => setPlaylistPendingDelete({ id: pl.id, title: pl.title, isCustom: true })}
                        aria-label={`${t("deletePlaylist")}: ${pl.title}`}
                        className="sf-press inline-flex h-8 w-8 min-h-[36px] min-w-[36px] items-center justify-center rounded-full text-rose-500 hover:bg-rose-500/15 cursor-pointer shrink-0 transition-colors"
                      >
                        <TrashIcon size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {playlists
                .filter((pl) => !customPlaylists.some((cp) => cp.cloudPlaylistId === pl.id))
                .map((pl, idx) => (
                <div
                  key={pl.id}
                  className="sf-scroll-card group sf-content-card rounded-2xl p-2.5 sm:p-3 flex flex-col gap-2"
                >
                  <Link href={getPlaylistDetailHref(pl.id)} className="block aspect-square w-full overflow-hidden rounded-xl shadow-md bg-black/20">
                    <PlaylistMosaic
                      coverUrls={pl.coverUrls}
                      coverText={pickText(pl.title, pl.titleFa)}
                      accentColor={pl.accentColor}
                      overlaySize="md"
                      className="h-full w-full rounded-xl"
                      lazy={idx >= 6}
                    />
                  </Link>
                  <div className="flex items-center justify-between gap-2 min-w-0 px-0.5">
                    <Link href={getPlaylistDetailHref(pl.id)} className="min-w-0 flex-1">
                      <h3 className="font-extrabold text-xs sm:text-sm truncate group-hover:text-indigo-500 transition-colors">
                        {pickText(pl.title, pl.titleFa)}
                      </h3>
                      <p className="text-[11px] text-[var(--sf-muted)] tabular-nums truncate">
                        {formatNum(pl.trackCount)} {t("tracksCount")}
                        {pl.totalDurationSec ? ` • ${formatPlaylistTotalDuration(pl.totalDurationSec, lang)}` : ""}
                      </p>
                    </Link>
                    <button
                      type="button"
                      onClick={() =>
                        setPlaylistPendingDelete({
                          id: pl.id,
                          title: pickText(pl.title, pl.titleFa),
                          isCustom: false,
                        })
                      }
                      aria-label={`${t("deletePlaylist")}: ${pickText(pl.title, pl.titleFa)}`}
                      className="sf-press inline-flex h-8 w-8 min-h-[36px] min-w-[36px] items-center justify-center rounded-full text-rose-500 hover:bg-rose-500/15 cursor-pointer shrink-0 transition-colors"
                    >
                      <TrashIcon size={15} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <ConnectedPlatformsHub
            onToast={(message, type) => {
              setExportToast({ message, type: type === "error" ? "error" : "success" });
              setTimeout(() => setExportToast(null), 3200);
            }}
          />

          {personalizedMixes.length > 0 && (
            <section className="space-y-3 pt-2">
              <div className="flex items-center justify-between">
                <h2 className="text-sm sm:text-base font-extrabold text-[var(--sf-text)]">
                  {pickText("Made For You & Artist Mixes", "میکس‌های هوشمند و اختصاصی خواننده‌ها")}
                </h2>
                <span className="text-[11px] font-medium text-[var(--sf-muted)]">
                  {pickText("Auto Mix", "ساخت خودکار")}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {personalizedMixes.map((mix) => (
                  <div
                    key={mix.id}
                    className="sf-content-card rounded-2xl p-3 flex items-center justify-between gap-3 border border-black/[0.05] dark:border-white/[0.08]"
                  >
                    <Link
                      href={getPlaylistDetailHref(mix.id)}
                      className="flex items-center gap-3 min-w-0 flex-1"
                    >
                      <PlaylistMosaic
                        coverUrls={mix.coverUrls}
                        tracks={mix.tracks}
                        coverText={lang === "fa" ? mix.titleFa : mix.title}
                        accentColor={mix.accentColor}
                        overlaySize="sm"
                        className="h-14 w-14 rounded-xl shrink-0 shadow"
                        lazy
                      />
                      <div className="min-w-0 flex-1">
                        <span className="text-[10px] font-bold text-emerald-500">
                          {lang === "fa" ? mix.badgeFa : mix.badge}
                        </span>
                        <h3 className="font-bold text-sm truncate text-[var(--sf-text)]">
                          {lang === "fa" ? mix.titleFa : mix.title}
                        </h3>
                        <p className="text-[11px] text-[var(--sf-muted)] truncate tabular-nums">
                          {formatNum(mix.tracks.length)} {t("tracksCount")}
                          {(() => {
                            const sec = mix.tracks.reduce((a, tr) => a + (tr.durationSec || 0), 0);
                            const dur = formatPlaylistTotalDuration(sec, lang);
                            return dur ? ` • ${dur}` : "";
                          })()}
                        </p>
                      </div>
                    </Link>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          const saved = savePersonalizedMixAsCustomPlaylist(mix, lang);
                          setExportToast({
                            message: pickText(
                              `Saved "${saved.title}" to My Playlists`,
                              `پلی‌لیست «${saved.title}» در پلی‌لیست‌های شما ذخیره شد.`,
                            ),
                            type: "success",
                          });
                          setTimeout(() => setExportToast(null), 3000);
                        }}
                        title={pickText("Save to My Playlists", "ذخیره در پلی‌لیست‌های من")}
                        aria-label={pickText("Save mix to playlists", "ذخیره میکس در پلی‌لیست‌ها")}
                        className="sf-press h-9 w-9 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[var(--sf-text)] hover:text-indigo-500 flex items-center justify-center cursor-pointer"
                      >
                        <BookmarkSimpleIcon size={16} weight="bold" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          mix.tracks.length > 0 &&
                          playTrack(mix.tracks[0], mix.tracks, 0, true, `playlist:${mix.id}`)
                        }
                        aria-label={`${t("playNow")}: ${lang === "fa" ? mix.titleFa : mix.title}`}
                        className="sf-press h-9 w-9 rounded-full bg-indigo-500 text-white flex items-center justify-center cursor-pointer"
                      >
                        <PlayIcon size={15} weight="fill" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      ) : activeTracks.length === 0 ? (
        <Glass className="rounded-3xl p-12 text-center space-y-3 opacity-80">
          <HeartIcon size={44} weight="duotone" className="mx-auto text-[var(--sf-muted)]" aria-hidden="true" />
          <p className="text-base font-bold">{t("emptyLibrary")}</p>
        </Glass>
      ) : (
        <div id="sf-library-active-top" className="space-y-4">
          <VirtualizedTrackGrid
            tracks={pagedActiveTracks}
            queue={activeTracks}
            playlists={playlists}
            threshold={24}
            onTrackUpdated={handleTrackUpdated}
          />
          {renderGridPagination(
            activeTracks.length,
            activeLibraryGridPage,
            setActiveGridPage,
            "sf-library-active-top",
            pickText("Library track pages", "صفحات لیست آهنگ‌ها"),
          )}
        </div>
      )}

      {/* Apple-style floating toast alert for device storage export (portaled outside transformed #main-content) */}
      {exportToast &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="status"
            aria-live="polite"
            className={`fixed bottom-24 left-1/2 -translate-x-1/2 z-[140] px-5 py-3 rounded-2xl shadow-2xl backdrop-blur-xl border flex items-center gap-2.5 text-xs sm:text-sm font-bold sf-fade-up ${
              exportToast.type === "success"
                ? "bg-emerald-500/90 text-white border-emerald-400/40"
                : "bg-rose-500/90 text-white border-rose-400/40"
            }`}
          >
            {exportToast.type === "success" ? (
              <CheckCircleIcon size={18} weight="fill" aria-hidden="true" />
            ) : (
              <WarningCircleIcon size={18} weight="fill" aria-hidden="true" />
            )}
            <span>{exportToast.message}</span>
          </div>,
          document.body,
        )}
      {/* Direct Remove Playlist Confirmation Dialog (portaled to document.body so fixed positioning covers viewport cleanly) */}
      {playlistPendingDelete &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-remove-playlist-title"
            className="fixed inset-0 z-[140] flex items-end sm:items-center justify-center p-0 sm:p-4"
          >
            <div
              ref={plDeleteBackdropRef}
              data-sheet-backdrop="true"
              onClick={() => requestClosePlDelete()}
              aria-hidden="true"
              className="sf-lg-sheet-backdrop fixed inset-0 bg-black/65"
            />
            <div
              ref={plDeleteSheetRef}
              {...plDeleteDragHandlers}
              onClick={(e) => e.stopPropagation()}
              className="sf-lg-sheet-surface relative overflow-hidden z-10 sf-delete-sheet w-full max-w-sm sm:max-w-md text-[var(--sf-text)] rounded-t-[30px] sm:rounded-3xl p-5 sm:p-6 pb-[max(2.25rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.5rem))] border-t sm:border border-black/[0.08] dark:border-white/[0.16] space-y-5 touch-none select-none"
            >
              <div
                data-sheet-drag-handle="true"
                aria-hidden="true"
                className="h-8 w-28 -mt-3 mb-0.5 mx-auto flex items-center justify-center cursor-grab active:cursor-grabbing touch-none sm:hidden"
              >
                <span className="h-[4.5px] w-10 rounded-full bg-black/15 dark:bg-white/25" />
              </div>
              <div className="text-center space-y-3 pt-0.5">
                <div className="relative h-14 w-14 mx-auto flex items-center justify-center">
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full pointer-events-none"
                    style={{
                      background:
                        "radial-gradient(circle, rgba(244,63,94,0.34) 0%, rgba(244,63,94,0.08) 62%, transparent 78%)",
                    }}
                  />
                  <div className="relative h-12 w-12 rounded-full bg-rose-500/14 dark:bg-rose-500/18 text-rose-500 dark:text-rose-400 flex items-center justify-center border border-rose-500/28 shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]">
                    <TrashIcon size={22} weight="duotone" aria-hidden="true" />
                  </div>
                </div>
                <h3 id="confirm-remove-playlist-title" className="text-[17px] font-extrabold tracking-tight text-[var(--sf-text)]">
                  {pickText("Delete Playlist?", "حذف پلی‌لیست؟")}
                </h3>
                <div className="mx-auto max-w-full rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.06] dark:border-white/[0.08] px-3.5 py-2">
                  <p dir="auto" className="text-[13px] font-bold text-[var(--sf-text)] truncate">
                    <bdi>{playlistPendingDelete.title}</bdi>
                  </p>
                </div>
                <p className="text-xs text-[var(--sf-muted)] leading-relaxed px-3">
                  {pickText(
                    "This playlist will be permanently removed from your library.",
                    "این پلی‌لیست به‌صورت دائمی از فهرست پلی‌لیست‌های شما حذف می‌شود.",
                  )}
                </p>
              </div>
              <div className="space-y-2.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => void handleConfirmDeletePlaylist()}
                  className="sf-press w-full min-h-[50px] rounded-[18px] bg-gradient-to-b from-rose-500 to-rose-600 hover:from-rose-500 hover:to-rose-700 text-white font-bold text-sm cursor-pointer border border-rose-400/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.26),0_10px_24px_rgba(225,29,72,0.32)]"
                >
                  {pickText("Yes, Delete", "بله، حذف شود")}
                </button>
                <button
                  type="button"
                  onClick={() => requestClosePlDelete()}
                  className="sf-press w-full min-h-[48px] rounded-[18px] bg-black/[0.05] hover:bg-black/[0.08] dark:bg-white/[0.08] dark:hover:bg-white/[0.12] text-[var(--sf-text)] font-semibold text-sm cursor-pointer border border-black/[0.08] dark:border-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                >
                  {pickText("Cancel", "لغو")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Direct Remove Download Confirmation Dialog (portaled to document.body so scrolled viewports always render the sheet) */}
      {trackPendingDelete &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-remove-download-title"
            className="fixed inset-0 z-[140] flex items-end sm:items-center justify-center p-0 sm:p-4"
          >
            <div
              ref={trDeleteBackdropRef}
              data-sheet-backdrop="true"
              onClick={() => requestCloseTrDelete()}
              aria-hidden="true"
              className="sf-lg-sheet-backdrop fixed inset-0 bg-black/65"
            />
            <div
              ref={trDeleteSheetRef}
              {...trDeleteDragHandlers}
              onClick={(e) => e.stopPropagation()}
              className="sf-lg-sheet-surface relative overflow-hidden z-10 sf-delete-sheet w-full max-w-sm sm:max-w-md text-[var(--sf-text)] rounded-t-[30px] sm:rounded-3xl p-5 sm:p-6 pb-[max(2.25rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.5rem))] border-t sm:border border-black/[0.08] dark:border-white/[0.16] space-y-5 touch-none select-none"
            >
              <div
                data-sheet-drag-handle="true"
                aria-hidden="true"
                className="h-8 w-28 -mt-3 mb-0.5 mx-auto flex items-center justify-center cursor-grab active:cursor-grabbing touch-none sm:hidden"
              >
                <span className="h-[4.5px] w-10 rounded-full bg-black/15 dark:bg-white/25" />
              </div>
              <div className="text-center space-y-3 pt-0.5">
                <div className="relative h-14 w-14 mx-auto flex items-center justify-center">
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full pointer-events-none"
                    style={{
                      background:
                        "radial-gradient(circle, rgba(244,63,94,0.34) 0%, rgba(244,63,94,0.08) 62%, transparent 78%)",
                    }}
                  />
                  <div className="relative h-12 w-12 rounded-full bg-rose-500/14 dark:bg-rose-500/18 text-rose-500 dark:text-rose-400 flex items-center justify-center border border-rose-500/28 shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]">
                    <TrashIcon size={22} weight="duotone" aria-hidden="true" />
                  </div>
                </div>
                <h3 id="confirm-remove-download-title" className="text-[17px] font-extrabold tracking-tight text-[var(--sf-text)]">
                  {pickText("Remove Downloaded Track?", "حذف آهنگ از دانلودها و گوشی؟")}
                </h3>
                <div className="mx-auto max-w-full rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.06] dark:border-white/[0.08] px-3.5 py-2.5 space-y-0.5">
                  <p dir="auto" className="text-[13px] font-bold text-[var(--sf-text)] truncate">
                    <bdi>{pickText(trackPendingDelete.track.title, trackPendingDelete.track.titleFa)}</bdi>
                  </p>
                  {trackPendingDelete.track.artistName && (
                    <p dir="auto" className="text-[11.5px] text-[var(--sf-muted)] truncate">
                      <bdi>{pickText(trackPendingDelete.track.artistName, trackPendingDelete.track.artistNameFa)}</bdi>
                    </p>
                  )}
                </div>
                <p className="text-xs text-[var(--sf-muted)] leading-relaxed px-3">
                  {pickText(
                    "This track will be permanently removed from offline downloads and your phone's Music/Soundify folder.",
                    "این آهنگ از فهرست دانلودهای برنامه و حافظه گوشی (پوشه Music/Soundify) حذف می‌شود.",
                  )}
                </p>
              </div>
              <div className="space-y-2.5 pt-0.5">
                <button
                  type="button"
                  onClick={async () => {
                    const idsToRemove = Array.from(
                      new Set([trackPendingDelete.trackId, trackPendingDelete.track.id].filter(Boolean)),
                    );
                    setTrackPendingDelete(null);
                    await batchDeleteTracks(idsToRemove);
                  }}
                  className="sf-press w-full min-h-[50px] rounded-[18px] bg-gradient-to-b from-rose-500 to-rose-600 hover:from-rose-500 hover:to-rose-700 text-white font-bold text-sm cursor-pointer border border-rose-400/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.26),0_10px_24px_rgba(225,29,72,0.32)]"
                >
                  {pickText("Yes, Remove", "بله، حذف شود")}
                </button>
                <button
                  type="button"
                  onClick={() => requestCloseTrDelete()}
                  className="sf-press w-full min-h-[48px] rounded-[18px] bg-black/[0.05] hover:bg-black/[0.08] dark:bg-white/[0.08] dark:hover:bg-white/[0.12] text-[var(--sf-text)] font-semibold text-sm cursor-pointer border border-black/[0.08] dark:border-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                >
                  {pickText("Cancel", "لغو")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
    </PullToRefresh>
  );
}
