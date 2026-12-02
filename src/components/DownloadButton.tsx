"use client";

import React, { memo, useRef, useState } from "react";
import {
  ArrowClockwiseIcon,
  CheckIcon,
  ClockIcon,
  DownloadSimpleIcon,
  PlayIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useTrackDownload } from "@/lib/downloadManager";
import { useI18n } from "@/context/I18nContext";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { DownloadActionSheet } from "./DownloadActionSheet";
import type { Track } from "@/lib/types";

export interface DownloadButtonProps {
  track: Track | null | undefined;
  size?: "sm" | "md" | "lg";
  variant?: "ghost" | "glass" | "pill";
  showLabel?: boolean;
  allowManageSheet?: boolean;
  className?: string;
  onDownloaded?: () => void;
  onRemoved?: () => void;
  onPlayOffline?: () => void;
}

export const DownloadButton = memo(function DownloadButton({
  track,
  size = "md",
  variant = "ghost",
  showLabel = false,
  allowManageSheet = false,
  className = "",
  onDownloaded,
  onRemoved,
  onPlayOffline,
}: DownloadButtonProps) {
  const { t, formatNum, pickText } = useI18n();
  const trackTitle = track ? pickText(track.title || "", track.titleFa) || "Track" : "Track";
  const {
    status,
    progress,
    isDownloaded,
    isDownloading,
    isQueued,
    isPaused,
    isFailed,
    error,
    download,
    resume,
    retry,
    remove,
    cancel,
  } = useTrackDownload(track);
  const [hovered, setHovered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showActionSheet, setShowActionSheet] = useState(false);
  const downloadLockRef = useRef(false);

  if (!track || !track.id) {
    return null;
  }

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();

    void triggerHapticFeedback("tap");

    // Must run before busy/downloadLockRef guard because download() awaits until completion
    // and would otherwise disable canceling the active or queued download.
    if (isDownloading || isQueued) {
      downloadLockRef.current = false;
      setBusy(false);
      cancel();
      return;
    }

    if (busy || downloadLockRef.current) return;

    if (isPaused) {
      downloadLockRef.current = true;
      setBusy(true);
      try {
        const ok = await resume();
        if (ok) onDownloaded?.();
      } finally {
        setBusy(false);
        downloadLockRef.current = false;
      }
      return;
    }

    if (isFailed) {
      downloadLockRef.current = true;
      setBusy(true);
      try {
        const ok = await retry();
        if (ok) onDownloaded?.();
      } finally {
        setBusy(false);
        downloadLockRef.current = false;
      }
      return;
    }

    if (isDownloaded) {
      if (allowManageSheet) {
        setShowActionSheet(true);
      }
      return;
    }

    // Start download
    downloadLockRef.current = true;
    setBusy(true);
    try {
      const ok = await download();
      if (ok) onDownloaded?.();
    } finally {
      setBusy(false);
      downloadLockRef.current = false;
    }
  };

  const handleRemoveFromSheet = async () => {
    setBusy(true);
    try {
      const ok = await remove();
      if (ok) onRemoved?.();
    } finally {
      setBusy(false);
    }
  };

  const sizeClasses =
    size === "sm"
      ? "h-8 w-8 min-h-[32px] min-w-[32px] text-xs"
      : size === "lg"
        ? "h-11 w-11 min-h-[44px] min-w-[44px] text-base"
        : "h-9 w-9 min-h-[36px] min-w-[36px] text-sm";

  const iconSize = size === "sm" ? 15 : size === "lg" ? 20 : 17;

  let variantClasses = "";
  if (variant === "glass") {
    variantClasses =
      "bg-black/[0.04] dark:bg-white/[0.08] hover:bg-black/[0.08] dark:hover:bg-white/[0.14] border border-black/[0.04] dark:border-white/[0.08] shadow-sm";
  } else if (variant === "pill") {
    variantClasses =
      "px-3 py-1.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.09] dark:hover:bg-white/[0.14] border border-black/[0.04] dark:border-white/[0.06]";
  } else {
    variantClasses =
      "hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-[var(--sf-muted)] hover:text-[var(--sf-text)]";
  }

  // Downloaded state: permanently locked emerald checkmark (zero re-download)
  if (isDownloaded) {
    return (
      <>
        <button
          type="button"
          onClick={allowManageSheet ? handleClick : undefined}
          disabled={!allowManageSheet || busy}
          aria-disabled={!allowManageSheet}
          aria-label={`${trackTitle} - ${t("downloaded")}`}
          title={t("downloaded")}
          className={`sf-btn relative inline-flex items-center justify-center rounded-full transition-all leading-none ${
            allowManageSheet ? "cursor-pointer active:scale-95 hover:bg-emerald-500/20" : "cursor-default opacity-100"
          } ${sizeClasses} ${variantClasses} text-emerald-500 dark:text-emerald-400 bg-emerald-500/15 border border-emerald-500/30 ${className}`}
        >
          <CheckIcon size={iconSize} weight="bold" aria-hidden="true" className="sf-spring-pop text-emerald-500 dark:text-emerald-400" />
          {showLabel && (
            <span className="ms-1.5 font-bold text-xs">
              {t("downloaded")}
            </span>
          )}
        </button>

        {allowManageSheet && showActionSheet && (
          <DownloadActionSheet
            track={track}
            isOpen={showActionSheet}
            onClose={() => setShowActionSheet(false)}
            onRemove={handleRemoveFromSheet}
            onPlayOffline={onPlayOffline}
          />
        )}
      </>
    );
  }

  // Downloading state (with Apple HIG determinate circular progress & pause action)
  if (isDownloading) {
    const ringParams =
      size === "sm"
        ? { dim: 32, center: 16, radius: 10, stroke: 2, circumference: 62.831 }
        : size === "lg"
          ? { dim: 44, center: 22, radius: 14, stroke: 2.5, circumference: 87.964 }
          : { dim: 36, center: 18, radius: 12, stroke: 2.2, circumference: 75.398 };
    const dashOffset = ringParams.circumference * (1 - Math.max(0.02, Math.min(1, progress / 100)));

    const downloadingClasses =
      variant === "glass"
        ? "text-white bg-white/[0.12] hover:bg-white/[0.18] border border-white/15 backdrop-blur-md shadow-sm"
        : variant === "pill"
          ? "text-emerald-500 dark:text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/20"
          : "text-emerald-500 dark:text-emerald-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]";

    return (
      <button
        type="button"
        onClick={handleClick}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        aria-label={`${trackTitle} - ${t("downloading")} ${formatNum(progress)}% - ${t("cancelSelect")}`}
        title={`${t("downloading")} (${formatNum(progress)}%) - ${t("cancelSelect")}`}
        className={`sf-btn relative inline-flex items-center justify-center rounded-full transition-all active:scale-95 cursor-pointer select-none ${downloadingClasses} ${sizeClasses} ${className}`}
      >
        <svg
          viewBox={`0 0 ${ringParams.dim} ${ringParams.dim}`}
          className="absolute inset-0 w-full h-full pointer-events-none"
          aria-hidden="true"
        >
          <circle
            cx={ringParams.center}
            cy={ringParams.center}
            r={ringParams.radius}
            fill="none"
            stroke="currentColor"
            strokeWidth={ringParams.stroke}
            className="opacity-20"
          />
          <circle
            cx={ringParams.center}
            cy={ringParams.center}
            r={ringParams.radius}
            fill="none"
            stroke="currentColor"
            strokeWidth={ringParams.stroke}
            strokeDasharray={ringParams.circumference}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            transform={`rotate(-90 ${ringParams.center} ${ringParams.center})`}
            className="transition-[stroke-dashoffset] duration-200 ease-out"
          />
        </svg>

        {hovered ? (
          <XIcon
            size={Math.max(12, Math.round(iconSize * 0.72))}
            weight="bold"
            className="text-current sf-spring-pop z-10"
            aria-hidden="true"
          />
        ) : (
          <span
            aria-hidden="true"
            className={`block bg-current z-10 transition-transform ${
              size === "sm" ? "h-2 w-2 rounded-[2px]" : size === "lg" ? "h-2.5 w-2.5 rounded-[2.5px]" : "h-2 w-2 rounded-[2px]"
            }`}
          />
        )}

        {showLabel && (
          <span className="ms-2 font-bold text-xs whitespace-nowrap z-10">
            {hovered ? t("cancelSelect") : `${t("downloading")} ${formatNum(progress)}%`}
          </span>
        )}
      </button>
    );
  }

  // Queued state
  if (isQueued) {
    return (
      <button
        type="button"
        onClick={handleClick}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        aria-label={`${trackTitle} - ${t("downloadQueued")} - ${t("cancelSelect")}`}
        title={`${t("downloadQueued")} - ${t("cancelSelect")}`}
        className={`sf-btn relative inline-flex items-center justify-center rounded-full transition-all active:scale-95 cursor-pointer text-amber-500 dark:text-amber-400 bg-amber-500/15 ${sizeClasses} ${className}`}
      >
        <ClockIcon size={iconSize} weight="bold" aria-hidden="true" className="animate-pulse" />
        {showLabel && (
          <span className="ms-1.5 text-xs font-semibold">
            {hovered ? t("cancelSelect") : t("downloadQueued")}
          </span>
        )}
      </button>
    );
  }

  // Paused state
  if (isPaused) {
    return (
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        aria-label={`${trackTitle} - ${t("downloadPaused")} - ${t("resumeDownload")}`}
        title={`${t("downloadPaused")} - ${t("resumeDownload")}`}
        className={`sf-btn relative inline-flex items-center justify-center rounded-full transition-all active:scale-95 cursor-pointer text-amber-600 dark:text-amber-300 bg-amber-500/15 ${sizeClasses} ${className}`}
      >
        <PlayIcon size={iconSize} weight="fill" aria-hidden="true" />
        {showLabel && (
          <span className="ms-1.5 text-xs font-semibold">
            {t("resumeDownload")}
          </span>
        )}
      </button>
    );
  }

  // Error / Failed state
  if (isFailed || status === "error") {
    return (
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        aria-label={`${trackTitle} - ${error || t("downloadFailed")} - ${t("retryDownload")}`}
        title={`${error || t("downloadFailed")} - ${t("retryDownload")}`}
        className={`sf-btn inline-flex items-center justify-center rounded-full text-rose-500 hover:bg-rose-500/15 cursor-pointer active:scale-95 transition-colors ${sizeClasses} ${className}`}
      >
        <ArrowClockwiseIcon size={iconSize} weight="bold" aria-hidden="true" />
        {showLabel && <span className="ms-1.5 text-xs font-semibold">{t("retryDownload")}</span>}
      </button>
    );
  }

  // Idle (not downloaded) state
  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={busy}
      aria-label={`${t("downloadTrack")}: ${trackTitle}`}
      title={t("downloadTrack")}
      className={`sf-btn inline-flex items-center justify-center rounded-full text-[var(--sf-muted)] hover:text-[var(--sf-text)] active:scale-95 transition-all cursor-pointer ${sizeClasses} ${variantClasses} ${className}`}
    >
      <DownloadSimpleIcon size={iconSize} weight="bold" aria-hidden="true" />
      {showLabel && <span className="ms-1.5 text-xs font-semibold">{t("downloadTrack")}</span>}
    </button>
  );
});

export { DownloadButton as DownloadTrackButton };
export default DownloadButton;
