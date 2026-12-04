"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircleIcon,
  DownloadSimpleIcon,
  ImageIcon,
  ShareNetworkIcon,
  VideoCameraIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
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

export interface LyricShareStudioModalProps {
  open: boolean;
  onClose: () => void;
  track: Track;
  lyrics: LyricLine[];
  translatedLines?: string[];
  initialActiveIndex?: number;
}

const THEME_ITEMS: Array<{ id: StoryThemeId; labelFa: string; labelEn: string; swatch: string }> = [
  { id: "glass", labelFa: "شیشه‌ای", labelEn: "Glass", swatch: "from-indigo-500/70 to-slate-900" },
  { id: "midnight", labelFa: "نیمه‌شب", labelEn: "Midnight", swatch: "from-slate-800 to-black" },
  { id: "sunset", labelFa: "غروب", labelEn: "Sunset", swatch: "from-rose-500/80 to-amber-900" },
  { id: "minimal", labelFa: "مینیمال", labelEn: "Minimal", swatch: "from-slate-100 to-slate-300" },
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
      ? "bg-gradient-to-br from-slate-100 to-slate-200 text-slate-900 border-black/10"
      : theme === "sunset"
        ? "bg-gradient-to-br from-[#4a1430] via-[#2b1024] to-[#120914] text-white border-white/15"
        : theme === "midnight"
          ? "bg-gradient-to-br from-[#0f172a] via-[#090d1c] to-black text-white border-white/15"
          : "bg-gradient-to-br from-slate-900/95 via-indigo-950/90 to-black text-white border-white/20";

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
        className="sf-picker-sheet w-full max-w-[500px] max-h-[92dvh] overflow-y-auto overscroll-contain rounded-t-[28px] sm:rounded-[28px] bg-white/96 dark:bg-[#141418]/96 border border-black/[0.08] dark:border-white/[0.12] shadow-[0_24px_72px_rgba(0,0,0,0.52)] px-5 pt-4 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] text-[var(--sf-text)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-black/15 dark:bg-white/20 sm:hidden" />

        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="h-10 w-10 rounded-2xl bg-[var(--sf-accent)]/15 text-[var(--sf-accent)] flex items-center justify-center shrink-0">
              <VideoCameraIcon size={20} weight="duotone" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[16.5px] font-bold tracking-tight truncate">
                {isFa ? "ساخت استوری و ویدیو لیریک" : "Lyric Story & Video Studio"}
              </h2>
              <p className="text-[11.5px] text-[var(--sf-muted)] truncate">
                {isFa
                  ? "۱ تا ۴ خط را انتخاب کنید؛ خروجی عکس PNG یا ویدیو MP4 با صدا"
                  : "Pick 1–4 lines and export as PNG Story or synced MP4 video clip"}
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

        {/* Visual Story Card Preview */}
        <div
          className={`rounded-3xl border p-4 mb-4 shadow-lg transition-all ${previewCardClasses}`}
        >
          <div className="flex items-center gap-3 mb-3">
            {resolvedCover ? (
              <img
                src={resolvedCover}
                alt={track.title}
                className="h-12 w-12 rounded-xl object-cover shrink-0 shadow-md"
              />
            ) : (
              <div className="h-12 w-12 rounded-xl bg-white/15 shrink-0" />
            )}
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-bold truncate">{track.title}</div>
              <div className="text-[12px] opacity-75 truncate">{track.artistName}</div>
            </div>
            <span dir="ltr" className="text-[11px] font-mono opacity-75 shrink-0">
              {formatDuration(clipWindow.startMs / 1000)}–{formatDuration((clipWindow.startMs + clipWindow.durationMs) / 1000)}
            </span>
          </div>

          <div className="space-y-2 py-1">
            {selectedLines.length > 0 ? (
              selectedLines.map((line, i) => (
                <div
                  key={`${line.timeMs}-${i}`}
                  dir={hasRtlCharacters(line.text) ? "rtl" : "ltr"}
                  className="space-y-0.5"
                >
                  <p className="text-[14.5px] font-extrabold leading-snug">{line.text}</p>
                  {includeTranslation && line.translation?.trim() && (
                    <p
                      dir={hasRtlCharacters(line.translation) ? "rtl" : "ltr"}
                      className="text-[11.5px] opacity-75 leading-snug"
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
          <div className="mt-3 pt-2 border-t border-current/10 flex items-center justify-between text-[11px] font-bold opacity-80">
            <span>Soundify</span>
            <span>9:16 Story • {Math.round(clipWindow.durationMs / 1000)}s</span>
          </div>
        </div>

        {/* Theme Pills */}
        <div className="mb-3.5">
          <div className="text-[12px] font-semibold text-[var(--sf-muted)] mb-1.5">
            {isFa ? "تم کارت و ویدیو" : "Story Theme"}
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
                  className={`min-h-[42px] rounded-2xl px-2 py-1.5 text-[12px] font-semibold flex flex-col items-center justify-center gap-1 border transition-all cursor-pointer ${
                    active
                      ? "border-[var(--sf-accent)] bg-[var(--sf-accent)]/12 text-[var(--sf-text)] shadow-sm"
                      : "border-black/[0.08] dark:border-white/[0.1] bg-black/[0.03] dark:bg-white/[0.04] text-[var(--sf-muted)]"
                  }`}
                >
                  <span className={`h-3 w-7 rounded-full bg-gradient-to-r ${item.swatch} border border-white/20`} />
                  <span>{isFa ? item.labelFa : item.labelEn}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Duration & Audio Segment Controls */}
        <div className="rounded-2xl bg-black/[0.035] dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.08] p-3 mb-3.5 space-y-2.5">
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
              {isFa ? "تنظیم بازه زمانی شروع بخش انتخابی" : "Fine-tune clip start"}
            </span>
            <div dir="ltr" className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setOffsetAdjustMs((v) => v - 2000)}
                className="min-h-[34px] px-2.5 rounded-xl text-[11.5px] font-mono font-semibold bg-black/[0.06] dark:bg-white/[0.09] hover:bg-black/[0.1] dark:hover:bg-white/[0.14] cursor-pointer"
              >
                -2s
              </button>
              <span className="text-[11.5px] font-mono min-w-[44px] text-center">
                {formatDuration(clipWindow.startMs / 1000)}
              </span>
              <button
                type="button"
                onClick={() => setOffsetAdjustMs((v) => v + 2000)}
                className="min-h-[34px] px-2.5 rounded-xl text-[11.5px] font-mono font-semibold bg-black/[0.06] dark:bg-white/[0.09] hover:bg-black/[0.1] dark:hover:bg-white/[0.14] cursor-pointer"
              >
                +2s
              </button>
            </div>
          </div>

          {hasTranslations && (
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-black/[0.05] dark:border-white/[0.08]">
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
            <span>{isFa ? "انتخاب خطوط لیریک (حداکثر ۴ خط)" : "Select Lyric Lines (max 4)"}</span>
            <span>{selectedIndices.length}/4</span>
          </div>
          <div className="max-h-[170px] overflow-y-auto overscroll-contain space-y-1.5 pe-1">
            {lyrics.map((line, idx) => {
              const selected = selectedIndices.includes(idx);
              return (
                <button
                  key={`${idx}-${line.timeMs}`}
                  type="button"
                  onClick={() => toggleLineSelection(idx)}
                  className={`w-full text-start px-3 py-2 rounded-2xl text-[12.5px] flex items-center justify-between gap-2 border transition-all cursor-pointer ${
                    selected
                      ? "bg-[var(--sf-accent)]/15 border-[var(--sf-accent)]/60 text-[var(--sf-text)] font-semibold"
                      : "bg-black/[0.03] dark:bg-white/[0.04] border-transparent text-[var(--sf-muted)] hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                  }`}
                >
                  <span className="truncate flex-1" dir={hasRtlCharacters(line.text) ? "rtl" : "ltr"}>
                    {line.text}
                  </span>
                  <span dir="ltr" className="text-[10.5px] font-mono opacity-65 shrink-0">
                    {formatDuration(line.timeMs / 1000)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Progress / Error / Done */}
        {busyMode === "mp4" && (
          <div className="mb-3 rounded-2xl bg-[var(--sf-accent)]/10 border border-[var(--sf-accent)]/25 p-3">
            <div className="flex items-center justify-between text-[12px] font-semibold mb-1.5">
              <span>{isFa ? "در حال رندر ویدیو MP4 با صدا..." : "Rendering MP4 Video..."}</span>
              <span className="font-mono">{videoProgress}%</span>
            </div>
            <div className="h-2 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
              <div
                className="h-full bg-[var(--sf-accent)] transition-all duration-200"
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
                    ? "ویدیو لیریک با صدا در گالری (Movies/Soundify) ذخیره شد"
                    : "MP4 saved to Movies/Soundify"
                  : isFa
                    ? "کارت استوری در گالری (Pictures/Soundify) ذخیره شد"
                    : "Story Card saved to Pictures/Soundify"}
              </span>
            </div>
            {exportedResult.filePath && (
              <Button
                variant="filled"
                icon={<ShareNetworkIcon size={15} weight="bold" />}
                onClick={() => void handleShareResult()}
                className="shrink-0 !min-h-[38px] !px-3.5 text-xs"
              >
                {isFa ? "اشتراک" : "Share"}
              </Button>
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
                ? "کارت عکس PNG"
                : "PNG Story Card"}
          </Button>
          <Button
            variant="filled"
            tint="#4f46e5"
            disabled={!selectedLines.length || Boolean(busyMode)}
            icon={
              busyMode === "mp4" ? (
                <DownloadSimpleIcon size={17} weight="bold" />
              ) : (
                <VideoCameraIcon size={17} weight="bold" />
              )
            }
            onClick={() => void handleExportVideo()}
            className="w-full"
          >
            {busyMode === "mp4"
              ? `${videoProgress}%`
              : isFa
                ? "ویدیو MP4 با صدا"
                : "MP4 Lyric Video"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
