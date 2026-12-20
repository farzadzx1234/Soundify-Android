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

let pendingOrigin: CoverRectSnapshot | null = null;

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
