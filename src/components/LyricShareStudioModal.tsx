"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircleIcon,
  DownloadSimpleIcon,
  ImageIcon,
  PauseIcon,
  PlayIcon,
  ShareNetworkIcon,
  VideoCameraIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { useOptionalPlayer } from "@/context/PlayerContext";
import { api, getApiToken } from "@/lib/api";
import { isAndroidNative, registerBackButtonHandler } from "@/lib/androidBridge";
import { resolveLocalDeviceAudioUri } from "@/lib/downloadManager";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { formatDuration } from "@/lib/lrc";
import {
  computeClipWindowForLines,
  hasRtlCharacters,
  renderLyricStoryCardPng,
  type StoryLyricLineInput,
  type StoryThemeId,
} from "@/lib/lyricStoryRenderer";
import {
  exportNativeLyricVideo,
  getCachedLocalDeviceCoverDataUrl,
  saveNativeStoryImage,
  shareNativeMediaFile,
  subscribeLyricVideoProgress,
} from "@/lib/mediaExport";
import { getVerifiedPlayableStream } from "@/lib/verifiedStreamCache";
import type { LyricLine, Track } from "@/lib/types";
import { Button, GlassSegmented, Switch } from "./GlassControls";
import { OptimizedTrackImage } from "./OptimizedTrackImage";

export interface LyricShareStudioModalProps {
  open: boolean;
  onClose: () => void;
  track: Track;
  lyrics: LyricLine[];
  translatedLines?: string[];
  initialActiveIndex?: number;
}

const THEME_ITEMS: Array<{ id: StoryThemeId; labelFa: string; labelEn: string; swatch: string }> = [
  { id: "glass", labelFa: "شیشه‌ای", labelEn: "Glass", swatch: "from-zinc-500/75 to-zinc-900" },
  { id: "vibrant", labelFa: "پرنور", labelEn: "Vibrant", swatch: "from-neutral-600 to-zinc-950" },
  { id: "obsidian", labelFa: "تیره", labelEn: "Obsidian", swatch: "from-zinc-900 to-black" },
  { id: "minimal", labelFa: "مینیمال", labelEn: "Minimal", swatch: "from-zinc-100 to-zinc-300" },
];

export function LyricShareStudioModal(props: LyricShareStudioModalProps) {
  if (!props.open || typeof document === "undefined") return null;
  return <LyricShareStudioModalContent {...props} />;
}

function LyricShareStudioModalContent({
  onClose,
  track,
  lyrics,
  translatedLines = [],
  initialActiveIndex = 0,
}: LyricShareStudioModalProps) {
  const { lang, dir } = useI18n();
  const player = useOptionalPlayer();
  const isFa = lang === "fa";
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const [selectedIndices, setSelectedIndices] = useState<number[]>(() => {
    if (!lyrics.length) return [];
    const anchor = Math.max(0, Math.min(lyrics.length - 1, initialActiveIndex >= 0 ? initialActiveIndex : 0));
    const end = Math.min(lyrics.length, anchor + 3);
    const start = Math.max(0, end - 3);
    const init: number[] = [];
    for (let i = start; i < end; i++) init.push(i);
    return init;
  });
  const [theme, setTheme] = useState<StoryThemeId>("glass");
  const [clipSec, setClipSec] = useState<15 | 20 | 30>(15);
  const [offsetAdjustMs, setOffsetAdjustMs] = useState(0);
  const [includeTranslation, setIncludeTranslation] = useState(true);

  const [busyMode, setBusyMode] = useState<null | "png" | "mp4">(null);
  const [videoProgress, setVideoProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exportedResult, setExportedResult] = useState<{
    kind: "png" | "mp4";
    filePath?: string;
    dataUrl?: string;
    gallerySaved?: boolean;
  } | null>(null);

  const hasTranslations = useMemo(
    () => translatedLines.some((line) => Boolean(line && line.trim())),
    [translatedLines],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        try {
          dialog.setAttribute("open", "true");
        } catch {}
      }
    }
    return () => {
      if (dialog?.open) {
        try {
          dialog.close();
        } catch {}
      }
    };
  }, []);

  useEffect(() => {
    return registerBackButtonHandler(() => {
      onClose();
      return true;
    });
  }, [onClose]);

  useEffect(() => {
    if (busyMode !== "mp4") return;
    return subscribeLyricVideoProgress((ev) => {
      setVideoProgress(Math.max(0, Math.min(100, ev.progress)));
    });
  }, [busyMode]);

  const selectedLines: StoryLyricLineInput[] = useMemo(() => {
    const sorted = [...selectedIndices].sort((a, b) => a - b);
    const out: StoryLyricLineInput[] = [];
    for (const idx of sorted) {
      const line = lyrics[idx];
      if (!line) continue;
      const tr = includeTranslation && hasTranslations ? translatedLines[idx] : undefined;
      out.push({
        timeMs: line.timeMs,
        text: line.text,
        translation: tr,
      });
    }
    return out;
  }, [hasTranslations, includeTranslation, lyrics, selectedIndices, translatedLines]);

  const clipWindow = useMemo(() => {
    const base = computeClipWindowForLines(selectedLines, clipSec, track.durationSec);
    const shiftedStart = Math.max(0, base.startMs + offsetAdjustMs);
    const maxStart =
      track.durationSec > 0
        ? Math.max(0, Math.round(track.durationSec * 1000) - base.durationMs)
        : shiftedStart;
    return {
      startMs: Math.min(shiftedStart, maxStart),
      durationMs: base.durationMs,
    };
  }, [clipSec, offsetAdjustMs, selectedLines, track.durationSec]);

  const resolvedCover = useMemo(() => {
    return getCachedLocalDeviceCoverDataUrl(track.id) || track.coverUrl || undefined;
  }, [track.coverUrl, track.id]);

  const toggleLineSelection = useCallback((index: number) => {
    void triggerHapticFeedback("selection");
    setSelectedIndices((prev) => {
      if (prev.includes(index)) {
        if (prev.length <= 1) return prev;
        return prev.filter((i) => i !== index);
      }
      const next = [...prev, index].sort((a, b) => a - b);
      if (next.length > 4) {
        return next.slice(next.length - 4);
      }
      return next;
    });
  }, []);

  const handlePreviewAudioClip = useCallback(() => {
    if (!player || player.currentTrack?.id !== track.id) return;
    void triggerHapticFeedback("tap");
    if (player.isPlaying) {
      const currentPosMs = (player.getCurrentTime?.() ?? 0) * 1000;
      const withinClip =
        currentPosMs >= Math.max(0, clipWindow.startMs - 500) &&
        currentPosMs <= clipWindow.startMs + clipWindow.durationMs;
      if (withinClip) {
        player.togglePlay();
        return;
      }
    }
    player.seek(clipWindow.startMs / 1000);
    if (!player.isPlaying) {
      player.togglePlay();
    }
  }, [clipWindow.durationMs, clipWindow.startMs, player, track.id]);

  const resolveAudioSourceForVideo = useCallback(async (): Promise<string> => {
    const localUri = resolveLocalDeviceAudioUri(track);
    if (localUri) return localUri;
    if (track.audioUrl && (track.audioUrl.startsWith("file://") || track.audioUrl.startsWith("content://"))) {
      return track.audioUrl;
    }
    const cachedStream = getVerifiedPlayableStream(track.id);
    if (cachedStream?.url) return cachedStream.url;
    if (track.audioUrl) return track.audioUrl;
    try {
      const refreshed = await api.refreshStreamUrl(
        track.id,
        track.pageUrl,
        track.title,
        track.artistName,
      );
      if (refreshed?.streamUrl) return refreshed.streamUrl;
      if (refreshed?.audioUrl) return refreshed.audioUrl;
    } catch {}
    return "";
  }, [track]);

  const handleExportPng = useCallback(async () => {
    if (!selectedLines.length || busyMode) return;
    void triggerHapticFeedback("tap");
    setBusyMode("png");
    setErrorMsg(null);
    setExportedResult(null);
    try {
      const dataUrl = await renderLyricStoryCardPng({
        title: track.title,
        artist: track.artistName,
        coverUrl: resolvedCover,
        theme,
        lines: selectedLines,
        includeTranslation: includeTranslation && hasTranslations,
      });

      if (isAndroidNative()) {
        const cleanTitle = (track.title || "Soundify").replace(/[^\w\s-]/g, "").trim() || "Story";
        const saved = await saveNativeStoryImage(dataUrl, `Soundify_${cleanTitle}_${Date.now()}.png`);
        setExportedResult({
          kind: "png",
          filePath: saved.filePath,
          dataUrl,
          gallerySaved: Boolean(saved.contentUri),
        });
        void triggerHapticFeedback("downloadComplete");
      } else {
        const a = document.createElement("a");
        a.href = dataUrl;
        a.download = `${track.title || "soundify"}-story.png`;
        a.click();
        setExportedResult({ kind: "png", dataUrl, gallerySaved: true });
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : isFa ? "خطا در ساخت کارت استوری" : "Failed to export image");
    } finally {
      setBusyMode(null);
    }
  }, [
    busyMode,
    hasTranslations,
    includeTranslation,
    isFa,
    resolvedCover,
    selectedLines,
    theme,
    track.artistName,
    track.title,
  ]);

  const handleExportVideo = useCallback(async () => {
    if (!selectedLines.length || busyMode) return;
    void triggerHapticFeedback("tap");
    if (!isAndroidNative()) {
      setErrorMsg(
        isFa
          ? "ساخت ویدیو MP4 با صدا روی اپلیکیشن اندروید پشتیبانی می‌شود. می‌توانید از کارت عکس PNG استفاده کنید."
          : "MP4 video export uses native Android MediaCodec hardware encoding. Use PNG Story Card on web.",
      );
      return;
    }
    setBusyMode("mp4");
    setVideoProgress(5);
    setErrorMsg(null);
    setExportedResult(null);
    try {
      const audioUrl = await resolveAudioSourceForVideo();
      const coverBase64 = resolvedCover?.startsWith("data:") ? resolvedCover : undefined;
      const coverHttp = resolvedCover && !resolvedCover.startsWith("data:") ? resolvedCover : undefined;

      const res = await exportNativeLyricVideo({
        trackId: track.id,
        audioUrl,
        coverUrl: coverHttp,
        coverBase64,
        authToken: getApiToken() || undefined,
        title: track.title || "Soundify",
        artist: track.artistName || "",
        startMs: clipWindow.startMs,
        durationMs: clipWindow.durationMs,
        theme,
        lyrics: selectedLines,
        saveToGallery: true,
      });

      if (!res.success || !res.filePath) {
        throw new Error(isFa ? "ساخت ویدیو با خطا مواجه شد" : "Video export failed");
      }
      setVideoProgress(100);
      setExportedResult({
        kind: "mp4",
        filePath: res.filePath,
        gallerySaved: res.gallerySaved,
      });
      void triggerHapticFeedback("downloadComplete");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : isFa ? "خطا در رندر ویدیو MP4" : "Failed to render MP4 video");
    } finally {
      setBusyMode(null);
    }
  }, [
    busyMode,
    clipWindow.durationMs,
    clipWindow.startMs,
    isFa,
    resolveAudioSourceForVideo,
    resolvedCover,
    selectedLines,
    theme,
    track.artistName,
    track.id,
    track.title,
  ]);

  const handleShareResult = useCallback(async () => {
    if (!exportedResult) return;
    void triggerHapticFeedback("tap");
    if (exportedResult.filePath && isAndroidNative()) {
      await shareNativeMediaFile(
        exportedResult.filePath,
        exportedResult.kind === "mp4" ? "video/mp4" : "image/png",
        `${track.title} — ${track.artistName}`,
      );
    }
  }, [exportedResult, track.artistName, track.title]);

  const previewCardClasses =
    theme === "minimal"
      ? "bg-gradient-to-b from-zinc-50 to-zinc-100 text-zinc-950 border-black/10"
      : theme === "obsidian"
        ? "bg-[#09090d] text-white border-white/14"
        : theme === "vibrant"
          ? "bg-gradient-to-br from-zinc-800 via-zinc-900 to-black text-white border-white/18"
          : "bg-gradient-to-b from-zinc-900/94 via-[#101015]/95 to-black text-white border-white/18";

  const isMinimalTheme = theme === "minimal";
  const canPreviewClip = Boolean(player && player.currentTrack?.id === track.id);

  return (
    <dialog
      ref={dialogRef}
      dir={dir}
      className="sf-picker-dialog"
      aria-label={isFa ? "استودیو استوری و ویدیو لیریک" : "Lyric Story & Video Studio"}
      onCancel={(e) => {
        e.preventDefault();
        if (!busyMode) onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && !busyMode) onClose();
      }}
    >
      <div
        className="sf-picker-sheet w-full max-w-[500px] max-h-[92dvh] overflow-y-auto overscroll-contain rounded-t-[28px] sm:rounded-[28px] bg-white/96 dark:bg-[#121215]/96 border border-black/[0.08] dark:border-white/[0.12] shadow-[0_24px_72px_rgba(0,0,0,0.52)] px-5 pt-4 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] text-[var(--sf-text)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-black/15 dark:bg-white/20 sm:hidden" />

        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="h-10 w-10 rounded-2xl bg-black/[0.06] dark:bg-white/[0.1] border border-black/[0.06] dark:border-white/[0.1] text-[var(--sf-text)] flex items-center justify-center shrink-0">
              <VideoCameraIcon size={19} weight="bold" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[16.5px] font-bold tracking-tight truncate">
                {isFa ? "استودیو استوری و ویدیو لیریک" : "Lyric Story & Video"}
              </h2>
              <p className="text-[11.5px] text-[var(--sf-muted)] truncate">
                {isFa
                  ? "۱ تا ۴ خط انتخاب کنید • خروجی PNG یا MP4"
                  : "Pick 1–4 lines • PNG Story or MP4 Video"}
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            icon={<XIcon size={18} weight="bold" />}
            disabled={Boolean(busyMode)}
            onClick={onClose}
            aria-label={isFa ? "بستن" : "Close"}
          />
        </div>

        {/* Apple Editorial Tight-Hugged Card Preview */}
        <div
          className={`relative overflow-hidden rounded-[24px] border p-4 mb-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_12px_32px_rgba(0,0,0,0.28)] transition-all ${previewCardClasses}`}
        >
          {theme !== "minimal" && theme !== "obsidian" && track.accentColor && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-16 -end-16 h-48 w-48 rounded-full opacity-35 blur-3xl"
              style={{ backgroundColor: track.accentColor }}
            />
          )}

          <div className="relative z-10 flex items-center gap-3 mb-3.5">
            <div className="h-12 w-12 rounded-[14px] overflow-hidden shrink-0 shadow-md border border-white/15">
              <OptimizedTrackImage
                src={resolvedCover}
                trackId={track.id}
                trackTitle={track.title}
                artistName={track.artistName}
                accentColor={track.accentColor}
                alt={track.title}
                className="h-full w-full object-cover"
              />
            </div>
            <div className="min-w-0 flex-1" dir="auto">
              <div className="text-[14px] font-bold tracking-tight truncate">{track.title}</div>
              <div className="text-[12px] opacity-70 truncate">{track.artistName}</div>
            </div>
            {canPreviewClip && (
              <button
                type="button"
                onClick={handlePreviewAudioClip}
                aria-label={isFa ? "پخش آزمایشی بخش انتخاب‌شده" : "Preview selected audio segment"}
                className={`min-h-[34px] px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold border transition-all cursor-pointer shrink-0 ${
                  isMinimalTheme
                    ? "bg-black/[0.06] hover:bg-black/[0.1] border-black/10 text-zinc-900"
                    : "bg-white/12 hover:bg-white/20 border-white/18 text-white"
                }`}
              >
                {player?.isPlaying ? <PauseIcon size={12} weight="fill" /> : <PlayIcon size={12} weight="fill" />}
                <span>{isFa ? "تست صدا" : "Preview"}</span>
              </button>
            )}
          </div>

          <div className="relative z-10 space-y-2 py-1">
            {selectedLines.length > 0 ? (
              selectedLines.map((line, i) => (
                <div
                  key={`${line.timeMs}-${i}`}
                  dir={hasRtlCharacters(line.text) ? "rtl" : "ltr"}
                  className="space-y-0.5"
                >
                  <p className="text-[15px] font-black leading-[1.45]">{line.text}</p>
                  {includeTranslation && line.translation?.trim() && (
                    <p
                      dir={hasRtlCharacters(line.translation) ? "rtl" : "ltr"}
                      className="text-[11.5px] opacity-70 leading-snug"
                    >
                      {line.translation}
                    </p>
                  )}
                </div>
              ))
            ) : (
              <p className="text-xs opacity-70 text-center py-2">
                {isFa ? "حداقل یک خط از متن را انتخاب کنید" : "Select at least 1 lyric line"}
              </p>
            )}
          </div>

          <div
            className={`relative z-10 mt-3.5 pt-2.5 border-t flex items-center justify-between text-[11px] font-semibold opacity-75 ${
              isMinimalTheme ? "border-black/10" : "border-white/12"
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <img
                src={isMinimalTheme ? "/images/logo-icon.png" : "/images/logo-icon-white.png"}
                alt=""
                aria-hidden="true"
                className="h-3.5 w-3.5 rounded-sm object-contain"
              />
              <span>Soundify</span>
            </span>
            <span dir="ltr" className="font-mono tabular-nums">
              {formatDuration(clipWindow.startMs / 1000)}–{formatDuration((clipWindow.startMs + clipWindow.durationMs) / 1000)} • 9:16
            </span>
          </div>
        </div>

        {/* Theme Pills */}
        <div className="mb-3.5">
          <div className="text-[12px] font-semibold text-[var(--sf-muted)] mb-1.5">
            {isFa ? "استایل کارت و ویدیو" : "Card & Video Style"}
          </div>
          <div className="grid grid-cols-4 gap-2">
            {THEME_ITEMS.map((item) => {
              const active = theme === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    void triggerHapticFeedback("selection");
                    setTheme(item.id);
                  }}
                  className={`min-h-[44px] rounded-2xl px-2 py-1.5 text-[12px] font-semibold flex flex-col items-center justify-center gap-1 border transition-all cursor-pointer ${
                    active
                      ? "border-slate-950 dark:border-white bg-black/[0.07] dark:bg-white/[0.14] text-[var(--sf-text)] shadow-sm"
                      : "border-black/[0.08] dark:border-white/[0.1] bg-black/[0.025] dark:bg-white/[0.035] text-[var(--sf-muted)]"
                  }`}
                >
                  <span className={`h-2.5 w-7 rounded-full bg-gradient-to-r ${item.swatch} border border-black/10 dark:border-white/25`} />
                  <span>{isFa ? item.labelFa : item.labelEn}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Duration & Audio Segment Controls */}
        <div className="rounded-2xl bg-black/[0.035] dark:bg-white/[0.045] border border-black/[0.06] dark:border-white/[0.09] p-3 mb-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold">
              {isFa ? "مدت برش صوت و ویدیو" : "Clip Duration"}
            </span>
            <GlassSegmented
              aria-label={isFa ? "مدت ویدیو" : "Clip duration"}
              size="xs"
              value={String(clipSec)}
              onValueChange={(v) => setClipSec(Number(v) as 15 | 20 | 30)}
              items={[
                { value: "15", label: "15s" },
                { value: "20", label: "20s" },
                { value: "30", label: "30s" },
              ]}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-[var(--sf-muted)]">
              {isFa ? "تنظیم نقطه شروع برش" : "Clip Start Cue"}
            </span>
            <div dir="ltr" className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setOffsetAdjustMs((v) => v - 1000)}
                className="min-h-[36px] min-w-[40px] px-2.5 rounded-xl text-[11.5px] font-mono font-semibold bg-black/[0.06] dark:bg-white/[0.09] hover:bg-black/[0.1] dark:hover:bg-white/[0.15] cursor-pointer"
              >
                -1s
              </button>
              <span className="text-[11.5px] font-mono tabular-nums min-w-[44px] text-center font-semibold">
                {formatDuration(clipWindow.startMs / 1000)}
              </span>
              <button
                type="button"
                onClick={() => setOffsetAdjustMs((v) => v + 1000)}
                className="min-h-[36px] min-w-[40px] px-2.5 rounded-xl text-[11.5px] font-mono font-semibold bg-black/[0.06] dark:bg-white/[0.09] hover:bg-black/[0.1] dark:hover:bg-white/[0.15] cursor-pointer"
              >
                +1s
              </button>
            </div>
          </div>

          {hasTranslations && (
            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-black/[0.06] dark:border-white/[0.08]">
              <span className="text-[12.5px] font-semibold">
                {isFa ? "نمایش زیرنویس ترجمه در استوری" : "Include Translation Subtitle"}
              </span>
              <Switch
                aria-label={isFa ? "نمایش زیرنویس ترجمه" : "Include translation"}
                checked={includeTranslation}
                onCheckedChange={setIncludeTranslation}
              />
            </div>
          )}
        </div>

        {/* Lyric Line Picker */}
        <div className="mb-4">
          <div className="flex items-center justify-between text-[12px] font-semibold text-[var(--sf-muted)] mb-1.5">
            <span>{isFa ? "انتخاب خطوط لیریک (۱ تا ۴ خط)" : "Select Lyric Lines (1–4)"}</span>
            <span dir="ltr" className="font-mono tabular-nums">{selectedIndices.length}/4</span>
          </div>
          <div className="max-h-[168px] overflow-y-auto overscroll-contain space-y-1.5 pe-1">
            {lyrics.map((line, idx) => {
              const selected = selectedIndices.includes(idx);
              return (
                <button
                  key={`${idx}-${line.timeMs}`}
                  type="button"
                  onClick={() => toggleLineSelection(idx)}
                  className={`w-full min-h-[42px] text-start px-3 py-2 rounded-2xl text-[12.5px] flex items-center justify-between gap-2 border transition-all cursor-pointer ${
                    selected
                      ? "bg-slate-950 text-white border-slate-950 dark:bg-white dark:text-slate-950 dark:border-white font-bold shadow-sm"
                      : "bg-black/[0.03] dark:bg-white/[0.04] border-transparent text-[var(--sf-muted)] hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                  }`}
                >
                  <span className="truncate flex-1" dir={hasRtlCharacters(line.text) ? "rtl" : "ltr"}>
                    {line.text}
                  </span>
                  <span dir="ltr" className={`text-[10.5px] font-mono tabular-nums shrink-0 ${selected ? "opacity-80" : "opacity-65"}`}>
                    {formatDuration(line.timeMs / 1000)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Progress / Error / Done */}
        {busyMode === "mp4" && (
          <div className="mb-3 rounded-2xl bg-black/[0.04] dark:bg-white/[0.07] border border-black/[0.08] dark:border-white/[0.12] p-3">
            <div className="flex items-center justify-between text-[12px] font-semibold mb-1.5">
              <span>{isFa ? "در حال رندر ویدیو MP4 با صدا..." : "Rendering Synced MP4 Video..."}</span>
              <span className="font-mono tabular-nums">{videoProgress}%</span>
            </div>
            <div className="h-2 rounded-full bg-black/10 dark:bg-white/12 overflow-hidden">
              <div
                className="h-full bg-slate-950 dark:bg-white transition-all duration-200 rounded-full"
                style={{ width: `${Math.max(4, videoProgress)}%` }}
              />
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="mb-3 rounded-2xl bg-rose-500/12 border border-rose-500/30 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        {exportedResult && (
          <div className="mb-3 rounded-2xl bg-emerald-500/12 border border-emerald-500/30 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-emerald-700 dark:text-emerald-300 min-w-0">
              <CheckCircleIcon size={18} weight="fill" className="shrink-0" />
              <span className="truncate">
                {exportedResult.kind === "mp4"
                  ? isFa
                    ? "ویدیو لیریک در گالری (Movies/Soundify) ذخیره شد"
                    : "MP4 saved to Movies/Soundify"
                  : isFa
                    ? "کارت استوری در گالری (Pictures/Soundify) ذخیره شد"
                    : "Story Card saved to Pictures/Soundify"}
              </span>
            </div>
            {exportedResult.filePath && (
              <button
                type="button"
                onClick={() => void handleShareResult()}
                className="sf-btn sf-btn-filled min-h-[36px] px-3.5 rounded-full inline-flex items-center gap-1.5 text-xs font-semibold bg-slate-950 text-white dark:bg-white dark:text-slate-950 cursor-pointer shrink-0 active:scale-[0.96]"
              >
                <ShareNetworkIcon size={14} weight="bold" aria-hidden="true" />
                <span>{isFa ? "اشتراک" : "Share"}</span>
              </button>
            )}
          </div>
        )}

        {/* Export Action Buttons */}
        <div className="grid grid-cols-2 gap-2.5">
          <Button
            variant="glass"
            disabled={!selectedLines.length || Boolean(busyMode)}
            icon={<ImageIcon size={17} weight="bold" />}
            onClick={() => void handleExportPng()}
            className="w-full"
          >
            {busyMode === "png"
              ? isFa
                ? "در حال ساخت..."
                : "Creating..."
              : isFa
                ? "کارت PNG"
                : "PNG Story"}
          </Button>
          <button
            type="button"
            disabled={!selectedLines.length || Boolean(busyMode)}
            onClick={() => void handleExportVideo()}
            className="sf-btn sf-btn-filled w-full min-h-[44px] px-4 py-2 rounded-full inline-flex items-center justify-center gap-2 text-sm font-semibold bg-slate-950 text-white dark:bg-white dark:text-slate-950 shadow-[0_6px_18px_rgba(0,0,0,0.22)] hover:opacity-92 active:scale-[0.96] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busyMode === "mp4" ? (
              <DownloadSimpleIcon size={17} weight="bold" aria-hidden="true" />
            ) : (
              <VideoCameraIcon size={17} weight="bold" aria-hidden="true" />
            )}
            <span className="truncate">
              {busyMode === "mp4"
                ? `${videoProgress}%`
                : isFa
                  ? "ویدیو MP4"
                  : "MP4 Video"}
            </span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
