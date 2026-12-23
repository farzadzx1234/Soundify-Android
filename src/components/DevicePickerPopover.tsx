"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowClockwiseIcon,
  BroadcastIcon,
  BrowserIcon,
  CheckCircleIcon,
  DesktopIcon,
  DeviceMobileIcon,
  DeviceTabletIcon,
  LaptopIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SpeakerHighIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useDeviceSync } from "@/context/DeviceSyncContext";
import { useI18n } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { getDeviceTypeLabel, localizeDeviceName } from "@/lib/deviceFormatter";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import { OptimizedTrackImage } from "@/components/OptimizedTrackImage";
import type { Track } from "@/lib/types";

const RTL_SCRIPT_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function detectTextDir(text: string | undefined | null): "rtl" | "ltr" {
  return text && RTL_SCRIPT_REGEX.test(text) ? "rtl" : "ltr";
}

function ActiveOutputCover({
  track,
  title,
  isPlaying,
}: {
  track: Track | null;
  title: string;
  isPlaying: boolean;
}) {
  const [failedCoverKey, setFailedCoverKey] = useState<string | null>(null);
  const currentCoverKey = track ? `${track.id}-${track.coverUrl || "no-cover"}` : null;
  const isFailed = currentCoverKey !== null && failedCoverKey === currentCoverKey;

  if (!track || isFailed) {
    return (
      <span
        aria-hidden="true"
        className="flex h-13 w-13 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/25 via-white/[0.08] to-sky-500/18 text-emerald-300 ring-1 ring-white/15 shadow-lg"
      >
        <BroadcastIcon size={24} weight="fill" className="text-white/90" />
      </span>
    );
  }

  return (
    <div className="relative h-13 w-13 rounded-2xl overflow-hidden ring-1 ring-white/20 shrink-0 shadow-[0_8px_24px_rgba(0,0,0,0.45)] bg-white/[0.06]">
      <OptimizedTrackImage
        src={track.coverUrl}
        trackId={track.id}
        trackTitle={track.title}
        artistName={track.artistName}
        pageUrl={track.pageUrl}
        alt={title}
        className="h-full w-full object-cover"
        onError={() => {
          if (currentCoverKey) setFailedCoverKey(currentCoverKey);
        }}
      />
      {isPlaying && (
        <span
          aria-hidden="true"
          className="absolute inset-0 bg-black/38 flex items-center justify-center"
        >
          <span className="flex items-end gap-[3px] h-4">
            <span className="sf-connect-eq-bar w-[2.5px] h-3.5 bg-emerald-400 rounded-full" style={{ animationDelay: "0ms" }} />
            <span className="sf-connect-eq-bar w-[2.5px] h-4 bg-emerald-300 rounded-full" style={{ animationDelay: "220ms" }} />
            <span className="sf-connect-eq-bar w-[2.5px] h-2.5 bg-emerald-400 rounded-full" style={{ animationDelay: "410ms" }} />
          </span>
        </span>
      )}
    </div>
  );
}

export function DevicePickerPopover() {
  const {
    devices,
    deviceId,
    activeDeviceId,
    isRemotePlaybackActive,
    localizedActiveDeviceName,
    isRefreshing,
    devicePickerOpen,
    setDevicePickerOpen,
    transferToThisDevice,
    transferToDevice,
    refreshDevices,
    sendRemoteCommand,
    syncState,
    isSyncEnabled,
    toggleSyncEnabled,
  } = useDeviceSync();

  const { currentTrack, isPlaying: isLocalPlaying, getCurrentTime } = usePlayer();
  const { t, pickText, dir, lang } = useI18n();

  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const [prevOpen, setPrevOpen] = useState(devicePickerOpen);
  const [prevVolume, setPrevVolume] = useState<number | undefined>(syncState?.volume);
  const [transferringId, setTransferringId] = useState<string | null>(null);
  const [localVolume, setLocalVolume] = useState<number | null>(null);

  if (devicePickerOpen !== prevOpen) {
    setPrevOpen(devicePickerOpen);
    if (devicePickerOpen) {
      setLocalVolume(null);
    }
  }

  if (syncState?.volume !== prevVolume) {
    setPrevVolume(syncState?.volume);
    setLocalVolume(null);
  }

  const handleDismissComplete = useCallback(() => {
    setDevicePickerOpen(false);
  }, [setDevicePickerOpen]);

  // Sync open/close state with HTML5 dialog.showModal() BEFORE WAAPI entrance starts
  // so Chromium never scrolls the dialog scrollport when auto-focusing offscreen children.
  useLayoutEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (devicePickerOpen) {
      if (!dlg.open) {
        try {
          dlg.showModal();
        } catch {
          dlg.setAttribute("open", "");
        }
        dlg.scrollTop = 0;
        dlg.scrollLeft = 0;
        try {
          dlg.focus({ preventScroll: true });
        } catch {}
      }
    } else if (dlg.open) {
      try {
        dlg.close();
      } catch {
        dlg.removeAttribute("open");
      }
    }
  }, [devicePickerOpen]);

  const {
    sheetRef,
    backdropRef,
    isClosing,
    requestClose,
    dragHandlers,
  } = useSmoothSheetMotion({
    isOpen: devicePickerOpen,
    onDismissComplete: handleDismissComplete,
    scrollSelector: ".sf-device-list-scroll",
    dialogRef,
  });

  const dismissSheet = useCallback(() => {
    void triggerHapticFeedback("dismiss");
    requestClose();
  }, [requestClose]);

  useEffect(() => {
    if (devicePickerOpen) {
      void refreshDevices();
    }
  }, [devicePickerOpen, refreshDevices]);

  useEffect(() => {
    if (!devicePickerOpen) return;
    const dlg = dialogRef.current;
    if (!dlg) return;

    const handleCancel = (e: Event) => {
      e.preventDefault();
      dismissSheet();
    };

    dlg.addEventListener("cancel", handleCancel);
    return () => {
      dlg.removeEventListener("cancel", handleCancel);
    };
  }, [devicePickerOpen, dismissSheet]);

  if (!devicePickerOpen) return null;

  const effectiveActiveDeviceId = activeDeviceId || deviceId;

  const displayedTrack = isRemotePlaybackActive
    ? (syncState?.track ?? currentTrack)
    : (currentTrack ?? syncState?.track ?? null);

  const displayedIsPlaying = isRemotePlaybackActive
    ? Boolean(syncState?.isPlaying)
    : isLocalPlaying;

  const displayedTitle = displayedTrack ? pickText(displayedTrack.title, displayedTrack.titleFa) : "";
  const displayedArtist = displayedTrack ? pickText(displayedTrack.artistName, displayedTrack.artistNameFa) : "";

  const otherDevices = devices.filter((dev) => dev.id !== deviceId);
  const showDeviceList = isRemotePlaybackActive || otherDevices.length > 0 || devices.length === 0;

  const getDeviceIcon = (type: string, isTargetActive: boolean) => {
    const iconSize = 20;
    const colorClass = isTargetActive ? "text-emerald-400" : "text-white/80";

    if (type === "smartphone") return <DeviceMobileIcon size={iconSize} weight={isTargetActive ? "fill" : "regular"} className={colorClass} aria-hidden="true" />;
    if (type === "tablet") return <DeviceTabletIcon size={iconSize} weight={isTargetActive ? "fill" : "regular"} className={colorClass} aria-hidden="true" />;
    if (type === "desktop") return <DesktopIcon size={iconSize} weight={isTargetActive ? "fill" : "regular"} className={colorClass} aria-hidden="true" />;
    if (type === "browser") return <BrowserIcon size={iconSize} weight={isTargetActive ? "fill" : "regular"} className={colorClass} aria-hidden="true" />;
    if (type === "speaker") return <SpeakerHighIcon size={iconSize} weight={isTargetActive ? "fill" : "regular"} className={colorClass} aria-hidden="true" />;
    return <LaptopIcon size={iconSize} weight={isTargetActive ? "fill" : "regular"} className={colorClass} aria-hidden="true" />;
  };

  const handleSelectDevice = async (targetId: string) => {
    if (!isSyncEnabled || targetId === effectiveActiveDeviceId || transferringId) return;
    void triggerHapticFeedback("selection");
    setTransferringId(targetId);
    try {
      if (targetId === deviceId) {
        await transferToThisDevice(
          syncState?.trackId || syncState?.track?.id || currentTrack?.id
            ? {
                trackId: syncState?.trackId || syncState?.track?.id || currentTrack?.id,
                track: (isRemotePlaybackActive ? syncState?.track : currentTrack) ?? undefined,
                currentTime: isRemotePlaybackActive ? syncState?.currentTime : getCurrentTime(),
                isPlaying: isRemotePlaybackActive ? syncState?.isPlaying ?? true : isLocalPlaying,
              }
            : undefined,
        );
      } else {
        const activeTrack = !isRemotePlaybackActive ? currentTrack : (syncState?.track ?? currentTrack);
        await transferToDevice(targetId, {
          trackId: activeTrack?.id || syncState?.trackId || undefined,
          track: activeTrack || undefined,
          currentTime: !isRemotePlaybackActive ? getCurrentTime() : syncState?.currentTime,
          isPlaying: !isRemotePlaybackActive ? isLocalPlaying : syncState?.isPlaying ?? true,
        });
      }
    } finally {
      setTransferringId(null);
    }
  };

  const handleClaimThisDevice = async () => {
    if (transferringId) return;
    void triggerHapticFeedback("selection");
    setTransferringId(deviceId);
    try {
      await transferToThisDevice(
        syncState?.trackId || syncState?.track?.id || currentTrack?.id
          ? {
              trackId: syncState?.trackId || syncState?.track?.id || currentTrack?.id,
              track: (isRemotePlaybackActive ? syncState?.track : currentTrack) ?? undefined,
              currentTime: isRemotePlaybackActive ? syncState?.currentTime : getCurrentTime(),
              isPlaying: true,
            }
          : undefined,
      );
    } finally {
      setTransferringId(null);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="device-picker-title"
      data-custom-backdrop="true"
      data-closing={isClosing ? "true" : undefined}
      onClose={() => {
        if (!isClosing) setDevicePickerOpen(false);
      }}
      className="dark sf-device-picker-dialog fixed inset-0 z-[120] m-auto bg-transparent p-0 sm:p-4 border-0 overflow-hidden flex items-end sm:items-center justify-center outline-none max-w-none max-h-none w-full h-full"
    >
      {/* Inner 60fps dimmed scrim (tracks drag opacity smoothly) */}
      <div
        ref={backdropRef}
        data-sheet-backdrop="true"
        onClick={dismissSheet}
        aria-hidden="true"
        className="sf-lg-sheet-backdrop fixed inset-0 bg-black/64"
      />
      <div
        ref={sheetRef}
        {...dragHandlers}
        className={`sf-lg-sheet-surface relative z-10 w-full max-w-md rounded-t-[32px] sm:rounded-[28px] bg-[#12141c]/97 border-t sm:border border-white/[0.12] shadow-[0_24px_64px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.16)] overflow-hidden px-5 pt-2.5 pb-[max(2.9rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+0.6rem))] sm:p-6 space-y-3 text-white select-none touch-none will-change-transform [contain:layout_style_paint] [backface-visibility:hidden] ${
          isClosing ? "pointer-events-none" : ""
        }`}
      >
        {/* Subtle Ambient Cover Glow (pure radial gradient — zero GPU blur filter cost) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-20 inset-x-0 h-52 opacity-40"
          style={{
            background: displayedIsPlaying
              ? "radial-gradient(ellipse 80% 70% at 50% 25%, rgba(52,211,153,0.45), rgba(56,189,248,0.18) 55%, transparent 80%)"
              : "radial-gradient(ellipse 75% 65% at 50% 20%, rgba(148,163,184,0.28), transparent 75%)",
          }}
        />

        {/* Sheet Grabber */}
        <div className="relative flex justify-center pb-0.5 sm:hidden">
          <button
            type="button"
            data-sheet-drag-handle="true"
            onClick={dismissSheet}
            aria-label={t("close")}
            className="h-8 w-24 -my-1.5 flex items-center justify-center cursor-pointer touch-none"
          >
            <span className="h-[4.5px] w-10 rounded-full bg-white/28 hover:bg-white/45 transition-colors" aria-hidden="true" />
          </button>
        </div>

        {/* Clean Symmetrical Header */}
        <div className="relative flex items-center justify-between gap-2 pb-1">
          <button
            type="button"
            onClick={() => {
              void triggerHapticFeedback("selection");
              void refreshDevices();
            }}
            disabled={isRefreshing}
            aria-label={t("refreshDevices")}
            title={t("refreshDevices")}
            className="h-10 w-10 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-full bg-white/[0.09] hover:bg-white/[0.16] border border-white/[0.1] text-white/85 active:scale-95 transition-all cursor-pointer disabled:opacity-50 shrink-0"
          >
            <ArrowClockwiseIcon size={17} className={isRefreshing ? "animate-spin text-emerald-400" : ""} aria-hidden="true" />
          </button>

          <div className="min-w-0 text-center flex-1 px-2">
            <h2 id="device-picker-title" className="text-[16px] font-extrabold text-white tracking-tight truncate">
              {t("devicesTitle")}
            </h2>
            <p className="mt-0.5 inline-flex items-center justify-center gap-1.5 text-[10.5px] font-semibold text-white/78">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isSyncEnabled ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.85)]" : "bg-amber-400/80"
                }`}
                aria-hidden="true"
              />
              <span>
                {isSyncEnabled
                  ? lang === "fa"
                    ? "همگام‌سازی زنده فعال"
                    : "Live sync active"
                  : lang === "fa"
                    ? "حالت مستقل (همگام‌سازی خاموش)"
                    : "Standalone (sync off)"}
              </span>
            </p>
          </div>

          <button
            type="button"
            onClick={dismissSheet}
            aria-label={t("close")}
            className="h-10 w-10 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-full bg-white/[0.09] hover:bg-white/[0.16] border border-white/[0.1] text-white/85 active:scale-95 transition-all cursor-pointer shrink-0"
          >
            <XIcon size={17} weight="bold" aria-hidden="true" />
          </button>
        </div>

        {/* Unified Active Output Hero Card */}
        <div className="relative rounded-[24px] bg-white/[0.06] border border-white/[0.1] p-4 space-y-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0 flex-1">
              <ActiveOutputCover
                track={displayedTrack}
                title={displayedTitle}
                isPlaying={displayedIsPlaying}
              />

              <div className="min-w-0 flex-1 flex flex-col items-start">
                <div className="flex items-center gap-1.5 max-w-full">
                  <span
                    className={`inline-block h-2 w-2 rounded-full shrink-0 ${
                      displayedIsPlaying
                        ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
                        : "bg-white/35"
                    }`}
                    aria-hidden="true"
                  />
                  <span className="text-[11px] font-bold text-emerald-300/95 truncate">
                    {!isRemotePlaybackActive ? t("listeningOnThisDevice") : t("listeningOnRemoteDevice")}
                  </span>
                </div>
                <p className="text-[15px] font-extrabold text-white truncate max-w-full mt-0.5">
                  {localizedActiveDeviceName}
                </p>
                {displayedTrack && (
                  <p
                    dir={detectTextDir(displayedTitle)}
                    className="text-[11.5px] text-white/78 truncate max-w-full mt-0.5"
                  >
                    {displayedTitle}{displayedArtist ? ` • ${displayedArtist}` : ""}
                  </p>
                )}
              </div>
            </div>

            {isRemotePlaybackActive && (
              <button
                type="button"
                disabled={Boolean(transferringId)}
                onClick={() => void handleClaimThisDevice()}
                className="shrink-0 min-h-[38px] text-xs px-3.5 py-2 font-bold bg-white hover:bg-white/90 text-slate-950 rounded-full shadow-md active:scale-95 transition-all cursor-pointer disabled:opacity-60 inline-flex items-center gap-1.5"
              >
                {transferringId === deviceId && (
                  <ArrowClockwiseIcon size={13} className="animate-spin" aria-hidden="true" />
                )}
                <span>{t("playOnThisDevice")}</span>
              </button>
            )}
          </div>

          {/* Remote AirPlay Transport Controls */}
          {isRemotePlaybackActive && syncState?.track && (
            <div className="pt-3 border-t border-white/[0.08] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("trackSkip");
                      void sendRemoteCommand("PREV");
                    }}
                    aria-label={t("prevTrack")}
                    className="h-9 w-9 min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-full text-white/80 hover:text-white hover:bg-white/[0.12] transition-colors active:scale-95 cursor-pointer"
                  >
                    {dir === "rtl" ? <SkipForwardIcon size={16} weight="fill" /> : <SkipBackIcon size={16} weight="fill" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("playPause");
                      void sendRemoteCommand("TOGGLE_PLAY");
                    }}
                    aria-label={syncState.isPlaying ? t("pause") : t("play")}
                    className="h-10 w-10 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-full bg-white text-slate-950 hover:bg-white/90 active:scale-95 transition-all shadow-sm cursor-pointer"
                  >
                    {syncState.isPlaying ? <PauseIcon size={17} weight="fill" /> : <PlayIcon size={17} weight="fill" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("trackSkip");
                      void sendRemoteCommand("NEXT");
                    }}
                    aria-label={t("nextTrack")}
                    className="h-9 w-9 min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-full text-white/80 hover:text-white hover:bg-white/[0.12] transition-colors active:scale-95 cursor-pointer"
                  >
                    {dir === "rtl" ? <SkipBackIcon size={16} weight="fill" /> : <SkipForwardIcon size={16} weight="fill" />}
                  </button>
                </div>

                <div dir="ltr" className="flex items-center gap-2 flex-1 max-w-[175px]" data-prevent-sheet-drag="true">
                  <SpeakerHighIcon size={14} className="text-white/78 shrink-0" aria-hidden="true" />
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={localVolume !== null ? localVolume : (typeof syncState.volume === "number" ? syncState.volume : 0.8)}
                    onChange={(e) => {
                      const vol = parseFloat(e.target.value);
                      setLocalVolume(vol);
                      void sendRemoteCommand("SET_VOLUME", { volume: vol });
                    }}
                    style={
                      {
                        "--slider-progress": `${Math.round(((localVolume !== null ? localVolume : (typeof syncState.volume === "number" ? syncState.volume : 0.8)) || 0) * 100)}%`,
                      } as React.CSSProperties
                    }
                    aria-label={t("remoteVolume")}
                    title={t("remoteVolume")}
                    className="sf-apple-slider w-full cursor-pointer"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Grouped Other Devices (only shown when remote/multiple devices or scanning — no duplicate self row!) */}
        {showDeviceList ? (
          <div className="relative space-y-2">
            <div className="flex items-center justify-between px-1">
              <p className="text-[11.5px] font-semibold text-white/78">
                {isSyncEnabled
                  ? t("selectDeviceToPlay")
                  : lang === "fa"
                    ? "همگام‌سازی خاموش است"
                    : "Sync is disabled"}
              </p>
              {devices.length > 0 && isSyncEnabled && (
                <span className="text-[11px] text-white/75 font-mono tabular-nums">
                  {devices.length}
                </span>
              )}
            </div>

            <div
              className={`sf-device-list-scroll rounded-[22px] bg-white/[0.045] border border-white/[0.08] divide-y divide-white/[0.06] max-h-56 overflow-y-auto [scrollbar-width:thin] transition-opacity duration-250 ${
                !isSyncEnabled ? "opacity-35 pointer-events-none select-none" : ""
              }`}
            >
              {devices.map((dev) => {
                const isCurrent = dev.id === deviceId;
                const isTargetActive = dev.id === effectiveActiveDeviceId;
                const isSwitching = transferringId === dev.id;
                const localizedName = localizeDeviceName(dev.name, lang);
                const typeLabel = getDeviceTypeLabel(dev.type, t);

                return (
                  <button
                    key={dev.id}
                    type="button"
                    disabled={!isSyncEnabled || Boolean(transferringId)}
                    aria-disabled={!isSyncEnabled}
                    onClick={() => void handleSelectDevice(dev.id)}
                    className="w-full min-h-[62px] flex items-center justify-between gap-3 px-4 py-3 text-start hover:bg-white/[0.06] active:bg-white/[0.1] active:scale-[0.985] transition-[transform,opacity,background-color] duration-200 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 opacity-100 translate-y-0"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border transition-colors ${
                          isTargetActive
                            ? "bg-emerald-500/18 border-emerald-400/35"
                            : "bg-white/[0.07] border-white/[0.09]"
                        }`}
                      >
                        {getDeviceIcon(dev.type, isTargetActive)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <p className={`text-[13.5px] font-bold truncate ${isTargetActive ? "text-white" : "text-white/90"}`}>
                            {localizedName}
                          </p>
                          {isCurrent && (
                            <span className="shrink-0 rounded-full bg-white/[0.12] px-2 py-0.5 text-[10px] font-semibold text-white/80">
                              {t("currentDeviceBadge")}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-white/78 truncate mt-0.5">
                          {typeLabel} • {isTargetActive ? t("deviceActive") : t("deviceOnlineReady")}
                        </p>
                      </div>
                    </div>

                    {isSwitching ? (
                      <ArrowClockwiseIcon size={18} className="animate-spin text-emerald-300 shrink-0" aria-hidden="true" />
                    ) : isTargetActive ? (
                      <CheckCircleIcon size={22} weight="fill" className="text-emerald-400 shrink-0" aria-hidden="true" />
                    ) : (
                      <span className="inline-flex h-[20px] w-[20px] rounded-full border border-white/25 shrink-0" aria-hidden="true" />
                    )}
                  </button>
                );
              })}

              {devices.length === 0 && (
                <div className="text-center py-7 px-4 space-y-2">
                  <span className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-white/[0.08] text-white/75 mb-0.5">
                    <BroadcastIcon size={22} className="animate-pulse text-emerald-300" />
                  </span>
                  <p className="text-[13px] font-bold text-white">{t("scanningDevices")}</p>
                  <p className="text-[11.5px] text-white/78 max-w-xs mx-auto leading-relaxed">
                    {t("noOtherDevicesFound")}
                  </p>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="relative flex items-center gap-3 rounded-[20px] bg-white/[0.035] border border-dashed border-white/[0.12] px-4 py-3.5">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] text-emerald-300/90">
              <LaptopIcon size={18} aria-hidden="true" />
            </span>
            <p className="text-[11.5px] text-white/78 leading-relaxed">
              {lang === "fa"
                ? "برای انتقال پخش به کامپیوتر یا گوشی دیگر، همان حساب را روی دستگاه دوم باز کنید."
                : "Open the same account on another phone or desktop to hand off playback instantly."}
            </p>
          </div>
        )}

        {/* Unified Sync Toggle Card */}
        <div className="relative rounded-[20px] bg-white/[0.05] border border-white/[0.09] px-4 py-3 flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1 pe-1">
            <p className="text-[13px] font-bold text-white leading-snug">
              {lang === "fa" ? "همگام‌سازی دستگاه‌ها" : "Device Sync"}
            </p>
            <p className="text-[11px] text-white/78 mt-0.5 leading-snug">
              {lang === "fa"
                ? "پخش هم‌زمان یا مستقل در هر دستگاه"
                : "Play together or independently per device"}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={isSyncEnabled}
            onClick={() => {
              void triggerHapticFeedback("selection");
              toggleSyncEnabled();
            }}
            aria-label={lang === "fa" ? "همگام‌سازی دستگاه‌ها" : "Device Sync"}
            className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full p-0.5 transition-colors duration-200 ease-in-out outline-none before:absolute before:-inset-2 before:content-[''] ${
              isSyncEnabled ? "bg-emerald-500" : "bg-white/20"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-6 w-6 rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.3)] ring-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                isSyncEnabled ? (dir === "rtl" ? "-translate-x-5" : "translate-x-5") : "translate-x-0"
              }`}
            />
          </button>
        </div>
      </div>
    </dialog>
  );
}
