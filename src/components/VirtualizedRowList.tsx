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
  overscan = 8,
  threshold = 18,
  className = "",
  innerClassName = "",
  getKey,
  renderItem,
}: VirtualizedRowListProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const containerTopRef = useRef(0);
  const viewportHeightRef = useRef(typeof window !== "undefined" ? window.innerHeight || 800 : 800);
  const [range, setRange] = useState<{ startIdx: number; endIdx: number }>(() => ({
    startIdx: 0,
    endIdx: Math.min(
      items.length,
      Math.ceil((typeof window !== "undefined" ? window.innerHeight || 800 : 800) / rowHeight) + overscan * 2 + 4,
    ),
  }));

  const computeAndCommitRange = useCallback(
    (scrollY: number) => {
      const topOffset = Math.max(0, scrollY - containerTopRef.current);
      const rawStart = Math.floor(topOffset / rowHeight) - overscan;
      const quantizedStart = Math.floor(Math.max(0, rawStart) / 4) * 4;
      const startIdx = Math.min(items.length, quantizedStart);
      const visibleCount = Math.ceil(viewportHeightRef.current / rowHeight) + overscan * 2 + 4;
      const endIdx = Math.min(items.length, startIdx + visibleCount);
      setRange((prev) =>
        prev.startIdx === startIdx && prev.endIdx === endIdx
          ? prev
          : { startIdx, endIdx },
      );
    },
    [items.length, rowHeight, overscan],
  );

  const updateViewport = useCallback(() => {
    if (typeof window === "undefined") return;
    viewportHeightRef.current = window.innerHeight || 800;
    if (containerRef.current) {
      containerTopRef.current = containerRef.current.getBoundingClientRect().top + window.scrollY;
    }
    computeAndCommitRange(window.scrollY || 0);
  }, [computeAndCommitRange]);

  useEffect(() => {
    window.addEventListener("resize", updateViewport, { passive: true });
    return () => window.removeEventListener("resize", updateViewport);
  }, [updateViewport]);

  useEffect(() => {
    if (items.length <= threshold || typeof window === "undefined") return;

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
  }, [items.length, threshold, computeAndCommitRange]);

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
  const startIdx = Math.min(items.length, Math.max(0, range.startIdx));
  const endIdx = Math.min(items.length, Math.max(startIdx, range.endIdx));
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
