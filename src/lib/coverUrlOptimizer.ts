/**
 * Cover Art URL Optimizer & Proxy Unwrapper
 *
 * - Unwraps legacy `/api/stream/external-cover?url=...` proxy URLs so covers load directly
 *   from fast global CDNs (keeping the original proxy URL strictly as an onError fallback).
 * - Right-sizes artwork dimensions per UI slot (`thumb` for 44-64px rows / mosaic tiles,
 *   `card` for 140-220px cards, `hero` untouched) to slash transfer bytes and latency.
 */

export type CoverSizeHint = "thumb" | "card" | "hero";

export interface UnwrappedCoverUrl {
  directUrl: string;
  proxyFallbackUrl: string;
}

export function unwrapProxiedExternalCoverUrl(rawUrl: string): UnwrappedCoverUrl {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed || !trimmed.includes("/api/stream/external-cover")) {
    return { directUrl: trimmed, proxyFallbackUrl: "" };
  }

  try {
    const queryIdx = trimmed.indexOf("?");
    if (queryIdx < 0) {
      return { directUrl: trimmed, proxyFallbackUrl: "" };
    }
    const params = new URLSearchParams(trimmed.slice(queryIdx + 1));
    const inner = (params.get("url") || "").trim();
    if (inner.startsWith("https://") || inner.startsWith("http://")) {
      return { directUrl: inner, proxyFallbackUrl: trimmed };
    }
  } catch {
    // Fall through to raw URL
  }

  return { directUrl: trimmed, proxyFallbackUrl: "" };
}

export function optimizeCoverUrlForDisplay(
  rawUrl: string,
  size: CoverSizeHint = "card",
): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed || size === "hero") return trimmed;
  if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) {
    return trimmed;
  }

  // Never rewrite our own backend proxy URLs directly (unwrap them first if desired)
  if (trimmed.includes("/api/stream/external-cover")) {
    return trimmed;
  }

  if (size === "thumb") {
    // Deezer CDN: 1000x1000 / 500x500 -> 250x250
    if (trimmed.includes("dzcdn.net/")) {
      return trimmed.replace(
        /\/(?:1000x1000|500x500)(-[0-9a-f-]+)?\.(jpg|jpeg|png|webp)(?=$|\?)/i,
        "/250x250$1.$2",
      );
    }
    // SoundCloud CDN: t500x500 / original / crop -> t200x200
    if (trimmed.includes("sndcdn.com/")) {
      return trimmed.replace(
        /-(?:t500x500|original|crop)\.(jpg|jpeg|png|webp)(?=$|\?)/i,
        "-t200x200.$1",
      );
    }
    // Apple / iTunes mzstatic CDN: any NxNbb -> 200x200bb
    if (trimmed.includes("mzstatic.com/image/thumb/")) {
      return trimmed.replace(
        /\/\d+x\d+bb\.(jpg|jpeg|png|webp)(?=$|\?)/i,
        "/200x200bb.$1",
      );
    }
    // Spotify CDN: 640px (b273) / 1280px (82c1) -> 300px (1e02); mosaic 640 -> 300
    if (trimmed.includes("i.scdn.co/image/") || trimmed.includes("spotifycdn.com/image/")) {
      return trimmed.replace(
        /\/image\/ab67616d0000(?:b273|82c1)([0-9a-f]+)/i,
        "/image/ab67616d00001e02$1",
      );
    }
    if (trimmed.includes("mosaic.scdn.co/640/")) {
      return trimmed.replace("/640/", "/300/");
    }
    // YouTube thumbnails: maxresdefault / sddefault / hq720 -> mqdefault (320x180, fast 16:9)
    if (trimmed.includes("i.ytimg.com/vi/")) {
      return trimmed.replace(
        /\/(?:maxresdefault|sddefault|hq720)\.(jpg|webp)(?=$|\?)/i,
        "/mqdefault.jpg",
      );
    }
    // Google / YouTube Music thumbnails
    if (trimmed.includes("googleusercontent.com/")) {
      if (/=w\d+-h\d+/i.test(trimmed)) {
        return trimmed.replace(/=w\d+-h\d+/i, "=w226-h226");
      }
      return trimmed.replace(/=s\d+(-[a-z0-9-]+)?/i, "=s226$1");
    }
    return trimmed;
  }

  // size === "card"
  if (trimmed.includes("dzcdn.net/")) {
    return trimmed.replace(
      /\/1000x1000(-[0-9a-f-]+)?\.(jpg|jpeg|png|webp)(?=$|\?)/i,
      "/500x500$1.$2",
    );
  }
  if (trimmed.includes("sndcdn.com/")) {
    return trimmed.replace(
      /-(?:t500x500|original|crop)\.(jpg|jpeg|png|webp)(?=$|\?)/i,
      "-t300x300.$1",
    );
  }
  if (trimmed.includes("mzstatic.com/image/thumb/")) {
    return trimmed.replace(
      /\/\d+x\d+bb\.(jpg|jpeg|png|webp)(?=$|\?)/i,
      "/300x300bb.$1",
    );
  }
  if (trimmed.includes("i.scdn.co/image/") || trimmed.includes("spotifycdn.com/image/")) {
    return trimmed.replace(
      /\/image\/ab67616d0000(?:b273|82c1)([0-9a-f]+)/i,
      "/image/ab67616d00001e02$1",
    );
  }
  if (trimmed.includes("mosaic.scdn.co/640/")) {
    return trimmed.replace("/640/", "/300/");
  }
  if (trimmed.includes("i.ytimg.com/vi/")) {
    return trimmed.replace(
      /\/(?:maxresdefault|hq720)\.(jpg|webp)(?=$|\?)/i,
      "/mqdefault.jpg",
    );
  }
  if (trimmed.includes("googleusercontent.com/")) {
    if (/=w\d+-h\d+/i.test(trimmed)) {
      return trimmed.replace(/=w\d+-h\d+/i, "=w360-h360");
    }
    return trimmed.replace(/=s\d+(-[a-z0-9-]+)?/i, "=s360$1");
  }

  return trimmed;
}

export function isSlowCoverCdn(url: string | null | undefined): boolean {
  const clean = (url || "").trim().toLowerCase();
  if (!clean) return true;
  return (
    clean.includes("mzstatic.com") ||
    clean.includes("/api/stream/external-cover") ||
    clean.includes("unsplash.com")
  );
}
