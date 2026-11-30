"use client";

import React, { memo, useEffect, useRef, useState } from "react";
import { isAppInForeground, subscribeToAppState } from "@/lib/androidBridge";
import { lookupMotionArtwork, useMotionArtworkEnabled } from "@/lib/motionArtwork";
import type { Track } from "@/lib/types";

interface MotionCoverOverlayProps {
  track: Track | null;
  active: boolean;
  className?: string;
}

/**
 * Renders looping animated album/track cover video over the static cover artwork
 * strictly inside the expanded player while active & in foreground.
 * Starts transparent and fades in only once frames begin rendering (`onPlaying`),
 * pausing/unloading immediately when closed, paused, hidden, or errored.
 */
export const MotionCoverOverlay = memo(function MotionCoverOverlay({
  track,
  active,
  className = "",
}: MotionCoverOverlayProps) {
  const enabled = useMotionArtworkEnabled();
  const [inForeground, setInForeground] = useState<boolean>(() => isAppInForeground());
  const [resolved, setResolved] = useState<{ trackId: string; url: string } | null>(null);
  const [playingTrackId, setPlayingTrackId] = useState<string>("");
  const [failedTrackId, setFailedTrackId] = useState<string>("");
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

  const trackId = track?.id || "";
  const shouldShow = Boolean(track && trackId && active && enabled && inForeground && failedTrackId !== trackId);

  useEffect(() => {
    if (!shouldShow || !track) return;
    let alive = true;
    const timer = setTimeout(() => {
      void lookupMotionArtwork(track).then((res) => {
        if (!alive) return;
        if (res.found && res.url) {
          setResolved({ trackId: track.id, url: res.url });
        }
      });
    }, 180);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [shouldShow, track]);

  const videoUrl = shouldShow && resolved?.trackId === trackId ? resolved.url : "";
  const isVideoReady = Boolean(videoUrl && playingTrackId === trackId);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (!shouldShow || !videoUrl) {
      try {
        el.pause();
      } catch {}
    } else {
      void el.play().catch(() => {});
    }
  }, [shouldShow, videoUrl]);

  if (!shouldShow || !videoUrl) {
    return null;
  }

  return (
    <video
      ref={videoRef}
      key={`${trackId}:${videoUrl}`}
      src={videoUrl}
      autoPlay
      muted
      loop
      playsInline
      preload="metadata"
      aria-hidden="true"
      onPlaying={() => setPlayingTrackId(trackId)}
      onError={() => {
        setFailedTrackId(trackId);
        setPlayingTrackId("");
      }}
      className={`pointer-events-none absolute inset-0 z-[1] h-full w-full object-cover transition-opacity duration-500 ${
        isVideoReady ? "opacity-100" : "opacity-0"
      } ${className}`}
    />
  );
});
