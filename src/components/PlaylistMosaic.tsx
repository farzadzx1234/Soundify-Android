"use client";

import React, { useEffect, useState } from "react";
import { extractYouTubeIdClient, resolveMediaUrl } from "@/lib/api";
import { getCachedCoverUrl } from "@/lib/coverCacheManager";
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
};

interface PlaylistMosaicProps {
  coverUrls?: string[];
  tracks?: PlaylistMosaicTrack[];
  className?: string;
  lazy?: boolean;
  coverText?: string;
  accentColor?: string;
  overlaySize?: "sm" | "lg";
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

function MosaicTile({
  src,
  trackId = "",
  pageUrl = "",
  title = "",
  artistName = "",
  loadingAttr,
  className = "h-full w-full object-cover",
}: {
  src?: string;
  trackId?: string;
  pageUrl?: string;
  title?: string;
  artistName?: string;
  loadingAttr?: "lazy";
  className?: string;
}) {
  const downloadIndexVersion = useDownloadIndexVersion();
  const isCorruptedDefault = Boolean(trackId && trackId !== "track-01" && src === "/covers/track-01.jpg");
  const cleanRaw =
    src && !src.startsWith("blob:") && !isCorruptedDefault
      ? resolveMediaUrl(src)
      : "";
  const lookupTrack =
    trackId || title || artistName
      ? { id: trackId, title, artistName, pageUrl }
      : null;
  const offlineId = lookupTrack
    ? resolveDownloadedTrackId(lookupTrack) ||
      (trackId && getTrackDownloadSnapshot(trackId).status === "downloaded" ? trackId : "")
    : "";
  const offlineSync = offlineId
    ? getCachedCoverBlobUrl(offlineId) || getCachedLocalDeviceCoverDataUrl(offlineId)
    : null;
  const ytFallbackRaw = (() => {
    const ytId = extractYouTubeIdClient(cleanRaw || pageUrl || trackId);
    return ytId
      ? resolveMediaUrl(
          `/api/stream/external-cover?url=${encodeURIComponent(`https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`)}&id=${encodeURIComponent(trackId)}`,
        )
      : "";
  })();

  const baseSrc = offlineSync || (offlineId ? "" : cleanRaw || ytFallbackRaw || MOSAIC_FALLBACK_SVG);
  const [override, setOverride] = useState<{ forBase: string; src: string } | null>(null);
  const imgSrc = override && override.forBase === baseSrc ? override.src : baseSrc;

  useEffect(() => {
    let active = true;
    const trackMeta =
      trackId || title || artistName
        ? { id: trackId, title, artistName, pageUrl }
        : null;
    if (!offlineSync && (offlineId || cleanRaw)) {
      void (async () => {
        if (offlineId) {
          const blobUrl = await getDownloadedCoverBlobUrl(offlineId).catch(() => null);
          if (active && blobUrl) {
            setOverride({ forBase: baseSrc, src: blobUrl });
            return;
          }
          const localAudioUri = trackMeta ? resolveLocalDeviceAudioUri(trackMeta) : null;
          const dataUrl = await getLocalDeviceCoverDataUrl({
            trackId: offlineId,
            audioUri: localAudioUri || undefined,
          }).catch(() => null);
          if (active && dataUrl) {
            setOverride({ forBase: baseSrc, src: dataUrl });
            return;
          }
        }
        if (cleanRaw) {
          const cachedUrl = await getCachedCoverUrl(cleanRaw).catch(() => null);
          if (active && cachedUrl) {
            setOverride({ forBase: baseSrc, src: cachedUrl });
            return;
          }
        }
        if (active && offlineId) {
          setOverride({
            forBase: baseSrc,
            src: cleanRaw || ytFallbackRaw || MOSAIC_FALLBACK_SVG,
          });
        }
      })();
    }

    return () => {
      active = false;
    };
  }, [trackId, offlineId, offlineSync, cleanRaw, baseSrc, title, artistName, pageUrl, ytFallbackRaw, downloadIndexVersion]);

  const handleError = () => {
    const ytId = extractYouTubeIdClient(imgSrc || pageUrl || trackId);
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

  return (
    <img
      src={imgSrc || undefined}
      alt=""
      width={160}
      height={160}
      loading={loadingAttr}
      decoding="async"
      onError={handleError}
      className={className}
    />
  );
}

/**
 * Adaptive 1/2/3/4-tile artwork mosaic for playlists without empty gray grid cells.
 * Resolves offline downloaded cover blobs by trackId when coverUrls are empty/non-persistent.
 */
export function PlaylistMosaic({
  coverUrls = [],
  tracks,
  className = "h-20 w-20 rounded-2xl",
  lazy = false,
  coverText,
  accentColor = "#6366f1",
  overlaySize = "sm",
}: PlaylistMosaicProps) {
  const loadingAttr = lazy ? "lazy" : undefined;
  const tiles: Array<{ key: string; src?: string; trackId?: string; pageUrl?: string; title?: string; artistName?: string }> = [];

  if (tracks && tracks.length > 0) {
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
      const hasOfflineCover =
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
      });
      if (tiles.length >= 4) break;
    }
  } else {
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
    return (
      <div className={`relative shrink-0 overflow-hidden bg-black/15 dark:bg-black/30 select-none ${className}`}>
        {artworkNode}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background: isLarge
              ? "linear-gradient(180deg, rgba(0,0,0,0.08) 0%, rgba(0,0,0,0.18) 42%, rgba(0,0,0,0.88) 100%)"
              : "linear-gradient(180deg, rgba(0,0,0,0.04) 24%, rgba(0,0,0,0.86) 100%)",
          }}
        />
        {isLarge && (
          <div className="pointer-events-none absolute top-3 inset-x-3 flex items-center justify-between gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-black/45 backdrop-blur-md px-2.5 py-0.5 text-[10px] font-extrabold tracking-[0.14em] uppercase text-white/95 ring-1 ring-white/20"
            >
              <span
                className="h-1.5 w-1.5 rounded-full shrink-0"
                style={{ backgroundColor: accentColor }}
              />
              SOUNDIFY MIX
            </span>
          </div>
        )}
        <div
          dir="auto"
          className={`pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-1.5 ${
            isLarge ? "p-3.5 sm:p-4" : "p-1.5"
          }`}
        >
          <span
            aria-hidden="true"
            className={`shrink-0 rounded-full ${isLarge ? "w-1 h-7" : "w-[2.5px] h-4"}`}
            style={{ backgroundColor: accentColor }}
          />
          <span
            className={`min-w-0 font-black text-white text-start leading-tight drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)] line-clamp-2 ${
              isLarge ? "text-[17px] sm:text-[19px] tracking-tight" : "text-[9.5px]"
            }`}
          >
            {cleanOverlayText}
          </span>
        </div>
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
          loadingAttr={loadingAttr}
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
            loadingAttr={loadingAttr}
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
          loadingAttr={loadingAttr}
          className="row-span-2 h-full w-full object-cover"
        />
        <MosaicTile
          key={tiles[1].key}
          src={tiles[1].src}
          trackId={tiles[1].trackId}
          pageUrl={tiles[1].pageUrl}
          title={tiles[1].title}
          artistName={tiles[1].artistName}
          loadingAttr={loadingAttr}
          className="h-full w-full object-cover"
        />
        <MosaicTile
          key={tiles[2].key}
          src={tiles[2].src}
          trackId={tiles[2].trackId}
          pageUrl={tiles[2].pageUrl}
          title={tiles[2].title}
          artistName={tiles[2].artistName}
          loadingAttr={loadingAttr}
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
          loadingAttr={loadingAttr}
          className="h-full w-full object-cover"
        />
      ))}
    </div>,
  );
}
