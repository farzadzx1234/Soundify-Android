"use client";

import React, { useEffect, useState } from "react";
import {
  ArrowSquareOutIcon,
  DownloadSimpleIcon,
  SparkleIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  APP_VERSION,
  MIN_SERVER_SUPPORTED_VERSION,
  checkGitHubReleaseUpdate,
  dismissAvailableReleaseVersion,
  getDismissedUpdateVersion,
  subscribeAppUpdateRequired,
  subscribeAvailableRelease,
  clearAppUpdateRequired,
  isTrustedReleaseUrl,
  type AppReleaseUpdateInfo,
  type AppUpdateRequiredInfo,
} from "@/lib/appVersion";
import { getBackendUrl } from "@/lib/mobileBackend";
import { useI18n } from "@/context/I18nContext";

export const GITHUB_RELEASES_URL =
  "https://github.com/farzadzx1234/Soundify-Android/releases/latest";

export function AppUpdateDialog() {
  const { lang } = useI18n();
  const [forcedInfo, setForcedInfo] = useState<AppUpdateRequiredInfo | null>(null);
  const [softRelease, setSoftRelease] = useState<AppReleaseUpdateInfo | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    const unsubForced = subscribeAppUpdateRequired((info) => {
      setForcedInfo(info);
      setIsOpen(true);
    });
    const unsubSoft = subscribeAvailableRelease((release) => {
      if (release?.hasUpdate && getDismissedUpdateVersion() !== release.latestVersion) {
        setSoftRelease(release);
        setIsOpen(true);
      }
    });
    const timer = setTimeout(() => {
      void checkGitHubReleaseUpdate({ backendBaseUrl: getBackendUrl() });
    }, 2600);
    return () => {
      unsubForced();
      unsubSoft();
      clearTimeout(timer);
    };
  }, []);

  const handleDismiss = () => {
    setIsOpen(false);
    if (forcedInfo) {
      clearAppUpdateRequired();
    } else if (softRelease?.latestVersion) {
      dismissAvailableReleaseVersion(softRelease.latestVersion);
    }
  };

  const handleDownload = () => {
    if (typeof window === "undefined") return;
    const targetUrl =
      softRelease?.apkUrl && isTrustedReleaseUrl(softRelease.apkUrl)
        ? softRelease.apkUrl
        : GITHUB_RELEASES_URL;
    window.open(targetUrl, "_blank", "noopener,noreferrer");
  };

  const handleOpenReleasePage = () => {
    if (typeof window === "undefined") return;
    const pageUrl =
      softRelease?.releasePageUrl && isTrustedReleaseUrl(softRelease.releasePageUrl)
        ? softRelease.releasePageUrl
        : GITHUB_RELEASES_URL;
    window.open(pageUrl, "_blank", "noopener,noreferrer");
  };

  if (!isOpen) return null;

  const isFa = lang === "fa";
  const isForced = Boolean(forcedInfo);
  const targetVer = isForced
    ? forcedInfo?.minSupportedVersion || MIN_SERVER_SUPPORTED_VERSION
    : softRelease?.latestVersion || APP_VERSION;
  const assetMb =
    softRelease?.assetSize && softRelease.assetSize > 0
      ? (softRelease.assetSize / (1024 * 1024)).toFixed(1)
      : null;

  const message = isForced
    ? isFa
      ? forcedInfo?.messageFa ||
        forcedInfo?.message ||
        "نسخه برنامه شما قدیمی است. برای استفاده از جستجوی جهانی و استریم آنلاین، برنامه را به آخرین نسخه به‌روزرسانی کنید."
      : forcedInfo?.messageEn ||
        forcedInfo?.message ||
        "Your application version is outdated. Please update to the latest version to continue."
    : softRelease?.releaseNotes
      ? softRelease.releaseNotes
      : isFa
        ? "نسخه جدید ساندیفای با بهبود سرعت پخش، رفع باگ‌ها و امکانات تازه در گیت‌هاب منتشر شده است."
        : "A new version of Soundify with faster streaming and improvements is available on GitHub Releases.";

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="app-update-title"
      aria-describedby="app-update-desc"
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/75 backdrop-blur-xl animate-in fade-in duration-200"
    >
      <div
        className="relative w-full max-w-sm overflow-hidden rounded-[28px] border border-white/15 bg-neutral-900/95 p-6 text-center shadow-2xl backdrop-blur-2xl ring-1 ring-white/10"
        dir={isFa ? "rtl" : "ltr"}
      >
        <div className="pointer-events-none absolute -top-16 left-1/2 -translate-x-1/2 h-32 w-32 rounded-full bg-emerald-500/20 blur-3xl" />

        <button
          onClick={handleDismiss}
          type="button"
          aria-label={isFa ? "بستن" : "Close"}
          className="absolute top-4 left-4 p-2 text-neutral-400 hover:text-white transition-colors rounded-full active:scale-95 touch-manipulation cursor-pointer"
        >
          <XIcon size={18} weight="bold" />
        </button>

        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-tr from-emerald-500/20 to-teal-400/20 border border-emerald-500/30 text-emerald-400 shadow-inner">
          {isForced ? (
            <DownloadSimpleIcon size={32} weight="bold" />
          ) : (
            <SparkleIcon size={32} weight="fill" />
          )}
        </div>

        <h2
          id="app-update-title"
          className="text-lg font-bold text-white tracking-tight leading-snug"
        >
          {isForced
            ? isFa
              ? "به‌روزرسانی الزامی برنامه"
              : "App Update Required"
            : isFa
              ? "آپدیت جدید آماده دریافت است"
              : "New App Update Available"}
        </h2>

        <div className="mt-3 flex items-center justify-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1 rounded-full bg-white/5 border border-white/10 px-2.5 py-0.5 text-xs font-mono text-neutral-300">
            {isFa ? `فعلی: v${APP_VERSION}` : `Current: v${APP_VERSION}`}
          </span>
          <span className="text-neutral-500 text-xs">←</span>
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-xs font-mono font-semibold text-emerald-300">
            {isForced
              ? isFa
                ? `حداقل: v${targetVer}`
                : `Min: v${targetVer}`
              : isFa
                ? `جدید: v${targetVer}`
                : `New: v${targetVer}`}
          </span>
          {assetMb && (
            <span className="inline-flex items-center rounded-full bg-white/5 border border-white/10 px-2 py-0.5 text-[11px] font-mono text-neutral-300">
              {assetMb} MB
            </span>
          )}
        </div>

        <p
          id="app-update-desc"
          className="mt-3.5 text-xs leading-relaxed text-neutral-300 font-normal px-1 max-h-28 overflow-y-auto whitespace-pre-line"
        >
          {message}
        </p>

        <div className="mt-6 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={handleDownload}
            className="w-full min-h-[46px] flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 px-4 py-3 text-sm font-semibold text-neutral-950 shadow-lg shadow-emerald-500/20 transition-all duration-150 active:scale-[0.98] active:brightness-95 hover:brightness-105 touch-manipulation cursor-pointer"
          >
            <DownloadSimpleIcon size={18} weight="bold" />
            <span>
              {isFa
                ? softRelease?.apkUrl?.toLowerCase().endsWith(".apk")
                  ? `دانلود مستقیم APK (v${targetVer})`
                  : "دریافت نسخه جدید از گیت‌هاب"
                : softRelease?.apkUrl?.toLowerCase().endsWith(".apk")
                  ? `Download APK (v${targetVer})`
                  : "Download Update from GitHub"}
            </span>
            <ArrowSquareOutIcon size={16} weight="bold" className="opacity-80" />
          </button>

          {!isForced && softRelease && (
            <button
              type="button"
              onClick={handleOpenReleasePage}
              className="w-full min-h-[40px] flex items-center justify-center gap-1.5 rounded-2xl border border-white/10 bg-white/[0.06] px-4 py-2 text-xs font-medium text-neutral-200 transition-all hover:bg-white/10 touch-manipulation cursor-pointer"
            >
              <span>{isFa ? "مشاهده توضیحات در گیت‌هاب" : "View Release Notes on GitHub"}</span>
              <ArrowSquareOutIcon size={14} weight="bold" />
            </button>
          )}

          <button
            type="button"
            onClick={handleDismiss}
            className="w-full min-h-[42px] flex items-center justify-center rounded-2xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-medium text-neutral-300 transition-all duration-150 active:scale-[0.98] hover:bg-white/10 hover:text-white touch-manipulation cursor-pointer"
          >
            {isForced
              ? isFa
                ? "متوجه شدم (استفاده آفلاین)"
                : "Dismiss (Continue Offline)"
              : isFa
                ? "فعلاً نه"
                : "Not Now"}
          </button>
        </div>
      </div>
    </div>
  );
}
