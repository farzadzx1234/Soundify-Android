"use client";

import React, { memo, useEffect, useRef, useState } from "react";
import { extractYouTubeIdClient, resolveMediaUrl } from "@/lib/api";
import {
  getTrackDownloadSnapshot,
  resolveDownloadedTrackId,
  resolveLocalDeviceAudioUri,
  useDownloadIndexVersion,
} from "@/lib/downloadManager";
import {
  getCachedLocalDeviceCoverDataUrl,
  getLocalDeviceCoverDataUrl,
  saveLocalDeviceCover,
} from "@/lib/mediaExport";
import {
  cacheCoverImage,
  getCachedCoverUrl,
  getCachedCoverUrlSync,
  isCoverCached,
  prefetchCover,
  scheduleDeferredCoverPrefetch,
} from "@/lib/coverCacheManager";
import {
  optimizeCoverUrlForDisplay,
  unwrapProxiedExternalCoverUrl,
  type CoverSizeHint,
} from "@/lib/coverUrlOptimizer";
import {
  getCachedCoverBlobUrl,
  getDownloadedCoverBlobUrl,
  updateDownloadedCover,
} from "@/lib/offlineAudioStorage";
import { isDeviceLocalOnlyTrack } from "@/lib/trackIdentity";
import { resolveTrackCoversBatch } from "@/lib/motionArtwork";
import { getDataSaverEnabled } from "@/lib/dataSaver";

interface OptimizedTrackImageProps {
  src?: string;
  alt: string;
  accentColor?: string;
  className?: string;
  priority?: boolean;
  pageUrl?: string;
  trackId?: string;
  trackTitle?: string;
  artistName?: string;
  audioUri?: string;
  sizes?: string;
  size?: CoverSizeHint;
  onError?: () => void;
}

const FALLBACK_PLACEHOLDER = "/icons/icon-192.png";

const RAW_FALLBACK_SVG = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 500 500' width='500' height='500'><rect width='100%' height='100%' fill='#0a0a0c'/><circle cx='250' cy='250' r='120' fill='none' stroke='rgba(99,102,241,0.3)' stroke-width='6'/><circle cx='250' cy='250' r='40' fill='rgba(99,102,241,0.5)'/></svg>`;

const FALLBACK_SVG = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(RAW_FALLBACK_SVG)}`;

const decodedCoverUrls = new Set<string>();
const lastDecodedCoverByTrackId = new Map<string, string>();
const warmingCoverUrls = new Set<string>();

function rememberDecodedCover(url: string) {
  if (!url) return;
  if (decodedCoverUrls.size > 400) {
    const first = decodedCoverUrls.values().next().value;
    if (first) decodedCoverUrls.delete(first);
  }
  decodedCoverUrls.add(url);
}

function rememberDecodedTrackCover(trackId: string, url: string) {
  if (!trackId || !url || url === FALLBACK_PLACEHOLDER || url === FALLBACK_SVG) return;
  if (lastDecodedCoverByTrackId.size > 300) {
    const firstKey = lastDecodedCoverByTrackId.keys().next().value;
    if (firstKey) lastDecodedCoverByTrackId.delete(firstKey);
  }
  lastDecodedCoverByTrackId.set(trackId, url);
}

/**
 * Lightweight image decoder warmer for Player active & next-in-queue tracks.
 * Deduplicates URLs and records decoded entries so NowPlaying paints artwork immediately.
 */
export function warmTrackCoverImage(
  rawCoverUrl: string | null | undefined,
  trackId?: string,
  size: CoverSizeHint = "card",
): void {
  if (typeof window === "undefined" || typeof Image === "undefined") return;
  if (getDataSaverEnabled()) return;
  const raw = resolveMediaUrl(rawCoverUrl || "");
  if (!raw || raw === FALLBACK_PLACEHOLDER || raw.startsWith("data:") || raw.startsWith("blob:")) return;
  const { directUrl } = unwrapProxiedExternalCoverUrl(raw);
  const optimized = directUrl ? optimizeCoverUrlForDisplay(directUrl, size) : "";
  if (!optimized || optimized === FALLBACK_PLACEHOLDER) return;
  if (decodedCoverUrls.has(optimized)) {
    if (trackId) rememberDecodedTrackCover(trackId, optimized);
    return;
  }
  if (warmingCoverUrls.has(optimized)) return;
  if (warmingCoverUrls.size > 160) {
    const first = warmingCoverUrls.values().next().value;
    if (first) warmingCoverUrls.delete(first);
  }
  warmingCoverUrls.add(optimized);
  const img = new Image();
  img.referrerPolicy = "no-referrer";
  img.decoding = "sync";
  img.onload = () => {
    warmingCoverUrls.delete(optimized);
    rememberDecodedCover(optimized);
    if (trackId) rememberDecodedTrackCover(trackId, optimized);
  };
  img.onerror = () => {
    warmingCoverUrls.delete(optimized);
  };
  img.src = optimized;
}

export const OptimizedTrackImage = memo(function OptimizedTrackImage({
  src,
  alt,
  accentColor = "#6366f1",
  className = "",
  priority = false,
  pageUrl = "",
  trackId = "",
  trackTitle = "",
  artistName = "",
  audioUri = "",
  size = "card",
  onError,
}: OptimizedTrackImageProps) {
  const downloadIndexVersion = useDownloadIndexVersion();
  const isDeviceLocalTrack = Boolean(
    (trackId && isDeviceLocalOnlyTrack({ id: trackId, audioUrl: audioUri })) ||
      (audioUri && (audioUri.startsWith("content://") || audioUri.startsWith("file://"))) ||
      (src && (src.startsWith("content://") || src.startsWith("file://"))),
  );
  const lookupTrack = trackId || trackTitle || artistName
    ? { id: trackId, title: trackTitle || alt, artistName, pageUrl }
    : null;
  const resolvedOfflineTrackId = lookupTrack
    ? resolveDownloadedTrackId(lookupTrack) ||
      (trackId && getTrackDownloadSnapshot(trackId).status === "downloaded" ? trackId : "")
    : "";
  const sanitizedSrc =
    src && trackId && trackId !== "track-01" && src.trim() === "/covers/track-01.jpg"
      ? ""
      : src;
  const rawResolvedTarget = resolveMediaUrl(sanitizedSrc) || FALLBACK_PLACEHOLDER;
  const { directUrl: unwrappedDirectTarget, proxyFallbackUrl } = unwrapProxiedExternalCoverUrl(rawResolvedTarget);
  const dataSaver = getDataSaverEnabled();
  const effectiveSize: CoverSizeHint = dataSaver
    ? "thumb"
    : size;
  const resolvedTarget =
    unwrappedDirectTarget !== FALLBACK_PLACEHOLDER
      ? optimizeCoverUrlForDisplay(unwrappedDirectTarget, effectiveSize)
      : FALLBACK_PLACEHOLDER;
  const cachedOfflineSync = resolvedOfflineTrackId
    ? getCachedCoverBlobUrl(resolvedOfflineTrackId) ||
      getCachedLocalDeviceCoverDataUrl(resolvedOfflineTrackId, audioUri, sanitizedSrc && sanitizedSrc.startsWith("content://") ? sanitizedSrc : undefined) ||
      (trackId && trackId !== resolvedOfflineTrackId ? getCachedLocalDeviceCoverDataUrl(trackId, audioUri, sanitizedSrc && sanitizedSrc.startsWith("content://") ? sanitizedSrc : undefined) : null) ||
      (trackId ? lastDecodedCoverByTrackId.get(trackId) || null : null)
    : isDeviceLocalTrack && (trackId || audioUri || (sanitizedSrc && sanitizedSrc.startsWith("content://")))
      ? getCachedLocalDeviceCoverDataUrl(trackId, audioUri, sanitizedSrc && sanitizedSrc.startsWith("content://") ? sanitizedSrc : undefined) ||
        (trackId ? lastDecodedCoverByTrackId.get(trackId) || null : null)
      : null;
  const cachedMemSync =
    !cachedOfflineSync && !resolvedOfflineTrackId && !isDeviceLocalTrack
      ? getCachedCoverUrlSync(resolvedTarget)
      : null;
  const isDataImageSrc = Boolean(sanitizedSrc && sanitizedSrc.startsWith("data:image/"));
  const initialSrc =
    isDataImageSrc
      ? sanitizedSrc || ""
      : cachedOfflineSync || cachedMemSync || (resolvedOfflineTrackId || isDeviceLocalTrack ? "" : resolvedTarget);
  const [currentSrc, setCurrentSrc] = useState<string>(initialSrc);
  const [isLoaded, setIsLoaded] = useState<boolean>(() =>
    Boolean(isDataImageSrc || cachedOfflineSync || cachedMemSync || (!resolvedOfflineTrackId && decodedCoverUrls.has(resolvedTarget))),
  );
  const [hasError, setHasError] = useState(false);
  const [coverShapeMode, setCoverShapeMode] = useState<"normal" | "small" | "wide" | "letterboxed">("normal");
  const imgRef = useRef<HTMLImageElement>(null);
  const coverBlobRecoveryAttemptedRef = useRef<string>("");
  const coverMetaLookupAttemptedRef = useRef<string>("");

  // Resolve downloaded offline covers (IDB blob / native file / CacheStorage) strictly before network fallback
  useEffect(() => {
    let active = true;
    coverBlobRecoveryAttemptedRef.current = "";
    const trackMeta = trackId || trackTitle || artistName
      ? { id: trackId, title: trackTitle || alt, artistName, pageUrl }
      : null;
    const offlineId = trackMeta
      ? resolveDownloadedTrackId(trackMeta) ||
        (trackId && getTrackDownloadSnapshot(trackId).status === "downloaded" ? trackId : "")
      : "";
    const offlineSync = offlineId
      ? getCachedCoverBlobUrl(offlineId) ||
        getCachedLocalDeviceCoverDataUrl(offlineId, audioUri, sanitizedSrc && sanitizedSrc.startsWith("content://") ? sanitizedSrc : undefined) ||
        (trackId && trackId !== offlineId ? getCachedLocalDeviceCoverDataUrl(trackId, audioUri, sanitizedSrc && sanitizedSrc.startsWith("content://") ? sanitizedSrc : undefined) : null) ||
        (trackId ? lastDecodedCoverByTrackId.get(trackId) || null : null)
      : isDeviceLocalTrack && (trackId || audioUri || (sanitizedSrc && sanitizedSrc.startsWith("content://")))
        ? getCachedLocalDeviceCoverDataUrl(trackId, audioUri, sanitizedSrc && sanitizedSrc.startsWith("content://") ? sanitizedSrc : undefined) ||
          (trackId ? lastDecodedCoverByTrackId.get(trackId) || null : null)
        : null;
    const rawHttpTarget = resolveMediaUrl(sanitizedSrc) || FALLBACK_PLACEHOLDER;
    const { directUrl: unwrappedHttp } = unwrapProxiedExternalCoverUrl(rawHttpTarget);
    const httpTarget =
      unwrappedHttp !== FALLBACK_PLACEHOLDER
        ? optimizeCoverUrlForDisplay(unwrappedHttp, effectiveSize)
        : FALLBACK_PLACEHOLDER;

    if (sanitizedSrc && sanitizedSrc.startsWith("data:image/")) {
      rememberDecodedTrackCover(trackId, sanitizedSrc);
      setCurrentSrc(sanitizedSrc);
      setHasError(false);
      setIsLoaded(true);
      return () => {
        active = false;
      };
    }

    if (offlineSync) {
      rememberDecodedTrackCover(trackId, offlineSync);
      setCurrentSrc(offlineSync);
      setHasError(false);
      setIsLoaded(true);
      return () => {
        active = false;
      };
    }

    if (offlineId || isDeviceLocalTrack) {
      setHasError(false);
      setIsLoaded(false);
      setCurrentSrc("");

      void (async () => {
        if (offlineId) {
          const blobUrl =
            (await getDownloadedCoverBlobUrl(offlineId).catch(() => null)) ||
            (trackId && trackId !== offlineId ? await getDownloadedCoverBlobUrl(trackId).catch(() => null) : null);
          if (!active) return;
          if (blobUrl) {
            setCurrentSrc(blobUrl);
            setIsLoaded(true);
            return;
          }
        }

        const localAudioUri = audioUri || (trackMeta ? resolveLocalDeviceAudioUri(trackMeta) : null);
        const contentCoverUri = sanitizedSrc && sanitizedSrc.startsWith("content://") ? sanitizedSrc : undefined;
        const dataUrl = await getLocalDeviceCoverDataUrl({
          trackId: offlineId || trackId,
          audioUri: localAudioUri || undefined,
          coverUri: contentCoverUri,
        }).catch(() => null);
        if (!active) return;
        if (dataUrl) {
          rememberDecodedTrackCover(trackId, dataUrl);
          setCurrentSrc(dataUrl);
          setIsLoaded(true);
          return;
        }

        // If native cover extraction missed with trackId, fall back to a cached decoded
        // cover for this track (e.g. already decoded in Library/Home) before showing ♪.
        const decodedFallback = trackId ? lastDecodedCoverByTrackId.get(trackId) : undefined;
        if (decodedFallback) {
          setCurrentSrc(decodedFallback);
          setIsLoaded(true);
          return;
        }

        // If native cover extraction missed using trackId alone (e.g. stale cache/URI),
        // retry directly with the audioUri + content:// albumArtUri before falling back.
        if (localAudioUri || contentCoverUri) {
          const directUriDataUrl = await getLocalDeviceCoverDataUrl({
            audioUri: localAudioUri || undefined,
            coverUri: contentCoverUri,
          }).catch(() => null);
          if (!active) return;
          if (directUriDataUrl) {
            rememberDecodedTrackCover(trackId, directUriDataUrl);
            setCurrentSrc(directUriDataUrl);
            setIsLoaded(true);
            return;
          }
        }

        if (isDeviceLocalTrack && (!httpTarget || httpTarget.startsWith("content://") || httpTarget.startsWith("file://"))) {
          setCurrentSrc(FALLBACK_PLACEHOLDER);
          return;
        }

        if (httpTarget && !httpTarget.startsWith("data:") && !httpTarget.startsWith("blob:") && isCoverCached(httpTarget)) {
          const cachedUrl = await getCachedCoverUrl(httpTarget).catch(() => null);
          if (!active) return;
          if (cachedUrl) {
            setCurrentSrc(cachedUrl);
            setIsLoaded(true);
            return;
          }
        }

        setCurrentSrc(httpTarget);
        if (decodedCoverUrls.has(httpTarget)) {
          setIsLoaded(true);
        }

        // Backfill missing offline cover permanently when online so subsequent cold launches stay 100% offline
        if (
          httpTarget &&
          httpTarget !== FALLBACK_PLACEHOLDER &&
          !httpTarget.startsWith("data:") &&
          !httpTarget.startsWith("blob:") &&
          (typeof navigator === "undefined" || navigator.onLine !== false)
        ) {
          try {
            const res = await fetch(httpTarget, { cache: "force-cache" });
            if (res.ok) {
              const blob = await res.blob();
              if (blob instanceof Blob && blob.size > 0 && (!blob.type || blob.type.startsWith("image/"))) {
                const savedObjUrl = await updateDownloadedCover(offlineId, blob).catch(() => null);
                void saveLocalDeviceCover(offlineId, blob).catch(() => null);
                void cacheCoverImage(httpTarget, blob).catch(() => null);
                if (active && savedObjUrl) {
                  setCurrentSrc(savedObjUrl);
                  setIsLoaded(true);
                }
              }
            }
          } catch {}
        }
      })();

      return () => {
        active = false;
      };
    }

    const memSync = getCachedCoverUrlSync(httpTarget);
    if (memSync) {
      rememberDecodedTrackCover(trackId, memSync);
      setCurrentSrc(memSync);
      setHasError(false);
      setIsLoaded(true);
      return () => {
        active = false;
      };
    }

    const isPersistedHit =
      Boolean(httpTarget) &&
      !httpTarget.startsWith("data:") &&
      !httpTarget.startsWith("blob:") &&
      !httpTarget.startsWith("/covers/") &&
      !httpTarget.startsWith("/icons/") &&
      isCoverCached(httpTarget);

    // For priority covers (Now Playing / hero / above-the-fold cards) already in CacheStorage,
    // read from disk immediately before firing a duplicate network request.
    if (priority && isPersistedHit) {
      setHasError(false);
      setIsLoaded(false);
      void getCachedCoverUrl(httpTarget)
        .then((cachedUrl) => {
          if (!active) return;
          if (cachedUrl) {
            rememberDecodedTrackCover(trackId, cachedUrl);
            setCurrentSrc(cachedUrl);
            setIsLoaded(true);
            setHasError(false);
          } else {
            setCurrentSrc(httpTarget);
            if (decodedCoverUrls.has(httpTarget)) {
              setIsLoaded(true);
            }
          }
        })
        .catch(() => {
          if (active) setCurrentSrc(httpTarget);
        });
      return () => {
        active = false;
      };
    }

    setCurrentSrc(httpTarget);
    setHasError(false);

    if (decodedCoverUrls.has(httpTarget)) {
      setIsLoaded(true);
    } else if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      rememberDecodedCover(httpTarget);
      setIsLoaded(true);
    } else {
      setIsLoaded(false);
    }

    let observer: IntersectionObserver | undefined;
    if (isPersistedHit) {
      const recover = async () => {
        const img = imgRef.current;
        if (!active || (img?.complete && img.naturalWidth > 0)) return;
        const cachedUrl = await getCachedCoverUrl(httpTarget);
        if (
          active &&
          cachedUrl &&
          (!imgRef.current || !imgRef.current.complete || imgRef.current.naturalWidth === 0)
        ) {
          setCurrentSrc(cachedUrl);
          setIsLoaded(true);
          setHasError(false);
        }
      };
      // Match native lazy loading: an offscreen image need not race a disk read.
      if (!priority && imgRef.current && typeof IntersectionObserver !== "undefined" && navigator.onLine !== false) {
        observer = new IntersectionObserver(entries => {
          if (!entries.some(entry => entry.isIntersecting)) return;
          observer?.disconnect();
          void recover();
        }, { rootMargin: "320px" });
        observer.observe(imgRef.current);
      } else {
        void recover();
      }
    }

    return () => {
      active = false;
      observer?.disconnect();
    };
  }, [src, sanitizedSrc, size, effectiveSize, trackId, pageUrl, alt, trackTitle, artistName, audioUri, isDeviceLocalTrack, downloadIndexVersion, priority]);

  const handleLoad = () => {
    const el = imgRef.current;
    if (el && el.naturalWidth > 0 && el.naturalHeight > 0) {
      const ratio = el.naturalWidth / el.naturalHeight;
      const isYtLetterbox43 =
        (currentSrc.includes("i.ytimg.com/vi/") &&
          (currentSrc.includes("/hqdefault.") || currentSrc.includes("/sddefault."))) &&
        Math.abs(ratio - 4 / 3) < 0.08;
      if (isYtLetterbox43) {
        setCoverShapeMode("letterboxed");
      } else if (el.naturalWidth < 64 || el.naturalHeight < 64) {
        setCoverShapeMode("small");
      } else {
        setCoverShapeMode("normal");
      }
    }
    rememberDecodedCover(currentSrc);
    rememberDecodedTrackCover(trackId, currentSrc);
    setIsLoaded(true);
    setHasError(false);
    if (
      !dataSaver &&
      currentSrc &&
      !currentSrc.startsWith("data:") &&
      !currentSrc.startsWith("blob:") &&
      !currentSrc.startsWith("/covers/") &&
      !currentSrc.startsWith("/icons/")
    ) {
      scheduleDeferredCoverPrefetch(currentSrc, prefetchCover);
    }
  };

  const handleError = () => {
    if (currentSrc.startsWith("blob:") && trackId) {
      const recoveryId = resolveDownloadedTrackId({ id: trackId, title: alt, artistName: "", pageUrl }) || trackId;
      if (coverBlobRecoveryAttemptedRef.current !== recoveryId) {
        coverBlobRecoveryAttemptedRef.current = recoveryId;
        void getDownloadedCoverBlobUrl(recoveryId).then((recoveredUrl) => {
          if (recoveredUrl && recoveredUrl !== currentSrc) {
            setCurrentSrc(recoveredUrl);
          } else {
            const fallbackHttp = resolveMediaUrl(src);
            if (fallbackHttp && !fallbackHttp.startsWith("blob:") && !fallbackHttp.startsWith("file://")) {
              setCurrentSrc(fallbackHttp);
            } else {
              const decodedFallback = lastDecodedCoverByTrackId.get(trackId);
              setCurrentSrc(decodedFallback || FALLBACK_PLACEHOLDER);
            }
          }
        });
        return;
      }
    }

    if (
      unwrappedDirectTarget &&
      unwrappedDirectTarget !== FALLBACK_PLACEHOLDER &&
      currentSrc !== unwrappedDirectTarget &&
      !currentSrc.startsWith("blob:") &&
      !currentSrc.startsWith("data:") &&
      !unwrappedDirectTarget.startsWith("content://") &&
      !unwrappedDirectTarget.startsWith("file://") &&
      !currentSrc.includes("/api/stream/external-cover")
    ) {
      setCurrentSrc(unwrappedDirectTarget);
      return;
    }

    if (
      proxyFallbackUrl &&
      currentSrc !== resolveMediaUrl(proxyFallbackUrl) &&
      !currentSrc.includes("/api/stream/external-cover") &&
      !currentSrc.includes("/api/external/cover")
    ) {
      setCurrentSrc(resolveMediaUrl(proxyFallbackUrl));
      return;
    }

    const ytId =
      extractYouTubeIdClient(currentSrc) ||
      extractYouTubeIdClient(pageUrl) ||
      extractYouTubeIdClient(trackId);

    if (
      ytId &&
      !currentSrc.includes("/api/stream/external-cover") &&
      !currentSrc.includes("/api/external/cover")
    ) {
      setCurrentSrc(
        resolveMediaUrl(
          `/api/stream/external-cover?url=${encodeURIComponent(`https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`)}&id=${encodeURIComponent(trackId)}`,
        ),
      );
      return;
    }

    // Seamlessly fallback to locally bundled cover art if available for bundled seed tracks
    const isBundledTrack = trackId ? /^track-0[1-9]$|^track-1[0-6]$/.test(trackId) : false;
    if (isBundledTrack && !currentSrc.startsWith("/covers/")) {
      const ext = trackId === "track-09" || trackId === "track-15" ? "webp" : "jpg";
      setCurrentSrc(`/covers/${trackId}.${ext}`);
      return;
    }

    if (currentSrc !== FALLBACK_PLACEHOLDER && currentSrc !== FALLBACK_SVG) {
      setCurrentSrc(FALLBACK_PLACEHOLDER);
      return;
    }

    if (currentSrc === FALLBACK_PLACEHOLDER) {
      setCurrentSrc(FALLBACK_SVG);
      return;
    }

    setHasError(true);
    onError?.();
  };

  const showFallbackDisc =
    hasError ||
    !currentSrc ||
    currentSrc === FALLBACK_PLACEHOLDER ||
    currentSrc === FALLBACK_SVG;

  // Recover missing/broken track covers (e.g., SoundCloud tracks with missing or 404 artwork_url)
  // via one-shot native Apple/Deezer batch lookup (cached in 256-entry LRU).
  useEffect(() => {
    if (!showFallbackDisc) return;
    // Never substitute unrelated single-track album artwork onto playlist cards.
    if (trackId.startsWith("ext-pl-") || trackId.startsWith("conn-")) return;
    const cleanTitle = (trackTitle || alt || "").trim();
    const cleanArtist = (artistName || "").trim();
    if (!cleanTitle || !cleanArtist) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const lookupKey = `${trackId || cleanTitle}|${cleanArtist}`.toLowerCase();
    if (coverMetaLookupAttemptedRef.current === lookupKey) return;
    coverMetaLookupAttemptedRef.current = lookupKey;
    let alive = true;
    void resolveTrackCoversBatch([
      { id: trackId || lookupKey, title: cleanTitle, artistName: cleanArtist },
    ])
      .then((map) => {
        if (!alive) return;
        const found = map[trackId || lookupKey];
        if (found && found.startsWith("http")) {
          setCurrentSrc(optimizeCoverUrlForDisplay(found, effectiveSize));
          setHasError(false);
          setIsLoaded(false);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [showFallbackDisc, trackId, trackTitle, alt, artistName, effectiveSize]);

  const prevDecodedForTrack =
    !isLoaded && !showFallbackDisc && trackId ? lastDecodedCoverByTrackId.get(trackId) : undefined;
  const showWarmBackdrop = Boolean(prevDecodedForTrack && prevDecodedForTrack !== currentSrc);

  const skipOpacityTransition = Boolean(
    cachedOfflineSync || cachedMemSync || (!resolvedOfflineTrackId && decodedCoverUrls.has(currentSrc)),
  );

  return (
    <div
      className="relative aspect-square w-full h-full overflow-hidden select-none [contain:strict]"
      style={
        isLoaded && !showFallbackDisc && coverShapeMode !== "small"
          ? undefined
          : {
              background: `linear-gradient(155deg, ${accentColor}38 0%, rgba(15, 23, 42, 0.58) 55%, ${accentColor}28 100%)`,
            }
      }
    >
      {/* Static radial placeholder (zero idle GPU pulse/shimmer across scroll grids) */}
      {!isLoaded && !showFallbackDisc && !showWarmBackdrop && (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-0"
          style={{
            background: `radial-gradient(circle at 50% 50%, ${accentColor}38 0%, rgba(15, 23, 42, 0.55) 100%)`,
          }}
        />
      )}

      {/* Already-decoded lower-res artwork kept visible while higher-res cover paints */}
      {showWarmBackdrop && (
        <img
          src={prevDecodedForTrack}
          alt=""
          aria-hidden="true"
          decoding="sync"
          className={`absolute inset-0 z-[0] h-full w-full ${
            coverShapeMode === "letterboxed" ? "object-cover scale-[1.35]" : "object-cover"
          } ${className}`}
        />
      )}

      {/* Ambient blurred color fill only for tiny broken icons */}
      {isLoaded && !showFallbackDisc && coverShapeMode === "small" && currentSrc && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
          style={{
            background: `linear-gradient(180deg, ${accentColor}66 0%, rgba(12, 14, 22, 0.45) 50%, ${accentColor}55 100%)`,
          }}
        >
          <img
            src={currentSrc}
            alt=""
            aria-hidden="true"
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover scale-125 blur-xl opacity-70"
          />
        </div>
      )}

      {/* Sleek Liquid-Glass Fallback Music Disc Container on Missing/Broken Cover */}
      {showFallbackDisc && (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-[1] flex items-center justify-center bg-gradient-to-br from-zinc-800/95 via-zinc-900 to-black text-white/75 ring-1 ring-inset ring-white/15"
          style={{
            backgroundImage: `radial-gradient(circle at 30% 25%, ${accentColor}36 0%, transparent 65%), linear-gradient(155deg, rgba(39,39,42,0.96), rgba(9,9,11,0.98))`,
          }}
        >
          <svg className="w-[46%] h-[46%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
          </svg>
        </div>
      )}

      {/* Actual Responsive Lazy-Loaded Image */}
      {!showFallbackDisc && (
          <img
            ref={imgRef}
            src={currentSrc || undefined}
            alt={alt}
            width={320}
            height={320}
            referrerPolicy="no-referrer"
            loading={priority ? "eager" : "lazy"}
            decoding={priority ? "sync" : "async"}
            fetchPriority={priority ? "high" : "auto"}
            onLoad={handleLoad}
            onError={handleError}
            className={`relative z-[1] h-full w-full ${
              skipOpacityTransition ? "" : "transition-opacity duration-200"
            } ${
              coverShapeMode === "small"
                ? "object-contain p-1.5 drop-shadow-[0_4px_14px_rgba(0,0,0,0.45)]"
                : coverShapeMode === "letterboxed"
                  ? "object-cover scale-[1.35]"
                  : "object-cover"
            } ${isLoaded ? "opacity-100" : "opacity-0"} ${className}`}
          />
      )}
    </div>
  );
});
