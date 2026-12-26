import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildLiveAutocompleteSuggestions } from "@/lib/searchAutocomplete";
import type { Track } from "@/lib/types";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeTrack(overrides: Partial<Track>): Track {
  return {
    id: overrides.id || "t1",
    title: overrides.title || "Track",
    artistId: overrides.artistId || "a1",
    artistName: overrides.artistName || "Artist",
    artistAvatarColor: overrides.artistAvatarColor || "#6366f1",
    album: overrides.album || "Single",
    genre: overrides.genre || "Pop",
    mood: overrides.mood || "Chill",
    durationSec: overrides.durationSec ?? 180,
    coverUrl: overrides.coverUrl || "https://example.com/cover.jpg",
    audioUrl: overrides.audioUrl || "https://example.com/audio.mp3",
    ...overrides,
  } as Track;
}

describe("Updater concentric rounded-square progress ring & Apple-style search autocomplete", () => {
  it("replaces clipped circular SVG behind rounded-square Soundify icon with concentric squircle path", () => {
    const src = read("src/components/AppUpdateDialog.tsx");
    expect(src).toContain("squirclePath");
    expect(src).toContain("pathLength={100}");
    expect(src).toContain("sf-update-ring-sweep");
    expect(src).toContain("h-16 w-16");
    expect(src).toContain("h-[50px] w-[50px]");
    expect(src).not.toContain('r="29"');
    expect(src).not.toContain("ringCircumference = 182.21");
  });

  it("renders calm Apple-style SearchAutocompletePanel with CORS-free native artist avatars and inset dividers", () => {
    const panel = read("src/components/SearchAutocompletePanel.tsx");
    const searchPage = read("src/app/search/page.tsx");
    expect(panel).not.toContain("sf-lg-glass-menu");
    expect(panel).not.toContain("MONOGRAM_GRADIENTS");
    expect(panel).not.toContain("bg-emerald-500/[0.07]");
    expect(panel).toContain("lookupArtistProfile");
    expect(panel).toContain("searchYouTubeArtistTracks");
    expect(panel).toContain("getAllCachedConnectedTracks");
    expect(panel).toContain("soundify_artist_avatars_v1");
    expect(panel).toContain("getDataSaverEnabled");
    expect(panel).toContain("ms-[60px]");
    expect(panel).toContain("sf-autocomplete-in");
    expect(panel).toContain("active:scale-[0.985]");
    expect(searchPage).toContain("<SearchAutocompletePanel");
    expect(searchPage).not.toContain("sf-lg-glass-menu");
  });

  it("populates secondaryLabel, artistKey, and artworkUrl from catalogTracks", () => {
    const res = buildLiveAutocompleteSuggestions({
      query: "shay",
      lang: "fa",
      canSearchPlaylists: true,
      catalogTracks: [
        makeTrack({
          id: "sh1",
          title: "Tab Dar",
          artistName: "Shayan Yo",
          coverUrl: "https://cdn.example.com/shayan.jpg",
        }),
      ],
    });
    const shayan = res.find((r) => r.kind === "artist" && r.query === "Shayan Yo");
    expect(shayan).toBeDefined();
    expect(shayan?.secondaryLabel).toBe("Shayan Yo");
    expect(shayan?.artistKey).toBeTruthy();
    expect(shayan?.artworkUrl).toBe("https://cdn.example.com/shayan.jpg");
    expect(res.some((r) => r.kind === "playlist" && r.preferredExtKind === "playlists")).toBe(true);
  });
});
