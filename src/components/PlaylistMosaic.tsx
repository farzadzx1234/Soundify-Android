"use client";

import React, { useEffect, useState } from "react";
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
import { getCachedLocalDeviceCoverDataUrl, getLocalDeviceCoverDataUrl } from "@/lib/mediaExport";
import { getCachedCoverBlobUrl, getDownloadedCoverBlobUrl } from "@/lib/offlineAudioStorage";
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
  const ytFallbackRaw = (() => {
    const ytId = extractYouTubeIdClient(cleanRaw || pageUrl || trackId);
    return ytId ? `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg` : "";
  })();

  const baseSrc =
    offlineSync || memCachedSync || (offlineId || isDeviceLocalTile ? "" : cleanRaw || ytFallbackRaw || MOSAIC_FALLBACK_SVG);
  const [override, setOverride] = useState<{ forBase: string; src: string } | null>(null);
  const imgSrc = override && override.forBase === baseSrc ? override.src : baseSrc;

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
          setOverride({
            forBase: baseSrc,
            src: (!cleanRaw.startsWith("content://") ? cleanRaw : "") || ytFallbackRaw || MOSAIC_FALLBACK_SVG,
          });
        }
      })();
    }

    return () => {
      active = false;
    };
  }, [trackId, offlineId, offlineSync, memCachedSync, cleanRaw, baseSrc, title, artistName, pageUrl, audioUri, isDeviceLocalTile, ytFallbackRaw, downloadIndexVersion, loadingAttr]);

  const handleError = () => {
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
    const hasArtwork = coverUrls.some(Boolean) || tracks.some(item => item?.coverUrl?.trim() && !item.coverUrl.startsWith("blob:"));
    const seenIds = new Set<string>();
    const seenUrls = new Set<string>();
    for (const tr of tracks) {
      if (!tr || typeof tr.id !== "string" || !tr.id || seenIds.has(tr.id)) continue;
      const rawCover = typeof tr.coverUrl === "string" ? tr.coverUrl : "";
      const validUrl =
        rawCover &&
        !rawCover.startsWith("blob:") &&
        !(tr.id !== "track-01" && rawCover === "/covers/track-01.jpg")
          ? rawCover.trim()
          : "";
      const isDeviceTile = Boolean(
        tr.id.startsWith("device-") ||
          tr.id.startsWith("local-") ||
          tr.audioUrl?.startsWith("content://") ||
          tr.audioUrl?.startsWith("file://"),
      );
      const hasOfflineCover =
        isDeviceTile ||
        Boolean(getCachedCoverBlobUrl(tr.id)) ||
        Boolean(
          resolveDownloadedTrackId({
            id: tr.id,
            title: tr.title || "",
            artistName: tr.artistName || "",
            pageUrl: tr.pageUrl,
          }),
        ) ||
        getTrackDownloadSnapshot(tr.id).status === "downloaded";
      if (!validUrl && !hasOfflineCover && hasArtwork) continue;
      const coverKey = validUrl ? canonicalizeMosaicCoverKey(validUrl) : "";
      if (coverKey && seenUrls.has(coverKey) && !hasOfflineCover) {
        continue;
      }
      seenIds.add(tr.id);
      if (coverKey) seenUrls.add(coverKey);
      tiles.push({
        key: tr.id,
        src: validUrl,
        trackId: tr.id,
        pageUrl: tr.pageUrl,
        title: tr.title,
        artistName: tr.artistName,
        audioUri: tr.audioUrl,
      });
      if (tiles.length >= 4) break;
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
