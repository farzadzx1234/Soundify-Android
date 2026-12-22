import { APP_VERSION } from "./appVersion";
import {
  getCustomPlaylists,
  importCustomPlaylistsBackupJson,
  syncAndRestoreCustomPlaylists,
  type CustomPlaylistRecord,
} from "./customPlaylists";
import { getDataSaverEnabled, setDataSaverEnabled } from "./dataSaver";
import { getMotionArtworkEnabled, setMotionArtworkEnabled } from "./motionArtwork";

export const FOLLOWED_ARTISTS_STORAGE_KEY = "soundify:followed_artists";
export const FOLLOWED_ARTISTS_EVENT = "soundify:followed-artists-change";

export interface SoundifyBackupV1 {
  schema: "soundify.backup.v1";
  exportedAt: string;
  appVersion: string;
  playlists: CustomPlaylistRecord[];
  followedArtists: string[];
  preferences: {
    themeChoice?: string;
    language?: string;
    highQualityAudio?: boolean;
    dataSaver?: boolean;
    motionArtwork?: boolean;
  };
}

export interface RestoreBackupResult {
  ok: boolean;
  playlistsImported: number;
  followedRestored: number;
  preferencesRestored: boolean;
  error?: string;
}

export function getFollowedArtistsList(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(FOLLOWED_ARTISTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    );
  } catch {
    return [];
  }
}

/**
 * Builds a portable, secret-free JSON backup payload containing custom playlists,
 * followed artists, and non-sensitive user preferences. Never exports tokens or passwords.
 */
export function buildFullBackupPayload(): SoundifyBackupV1 {
  let themeChoice: string | undefined;
  let language: string | undefined;
  let highQualityAudio: boolean | undefined;

  if (typeof window !== "undefined") {
    try {
      themeChoice = window.localStorage.getItem("soundify_theme") || undefined;
    } catch {}
    try {
      language = window.localStorage.getItem("soundify_lang") || undefined;
    } catch {}
    try {
      const hqRaw = window.localStorage.getItem("soundify_hq");
      if (hqRaw === "true" || hqRaw === "false") {
        highQualityAudio = hqRaw === "true";
      }
    } catch {}
  }

  return {
    schema: "soundify.backup.v1",
    exportedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    playlists: getCustomPlaylists(),
    followedArtists: getFollowedArtistsList(),
    preferences: {
      themeChoice,
      language,
      highQualityAudio,
      dataSaver: getDataSaverEnabled(),
      motionArtwork: getMotionArtworkEnabled(),
    },
  };
}

export function serializeBackupJson(): string {
  return JSON.stringify(buildFullBackupPayload(), null, 2);
}

export function buildBackupFilename(): string {
  const datePart = new Date().toISOString().slice(0, 10);
  return `soundify-backup-${datePart}.json`;
}

/**
 * Restores a SoundifyBackupV1 JSON file (or legacy playlists-only backup JSON)
 * non-destructively by merging playlists and followed artists.
 */
export function restoreFullBackupJson(rawText: string): RestoreBackupResult {
  const clean = (rawText || "").trim();
  if (!clean) {
    return {
      ok: false,
      playlistsImported: 0,
      followedRestored: 0,
      preferencesRestored: false,
      error: "EMPTY_BACKUP",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(clean);
  } catch {
    return {
      ok: false,
      playlistsImported: 0,
      followedRestored: 0,
      preferencesRestored: false,
      error: "INVALID_JSON",
    };
  }

  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      playlistsImported: 0,
      followedRestored: 0,
      preferencesRestored: false,
      error: "INVALID_FORMAT",
    };
  }

  const playlistsResult = importCustomPlaylistsBackupJson(clean);
  let followedRestored = 0;
  let preferencesRestored = false;

  if (!Array.isArray(parsed)) {
    const obj = parsed as Partial<SoundifyBackupV1>;
    if (Array.isArray(obj.followedArtists) && typeof window !== "undefined") {
      const existing = getFollowedArtistsList();
      const incoming = obj.followedArtists
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean);
      const mergedSet = new Set(existing);
      for (const artist of incoming) {
        if (!mergedSet.has(artist)) {
          mergedSet.add(artist);
          followedRestored += 1;
        }
      }
      if (followedRestored > 0) {
        try {
          window.localStorage.setItem(
            FOLLOWED_ARTISTS_STORAGE_KEY,
            JSON.stringify(Array.from(mergedSet)),
          );
          window.dispatchEvent(new Event(FOLLOWED_ARTISTS_EVENT));
        } catch {}
      }
    }

    if (obj.preferences && typeof obj.preferences === "object") {
      const prefs = obj.preferences;
      if (typeof prefs.dataSaver === "boolean") {
        setDataSaverEnabled(prefs.dataSaver);
        preferencesRestored = true;
      }
      if (typeof prefs.motionArtwork === "boolean") {
        setMotionArtworkEnabled(prefs.motionArtwork);
        preferencesRestored = true;
      }
      if (typeof prefs.highQualityAudio === "boolean" && typeof window !== "undefined") {
        try {
          window.localStorage.setItem("soundify_hq", String(prefs.highQualityAudio));
          window.dispatchEvent(new Event("soundify-local-pref-change"));
          preferencesRestored = true;
        } catch {}
      }
    }
  }

  const anythingRestored =
    playlistsResult.restoredCount > 0 || followedRestored > 0 || preferencesRestored;
  if (!anythingRestored && !Array.isArray(parsed)) {
    const obj = parsed as { schema?: unknown; playlists?: unknown; followedArtists?: unknown };
    if (
      obj.schema !== "soundify.backup.v1" &&
      !Array.isArray(obj.playlists) &&
      !Array.isArray(obj.followedArtists)
    ) {
      return {
        ok: false,
        playlistsImported: 0,
        followedRestored: 0,
        preferencesRestored: false,
        error: "UNRECOGNIZED_SCHEMA",
      };
    }
  }

  return {
    ok: true,
    playlistsImported: playlistsResult.restoredCount,
    followedRestored,
    preferencesRestored,
  };
}

/**
 * Exports the full backup JSON via native share sheet (when file sharing is supported),
 * direct download anchor, or clipboard fallback.
 */
export async function exportBackupJsonFile(): Promise<{
  method: "share" | "download" | "clipboard";
  filename: string;
}> {
  const filename = buildBackupFilename();
  const json = serializeBackupJson();

  if (typeof navigator !== "undefined" && typeof File !== "undefined") {
    try {
      const file = new File([json], filename, { type: "application/json" });
      if (
        typeof navigator.canShare === "function" &&
        navigator.canShare({ files: [file] }) &&
        typeof navigator.share === "function"
      ) {
        await navigator.share({
          files: [file],
          title: filename,
        });
        return { method: "share", filename };
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return { method: "share", filename };
      }
    }
  }

  if (typeof document !== "undefined" && typeof URL !== "undefined" && typeof Blob !== "undefined") {
    try {
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.rel = "noopener";
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      return { method: "download", filename };
    } catch {}
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(json);
    return { method: "clipboard", filename };
  }

  return { method: "download", filename };
}

export async function syncPlaylistsWithCloudNow(
  isAuthenticated: boolean,
): Promise<{ synced: boolean; count: number; error?: string }> {
  try {
    const merged = await syncAndRestoreCustomPlaylists(isAuthenticated);
    return { synced: true, count: merged.length };
  } catch (err) {
    return {
      synced: false,
      count: getCustomPlaylists().length,
      error: err instanceof Error ? err.message : "Sync failed",
    };
  }
}
