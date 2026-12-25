import { getCachedCoverUrl, getCachedCoverUrlSync } from "./coverCacheManager";
import { optimizeCoverUrlForDisplay } from "./coverUrlOptimizer";
import { resolveMediaUrl } from "./mobileBackend";

export interface CoverPalette {
  primaryHex: string;
  secondaryHex: string;
  ambientLeft: string;
  ambientRight: string;
  haloRgba: string;
  glassTint: string;
  isFallback: boolean;
}

const DEFAULT_FALLBACK_PALETTE: CoverPalette = {
  primaryHex: "#334155",
  secondaryHex: "#1E293B",
  ambientLeft: "rgba(26, 30, 40, 0.56)",
  ambientRight: "rgba(20, 22, 30, 0.52)",
  haloRgba: "rgba(255, 255, 255, 0.14)",
  glassTint: "rgba(14, 16, 22, 0.44)",
  isFallback: true,
};

const GENERIC_FALLBACK_HEXES = new Set([
  "#6366f1",
  "#4f46e5",
  "#6366f1ff",
  "#1db954",
  "#1db954ff",
  "#1ed760",
  "#1ed760ff",
  "#10b981",
  "#10b981ff",
]);
const PALETTE_STORAGE_KEY = "soundify_cover_palettes_v1";
const paletteCache = new Map<string, CoverPalette>();
const MAX_CACHE_ENTRIES = 128;
let paletteStorageHydrated = false;
let palettePersistTimer: ReturnType<typeof setTimeout> | null = null;

export function getNeutralCoverPalette(): CoverPalette {
  return DEFAULT_FALLBACK_PALETTE;
}

function hydratePaletteStorage(): void {
  if (paletteStorageHydrated || typeof window === "undefined") return;
  paletteStorageHydrated = true;
  try {
    const raw = window.localStorage?.getItem(PALETTE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CoverPalette>;
    if (!parsed || typeof parsed !== "object") return;
    for (const [k, v] of Object.entries(parsed)) {
      if (k && v && !v.isFallback && typeof v.ambientLeft === "string" && typeof v.ambientRight === "string") {
        if (paletteCache.size < MAX_CACHE_ENTRIES && !paletteCache.has(k)) {
          paletteCache.set(k, v);
        }
      }
    }
  } catch {}
}

function schedulePalettePersist(): void {
  if (typeof window === "undefined" || palettePersistTimer !== null) return;
  palettePersistTimer = setTimeout(() => {
    palettePersistTimer = null;
    try {
      const obj: Record<string, CoverPalette> = {};
      for (const [k, v] of paletteCache.entries()) {
        if (!v.isFallback) obj[k] = v;
      }
      window.localStorage?.setItem(PALETTE_STORAGE_KEY, JSON.stringify(obj));
    } catch {}
  }, 400);
}

export function getCachedCoverPaletteSync(coverUrl: string | null | undefined): CoverPalette | null {
  if (!coverUrl) return null;
  hydratePaletteStorage();
  const direct = paletteCache.get(coverUrl);
  if (direct) return direct;
  const opt = optimizeCoverUrlForDisplay(coverUrl, "thumb");
  if (opt && opt !== coverUrl) {
    const optHit = paletteCache.get(opt);
    if (optHit) return optHit;
  }
  return null;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;

  if (max === min) return [0, 0, l];

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  return [h * 60, s, l];
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp01(s);
  const lig = clamp01(l);

  if (sat === 0) {
    const v = Math.round(lig * 255);
    return [v, v, v];
  }

  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;
  const toChannel = (tInput: number): number => {
    let t = tInput;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return Math.round((p + (q - p) * 6 * t) * 255);
    if (t < 1 / 2) return Math.round(q * 255);
    if (t < 2 / 3) return Math.round((p + (q - p) * (2 / 3 - t) * 6) * 255);
    return Math.round(p * 255);
  };

  const hk = hue / 360;
  return [toChannel(hk + 1 / 3), toChannel(hk), toChannel(hk - 1 / 3)];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return null;
}

export function isGenericFallbackAccent(accent: string | undefined | null): boolean {
  if (!accent) return true;
  return GENERIC_FALLBACK_HEXES.has(accent.trim().toLowerCase());
}

/**
 * Safely overrides the alpha channel of an `rgba(...)` / `rgb(...)` / `#rrggbb` color string.
 * Prevents invalid CSS like `rgba(r, g, b, 0.82)44` which browsers silently drop.
 */
export function withPaletteAlpha(color: string, alpha: number): string {
  const a = clamp01(alpha).toFixed(3).replace(/\.?0+$/, "") || "0";
  const trimmed = color.trim();
  const rgbaMatch = trimmed.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbaMatch) {
    return `rgba(${rgbaMatch[1]}, ${rgbaMatch[2]}, ${rgbaMatch[3]}, ${a})`;
  }
  const rgb = hexToRgb(trimmed);
  if (rgb) {
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
  }
  return trimmed;
}

function buildPaletteFromHsls(
  primaryHsl: [number, number, number],
  secondaryHsl: [number, number, number],
  isFallback = false
): CoverPalette {
  const [h1, s1] = primaryHsl;
  const [h2, s2] = secondaryHsl;

  const pRgb = hslToRgb(h1, Math.min(0.86, Math.max(0.42, s1)), 0.44);
  const sRgb = hslToRgb(h2, Math.min(0.82, Math.max(0.36, s2)), 0.42);

  // Deep atmospheric stops for Apple-style Liquid Glass backdrop (high mood, zero chalky wash)
  // Preserve muted/dark covers' natural restraint instead of over-saturating subtle hints into bright green/teal.
  const leftBg = hslToRgb(h1, Math.min(0.76, Math.max(0.18, s1 * 0.92)), 0.15);
  const rightBg = hslToRgb(h2, Math.min(0.72, Math.max(0.16, s2 * 0.88)), 0.16);
  const glassRgb = hslToRgb(h1, Math.min(0.56, Math.max(0.14, s1 * 0.72)), 0.13);

  return {
    primaryHex: rgbToHex(...pRgb),
    secondaryHex: rgbToHex(...sRgb),
    ambientLeft: `rgba(${leftBg[0]}, ${leftBg[1]}, ${leftBg[2]}, 0.82)`,
    ambientRight: `rgba(${rightBg[0]}, ${rightBg[1]}, ${rightBg[2]}, 0.78)`,
    haloRgba: `rgba(${pRgb[0]}, ${pRgb[1]}, ${pRgb[2]}, 0.48)`,
    glassTint: `rgba(${glassRgb[0]}, ${glassRgb[1]}, ${glassRgb[2]}, 0.44)`,
    isFallback,
  };
}

export function buildPaletteFromHex(accentHex: string | undefined | null): CoverPalette {
  if (isGenericFallbackAccent(accentHex)) {
    return DEFAULT_FALLBACK_PALETTE;
  }
  const rgb = hexToRgb(accentHex!);
  if (!rgb) return DEFAULT_FALLBACK_PALETTE;
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  if (s < 0.08) return DEFAULT_FALLBACK_PALETTE;
  const companionHue = (h + 38) % 360;
  return buildPaletteFromHsls([h, s, l], [companionHue, Math.max(0.28, s * 0.75), l], true);
}

function circularHueDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

export function extractPaletteFromPixels(rgba: Uint8ClampedArray): CoverPalette {
  if (!rgba || rgba.length < 4) return DEFAULT_FALLBACK_PALETTE;

  const BINS = 24;
  const binWeights = new Float64Array(BINS);
  const binHueSum = new Float64Array(BINS);
  const binSatSum = new Float64Array(BINS);
  const binLigSum = new Float64Array(BINS);
  const binCount = new Float64Array(BINS);

  const totalPixels = Math.floor(rgba.length / 4);
  const step = totalPixels > 2500 ? 4 : 1;

  let weightedNeutralSumL = 0;
  let neutralCount = 0;
  let chromaticCount = 0;

  for (let p = 0; p < totalPixels; p += step) {
    const i = p * 4;
    const a = rgba[i + 3];
    if (a < 128) continue;

    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const [h, s, l] = rgbToHsl(r, g, b);

    // Reject only pitch-black crushed noise or pure blown-out white glare
    if (l < 0.04 || l > 0.94) continue;

    if (s < 0.14) {
      weightedNeutralSumL += l;
      neutralCount += 1;
      continue;
    }

    // Favour deeper rich area colors (greens, teals, navies, crimsons) cleanly alongside bright highlights
    const lumBell = 1 - Math.abs(l - 0.36) * 0.85;
    const weight = Math.pow(s, 0.72) * Math.max(0.4, lumBell) * (a / 255);
    const bin = Math.min(BINS - 1, Math.floor((h / 360) * BINS));

    binWeights[bin] += weight;
    binHueSum[bin] += h * weight;
    binSatSum[bin] += s * weight;
    binLigSum[bin] += l * weight;
    binCount[bin] += weight;
    chromaticCount += 1;
  }

  let bestBin = -1;
  let bestWeight = 0;
  for (let b = 0; b < BINS; b++) {
    if (binWeights[b] > bestWeight) {
      bestWeight = binWeights[b];
      bestBin = b;
    }
  }

  const totalVisible = neutralCount + chromaticCount;
  const dominatedByNeutral =
    neutralCount >= 24 && totalVisible > 0 && chromaticCount / totalVisible < 0.06;

  if (bestBin === -1 || bestWeight <= 0 || dominatedByNeutral) {
    if (neutralCount > 0) {
      const avgL = weightedNeutralSumL / neutralCount;
      const monoLevel = Math.round(14 + avgL * 18);
      return {
        primaryHex: rgbToHex(monoLevel + 28, monoLevel + 32, monoLevel + 36),
        secondaryHex: rgbToHex(monoLevel + 18, monoLevel + 20, monoLevel + 22),
        ambientLeft: `rgba(${monoLevel}, ${monoLevel + 4}, ${monoLevel + 8}, 0.72)`,
        ambientRight: `rgba(${monoLevel + 6}, ${monoLevel + 6}, ${monoLevel + 4}, 0.68)`,
        haloRgba: "rgba(255, 255, 255, 0.18)",
        glassTint: "rgba(18, 20, 22, 0.44)",
        isFallback: false,
      };
    }
    return DEFAULT_FALLBACK_PALETTE;
  }

  const h1 = binHueSum[bestBin] / binCount[bestBin];
  const s1 = binSatSum[bestBin] / binCount[bestBin];
  const l1 = binLigSum[bestBin] / binCount[bestBin];

  // Pick a secondary hue cluster distinct from primary (>= 34deg apart) so dual-tone covers breathe naturally
  let secondBin = -1;
  let secondWeight = 0;
  for (let b = 0; b < BINS; b++) {
    if (binWeights[b] <= 0) continue;
    const candHue = binHueSum[b] / binCount[b];
    if (circularHueDistance(h1, candHue) >= 34 && binWeights[b] > secondWeight) {
      secondWeight = binWeights[b];
      secondBin = b;
    }
  }

  if (secondBin !== -1 && secondWeight >= bestWeight * 0.12) {
    const h2 = binHueSum[secondBin] / binCount[secondBin];
    const s2 = binSatSum[secondBin] / binCount[secondBin];
    const l2 = binLigSum[secondBin] / binCount[secondBin];
    // Anchor cooler / deeper tones on ambientLeft (behind white Lyrics) and warmer/brighter tones on ambientRight
    const isCoolHue = (hue: number) => hue >= 105 && hue <= 285;
    if (!isCoolHue(h1) && isCoolHue(h2)) {
      return buildPaletteFromHsls([h2, s2, l2], [h1, s1, l1], false);
    }
    return buildPaletteFromHsls([h1, s1, l1], [h2, s2, l2], false);
  }

  const shiftedHue = (h1 + 28) % 360;
  return buildPaletteFromHsls([h1, s1, l1], [shiftedHue, s1 * 0.72, l1 * 0.9], false);
}

export function clearCoverPaletteCache(): void {
  paletteCache.clear();
  paletteStorageHydrated = true;
  if (palettePersistTimer !== null) {
    clearTimeout(palettePersistTimer);
    palettePersistTimer = null;
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage?.removeItem(PALETTE_STORAGE_KEY);
    } catch {}
  }
}

/**
 * Safely samples a single frame from an active Animated Canvas `<video>` element.
 * Returns null if the video is not ready, nearly pitch-black (e.g. fade-in frame), or CORS-tainted.
 */
export function extractPaletteFromVideo(video: HTMLVideoElement | null): CoverPalette | null {
  if (!video || typeof document === "undefined") return null;
  if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return null;
  try {
    const size = 24;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    // Ignore blank/unrendered black or fully transparent frames
    let visibleCount = 0;
    let lumaSum = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      visibleCount += 1;
      lumaSum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    }
    if (visibleCount < 16 || lumaSum / visibleCount < 0.03) return null;
    return extractPaletteFromPixels(data);
  } catch {
    return null;
  }
}

function cacheAndReturnPalette(cacheKey: string, palette: CoverPalette, aliasKey?: string): CoverPalette {
  const put = (key: string) => {
    if (!key) return;
    if (paletteCache.has(key)) {
      paletteCache.delete(key);
    } else if (paletteCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = paletteCache.keys().next().value;
      if (oldest) paletteCache.delete(oldest);
    }
    paletteCache.set(key, palette);
  };
  put(cacheKey);
  if (aliasKey && aliasKey !== cacheKey) {
    put(aliasKey);
  }
  if (!palette.isFallback) {
    schedulePalettePersist();
  }
  return palette;
}

function sampleImagePalette(srcUrl: string, allowCrossOrigin: boolean): Promise<CoverPalette | null> {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = (result: CoverPalette | null) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    if (allowCrossOrigin) {
      img.crossOrigin = "anonymous";
    }
    img.decoding = "async";
    img.onload = () => {
      try {
        const size = 32;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const imageData = ctx.getImageData(0, 0, size, size);
        finish(extractPaletteFromPixels(imageData.data));
      } catch {
        finish(null);
      }
    };
    img.onerror = () => finish(null);
    img.src = srcUrl;
  });
}

export async function extractCoverPalette(coverUrl: string): Promise<CoverPalette | null> {
  if (!coverUrl || typeof window === "undefined" || typeof document === "undefined") {
    return null;
  }
  const cached = getCachedCoverPaletteSync(coverUrl);
  if (cached) return cached;

  const fullCoverUrl = resolveMediaUrl(coverUrl);
  const thumbCoverUrl = optimizeCoverUrlForDisplay(fullCoverUrl, "thumb") || fullCoverUrl;

  // Fast path: reuse already-cached local cover blob (same-origin blob: decodes in <5ms with zero CORS taint)
  const syncBlob =
    getCachedCoverUrlSync(thumbCoverUrl) ||
    getCachedCoverUrlSync(fullCoverUrl) ||
    getCachedCoverUrlSync(coverUrl);
  if (syncBlob) {
    const blobPalette = await sampleImagePalette(syncBlob, false);
    if (blobPalette) {
      return cacheAndReturnPalette(coverUrl, blobPalette, thumbCoverUrl);
    }
  }
  const asyncBlob =
    (await getCachedCoverUrl(thumbCoverUrl).catch(() => null)) ||
    (thumbCoverUrl !== fullCoverUrl ? await getCachedCoverUrl(fullCoverUrl).catch(() => null) : null);
  if (asyncBlob) {
    const blobPalette = await sampleImagePalette(asyncBlob, false);
    if (blobPalette) {
      return cacheAndReturnPalette(coverUrl, blobPalette, thumbCoverUrl);
    }
  }

  const isLocalDataOrBlob = fullCoverUrl.startsWith("data:") || fullCoverUrl.startsWith("blob:");
  let isCrossOrigin = false;
  let isRemoteHttp = false;
  if (!isLocalDataOrBlob) {
    try {
      const resolvedUrl = new URL(fullCoverUrl, window.location.origin);
      isCrossOrigin = resolvedUrl.origin !== window.location.origin;
      isRemoteHttp =
        (resolvedUrl.protocol === "http:" || resolvedUrl.protocol === "https:") &&
        resolvedUrl.hostname !== "127.0.0.1" &&
        resolvedUrl.hostname !== "localhost";
    } catch {
      // Relative or malformed URLs load directly as same-origin
    }
  }

  // Sample lightweight thumb first when remote so color settles in milliseconds instead of waiting on 1200px art
  if (isRemoteHttp && thumbCoverUrl !== fullCoverUrl) {
    const thumbPalette = await sampleImagePalette(thumbCoverUrl, isCrossOrigin);
    if (thumbPalette) {
      return cacheAndReturnPalette(coverUrl, thumbPalette, thumbCoverUrl);
    }
  }

  const directPalette = await sampleImagePalette(fullCoverUrl, isCrossOrigin);
  if (directPalette) {
    return cacheAndReturnPalette(coverUrl, directPalette, thumbCoverUrl);
  }

  // Fallback for Chromium/WebView CORS cache poisoning (when OptimizedTrackImage previously cached
  // the remote cover without crossOrigin="anonymous") or CDNs missing Access-Control-Allow-Origin.
  if (isCrossOrigin && isRemoteHttp && !fullCoverUrl.includes("/api/stream/external-cover")) {
    const proxiedUrl = resolveMediaUrl(`/api/stream/external-cover?url=${encodeURIComponent(thumbCoverUrl)}`);
    let proxyCrossOrigin = false;
    try {
      proxyCrossOrigin = new URL(proxiedUrl, window.location.origin).origin !== window.location.origin;
    } catch {
      proxyCrossOrigin = false;
    }
    const proxiedPalette = await sampleImagePalette(proxiedUrl, proxyCrossOrigin);
    if (proxiedPalette) {
      return cacheAndReturnPalette(coverUrl, proxiedPalette, thumbCoverUrl);
    }
  }

  return null;
}
