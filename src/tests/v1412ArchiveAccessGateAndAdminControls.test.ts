import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, setApiTokens } from "../lib/api";
import { resolveMediaUrl, stripMediaAuthTokenQuery } from "../lib/mobileBackend";

function readRepoFile(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

describe("v1.4.12 zero-leak archive access gate & admin controls", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setApiTokens(null, null);
    vi.restoreAllMocks();
  });

  it("attaches auth token query param to trusted Soundify archive stream/cover URLs and strips it for ExoPlayer", () => {
    setApiTokens("jwt_archive_secret_123", null);
    const streamUrl = resolveMediaUrl("/api/mobile/v1/tracks/track-af196f5f/stream");
    expect(streamUrl).toContain("token=jwt_archive_secret_123");
    expect(stripMediaAuthTokenQuery(streamUrl)).not.toContain("token=");

    const coverUrl = resolveMediaUrl("/api/tracks/track-af196f5f/cover");
    expect(coverUrl).toContain("token=jwt_archive_secret_123");

    const thirdPartyUrl = resolveMediaUrl("https://cdn.example.com/api/tracks/track-1/cover");
    expect(thirdPartyUrl).not.toContain("token=");
  });

  it("returns empty locked catalog when logged out and never leaks FALLBACK_TRACKS", async () => {
    setApiTokens(null, null);
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const tracksRes = await api.getTracks();
    expect(tracksRes.tracks).toEqual([]);
    expect(tracksRes.archiveLocked).toBe(true);
    expect(tracksRes.archiveReason).toBe("auth_required");

    const playlistsRes = await api.getPlaylists();
    expect(playlistsRes.playlists).toEqual([]);
    expect(playlistsRes.archiveLocked).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("clears catalog and reports lock reason when server returns archiveLocked", async () => {
    setApiTokens("valid_user_jwt", null);
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          tracks: [],
          archiveLocked: true,
          archiveReason: "globally_disabled",
          globalArchiveEnabled: false,
          errorFa: "بسته است",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const res = await api.getTracks();
    expect(res.tracks).toEqual([]);
    expect(res.archiveLocked).toBe(true);
    expect(res.archiveReason).toBe("globally_disabled");
  });

  it("wires admin global archive and per-user archive permission endpoints correctly", async () => {
    setApiTokens("admin_jwt", null);
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method || "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (String(input).includes("/api/admin/settings/archive-access")) {
        return new Response(
          JSON.stringify({
            globalArchiveEnabled: init?.method === "PUT",
            updatedAt: null,
            updatedBy: "admin",
            stats: { totalUsers: 5, archiveAllowedUsers: 4, archiveBlockedUsers: 1 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ user: { id: "u1", canAccessArchive: false } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const status = await api.adminGetArchiveAccess();
    expect(status.stats.totalUsers).toBe(5);

    const toggled = await api.adminSetArchiveAccess(true);
    expect(toggled.globalArchiveEnabled).toBe(true);

    const perm = await api.adminUpdateUserPermissions("u1", { canAccessArchive: false });
    expect(perm.user.canAccessArchive).toBe(false);

    expect(calls[0].url).toContain("/api/admin/settings/archive-access");
    expect(calls[0].method).toBe("GET");
    expect(calls[1].method).toBe("PUT");
    expect(JSON.parse(calls[1].body || "{}")).toEqual({ globalArchiveEnabled: true });
    expect(calls[2].url).toContain("/api/admin/users/u1/permissions");
    expect(JSON.parse(calls[2].body || "{}")).toEqual({ canAccessArchive: false });
  });

  it("renders login and archive-locked gates on Home while preserving scrollable pagination glass", () => {
    const homeSrc = readRepoFile("src/app/page.tsx");
    expect(homeSrc).toContain("sf-lg-pagination-glass inline-flex items-center gap-1 rounded-full p-1");
    expect(homeSrc).toContain("برای باز شدن لیست موزیک‌ها وارد شوید");
    expect(homeSrc).toContain("آرشیو ساندیفای موقتاً بسته است");
    expect(homeSrc).toContain("openAuthDialog()");
    expect(homeSrc).not.toContain("useState<Track[]>(() => getCachedCatalogTracks() ?? FALLBACK_TRACKS)");
  });

  it("exposes global archive switch and per-user archive access toggle in Android Settings", () => {
    const settingsSrc = readRepoFile("src/app/settings/page.tsx");
    expect(settingsSrc).toContain("handleToggleGlobalArchive");
    expect(settingsSrc).toContain("handleToggleUserArchiveAccess");
    expect(settingsSrc).toContain("دسترسی همگانی آرشیو ساندیفای");
    expect(settingsSrc).toContain("آرشیو ساندیفای:");
  });
});
