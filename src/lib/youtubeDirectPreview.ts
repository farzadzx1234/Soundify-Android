"use client";

import { useEffect, useState } from "react";
import type { Track } from "@/lib/types";

export const YT_VIDEO_PREVIEW_KEY = "soundify_yt_video_preview";
const LOCAL_PREF_EVENT = "soundify-local-pref-change";

let cachedDirectReachable: boolean | null = null;
let cachedProbeAt = 0;
const PROBE_TTL_MS = 180_000;

export function getYouTubeVideoPreviewEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(YT_VIDEO_PREVIEW_KEY) === "true";
  } catch {
    return false;
  }
}

export function setYouTubeVideoPreviewEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(YT_VIDEO_PREVIEW_KEY, String(enabled));
    window.dispatchEvent(new CustomEvent(LOCAL_PREF_EVENT, { detail: { key: YT_VIDEO_PREVIEW_KEY, val: enabled } }));
  } catch {}
}

export function useYouTubeVideoPreviewEnabled(): boolean {
  const [enabled, setEnabled] = useState<boolean>(() => getYouTubeVideoPreviewEnabled());

  useEffect(() => {
    const sync = () => setEnabled(getYouTubeVideoPreviewEnabled());
    window.addEventListener("storage", sync);
    window.addEventListener(LOCAL_PREF_EVENT, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(LOCAL_PREF_EVENT, sync);
    };
  }, []);

  return enabled;
}

/**
 * Probes direct YouTube reachability straight from the user's phone (no backend proxy).
 * Returns false quickly when YouTube is filtered/unreachable.
 */
export async function probeDirectYouTubeAccess(force = false): Promise<boolean> {
  if (typeof window === "undefined" || typeof fetch === "undefined") return false;
  const now = Date.now();
  if (!force && cachedDirectReachable !== null && now - cachedProbeAt < PROBE_TTL_MS) {
    return cachedDirectReachable;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 2600);
  try {
    await fetch("https://www.youtube.com/favicon.ico", {
      method: "GET",
      mode: "no-cors",
      cache: "no-store",
      signal: controller.signal,
    });
    cachedDirectReachable = true;
    cachedProbeAt = Date.now();
    return true;
  } catch {
    cachedDirectReachable = false;
    cachedProbeAt = Date.now();
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export function extractYouTubeVideoIdForPreview(track: Pick<Track, "id" | "pageUrl" | "audioUrl" | "coverUrl"> | null | undefined): string | null {
  if (!track) return null;
  const candidates = [track.pageUrl, track.coverUrl, track.audioUrl, track.id].filter(Boolean) as string[];
  for (const raw of candidates) {
    const ytUrlMatch = raw.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/|i\.ytimg\.com\/vi\/)([A-Za-z0-9_-]{11})/);
    if (ytUrlMatch?.[1]) return ytUrlMatch[1];
    const idPrefixMatch = raw.match(/^(?:yt[_:-]|ext_yt_)([A-Za-z0-9_-]{11})$/);
    if (idPrefixMatch?.[1]) return idPrefixMatch[1];
  }
  return null;
}

export function computeYouTubePreviewClipWindow(durationSec?: number, seed?: number): { startSec: number; endSec: number } {
  const safeDuration = Number.isFinite(durationSec) && (durationSec || 0) > 40 ? Number(durationSec) : 180;
  const minStart = 24;
  const maxStart = Math.max(minStart + 10, Math.min(120, Math.floor(safeDuration - 22)));
  const r = typeof seed === "number" && Number.isFinite(seed) ? Math.abs(seed % 1) : Math.random();
  const startSec = Math.floor(minStart + r * (maxStart - minStart));
  return { startSec, endSec: startSec + 10 };
}
