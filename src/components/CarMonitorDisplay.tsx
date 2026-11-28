"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BluetoothConnectedIcon,
  BluetoothIcon,
  CarProfileIcon,
  MusicNotesIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { formatDuration, parseLrc, findActiveLyricIndex } from "@/lib/lrc";
import {
  getCarCompanionNative,
  useCarDisplayMode,
  type CarEnvironmentInfo,
  type CompanionTrackPayload,
  type PairedBluetoothDevice,
} from "@/lib/carCompanion";

export function CarMonitorDisplay() {
  const { lang, pickText } = useI18n();
  const {
    currentTrack,
    isPlaying,
    getCurrentTime,
    duration,
    lyrics: localLyrics,
    togglePlay,
    next,
    prev,
  } = usePlayer();

  const [carModeEnabled, setCarModeEnabled] = useCarDisplayMode();
  const [envInfo, setEnvInfo] = useState<CarEnvironmentInfo | null>(null);
  const [promptDismissed, setPromptDismissed] = useState(false);

  const [remoteTrack, setRemoteTrack] = useState<CompanionTrackPayload | null>(null);
  const [remotePositionSec, setRemotePositionSec] = useState(0);
  const [localPositionSec, setLocalPositionSec] = useState(0);
  const [btStatus, setBtStatus] = useState<"idle" | "connecting" | "connected" | "error">("idle");
  const [btDeviceName, setBtDeviceName] = useState("");
  const [btError, setBtError] = useState("");
  const [devicePickerOpen, setDevicePickerOpen] = useState(false);
  const [pairedDevices, setPairedDevices] = useState<PairedBluetoothDevice[]>([]);
  const lyricsListRef = useRef<HTMLDivElement | null>(null);

  // Detect Android Car Head Unit on boot
  useEffect(() => {
    const plugin = getCarCompanionNative();
    if (!plugin?.detectCarEnvironment) return;
    let active = true;
    plugin
      .detectCarEnvironment()
      .then((info) => {
        if (!active || !info) return;
        setEnvInfo(info);
        if (info.isCarHeadUnit && !getCarModeInitialized()) {
          markCarModeInitialized();
          setCarModeEnabled(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [setCarModeEnabled]);

  // Listen to Bluetooth Companion events when Car Monitor Display is open
  useEffect(() => {
    if (!carModeEnabled) return;
    const plugin = getCarCompanionNative();
    if (!plugin?.addListener) return;
    const handles: Array<{ remove: () => Promise<void> | void }> = [];
    let active = true;

    const attach = async () => {
      try {
        const h1 = await plugin.addListener?.("carCompanionTrackUpdate", (data) => {
          if (!active) return;
          const payload = data as unknown as CompanionTrackPayload;
          setRemoteTrack((prev) => ({
            ...payload,
            coverBase64: payload.coverBase64 || prev?.coverBase64 || "",
            lyricsLrc: payload.lyricsLrc || prev?.lyricsLrc || "",
          }));
          setRemotePositionSec(Math.max(0, (Number(payload.positionMs) || 0) / 1000));
        });
        if (h1) handles.push(h1);

        const h2 = await plugin.addListener?.("carCompanionStatus", (data) => {
          if (!active) return;
          const st = String(data.state || "");
          if (st === "connected") {
            setBtStatus("connected");
            setBtDeviceName(String(data.deviceName || ""));
            setBtError("");
          } else if (st === "connecting") {
            setBtStatus("connecting");
            setBtError("");
          } else if (st === "error") {
            setBtStatus("error");
            setBtError(String(data.detail || ""));
          } else if (st === "disconnected") {
            setBtStatus("idle");
            setBtDeviceName("");
          }
        });
        if (h2) handles.push(h2);
      } catch {}
    };
    void attach();

    return () => {
      active = false;
      for (const h of handles) {
        try {
          void h.remove();
        } catch {}
      }
    };
  }, [carModeEnabled]);

  // Smooth local timer interpolation for synced lyrics received over Bluetooth or local playback
  useEffect(() => {
    if (!carModeEnabled) return;
    if (remoteTrack?.isPlaying) {
      const timer = window.setInterval(() => {
        setRemotePositionSec((prevPos) => prevPos + 0.25);
      }, 250);
      return () => window.clearInterval(timer);
    }
    if (isPlaying) {
      const timer = window.setInterval(() => {
        setLocalPositionSec(getCurrentTime());
      }, 250);
      return () => window.clearInterval(timer);
    }
  }, [carModeEnabled, remoteTrack?.isPlaying, isPlaying, getCurrentTime]);

  const openBluetoothDevicePicker = useCallback(async () => {
    const plugin = getCarCompanionNative();
    if (!plugin) return;
    setBtError("");
    try {
      const perm = await plugin.requestBluetoothPermission?.();
      if (perm && !perm.granted) {
        setBtError(pickText("Bluetooth permission denied", "دسترسی بلوتوث تایید نشد"));
        return;
      }
      const res = await plugin.listPairedDevices?.();
      setPairedDevices(Array.isArray(res?.devices) ? res.devices : []);
      setDevicePickerOpen(true);
    } catch (err) {
      setBtError(err instanceof Error ? err.message : "Bluetooth unavailable");
      setDevicePickerOpen(true);
    }
  }, [pickText]);

  const handleConnectPhone = async (device: PairedBluetoothDevice) => {
    const plugin = getCarCompanionNative();
    if (!plugin?.connectToPhone) return;
    setDevicePickerOpen(false);
    setBtStatus("connecting");
    setBtDeviceName(device.name);
    await plugin.connectToPhone({ address: device.address });
  };

  const usingRemote = Boolean(remoteTrack && btStatus === "connected");
  const displayTitle = usingRemote
    ? remoteTrack?.title || "Soundify"
    : currentTrack
      ? pickText(currentTrack.title, currentTrack.titleFa)
      : pickText("Waiting for Phone Playback", "در انتظار پخش از گوشی");
  const displayArtist = usingRemote
    ? remoteTrack?.artist || ""
    : currentTrack
      ? pickText(currentTrack.artistName, currentTrack.artistNameFa)
      : pickText("Connect your phone via Bluetooth", "گوشی خود را با بلوتوث متصل کنید");
  const displayCover = usingRemote
    ? remoteTrack?.coverBase64 || "/images/logo-icon.png"
    : currentTrack?.coverUrl || "/images/logo-icon.png";
  const displayIsPlaying = usingRemote ? Boolean(remoteTrack?.isPlaying) : isPlaying;
  const displayPos = usingRemote ? remotePositionSec : localPositionSec;
  const displayDur = usingRemote
    ? Math.max(1, (remoteTrack?.durationMs || 0) / 1000)
    : Math.max(1, duration || currentTrack?.durationSec || 1);

  const remoteLyricsRaw = remoteTrack?.lyricsLrc || "";
  const parsedLines = useMemo(() => {
    if (usingRemote) {
      if (!remoteLyricsRaw) return [];
      return parseLrc(remoteLyricsRaw);
    }
    return localLyrics;
  }, [usingRemote, remoteLyricsRaw, localLyrics]);

  const activeLineIdx = useMemo(
    () => findActiveLyricIndex(parsedLines, displayPos * 1000),
    [parsedLines, displayPos],
  );

  // Auto-scroll active lyric line into center on car monitor
  useEffect(() => {
    if (!carModeEnabled || activeLineIdx < 0 || !lyricsListRef.current) return;
    const el = lyricsListRef.current.querySelector(`[data-car-line="${activeLineIdx}"]`) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [carModeEnabled, activeLineIdx]);

  const handleCarControl = (cmd: "PLAY_PAUSE" | "NEXT" | "PREV") => {
    if (usingRemote) {
      const plugin = getCarCompanionNative();
      const mapped = cmd === "PLAY_PAUSE" ? (displayIsPlaying ? "PAUSE" : "PLAY") : cmd;
      void plugin?.sendCompanionCommand?.({ command: mapped });
      return;
    }
    if (cmd === "PLAY_PAUSE") togglePlay();
    else if (cmd === "NEXT") void next();
    else void prev();
  };

  // Auto-detect prompt if on likely car monitor and user hasn't enabled car mode yet
  if (!carModeEnabled) {
    if (envInfo?.likelyCarMonitor && !promptDismissed) {
      return (
        <div
          role="dialog"
          aria-label={pickText("Car Monitor Detected", "مانیتور خودرو شناسایی شد")}
          className="fixed bottom-24 inset-x-4 z-[9995] max-w-lg mx-auto rounded-[24px] bg-[#101218]/95 border border-emerald-500/35 p-4 text-white shadow-2xl flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span className="h-11 w-11 rounded-2xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
              <CarProfileIcon size={24} weight="duotone" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-bold truncate">
                {pickText("Android Car Monitor Detected", "حالت مانیتور خودرو شناسایی شد")}
              </p>
              <p className="text-xs text-white/70 truncate">
                {pickText("Switch to Car Player with Bluetooth lyrics", "ورود به پلیر خودرو و دریافت متن از گوشی")}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCarModeEnabled(true)}
              className="min-h-[44px] px-4 rounded-full bg-emerald-500 text-zinc-950 text-xs font-extrabold cursor-pointer"
            >
              {pickText("Enable", "فعال‌سازی")}
            </button>
            <button
              type="button"
              onClick={() => setPromptDismissed(true)}
              aria-label={pickText("Dismiss", "بستن")}
              className="h-11 w-11 rounded-full bg-white/10 flex items-center justify-center cursor-pointer"
            >
              <XIcon size={16} />
            </button>
          </div>
        </div>
      );
    }
    return null;
  }

  return (
    <div
      dir={lang === "fa" ? "rtl" : "ltr"}
      className="fixed inset-0 z-[9990] bg-[#07080c] text-white flex flex-col overflow-hidden select-none"
    >
      {/* Ambient Cover Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-35 scale-110 blur-3xl bg-cover bg-center"
        style={{ backgroundImage: `url(${displayCover})` }}
      />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/55 via-black/70 to-black/90" />

      {/* Top Bar */}
      <header className="relative z-10 flex items-center justify-between gap-3 px-4 sm:px-6 pt-[max(14px,env(safe-area-inset-top,0px))] pb-3 border-b border-white/10">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="h-10 w-10 rounded-2xl bg-emerald-500/20 border border-emerald-400/30 text-emerald-400 flex items-center justify-center shrink-0">
            <CarProfileIcon size={22} weight="fill" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-extrabold truncate">
              {pickText("Soundify Car Display", "نمایشگر خودرو ساندیفای")}
            </p>
            <p className="text-[11px] text-white/65 truncate">
              {btStatus === "connected"
                ? `${pickText("Synced via Bluetooth:", "متصل با بلوتوث:")} ${btDeviceName}`
                : btStatus === "connecting"
                  ? pickText("Connecting to phone...", "در حال اتصال به گوشی...")
                  : pickText("Connect phone or play locally", "اتصال بلوتوث به گوشی یا پخش مستقیم")}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void openBluetoothDevicePicker()}
            className={`min-h-[44px] px-4 rounded-full flex items-center gap-2 text-xs font-bold border cursor-pointer transition-colors ${
              btStatus === "connected"
                ? "bg-emerald-500/20 border-emerald-400/40 text-emerald-300"
                : "bg-white/12 border-white/20 text-white hover:bg-white/20"
            }`}
          >
            {btStatus === "connected" ? <BluetoothConnectedIcon size={17} weight="bold" /> : <BluetoothIcon size={17} weight="bold" />}
            <span>{btStatus === "connected" ? btDeviceName || pickText("Connected", "متصل") : pickText("Link Phone", "اتصال به گوشی")}</span>
          </button>

          <button
            type="button"
            onClick={() => setCarModeEnabled(false)}
            className="min-h-[44px] px-4 rounded-full bg-white/10 border border-white/15 text-xs font-bold text-white/85 hover:bg-white/20 cursor-pointer"
          >
            {pickText("Exit Car Mode", "خروج")}
          </button>
        </div>
      </header>

      {btError && (
        <div className="relative z-10 mx-6 mt-2 rounded-2xl bg-rose-500/20 border border-rose-400/35 px-4 py-2 text-xs text-rose-200">
          {btError}
        </div>
      )}

      {/* Main Landscape/Portrait Split */}
      <div className="relative z-10 flex-1 grid grid-cols-1 md:grid-cols-12 gap-5 p-5 sm:p-7 min-h-0">
        {/* Artwork & Large Automotive Controls */}
        <div className="md:col-span-5 flex flex-col items-center justify-center gap-4 min-h-0">
          <div className="w-48 h-48 sm:w-64 sm:h-64 rounded-[28px] overflow-hidden border border-white/15 shadow-2xl bg-zinc-900 shrink-0">
            <img src={displayCover} alt={displayTitle} className="w-full h-full object-cover" />
          </div>

          <div className="text-center max-w-full px-2">
            <h1 className="text-xl sm:text-2xl font-black truncate">{displayTitle}</h1>
            <p className="text-sm sm:text-base text-white/70 truncate mt-0.5">{displayArtist}</p>
          </div>

          {/* Progress */}
          <div className="w-full max-w-sm space-y-1.5" dir="ltr">
            <div className="w-full h-2 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all duration-200"
                style={{ width: `${Math.min(100, Math.max(0, (displayPos / displayDur) * 100))}%` }}
              />
            </div>
            <div className="flex justify-between text-xs text-white/60 tabular-nums">
              <span>{formatDuration(Math.floor(displayPos))}</span>
              <span>{formatDuration(Math.floor(displayDur))}</span>
            </div>
          </div>

          {/* 56px Touch Controls */}
          <div className="flex items-center justify-center gap-5" dir="ltr">
            <button
              type="button"
              aria-label="Previous"
              onClick={() => handleCarControl("PREV")}
              className="h-14 w-14 rounded-full bg-white/12 hover:bg-white/20 flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
            >
              <SkipBackIcon size={26} weight="fill" />
            </button>
            <button
              type="button"
              aria-label={displayIsPlaying ? "Pause" : "Play"}
              onClick={() => handleCarControl("PLAY_PAUSE")}
              className="h-16 w-16 rounded-full bg-white text-zinc-950 hover:bg-white/90 flex items-center justify-center shadow-xl cursor-pointer active:scale-95 transition-transform"
            >
              {displayIsPlaying ? <PauseIcon size={30} weight="fill" /> : <PlayIcon size={30} weight="fill" />}
            </button>
            <button
              type="button"
              aria-label="Next"
              onClick={() => handleCarControl("NEXT")}
              className="h-14 w-14 rounded-full bg-white/12 hover:bg-white/20 flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
            >
              <SkipForwardIcon size={26} weight="fill" />
            </button>
          </div>
        </div>

        {/* Live Synced Lyrics Panel */}
        <div
          ref={lyricsListRef}
          className="md:col-span-7 rounded-[28px] bg-white/[0.06] border border-white/10 p-5 sm:p-7 overflow-y-auto flex flex-col justify-start gap-4 min-h-0"
        >
          {parsedLines.length === 0 ? (
            <div className="m-auto text-center space-y-3 text-white/60">
              <MusicNotesIcon size={40} className="mx-auto opacity-70" />
              <p className="text-base font-bold">
                {pickText("No synced lyrics for this track", "متن همگام‌سازی‌شده برای این آهنگ موجود نیست")}
              </p>
            </div>
          ) : (
            parsedLines.map((line, idx) => {
              const isActive = idx === activeLineIdx;
              return (
                <p
                  key={`${line.timeMs}-${idx}`}
                  data-car-line={idx}
                  className={`transition-all duration-200 leading-relaxed ${
                    isActive
                      ? "text-2xl sm:text-3xl font-black text-white scale-[1.02]"
                      : "text-lg sm:text-xl font-semibold text-white/40"
                  }`}
                >
                  {line.text}
                </p>
              );
            })
          )}
        </div>
      </div>

      {/* Paired Phone Selector Modal */}
      {devicePickerOpen && (
        <div className="fixed inset-0 z-[9998] bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-[28px] bg-[#14161e] border border-white/15 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold">
                {pickText("Select Paired Phone (Bluetooth)", "انتخاب گوشی جفت‌شده با بلوتوث")}
              </h2>
              <button
                type="button"
                onClick={() => setDevicePickerOpen(false)}
                className="h-10 w-10 rounded-full bg-white/10 flex items-center justify-center cursor-pointer"
              >
                <XIcon size={18} />
              </button>
            </div>

            {pairedDevices.length === 0 ? (
              <p className="text-xs text-white/70 leading-relaxed py-4 text-center">
                {pickText(
                  "No paired Bluetooth devices found. Pair your phone with the car head unit in Android Bluetooth settings first.",
                  "دستگاه بلوتوث جفت‌شده‌ای پیدا نشد. ابتدا گوشی را از تنظیمات بلوتوث خودرو Pair کنید.",
                )}
              </p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {pairedDevices.map((dev) => (
                  <button
                    key={dev.address}
                    type="button"
                    onClick={() => void handleConnectPhone(dev)}
                    className="w-full min-h-[52px] px-4 py-3 rounded-2xl bg-white/8 hover:bg-white/15 border border-white/10 flex items-center justify-between gap-3 text-start cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold truncate">{dev.name}</p>
                      <p className="text-[11px] text-white/55" dir="ltr">{dev.address}</p>
                    </div>
                    <BluetoothIcon size={18} className="text-emerald-400 shrink-0" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function getCarModeInitialized(): boolean {
  try {
    return window.sessionStorage.getItem("soundify_car_auto_prompted") === "1";
  } catch {
    return false;
  }
}

function markCarModeInitialized(): void {
  try {
    window.sessionStorage.setItem("soundify_car_auto_prompted", "1");
  } catch {}
}
