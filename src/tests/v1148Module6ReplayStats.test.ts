import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  getReplaySummary,
  type ListeningProfile,
  type ReplayLogStore,
} from "@/lib/listeningPersonalization";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Module 6: Soundify Replay (Monthly / Yearly / All-Time Summary)", () => {
  it("aggregates monthly, yearly, and all-time stats accurately with ranked top tracks & artists", () => {
    const store: ReplayLogStore = {
      months: {
        "2026-11": {
          secondsListened: 900,
          playsCount: 5,
          tracks: {
            t1: {
              trackId: "t1",
              title: "Song One",
              artistName: "Artist A",
              canonicalArtistKey: "artist a",
              genre: "Rap",
              plays: 5,
              seconds: 900,
            },
          },
          artists: {
            "artist a": {
              key: "artist a",
              displayName: "Artist A",
              plays: 5,
              seconds: 900,
            },
          },
          genres: { Rap: 5 },
        },
        "2026-12": {
          secondsListened: 1800,
          playsCount: 8,
          tracks: {
            t2: {
              trackId: "t2",
              title: "Song Two",
              artistName: "Artist B",
              canonicalArtistKey: "artist b",
              genre: "Pop",
              plays: 8,
              seconds: 1800,
            },
          },
          artists: {
            "artist b": {
              key: "artist b",
              displayName: "Artist B",
              plays: 8,
              seconds: 1800,
            },
          },
          genres: { Pop: 8 },
        },
        "2025-10": {
          secondsListened: 600,
          playsCount: 2,
          tracks: {
            t3: {
              trackId: "t3",
              title: "Song Three",
              artistName: "Artist A",
              canonicalArtistKey: "artist a",
              genre: "Rap",
              plays: 2,
              seconds: 600,
            },
          },
          artists: {
            "artist a": {
              key: "artist a",
              displayName: "Artist A",
              plays: 2,
              seconds: 600,
            },
          },
          genres: { Rap: 2 },
        },
      },
    };

    const monthOnly = getReplaySummary("month", "2026-12", "en", store);
    expect(monthOnly.totalSeconds).toBe(1800);
    expect(monthOnly.totalPlays).toBe(8);
    expect(monthOnly.topTracks[0]?.trackId).toBe("t2");
    expect(monthOnly.topArtists[0]?.displayName).toBe("Artist B");

    const year2026 = getReplaySummary("year", "2026-12", "en", store);
    expect(year2026.totalSeconds).toBe(2700);
    expect(year2026.totalPlays).toBe(13);
    expect(year2026.topTracks.map((t) => t.trackId)).toEqual(["t2", "t1"]);

    const allTime = getReplaySummary("all", "2026-12", "en", store);
    expect(allTime.totalSeconds).toBe(3300);
    expect(allTime.totalPlays).toBe(15);
    expect(allTime.topGenres[0]).toEqual({ genre: "Pop", plays: 8 });
  });

  it("backfills gracefully from legacy ListeningProfile when Replay store has zero entries", () => {
    const legacy: ListeningProfile = {
      tracks: {
        leg1: {
          trackId: "leg1",
          title: "Legacy Hit",
          artistName: "Sorena",
          canonicalArtistKey: "sorena",
          genre: "Hip-Hop",
          plays: 4,
          lastPlayedAt: 1700000000000,
        },
      },
      artists: { sorena: 4 },
      genres: { "hip-hop": 4 },
      moods: {},
      totalListens: 4,
    };

    const summary = getReplaySummary("all", "2026-12", "fa", { months: {} }, legacy);
    expect(summary.estimatedFromLegacy).toBe(true);
    expect(summary.totalPlays).toBe(4);
    expect(summary.topTracks[0]?.trackId).toBe("leg1");
    expect(summary.topArtists[0]?.displayName).toBe("Sorena");
  });

  it("wires ReplayModal, PlayerContext seconds accumulator, Library, and Settings entries", () => {
    const player = readRepoFile("src/context/PlayerContext.tsx");
    expect(player).toContain("recordReplaySeconds");
    expect(player).toContain("replaySecondsAccumRef");

    const shell = readRepoFile("src/components/AppShell.tsx");
    expect(shell).toContain("<ReplayModal />");

    const lgShell = readRepoFile("src/liquidglass/LiquidGlassShell.tsx");
    expect(lgShell).toContain("<ReplayModal />");

    const replayModal = readRepoFile("src/components/ReplayModal.tsx");
    expect(replayModal).toContain("sf-picker-dialog");
    expect(replayModal).toContain("showModal()");
    expect(replayModal).toContain("OptimizedTrackImage");
    expect(replayModal).toContain("var(--sab,env(safe-area-inset-bottom,0px))");
    expect(replayModal).not.toContain("پربازدیدترین آهنگ‌ها");

    const library = readRepoFile("src/app/library/page.tsx");
    expect(library).toContain("openReplayModal()");

    const settings = readRepoFile("src/app/settings/page.tsx");
    expect(settings).toContain("openReplayModal()");
  });
});
