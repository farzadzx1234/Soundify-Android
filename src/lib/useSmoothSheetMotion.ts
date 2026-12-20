"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { rubberBand } from "@/liquidglass/motion";

/**
 * Unified 60/120fps Bottom Sheet Physics & Timing Constants.
 * Weighted, unhurried iOS-grade curves with a brief paint-settle delay so Frame 0
 * mount/layout completes before GPU motion begins (zero frame drops or "snap open").
 */
export const SHEET_OPEN_DELAY_MS = 28;
export const SHEET_OPEN_DURATION_MS = 460;
export const SHEET_CLOSE_DURATION_MS = 350;
export const SHEET_BACKDROP_OPEN_MS = 340;
export const SHEET_BACKDROP_CLOSE_MS = 320;
export const SHEET_SNAPBACK_DURATION_MS = 400;

export const SHEET_OPEN_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
export const SHEET_CLOSE_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
export const SHEET_BACKDROP_EASING = "cubic-bezier(0.23, 1, 0.32, 1)";

const VELOCITY_WINDOW_MS = 55;
const DISMISS_DISTANCE_PX = 88;
const DISMISS_FLICK_MIN_PX = 26;
const DISMISS_FLICK_VELOCITY = 0.42; // px/ms

export interface UseSmoothSheetMotionOptions {
  isOpen: boolean;
  canDismiss?: boolean;
  onDismissComplete: () => void;
  scrollSelector?: string;
  mobileBreakpointPx?: number;
  dialogRef?: React.RefObject<HTMLDialogElement | null>;
}

export interface SheetCloseOptions {
  startDy?: number;
  velocityPxPerMs?: number;
}

export interface UseSmoothSheetMotionResult {
  sheetRef: React.RefObject<HTMLDivElement | null>;
  backdropRef: React.RefObject<HTMLDivElement | null>;
  isClosing: boolean;
  requestClose: (afterClose?: () => void, opts?: SheetCloseOptions) => void;
  dragHandlers: {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => void;
  };
}

interface VelocitySample {
  y: number;
  t: number;
}

interface DragState {
  pointerId: number;
  startY: number;
  active: boolean;
  samples: VelocitySample[];
  pendingRawDy: number;
  rafId: number | null;
}

function getPrefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function computeRecentVelocity(samples: VelocitySample[]): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  const cutoff = last.t - VELOCITY_WINDOW_MS;
  let first = samples[0];
  for (let i = samples.length - 1; i >= 0; i--) {
    if (samples[i].t <= cutoff) {
      first = samples[i];
      break;
    }
    first = samples[i];
  }
  const dt = last.t - first.t;
  if (dt < 8) return 0;
  return (last.y - first.y) / dt;
}

export function useSmoothSheetMotion({
  isOpen,
  canDismiss = true,
  onDismissComplete,
  scrollSelector,
  mobileBreakpointPx = 640,
  dialogRef,
}: UseSmoothSheetMotionOptions): UseSmoothSheetMotionResult {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const isClosingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const enterDelayTimerRef = useRef<number | null>(null);
  const enterSettleTimerRef = useRef<number | null>(null);
  const raf1Ref = useRef<number | null>(null);
  const raf2Ref = useRef<number | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const [isClosing, setIsClosing] = useState(false);

  const onDismissRef = useRef(onDismissComplete);
  useEffect(() => {
    onDismissRef.current = onDismissComplete;
  }, [onDismissComplete]);

  const canDismissRef = useRef(canDismiss);
  useEffect(() => {
    canDismissRef.current = canDismiss;
  }, [canDismiss]);

  const isMobileViewport = useCallback(
    () => typeof window !== "undefined" && window.innerWidth < mobileBreakpointPx,
    [mobileBreakpointPx],
  );

  const clearScheduledWork = useCallback(() => {
    if (raf1Ref.current !== null) {
      window.cancelAnimationFrame(raf1Ref.current);
      raf1Ref.current = null;
    }
    if (raf2Ref.current !== null) {
      window.cancelAnimationFrame(raf2Ref.current);
      raf2Ref.current = null;
    }
    if (enterDelayTimerRef.current !== null) {
      window.clearTimeout(enterDelayTimerRef.current);
      enterDelayTimerRef.current = null;
    }
    if (enterSettleTimerRef.current !== null) {
      window.clearTimeout(enterSettleTimerRef.current);
      enterSettleTimerRef.current = null;
    }
    if (dragRef.current?.rafId !== null && dragRef.current?.rafId !== undefined) {
      window.cancelAnimationFrame(dragRef.current.rafId);
      dragRef.current.rafId = null;
    }
  }, []);

  // Zero-drop entrance: position offscreen synchronously before first paint, then
  // wait for double-rAF + SHEET_OPEN_DELAY_MS so mount/layout settles before gliding in.
  useLayoutEffect(() => {
    if (!isOpen) return;

    clearScheduledWork();
    isClosingRef.current = false;

    const sheet = sheetRef.current;
    const backdrop = backdropRef.current;
    const reduced = getPrefersReducedMotion();
    const mobile = isMobileViewport();

    if (sheet) {
      sheet.dataset.sheetMoving = "true";
      sheet.style.animation = "none";
      sheet.style.transition = "none";
      sheet.style.transform = reduced
        ? "translate3d(0, 0, 0)"
        : mobile
          ? "translate3d(0, 100%, 0)"
          : "translate3d(0, 18px, 0) scale(0.97)";
      sheet.style.opacity = reduced || !mobile ? "0" : "1";
    }

    if (backdrop) {
      backdrop.style.animation = "none";
      backdrop.style.transition = "none";
      backdrop.style.opacity = "0";
    }

    const startEntrance = () => {
      const s = sheetRef.current;
      const b = backdropRef.current;
      if (isClosingRef.current) return;

      const openMs = reduced ? 160 : SHEET_OPEN_DURATION_MS;
      const bgMs = reduced ? 140 : SHEET_BACKDROP_OPEN_MS;

      if (s) {
        s.style.transition = reduced
          ? `opacity ${openMs}ms ${SHEET_BACKDROP_EASING}`
          : mobile
            ? `transform ${openMs}ms ${SHEET_OPEN_EASING}`
            : `transform ${openMs}ms ${SHEET_OPEN_EASING}, opacity ${bgMs}ms ${SHEET_BACKDROP_EASING}`;
        s.style.transform = "translate3d(0, 0, 0)";
        s.style.opacity = "1";
      }

      if (b) {
        b.style.transition = `opacity ${bgMs}ms ${SHEET_BACKDROP_EASING}`;
        b.style.opacity = "1";
      }

      enterSettleTimerRef.current = window.setTimeout(() => {
        enterSettleTimerRef.current = null;
        if (!isClosingRef.current && !dragRef.current && sheetRef.current) {
          delete sheetRef.current.dataset.sheetMoving;
        }
      }, openMs + 40);
    };

    const delayMs = reduced ? 0 : SHEET_OPEN_DELAY_MS;
    raf1Ref.current = window.requestAnimationFrame(() => {
      raf1Ref.current = null;
      raf2Ref.current = window.requestAnimationFrame(() => {
        raf2Ref.current = null;
        if (delayMs > 0) {
          enterDelayTimerRef.current = window.setTimeout(() => {
            enterDelayTimerRef.current = null;
            startEntrance();
          }, delayMs);
        } else {
          startEntrance();
        }
      });
    });

    return () => {
      clearScheduledWork();
    };
  }, [clearScheduledWork, isMobileViewport, isOpen]);

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      clearScheduledWork();
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [clearScheduledWork]);

  const requestClose = useCallback(
    (afterClose?: () => void, opts?: SheetCloseOptions) => {
      if (isClosingRef.current) return;
      isClosingRef.current = true;
      clearScheduledWork();
      setIsClosing(true);

      const sheet = sheetRef.current;
      const backdrop = backdropRef.current;
      const reduced = getPrefersReducedMotion();
      const mobile = isMobileViewport();

      let exitMs = reduced ? 140 : SHEET_CLOSE_DURATION_MS;
      if (!reduced && opts?.velocityPxPerMs && opts.velocityPxPerMs > 0.4 && sheet) {
        const height = Math.max(240, sheet.getBoundingClientRect().height || 420);
        const remaining = Math.max(40, height - (opts.startDy ?? 0));
        const estimated = Math.round((remaining / opts.velocityPxPerMs) * 1.15);
        exitMs = Math.max(260, Math.min(360, estimated));
      }
      const bgExitMs = reduced ? 120 : Math.min(SHEET_BACKDROP_CLOSE_MS, exitMs);

      if (sheet) {
        sheet.dataset.sheetMoving = "true";
        sheet.style.animation = "none";
        sheet.style.transition = reduced
          ? `opacity ${exitMs}ms ${SHEET_BACKDROP_EASING}`
          : mobile
            ? `transform ${exitMs}ms ${SHEET_CLOSE_EASING}`
            : `transform ${exitMs}ms ${SHEET_CLOSE_EASING}, opacity ${bgExitMs}ms ${SHEET_BACKDROP_EASING}`;
        sheet.style.transform = reduced
          ? "translate3d(0, 0, 0)"
          : mobile
            ? "translate3d(0, 100%, 0)"
            : "translate3d(0, 16px, 0) scale(0.97)";
        if (reduced || !mobile) {
          sheet.style.opacity = "0";
        }
      }

      if (backdrop) {
        backdrop.style.animation = "none";
        backdrop.style.transition = `opacity ${bgExitMs}ms ${SHEET_BACKDROP_EASING}`;
        backdrop.style.opacity = "0";
      }

      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }

      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        isClosingRef.current = false;
        setIsClosing(false);
        const dlg = dialogRef?.current;
        if (dlg?.open) {
          try {
            dlg.close();
          } catch {}
        }
        onDismissRef.current();
        afterClose?.();
      }, exitMs + 16);
    },
    [clearScheduledWork, dialogRef, isMobileViewport],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (isClosingRef.current || !canDismissRef.current || !isMobileViewport() || dragRef.current) {
        return;
      }
      if (e.button !== 0 && e.pointerType === "mouse") return;

      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, select, textarea, [role="slider"], [data-prevent-sheet-drag]')) {
        return;
      }
      if (scrollSelector) {
        const scrollBox = target?.closest(scrollSelector);
        if (scrollBox && scrollBox.scrollTop > 1) return;
      }

      // Cancel any pending entrance timers so drag responds instantaneously
      clearScheduledWork();

      const now = performance.now();
      dragRef.current = {
        pointerId: e.pointerId,
        startY: e.clientY,
        active: true,
        samples: [{ y: e.clientY, t: now }],
        pendingRawDy: 0,
        rafId: null,
      };

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {}

      if (sheetRef.current) {
        sheetRef.current.dataset.sheetMoving = "true";
        sheetRef.current.style.animation = "none";
        sheetRef.current.style.transition = "none";
      }
      if (backdropRef.current) {
        backdropRef.current.style.animation = "none";
        backdropRef.current.style.transition = "none";
      }
    },
    [clearScheduledWork, isMobileViewport, scrollSelector],
  );

  const flushDragFrame = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    drag.rafId = null;

    const rawDy = drag.pendingRawDy;
    const dy = rawDy < 0 ? rubberBand(rawDy, 360) : rawDy;

    if (sheetRef.current) {
      sheetRef.current.style.transform = `translate3d(0, ${dy}px, 0)`;
    }
    if (backdropRef.current) {
      const progress = rawDy > 0 ? Math.min(1, rawDy / 340) : 0;
      backdropRef.current.style.opacity = String(Math.max(0.15, 1 - progress * 0.8));
    }
  }, []);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || !drag.active || drag.pointerId !== e.pointerId) return;

      const now = performance.now();
      drag.pendingRawDy = e.clientY - drag.startY;
      drag.samples.push({ y: e.clientY, t: now });
      if (drag.samples.length > 8) {
        drag.samples.shift();
      }

      if (drag.rafId === null) {
        drag.rafId = window.requestAnimationFrame(flushDragFrame);
      }
    },
    [flushDragFrame],
  );

  const finishDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;

      if (drag.rafId !== null) {
        window.cancelAnimationFrame(drag.rafId);
        drag.rafId = null;
      }

      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {}

      const rawDy = e.clientY - drag.startY;
      const now = performance.now();
      drag.samples.push({ y: e.clientY, t: now });
      const velocity = computeRecentVelocity(drag.samples);
      dragRef.current = null;

      if (rawDy > DISMISS_DISTANCE_PX || (rawDy > DISMISS_FLICK_MIN_PX && velocity > DISMISS_FLICK_VELOCITY)) {
        requestClose(undefined, { startDy: Math.max(0, rawDy), velocityPxPerMs: Math.max(0, velocity) });
        return;
      }

      const sheet = sheetRef.current;
      const backdrop = backdropRef.current;
      if (sheet) {
        sheet.style.transition = `transform ${SHEET_SNAPBACK_DURATION_MS}ms ${SHEET_OPEN_EASING}`;
        sheet.style.transform = "translate3d(0, 0, 0)";
      }
      if (backdrop) {
        backdrop.style.transition = `opacity 300ms ${SHEET_BACKDROP_EASING}`;
        backdrop.style.opacity = "1";
      }

      enterSettleTimerRef.current = window.setTimeout(() => {
        enterSettleTimerRef.current = null;
        if (!isClosingRef.current && !dragRef.current && sheetRef.current) {
          delete sheetRef.current.dataset.sheetMoving;
        }
      }, SHEET_SNAPBACK_DURATION_MS + 30);
    },
    [requestClose],
  );

  return {
    sheetRef,
    backdropRef,
    isClosing,
    requestClose,
    dragHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finishDrag,
      onPointerCancel: finishDrag,
    },
  };
}
