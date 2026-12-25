"use client";

import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { TrackCard } from "./TrackCard";
import type { Playlist, Track } from "@/lib/types";

interface VirtualizedTrackGridProps {
  tracks: Track[];
  queue?: Track[];
  playlists?: Playlist[];
  onTrackUpdated?: (track: Track) => void;
  className?: string;
  estimatedRowHeight?: number;
  overscanRows?: number;
  threshold?: number; // Minimum number of items before windowing engages (default: 12)
  autoExpand?: boolean;
}

export const VirtualizedTrackGrid = memo(function VirtualizedTrackGrid({
  tracks,
  queue,
  playlists = [],
  onTrackUpdated,
  className = "",
  estimatedRowHeight = 350,
  overscanRows = 5,
  threshold = 12,
  autoExpand = false,
}: VirtualizedTrackGridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const containerTopRef = useRef(0);
  const viewportHeightRef = useRef(800);
  const rowHeightRef = useRef(estimatedRowHeight);
  const [rowHeight, setRowHeight] = useState(estimatedRowHeight);
  const [itemsPerRow, setItemsPerRow] = useState(2);
  const itemsPerRowRef = useRef(2);
  const totalRows = Math.ceil(tracks.length / Math.max(1, itemsPerRow));
  const [range, setRange] = useState<{ startRow: number; endRow: number }>(() => ({
    startRow: 0,
    endRow: Math.min(Math.ceil(tracks.length / 2), Math.ceil(800 / estimatedRowHeight) + overscanRows * 2),
  }));

  const computeAndCommitRange = useCallback(
    (scrollY: number) => {
      const cols = Math.max(1, itemsPerRowRef.current);
      const effectiveRowHeight = Math.max(160, rowHeightRef.current);
      const rowsTotal = Math.ceil(tracks.length / cols);
      const topOffset = Math.max(0, scrollY - containerTopRef.current);
      const rawStartRow = Math.floor(topOffset / effectiveRowHeight) - overscanRows;
      const quantizedStart = Math.floor(Math.max(0, rawStartRow) / 2) * 2;
      const startRow = Math.min(rowsTotal, quantizedStart);
      const visibleRowCount = Math.ceil(viewportHeightRef.current / effectiveRowHeight) + overscanRows * 2 + 2;
      const endRow = Math.min(rowsTotal, startRow + visibleRowCount);
      setRange((prev) =>
        prev.startRow === startRow && prev.endRow === endRow
          ? prev
          : { startRow, endRow },
      );
    },
    [tracks.length, overscanRows],
  );

  // Responsive column determination based on container width or window
  const updateLayoutMetrics = useCallback(() => {
    if (typeof window === "undefined") return;
    const width = containerRef.current?.offsetWidth || window.innerWidth;
    let cols = 2;
    if (width >= 1280) {
      cols = 4;
    } else if (width >= 768) {
      cols = 3;
    }
    itemsPerRowRef.current = cols;
    setItemsPerRow(cols);
    viewportHeightRef.current = window.innerHeight || 800;

    let nextRowHeight =
      cols === 2 && width < 640
        ? Math.min(estimatedRowHeight, Math.max(190, Math.round((width - 10) / 2 + 94)))
        : estimatedRowHeight;
    const firstCard = containerRef.current?.querySelector(".sf-lg-track-grid-item") as HTMLElement | null;
    if (firstCard) {
      const measured = Math.round(firstCard.getBoundingClientRect().height + (width < 640 ? 10 : 16));
      if (measured >= 160 && measured <= 500) {
        nextRowHeight = measured;
      }
    }
    if (rowHeightRef.current !== nextRowHeight) {
      rowHeightRef.current = nextRowHeight;
      setRowHeight(nextRowHeight);
    }

    if (containerRef.current) {
      containerTopRef.current = containerRef.current.getBoundingClientRect().top + window.scrollY;
    }
    computeAndCommitRange(window.scrollY || 0);
  }, [computeAndCommitRange, estimatedRowHeight]);

  useEffect(() => {
    updateLayoutMetrics();
    window.addEventListener("resize", updateLayoutMetrics, { passive: true });
    return () => window.removeEventListener("resize", updateLayoutMetrics);
  }, [updateLayoutMetrics]);

  // Cache container top off the scroll path and quantize window updates via startTransition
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

  // If dataset is within native threshold, render directly without windowing overhead
  if (tracks.length <= threshold) {
    return (
      <div
        ref={containerRef}
        className={`grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2.5 sm:gap-4 ${className}`}
      >
        {tracks.map((track, idx) => (
          <div key={track.id} className="sf-lg-track-grid-item min-w-0">
            <TrackCard
              track={track}
              queue={queue || tracks}
              playlists={playlists}
              priorityImage={idx < 4}
              onTrackUpdated={onTrackUpdated}
              autoExpand={autoExpand}
            />
          </div>
        ))}
      </div>
    );
  }

  const totalHeight = totalRows * rowHeight;
  const startRow = Math.min(totalRows, Math.max(0, range.startRow));
  const endRow = Math.min(totalRows, Math.max(startRow, range.endRow));

  const startIndex = Math.min(tracks.length, startRow * itemsPerRow);
  const endIndex = Math.min(tracks.length, endRow * itemsPerRow);

  const visibleTracks = tracks.slice(startIndex, endIndex);

  const topSpacerHeight = Math.min(totalHeight, startRow * rowHeight);
  const bottomSpacerHeight = Math.max(0, (totalRows - endRow) * rowHeight);

  return (
    <div ref={containerRef} className="relative w-full" style={{ minHeight: totalHeight }}>
      {/* Top Spacer */}
      {topSpacerHeight > 0 && <div style={{ height: topSpacerHeight }} aria-hidden="true" />}

      {/* Visible Windowed Items Grid */}
      <div className={`grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2.5 sm:gap-4 ${className}`}>
        {visibleTracks.map((track, index) => {
          const globalIndex = startIndex + index;
          return (
            <div key={track.id} className="sf-lg-track-grid-item min-w-0">
              <TrackCard
                track={track}
                queue={queue || tracks}
                playlists={playlists}
                priorityImage={globalIndex < 4}
                onTrackUpdated={onTrackUpdated}
                autoExpand={autoExpand}
              />
            </div>
          );
        })}
      </div>

      {/* Bottom Spacer */}
      {bottomSpacerHeight > 0 && <div style={{ height: bottomSpacerHeight }} aria-hidden="true" />}
    </div>
  );
});
