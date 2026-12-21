import { afterEach, expect, it, vi } from "vitest";
import { restoreHistoryMetadata } from "../lib/listeningPersonalization";
import type { Track } from "../lib/types";

afterEach(() => vi.unstubAllGlobals());

const row = {
  id: "ext-deezer-123", title: "ext deezer 123", artistName: "Artist",
  durationSec: 0, audioUrl: "current", likedByMe: true,
} as Track;

it("recovers matching history labels without copying stale playback or account data", () => {
  const local = {
    trackId: row.id, title: "Song", titleFa: "آهنگ", artistName: "Singer",
    trackSnapshot: { durationSec: 215, audioUrl: "old", likedByMe: false },
  };
  const getItem = vi.fn(() => JSON.stringify({ tracks: { [row.id]: local } }));
  vi.stubGlobal("window", { localStorage: { getItem } });
  const missing = { ...row, id: "another" };
  const result = restoreHistoryMetadata([row, missing]);
  expect(result[0]).toMatchObject({
    title: "Song", titleFa: "آهنگ", artistName: "Singer",
    durationSec: 215, audioUrl: "current", likedByMe: true,
  });
  expect(result[1]).toBe(missing);
  expect(getItem).toHaveBeenCalledTimes(1);
});

it("skips storage for complete history and tolerates missing storage", () => {
  const getItem = vi.fn(() => { throw new Error("unavailable"); });
  vi.stubGlobal("window", { localStorage: { getItem } });
  const complete = { ...row, artistName: "Singer", durationSec: 240 };
  expect(restoreHistoryMetadata([complete])[0]).toBe(complete);
  expect(getItem).not.toHaveBeenCalled();
  expect(restoreHistoryMetadata([row])[0]).toBe(row);
});
