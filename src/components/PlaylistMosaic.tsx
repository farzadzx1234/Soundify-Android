"use client";

import React, { useEffect, useRef, useState } from "react";
import { extractYouTubeIdClient, resolveMediaUrl } from "@/lib/api";
import { getCachedCoverUrl, getCachedCoverUrlSync, isCoverCached } from "@/lib/coverCacheManager";
import {
  optimizeCoverUrlForDisplay,
  unwrapProxiedExternalCoverUrl,
  type CoverSizeHint,
} from "@/lib/coverUrlOptimizer";
import {
  getTrackDownloadSnapshot,
  resolveDownloadedTrackId,
  resolveLocalDeviceAudioUri,
  useDownloadIndexVersion,
} from "@/lib/downloadManager";
import { extractCleanTitleAndArtist } from "@/lib/lyricsCleaner";
import { getCachedLocalDeviceCoverDataUrl, getLocalDeviceCoverDataUrl } from "@/lib/mediaExport";
import { lookupArtistProfile, resolveTrackCoversBatch } from "@/lib/motionArtwork";
import { getCachedCoverBlobUrl, getDownloadedCoverBlobUrl } from "@/lib/offlineAudioStorage";
import { isYouTubeDirectAvailable, searchSoundCloudDirect, searchYouTubeDirect } from "@/lib/youtubeDirect";
import type { Track } from "@/lib/types";

export type PlaylistMosaicTrack = Pick<Track, "id" | "coverUrl" | "pageUrl" | "accentColor"> & {
  title?: string;
  artistName?: string;
  audioUrl?: string;
};

interface PlaylistMosaicProps {
  coverUrls?: string[];
  tracks?: PlaylistMosaicTrack[];
  className?: string;
  lazy?: boolean;
  coverText?: string;
  accentColor?: string;
  overlaySize?: "sm" | "md" | "lg";
  reserveCornerAction?: boolean;
}

const RAW_MOSAIC_FALLBACK_SVG = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 240' width='240' height='240'><rect width='100%' height='100%' fill='#0f172a'/><circle cx='120' cy='120' r='56' fill='none' stroke='rgba(99,102,241,0.35)' stroke-width='4'/><circle cx='120' cy='120' r='16' fill='rgba(99,102,241,0.55)'/></svg>`;
const MOSAIC_FALLBACK_SVG = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(RAW_MOSAIC_FALLBACK_SVG)}`;

const MOSAIC_RECOVERED_COVERS_LS_KEY = "soundify_mosaic_cover_recovery_v1";
const MOSAIC_RECOVERED_COVERS_MAX = 120;
const recoveredMosaicCovers = new Map<string, string>();
let recoveredMosaicHydrated = false;

function hydrateRecoveredMosaicCovers(): void {
  if (recoveredMosaicHydrated) return;
  recoveredMosaicHydrated = true;
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage?.getItem(MOSAIC_RECOVERED_COVERS_LS_KEY);
    if (!raw) return;
    const entries = JSON.parse(raw) as Array<[string, string]>;
    if (!Array.isArray(entries)) return;
    for (const entry of entries.slice(-MOSAIC_RECOVERED_COVERS_MAX)) {
      if (
        Array.isArray(entry) &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string" &&
        entry[0] &&
        /^https?:\/\//i.test(entry[1])
      ) {
        recoveredMosaicCovers.set(entry[0], entry[1]);
      }
    }
  } catch {}
}

function persistRecoveredMosaicCovers(): void {
  if (typeof window === "undefined") return;
  try {
    const arr = Array.from(recoveredMosaicCovers.entries()).slice(-MOSAIC_RECOVERED_COVERS_MAX);
    window.localStorage?.setItem(MOSAIC_RECOVERED_COVERS_LS_KEY, JSON.stringify(arr));
  } catch {}
}

function buildMosaicRecoveryKey(trackId?: string, title?: string, artistName?: string): string {
  const cleanTitle = (title || "").trim().toLowerCase();
  const cleanArtist = (artistName || "").trim().toLowerCase();
  if (cleanTitle || cleanArtist) {
    return `${cleanArtist}|${cleanTitle}`;
  }
  return (trackId || "").trim().toLowerCase();
}

function getRecoveredMosaicCoverSync(key: string): string | null {
  if (!key) return null;
  hydrateRecoveredMosaicCovers();
  const hit = recoveredMosaicCovers.get(key);
  if (!hit) return null;
  recoveredMosaicCovers.delete(key);
  recoveredMosaicCovers.set(key, hit);
  return hit;
}

function rememberRecoveredMosaicCover(key: string, url: string): void {
  if (!key || !url || !/^https?:\/\//i.test(url)) return;
  hydrateRecoveredMosaicCovers();
  if (recoveredMosaicCovers.has(key)) {
    recoveredMosaicCovers.delete(key);
  } else if (recoveredMosaicCovers.size >= MOSAIC_RECOVERED_COVERS_MAX) {
    const oldest = recoveredMosaicCovers.keys().next().value;
    if (oldest !== undefined) recoveredMosaicCovers.delete(oldest);
  }
  recoveredMosaicCovers.set(key, url);
  persistRecoveredMosaicCovers();
}

function forgetRecoveredMosaicCover(key: string, failedUrl?: string): void {
  if (!key) return;
  hydrateRecoveredMosaicCovers();
  const current = recoveredMosaicCovers.get(key);
  if (!current) return;
  if (!failedUrl || current === failedUrl || failedUrl.includes(current)) {
    recoveredMosaicCovers.delete(key);
    persistRecoveredMosaicCovers();
  }
}

function isValidHttpCoverUrl(url: string | null | undefined): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed);
}

function canonicalizeMosaicCoverKey(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (trimmed.includes("/api/stream/external-cover")) {
    const queryIdx = trimmed.indexOf("?");
    if (queryIdx >= 0) {
      const params = new URLSearchParams(trimmed.slice(queryIdx + 1));
      const inner = params.get("url")?.trim();
      if (inner) return inner;
    }
  }
  return trimmed;
}

const MosaicTile = React.memo(function MosaicTile({
  src,
  trackId = "",
  pageUrl = "",
  title = "",
  artistName = "",
  audioUri = "",
  loadingAttr,
  sizeHint = "card",
  className = "h-full w-full object-cover",
}: {
  src?: string;
  trackId?: string;
  pageUrl?: string;
  title?: string;
  artistName?: string;
  audioUri?: string;
  loadingAttr?: "lazy";
  sizeHint?: CoverSizeHint;
  className?: string;
}) {
  const downloadIndexVersion = useDownloadIndexVersion();
  const isCorruptedDefault = Boolean(trackId && trackId !== "track-01" && src === "/covers/track-01.jpg");
  const rawResolved =
    src && !src.startsWith("blob:") && !isCorruptedDefault
      ? resolveMediaUrl(src)
      : "";
  const { directUrl: unwrappedDirect, proxyFallbackUrl } = unwrapProxiedExternalCoverUrl(rawResolved);
  const cleanRaw = unwrappedDirect ? optimizeCoverUrlForDisplay(unwrappedDirect, sizeHint) : "";
  const lookupTrack =
    trackId || title || artistName
      ? { id: trackId, title, artistName, pageUrl }
      : null;
  const offlineId = lookupTrack
    ? resolveDownloadedTrackId(lookupTrack) ||
      (trackId && getTrackDownloadSnapshot(trackId).status === "downloaded" ? trackId : "")
    : "";
  const isDeviceLocalTile = Boolean(
    (trackId && (trackId.startsWith("device-") || trackId.startsWith("local-") || trackId.startsWith("web-local-"))) ||
      (audioUri && (audioUri.startsWith("content://") || audioUri.startsWith("file://"))) ||
      (src && src.startsWith("content://")),
  );
  const offlineSync = offlineId
    ? getCachedCoverBlobUrl(offlineId) || getCachedLocalDeviceCoverDataUrl(offlineId)
    : isDeviceLocalTile && trackId
      ? getCachedLocalDeviceCoverDataUrl(trackId)
      : null;
  const memCachedSync =
    !offlineSync && !offlineId && !isDeviceLocalTile && cleanRaw && !cleanRaw.startsWith("content://")
      ? getCachedCoverUrlSync(cleanRaw)
      : null;
  const recoveryKey = buildMosaicRecoveryKey(trackId, title, artistName);
  const recoveredSyncRaw =
    !offlineSync && !memCachedSync && !offlineId && !isDeviceLocalTile && !cleanRaw
      ? getRecoveredMosaicCoverSync(recoveryKey)
      : null;
  const recoveredSync = recoveredSyncRaw
    ? optimizeCoverUrlForDisplay(recoveredSyncRaw, sizeHint)
    : null;
  const ytFallbackRaw = (() => {
    const ytId = extractYouTubeIdClient(cleanRaw || pageUrl || trackId);
    return ytId ? `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg` : "";
  })();

  const baseSrc =
    offlineSync ||
    memCachedSync ||
    (offlineId || isDeviceLocalTile ? "" : cleanRaw || recoveredSync || ytFallbackRaw || MOSAIC_FALLBACK_SVG);
  const [override, setOverride] = useState<{ forBase: string; src: string } | null>(null);
  const imgSrc = override && override.forBase === baseSrc ? override.src : baseSrc;
  const failedRecoveredUrlsRef = useRef<Set<string>>(new Set());
  const recoveryAttemptedRef = useRef<string>("");

  useEffect(() => {
    let active = true;
    const trackMeta =
      trackId || title || artistName
        ? { id: trackId, title, artistName, pageUrl }
        : null;
    if (!offlineSync && (offlineId || isDeviceLocalTile || cleanRaw)) {
      void (async () => {
        if (offlineId) {
          const blobUrl = await getDownloadedCoverBlobUrl(offlineId).catch(() => null);
          if (active && blobUrl) {
            setOverride({ forBase: baseSrc, src: blobUrl });
            return;
          }
        }
        if (offlineId || isDeviceLocalTile) {
          const localAudioUri = audioUri || (trackMeta ? resolveLocalDeviceAudioUri(trackMeta) : null);
          const dataUrl = await getLocalDeviceCoverDataUrl({
            trackId: offlineId || trackId,
            audioUri: localAudioUri || undefined,
          }).catch(() => null);
          if (active && dataUrl) {
            setOverride({ forBase: baseSrc, src: dataUrl });
            return;
          }
        }
        if (!memCachedSync && cleanRaw && !cleanRaw.startsWith("content://") && isCoverCached(cleanRaw)) {
          const skipEagerCacheRead =
            !offlineId &&
            !isDeviceLocalTile &&
            loadingAttr === "lazy" &&
            typeof navigator !== "undefined" &&
            navigator.onLine !== false;
          if (!skipEagerCacheRead) {
            const cachedUrl = await getCachedCoverUrl(cleanRaw).catch(() => null);
            if (active && cachedUrl) {
              setOverride({ forBase: baseSrc, src: cachedUrl });
              return;
            }
          }
        }
        if (active && (offlineId || isDeviceLocalTile)) {
          const cachedRec = getRecoveredMosaicCoverSync(recoveryKey);
          const cachedRecOpt =
            cachedRec && !failedRecoveredUrlsRef.current.has(cachedRec)
              ? optimizeCoverUrlForDisplay(cachedRec, sizeHint)
              : "";
          setOverride({
            forBase: baseSrc,
            src:
              (!cleanRaw.startsWith("content://") ? cleanRaw : "") ||
              cachedRecOpt ||
              ytFallbackRaw ||
              MOSAIC_FALLBACK_SVG,
          });
        }
      })();
    }

    return () => {
      active = false;
    };
  }, [trackId, offlineId, offlineSync, memCachedSync, cleanRaw, baseSrc, title, artistName, pageUrl, audioUri, isDeviceLocalTile, ytFallbackRaw, downloadIndexVersion, loadingAttr, recoveryKey, sizeHint]);

  // One-shot online cover recovery when a mosaic tile lands on the fallback disc
  useEffect(() => {
    if (imgSrc !== MOSAIC_FALLBACK_SVG) return;
    if (!title && !artistName) return;
    if (!recoveryKey || recoveryAttemptedRef.current === recoveryKey) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    recoveryAttemptedRef.current = recoveryKey;

    let active = true;
    const { title: cleanTitle, artist: cleanArtist } = extractCleanTitleAndArtist(title, artistName);
    const lookupTitle = (cleanTitle || title || "").trim();
    const lookupArtist = (cleanArtist || artistName || "").trim();
    const query = `${lookupArtist} ${lookupTitle}`.trim();

    const pickValid = (url: string | null | undefined): string => {
      if (!isValidHttpCoverUrl(url)) return "";
      const trimmed = url.trim();
      const opt = optimizeCoverUrlForDisplay(trimmed, sizeHint);
      if (
        failedRecoveredUrlsRef.current.has(trimmed) ||
        failedRecoveredUrlsRef.current.has(opt)
      ) {
        return "";
      }
      return trimmed;
    };

    void (async () => {
      let found = "";

      if (lookupTitle) {
        try {
          const map = await resolveTrackCoversBatch([
            { id: trackId || recoveryKey, title: lookupTitle, artistName: lookupArtist },
          ]);
          found = pickValid(map[trackId || recoveryKey]);
        } catch {}
      }

      if (!found && query.length >= 2 && isYouTubeDirectAvailable()) {
        try {
          const scResults = (await searchSoundCloudDirect(query, 2).catch(() => null)) || [];
          for (const item of scResults) {
            const candidate = pickValid(item?.coverUrl);
            if (candidate) {
              found = candidate;
              break;
            }
          }
        } catch {}
      }

      if (!found && query.length >= 2 && isYouTubeDirectAvailable()) {
        try {
          const ytResults = (await searchYouTubeDirect(query, 2).catch(() => null)) || [];
          for (const item of ytResults) {
            const candidate = pickValid(item?.coverUrl);
            if (candidate) {
              found = candidate;
              break;
            }
          }
        } catch {}
      }

      if (!found && lookupArtist) {
        try {
          const profile = await lookupArtistProfile(lookupArtist);
          found = pickValid(profile?.heroImageUrl) || pickValid(profile?.tracks?.[0]?.coverUrl);
        } catch {}
      }

      if (active && found) {
        rememberRecoveredMosaicCover(recoveryKey, found);
        setOverride({ forBase: baseSrc, src: optimizeCoverUrlForDisplay(found, sizeHint) });
      }
    })();

    return () => {
      active = false;
    };
  }, [imgSrc, title, artistName, trackId, recoveryKey, baseSrc, sizeHint]);

  const handleError = () => {
    const cachedRec = getRecoveredMosaicCoverSync(recoveryKey);
    if (
      cachedRec &&
      (imgSrc === cachedRec || imgSrc === optimizeCoverUrlForDisplay(cachedRec, sizeHint))
    ) {
      failedRecoveredUrlsRef.current.add(cachedRec);
      failedRecoveredUrlsRef.current.add(imgSrc);
      forgetRecoveredMosaicCover(recoveryKey, cachedRec);
      setOverride({ forBase: baseSrc, src: MOSAIC_FALLBACK_SVG });
      return;
    }
    if (
      unwrappedDirect &&
      imgSrc !== unwrappedDirect &&
      !imgSrc.startsWith("blob:") &&
      !imgSrc.startsWith("data:") &&
      !imgSrc.includes("/api/stream/external-cover")
    ) {
      setOverride({
        forBase: baseSrc,
        src: unwrappedDirect,
      });
      return;
    }
    const ytId =
      extractYouTubeIdClient(imgSrc) ||
      extractYouTubeIdClient(pageUrl) ||
      extractYouTubeIdClient(trackId);
    if (
      ytId &&
      !imgSrc.includes("i.ytimg.com/vi/") &&
      !imgSrc.includes("/api/stream/external-cover") &&
      !imgSrc.includes("/api/external/cover")
    ) {
      setOverride({
        forBase: baseSrc,
        src: `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg`,
      });
      return;
    }
    if (
      proxyFallbackUrl &&
      imgSrc !== resolveMediaUrl(proxyFallbackUrl) &&
      !imgSrc.includes("/api/stream/external-cover") &&
      !imgSrc.includes("/api/external/cover")
    ) {
      setOverride({
        forBase: baseSrc,
        src: resolveMediaUrl(proxyFallbackUrl),
      });
      return;
    }
    if (
      unwrappedDirect &&
      unwrappedDirect.startsWith("https://") &&
      !imgSrc.includes("/api/stream/external-cover") &&
      !imgSrc.includes("/api/external/cover")
    ) {
      setOverride({
        forBase: baseSrc,
        src: resolveMediaUrl(
          `/api/stream/external-cover?url=${encodeURIComponent(unwrappedDirect)}${trackId ? `&id=${encodeURIComponent(trackId)}` : ""}`,
        ),
      });
      return;
    }
    if (
      ytId &&
      !imgSrc.includes("/api/stream/external-cover") &&
      !imgSrc.includes("/api/external/cover")
    ) {
      setOverride({
        forBase: baseSrc,
        src: resolveMediaUrl(
          `/api/stream/external-cover?url=${encodeURIComponent(`https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`)}&id=${encodeURIComponent(trackId)}`,
        ),
      });
      return;
    }
    if (imgSrc !== MOSAIC_FALLBACK_SVG) {
      setOverride({ forBase: baseSrc, src: MOSAIC_FALLBACK_SVG });
    }
  };

  const isLetterboxTile =
    imgSrc.includes("i.ytimg.com/vi/") &&
    (imgSrc.includes("/hqdefault.") || imgSrc.includes("/sddefault."));

  return (
    <img
      src={imgSrc || undefined}
      alt=""
      width={160}
      height={160}
      referrerPolicy="no-referrer"
      loading={loadingAttr}
      decoding="async"
      fetchPriority={loadingAttr === "lazy" ? "auto" : "high"}
      onError={handleError}
      className={`${className} ${isLetterboxTile ? "scale-[1.35]" : ""}`}
    />
  );
});

/**
 * Adaptive 1/2/3/4-tile artwork mosaic for playlists without empty gray grid cells.
 * Resolves offline downloaded cover blobs by trackId when coverUrls are empty/non-persistent.
 */
export const PlaylistMosaic = React.memo(function PlaylistMosaic({
  coverUrls = [],
  tracks,
  className = "h-20 w-20 rounded-2xl",
  lazy = false,
  coverText,
  accentColor = "#6366f1",
  overlaySize = "sm",
  reserveCornerAction = false,
}: PlaylistMosaicProps) {
  const loadingAttr = lazy ? "lazy" : undefined;
  const tiles: Array<{
    key: string;
    src?: string;
    trackId?: string;
    pageUrl?: string;
    title?: string;
    artistName?: string;
    audioUri?: string;
  }> = [];

  if (tracks && tracks.length > 0) {
    const seenIds = new Set<string>();
    const seenUrls = new Set<string>();
    // Pass 1: Prefer tracks with confirmed artwork (valid URL, sync local cover, or cached recovered cover)
    for (const tr of tracks) {
      if (!tr || typeof tr.id !== "string" || !tr.id || seenIds.has(tr.id)) continue;
      const rawCover = typeof tr.coverUrl === "string" ? tr.coverUrl : "";
      const validUrl =
        rawCover &&
        !rawCover.startsWith("blob:") &&
        !rawCover.startsWith("content:") &&
        !(tr.id !== "track-01" && rawCover === "/covers/track-01.jpg")
          ? rawCover.trim()
          : "";
      const hasSyncLocalCover =
        Boolean(getCachedCoverBlobUrl(tr.id)) ||
        Boolean(getCachedLocalDeviceCoverDataUrl(tr.id));
      const recKey = buildMosaicRecoveryKey(tr.id, tr.title, tr.artistName);
      const recoveredUrl = !validUrl && !hasSyncLocalCover ? getRecoveredMosaicCoverSync(recKey) || "" : "";
      const chosenUrl = validUrl || recoveredUrl;
      if (!chosenUrl && !hasSyncLocalCover) continue;
      const coverKey = chosenUrl ? canonicalizeMosaicCoverKey(chosenUrl) : "";
      if (coverKey && seenUrls.has(coverKey) && !hasSyncLocalCover) {
        continue;
      }
      seenIds.add(tr.id);
      if (coverKey) seenUrls.add(coverKey);
      tiles.push({
        key: tr.id,
        src: chosenUrl,
        trackId: tr.id,
        pageUrl: tr.pageUrl,
        title: tr.title,
        artistName: tr.artistName,
        audioUri: tr.audioUrl,
      });
      if (tiles.length >= 4) break;
    }

    // Pass 2: Fallback only if zero confirmed-artwork tracks existed (let MosaicTile resolve offline blobs / online recovery)
    if (tiles.length === 0) {
      const candidates = tracks.filter((tr) => tr && typeof tr.id === "string" && tr.id);
      const prioritized = [...candidates].sort((a, b) => {
        const aScore =
          (a.id.startsWith("device-") || a.id.startsWith("local-") || a.audioUrl?.startsWith("content://") || a.audioUrl?.startsWith("file://") ? 2 : 0) +
          (resolveDownloadedTrackId({ id: a.id, title: a.title || "", artistName: a.artistName || "", pageUrl: a.pageUrl }) || getTrackDownloadSnapshot(a.id).status === "downloaded" ? 2 : 0) +
          (a.title || a.artistName ? 1 : 0);
        const bScore =
          (b.id.startsWith("device-") || b.id.startsWith("local-") || b.audioUrl?.startsWith("content://") || b.audioUrl?.startsWith("file://") ? 2 : 0) +
          (resolveDownloadedTrackId({ id: b.id, title: b.title || "", artistName: b.artistName || "", pageUrl: b.pageUrl }) || getTrackDownloadSnapshot(b.id).status === "downloaded" ? 2 : 0) +
          (b.title || b.artistName ? 1 : 0);
        return bScore - aScore;
      });
      for (const tr of prioritized) {
        if (seenIds.has(tr.id)) continue;
        seenIds.add(tr.id);
        tiles.push({
          key: tr.id,
          src: "",
          trackId: tr.id,
          pageUrl: tr.pageUrl,
          title: tr.title,
          artistName: tr.artistName,
          audioUri: tr.audioUrl,
        });
        if (tiles.length >= 4) break;
      }
    }
  }
  if (!tiles.length) {
    const seen = new Set<string>();
    for (let i = 0; i < coverUrls.length; i++) {
      const src = coverUrls[i];
      if (typeof src !== "string" || !src.trim() || src.startsWith("blob:")) {
        continue;
      }
      const coverKey = canonicalizeMosaicCoverKey(src);
      if (!coverKey || seen.has(coverKey)) {
        continue;
      }
      seen.add(coverKey);
      tiles.push({ key: `${coverKey}-${i}`, src });
      if (tiles.length >= 4) break;
    }
  }

  const cleanOverlayText = typeof coverText === "string" ? coverText.trim() : "";

  const wrapWithOverlay = (artworkNode: React.ReactNode) => {
    if (!cleanOverlayText) return artworkNode;
    const isLarge = overlaySize === "lg";
    const isMedium = overlaySize === "md";
    const padClass = isLarge
      ? "px-4 pt-6 pb-4"
      : isMedium
        ? reserveCornerAction
          ? "ps-3 pe-12 pt-5 pb-3"
          : "px-3 pt-5 pb-3"
        : "px-1.5 pt-2 pb-1.5";
    const titleClass = isLarge
      ? "text-[20px] sm:text-[22px] leading-[1.15] tracking-tight"
      : isMedium
        ? "text-[14px] sm:text-[15.5px] leading-[1.18] tracking-tight"
        : "text-[9.5px] leading-[1.15]";
    const stripeClass = isLarge ? "h-[5px]" : isMedium ? "h-[3.5px]" : "h-[2.5px]";
    return (
      <div className={`relative shrink-0 overflow-hidden bg-black/15 dark:bg-black/30 select-none ${className}`}>
        {artworkNode}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background: isLarge
              ? "linear-gradient(180deg, rgba(0,0,0,0) 30%, rgba(0,0,0,0.34) 60%, rgba(0,0,0,0.90) 100%)"
              : "linear-gradient(180deg, rgba(0,0,0,0) 34%, rgba(0,0,0,0.28) 62%, rgba(0,0,0,0.88) 100%)",
          }}
        />
        <div
          dir="auto"
          className={`pointer-events-none absolute inset-x-0 bottom-0 flex flex-col justify-end ${padClass}`}
        >
          <span
            className={`min-w-0 font-black text-white text-start [text-shadow:0_2px_10px_rgba(0,0,0,0.92)] line-clamp-2 ${titleClass}`}
          >
            {cleanOverlayText}
          </span>
        </div>
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 bottom-0 block ${stripeClass}`}
          style={{ backgroundColor: accentColor }}
        />
      </div>
    );
  };

  if (tiles.length === 0) {
    return wrapWithOverlay(
      <div className={cleanOverlayText ? "h-full w-full flex items-center justify-center" : `shrink-0 overflow-hidden bg-black/15 dark:bg-black/30 flex items-center justify-center ${className}`}>
        <img
          src="/icons/icon.svg"
          alt=""
          width={80}
          height={80}
          loading={loadingAttr}
          className="h-full w-full object-cover"
        />
      </div>,
    );
  }

  if (tiles.length === 1) {
    const t0 = tiles[0];
    return wrapWithOverlay(
      <div className={cleanOverlayText ? "h-full w-full" : `shrink-0 overflow-hidden bg-black/15 dark:bg-black/30 ${className}`}>
        <MosaicTile
          key={t0.key}
          src={t0.src}
          trackId={t0.trackId}
          pageUrl={t0.pageUrl}
          title={t0.title}
          artistName={t0.artistName}
          audioUri={t0.audioUri}
          loadingAttr={loadingAttr}
          sizeHint="card"
          className="h-full w-full object-cover"
        />
      </div>,
    );
  }

  if (tiles.length === 2) {
    return wrapWithOverlay(
      <div className={cleanOverlayText ? "grid grid-cols-2 gap-0.5 h-full w-full" : `grid grid-cols-2 gap-0.5 shrink-0 overflow-hidden bg-black/15 dark:bg-black/30 ${className}`}>
        {tiles.map((tile) => (
          <MosaicTile
            key={tile.key}
            src={tile.src}
            trackId={tile.trackId}
            pageUrl={tile.pageUrl}
            title={tile.title}
            artistName={tile.artistName}
            audioUri={tile.audioUri}
            loadingAttr={loadingAttr}
            sizeHint="thumb"
            className="h-full w-full object-cover"
          />
        ))}
      </div>,
    );
  }

  if (tiles.length === 3) {
    return wrapWithOverlay(
      <div className={cleanOverlayText ? "grid grid-cols-2 grid-rows-2 gap-0.5 h-full w-full" : `grid grid-cols-2 grid-rows-2 gap-0.5 shrink-0 overflow-hidden bg-black/15 dark:bg-black/30 ${className}`}>
        <MosaicTile
          key={tiles[0].key}
          src={tiles[0].src}
          trackId={tiles[0].trackId}
          pageUrl={tiles[0].pageUrl}
          title={tiles[0].title}
          artistName={tiles[0].artistName}
          audioUri={tiles[0].audioUri}
          loadingAttr={loadingAttr}
          sizeHint="thumb"
          className="row-span-2 h-full w-full object-cover"
        />
        <MosaicTile
          key={tiles[1].key}
          src={tiles[1].src}
          trackId={tiles[1].trackId}
          pageUrl={tiles[1].pageUrl}
          title={tiles[1].title}
          artistName={tiles[1].artistName}
          audioUri={tiles[1].audioUri}
          loadingAttr={loadingAttr}
          sizeHint="thumb"
          className="h-full w-full object-cover"
        />
        <MosaicTile
          key={tiles[2].key}
          src={tiles[2].src}
          trackId={tiles[2].trackId}
          pageUrl={tiles[2].pageUrl}
          title={tiles[2].title}
          artistName={tiles[2].artistName}
          audioUri={tiles[2].audioUri}
          loadingAttr={loadingAttr}
          sizeHint="thumb"
          className="h-full w-full object-cover"
        />
      </div>,
    );
  }

  return wrapWithOverlay(
    <div className={cleanOverlayText ? "grid grid-cols-2 grid-rows-2 gap-0.5 h-full w-full" : `grid grid-cols-2 grid-rows-2 gap-0.5 shrink-0 overflow-hidden bg-black/15 dark:bg-black/30 ${className}`}>
      {tiles.map((tile) => (
        <MosaicTile
          key={tile.key}
          src={tile.src}
          trackId={tile.trackId}
          pageUrl={tile.pageUrl}
          title={tile.title}
          artistName={tile.artistName}
          audioUri={tile.audioUri}
          loadingAttr={loadingAttr}
          sizeHint="thumb"
          className="h-full w-full object-cover"
        />
      ))}
    </div>,
  );
});
