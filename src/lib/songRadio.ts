import { api, isExternalTrack, normalizeTrack } from "./api";
import { hasMismatchedVersionQualifier } from "./externalFallbackMatcher";
import { extractCleanTitleAndArtist } from "./lyricsCleaner";
import { areTracksSameIdentity } from "./trackIdentity";
import type { Track } from "./types";
import {
  isYouTubeDirectAvailable,
  searchYouTubeArtistTracks,
  searchYouTubeDirect,
} from "./youtubeDirect";

const GENERIC_GENRE_RE = /^(?:local|other|unknown|music|general|youtube|soundcloud|spotify|apple|deezer)$/i;
const GENERIC_ARTIST_RE = /^(?:spotify|spotify\s*artist|artist|youtube|soundcloud|apple\s*music|deezer|local\s*audio|فایل\s*صوتی)$/i;

function isAcceptableRadioTrack(seed: Track, cand: Track): boolean {
  if (!cand || !cand.id) return false;
  if (cand.id === seed.id || areTracksSameIdentity(seed, cand)) return false;
  if (typeof cand.durationSec === "number" && cand.durationSec > 660) return false;
  if (typeof cand.durationSec === "number" && cand.durationSec > 0 && cand.durationSec < 35) return false;
  if (hasMismatchedVersionQualifier(seed.title || "", cand.title || "")) return false;
  return true;
}

/**
 * Builds an artist- and vibe-matched radio queue seeded by the given track.
 * Combines Soundify catalog discovery with direct YouTube/global search on Android
 * while filtering out 1-hour mixes, duplicates, and version mismatches.
 */
export async function buildSongRadioQueue(
  seedTrack: Track,
  existingPool: Track[] = [],
  limit = 18,
): Promise<Track[]> {
  const seed = normalizeTrack(seedTrack);
  const { title: cleanT, artist: cleanA } = extractCleanTitleAndArtist(seed.title, seed.artistName);
  const effectiveArtist =
    cleanA && !GENERIC_ARTIST_RE.test(cleanA.trim())
      ? cleanA.trim()
      : seed.artistName && !GENERIC_ARTIST_RE.test(seed.artistName.trim())
        ? seed.artistName.trim()
        : "";
  const effectiveTitle = (cleanT || seed.title || "").trim();
  const genre = (seed.genre || "").trim();
  const useGenre = genre.length >= 2 && !GENERIC_GENRE_RE.test(genre);

  const collected: Track[] = [];
  const pushUnique = (items: Track[] | null | undefined) => {
    if (!Array.isArray(items)) return;
    for (const raw of items) {
      if (!raw) continue;
      const cand = normalizeTrack(raw);
      if (!isAcceptableRadioTrack(seed, cand)) continue;
      const dupIdx = collected.findIndex((x) => x.id === cand.id || areTracksSameIdentity(x, cand));
      if (dupIdx >= 0) {
        if (isExternalTrack(collected[dupIdx]) && !isExternalTrack(cand)) {
          collected[dupIdx] = cand;
        }
        continue;
      }
      collected.push(cand);
    }
  };

  const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

  const artistBucket: Track[] = [];
  const vibeBucket: Track[] = [];

  const tasks: Array<Promise<void>> = [];

  if (effectiveArtist.length >= 2) {
    tasks.push(
      withTimeout(
        api.getTracks({ q: effectiveArtist, limit: 12 }).catch(() => ({ tracks: [] })),
        3500,
        { tracks: [] },
      ).then((r) => {
        for (const t of r.tracks || []) artistBucket.push(t);
      }),
    );

    if (isYouTubeDirectAvailable() && isExternalTrack(seed)) {
      tasks.push(
        withTimeout(searchYouTubeArtistTracks(effectiveArtist, 10).catch(() => []), 4500, []).then((list) => {
          for (const t of list || []) artistBucket.push(t);
        }),
      );
      tasks.push(
        withTimeout(
          searchYouTubeDirect(`${effectiveArtist} ${effectiveTitle} similar songs`.trim(), 10).catch(() => []),
          4500,
          [],
        ).then((list) => {
          for (const t of list || []) vibeBucket.push(t);
        }),
      );
    } else if (isExternalTrack(seed) || effectiveArtist.length >= 2) {
      tasks.push(
        withTimeout(
          api.searchExternal(`${effectiveArtist} mix`, "youtube", 10).catch(() => ({ results: [] })),
          4500,
          { results: [] },
        ).then((r) => {
          for (const t of (r as { results?: Track[] }).results || []) vibeBucket.push(t);
        }),
      );
    }
  } else if (effectiveTitle.length >= 2) {
    tasks.push(
      withTimeout(
        api.getTracks({ q: effectiveTitle, limit: 10 }).catch(() => ({ tracks: [] })),
        3500,
        { tracks: [] },
      ).then((r) => {
        for (const t of r.tracks || []) vibeBucket.push(t);
      }),
    );
  }

  if (useGenre) {
    tasks.push(
      withTimeout(
        api.getTracks({ genre, sort: "popular", limit: 14 }).catch(() => ({ tracks: [] })),
        3500,
        { tracks: [] },
      ).then((r) => {
        for (const t of r.tracks || []) vibeBucket.push(t);
      }),
    );
  }

  if (seed.mood && seed.mood.trim().length >= 2) {
    tasks.push(
      withTimeout(
        api.getTracks({ mood: seed.mood.trim(), sort: "popular", limit: 10 }).catch(() => ({ tracks: [] })),
        3000,
        { tracks: [] },
      ).then((r) => {
        for (const t of r.tracks || []) vibeBucket.push(t);
      }),
    );
  }

  await Promise.allSettled(tasks);

  // Interleave vibe/related tracks and artist tracks so the radio feels fresh instead of repeating one uploader.
  const maxLen = Math.max(artistBucket.length, vibeBucket.length);
  const interleaved: Track[] = [];
  for (let i = 0; i < maxLen; i++) {
    if (i < vibeBucket.length) interleaved.push(vibeBucket[i]);
    if (i < artistBucket.length) interleaved.push(artistBucket[i]);
  }
  pushUnique(interleaved);

  // Top up from existing queue pool if online radio sources returned sparse tracks
  if (collected.length < limit && existingPool.length > 0) {
    pushUnique(existingPool);
  }

  return [seed, ...collected.slice(0, Math.max(1, limit))];
}
