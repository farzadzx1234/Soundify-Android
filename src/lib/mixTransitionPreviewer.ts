"use client";

import { resolveMediaUrl } from "./api";
import { getDownloadedTrackBlobUrl } from "./offlineAudioStorage";
import { getVerifiedPlayableStream } from "./verifiedStreamCache";
import {
  evaluateTransitionCurveGains,
  type PlaylistTransitionConfig,
} from "./playlistMixTransitions";
import type { Track } from "./types";

export type PreviewPlaybackState = "idle" | "loading" | "playing" | "error";

export interface PreviewTickInfo {
  elapsedSec: number;
  totalSec: number;
  progressInOverlap: number; // <0 before overlap, 0..1 inside overlap
  leadInSec: number;
}

interface DeckNodes {
  audio: HTMLAudioElement;
  source: MediaElementAudioSourceNode | null;
  low: BiquadFilterNode | null;
  mid: BiquadFilterNode | null;
  high: BiquadFilterNode | null;
  fxFilter: BiquadFilterNode | null;
  gain: GainNode | null;
}

const LEAD_IN_SEC = 3.0;
const TAIL_AFTER_SEC = 2.0;

async function resolvePreviewAudioUrl(track: Track): Promise<string> {
  if (!track?.id) return "";
  try {
    const offlineBlob = await getDownloadedTrackBlobUrl(track.id);
    if (offlineBlob) return offlineBlob;
  } catch {}
  const verified = getVerifiedPlayableStream(track.id);
  if (verified?.url) return verified.url;
  if (
    track.audioUrl?.startsWith("blob:") ||
    track.audioUrl?.startsWith("data:") ||
    track.audioUrl?.startsWith("content://") ||
    track.audioUrl?.startsWith("file://")
  ) {
    return track.audioUrl;
  }
  const resolved = resolveMediaUrl(track.audioUrl || "");
  if (resolved && !resolved.includes("/api/stream/external")) {
    return resolved;
  }
  return "";
}

function createDeckNodes(ctx: AudioContext | null, master: AudioNode | null, url: string, isOutDeck: boolean): DeckNodes {
  const audio = new Audio();
  audio.preload = "auto";
  if (url.startsWith("http://") || url.startsWith("https://")) {
    audio.crossOrigin = "anonymous";
  }
  audio.src = url;

  if (!ctx || !master) {
    return { audio, source: null, low: null, mid: null, high: null, fxFilter: null, gain: null };
  }

  try {
    const source = ctx.createMediaElementSource(audio);
    const low = ctx.createBiquadFilter();
    low.type = "lowshelf";
    low.frequency.value = 140;

    const mid = ctx.createBiquadFilter();
    mid.type = "peaking";
    mid.frequency.value = 1100;
    mid.Q.value = 0.85;

    const high = ctx.createBiquadFilter();
    high.type = "highshelf";
    high.frequency.value = 3200;

    const fxFilter = ctx.createBiquadFilter();
    fxFilter.type = isOutDeck ? "lowpass" : "highpass";
    fxFilter.frequency.value = isOutDeck ? 20000 : 20;
    fxFilter.Q.value = 0.85;

    const gain = ctx.createGain();
    gain.gain.value = isOutDeck ? 1 : 0;

    source.connect(low);
    low.connect(mid);
    mid.connect(high);
    high.connect(fxFilter);
    fxFilter.connect(gain);
    gain.connect(master);

    return { audio, source, low, mid, high, fxFilter, gain };
  } catch {
    return { audio, source: null, low: null, mid: null, high: null, fxFilter: null, gain: null };
  }
}

export class MixTransitionPreviewController {
  private ctx: AudioContext | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private deckA: DeckNodes | null = null;
  private deckB: DeckNodes | null = null;
  private rafId: number | null = null;
  private activeConfig: PlaylistTransitionConfig | null = null;
  private startedAtPerfMs = 0;
  private deckBTriggered = false;
  private durationA = 180;
  private sessionId = 0;
  private onStateChange: ((state: PreviewPlaybackState, err?: string) => void) | null = null;

  public updateConfigLive(config: PlaylistTransitionConfig): void {
    this.activeConfig = config;
  }

  public stop(): void {
    this.sessionId++;
    if (this.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.deckBTriggered = false;
    for (const d of [this.deckA, this.deckB]) {
      if (!d) continue;
      try {
        d.audio.pause();
        d.audio.removeAttribute("src");
        d.audio.load();
      } catch {}
      try {
        d.source?.disconnect();
        d.low?.disconnect();
        d.mid?.disconnect();
        d.high?.disconnect();
        d.fxFilter?.disconnect();
        d.gain?.disconnect();
      } catch {}
    }
    this.deckA = null;
    this.deckB = null;
    if (this.limiter) {
      try {
        this.limiter.disconnect();
      } catch {}
      this.limiter = null;
    }
    if (this.ctx) {
      try {
        void this.ctx.close();
      } catch {}
      this.ctx = null;
    }
    this.onStateChange?.("idle");
    this.onStateChange = null;
  }

  public async start(
    trackA: Track,
    trackB: Track,
    config: PlaylistTransitionConfig,
    onTick: (info: PreviewTickInfo) => void,
    onStateChange: (state: PreviewPlaybackState, err?: string) => void,
  ): Promise<void> {
    this.stop();
    const mySession = this.sessionId;
    this.activeConfig = config;
    this.onStateChange = onStateChange;
    this.durationA = Number.isFinite(trackA.durationSec) && trackA.durationSec > 10 ? trackA.durationSec : 180;
    onStateChange("loading");

    const [urlA, urlB] = await Promise.all([
      resolvePreviewAudioUrl(trackA),
      resolvePreviewAudioUrl(trackB),
    ]);

    if (mySession !== this.sessionId) return;
    if (!urlA || !urlB) {
      onStateChange("error", "stream_unavailable");
      return;
    }

    if (typeof window !== "undefined") {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        try {
          this.ctx = new AudioCtx();
          const lim = this.ctx.createDynamicsCompressor();
          lim.threshold.value = -0.5;
          lim.knee.value = 3;
          lim.ratio.value = 18;
          lim.attack.value = 0.002;
          lim.release.value = 0.05;
          lim.connect(this.ctx.destination);
          this.limiter = lim;
          if (this.ctx.state === "suspended") {
            void this.ctx.resume().catch(() => {});
          }
        } catch {
          this.ctx = null;
          this.limiter = null;
        }
      }
    }

    this.deckA = createDeckNodes(this.ctx, this.limiter, urlA, true);
    this.deckB = createDeckNodes(this.ctx, this.limiter, urlB, false);

    const outStart =
      config.outPointSec >= 0
        ? Math.max(0, Math.min(Math.max(0, this.durationA - 2), config.outPointSec))
        : Math.max(0, this.durationA - config.overlapSec);
    const cueA = Math.max(0, outStart - LEAD_IN_SEC);
    const cueB = Math.max(0, config.inPointSec);

    const waitReady = (audio: HTMLAudioElement) =>
      new Promise<void>((resolve) => {
        if (audio.readyState >= 2) {
          resolve();
          return;
        }
        const done = () => {
          audio.removeEventListener("canplay", done);
          audio.removeEventListener("loadeddata", done);
          audio.removeEventListener("error", done);
          window.clearTimeout(timer);
          resolve();
        };
        const timer = window.setTimeout(done, 4500);
        audio.addEventListener("canplay", done, { once: true });
        audio.addEventListener("loadeddata", done, { once: true });
        audio.addEventListener("error", done, { once: true });
        try {
          audio.load();
        } catch {}
      });

    await Promise.all([waitReady(this.deckA.audio), waitReady(this.deckB.audio)]);
    if (mySession !== this.sessionId || !this.deckA || !this.deckB) return;

    try {
      this.deckA.audio.currentTime = cueA;
    } catch {}
    try {
      this.deckB.audio.currentTime = cueB;
    } catch {}

    this.deckBTriggered = false;
    try {
      await this.deckA.audio.play();
    } catch {
      onStateChange("error", "play_blocked");
      return;
    }
    if (mySession !== this.sessionId) return;

    this.startedAtPerfMs = performance.now();
    onStateChange("playing");

    const tick = () => {
      if (mySession !== this.sessionId || !this.deckA || !this.deckB || !this.activeConfig) {
        return;
      }
      const cfg = this.activeConfig;
      const elapsedSec = (performance.now() - this.startedAtPerfMs) / 1000;
      const overlapSec = Math.max(1.5, Math.min(16, cfg.overlapSec));
      const totalSec = LEAD_IN_SEC + overlapSec + TAIL_AFTER_SEC;
      const progress = (elapsedSec - LEAD_IN_SEC) / overlapSec;

      if (progress >= 0 && !this.deckBTriggered) {
        this.deckBTriggered = true;
        try {
          this.deckB.audio.currentTime = Math.max(0, cfg.inPointSec);
        } catch {}
        void this.deckB.audio.play().catch(() => {});
      }

      const clampedP = Math.max(0, Math.min(1, progress));
      const sample = evaluateTransitionCurveGains(cfg, progress < 0 ? 0 : clampedP);
      const nowT = this.ctx?.currentTime ?? 0;

      if (this.deckA.gain && this.ctx) {
        this.deckA.gain.gain.setTargetAtTime(progress < 0 ? 1 : sample.outGain, nowT, 0.015);
        this.deckA.low?.gain.setTargetAtTime(progress < 0 ? 0 : sample.outLowDb, nowT, 0.02);
        this.deckA.mid?.gain.setTargetAtTime(progress < 0 ? 0 : sample.outMidDb, nowT, 0.02);
        this.deckA.high?.gain.setTargetAtTime(progress < 0 ? 0 : sample.outHighDb, nowT, 0.02);
        this.deckA.fxFilter?.frequency.setTargetAtTime(progress < 0 ? 20000 : sample.outLowPassHz, nowT, 0.025);
        this.deckA.audio.volume = 1;
      } else {
        this.deckA.audio.volume = Math.max(0, Math.min(1, progress < 0 ? 1 : sample.outGain));
      }

      if (this.deckB.gain && this.ctx) {
        this.deckB.gain.gain.setTargetAtTime(progress < 0 ? 0 : sample.inGain, nowT, 0.015);
        this.deckB.low?.gain.setTargetAtTime(progress < 0 ? 0 : sample.inLowDb, nowT, 0.02);
        this.deckB.high?.gain.setTargetAtTime(progress < 0 ? 0 : sample.inHighDb, nowT, 0.02);
        this.deckB.fxFilter?.frequency.setTargetAtTime(progress < 0 ? 20 : sample.inHighPassHz, nowT, 0.025);
        this.deckB.audio.volume = 1;
      } else {
        this.deckB.audio.volume = Math.max(0, Math.min(1, progress < 0 ? 0 : sample.inGain));
      }

      onTick({
        elapsedSec,
        totalSec,
        progressInOverlap: progress,
        leadInSec: LEAD_IN_SEC,
      });

      if (elapsedSec >= totalSec) {
        this.stop();
        return;
      }
      this.rafId = window.requestAnimationFrame(tick);
    };

    this.rafId = window.requestAnimationFrame(tick);
  }
}
