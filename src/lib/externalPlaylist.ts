export type DetectedExternalPlaylistSource = "youtube" | "soundcloud" | "spotify" | "apple" | "deezer";

export interface DetectedPlaylistLink {
  source: DetectedExternalPlaylistSource;
  normalizedUrl: string;
}

export interface DetectedExternalMediaLink extends DetectedPlaylistLink {
  kind: "playlist" | "track";
}

function normalizeCandidateUrl(rawInput: string): URL | null {
  const trimmed = (rawInput || "").trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed) || /\s/.test(trimmed)) {
    return null;
  }
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

/**
 * Detects playlist or multi-track album URLs from YouTube / YouTube Music, Spotify,
 * SoundCloud, or Apple Music. Returns null for plain search queries or single-track URLs.
 */
export function detectPlaylistLink(rawInput: string): DetectedPlaylistLink | null {
  const parsed = normalizeCandidateUrl(rawInput);
  if (!parsed) return null;

  const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();

  // 1. YouTube / YouTube Music playlist URL (?list=...)
  if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com"
  ) {
    const listId = (parsed.searchParams.get("list") || "").trim();
    if (listId && /^[a-zA-Z0-9_-]{8,}$/.test(listId)) {
      return {
        source: "youtube",
        normalizedUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`,
      };
    }
    return null;
  }

  // 2. Spotify playlist or album URL (supports optional /intl-xx/ region prefix)
  if (host === "open.spotify.com") {
    const m = parsed.pathname.match(/^\/(?:intl-[a-z-]+\/)?(playlist|album)\/([a-zA-Z0-9]+)/i);
    if (m) {
      return {
        source: "spotify",
        normalizedUrl: `https://open.spotify.com/${m[1].toLowerCase()}/${m[2]}`,
      };
    }
    return null;
  }

  // 3. SoundCloud set / playlist URL (https://soundcloud.com/<user>/sets/<slug>)
  if (host === "soundcloud.com" || host === "m.soundcloud.com") {
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    const parts = cleanPath.split("/").filter(Boolean);
    if (
      (parts.length >= 3 && parts[1].toLowerCase() === "sets") ||
      (parts.length >= 3 && parts[0].toLowerCase() === "discover" && parts[1].toLowerCase() === "sets")
    ) {
      return {
        source: "soundcloud",
        normalizedUrl: `https://soundcloud.com/${parts.join("/")}`,
      };
    }
    return null;
  }

  // 4. Apple Music playlist or multi-track album URL (album WITHOUT ?i=<trackId>)
  if (host === "music.apple.com") {
    const songTrackParam = (parsed.searchParams.get("i") || "").trim();
    if (/^\d+$/.test(songTrackParam)) {
      return null;
    }
    if (/\/playlist\/[^/]+\/(?:pl\.[a-zA-Z0-9._-]+|\d+)/i.test(parsed.pathname)) {
      return {
        source: "apple",
        normalizedUrl: `https://music.apple.com${parsed.pathname.replace(/\/+$/, "")}`,
      };
    }
    if (/\/album\/(?:[^/]+\/)?\d+/i.test(parsed.pathname)) {
      return {
        source: "apple",
        normalizedUrl: `https://music.apple.com${parsed.pathname.replace(/\/+$/, "")}`,
      };
    }
    return null;
  }

  // 5. Deezer playlist / album / short links
  if (host === "deezer.com" || host === "m.deezer.com") {
    const m = parsed.pathname.match(/^\/(?:[a-z]{2}\/)?(playlist|album)\/(\d+)/i);
    if (m) {
      return {
        source: "deezer",
        normalizedUrl: `https://www.deezer.com/${m[1].toLowerCase()}/${m[2]}`,
      };
    }
    return null;
  }

  if ((host === "dzr.page.link" || host === "deezer.page.link") && parsed.pathname.split("/").filter(Boolean).length >= 1) {
    return {
      source: "deezer",
      normalizedUrl: parsed.toString(),
    };
  }

  return null;
}

/**
 * Detects BOTH playlist/album URLs AND single-track URLs across YouTube, Spotify,
 * SoundCloud (including `on.soundcloud.com` share links), and Apple Music.
 */
export function detectExternalMediaLink(rawInput: string): DetectedExternalMediaLink | null {
  const pl = detectPlaylistLink(rawInput);
  if (pl) {
    return { ...pl, kind: "playlist" };
  }

  const parsed = normalizeCandidateUrl(rawInput);
  if (!parsed) return null;

  const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();

  // 1. YouTube single video / watch / youtu.be / shorts / live
  if (host === "youtu.be") {
    const seg = parsed.pathname.split("/").filter(Boolean)[0] || "";
    if (/^[a-zA-Z0-9_-]{11}$/.test(seg)) {
      return {
        source: "youtube",
        kind: "track",
        normalizedUrl: `https://www.youtube.com/watch?v=${seg}`,
      };
    }
  }
  if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com"
  ) {
    const vParam = (parsed.searchParams.get("v") || "").trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(vParam)) {
      return {
        source: "youtube",
        kind: "track",
        normalizedUrl: `https://www.youtube.com/watch?v=${vParam}`,
      };
    }
    const pathMatch = parsed.pathname.match(/^\/(?:shorts|embed|v|live)\/([a-zA-Z0-9_-]{11})/i);
    if (pathMatch) {
      return {
        source: "youtube",
        kind: "track",
        normalizedUrl: `https://www.youtube.com/watch?v=${pathMatch[1]}`,
      };
    }
  }

  // 2. Spotify single track URL (supports optional /intl-xx/ prefix)
  if (host === "open.spotify.com") {
    const m = parsed.pathname.match(/^\/(?:intl-[a-z-]+\/)?track\/([a-zA-Z0-9]+)/i);
    if (m) {
      return {
        source: "spotify",
        kind: "track",
        normalizedUrl: `https://open.spotify.com/track/${m[1]}`,
      };
    }
  }

  // 3. SoundCloud short mobile share links & single track URLs
  if (host === "on.soundcloud.com") {
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    if (cleanPath.length >= 2) {
      return {
        source: "soundcloud",
        kind: "track",
        normalizedUrl: `https://on.soundcloud.com${cleanPath}`,
      };
    }
  }
  if (host === "soundcloud.com" || host === "m.soundcloud.com") {
    const parts = parsed.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    const blockedFirst = new Set(["discover", "stream", "search", "charts", "upload", "you", "people", "tags"]);
    if (parts.length === 2 && !blockedFirst.has(parts[0].toLowerCase())) {
      return {
        source: "soundcloud",
        kind: "track",
        normalizedUrl: `https://soundcloud.com/${parts[0]}/${parts[1]}`,
      };
    }
  }

  // 4. Apple Music single song (/song/.../<id> or /album/.../<id>?i=<songId>)
  if (host === "music.apple.com") {
    const trackParam = (parsed.searchParams.get("i") || "").trim();
    if (/\/album\/(?:[^/]+\/)?\d+/i.test(parsed.pathname) && /^\d+$/.test(trackParam)) {
      return {
        source: "apple",
        kind: "track",
        normalizedUrl: `https://music.apple.com${parsed.pathname.replace(/\/+$/, "")}?i=${trackParam}`,
      };
    }
    if (/\/song\/(?:[^/]+\/)?\d+/i.test(parsed.pathname)) {
      return {
        source: "apple",
        kind: "track",
        normalizedUrl: `https://music.apple.com${parsed.pathname.replace(/\/+$/, "")}`,
      };
    }
  }

  // 5. Deezer single track URL
  if (host === "deezer.com" || host === "m.deezer.com") {
    const m = parsed.pathname.match(/^\/(?:[a-z]{2}\/)?track\/(\d+)/i);
    if (m) {
      return {
        source: "deezer",
        kind: "track",
        normalizedUrl: `https://www.deezer.com/track/${m[1]}`,
      };
    }
  }

  return null;
}
