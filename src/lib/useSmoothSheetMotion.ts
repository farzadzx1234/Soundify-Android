"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { rubberBand } from "@/liquidglass/motion";

/**
 * Unified 60/120fps Bottom Sheet Physics & Timing Constants.
 * Driven via Web Animations API (WAAPI) on the compositor thread so sheet glides
 * stay buttery smooth even if React or network callbacks touch the main thread.
 *
 * CRITICAL CONTRACT: `backdropRef` MUST be a SIBLING behind `sheetRef`, NEVER a
 * parent wrapping `sheetRef`. Fading opacity on a parent wrapping a tall sheet
 * causes a ghost double-exposure AND forces Android WebView to allocate a full-screen
 * GPU saveLayer alpha buffer on every single frame (15fps stutter).
 */
export const SHEET_OPEN_DELAY_MS = 20;
export const SHEET_OPEN_DURATION_MS = 420;
export const SHEET_CLOSE_DURATION_MS = 320;
export const SHEET_BACKDROP_OPEN_MS = 300;
export const SHEET_BACKDROP_CLOSE_MS = 260;
export const SHEET_SNAPBACK_DURATION_MS = 360;

export const SHEET_OPEN_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
export const SHEET_CLOSE_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
export const SHEET_BACKDROP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

const VELOCITY_WINDOW_MS = 60;
const DISMISS_DISTANCE_PX = 84;
const DISMISS_FLICK_MIN_PX = 24;
const DISMISS_FLICK_VELOCITY = 0.36; // px/ms

export const SHEET_MAX_UPWARD_OVERDRAG_PX = 6;

export function clampSheetUpwardDrag(rawDy: number): number {
  if (rawDy >= 0) return rawDy;
  return Math.max(-SHEET_MAX_UPWARD_OVERDRAG_PX, rubberBand(rawDy, 4));
}

export interface UseSmoothSheetMotionOptions {
  isOpen: boolean;
  canDismiss?: boolean;
  /** Disable the React update when the caller only needs the animated exit. */
  reportClosing?: boolean;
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
    onClickCapture: (e: React.MouseEvent<HTMLDivElement>) => void;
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
  moved: boolean;
  samples: VelocitySample[];
  pendingRawDy: number;
  lastAppliedDy: number;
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

function cancelAnim(ref: React.MutableRefObject<Animation | null>) {
  const anim = ref.current;
  if (!anim) return;
  ref.current = null;
  anim.onfinish = null;
  try {
    anim.cancel();
  } catch {
    // Ignore already finished animations
  }
}

export function useSmoothSheetMotion({
  isOpen,
  canDismiss = true,
  reportClosing = true,
  onDismissComplete,
  scrollSelector,
  mobileBreakpointPx = 640,
  dialogRef,
}: UseSmoothSheetMotionOptions): UseSmoothSheetMotionResult {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const sheetAnimRef = useRef<Animation | null>(null);
  const backdropAnimRef = useRef<Animation | null>(null);
  const isClosingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const enterDelayTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);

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
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (enterDelayTimerRef.current !== null) {
      window.clearTimeout(enterDelayTimerRef.current);
      enterDelayTimerRef.current = null;
    }
    if (dragRef.current?.rafId !== null && dragRef.current?.rafId !== undefined) {
      window.cancelAnimationFrame(dragRef.current.rafId);
      dragRef.current.rafId = null;
    }
  }, []);

  // Compositor-driven WAAPI entrance: keeps sheetRef fully opaque on mobile
  // and glides off the main thread so Frame 0 never stutters or ghosts.
  useLayoutEffect(() => {
    if (!isOpen) return;

    clearScheduledWork();
    cancelAnim(sheetAnimRef);
    cancelAnim(backdropAnimRef);
    isClosingRef.current = false;

    const sheet = sheetRef.current;
    const backdrop = backdropRef.current;
    const dlg = dialogRef?.current;
    const reduced = getPrefersReducedMotion();
    const mobile = isMobileViewport();

    // Prevent Chromium dialog showModal() auto-focus from scrolling the dialog scrollport
    // while the sheet starts offscreen at translate3d(0, 100%, 0).
    if (dlg && typeof dlg.scrollTo === "function") {
      dlg.scrollTo(0, 0);
      queueMicrotask(() => {
        dialogRef?.current?.scrollTo?.(0, 0);
      });
    }

    if (sheet) {
      sheet.dataset.sheetMoving = "true";
      sheet.style.animation = "none";
      sheet.style.transition = "none";
      sheet.style.opacity = reduced || !mobile ? "0" : "1";
      sheet.style.transform = reduced
        ? "translate3d(0, 0, 0)"
        : mobile
          ? "translate3d(0, 100%, 0)"
          : "translate3d(0, 18px, 0) scale(0.97)";
    }

    if (backdrop) {
      backdrop.style.animation = "none";
      backdrop.style.transition = "none";
      backdrop.style.opacity = "0";
    }

    const startEntrance = (delay = 0) => {
      const s = sheetRef.current;
      const b = backdropRef.current;
      if (isClosingRef.current || !s) return;

      const openMs = reduced ? 160 : SHEET_OPEN_DURATION_MS;
      const bgMs = reduced ? 140 : SHEET_BACKDROP_OPEN_MS;

      if (typeof s.animate === "function") {
        const fromFrame: Keyframe = reduced
          ? { transform: "translate3d(0, 0, 0)", opacity: 0 }
          : mobile
            ? { transform: "translate3d(0, 100%, 0)", opacity: 1 }
            : { transform: "translate3d(0, 18px, 0) scale(0.97)", opacity: 0 };
        const toFrame: Keyframe = { transform: "translate3d(0, 0, 0)", opacity: 1 };

        // Base resting style underneath WAAPI so cancelling never flashes offscreen
        s.style.transform = "translate3d(0, 0, 0)";
        s.style.opacity = "1";

        const anim = s.animate([fromFrame, toFrame], {
          duration: openMs,
          delay,
          easing: reduced ? SHEET_BACKDROP_EASING : SHEET_OPEN_EASING,
          fill: "both",
        });
        sheetAnimRef.current = anim;
        anim.onfinish = () => {
          if (sheetAnimRef.current === anim) sheetAnimRef.current = null;
          s.style.transform = "translate3d(0, 0, 0)";
          s.style.opacity = "1";
          try {
            anim.cancel();
          } catch {}
          if (!isClosingRef.current && !dragRef.current) {
            delete s.dataset.sheetMoving;
          }
        };
      } else {
        s.style.transition = mobile
          ? `transform ${openMs}ms ${SHEET_OPEN_EASING}`
          : `transform ${openMs}ms ${SHEET_OPEN_EASING}, opacity ${bgMs}ms ${SHEET_BACKDROP_EASING}`;
        s.style.transform = "translate3d(0, 0, 0)";
        s.style.opacity = "1";
      }

      if (b) {
        if (typeof b.animate === "function") {
          b.style.opacity = "1";
          const bgAnim = b.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: bgMs,
            delay,
            easing: SHEET_BACKDROP_EASING,
            fill: "both",
          });
          backdropAnimRef.current = bgAnim;
          bgAnim.onfinish = () => {
            if (backdropAnimRef.current === bgAnim) backdropAnimRef.current = null;
            b.style.opacity = "1";
            try {
              bgAnim.cancel();
            } catch {}
          };
        } else {
          b.style.transition = `opacity ${bgMs}ms ${SHEET_BACKDROP_EASING}`;
          b.style.opacity = "1";
        }
      }
    };

    const delayMs = reduced ? 0 : SHEET_OPEN_DELAY_MS;
    if (sheet && typeof sheet.animate === "function") {
      // Let the compositor own the settle delay as well as the first frame.
      startEntrance(delayMs);
    } else rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      if (delayMs > 0) {
        enterDelayTimerRef.current = window.setTimeout(() => {
          enterDelayTimerRef.current = null;
          startEntrance();
        }, delayMs);
      } else {
        startEntrance();
      }
    });

    return () => {
      clearScheduledWork();
      dragRef.current = null;
      cancelAnim(sheetAnimRef);
      cancelAnim(backdropAnimRef);
    };
  }, [clearScheduledWork, dialogRef, isMobileViewport, isOpen]);

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      clearScheduledWork();
      cancelAnim(sheetAnimRef);
      cancelAnim(backdropAnimRef);
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
    };
  }, [clearScheduledWork]);

  const requestClose = useCallback(
    (afterClose?: () => void, opts?: SheetCloseOptions) => {
      if (isClosingRef.current) return;
      isClosingRef.current = true;
      clearScheduledWork();
      if (reportClosing) setIsClosing(true);

      const sheet = sheetRef.current;
      const backdrop = backdropRef.current;
      const reduced = getPrefersReducedMotion();
      const mobile = isMobileViewport();

      let currentDy = opts?.startDy ?? 0;
      let currentBgOpacity = 1;

      // Capture exact live position if interrupting an entrance/snapback animation
      if (sheet && opts?.startDy === undefined && sheetAnimRef.current) {
        try {
          const mat = new DOMMatrixReadOnly(window.getComputedStyle(sheet).transform);
          if (Number.isFinite(mat.m42)) currentDy = mat.m42;
        } catch {}
      }
      if (backdrop) {
        try {
          const op = parseFloat(window.getComputedStyle(backdrop).opacity);
          if (Number.isFinite(op)) currentBgOpacity = Math.max(0, Math.min(1, op));
        } catch {}
      }

      let exitMs = reduced ? 140 : SHEET_CLOSE_DURATION_MS;
      if (!reduced && sheet && (currentDy > 4 || (opts?.velocityPxPerMs ?? 0) > 0.35)) {
        const height = Math.max(240, sheet.getBoundingClientRect().height || 420);
        const remaining = Math.max(40, height - currentDy);
        if (opts?.velocityPxPerMs && opts.velocityPxPerMs > 0.35) {
          const estimated = Math.round((remaining / opts.velocityPxPerMs) * 1.1);
          exitMs = Math.max(190, Math.min(310, estimated));
        } else if (currentDy > 4) {
          const ratio = Math.max(0.35, Math.min(1, remaining / height));
          exitMs = Math.round(SHEET_CLOSE_DURATION_MS * ratio);
        }
      }
      const bgExitMs = reduced ? 120 : Math.min(SHEET_BACKDROP_CLOSE_MS, exitMs);
      cancelAnim(sheetAnimRef);
      cancelAnim(backdropAnimRef);

      if (sheet) {
        sheet.dataset.sheetMoving = "true";
        sheet.style.animation = "none";
        sheet.style.transition = "none";

        if (typeof sheet.animate === "function") {
          const fromFrame: Keyframe = reduced
            ? { transform: "translate3d(0, 0, 0)", opacity: 1 }
            : { transform: `translate3d(0, ${currentDy}px, 0)`, opacity: 1 };
          const toFrame: Keyframe = reduced
            ? { transform: "translate3d(0, 0, 0)", opacity: 0 }
            : mobile
              ? { transform: "translate3d(0, 100%, 0)", opacity: 1 }
              : { transform: "translate3d(0, 16px, 0) scale(0.97)", opacity: 0 };
          sheet.style.transform = String(toFrame.transform);
          sheet.style.opacity = String(toFrame.opacity);
          sheetAnimRef.current = sheet.animate([fromFrame, toFrame], {
            duration: exitMs,
            easing: reduced ? SHEET_BACKDROP_EASING : SHEET_CLOSE_EASING,
            fill: "both",
          });
        } else {
          sheet.style.transition = mobile
            ? `transform ${exitMs}ms ${SHEET_CLOSE_EASING}`
            : `transform ${exitMs}ms ${SHEET_CLOSE_EASING}, opacity ${bgExitMs}ms ${SHEET_BACKDROP_EASING}`;
          sheet.style.transform = mobile
            ? "translate3d(0, 100%, 0)"
            : "translate3d(0, 16px, 0) scale(0.97)";
          if (!mobile) sheet.style.opacity = "0";
        }
      }

      if (backdrop) {
        backdrop.style.animation = "none";
        backdrop.style.transition = "none";
        if (typeof backdrop.animate === "function") {
          backdrop.style.opacity = "0";
          backdropAnimRef.current = backdrop.animate(
            [{ opacity: currentBgOpacity }, { opacity: 0 }],
            {
              duration: bgExitMs,
              easing: SHEET_BACKDROP_EASING,
              fill: "both",
            },
          );
        } else {
          backdrop.style.transition = `opacity ${bgExitMs}ms ${SHEET_BACKDROP_EASING}`;
          backdrop.style.opacity = "0";
        }
      }

      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }

      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        isClosingRef.current = false;
        if (reportClosing) setIsClosing(false);
        const dlg = dialogRef?.current;
        if (dlg?.open) {
          try {
            dlg.close();
          } catch {}
        }
        onDismissRef.current();
        afterClose?.();
      }, exitMs + 20);
    },
    [clearScheduledWork, dialogRef, isMobileViewport, reportClosing],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (isClosingRef.current || !canDismissRef.current || !isMobileViewport() || dragRef.current) {
        return;
      }
      if (e.button !== 0 && e.pointerType === "mouse") return;

      const target = e.target as HTMLElement | null;
      const isDragHandle = Boolean(target?.closest('[data-sheet-drag-handle="true"]'));
      if (
        !isDragHandle &&
        target?.closest('button, a, input, select, textarea, [role="slider"], [data-prevent-sheet-drag]')
      ) {
        return;
      }
      if (!isDragHandle && scrollSelector) {
        const scrollBox = target?.closest(scrollSelector);
        if (scrollBox && scrollBox.scrollTop > 1) return;
      }

      // Cancel any running entrance/snapback animation cleanly and grab current offset
      clearScheduledWork();
      let baseDy = 0;
      const sheet = sheetRef.current;
      if (sheet && sheetAnimRef.current) {
        try {
          const mat = new DOMMatrixReadOnly(window.getComputedStyle(sheet).transform);
          if (Number.isFinite(mat.m42)) baseDy = Math.max(0, mat.m42);
        } catch {}
      }
      const backdrop = backdropRef.current;
      const opacity = backdrop && backdropAnimRef.current ? window.getComputedStyle(backdrop).opacity : null;
      cancelAnim(sheetAnimRef);
      cancelAnim(backdropAnimRef);
      if (backdrop && opacity !== null) backdrop.style.opacity = opacity;

      const now = performance.now();
      dragRef.current = {
        pointerId: e.pointerId,
        startY: e.clientY - baseDy,
        active: true,
        moved: false,
        samples: [{ y: e.clientY, t: now }],
        pendingRawDy: baseDy,
        lastAppliedDy: baseDy,
        rafId: null,
      };

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {}

      if (sheet) {
        sheet.dataset.sheetMoving = "true";
        sheet.style.animation = "none";
        sheet.style.transition = "none";
        sheet.style.opacity = "1";
        sheet.style.transform = `translate3d(0, ${baseDy}px, 0)`;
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
    const dy = clampSheetUpwardDrag(rawDy);
    drag.lastAppliedDy = dy;

    if (sheetRef.current) {
      sheetRef.current.style.transform = `translate3d(0, ${dy}px, 0)`;
    }
    if (backdropRef.current) {
      const progress = rawDy > 0 ? Math.min(1, rawDy / 360) : 0;
      backdropRef.current.style.opacity = String(Math.max(0.12, 1 - progress * 0.85));
    }
  }, []);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || !drag.active || drag.pointerId !== e.pointerId) return;

      const now = performance.now();
      drag.pendingRawDy = e.clientY - drag.startY;
      if (Math.abs(drag.pendingRawDy) > 6) {
        drag.moved = true;
      }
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

      const cancelled = e.type === "pointercancel";
      const rawDy = cancelled ? drag.pendingRawDy : e.clientY - drag.startY;
      const appliedDy = clampSheetUpwardDrag(rawDy);
      const didMove = drag.moved || Math.abs(rawDy) > 6;
      const now = performance.now();
      drag.samples.push({ y: e.clientY, t: now });
      const velocity = computeRecentVelocity(drag.samples);
      dragRef.current = null;

      if (didMove) {
        suppressClickRef.current = true;
        if (suppressClickTimerRef.current !== null) {
          window.clearTimeout(suppressClickTimerRef.current);
        }
        suppressClickTimerRef.current = window.setTimeout(() => {
          suppressClickTimerRef.current = null;
          suppressClickRef.current = false;
        }, 120);
      }

      if (!cancelled && (rawDy > DISMISS_DISTANCE_PX || (rawDy > DISMISS_FLICK_MIN_PX && velocity > DISMISS_FLICK_VELOCITY))) {
        requestClose(undefined, { startDy: Math.max(0, rawDy), velocityPxPerMs: Math.max(0, velocity) });
        return;
      }

      const sheet = sheetRef.current;
      const backdrop = backdropRef.current;
      const startOpacity = backdrop ? Number(backdrop.style.opacity || "1") : 1;
      if (sheet) {
        sheet.style.transform = "translate3d(0, 0, 0)";
        if (typeof sheet.animate === "function") {
          const snapAnim = sheet.animate(
            [
              { transform: `translate3d(0, ${appliedDy}px, 0)` },
              { transform: "translate3d(0, 0, 0)" },
            ],
            {
              duration: SHEET_SNAPBACK_DURATION_MS,
              easing: SHEET_OPEN_EASING,
              fill: "both",
            },
          );
          sheetAnimRef.current = snapAnim;
          snapAnim.onfinish = () => {
            if (sheetAnimRef.current === snapAnim) sheetAnimRef.current = null;
            sheet.style.transform = "translate3d(0, 0, 0)";
            try {
              snapAnim.cancel();
            } catch {}
            if (!isClosingRef.current && !dragRef.current) {
              delete sheet.dataset.sheetMoving;
            }
          };
        } else {
          sheet.style.transition = `transform ${SHEET_SNAPBACK_DURATION_MS}ms ${SHEET_OPEN_EASING}`;
        }
      }

      if (backdrop) {
        backdrop.style.opacity = "1";
        if (typeof backdrop.animate === "function" && startOpacity < 0.99) {
          const bgAnim = backdrop.animate([{ opacity: startOpacity }, { opacity: 1 }], {
            duration: 280,
            easing: SHEET_BACKDROP_EASING,
            fill: "both",
          });
          backdropAnimRef.current = bgAnim;
          bgAnim.onfinish = () => {
            if (backdropAnimRef.current === bgAnim) backdropAnimRef.current = null;
            backdrop.style.opacity = "1";
            try {
              bgAnim.cancel();
            } catch {}
          };
        }
      }
    },
    [requestClose],
  );

  const onClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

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
      onClickCapture,
    },
  };
}
