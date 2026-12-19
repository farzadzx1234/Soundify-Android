"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowSquareOutIcon,
  CheckCircleIcon,
  DownloadSimpleIcon,
  ShieldCheckIcon,
  WarningCircleIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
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
  isTrustedReleaseUrl,
  openInstallPermissionSettings,
  resetAppUpdateDownload,
  startInAppApkDownload,
  subscribeAppUpdateDownload,
  subscribeAppUpdateRequired,
  subscribeAvailableRelease,
} from "@/lib/appVersion";
import { getBackendUrl } from "@/lib/mobileBackend";
import { useI18n } from "@/context/I18nContext";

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

function parseReleaseNotesLines(rawNotes: string): string[] {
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
 * Supports one-tap in-app APK streaming download + integrity verification +
 * native Android package install, with strict dark/light adaptive legibility.
 */
export function AppUpdateDialog() {
  const { lang } = useI18n();
  const isFa = lang === "fa";

  const [requiredInfo, setRequiredInfo] = useState<AppUpdateRequiredInfo | null>(null);
  const [releaseInfo, setReleaseInfo] = useState<AppReleaseUpdateInfo | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string>(() => getDismissedUpdateVersion());
  const [dlState, setDlState] = useState<AppUpdateDownloadState>(() => getAppUpdateDownloadState());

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
  const isOpen = isForced || showOptional;

  const targetVersion = releaseInfo?.latestVersion || requiredInfo?.minSupportedVersion || MIN_SERVER_SUPPORTED_VERSION;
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

  const isDownloading =
    dlState.phase === "connecting" ||
    dlState.phase === "downloading" ||
    dlState.phase === "verifying" ||
    dlState.phase === "installing";
  const isReadyToInstall = dlState.phase === "ready";
  const needsInstallPermission = dlState.phase === "permission_required";
  const isError = dlState.phase === "error";

  const noteItems = useMemo(() => {
    if (isForced) {
      const msg = isFa
        ? requiredInfo?.messageFa || requiredInfo?.message
        : requiredInfo?.messageEn || requiredInfo?.message;
      return msg ? [msg] : [];
    }
    return parseReleaseNotesLines(releaseInfo?.releaseNotes || "");
  }, [isForced, isFa, requiredInfo, releaseInfo?.releaseNotes]);

  if (!isOpen) return null;

  const handleDismiss = () => {
    if (isDownloading) {
      void cancelInAppApkDownload();
    }
    if (isForced) {
      clearAppUpdateRequired();
      setRequiredInfo(null);
      return;
    }
    if (releaseInfo?.latestVersion) {
      dismissAvailableReleaseVersion(releaseInfo.latestVersion);
      setDismissedVersion(releaseInfo.latestVersion);
    }
    resetAppUpdateDownload();
  };

  const handlePrimaryAction = () => {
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
    void startInAppApkDownload({
      apkUrl: trustedApkUrl,
      releasePageUrl: trustedReleasePage,
      assetName: releaseInfo?.assetName,
      assetSize: releaseInfo?.assetSize,
      assetSha256: releaseInfo?.assetSha256,
      latestVersion: targetVersion,
    });
  };

  const handleOpenGitHubPage = () => {
    window.open(trustedReleasePage, "_blank", "noopener,noreferrer");
  };

  const showPercent = dlState.percent >= 0 ? Math.min(100, Math.max(0, dlState.percent)) : 0;
  const isIndeterminate = dlState.phase === "connecting" || dlState.percent < 0;
  const speedText = formatSpeed(dlState.bytesPerSecond);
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
          : isFa
            ? "در حال دانلود درون‌برنامه‌ای..."
            : "Downloading inside app...";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sf-update-title"
      dir={isFa ? "rtl" : "ltr"}
      className="fixed inset-0 z-[1200] flex items-end justify-center sm:items-center sm:p-5"
    >
      {/* Dimming scrim beneath functional sheet */}
      <div
        className="absolute inset-0 bg-black/65 backdrop-blur-md transition-opacity motion-reduce:transition-none"
        style={{ animation: "sf-backdrop-in 0.24s cubic-bezier(0.23, 1, 0.32, 1) both" }}
        onClick={!isForced && !isDownloading ? handleDismiss : undefined}
        aria-hidden="true"
      />

      {/* Functional Layer: Adaptive Liquid Glass Sheet */}
      <div
        className="sf-sheet-up relative z-10 w-full sm:max-w-[420px] rounded-t-[32px] sm:rounded-[30px] border border-black/[0.08] dark:border-white/[0.14] bg-white/90 dark:bg-[#11131a]/92 backdrop-blur-2xl shadow-[0_-12px_40px_rgba(0,0,0,0.32)] sm:shadow-[0_24px_60px_rgba(0,0,0,0.55)] px-5 pt-3 pb-[max(2rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.1rem))] sm:py-6 text-slate-900 dark:text-white"
      >
        {/* Top specular hairline */}
        <div
          className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-white/70 to-transparent dark:via-white/30"
          aria-hidden="true"
        />

        {/* Mobile sheet grabber handle */}
        <div className="mx-auto mb-3.5 h-1 w-9 rounded-full bg-slate-900/15 dark:bg-white/20 sm:hidden" aria-hidden="true" />

        {/* Header Row: App Identity + Title + >=44px Close Action */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-1 items-center gap-3.5 min-w-0">
            <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-[14px] border border-black/10 dark:border-white/15 bg-slate-950 shadow-sm">
              <img
                src="/icons/icon-192.png"
                alt="Soundify"
                className="h-full w-full object-cover"
              />
            </div>

            <div className="flex-1 min-w-0 text-start">
              <h2
                id="sf-update-title"
                className="text-[16.5px] font-bold leading-snug tracking-tight text-slate-900 dark:text-white"
              >
                {isForced
                  ? isFa
                    ? "نیاز به بروزرسانی ضروری"
                    : "Update Required"
                  : isFa
                    ? "نسخه جدید ساندیفای آماده است"
                    : "Soundify Update Available"}
              </h2>

              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] font-medium text-slate-600 dark:text-white/65">
                <span
                  dir="ltr"
                  className="inline-flex items-center gap-1 rounded-full bg-slate-900/[0.06] dark:bg-white/[0.1] px-2.5 py-0.5 font-semibold text-slate-800 dark:text-white tabular-nums"
                >
                  <span>v{APP_VERSION}</span>
                  <span aria-hidden="true">→</span>
                  <span>v{targetVersion}</span>
                </span>

                {releaseInfo && releaseInfo.assetSize > 0 && (
                  <span dir="ltr" className="tabular-nums text-[11.5px] text-slate-500 dark:text-white/50">
                    • {formatMegabytes(releaseInfo.assetSize)}
                  </span>
                )}
              </div>
            </div>
          </div>

          {!isForced && (
            <button
              type="button"
              onClick={handleDismiss}
              aria-label={isFa ? "بستن" : "Close"}
              className="inline-flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-slate-600 dark:text-white/75 transition active:scale-95 hover:bg-black/[0.09] dark:hover:bg-white/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40 dark:focus-visible:ring-white/50 cursor-pointer"
            >
              <XIcon className="h-5 w-5" weight="bold" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Content Surface (Opaque/Grouped Material — no glass-on-glass) */}
        <div className="mt-4 space-y-3">
          {isDownloading ? (
            <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-slate-900/[0.035] dark:bg-white/[0.05] p-4">
              <div className="flex items-center justify-between gap-2 text-[13px] font-semibold">
                <span
                  dir={dlState.phase === "downloading" ? "ltr" : undefined}
                  className="text-slate-800 dark:text-white/90 tabular-nums"
                >
                  {progressLabel}
                </span>
                <span dir="ltr" className="tabular-nums font-bold text-slate-900 dark:text-white">
                  {!isIndeterminate ? `${showPercent}%` : "..."}
                </span>
              </div>

              <div
                dir="ltr"
                className="relative mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-900/12 dark:bg-white/15"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={!isIndeterminate ? showPercent : undefined}
              >
                {!isIndeterminate ? (
                  <div
                    className="h-full w-full origin-left rounded-full bg-slate-900 dark:bg-white transition-transform duration-150 ease-out motion-reduce:transition-none will-change-transform"
                    style={{ transform: `scaleX(${Math.max(0.015, showPercent / 100)})` }}
                  />
                ) : (
                  <div className="sf-progress-indeterminate h-full rounded-full bg-slate-900 dark:bg-white" />
                )}
              </div>

              <div className="mt-2 flex items-center justify-between text-[11.5px] text-slate-500 dark:text-white/55">
                <span>{progressSubLabel}</span>
                {speedText && dlState.phase === "downloading" && (
                  <span dir="ltr" className="tabular-nums font-medium">
                    {speedText}
                  </span>
                )}
              </div>
            </div>
          ) : needsInstallPermission ? (
            <div className="rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-[13px] leading-relaxed text-amber-900 dark:text-amber-200">
              <div className="flex items-start gap-2.5">
                <ShieldCheckIcon className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-300" weight="bold" aria-hidden="true" />
                <div>
                  <p className="font-semibold">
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
            <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/10 p-4 text-[13px] leading-relaxed text-emerald-900 dark:text-emerald-200">
              <div className="flex items-start gap-2.5">
                <CheckCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-300" weight="fill" aria-hidden="true" />
                <div>
                  <p className="font-semibold">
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
            <div className="rounded-2xl border border-rose-500/25 bg-rose-500/10 p-4 text-[13px] leading-relaxed text-rose-900 dark:text-rose-200">
              <div className="flex items-start gap-2.5">
                <WarningCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-300" weight="fill" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="font-semibold">
                    {isFa ? "دانلود درون‌برنامه‌ای انجام نشد" : "In-app download failed"}
                  </p>
                  <p className="mt-1 break-words text-[12px] opacity-85" dir="ltr">
                    {dlState.errorMessage || "Network timeout"}
                  </p>
                </div>
              </div>
            </div>
          ) : noteItems.length > 0 ? (
            <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-slate-900/[0.035] dark:bg-white/[0.05] px-4 py-3">
              <p className="mb-2 text-[11.5px] font-semibold uppercase tracking-wide text-slate-500 dark:text-white/50">
                {isFa ? "تغییرات این نسخه" : "What's New"}
              </p>
              <ul className="max-h-36 space-y-1.5 overflow-y-auto text-[13px] leading-relaxed text-slate-700 dark:text-white/85">
                {noteItems.map((line, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span
                      className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400 dark:bg-white/40"
                      aria-hidden="true"
                    />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-slate-900/[0.035] dark:bg-white/[0.05] px-4 py-3 text-[13px] leading-relaxed text-slate-700 dark:text-white/80">
              {isFa
                ? "بهبود سرعت پخش، رفع باگ‌ها و بهینه‌سازی پایداری در این نسخه اعمال شده است."
                : "Performance improvements, bug fixes, and stability upgrades are ready for your device."}
            </p>
          )}
        </div>

        {/* Action Hierarchy: One Prominent Primary CTA + Equal-Height Neutral Secondary Action */}
        <div className="mt-5 flex flex-col gap-2.5">
          {!isDownloading ? (
            <button
              type="button"
              onClick={handlePrimaryAction}
              className="flex h-12 min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-slate-900 dark:bg-white px-5 text-[14.5px] font-bold text-white dark:text-slate-950 shadow-sm transition active:scale-[0.985] hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/50 dark:focus-visible:ring-white/60 cursor-pointer"
            >
              <DownloadSimpleIcon className="h-5 w-5" weight="bold" aria-hidden="true" />
              <span>
                {needsInstallPermission
                  ? isFa
                    ? "فعال‌سازی مجوز و ادامه نصب"
                    : "Allow Permission & Install"
                  : isReadyToInstall
                    ? isFa
                      ? `نصب نسخه v${targetVersion}`
                      : `Install v${targetVersion}`
                    : isError
                      ? isFa
                        ? "تلاش مجدد برای دانلود"
                        : "Retry In-App Download"
                      : isInAppUpdaterSupported()
                        ? isFa
                          ? "دانلود و نصب مستقیم"
                          : "Download & Install"
                        : isFa
                          ? "دانلود از گیت‌هاب"
                          : "Download from GitHub"}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void cancelInAppApkDownload()}
              className="flex h-12 min-h-[48px] w-full items-center justify-center rounded-2xl bg-black/[0.06] dark:bg-white/[0.1] px-5 text-[14px] font-semibold text-slate-800 dark:text-white transition active:scale-[0.985] hover:bg-black/[0.1] dark:hover:bg-white/[0.15] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40 dark:focus-visible:ring-white/50 cursor-pointer"
            >
              {isFa ? "لغو دانلود" : "Cancel Download"}
            </button>
          )}

          {!isDownloading && !isForced && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDismiss}
                className="flex h-11 min-h-[44px] flex-1 items-center justify-center rounded-2xl bg-black/[0.05] dark:bg-white/[0.07] px-4 text-[13.5px] font-semibold text-slate-700 dark:text-white/80 transition active:scale-[0.985] hover:bg-black/[0.08] dark:hover:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40 dark:focus-visible:ring-white/50 cursor-pointer"
              >
                {isFa ? "بعداً یادآوری کن" : "Not Now"}
              </button>

              {isError && (
                <button
                  type="button"
                  onClick={handleOpenGitHubPage}
                  className="inline-flex h-11 min-h-[44px] items-center justify-center gap-1.5 rounded-2xl bg-black/[0.05] dark:bg-white/[0.07] px-4 text-[13px] font-semibold text-slate-700 dark:text-white/80 transition active:scale-[0.985] hover:bg-black/[0.08] dark:hover:bg-white/[0.12] cursor-pointer"
                >
                  <ArrowSquareOutIcon className="h-4 w-4" weight="bold" aria-hidden="true" />
                  <span>{isFa ? "صفحه گیت‌هاب" : "GitHub"}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
