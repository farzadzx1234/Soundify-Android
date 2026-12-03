export interface VerifiedPlayableStream {
  url: string;
  userAgent?: string;
  mimeType?: string;
  protocol?: string;
  source?: string;
  pageUrl?: string;
  durationSec?: number;
  savedAt: number;
  expiresAt: number;
}

const DEFAULT_CACHE_TTL_MS = 25 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;

const verifiedStreamStore = new Map<string, VerifiedPlayableStream>();

export function isNativeDownloadableStreamUrl(
  url?: string | null,
  mime?: string | null,
  protocol?: string | null,
): boolean {
  const cleanUrl = (url || "").trim().toLowerCase();
  if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) return false;
  if (cleanUrl.includes("/api/stream/external") || cleanUrl.includes("fallback-preview.mp3")) {
    return false;
  }
  const cleanMime = (mime || "").toLowerCase();
  if (cleanMime.includes("text/html") || cleanMime.includes("application/json")) {
    return false;
  }
  const cleanProto = (protocol || "").toLowerCase();
  if (cleanProto.includes("encrypted") || cleanProto.includes("drm")) {
    return false;
  }
  return true;
}

export function rememberVerifiedPlayableStream(
  trackId: string | null | undefined,
  entry: Omit<VerifiedPlayableStream, "savedAt" | "expiresAt">,
  ttlMs = DEFAULT_CACHE_TTL_MS,
): void {
  const cleanId = (trackId || "").trim();
  const cleanUrl = (entry.url || "").trim();
  if (!cleanId || !cleanUrl) return;
  if (!isNativeDownloadableStreamUrl(cleanUrl, entry.mimeType, entry.protocol)) {
    return;
  }
  if (verifiedStreamStore.size >= MAX_CACHE_ENTRIES && !verifiedStreamStore.has(cleanId)) {
    const oldestKey = verifiedStreamStore.keys().next().value;
    if (oldestKey) {
      verifiedStreamStore.delete(oldestKey);
    }
  }
  const now = Date.now();
  verifiedStreamStore.set(cleanId, {
    ...entry,
    url: cleanUrl,
    savedAt: now,
    expiresAt: now + Math.max(5_000, ttlMs),
  });
}

export function getVerifiedPlayableStream(trackId: string | null | undefined): VerifiedPlayableStream | null {
  const cleanId = (trackId || "").trim();
  if (!cleanId) return null;
  const hit = verifiedStreamStore.get(cleanId);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    verifiedStreamStore.delete(cleanId);
    return null;
  }
  return hit;
}

export function invalidateVerifiedPlayableStream(trackId: string | null | undefined): void {
  const cleanId = (trackId || "").trim();
  if (!cleanId) return;
  verifiedStreamStore.delete(cleanId);
}

export function clearVerifiedPlayableStreams(): void {
  verifiedStreamStore.clear();
}
