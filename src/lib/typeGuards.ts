/**
 * Soundify Phase 10: Strict TypeScript Type-Guards & Discriminated Unions
 * Provides exhaustive type assertions, safe runtime validation, and zero-any safety.
 */

import type {
  DeviceInfo,
  EncryptedEnvelope,
  PlaybackStateSync,
  Playlist,
  Track,
  User,
} from "./types";

/**
 * Exhaustive check helper for switch statements on discriminated unions.
 * Fails compilation if any union branch is left unhandled.
 */
export function assertNever(x: never, message?: string): never {
  throw new Error(message ?? `Unexpected unreachable case: ${JSON.stringify(x)}`);
}

/**
 * Validates that an arbitrary value is a non-null object record.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Runtime type guard for Soundify Track entity.
 */
export function isTrack(value: unknown): value is Track {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.artistName === "string" &&
    typeof value.audioUrl === "string" &&
    typeof value.durationSec === "number" &&
    Array.isArray(value.waveform)
  );
}

/**
 * Runtime type guard for Soundify Playlist entity.
 */
export function isPlaylist(value: unknown): value is Playlist {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.trackCount === "number" &&
    Array.isArray(value.coverUrls)
  );
}

/**
 * Runtime type guard for authenticated User entity.
 */
export function isUser(value: unknown): value is User {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.username === "string" &&
    typeof value.email === "string" &&
    (value.role === "user" || value.role === "creator" || value.role === "admin")
  );
}

/**
 * Runtime type guard for DeviceInfo entity.
 */
export function isDeviceInfo(value: unknown): value is DeviceInfo {
  if (!isRecord(value)) return false;
  const validTypes = ["desktop", "smartphone", "tablet", "browser", "speaker"];
  return (
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.type === "string" &&
    validTypes.includes(value.type) &&
    typeof value.isActive === "boolean" &&
    typeof value.isCurrent === "boolean" &&
    (typeof value.lastActive === "string" || value.lastActive === undefined)
  );
}

/**
 * Runtime type guard for PlaybackStateSync snapshot.
 */
export function isPlaybackStateSync(value: unknown): value is PlaybackStateSync {
  if (!isRecord(value)) return false;
  const validActiveDeviceId =
    value.activeDeviceId === null ||
    typeof value.activeDeviceId === "string" ||
    value.activeDeviceId === undefined;
  const validTrackId =
    value.trackId === null ||
    typeof value.trackId === "string" ||
    value.trackId === undefined;
  const validTrack =
    value.track === null ||
    value.track === undefined ||
    isTrack(value.track);
  return (
    validActiveDeviceId &&
    validTrackId &&
    validTrack &&
    typeof value.isPlaying === "boolean" &&
    typeof value.currentTime === "number" &&
    typeof value.duration === "number" &&
    typeof value.volume === "number" &&
    (value.repeat === "off" || value.repeat === "all" || value.repeat === "one") &&
    typeof value.shuffle === "boolean" &&
    typeof value.updatedAt === "number"
  );
}

/**
 * Runtime type guard for End-to-End Encrypted Envelope.
 */
export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!isRecord(value)) return false;
  return (
    value.encrypted === true &&
    typeof value.iv === "string" &&
    typeof value.tag === "string" &&
    typeof value.ciphertext === "string"
  );
}

/**
 * Discriminated union for all cross-device remote player commands.
 */
export type RemotePlaybackCommand =
  | { type: "PLAY" }
  | { type: "PAUSE" }
  | { type: "TOGGLE_PLAY" }
  | { type: "NEXT"; auto?: boolean }
  | { type: "PREV" }
  | { type: "SEEK"; seconds: number }
  | { type: "SET_VOLUME"; volume: number }
  | { type: "SET_REPEAT"; repeat: "off" | "all" | "one" }
  | { type: "SET_SHUFFLE"; shuffle: boolean }
  | { type: "PLAY_TRACK"; track?: Track; trackId?: string; queue?: Track[] }
  | { type: "REQUEST_LOCAL_RELAY"; requesterDeviceId?: string }
  | {
      type: "TRANSFER";
      targetDeviceId?: string;
      fromDeviceId?: string;
      state?: PlaybackStateSync;
      trackId?: string;
      track?: Track;
    };

function parseConnectTrack(raw: unknown): Track | undefined {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id.trim()) return undefined;
  if (isTrack(raw)) return raw;
  if (typeof raw.title !== "string" && typeof raw.artistName !== "string") return undefined;
  return {
    id: raw.id,
    title: typeof raw.title === "string" && raw.title ? raw.title : "Track",
    titleFa: typeof raw.titleFa === "string" && raw.titleFa ? raw.titleFa : (typeof raw.title === "string" ? raw.title : "Track"),
    artistId: typeof raw.artistId === "string" ? raw.artistId : "ext-artist",
    artistName: typeof raw.artistName === "string" && raw.artistName ? raw.artistName : "Artist",
    artistNameFa: typeof raw.artistNameFa === "string" && raw.artistNameFa ? raw.artistNameFa : (typeof raw.artistName === "string" ? raw.artistName : "هنرمند"),
    artistAvatarColor: typeof raw.artistAvatarColor === "string" ? raw.artistAvatarColor : "#6366f1",
    album: typeof raw.album === "string" ? raw.album : "",
    albumFa: typeof raw.albumFa === "string" ? raw.albumFa : "",
    genre: typeof raw.genre === "string" ? raw.genre : "Music",
    mood: typeof raw.mood === "string" ? raw.mood : "Chill",
    durationSec: typeof raw.durationSec === "number" && Number.isFinite(raw.durationSec) ? raw.durationSec : 0,
    audioUrl: typeof raw.audioUrl === "string" ? raw.audioUrl : "",
    coverUrl: typeof raw.coverUrl === "string" ? raw.coverUrl : "",
    accentColor: typeof raw.accentColor === "string" ? raw.accentColor : "#6366f1",
    waveform: Array.isArray(raw.waveform) ? raw.waveform.filter((n): n is number => typeof n === "number") : [],
    hasLyrics: Boolean(raw.hasLyrics),
    lyricsSource: typeof raw.lyricsSource === "string" ? raw.lyricsSource : "none",
    playsCount: typeof raw.playsCount === "number" ? raw.playsCount : 0,
    likesCount: typeof raw.likesCount === "number" ? raw.likesCount : 0,
    repostsCount: typeof raw.repostsCount === "number" ? raw.repostsCount : 0,
    likedByMe: Boolean(raw.likedByMe),
    repostedByMe: Boolean(raw.repostedByMe),
    uploadedBy: typeof raw.uploadedBy === "string" ? raw.uploadedBy : null,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date(0).toISOString(),
    source: typeof raw.source === "string" ? raw.source : undefined,
    pageUrl: typeof raw.pageUrl === "string" ? raw.pageUrl : undefined,
  };
}

function parseConnectState(raw: unknown): PlaybackStateSync | undefined {
  if (isPlaybackStateSync(raw)) return raw;
  if (!isRecord(raw)) return undefined;
  const track = parseConnectTrack(raw.track) ?? null;
  const trackId =
    typeof raw.trackId === "string" ? raw.trackId : track?.id ?? null;
  if (raw.activeDeviceId === undefined && trackId === null && track === null && typeof raw.isPlaying !== "boolean") {
    return undefined;
  }
  const rep = raw.repeat;
  return {
    activeDeviceId: typeof raw.activeDeviceId === "string" ? raw.activeDeviceId : null,
    trackId,
    track,
    isPlaying: typeof raw.isPlaying === "boolean" ? raw.isPlaying : true,
    currentTime: typeof raw.currentTime === "number" && Number.isFinite(raw.currentTime) ? raw.currentTime : 0,
    duration: typeof raw.duration === "number" && Number.isFinite(raw.duration) ? raw.duration : (track?.durationSec ?? 0),
    volume: typeof raw.volume === "number" && Number.isFinite(raw.volume) ? Math.max(0, Math.min(1, raw.volume)) : 1,
    repeat: rep === "all" || rep === "one" ? rep : "off",
    shuffle: Boolean(raw.shuffle),
    updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
  };
}

/**
 * Safe parser for incoming remote commands with discriminated union validation.
 */
export function parseRemoteCommand(
  rawType: string,
  rawPayload?: Record<string, unknown>,
): RemotePlaybackCommand | null {
  const normalized = rawType.toUpperCase().trim();
  switch (normalized) {
    case "PLAY": {
      const track = parseConnectTrack(rawPayload?.track);
      const trackId = typeof rawPayload?.trackId === "string" ? rawPayload.trackId : track?.id;
      if (track || trackId) {
        const queue = Array.isArray(rawPayload?.queue)
          ? rawPayload.queue.map(parseConnectTrack).filter((t): t is Track => Boolean(t))
          : undefined;
        return { type: "PLAY_TRACK", track, trackId, queue };
      }
      return { type: "PLAY" };
    }
    case "PAUSE":
      return { type: "PAUSE" };
    case "TOGGLE_PLAY":
      return { type: "TOGGLE_PLAY" };
    case "NEXT":
      return { type: "NEXT", auto: Boolean(rawPayload?.auto) };
    case "PREV":
      return { type: "PREV" };
    case "SEEK": {
      const sec = Number(
        rawPayload?.positionSec ??
          rawPayload?.position ??
          rawPayload?.seconds ??
          (typeof rawPayload?.positionMs === "number" ? rawPayload.positionMs / 1000 : 0),
      );
      return { type: "SEEK", seconds: Number.isFinite(sec) ? sec : 0 };
    }
    case "VOLUME":
    case "SET_VOLUME": {
      const vol = Number(rawPayload?.volume ?? 1);
      return { type: "SET_VOLUME", volume: Math.max(0, Math.min(1, vol)) };
    }
    case "REPEAT":
    case "SET_REPEAT": {
      const rep = rawPayload?.repeat;
      const validRepeat = rep === "all" || rep === "one" ? rep : "off";
      return { type: "SET_REPEAT", repeat: validRepeat };
    }
    case "SHUFFLE":
    case "SET_SHUFFLE":
      return { type: "SET_SHUFFLE", shuffle: Boolean(rawPayload?.shuffle) };
    case "PLAY_TRACK": {
      const track = parseConnectTrack(rawPayload?.track);
      const trackId = typeof rawPayload?.trackId === "string" ? rawPayload.trackId : track?.id;
      if (!track && !trackId) return null;
      const queue = Array.isArray(rawPayload?.queue)
        ? rawPayload.queue.map(parseConnectTrack).filter((t): t is Track => Boolean(t))
        : undefined;
      return { type: "PLAY_TRACK", track, trackId, queue };
    }
    case "REQUEST_LOCAL_RELAY": {
      const requesterDeviceId =
        typeof rawPayload?.requesterDeviceId === "string"
          ? rawPayload.requesterDeviceId
          : typeof rawPayload?.fromDeviceId === "string"
            ? rawPayload.fromDeviceId
            : undefined;
      return { type: "REQUEST_LOCAL_RELAY", requesterDeviceId };
    }
    case "TRANSFER":
    case "TRANSFER_PLAYBACK": {
      const state = parseConnectState(rawPayload?.state);
      const track = parseConnectTrack(rawPayload?.track);
      const targetDeviceId = typeof rawPayload?.targetDeviceId === "string" ? rawPayload.targetDeviceId : undefined;
      const fromDeviceId = typeof rawPayload?.fromDeviceId === "string" ? rawPayload.fromDeviceId : undefined;
      const trackId = typeof rawPayload?.trackId === "string" ? rawPayload.trackId : track?.id;
      return {
        type: "TRANSFER",
        targetDeviceId,
        fromDeviceId,
        state,
        trackId,
        track,
      };
    }
    default:
      return null;
  }
}
