export interface CoverRectSnapshot {
  left: number;
  top: number;
  width: number;
  height: number;
  borderRadius: number;
  coverSrc: string;
  timestamp: number;
}

export interface FlipCoverTransform {
  dx: number;
  dy: number;
  sx: number;
  sy: number;
  fromTransform: string;
  toTransform: string;
}

export interface PillRectSnapshot {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  borderRadius: number;
  timestamp: number;
}

let pendingOrigin: CoverRectSnapshot | null = null;
let pendingPillOrigin: PillRectSnapshot | null = null;

function isValidRect(rect: { width: number; height: number } | null | undefined): boolean {
  return Boolean(
    rect &&
      Number.isFinite(rect.width) &&
      Number.isFinite(rect.height) &&
      rect.width >= 16 &&
      rect.height >= 16,
  );
}

/**
 * Snapshot the floating Mini-Player capsule rect right before expanding Now Playing
 * so the entire dialog expands cohesively out of the pill (single GPU surface, zero detached ghost).
 */
export function captureMiniPlayerPillOrigin(el: Element | null): PillRectSnapshot | null {
  if (!el || typeof el.getBoundingClientRect !== "function") return null;
  const rect = el.getBoundingClientRect();
  if (!isValidRect(rect)) return null;
  const radius = Math.min(rect.height / 2, 36);
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  const snap: PillRectSnapshot = {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
    borderRadius: radius,
    timestamp: now,
  };
  pendingPillOrigin = snap;
  return snap;
}

export function consumeMiniPlayerPillOrigin(maxAgeMs = 900): PillRectSnapshot | null {
  const snap = pendingPillOrigin;
  pendingPillOrigin = null;
  if (!snap) return null;
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (now - snap.timestamp > maxAgeMs) return null;
  return snap;
}

export function getMiniPlayerPillRect(): PillRectSnapshot | null {
  if (typeof document === "undefined") return null;
  const el = document.querySelector('[data-mini-player-pill="true"]');
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (!isValidRect(rect)) return null;
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
    borderRadius: Math.min(rect.height / 2, 36),
    timestamp: typeof performance !== "undefined" ? performance.now() : Date.now(),
  };
}

/**
 * Computes a clamped CSS clip-path inset() matching the Mini-Player pill inside the viewport.
 */
export function computePillClipInset(
  pill: Pick<PillRectSnapshot, "left" | "top" | "right" | "bottom" | "borderRadius">,
  viewportW: number,
  viewportH: number,
): string {
  const vw = Math.max(1, viewportW);
  const vh = Math.max(1, viewportH);
  const top = Math.max(0, Math.min(vh - 16, Math.round(pill.top)));
  const left = Math.max(0, Math.min(vw - 16, Math.round(pill.left)));
  const right = Math.max(0, Math.min(vw - left - 16, Math.round(vw - pill.right)));
  const bottom = Math.max(0, Math.min(vh - top - 16, Math.round(vh - pill.bottom)));
  const r = Math.max(0, Math.min(48, Math.round(pill.borderRadius)));
  return `inset(${top}px ${right}px ${bottom}px ${left}px round ${r}px)`;
}

/**
 * Snapshot the mini-player cover rect and currently decoded image URL right before expanding
 * the full Now Playing sheet so we can play a 60fps FLIP shared-element morph into the hero sleeve.
 */
export function captureMiniPlayerCoverOrigin(
  el: Element | null,
  fallbackCoverSrc?: string,
  borderRadius = 10,
): CoverRectSnapshot | null {
  if (!el || typeof el.getBoundingClientRect !== "function") return null;
  const rect = el.getBoundingClientRect();
  if (!isValidRect(rect)) return null;
  const img = el.querySelector("img");
  const coverSrc = img?.currentSrc || img?.getAttribute("src") || fallbackCoverSrc || "";
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  const snapshot: CoverRectSnapshot = {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    borderRadius,
    coverSrc,
    timestamp: now,
  };
  pendingOrigin = snapshot;
  return snapshot;
}

export function peekMiniPlayerCoverOrigin(): CoverRectSnapshot | null {
  return pendingOrigin;
}

export function consumeMiniPlayerCoverOrigin(maxAgeMs = 900): CoverRectSnapshot | null {
  const snap = pendingOrigin;
  pendingOrigin = null;
  if (!snap) return null;
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (now - snap.timestamp > maxAgeMs) return null;
  return snap;
}

export function clearMiniPlayerCoverOrigin(): void {
  pendingOrigin = null;
}

/**
 * Read the live mini-player cover rect for the reverse collapse morph.
 */
export function getMiniPlayerCoverRect(): CoverRectSnapshot | null {
  if (typeof document === "undefined") return null;
  const el = document.querySelector('[data-mini-player-cover="true"]');
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (!isValidRect(rect)) return null;
  const img = el.querySelector("img");
  const coverSrc = img?.currentSrc || img?.getAttribute("src") || "";
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    borderRadius: 10,
    coverSrc,
    timestamp: typeof performance !== "undefined" ? performance.now() : Date.now(),
  };
}

/**
 * Compute GPU-only FLIP transform (with transform-origin: 0 0) mapping `from` rect onto `to` rect.
 */
export function computeFlipCoverTransform(
  from: Pick<CoverRectSnapshot, "left" | "top" | "width" | "height">,
  to: Pick<CoverRectSnapshot, "left" | "top" | "width" | "height">,
): FlipCoverTransform {
  const safeToW = Math.max(1, to.width);
  const safeToH = Math.max(1, to.height);
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  const sx = Math.max(0.05, from.width / safeToW);
  const sy = Math.max(0.05, from.height / safeToH);
  return {
    dx,
    dy,
    sx,
    sy,
    fromTransform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale3d(${sx.toFixed(4)}, ${sy.toFixed(4)}, 1)`,
    toTransform: "translate3d(0, 0, 0) scale3d(1, 1, 1)",
  };
}
