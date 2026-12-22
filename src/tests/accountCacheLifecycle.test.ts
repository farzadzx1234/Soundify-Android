import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearConnectedAccountCache, connectPlatformAccountNative, disconnectPlatformAccountNative,
  fetchConnectedPlaylistTracksNative, fetchConnectedPlaylistsNative,
} from "@/lib/connectedAccounts";
import { clearYouTubeSignIn, openYouTubeSignIn } from "@/lib/youtubeDirect";

const playlistsKey = "soundify_connected_playlists_v1";
const tracksKey = "soundify_conn_pl_tracks_v1:";
const sources = ["youtube", "soundcloud", "spotify"] as const;
const playlists = sources.map((source, i) => ({
  source, id: ["conn-yt-a", "conn-sc-b", "conn-sp-c"][i], externalId: "demo", pageUrl: "",
}));

function setup(plugin: object = {}) {
  const data = new Map<string, string>();
  const localStorage = {
    get length() { return data.size; },
    key: (index: number) => Array.from(data.keys())[index],
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
  vi.stubGlobal("window", {
    localStorage, dispatchEvent: vi.fn(), Capacitor: { Plugins: { ConnectedAccounts: plugin } },
  });
  data.set(playlistsKey, JSON.stringify(playlists.map(p => ({ ...p, secretToken: "fixture" }))));
  for (const p of playlists) data.set(tracksKey + p.id, "[]");
  return data;
}

afterEach(() => vi.unstubAllGlobals());

describe("Connected account cache lifecycle", () => {
  it("keeps cached tracks on an ambiguous empty response and clears a confirmed empty playlist", async () => {
    const fetchConnectedPlaylistTracks = vi.fn()
      .mockResolvedValueOnce({ ok: false, tracks: [] })
      .mockResolvedValueOnce({ ok: true, tracks: [], confirmedEmpty: true });
    const data = setup({ fetchConnectedPlaylistTracks });
    const key = tracksKey + playlists[2].id;
    data.set(key, JSON.stringify([{ id: "old", title: "Example" }]));
    await fetchConnectedPlaylistTracksNative(playlists[2]);
    expect(data.has(key)).toBe(true);
    await fetchConnectedPlaylistTracksNative(playlists[2]);
    expect(data.has(key)).toBe(false);
  });
  it.each(["spotify", "soundcloud"] as const)("handles cancellation and saves only profile fields for %s", async platform => {
    const connectAccount = vi.fn()
      .mockResolvedValueOnce({ ok: true, signedIn: false, accounts: {} })
      .mockResolvedValueOnce({ ok: true, signedIn: true, accounts: {
        [platform]: { signedIn: true, displayName: "Demo", privateField: "not-for-storage" },
      } });
    const data = setup({ connectAccount });
    expect((await connectPlatformAccountNative(platform)).signedIn).toBe(false);
    expect((await connectPlatformAccountNative(platform)).accounts[platform].displayName).toBe("Demo");
    expect(data.get("soundify_connected_accounts_v1")).not.toContain("not-for-storage");
  });

  it("distinguishes YouTube cancellation, success and failed logout", async () => {
    const YouTubeDirect = {
      openYouTubeSignIn: vi.fn()
        .mockResolvedValueOnce({ ok: true, signedIn: false })
        .mockResolvedValueOnce({ ok: true, signedIn: true }),
      clearYouTubeSignIn: vi.fn()
        .mockResolvedValueOnce({ ok: false, signedIn: true })
        .mockRejectedValueOnce(new Error("Unavailable"))
        .mockResolvedValueOnce({ ok: true, signedIn: false }),
    };
    vi.stubGlobal("window", { Capacitor: {
      isNativePlatform: () => true, getPlatform: () => "android", Plugins: { YouTubeDirect },
    } });
    expect(await openYouTubeSignIn()).toEqual({ ok: true, signedIn: false });
    expect(await openYouTubeSignIn()).toEqual({ ok: true, signedIn: true });
    expect(await clearYouTubeSignIn()).toBe(false);
    expect(await clearYouTubeSignIn()).toBe(false);
    expect(await clearYouTubeSignIn()).toBe(true);
  });

  it.each(sources)("removes only %s playlists and tracks on logout", source => {
    const data = setup();
    clearConnectedAccountCache(source);
    expect(JSON.parse(data.get(playlistsKey)!)).toEqual(playlists.filter(p => p.source !== source));
    for (const p of playlists) expect(data.has(tracksKey + p.id)).toBe(p.source !== source);
  });

  it("does not report an unconfirmed disconnect as success", async () => {
    const data = setup({ disconnectAccount: async () => ({ ok: false }) });
    await expect(disconnectPlatformAccountNative("spotify")).rejects.toThrow();
    expect(data.has(tracksKey + "conn-sp-c")).toBe(true);
  });

  it("discards playlist and track results that finish after logout", async () => {
    const data = setup({
      fetchConnectedPlaylists: async () => ({ ok: true, accounts: { soundcloud: { signedIn: true } }, playlists }),
      fetchConnectedPlaylistTracks: async () => ({ tracks: [{ id: "fixture", title: "Song" }] }),
    });
    const pending = fetchConnectedPlaylistsNative("soundcloud", { force: true });
    const tracks = fetchConnectedPlaylistTracksNative(playlists[1]);
    clearConnectedAccountCache("soundcloud");
    expect((await pending).playlists).toEqual([]);
    expect(await tracks).toEqual({ ok: false, tracks: [] });
    expect(data.has(tracksKey + "conn-sc-b")).toBe(false);
    expect(data.get(playlistsKey)).not.toContain("conn-sc-b");
  });
});
