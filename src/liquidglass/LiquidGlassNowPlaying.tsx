"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  ArrowsClockwiseIcon,
  ArrowsInSimpleIcon,
  ArrowsOutSimpleIcon,
  BroadcastIcon,
  CaretDownIcon,
  CaretLeftIcon,
  CaretRightIcon,
  ChatCircleTextIcon,
  CheckIcon,
  DotsThreeIcon,
  DownloadSimpleIcon,
  FadersIcon,
  GaugeIcon,
  GlobeHemisphereWestIcon,
  HeartIcon,
  InfinityIcon,
  InfoIcon,
  ListDashesIcon,
  ListPlusIcon,
  MagnifyingGlassIcon,
  MinusIcon,
  MoonStarsIcon,
  MusicNoteSimpleIcon,
  PlusIcon,
  QueueIcon,
  QuotesIcon,
  RepeatIcon,
  RepeatOnceIcon,
  ShareNetworkIcon,
  ShuffleIcon,
  SpeakerHighIcon,
  SpeakerLowIcon,
  SpeakerSlashIcon,
  SparkleIcon,
  SunIcon,
  UserIcon,
  VideoCameraIcon,
  XIcon,
} from "@phosphor-icons/react";
import { setKeepScreenOn } from "@/lib/androidBridge";
import { openAudioEffectsSheet } from "@/lib/audioEffects";
import { ExplicitBadge } from "@/components/ExplicitBadge";
import { GlassSegmented } from "@/components/GlassControls";
import { MotionCoverOverlay } from "@/components/MotionCoverOverlay";
import { OptimizedTrackImage } from "@/components/OptimizedTrackImage";
import { openPlaylistPicker } from "@/components/PlaylistPickerSheet";

const LyricsPanel = dynamic(
  () => import("@/components/LyricsPanel").then((m) => m.LyricsPanel),
  { ssr: false },
);
import { useAuth } from "@/context/AuthContext";
import { useDeviceSync } from "@/context/DeviceSyncContext";
import { useI18n } from "@/context/I18nContext";
import { usePlayer, usePlayerProgress } from "@/context/PlayerContext";
import { api, getTrackDetailHref, getTrackShareUrl, isExternalTrack } from "@/lib/api";
import { splitTrackArtists } from "@/lib/artistResolver";
import {
  buildPaletteFromHex,
  extractCoverPalette,
  getCachedCoverPaletteSync,
  getNeutralCoverPalette,
  withPaletteAlpha,
  type CoverPalette,
} from "@/lib/coverPalette";
import { getCustomPlaylists } from "@/lib/customPlaylists";
import { cancelTrackDownload, startTrackDownload, useTrackDownload } from "@/lib/downloadManager";
import { detectTrackExplicit } from "@/lib/explicitContent";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import { formatDuration } from "@/lib/lrc";
import {
  getCachedCoverBlobUrl,
  getDownloadedCoverBlobUrl,
  isTrackDownloaded,
} from "@/lib/offlineAudioStorage";
import { setAutoMixEnabled, useAutoMixEnabled } from "@/lib/smartAutoMix";
import {
  calculateElasticDrag,
  calculateVelocity,
  resolveSwipeAction,
} from "@/lib/touchGestures";
import type { Track } from "@/lib/types";
import { openNewUiArtistProfile } from "./artistNavigation";
import { useAudioOutputDevice } from "./audioOutputHook";
import {
  LiquidGlassOutputGlyph,
  LiquidGlassPlayPauseGlyph,
  LiquidGlassSkipGlyph,
  LiquidGlassTransportButton,
} from "./LiquidGlassGlyphs";
import { LG_MOTION, dampingFromRatio, sheetSpringFrames, stepSpring, usePrefersReducedMotion } from "./motion";
import {
  cancelSleepTimer,
  setSleepTimerFadeOut,
  startSleepTimerAfterCurrentSong,
  startSleepTimerMinutes,
  useSleepTimer,
} from "./sleepTimer";
import { computeBestPartSeconds } from "./bestPart";
import {
  consumeMiniPlayerPillOrigin,
  getMiniPlayerPillRect,
} from "./playerTransitionOrigin";

const DESKTOP_MEDIA_QUERY = "(min-width: 900px)";
const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5];
const PLAYER_THEME_STORAGE_KEY = "soundify_player_theme_v1";
const PANEL_STAGE_DELAY_MS = 110;

type PlayerThemeMode = "glassy" | "simple";

function readInitialPlayerTheme(): PlayerThemeMode {
  if (typeof window === "undefined") return "glassy";
  try {
    return window.localStorage.getItem(PLAYER_THEME_STORAGE_KEY) === "simple" ? "simple" : "glassy";
  } catch {
    return "glassy";
  }
}

const GENERIC_PROVIDER_ALBUMS = new Set([
  "soundcloud",
  "soundcloud stream",
  "soundcloud track",
  "youtube",
  "youtube audio",
  "youtube music",
  "youtube stream",
  "spotify",
  "spotify stream",
  "spotify track",
  "external track",
  "soundify",
  "soundify offline",
  "offline",
  "single",
  "singles",
  "آفلاین ساندیفای",
  "ساندکلود",
  "یوتیوب",
  "یوتیوب موزیک",
  "اسپاتیفای",
  "آهنگ یوتیوب",
]);

const PORTAL_ARCHIVE_ALBUM_REGEX =
  /(?:موزیک[\s\u200c_-]*فا|musics?[\s_-]*fa|گلسار[\s\u200c_-]*موزیک|نکس[\s\u200c_-]*وان|رز[\s\u200c_-]*موزیک|تابا[\s\u200c_-]*موزیک|آپ[\s\u200c_-]*موزیک|پاپ[\s\u200c_-]*موزیک|golsarmusic|nex1music|rozmusic|tabamusic|upmusics|popmusic|ahangha|آرشیو\s*(?:موزیک|موسیقی))/i;

const RTL_SCRIPT_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function detectTextDir(text: string | undefined | null): "rtl" | "ltr" {
  return text && RTL_SCRIPT_REGEX.test(text) ? "rtl" : "ltr";
}

function isGenuineAlbumLabel(albumText: string | undefined | null): boolean {
  const clean = (albumText || "").trim().toLowerCase();
  if (!clean) return false;
  if (GENERIC_PROVIDER_ALBUMS.has(clean)) return false;
  return !PORTAL_ARCHIVE_ALBUM_REGEX.test(clean);
}

function formatRemainingTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function subscribeDesktopViewport(onStoreChange: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia(DESKTOP_MEDIA_QUERY);
  mq.addEventListener?.("change", onStoreChange);
  return () => mq.removeEventListener?.("change", onStoreChange);
}

function getDesktopViewportSnapshot() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function useIsDesktopViewport() {
  return useSyncExternalStore(subscribeDesktopViewport, getDesktopViewportSnapshot, () => true);
}

function LiquidGlassPillScrubber({
  defaultDuration,
  statusLabel,
  isCrossfading = false,
  onScrubbingChange,
}: {
  defaultDuration: number;
  statusLabel?: string | null;
  isCrossfading?: boolean;
  onScrubbingChange?: (active: boolean) => void;
}) {
  const { seek } = usePlayer();
  const { currentTime, duration } = usePlayerProgress();
  const hasDefaultRealDur =
    Number.isFinite(defaultDuration) && defaultDuration >= 60 && Math.abs(defaultDuration - 210) > 1;
  const rawDuration =
    Number.isFinite(duration) && duration > 0
      ? hasDefaultRealDur && duration < defaultDuration * 0.72
        ? defaultDuration
        : duration
      : Number.isFinite(defaultDuration) && defaultDuration > 0
        ? defaultDuration
        : 0;
  const hasValidDuration = rawDuration > 0;
  const safeDuration = hasValidDuration ? rawDuration : 1;
  const [scrubVal, setScrubVal] = useState<number | null>(null);
  const [isDraggingUI, setIsDraggingUI] = useState(false);
  const [showTotalDuration, setShowTotalDuration] = useState(false);
  const isPointerDraggingRef = useRef(false);
  const scrubValRef = useRef<number | null>(null);
  const commitHoldRef = useRef<{ targetSec: number; untilMs: number } | null>(null);

  useEffect(() => {
    const hold = commitHoldRef.current;
    if (!hold) return;
    if (Date.now() >= hold.untilMs || Math.abs(currentTime - hold.targetSec) <= 2.0) {
      commitHoldRef.current = null;
      if (!isPointerDraggingRef.current) {
        setScrubVal(null);
        setIsDraggingUI(false);
      }
    }
  }, [currentTime]);

  useEffect(() => {
    if (scrubVal === null) return;
    const endScrub = () => {
      if (isPointerDraggingRef.current) {
        isPointerDraggingRef.current = false;
        setIsDraggingUI(false);
        const committed = scrubValRef.current;
        scrubValRef.current = null;
        if (committed !== null && Number.isFinite(committed) && hasValidDuration) {
          commitHoldRef.current = { targetSec: committed, untilMs: Date.now() + 2500 };
          seek(committed);
        } else {
          setScrubVal(null);
        }
        onScrubbingChange?.(false);
      }
    };
    window.addEventListener("pointerup", endScrub);
    window.addEventListener("pointercancel", endScrub);
    return () => {
      window.removeEventListener("pointerup", endScrub);
      window.removeEventListener("pointercancel", endScrub);
    };
  }, [scrubVal, hasValidDuration, onScrubbingChange, seek]);

  const activeTime = hasValidDuration
    ? Math.min(safeDuration, Math.max(0, scrubVal !== null ? scrubVal : currentTime))
    : Math.max(0, currentTime);
  const remaining = hasValidDuration ? Math.max(0, safeDuration - activeTime) : 0;
  const ratio = hasValidDuration ? Math.max(0, Math.min(1, activeTime / safeDuration)) : 0;
  const isScrubbing = scrubVal !== null && isDraggingUI;

  return (
    <div dir="ltr" className="w-full space-y-1.5 select-none" data-prevent-sheet-drag="true">
      <div className="relative flex items-center h-6">
        <div
          className={`relative w-full rounded-full overflow-hidden transition-[height,background-color,box-shadow] duration-200 ease-out ${
            isCrossfading && !isScrubbing
              ? "h-[8px] bg-white/18 shadow-[0_0_16px_rgba(52,211,153,0.28)]"
              : isScrubbing
                ? "h-[11px] bg-white/25"
                : "h-[6px] bg-white/22"
          }`}
        >
          {isCrossfading && !isScrubbing ? (
            <>
              <div className="sf-lg-automix-bar absolute inset-0 rounded-full" />
              <div className="sf-lg-automix-sheen absolute inset-0 rounded-full" />
            </>
          ) : (
            <div
              className="h-full w-full bg-white/92 rounded-full origin-left transition-transform duration-75"
              style={{ transform: `scaleX(${ratio})` }}
            />
          )}
        </div>
        <input
          type="range"
          aria-label="Seek track position"
          min={0}
          max={safeDuration}
          step={0.25}
          disabled={!hasValidDuration}
          value={hasValidDuration ? activeTime : 0}
          onPointerDown={(e) => {
            e.stopPropagation();
            if (!hasValidDuration) return;
            isPointerDraggingRef.current = true;
            scrubValRef.current = activeTime;
            setIsDraggingUI(true);
            setScrubVal(activeTime);
            onScrubbingChange?.(true);
          }}
          onInput={(e) => {
            if (!hasValidDuration) return;
            const next = parseFloat((e.target as HTMLInputElement).value);
            if (!Number.isFinite(next)) return;
            scrubValRef.current = next;
            setScrubVal(next);
            if (!isPointerDraggingRef.current) {
              commitHoldRef.current = { targetSec: next, untilMs: Date.now() + 2500 };
              seek(next);
            }
          }}
          onChange={(e) => {
            if (!hasValidDuration) return;
            const next = parseFloat(e.target.value);
            if (!Number.isFinite(next)) return;
            scrubValRef.current = next;
            setScrubVal(next);
            if (!isPointerDraggingRef.current) {
              commitHoldRef.current = { targetSec: next, untilMs: Date.now() + 2500 };
              seek(next);
            }
          }}
          onPointerUp={(e) => {
            if (!isPointerDraggingRef.current) return;
            isPointerDraggingRef.current = false;
            setIsDraggingUI(false);
            const finalVal = parseFloat(e.currentTarget.value);
            const committed = Number.isFinite(finalVal) ? finalVal : scrubValRef.current;
            scrubValRef.current = null;
            if (committed !== null && Number.isFinite(committed) && hasValidDuration) {
              setScrubVal(committed);
              commitHoldRef.current = { targetSec: committed, untilMs: Date.now() + 2500 };
              seek(committed);
            } else {
              setScrubVal(null);
            }
            onScrubbingChange?.(false);
          }}
          onPointerCancel={() => {
            isPointerDraggingRef.current = false;
            setIsDraggingUI(false);
            scrubValRef.current = null;
            commitHoldRef.current = null;
            setScrubVal(null);
            onScrubbingChange?.(false);
          }}
          className="sf-lg-scrubber-range absolute inset-0 w-full h-full cursor-pointer disabled:cursor-default"
        />
      </div>

      <div className="relative flex items-center justify-between text-[11px] font-medium font-mono tabular-nums text-white/65 px-0.5">
        <span>{formatDuration(activeTime)}</span>
        {statusLabel && (
          <span
            dir="auto"
            className={`pointer-events-none absolute inset-x-12 text-center font-sans text-[11px] font-semibold tracking-tight truncate ${
              isCrossfading
                ? "sf-lg-automix-label-pulse text-emerald-300"
                : "text-white/75"
            }`}
          >
            {statusLabel}
          </span>
        )}
        <button
          type="button"
          onClick={() => {
            if (!hasValidDuration) return;
            void triggerHapticFeedback("selection");
            setShowTotalDuration((v) => !v);
          }}
          aria-label="Toggle remaining or total time"
          className="cursor-pointer rounded px-1 py-0.5 text-white/65 hover:text-white transition-colors"
        >
          {!hasValidDuration
            ? "--:--"
            : showTotalDuration
              ? formatDuration(safeDuration)
              : `-${formatDuration(remaining)}`}
        </button>
      </div>
    </div>
  );
}

const LiquidGlassBestPartButton = React.memo(function LiquidGlassBestPartButton({
  className = "",
}: {
  className?: string;
}) {
  const { currentTrack, lyrics, isCrossfading, seek } = usePlayer();
  const { currentTime, duration } = usePlayerProgress();
  const { t } = useI18n();
  const [tappedTrackId, setTappedTrackId] = useState<string | null>(null);

  const trackId = currentTrack?.id || "";
  const bestPart = useMemo(
    () => computeBestPartSeconds(currentTrack, duration, lyrics),
    [currentTrack, duration, lyrics],
  );
  const targetSec = bestPart?.seconds ?? null;

  const visible =
    targetSec !== null &&
    !isCrossfading &&
    tappedTrackId !== trackId &&
    currentTime < targetSec - 2;

  if (!visible || targetSec === null) return null;

  return (
    <button
      type="button"
      data-best-part-btn="true"
      onClick={() => {
        void triggerHapticFeedback("selection");
        setTappedTrackId(trackId);
        seek(targetSec);
      }}
      aria-label={t("jumpToBestPart")}
      className={`sf-lg-control-btn sf-lg-glass-action inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 min-h-[36px] text-[12px] font-bold !text-white !border-emerald-300/35 cursor-pointer ${className}`}
    >
      <MusicNoteSimpleIcon size={14} weight="fill" className="text-emerald-300 shrink-0" aria-hidden="true" />
      <span>{t("bestPart")}</span>
      <span dir="ltr" className="text-[11px] font-mono tabular-nums text-white/70">
        {formatDuration(targetSec)}
      </span>
    </button>
  );
});

function LiquidGlassVolumeBar({
  volume,
  muted,
  label,
  onToggleMute,
  onVolumeChange,
}: {
  volume: number;
  muted: boolean;
  label: string;
  onToggleMute: () => void;
  onVolumeChange: (val: number) => void;
}) {
  const [draggingVol, setDraggingVol] = useState(false);
  const pct = muted ? 0 : Math.max(0, Math.min(100, Math.round(volume * 100)));
  const ratio = pct / 100;

  useEffect(() => {
    if (!draggingVol) return;
    const stop = () => setDraggingVol(false);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [draggingVol]);

  return (
    <div dir="ltr" className="flex items-center gap-3 px-0.5 select-none" data-prevent-sheet-drag="true">
      <button
        type="button"
        onClick={onToggleMute}
        aria-label={label}
        className="h-8 w-8 flex items-center justify-center text-white/70 hover:text-white cursor-pointer shrink-0"
      >
        {muted || volume === 0 ? (
          <SpeakerSlashIcon size={16} aria-hidden="true" />
        ) : (
          <SpeakerLowIcon size={16} aria-hidden="true" />
        )}
      </button>
      <div className="relative flex-1 flex items-center h-6">
        <div
          className={`relative w-full h-[5px] rounded-full bg-white/22 overflow-hidden transition-transform duration-150 ${
            draggingVol ? "scale-y-[1.45]" : ""
          }`}
        >
          <div
            className="h-full w-full bg-white/90 rounded-full origin-left transition-transform duration-75"
            style={{ transform: `scaleX(${ratio})` }}
          />
        </div>
        <input
          type="range"
          aria-label={label}
          min={0}
          max={100}
          step={1}
          value={pct}
          onPointerDown={() => setDraggingVol(true)}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            if (muted) onToggleMute();
            onVolumeChange(v / 100);
          }}
          onPointerUp={() => setDraggingVol(false)}
          className="sf-lg-scrubber-range absolute inset-0 w-full h-full cursor-pointer"
        />
      </div>
      <SpeakerHighIcon size={16} className="text-white/70 shrink-0" aria-hidden="true" />
    </div>
  );
}

function LiquidGlassLyricPreviewBar({ onOpenLyrics }: { onOpenLyrics: () => void }) {
  const { lyrics, lyricsLoading } = usePlayer();
  const { activeLyricIndex } = usePlayerProgress();
  const { t, lang } = useI18n();

  const activeText =
    activeLyricIndex >= 0 && lyrics[activeLyricIndex]?.text?.trim()
      ? lyrics[activeLyricIndex].text.trim()
      : lyrics[0]?.text?.trim() || null;

  return (
    <button
      type="button"
      onClick={() => {
        void triggerHapticFeedback("selection");
        onOpenLyrics();
      }}
      aria-label={t("lyrics")}
      className="sf-lg-control-btn group w-full flex items-center gap-2 py-1 text-start text-white/75 hover:text-white cursor-pointer min-h-[32px]"
    >
      <MusicNoteSimpleIcon size={15} weight="fill" className="text-white/70 shrink-0" aria-hidden="true" />
      <span dir="auto" className="truncate text-[13px] font-medium leading-snug">
        {lyricsLoading
          ? t("fetchingLyrics")
          : activeText || (lang === "fa" ? "نمایش متن آهنگ" : "Open Lyrics")}
      </span>
      <CaretRightIcon
        size={13}
        weight="bold"
        className="text-white/50 group-hover:text-white/90 shrink-0 rtl:rotate-180"
        aria-hidden="true"
      />
    </button>
  );
}

function LiquidGlassQueueList({
  queue,
  currentTrackId,
  onPlay,
}: {
  queue: Track[];
  currentTrackId: string;
  onPlay: (t: Track) => void;
}) {
  const { pickText } = useI18n();
  const activeRef = useRef<HTMLLIElement | null>(null);
  const scrolledRef = useRef(false);

  useEffect(() => {
    if (scrolledRef.current || !activeRef.current) return;
    activeRef.current.scrollIntoView({ block: "center", behavior: "auto" });
    scrolledRef.current = true;
  }, [queue.length, currentTrackId]);

  return (
    <ul className="sf-lg-queue-fade flex-1 min-h-0 overflow-y-auto space-y-1.5 pt-2 pb-10 pe-1 sf-queue-scroll">
      {queue.map((item) => {
        const active = item.id === currentTrackId;
        return (
          <li key={item.id} ref={active ? activeRef : undefined}>
            <button
              type="button"
              onClick={() => {
                void triggerHapticFeedback("selection");
                onPlay(item);
              }}
              className={`sf-lg-control-btn w-full flex items-center gap-3 p-2 rounded-2xl text-start cursor-pointer ${
                active
                  ? "bg-white/18 ring-1 ring-white/20 shadow-md"
                  : "hover:bg-white/10"
              }`}
            >
              <div className="relative h-11 w-11 shrink-0 rounded-xl overflow-hidden shadow-sm ring-1 ring-white/15">
                <OptimizedTrackImage
                  src={item.coverUrl}
                  alt={pickText(item.title, item.titleFa)}
                  trackId={item.id}
                  trackTitle={item.title}
                  artistName={item.artistName}
                  pageUrl={item.pageUrl}
                  accentColor={item.accentColor}
                  className="h-full w-full object-cover"
                />
                {active && (
                  <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
                    <span className="flex items-end gap-0.5 h-3.5 w-3" aria-hidden="true">
                      <span className="w-0.5 h-full bg-white rounded-full animate-pulse" />
                      <span className="w-0.5 h-2/3 bg-white rounded-full animate-pulse delay-75" />
                      <span className="w-0.5 h-4/5 bg-white rounded-full animate-pulse delay-150" />
                    </span>
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className={`truncate text-[13.5px] ${active ? "font-bold text-white" : "font-semibold text-white/95"}`}>
                  {pickText(item.title, item.titleFa)}
                </p>
                <p className="truncate text-xs text-white/60">
                  {pickText(item.artistName, item.artistNameFa)}
                </p>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-white/45 shrink-0">
                {formatDuration(item.durationSec || 0)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function LiquidGlassNowPlaying() {
  const { user, openAuthDialog } = useAuth();
  const isDesktop = useIsDesktopViewport();
  const { t, pickText, dir, lang } = useI18n();
  const {
    currentTrack,
    queue,
    isPlaying,
    isBuffering,
    isCrossfading,
    crossfadeFromTrack,
    duration,
    volume,
    muted,
    shuffle,
    repeat,
    playbackRate,
    lyrics,
    lyricsSource,
    lyricsOffsetMs,
    playbackContextId,
    expanded,
    queueOpen,
    setExpanded,
    setQueueOpen,
    playTrack,
    togglePlay,
    next,
    prev,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    setPlaybackRate,
    adjustLyricsOffset,
    saveLyricsOffset,
    updateTrackInQueue,
    startSongRadio,
    radioLoading,
  } = usePlayer();
  const {
    isRemotePlaybackActive,
    localizedActiveDeviceName,
    toggleDevicePicker,
    setDevicePickerOpen,
    transferToThisDevice,
  } = useDeviceSync();
  const autoMixEnabled = useAutoMixEnabled();
  const { status: downloadStatus, progress: downloadProgress } = useTrackDownload(currentTrack);
  const { outputDevice, requestBluetoothNamesIfNeeded } = useAudioOutputDevice();
  const sleepTimer = useSleepTimer();

  const [prevExpandedState, setPrevExpandedState] = useState(expanded);
  const [prevQueueOpen, setPrevQueueOpen] = useState(queueOpen);
  const [prevTrackId, setPrevTrackId] = useState<string | undefined>(currentTrack?.id);
  const [mobileTab, setMobileTab] = useState<"hero" | "lyrics" | "queue">(queueOpen ? "queue" : "hero");
  const [lastPanelTab, setLastPanelTab] = useState<"lyrics" | "queue">(queueOpen ? "queue" : "lyrics");
  const [desktopTab, setDesktopTab] = useState<"lyrics" | "queue">(queueOpen ? "queue" : "lyrics");
  const [playerTheme, setPlayerTheme] = useState<PlayerThemeMode>(readInitialPlayerTheme);
  const [keepLyricsScreenOn, setKeepLyricsScreenOn] = useState(true);
  const [panelReady, setPanelReady] = useState<boolean>(queueOpen);
  const [prevIsPanelOpen, setPrevIsPanelOpen] = useState<boolean>(queueOpen);
  const [isLyricsFullscreen, setIsLyricsFullscreen] = useState(false);
  const [lyricsSearchOpen, setLyricsSearchOpen] = useState(false);
  const [lyricsToolsOpen, setLyricsToolsOpen] = useState(false);
  const [lyricsSourcesOpen, setLyricsSourcesOpen] = useState(false);
  const [lyricsTranslateTarget, setLyricsTranslateTarget] = useState<"off" | "fa" | "en">("off");
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [contextMenuPage, setContextMenuPage] = useState<"main" | "sleep">("main");
  const [customSleepMinutes, setCustomSleepMinutes] = useState("20");
  const [songInfoOpen, setSongInfoOpen] = useState(false);
  const [lyricsOffsetSheetOpen, setLyricsOffsetSheetOpen] = useState(false);
  const {
    sheetRef: lyricsOffsetSheetRef,
    backdropRef: lyricsOffsetBackdropRef,
    requestClose: requestCloseLyricsOffset,
    dragHandlers: lyricsOffsetDragHandlers,
  } = useSmoothSheetMotion({
    isOpen: lyricsOffsetSheetOpen,
    onDismissComplete: () => setLyricsOffsetSheetOpen(false),
  });
  const [optimisticLike, setOptimisticLike] = useState<{
    trackId: string;
    liked: boolean;
    likesCount: number;
  } | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const [isClosing, setIsClosing] = useState(false);
  const [openTransitionDone, setOpenTransitionDone] = useState(() => isDesktop || reducedMotion);
  const [artworkSwipeUi, setArtworkSwipeUi] = useState<{
    dir: "next" | "prev";
    armed: boolean;
  } | null>(null);
  const swipeArmedRef = useRef<"next" | "prev" | null>(null);
  const artworkTrackRef = useRef<HTMLDivElement | null>(null);
  const prevPeekRef = useRef<HTMLDivElement | null>(null);
  const nextPeekRef = useRef<HTMLDivElement | null>(null);
  const swipePillRef = useRef<HTMLDivElement | null>(null);
  const artworkSwipeRef = useRef<{
    deltaX: number;
    rawDeltaX: number;
    swiping: boolean;
    rafId: number | null;
  }>({ deltaX: 0, rawDeltaX: 0, swiping: false, rafId: null });
  const [nextTapCount, setNextTapCount] = useState(0);
  const [prevTapCount, setPrevTapCount] = useState(0);
  const [trackAnimDir, setTrackAnimDir] = useState<"next" | "prev">("next");
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [sampledPalette, setSampledPalette] = useState<{ url: string; palette: CoverPalette } | null>(null);
  const [sampledCanvasPalette, setSampledCanvasPalette] = useState<{ trackId: string; palette: CoverPalette } | null>(null);
  const [ambientLayers, setAmbientLayers] = useState<{
    currentBg: string;
    prevBg: string | null;
    key: number;
  } | null>(null);
  const lastAmbientBgRef = useRef<string | null>(null);

  const containerRef = useRef<HTMLDialogElement>(null);
  const isClosingRef = useRef(false);
  const isDraggingRef = useRef(false);
  const sheetPosRef = useRef(0);
  const sheetVelRef = useRef(0);
  const sheetRafRef = useRef<number | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const pendingDragYRef = useRef(0);
  const sheetWaapiRef = useRef<Animation | null>(null);
  const lastDragYRef = useRef(0);
  const shareTimerRef = useRef<number | null>(null);
  const touchStartY = useRef(0);
  const touchStartX = useRef(0);
  const touchStartTimeRef = useRef(0);
  const handleDraggedRef = useRef(false);
  const likeBusyRef = useRef(false);

  const stopSheetSpring = useCallback(() => {
    if (sheetRafRef.current !== null) {
      cancelAnimationFrame(sheetRafRef.current);
      sheetRafRef.current = null;
    }
    if (sheetWaapiRef.current) {
      try {
        sheetWaapiRef.current.onfinish = null;
        sheetWaapiRef.current.cancel();
      } catch {}
      sheetWaapiRef.current = null;
    }
  }, []);

  const paintSheetY = useCallback((y: number) => {
    const dlg = containerRef.current;
    if (!dlg) return;
    dlg.style.transform = y === 0 ? "translate3d(0, 0, 0)" : `translate3d(0, ${y.toFixed(2)}px, 0)`;
  }, []);

  const runSheetSpring = useCallback(
    (targetY: number, initialVel = 0, onSettled?: () => void) => {
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      stopSheetSpring();
      if (reducedMotion || (sheetPosRef.current === targetY && !initialVel)) {
        sheetPosRef.current = targetY;
        sheetVelRef.current = 0;
        paintSheetY(targetY);
        onSettled?.();
        return;
      }
      sheetVelRef.current = initialVel;
      const dialog = containerRef.current;
      if (dialog && typeof dialog.animate === "function") {
        const { positions, duration } = sheetSpringFrames(sheetPosRef.current, targetY, initialVel);
        try {
          const anim = dialog.animate(
            positions.map((y) => ({ transform: `translate3d(0, ${y.toFixed(2)}px, 0)` })),
            { duration, easing: "linear", fill: "both" },
          );
          sheetWaapiRef.current = anim;
          anim.onfinish = () => {
            if (sheetWaapiRef.current !== anim) return;
            sheetWaapiRef.current = null;
            sheetPosRef.current = targetY;
            sheetVelRef.current = 0;
            paintSheetY(targetY);
            anim.cancel();
            onSettled?.();
          };
          return;
        } catch {
          // Older WebViews can still run the same spring frame by frame.
        }
      }
      const damping = dampingFromRatio(LG_MOTION.SHEET_STIFFNESS, LG_MOTION.SHEET_DAMPING_RATIO);
      let last = performance.now();

      const tick = (now: number) => {
        const dt = (now - last) / 1000;
        last = now;
        const [ny, nv] = stepSpring(
          sheetPosRef.current,
          sheetVelRef.current,
          targetY,
          dt,
          LG_MOTION.SHEET_STIFFNESS,
          damping,
        );
        const clamped = Math.max(0, ny);
        sheetPosRef.current = clamped;
        sheetVelRef.current = nv;
        paintSheetY(clamped);

        if (
          Math.abs(clamped - targetY) <= LG_MOTION.SHEET_SETTLED_PX &&
          Math.abs(nv) <= 12
        ) {
          sheetPosRef.current = targetY;
          sheetVelRef.current = 0;
          paintSheetY(targetY);
          sheetRafRef.current = null;
          onSettled?.();
          return;
        }
        sheetRafRef.current = requestAnimationFrame(tick);
      };
      sheetRafRef.current = requestAnimationFrame(tick);
    },
    [paintSheetY, reducedMotion, stopSheetSpring],
  );

  const handleCanvasPaletteExtracted = useCallback((trackId: string, palette: CoverPalette | null) => {
    if (!trackId || !palette || palette.isFallback) return;
    setSampledCanvasPalette((prev) =>
      prev && prev.trackId === trackId && prev.palette.ambientLeft === palette.ambientLeft && prev.palette.ambientRight === palette.ambientRight
        ? prev
        : { trackId, palette },
    );
  }, []);

  useEffect(() => {
    if (!ambientLayers?.prevBg) return;
    const activeKey = ambientLayers.key;
    const timer = window.setTimeout(() => {
      setAmbientLayers((prev) => (prev && prev.key === activeKey && prev.prevBg ? { ...prev, prevBg: null } : prev));
    }, 750);
    return () => window.clearTimeout(timer);
  }, [ambientLayers?.key, ambientLayers?.prevBg]);

  // Pre-extract cover palette immediately whenever the active track changes (even while collapsed)
  // so expanding the player or skipping tracks NEVER flashes a stale or synthetic green tint.
  useEffect(() => {
    const coverUrl = currentTrack?.coverUrl;
    const trackId = currentTrack?.id;
    const paletteKey = coverUrl || (trackId ? `track:${trackId}` : "");
    if (!paletteKey) return;
    const syncCached =
      getCachedCoverPaletteSync(coverUrl) || getCachedCoverPaletteSync(paletteKey);
    if (syncCached) {
      const raf = window.requestAnimationFrame(() => {
        setSampledPalette((prev) =>
          prev && prev.url === paletteKey && prev.palette === syncCached
            ? prev
            : { url: paletteKey, palette: syncCached },
        );
      });
      return () => window.cancelAnimationFrame(raf);
    }
    let cancelled = false;
    const resolveAndExtract = async () => {
      if (trackId) {
        const syncBlob = getCachedCoverBlobUrl(trackId);
        const offlineBlob = syncBlob || (await getDownloadedCoverBlobUrl(trackId).catch(() => null));
        if (offlineBlob && !cancelled) {
          const offlinePalette = await extractCoverPalette(offlineBlob);
          if (!cancelled && offlinePalette) {
            setSampledPalette({ url: paletteKey, palette: offlinePalette });
            return;
          }
        }
      }
      if (!coverUrl || cancelled) return;
      const palette = await extractCoverPalette(coverUrl);
      if (!cancelled && palette) {
        setSampledPalette({ url: paletteKey, palette });
      }
    };
    void resolveAndExtract();
    return () => {
      cancelled = true;
    };
  }, [currentTrack?.coverUrl, currentTrack?.id]);

  if (expanded !== prevExpandedState) {
    setPrevExpandedState(expanded);
    if (expanded) {
      setIsClosing(false);
      setOpenTransitionDone(isDesktop || reducedMotion);
      setContextMenuOpen(false);
      setContextMenuPage("main");
      setSongInfoOpen(false);
      setLyricsOffsetSheetOpen(false);
    }
  }

  if (currentTrack?.id !== prevTrackId) {
    setPrevTrackId(currentTrack?.id);
    setLyricsSearchOpen(false);
    setLyricsToolsOpen(false);
    setLyricsSourcesOpen(false);
    setContextMenuOpen(false);
    setContextMenuPage("main");
    setSongInfoOpen(false);
    setOptimisticLike(null);
  }

  if (queueOpen !== prevQueueOpen) {
    setPrevQueueOpen(queueOpen);
    if (queueOpen) {
      setDesktopTab("queue");
      setMobileTab("queue");
    } else {
      setDesktopTab("lyrics");
      if (mobileTab === "queue") {
        setMobileTab("hero");
      }
    }
  }

  const [radioRebuildHintOpen, setRadioRebuildHintOpen] = useState(false);
  const radioHoldTimerRef = useRef<number | null>(null);
  const radioHideTimerRef = useRef<number | null>(null);
  const radioHoldConsumedRef = useRef(false);

  const clearRadioHintTimers = useCallback(() => {
    if (radioHoldTimerRef.current !== null) {
      window.clearTimeout(radioHoldTimerRef.current);
      radioHoldTimerRef.current = null;
    }
    if (radioHideTimerRef.current !== null) {
      window.clearTimeout(radioHideTimerRef.current);
      radioHideTimerRef.current = null;
    }
  }, []);

  const triggerQueueRadio = useCallback(async () => {
    if (!currentTrack || radioLoading) return;
    void triggerHapticFeedback("selection");
    await startSongRadio(currentTrack);
  }, [currentTrack, radioLoading, startSongRadio]);

  const rebuildQueueRadio = useCallback(async () => {
    if (!currentTrack || radioLoading) return;
    void triggerHapticFeedback("modeToggle");
    await startSongRadio(currentTrack, { forceRebuild: true });
  }, [currentTrack, radioLoading, startSongRadio]);

  useEffect(() => {
    const swipe = artworkSwipeRef.current;
    return () => {
      if (shareTimerRef.current) window.clearTimeout(shareTimerRef.current);
      if (swipe.rafId !== null) window.cancelAnimationFrame(swipe.rafId);
      clearRadioHintTimers();
      stopSheetSpring();
    };
  }, [clearRadioHintTimers, stopSheetSpring]);

  const togglePlayerTheme = useCallback(() => {
    void triggerHapticFeedback("selection");
    setPlayerTheme((prev) => {
      const next: PlayerThemeMode = prev === "glassy" ? "simple" : "glassy";
      try {
        window.localStorage.setItem(PLAYER_THEME_STORAGE_KEY, next);
      } catch {}
      return next;
    });
  }, []);

  const isPanelOpen = mobileTab === "lyrics" || mobileTab === "queue";

  if ((mobileTab === "lyrics" || mobileTab === "queue") && mobileTab !== lastPanelTab) {
    setLastPanelTab(mobileTab);
  }
  const activePanelTab: "lyrics" | "queue" =
    mobileTab === "lyrics" || mobileTab === "queue" ? mobileTab : lastPanelTab;

  if (isPanelOpen !== prevIsPanelOpen) {
    setPrevIsPanelOpen(isPanelOpen);
    setPanelReady(false);
  }

  useEffect(() => {
    if (!isPanelOpen || panelReady) return;
    const delay = reducedMotion ? 0 : PANEL_STAGE_DELAY_MS;
    const timer = window.setTimeout(() => {
      setPanelReady(true);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [isPanelOpen, panelReady, reducedMotion]);

  useEffect(() => {
    if (!expanded) return;
    // Warm LyricsPanel chunk after the open transition settles so opening lyrics is instant
    const timer = window.setTimeout(() => {
      void import("@/components/LyricsPanel");
    }, 480);
    return () => window.clearTimeout(timer);
  }, [expanded]);

  useEffect(() => {
    const shouldKeepOn = expanded && mobileTab === "lyrics" && keepLyricsScreenOn;
    void setKeepScreenOn(shouldKeepOn);
    return () => {
      void setKeepScreenOn(false);
    };
  }, [expanded, mobileTab, keepLyricsScreenOn]);

  const hasCurrentTrack = Boolean(currentTrack);

  useLayoutEffect(() => {
    const dialog = containerRef.current;
    if (!expanded || !hasCurrentTrack || !dialog) return;
    isClosingRef.current = false;
    isDraggingRef.current = false;
    delete dialog.dataset.sheetDragging;
    if (!dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute("open", "");
      }
      dialog.scrollTop = 0;
      dialog.scrollLeft = 0;
      try {
        dialog.focus({ preventScroll: true });
      } catch {}
    }
    const travel = typeof window !== "undefined" ? Math.max(window.innerHeight, 640) : 800;
    const pillOrigin = !isDesktop && !reducedMotion ? consumeMiniPlayerPillOrigin() : null;
    let transitionSafetyTimer: number | null = null;
    const finishOpenTransition = () => {
      if (transitionSafetyTimer !== null) {
        window.clearTimeout(transitionSafetyTimer);
        transitionSafetyTimer = null;
      }
      delete dialog.dataset.sheetTransitioning;
      setOpenTransitionDone(true);
    };

    if (reducedMotion || isDesktop) {
      delete dialog.dataset.sheetTransitioning;
      sheetPosRef.current = 0;
      paintSheetY(0);
      transitionSafetyTimer = window.setTimeout(finishOpenTransition, 0);
    } else if (typeof dialog.animate === "function") {
      // Pure GPU-compositor transform expansion anchored to the Mini-Player pill position.
      // Never animate clipPath on a top-layer <dialog> in Chromium Android WebView, which
      // triggers Skia/Viz tile eviction and flashes background page layers on top of the player.
      stopSheetSpring();
      sheetPosRef.current = 0;
      sheetVelRef.current = 0;
      paintSheetY(0);
      dialog.dataset.sheetTransitioning = "true";
      const startY = pillOrigin
        ? Math.max(280, Math.min(travel, Math.round(pillOrigin.top)))
        : travel;
      try {
        const anim = dialog.animate(
          [
            {
              transformOrigin: "50% 88%",
              transform: `translate3d(0, ${startY}px, 0) scale3d(0.95, 0.95, 1)`,
              opacity: 1,
            },
            {
              transformOrigin: "50% 88%",
              transform: "translate3d(0, 0, 0) scale3d(1, 1, 1)",
              opacity: 1,
            },
          ],
          { duration: 380, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "both" },
        );
        sheetWaapiRef.current = anim;
        transitionSafetyTimer = window.setTimeout(finishOpenTransition, 420);
        anim.onfinish = () => {
          if (sheetWaapiRef.current === anim) sheetWaapiRef.current = null;
          paintSheetY(0);
          try {
            anim.cancel();
          } catch {}
          finishOpenTransition();
        };
      } catch {
        delete dialog.dataset.sheetTransitioning;
        sheetPosRef.current = travel;
        paintSheetY(travel);
        runSheetSpring(0, 0, () => setOpenTransitionDone(true));
      }
    } else {
      sheetPosRef.current = travel;
      paintSheetY(travel);
      runSheetSpring(0, 0, () => setOpenTransitionDone(true));
    }
    return () => {
      if (transitionSafetyTimer !== null) {
        window.clearTimeout(transitionSafetyTimer);
      }
      delete dialog.dataset.sheetTransitioning;
      stopSheetSpring();
      if (dialog.open) {
        try {
          dialog.close();
        } catch {
          // ignore
        }
      }
    };
  }, [expanded, hasCurrentTrack, isDesktop, paintSheetY, reducedMotion, runSheetSpring, stopSheetSpring]);

  const dismissWithPhysics = useCallback(
    (initialVelOrEvent?: number | unknown) => {
      if (isClosingRef.current) return;
      isClosingRef.current = true;
      void triggerHapticFeedback("dismiss");
      setContextMenuOpen(false);
      isDraggingRef.current = false;
      if (containerRef.current) {
        delete containerRef.current.dataset.sheetDragging;
      }
      setIsClosing(true);
      const initialVelPxPerSec = typeof initialVelOrEvent === "number" ? initialVelOrEvent : 0;
      const travel = typeof window !== "undefined" ? Math.max(window.innerHeight, 640) : 800;
      const dlg = containerRef.current;
      if (!reducedMotion && initialVelPxPerSec === 0 && dlg && typeof dlg.animate === "function") {
        stopSheetSpring();
        const startY = Math.max(0, sheetPosRef.current);
        const destPill = !isDesktop && startY < 12 ? getMiniPlayerPillRect() : null;

        // Pure compositor slide-and-scale back into the Mini-Player position (zero clipPath tile tearing)
        if (destPill) {
          dlg.dataset.sheetTransitioning = "true";
          const endY = Math.max(travel, Math.round(destPill.bottom));
          try {
            const anim = dlg.animate(
              [
                {
                  transformOrigin: "50% 88%",
                  transform: "translate3d(0, 0, 0) scale3d(1, 1, 1)",
                  opacity: 1,
                },
                {
                  transformOrigin: "50% 88%",
                  transform: `translate3d(0, ${endY}px, 0) scale3d(0.95, 0.95, 1)`,
                  opacity: 1,
                },
              ],
              { duration: 340, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "both" },
            );
            sheetWaapiRef.current = anim;
            const finishClose = () => {
              delete dlg.dataset.sheetTransitioning;
              if (sheetWaapiRef.current === anim) sheetWaapiRef.current = null;
              isClosingRef.current = false;
              setIsLyricsFullscreen(false);
              setQueueOpen(false);
              setExpanded(false);
              setIsClosing(false);
              lastDragYRef.current = 0;
            };
            const fallbackTimer = window.setTimeout(() => {
              if (isClosingRef.current) {
                try { anim.cancel(); } catch {}
                finishClose();
              }
            }, 400);
            anim.onfinish = () => {
              window.clearTimeout(fallbackTimer);
              finishClose();
            };
            return;
          } catch {
            delete dlg.dataset.sheetTransitioning;
          }
        }

        dlg.dataset.sheetTransitioning = "true";
        try {
          const anim = dlg.animate(
            [
              { transform: `translate3d(0, ${startY}px, 0)`, opacity: 1 },
              { transform: `translate3d(0, ${travel}px, 0)`, opacity: 1 },
            ],
            { duration: 370, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
          );
          sheetWaapiRef.current = anim;
          const finishClose = () => {
            delete dlg.dataset.sheetTransitioning;
            if (sheetWaapiRef.current === anim) sheetWaapiRef.current = null;
            isClosingRef.current = false;
            setIsLyricsFullscreen(false);
            setQueueOpen(false);
            setExpanded(false);
            setIsClosing(false);
            lastDragYRef.current = 0;
          };
          const fallbackTimer = window.setTimeout(() => {
            if (isClosingRef.current) {
              try { anim.cancel(); } catch {}
              finishClose();
            }
          }, 460);
          anim.onfinish = () => {
            window.clearTimeout(fallbackTimer);
            finishClose();
          };
          return;
        } catch {
          delete dlg.dataset.sheetTransitioning;
        }
      }
      runSheetSpring(travel, Math.max(0, initialVelPxPerSec), () => {
        isClosingRef.current = false;
        setIsLyricsFullscreen(false);
        setQueueOpen(false);
        setExpanded(false);
        setIsClosing(false);
        lastDragYRef.current = 0;
      });
    },
    [isDesktop, reducedMotion, runSheetSpring, setExpanded, setQueueOpen, stopSheetSpring],
  );

  useEffect(() => {
    if (!expanded || typeof window === "undefined") return;
    const onDismissRequest = (e: Event) => {
      e.preventDefault();
      if (contextMenuOpen) {
        setContextMenuOpen(false);
        return;
      }
      dismissWithPhysics();
    };
    window.addEventListener("soundify-dismiss-now-playing", onDismissRequest);
    return () => window.removeEventListener("soundify-dismiss-now-playing", onDismissRequest);
  }, [expanded, contextMenuOpen, dismissWithPhysics]);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (isClosingRef.current || isDesktop || contextMenuOpen || songInfoOpen || lyricsOffsetSheetOpen || lyricsSourcesOpen || e.touches.length !== 1) return;
    const targetEl = e.target as HTMLElement | null;
    if (containerRef.current && targetEl && !containerRef.current.contains(targetEl)) return;
    const isTopHandle = Boolean(targetEl?.closest('[data-sheet-drag-handle="true"]'));
    if (
      !isTopHandle &&
      targetEl?.closest('[role="slider"], input, select, textarea, button, a, [data-prevent-sheet-drag]')
    ) {
      return;
    }
    const scrollableAncestor = targetEl?.closest(".overflow-y-auto");
    if (!isTopHandle && scrollableAncestor && scrollableAncestor.scrollTop > 2) return;
    if (sheetWaapiRef.current && containerRef.current) {
      try {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(containerRef.current).transform);
        sheetPosRef.current = Math.max(0, matrix.m42);
        paintSheetY(sheetPosRef.current);
      } catch {}
    }
    stopSheetSpring();
    touchStartY.current = e.touches[0].clientY - sheetPosRef.current;
    touchStartX.current = e.touches[0].clientX;
    touchStartTimeRef.current = Date.now();
    handleDraggedRef.current = false;
    lastDragYRef.current = 0;
    isDraggingRef.current = true;
    if (containerRef.current) {
      containerRef.current.dataset.sheetDragging = "true";
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isDraggingRef.current) return;
    if (e.touches.length !== 1) {
      isDraggingRef.current = false;
      if (containerRef.current) delete containerRef.current.dataset.sheetDragging;
      lastDragYRef.current = 0;
      runSheetSpring(0, 0);
      return;
    }
    const deltaY = e.touches[0].clientY - touchStartY.current;
    const deltaX = e.touches[0].clientX - touchStartX.current;
    if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 10 && !handleDraggedRef.current) {
      isDraggingRef.current = false;
      if (containerRef.current) delete containerRef.current.dataset.sheetDragging;
      lastDragYRef.current = 0;
      runSheetSpring(0, 0);
      return;
    }
    if (deltaY > 4 && (handleDraggedRef.current || Math.abs(deltaY) > Math.abs(deltaX) * 1.05)) {
      handleDraggedRef.current = true;
      const followY = Math.max(0, deltaY);
      lastDragYRef.current = followY;
      pendingDragYRef.current = followY;
      if (dragRafRef.current === null) {
        dragRafRef.current = window.requestAnimationFrame(() => {
          dragRafRef.current = null;
          sheetPosRef.current = pendingDragYRef.current;
          paintSheetY(pendingDragYRef.current);
        });
      }
    } else if (deltaY <= 0) {
      lastDragYRef.current = 0;
      pendingDragYRef.current = 0;
      if (dragRafRef.current === null) {
        dragRafRef.current = window.requestAnimationFrame(() => {
          dragRafRef.current = null;
          sheetPosRef.current = 0;
          paintSheetY(0);
        });
      }
    }
  };

  const handleTouchEnd = () => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    if (containerRef.current) delete containerRef.current.dataset.sheetDragging;
    const currentDrag = lastDragYRef.current;
    const dt = Math.max(1, Date.now() - touchStartTimeRef.current);
    const vY = calculateVelocity(currentDrag, dt); // px/ms
    const thresholdPx = typeof window !== "undefined" ? Math.min(180, window.innerHeight * 0.22) : 140;
    if (currentDrag > thresholdPx || (currentDrag > 32 && vY > 0.32)) {
      dismissWithPhysics(vY * 1000);
    } else {
      lastDragYRef.current = 0;
      runSheetSpring(0, vY * 1000);
    }
  };

  const { nextPreviewTrack, prevPreviewTrack } = useMemo(() => {
    if (!currentTrack || queue.length <= 1) {
      return { nextPreviewTrack: null, prevPreviewTrack: null };
    }
    const idx = queue.findIndex((item) => item.id === currentTrack.id);
    if (idx < 0) return { nextPreviewTrack: null, prevPreviewTrack: null };
    const nextItem =
      idx + 1 < queue.length ? queue[idx + 1] : repeat === "all" ? queue[0] : null;
    const prevItem =
      idx - 1 >= 0 ? queue[idx - 1] : repeat === "all" ? queue[queue.length - 1] : null;
    return { nextPreviewTrack: nextItem, prevPreviewTrack: prevItem };
  }, [currentTrack, queue, repeat]);

  const applyArtworkSwipeDom = useCallback(() => {
    const s = artworkSwipeRef.current;
    const track = artworkTrackRef.current;
    if (track) {
      track.style.transition = s.swiping
        ? "none"
        : "transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)";
      track.style.transform =
        s.deltaX !== 0 ? `translate3d(${s.deltaX}px, 0, 0)` : "";
    }
    const peekScale = 0.96 + 0.04 * Math.min(1, Math.abs(s.deltaX) / 96);
    if (prevPeekRef.current) {
      prevPeekRef.current.style.opacity = s.deltaX > 1 ? "1" : "0";
      prevPeekRef.current.style.transform = `scale3d(${peekScale}, ${peekScale}, 1)`;
    }
    if (nextPeekRef.current) {
      nextPeekRef.current.style.opacity = s.deltaX < -1 ? "1" : "0";
      nextPeekRef.current.style.transform = `scale3d(${peekScale}, ${peekScale}, 1)`;
    }
    if (swipePillRef.current) {
      const progress = Math.min(1, Math.abs(s.rawDeltaX) / 38);
      swipePillRef.current.style.opacity = String(0.86 + 0.14 * progress);
      swipePillRef.current.style.transform = `translate3d(0, -50%, 0) scale3d(${0.92 + 0.08 * progress}, ${0.92 + 0.08 * progress}, 1)`;
    }
  }, []);

  const scheduleArtworkSwipeDom = useCallback(() => {
    const s = artworkSwipeRef.current;
    if (s.rafId !== null) return;
    s.rafId = window.requestAnimationFrame(() => {
      s.rafId = null;
      applyArtworkSwipeDom();
    });
  }, [applyArtworkSwipeDom]);

  const flushArtworkSwipeDomNow = useCallback(() => {
    const s = artworkSwipeRef.current;
    if (s.rafId !== null) {
      window.cancelAnimationFrame(s.rafId);
      s.rafId = null;
    }
    applyArtworkSwipeDom();
  }, [applyArtworkSwipeDom]);

  const artworkStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  const artworkTouchHandlers = {
    onTouchStart: (e: React.TouchEvent) => {
      if (e.touches.length !== 1) {
        if (artworkStartRef.current) {
          artworkStartRef.current = null;
          const s = artworkSwipeRef.current;
          s.swiping = false;
          s.deltaX = 0;
          s.rawDeltaX = 0;
          swipeArmedRef.current = null;
          flushArtworkSwipeDomNow();
          setArtworkSwipeUi(null);
        }
        return;
      }
      const targetEl = e.target as HTMLElement | null;
      if (
        typeof targetEl?.closest === "function" &&
        targetEl.closest('[role="slider"], input, select, textarea, [data-prevent-swipe]')
      ) {
        return;
      }
      const touch = e.touches[0];
      artworkStartRef.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const start = artworkStartRef.current;
      if (!start) return;
      if (e.touches.length !== 1) {
        artworkStartRef.current = null;
        const s = artworkSwipeRef.current;
        s.swiping = false;
        s.deltaX = 0;
        s.rawDeltaX = 0;
        swipeArmedRef.current = null;
        flushArtworkSwipeDomNow();
        setArtworkSwipeUi(null);
        return;
      }
      const touch = e.touches[0];
      const deltaX = touch.clientX - start.x;
      const deltaY = touch.clientY - start.y;
      if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 6) {
        const s = artworkSwipeRef.current;
        s.swiping = true;
        s.rawDeltaX = deltaX;
        const hasNeighbor = deltaX < 0 ? Boolean(nextPreviewTrack) : Boolean(prevPreviewTrack);
        s.deltaX = hasNeighbor
          ? Math.sign(deltaX) * Math.min(136, Math.abs(deltaX) * 0.72)
          : calculateElasticDrag(deltaX, 24);
        scheduleArtworkSwipeDom();

        const nextArmed: "next" | "prev" | null =
          deltaX <= -38 ? "next" : deltaX >= 38 ? "prev" : null;
        if (nextArmed && nextArmed !== swipeArmedRef.current) {
          void triggerHapticFeedback("selection");
        }
        swipeArmedRef.current = nextArmed;

        const showPill = Math.abs(deltaX) >= 8;
        const nextDir: "next" | "prev" = deltaX < 0 ? "next" : "prev";
        const isArmed = Math.abs(deltaX) >= 38;
        if (showPill) {
          setArtworkSwipeUi((prev) =>
            prev && prev.dir === nextDir && prev.armed === isArmed
              ? prev
              : { dir: nextDir, armed: isArmed },
          );
        } else {
          setArtworkSwipeUi((prev) => (prev === null ? prev : null));
        }
      }
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const start = artworkStartRef.current;
      if (!start) return;
      artworkStartRef.current = null;

      const touch = e.changedTouches[0];
      const deltaX = touch ? touch.clientX - start.x : 0;
      const deltaY = touch ? touch.clientY - start.y : 0;
      const dt = Math.max(1, Date.now() - start.time);
      const vX = calculateVelocity(Math.abs(deltaX), dt);

      if (
        (Math.abs(deltaX) >= 38 || (Math.abs(deltaX) > 25 && vX >= 0.32)) &&
        Math.abs(deltaX) > Math.abs(deltaY)
      ) {
        const action = resolveSwipeAction({
          deltaX,
          deltaY,
          dir,
          horizontalThreshold: 38,
          invertRtl: false,
        });
        if (action === "next") {
          void triggerHapticFeedback("trackSkip");
          setTrackAnimDir("next");
          setNextTapCount((c) => c + 1);
          next(false);
        } else if (action === "prev") {
          void triggerHapticFeedback("trackSkip");
          setTrackAnimDir("prev");
          setPrevTapCount((c) => c + 1);
          prev();
        }
      }

      const s = artworkSwipeRef.current;
      s.swiping = false;
      s.deltaX = 0;
      s.rawDeltaX = 0;
      swipeArmedRef.current = null;
      flushArtworkSwipeDomNow();
      setArtworkSwipeUi(null);
    },
    onTouchCancel: () => {
      if (!artworkStartRef.current) return;
      artworkStartRef.current = null;
      const s = artworkSwipeRef.current;
      s.swiping = false;
      s.deltaX = 0;
      s.rawDeltaX = 0;
      swipeArmedRef.current = null;
      flushArtworkSwipeDomNow();
      setArtworkSwipeUi(null);
    },
  };

  const triggerNextTrack = useCallback(() => {
    setTrackAnimDir("next");
    setNextTapCount((c) => c + 1);
    void triggerHapticFeedback("trackSkip");
    next(false);
  }, [next]);

  const triggerPrevTrack = useCallback(() => {
    setTrackAnimDir("prev");
    setPrevTapCount((c) => c + 1);
    void triggerHapticFeedback("trackSkip");
    prev();
  }, [prev]);

  // Quietly warm adjacent queue tracks' cover palettes so Next/Prev skips match in 0ms
  useEffect(() => {
    if (!nextPreviewTrack?.coverUrl && !prevPreviewTrack?.coverUrl) return;
    const timer = window.setTimeout(() => {
      if (nextPreviewTrack?.coverUrl && !getCachedCoverPaletteSync(nextPreviewTrack.coverUrl)) {
        void extractCoverPalette(nextPreviewTrack.coverUrl);
      }
      if (prevPreviewTrack?.coverUrl && !getCachedCoverPaletteSync(prevPreviewTrack.coverUrl)) {
        void extractCoverPalette(prevPreviewTrack.coverUrl);
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [nextPreviewTrack?.coverUrl, prevPreviewTrack?.coverUrl]);

  const paletteKey = currentTrack ? currentTrack.coverUrl || `track:${currentTrack.id}` : "";
  const syncCachedPalette = currentTrack
    ? getCachedCoverPaletteSync(currentTrack.coverUrl) || getCachedCoverPaletteSync(paletteKey)
    : null;
  const coverPalette = currentTrack
    ? sampledCanvasPalette &&
      sampledCanvasPalette.trackId === currentTrack.id &&
      !sampledCanvasPalette.palette.isFallback
      ? sampledCanvasPalette.palette
      : sampledPalette && sampledPalette.url === paletteKey
        ? sampledPalette.palette
        : syncCachedPalette
          ? syncCachedPalette
          : currentTrack.coverUrl
            ? getNeutralCoverPalette()
            : buildPaletteFromHex(currentTrack.accentColor)
    : getNeutralCoverPalette();
  const ambientBg = `radial-gradient(ellipse 92% 82% at 22% 32%, ${coverPalette.ambientLeft}, transparent 72%), radial-gradient(ellipse 88% 78% at 80% 62%, ${coverPalette.ambientRight}, transparent 74%)`;

  useEffect(() => {
    if (!expanded || !currentTrack) return;
    const prevBg = lastAmbientBgRef.current;
    lastAmbientBgRef.current = ambientBg;
    if (prevBg === null || prevBg === ambientBg) return;
    setAmbientLayers((prev) => ({
      currentBg: ambientBg,
      prevBg: prev?.currentBg ?? prevBg,
      key: (prev?.key ?? 0) + 1,
    }));
  }, [ambientBg, currentTrack, expanded]);

  if (!expanded || !currentTrack) return null;

  const title = pickText(currentTrack.title, currentTrack.titleFa);
  const artist = pickText(currentTrack.artistName, currentTrack.artistNameFa);
  const album = pickText(currentTrack.album, currentTrack.albumFa);
  const safeDuration = Math.max(1, duration || currentTrack.durationSec || 1);
  const isExplicit = detectTrackExplicit(currentTrack, lyrics);
  const isYtLetterboxCover = /\/vi\/[^/]+\/(?:hqdefault|sddefault)\.jpg/i.test(currentTrack.coverUrl || "");

  const effectiveLiked =
    optimisticLike && optimisticLike.trackId === currentTrack.id
      ? optimisticLike.liked
      : Boolean(currentTrack.likedByMe);
  const effectiveLikesCount =
    optimisticLike && optimisticLike.trackId === currentTrack.id
      ? optimisticLike.likesCount
      : currentTrack.likesCount ?? 0;

  const handleLike = async () => {
    if (!user) {
      openAuthDialog();
      return;
    }
    if (likeBusyRef.current) return;
    likeBusyRef.current = true;
    const targetTrack = currentTrack;
    const prevLiked = effectiveLiked;
    const prevCount = effectiveLikesCount;
    const willLike = !prevLiked;
    const nextOptimisticCount = willLike ? prevCount + 1 : Math.max(0, prevCount - 1);

    setOptimisticLike({
      trackId: targetTrack.id,
      liked: willLike,
      likesCount: nextOptimisticCount,
    });
    void triggerHapticFeedback("likeToggle", { liked: willLike });

    try {
      const res = await api.toggleLike(targetTrack.id, targetTrack);
      setOptimisticLike({
        trackId: targetTrack.id,
        liked: res.liked,
        likesCount: res.likesCount,
      });
      updateTrackInQueue({ ...targetTrack, likedByMe: res.liked, likesCount: res.likesCount });
    } catch {
      setOptimisticLike({
        trackId: targetTrack.id,
        liked: prevLiked,
        likesCount: prevCount,
      });
    } finally {
      likeBusyRef.current = false;
    }
  };

  const handleShare = async () => {
    const shareUrl = getTrackShareUrl(currentTrack.id);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedShare(true);
      if (shareTimerRef.current) window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = window.setTimeout(() => setCopiedShare(false), 1800);
    } catch {
      // ignore
    }
  };

  const cyclePlaybackSpeed = () => {
    void triggerHapticFeedback("selection");
    const idx = SPEED_OPTIONS.indexOf(playbackRate);
    const nextRate = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    setPlaybackRate(nextRate);
  };

  const statusBadge = isCrossfading
    ? pickText("Mixing...", "در حال میکس...")
    : isBuffering
      ? pickText("Loading stream...", "در حال بارگذاری...")
      : playbackRate !== 1
        ? `${playbackRate}x`
        : currentTrack.genre && !GENERIC_PROVIDER_ALBUMS.has(currentTrack.genre.trim().toLowerCase())
          ? currentTrack.genre
          : null;

  const isLocalOrDownloaded =
    downloadStatus === "downloaded" ||
    isTrackDownloaded(currentTrack.id) ||
    currentTrack.audioUrl?.startsWith("content://") ||
    currentTrack.audioUrl?.startsWith("file://") ||
    currentTrack.id.startsWith("device-");

  const hasGenuineAlbum = isGenuineAlbumLabel(album);
  const isRadioActive = Boolean(playbackContextId?.startsWith("radio:")) && queue.length > 1;

  const seedTitle = isRadioActive ? queue.find(track => track.id === playbackContextId?.slice(6))?.title || title : title;
  const playingFromLabel = (() => {
    if (isRadioActive) {
      return lang === "fa" ? `رادیوی ${seedTitle}` : `${seedTitle} Radio`;
    }
    if (playbackContextId === "downloads") {
      return lang === "fa" ? "در حال پخش از دانلودها" : "Playing from Downloads";
    }
    if (playbackContextId?.startsWith("playlist:")) {
      const pid = playbackContextId.slice("playlist:".length);
      const customMatch = pid.startsWith("cpl-") ? getCustomPlaylists().find((p) => p.id === pid) : null;
      if (customMatch?.title) {
        return lang === "fa" ? `در حال پخش از ${customMatch.title}` : `Playing from ${customMatch.title}`;
      }
      return lang === "fa" ? "در حال پخش از پلی‌لیست" : "Playing from Playlist";
    }
    if (playbackContextId?.startsWith("extpl:")) {
      if (hasGenuineAlbum) {
        return lang === "fa" ? `در حال پخش از ${album}` : `Playing from ${album}`;
      }
      return lang === "fa" ? "در حال پخش از پلی‌لیست" : "Playing from Playlist";
    }
    if (playbackContextId?.startsWith("artist:")) {
      const aName = playbackContextId.slice("artist:".length);
      return lang === "fa" ? `در حال پخش از ${aName}` : `Playing from ${aName}`;
    }
    if (isLocalOrDownloaded && !hasGenuineAlbum) {
      return lang === "fa" ? "در حال پخش از دانلودها" : "Playing from Downloads";
    }
    if (hasGenuineAlbum) {
      return lang === "fa" ? `در حال پخش از ${album}` : `Playing from ${album}`;
    }
    return lang === "fa" ? "در حال پخش" : "Now Playing";
  })();

  const outputDeviceLabel = isRemotePlaybackActive
    ? localizedActiveDeviceName
    : outputDevice.kind === "bluetooth"
      ? outputDevice.name || (lang === "fa" ? "بلوتوث" : "Bluetooth")
      : outputDevice.kind === "usb" || outputDevice.kind === "wired"
        ? outputDevice.name || (lang === "fa" ? "هدفون سیمی" : "Headphones")
        : lang === "fa"
          ? "این دستگاه"
          : "This Device";

  return (
    <dialog
      ref={containerRef}
      tabIndex={-1}
      aria-modal="true"
      data-theme="dark"
      data-resolved-theme="dark"
      aria-label={`${t("nowPlaying")}: ${title}`}
      onCancel={(e) => {
        e.preventDefault();
        if (contextMenuOpen) {
          setContextMenuOpen(false);
          return;
        }
        dismissWithPhysics();
      }}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={() => {
        if (!isDraggingRef.current) return;
        isDraggingRef.current = false;
        if (containerRef.current) delete containerRef.current.dataset.sheetDragging;
        lastDragYRef.current = 0;
        runSheetSpring(0, 0);
      }}
      data-player-theme={playerTheme}
      className={`sf-lg-now-playing-dialog dark fixed inset-0 z-50 m-0 h-full w-full max-w-none max-h-none border-0 p-0 bg-[#0d0d10] text-white overflow-hidden flex flex-col will-change-transform outline-none focus:outline-none ${
        isClosing ? "pointer-events-none" : ""
      }`}
    >
      {/* Dynamic Atmospheric Artwork Backdrop (offline-safe via OptimizedTrackImage) */}
      <div
        className="pointer-events-none absolute inset-0 overflow-hidden z-0 select-none [&>div]:!aspect-auto [&>div]:!bg-transparent"
        aria-hidden="true"
      >
        <div className="hidden md:block absolute inset-0 [&>div]:!aspect-auto [&>div]:!bg-transparent">
          <OptimizedTrackImage
            src={currentTrack.coverUrl}
            trackId={currentTrack.id}
            trackTitle={currentTrack.title}
            artistName={currentTrack.artistName}
            pageUrl={currentTrack.pageUrl}
            audioUri={currentTrack.audioUrl}
            accentColor={currentTrack.accentColor}
            alt=""
            className="sf-lg-ambient-cover h-full w-full object-cover scale-125 blur-3xl opacity-62 brightness-[0.78] saturate-[1.65] transition-opacity duration-500"
          />
        </div>
        {ambientLayers?.prevBg && (
          <div
            className="md:sf-lg-ambient-breathe absolute inset-0"
            style={{ backgroundImage: ambientLayers.prevBg }}
          />
        )}
        <div
          key={ambientLayers?.key ?? 0}
          className="md:sf-lg-ambient-breathe sf-ambient-fade-in absolute inset-0"
          style={{
            backgroundImage: ambientLayers?.currentBg ?? ambientBg,
          }}
          onAnimationEnd={(e) => {
            if (e.animationName !== "sf-ambient-fade-in") return;
            const finishedKey = ambientLayers?.key;
            if (finishedKey === undefined) return;
            setAmbientLayers((prev) =>
              prev && prev.key === finishedKey && prev.prevBg ? { ...prev, prevBg: null } : prev,
            );
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/15 via-black/25 to-black/62" />
      </div>

      <div className="relative z-10 flex flex-col h-full w-full overflow-hidden">
        {isDesktop ? (
          /* =================================================================
             DESKTOP LIQUID GLASS 2-COLUMN IMMERSIVE PLAYER
             ================================================================= */
          <>
            <header className="shrink-0 flex items-center justify-between gap-4 px-8 pt-5 pb-2 max-w-[1440px] mx-auto w-full">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={dismissWithPhysics}
                  aria-label={t("collapse")}
                  className="sf-lg-control-btn inline-flex items-center gap-2 rounded-full bg-white/10 hover:bg-white/18 border border-white/15 px-4 h-10 text-xs font-semibold text-white cursor-pointer"
                >
                  <CaretDownIcon size={16} weight="bold" aria-hidden="true" />
                  <span>{t("collapse")}</span>
                </button>
                <span className="text-xs font-medium text-white/60 truncate max-w-xs">{playingFromLabel}</span>
              </div>

              {!isLyricsFullscreen && (
                <GlassSegmented
                  aria-label="Lyrics or Queue"
                  darkSurface
                  whiteActivePill
                  value={desktopTab}
                  onValueChange={(v) => {
                    const nextTab = v as "lyrics" | "queue";
                    setDesktopTab(nextTab);
                    setQueueOpen(nextTab === "queue");
                  }}
                  items={[
                    { value: "lyrics", label: t("lyrics") },
                    { value: "queue", label: `${t("queue")} (${queue.length})` },
                  ]}
                />
              )}

              <div className="flex items-center gap-2">
                {(desktopTab === "lyrics" || isLyricsFullscreen) && (
                  <>
                    {lyrics.length > 0 && lyricsSource !== "none" && (
                      <button
                        type="button"
                        onClick={() => setLyricsSourcesOpen(true)}
                        className="sf-lg-control-btn inline-flex items-center gap-1.5 rounded-full bg-white/10 hover:bg-white/18 border border-white/15 h-10 px-3.5 text-xs font-semibold text-emerald-300 cursor-pointer"
                      >
                        <span className="h-2 w-2 rounded-full bg-emerald-400" />
                        <span className="truncate max-w-[140px]">{lyricsSource}</span>
                      </button>
                    )}
                    {lyrics.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("selection");
                          setLyricsTranslateTarget((prev) =>
                            prev === "off" ? (lang === "fa" ? "fa" : "en") : prev === "fa" ? "en" : "off",
                          );
                        }}
                        aria-label={lang === "fa" ? "ترجمه متن آهنگ" : "Translate lyrics"}
                        className={`sf-lg-control-btn h-10 px-3 rounded-full inline-flex items-center justify-center gap-1.5 border border-white/15 text-xs font-bold cursor-pointer ${
                          lyricsTranslateTarget !== "off"
                            ? "bg-emerald-400/25 text-emerald-200 border-emerald-400/40"
                            : "bg-white/10 hover:bg-white/18 text-white"
                        }`}
                      >
                        <GlobeHemisphereWestIcon size={16} aria-hidden="true" />
                        <span>
                          {lyricsTranslateTarget === "off"
                            ? lang === "fa"
                              ? "ترجمه"
                              : "Translate"
                            : lyricsTranslateTarget === "fa"
                              ? "فارسی"
                              : "EN"}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setLyricsSearchOpen((p) => !p)}
                      aria-label={t("navSearch")}
                      className={`sf-lg-control-btn h-10 w-10 rounded-full inline-flex items-center justify-center border border-white/15 cursor-pointer ${
                        lyricsSearchOpen ? "bg-white text-slate-950" : "bg-white/10 hover:bg-white/18 text-white"
                      }`}
                    >
                      <MagnifyingGlassIcon size={16} aria-hidden="true" />
                    </button>
                    {lyrics.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("tap");
                          window.dispatchEvent(new CustomEvent("soundify-open-lyric-studio"));
                        }}
                        aria-label={lang === "fa" ? "استوری و ویدیو لیریک" : "Lyric Story & Video"}
                        title={lang === "fa" ? "استوری و ویدیو لیریک" : "Lyric Story & Video"}
                        className="sf-lg-control-btn h-10 px-3 rounded-full inline-flex items-center justify-center gap-1.5 border border-white/15 bg-white/10 hover:bg-white/18 text-xs font-semibold text-white cursor-pointer"
                      >
                        <ShareNetworkIcon size={16} weight="bold" aria-hidden="true" />
                        <span>{lang === "fa" ? "استوری لیریک" : "Story"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setLyricsToolsOpen((p) => !p)}
                      aria-label={t("lyricsSyncOffset")}
                      className={`sf-lg-control-btn relative h-10 w-10 rounded-full inline-flex items-center justify-center border border-white/15 cursor-pointer ${
                        lyricsToolsOpen ? "bg-white text-slate-950" : "bg-white/10 hover:bg-white/18 text-white"
                      }`}
                    >
                      <FadersIcon size={16} aria-hidden="true" />
                      {lyricsOffsetMs !== 0 && (
                        <span className="absolute top-1.5 end-1.5 h-1.5 w-1.5 rounded-full bg-amber-400" />
                      )}
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setIsLyricsFullscreen((p) => !p)}
                  aria-label={isLyricsFullscreen ? t("exitFullScreenLyrics") : t("fullScreenLyrics")}
                  className="sf-lg-control-btn h-10 w-10 rounded-full inline-flex items-center justify-center bg-white/10 hover:bg-white/18 border border-white/15 text-white cursor-pointer"
                >
                  {isLyricsFullscreen ? (
                    <ArrowsInSimpleIcon size={16} weight="bold" aria-hidden="true" />
                  ) : (
                    <ArrowsOutSimpleIcon size={16} weight="bold" aria-hidden="true" />
                  )}
                </button>
              </div>
            </header>

            {isLyricsFullscreen ? (
              <main className="flex-1 min-h-0 max-w-5xl mx-auto w-full px-8 pb-6 flex flex-col">
                <LyricsPanel
                  key={currentTrack.id}
                  fullScreen
                  darkSurface
                  borderless
                  hideToolbar
                  externalSearchOpen={lyricsSearchOpen}
                  onExternalSearchOpenChange={setLyricsSearchOpen}
                  externalToolsOpen={lyricsToolsOpen}
                  onExternalToolsOpenChange={setLyricsToolsOpen}
                  externalSourcesOpen={lyricsSourcesOpen}
                  onExternalSourcesOpenChange={setLyricsSourcesOpen}
                  externalTranslateTarget={lyricsTranslateTarget}
                  onExternalTranslateTargetChange={setLyricsTranslateTarget}
                  showControls={false}
                  className="h-full"
                />
              </main>
            ) : (
              <main className="grid grid-cols-12 gap-10 items-center flex-1 min-h-0 max-w-[1360px] mx-auto w-full px-8 pb-6">
            {/* Left Column: Liquid Glass Artwork + Metadata + Controls */}
                <section className="col-span-5 flex flex-col items-center justify-center min-h-0 space-y-5">
                  {isRemotePlaybackActive && (
                    <div className="inline-flex items-center gap-2 rounded-full bg-white/12 border border-white/15 px-3.5 py-1.5 text-xs">
                      <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                      <span className="text-white/80 font-medium truncate max-w-[160px]">
                        {t("playingOn")} {localizedActiveDeviceName}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("selection");
                          void transferToThisDevice();
                        }}
                        className="rounded-full bg-white text-slate-950 px-2.5 py-0.5 text-[11px] font-bold cursor-pointer shrink-0"
                      >
                        {t("playOnThisDevice")}
                      </button>
                    </div>
                  )}
                  <div className="relative w-[min(100%,370px,42dvh)] aspect-square shrink-0">
                    <div
                      className="pointer-events-none absolute -inset-8 rounded-full blur-3xl opacity-55"
                      style={{ background: coverPalette.haloRgba }}
                      aria-hidden="true"
                    />
                    <div
                      style={{
                        transform: isScrubbing
                          ? "scale3d(0.94, 0.94, 1)"
                          : !isPlaying
                            ? "scale3d(0.88, 0.88, 1)"
                            : "scale3d(1, 1, 1)",
                        transition: "transform 0.5s cubic-bezier(0.215, 0.61, 0.355, 1)",
                      }}
                      className="relative h-full w-full rounded-[26px] overflow-hidden shadow-[0_28px_72px_rgba(0,0,0,0.72)] ring-1 ring-white/15"
                    >
                      <div
                        key={currentTrack.id}
                        className={`relative h-full w-full ${
                          isCrossfading && crossfadeFromTrack
                            ? "sf-automix-artwork-in"
                            : trackAnimDir === "prev"
                              ? "sf-lg-track-prev"
                              : "sf-lg-track-next"
                        }`}
                      >
                        <OptimizedTrackImage
                          src={currentTrack.coverUrl}
                          trackId={currentTrack.id}
                          trackTitle={currentTrack.title}
                          artistName={currentTrack.artistName}
                          pageUrl={currentTrack.pageUrl}
                          audioUri={currentTrack.audioUrl}
                          alt={title}
                          priority
                          className="h-full w-full object-cover"
                        />
                        <MotionCoverOverlay
                          track={currentTrack}
                          active={expanded}
                          playing={isPlaying}
                          onPaletteExtracted={handleCanvasPaletteExtracted}
                        />
                      </div>
                      {isCrossfading && crossfadeFromTrack && crossfadeFromTrack.id !== currentTrack.id && (
                        <div
                          aria-hidden="true"
                          className="sf-automix-dissolve-out pointer-events-none absolute inset-0 z-10 overflow-hidden"
                        >
                          <OptimizedTrackImage
                            src={crossfadeFromTrack.coverUrl}
                            trackId={crossfadeFromTrack.id}
                            trackTitle={crossfadeFromTrack.title}
                            artistName={crossfadeFromTrack.artistName}
                            pageUrl={crossfadeFromTrack.pageUrl}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="w-full max-w-[390px] space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <h2 className="truncate text-2xl font-black tracking-tight text-white">{title}</h2>
                          {isExplicit && <ExplicitBadge size="md" tone="light" />}
                        </div>
                        <button
                          type="button"
                          onClick={() => openNewUiArtistProfile(artist, currentTrack)}
                          className="truncate max-w-full text-start text-sm font-medium text-white/75 hover:text-white underline-offset-4 hover:underline mt-0.5 cursor-pointer block"
                        >
                          {artist}
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={handleLike}
                          aria-label={t("like")}
                          aria-pressed={effectiveLiked}
                          className="sf-lg-control-btn sf-lg-glass-action h-10 w-10 rounded-full flex items-center justify-center cursor-pointer"
                        >
                          <HeartIcon
                            size={19}
                            weight={effectiveLiked ? "fill" : "regular"}
                            className={`transition-transform duration-150 ${effectiveLiked ? "text-rose-400 scale-110" : "text-white"}`}
                            aria-hidden="true"
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setContextMenuPage("main");
                            setContextMenuOpen((p) => !p);
                          }}
                          aria-label="More actions"
                          className="sf-lg-control-btn sf-lg-glass-action h-10 w-10 rounded-full flex items-center justify-center text-white cursor-pointer"
                        >
                          <DotsThreeIcon size={20} weight="bold" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-end">
                      <LiquidGlassBestPartButton className="!min-h-[30px] !px-2.5 !py-1 !text-[11px]" />
                    </div>

                    {sleepTimer.mode !== "off" && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setContextMenuPage("sleep");
                            setContextMenuOpen(true);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-full bg-white/14 border border-white/15 px-3 py-1 text-[11px] font-semibold text-white/90 cursor-pointer"
                        >
                          <MoonStarsIcon size={13} weight="fill" aria-hidden="true" />
                          <span>
                            {sleepTimer.mode === "after_song"
                              ? lang === "fa"
                                ? "توقف بعد از این آهنگ"
                                : "After this song"
                              : formatRemainingTimer(sleepTimer.remainingSec)}
                          </span>
                        </button>
                      </div>
                    )}

                    <LiquidGlassPillScrubber
                      defaultDuration={safeDuration}
                      statusLabel={statusBadge}
                      isCrossfading={isCrossfading}
                      onScrubbingChange={setIsScrubbing}
                    />

                    <div className="flex items-center justify-between px-2">
                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("modeToggle");
                          toggleShuffle();
                        }}
                        aria-label={t("shuffle")}
                        aria-pressed={shuffle}
                        className={`sf-lg-control-btn h-10 w-10 rounded-full flex items-center justify-center cursor-pointer ${
                          shuffle ? "bg-white/20 text-white" : "text-white/55 hover:text-white"
                        }`}
                      >
                        <ShuffleIcon size={18} aria-hidden="true" />
                      </button>

                      <LiquidGlassTransportButton
                        onClick={triggerPrevTrack}
                        aria-label={t("prevTrack")}
                        className="sf-lg-control-btn h-12 w-12 rounded-full flex items-center justify-center text-white cursor-pointer"
                      >
                        <LiquidGlassSkipGlyph
                          direction="prev"
                          isRtl={dir === "rtl"}
                          tapCount={prevTapCount}
                          size={26}
                        />
                      </LiquidGlassTransportButton>

                      <LiquidGlassTransportButton
                        onClick={() => {
                          void triggerHapticFeedback("playPause");
                          togglePlay();
                        }}
                        aria-label={isPlaying ? t("pause") : t("play")}
                        className="sf-lg-control-btn h-14 w-14 rounded-full bg-white text-slate-950 shadow-[0_8px_28px_rgba(255,255,255,0.28)] flex items-center justify-center cursor-pointer"
                      >
                        {(pressed) => (
                          <LiquidGlassPlayPauseGlyph
                            isPlaying={isPlaying}
                            isBuffering={isBuffering}
                            variant="expanded"
                            pressed={pressed}
                            size={24}
                          />
                        )}
                      </LiquidGlassTransportButton>

                      <LiquidGlassTransportButton
                        onClick={triggerNextTrack}
                        aria-label={t("nextTrack")}
                        className="sf-lg-control-btn h-12 w-12 rounded-full flex items-center justify-center text-white cursor-pointer"
                      >
                        <LiquidGlassSkipGlyph
                          direction="next"
                          isRtl={dir === "rtl"}
                          tapCount={nextTapCount}
                          size={26}
                        />
                      </LiquidGlassTransportButton>

                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("modeToggle");
                          cycleRepeat();
                        }}
                        aria-label={`${t("repeat")}: ${repeat}`}
                        aria-pressed={repeat !== "off"}
                        className={`sf-lg-control-btn h-10 w-10 rounded-full flex items-center justify-center cursor-pointer ${
                          repeat !== "off" ? "bg-white/20 text-white" : "text-white/55 hover:text-white"
                        }`}
                      >
                        {repeat === "one" ? (
                          <RepeatOnceIcon size={18} weight="bold" aria-hidden="true" />
                        ) : (
                          <RepeatIcon size={18} aria-hidden="true" />
                        )}
                      </button>
                    </div>

                    <div className="pt-1">
                      <LiquidGlassVolumeBar
                        volume={volume}
                        muted={muted}
                        label={t("volume")}
                        onToggleMute={toggleMute}
                        onVolumeChange={setVolume}
                      />
                    </div>
                  </div>
                </section>

                {/* Right Column: Lyrics or Queue */}
                <section className="col-span-7 h-full max-h-[76dvh] min-h-0 flex flex-col">
                  {desktopTab === "lyrics" ? (
                    <LyricsPanel
                      key={currentTrack.id}
                      darkSurface
                      borderless
                      hideToolbar
                      externalSearchOpen={lyricsSearchOpen}
                      onExternalSearchOpenChange={setLyricsSearchOpen}
                      externalToolsOpen={lyricsToolsOpen}
                      onExternalToolsOpenChange={setLyricsToolsOpen}
                      externalSourcesOpen={lyricsSourcesOpen}
                      onExternalSourcesOpenChange={setLyricsSourcesOpen}
                      externalTranslateTarget={lyricsTranslateTarget}
                      onExternalTranslateTargetChange={setLyricsTranslateTarget}
                      showControls={false}
                      className="h-full"
                    />
                  ) : (
                    <div className="flex flex-col h-full min-h-0">
                      <div className="flex items-center justify-between pb-3">
                        <h3 className="text-lg font-extrabold text-white">{t("queue")}</h3>
                        <span className="text-xs font-medium text-white/55 tabular-nums">
                          {queue.length} {t("tracksCount")}
                        </span>
                      </div>
                      <LiquidGlassQueueList
                        queue={queue}
                        currentTrackId={currentTrack.id}
                        onPlay={(tr) => playTrack(tr, queue, undefined, undefined, playbackContextId)}
                      />
                    </div>
                  )}
                </section>
              </main>
            )}
          </>
        ) : (
          /* =================================================================
             MOBILE LIQUID GLASS UNIFIED MORPHING PLAYER / LYRICS / QUEUE
             BitChord-grade GPU morphing sleeve, staged panel mount & persistent
             bottom utility bar (Lyrics | Output/QueueMode | Queue + badges)
             ================================================================= */
          <div className="relative flex flex-col h-full w-full overflow-hidden">
            {/* 1. PERSISTENT UPPER STAGE (Hero Artwork <-> Morphing Sleeve Header + Staged Panel) */}
            <div className="relative flex-1 min-h-0 overflow-hidden">
              {/* ---- HERO ARTWORK LAYER (permanently mounted; collapses via GPU transform/opacity) ---- */}
              <div
                data-testid="mobile-hero-artwork-layer"
                data-panel-open={isPanelOpen ? "true" : "false"}
                aria-hidden={isPanelOpen}
                className="sf-lg-sleeve-morph absolute inset-0 flex flex-col overflow-hidden"
              >
                {/* Top Drag Handle + "Playing from ..." cleanly cleared below notch/status bar */}
                <div
                  data-sheet-drag-handle="true"
                  className="sf-lg-player-top-scrim absolute top-0 inset-x-0 z-20 flex flex-col items-center pt-[max(1.1rem,calc(var(--sat,env(safe-area-inset-top,0px))+0.7rem))] pb-5 px-5"
                >
                  <button
                    type="button"
                    data-sheet-drag-handle="true"
                    onClick={() => {
                      if (handleDraggedRef.current) {
                        handleDraggedRef.current = false;
                        return;
                      }
                      dismissWithPhysics();
                    }}
                    aria-label={t("collapse")}
                    className="pointer-events-auto flex flex-col items-center gap-2 py-2 px-8 rounded-full cursor-pointer touch-none outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-white/45"
                  >
                    <span className="h-1.5 w-11 rounded-full bg-white/75 shadow-sm" />
                    <span className="text-[11px] font-semibold text-white/95 drop-shadow-[0_1px_8px_rgba(0,0,0,0.85)] truncate max-w-[78vw]">
                      {playingFromLabel}
                    </span>
                  </button>
                </div>

                {/* Full-Bleed Edge-to-Edge Artwork with Adjacent Track Peek & Smooth Bottom Gradient Fade */}
                <div
                  {...artworkTouchHandlers}
                  className="relative w-full flex-1 min-h-[28dvh] overflow-hidden touch-pan-y select-none"
                >
                  <div
                    ref={artworkTrackRef}
                    className="relative h-full w-full will-change-transform"
                    style={{
                      transition: "transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)",
                    }}
                  >
                    {/* Left adjacent previous-track cover peeking smoothly while swiping right */}
                    {prevPreviewTrack && (
                      <div
                        ref={prevPeekRef}
                        data-testid="artwork-swipe-peek-prev"
                        aria-hidden="true"
                        style={{
                          opacity: 0,
                          transform: "scale3d(0.96, 0.96, 1)",
                        }}
                        className="pointer-events-none absolute inset-y-0 right-full w-full overflow-hidden border-r border-white/15 shadow-[12px_0_32px_rgba(0,0,0,0.45)] [&>div]:!aspect-auto [&>div]:!bg-transparent"
                      >
                        <OptimizedTrackImage
                          src={prevPreviewTrack.coverUrl}
                          trackId={prevPreviewTrack.id}
                          trackTitle={prevPreviewTrack.title}
                          artistName={prevPreviewTrack.artistName}
                          pageUrl={prevPreviewTrack.pageUrl}
                          alt=""
                          priority
                          className="h-full w-full object-cover object-center"
                        />
                        <div
                          className="pointer-events-none absolute inset-0"
                          style={{
                            background: `linear-gradient(to bottom, ${withPaletteAlpha(coverPalette.ambientLeft, 0.27)} 0%, transparent 16%, transparent 62%, ${withPaletteAlpha(coverPalette.ambientRight, 0.47)} 86%, ${withPaletteAlpha(coverPalette.ambientRight, 0.8)} 100%)`,
                          }}
                        />
                      </div>
                    )}

                    {/* Right adjacent next-track cover peeking smoothly while swiping left */}
                    {nextPreviewTrack && (
                      <div
                        ref={nextPeekRef}
                        data-testid="artwork-swipe-peek-next"
                        aria-hidden="true"
                        style={{
                          opacity: 0,
                          transform: "scale3d(0.96, 0.96, 1)",
                        }}
                        className="pointer-events-none absolute inset-y-0 left-full w-full overflow-hidden border-l border-white/15 shadow-[-12px_0_32px_rgba(0,0,0,0.45)] [&>div]:!aspect-auto [&>div]:!bg-transparent"
                      >
                        <OptimizedTrackImage
                          src={nextPreviewTrack.coverUrl}
                          trackId={nextPreviewTrack.id}
                          trackTitle={nextPreviewTrack.title}
                          artistName={nextPreviewTrack.artistName}
                          pageUrl={nextPreviewTrack.pageUrl}
                          alt=""
                          priority
                          className="h-full w-full object-cover object-center"
                        />
                        <div
                          className="pointer-events-none absolute inset-0"
                          style={{
                            background: `linear-gradient(to bottom, ${withPaletteAlpha(coverPalette.ambientLeft, 0.27)} 0%, transparent 16%, transparent 62%, ${withPaletteAlpha(coverPalette.ambientRight, 0.47)} 86%, ${withPaletteAlpha(coverPalette.ambientRight, 0.8)} 100%)`,
                          }}
                        />
                      </div>
                    )}

                    <div
                      style={{
                        transform: isScrubbing ? "scale3d(0.97, 0.97, 1)" : "scale3d(1, 1, 1)",
                        transition: "transform 0.36s cubic-bezier(0.22, 1, 0.36, 1)",
                      }}
                      className="sf-lg-hero-art-mask relative h-full w-full overflow-hidden [&>div]:!aspect-auto [&>div]:!bg-transparent"
                    >
                      <div
                        key={currentTrack.id}
                        className={`relative h-full w-full [&>div]:!aspect-auto [&>div]:!bg-transparent ${
                          isCrossfading && crossfadeFromTrack
                            ? "sf-automix-artwork-in"
                            : trackAnimDir === "prev"
                              ? "sf-lg-track-prev"
                              : "sf-lg-track-next"
                        }`}
                      >
                        <OptimizedTrackImage
                          src={currentTrack.coverUrl}
                          trackId={currentTrack.id}
                          trackTitle={currentTrack.title}
                          artistName={currentTrack.artistName}
                          pageUrl={currentTrack.pageUrl}
                          audioUri={currentTrack.audioUrl}
                          alt={title}
                          priority
                          className={`relative z-[1] h-full w-full object-cover object-center ${
                            isYtLetterboxCover ? "scale-[1.35]" : ""
                          }`}
                        />
                        <MotionCoverOverlay
                          track={currentTrack}
                          active={expanded && mobileTab === "hero" && openTransitionDone}
                          playing={isPlaying}
                          preferPortrait
                          onPaletteExtracted={handleCanvasPaletteExtracted}
                        />
                      </div>
                      {/* Deep top/bottom ambient dissolve so covers melt seamlessly into controls */}
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-[3]"
                        style={{
                          background: `linear-gradient(to bottom, ${withPaletteAlpha(coverPalette.ambientLeft, 0.27)} 0%, transparent 16%, transparent 62%, ${withPaletteAlpha(coverPalette.ambientRight, 0.47)} 86%, ${withPaletteAlpha(coverPalette.ambientRight, 0.8)} 100%)`,
                        }}
                      />
                      {isCrossfading && crossfadeFromTrack && crossfadeFromTrack.id !== currentTrack.id && (
                        <div
                          aria-hidden="true"
                          className="sf-automix-dissolve-out pointer-events-none absolute inset-0 z-10 overflow-hidden [&>div]:!aspect-auto [&>div]:!bg-transparent"
                        >
                          <OptimizedTrackImage
                            src={crossfadeFromTrack.coverUrl}
                            trackId={crossfadeFromTrack.id}
                            trackTitle={crossfadeFromTrack.title}
                            artistName={crossfadeFromTrack.artistName}
                            pageUrl={crossfadeFromTrack.pageUrl}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Edge-anchored tactile swipe feedback pill while dragging artwork left/right */}
                {artworkSwipeUi && (() => {
                  const swipeDir = artworkSwipeUi.dir;
                  const armed = artworkSwipeUi.armed;
                  const previewTrack = swipeDir === "next" ? nextPreviewTrack : prevPreviewTrack;
                  const previewTitle = previewTrack ? pickText(previewTrack.title, previewTrack.titleFa) : null;
                  const label =
                    swipeDir === "next"
                      ? lang === "fa"
                        ? "آهنگ بعدی"
                        : "Next track"
                      : lang === "fa"
                        ? "آهنگ قبلی"
                        : "Previous track";

                  return (
                    <div
                      ref={swipePillRef}
                      data-testid="artwork-swipe-indicator"
                      data-swipe-direction={swipeDir}
                      data-swipe-armed={armed ? "true" : "false"}
                      aria-live="polite"
                      style={{
                        opacity: armed ? 1 : 0.9,
                        backgroundColor: armed ? "rgba(255, 255, 255, 0.96)" : "rgba(15, 18, 26, 0.88)",
                        borderColor: armed ? "#ffffff" : "rgba(255, 255, 255, 0.30)",
                        color: armed ? "#09090b" : "#ffffff",
                        transform: armed
                          ? "translate3d(0, -50%, 0) scale3d(1, 1, 1)"
                          : "translate3d(0, -50%, 0) scale3d(0.95, 0.95, 1)",
                      }}
                      className={`sf-swipe-pill-enter pointer-events-none absolute top-[32%] z-30 flex items-center gap-2.5 max-w-[66vw] rounded-full px-3.5 py-2 backdrop-blur-2xl border ${
                        swipeDir === "next" ? "right-4" : "left-4 flex-row-reverse"
                      } ${
                        armed
                          ? "shadow-[0_14px_40px_rgba(255,255,255,0.28)]"
                          : "shadow-[0_12px_32px_rgba(0,0,0,0.52)]"
                      }`}
                    >
                      <span
                        style={{
                          backgroundColor: armed ? "#09090b" : "rgba(255, 255, 255, 0.18)",
                          color: "#ffffff",
                        }}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                      >
                        {swipeDir === "next" ? (
                          <CaretLeftIcon size={15} weight="bold" aria-hidden="true" />
                        ) : (
                          <CaretRightIcon size={15} weight="bold" aria-hidden="true" />
                        )}
                      </span>
                      {previewTrack && (
                        <div className="h-7 w-7 shrink-0 rounded-full overflow-hidden ring-1 ring-black/15 bg-black/20 [&>div]:!h-full [&>div]:!w-full [&>div]:!aspect-auto">
                          <OptimizedTrackImage
                            src={previewTrack.coverUrl}
                            trackId={previewTrack.id}
                            trackTitle={previewTrack.title}
                            artistName={previewTrack.artistName}
                            pageUrl={previewTrack.pageUrl}
                            alt=""
                            priority
                            className="h-full w-full object-cover"
                          />
                        </div>
                      )}
                      <div className="min-w-0 flex flex-col text-start">
                        <span
                          style={{ color: armed ? "#09090b" : "#ffffff" }}
                          className="text-[11px] font-extrabold leading-tight whitespace-nowrap"
                        >
                          {label}
                        </span>
                        {previewTitle && (
                          <span
                            style={{ color: armed ? "#334155" : "rgba(255, 255, 255, 0.84)" }}
                            className="truncate text-[10px] font-medium leading-tight max-w-[140px]"
                          >
                            {previewTitle}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {/* Hero Title + Artist + Like + Dots + Live Lyric Preview Row */}
                <div className="shrink-0 px-6 pb-2 -mt-8 relative z-20 space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 flex flex-col items-start">
                      <div className="flex items-center justify-start gap-1.5 min-w-0 max-w-full">
                        <h2
                          dir={detectTextDir(title)}
                          className="min-w-0 max-w-full truncate text-[21px] min-[380px]:text-[23px] font-black tracking-tight text-white leading-tight"
                        >
                          {title}
                        </h2>
                        {isExplicit && <ExplicitBadge size="md" tone="light" />}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("selection");
                          openNewUiArtistProfile(artist, currentTrack);
                        }}
                        className="max-w-full flex items-center justify-start text-[14px] font-medium text-white/75 hover:text-white mt-0.5 cursor-pointer"
                      >
                        <span dir={detectTextDir(artist)} className="min-w-0 max-w-full truncate">
                          {artist}
                        </span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleLike}
                        aria-label={t("like")}
                        aria-pressed={effectiveLiked}
                        className="sf-lg-control-btn sf-lg-glass-action h-11 w-11 min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center cursor-pointer"
                      >
                        <HeartIcon
                          size={19}
                          weight={effectiveLiked ? "fill" : "regular"}
                          className={`transition-transform duration-150 ${effectiveLiked ? "text-rose-400 scale-110" : "text-white"}`}
                          aria-hidden="true"
                        />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("selection");
                          setContextMenuPage("main");
                          setContextMenuOpen(true);
                        }}
                        aria-label="Track options"
                        className="sf-lg-control-btn sf-lg-glass-action h-11 w-11 min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-white cursor-pointer"
                      >
                        <DotsThreeIcon size={20} weight="bold" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Live Lyric Preview Row + Compact Best Part Jump Pill */}
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="min-w-0 flex-1">
                      <LiquidGlassLyricPreviewBar onOpenLyrics={() => setMobileTab("lyrics")} />
                    </div>
                    <LiquidGlassBestPartButton className="shrink-0 !min-h-[30px] !px-2.5 !py-1 !text-[11px]" />
                  </div>
                </div>
              </div>

              {/* ---- MORPHING PANEL LAYER (Lyrics / Queue — sleeve stays anchored when switching tabs) ---- */}
              <div
                data-testid="mobile-panel-stage"
                data-panel-open={isPanelOpen ? "true" : "false"}
                aria-hidden={!isPanelOpen}
                className="sf-lg-panel-stage absolute inset-0 flex flex-col px-5 pt-[max(1rem,calc(var(--sat,env(safe-area-inset-top,0px))+0.55rem))] pb-1 overflow-hidden"
              >
                <div data-sheet-drag-handle="true" className="flex justify-center pb-2 shrink-0">
                  <button
                    type="button"
                    data-sheet-drag-handle="true"
                    onClick={() => {
                      if (handleDraggedRef.current) {
                        handleDraggedRef.current = false;
                        return;
                      }
                      dismissWithPhysics();
                    }}
                    aria-label={t("collapse")}
                    className="py-2 px-8 rounded-full cursor-pointer touch-none outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-white/45"
                  >
                    <span className="block h-1.5 w-11 rounded-full bg-white/55" />
                  </button>
                </div>

                {/* Persistent Single-Row Morphing Sleeve Header (anchored at 1.0 between Lyrics <-> Queue) */}
                <div className="flex items-center justify-between gap-2 pb-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("selection");
                      setQueueOpen(false);
                      setMobileTab("hero");
                    }}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-start cursor-pointer"
                  >
                    <div className="h-10 w-10 rounded-xl overflow-hidden shadow-md ring-1 ring-white/15 shrink-0">
                      <OptimizedTrackImage
                        src={currentTrack.coverUrl}
                        trackId={currentTrack.id}
                        trackTitle={currentTrack.title}
                        artistName={currentTrack.artistName}
                        pageUrl={currentTrack.pageUrl}
                        audioUri={currentTrack.audioUrl}
                        alt={title}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1 flex flex-col items-start">
                      <div className="flex items-center justify-start gap-1 min-w-0 max-w-full">
                        <p
                          dir={detectTextDir(title)}
                          className="min-w-0 max-w-full truncate text-[13.5px] font-bold text-white"
                        >
                          {title}
                        </p>
                        {isExplicit && <ExplicitBadge size="sm" tone="light" />}
                      </div>
                      <p
                        dir={detectTextDir(artist)}
                        className="min-w-0 max-w-full truncate text-[11.5px] text-white/65"
                      >
                        {artist}
                      </p>
                    </div>
                  </button>

                  {activePanelTab === "lyrics" ? (
                    <div className="flex items-center gap-1 shrink-0">
                      {lyrics.length > 0 && lyricsSource !== "none" && (
                        <button
                          type="button"
                          onClick={() => {
                            void triggerHapticFeedback("selection");
                            setLyricsSourcesOpen(true);
                          }}
                          aria-label={t("lyricsSources")}
                          title={`${t("lyricsSyncedFrom")} ${lyricsSource}`}
                          className="sf-lg-control-btn inline-flex items-center justify-center gap-1 h-8 px-2 min-w-[32px] rounded-full bg-white/14 text-emerald-300 text-[10.5px] font-semibold cursor-pointer max-w-[78px]"
                        >
                          <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" />
                          <span className="hidden min-[440px]:inline truncate">
                            {lyricsSource === "bundled-offline" ? (lang === "fa" ? "آفلاین" : "Offline") : lyricsSource}
                          </span>
                        </button>
                      )}
                      {lyrics.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            void triggerHapticFeedback("selection");
                            setLyricsTranslateTarget((prev) =>
                              prev === "off" ? (lang === "fa" ? "fa" : "en") : prev === "fa" ? "en" : "off",
                            );
                          }}
                          aria-label={lang === "fa" ? "ترجمه متن آهنگ" : "Translate lyrics"}
                          className={`sf-lg-control-btn h-8 px-2 min-w-[32px] rounded-full inline-flex items-center justify-center gap-1 text-[10.5px] font-bold cursor-pointer ${
                            lyricsTranslateTarget !== "off"
                              ? "bg-white text-slate-950"
                              : "bg-white/14 text-white"
                          }`}
                        >
                          <GlobeHemisphereWestIcon size={14} aria-hidden="true" />
                          {lyricsTranslateTarget !== "off" && (
                            <span>{lyricsTranslateTarget === "fa" ? "فا" : "EN"}</span>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setLyricsSearchOpen((p) => !p)}
                        aria-label={t("navSearch")}
                        className={`sf-lg-control-btn h-8 w-8 rounded-full flex items-center justify-center cursor-pointer ${
                          lyricsSearchOpen ? "bg-white text-slate-950" : "bg-white/14 text-white"
                        }`}
                      >
                        <MagnifyingGlassIcon size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setLyricsOffsetSheetOpen(true)}
                        aria-label={t("lyricsSyncOffset")}
                        className={`sf-lg-control-btn relative h-8 w-8 rounded-full flex items-center justify-center cursor-pointer ${
                          lyricsOffsetSheetOpen ? "bg-white text-slate-950" : "bg-white/14 text-white"
                        }`}
                      >
                        <FadersIcon size={15} aria-hidden="true" />
                        {lyricsOffsetMs !== 0 && (
                          <span className="absolute top-1 end-1 h-1.5 w-1.5 rounded-full bg-amber-400" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setContextMenuOpen(true)}
                        aria-label="Track options"
                        className="sf-lg-control-btn h-8 w-8 rounded-full bg-white/14 text-white flex items-center justify-center cursor-pointer"
                      >
                        <DotsThreeIcon size={17} weight="bold" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isRadioActive ? (
                        <div
                          data-testid="radio-active-split-pill"
                          className="sf-radio-split-in h-9 inline-flex items-center rounded-full border border-white bg-white text-black px-2.5 text-[11px] font-bold shadow-[0_4px_14px_rgba(255,255,255,0.22)]"
                        >
                          <span className="inline-flex items-center gap-1 whitespace-nowrap">
                            <CheckIcon size={13} weight="bold" aria-hidden="true" />
                            <span>{lang === "fa" ? "رادیو فعال" : "Radio On"}</span>
                          </span>
                          <span
                            aria-hidden="true"
                            data-testid="radio-active-divider"
                            className="mx-2 h-3.5 w-px shrink-0 bg-black/20 rounded-full"
                          />
                          <button
                            type="button"
                            data-testid="radio-rebuild-btn"
                            disabled={radioLoading}
                            aria-label={lang === "fa" ? "بازسازی رادیو" : "Rebuild Radio"}
                            title={lang === "fa" ? "بازسازی رادیو" : "Rebuild Radio"}
                            onContextMenu={(e) => e.preventDefault()}
                            onPointerDown={() => {
                              if (radioLoading) return;
                              clearRadioHintTimers();
                              radioHoldConsumedRef.current = false;
                              radioHoldTimerRef.current = window.setTimeout(() => {
                                radioHoldConsumedRef.current = true;
                                setRadioRebuildHintOpen(true);
                                void triggerHapticFeedback("selection");
                              }, 220);
                            }}
                            onPointerUp={() => {
                              if (radioHoldTimerRef.current !== null) {
                                window.clearTimeout(radioHoldTimerRef.current);
                                radioHoldTimerRef.current = null;
                              }
                              if (radioHoldConsumedRef.current) {
                                radioHideTimerRef.current = window.setTimeout(() => {
                                  setRadioRebuildHintOpen(false);
                                }, 1800);
                              }
                            }}
                            onPointerCancel={() => {
                              if (radioHoldTimerRef.current !== null) {
                                window.clearTimeout(radioHoldTimerRef.current);
                                radioHoldTimerRef.current = null;
                              }
                              if (radioHoldConsumedRef.current) {
                                radioHideTimerRef.current = window.setTimeout(() => {
                                  setRadioRebuildHintOpen(false);
                                }, 1800);
                              }
                            }}
                            onMouseEnter={() => {
                              if (typeof window !== "undefined" && window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) {
                                setRadioRebuildHintOpen(true);
                              }
                            }}
                            onMouseLeave={() => {
                              clearRadioHintTimers();
                              setRadioRebuildHintOpen(false);
                            }}
                            onClick={() => {
                              if (radioHoldConsumedRef.current) {
                                radioHoldConsumedRef.current = false;
                                return;
                              }
                              clearRadioHintTimers();
                              setRadioRebuildHintOpen(false);
                              void rebuildQueueRadio();
                            }}
                            className="inline-flex items-center justify-center rounded-full -my-1 -me-1 px-1.5 py-1 text-black/85 hover:text-black active:scale-[0.94] transition-transform duration-150 cursor-pointer select-none disabled:opacity-55"
                          >
                            <ArrowsClockwiseIcon
                              size={14}
                              weight="bold"
                              className={radioLoading ? "animate-spin shrink-0" : "shrink-0 transition-transform duration-200"}
                              aria-hidden="true"
                            />
                            <span
                              data-testid="radio-rebuild-hint"
                              data-open={radioRebuildHintOpen || radioLoading ? "true" : "false"}
                              className="sf-radio-rebuild-label text-[10.5px] font-bold"
                            >
                              <span className="overflow-hidden whitespace-nowrap">
                                {radioLoading
                                  ? (lang === "fa" ? "در حال بازسازی..." : "Rebuilding...")
                                  : (lang === "fa" ? "بازسازی رادیو" : "Rebuild Radio")}
                              </span>
                            </span>
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={radioLoading}
                          aria-pressed={false}
                          onClick={() => {
                            void triggerQueueRadio();
                          }}
                          className="sf-lg-control-btn h-9 inline-flex items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-bold transition-[transform,background-color,border-color] cursor-pointer disabled:opacity-60 bg-white/14 hover:bg-white/22 border-white/15 text-white"
                        >
                          <BroadcastIcon
                            size={14}
                            weight="bold"
                            className={radioLoading ? "animate-pulse" : undefined}
                            aria-hidden="true"
                          />
                          <span className="whitespace-nowrap">
                            {radioLoading
                              ? (lang === "fa" ? "در حال ساخت..." : "Starting...")
                              : (lang === "fa" ? "شروع رادیو" : "Start Radio")}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setContextMenuOpen(true)}
                        aria-label="Track options"
                        className="sf-lg-control-btn h-9 w-9 rounded-full bg-white/14 text-white flex items-center justify-center cursor-pointer shrink-0"
                      >
                        <DotsThreeIcon size={18} weight="bold" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Staged Panel Body (waits for initial sleeve collapse before mounting heavy DOM) */}
                {isPanelOpen && panelReady && (
                  activePanelTab === "lyrics" ? (
                    <div key="panel-lyrics" className="sf-lg-panel-content-in flex-1 min-h-0 flex flex-col">
                      <LyricsPanel
                        key={currentTrack.id}
                        fullScreen
                        darkSurface
                        borderless
                        hideToolbar
                        externalSearchOpen={lyricsSearchOpen}
                        onExternalSearchOpenChange={setLyricsSearchOpen}
                        externalToolsOpen={lyricsToolsOpen}
                        onExternalToolsOpenChange={setLyricsToolsOpen}
                        externalSourcesOpen={lyricsSourcesOpen}
                        onExternalSourcesOpenChange={setLyricsSourcesOpen}
                        externalTranslateTarget={lyricsTranslateTarget}
                        onExternalTranslateTargetChange={setLyricsTranslateTarget}
                        showControls={false}
                        className="h-full"
                      />
                    </div>
                  ) : (
                    <div key="panel-queue" className="sf-lg-panel-content-in flex-1 min-h-0 flex flex-col">
                      <div className="flex items-baseline gap-2 pb-1 shrink-0 min-w-0">
                        <h3 className="text-lg font-extrabold text-white">
                          {lang === "fa" ? "صف پخش" : "Queue"}
                        </h3>
                        <span className="text-xs font-medium text-white/60 tabular-nums">
                          {queue.length} {t("tracksCount")}
                        </span>
                      </div>
                      <p className="text-start text-xs font-medium text-white/60 pb-2 truncate shrink-0">
                        {isRadioActive
                          ? lang === "fa"
                            ? `رادیوی «${seedTitle}» فعال است (${queue.length} آهنگ در صف)`
                            : `${seedTitle} Radio is active (${queue.length} tracks in queue)`
                          : hasGenuineAlbum
                            ? lang === "fa"
                              ? `ادامه از: ${album}`
                              : `Next from: ${album}`
                            : isLocalOrDownloaded
                              ? lang === "fa"
                                ? "ادامه از: دانلودها"
                                : "Next from: Downloads"
                              : lang === "fa"
                                ? "قطعات بعدی صف"
                                : "Up Next"}
                      </p>

                      <LiquidGlassQueueList
                        queue={queue}
                        currentTrackId={currentTrack.id}
                        onPlay={(tr) => playTrack(tr, queue, undefined, undefined, playbackContextId)}
                      />
                    </div>
                  )
                )}
              </div>
            </div>

            {/* 2. PERSISTENT ANCHORED BOTTOM CONTROLS (zero vertical jump across Hero / Lyrics / Queue) */}
            <div className="shrink-0 px-6 pb-[max(1rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+0.65rem))] pt-1 relative z-20 space-y-2.5">
              {/* Liquid Glass Tactile Pill Scrubber */}
              <LiquidGlassPillScrubber
                defaultDuration={safeDuration}
                statusLabel={mobileTab === "lyrics" && !isCrossfading ? null : statusBadge}
                isCrossfading={isCrossfading}
                onScrubbingChange={setIsScrubbing}
              />

              {/* Persistent Tactile Transport Controls */}
              <div className="flex items-center justify-around px-2">
                <LiquidGlassTransportButton
                  onClick={triggerPrevTrack}
                  aria-label={t("prevTrack")}
                  className="sf-lg-control-btn h-12 w-12 min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-white cursor-pointer"
                >
                  <LiquidGlassSkipGlyph
                    direction="prev"
                    isRtl={dir === "rtl"}
                    tapCount={prevTapCount}
                    size={mobileTab === "hero" ? 34 : 28}
                  />
                </LiquidGlassTransportButton>

                <LiquidGlassTransportButton
                  onClick={() => {
                    void triggerHapticFeedback("playPause");
                    togglePlay();
                  }}
                  aria-label={isPlaying ? t("pause") : t("play")}
                  className="sf-lg-control-btn h-14 w-14 min-h-[48px] min-w-[48px] rounded-full flex items-center justify-center text-white cursor-pointer"
                >
                  {(pressed) => (
                    <LiquidGlassPlayPauseGlyph
                      isPlaying={isPlaying}
                      isBuffering={isBuffering}
                      variant="expanded"
                      pressed={pressed}
                      size={mobileTab === "hero" ? 38 : 32}
                    />
                  )}
                </LiquidGlassTransportButton>

                <LiquidGlassTransportButton
                  onClick={triggerNextTrack}
                  aria-label={t("nextTrack")}
                  className="sf-lg-control-btn h-12 w-12 min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-white cursor-pointer"
                >
                  <LiquidGlassSkipGlyph
                    direction="next"
                    isRtl={dir === "rtl"}
                    tapCount={nextTapCount}
                    size={mobileTab === "hero" ? 34 : 28}
                  />
                </LiquidGlassTransportButton>
              </div>

              {/* Volume Bar (shown on Hero view to maximize Lyrics/Queue reading height) */}
              {mobileTab === "hero" && (
                <LiquidGlassVolumeBar
                  volume={volume}
                  muted={muted}
                  label={t("volume")}
                  onToggleMute={toggleMute}
                  onVolumeChange={setVolume}
                />
              )}

              {/* Persistent Anchored Bottom Utility Row (Lyrics | Output or QueueMode | Queue) */}
              <div className="space-y-0.5">
                <div className="flex items-center justify-between gap-2 px-1">
                  <button
                    type="button"
                    data-testid="mobile-tab-lyrics"
                    aria-pressed={mobileTab === "lyrics"}
                    onClick={() => {
                      void triggerHapticFeedback("selection");
                      if (mobileTab === "lyrics") {
                        setMobileTab("hero");
                      } else {
                        setQueueOpen(false);
                        setMobileTab("lyrics");
                      }
                    }}
                    aria-label={mobileTab === "lyrics" ? t("nowPlaying") : t("showLyrics")}
                    className={`sf-lg-utility-pill h-11 w-11 min-h-[44px] min-w-[44px] rounded-2xl flex items-center justify-center cursor-pointer shrink-0 ${
                      mobileTab === "lyrics"
                        ? "bg-white text-slate-950 shadow-md"
                        : "text-white/75 hover:text-white hover:bg-white/10"
                    }`}
                  >
                    <QuotesIcon size={21} weight="fill" aria-hidden="true" />
                  </button>

                  {mobileTab === "queue" ? (
                    <div
                      role="group"
                      aria-label={lang === "fa" ? "کنترل‌های صف پخش" : "Queue playback controls"}
                      data-testid="queue-mode-split-pill"
                      className="inline-flex items-center gap-1 p-1 rounded-full bg-black/30 border border-white/[0.15] backdrop-blur-xl h-11 shadow-[0_6px_22px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.18)]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("modeToggle");
                          toggleShuffle();
                        }}
                        aria-label={t("shuffle")}
                        aria-pressed={shuffle}
                        className={`h-9 min-w-[46px] px-3 rounded-full flex items-center justify-center transition-[transform,background-color,color,box-shadow] duration-150 cursor-pointer active:scale-[0.94] ${
                          shuffle
                            ? "bg-white text-slate-950 ring-1 ring-white/80 shadow-[0_2px_12px_rgba(255,255,255,0.26)]"
                            : "bg-white/[0.06] text-white/75 hover:text-white hover:bg-white/[0.14]"
                        }`}
                      >
                        <ShuffleIcon size={17} weight="bold" aria-hidden="true" />
                      </button>

                      <span
                        aria-hidden="true"
                        data-testid="queue-mode-divider-1"
                        className="h-4 w-px shrink-0 bg-white/18 rounded-full"
                      />

                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("modeToggle");
                          cycleRepeat();
                        }}
                        aria-label={`${t("repeat")}: ${repeat}`}
                        aria-pressed={repeat !== "off"}
                        className={`h-9 min-w-[46px] px-3 rounded-full flex items-center justify-center transition-[transform,background-color,color,box-shadow] duration-150 cursor-pointer active:scale-[0.94] ${
                          repeat !== "off"
                            ? "bg-white text-slate-950 ring-1 ring-white/80 shadow-[0_2px_12px_rgba(255,255,255,0.26)]"
                            : "bg-white/[0.06] text-white/75 hover:text-white hover:bg-white/[0.14]"
                        }`}
                      >
                        {repeat === "one" ? (
                          <RepeatOnceIcon size={17} weight="bold" aria-hidden="true" />
                        ) : (
                          <RepeatIcon size={17} weight="bold" aria-hidden="true" />
                        )}
                      </button>

                      <span
                        aria-hidden="true"
                        data-testid="queue-mode-divider-2"
                        className="h-4 w-px shrink-0 bg-white/18 rounded-full"
                      />

                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("selection");
                          setAutoMixEnabled(!autoMixEnabled);
                        }}
                        aria-label={lang === "fa" ? "ساندیفای میکس" : "Soundify Mix"}
                        aria-pressed={autoMixEnabled}
                        className={`h-9 min-w-[46px] px-3 rounded-full flex items-center justify-center transition-[transform,background-color,color,box-shadow] duration-150 cursor-pointer active:scale-[0.94] ${
                          autoMixEnabled
                            ? "bg-white text-slate-950 ring-1 ring-white/80 shadow-[0_2px_12px_rgba(255,255,255,0.26)]"
                            : "bg-white/[0.06] text-white/75 hover:text-white hover:bg-white/[0.14]"
                        }`}
                      >
                        <InfinityIcon size={17} weight="bold" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        void triggerHapticFeedback("selection");
                        if (outputDevice.permissionNeeded) {
                          void requestBluetoothNamesIfNeeded();
                        }
                        toggleDevicePicker();
                      }}
                      aria-label={t("devicesTitle")}
                      className="sf-lg-utility-pill h-11 w-12 min-h-[44px] min-w-[44px] rounded-2xl flex items-center justify-center text-white/85 hover:text-white hover:bg-white/10 cursor-pointer"
                    >
                      <LiquidGlassOutputGlyph
                        device={outputDevice}
                        isRemoteActive={isRemotePlaybackActive}
                        size={22}
                      />
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="mobile-tab-queue"
                    aria-pressed={mobileTab === "queue"}
                    onClick={() => {
                      void triggerHapticFeedback("selection");
                      if (mobileTab === "queue") {
                        setQueueOpen(false);
                        setMobileTab("hero");
                      } else {
                        setQueueOpen(true);
                        setMobileTab("queue");
                      }
                    }}
                    aria-label={mobileTab === "queue" ? t("nowPlaying") : t("queue")}
                    className={`sf-lg-utility-pill relative h-11 w-11 min-h-[44px] min-w-[44px] rounded-2xl flex items-center justify-center cursor-pointer shrink-0 ${
                      mobileTab === "queue"
                        ? "bg-white text-slate-950 shadow-md"
                        : "text-white/75 hover:text-white hover:bg-white/10"
                    }`}
                  >
                    <QueueIcon size={21} weight="bold" aria-hidden="true" />
                  </button>
                </div>

                {mobileTab === "hero" && (
                  <div className="flex justify-center">
                    {isRemotePlaybackActive ? (
                      <div
                        data-testid="nowplaying-bottom-remote-pill"
                        className="inline-flex items-center gap-2 rounded-full bg-white/[0.1] backdrop-blur-xl border border-white/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_6px_22px_rgba(0,0,0,0.28)] ps-3 pe-1.5 py-1 text-[11px] max-w-full overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            void triggerHapticFeedback("selection");
                            if (outputDevice.permissionNeeded) {
                              void requestBluetoothNamesIfNeeded();
                            }
                            toggleDevicePicker();
                          }}
                          className="inline-flex items-center gap-1.5 min-w-0 text-white/80 hover:text-white font-medium cursor-pointer"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0" aria-hidden="true" />
                          <span className="truncate max-w-[140px]">{outputDeviceLabel}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void triggerHapticFeedback("selection");
                            void transferToThisDevice();
                          }}
                          className="rounded-full bg-white text-slate-950 px-2.5 py-0.5 text-[10.5px] font-bold whitespace-nowrap cursor-pointer shrink-0 active:scale-95 transition-transform"
                        >
                          {t("playOnThisDevice")}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          void triggerHapticFeedback("selection");
                          if (outputDevice.permissionNeeded) {
                            void requestBluetoothNamesIfNeeded();
                          }
                          toggleDevicePicker();
                        }}
                        className="px-3 py-0.5 text-[11px] font-medium text-white/60 hover:text-white/90 truncate max-w-[68%] cursor-pointer"
                      >
                        {outputDeviceLabel}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* =================================================================
          FLOATING LIQUID GLASS CONTEXT MENU + SLEEP TIMER SUBMENU
         ================================================================= */}
      {contextMenuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Track Options"
          className="sf-lg-sheet-backdrop fixed inset-0 z-[70] flex items-center justify-end lg:justify-start p-5 lg:ps-16 bg-black/45"
          onClick={() => {
            setContextMenuOpen(false);
            setContextMenuPage("main");
          }}
        >
          <div
            className="sf-lg-glass-menu sf-lg-menu-pop relative overflow-hidden w-full max-w-[280px] rounded-[28px] text-white divide-y divide-white/[0.08]"
            onClick={(e) => e.stopPropagation()}
          >
            <div key={contextMenuPage} className="sf-lg-subview-in max-h-[85dvh] overflow-y-auto overscroll-contain divide-y divide-white/[0.08]">
            {contextMenuPage === "sleep" ? (
              <>
                <div className="flex items-center gap-2.5 px-4 py-3.5">
                  <button
                    type="button"
                    onClick={() => setContextMenuPage("main")}
                    aria-label={lang === "fa" ? "بازگشت" : "Back"}
                    className="h-8 w-8 rounded-full flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
                  >
                    {lang === "fa" ? (
                      <CaretRightIcon size={17} weight="bold" aria-hidden="true" />
                    ) : (
                      <CaretLeftIcon size={17} weight="bold" aria-hidden="true" />
                    )}
                  </button>
                  <div className="min-w-0">
                    <p className="text-sm font-extrabold leading-tight">
                      {lang === "fa" ? "تایمر خواب" : "Sleep timer"}
                    </p>
                    <p className="text-[11px] text-white/78 leading-tight mt-0.5">
                      {lang === "fa" ? "توقف پخش پس از زمان مشخص" : "Pause playback after a while"}
                    </p>
                  </div>
                </div>

                <div className="py-1">
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("selection");
                      startSleepTimerAfterCurrentSong(currentTrack.id);
                      setContextMenuOpen(false);
                      setContextMenuPage("main");
                    }}
                    className="w-full flex items-center justify-between px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <span>{lang === "fa" ? "بعد از همین آهنگ" : "After this song"}</span>
                    {sleepTimer.mode === "after_song" && (
                      <CheckIcon size={16} weight="bold" className="text-emerald-400" aria-hidden="true" />
                    )}
                  </button>

                  {[15, 30, 45, 60].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => {
                        void triggerHapticFeedback("selection");
                        startSleepTimerMinutes(mins);
                        setContextMenuOpen(false);
                        setContextMenuPage("main");
                      }}
                      className="w-full flex items-center justify-between px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                    >
                      <span>
                        {mins === 60
                          ? lang === "fa"
                            ? "۱ ساعت"
                            : "1 hour"
                          : lang === "fa"
                            ? `${mins} دقیقه`
                            : `${mins} minutes`}
                      </span>
                    </button>
                  ))}

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const val = parseInt(customSleepMinutes, 10);
                      if (Number.isFinite(val) && val > 0) {
                        void triggerHapticFeedback("selection");
                        startSleepTimerMinutes(val);
                        setContextMenuOpen(false);
                        setContextMenuPage("main");
                      }
                    }}
                    className="flex items-center gap-2 px-4 py-2.5"
                  >
                    <input
                      type="number"
                      min={1}
                      max={480}
                      value={customSleepMinutes}
                      onChange={(e) => setCustomSleepMinutes(e.target.value)}
                      aria-label={lang === "fa" ? "مدت دلخواه (دقیقه)" : "Custom minutes"}
                      className="w-16 rounded-xl bg-white/10 border border-white/15 px-2.5 py-1 text-xs font-mono text-white text-center focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="flex-1 rounded-xl bg-white/16 hover:bg-white/24 px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                    >
                      {lang === "fa" ? "شروع دلخواه (دقیقه)" : "Set Custom"}
                    </button>
                  </form>
                </div>

                <div className="py-1">
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("selection");
                      setSleepTimerFadeOut(!sleepTimer.fadeOut);
                    }}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <span className="flex items-center gap-2.5">
                      <CheckIcon
                        size={16}
                        weight="bold"
                        className={sleepTimer.fadeOut ? "text-emerald-400 opacity-100" : "opacity-25"}
                        aria-hidden="true"
                      />
                      <span>{lang === "fa" ? "کم شدن نرم صدا هنگام توقف" : "Fade out before pausing"}</span>
                    </span>
                  </button>
                  {sleepTimer.mode !== "off" && (
                    <button
                      type="button"
                      onClick={() => {
                        cancelSleepTimer();
                        setContextMenuOpen(false);
                        setContextMenuPage("main");
                      }}
                      className="w-full px-4 py-3 text-sm font-bold text-rose-300 hover:bg-white/10 transition-colors cursor-pointer text-start"
                    >
                      {lang === "fa" ? "لغو تایمر خواب" : "Cancel sleep timer"}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                {/* Top Share Row — truly centered relative to menu box */}
                <div className="relative flex items-center justify-center px-12 py-3">
                  <button
                    type="button"
                    data-testid="now-playing-menu-share-btn"
                    onClick={() => {
                      void handleShare();
                    }}
                    className="flex flex-col items-center justify-center gap-1 px-6 py-1.5 rounded-2xl hover:bg-white/10 transition-[transform,background-color] duration-150 active:scale-[0.96] cursor-pointer"
                  >
                    {copiedShare ? (
                      <CheckIcon size={20} weight="bold" className="text-emerald-400" aria-hidden="true" />
                    ) : (
                      <ShareNetworkIcon size={20} aria-hidden="true" />
                    )}
                    <span className="text-xs font-semibold">
                      {copiedShare ? t("copiedLink") : t("share")}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setContextMenuOpen(false)}
                    aria-label={t("close")}
                    className="absolute end-3 top-1/2 -translate-y-1/2 h-8 w-8 rounded-full flex items-center justify-center text-white/78 hover:text-white hover:bg-white/10 transition-[transform,background-color,color] duration-150 active:scale-[0.93] cursor-pointer"
                  >
                    <XIcon size={16} weight="bold" aria-hidden="true" />
                  </button>
                </div>

                <div className="py-1 select-none">
                  <button
                    type="button"
                    onClick={() => {
                      setContextMenuOpen(false);
                      void triggerHapticFeedback("selection");
                      openPlaylistPicker(currentTrack);
                    }}
                    className="w-full flex items-center gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start select-none"
                  >
                    <ListPlusIcon size={19} aria-hidden="true" />
                    <span>{t("addToPlaylist")}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setContextMenuOpen(false);
                      void triggerHapticFeedback("selection");
                      if (
                        downloadStatus === "downloading" ||
                        downloadStatus === "queued" ||
                        downloadStatus === "paused"
                      ) {
                        cancelTrackDownload(currentTrack.id);
                      } else if (downloadStatus !== "downloaded") {
                        void startTrackDownload(currentTrack);
                      }
                    }}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start select-none"
                  >
                    <span className="flex items-center gap-3">
                      <DownloadSimpleIcon size={19} aria-hidden="true" />
                      <span>
                        {downloadStatus === "downloaded"
                          ? t("downloaded")
                          : downloadStatus === "downloading"
                            ? lang === "fa"
                              ? `لغو دانلود (${downloadProgress}%)`
                              : `Cancel Download (${downloadProgress}%)`
                            : downloadStatus === "queued" || downloadStatus === "paused"
                              ? lang === "fa"
                                ? "لغو دانلود"
                                : "Cancel Download"
                              : t("downloadTrack")}
                      </span>
                    </span>
                    {downloadStatus === "downloaded" && (
                      <CheckIcon size={16} weight="bold" className="text-emerald-400" aria-hidden="true" />
                    )}
                    {(downloadStatus === "downloading" ||
                      downloadStatus === "queued" ||
                      downloadStatus === "paused") && (
                      <XIcon size={16} weight="bold" className="text-rose-400" aria-hidden="true" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setContextMenuOpen(false);
                      void triggerHapticFeedback("selection");
                      const detected = splitTrackArtists(artist, title);
                      openNewUiArtistProfile(artist, currentTrack, { artists: detected });
                    }}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    {(() => {
                      const detected = splitTrackArtists(artist, title);
                      const isMulti = detected.length >= 2;
                      return (
                        <span className="flex items-center gap-3 min-w-0">
                          <UserIcon size={19} className="shrink-0" aria-hidden="true" />
                          <span className="min-w-0">
                            <span className="block">
                              {isMulti
                                ? lang === "fa"
                                  ? `انتخاب خواننده (${detected.length} نفر)`
                                  : `Select Artist (${detected.length})`
                                : lang === "fa"
                                  ? "صفحه خواننده"
                                  : "Open Artist"}
                            </span>
                            <span className="block truncate text-[11px] text-white/78">
                              {isMulti ? detected.join(" • ") : artist}
                            </span>
                          </span>
                        </span>
                      );
                    })()}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setContextMenuOpen(false);
                      setSongInfoOpen(true);
                    }}
                    className="w-full flex items-center gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <InfoIcon size={19} aria-hidden="true" />
                    <span>{lang === "fa" ? "اطلاعات آهنگ" : "Song Info"}</span>
                  </button>
                </div>

                <div className="py-1">
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("modeToggle");
                      toggleShuffle();
                    }}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <span className="flex items-center gap-3">
                      <ShuffleIcon size={19} aria-hidden="true" />
                      <span>{t("shuffle")}</span>
                    </span>
                    <span className="text-xs font-bold text-white/78">
                      {shuffle ? (lang === "fa" ? "روشن" : "On") : lang === "fa" ? "خاموش" : "Off"}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("modeToggle");
                      cycleRepeat();
                    }}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <span className="flex items-center gap-3">
                      {repeat === "one" ? (
                        <RepeatOnceIcon size={19} aria-hidden="true" />
                      ) : (
                        <RepeatIcon size={19} aria-hidden="true" />
                      )}
                      <span>{t("repeat")}</span>
                    </span>
                    <span className="text-xs font-bold text-white/78 capitalize">{repeat}</span>
                  </button>

                  <button
                    type="button"
                    onClick={cyclePlaybackSpeed}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <span className="flex items-center gap-3">
                      <GaugeIcon size={19} aria-hidden="true" />
                      <span>{t("speed")}</span>
                    </span>
                    <span className="text-xs font-mono font-bold text-white/80">{playbackRate}x</span>
                  </button>
                </div>

                <div className="py-1">
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("selection");
                      setContextMenuPage("sleep");
                    }}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <span className="flex items-center gap-3">
                      <MoonStarsIcon size={19} aria-hidden="true" />
                      <span>{lang === "fa" ? "تایمر خواب" : "Sleep timer"}</span>
                    </span>
                    {sleepTimer.mode !== "off" && (
                      <span className="text-xs font-mono font-bold text-emerald-300">
                        {sleepTimer.mode === "after_song"
                          ? "1 song"
                          : formatRemainingTimer(sleepTimer.remainingSec)}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setContextMenuOpen(false);
                      setLyricsOffsetSheetOpen(true);
                    }}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <span className="flex items-center gap-3">
                      <FadersIcon size={19} aria-hidden="true" />
                      <span>{t("lyricsSyncOffset")}</span>
                    </span>
                    {lyricsOffsetMs !== 0 && (
                      <span className="text-xs font-mono font-bold text-amber-300">
                        {(lyricsOffsetMs / 1000).toFixed(1)}s
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setContextMenuOpen(false);
                      setQueueOpen(false);
                      setMobileTab("lyrics");
                      setDesktopTab("lyrics");
                      setLyricsSourcesOpen(true);
                    }}
                    className="w-full flex items-center gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <ListDashesIcon size={19} aria-hidden="true" />
                    <span>{t("lyricsSources")}</span>
                  </button>

                  {lyrics.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const alreadyOnLyrics = mobileTab === "lyrics" && !queueOpen;
                        setContextMenuOpen(false);
                        setQueueOpen(false);
                        setMobileTab("lyrics");
                        setDesktopTab("lyrics");
                        if (alreadyOnLyrics) {
                          window.dispatchEvent(new CustomEvent("soundify-open-lyric-studio"));
                        } else {
                          window.setTimeout(() => {
                            window.dispatchEvent(new CustomEvent("soundify-open-lyric-studio"));
                          }, 120);
                        }
                      }}
                      className="w-full flex items-center gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                    >
                      <VideoCameraIcon size={19} aria-hidden="true" />
                      <span>{lang === "fa" ? "ساخت استوری و ویدیو لیریک" : "Lyric Story & Video"}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setContextMenuOpen(false);
                      openAudioEffectsSheet();
                    }}
                    className="w-full flex items-center gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <FadersIcon size={19} aria-hidden="true" />
                    <span>{lang === "fa" ? "اکولایزر ۵ بانده و یکسان‌ساز صدا" : "5-Band Equalizer & Loudness"}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="player-theme-toggle"
                    onClick={togglePlayerTheme}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <span className="flex items-center gap-3">
                      <SparkleIcon size={19} aria-hidden="true" />
                      <span>{lang === "fa" ? "حالت ظاهری پلیر" : "Player Theme"}</span>
                    </span>
                    <span className="text-xs font-bold text-white/78">
                      {playerTheme === "simple"
                        ? lang === "fa"
                          ? "ساده (روان)"
                          : "Simple"
                        : lang === "fa"
                          ? "شیشه‌ای"
                          : "Glassy"}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="lyrics-keep-screen-on-toggle"
                    aria-pressed={keepLyricsScreenOn}
                    onClick={() => {
                      void triggerHapticFeedback("selection");
                      setKeepLyricsScreenOn((prev) => !prev);
                    }}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <span className="flex items-center gap-3">
                      <SunIcon
                        size={19}
                        weight={keepLyricsScreenOn ? "fill" : "regular"}
                        className={keepLyricsScreenOn ? "text-amber-300" : undefined}
                        aria-hidden="true"
                      />
                      <span>{lang === "fa" ? "روشن نگه داشتن صفحه (لایریک)" : "Keep Screen On (Lyrics)"}</span>
                    </span>
                    <span className={`text-xs font-bold ${keepLyricsScreenOn ? "text-amber-300" : "text-white/78"}`}>
                      {keepLyricsScreenOn ? (lang === "fa" ? "روشن" : "On") : lang === "fa" ? "خاموش" : "Off"}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={radioLoading}
                    onClick={() => {
                      setContextMenuOpen(false);
                      void startSongRadio(currentTrack);
                    }}
                    className="w-full flex items-center gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start disabled:opacity-50"
                  >
                    <BroadcastIcon size={19} aria-hidden="true" />
                    <span>{lang === "fa" ? "شروع رادیو این آهنگ" : "Start Song Radio"}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setContextMenuOpen(false);
                      setDevicePickerOpen(true);
                    }}
                    className="w-full flex items-center gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <BroadcastIcon size={19} aria-hidden="true" />
                    <span>{t("devicesTitle")}</span>
                  </button>

                  <Link
                    href={getTrackDetailHref(currentTrack.id)}
                    onClick={() => {
                      setContextMenuOpen(false);
                      setExpanded(false);
                    }}
                    className="w-full flex items-center gap-3 px-4 py-3 text-sm font-medium hover:bg-white/10 transition-colors cursor-pointer text-start"
                  >
                    <ChatCircleTextIcon size={19} aria-hidden="true" />
                    <span>{t("openTrackPage")}</span>
                  </Link>
                </div>
              </>
            )}
            </div>
          </div>
        </div>
      )}

      {/* =================================================================
          SONG INFO MODAL DIALOG
         ================================================================= */}
      {songInfoOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lang === "fa" ? "اطلاعات آهنگ" : "Song Info"}
          className="sf-lg-sheet-backdrop fixed inset-0 z-[75] flex items-center justify-center p-6 bg-black/55"
          onClick={() => setSongInfoOpen(false)}
        >
          <div
            className="sf-lg-glass-menu sf-lg-menu-pop relative w-full max-w-[320px] rounded-[24px] shadow-2xl text-white divide-y divide-white/[0.08] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 text-center space-y-1">
              <p className="text-base font-extrabold">{lang === "fa" ? "اطلاعات آهنگ" : "Song Info"}</p>
              <p className="text-xs font-semibold text-white truncate">{title}</p>
              <button
                type="button"
                onClick={() => {
                  setSongInfoOpen(false);
                  openNewUiArtistProfile(artist, currentTrack);
                }}
                className="text-xs text-white/78 hover:text-white underline-offset-4 hover:underline cursor-pointer truncate max-w-full"
              >
                {artist}
              </button>
            </div>

            <div className="divide-y divide-white/[0.07] text-xs">
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <span className="text-white/78">{lang === "fa" ? "آلبوم" : "Album"}</span>
                <span className="font-semibold text-end truncate max-w-[180px]">
                  {hasGenuineAlbum
                    ? album
                    : isLocalOrDownloaded
                      ? lang === "fa"
                        ? "دانلودها"
                        : "Downloads"
                      : lang === "fa"
                        ? "تک‌آهنگ"
                        : "Single"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <span className="text-white/78">{lang === "fa" ? "مدت زمان" : "Duration"}</span>
                <span className="font-mono font-semibold">{formatDuration(safeDuration)}</span>
              </div>
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <span className="text-white/78">{lang === "fa" ? "تعداد پخش" : "Plays"}</span>
                <span className="font-semibold tabular-nums">
                  {currentTrack.playsCount > 0 ? currentTrack.playsCount : isExternalTrack(currentTrack) ? "—" : "0"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <span className="text-white/78">{lang === "fa" ? "لایک‌ها" : "Likes"}</span>
                <span className="font-semibold tabular-nums">{effectiveLikesCount}</span>
              </div>
              <div className="flex items-center justify-between gap-4 px-5 py-3">
                <span className="text-white/78">{lang === "fa" ? "وضعیت فایل" : "Storage"}</span>
                <span className="font-semibold">
                  {isLocalOrDownloaded
                    ? lang === "fa"
                      ? "ذخیره آفلاین"
                      : "Downloaded"
                    : lang === "fa"
                      ? "پخش آنلاین"
                      : "Online Stream"}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setSongInfoOpen(false)}
              className="w-full py-3.5 text-sm font-bold text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              {lang === "fa" ? "بستن" : "Done"}
            </button>
          </div>
        </div>
      )}

      {/* =================================================================
          LYRICS OFFSET BOTTOM SHEET
         ================================================================= */}
      {lyricsOffsetSheetOpen && (
        <div role="dialog" aria-modal="true" aria-label={t("lyricsSyncOffset")} className="fixed inset-0 z-[75] flex items-end justify-center">
          <div ref={lyricsOffsetBackdropRef} data-sheet-backdrop="true" onClick={() => requestCloseLyricsOffset()} aria-hidden="true" className="sf-lg-sheet-backdrop fixed inset-0 bg-black/45" />
          <div ref={lyricsOffsetSheetRef} {...lyricsOffsetDragHandlers} className="sf-lg-glass-menu relative overflow-hidden z-10 w-full max-w-lg rounded-t-[28px] px-6 pt-1.5 pb-[max(1.5rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.25rem))] text-white space-y-5 touch-none select-none" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-center">
              <div
                data-sheet-drag-handle="true"
                aria-hidden="true"
                className="h-8 w-28 mx-auto flex items-center justify-center touch-none cursor-grab active:cursor-grabbing"
              >
                <span className="h-[4.5px] w-10 rounded-full bg-white/35" />
              </div>
            </div>

            <div>
              <h3 className="text-base font-extrabold">{t("lyricsSyncOffset")}</h3>
              <p className="text-xs text-white/78 mt-0.5">
                {lang === "fa"
                  ? "مقادیر مثبت متن آهنگ را دیرتر نمایش می‌دهند"
                  : "Positive values show lyrics later"}
              </p>
            </div>

            <div className="rounded-2xl bg-white/[0.08] border border-white/10 px-4 py-4 space-y-3" dir="ltr">
              <p className="text-center text-base font-bold font-mono tabular-nums">
                {lyricsOffsetMs >= 0 ? "+" : ""}
                {(lyricsOffsetMs / 1000).toFixed(1)} s
              </p>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => adjustLyricsOffset(-500)}
                  aria-label="Decrease offset"
                  className="h-9 w-9 rounded-full flex items-center justify-center text-white/85 hover:bg-white/12 cursor-pointer shrink-0"
                >
                  <MinusIcon size={17} weight="bold" aria-hidden="true" />
                </button>
                <div className="relative flex-1 flex items-center h-6">
                  <div className="relative w-full h-1.5 rounded-full bg-white/20 overflow-hidden">
                    <div
                      className="h-full bg-white rounded-full"
                      style={{
                        width: `${Math.max(0, Math.min(100, ((lyricsOffsetMs + 5000) / 10000) * 100))}%`,
                      }}
                    />
                  </div>
                  <input
                    type="range"
                    min={-5000}
                    max={5000}
                    step={100}
                    value={Math.max(-5000, Math.min(5000, lyricsOffsetMs))}
                    onChange={(e) => {
                      const nextMs = parseInt(e.target.value, 10);
                      adjustLyricsOffset(nextMs - lyricsOffsetMs);
                    }}
                    className="sf-lg-scrubber-range absolute inset-0 w-full h-full cursor-pointer"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => adjustLyricsOffset(500)}
                  aria-label="Increase offset"
                  className="h-9 w-9 rounded-full flex items-center justify-center text-white/85 hover:bg-white/12 cursor-pointer shrink-0"
                >
                  <PlusIcon size={17} weight="bold" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => adjustLyricsOffset(-lyricsOffsetMs)}
                className="flex-1 py-2.5 rounded-2xl bg-white/10 hover:bg-white/16 text-xs font-bold text-white/85 cursor-pointer"
              >
                {lang === "fa" ? "بازنشانی" : "Reset"}
              </button>
              <button
                type="button"
                onClick={() => {
                  void saveLyricsOffset(lyricsOffsetMs);
                  requestCloseLyricsOffset();
                }}
                className="flex-1 py-2.5 rounded-2xl bg-white text-slate-950 text-xs font-extrabold cursor-pointer"
              >
                {lang === "fa" ? "ذخیره و بستن" : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
