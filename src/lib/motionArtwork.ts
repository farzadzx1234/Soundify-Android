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
  source?: "tidal" | "apple" | "community";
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
    source?: "tidal" | "apple" | "community";
    isHls?: boolean;
  }>;
  lookupArtist?: (options: {
    artist: string;
  }) => Promise<{
    ok?: boolean;
    found?: boolean;
    url?: string;
    source?: "tidal" | "apple" | "community";
  }>;
}

const LRU_LIMIT = 64;
const ARTIST_LRU_LIMIT = 32;
const motionLruCache = new Map<string, MotionArtworkResult>();
const artistMotionLruCache = new Map<string, MotionArtworkResult>();

export function clearMotionArtworkCache(): void {
  motionLruCache.clear();
  artistMotionLruCache.clear();
}

function setBoundedLruEntry(
  cache: Map<string, MotionArtworkResult>,
  limit: number,
  key: string,
  val: MotionArtworkResult,
): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, val);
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
    setBoundedLruEntry(motionLruCache, LRU_LIMIT, key, cached);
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
    if (!res?.ok) {
      return { found: false };
    }
    const normalized: MotionArtworkResult =
      res.found && res.url
        ? {
            found: true,
            url: res.url,
            source: res.source === "apple" ? "apple" : res.source === "community" ? "community" : "tidal",
            isHls: Boolean(res.isHls),
          }
        : { found: false };
    setBoundedLruEntry(motionLruCache, LRU_LIMIT, key, normalized);
    return normalized;
  } catch {
    return { found: false };
  }
}

export async function lookupArtistMotionArtwork(
  artistName: string | null | undefined,
): Promise<MotionArtworkResult> {
  const cleanArtist = (artistName || "").trim();
  if (!cleanArtist) {
    return { found: false };
  }

  const key = cleanArtist.toLowerCase();
  const cached = artistMotionLruCache.get(key);
  if (cached) {
    setBoundedLruEntry(artistMotionLruCache, ARTIST_LRU_LIMIT, key, cached);
    return cached;
  }

  const plugin = getMotionArtworkNativePlugin();
  if (!plugin?.lookupArtist) {
    return { found: false };
  }

  try {
    const res = await plugin.lookupArtist({ artist: cleanArtist });
    if (!res?.ok) {
      return { found: false };
    }
    const normalized: MotionArtworkResult =
      res.found && res.url
        ? {
            found: true,
            url: res.url,
            source: res.source === "tidal" ? "tidal" : "apple",
          }
        : { found: false };
    setBoundedLruEntry(artistMotionLruCache, ARTIST_LRU_LIMIT, key, normalized);
    return normalized;
  } catch {
    return { found: false };
  }
}
