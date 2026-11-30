/**
 * Animated Cover Artwork (Motion Canvas) Client & Cache
 *
 * Bridges to native `MotionArtworkPlugin` on Android, maintains an in-memory 64-entry
 * LRU cache (including negative misses), and exposes the persistent user preference
 * (`soundify_motion_artwork`, enabled by default).
 */

import { useEffect, useState } from "react";
import { isAndroidNative } from "./androidBridge";
import type { Track } from "./types";

export const MOTION_ARTWORK_STORAGE_KEY = "soundify_motion_artwork";
export const MOTION_ARTWORK_CHANGED_EVENT = "soundify-motion-artwork-changed";

export interface MotionArtworkResult {
  found: boolean;
  url?: string;
  source?: "tidal" | "apple";
  isHls?: boolean;
}

interface MotionArtworkNativePlugin {
  lookup?: (options: {
    title: string;
    artist: string;
    album?: string;
    trackId?: string;
  }) => Promise<{
    ok?: boolean;
    found?: boolean;
    url?: string;
    source?: "tidal" | "apple";
    isHls?: boolean;
  }>;
}

const LRU_LIMIT = 64;
const motionLruCache = new Map<string, MotionArtworkResult>();

export function clearMotionArtworkCache(): void {
  motionLruCache.clear();
}

function setLruEntry(key: string, val: MotionArtworkResult): void {
  if (motionLruCache.has(key)) {
    motionLruCache.delete(key);
  } else if (motionLruCache.size >= LRU_LIMIT) {
    const oldest = motionLruCache.keys().next().value;
    if (oldest !== undefined) motionLruCache.delete(oldest);
  }
  motionLruCache.set(key, val);
}

function getMotionArtworkNativePlugin(): MotionArtworkNativePlugin | null {
  if (!isAndroidNative()) return null;
  const win =
    typeof window !== "undefined"
      ? window
      : (globalThis as unknown as { window?: Window & typeof globalThis }).window;
  const plugins = win?.Capacitor?.Plugins as Record<string, unknown> | undefined;
  return (plugins?.MotionArtwork as MotionArtworkNativePlugin) || null;
}

export function getMotionArtworkEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(MOTION_ARTWORK_STORAGE_KEY);
    if (raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function setMotionArtworkEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MOTION_ARTWORK_STORAGE_KEY, String(enabled));
    window.dispatchEvent(new CustomEvent(MOTION_ARTWORK_CHANGED_EVENT, { detail: enabled }));
  } catch {}
}

export function useMotionArtworkEnabled(): boolean {
  const [enabled, setEnabled] = useState<boolean>(() => getMotionArtworkEnabled());

  useEffect(() => {
    const sync = () => setEnabled(getMotionArtworkEnabled());
    window.addEventListener(MOTION_ARTWORK_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(MOTION_ARTWORK_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return enabled;
}

export async function lookupMotionArtwork(track: Track | null | undefined): Promise<MotionArtworkResult> {
  if (!track || !track.title || !track.artistName) {
    return { found: false };
  }

  const key = track.id || `${track.title.trim().toLowerCase()}|${track.artistName.trim().toLowerCase()}`;
  const cached = motionLruCache.get(key);
  if (cached) {
    setLruEntry(key, cached);
    return cached;
  }

  const plugin = getMotionArtworkNativePlugin();
  if (!plugin?.lookup) {
    return { found: false };
  }

  try {
    const res = await plugin.lookup({
      title: track.title,
      artist: track.artistName,
      album: track.album || "",
      trackId: track.id,
    });
    const normalized: MotionArtworkResult =
      res?.ok && res?.found && res?.url
        ? {
            found: true,
            url: res.url,
            source: res.source === "apple" ? "apple" : "tidal",
            isHls: Boolean(res.isHls),
          }
        : { found: false };
    setLruEntry(key, normalized);
    return normalized;
  } catch {
    const miss: MotionArtworkResult = { found: false };
    setLruEntry(key, miss);
    return miss;
  }
}
