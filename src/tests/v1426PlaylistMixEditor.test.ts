import { describe, expect, it, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  applyPresetToTransition,
  camelotToMusicalKey,
  createDefaultTransitionConfig,
  evaluateHarmonicCompatibility,
  evaluateTransitionCurveGains,
  getActivePlaylistMixTransition,
  getPlaylistTransition,
  MIX_TRANSITION_PRESETS,
  resetPlaylistTransition,
  savePlaylistTransition,
  setPlaylistMixEnabled,
  snapTimeToNearestBeat,
  sortTracksForHarmonicMix,
  type TrackMixProfile,
} from "@/lib/playlistMixTransitions";
import type { Track } from "@/lib/types";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

function makeTrack(id: string, title: string, genre = "Electronic"): Track {
  return {
    id,
    title,
    titleFa: title,
    artistId: `art-${id}`,
    artistName: "Artist",
    artistNameFa: "Artist",
    artistAvatarColor: "#10b981",
    album: "Album",
    albumFa: "Album",
    genre,
    mood: "Energetic",
    durationSec: 200,
    audioUrl: `https://example.com/${id}.mp3`,
    coverUrl: "",
    accentColor: "#10b981",
    waveform: [],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 0,
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
  };
}

function makeProfile(id: string, bpm: number, num: number, letter: "A" | "B"): TrackMixProfile {
  return {
    trackId: id,
    bpm,
    camelotCode: `${num}${letter}`,
    camelotNum: num,
    camelotLetter: letter,
    musicalKey: camelotToMusicalKey(`${num}${letter}`),
    lufs: -11,
    durationSec: 200,
    outroStartSec: 170,
    outroBars: [0.5],
    introBars: [0.5],
    outroBeatsSec: [170, 170.5, 171],
    introBeatsSec: [0, 0.5, 1],
    analyzedAt: Date.now(),
    isRealPcm: true,
  };
}

describe("v1.4.26 Spotify-style Mixed Playlists & Dual-Waveform Transition Editor", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
    };
    const mockWindow = {
      localStorage: mockStorage,
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as unknown as { window?: unknown }).window = mockWindow;
  });

  it("1. maps Camelot codes to musical keys and evaluates harmonic + BPM compatibility accurately", () => {
    expect(camelotToMusicalKey("8A")).toBe("Am");
    expect(camelotToMusicalKey("8B")).toBe("C");
    expect(camelotToMusicalKey("11A")).toBe("F#m");

    const perfect = evaluateHarmonicCompatibility(
      makeProfile("a", 124, 8, "A"),
      makeProfile("b", 125, 8, "A"),
    );
    expect(perfect.tier).toBe("perfect");
    expect(perfect.camelotDist).toBe(0);

    const halfTime = evaluateHarmonicCompatibility(
      makeProfile("a", 140, 9, "A"),
      makeProfile("b", 70, 10, "A"),
    );
    expect(halfTime.bpmDelta).toBe(0);
    expect(halfTime.tier).toBe("perfect");

    const clash = evaluateHarmonicCompatibility(
      makeProfile("a", 90, 1, "A"),
      makeProfile("b", 132, 6, "B"),
    );
    expect(clash.tier).toBe("clash");
  });

  it("2. sorts playlist tracks harmonically by Camelot Key and BPM flow", () => {
    const tracks = [makeTrack("t1", "Start"), makeTrack("t2", "Far"), makeTrack("t3", "Match")];
    const profiles: Record<string, TrackMixProfile> = {
      t1: makeProfile("t1", 124, 8, "A"),
      t2: makeProfile("t2", 92, 3, "B"),
      t3: makeProfile("t3", 125, 9, "A"),
    };
    const sorted = sortTracksForHarmonicMix(tracks, profiles);
    expect(sorted.map((t) => t.id)).toEqual(["t1", "t3", "t2"]);
  });

  it("3. snaps dragged waveform points magnetically to nearest beat within threshold", () => {
    const snapped = snapTimeToNearestBeat(170.58, [170, 170.5, 171], 0.5, 0.22);
    expect(snapped.snapped).toBe(true);
    expect(snapped.timeSec).toBe(170.5);

    const unsnapped = snapTimeToNearestBeat(170.25, [170, 170.5, 171], 0.5, 0.12);
    expect(unsnapped.snapped).toBe(false);
  });

  it("4. evaluates volume curves, Bass Swap EQ, and LP/HP effects smoothly across [0, 1]", () => {
    expect(MIX_TRANSITION_PRESETS.length).toBeGreaterThanOrEqual(7);
    const bassSwap = applyPresetToTransition(createDefaultTransitionConfig("a", "b"), "bass-swap");
    const early = evaluateTransitionCurveGains(bassSwap, 0.05);
    const late = evaluateTransitionCurveGains(bassSwap, 0.95);
    expect(early.outGain).toBeGreaterThan(late.outGain);
    expect(late.inGain).toBeGreaterThan(early.inGain);
    expect(early.outLowDb).toBeGreaterThan(late.outLowDb);
    expect(late.inLowDb).toBeGreaterThan(early.inLowDb);

    const sweep = applyPresetToTransition(createDefaultTransitionConfig("a", "b"), "filter-sweep");
    const mid = evaluateTransitionCurveGains(sweep, 0.6);
    expect(mid.outLowPassHz).toBeLessThan(12000);
    expect(mid.inHighPassHz).toBeGreaterThan(40);
  });

  it("5. persists per-playlist Mix toggle and custom transitions and exposes active playback lookup", () => {
    setPlaylistMixEnabled("cpl-test", false);
    expect(getActivePlaylistMixTransition("playlist:cpl-test", "a", "b")).toBeNull();

    setPlaylistMixEnabled("cpl-test", true);
    const cfg = applyPresetToTransition(createDefaultTransitionConfig("a", "b"), "rise");
    cfg.overlapSec = 9.5;
    cfg.inPointSec = 2.0;
    savePlaylistTransition("cpl-test", cfg);

    const loaded = getPlaylistTransition("cpl-test", "a", "b");
    expect(loaded.preset).toBe("rise");
    expect(loaded.overlapSec).toBe(9.5);
    expect(loaded.inPointSec).toBe(2.0);

    const active = getActivePlaylistMixTransition("playlist:cpl-test", "a", "b");
    expect(active?.preset).toBe("rise");

    resetPlaylistTransition("cpl-test", "a", "b");
    expect(getPlaylistTransition("cpl-test", "a", "b").preset).toBe("auto");
  });

  it("6. wires Playlist Mix DSP & analyzer cleanly into Android Java, PlayerContext, and PlaylistClient", () => {
    const analyzer = readRel("android/app/src/main/java/com/soundify/app/media/AutoMixPcmAnalyzer.java");
    const dsp = readRel("android/app/src/main/java/com/soundify/app/media/AutoMixDspProcessor.java");
    const svc = readRel("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    const plugin = readRel("android/app/src/main/java/com/soundify/app/media/NativeAudioPlugin.java");
    const playerCtx = readRel("src/context/PlayerContext.tsx");
    const playlistClient = readRel("src/app/playlist/[id]/PlaylistClient.tsx");

    expect(analyzer).toContain("public static TrackMixProfileNative analyzeSingleTrackProfile(");
    expect(analyzer).toContain("public final boolean isCustomPlaylistMix;");
    expect(dsp).toContain("public void setLowPassHz(float hz)");
    expect(dsp).toContain("public void setCustomBandGains(float lowGain, float midGain, float highGain)");
    expect(dsp).toContain("public void clearCustomMixDsp()");
    expect(svc).toContain("crossfadeIsCustomMix");
    expect(svc).toContain("activePlan.isCustomPlaylistMix");
    expect(plugin).toContain("public void analyzeTrackMixProfile(PluginCall call)");
    expect(playerCtx).toContain("getActivePlaylistMixTransition");
    expect(playerCtx).toContain("nativeAudioScheduleAutoMixPlan");
    expect(playlistClient).toContain("PlaylistMixTrackList");
    expect(playlistClient).toContain("PlaylistMixEditorSheet");
    expect(playlistClient).toContain("setPlaylistMixEnabled");
  });
});
