"use client";

import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { isAppInForeground, subscribeToAppState } from "@/lib/androidBridge";
import {
  lookupArtistMotionArtwork,
  lookupMotionArtwork,
  useMotionArtworkEnabled,
  useMotionArtworkQuality,
  type MotionArtworkQuality,
} from "@/lib/motionArtwork";
import { useDataSaverEnabled } from "@/lib/dataSaver";
import {
  canLookupCrossSourceYouTubeCanvas,
  extractYouTubeVideoIdForCanvas,
  invalidateYouTubeVideoCanvasCache,
  isLikelyYouTubeMusicVideo,
  resolveYouTubeVideoCanvas,
} from "@/lib/youtubeDirect";
import { extractPaletteFromVideo, type CoverPalette } from "@/lib/coverPalette";
import type { Track } from "@/lib/types";

const TRANSPARENT_VIDEO_POSTER =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

interface MotionCoverOverlayProps {
  track: Track | null;
  active: boolean;
  playing?: boolean;
  preferPortrait?: boolean;
  className?: string;
  onPaletteExtracted?: (trackId: string, palette: CoverPalette | null) => void;
}

export function isLoopbackCorsVideoUrl(url: string): boolean {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(url.trim());
}

function releaseVideoDecoder(el: HTMLVideoElement | null): void {
  if (!el) return;
  try {
    el.pause();
    el.removeAttribute("src");
    el.load();
  } catch {}
}

function ensureMutedAndPlay(el: HTMLVideoElement | null, shouldPlay: boolean): void {
  if (!el) return;
  try {
    el.muted = true;
    el.defaultMuted = true;
    el.playsInline = true;
    if (shouldPlay) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  } catch {}
}

/**
 * Renders looping animated album/track cover video over the static cover artwork
 * strictly inside the expanded player while active & in foreground.
 * Separates loading (`active`) from playback (`playing ?? active`) so motion artwork
 * starts buffering immediately while audio buffers and pauses cleanly without unloading.
 */
export const MotionCoverOverlay = memo(function MotionCoverOverlay({
  track,
  active,
  playing,
  preferPortrait = false,
  className = "",
  onPaletteExtracted,
}: MotionCoverOverlayProps) {
  const motionArtworkEnabled = useMotionArtworkEnabled();
  const motionQuality = useMotionArtworkQuality();
  const dataSaverEnabled = useDataSaverEnabled();
  const enabled = motionArtworkEnabled && !dataSaverEnabled;
  const [inForeground, setInForeground] = useState<boolean>(() => isAppInForeground());
  const [resolved, setResolved] = useState<{
    trackId: string;
    quality: MotionArtworkQuality;
    candidates: string[];
  } | null>(null);
  const [candidateIdx, setCandidateIdx] = useState<{
    trackId: string;
    quality: MotionArtworkQuality;
    idx: number;
  }>({ trackId: "", quality: motionQuality, idx: 0 });
  const [playingTrackId, setPlayingTrackId] = useState<string>("");
  const [failedTrackId, setFailedTrackId] = useState<string>("");
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sampledPaletteKeyRef = useRef<string>("");
  const sampleAttemptsRef = useRef<{ key: string; count: number }>({ key: "", count: 0 });

  useEffect(() => {
    const onVisibility = () => {
      setInForeground(!document.hidden && isAppInForeground());
    };
    document.addEventListener("visibilitychange", onVisibility);
    const unsub = subscribeToAppState((fg) => setInForeground(fg && !document.hidden));
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      unsub();
    };
  }, []);

  const trackId = track?.id || "";
  const trackTitle = track?.title || "";
  const trackArtist = track?.artistName || "";
  const trackAlbum = track?.album || "";
  const trackPageUrl = track?.pageUrl || "";
  const trackAudioUrl = track?.audioUrl || "";
  const trackSource = track?.source || "";
  const trackDurationSec = track?.durationSec || 0;
  const trackDurationRef = useRef<number>(trackDurationSec);
  trackDurationRef.current = trackDurationSec;
  const activeTrackIdRef = useRef<string>(trackId);
  activeTrackIdRef.current = trackId;
  const activeQualityRef = useRef<MotionArtworkQuality>(motionQuality);
  activeQualityRef.current = motionQuality;
  const prevQualityRef = useRef<MotionArtworkQuality>(motionQuality);
  const ytRetriedRef = useRef<Set<string>>(new Set());
  const ytFallbackTriedRef = useRef<Set<string>>(new Set());
  const lowQualityFallbackRef = useRef<Set<string>>(new Set());

  // Reset transient error & candidate failover state whenever the active overlay reopens, track changes, or quality changes
  useEffect(() => {
    const qualityChanged = prevQualityRef.current !== motionQuality;
    prevQualityRef.current = motionQuality;
    if (qualityChanged) {
      ytRetriedRef.current.clear();
      ytFallbackTriedRef.current.clear();
      lowQualityFallbackRef.current.clear();
      setPlayingTrackId("");
      setFailedTrackId("");
    }
    if (!trackId) return;
    setCandidateIdx({ trackId, quality: motionQuality, idx: 0 });
    setFailedTrackId((prev) => (prev === trackId || qualityChanged ? "" : prev));
    setResolved((prev) =>
      prev && (prev.trackId !== trackId || prev.quality !== motionQuality) ? null : prev,
    );
    const ytId = extractYouTubeVideoIdForCanvas({
      id: trackId,
      pageUrl: trackPageUrl,
      audioUrl: trackAudioUrl,
    });
    if (ytId) {
      ytRetriedRef.current.delete(ytId);
      ytFallbackTriedRef.current.delete(trackId);
    }
    lowQualityFallbackRef.current.delete(`${trackId}|${motionQuality}`);
  }, [trackId, active, trackPageUrl, trackAudioUrl, motionQuality]);

  const shouldLoad = Boolean(track && trackId && active && enabled && inForeground && failedTrackId !== trackId);
  const shouldPlay = Boolean(shouldLoad && (playing ?? active));

  useEffect(() => {
    if (!shouldLoad) {
      setPlayingTrackId("");
    }
  }, [shouldLoad]);

  useEffect(() => {
    if (!shouldLoad || !trackId || !trackTitle || !trackArtist) return;
    let alive = true;
    const ytCandidate = {
      id: trackId,
      title: trackTitle,
      artistName: trackArtist,
      source: trackSource,
      pageUrl: trackPageUrl,
      audioUrl: trackAudioUrl,
    };
    const ytVideoId = extractYouTubeVideoIdForCanvas(ytCandidate);
    const eligibleYtMv = Boolean(
      ytVideoId
        ? isLikelyYouTubeMusicVideo(ytCandidate)
        : canLookupCrossSourceYouTubeCanvas(ytCandidate),
    );
    let showedCachedYt = false;
    let officialResolved = false;
    let parallelYtTimer: ReturnType<typeof setTimeout> | null = null;

    const timer = setTimeout(() => {
      // Fast path: if a 15s YouTube MV clip is already cached on disk (by videoId or artist+title index),
      // display it immediately (<50ms) instead of blocking for 5–8s on Apple/Tidal negative lookups.
      if (eligibleYtMv) {
        void resolveYouTubeVideoCanvas({
          videoId: ytVideoId || "",
          title: trackTitle,
          artist: trackArtist,
          durationSec: trackDurationRef.current,
          quality: motionQuality,
          cacheOnly: true,
        }).then((cachedYt) => {
          if (!alive || !cachedYt.found || !cachedYt.url) return;
          setResolved((prev) => {
            if (prev?.trackId === trackId && prev.quality === motionQuality && prev.candidates.length > 0) {
              return prev;
            }
            showedCachedYt = true;
            return { trackId, quality: motionQuality, candidates: [cachedYt.url!] };
          });
          setCandidateIdx((prev) =>
            prev.trackId === trackId && prev.quality === motionQuality
              ? prev
              : { trackId, quality: motionQuality, idx: 0 },
          );
        });
      }

      // Parallel head-start for direct YouTube MV tracks: if Apple/Tidal haven't responded within 1.5s,
      // begin resolving the YouTube MV clip concurrently so users don't wait for two sequential timeouts.
      if (ytVideoId && eligibleYtMv) {
        parallelYtTimer = setTimeout(() => {
          if (!alive || officialResolved || showedCachedYt) return;
          void resolveYouTubeVideoCanvas({
            videoId: ytVideoId,
            title: trackTitle,
            artist: trackArtist,
            durationSec: trackDurationRef.current,
            quality: motionQuality,
          }).then((ytCanvas) => {
            if (!alive || officialResolved || !ytCanvas.found || !ytCanvas.url) return;
            setResolved((prev) => {
              if (prev?.trackId === trackId && prev.quality === motionQuality && prev.candidates.length > 0) {
                return prev;
              }
              showedCachedYt = true;
              return { trackId, quality: motionQuality, candidates: [ytCanvas.url!] };
            });
            setCandidateIdx((prev) =>
              prev.trackId === trackId && prev.quality === motionQuality
                ? prev
                : { trackId, quality: motionQuality, idx: 0 },
            );
          });
        }, 1500);
      }

      void lookupMotionArtwork(
        {
          id: trackId,
          title: trackTitle,
          artistName: trackArtist,
          album: trackAlbum,
        } as Track,
        motionQuality,
        preferPortrait,
      ).then(async (res) => {
        if (!alive) return;
        if (res.found && res.url) {
          const ordered = preferPortrait
            ? [res.portraitUrl, res.url, res.fallbackUrl]
            : [res.url, res.fallbackUrl, res.portraitUrl];
          const candidates = Array.from(
            new Set(ordered.filter((u): u is string => typeof u === "string" && u.trim().length > 0)),
          );
          if (candidates.length > 0) {
            officialResolved = true;
            if (parallelYtTimer) {
              clearTimeout(parallelYtTimer);
              parallelYtTimer = null;
            }
            setResolved({ trackId, quality: motionQuality, candidates });
            setCandidateIdx({ trackId, quality: motionQuality, idx: 0 });
            return;
          }
        }
        // Fallback: for YouTube MVs and cross-source tracks (SoundCloud/Spotify/Deezer/offline)
        // without Apple/Tidal official motion canvas, resolve & loop the 15-second MV clip.
        if (eligibleYtMv && !showedCachedYt) {
          const ytCanvas = await resolveYouTubeVideoCanvas({
            videoId: ytVideoId || "",
            title: trackTitle,
            artist: trackArtist,
            durationSec: trackDurationRef.current,
            quality: motionQuality,
          });
          if (!alive || officialResolved) return;
          if (ytCanvas.found && ytCanvas.url) {
            setResolved({ trackId, quality: motionQuality, candidates: [ytCanvas.url] });
            setCandidateIdx({ trackId, quality: motionQuality, idx: 0 });
          }
        }
      });
    }, 100);
    return () => {
      alive = false;
      clearTimeout(timer);
      if (parallelYtTimer) clearTimeout(parallelYtTimer);
    };
  }, [
    shouldLoad,
    trackId,
    trackTitle,
    trackArtist,
    trackAlbum,
    trackPageUrl,
    trackAudioUrl,
    trackSource,
    preferPortrait,
    motionQuality,
  ]);

  const activeCandidates =
    shouldLoad && resolved?.trackId === trackId && resolved.quality === motionQuality
      ? resolved.candidates
      : [];
  const activeIdx =
    candidateIdx.trackId === trackId && candidateIdx.quality === motionQuality
      ? candidateIdx.idx
      : 0;
  const videoUrl = activeCandidates[activeIdx] || "";
  const isVideoReady = Boolean(videoUrl && playingTrackId === trackId);

  useEffect(() => {
    ensureMutedAndPlay(videoRef.current, Boolean(videoUrl && shouldPlay));
  }, [shouldPlay, videoUrl]);

  // Explicitly tear down the hardware MediaCodec decoder whenever the clip URL changes or unmounts
  useEffect(() => {
    const el = videoRef.current;
    return () => {
      releaseVideoDecoder(el);
    };
  }, [trackId, videoUrl, shouldLoad]);

  // Remote stall watchdog: if a remote HTTPS canvas fails to reach ready state within 10s,
  // advance candidate or degrade gracefully to "low" quality once.
  useEffect(() => {
    if (!shouldLoad || !videoUrl || isVideoReady || isLoopbackCorsVideoUrl(videoUrl)) {
      return;
    }
    const timer = setTimeout(() => {
      if (activeTrackIdRef.current !== trackId || activeQualityRef.current !== motionQuality) return;
      if (activeIdx + 1 < activeCandidates.length) {
        setCandidateIdx({ trackId, quality: motionQuality, idx: activeIdx + 1 });
        return;
      }
      const lowKey = `${trackId}|${motionQuality}`;
      if (motionQuality !== "low" && !lowQualityFallbackRef.current.has(lowKey)) {
        lowQualityFallbackRef.current.add(lowKey);
        void lookupMotionArtwork(
          {
            id: trackId,
            title: trackTitle,
            artistName: trackArtist,
            album: trackAlbum,
          } as Track,
          "low",
          preferPortrait,
        ).then((lowRes) => {
          if (activeTrackIdRef.current !== trackId || activeQualityRef.current !== motionQuality) return;
          if (lowRes.found && lowRes.url) {
            const ordered = preferPortrait
              ? [lowRes.portraitUrl, lowRes.url, lowRes.fallbackUrl]
              : [lowRes.url, lowRes.fallbackUrl, lowRes.portraitUrl];
            const candidates = Array.from(
              new Set(ordered.filter((u): u is string => typeof u === "string" && u.trim().length > 0)),
            );
            if (candidates.length > 0) {
              setResolved({ trackId, quality: motionQuality, candidates });
              setCandidateIdx({ trackId, quality: motionQuality, idx: 0 });
              return;
            }
          }
          setFailedTrackId(trackId);
        });
      }
    }, 15_000);
    return () => {
      clearTimeout(timer);
    };
  }, [
    shouldLoad,
    videoUrl,
    isVideoReady,
    trackId,
    trackTitle,
    trackArtist,
    trackAlbum,
    motionQuality,
    preferPortrait,
    activeIdx,
    activeCandidates.length,
  ]);

  const markReadyIfRendering = useCallback(
    (el: HTMLVideoElement, allowSample = true) => {
      if (playingTrackId !== trackId && el.readyState >= 2 && el.videoWidth > 0 && (!shouldPlay || !el.paused)) {
        setPlayingTrackId(trackId);
      }
      if (allowSample && onPaletteExtracted && videoUrl && el.readyState >= 2 && el.videoWidth > 0) {
        const key = `${trackId}:${videoUrl}`;
        if (sampledPaletteKeyRef.current !== key) {
          const attempts =
            sampleAttemptsRef.current.key === key ? sampleAttemptsRef.current.count : 0;
          if (attempts < 3) {
            sampleAttemptsRef.current = { key, count: attempts + 1 };
            const sampled = extractPaletteFromVideo(el);
            if (sampled) {
              sampledPaletteKeyRef.current = key;
              onPaletteExtracted(trackId, sampled);
            }
          }
        }
      }
    },
    [onPaletteExtracted, playingTrackId, trackId, shouldPlay, videoUrl],
  );

  if (!shouldLoad || !videoUrl) {
    return null;
  }

  const isLoopbackVideo = isLoopbackCorsVideoUrl(videoUrl);

  return (
    <video
      ref={videoRef}
      key={`${trackId}:${videoUrl}`}
      src={videoUrl}
      crossOrigin={isLoopbackVideo ? "anonymous" : undefined}
      poster={TRANSPARENT_VIDEO_POSTER}
      autoPlay={shouldPlay}
      muted
      loop
      playsInline
      controls={false}
      disablePictureInPicture
      disableRemotePlayback
      preload="auto"
      aria-hidden="true"
      onLoadedData={(e) => {
        ensureMutedAndPlay(e.currentTarget, shouldPlay);
        markReadyIfRendering(e.currentTarget, !shouldPlay || e.currentTarget.currentTime > 0);
      }}
      onCanPlay={(e) => ensureMutedAndPlay(e.currentTarget, shouldPlay)}
      onCanPlayThrough={(e) => ensureMutedAndPlay(e.currentTarget, shouldPlay)}
      onPlaying={(e) => {
        setPlayingTrackId(trackId);
        markReadyIfRendering(e.currentTarget, true);
      }}
      onTimeUpdate={(e) => markReadyIfRendering(e.currentTarget, true)}
      onError={(e) => {
        // Ignore synthetic error events fired after releaseVideoDecoder removes the src attribute
        if (!e.currentTarget.getAttribute("src")) return;
        setPlayingTrackId("");
        const isYtCanvasUrl = videoUrl.includes("127.0.0.1") && videoUrl.includes("ytcanvas_");
        if (isYtCanvasUrl) {
          const urlIdMatch = /ytcanvas_(?:v\d+_(?:(?:bal|hi)_)?)?([a-zA-Z0-9_-]{11})\.mp4/.exec(videoUrl);
          const ytVideoId =
            extractYouTubeVideoIdForCanvas({
              id: trackId,
              pageUrl: trackPageUrl,
              audioUrl: trackAudioUrl,
            }) || urlIdMatch?.[1] || "";
          if (ytVideoId) {
            invalidateYouTubeVideoCanvasCache(ytVideoId);
            if (!ytRetriedRef.current.has(ytVideoId)) {
              ytRetriedRef.current.add(ytVideoId);
              void resolveYouTubeVideoCanvas({
                videoId: ytVideoId,
                title: trackTitle,
                artist: trackArtist,
                durationSec: trackDurationRef.current,
                quality: motionQuality,
                forceRefresh: true,
              }).then(async (retryRes) => {
                if (activeTrackIdRef.current !== trackId || activeQualityRef.current !== motionQuality) return;
                if (retryRes.found && retryRes.url) {
                  setResolved({ trackId, quality: motionQuality, candidates: [retryRes.url] });
                  setCandidateIdx({ trackId, quality: motionQuality, idx: 0 });
                  return;
                }
                if (motionQuality !== "low") {
                  const lowRes = await resolveYouTubeVideoCanvas({
                    videoId: ytVideoId,
                    title: trackTitle,
                    artist: trackArtist,
                    durationSec: trackDurationRef.current,
                    quality: "low",
                  });
                  if (activeTrackIdRef.current !== trackId || activeQualityRef.current !== motionQuality) return;
                  if (lowRes.found && lowRes.url) {
                    setResolved({ trackId, quality: motionQuality, candidates: [lowRes.url] });
                    setCandidateIdx({ trackId, quality: motionQuality, idx: 0 });
                    return;
                  }
                }
                setFailedTrackId(trackId);
              });
              return;
            }
          }
        }
        if (activeIdx + 1 < activeCandidates.length) {
          setCandidateIdx({ trackId, quality: motionQuality, idx: activeIdx + 1 });
          return;
        }
        // If Apple/Tidal/Community canvas failed at balanced/high quality, degrade gracefully to "low" once
        const lowKey = `${trackId}|${motionQuality}`;
        if (!isYtCanvasUrl && motionQuality !== "low" && !lowQualityFallbackRef.current.has(lowKey)) {
          lowQualityFallbackRef.current.add(lowKey);
          void lookupMotionArtwork(
            {
              id: trackId,
              title: trackTitle,
              artistName: trackArtist,
              album: trackAlbum,
            } as Track,
            "low",
            preferPortrait,
          ).then((lowRes) => {
            if (activeTrackIdRef.current !== trackId || activeQualityRef.current !== motionQuality) return;
            if (lowRes.found && lowRes.url) {
              const ordered = preferPortrait
                ? [lowRes.portraitUrl, lowRes.url, lowRes.fallbackUrl]
                : [lowRes.url, lowRes.fallbackUrl, lowRes.portraitUrl];
              const candidates = Array.from(
                new Set(ordered.filter((u): u is string => typeof u === "string" && u.trim().length > 0)),
              );
              if (candidates.length > 0) {
                setResolved({ trackId, quality: motionQuality, candidates });
                setCandidateIdx({ trackId, quality: motionQuality, idx: 0 });
                return;
              }
            }
            setFailedTrackId(trackId);
          });
          return;
        }
        // If Apple/Tidal/Community canvas failed to play, fall back to the YouTube Music Video clip once
        if (!isYtCanvasUrl && !ytFallbackTriedRef.current.has(trackId)) {
          const ytCandidate = {
            id: trackId,
            title: trackTitle,
            artistName: trackArtist,
            source: trackSource,
            pageUrl: trackPageUrl,
            audioUrl: trackAudioUrl,
          };
          const ytVideoId = extractYouTubeVideoIdForCanvas(ytCandidate);
          const canFallback = ytVideoId
            ? isLikelyYouTubeMusicVideo(ytCandidate)
            : canLookupCrossSourceYouTubeCanvas(ytCandidate);
          if (canFallback) {
            ytFallbackTriedRef.current.add(trackId);
            void resolveYouTubeVideoCanvas({
              videoId: ytVideoId || "",
              title: trackTitle,
              artist: trackArtist,
              durationSec: trackDurationRef.current,
              quality: motionQuality,
            }).then((fallbackRes) => {
              if (activeTrackIdRef.current !== trackId || activeQualityRef.current !== motionQuality) return;
              if (fallbackRes.found && fallbackRes.url) {
                setResolved({ trackId, quality: motionQuality, candidates: [fallbackRes.url] });
                setCandidateIdx({ trackId, quality: motionQuality, idx: 0 });
              } else {
                setFailedTrackId(trackId);
              }
            });
            return;
          }
        }
        setFailedTrackId(trackId);
      }}
      className={`pointer-events-none absolute inset-0 z-[2] h-full w-full object-cover transition-opacity duration-500 ${
        isVideoReady ? "opacity-100" : "opacity-0"
      } ${className}`}
    />
  );
});

interface ArtistMotionHeaderOverlayProps {
  artistName: string | null;
  active: boolean;
  className?: string;
}

/**
 * Renders an animated editorial artist hero video when available on Apple Music,
 * fading in cleanly over the static artist portrait and pausing on hide/background.
 */
export const ArtistMotionHeaderOverlay = memo(function ArtistMotionHeaderOverlay({
  artistName,
  active,
  className = "",
}: ArtistMotionHeaderOverlayProps) {
  const motionArtworkEnabled = useMotionArtworkEnabled();
  const dataSaverEnabled = useDataSaverEnabled();
  const enabled = motionArtworkEnabled && !dataSaverEnabled;
  const [inForeground, setInForeground] = useState<boolean>(() => isAppInForeground());
  const [resolved, setResolved] = useState<{ artistKey: string; url: string } | null>(null);
  const [playingArtistKey, setPlayingArtistKey] = useState<string>("");
  const [failedArtistKey, setFailedArtistKey] = useState<string>("");
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const onVisibility = () => {
      setInForeground(!document.hidden && isAppInForeground());
    };
    document.addEventListener("visibilitychange", onVisibility);
    const unsub = subscribeToAppState((fg) => setInForeground(fg && !document.hidden));
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      unsub();
    };
  }, []);

  const artistKey = (artistName || "").trim().toLowerCase();
  const shouldShow = Boolean(artistKey && active && enabled && inForeground && failedArtistKey !== artistKey);

  useEffect(() => {
    if (!shouldShow) {
      setPlayingArtistKey("");
    }
  }, [shouldShow]);

  useEffect(() => {
    if (!shouldShow || !artistName) return;
    let alive = true;
    const timer = setTimeout(() => {
      void lookupArtistMotionArtwork(artistName).then((res) => {
        if (!alive) return;
        if (res.found && res.url) {
          setResolved({ artistKey, url: res.url });
        }
      });
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [shouldShow, artistName, artistKey]);

  const videoUrl = shouldShow && resolved?.artistKey === artistKey ? resolved.url : "";
  const isVideoReady = Boolean(videoUrl && playingArtistKey === artistKey);

  useEffect(() => {
    ensureMutedAndPlay(videoRef.current, Boolean(videoUrl && shouldShow));
  }, [shouldShow, videoUrl]);

  useEffect(() => {
    const el = videoRef.current;
    return () => {
      releaseVideoDecoder(el);
    };
  }, [artistKey, videoUrl, shouldShow]);

  const markReadyIfRendering = useCallback(
    (el: HTMLVideoElement) => {
      if (playingArtistKey !== artistKey && el.videoWidth > 0 && el.currentTime > 0) {
        setPlayingArtistKey(artistKey);
      }
    },
    [playingArtistKey, artistKey],
  );

  if (!shouldShow || !videoUrl) {
    return null;
  }

  return (
    <video
      ref={videoRef}
      key={`${artistKey}:${videoUrl}`}
      src={videoUrl}
      poster={TRANSPARENT_VIDEO_POSTER}
      autoPlay
      muted
      loop
      playsInline
      controls={false}
      disablePictureInPicture
      disableRemotePlayback
      preload="auto"
      aria-hidden="true"
      onLoadedData={(e) => ensureMutedAndPlay(e.currentTarget, shouldShow)}
      onCanPlay={(e) => ensureMutedAndPlay(e.currentTarget, shouldShow)}
      onPlaying={() => setPlayingArtistKey(artistKey)}
      onTimeUpdate={(e) => markReadyIfRendering(e.currentTarget)}
      onError={() => {
        setFailedArtistKey(artistKey);
        setPlayingArtistKey("");
      }}
      className={`pointer-events-none absolute inset-0 z-[2] h-full w-full object-cover object-top transition-opacity duration-700 ${
        isVideoReady ? "opacity-100" : "opacity-0"
      } ${className}`}
    />
  );
});
