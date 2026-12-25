"use client";

import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { PauseIcon, PlayIcon, TrashIcon } from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { useOptionalPlayer } from "@/context/PlayerContext";
import { formatDuration } from "@/lib/lrc";
import { areTracksSameIdentity } from "@/lib/trackIdentity";
import { OptimizedTrackImage } from "./OptimizedTrackImage";
import { SwipeToQueueRow } from "./SwipeToQueueRow";
import type { Track } from "@/lib/types";

interface VirtualizedTrackTableProps {
  tracks: Track[];
  currentTrack?: Track | null;
  currentTrackId?: string | null;
  isPlaying?: boolean;
  isOwner?: boolean;
  onPlayTrack: (track: Track, allTracks: Track[]) => void;
  onRemoveTrack?: (trackId: string) => void;
  rowHeight?: number;
  overscan?: number;
  threshold?: number;
}

export const VirtualizedTrackTable = memo(function VirtualizedTrackTable({
  tracks,
  currentTrack,
  currentTrackId,
  isPlaying = false,
  isOwner = false,
  onPlayTrack,
  onRemoveTrack,
  rowHeight = 60,
  overscan = 8,
  threshold = 15,
}: VirtualizedTrackTableProps) {
  const { t, pickText } = useI18n();
  const playerCtx = useOptionalPlayer();
  const containerRef = useRef<HTMLDivElement>(null);
  const containerTopRef = useRef(0);
  const viewportHeightRef = useRef(typeof window !== "undefined" ? window.innerHeight || 600 : 600);
  const [range, setRange] = useState<{ startIdx: number; endIdx: number }>(() => ({
    startIdx: 0,
    endIdx: Math.min(
      tracks.length,
      Math.ceil((typeof window !== "undefined" ? window.innerHeight || 600 : 600) / rowHeight) + overscan * 2 + 4,
    ),
  }));

  const computeAndCommitRange = useCallback(
    (scrollY: number) => {
      const topOffset = Math.max(0, scrollY - containerTopRef.current);
      const rawStartIdx = Math.floor(topOffset / rowHeight) - overscan;
      const quantizedStart = Math.floor(Math.max(0, rawStartIdx) / 4) * 4;
      const startIdx = Math.min(tracks.length, quantizedStart);
      const visibleCount = Math.ceil(viewportHeightRef.current / rowHeight) + overscan * 2 + 4;
      const endIdx = Math.min(tracks.length, startIdx + visibleCount);
      setRange((prev) =>
        prev.startIdx === startIdx && prev.endIdx === endIdx
          ? prev
          : { startIdx, endIdx },
      );
    },
    [tracks.length, rowHeight, overscan],
  );

  const updateViewportHeight = useCallback(() => {
    if (typeof window !== "undefined") {
      viewportHeightRef.current = window.innerHeight || 600;
      if (containerRef.current) {
        containerTopRef.current = containerRef.current.getBoundingClientRect().top + window.scrollY;
      }
      computeAndCommitRange(window.scrollY || 0);
    }
  }, [computeAndCommitRange]);

  useEffect(() => {
    updateViewportHeight();
    window.addEventListener("resize", updateViewportHeight, { passive: true });
    return () => window.removeEventListener("resize", updateViewportHeight);
  }, [updateViewportHeight]);

  useEffect(() => {
    if (tracks.length <= threshold || typeof window === "undefined") return;

    const refreshTop = () => {
      const el = containerRef.current;
      if (el) {
        containerTopRef.current = el.getBoundingClientRect().top + window.scrollY;
      }
      computeAndCommitRange(window.scrollY || 0);
    };

    refreshTop();

    let resizeObs: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined" && containerRef.current?.parentElement) {
      resizeObs = new ResizeObserver(refreshTop);
      resizeObs.observe(containerRef.current.parentElement);
    }

    let rafId: number | null = null;
    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const scrollY = window.scrollY || 0;
        React.startTransition(() => {
          computeAndCommitRange(scrollY);
        });
      });
    };

    window.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      window.removeEventListener("scroll", onScroll);
      resizeObs?.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [tracks.length, threshold, computeAndCommitRange]);

  const renderRow = (tr: Track, index: number) => {
    const active = currentTrack
      ? areTracksSameIdentity(tr, currentTrack)
      : Boolean(currentTrackId && (currentTrackId === tr.id || areTracksSameIdentity(tr, { id: currentTrackId })));
    const isPlayingNow = active && isPlaying;

    const rowNode = (
      <div
        key={tr.id}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onPlayTrack(tr, tracks);
          }
        }}
        className={`group flex items-center justify-between gap-3 p-2.5 sm:px-4 sm:py-3 rounded-2xl transition-all duration-200 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sf-accent)] ${
          active
            ? "bg-indigo-500/15 dark:bg-indigo-500/20 shadow-sm"
            : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
        }`}
        style={{ height: rowHeight }}
        onClick={() => onPlayTrack(tr, tracks)}
      >
        <div className="flex items-center gap-3.5 min-w-0 flex-1">
          <span className="w-6 text-center text-xs font-mono opacity-50 shrink-0">
            {isPlayingNow ? (
              <span className="inline-block h-3 w-3 rounded-full bg-indigo-500 animate-pulse" />
            ) : (
              index + 1
            )}
          </span>

          <div className="relative h-11 w-11 rounded-xl overflow-hidden shrink-0 shadow-sm">
            <OptimizedTrackImage
              src={tr.coverUrl}
              alt={pickText(tr.title, tr.titleFa)}
              accentColor={tr.accentColor}
              pageUrl={tr.pageUrl}
              trackId={tr.id}
              trackTitle={tr.title}
              artistName={tr.artistName}
              audioUri={tr.audioUrl}
              priority
              size="thumb"
            />
            <span className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
              {isPlayingNow ? (
                <PauseIcon size={16} weight="fill" className="text-white" aria-hidden="true" />
              ) : (
                <PlayIcon size={16} weight="fill" className="text-white" aria-hidden="true" />
              )}
            </span>
          </div>

          <div className="min-w-0 flex-1">
            <span
              className={`block font-bold text-sm truncate ${
                active ? "text-indigo-600 dark:text-indigo-400" : ""
              }`}
            >
              {pickText(tr.title, tr.titleFa)}
            </span>
            <span className="block text-xs opacity-70 truncate">
              {pickText(tr.artistName, tr.artistNameFa)}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-4 sm:gap-8 shrink-0">
          <span className="hidden sm:block w-24 text-xs opacity-70 truncate">
            {pickText(tr.album, tr.albumFa)}
          </span>
          <span className="w-14 sm:w-16 text-end text-xs font-mono tabular-nums opacity-70" dir="ltr">
            {formatDuration(tr.durationSec)}
          </span>
          {isOwner && onRemoveTrack && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRemoveTrack(tr.id);
              }}
              aria-label={`${t("removeFromPlaylist")}: ${pickText(tr.title, tr.titleFa)}`}
              className="inline-flex h-10 w-10 min-h-[40px] min-w-[40px] items-center justify-center rounded-full text-rose-500 hover:bg-rose-500/15 cursor-pointer shrink-0 transition-colors"
            >
              <TrashIcon size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    );
    if (playerCtx) {
      return (
        <SwipeToQueueRow
          key={tr.id}
          track={tr}
          onPlayNext={playerCtx.playNextInQueue}
          onAddToQueue={playerCtx.addToQueue}
        >
          {rowNode}
        </SwipeToQueueRow>
      );
    }
    return rowNode;
  };

  // Direct render for small playlists
  if (tracks.length <= threshold) {
    return (
      <div ref={containerRef} className="space-y-1">
        {tracks.map((tr, index) => renderRow(tr, index))}
      </div>
    );
  }

  const totalHeight = tracks.length * rowHeight;
  const startIdx = Math.min(tracks.length, Math.max(0, range.startIdx));
  const endIdx = Math.min(tracks.length, Math.max(startIdx, range.endIdx));

  const visibleTracks = tracks.slice(startIdx, endIdx);
  const offsetY = Math.min(totalHeight, startIdx * rowHeight);

  return (
    <div
      ref={containerRef}
      className="relative w-full overflow-hidden"
      style={{ height: totalHeight, contain: "layout style" }}
    >
      <div
        className="absolute inset-x-0 top-0 space-y-1 will-change-transform"
        style={{ transform: `translate3d(0, ${offsetY}px, 0)` }}
      >
        {visibleTracks.map((tr, i) => renderRow(tr, startIdx + i))}
      </div>
    </div>
  );
});
