"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

interface VirtualizedRowListProps<T> {
  items: T[];
  rowHeight: number;
  overscan?: number;
  threshold?: number;
  className?: string;
  innerClassName?: string;
  getKey: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => React.ReactNode;
}

/**
 * Bidirectional viewport-windowed list renderer for high-FPS Android WebView scrolling.
 * Mounts ONLY items visible inside the current viewport (+ overscan) and unmounts
 * items scrolled out of view both above AND below the viewport, using GPU translate3d.
 */
export function VirtualizedRowList<T>({
  items,
  rowHeight,
  overscan = 4,
  threshold = 18,
  className = "",
  innerClassName = "",
  getKey,
  renderItem,
}: VirtualizedRowListProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window !== "undefined" ? window.innerHeight || 800 : 800,
  );

  const updateViewport = useCallback(() => {
    if (typeof window === "undefined") return;
    setViewportHeight(window.innerHeight || 800);
  }, []);

  useEffect(() => {
    window.addEventListener("resize", updateViewport, { passive: true });
    return () => window.removeEventListener("resize", updateViewport);
  }, [updateViewport]);

  useEffect(() => {
    if (items.length <= threshold || typeof window === "undefined") return;

    let rafId: number | null = null;
    let lastReported = -1;
    const minDelta = Math.max(24, Math.floor(rowHeight * 0.5));

    const measure = () => {
      rafId = null;
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const topOffset = Math.max(0, -rect.top);
      if (lastReported < 0 || Math.abs(topOffset - lastReported) >= minDelta) {
        lastReported = topOffset;
        setScrollOffset(topOffset);
      }
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(measure);
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    rafId = window.requestAnimationFrame(measure);

    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [items.length, threshold, rowHeight]);

  if (items.length <= threshold) {
    return (
      <div ref={containerRef} className={className}>
        <div className={innerClassName}>
          {items.map((item, idx) => (
            <React.Fragment key={getKey(item, idx)}>{renderItem(item, idx)}</React.Fragment>
          ))}
        </div>
      </div>
    );
  }

  const totalHeight = items.length * rowHeight;
  const rawStart = Math.floor(scrollOffset / rowHeight) - overscan;
  const startIdx = Math.min(items.length, Math.max(0, rawStart));
  const visibleCount = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
  const endIdx = Math.min(items.length, startIdx + visibleCount);
  const offsetY = startIdx * rowHeight;

  const visibleSlice = items.slice(startIdx, endIdx);

  return (
    <div
      ref={containerRef}
      className={`relative overflow-hidden ${className}`}
      style={{ height: totalHeight, contain: "layout style" }}
    >
      <div
        className={`absolute inset-x-0 top-0 will-change-transform ${innerClassName}`}
        style={{ transform: `translate3d(0, ${offsetY}px, 0)` }}
      >
        {visibleSlice.map((item, i) => {
          const realIndex = startIdx + i;
          return (
            <div
              key={getKey(item, realIndex)}
              style={{ height: rowHeight, contain: "layout style paint" }}
            >
              {renderItem(item, realIndex)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
