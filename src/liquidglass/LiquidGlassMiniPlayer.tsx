"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowsOutSimpleIcon,
  BroadcastIcon,
  MusicNotesSimpleIcon,
  QueueIcon,
  RepeatIcon,
  RepeatOnceIcon,
  ShuffleIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
} from "@phosphor-icons/react";
import { Slider } from "@/components/GlassControls";
import { DownloadButton } from "@/components/DownloadButton";
import { OptimizedTrackImage } from "@/components/OptimizedTrackImage";
import { useDeviceSync } from "@/context/DeviceSyncContext";
import { useI18n } from "@/context/I18nContext";
import { usePlayer, usePlayerProgress } from "@/context/PlayerContext";
import { useTrackDownload } from "@/lib/downloadManager";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { formatDuration } from "@/lib/lrc";
import { calculateElasticDrag, resolveSwipeAction, calculateVelocity } from "@/lib/touchGestures";
import {
  LiquidGlassPlayPauseGlyph,
  LiquidGlassSkipGlyph,
  LiquidGlassTransportButton,
} from "./LiquidGlassGlyphs";
import { pullLift } from "./motion";
import { captureMiniPlayerPillOrigin } from "./playerTransitionOrigin";

function MiniPlayerLyricOrArtist({ fallback }: { fallback: string }) {
  const { lyrics, isCrossfading } = usePlayer();
  const { lang, dir } = useI18n();
  const { activeLyricIndex } = usePlayerProgress();
  const uiAlign = dir === "rtl" ? "text-right" : "text-left";
  if (isCrossfading) {
    return (
      <p className={`sf-lg-automix-label-pulse max-w-full truncate ${uiAlign} text-[11.5px] font-semibold text-emerald-600 dark:text-emerald-300 leading-tight`}>
        <bdi>{lang === "fa" ? "در حال میکس..." : "Soundify Mix mixing..."}</bdi>
      </p>
    );
  }
  const activeLine = activeLyricIndex >= 0 ? lyrics[activeLyricIndex]?.text?.trim() : null;
  const displayText = activeLine || fallback;
  const isRtlText = /[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(displayText);
  return (
    <p
      dir={isRtlText ? "rtl" : "ltr"}
      className={`max-w-full truncate ${uiAlign} text-[11.5px] font-medium text-slate-600 dark:text-white/65 leading-tight`}
    >
      {displayText}
    </p>
  );
}

function MiniPlayerMobileProgress({
  defaultDuration,
  isCrossfading,
}: {
  defaultDuration: number;
  isCrossfading: boolean;
}) {
  const { dir } = useI18n();
  const { currentTime, duration } = usePlayerProgress();
  const safeDuration = Math.max(1, duration || defaultDuration || 1);
  const ratio = Math.max(0, Math.min(1, currentTime / safeDuration));

  if (isCrossfading) {
    return (
      <div
        aria-hidden="true"
        className="lg:hidden pointer-events-none absolute inset-x-5 bottom-0 h-[2.5px] overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.1]"
      >
        <div className="sf-lg-automix-bar h-full w-full rounded-full" />
        <div className="sf-lg-automix-sheen absolute inset-0 rounded-full" />
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className="lg:hidden pointer-events-none absolute inset-x-7 bottom-0 h-[1.5px] overflow-hidden rounded-full bg-black/[0.04] dark:bg-white/[0.05]"
    >
      <div
        className={`h-full w-full bg-slate-900/35 dark:bg-white/30 transition-transform duration-200 ease-out ${
          dir === "rtl" ? "origin-right" : "origin-left"
        }`}
        style={{ transform: `scaleX(${ratio})` }}
      />
    </div>
  );
}

function DesktopScrubber({
  defaultDuration,
  isCrossfading,
}: {
  defaultDuration: number;
  isCrossfading: boolean;
}) {
  const { seek } = usePlayer();
  const { currentTime, duration } = usePlayerProgress();
  const safeDuration = Math.max(1, duration || defaultDuration || 1);
  const [scrubbing, setScrubbing] = useState<number | null>(null);

  useEffect(() => {
    if (scrubbing === null) return;
    const handleRelease = () => setScrubbing(null);
    window.addEventListener("pointerup", handleRelease);
    window.addEventListener("pointercancel", handleRelease);
    return () => {
      window.removeEventListener("pointerup", handleRelease);
      window.removeEventListener("pointercancel", handleRelease);
    };
  }, [scrubbing]);

  const displayTime = scrubbing !== null ? scrubbing : Math.min(safeDuration, currentTime);

  return (
    <div className="hidden lg:flex items-center gap-2.5 w-full" dir="ltr" data-prevent-swipe="true">
      <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-white/55 w-9 text-end shrink-0">
        {formatDuration(displayTime)}
      </span>
      {isCrossfading && scrubbing === null ? (
        <div className="relative flex-1 min-w-0 h-[6px] rounded-full overflow-hidden bg-white/15">
          <div className="sf-lg-automix-bar absolute inset-0 rounded-full" />
          <div className="sf-lg-automix-sheen absolute inset-0 rounded-full" />
        </div>
      ) : (
        <div className="flex-1 min-w-0 flex items-center">
          <Slider
            aria-label="Track progress"
            min={0}
            max={safeDuration}
            step={0.5}
            value={displayTime}
            onPointerDown={() => setScrubbing(currentTime)}
            onValueChange={(val) => {
              setScrubbing(val);
              seek(val);
            }}
            onPointerUp={() => setScrubbing(null)}
          />
        </div>
      )}
      <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-white/55 w-9 shrink-0">
        {formatDuration(safeDuration)}
      </span>
    </div>
  );
}

export function LiquidGlassMiniPlayer() {
  const { t, pickText, dir } = useI18n();
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    isCrossfading,
    crossfadeFromTrack,
    duration,
    volume,
    muted,
    shuffle,
    repeat,
    togglePlay,
    next,
    prev,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    expanded,
    setExpanded,
    queueOpen,
    setQueueOpen,
  } = usePlayer();
  const {
    isRemotePlaybackActive,
    localizedActiveDeviceName,
    toggleDevicePicker,
    transferToThisDevice,
  } = useDeviceSync();

  const { isDownloading: isCurrentTrackDownloading, progress: currentTrackDownloadProgress } =
    useTrackDownload(currentTrack);

  const [nextTapCount, setNextTapCount] = useState(0);
  const [prevTapCount, setPrevTapCount] = useState(0);
  const [trackAnimDir, setTrackAnimDir] = useState<"next" | "prev">("next");
  const prevTrackIdRef = useRef<string | null>(null);
  const mobilePillRef = useRef<HTMLDivElement | null>(null);
  const mobileCoverRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; time: number; axis: "x" | "y" | null } | null>(null);
  const swipingDockRef = useRef(false);
  const swipingTimerRef = useRef<number | null>(null);
  const dockMotionRef = useRef<{
    dockTranslateX: number;
    dockTranslateY: number;
    pressed: boolean;
    swiping: boolean;
    rafId: number | null;
  }>({ dockTranslateX: 0, dockTranslateY: 0, pressed: false, swiping: false, rafId: null });

  const applyDockTransform = useCallback(() => {
    const el = mobilePillRef.current;
    const m = dockMotionRef.current;
    if (!el) return;
    el.style.transition = m.swiping
      ? "none"
      : "transform 0.38s cubic-bezier(0.22, 1, 0.36, 1)";
    const hasTransform = m.dockTranslateX !== 0 || m.dockTranslateY !== 0 || m.pressed;
    el.style.transform = hasTransform
      ? `translate3d(${m.dockTranslateX}px, ${m.dockTranslateY}px, 0)${m.pressed && !m.swiping ? " scale3d(1.018, 1.018, 1)" : ""}`
      : "";
  }, []);

  const scheduleDockTransform = useCallback(() => {
    const m = dockMotionRef.current;
    if (m.rafId !== null) return;
    m.rafId = window.requestAnimationFrame(() => {
      m.rafId = null;
      applyDockTransform();
    });
  }, [applyDockTransform]);

  const flushDockTransformNow = useCallback(() => {
    const m = dockMotionRef.current;
    if (m.rafId !== null) {
      window.cancelAnimationFrame(m.rafId);
      m.rafId = null;
    }
    applyDockTransform();
  }, [applyDockTransform]);

  const clearSwipingSoon = useCallback(() => {
    if (swipingTimerRef.current !== null) {
      window.clearTimeout(swipingTimerRef.current);
    }
    swipingTimerRef.current = window.setTimeout(() => {
      swipingTimerRef.current = null;
      swipingDockRef.current = false;
    }, 120);
  }, []);

  useEffect(() => {
    const motion = dockMotionRef.current;
    return () => {
      if (motion.rafId !== null) {
        window.cancelAnimationFrame(motion.rafId);
        motion.rafId = null;
      }
      if (swipingTimerRef.current !== null) {
        window.clearTimeout(swipingTimerRef.current);
        swipingTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!currentTrack?.id) return;
    prevTrackIdRef.current = currentTrack.id;
  }, [currentTrack?.id]);

  const triggerNextTrack = () => {
    setTrackAnimDir("next");
    setNextTapCount((c) => c + 1);
    void triggerHapticFeedback("trackSkip");
    next(false);
  };

  const triggerPrevTrack = () => {
    setTrackAnimDir("prev");
    setPrevTapCount((c) => c + 1);
    void triggerHapticFeedback("trackSkip");
    prev();
  };

  const dockTouchHandlers = {
    onTouchStart: (e: React.TouchEvent) => {
      if (e.touches.length !== 1) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[role="slider"], input, select, textarea, [data-prevent-swipe]')) return;
      dockMotionRef.current.pressed = !target?.closest("button");
      flushDockTransformNow();
      touchStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        time: Date.now(),
        axis: null,
      };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const start = touchStartRef.current;
      if (!start) return;
      if (e.touches.length !== 1) {
        touchStartRef.current = null;
        const m = dockMotionRef.current;
        m.pressed = false;
        m.swiping = false;
        m.dockTranslateX = 0;
        m.dockTranslateY = 0;
        flushDockTransformNow();
        clearSwipingSoon();
        return;
      }
      const dx = e.touches[0].clientX - start.x;
      const dy = e.touches[0].clientY - start.y;
      if (!start.axis && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
        start.axis = Math.abs(dy) > Math.abs(dx) * 1.1 && dy < 0 ? "y" : "x";
      }
      if (start.axis === "y") {
        swipingDockRef.current = true;
        const m = dockMotionRef.current;
        m.swiping = true;
        m.pressed = false;
        const upPull = Math.min(0, dy);
        m.dockTranslateY = -pullLift(-upPull);
        m.dockTranslateX = 0;
        scheduleDockTransform();
        return;
      }
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 6) {
        swipingDockRef.current = true;
        const m = dockMotionRef.current;
        m.swiping = true;
        m.pressed = false;
        m.dockTranslateX = calculateElasticDrag(dx, 34);
        scheduleDockTransform();
      }
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const m = dockMotionRef.current;
      m.pressed = false;
      const start = touchStartRef.current;
      touchStartRef.current = null;
      if (!start) {
        flushDockTransformNow();
        return;
      }
      const touch = e.changedTouches[0];
      const dx = touch ? touch.clientX - start.x : 0;
      const dy = touch ? touch.clientY - start.y : 0;
      const dt = Math.max(1, Date.now() - start.time);
      if (start.axis === "y") {
        const upVelocity = (-dy) / dt;
        m.swiping = false;
        m.dockTranslateY = 0;
        flushDockTransformNow();
        clearSwipingSoon();
        if (dy < -24 || (dy < -12 && upVelocity > 0.25)) {
          void triggerHapticFeedback("selection");
          captureMiniPlayerPillOrigin(mobilePillRef.current);
          setQueueOpen(false);
          setExpanded(true);
        }
        return;
      }
      const vX = calculateVelocity(Math.abs(dx), dt);
      if (
        (Math.abs(dx) >= 34 || (Math.abs(dx) > 25 && vX >= 0.32)) &&
        Math.abs(dx) > Math.abs(dy)
      ) {
        const action = resolveSwipeAction({
          deltaX: dx,
          deltaY: dy,
          dir,
          horizontalThreshold: 34,
          invertRtl: false,
        });
        if (action === "next") {
          swipingDockRef.current = true;
          void triggerHapticFeedback("trackSkip");
          setTrackAnimDir("next");
          setNextTapCount((c) => c + 1);
          next(false);
        } else if (action === "prev") {
          swipingDockRef.current = true;
          void triggerHapticFeedback("trackSkip");
          setTrackAnimDir("prev");
          setPrevTapCount((c) => c + 1);
          prev();
        }
      }
      m.swiping = false;
      m.dockTranslateX = 0;
      flushDockTransformNow();
      clearSwipingSoon();
    },
    onTouchCancel: () => {
      touchStartRef.current = null;
      const m = dockMotionRef.current;
      m.pressed = false;
      m.swiping = false;
      m.dockTranslateX = 0;
      m.dockTranslateY = 0;
      if (swipingTimerRef.current !== null) {
        window.clearTimeout(swipingTimerRef.current);
        swipingTimerRef.current = null;
      }
      swipingDockRef.current = false;
      flushDockTransformNow();
    },
  };

  if (!currentTrack) return null;

  const title = pickText(currentTrack.title, currentTrack.titleFa);
  const artist = pickText(currentTrack.artistName, currentTrack.artistNameFa);
  const safeDuration = Math.max(1, duration || currentTrack.durationSec || 1);

  return (
    <div className="fixed inset-x-4 lg:inset-x-6 lg:ms-[272px] sf-lg-floating-mini z-[45] pointer-events-none">
      {isRemotePlaybackActive && (
        <div className="mx-auto max-w-5xl mb-2 pointer-events-auto flex justify-center sm:justify-start">
          <div
            data-testid="remote-playback-banner"
            className="sf-lg-pill-glass flex items-center justify-between gap-2 px-3 py-1.5 rounded-full text-slate-900 dark:text-white text-xs w-full sm:w-auto max-w-full overflow-hidden"
          >
            <button
              type="button"
              onClick={toggleDevicePicker}
              className="inline-flex items-center gap-2 min-w-0 flex-1 text-start font-semibold opacity-85 hover:opacity-100 cursor-pointer"
            >
              <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {t("playingOn")} {localizedActiveDeviceName}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void transferToThisDevice()}
              className="px-3 py-1 rounded-full bg-slate-900 text-white dark:bg-white dark:text-slate-950 font-bold text-[11px] whitespace-nowrap cursor-pointer shrink-0 active:scale-95 transition-transform"
            >
              {t("playOnThisDevice")}
            </button>
          </div>
        </div>
      )}

      <div
        ref={mobilePillRef}
        data-mini-player-pill="true"
        {...dockTouchHandlers}
        onClickCapture={(e) => {
          if (swipingDockRef.current) {
            e.stopPropagation();
            e.preventDefault();
          }
        }}
        style={{
          transition: "transform 0.38s cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        className="sf-lg-mini-pill relative pointer-events-auto mx-auto max-w-5xl rounded-full px-3 py-1.5 lg:px-5 lg:py-2.5 touch-none lg:touch-pan-y select-none overflow-hidden"
      >
        <MiniPlayerMobileProgress defaultDuration={safeDuration} isCrossfading={isCrossfading} />

        {isCurrentTrackDownloading && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-6 top-0 h-[2px] overflow-hidden rounded-full bg-black/[0.04] dark:bg-white/[0.06] z-20"
          >
            <div
              className="h-full bg-emerald-500 dark:bg-emerald-400 transition-transform duration-300 ease-out origin-left"
              style={{
                transform: `scaleX(${Math.max(0.02, currentTrackDownloadProgress / 100)})`,
              }}
            />
          </div>
        )}

        {/* MOBILE FLOATING CAPSULE MINI-PLAYER */}
        <div className="lg:hidden flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              void triggerHapticFeedback("selection");
              captureMiniPlayerPillOrigin(mobilePillRef.current);
              setQueueOpen(false);
              setExpanded(true);
            }}
            aria-label={`${t("expandPlayer")}: ${title}`}
            className="flex items-center gap-2.5 min-w-0 flex-1 text-start cursor-pointer active:opacity-80 transition-opacity"
          >
            <div
              key={currentTrack.id}
              className={`${trackAnimDir === "prev" ? "sf-lg-track-prev" : "sf-lg-track-next"} flex items-center gap-2.5 min-w-0 flex-1`}
            >
              <div
                ref={mobileCoverRef}
                data-mini-player-cover="true"
                className="relative h-10 w-10 rounded-[8px] overflow-hidden shadow-md ring-1 ring-black/10 dark:ring-white/15 shrink-0"
              >
                <div
                  key={currentTrack.id}
                  className={`h-full w-full ${isCrossfading && crossfadeFromTrack ? "sf-automix-artwork-in" : ""}`}
                >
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

              <div className="min-w-0 flex-1 flex flex-col items-start">
                <p
                  dir={/[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(title) ? "rtl" : "ltr"}
                  className="max-w-full truncate font-bold text-[13px] text-slate-900 dark:text-white leading-snug tracking-[0.01em]"
                >
                  {title}
                </p>
                <MiniPlayerLyricOrArtist fallback={artist} />
              </div>
            </div>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <LiquidGlassTransportButton
              onClick={() => {
                void triggerHapticFeedback("playPause");
                togglePlay();
              }}
              circleDiameter={48}
              aria-label={isBuffering ? pickText("Buffering...", "در حال بارگذاری...") : isPlaying ? t("pause") : t("play")}
              className="sf-lg-control-btn h-11 w-10 min-h-[44px] min-w-[40px] rounded-full flex items-center justify-center text-slate-900 dark:text-white cursor-pointer"
            >
              <LiquidGlassPlayPauseGlyph
                isPlaying={isPlaying}
                isBuffering={isBuffering}
                variant="mini"
                size={24}
              />
            </LiquidGlassTransportButton>

            <LiquidGlassTransportButton
              onClick={triggerNextTrack}
              circleDiameter={48}
              aria-label={t("nextTrack")}
              className="sf-lg-control-btn h-11 w-10 min-h-[44px] min-w-[40px] rounded-full flex items-center justify-center text-slate-800 dark:text-white/95 cursor-pointer"
            >
              <LiquidGlassSkipGlyph
                direction="next"
                isRtl={dir === "rtl"}
                tapCount={nextTapCount}
                size={23}
              />
            </LiquidGlassTransportButton>
          </div>
        </div>

        {/* DESKTOP FLOATING PILL DOCK */}
        <div className="hidden lg:flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setExpanded(true)}
            aria-label={`${t("expandPlayer")}: ${title}`}
            className="flex items-center gap-3 min-w-0 w-56 xl:w-64 text-start cursor-pointer group shrink-0"
          >
            <div className="relative h-11 w-11 rounded-[10px] overflow-hidden shadow-md ring-1 ring-black/10 dark:ring-white/15 shrink-0 transition-transform duration-200 group-hover:scale-105">
              <div
                key={currentTrack.id}
                className={`h-full w-full ${isCrossfading && crossfadeFromTrack ? "sf-automix-artwork-in" : ""}`}
              >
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
            <div className="min-w-0 flex-1">
              <p className="truncate font-bold text-sm text-slate-900 dark:text-white">{title}</p>
              <MiniPlayerLyricOrArtist fallback={artist} />
            </div>
          </button>

          <div className="flex flex-col items-center gap-1 flex-1 min-w-0 max-w-lg">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void triggerHapticFeedback("modeToggle");
                  toggleShuffle();
                }}
                aria-label={t("shuffle")}
                aria-pressed={shuffle}
                className={`sf-lg-control-btn h-9 w-9 rounded-full inline-flex items-center justify-center cursor-pointer ${
                  shuffle
                    ? "bg-slate-900 text-white dark:bg-white dark:text-slate-950"
                    : "text-slate-500 dark:text-white/60 hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.1]"
                }`}
              >
                <ShuffleIcon size={16} aria-hidden="true" />
              </button>

              <LiquidGlassTransportButton
                onClick={triggerPrevTrack}
                aria-label={t("prevTrack")}
                className="sf-lg-control-btn h-9 w-9 rounded-full inline-flex items-center justify-center text-slate-800 dark:text-white/90 cursor-pointer"
              >
                <LiquidGlassSkipGlyph
                  direction="prev"
                  isRtl={dir === "rtl"}
                  tapCount={prevTapCount}
                  size={18}
                />
              </LiquidGlassTransportButton>

              <LiquidGlassTransportButton
                onClick={() => {
                  void triggerHapticFeedback("playPause");
                  togglePlay();
                }}
                aria-label={isBuffering ? pickText("Buffering...", "در حال بارگذاری...") : isPlaying ? t("pause") : t("play")}
                className="sf-lg-control-btn h-10 w-10 rounded-full inline-flex items-center justify-center bg-slate-950 text-white dark:bg-white dark:text-slate-950 shadow-md cursor-pointer"
              >
                <LiquidGlassPlayPauseGlyph
                  isPlaying={isPlaying}
                  isBuffering={isBuffering}
                  variant="mini"
                  size={18}
                />
              </LiquidGlassTransportButton>

              <LiquidGlassTransportButton
                onClick={triggerNextTrack}
                aria-label={t("nextTrack")}
                className="sf-lg-control-btn h-9 w-9 rounded-full inline-flex items-center justify-center text-slate-800 dark:text-white/90 cursor-pointer"
              >
                <LiquidGlassSkipGlyph
                  direction="next"
                  isRtl={dir === "rtl"}
                  tapCount={nextTapCount}
                  size={18}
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
                className={`sf-lg-control-btn h-9 w-9 rounded-full inline-flex items-center justify-center cursor-pointer ${
                  repeat !== "off"
                    ? "bg-slate-900 text-white dark:bg-white dark:text-slate-950"
                    : "text-slate-500 dark:text-white/60 hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.1]"
                }`}
              >
                {repeat === "one" ? (
                  <RepeatOnceIcon size={16} weight="bold" aria-hidden="true" />
                ) : (
                  <RepeatIcon size={16} aria-hidden="true" />
                )}
              </button>
            </div>

            <DesktopScrubber defaultDuration={safeDuration} isCrossfading={isCrossfading} />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <div className="flex items-center gap-1.5 w-24 xl:w-28" dir="ltr">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={t("volume")}
                className="h-8 w-8 rounded-full inline-flex items-center justify-center text-slate-500 dark:text-white/65 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                {muted || volume === 0 ? (
                  <SpeakerSlashIcon size={16} aria-hidden="true" />
                ) : (
                  <SpeakerHighIcon size={16} aria-hidden="true" />
                )}
              </button>
              <Slider
                aria-label={t("volume")}
                min={0}
                max={100}
                step={1}
                value={muted ? 0 : Math.round(volume * 100)}
                onValueChange={(v) => {
                  if (muted) toggleMute();
                  setVolume(v / 100);
                }}
              />
            </div>

            <button
              type="button"
              onClick={() => {
                setQueueOpen(false);
                setExpanded(true);
              }}
              aria-label={t("showLyrics")}
              className="sf-lg-control-btn h-9 w-9 rounded-full inline-flex items-center justify-center text-slate-600 dark:text-white/75 hover:bg-black/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
            >
              <MusicNotesSimpleIcon size={17} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => {
                if (expanded && queueOpen) {
                  setQueueOpen(false);
                } else {
                  setQueueOpen(true);
                  setExpanded(true);
                }
              }}
              aria-label={t("queue")}
              className="sf-lg-control-btn h-9 w-9 rounded-full inline-flex items-center justify-center text-slate-600 dark:text-white/75 hover:bg-black/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
            >
              <QueueIcon size={17} aria-hidden="true" />
            </button>

            <DownloadButton track={currentTrack} size="sm" variant="ghost" />

            <button
              type="button"
              onClick={toggleDevicePicker}
              aria-label={t("devicesTitle")}
              className={`sf-lg-control-btn h-9 w-9 rounded-full inline-flex items-center justify-center cursor-pointer ${
                isRemotePlaybackActive
                  ? "text-emerald-500 bg-emerald-500/15"
                  : "text-slate-600 dark:text-white/75 hover:bg-black/[0.06] dark:hover:bg-white/[0.1]"
              }`}
            >
              <BroadcastIcon size={17} weight={isRemotePlaybackActive ? "fill" : "regular"} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-label={t("expandPlayer")}
              className="sf-lg-control-btn h-9 w-9 rounded-full inline-flex items-center justify-center text-slate-600 dark:text-white/75 hover:bg-black/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
            >
              <ArrowsOutSimpleIcon size={17} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
