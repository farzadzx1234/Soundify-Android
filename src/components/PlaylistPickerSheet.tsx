"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BroadcastIcon,
  CheckCircleIcon,
  ListPlusIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  QueueIcon,
  UploadSimpleIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/context/I18nContext";
import { useOptionalPlayer } from "@/context/PlayerContext";
import { OptimizedTrackImage } from "@/components/OptimizedTrackImage";
import { PlaylistMosaic } from "@/components/PlaylistMosaic";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import { api } from "@/lib/api";
import { formatPlaylistTotalDuration } from "@/lib/lrc";
import {
  addTrackToCustomPlaylist,
  adoptCloudPlaylistWithTrack,
  createCustomPlaylist,
  importCustomPlaylistsBackupJson,
  isTrackInCustomPlaylist,
  removeTrackFromCustomPlaylist,
  syncAndRestoreCustomPlaylists,
  useCustomPlaylists,
} from "@/lib/customPlaylists";
import { isDeviceLocalOnlyTrack } from "@/lib/trackIdentity";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import type { Playlist, Track } from "@/lib/types";

const OPEN_PLAYLIST_PICKER_EVENT = "soundify-open-playlist-picker";

const PLAYLIST_ACCENTS = [
  "#10b981",
  "#0ea5e9",
  "#f59e0b",
  "#ec4899",
  "#64748b",
  "#ef4444",
];

export function openPlaylistPicker(track: Track): void {
  if (typeof window === "undefined" || !track) return;
  window.dispatchEvent(new CustomEvent(OPEN_PLAYLIST_PICKER_EVENT, { detail: track }));
}

export function PlaylistPickerSheet() {
  const { user } = useAuth();
  const { pickText, formatNum, t, lang } = useI18n();
  const playerCtx = useOptionalPlayer();
  const customPlaylists = useCustomPlaylists();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [targetTrack, setTargetTrack] = useState<Track | null>(null);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedAccent, setSelectedAccent] = useState(PLAYLIST_ACCENTS[0]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [ownedCloudPlaylists, setOwnedCloudPlaylists] = useState<Playlist[]>([]);
  const [cloudMemberIds, setCloudMemberIds] = useState<Set<string>>(new Set());

  // Automatically restore & sync user custom playlists across reinstalls on mount / auth change
  useEffect(() => {
    void syncAndRestoreCustomPlaylists(Boolean(user));
  }, [user]);

  useEffect(() => {
    if (!targetTrack || !user) return;
    let active = true;
    void api
      .getPlaylists(true)
      .then((res) => {
        if (!active) return;
        setOwnedCloudPlaylists(res.playlists || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [targetTrack, user]);

  const cloudPlaylists = useMemo(
    () =>
      ownedCloudPlaylists.filter(
        (pl) => !customPlaylists.some((cp) => cp.cloudPlaylistId === pl.id),
      ),
    [ownedCloudPlaylists, customPlaylists],
  );

  const handleToggleCloudPlaylist = async (pl: Playlist) => {
    if (!targetTrack) return;
    void triggerHapticFeedback("selection");
    const isAdded = cloudMemberIds.has(pl.id);
    if (!isAdded && isDeviceLocalOnlyTrack(targetTrack)) {
      const res = await api.getPlaylist(pl.id).catch(() => null);
      adoptCloudPlaylistWithTrack(pl, res?.tracks || [], targetTrack);
      setFeedback(pickText(`Added to "${pl.title}"`, `به «${pl.titleFa || pl.title}» اضافه شد`));
      return;
    }
    try {
      if (isAdded) {
        await api.removeTrackFromPlaylist(pl.id, targetTrack.id);
        setCloudMemberIds((prev) => {
          const next = new Set(prev);
          next.delete(pl.id);
          return next;
        });
        setFeedback(pickText(`Removed from "${pl.title}"`, `از «${pl.titleFa || pl.title}» حذف شد`));
      } else {
        await api.addTrackToPlaylist(pl.id, targetTrack.id, targetTrack);
        setCloudMemberIds((prev) => new Set(prev).add(pl.id));
        setFeedback(pickText(`Added to "${pl.title}"`, `به «${pl.titleFa || pl.title}» اضافه شد`));
      }
    } catch {
      if (!isAdded) {
        // Offline or non-indexed downloaded track fallback: adopt cloud playlist locally so adding never silently fails
        const res = await api.getPlaylist(pl.id).catch(() => null);
        adoptCloudPlaylistWithTrack(pl, res?.tracks || [], targetTrack);
        setFeedback(pickText(`Added to "${pl.title}"`, `به «${pl.titleFa || pl.title}» اضافه شد`));
      } else {
        setFeedback(t("actionFailed"));
      }
    }
  };

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<Track>).detail;
      if (detail) {
        setTargetTrack(detail);
        setCreating(false);
        setNewTitle("");
        setSearchQuery("");
        setFeedback(null);
      }
    };
    window.addEventListener(OPEN_PLAYLIST_PICKER_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PLAYLIST_PICKER_EVENT, onOpen);
  }, []);

  const handleCloseComplete = useCallback(() => {
    setTargetTrack(null);
  }, []);

  const {
    sheetRef,
    backdropRef,
    requestClose,
    dragHandlers,
  } = useSmoothSheetMotion({
    reportClosing: false,
    isOpen: Boolean(targetTrack),
    onDismissComplete: handleCloseComplete,
    dialogRef,
  });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (targetTrack) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          try {
            dialog.setAttribute("open", "true");
          } catch {}
        }
      }
    } else if (dialog.open) {
      try {
        dialog.close();
      } catch {}
    }
  }, [targetTrack]);

  useEffect(() => {
    if (!targetTrack) return;
    return registerBackButtonHandler(() => {
      requestClose();
      return true;
    });
  }, [targetTrack, requestClose]);

  const trackTitle = targetTrack ? pickText(targetTrack.title, targetTrack.titleFa) : "";
  const trackArtist = targetTrack ? pickText(targetTrack.artistName, targetTrack.artistNameFa) : "";

  const totalPlaylistsCount = customPlaylists.length + cloudPlaylists.length;
  const normalizedSearch = searchQuery.trim().toLowerCase();

  const filteredCustomPlaylists = useMemo(() => {
    if (!normalizedSearch) return customPlaylists;
    return customPlaylists.filter((pl) => pl.title.toLowerCase().includes(normalizedSearch));
  }, [customPlaylists, normalizedSearch]);

  const filteredCloudPlaylists = useMemo(() => {
    if (!normalizedSearch) return cloudPlaylists;
    return cloudPlaylists.filter((pl) =>
      `${pl.title} ${pl.titleFa || ""}`.toLowerCase().includes(normalizedSearch),
    );
  }, [cloudPlaylists, normalizedSearch]);

  const handleTogglePlaylist = (playlistId: string, hasTrack: boolean, playlistTitle: string) => {
    if (!targetTrack) return;
    void triggerHapticFeedback("selection");
    if (hasTrack) {
      removeTrackFromCustomPlaylist(playlistId, targetTrack);
      setFeedback(pickText(`Removed from "${playlistTitle}"`, `از «${playlistTitle}» حذف شد`));
    } else {
      const res = addTrackToCustomPlaylist(playlistId, targetTrack);
      if (!res.saved) {
        setFeedback(pickText("Storage full — could not save playlist", "فضای ذخیره پر است — امکان ذخیره در پلی‌لیست نبود"));
      } else if (res.alreadyExists) {
        setFeedback(pickText(`Already in "${playlistTitle}"`, `این آهنگ از قبل در «${playlistTitle}» موجود است`));
      } else {
        setFeedback(pickText(`Added to "${playlistTitle}"`, `به «${playlistTitle}» اضافه شد`));
      }
    }
  };

  const handleCreateAndAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetTrack) return;
    const title = newTitle.trim();
    if (!title) return;
    void triggerHapticFeedback("tap");
    const created = createCustomPlaylist({
      title,
      accentColor: selectedAccent,
      initialTracks: [targetTrack],
    });
    setNewTitle("");
    setCreating(false);
    setFeedback(
      pickText(
        `Created "${created.title}" & added track`,
        `پلی‌لیست «${created.title}» ساخته و آهنگ اضافه شد`,
      ),
    );
  };

  const handleBackupFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const res = importCustomPlaylistsBackupJson(text);
      if (res.restoredCount > 0) {
        void triggerHapticFeedback("tap");
        setFeedback(
          pickText(
            `Restored ${res.restoredCount} playlists`,
            `${formatNum(res.restoredCount)} پلی‌لیست با موفقیت بازیابی شد`,
          ),
        );
      } else {
        setFeedback(pickText("No valid playlists found in file", "فایل بکاپ معتبری پیدا نشد"));
      }
    } catch {
      setFeedback(t("actionFailed"));
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="playlist-picker-title"
      data-custom-backdrop="true"
      className="sf-picker-dialog"
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => void handleBackupFileSelected(e)}
      />

      {targetTrack && (
        <div
          ref={backdropRef}
          data-sheet-backdrop="true"
          onClick={() => requestClose()}
          aria-hidden="true"
          className="sf-lg-sheet-backdrop fixed inset-0 bg-black/64"
        />
      )}

      {targetTrack && (
        <div
          ref={sheetRef}
          onClick={(e) => e.stopPropagation()}
          className="sf-picker-sheet sf-lg-sheet-surface relative overflow-hidden z-10 w-full max-w-md bg-white/97 dark:bg-[#141620]/97 backdrop-blur-sm text-[var(--sf-text)] rounded-t-[32px] sm:rounded-[28px] p-4 sm:p-5 pb-[max(2rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.1rem))] shadow-[0_20px_60px_rgba(0,0,0,0.52)] border-t border-x sm:border border-black/[0.08] dark:border-white/[0.12] space-y-3.5 max-h-[84dvh] flex flex-col"
        >
          {/* Drag Handle + Header (touch-none so 1:1 vertical drag never fights scroll) */}
          <div {...dragHandlers} className="touch-none select-none space-y-3 shrink-0">
            <div className="w-10 h-1 rounded-full bg-black/18 dark:bg-white/25 mx-auto -mt-0.5 sm:hidden shrink-0" />

            {/* Redesigned Track Preview Header */}
            <div className="flex items-center justify-between gap-3 rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.07] p-2.5 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-11 w-11 rounded-xl overflow-hidden bg-black/15 dark:bg-white/10 shrink-0 shadow-sm">
                <OptimizedTrackImage
                  src={targetTrack.coverUrl}
                  alt={trackTitle}
                  accentColor={targetTrack.accentColor || "#10b981"}
                  pageUrl={targetTrack.pageUrl}
                  trackId={targetTrack.id}
                  trackTitle={targetTrack.title}
                  artistName={targetTrack.artistName}
                  audioUri={targetTrack.audioUrl}
                  className="h-full w-full object-cover"
                />
              </div>
              <div className="min-w-0">
                <p id="playlist-picker-title" className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                  {pickText("Add to Playlist", "افزودن به پلی‌لیست")}
                </p>
                <p dir="auto" className="text-sm font-extrabold truncate text-[var(--sf-text)]">{trackTitle}</p>
                {trackArtist && (
                  <p dir="auto" className="text-[11px] text-[var(--sf-muted)] truncate">{trackArtist}</p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => requestClose()}
              aria-label={t("close")}
              className="sf-press h-10 w-10 min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center bg-black/[0.05] dark:bg-white/[0.08] text-[var(--sf-muted)] hover:text-[var(--sf-text)] cursor-pointer shrink-0"
            >
              <XIcon size={17} weight="bold" aria-hidden="true" />
            </button>
          </div>
          </div>

          {playerCtx && (
            <div className="grid grid-cols-3 gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  void triggerHapticFeedback("selection");
                  void playerCtx.startSongRadio(targetTrack);
                  setTargetTrack(null);
                }}
                className="sf-press flex items-center justify-center gap-1.5 rounded-xl bg-indigo-500/12 hover:bg-indigo-500/18 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20 px-2.5 py-2.5 min-h-[42px] text-[11px] font-bold cursor-pointer"
              >
                <BroadcastIcon size={15} weight="fill" aria-hidden="true" />
                <span className="truncate">{pickText("Song Radio", "رادیو آهنگ")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void triggerHapticFeedback("selection");
                  playerCtx.playNextInQueue(targetTrack);
                  setTargetTrack(null);
                }}
                className="sf-press flex items-center justify-center gap-1.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] hover:bg-black/[0.08] dark:hover:bg-white/[0.1] text-[var(--sf-text)] border border-black/[0.07] dark:border-white/[0.08] px-2.5 py-2.5 min-h-[42px] text-[11px] font-semibold cursor-pointer"
              >
                <QueueIcon size={15} weight="bold" aria-hidden="true" />
                <span className="truncate">{pickText("Play Next", "پخش بعدی")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void triggerHapticFeedback("selection");
                  playerCtx.addToQueue(targetTrack);
                  setTargetTrack(null);
                }}
                className="sf-press flex items-center justify-center gap-1.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] hover:bg-black/[0.08] dark:hover:bg-white/[0.1] text-[var(--sf-text)] border border-black/[0.07] dark:border-white/[0.08] px-2.5 py-2.5 min-h-[42px] text-[11px] font-semibold cursor-pointer"
              >
                <ListPlusIcon size={15} weight="bold" aria-hidden="true" />
                <span className="truncate">{pickText("Add Queue", "به صف")}</span>
              </button>
            </div>
          )}

          {/* Primary Actions Row */}
          {creating ? (
            <form
              onSubmit={handleCreateAndAdd}
              className="rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] border border-black/[0.07] dark:border-white/[0.09] p-3.5 space-y-3 shrink-0"
            >
              <input
                type="text"
                autoFocus
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder={pickText("Playlist name (e.g. Late Night Vibes)", "نام پلی‌لیست (مثلاً شب‌های آرام)")}
                className="w-full rounded-xl bg-white dark:bg-black/35 border border-black/[0.1] dark:border-white/12 px-3.5 py-2.5 text-sm text-[var(--sf-text)] placeholder:text-[var(--sf-muted)]/60 focus:outline-none focus:border-emerald-500"
                required
              />
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {PLAYLIST_ACCENTS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setSelectedAccent(c)}
                      aria-label={`Select accent ${c}`}
                      className={`h-6 w-6 rounded-full cursor-pointer transition-transform ${
                        selectedAccent === c
                          ? "scale-110 ring-2 ring-[var(--sf-text)] ring-offset-2 ring-offset-transparent"
                          : "opacity-75 hover:opacity-100"
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCreating(false)}
                    className="px-3 py-2 min-h-[36px] rounded-xl text-xs font-semibold text-[var(--sf-muted)] hover:text-[var(--sf-text)] cursor-pointer"
                  >
                    {pickText("Cancel", "لغو")}
                  </button>
                  <button
                    type="submit"
                    className="sf-press px-4 py-2 min-h-[36px] rounded-xl bg-slate-900 text-white dark:bg-white dark:text-slate-950 text-xs font-extrabold cursor-pointer"
                  >
                    {pickText("Create & Add", "ساخت و افزودن")}
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="sf-press flex-1 flex items-center justify-center gap-2 rounded-2xl py-2.5 px-4 min-h-[44px] bg-slate-900 text-white dark:bg-white dark:text-slate-950 font-extrabold text-sm cursor-pointer shadow-sm"
              >
                <PlusIcon size={17} weight="bold" aria-hidden="true" />
                <span>{pickText("New Playlist", "ساخت پلی‌لیست جدید")}</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={pickText("Restore backup JSON", "بازیابی فایل بکاپ پلی‌لیست‌ها")}
                aria-label={pickText("Restore backup JSON", "بازیابی فایل بکاپ پلی‌لیست‌ها")}
                className="sf-press inline-flex items-center justify-center gap-1.5 rounded-2xl px-3.5 min-h-[44px] bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.07] dark:border-white/[0.09] text-xs font-bold text-[var(--sf-text)] cursor-pointer shrink-0"
              >
                <UploadSimpleIcon size={16} weight="bold" aria-hidden="true" />
                <span className="hidden sm:inline">{pickText("Restore", "بازیابی")}</span>
              </button>
            </div>
          )}

          {/* Quick Search Filter for Large Playlist Collections */}
          {totalPlaylistsCount >= 4 && !creating && (
            <div className="relative shrink-0">
              <MagnifyingGlassIcon
                size={15}
                className="pointer-events-none absolute top-1/2 -translate-y-1/2 start-3.5 text-[var(--sf-muted)]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={pickText("Filter playlists...", "جستجو در پلی‌لیست‌ها...")}
                className="w-full rounded-xl bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.07] dark:border-white/[0.08] ps-9 pe-3.5 py-2 text-xs text-[var(--sf-text)] placeholder:text-[var(--sf-muted)]/70 focus:outline-none focus:border-emerald-500/60"
              />
            </div>
          )}

          {feedback && (
            <p
              role="status"
              className="text-xs font-bold text-emerald-600 dark:text-emerald-400 text-center bg-emerald-500/10 rounded-xl py-1.5 px-3 shrink-0"
            >
              {feedback}
            </p>
          )}

          {/* Existing User Custom Playlists List */}
          <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pe-0.5 overscroll-contain">
            {totalPlaylistsCount === 0 ? (
              <div className="py-8 px-4 text-center space-y-2 text-xs text-[var(--sf-muted)]">
                <p>
                  {pickText(
                    "You haven't created a playlist yet. Tap New Playlist above.",
                    "هنوز پلی‌لیستی نساخته‌اید. دکمه بالا را بزنید یا اگر قبلاً بکاپ داشتید بازیابی کنید.",
                  )}
                </p>
              </div>
            ) : filteredCustomPlaylists.length === 0 && filteredCloudPlaylists.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--sf-muted)]">
                {pickText("No matching playlists found.", "پلی‌لیستی با این نام پیدا نشد.")}
              </div>
            ) : (
              <>
                {filteredCustomPlaylists.map((pl) => {
                  const hasTrack = isTrackInCustomPlaylist(pl, targetTrack);
                  const coverUrls = pl.tracks
                    .map((tr) => tr.coverUrl)
                    .filter((u): u is string => Boolean(u && !u.startsWith("blob:")))
                    .slice(0, 4);
                  const totalSec = pl.tracks.reduce((sum, tr) => sum + (tr.durationSec || 0), 0);
                  const durLabel = formatPlaylistTotalDuration(totalSec, lang);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => handleTogglePlaylist(pl.id, hasTrack, pl.title)}
                      className={`sf-row-press w-full flex items-center justify-between gap-3 rounded-2xl p-2.5 min-h-[60px] text-start cursor-pointer border transition-colors ${
                        hasTrack
                          ? "bg-emerald-500/10 border-emerald-500/35"
                          : "bg-black/[0.025] dark:bg-white/[0.035] border-black/[0.05] dark:border-white/[0.07] hover:bg-black/[0.045] dark:hover:bg-white/[0.06]"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <PlaylistMosaic
                          coverUrls={coverUrls}
                          tracks={pl.tracks}
                          className="h-12 w-12 rounded-xl shrink-0 shadow-sm"
                        />
                        <div className="min-w-0">
                          <p dir="auto" className="font-bold text-sm truncate text-[var(--sf-text)]">{pl.title}</p>
                          <p className="text-xs text-[var(--sf-muted)] tabular-nums">
                            {formatNum(pl.tracks.length)} {t("tracksCount")}
                            {durLabel ? ` • ${durLabel}` : ""}
                          </p>
                        </div>
                      </div>

                      <span
                        className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 transition-transform ${
                          hasTrack
                            ? "bg-emerald-500 text-white scale-105"
                            : "border border-black/15 dark:border-white/20 text-transparent"
                        }`}
                      >
                        <CheckCircleIcon size={18} weight="fill" aria-hidden="true" />
                      </span>
                    </button>
                  );
                })}
                {filteredCloudPlaylists.map((pl) => {
                  const hasTrack = cloudMemberIds.has(pl.id);
                  const durLabel = pl.totalDurationSec ? formatPlaylistTotalDuration(pl.totalDurationSec, lang) : "";
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => void handleToggleCloudPlaylist(pl)}
                      className={`sf-row-press w-full flex items-center justify-between gap-3 rounded-2xl p-2.5 min-h-[60px] text-start cursor-pointer border transition-colors ${
                        hasTrack
                          ? "bg-emerald-500/10 border-emerald-500/35"
                          : "bg-black/[0.025] dark:bg-white/[0.035] border-black/[0.05] dark:border-white/[0.07] hover:bg-black/[0.045] dark:hover:bg-white/[0.06]"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <PlaylistMosaic
                          coverUrls={pl.coverUrls}
                          className="h-12 w-12 rounded-xl shrink-0 shadow-sm"
                        />
                        <div className="min-w-0">
                          <p className="font-bold text-sm truncate text-[var(--sf-text)]">
                            {pickText(pl.title, pl.titleFa)}
                          </p>
                          <p className="text-xs text-[var(--sf-muted)] tabular-nums">
                            {formatNum(pl.trackCount)} {t("tracksCount")}
                            {durLabel ? ` • ${durLabel}` : ""}
                          </p>
                        </div>
                      </div>

                      <span
                        className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 transition-transform ${
                          hasTrack
                            ? "bg-emerald-500 text-white scale-105"
                            : "border border-black/15 dark:border-white/20 text-transparent"
                        }`}
                      >
                        <CheckCircleIcon size={18} weight="fill" aria-hidden="true" />
                      </span>
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
