"use client";

import React, { useCallback, useRef, useState } from "react";
import { ListPlusIcon, QueueIcon } from "@phosphor-icons/react";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { useI18n } from "@/context/I18nContext";
import type { Track } from "@/lib/types";

interface SwipeToQueueRowProps {
  track: Track;
  onPlayNext: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  className?: string;
  children: React.ReactNode;
}

const SWIPE_THRESHOLD_PX = 62;
const MAX_PULL_PX = 96;

/**
 * Wraps a horizontal track row so swiping right queues the track to Play Next
 * and swiping left appends it to the end of the queue without interfering with vertical scroll.
 */
export function SwipeToQueueRow({
  track,
  onPlayNext,
  onAddToQueue,
  className = "",
  children,
}: SwipeToQueueRowProps) {
  const { pickText } = useI18n();
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const stateRef = useRef({
    startX: 0,
    startY: 0,
    lockedHorizontal: false,
    aborted: false,
    hapticFired: false,
    lastDeltaX: 0,
  });

  const handleTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    stateRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      lockedHorizontal: false,
      aborted: false,
      hapticFired: false,
      lastDeltaX: 0,
    };
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const st = stateRef.current;
    if (st.aborted || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - st.startX;
    const dy = t.clientY - st.startY;

    if (!st.lockedHorizontal) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx) * 0.9) {
        st.aborted = true;
        return;
      }
      if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.65) {
        st.lockedHorizontal = true;
        setIsDragging(true);
      } else {
        return;
      }
    }

    const sign = Math.sign(dx);
    const abs = Math.abs(dx);
    const damped = Math.min(MAX_PULL_PX, abs * 0.65);
    const nextOffset = sign * damped;
    st.lastDeltaX = nextOffset;
    setOffsetX(nextOffset);

    if (!st.hapticFired && damped >= SWIPE_THRESHOLD_PX) {
      st.hapticFired = true;
      void triggerHapticFeedback("selection");
    } else if (st.hapticFired && damped < SWIPE_THRESHOLD_PX - 8) {
      st.hapticFired = false;
    }
  }, []);

  const finishSwipe = useCallback(() => {
    const st = stateRef.current;
    const finalX = st.lastDeltaX;
    const wasLocked = st.lockedHorizontal;
    st.lockedHorizontal = false;
    st.aborted = false;
    st.hapticFired = false;
    st.lastDeltaX = 0;
    setIsDragging(false);
    setOffsetX(0);

    if (!wasLocked) return;
    if (finalX >= SWIPE_THRESHOLD_PX) {
      void triggerHapticFeedback("medium");
      onPlayNext(track);
    } else if (finalX <= -SWIPE_THRESHOLD_PX) {
      void triggerHapticFeedback("medium");
      onAddToQueue(track);
    }
  }, [onAddToQueue, onPlayNext, track]);

  const absOffset = Math.abs(offsetX);
  const showPlayNext = offsetX > 8;
  const showAddQueue = offsetX < -8;
  const ready = absOffset >= SWIPE_THRESHOLD_PX;

  return (
    <div
      className={`relative overflow-hidden rounded-2xl ${className}`}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={finishSwipe}
      onTouchCancel={finishSwipe}
    >
      {/* Underlying reveal layer shown only while swiping */}
      {absOffset > 2 && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 flex items-center px-4 text-xs font-bold text-white transition-colors duration-150 ${
            showPlayNext
              ? `justify-start ${ready ? "bg-indigo-600" : "bg-indigo-500/80"}`
              : `justify-end ${ready ? "bg-emerald-600" : "bg-emerald-500/80"}`
          }`}
        >
          {showPlayNext && (
            <span className="inline-flex items-center gap-1.5">
              <QueueIcon size={18} weight="fill" />
              <span>{pickText("Play Next", "پخش بعدی")}</span>
            </span>
          )}
          {showAddQueue && (
            <span className="inline-flex items-center gap-1.5">
              <span>{pickText("Add to Queue", "افزودن به صف")}</span>
              <ListPlusIcon size={18} weight="fill" />
            </span>
          )}
        </div>
      )}

      <div
        style={{
          transform: offsetX !== 0 ? `translate3d(${offsetX}px, 0, 0)` : undefined,
          transition: isDragging ? "none" : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
          willChange: isDragging ? "transform" : undefined,
        }}
      >
        {children}
      </div>
    </div>
  );
}
