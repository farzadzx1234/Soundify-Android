"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
  CheckCircleIcon,
  DownloadSimpleIcon,
  ShieldCheckIcon,
  SparkleIcon,
  WarningCircleIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  APP_BUILD_NUMBER,
  APP_VERSION,
  GITHUB_RELEASES_LATEST_PAGE,
  MIN_SERVER_SUPPORTED_VERSION,
  AppReleaseUpdateInfo,
  AppUpdateDownloadState,
  AppUpdateRequiredInfo,
  cancelInAppApkDownload,
  checkGitHubReleaseUpdate,
  clearAppUpdateRequired,
  dismissAvailableReleaseVersion,
  getAppUpdateDownloadState,
  getDismissedUpdateVersion,
  installReadyApk,
  isInAppUpdaterSupported,
  isStaleReleaseHttpError,
  isTrustedReleaseUrl,
  openInstallPermissionSettings,
  resetAppUpdateDownload,
  startInAppApkDownload,
  subscribeAppUpdateDownload,
  subscribeAppUpdateRequired,
  subscribeAvailableRelease,
} from "@/lib/appVersion";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { getBackendUrl } from "@/lib/mobileBackend";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import { useI18n } from "@/context/I18nContext";

const OPEN_APP_UPDATE_SHEET_EVENT = "soundify-open-app-update-sheet";

export function openAppUpdateSheet(info?: AppReleaseUpdateInfo | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<AppReleaseUpdateInfo | null>(OPEN_APP_UPDATE_SHEET_EVENT, {
      detail: info ?? null,
    }),
  );
}

function formatMegabytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSpeed(bytesPerSecond: number): string {
  if (!bytesPerSecond || bytesPerSecond <= 0) return "";
  if (bytesPerSecond < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytesPerSecond / 1024))} KB/s`;
  }
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
}

function formatEta(remainingBytes: number, bytesPerSecond: number, isFa: boolean): string {
  if (!remainingBytes || remainingBytes <= 0 || !bytesPerSecond || bytesPerSecond <= 1024) {
    return "";
  }
  const sec = Math.max(1, Math.ceil(remainingBytes / bytesPerSecond));
  if (sec < 60) {
    return isFa ? `حدود ${sec} ثانیه` : `~${sec}s`;
  }
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (s === 0) {
    return isFa ? `حدود ${m} دقیقه` : `~${m}m`;
  }
  return isFa ? `حدود ${m} دقیقه و ${s} ثانیه` : `~${m}m ${s}s`;
}

function formatReleaseDate(iso: string | null | undefined, isFa: boolean): string {
  if (!iso) return "";
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return "";
    return new Intl.DateTimeFormat(isFa ? "fa-IR" : "en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(dt);
  } catch {
    return "";
  }
}

export function parseReleaseNotesLines(rawNotes: string): string[] {
  if (!rawNotes) return [];
  return rawNotes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((line) => !/^#{1,4}\s*soundify\b/i.test(line))
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^[-*•]\s+/, "")
        .replace(/\*\*/g, "")
        .replace(/`([^`]+)`/g, "$1")
        .trim(),
    )
    .filter((line) => line.length > 1)
    .slice(0, 6);
}

/**
 * Soundify Apple Liquid Glass App Update Sheet.
 * Presented in the browser Top Layer (<dialog showModal()>) with 60fps pointer
 * drag-to-dismiss, zero double-blur scrim overhead, SHA-256 verification badges,
 * and strict dark/light adaptive legibility.
 */
export function AppUpdateDialog() {
  const { lang } = useI18n();
  const isFa = lang === "fa";

  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const [requiredInfo, setRequiredInfo] = useState<AppUpdateRequiredInfo | null>(null);
  const [releaseInfo, setReleaseInfo] = useState<AppReleaseUpdateInfo | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string>(() => getDismissedUpdateVersion());
  const [dlState, setDlState] = useState<AppUpdateDownloadState>(() => getAppUpdateDownloadState());
  const [manualOpen, setManualOpen] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [recheckError, setRecheckError] = useState(false);

  useEffect(() => {
    const unsubRequired = subscribeAppUpdateRequired((next) => {
      setRequiredInfo(next);
    });
    const unsubRelease = subscribeAvailableRelease((next) => {
      setReleaseInfo(next);
    });
    const unsubDownload = subscribeAppUpdateDownload((next) => {
      setDlState(next);
    });
    return () => {
      unsubRequired();
      unsubRelease();
      unsubDownload();
    };
  }, []);

  useEffect(() => {
    const onOpenSheet = (e: Event) => {
      const detail = (e as CustomEvent<AppReleaseUpdateInfo | null>).detail;
      if (detail) {
        setReleaseInfo(detail);
      }
      setRecheckError(false);
      setManualOpen(true);
      const curDl = getAppUpdateDownloadState();
      if (curDl.phase === "error" || curDl.phase === "idle") {
        void checkGitHubReleaseUpdate({ force: true, backendBaseUrl: getBackendUrl() }).then((fresh) => {
          if (fresh) {
            setReleaseInfo(fresh);
          }
        });
      }
    };
    window.addEventListener(OPEN_APP_UPDATE_SHEET_EVENT, onOpenSheet);
    return () => window.removeEventListener(OPEN_APP_UPDATE_SHEET_EVENT, onOpenSheet);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void checkGitHubReleaseUpdate({ backendBaseUrl: getBackendUrl() });
    }, 1800);
    return () => window.clearTimeout(timer);
  }, []);

  const isForced = Boolean(requiredInfo);
  const showOptional = Boolean(
    !isForced &&
      releaseInfo?.hasUpdate &&
      releaseInfo.latestVersion &&
      dismissedVersion !== releaseInfo.latestVersion,
  );
  const isOpen = isForced || showOptional || manualOpen;
  const hasUpdate = Boolean(isForced || releaseInfo?.hasUpdate);
  const nativeUpdaterSupported = isInAppUpdaterSupported();
  const missingNativeDigest = Boolean(hasUpdate && nativeUpdaterSupported && !releaseInfo?.assetSha256);

  const isDownloading =
    dlState.phase === "connecting" ||
    dlState.phase === "downloading" ||
    dlState.phase === "verifying" ||
    dlState.phase === "installing";
  const isReadyToInstall = dlState.phase === "ready";
  const needsInstallPermission = dlState.phase === "permission_required";
  const isError = dlState.phase === "error";

  const prevDlPhaseRef = useRef<AppUpdateDownloadState["phase"]>(dlState.phase);
  useEffect(() => {
    const prevPhase = prevDlPhaseRef.current;
    prevDlPhaseRef.current = dlState.phase;
    if (dlState.phase === "permission_required" && prevPhase !== "permission_required") {
      setManualOpen(true);
    }
  }, [dlState.phase]);

  const finalizeDismiss = useCallback(() => {
    // Keep active / ready / permission_required downloads running smoothly in background
    setManualOpen(false);
    if (isForced) {
      clearAppUpdateRequired();
      setRequiredInfo(null);
      return;
    }
    if (releaseInfo?.hasUpdate && releaseInfo.latestVersion) {
      dismissAvailableReleaseVersion(releaseInfo.latestVersion);
      setDismissedVersion(releaseInfo.latestVersion);
    }
    if (dlState.phase === "error") {
      resetAppUpdateDownload();
    }
  }, [dlState.phase, isForced, releaseInfo]);

  // Promote sheet into Browser Top Layer via showModal() BEFORE WAAPI entrance starts,
  // and lock scrollTop to 0 so Chromium dialog auto-focus never scrolls the offscreen sheet upward.
  useLayoutEffect(() => {
    const dlg = dialogRef.current;
    if (!isOpen || !dlg) return;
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
    return () => {
      if (dlg.open) {
        try {
          dlg.close();
        } catch {}
      }
    };
  }, [isOpen]);

  const {
    sheetRef,
    backdropRef,
    requestClose: closeSheet,
    dragHandlers,
  } = useSmoothSheetMotion({
    reportClosing: false,
    isOpen,
    canDismiss: !isForced,
    onDismissComplete: finalizeDismiss,
    dialogRef,
  });

  const requestClose = useCallback(() => {
    void triggerHapticFeedback("light");
    closeSheet();
  }, [closeSheet]);

  // Register Android hardware back button handler when sheet is open
  useEffect(() => {
    if (!isOpen) return;
    return registerBackButtonHandler(() => {
      if (isForced) return true;
      requestClose();
      return true;
    });
  }, [isOpen, isForced, requestClose]);

  const targetVersion =
    releaseInfo?.latestVersion || requiredInfo?.minSupportedVersion || MIN_SERVER_SUPPORTED_VERSION;
  const trustedApkUrl =
    releaseInfo?.apkUrl && isTrustedReleaseUrl(releaseInfo.apkUrl)
      ? releaseInfo.apkUrl
      : releaseInfo?.releasePageUrl && isTrustedReleaseUrl(releaseInfo.releasePageUrl)
        ? releaseInfo.releasePageUrl
        : GITHUB_RELEASES_LATEST_PAGE;
  const trustedReleasePage =
    releaseInfo?.releasePageUrl && isTrustedReleaseUrl(releaseInfo.releasePageUrl)
      ? releaseInfo.releasePageUrl
      : GITHUB_RELEASES_LATEST_PAGE;

  const noteItems = useMemo(() => {
    if (isForced) {
      const msg = isFa
        ? requiredInfo?.messageFa || requiredInfo?.message
        : requiredInfo?.messageEn || requiredInfo?.message;
      return msg ? [msg] : [];
    }
    return parseReleaseNotesLines(releaseInfo?.releaseNotes || "");
  }, [isForced, isFa, requiredInfo, releaseInfo?.releaseNotes]);

  const releaseDateText = useMemo(
    () => formatReleaseDate(releaseInfo?.publishedAt, isFa),
    [releaseInfo?.publishedAt, isFa],
  );

  if (!isOpen) return null;

  const handleRecheck = async () => {
    if (rechecking) return;
    void triggerHapticFeedback("selection");
    setRechecking(true);
    setRecheckError(false);
    try {
      const res = await checkGitHubReleaseUpdate({ force: true, backendBaseUrl: getBackendUrl() });
      if (!res) {
        setRecheckError(true);
      } else {
        setReleaseInfo(res);
      }
    } catch {
      setRecheckError(true);
    } finally {
      setRechecking(false);
    }
  };

  const handlePrimaryAction = () => {
    void triggerHapticFeedback("medium");
    if (needsInstallPermission) {
      void openInstallPermissionSettings();
      return;
    }
    if (isReadyToInstall) {
      void installReadyApk();
      return;
    }
    if (isDownloading) {
      return;
    }
    if (!hasUpdate) {
      void handleRecheck();
      return;
    }
    if (missingNativeDigest) {
      handleOpenGitHubPage();
      return;
    }
    if (isError && isStaleReleaseHttpError(dlState.errorMessage)) {
      void (async () => {
        setRechecking(true);
        try {
          const fresh = await checkGitHubReleaseUpdate({ force: true, backendBaseUrl: getBackendUrl() });
          if (!fresh) {
            setRecheckError(true);
            return;
          }
          setReleaseInfo(fresh);
          if (!fresh.hasUpdate) {
            resetAppUpdateDownload();
            return;
          }
          if (!fresh.assetSha256) {
            window.open(fresh.releasePageUrl, "_blank", "noopener,noreferrer");
            return;
          }
          await startInAppApkDownload({
            apkUrl: fresh.apkUrl,
            releasePageUrl: fresh.releasePageUrl,
            assetName: fresh.assetName,
            assetSize: fresh.assetSize,
            assetSha256: fresh.assetSha256,
            latestVersion: fresh.latestVersion,
            backendBaseUrl: getBackendUrl(),
          });
        } finally {
          setRechecking(false);
        }
      })();
      return;
    }
    void startInAppApkDownload({
      apkUrl: trustedApkUrl,
      releasePageUrl: trustedReleasePage,
      assetName: releaseInfo?.assetName,
      assetSize: releaseInfo?.assetSize,
      assetSha256: releaseInfo?.assetSha256,
      latestVersion: targetVersion,
      backendBaseUrl: getBackendUrl(),
    });
  };

  const handleOpenGitHubPage = () => {
    void triggerHapticFeedback("selection");
    window.open(trustedReleasePage, "_blank", "noopener,noreferrer");
  };

  const showPercent = dlState.percent >= 0 ? Math.min(100, Math.max(0, dlState.percent)) : 0;
  const isIndeterminate = dlState.phase === "connecting" || dlState.percent < 0;
  const speedText = formatSpeed(dlState.bytesPerSecond);
  const remainingBytes =
    dlState.totalBytes > 0 ? Math.max(0, dlState.totalBytes - dlState.downloadedBytes) : 0;
  const etaText =
    dlState.phase === "downloading" ? formatEta(remainingBytes, dlState.bytesPerSecond, isFa) : "";
  const activeStep =
    dlState.phase === "installing" ? 2 : dlState.phase === "verifying" ? 1 : 0;
  const squirclePath =
    "M 32 2.5 H 44 A 17.5 17.5 0 0 1 61.5 20 V 44 A 17.5 17.5 0 0 1 44 61.5 H 20 A 17.5 17.5 0 0 1 2.5 44 V 20 A 17.5 17.5 0 0 1 20 2.5 Z";
  const squircleDashOffset = Math.max(0, 100 - showPercent);
  const updateSteps = isFa
    ? ["دریافت", "بررسی", "نصب"]
    : ["Download", "Verify", "Install"];
  const progressLabel =
    dlState.phase === "connecting"
      ? isFa
        ? "در حال اتصال امن به گیت‌هاب..."
        : "Connecting securely to GitHub..."
      : dlState.phase === "verifying"
        ? isFa
          ? "در حال بررسی سلامت فایل APK..."
          : "Verifying APK integrity..."
        : dlState.phase === "installing"
          ? isFa
            ? "در حال باز کردن نصب‌کننده اندروید..."
            : "Opening Android installer..."
          : dlState.totalBytes > 0
            ? `${formatMegabytes(dlState.downloadedBytes)} / ${formatMegabytes(dlState.totalBytes)}`
            : formatMegabytes(dlState.downloadedBytes);
  const progressSubLabel =
    dlState.phase === "connecting"
      ? isFa
        ? "دریافت اطلاعات فایل از سرور..."
        : "Fetching package info..."
      : dlState.phase === "verifying"
        ? isFa
          ? "تایید امضا و سلامت بسته..."
          : "Validating package checksum..."
        : dlState.phase === "installing"
          ? isFa
            ? "نصب خودکار..."
            : "Starting package installer..."
          : dlState.resumed && (dlState.resumedFromBytes || 0) > 0
            ? isFa
              ? `ادامه دانلود از ${formatMegabytes(dlState.resumedFromBytes || 0)}...`
              : `Resuming from ${formatMegabytes(dlState.resumedFromBytes || 0)}...`
            : isFa
              ? "در حال دانلود درون‌برنامه‌ای..."
              : "Downloading inside app...";

  const eyebrowText = isDownloading
    ? dlState.phase === "verifying"
      ? isFa
        ? "تأیید امنیت"
        : "Verifying"
      : dlState.phase === "installing"
        ? isFa
          ? "آماده‌سازی نصب"
          : "Installing"
        : isFa
          ? "در حال به‌روزرسانی"
          : "Updating App"
    : isForced
      ? isFa
        ? "به‌روزرسانی ضروری"
        : "Required Update"
      : hasUpdate
        ? isFa
          ? "به‌روزرسانی جدید"
          : "Update Available"
        : isFa
          ? "نسخه فعلی به‌روز است"
          : "Up to Date";

  const sheetTitle = isDownloading
    ? dlState.phase === "verifying"
      ? isFa
        ? "در حال بررسی سلامت فایل"
        : "Verifying Update"
      : dlState.phase === "installing"
        ? isFa
          ? "در حال باز کردن نصب‌کننده"
          : "Launching Installer"
        : isFa
          ? "در حال به‌روزرسانی ساندیفای"
          : "Updating Soundify"
    : isForced
      ? isFa
        ? "نیاز به بروزرسانی ضروری"
        : "Update Required"
      : hasUpdate
        ? isFa
          ? "نسخه جدید ساندیفای آماده است"
          : "Soundify Update Available"
        : isFa
          ? "ساندیفای به‌روز است"
          : "Soundify is Up to Date";

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-modal="true"
      aria-labelledby="sf-update-title"
      data-custom-backdrop="true"
      dir={isFa ? "rtl" : "ltr"}
      onCancel={(e) => {
        e.preventDefault();
        if (!isForced) {
          requestClose();
        }
      }}
      className="sf-update-dialog fixed inset-0 z-[1200] overflow-hidden items-end justify-center sm:items-center sm:p-5 bg-transparent outline-none"
    >
      {/* Frosted dimming scrim beneath functional sheet — sibling with data-sheet-backdrop so Liquid Glass CSS never paints it solid */}
      <div
        ref={backdropRef}
        data-sheet-backdrop="true"
        className="sf-lg-sheet-backdrop sf-backdrop-in fixed inset-0 bg-black/52 backdrop-blur-md transition-opacity motion-reduce:transition-none"
        onClick={!isForced ? requestClose : undefined}
        aria-hidden="true"
      />

      {/* Functional Layer: Adaptive Apple Liquid Glass Software Update Sheet */}
      <div
        ref={sheetRef}
        style={{ backfaceVisibility: "hidden" }}
        className="sf-lg-sheet-surface sf-sheet-up relative z-10 flex flex-col max-h-[calc(100dvh-var(--sat,0px)-1rem)] w-full sm:max-w-[432px] overflow-hidden rounded-t-[32px] sm:rounded-[30px] border-t sm:border border-black/[0.08] dark:border-white/[0.14] bg-[#f8f9fc] dark:bg-[#12141c] shadow-[0_-16px_48px_rgba(0,0,0,0.34)] sm:shadow-[0_28px_72px_rgba(0,0,0,0.58)] px-5 pt-2.5 pb-[max(2rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.1rem))] sm:py-6 text-slate-900 dark:text-white"
      >
        {/* Whisper-soft ambient top sheen */}
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 h-28 ${
            isForced
              ? "bg-gradient-to-b from-amber-500/[0.12] via-amber-500/[0.03] to-transparent dark:from-amber-400/[0.12]"
              : hasUpdate
                ? "bg-gradient-to-b from-indigo-500/[0.11] via-sky-500/[0.03] to-transparent dark:from-indigo-400/[0.14]"
                : "bg-gradient-to-b from-slate-500/[0.07] via-transparent to-transparent dark:from-white/[0.06]"
          }`}
          aria-hidden="true"
        />

        {/* Interactive Drag Handle + Hero Header */}
        <div
          {...dragHandlers}
          className="relative shrink-0 touch-none select-none"
        >
          {/* Mobile sheet grabber handle */}
          <div
            data-sheet-drag-handle="true"
            className="mx-auto mb-4 h-1.5 w-10 rounded-full bg-slate-900/[0.18] dark:bg-white/25 sm:hidden"
            aria-hidden="true"
          />

          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-1 items-center gap-3.5 min-w-0">
              <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
                {isDownloading && (
                  <>
                    <div
                      aria-hidden="true"
                      className="sf-update-icon-aura pointer-events-none absolute inset-1 rounded-[18px] bg-[radial-gradient(circle,rgba(99,102,241,0.26)_0%,rgba(56,189,248,0.10)_56%,transparent_78%)]"
                    />
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 64 64"
                      className="pointer-events-none absolute inset-0 h-full w-full"
                    >
                      <path
                        d={squirclePath}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        className="text-indigo-500/18 dark:text-white/14"
                      />
                      {!isIndeterminate && dlState.phase === "downloading" ? (
                        <path
                          d={squirclePath}
                          pathLength={100}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeDasharray={100}
                          strokeDashoffset={squircleDashOffset}
                          className="text-indigo-500 dark:text-sky-400 transition-[stroke-dashoffset] duration-300 ease-out"
                        />
                      ) : (
                        <path
                          d={squirclePath}
                          pathLength={100}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeDasharray="28 72"
                          className="sf-update-ring-sweep text-indigo-500 dark:text-sky-400"
                        />
                      )}
                    </svg>
                  </>
                )}
                <div className="relative z-10 h-[50px] w-[50px] overflow-hidden rounded-[13px] border border-black/10 dark:border-white/15 bg-slate-950 shadow-[0_8px_20px_rgba(0,0,0,0.22)]">
                  <img
                    src="/icons/icon-192.png"
                    alt="Soundify"
                    className="h-full w-full object-cover"
                  />
                </div>
                <span
                  aria-hidden="true"
                  className={`absolute bottom-0 end-0 z-20 flex h-[22px] w-[22px] items-center justify-center rounded-full ring-2 ring-[#f8f9fc] dark:ring-[#12141c] shadow-sm ${
                    needsInstallPermission || isForced
                      ? "bg-amber-500 text-white"
                      : isReadyToInstall || !hasUpdate
                        ? "sf-update-state-in bg-emerald-600 text-white"
                        : "bg-indigo-500 text-white"
                  }`}
                >
                  {needsInstallPermission || isForced ? (
                    <ShieldCheckIcon className="h-3 w-3" weight="fill" />
                  ) : isReadyToInstall || !hasUpdate ? (
                    <CheckCircleIcon className="h-3.5 w-3.5" weight="fill" />
                  ) : dlState.phase === "verifying" ? (
                    <ShieldCheckIcon className="h-3 w-3 animate-pulse" weight="fill" />
                  ) : (
                    <DownloadSimpleIcon
                      className={`h-3 w-3 ${dlState.phase === "downloading" ? "sf-update-arrow-bob" : ""}`}
                      weight="bold"
                    />
                  )}
                </span>
              </div>

              <div className="flex-1 min-w-0 text-start">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                    isForced
                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                      : hasUpdate
                        ? "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300"
                        : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      isForced
                        ? "bg-amber-500"
                        : hasUpdate
                          ? "bg-indigo-500 animate-pulse"
                          : "bg-emerald-500"
                    }`}
                    aria-hidden="true"
                  />
                  {eyebrowText}
                </span>

                <h2
                  id="sf-update-title"
                  className="mt-1 text-[18px] font-extrabold leading-tight tracking-tight text-slate-900 dark:text-white"
                >
                  {sheetTitle}
                </h2>

                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px] font-medium text-slate-700 dark:text-white/78">
                  <span
                    dir="ltr"
                    className="inline-flex items-center gap-1 rounded-full bg-slate-900/[0.06] dark:bg-white/[0.1] px-2.5 py-0.5 font-semibold text-slate-800 dark:text-white tabular-nums"
                  >
                    {hasUpdate ? (
                      <>
                        <span>v{APP_VERSION}</span>
                        <span aria-hidden="true" className="opacity-60">→</span>
                        <span>v{targetVersion}</span>
                      </>
                    ) : (
                      <span>v{APP_VERSION} ({APP_BUILD_NUMBER})</span>
                    )}
                  </span>

                  {hasUpdate && releaseInfo && releaseInfo.assetSize > 0 && (
                    <span
                      dir="ltr"
                      className="rounded-full bg-slate-900/[0.04] dark:bg-white/[0.06] px-2 py-0.5 tabular-nums text-[11px] font-semibold text-slate-700 dark:text-white/78"
                    >
                      {formatMegabytes(releaseInfo.assetSize)}
                    </span>
                  )}

                  {releaseInfo?.assetSha256 && (
                    <span
                      dir="ltr"
                      className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-bold text-emerald-700 dark:text-emerald-300"
                    >
                      <ShieldCheckIcon className="h-3 w-3" weight="fill" aria-hidden="true" />
                      SHA-256
                    </span>
                  )}
                </div>
              </div>
            </div>

            {!isForced && (
              <button
                type="button"
                onClick={requestClose}
                aria-label={isFa ? "بستن" : "Close"}
                className="inline-flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-black/[0.05] dark:bg-white/[0.09] text-slate-600 dark:text-white/80 transition active:scale-95 hover:bg-black/[0.09] dark:hover:bg-white/[0.15] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40 dark:focus-visible:ring-white/50 cursor-pointer"
              >
                <XIcon className="h-5 w-5" weight="bold" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Content Surface (Grouped Material — zero glass-on-glass) */}
        <div className="relative mt-4 min-h-0 overflow-y-auto overscroll-contain space-y-3 [scrollbar-width:none]">
          {isDownloading ? (
            <div className="sf-update-state-in rounded-[24px] border border-indigo-500/20 dark:border-indigo-400/20 bg-gradient-to-b from-indigo-500/[0.06] via-slate-900/[0.03] to-slate-900/[0.03] dark:from-indigo-400/[0.09] dark:via-white/[0.045] dark:to-white/[0.035] p-4 space-y-3.5">
              {/* 3-Stage Animated Stepper */}
              <div className="flex items-center gap-1.5" aria-hidden="true">
                {updateSteps.map((label, idx) => {
                  const isDone = idx < activeStep;
                  const isActive = idx === activeStep;
                  return (
                    <React.Fragment key={label}>
                      <div
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold transition-[background-color,color] duration-200 ${
                          isDone
                            ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                            : isActive
                              ? "bg-indigo-500/14 text-indigo-700 dark:bg-indigo-400/20 dark:text-sky-200"
                              : "bg-slate-900/[0.04] text-slate-500 dark:bg-white/[0.05] dark:text-white/45"
                        }`}
                      >
                        <span className="relative flex h-2 w-2 items-center justify-center">
                          {isActive && (
                            <span className="sf-update-step-pulse absolute inset-0 rounded-full bg-indigo-500 dark:bg-sky-300" />
                          )}
                          <span
                            className={`relative h-2 w-2 rounded-full ${
                              isDone
                                ? "bg-emerald-500 dark:bg-emerald-400"
                                : isActive
                                  ? "bg-indigo-500 dark:bg-sky-300"
                                  : "bg-slate-400/50 dark:bg-white/25"
                            }`}
                          />
                        </span>
                        <span>{label}</span>
                      </div>
                      {idx < updateSteps.length - 1 && (
                        <div
                          className={`h-[1.5px] flex-1 rounded-full transition-colors duration-300 ${
                            idx < activeStep
                              ? "bg-emerald-500/45 dark:bg-emerald-400/45"
                              : "bg-slate-900/10 dark:bg-white/10"
                          }`}
                        />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>

              {/* Hero Percentage & Transfer Readout */}
              <div className="flex items-end justify-between gap-2">
                <div className="min-w-0">
                  {!isIndeterminate ? (
                    <div className="flex items-baseline gap-1.5" dir="ltr">
                      <span className="text-[24px] leading-none font-black tabular-nums tracking-tight text-slate-900 dark:text-white">
                        {showPercent}%
                      </span>
                      <span dir="ltr" className="text-[11.5px] font-semibold text-slate-600 dark:text-white/65 tabular-nums">
                        {progressLabel}
                      </span>
                    </div>
                  ) : (
                    <span className="inline-block text-[13.5px] font-bold text-slate-800 dark:text-white/92 animate-pulse">
                      {progressLabel}
                    </span>
                  )}
                </div>

                {speedText && dlState.phase === "downloading" && (
                  <span
                    dir="ltr"
                    className="shrink-0 rounded-full bg-indigo-500/10 dark:bg-white/[0.1] px-2.5 py-0.5 text-[11px] tabular-nums font-bold text-indigo-700 dark:text-sky-200"
                  >
                    {speedText}
                  </span>
                )}
              </div>

              {/* Fluid Liquid-Sheen Progress Track */}
              <div
                dir="ltr"
                className="relative h-3 w-full overflow-hidden rounded-full bg-slate-900/12 dark:bg-white/14 shadow-inner"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={!isIndeterminate ? showPercent : undefined}
              >
                {!isIndeterminate ? (
                  <div
                    className="relative h-full w-full origin-left overflow-hidden rounded-full bg-gradient-to-r from-indigo-600 via-sky-500 to-indigo-400 dark:from-indigo-400 dark:via-sky-300 dark:to-white transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none will-change-transform"
                    style={{ transform: `scaleX(${Math.max(0.02, showPercent / 100)})` }}
                  >
                    <div
                      aria-hidden="true"
                      className="sf-update-progress-sheen pointer-events-none absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-transparent via-white/55 to-transparent"
                    />
                  </div>
                ) : (
                  <div className="sf-progress-indeterminate h-full rounded-full bg-gradient-to-r from-indigo-500 via-sky-400 to-indigo-400 dark:from-indigo-400 dark:via-sky-300 dark:to-white" />
                )}
              </div>

              {/* Status & ETA Row */}
              <div className="flex items-center justify-between gap-2 text-[11.5px] text-slate-700 dark:text-white/78">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500 dark:bg-sky-300 animate-pulse"
                  />
                  <span className="truncate">{progressSubLabel}</span>
                </span>
                {etaText && (
                  <span className="shrink-0 rounded-full bg-black/[0.05] dark:bg-white/[0.08] px-2 py-0.5 tabular-nums font-semibold text-slate-700 dark:text-white/80">
                    {etaText}
                  </span>
                )}
              </div>
            </div>
          ) : needsInstallPermission ? (
            <div className="sf-update-state-in rounded-[22px] border border-amber-500/25 bg-amber-500/10 p-4 text-[13px] leading-relaxed text-amber-900 dark:text-amber-100">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-700 dark:text-amber-300">
                  <ShieldCheckIcon className="h-5 w-5" weight="fill" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="font-bold">
                    {isFa ? "اجازه نصب برنامه لازم است" : "Install permission needed"}
                  </p>
                  <p className="mt-1 text-[12.5px] opacity-90">
                    {isFa
                      ? "فایل آپدیت دانلود و بررسی شد. برای نصب مستقیم درون برنامه، یک‌بار گزینه «نصب از منابع ناشناس» را برای ساندیفای فعال کنید."
                      : "The update APK is verified and ready. Enable \"Install unknown apps\" once for Soundify to launch the installer."}
                  </p>
                </div>
              </div>
            </div>
          ) : isReadyToInstall ? (
            <div className="sf-update-state-in rounded-[22px] border border-emerald-500/25 bg-emerald-500/10 p-4 text-[13px] leading-relaxed text-emerald-900 dark:text-emerald-100">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">
                  <CheckCircleIcon className="h-5 w-5" weight="fill" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="font-bold">
                    {isFa ? "بسته نصب آماده است" : "Installer Ready"}
                  </p>
                  <p className="mt-1 text-[12.5px] opacity-90">
                    {isFa
                      ? "فایل آپدیت با موفقیت دانلود و تایید شد. برای شروع نصب دکمه زیر را لمس کنید."
                      : "The verified APK package is cached on your device. Tap below to launch Android installer."}
                  </p>
                </div>
              </div>
            </div>
          ) : isError ? (
            <div className="sf-update-state-in rounded-[22px] border border-rose-500/25 bg-rose-500/10 p-4 text-[13px] leading-relaxed text-rose-900 dark:text-rose-100">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-500/20 text-rose-700 dark:text-rose-300">
                  <WarningCircleIcon className="h-5 w-5" weight="fill" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="font-bold">
                    {isFa ? "دانلود درون‌برنامه‌ای انجام نشد" : "In-app download failed"}
                  </p>
                  <p className="mt-1 break-words text-[12px] opacity-85" dir="ltr">
                    {dlState.errorMessage || "Network timeout"}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <>
              {!hasUpdate && (
                <div className="rounded-[20px] border border-emerald-500/20 bg-emerald-500/[0.08] px-4 py-3 text-[13px] text-emerald-900 dark:text-emerald-100">
                  <div className="flex items-center gap-2.5">
                    <CheckCircleIcon className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-300" weight="fill" aria-hidden="true" />
                    <span className="font-semibold">
                      {recheckError
                        ? isFa
                          ? "بررسی مجدد انجام نشد؛ اتصال اینترنت را بررسی کنید."
                          : "Could not reach GitHub Releases. Check your connection."
                        : isFa
                          ? "شما از آخرین نسخه منتشرشده ساندیفای استفاده می‌کنید."
                          : "You are running the latest version of Soundify."}
                    </span>
                  </div>
                </div>
              )}

              {missingNativeDigest && (
                <div className="rounded-[20px] border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[12.5px] leading-relaxed text-amber-900 dark:text-amber-100">
                  <div className="flex items-start gap-2.5">
                    <ShieldCheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" weight="fill" aria-hidden="true" />
                    <span>
                      {isFa
                        ? "هش تایید SHA-256 این نسخه در دسترس نیست؛ نصب مستقیم درون برنامه مسدود شد. می‌توانید نسخه را از صفحه گیت‌هاب بررسی و دریافت کنید."
                        : "SHA-256 digest is unavailable for this release; direct in-app install is blocked. Open the GitHub Release page instead."}
                    </span>
                  </div>
                </div>
              )}

              {noteItems.length > 0 ? (
                <div className="rounded-[22px] border border-black/[0.06] dark:border-white/[0.08] bg-slate-900/[0.032] dark:bg-white/[0.048] px-4 py-3.5">
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold tracking-wide text-slate-700 dark:text-white/78">
                      <SparkleIcon className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-300" weight="fill" aria-hidden="true" />
                      {isFa ? "تغییرات این نسخه" : "What's New"}
                    </span>
                    {releaseDateText && (
                      <span className="rounded-full bg-black/[0.05] dark:bg-white/[0.08] px-2 py-0.5 text-[10.5px] font-medium text-slate-700 dark:text-white/78 tabular-nums">
                        {releaseDateText}
                      </span>
                    )}
                  </div>
                  <ul className="max-h-[240px] space-y-2 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden text-[13px] leading-relaxed text-slate-700 dark:text-white/86 pe-1">
                    {noteItems.map((line, idx) => (
                      <li key={idx} className="flex items-start gap-2.5">
                        <span
                          className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500/80 dark:bg-indigo-300/80"
                          aria-hidden="true"
                        />
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                hasUpdate && (
                  <p className="rounded-[22px] border border-black/[0.06] dark:border-white/[0.08] bg-slate-900/[0.032] dark:bg-white/[0.048] px-4 py-3.5 text-[13px] leading-relaxed text-slate-700 dark:text-white/82">
                    {isFa
                      ? "بهبود سرعت پخش، رفع باگ‌ها و بهینه‌سازی پایداری در این نسخه اعمال شده است."
                      : "Performance improvements, bug fixes, and stability upgrades are ready for your device."}
                  </p>
                )
              )}
            </>
          )}
        </div>

        {/* Action Hierarchy: One Prominent Primary CTA + Equal-Height Neutral Secondary Actions */}
        <div className="relative mt-5 flex shrink-0 flex-col gap-2.5">
          {!isDownloading ? (
            <button
              type="button"
              disabled={rechecking}
              onClick={handlePrimaryAction}
              className="flex h-12 min-h-[48px] w-full items-center justify-center gap-2 rounded-[18px] bg-slate-950 dark:bg-white px-5 text-[14.5px] font-bold text-white dark:text-slate-950 shadow-[0_6px_20px_rgba(15,23,42,0.18)] dark:shadow-[0_6px_22px_rgba(255,255,255,0.14)] transition-[transform,opacity,background-color] duration-[160ms] ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] hover:opacity-95 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/50 dark:focus-visible:ring-white/60 cursor-pointer"
            >
              {!hasUpdate && !needsInstallPermission && !isReadyToInstall && !isError ? (
                <ArrowClockwiseIcon
                  className={`h-5 w-5 ${rechecking ? "animate-spin" : ""}`}
                  weight="bold"
                  aria-hidden="true"
                />
              ) : missingNativeDigest && !needsInstallPermission && !isReadyToInstall ? (
                <ArrowSquareOutIcon className="h-5 w-5" weight="bold" aria-hidden="true" />
              ) : (
                <DownloadSimpleIcon className="h-5 w-5" weight="bold" aria-hidden="true" />
              )}
              <span>
                {needsInstallPermission
                  ? isFa
                    ? "فعال‌سازی مجوز و ادامه نصب"
                    : "Allow Permission & Install"
                  : isReadyToInstall
                    ? isFa
                      ? `نصب نسخه v${targetVersion}`
                      : `Install v${targetVersion}`
                    : missingNativeDigest
                      ? isFa
                        ? "باز کردن صفحه گیت‌هاب"
                        : "Open GitHub Release"
                      : isError
                        ? dlState.downloadedBytes > 0
                          ? isFa
                            ? `ادامه دانلود (${formatMegabytes(dlState.downloadedBytes)})`
                            : `Resume Download (${formatMegabytes(dlState.downloadedBytes)})`
                          : isFa
                            ? "تلاش مجدد برای دانلود"
                            : "Retry In-App Download"
                        : !hasUpdate
                          ? rechecking
                            ? isFa
                              ? "در حال بررسی..."
                              : "Checking..."
                            : isFa
                              ? "بررسی مجدد به‌روزرسانی"
                              : "Check Again"
                          : nativeUpdaterSupported
                            ? isFa
                              ? "دانلود و نصب مستقیم"
                              : "Download & Install"
                            : isFa
                              ? "دانلود از گیت‌هاب"
                              : "Download from GitHub"}
              </span>
            </button>
          ) : (
            <div className="flex flex-col gap-2">
              {!isForced && (
                <button
                  type="button"
                  onClick={requestClose}
                  className="flex h-12 min-h-[48px] w-full items-center justify-center rounded-[18px] bg-slate-950 dark:bg-white px-5 text-[14px] font-bold text-white dark:text-slate-950 transition-[transform,opacity,background-color] duration-[160ms] ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/50 dark:focus-visible:ring-white/60 cursor-pointer"
                >
                  {isFa ? "ادامه دانلود در پس‌زمینه" : "Continue in Background"}
                </button>
              )}
              <button
                type="button"
                onClick={() => void cancelInAppApkDownload()}
                className="flex h-11 min-h-[44px] w-full items-center justify-center rounded-[16px] bg-black/[0.06] dark:bg-white/[0.11] px-5 text-[13.5px] font-semibold text-slate-800 dark:text-white transition-[transform,opacity,background-color] duration-[160ms] ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] hover:bg-black/[0.1] dark:hover:bg-white/[0.16] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40 dark:focus-visible:ring-white/50 cursor-pointer"
              >
                {isFa ? "لغو دانلود" : "Cancel Download"}
              </button>
            </div>
          )}

          {!isDownloading && !isForced && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={requestClose}
                className="flex h-11 min-h-[44px] flex-1 items-center justify-center rounded-[16px] bg-black/[0.05] dark:bg-white/[0.08] px-4 text-[13.5px] font-semibold text-slate-700 dark:text-white/85 transition active:scale-[0.98] hover:bg-black/[0.08] dark:hover:bg-white/[0.13] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40 dark:focus-visible:ring-white/50 cursor-pointer"
              >
                {hasUpdate ? (isFa ? "بعداً یادآوری کن" : "Not Now") : isFa ? "بستن" : "Done"}
              </button>

              <button
                type="button"
                onClick={handleOpenGitHubPage}
                className="inline-flex h-11 min-h-[44px] items-center justify-center gap-1.5 rounded-[16px] bg-black/[0.05] dark:bg-white/[0.08] px-4 text-[13px] font-semibold text-slate-700 dark:text-white/85 transition active:scale-[0.98] hover:bg-black/[0.08] dark:hover:bg-white/[0.13] cursor-pointer"
              >
                <ArrowSquareOutIcon className="h-4 w-4" weight="bold" aria-hidden="true" />
                <span>{isFa ? "صفحه گیت‌هاب" : "GitHub"}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
