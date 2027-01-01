"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  extractCanonicalExternalUrl,
  extractYouTubeIdClient,
  externalTracksCache,
  getApiToken,
  getApiTokenAsync,
  invalidateSpotifyStreamCache,
  isExternalTrack,
  normalizeTrack,
  resolveMediaUrl,
  resolveSpotifyTrackStream,
  synthesizeExternalTrack,
} from "@/lib/api";
import { isAndroidNative, isAppInForeground, startForegroundInterval, subscribeToAppState } from "@/lib/androidBridge";
import { APP_VERSION } from "@/lib/appVersion";
import { getServerConnectivityStatus, setServerConnectivityStatus, stripMediaAuthTokenQuery } from "@/lib/mobileBackend";
import {
  clearPreservedPlaybackIntent,
  getPreservedPlaybackIntent,
  isNetworkEffectivelyOffline,
  preservePlaybackIntent,
  reportNetworkFailure,
  reportNetworkSuccess,
  startNetworkResilience,
  subscribeNetworkResilience,
  triggerImmediateNetworkProbe,
} from "@/lib/networkResilience";
import {
  clearExternalFailure,
  classifyExternalPlaybackError,
  formatExternalPlaybackErrorMessage,
  getPlatformDisplayName,
  getRecentExternalFailure,
  recordExternalFailure,
} from "@/lib/networkErrorClassifier";
import { findActiveLyricIndex, parseLrc } from "@/lib/lrc";
import {
  convertPlainLyricsToLines,
  extractCleanTitleAndArtist,
  isPlaceholderLyrics,
} from "@/lib/lyricsCleaner";
import {
  hasUnofficialMirrorNoise,
  isMatchingExternalFallback,
} from "@/lib/externalFallbackMatcher";
import {
  getVerifiedPlayableStream,
  invalidateVerifiedPlayableStream,
  rememberVerifiedPlayableStream,
} from "@/lib/verifiedStreamCache";
import { areTracksSameIdentity, isDeviceLocalOnlyTrack } from "@/lib/trackIdentity";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/context/I18nContext";
import { useDeviceSync } from "@/context/DeviceSyncContext";
import {
  getCachedAudioBlobUrl,
  getCachedCoverBlobUrl,
  getDownloadedCoverBlobUrl,
  getDownloadedTrack,
  getDownloadedTrackBlobUrl,
  getPersistedOfflineLyrics,
  isTrackDownloaded,
  savePersistedOfflineLyrics,
  setCurrentlyPlayingTrackId,
  updateDownloadedLyrics,
  updateDownloadedTrackMetadata,
} from "@/lib/offlineAudioStorage";
import {
  computeTrackDownloadFingerprint,
  registerDeviceLocalAudioFile,
  resolveDownloadedTrackId,
  resolveDownloadedTrackIdAsync,
  resolveLocalDeviceAudioUri,
  resolveLocalDeviceCoverUri,
  subscribeToDownloads,
} from "@/lib/downloadManager";
import {
  exportTrackToDeviceStorage,
  getEmbeddedLyricsFromAudio,
  getLocalDeviceCoverDataUrl,
} from "@/lib/mediaExport";
import { prebufferTrack, recordPlaybackSessionStep } from "@/lib/audioBufferManager";
import { prefetchCover } from "@/lib/coverCacheManager";
import { getDataSaverEnabled } from "@/lib/dataSaver";
import { createAutoSkipGuard } from "@/lib/autoSkipGuard";
import { warmTrackCoverImage } from "@/components/OptimizedTrackImage";
import {
  initAndroidMediaSession,
  setAndroidSyncedLyrics,
  updateAndroidCarLyric,
  updateAndroidMediaMetadata,
  updateAndroidPlaybackState,
  blobUrlToJpegDataUrl,
} from "@/lib/androidMediaSession";
import {
  findPlaylistInAutoCatalogCache,
  findTrackInAutoCatalogCache,
  registerAutoCatalogTracks,
  scheduleAndroidAutoCatalogSync,
  syncAndroidAutoLikeState,
} from "@/lib/androidAutoCatalog";
import { recordListeningEvent, recordReplaySeconds } from "@/lib/listeningPersonalization";
import {
  buildRadioContinuationTracks,
  buildSongRadioQueue,
  DEFAULT_RADIO_QUEUE_SIZE,
  rememberRadioQueue,
} from "@/lib/songRadio";
import { needsSmartMetadataRepair, resolveSmartTrackMetadata } from "@/lib/smartMetadataResolver";
import {
  consumePendingExternalAudioIntent,
  isNativeAudioAvailable,
  nativeAudioCancelCrossfade,
  nativeAudioFadeOutAndStop,
  nativeAudioGetLastSnapshot,
  nativeAudioGetState,
  nativeAudioPause,
  nativeAudioPlay,
  nativeAudioPlayStream,
  nativeAudioPrepareNextStream,
  nativeAudioReplay,
  nativeAudioSaveSnapshot,
  nativeAudioScheduleAutoMixPlan,
  nativeAudioSeek,
  nativeAudioSetAutoMixEnabled,
  nativeAudioSetPlaybackRate,
  nativeAudioSetRepeatMode,
  nativeAudioSetVolume,
  nativeAudioStartCrossfade,
  nativeAudioStop,
  nativeAudioSyncQueue,
  subscribeExternalAudioOpen,
  subscribeNativeAudioState,
  type ExternalOpenAudioPayload,
  type NativeAudioStateEvent,
} from "@/lib/nativeAudioBridge";
import {
  getYouTubeAuthStatus,
  hasGlobalSearchPrivilege,
  hasPersistedGlobalAccess,
  invalidateYouTubeStreamCache,
  isYouTubeDirectAvailable,
  prefetchExternalStreamDirect,
  probeDirectStreamUrl,
  resolveDirectPortalAudio,
  resolveSoundCloudStreamDirect,
  resolveYouTubeStreamDirect,
  searchDirectPortals,
  searchJioSaavnDirect,
  searchMonochromeDirect,
  searchSoundCloudDirect,
  searchYouTubeDirect,
  seedGlobalSearchAccess,
  verifyGlobalSearchAccessFromServer,
} from "@/lib/youtubeDirect";
import {
  analyzeDownloadedBlobAutoMix,
  analyzeDownloadedPairAutoMixPlan,
  computeAutoMixPlan,
  computeTempoLockRatios,
  djCrossfadeGains,
  getAutoMixEnabled,
  type AutoMixPlan,
  type StudioAutoMixPlan,
} from "@/lib/smartAutoMix";
import {
  evaluateTransitionCurveGains,
  getActivePlaylistMixTransition,
  isPlaylistMixEnabled,
  parsePlaylistIdFromContext,
  type PlaylistTransitionConfig,
} from "@/lib/playlistMixTransitions";
import { assertNever, isRecord, parseRemoteCommand } from "@/lib/typeGuards";
import { WarningCircleIcon, XIcon } from "@phosphor-icons/react";
import type { DeviceInfo, LyricLine, Track } from "@/lib/types";

export type RepeatMode = "off" | "all" | "one";

function extractPrimaryArtist(rawArtist: string): string {
  const cleaned = (rawArtist || "")
    .split(/\s*(?:,|،|&|×|\/|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*/i)[0]
    ?.trim();
  if (
    !cleaned ||
    /^(?:spotify|spotify\s*artist|artist|youtube|soundcloud|apple\s*music|deezer|various\s*artists)$/i.test(cleaned)
  ) {
    return "";
  }
  return cleaned.replace(/\s+/g, " ").trim();
}

function buildPrimaryMirrorSearchQuery(title: string, artist: string): string {
  const { title: rawCleanT, artist: rawCleanA } = extractCleanTitleAndArtist(title, artist);
  const cleanTitle = (rawCleanT || title || "")
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\s*[-–—]\s*(?:single|ep|remaster(?:ed)?(?:\s*\d{4})?|\d{4}\s*remaster(?:ed)?|live|acoustic|deluxe(?:\s*edition)?)\s*$/i, " ")
    .replace(/\b(?:feat\.?|ft\.?|featuring)\b.*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();
  const primaryArtist = extractPrimaryArtist(rawCleanA || artist);
  return [primaryArtist, cleanTitle].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

function buildCleanMirrorSearchQuery(title: string, artist: string): string {
  const { title: rawCleanT, artist: rawCleanA } = extractCleanTitleAndArtist(title, artist);
  const cleanTitle = (rawCleanT || title || "")
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\s*[-–—]\s*(?:single|ep|remaster(?:ed)?(?:\s*\d{4})?|\d{4}\s*remaster(?:ed)?|live|acoustic|deluxe(?:\s*edition)?)\s*$/i, " ")
    .replace(/\b(?:feat\.?|ft\.?|featuring)\b.*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cleanArtist =
    rawCleanA && !/^(?:spotify|spotify\s*artist|artist|youtube|soundcloud|apple\s*music|deezer)$/i.test(rawCleanA.trim())
      ? rawCleanA
          .replace(/[&,،×/]+/g, " ")
          .replace(/\b(?:feat\.?|ft\.?|featuring|with)\b/gi, " ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  return [cleanArtist, cleanTitle].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

const MIRROR_TITLE_NOISE_TOKENS = new Set([
  "official",
  "audio",
  "video",
  "music",
  "lyrics",
  "lyric",
  "clip",
  "hd",
  "4k",
  "mp3",
  "visualizer",
  "feat",
  "ft",
  "prod",
  "topic",
  "vevo",
  "version",
  "single",
  "full",
  "track",
  "original",
  "paroles",
  "letra",
  "letras",
  "testo",
  "songtext",
  "tekst",
  "officiel",
  "officielle",
  "oficial",
  "ufficiale",
  "traduction",
  "traducida",
  "subtitulado",
  "subtitled",
  "resmi",
  "ost",
  "mv",
  "pv",
  "clean",
  "explicit",
  "موزیک",
  "ویدیو",
  "آهنگ",
  "اهنگ",
  "جدید",
  "اصلی",
  "صوتی",
  "رسمی",
  "کیفیت",
]);

function isRelaxedMirrorMatch(
  targetTitle: string,
  targetArtist: string,
  candidateTitle: string,
  candidateArtist?: string,
  targetDurationSec?: number,
  candidateDurationSec?: number,
  candidatePageUrl?: string,
): boolean {
  if (hasUnofficialMirrorNoise(targetTitle, targetArtist, candidateTitle, candidateArtist, candidatePageUrl)) {
    return false;
  }
  if (
    !MIRROR_NOISE_RE.test(`${targetTitle || ""} ${targetArtist || ""}`) &&
    MIRROR_NOISE_RE.test((candidateTitle || "").replace(/[_./\\|]+/g, " "))
  ) {
    return false;
  }
  if (isMatchingExternalFallback(targetTitle, targetArtist, candidateTitle, candidateArtist, targetDurationSec, candidateDurationSec)) {
    return true;
  }
  if (
    typeof targetDurationSec === "number" &&
    typeof candidateDurationSec === "number" &&
    targetDurationSec > 20 &&
    candidateDurationSec > 20 &&
    Math.abs(targetDurationSec - candidateDurationSec) > 18
  ) {
    return false;
  }
  const norm = (s: string) =>
    (s || "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\u0131/g, "i")
      .replace(/\u0130/g, "i")
      .replace(/[\u015F\u015E]/g, "s")
      .replace(/[\u011F\u011E]/g, "g")
      .replace(/[\u00FC\u00DC]/g, "u")
      .replace(/[\u00F6\u00D6]/g, "o")
      .replace(/[\u00E7\u00C7]/g, "c")
      .replace(/[يك]/g, (c) => (c === "ي" ? "ی" : "ک"))
      .replace(/[أإآ]/g, "ا")
      .replace(/ة/g, "ه")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();

  const { title: cleanTargetTitle, artist: cleanTargetArtist } = extractCleanTitleAndArtist(
    targetTitle,
    targetArtist,
  );
  const { title: cleanCandTitle, artist: cleanCandArtist } = extractCleanTitleAndArtist(
    candidateTitle,
    candidateArtist || "",
  );
  const primaryArtist = extractPrimaryArtist(cleanTargetArtist || targetArtist);
  const normPrimaryArtist = norm(primaryArtist || cleanTargetArtist || targetArtist);
  const isGenericArtist =
    !normPrimaryArtist ||
    /^(?:spotify|spotify artist|artist|youtube|soundcloud|apple music|deezer|music)$/.test(normPrimaryArtist);

  const rawCandArtist = norm(cleanCandArtist || candidateArtist || "");
  const candArtistVariants = rawCandArtist
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => {
      const s = w.replace(/(?:vevo|official|music|records|tv|topic|channel)$/i, "");
      return s.length >= 2 && s !== w ? [w, s] : [w];
    });
  const candIdentityStr = `${rawCandArtist} ${candArtistVariants.join(" ")} ${norm(candidateTitle)}`.trim();
  const candIdentityTokens = new Set(candIdentityStr.split(/\s+/).filter(Boolean));
  const candIdentityCompact = candIdentityStr.replace(/\s+/g, "");
  const artistWords = normPrimaryArtist
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .filter((w) => !MIRROR_TITLE_NOISE_TOKENS.has(w));
  const allTargetArtists = (cleanTargetArtist || targetArtist || "")
    .split(/\s*(?:,|،|&|×|\/|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*/i)
    .map((a) => norm(a))
    .filter(
      (a) =>
        a.length >= 2 &&
        !/^(?:spotify|spotify artist|artist|youtube|soundcloud|apple music|deezer|various artists|music)$/.test(a),
    );

  let artistOk = true;
  if (!isGenericArtist && artistWords.length > 0) {
    const longArtistWords = artistWords.filter((w) => w.length >= 3);
    const wordsToCheck = longArtistWords.length > 0 ? longArtistWords : artistWords;
    const compactArtist = normPrimaryArtist.replace(/\s+/g, "");
    artistOk =
      (compactArtist.length >= 5 && candIdentityCompact.includes(compactArtist)) ||
      wordsToCheck.some((w) => candIdentityTokens.has(w));
    if (!artistOk && allTargetArtists.length > 1) {
      const closeDuration =
        typeof targetDurationSec === "number" &&
        typeof candidateDurationSec === "number" &&
        targetDurationSec > 20 &&
        candidateDurationSec > 20 &&
        Math.abs(targetDurationSec - candidateDurationSec) <= 15;
      if (closeDuration) {
        artistOk = allTargetArtists.slice(1).some((sec) => {
          const secWords = sec.split(/\s+/).filter((w) => w.length >= 4 && !MIRROR_TITLE_NOISE_TOKENS.has(w));
          const compactSec = sec.replace(/\s+/g, "");
          return (
            (compactSec.length >= 5 && candIdentityCompact.includes(compactSec)) ||
            secWords.some((w) => candIdentityTokens.has(w))
          );
        });
      }
    }
    if (!artistOk) {
      return false;
    }
  }

  const targetArtistTokenSet = new Set([
    ...artistWords,
    ...allTargetArtists.flatMap((a) => a.split(/\s+/).filter((w) => w.length >= 2)),
  ]);
  // Only strip candidate artist tokens that actually belong to the requested artist so
  // third-party mashup/remix uploader names (e.g. "Amin Safari Ft Behnam Bani") cannot erase themselves.
  const matchedCandArtistTokens = candArtistVariants.filter(
    (tok) =>
      targetArtistTokenSet.has(tok) ||
      Array.from(targetArtistTokenSet).some((tw) => tw.length >= 3 && tok.startsWith(tw)),
  );
  const artistTokenSet = new Set([...targetArtistTokenSet, ...matchedCandArtistTokens]);
  const stripDecoratorsForMirror = (s: string) =>
    s
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(
        /\((?:prod\.?|feat\.?|ft\.?|featuring|with|explicit|clean|official|officiel(?:le)?|oficial|ufficiale|audio|video|visualizer|performance(?:\s*video)?|lyrics?|paroles|letra(?:s)?|testo|songtext|tekst|traduction|traducida|subtitulad[oa]|subtitled|resmi|from\s+[^)]+|remaster(?:ed)?(?:\s*\d{4})?|\d{4}\s*remaster(?:ed)?|radio\s*edit|single\s*version|album\s*version|deluxe)[^)]*\)/gi,
        " ",
      )
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/\b(?:feat\.?|ft\.?|featuring)\s+[^\-–—|(\[]+$/gi, " ")
      .replace(/\s*\|.*$/g, " ")
      .replace(/\s*[-–—]\s*(?:\d{4}\s*remaster(?:ed)?|remaster(?:ed)?(?:\s*\d{4})?|radio\s*edit|single\s*version|album\s*version|explicit|clean|single|ep)\s*$/gi, " ");
  const tokenizeTitle = (s: string) =>
    norm(stripDecoratorsForMirror(s))
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !MIRROR_TITLE_NOISE_TOKENS.has(w) && !artistTokenSet.has(w));

  let titleWords = tokenizeTitle(cleanTargetTitle || targetTitle);
  if (titleWords.length === 0) {
    titleWords = norm(stripDecoratorsForMirror(cleanTargetTitle || targetTitle))
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !MIRROR_TITLE_NOISE_TOKENS.has(w));
  }
  let candTitleWords = tokenizeTitle(cleanCandTitle || candidateTitle);
  if (candTitleWords.length === 0) {
    candTitleWords = norm(stripDecoratorsForMirror(cleanCandTitle || candidateTitle))
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !MIRROR_TITLE_NOISE_TOKENS.has(w));
  }
  if (titleWords.length === 0) {
    const normSym = (s: string) =>
      stripDecoratorsForMirror(s)
        .replace(/\u1438/g, "<")
        .replace(/\u1433/g, ">")
        .replace(/\uFF0F/g, "/")
        .replace(/💔/g, "</3")
        .replace(/❤️|♥|♡/g, "<3")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
    const symT = normSym(cleanTargetTitle || targetTitle);
    const symC = normSym(cleanCandTitle || candidateTitle);
    if (symT.length >= 1 && symT === symC && artistOk) {
      return true;
    }
  }
  if (titleWords.length === 0 || candTitleWords.length === 0) return false;

  const tSet = new Set(titleWords);
  const cSet = new Set(candTitleWords);
  let overlap = 0;
  for (const w of tSet) {
    if (cSet.has(w)) overlap += 1;
  }
  if (tSet.size === 1) {
    if (overlap === 1 && cSet.size === 1) return true;
    const withinCloseDur =
      typeof targetDurationSec !== "number" ||
      typeof candidateDurationSec !== "number" ||
      targetDurationSec <= 20 ||
      candidateDurationSec <= 20 ||
      Math.abs(targetDurationSec - candidateDurationSec) <= 15;
    return overlap === 1 && cSet.size <= 4 && !isGenericArtist && artistOk && withinCloseDur;
  }
  const recall = overlap / tSet.size;
  const f1 = (2 * overlap) / (tSet.size + cSet.size);
  const extraCandTitleWords = cSet.size - overlap;
  if (tSet.size === 2) {
    return recall >= 1 && extraCandTitleWords <= 2 && f1 >= 0.68;
  }
  return recall >= 0.75 && extraCandTitleWords <= 2 && f1 >= 0.68;
}

const MIRROR_NOISE_RE =
  /\b(?:karaoke|reaction|1\s*hour|10\s*hours|slow(?:ed)?\s*(?:[\+&/,_-]\s*reverb|down|version)?|reverb|0\.\d+x|1\.\d+x|chopped|screwed|bass\s*boost(?:ed)?|8d|sped\s*up|speed\s*up|nightcore|instrumental|tutorial|lyrics?\s*prank|teaser|trailer|demo|freestyle|snippet|preview|ringtone|tik\s*tok\s*(?:version|edit|remix|sound)|remix|rmx|mash\s*-?\s*up|bootleg|rework|refix|blend|re-?edit|mega\s*-?\s*mix|non\s*-?\s*stop|mixtape|podcast|episode|medley|cover|vip|lo-?fi|unplugged|live|concert|dj|deej|deejay)\b|\(\s*slow\s*\)|\[\s*slow\s*\]|کارائوکه|کاور|تور|پشت\s*صحنه|ریمیکس|رمیکس|مشاپ|اجرای\s*زنده|اسلو|ریورب|اسپید|دمو|تیزر|دیجی|دی\s*جی|پادکست|اپیزود|مدلی|ادیت/i;

function scoreMirrorCandidate(
  targetTitle: string,
  targetArtist: string,
  targetDurationSec: number | undefined,
  cand: { title: string; artistName?: string; durationSec?: number; pageUrl?: string },
  source: "youtube" | "soundcloud" | "direct",
  hasPersianScript: boolean,
): number {
  if (!cand?.title) return -1;
  const allowNoise = MIRROR_NOISE_RE.test(`${targetTitle || ""} ${targetArtist || ""}`);
  if (hasUnofficialMirrorNoise(targetTitle, targetArtist, cand.title, cand.artistName, cand.pageUrl)) return -1;
  if (!allowNoise && MIRROR_NOISE_RE.test(cand.title.replace(/[_./\\|]+/g, " "))) return -1;

  let score = -1;
  if (
    isMatchingExternalFallback(
      targetTitle,
      targetArtist,
      cand.title,
      cand.artistName,
      targetDurationSec,
      cand.durationSec,
    )
  ) {
    score = 120;
  } else if (
    isRelaxedMirrorMatch(
      targetTitle,
      targetArtist,
      cand.title,
      cand.artistName,
      targetDurationSec,
      cand.durationSec,
      cand.pageUrl,
    )
  ) {
    score = 88;
  }
  if (score < 0) return -1;

  if (
    typeof targetDurationSec === "number" &&
    typeof cand.durationSec === "number" &&
    targetDurationSec > 20 &&
    cand.durationSec > 20
  ) {
    const delta = Math.abs(targetDurationSec - cand.durationSec);
    if (delta <= 3) score += 35;
    else if (delta <= 8) score += 25;
    else if (delta <= 15) score += 12;
    else if (delta > 75) score -= 40;
    else if (delta > 25) score -= 15;
  }

  const candArtist = (cand.artistName || "").trim();
  const candMeta = `${candArtist} ${cand.title}`.toLowerCase();
  const normLead = (s: string) =>
    (s || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  const cleanTargetLead = normLead(extractPrimaryArtist(targetArtist) || targetArtist);
  const targetIsGeneric =
    !cleanTargetLead ||
    /^(?:spotify|spotify artist|artist|youtube|soundcloud|apple music|deezer|music)$/.test(cleanTargetLead);
  let directLeadMatch = false;
  if (!targetIsGeneric) {
    const cleanCandLead = normLead(extractPrimaryArtist(candArtist) || candArtist);
    const { artist: extractedCandArtist } = extractCleanTitleAndArtist(cand.title, candArtist);
    const cleanExtractedCandLead = normLead(extractPrimaryArtist(extractedCandArtist) || extractedCandArtist);
    const normCandTitle = normLead(cand.title);
    const normTargetAll = normLead(targetArtist);
    const channelOwnsArtist = Boolean(
      cleanCandLead && (cleanCandLead === cleanTargetLead || cleanCandLead.includes(cleanTargetLead)),
    );
    directLeadMatch =
      channelOwnsArtist ||
      Boolean(
        cleanExtractedCandLead &&
          (cleanExtractedCandLead === cleanTargetLead || cleanExtractedCandLead.includes(cleanTargetLead)),
      );
    if (channelOwnsArtist) {
      score += 30;
    } else if (directLeadMatch) {
      // On SoundCloud, random reuploaders stuff the artist into the title; trust uploader-owned tracks more
      score += source === "soundcloud" ? -5 : 18;
    } else if (normCandTitle.includes(cleanTargetLead)) {
      score += source === "soundcloud" ? -15 : 8;
    } else if (
      cleanCandLead &&
      !normTargetAll.includes(cleanCandLead) &&
      !cleanTargetLead.includes(cleanCandLead) &&
      !normLead(candMeta).includes(cleanTargetLead)
    ) {
      score -= 35;
    }
  }
  if (source === "youtube") {
    score += 22;
    if (/-\s*topic$/i.test(candArtist) || /\bofficial\s*audio\b/i.test(cand.title)) {
      score += 35;
    } else if (/\b(?:vevo|official)\b/i.test(candMeta)) {
      score += 15;
    }
  } else if (source === "soundcloud" && !targetIsGeneric && !directLeadMatch) {
    score -= 20;
  } else if (source === "direct" && hasPersianScript) {
    score += 15;
  }

  return score;
}

const PERSIAN_TO_LATIN_CONSONANTS: Record<string, string> = {
  "\u067E": "p", "\u0628": "b", "\u062A": "t", "\u0637": "t", "\u062B": "s", "\u0633": "s", "\u0635": "s",
  "\u062C": "j", "\u0686": "ch", "\u062D": "h", "\u0647": "h", "\u062E": "kh", "\u062F": "d", "\u0630": "z",
  "\u0632": "z", "\u0636": "z", "\u0638": "z", "\u0631": "r", "\u0698": "zh", "\u0634": "sh", "\u063A": "gh",
  "\u0642": "gh", "\u0641": "f", "\u06A9": "k", "\u0643": "k", "\u06AF": "g", "\u0644": "l", "\u0645": "m",
  "\u0646": "n", "\u0648": "v", "\u06CC": "y", "\u064A": "y", "\u0649": "y",
};

function toConsonantSkeletonTokens(raw: string): string[] {
  const cleaned = (raw || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/[\u064B-\u065F\u0670\u200c]/g, "")
    .replace(/[\u0622\u0623\u0625\u0627\u0639\u0621\u0626\u0624]/g, "");
  let mapped = "";
  for (const ch of cleaned) {
    if (PERSIAN_TO_LATIN_CONSONANTS[ch]) {
      mapped += PERSIAN_TO_LATIN_CONSONANTS[ch];
    } else if (/[a-z0-9\s]/.test(ch)) {
      mapped += ch;
    } else {
      mapped += " ";
    }
  }
  return mapped
    .replace(/ph/g, "f")
    .replace(/gh|q/g, "gh")
    .replace(/w/g, "v")
    .replace(/[aeiou]/g, "")
    .replace(/(.)\1+/g, "$1")
    .split(/\s+/)
    .filter((tok) => tok.length >= 2);
}

function hasCrossScriptSkeletonMatch(expected: string, candidateHaystack: string): boolean {
  const expToks = toConsonantSkeletonTokens(expected);
  const candToks = toConsonantSkeletonTokens(candidateHaystack);
  if (expToks.length === 0 || candToks.length === 0) return false;
  const stripSemiVowels = (tok: string) => (tok.length > 2 ? tok.replace(/[vy]/g, "") : tok);
  let hits = 0;
  for (const e of expToks) {
    const eSemi = stripSemiVowels(e);
    if (
      candToks.some(
        (c) => {
          if (c === e) return true;
          if (e.length >= 3 && c.length >= 3 && (c.includes(e) || e.includes(c))) return true;
          const cSemi = stripSemiVowels(c);
          return eSemi.length >= 2 && eSemi === cSemi;
        },
      )
    ) {
      hits += 1;
    }
  }
  return expToks.length === 1 ? hits === 1 : hits >= Math.ceil(expToks.length * 0.6);
}

function pickCrossScriptMirrorCandidates<
  T extends { title: string; artistName?: string; durationSec?: number; pageUrl?: string },
>(candidates: T[], targetTitle: string, targetDurationSec?: number, targetArtist?: string): T[] {
  const allowNoise = MIRROR_NOISE_RE.test(`${targetTitle || ""} ${targetArtist || ""}`);
  const cleanTargetA = (targetArtist || "").trim();
  const hasRealArtist =
    cleanTargetA.length >= 2 &&
    !/^(?:spotify|spotify\s*artist|artist|youtube|soundcloud|apple\s*music|deezer|music)$/i.test(cleanTargetA);

  return candidates
    .filter((cand) => {
      if (!cand?.title) return false;
      if (hasUnofficialMirrorNoise(targetTitle, cleanTargetA, cand.title, cand.artistName, cand.pageUrl)) return false;
      if (!allowNoise && MIRROR_NOISE_RE.test(cand.title.replace(/[_./\\|]+/g, " "))) return false;
      if (typeof cand.durationSec === "number" && cand.durationSec > 0) {
        if (cand.durationSec < 45 || cand.durationSec > 600) return false;
        if (
          typeof targetDurationSec === "number" &&
          targetDurationSec > 20 &&
          Math.abs(targetDurationSec - cand.durationSec) > 12
        ) {
          return false;
        }
      }
      const candMeta = `${cand.artistName || ""} ${cand.title}`.trim();
      const titleMatched = hasCrossScriptSkeletonMatch(targetTitle, cand.title);
      if (!titleMatched) return false;
      if (hasRealArtist && !hasCrossScriptSkeletonMatch(cleanTargetA, candMeta)) {
        return false;
      }
      return true;
    })
    .slice(0, 3);
}

function pickSafeCutsceneOrRelaxedFallback<
  T extends { title: string; artistName?: string; durationSec?: number; pageUrl?: string },
>(
  candidates: T[],
  targetTitle: string,
  cleanArtist: string,
  targetDurationSec?: number,
): T[] {
  const allowNoise = MIRROR_NOISE_RE.test(`${targetTitle || ""} ${cleanArtist || ""}`);
  const cleanTargetA = (cleanArtist || "").trim();
  const hasRealArtist =
    cleanTargetA.length >= 2 &&
    !/^(?:spotify|spotify\s*artist|artist|youtube|soundcloud|apple\s*music|deezer|music)$/i.test(cleanTargetA);
  const foldQuick = (s: string) =>
    (s || "")
      .replace(/\u0131/g, "i")
      .replace(/\u0130/g, "i")
      .replace(/[\u015F\u015E]/g, "s")
      .replace(/[\u011F\u011E]/g, "g")
      .replace(/[\u00FC\u00DC]/g, "u")
      .replace(/[\u00F6\u00D6]/g, "o")
      .replace(/[\u00E7\u00C7]/g, "c")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  const artistRequiredToks = hasRealArtist
    ? foldQuick(cleanTargetA)
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !MIRROR_TITLE_NOISE_TOKENS.has(w))
    : [];

  return candidates
    .filter((cand) => {
      if (!cand?.title) return false;
      if (hasUnofficialMirrorNoise(targetTitle, cleanArtist, cand.title, cand.artistName, cand.pageUrl)) return false;
      if (!allowNoise && MIRROR_NOISE_RE.test(cand.title.replace(/[_./\\|]+/g, " "))) return false;
      const candDur = typeof cand.durationSec === "number" ? cand.durationSec : 0;
      if (candDur > 0 && (candDur < 35 || candDur > 600)) return false;
      if (typeof targetDurationSec === "number" && targetDurationSec > 20 && candDur > 20) {
        if (Math.abs(targetDurationSec - candDur) > 75) return false;
      }
      if (isMatchingExternalFallback(targetTitle, cleanArtist, cand.title, cand.artistName, undefined, undefined)) {
        return true;
      }
      const withinRelaxedDur =
        typeof targetDurationSec !== "number" ||
        targetDurationSec <= 20 ||
        candDur <= 0 ||
        Math.abs(targetDurationSec - candDur) <= 45;
      if (
        withinRelaxedDur &&
        isRelaxedMirrorMatch(targetTitle, cleanArtist, cand.title, cand.artistName, undefined, undefined)
      ) {
        return true;
      }
      // Tier 3 safe fallback: still enforces artist alignment when a real artist name exists so homonyms never hijack playback
      const candMeta = `${cand.artistName || ""} ${cand.title}`.trim();
      const foldedCandMeta = foldQuick(candMeta);
      const compactCandMeta = foldedCandMeta.replace(/\s+/g, "");
      const candMetaWords = new Set(foldedCandMeta.split(/\s+/).filter(Boolean));
      const artistAligned =
        !hasRealArtist ||
        artistRequiredToks.some((at) => candMetaWords.has(at) || (at.length >= 4 && compactCandMeta.includes(at))) ||
        hasCrossScriptSkeletonMatch(cleanTargetA, candMeta);
      if (!artistAligned) return false;

      const tToks = foldQuick(targetTitle)
        .split(/\s+/)
        .filter((w) => w.length >= 2 && !MIRROR_TITLE_NOISE_TOKENS.has(w));
      const cTokSet = new Set(foldQuick(cand.title).split(/\s+/).filter(Boolean));
      if (tToks.length === 0) return false;
      const hitCount = tToks.filter((tok) => cTokSet.has(tok)).length;
      const tier3TitleOk = tToks.length === 1 ? hitCount === 1 : hitCount / tToks.length >= 0.75;
      const tier3DurOk =
        typeof targetDurationSec !== "number" ||
        targetDurationSec <= 20 ||
        candDur <= 20 ||
        Math.abs(targetDurationSec - candDur) <= (tToks.length === 1 ? 15 : 35);
      return tier3TitleOk && tier3DurOk;
    })
    .sort((a, b) => {
      if (typeof targetDurationSec !== "number" || targetDurationSec <= 20) return 0;
      const da = a.durationSec ? Math.abs(targetDurationSec - a.durationSec) : 999;
      const db = b.durationSec ? Math.abs(targetDurationSec - b.durationSec) : 999;
      return da - db;
    })
    .slice(0, 3);
}

let monochromeFailStreak = 0;
let monochromeSessionDeadUntilMs = 0;

async function resolveDirectMirrorOnDevice(
  track: Track,
  skipYtId?: string | null,
): Promise<{
  url: string;
  source: "youtube" | "soundcloud" | "direct";
  pageUrl?: string;
  durationSec?: number;
  userAgent?: string;
  mimeType?: string;
  protocol?: string;
} | null> {
  if (!isYouTubeDirectAvailable()) return null;
  const { title: rawCleanT, artist: rawCleanA } = extractCleanTitleAndArtist(track.title, track.artistName);
  const primaryArtist = extractPrimaryArtist(rawCleanA || track.artistName);
  const cleanArtist =
    primaryArtist ||
    (rawCleanA && !/^(?:spotify|spotify\s*artist|artist|youtube|soundcloud|apple\s*music|deezer)$/i.test(rawCleanA.trim())
      ? rawCleanA.trim()
      : "");
  const primaryQuery = buildPrimaryMirrorSearchQuery(track.title, track.artistName);
  const fullQuery = buildCleanMirrorSearchQuery(track.title, track.artistName);
  const baseQuery = primaryQuery || fullQuery;
  const titleOnlyQuery = (rawCleanT || track.title || "").replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
  if (baseQuery.length < 2 && titleOnlyQuery.length < 2) return null;

  type MirrorMatch = {
    url: string;
    source: "youtube" | "soundcloud" | "direct";
    pageUrl?: string;
    durationSec?: number;
    userAgent?: string;
    mimeType?: string;
    protocol?: string;
    score: number;
  };
  const hasPersianScript = /[\u0600-\u06FF]/.test(
    `${track.title} ${track.artistName} ${track.titleFa || ""} ${track.artistNameFa || ""}`,
  );
  const isLikelyPersianLatin =
    !hasPersianScript &&
    /(?:\b(?:shadmehr|aghili|chavoshi|moein|tataloo|dorcci|hichkas|yas|pishro|ho3ein|shervin|hajipour|siavash|ghomayshi|haydeh|mahasti|ebi|dariush|googoosh|hayedeh|sasy|alireza|jj|sijal|behzad|leito|khalse|tohi|reza|sadeghi|bahram|sorena|yeganeh|macan|horosh|farzad|farzin|mehrad|hidden|erfan|putak|poori|shayea|koorosh)\b)/i.test(
      `${track.title} ${track.artistName}`,
    );

  const tryResolveMonochromePipeline = async (): Promise<MirrorMatch | null> => {
    if (Date.now() < monochromeSessionDeadUntilMs) return null;
    let monoList = await searchMonochromeDirect(baseQuery, 8).catch(() => null);
    if ((!monoList || monoList.length === 0) && fullQuery && fullQuery !== baseQuery) {
      monoList = await searchMonochromeDirect(fullQuery, 8).catch(() => null);
    }
    if ((!monoList || monoList.length === 0) && titleOnlyQuery && titleOnlyQuery !== baseQuery) {
      monoList = await searchMonochromeDirect(titleOnlyQuery, 6).catch(() => null);
    }
    if (!monoList || monoList.length === 0) return null;

    let matchedMono = monoList
      .filter((cand) => Boolean(cand.audioUrl && cand.audioUrl.startsWith("http")))
      .map((cand) => ({
        cand,
        score: scoreMirrorCandidate(track.title, cleanArtist, track.durationSec, cand, "direct", hasPersianScript),
      }))
      .filter((entry) => entry.score >= 85)
      .sort((a, b) => b.score - a.score);

    if (matchedMono.length === 0) {
      matchedMono = pickCrossScriptMirrorCandidates(
        monoList.filter((cand) => Boolean(cand.audioUrl && cand.audioUrl.startsWith("http"))),
        track.title,
        track.durationSec,
        cleanArtist,
      ).map((cand) => ({ cand, score: 80 }));
    }
    if (matchedMono.length === 0) return null;
    for (const top of matchedMono.slice(0, 2)) {
      const monoAlive = await probeDirectStreamUrl(top.cand.audioUrl, 1800).catch(() => false);
      if (monoAlive) {
        monochromeFailStreak = 0;
        monochromeSessionDeadUntilMs = 0;
        return {
          url: top.cand.audioUrl,
          source: "direct",
          pageUrl: top.cand.pageUrl || top.cand.audioUrl,
          durationSec: top.cand.durationSec,
          mimeType: "audio/flac",
          score: top.score,
        };
      }
    }
    monochromeFailStreak += 1;
    if (monochromeFailStreak >= 1) {
      monochromeSessionDeadUntilMs = Date.now() + 10 * 60 * 1000;
    }
    return null;
  };

  const resolveFirstMatchingInParallel = async <T,>(
    items: T[],
    resolver: (item: T) => Promise<MirrorMatch | null>,
  ): Promise<MirrorMatch | null> => {
    const topItems = items.slice(0, 2);
    if (topItems.length > 0) {
      const settledTop = await Promise.allSettled(topItems.map((item) => resolver(item)));
      const winners = settledTop
        .map((r) => (r.status === "fulfilled" ? r.value : null))
        .filter((v): v is MirrorMatch => Boolean(v?.url))
        .sort((a, b) => b.score - a.score);
      if (winners.length > 0) return winners[0];
    }
    for (const item of items.slice(2, 4)) {
      const hit = await resolver(item).catch(() => null);
      if (hit?.url) return hit;
    }
    return null;
  };

  const tryResolveSoundCloudPipeline = async (): Promise<MirrorMatch | null> => {
    let scList = await searchSoundCloudDirect(baseQuery, 8).catch(() => null);
    if ((!scList || scList.length === 0) && fullQuery && fullQuery !== baseQuery) {
      scList = await searchSoundCloudDirect(fullQuery, 8).catch(() => null);
    }
    if ((!scList || scList.length === 0) && !cleanArtist && titleOnlyQuery && titleOnlyQuery !== baseQuery) {
      scList = await searchSoundCloudDirect(titleOnlyQuery, 6).catch(() => null);
    }
    const scoreScPool = (list: typeof scList) => {
      const validSc = (list || []).filter((cand) => Boolean(cand.pageUrl));
      let matchedSc = validSc
        .map((cand) => ({
          cand,
          score: scoreMirrorCandidate(track.title, cleanArtist, track.durationSec, cand, "soundcloud", hasPersianScript),
        }))
        .filter((entry) => entry.score >= 85)
        .sort((a, b) => b.score - a.score);
      if (matchedSc.length === 0 && hasPersianScript) {
        matchedSc = pickCrossScriptMirrorCandidates(validSc, track.title, track.durationSec, cleanArtist).map((cand) => ({
          cand,
          score: 80,
        }));
      }
      if (matchedSc.length === 0 && isLikelyPersianLatin) {
        matchedSc = pickCrossScriptMirrorCandidates(validSc, track.title, track.durationSec, cleanArtist).map((cand) => ({
          cand,
          score: 80,
        }));
      }
      if (matchedSc.length === 0) {
        matchedSc = pickSafeCutsceneOrRelaxedFallback(validSc, track.title, cleanArtist, track.durationSec).map((cand) => ({
          cand,
          score: 86,
        }));
      }
      return matchedSc;
    };
    let matchedSc = scoreScPool(scList);
    if (matchedSc.length === 0 && titleOnlyQuery.length >= 4 && titleOnlyQuery !== baseQuery) {
      const titleOnlySc = await searchSoundCloudDirect(titleOnlyQuery, 8).catch(() => null);
      if (titleOnlySc && titleOnlySc.length > 0) {
        matchedSc = scoreScPool([...(scList || []), ...titleOnlySc]);
      }
    }
    if (matchedSc.length === 0 && cleanArtist && cleanArtist.includes(" ") && titleOnlyQuery.length >= 2) {
      const artistParts = cleanArtist.split(/\s+/).filter(Boolean);
      const lastArtistWord = artistParts[artistParts.length - 1] || "";
      if (lastArtistWord.length >= 3) {
        const lastWordQuery = `${lastArtistWord} ${titleOnlyQuery}`.trim();
        if (lastWordQuery !== baseQuery) {
          const lastWordSc = await searchSoundCloudDirect(lastWordQuery, 8).catch(() => null);
          if (lastWordSc && lastWordSc.length > 0) {
            matchedSc = scoreScPool([...(scList || []), ...lastWordSc]);
          }
        }
      }
    }
    return resolveFirstMatchingInParallel(matchedSc, async (entry) => {
      const cand = entry.cand;
      if (!cand.pageUrl) return null;
      const directSc = await resolveSoundCloudStreamDirect(cand.pageUrl).catch(() => null);
      if (!directSc?.url) return null;
      return {
        url: directSc.url,
        source: "soundcloud",
        pageUrl: cand.pageUrl,
        durationSec: directSc.durationSec || cand.durationSec,
        userAgent: directSc.userAgent,
        mimeType: directSc.mimeType,
        protocol: directSc.protocol,
        score: entry.score,
      };
    });
  };

  const tryResolveYouTubePipeline = async (): Promise<MirrorMatch | null> => {
    const preferAudioFirst =
      !hasPersianScript &&
      !isLikelyPersianLatin &&
      !/\b(?:audio|topic|lyric|official)\b/i.test(baseQuery);
    const firstQuery = preferAudioFirst ? `${baseQuery} audio`.trim() : baseQuery;
    const secondQuery = preferAudioFirst ? baseQuery : `${baseQuery} audio`.trim();

    const allSeenValidYt: Track[] = [];
    const seenYtIds = new Set<string>();
    const scoreYtCandidates = (rawList: Track[] | null) => {
      if (!rawList || rawList.length === 0) return [];
      const validYt = rawList.filter((cand) => {
        const cid = extractYouTubeIdClient(cand.pageUrl || cand.audioUrl || cand.id);
        if (!cid || (skipYtId && cid === skipYtId)) return false;
        if (!seenYtIds.has(cid)) {
          seenYtIds.add(cid);
          allSeenValidYt.push(cand);
        }
        return true;
      });
      let matchedYt = validYt
        .map((cand) => ({
          cand,
          score: scoreMirrorCandidate(track.title, cleanArtist, track.durationSec, cand, "youtube", hasPersianScript),
        }))
        .filter((entry) => entry.score >= 85)
        .sort((a, b) => b.score - a.score);

      if (matchedYt.length === 0 && hasPersianScript) {
        matchedYt = pickCrossScriptMirrorCandidates(validYt, track.title, track.durationSec, cleanArtist).map((cand) => ({
          cand,
          score: 80,
        }));
      }
      if (matchedYt.length === 0 && isLikelyPersianLatin) {
        matchedYt = pickCrossScriptMirrorCandidates(validYt, track.title, track.durationSec, cleanArtist).map((cand) => ({
          cand,
          score: 80,
        }));
      }
      return matchedYt;
    };

    const [firstRes, secondRes] = await Promise.allSettled([
      searchYouTubeDirect(firstQuery, 8).catch(() => null),
      secondQuery !== firstQuery ? searchYouTubeDirect(secondQuery, 8).catch(() => null) : Promise.resolve(null),
    ]);
    const firstList = firstRes.status === "fulfilled" && Array.isArray(firstRes.value) ? firstRes.value : [];
    const secondList = secondRes.status === "fulfilled" && Array.isArray(secondRes.value) ? secondRes.value : [];
    const combinedYtList = [...firstList, ...secondList];
    let matchedYt = scoreYtCandidates(combinedYtList.length > 0 ? combinedYtList : null);
    if (matchedYt.length === 0 && titleOnlyQuery && titleOnlyQuery !== baseQuery) {
      matchedYt = scoreYtCandidates(await searchYouTubeDirect(titleOnlyQuery, 6).catch(() => null));
    }
    if (matchedYt.length === 0 && allSeenValidYt.length > 0) {
      matchedYt = pickSafeCutsceneOrRelaxedFallback(
        allSeenValidYt,
        track.title,
        cleanArtist,
        track.durationSec,
      ).map((cand) => ({ cand, score: 86 }));
    }
    if (matchedYt.length === 0) return null;

    return resolveFirstMatchingInParallel(matchedYt, async (entry) => {
      const cand = entry.cand;
      const cid = extractYouTubeIdClient(cand.pageUrl || cand.audioUrl || cand.id);
      if (!cid) return null;
      const directYt = await resolveYouTubeStreamDirect(cid).catch(() => null);
      if (!directYt?.url) return null;
      return {
        url: directYt.url,
        source: "youtube",
        pageUrl: cand.pageUrl || `https://www.youtube.com/watch?v=${cid}`,
        durationSec: directYt.durationSec || cand.durationSec,
        userAgent: directYt.userAgent,
        mimeType: directYt.mimeType,
        score: entry.score,
      };
    });
  };

  const tryResolveDirectPortalsPipeline = async (): Promise<MirrorMatch | null> => {
    if (!hasPersianScript && !isLikelyPersianLatin) return null;
    const portalList = await searchDirectPortals(baseQuery, 6).catch(() => null);
    if (!portalList || portalList.length === 0) return null;
    const scoredDirect = portalList
      .map((cand) => ({
        cand,
        score: scoreMirrorCandidate(track.title, cleanArtist, track.durationSec, cand, "direct", hasPersianScript),
      }))
      .filter((entry) => entry.score >= 85)
      .sort((a, b) => b.score - a.score);

    let orderedDirect = scoredDirect;
    if (orderedDirect.length === 0) {
      orderedDirect = pickCrossScriptMirrorCandidates(portalList, track.title, track.durationSec, cleanArtist).map((cand) => ({
        cand,
        score: 80,
      }));
    }
    for (const entry of orderedDirect.slice(0, 3)) {
      const cand = entry.cand;
      if (cand.audioUrl && /^https?:\/\//i.test(cand.audioUrl)) {
        return {
          url: cand.audioUrl,
          source: "direct",
          pageUrl: cand.pageUrl,
          durationSec: cand.durationSec,
          score: entry.score,
        };
      }
      if (cand.pageUrl) {
        const audioUrl = await resolveDirectPortalAudio(cand.pageUrl).catch(() => null);
        if (audioUrl) {
          return {
            url: audioUrl,
            source: "direct",
            pageUrl: cand.pageUrl,
            durationSec: cand.durationSec,
            score: entry.score,
          };
        }
      }
    }
    return null;
  };

  const tryResolveJioSaavnPipeline = async (): Promise<MirrorMatch | null> => {
    let jioList = await searchJioSaavnDirect(baseQuery, 15).catch(() => null);
    if ((!jioList || jioList.length === 0) && fullQuery && fullQuery !== baseQuery) {
      jioList = await searchJioSaavnDirect(fullQuery, 15).catch(() => null);
    }
    if ((!jioList || jioList.length === 0) && !cleanArtist && titleOnlyQuery && titleOnlyQuery !== baseQuery) {
      jioList = await searchJioSaavnDirect(titleOnlyQuery, 6).catch(() => null);
    }
    const scoreJioPool = (list: typeof jioList) => {
      const valid = (list || []).filter((cand) => Boolean(cand.audioUrl && cand.audioUrl.startsWith("https://")));
      let matched = valid
        .map((cand) => ({
          cand,
          score: scoreMirrorCandidate(track.title, cleanArtist, track.durationSec, cand, "direct", hasPersianScript),
        }))
        .filter((entry) => entry.score >= 85)
        .sort((a, b) => b.score - a.score);
      if (matched.length === 0 && (hasPersianScript || isLikelyPersianLatin)) {
        matched = pickCrossScriptMirrorCandidates(valid, track.title, track.durationSec, cleanArtist).map((cand) => ({
          cand,
          score: 80,
        }));
      }
      if (matched.length === 0) {
        matched = pickSafeCutsceneOrRelaxedFallback(valid, track.title, cleanArtist, track.durationSec).map((cand) => ({
          cand,
          score: 86,
        }));
      }
      return matched;
    };
    let matchedJio = scoreJioPool(jioList);
    if (matchedJio.length === 0 && titleOnlyQuery.length >= 4 && titleOnlyQuery !== baseQuery) {
      const titleOnlyJio = await searchJioSaavnDirect(titleOnlyQuery, 15).catch(() => null);
      if (titleOnlyJio && titleOnlyJio.length > 0) {
        matchedJio = scoreJioPool([...(jioList || []), ...titleOnlyJio]);
      }
    }
    if (matchedJio.length === 0) return null;
    const top = matchedJio[0];
    return {
      url: top.cand.audioUrl,
      source: "direct",
      pageUrl: top.cand.pageUrl || top.cand.audioUrl,
      durationSec: top.cand.durationSec,
      mimeType: "audio/mp4",
      score: top.score,
    };
  };

  const monoPromise = tryResolveMonochromePipeline().catch(() => null);
  const ytPromise = tryResolveYouTubePipeline().catch(() => null);
  const scPromise = tryResolveSoundCloudPipeline().catch(() => null);
  const jioPromise = tryResolveJioSaavnPipeline().catch(() => null);
  const dpPromise =
    hasPersianScript || isLikelyPersianLatin
      ? tryResolveDirectPortalsPipeline().catch(() => null)
      : Promise.resolve(null);
  const includeDirectPortals = hasPersianScript || isLikelyPersianLatin;
  const fastPipelines: Array<Promise<MirrorMatch | null>> = includeDirectPortals
    ? [ytPromise, scPromise, dpPromise, jioPromise]
    : [ytPromise, scPromise, jioPromise];

  return await new Promise<MirrorMatch | null>((resolve) => {
    const startedAt = Date.now();
    let fastRemaining = fastPipelines.length;
    let settled = false;
    let bestFastCandidate: MirrorMatch | null = null;
    let bestMonoBackup: MirrorMatch | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    let fastTierWaitTimer: ReturnType<typeof setTimeout> | null = null;
    let extendedDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (choice: MirrorMatch | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      if (extendedDeadlineTimer) clearTimeout(extendedDeadlineTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (fastTierWaitTimer) clearTimeout(fastTierWaitTimer);
      resolve(choice);
    };

    const isCatalogSource =
      track.source === "deezer" || track.source === "apple" || track.source === "spotify";
    const deadlineTimer = setTimeout(() => {
      if (settled) return;
      if (!isCatalogSource || bestFastCandidate || bestMonoBackup) {
        finish(bestFastCandidate || bestMonoBackup);
      }
    }, 7500);
    extendedDeadlineTimer = setTimeout(() => {
      finish(bestFastCandidate || bestMonoBackup);
    }, 12000);

    fastTierWaitTimer = setTimeout(() => {
      if (!settled && !bestFastCandidate && bestMonoBackup) {
        finish(bestMonoBackup);
      }
    }, 3800);

    void monoPromise.then((monoMatch) => {
      if (settled || !monoMatch?.url) return;
      if (!bestMonoBackup || monoMatch.score > bestMonoBackup.score) {
        bestMonoBackup = monoMatch;
      }
      if (!bestFastCandidate && (fastRemaining <= 0 || Date.now() - startedAt >= 3800)) {
        finish(bestMonoBackup);
      }
    });

    for (const pipeline of fastPipelines) {
      void pipeline.then((match) => {
        if (settled) return;
        if (match?.url) {
          if (!bestFastCandidate || match.score > bestFastCandidate.score) {
            bestFastCandidate = match;
          }
          // Immediate 0ms finish only for high-confidence official/exact-artist matches so unofficial
          // SoundCloud reuploads never preempt YouTube - Topic / Official Audio / studio masters.
          const isInstantOfficialWin =
            match.score >= 165 ||
            (match.source === "youtube" && match.score >= 140) ||
            (match.source === "direct" && match.score >= 145);
          if (isInstantOfficialWin) {
            finish(bestFastCandidate);
            return;
          }
          if (bestFastCandidate.score >= 120) {
            if (graceTimer) clearTimeout(graceTimer);
            const waitMs = bestFastCandidate.source === "soundcloud" ? 480 : 180;
            graceTimer = setTimeout(() => {
              finish(bestFastCandidate || bestMonoBackup);
            }, waitMs);
          } else if (!graceTimer && fastRemaining > 1) {
            graceTimer = setTimeout(() => {
              finish(bestFastCandidate || bestMonoBackup);
            }, 600);
          }
        }
        fastRemaining -= 1;
        if (fastRemaining <= 0) {
          if (bestFastCandidate) {
            finish(bestFastCandidate);
          } else if (bestMonoBackup) {
            finish(bestMonoBackup);
          } else {
            // Wait up to fastTierWaitTimer/deadlineTimer for Monochrome backup if still in flight
            void monoPromise.then(() => {
              if (!settled) {
                finish(bestMonoBackup);
              }
            });
          }
        }
      });
    }
  });
}

const REPEAT_MODE_STORAGE_KEY = "soundify_repeat_mode";

function parseRepeatMode(raw: unknown): RepeatMode | null {
  return raw === "off" || raw === "all" || raw === "one" ? raw : null;
}

function readStoredRepeatMode(): RepeatMode | null {
  if (typeof window === "undefined") return null;
  try {
    const explicit = parseRepeatMode(window.localStorage?.getItem(REPEAT_MODE_STORAGE_KEY));
    if (explicit) return explicit;
    const saved = window.localStorage?.getItem("soundify_player_state");
    if (saved) {
      const parsed = JSON.parse(saved) as { repeat?: unknown };
      return parseRepeatMode(parsed?.repeat);
    }
  } catch {}
  return null;
}

function persistRepeatMode(mode: RepeatMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(REPEAT_MODE_STORAGE_KEY, mode);
    const saved = window.localStorage?.getItem("soundify_player_state");
    if (saved) {
      const parsed = JSON.parse(saved) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && parsed.repeat !== mode) {
        window.localStorage?.setItem("soundify_player_state", JSON.stringify({ ...parsed, repeat: mode }));
      }
    }
  } catch {}
}

export interface LyricsRefreshResult {
  found: boolean;
  source: string;
}

interface PlayerContextValue {
  currentTrack: Track | null;
  queue: Track[];
  isPlaying: boolean;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  playbackRate: number;
  expanded: boolean;
  queueOpen: boolean;
  visualizerEnabled: boolean;
  lyrics: LyricLine[];
  lyricsSource: string;
  lyricsLoading: boolean;
  analyserNode: AnalyserNode | null;
  playbackContextId: string | null;
  getCurrentTime: () => number;
  playTrack: (
    track: Track,
    newQueue?: Track[],
    startTime?: number,
    autoPlay?: boolean,
    playbackContextId?: string | null,
  ) => void;
  togglePlay: () => void;
  next: (fromEnded?: boolean) => void;
  prev: (forcePrev?: boolean) => void;
  seek: (seconds: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setPlaybackRate: (rate: number) => void;
  setExpanded: (open: boolean) => void;
  setQueueOpen: (open: boolean) => void;
  setVisualizerEnabled: (enabled: boolean) => void;
  refreshLyrics: (
    forceFetch?: boolean,
    customQuery?: { queryTitle?: string; queryArtist?: string; preferredSource?: string },
  ) => Promise<LyricsRefreshResult>;
  setLyricsLines: (lines: LyricLine[], source: string) => void;
  updateTrackInQueue: (updated: Track) => void;
  addToQueue: (track: Track) => void;
  playNextInQueue: (track: Track) => void;
  removeFromQueue: (trackId: string) => void;
  startSongRadio: (seedTrack: Track, options?: { forceRebuild?: boolean }) => Promise<void>;
  warmTracksForInstantPlay?: (tracks: Track[], maxCount?: number) => void;
  radioLoading: boolean;
  lyricsOffsetMs: number;
  adjustLyricsOffset: (deltaMs: number) => void;
  saveLyricsOffset: (targetOffsetMs?: number) => Promise<boolean>;
  applyLyricsSource: (source: string, lrcContent: string) => Promise<boolean>;
  offlineNotice: string | null;
  dismissOfflineNotice: () => void;
  isOffline: boolean;
  isCurrentTrackOffline: boolean;
  isBuffering: boolean;
  isCrossfading: boolean;
  crossfadeFromTrack: Track | null;
}

interface PlayerProgressContextValue {
  currentTime: number;
  duration: number;
  activeLyricIndex: number;
}

type SyncMessage =
  | { type: "QUERY_LEADER"; fromTabId: string }
  | {
      type: "LEADER_ANNOUNCE";
      leaderTabId: string;
      track: Track | null;
      queue: Track[];
      isPlaying: boolean;
      currentTime: number;
      duration: number;
      volume: number;
      muted: boolean;
      repeat: RepeatMode;
      shuffle: boolean;
      playbackRate: number;
      lyrics: LyricLine[];
      lyricsSource: string;
    }
  | {
      type: "LEADER_STATE_CHANGE";
      leaderTabId: string;
      track: Track | null;
      queue: Track[];
      isPlaying: boolean;
      currentTime: number;
      duration: number;
      volume: number;
      muted: boolean;
      repeat: RepeatMode;
      shuffle: boolean;
      playbackRate: number;
      lyrics: LyricLine[];
      lyricsSource: string;
    }
  | {
      type: "TIME_SYNC";
      leaderTabId: string;
      currentTime: number;
      duration: number;
      isPlaying: boolean;
    }
  | {
      type: "COMMAND_PLAY_TRACK";
      fromTabId: string;
      track: Track;
      newQueue?: Track[];
    }
  | { type: "COMMAND_TOGGLE_PLAY"; fromTabId: string }
  | { type: "COMMAND_SEEK"; fromTabId: string; seconds: number }
  | { type: "COMMAND_NEXT"; fromTabId: string; fromEnded?: boolean }
  | { type: "COMMAND_PREV"; fromTabId: string }
  | { type: "COMMAND_SET_VOLUME"; fromTabId: string; volume: number }
  | { type: "COMMAND_TOGGLE_MUTE"; fromTabId: string }
  | { type: "COMMAND_TOGGLE_SHUFFLE"; fromTabId: string }
  | { type: "COMMAND_CYCLE_REPEAT"; fromTabId: string }
  | { type: "COMMAND_SET_RATE"; fromTabId: string; rate: number }
  | {
      type: "LEADER_LEAVING";
      leaderTabId: string;
      track: Track | null;
      queue: Track[];
      currentTime: number;
      isPlaying: boolean;
    }
  | { type: "CLAIM_LEADERSHIP"; newLeaderTabId: string };

function stripFastStartParam(url: string): string {
  if (!url || !url.includes("fastStart=")) return url;
  return url
    .replace(/([?&])fastStart=[^&]*&?/gi, "$1")
    .replace(/[?&]$/, "")
    .replace(/\?&/, "?");
}

function checkIsOffline(): boolean {
  if (typeof window === "undefined") return false;
  // If top bar/backend connectivity is marked online or browser says online, we are NOT offline!
  if (getServerConnectivityStatus() === "online") return false;
  if (typeof navigator !== "undefined" && navigator.onLine) return false;
  return isNetworkEffectivelyOffline();
}

const PlayerContext = createContext<PlayerContextValue | null>(null);
const PlayerProgressContext = createContext<PlayerProgressContextValue | null>(null);

let singletonAudio: HTMLAudioElement | null = null;
function getSingletonAudio(): HTMLAudioElement | null {
  if (typeof window === "undefined") return null;
  if (!singletonAudio) {
    let existing = document.getElementById("soundify-global-audio") as HTMLAudioElement | null;
    if (!existing) {
      existing = document.createElement("audio");
      existing.id = "soundify-global-audio";
      existing.preload = "auto";
      if (!isAndroidNative()) {
        existing.crossOrigin = "anonymous";
      }
      existing.style.display = "none";
      if (document.body) {
        document.body.appendChild(existing);
      }
    } else {
      existing.preload = "auto";
    }
    singletonAudio = existing;
  }
  return singletonAudio;
}

function getSecondaryCrossfadeAudio(): HTMLAudioElement | null {
  if (typeof window === "undefined") return null;
  let el = document.getElementById("soundify-crossfade-audio") as HTMLAudioElement | null;
  if (!el) {
    el = document.createElement("audio");
    el.id = "soundify-crossfade-audio";
    el.preload = "auto";
    if (!isAndroidNative()) {
      el.crossOrigin = "anonymous";
    }
    el.style.display = "none";
    if (document.body) {
      document.body.appendChild(el);
    }
  }
  return el;
}

function swapSingletonAudioDeck(newPrimary: HTMLAudioElement): HTMLAudioElement | null {
  const prev = singletonAudio;
  singletonAudio = newPrimary;
  return prev;
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const recordedPlayForIdRef = useRef<string | null>(null);
  const replaySecondsAccumRef = useRef<{ trackId: string; track: Track; lastWallMs: number; pendingSec: number } | null>(null);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const currentTrackRef = useRef<Track | null>(null);

  const tabIdRef = useRef<string>("");
  const getTabId = useCallback(() => {
    if (!tabIdRef.current) {
      tabIdRef.current =
        typeof window !== "undefined"
          ? "tab_" + Math.random().toString(36).slice(2, 9) + "_" + Date.now().toString(36)
          : "server";
    }
    return tabIdRef.current;
  }, []);

  const isLeaderRef = useRef<boolean>(true);
  const leaderTabIdRef = useRef<string | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const lastTimeSyncSentRef = useRef<number>(0);

  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(0.82);
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>("off");
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [visualizerEnabled, setVisualizerEnabled] = useState(true);

  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [lyricsSource, setLyricsSource] = useState("none");
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [lyricsOffsetMs, setLyricsOffsetMs] = useState(0);
  const [analyserState, setAnalyserState] = useState<AnalyserNode | null>(null);

  const [isOffline, setIsOffline] = useState(() => checkIsOffline());
  const [offlineNotice, setOfflineNotice] = useState<string | null>(null);
  const noticeTypeRef = useRef<"network" | "stream" | null>(null);
  const [downloadVersion, setDownloadVersion] = useState(0);
  const [isBuffering, setIsBuffering] = useState(false);
  const isBufferingRef = useRef(false);
  const pendingExternalResumeRef = useRef<{ trackId: string; at: number; startPos: number } | null>(null);
  const [isCrossfading, setIsCrossfading] = useState(false);
  const [crossfadeFromTrack, setCrossfadeFromTrack] = useState<Track | null>(null);
  const [radioLoading, setRadioLoading] = useState(false);
  const [audioDeckVersion, setAudioDeckVersion] = useState(0);
  const [playbackContextId, setPlaybackContextId] = useState<string | null>(null);
  const playbackContextIdRef = useRef<string | null>(null);
  const radioSeedTrackRef = useRef<Track | null>(null);
  const radioSeenTracksRef = useRef<Track[]>([]);
  const radioReplenishInFlightRef = useRef<Promise<Track[]> | null>(null);
  const replenishRadioQueueRef = useRef<((forceNow?: boolean) => Promise<Track[]>) | null>(null);

  const autoMixTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoMixRafRef = useRef<number | null>(null);
  const autoMixPreparedKeyRef = useRef<string | null>(null);
  const autoMixPreparingKeyRef = useRef<string | null>(null);
  const autoMixTargetTrackRef = useRef<Track | null>(null);
  const autoMixPlanRef = useRef<AutoMixPlan | null>(null);
  const studioAutoMixPlanRef = useRef<StudioAutoMixPlan | null>(null);
  const activeCustomMixTransitionRef = useRef<PlaylistTransitionConfig | null>(null);
  const autoMixPlanDurRef = useRef<number>(0);
  const autoMixModeRef = useRef<"native" | "web" | "native-to-web" | "web-to-native" | null>(null);
  const autoMixStartedRef = useRef<boolean>(false);
  const autoMixOutgoingAnalyzedKeyRef = useRef<string | null>(null);
  const crossfadePositionGuardUntilRef = useRef<number>(0);
  const crossfadePositionFloorRef = useRef<number>(0);
  const finalizeWebAutoMixRef = useRef<(() => void) | null>(null);
  const webAutoMixGraphCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return subscribeToDownloads(() => {
      setDownloadVersion((v) => v + 1);
    });
  }, []);

  const { t, lang } = useI18n();

  const dismissOfflineNotice = useCallback(() => {
    noticeTypeRef.current = null;
    setOfflineNotice(null);
  }, []);

  const isPlayingRef = useRef(false);
  const volumeRef = useRef(0.82);
  const mutedRef = useRef(false);
  const repeatRef = useRef<RepeatMode>("off");
  const shuffleRef = useRef(false);
  const playbackRateRef = useRef(1);
  const queueRef = useRef<Track[]>([]);
  const lyricsRef = useRef<LyricLine[]>([]);
  const lyricsSourceRef = useRef<string>("none");

  const isSettingSourceRef = useRef(false);
  const isRetryingPlayRef = useRef(false);
  const userPausedIntentRef = useRef(false);
  const lastUserPauseAtRef = useRef(0);
  const playRequestIdRef = useRef(0);
  const inFlightPlayTrackIdRef = useRef<string | null>(null);
  const inFlightPlayStartedAtRef = useRef<number>(0);
  const nativeLoadedTrackIdRef = useRef<string | null>(null);
  const nativeStopIssuedAtRef = useRef<number>(0);
  const lastUserTrackSwitchAtRef = useRef<number>(0);
  const lastForegroundNativeSyncAtRef = useRef<number>(0);
  const autoSkipGuardRef = useRef(createAutoSkipGuard({ maxSkips: 3, windowMs: 12_000 }));
  const lyricsRequestSeqRef = useRef(0);
  const lyricsTrackIdRef = useRef<string | null>(null);
  const remotePlayStateLockUntilRef = useRef(0);
  const stallProbeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bufferingDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAdvancingPlaybackPosRef = useRef(0);
  const lastPrevReplayAtRef = useRef(0);
  const lastNativeStreamUrlRef = useRef<string>("");
  const originalCoverUrlsRef = useRef<Record<string, string>>({});

  const lastSavedStateTimeRef = useRef<number>(0);
  const lastValidProgressRef = useRef<{ trackId: string; sec: number }>({ trackId: "", sec: 0 });
  const manualSeekGuardRef = useRef<{ trackId: string; targetSec: number; untilMs: number }>({
    trackId: "",
    targetSec: 0,
    untilMs: 0,
  });
  const pauseBufferingResumeRef = useRef<{ trackId: string; sec: number } | null>(null);
  const networkInterruptedResumeRef = useRef<{ trackId: string; sec: number; track: Track } | null>(null);
  const networkResumeInFlightUntilRef = useRef<number>(0);
  const refreshAttemptsRef = useRef<Record<string, number>>({});
  const streamFallbackAttemptsRef = useRef<Record<string, boolean>>({});
  const nativeErrorRetryCountRef = useRef<Record<string, number>>({});
  const triedFallbackUrlsRef = useRef<Record<string, Set<string>>>({});
  const fallbackCandidatesRef = useRef<
    Record<
      string,
      Array<{
        source: "soundcloud" | "youtube";
        audioUrl: string;
        pageUrl?: string;
        coverUrl?: string;
      }>
    >
  >({});
  const nativeAudioActiveRef = useRef<boolean>(false);
  const nativeMountHydratingRef = useRef<boolean>(false);
  const hydrateFromNativeAudioStateRef = useRef<((st: NativeAudioStateEvent | null) => void) | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    startNetworkResilience();
    const handleOnline = () => {
      setIsOffline(false);
      setOfflineNotice(null);
      void triggerImmediateNetworkProbe();
      window.dispatchEvent(new Event("soundify-network-restored"));
    };
    const handleOffline = () => {
      // Do not immediately hard-lock to offline on Android WebView (VPN handovers emit false offline events);
      // trigger an immediate active probe instead.
      void triggerImmediateNetworkProbe();
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!offlineNotice) return;
    const timer = setTimeout(() => {
      setOfflineNotice(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [offlineNotice]);

  const savePlayerState = useCallback(
    (timeOverride?: number, options?: { positionOnly?: boolean }) => {
      const positionOnly = Boolean(options?.positionOnly);
      if (!positionOnly) {
        persistRepeatMode(repeatRef.current);
      }
      const track = currentTrackRef.current;
      if (!track) return;
      try {
        const nextTime = typeof timeOverride === "number" ? timeOverride : currentTimeRef.current;
        if (positionOnly) {
          // Avoid serializing the entire queue JSON or blocking Android SharedPreferences every tick.
          // SoundifyMediaService.persistLiveSnapshotIfDue already tracks the exact native position.
          if (!isAppInForeground() || (typeof document !== "undefined" && document.hidden)) {
            return;
          }
        }
        const persistedTrack =
          track.coverUrl && track.coverUrl.startsWith("data:image/")
            ? { ...track, coverUrl: originalCoverUrlsRef.current[track.id] || "" }
            : track;
        const payloadJson = JSON.stringify({
          updatedAt: Date.now(),
          track: persistedTrack,
          queue: queueRef.current,
          volume: volumeRef.current,
          muted: mutedRef.current,
          repeat: repeatRef.current,
          shuffle: shuffleRef.current,
          playbackContextId: playbackContextIdRef.current,
          currentTime: nextTime,
        });
        localStorage.setItem("soundify_player_state", payloadJson);
        if (!positionOnly && isNativeAudioAvailable()) {
          void nativeAudioSaveSnapshot(payloadJson);
        }
      } catch {}
    },
    [],
  );

  useEffect(() => {
    currentTrackRef.current = currentTrack;
    if (currentTrack) {
      savePlayerState();
    }
  }, [currentTrack, queue, volume, muted, repeat, shuffle, playbackContextId, savePlayerState]);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    durationRef.current = duration;
  }, [duration]);

  useEffect(() => {
    volumeRef.current = volume;
  }, [volume]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    repeatRef.current = repeat;
  }, [repeat]);

  useEffect(() => {
    shuffleRef.current = shuffle;
  }, [shuffle]);

  useEffect(() => {
    playbackRateRef.current = playbackRate;
  }, [playbackRate]);

  useEffect(() => {
    lyricsRef.current = lyrics;
  }, [lyrics]);

  useEffect(() => {
    lyricsSourceRef.current = lyricsSource;
  }, [lyricsSource]);

  const broadcastLeaderState = useCallback(() => {
    if (!isLeaderRef.current || !channelRef.current) return;
    try {
      channelRef.current.postMessage({
        type: "LEADER_STATE_CHANGE",
        leaderTabId: getTabId(),
        track: currentTrackRef.current,
        queue: queueRef.current,
        isPlaying: isPlayingRef.current,
        currentTime: currentTimeRef.current,
        duration: durationRef.current,
        volume: volumeRef.current,
        muted: mutedRef.current,
        repeat: repeatRef.current,
        shuffle: shuffleRef.current,
        playbackRate: playbackRateRef.current,
        lyrics: lyricsRef.current,
        lyricsSource: lyricsSourceRef.current,
      });
    } catch {}
  }, [getTabId]);

  const initAudioGraph = useCallback(() => {
    // On Capacitor Android WebView, keep <audio> on the native hardware media pipeline instead of
    // hijacking it through WebAudio createMediaElementSource() (which suspends/silences in background/Doze).
    // SpectrumVisualizer smoothly animates via computeSculptedWaveBar when analyserNode is null.
    if (isAndroidNative()) return;
    const audio = getSingletonAudio();
    if (!audio || sourceNodeRef.current) return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.82;
      const source = ctx.createMediaElementSource(audio);
      source.connect(analyser);
      analyser.connect(ctx.destination);
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      sourceNodeRef.current = source;
      setAnalyserState(analyser);
    } catch {
      // Fallback safely: audio element continues playing without analyser
    }
  }, []);

  const ensureAudioPrepared = useCallback((track: Track, targetTime?: number) => {
    const audio = getSingletonAudio();
    if (!audio) return;
    // Never overwrite audio.src on an actively playing or starting audio element
    if (!audio.paused || isPlayingRef.current || isRetryingPlayRef.current) {
      return;
    }

    const liveSrc = audio.getAttribute("src") || audio.src || "";
    const matchedDlId = resolveDownloadedTrackId(track);
    const cachedBlobUrl = getCachedAudioBlobUrl(matchedDlId || track.id);

    if (cachedBlobUrl) {
      if (audio.src !== cachedBlobUrl) {
        isSettingSourceRef.current = true;
        audio.src = cachedBlobUrl;
        isSettingSourceRef.current = false;
      }
    } else {
      const isDownloadedSync = Boolean(matchedDlId);
      if (!isDownloadedSync) {
        // Set resolved URL synchronously so immediate togglePlay() never calls play() on empty src
        const targetUrl = resolveMediaUrl(track.audioUrl);
        if (
          targetUrl &&
          (!liveSrc || (!liveSrc.includes(targetUrl) && liveSrc !== targetUrl && !liveSrc.startsWith("blob:")))
        ) {
          isSettingSourceRef.current = true;
          audio.src = targetUrl;
          isSettingSourceRef.current = false;
        }

        // Proactively resolve Spotify / Apple Music tracks to YouTube streams in background for instant playback start
        if ((track.source === "spotify" || track.source === "apple" || track.source === "deezer") && (!track.pageUrl || !track.pageUrl.includes("youtube"))) {
          void resolveSpotifyTrackStream(track).then((resolved) => {
            if (resolved && currentTrackRef.current?.id === track.id) {
              currentTrackRef.current = resolved;
              setCurrentTrack(resolved);
              setQueue((prevQ) => {
                const nextQ = prevQ.map((t) => (t.id === resolved.id ? resolved : t));
                queueRef.current = nextQ;
                return nextQ;
              });
              if (audio && (audio.paused || !audio.src || audio.src.includes("spotify"))) {
                const resolvedTarget = resolveMediaUrl(resolved.audioUrl);
                if (resolvedTarget && audio.src !== resolvedTarget) {
                  isSettingSourceRef.current = true;
                  audio.src = resolvedTarget;
                  isSettingSourceRef.current = false;
                }
              }
            }
          });
        }
      }

      const upgradeToOfflineBlob = (blobUrl: string | null) => {
        if (!blobUrl) return;
        // Abort if user switched tracks or playback already started while IndexedDB resolved
        if (currentTrackRef.current?.id !== track.id) return;
        if (!audio.paused || isPlayingRef.current || isRetryingPlayRef.current) return;
        if (audio.src === blobUrl) return;

        const savedTime = audio.currentTime;
        isSettingSourceRef.current = true;
        audio.src = blobUrl;
        isSettingSourceRef.current = false;
        if (savedTime > 0) {
          try {
            audio.currentTime = savedTime;
          } catch {}
        }
      };

      if (isDownloadedSync) {
        void getDownloadedTrackBlobUrl(matchedDlId || track.id).then(upgradeToOfflineBlob);
      } else {
        void isTrackDownloaded(track.id).then((stored) => {
          if (currentTrackRef.current?.id !== track.id) return;
          if (!audio.paused || isPlayingRef.current || isRetryingPlayRef.current) return;
          if (stored) {
            void getDownloadedTrackBlobUrl(track.id).then(upgradeToOfflineBlob);
          }
        });
      }
    }

    audio.playbackRate = playbackRateRef.current;
    audio.volume = mutedRef.current ? 0 : volumeRef.current;
    const t = typeof targetTime === "number" ? targetTime : currentTimeRef.current;
    if (t > 0) {
      if (audio.readyState >= 1) {
        try {
          audio.currentTime = t;
        } catch {}
      } else {
        const expectedTrackId = track.id;
        const onLoaded = () => {
          audio.removeEventListener("loadedmetadata", onLoaded);
          if (currentTrackRef.current?.id !== expectedTrackId) return;
          try {
            audio.currentTime = t;
          } catch {}
        };
        audio.addEventListener("loadedmetadata", onLoaded);
      }
    }
  }, []);

  const { user, userSyncData } = useAuth();
  const userRef = useRef(user);
  useEffect(() => {
    userRef.current = user;
    if (hasGlobalSearchPrivilege(user)) {
      seedGlobalSearchAccess(true, user?.id);
    }
  }, [user]);
  const {
    deviceId,
    activeDeviceId,
    setActiveDeviceId,
    isThisDeviceActive,
    isSyncEnabled,
    syncState,
    claimThisDevice,
    transferToDevice,
    broadcastLocalState,
    sendRemoteCommand,
    registerCommandHandler,
    devices,
  } = useDeviceSync();

  const isThisDeviceActiveRef = useRef<boolean>(isThisDeviceActive);
  const transferToDeviceRef = useRef(transferToDevice);
  useEffect(() => {
    transferToDeviceRef.current = transferToDevice;
  }, [transferToDevice]);
  const activeDeviceIdRef = useRef<string | null>(activeDeviceId);
  const syncStateRef = useRef<typeof syncState>(syncState);
  const isSyncEnabledRef = useRef<boolean>(isSyncEnabled);
  const localSessionStartedRef = useRef<boolean>(false);
  const devicesRef = useRef<DeviceInfo[]>(devices);

  useEffect(() => {
    devicesRef.current = devices;
  }, [devices]);

  useEffect(() => {
    isThisDeviceActiveRef.current = isThisDeviceActive;
    if (
      !isThisDeviceActive &&
      activeDeviceId &&
      activeDeviceId !== deviceId &&
      !isPlayingRef.current &&
      !isBufferingRef.current &&
      !nativeAudioActiveRef.current
    ) {
      localSessionStartedRef.current = false;
    }
  }, [isThisDeviceActive, activeDeviceId, deviceId]);

  useEffect(() => {
    activeDeviceIdRef.current = activeDeviceId;
  }, [activeDeviceId]);

  useEffect(() => {
    syncStateRef.current = syncState;
  }, [syncState]);

  useEffect(() => {
    isSyncEnabledRef.current = isSyncEnabled;
  }, [isSyncEnabled]);

  const shouldActAsRemoteController = useCallback(() => {
    if (!isSyncEnabledRef.current) return false;
    if (isThisDeviceActiveRef.current) return false;
    const audio = getSingletonAudio();
    if (audio && !audio.paused) return false;
    if (nativeAudioActiveRef.current && isPlayingRef.current) return false;
    const activeId = activeDeviceIdRef.current;
    if (!activeId || activeId === deviceId) return false;
    return true;
  }, [deviceId]);

  const shouldActAsRemoteControllerRef = useRef(shouldActAsRemoteController);
  useEffect(() => {
    shouldActAsRemoteControllerRef.current = shouldActAsRemoteController;
  }, [shouldActAsRemoteController]);

  const sendRemoteCommandRef = useRef(sendRemoteCommand);
  useEffect(() => {
    sendRemoteCommandRef.current = sendRemoteCommand;
  }, [sendRemoteCommand]);

  const lastBroadcastTimeRef = useRef<number>(0);

  const broadcastCurrentState = useCallback(() => {
    if (!isThisDeviceActiveRef.current || !currentTrackRef.current) return;
    void broadcastLocalState({
      trackId: currentTrackRef.current.id,
      track: currentTrackRef.current,
      isPlaying: isPlayingRef.current,
      currentTime: currentTimeRef.current,
      duration: durationRef.current,
      volume: volumeRef.current,
      repeat: repeatRef.current,
      shuffle: shuffleRef.current,
    });
  }, [broadcastLocalState]);

  const resetLyricsForTrackSwitch = useCallback(() => {
    lyricsRequestSeqRef.current += 1;
    lyricsTrackIdRef.current = null;
    lyricsRef.current = [];
    setLyrics([]);
    lyricsSourceRef.current = "none";
    setLyricsSource("none");
    setLyricsOffsetMs(0);
    setLyricsLoading(false);
  }, []);

  const loadLyricsForTrack = useCallback(
    async (
      trackId: string,
      forceFetch = false,
      customQuery?: { queryTitle?: string; queryArtist?: string; preferredSource?: string },
    ): Promise<LyricsRefreshResult> => {
      const reqSeq = ++lyricsRequestSeqRef.current;
      const isStaleRequest = () =>
        reqSeq !== lyricsRequestSeqRef.current || currentTrackRef.current?.id !== trackId;
      const offlineStorageId =
        resolveDownloadedTrackId(currentTrackRef.current) || trackId;
      const trackFingerprint = computeTrackDownloadFingerprint(currentTrackRef.current);

      setLyricsLoading(true);
      try {
        // 1. Check offline storage & permanent persisted lyrics first (IndexedDB -> localStorage/native)
        if (!forceFetch && !customQuery?.queryTitle && !customQuery?.queryArtist) {
          try {
            const offlineRecord =
              (await getDownloadedTrack(offlineStorageId)) ||
              (offlineStorageId !== trackId ? await getDownloadedTrack(trackId) : null);
            if (isStaleRequest()) return { found: false, source: "none" };
            if (
              offlineRecord?.lyrics?.lines &&
              offlineRecord.lyrics.lines.length > 0 &&
              !isPlaceholderLyrics(offlineRecord.lyrics)
            ) {
              const lns = offlineRecord.lyrics.lines;
              const src = offlineRecord.lyrics.source || "offline";
              lyricsTrackIdRef.current = trackId;
              setLyrics(lns);
              lyricsRef.current = lns;
              setLyricsSource(src);
              lyricsSourceRef.current = src;
              setLyricsOffsetMs(offlineRecord.lyrics.lyricsOffsetMs ?? 0);
              broadcastLeaderState();
              return { found: true, source: src };
            }
          } catch {}

          try {
            const persistedLyrics =
              (await getPersistedOfflineLyrics({
                trackId: offlineStorageId,
                fingerprint: trackFingerprint,
              })) ||
              (offlineStorageId !== trackId
                ? await getPersistedOfflineLyrics({ trackId, fingerprint: trackFingerprint })
                : null);
            if (isStaleRequest()) return { found: false, source: "none" };
            if (
              persistedLyrics?.lines &&
              persistedLyrics.lines.length > 0 &&
              !isPlaceholderLyrics(persistedLyrics)
            ) {
              const lns = persistedLyrics.lines;
              const src = persistedLyrics.source || "offline";
              lyricsTrackIdRef.current = trackId;
              setLyrics(lns);
              lyricsRef.current = lns;
              setLyricsSource(src);
              lyricsSourceRef.current = src;
              setLyricsOffsetMs(persistedLyrics.lyricsOffsetMs ?? 0);
              broadcastLeaderState();
              return { found: true, source: src };
            }
          } catch {}

          // Read ID3v2 USLT/ULT lyrics embedded directly inside local MP3 files ("My Music" / Telegram / Soundify downloads)
          try {
            const currForEmbedded = currentTrackRef.current;
            const rawLocalUri =
              currForEmbedded?.audioUrl &&
              (currForEmbedded.audioUrl.startsWith("content://") || currForEmbedded.audioUrl.startsWith("file://"))
                ? currForEmbedded.audioUrl
                : resolveLocalDeviceAudioUri(currForEmbedded);
            if (rawLocalUri) {
              const embeddedText = await getEmbeddedLyricsFromAudio(rawLocalUri).catch(() => null);
              if (isStaleRequest()) return { found: false, source: "none" };
              if (embeddedText && embeddedText.trim().length > 0) {
                const syncedLines = parseLrc(embeddedText);
                if (syncedLines.length > 0) {
                  lyricsTrackIdRef.current = trackId;
                  setLyrics(syncedLines);
                  lyricsRef.current = syncedLines;
                  setLyricsSource("embedded");
                  lyricsSourceRef.current = "embedded";
                  setLyricsOffsetMs(0);
                  broadcastLeaderState();
                  return { found: true, source: "embedded" };
                }
                const plain = convertPlainLyricsToLines(embeddedText, currForEmbedded?.durationSec || 0);
                if (plain.lines.length > 0) {
                  lyricsTrackIdRef.current = trackId;
                  setLyrics(plain.lines);
                  lyricsRef.current = plain.lines;
                  setLyricsSource("embedded");
                  lyricsSourceRef.current = "embedded";
                  setLyricsOffsetMs(0);
                  broadcastLeaderState();
                  return { found: true, source: "embedded" };
                }
              }
            }
          } catch {}

          if (checkIsOffline()) {
            return { found: false, source: "none" };
          }
        }

        if (forceFetch || customQuery?.queryTitle || customQuery?.queryArtist || trackId.startsWith("ext-")) {
          const rawQTitle = customQuery?.queryTitle || currentTrackRef.current?.title || "";
          const rawQArtist = customQuery?.queryArtist || currentTrackRef.current?.artistName || "";
          const { title: cleanQTitle, artist: cleanQArtist } = extractCleanTitleAndArtist(rawQTitle, rawQArtist);

          const res = await api.autoFetchLyrics(trackId, {
            forceRefresh: true,
            queryTitle: cleanQTitle || rawQTitle,
            queryArtist: cleanQArtist || rawQArtist,
            durationSec: currentTrackRef.current?.durationSec,
            preferredSource: customQuery?.preferredSource,
          });
          if (isStaleRequest()) return { found: false, source: "none" };
          if (res.found && Array.isArray(res.lines) && res.lines.length > 0) {
            lyricsTrackIdRef.current = trackId;
            setLyrics(res.lines);
            lyricsRef.current = res.lines;
            setLyricsSource(res.source ?? "lrclib");
            lyricsSourceRef.current = res.source ?? "lrclib";
            setLyricsOffsetMs(0);
            broadcastLeaderState();
            const lyricsPayload = {
              lines: res.lines,
              source: res.source ?? "lrclib",
              lyricsOffsetMs: 0,
            };
            void updateDownloadedLyrics(offlineStorageId, lyricsPayload).catch(() => {});
            void savePersistedOfflineLyrics(
              { trackId: offlineStorageId, fingerprint: trackFingerprint },
              lyricsPayload,
            ).catch(() => {});
            if (offlineStorageId !== trackId) {
              void savePersistedOfflineLyrics(
                { trackId, fingerprint: trackFingerprint },
                lyricsPayload,
              ).catch(() => {});
            }
            return { found: true, source: res.source ?? "lrclib" };
          }
          return { found: false, source: "none" };
        }
        const res = await api.getLyrics(trackId);
        if (isStaleRequest()) return { found: false, source: "none" };
        let lns = isPlaceholderLyrics(res) ? [] : (res.lines ?? []);
        let src = isPlaceholderLyrics(res) ? "none" : (res.source ?? "none");

        // Cascading discovery: If catalog track has no lyrics in DB, automatically cascade to autoFetchLyrics with title & artist
        if (lns.length === 0 && !checkIsOffline()) {
          const rawQTitle = currentTrackRef.current?.title || "";
          const rawQArtist = currentTrackRef.current?.artistName || "";
          const { title: cleanQTitle, artist: cleanQArtist } = extractCleanTitleAndArtist(rawQTitle, rawQArtist);
          if (cleanQTitle) {
            try {
              const autoRes = await api.autoFetchLyrics(trackId, {
                queryTitle: cleanQTitle,
                queryArtist: cleanQArtist,
                durationSec: currentTrackRef.current?.durationSec,
              });
              if (isStaleRequest()) return { found: false, source: "none" };
              if (autoRes.found && Array.isArray(autoRes.lines) && autoRes.lines.length > 0) {
                lns = autoRes.lines;
                src = autoRes.source ?? "lrclib";
              }
            } catch {}
          }
        }

        if (isStaleRequest()) return { found: false, source: "none" };
        lyricsTrackIdRef.current = trackId;
        setLyrics(lns);
        lyricsRef.current = lns;
        setLyricsSource(src);
        lyricsSourceRef.current = src;
        setLyricsOffsetMs(res.lyricsOffsetMs ?? 0);
        broadcastLeaderState();
        if (lns.length > 0) {
          const lyricsPayload = {
            lines: lns,
            source: src,
            lyricsOffsetMs: res.lyricsOffsetMs ?? 0,
          };
          void updateDownloadedLyrics(offlineStorageId, lyricsPayload).catch(() => {});
          void savePersistedOfflineLyrics(
            { trackId: offlineStorageId, fingerprint: trackFingerprint },
            lyricsPayload,
          ).catch(() => {});
          if (offlineStorageId !== trackId) {
            void savePersistedOfflineLyrics(
              { trackId, fingerprint: trackFingerprint },
              lyricsPayload,
            ).catch(() => {});
          }
        }
        return { found: lns.length > 0, source: src };
      } catch {
        if (!isStaleRequest() && !forceFetch && !customQuery?.queryTitle && !customQuery?.queryArtist) {
          setLyrics([]);
          lyricsRef.current = [];
          setLyricsSource("none");
          lyricsSourceRef.current = "none";
          setLyricsOffsetMs(0);
          broadcastLeaderState();
        }
        return { found: false, source: "none" };
      } finally {
        if (reqSeq === lyricsRequestSeqRef.current) {
          setLyricsLoading(false);
        }
      }
    },
    [broadcastLeaderState],
  );

  const cancelAutoMix = useCallback(() => {
    if (autoMixRafRef.current !== null && typeof window !== "undefined") {
      cancelAnimationFrame(autoMixRafRef.current);
      autoMixRafRef.current = null;
    }
    if (autoMixTimerRef.current) {
      clearInterval(autoMixTimerRef.current);
      autoMixTimerRef.current = null;
    }
    if (webAutoMixGraphCleanupRef.current) {
      try {
        webAutoMixGraphCleanupRef.current();
      } catch {}
      webAutoMixGraphCleanupRef.current = null;
    }
    autoMixPreparedKeyRef.current = null;
    autoMixPreparingKeyRef.current = null;
    autoMixTargetTrackRef.current = null;
    autoMixPlanRef.current = null;
    studioAutoMixPlanRef.current = null;
    activeCustomMixTransitionRef.current = null;
    autoMixPlanDurRef.current = 0;
    autoMixModeRef.current = null;
    autoMixStartedRef.current = false;
    autoMixOutgoingAnalyzedKeyRef.current = null;
    finalizeWebAutoMixRef.current = null;
    setIsCrossfading(false);
    setCrossfadeFromTrack(null);

    if (isNativeAudioAvailable()) {
      void nativeAudioCancelCrossfade();
    }
    const deckA = getSingletonAudio();
    if (deckA) {
      deckA.volume = mutedRef.current ? 0 : volumeRef.current;
      deckA.playbackRate = playbackRateRef.current || 1;
      try {
        (deckA as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
      } catch {}
    }
    const deckB =
      typeof document !== "undefined"
        ? (document.getElementById("soundify-crossfade-audio") as HTMLAudioElement | null)
        : null;
    if (deckB) {
      try {
        deckB.pause();
        deckB.removeAttribute("src");
        deckB.load();
      } catch {}
    }
  }, []);

  const cancelAutoMixRef = useRef(cancelAutoMix);
  useEffect(() => {
    cancelAutoMixRef.current = cancelAutoMix;
  }, [cancelAutoMix]);

  const checkAutoMixProgressRef = useRef<(posSec: number, durSec: number) => void>(() => {});

  useEffect(() => {
    checkAutoMixProgressRef.current = (posSec: number, durSec: number) => {
      if (!isLeaderRef.current || !isPlayingRef.current || repeatRef.current === "one") {
        return;
      }
      const activeMixPlaylistId = parsePlaylistIdFromContext(playbackContextIdRef.current);
      const playlistMixActive = Boolean(activeMixPlaylistId && isPlaylistMixEnabled(activeMixPlaylistId));
      if (!getAutoMixEnabled() && !playlistMixActive) {
        if (autoMixPreparedKeyRef.current && !autoMixStartedRef.current) {
          cancelAutoMix();
        }
        return;
      }
      const curr = currentTrackRef.current;
      const q = queueRef.current;
      const hasKnownDur = Number.isFinite(durSec) && durSec > 0;
      if (!curr || q.length < 2 || autoMixStartedRef.current) {
        return;
      }
      if (hasKnownDur && durSec < 24) {
        return;
      }
      if (!hasKnownDur && posSec < 12) {
        return;
      }
      // Anti ping-pong: never plan/start a transition in the first seconds of a track (stale duration => A->B->A)
      if (posSec < 10 || (hasKnownDur && posSec > durSec + 1)) {
        return;
      }
      const effectiveDur = hasKnownDur ? durSec : 180;

      let nextTrack = autoMixTargetTrackRef.current;
      let plan = autoMixPlanRef.current;
      const curPairMatches =
        nextTrack &&
        autoMixPreparedKeyRef.current?.startsWith(`${curr.id}::`) &&
        q.some((t) => t.id === nextTrack!.id);

      if (!curPairMatches || !nextTrack || !plan) {
        const curIdx = q.findIndex((t) => t.id === curr.id);
        if (curIdx < 0) return;
        let nextIdx = curIdx + 1;
        if (shuffleRef.current && q.length > 1) {
          nextIdx = (curIdx + 1 + ((curr.id.charCodeAt(0) + q.length) % (q.length - 1))) % q.length;
        } else if (nextIdx >= q.length) {
          if (repeatRef.current === "all") nextIdx = 0;
          else return;
        }
        if (checkIsOffline()) {
          const nextDl = q.find((t, i) => i > curIdx && Boolean(resolveDownloadedTrackId(t)));
          nextTrack =
            nextDl ||
            (repeatRef.current === "all"
              ? q.find((t) => t.id !== curr.id && Boolean(resolveDownloadedTrackId(t))) || null
              : null);
        } else {
          nextTrack = q[nextIdx] ?? null;
        }
        if (!nextTrack || nextTrack.id === curr.id) return;
        autoMixTargetTrackRef.current = nextTrack;
        plan = computeAutoMixPlan(curr, nextTrack, effectiveDur);
        const customCfg = playlistMixActive
          ? getActivePlaylistMixTransition(playbackContextIdRef.current, curr.id, nextTrack.id)
          : null;
        activeCustomMixTransitionRef.current = customCfg;
        if (customCfg) {
          const customOverlap = Math.max(1.5, Math.min(16.0, customCfg.overlapSec));
          const customOut =
            customCfg.outPointSec >= 0
              ? Math.max(8, Math.min(Math.max(10, effectiveDur - 1.5), customCfg.outPointSec))
              : Math.max(8, effectiveDur - customOverlap);
          const safeFade = Math.max(1.5, Math.min(customOverlap, Math.max(1.5, effectiveDur - customOut)));
          const customIn = Math.max(0, Math.min(Math.max(0, (nextTrack.durationSec || 180) - 10), customCfg.inPointSec));
          plan = {
            ...plan,
            mixOutSec: customOut,
            mixInSec: customIn,
            crossfadeSec: safeFade,
          };
        }
        autoMixPlanRef.current = plan;
        autoMixPlanDurRef.current = hasKnownDur ? durSec : 0;
      } else if (hasKnownDur && Math.abs(durSec - autoMixPlanDurRef.current) > 1.5) {
        plan = computeAutoMixPlan(curr, nextTrack, durSec);
        const customCfg = activeCustomMixTransitionRef.current;
        if (customCfg) {
          const customOverlap = Math.max(1.5, Math.min(16.0, customCfg.overlapSec));
          const customOut =
            customCfg.outPointSec >= 0
              ? Math.max(8, Math.min(Math.max(10, durSec - 1.5), customCfg.outPointSec))
              : Math.max(8, durSec - customOverlap);
          const safeFade = Math.max(1.5, Math.min(customOverlap, Math.max(1.5, durSec - customOut)));
          const customIn = Math.max(0, Math.min(Math.max(0, (nextTrack.durationSec || 180) - 10), customCfg.inPointSec));
          plan = {
            ...plan,
            mixOutSec: customOut,
            mixInSec: customIn,
            crossfadeSec: safeFade,
          };
        }
        autoMixPlanRef.current = plan;
        autoMixPlanDurRef.current = durSec;
      }

      const pairKey = `${curr.id}::${nextTrack.id}`;
      // For offline/downloaded WebView tracks, analyze real decoded PCM energy to refine mixOutSec & crossfadeSec
      if (!nativeAudioActiveRef.current && autoMixOutgoingAnalyzedKeyRef.current !== pairKey) {
        const offlineOutId = resolveDownloadedTrackId(curr);
        if (offlineOutId) {
          autoMixOutgoingAnalyzedKeyRef.current = pairKey;
          void (async () => {
            try {
              const rec = await getDownloadedTrack(offlineOutId);
              if (!rec?.audioBlob) return;
              const analysis = await analyzeDownloadedBlobAutoMix(offlineOutId, rec.audioBlob);
              if (!analysis || currentTrackRef.current?.id !== curr.id || autoMixStartedRef.current) return;
              if (autoMixPlanRef.current && autoMixTargetTrackRef.current?.id === nextTrack.id) {
                autoMixPlanRef.current = {
                  ...autoMixPlanRef.current,
                  mixOutSec: analysis.mixOutSec,
                  crossfadeSec: analysis.crossfadeSec,
                };
              }
            } catch {}
          })();
        }
      }

      const prebufferTriggerSec = hasKnownDur ? Math.max(6, plan.mixOutSec - 45) : 12;

      if (
        posSec >= prebufferTriggerSec &&
        autoMixPreparedKeyRef.current !== pairKey &&
        autoMixPreparingKeyRef.current !== pairKey
      ) {
        autoMixPreparingKeyRef.current = pairKey;
        const targetNext = nextTrack;
        const targetPlan = plan;

        void (async () => {
          try {
            let resolvedNext = normalizeTrack(targetNext);
            const matchedNextDlId = await resolveDownloadedTrackIdAsync(resolvedNext);
            const isNextDownloaded = Boolean(matchedNextDlId);
            const offlineNextStorageId = matchedNextDlId || resolvedNext.id;

            if (currentTrackRef.current?.id !== curr.id || autoMixStartedRef.current) {
              return;
            }

            const prepareNativeIncoming = async (mode: "native" | "web-to-native"): Promise<boolean> => {
              const localDeviceInUri = resolveLocalDeviceAudioUri(resolvedNext);
              let streamUrl = localDeviceInUri || "";
              if (!streamUrl && isYouTubeDirectAvailable() && isExternalTrack(resolvedNext)) {
                const cachedNext = getVerifiedPlayableStream(resolvedNext.id);
                if (cachedNext?.url) {
                  streamUrl = cachedNext.url;
                } else {
                  const nextCanonical = extractCanonicalExternalUrl(
                    resolvedNext.pageUrl || resolvedNext.audioUrl,
                    resolvedNext.id,
                  );
                  const nextYtId = extractYouTubeIdClient(nextCanonical || resolvedNext.audioUrl || resolvedNext.id);
                  if (nextYtId) {
                    const ytRes = await resolveYouTubeStreamDirect(nextYtId).catch(() => null);
                    if (ytRes?.url) {
                      streamUrl = ytRes.url;
                      rememberVerifiedPlayableStream(resolvedNext.id, {
                        url: ytRes.url,
                        userAgent: ytRes.userAgent,
                        mimeType: ytRes.mimeType,
                        source: "youtube",
                        pageUrl: nextCanonical || resolvedNext.pageUrl,
                        durationSec: ytRes.durationSec || resolvedNext.durationSec,
                      });
                    }
                  } else if (
                    nextCanonical &&
                    (nextCanonical.includes("soundcloud.com/") || nextCanonical.includes("api.soundcloud.com/tracks/"))
                  ) {
                    const scRes = await resolveSoundCloudStreamDirect(nextCanonical).catch(() => null);
                    if (scRes?.url) {
                      streamUrl = scRes.url;
                      rememberVerifiedPlayableStream(resolvedNext.id, {
                        url: scRes.url,
                        userAgent: scRes.userAgent,
                        mimeType: scRes.mimeType,
                        protocol: scRes.protocol,
                        source: "soundcloud",
                        pageUrl: nextCanonical || resolvedNext.pageUrl,
                        durationSec: scRes.durationSec || resolvedNext.durationSec,
                      });
                    }
                  } else {
                    const mirRes = await resolveDirectMirrorOnDevice(resolvedNext).catch(() => null);
                    if (mirRes?.url) {
                      streamUrl = mirRes.url;
                      rememberVerifiedPlayableStream(resolvedNext.id, {
                        url: mirRes.url,
                        userAgent: mirRes.userAgent,
                        mimeType: mirRes.mimeType,
                        protocol: mirRes.protocol,
                        source: mirRes.source,
                        pageUrl: mirRes.pageUrl || resolvedNext.pageUrl,
                        durationSec: mirRes.durationSec || resolvedNext.durationSec,
                      });
                    }
                  }
                }
              } else if (!streamUrl) {
                if (
                  (resolvedNext.source === "spotify" || resolvedNext.source === "apple" || resolvedNext.source === "deezer") &&
                  (!resolvedNext.audioUrl || resolvedNext.audioUrl.includes("open.spotify.com") || resolvedNext.audioUrl.includes("music.apple.com") || resolvedNext.audioUrl.includes("deezer.com"))
                ) {
                  try {
                    resolvedNext = await resolveSpotifyTrackStream(resolvedNext);
                  } catch {}
                }
                streamUrl = stripFastStartParam(resolveMediaUrl(resolvedNext.audioUrl));
              }
              if (currentTrackRef.current?.id !== curr.id || autoMixStartedRef.current) return false;
              if (
                !streamUrl ||
                streamUrl.includes("/api/stream/external") ||
                (!streamUrl.startsWith("http://") &&
                  !streamUrl.startsWith("https://") &&
                  !streamUrl.startsWith("content://") &&
                  !streamUrl.startsWith("file://"))
              ) {
                autoMixPreparingKeyRef.current = null;
                return false;
              }
              let artworkUrl = "";
              if (isNextDownloaded || localDeviceInUri) {
                const cachedCover =
                  getCachedCoverBlobUrl(offlineNextStorageId) ||
                  (await getDownloadedCoverBlobUrl(offlineNextStorageId).catch(() => null));
                if (cachedCover) {
                  artworkUrl = (await blobUrlToJpegDataUrl(cachedCover, 256)) || "";
                } else {
                  artworkUrl =
                    (await getLocalDeviceCoverDataUrl({
                      trackId: offlineNextStorageId,
                      audioUri: localDeviceInUri || undefined,
                    })) || "";
                }
              }
              if (!artworkUrl) {
                const resolvedCover =
                  resolvedNext.coverUrl && !resolvedNext.coverUrl.startsWith("blob:")
                    ? resolveMediaUrl(resolvedNext.coverUrl)
                    : originalCoverUrlsRef.current[resolvedNext.id]
                      ? resolveMediaUrl(originalCoverUrlsRef.current[resolvedNext.id])
                      : "";
                artworkUrl = resolvedCover;
                try {
                  if (resolvedCover) {
                    artworkUrl = new URL(resolvedCover, window.location.origin).toString();
                  }
                } catch {}
              }
              autoMixTargetTrackRef.current = resolvedNext;
              autoMixModeRef.current = mode;
              autoMixPreparedKeyRef.current = pairKey;
              await nativeAudioPrepareNextStream({
                url: stripMediaAuthTokenQuery(streamUrl),
                authToken: getApiToken() || "",
                startSec: targetPlan.mixInSec,
                playbackRate: playbackRateRef.current || 1,
                trackId: resolvedNext.id,
                title: resolvedNext.title,
                artist: resolvedNext.artistName,
                album: resolvedNext.album,
                coverUrl: artworkUrl,
                duration: resolvedNext.durationSec || 0,
              });
              const activeCustomCfg = activeCustomMixTransitionRef.current;
              if (activeCustomCfg && activeCustomCfg.fromTrackId === curr.id && activeCustomCfg.toTrackId === targetNext.id) {
                await nativeAudioSetAutoMixEnabled(true);
                const approxSr = 44100;
                await nativeAudioScheduleAutoMixPlan({
                  mode: activeCustomCfg.tempoSync ? "BEAT_SYNC_PHRASE" : "SILENCE_TRIMMED_FADE",
                  trackAId: curr.id,
                  trackBId: resolvedNext.id,
                  sampleRate: approxSr,
                  startSampleOnTrackA: Math.round(targetPlan.mixOutSec * approxSr),
                  startOffsetSampleOnTrackB: Math.round(targetPlan.mixInSec * approxSr),
                  durationSamples: Math.round(targetPlan.crossfadeSec * approxSr),
                  initialTempoRatioB: 1.0,
                  targetTempoRatioA: 1.0,
                  tempoLockCompleteProgress: 0.75,
                  bassSwapProgress: activeCustomCfg.eq.bassSwapPoint,
                  gainCompensationDbB: 0,
                  isCustomPlaylistMix: true,
                  volumeCurve: activeCustomCfg.volumeCurve,
                  eqLowSwap: activeCustomCfg.eq.lowSwap,
                  eqMidDip: activeCustomCfg.eq.midDip,
                  eqHighBlend: activeCustomCfg.eq.highBlend,
                  effectType: activeCustomCfg.effect,
                  effectIntensity: activeCustomCfg.effectIntensity,
                  volume: mutedRef.current ? 0 : volumeRef.current,
                  title: resolvedNext.title,
                  artist: resolvedNext.artistName,
                  album: resolvedNext.album,
                  coverUrl: artworkUrl,
                  duration: resolvedNext.durationSec || 0,
                });
              }
              return true;
            };

            const nextLocalDeviceUri = resolveLocalDeviceAudioUri(resolvedNext);
            // 1. Native -> Native (both online HTTP streams OR local content:// / file:// offline files on ExoPlayer)
            if (nativeAudioActiveRef.current && (!isNextDownloaded || Boolean(nextLocalDeviceUri))) {
              await prepareNativeIncoming("native");
              return;
            }

            // 2. Web -> Native (outgoing Web/blob fading out, incoming online or local device file on ExoPlayer)
            if (!nativeAudioActiveRef.current && (!isNextDownloaded || Boolean(nextLocalDeviceUri)) && isNativeAudioAvailable()) {
              const ok = await prepareNativeIncoming("web-to-native");
              if (ok) return;
            }

            // 3. Native -> Web (downloaded incoming track) OR 4. Web -> Web
            let nextSrc = "";
            let resolvedMixInSec = targetPlan.mixInSec;
            if (isNextDownloaded) {
              const offlineOutId = resolveDownloadedTrackId(curr);
              const offlineRecIn = await getDownloadedTrack(offlineNextStorageId).catch(() => null);
              if (offlineOutId && offlineRecIn?.audioBlob) {
                const offlineRecOut = await getDownloadedTrack(offlineOutId).catch(() => null);
                if (offlineRecOut?.audioBlob) {
                  const stage5Plan = await analyzeDownloadedPairAutoMixPlan(
                    curr.id,
                    offlineRecOut.audioBlob,
                    offlineNextStorageId,
                    offlineRecIn.audioBlob,
                  ).catch(() => null);
                  if (stage5Plan && currentTrackRef.current?.id === curr.id && !autoMixStartedRef.current) {
                    const approxSr = 44100;
                    studioAutoMixPlanRef.current = { ...stage5Plan, trackBId: resolvedNext.id };
                    resolvedMixInSec = stage5Plan.startOffsetSampleOnTrackB / approxSr;
                    if (autoMixPlanRef.current && autoMixTargetTrackRef.current?.id === targetNext.id) {
                      autoMixPlanRef.current = {
                        ...autoMixPlanRef.current,
                        mixInSec: resolvedMixInSec,
                        mixOutSec: stage5Plan.startSampleOnTrackA / approxSr,
                        crossfadeSec: stage5Plan.durationSamples / approxSr,
                      };
                    }
                  }
                }
              }
              if (offlineRecIn?.audioBlob && !studioAutoMixPlanRef.current) {
                const pcmIn = await analyzeDownloadedBlobAutoMix(offlineNextStorageId, offlineRecIn.audioBlob);
                if (pcmIn && pcmIn.mixInSec >= 0) {
                  resolvedMixInSec = pcmIn.mixInSec;
                  if (autoMixPlanRef.current && autoMixTargetTrackRef.current?.id === targetNext.id) {
                    autoMixPlanRef.current = { ...autoMixPlanRef.current, mixInSec: pcmIn.mixInSec };
                  }
                }
              }
              const cachedBlob =
                getCachedAudioBlobUrl(offlineNextStorageId) || (await getDownloadedTrackBlobUrl(offlineNextStorageId));
              if (cachedBlob) nextSrc = cachedBlob;
              const cachedCover =
                getCachedCoverBlobUrl(offlineNextStorageId) || (await getDownloadedCoverBlobUrl(offlineNextStorageId));
              if (cachedCover) {
                resolvedNext = { ...resolvedNext, coverUrl: cachedCover };
              }
            } else {
              if (
                (resolvedNext.source === "spotify" || resolvedNext.source === "apple" || resolvedNext.source === "deezer") &&
                (!resolvedNext.audioUrl || resolvedNext.audioUrl.includes("open.spotify.com") || resolvedNext.audioUrl.includes("music.apple.com") || resolvedNext.audioUrl.includes("deezer.com"))
              ) {
                try {
                  resolvedNext = await resolveSpotifyTrackStream(resolvedNext);
                } catch {}
              }
              nextSrc = resolveMediaUrl(resolvedNext.audioUrl);
            }

            if (currentTrackRef.current?.id !== curr.id || !nextSrc || autoMixStartedRef.current) {
              autoMixPreparingKeyRef.current = null;
              return;
            }

            const deckB = getSecondaryCrossfadeAudio();
            if (!deckB) return;
            deckB.pause();
            deckB.volume = 0;
            deckB.playbackRate = playbackRateRef.current || 1;
            deckB.src = nextSrc;
            if (resolvedMixInSec > 0) {
              const seekDeckB = () => {
                try {
                  deckB.currentTime = resolvedMixInSec;
                } catch {}
                deckB.removeEventListener("loadedmetadata", seekDeckB);
              };
              deckB.addEventListener("loadedmetadata", seekDeckB);
            }
            try {
              deckB.load();
            } catch {}

            autoMixTargetTrackRef.current = resolvedNext;
            autoMixModeRef.current = nativeAudioActiveRef.current ? "native-to-web" : "web";
            autoMixPreparedKeyRef.current = pairKey;
          } catch {
            autoMixPreparingKeyRef.current = null;
          }
        })();
        return;
      }

      if (hasKnownDur && posSec >= plan.mixOutSec && autoMixPreparedKeyRef.current === pairKey) {
        const targetNext = autoMixTargetTrackRef.current || nextTrack;
        const targetVol = mutedRef.current ? 0 : volumeRef.current;

        const buildNativeArtworkUrl = (track: Track): string => {
          const resolvedCover =
            track.coverUrl && !track.coverUrl.startsWith("blob:")
              ? resolveMediaUrl(track.coverUrl)
              : originalCoverUrlsRef.current[track.id]
                ? resolveMediaUrl(originalCoverUrlsRef.current[track.id])
                : "";
          try {
            if (resolvedCover) {
              return new URL(resolvedCover, window.location.origin).toString();
            }
          } catch {}
          return resolvedCover;
        };

        if (autoMixModeRef.current === "native" && nativeAudioActiveRef.current) {
          // SoundifyMediaService handles sample-accurate & vocal-safe triggering directly;
          // JS safety net kicks in at <=2.4s so a stalled trigger still gets a smooth >=1.2s blend instead of a 300ms cut.
          if (hasKnownDur && durSec > 12 && durSec - posSec <= 2.4) {
            autoMixStartedRef.current = true;
            void nativeAudioStartCrossfade({
              crossfadeMs: Math.max(1200, Math.min(2400, Math.round((durSec - posSec - 0.15) * 1000))),
              volume: targetVol,
              title: targetNext.title,
              artist: targetNext.artistName,
              album: targetNext.album,
              coverUrl: buildNativeArtworkUrl(targetNext),
              duration: targetNext.durationSec || 0,
              trackId: targetNext.id,
            });
          }
          return;
        }

        if (autoMixModeRef.current === "web-to-native" && !nativeAudioActiveRef.current) {
          const deckA = getSingletonAudio();
          if (!deckA) return;
          autoMixStartedRef.current = true;
          nativeAudioActiveRef.current = true;
          lastUserTrackSwitchAtRef.current = Date.now();

          const startMs = performance.now();
          const actualRemainingMs =
            Number.isFinite(deckA.duration) && deckA.duration > 0
              ? Math.max(1200, (deckA.duration - deckA.currentTime - 0.15) * 1000)
              : plan.crossfadeSec * 1000;
          const fadeMs = Math.max(1200, Math.min(plan.crossfadeSec * 1000, actualRemainingMs));

          let stoppedOut = false;
          const finishWebOutgoing = () => {
            if (stoppedOut) return;
            stoppedOut = true;
            if (autoMixRafRef.current !== null && typeof window !== "undefined") {
              cancelAnimationFrame(autoMixRafRef.current);
              autoMixRafRef.current = null;
            }
            if (autoMixTimerRef.current) {
              clearInterval(autoMixTimerRef.current);
              autoMixTimerRef.current = null;
            }
            finalizeWebAutoMixRef.current = null;
            isSettingSourceRef.current = true;
            try {
              deckA.pause();
              deckA.removeAttribute("src");
              deckA.load();
            } catch {} finally {
              isSettingSourceRef.current = false;
            }
          };
          finalizeWebAutoMixRef.current = finishWebOutgoing;

          const stepWebOut = () => {
            if (stoppedOut) return false;
            if (userPausedIntentRef.current) {
              finishWebOutgoing();
              return false;
            }
            const p = Math.max(0, Math.min(1, (performance.now() - startMs) / fadeMs));
            const baseVol = mutedRef.current ? 0 : volumeRef.current;
            const { outGain } = djCrossfadeGains(p);
            try {
              deckA.volume = Math.max(0, outGain * baseVol);
            } catch {}
            if (p >= 1 || deckA.ended || deckA.paused) {
              finishWebOutgoing();
              return false;
            }
            return true;
          };

          if (typeof window !== "undefined" && typeof requestAnimationFrame === "function") {
            const rafTick = () => {
              if (!stepWebOut()) {
                autoMixRafRef.current = null;
                return;
              }
              autoMixRafRef.current = requestAnimationFrame(rafTick);
            };
            autoMixRafRef.current = requestAnimationFrame(rafTick);
          }
          if (autoMixTimerRef.current) clearInterval(autoMixTimerRef.current);
          autoMixTimerRef.current = setInterval(() => {
            void stepWebOut();
          }, 30);

          void nativeAudioStartCrossfade({
            crossfadeMs: Math.round(fadeMs),
            volume: targetVol,
            title: targetNext.title,
            artist: targetNext.artistName,
            album: targetNext.album,
            coverUrl: buildNativeArtworkUrl(targetNext),
            duration: targetNext.durationSec || 0,
            trackId: targetNext.id,
          });
          return;
        }

        if (autoMixModeRef.current === "native-to-web" && nativeAudioActiveRef.current) {
          const deckA = getSingletonAudio();
          const deckB =
            typeof document !== "undefined"
              ? (document.getElementById("soundify-crossfade-audio") as HTMLAudioElement | null)
              : null;
          if (!deckA || !deckB || !deckB.src || deckB.readyState < 2) {
            return;
          }

          const outgoingTrack = currentTrackRef.current;
          autoMixStartedRef.current = true;
          nativeAudioActiveRef.current = false;
          nativeLoadedTrackIdRef.current = null;
          nativeStopIssuedAtRef.current = Date.now();
          lastUserTrackSwitchAtRef.current = Date.now();
          setIsCrossfading(true);
          setCrossfadeFromTrack(outgoingTrack && outgoingTrack.id !== targetNext.id ? outgoingTrack : null);
          deckB.volume = 0;
          deckB.playbackRate = playbackRateRef.current || 1;
          void deckB.play().catch(() => {
            cancelAutoMix();
          });

          const fadeMs = Math.max(1200, Math.round(plan.crossfadeSec * 1000));
          void nativeAudioFadeOutAndStop(fadeMs);

          // Promote downloaded Web Deck B to active singletonAudio & switch Player UI immediately
          isSettingSourceRef.current = true;
          try {
            deckA.id = "soundify-crossfade-audio";
            deckB.id = "soundify-global-audio";
            swapSingletonAudioDeck(deckB);
          } catch {} finally {
            isSettingSourceRef.current = false;
          }

          const promoted = autoMixTargetTrackRef.current || targetNext;
          resetLyricsForTrackSwitch();
          recordedPlayForIdRef.current = null;
          currentTrackRef.current = promoted;
          setCurrentTrack(promoted);

          const posB = Number.isFinite(deckB.currentTime) ? deckB.currentTime : 0;
          const durB =
            Number.isFinite(deckB.duration) && deckB.duration > 0
              ? deckB.duration
              : promoted.durationSec || 0;
          currentTimeRef.current = posB;
          setCurrentTime(posB);
          durationRef.current = durB;
          setDuration(durB);
          setCurrentlyPlayingTrackId(promoted.id);
          setIsPlaying(true);
          isPlayingRef.current = true;
          setIsBuffering(false);
          isBufferingRef.current = false;
          void updateAndroidPlaybackState({
            isPlaying: true,
            position: posB,
            duration: durB,
            playbackRate: deckB.playbackRate || playbackRateRef.current || 1,
          });
          setAudioDeckVersion((v) => v + 1);
          void loadLyricsForTrack(promoted.id, false);
          savePlayerState(posB);
          broadcastLeaderState();
          broadcastCurrentState();

          const startMs = performance.now();
          let finished = false;
          const finishNativeToWeb = () => {
            if (finished) return;
            finished = true;
            if (autoMixRafRef.current !== null && typeof window !== "undefined") {
              cancelAnimationFrame(autoMixRafRef.current);
              autoMixRafRef.current = null;
            }
            if (autoMixTimerRef.current) {
              clearInterval(autoMixTimerRef.current);
              autoMixTimerRef.current = null;
            }
            finalizeWebAutoMixRef.current = null;
            const baseVol = mutedRef.current ? 0 : volumeRef.current;
            try {
              deckB.volume = baseVol;
            } catch {}
            autoMixStartedRef.current = false;
            autoMixPreparedKeyRef.current = null;
            autoMixPreparingKeyRef.current = null;
            autoMixTargetTrackRef.current = null;
            autoMixPlanRef.current = null;
            autoMixPlanDurRef.current = 0;
            autoMixModeRef.current = null;
            setIsCrossfading(false);
            setCrossfadeFromTrack(null);
          };
          finalizeWebAutoMixRef.current = finishNativeToWeb;

          const stepIn = () => {
            if (finished) return false;
            if (userPausedIntentRef.current) {
              cancelAutoMix();
              return false;
            }
            const p = Math.max(0, Math.min(1, (performance.now() - startMs) / fadeMs));
            const baseVol = mutedRef.current ? 0 : volumeRef.current;
            const { inGain } = djCrossfadeGains(p);
            try {
              deckB.volume = Math.max(0, inGain * baseVol);
            } catch {}
            if (p >= 1) {
              finishNativeToWeb();
              return false;
            }
            return true;
          };

          if (typeof window !== "undefined" && typeof requestAnimationFrame === "function") {
            const rafTick = () => {
              if (!stepIn()) {
                autoMixRafRef.current = null;
                return;
              }
              autoMixRafRef.current = requestAnimationFrame(rafTick);
            };
            autoMixRafRef.current = requestAnimationFrame(rafTick);
          }
          if (autoMixTimerRef.current) clearInterval(autoMixTimerRef.current);
          autoMixTimerRef.current = setInterval(() => {
            void stepIn();
          }, 30);
          return;
        }

        if (autoMixModeRef.current === "web" && !nativeAudioActiveRef.current) {
          const deckA = getSingletonAudio();
          const deckB =
            typeof document !== "undefined"
              ? (document.getElementById("soundify-crossfade-audio") as HTMLAudioElement | null)
              : null;
          if (!deckA || !deckB || !deckB.src || deckB.readyState < 2) {
            return;
          }

          const outgoingTrack = currentTrackRef.current;
          autoMixStartedRef.current = true;
          lastUserTrackSwitchAtRef.current = Date.now();
          nativeStopIssuedAtRef.current = Date.now();
          setIsCrossfading(true);
          setCrossfadeFromTrack(outgoingTrack && outgoingTrack.id !== targetNext.id ? outgoingTrack : null);
          deckB.volume = 0;
          deckB.playbackRate = playbackRateRef.current || 1;
          void deckB.play().catch(() => {
            cancelAutoMix();
          });

          // Upfront Deck Switch: promote Deck B & switch Player UI immediately while Deck A melts out smoothly
          isSettingSourceRef.current = true;
          try {
            deckA.id = "soundify-crossfade-audio";
            deckB.id = "soundify-global-audio";
            swapSingletonAudioDeck(deckB);
          } catch {} finally {
            isSettingSourceRef.current = false;
          }

          const promoted = autoMixTargetTrackRef.current || targetNext;
          resetLyricsForTrackSwitch();
          recordedPlayForIdRef.current = null;
          currentTrackRef.current = promoted;
          setCurrentTrack(promoted);

          const posB = Number.isFinite(deckB.currentTime) ? deckB.currentTime : 0;
          const durB =
            Number.isFinite(deckB.duration) && deckB.duration > 0
              ? deckB.duration
              : promoted.durationSec || 0;
          currentTimeRef.current = posB;
          setCurrentTime(posB);
          durationRef.current = durB;
          setDuration(durB);
          setCurrentlyPlayingTrackId(promoted.id);
          setIsPlaying(true);
          isPlayingRef.current = true;
          setIsBuffering(false);
          isBufferingRef.current = false;
          void updateAndroidPlaybackState({
            isPlaying: true,
            position: posB,
            duration: durB,
            playbackRate: deckB.playbackRate || playbackRateRef.current || 1,
          });
          setAudioDeckVersion((v) => v + 1);
          void loadLyricsForTrack(promoted.id, false);
          savePlayerState(posB);
          broadcastLeaderState();
          broadcastCurrentState();

          const startMs = performance.now();
          const actualRemainingMs =
            Number.isFinite(deckA.duration) && deckA.duration > 0
              ? Math.max(1200, (deckA.duration - deckA.currentTime - 0.15) * 1000)
              : plan.crossfadeSec * 1000;
          const fadeMs = Math.max(1200, Math.min(plan.crossfadeSec * 1000, actualRemainingMs));
          const activeStudioPlan =
            studioAutoMixPlanRef.current?.trackAId === outgoingTrack?.id &&
            studioAutoMixPlanRef.current?.trackBId === promoted.id
              ? studioAutoMixPlanRef.current
              : null;
          const userBaseRate = playbackRateRef.current || 1;
          try {
            (deckA as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
            (deckB as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
          } catch {}
          if (activeStudioPlan?.mode === "BEAT_SYNC_PHRASE") {
            deckB.playbackRate = Math.max(0.85, Math.min(1.18, activeStudioPlan.initialTempoRatioB * userBaseRate));
          }

          // WebAudio sample-accurate 3-Band EQ + Equal-Power + Sub-Bass Swap + -0.5dBFS Limiter (when WebAudio graph is attached on desktop)
          let webAudioDspScheduled = false;
          const webCtx = audioCtxRef.current;
          if (!isAndroidNative() && webCtx && sourceNodeRef.current) {
            try {
              const fadeSec = fadeMs / 1000;
              const nowT = webCtx.currentTime;
              const srcA = sourceNodeRef.current;
              const analyserOut = analyserRef.current;

              // Disconnect direct path briefly while routing through 3-band Stage 4 DSP chain
              const deckAGain = webCtx.createGain();
              const deckALow = webCtx.createBiquadFilter();
              deckALow.type = "lowshelf";
              deckALow.frequency.setValueAtTime(140, nowT);
              const deckAMidDip = webCtx.createBiquadFilter();
              deckAMidDip.type = "peaking";
              deckAMidDip.frequency.setValueAtTime(1500, nowT);
              deckAMidDip.Q.setValueAtTime(0.9, nowT);

              const limiter = webCtx.createDynamicsCompressor();
              limiter.threshold.setValueAtTime(-0.5, nowT);
              limiter.knee.setValueAtTime(3, nowT);
              limiter.ratio.setValueAtTime(20, nowT);
              limiter.attack.setValueAtTime(0.002, nowT);
              limiter.release.setValueAtTime(0.05, nowT);

              const curveSteps = 64;
              const curveA = new Float32Array(curveSteps);
              const lowCurveA = new Float32Array(curveSteps);
              const midCurveA = new Float32Array(curveSteps);
              const baseVol = mutedRef.current ? 0 : volumeRef.current;
              const swapProgress = activeStudioPlan?.bassSwapProgress ?? 0.5;
              const swapCenterTime = nowT + fadeSec * swapProgress;

              for (let i = 0; i < curveSteps; i++) {
                const p = i / (curveSteps - 1);
                curveA[i] = Math.cos(p * Math.PI * 0.5) * baseVol;
                const midDipT = Math.max(0, Math.min(1, (p - 0.5) / 0.5));
                midCurveA[i] = -3.0 * midDipT;
                const s = p <= swapProgress - 0.04 ? 0 : p >= swapProgress + 0.04 ? 1 : ((p - (swapProgress - 0.04)) / 0.08);
                const smoothS = s * s * (3 - 2 * s);
                lowCurveA[i] = -24.0 * smoothS;
              }
              deckAGain.gain.setValueCurveAtTime(curveA, nowT, fadeSec);
              deckALow.gain.setValueCurveAtTime(lowCurveA, nowT, fadeSec);
              deckAMidDip.gain.setValueCurveAtTime(midCurveA, nowT, fadeSec);

              srcA.disconnect();
              srcA.connect(deckALow);
              deckALow.connect(deckAMidDip);
              deckAMidDip.connect(deckAGain);
              deckAGain.connect(limiter);
              limiter.connect(webCtx.destination);
              deckA.volume = 1;

              webAutoMixGraphCleanupRef.current = () => {
                try {
                  srcA.disconnect();
                  deckALow.disconnect();
                  deckAMidDip.disconnect();
                  deckAGain.disconnect();
                  limiter.disconnect();
                  if (analyserOut) {
                    srcA.connect(analyserOut);
                  }
                } catch {}
              };
              webAudioDspScheduled = Boolean(swapCenterTime);
            } catch {
              webAudioDspScheduled = false;
            }
          }

          let finished = false;
          const finishWebCrossfade = () => {
            if (finished) return;
            finished = true;

            if (autoMixRafRef.current !== null && typeof window !== "undefined") {
              cancelAnimationFrame(autoMixRafRef.current);
              autoMixRafRef.current = null;
            }
            if (autoMixTimerRef.current) {
              clearInterval(autoMixTimerRef.current);
              autoMixTimerRef.current = null;
            }
            if (webAutoMixGraphCleanupRef.current) {
              try {
                webAutoMixGraphCleanupRef.current();
              } catch {}
              webAutoMixGraphCleanupRef.current = null;
            }
            finalizeWebAutoMixRef.current = null;

            const baseVol = mutedRef.current ? 0 : volumeRef.current;
            isSettingSourceRef.current = true;
            try {
              deckB.volume = baseVol;
              deckB.playbackRate = userBaseRate;
              if (deckB.paused && !userPausedIntentRef.current) {
                void deckB.play().catch(() => {});
              }
              deckA.playbackRate = userBaseRate;
              deckA.pause();
              deckA.removeAttribute("src");
              deckA.load();
            } catch {} finally {
              isSettingSourceRef.current = false;
            }

            autoMixStartedRef.current = false;
            autoMixPreparedKeyRef.current = null;
            autoMixPreparingKeyRef.current = null;
            autoMixTargetTrackRef.current = null;
            autoMixPlanRef.current = null;
            studioAutoMixPlanRef.current = null;
            autoMixPlanDurRef.current = 0;
            autoMixModeRef.current = null;
            setIsCrossfading(false);
            setCrossfadeFromTrack(null);
          };

          finalizeWebAutoMixRef.current = finishWebCrossfade;

          const stepWebBlend = () => {
            if (finished) return false;
            if (userPausedIntentRef.current) {
              cancelAutoMix();
              return false;
            }
            if (deckB.error) {
              cancelAutoMix();
              return false;
            }
            const p = Math.max(0, Math.min(1, (performance.now() - startMs) / fadeMs));
            const baseVol = mutedRef.current ? 0 : volumeRef.current;
            const customCfg = activeCustomMixTransitionRef.current;
            const { outGain, inGain } = customCfg
              ? evaluateTransitionCurveGains(customCfg, p)
              : djCrossfadeGains(p);
            try {
              if (!webAudioDspScheduled) {
                deckA.volume = Math.max(0, outGain * baseVol);
              }
              const compLinear = activeStudioPlan
                ? Math.pow(10, Math.max(-6, Math.min(6, activeStudioPlan.gainCompensationDbB)) / 20)
                : 1;
              deckB.volume = Math.max(0, Math.min(1, inGain * baseVol * compLinear));
              if (activeStudioPlan?.mode === "BEAT_SYNC_PHRASE") {
                const { rateA, rateB } = computeTempoLockRatios(activeStudioPlan, p);
                deckA.playbackRate = Math.max(0.85, Math.min(1.18, rateA * userBaseRate));
                deckB.playbackRate = Math.max(0.85, Math.min(1.18, rateB * userBaseRate));
              }
            } catch {}

            if (p >= 1 || deckA.ended || deckA.paused) {
              finishWebCrossfade();
              return false;
            }
            return true;
          };

          if (typeof window !== "undefined" && typeof requestAnimationFrame === "function") {
            const rafTick = () => {
              if (!stepWebBlend()) {
                autoMixRafRef.current = null;
                return;
              }
              autoMixRafRef.current = requestAnimationFrame(rafTick);
            };
            autoMixRafRef.current = requestAnimationFrame(rafTick);
          }

          if (autoMixTimerRef.current) {
            clearInterval(autoMixTimerRef.current);
          }
          // 30ms interval guarantees smooth background blending even when screen is off and rAF pauses
          autoMixTimerRef.current = setInterval(() => {
            void stepWebBlend();
          }, 30);
        }
      }
    };
  }, [broadcastCurrentState, broadcastLeaderState, cancelAutoMix, loadLyricsForTrack, resetLyricsForTrackSwitch, savePlayerState]);

  const effectiveCurrentTrack = useMemo(
    () =>
      !user && currentTrack
        ? { ...currentTrack, likedByMe: false, repostedByMe: false }
        : currentTrack,
    [currentTrack, user],
  );

  useEffect(() => {
    const cover = currentTrack?.coverUrl;
    if (!cover || cover.startsWith("data:") || cover.startsWith("blob:")) return;
    void prefetchCover(resolveMediaUrl(cover)).catch(() => false);
  }, [currentTrack?.id, currentTrack?.coverUrl]);

  const effectiveQueue = useMemo(
    () =>
      !user
        ? queue.map((t) => ({ ...t, likedByMe: false, repostedByMe: false }))
        : queue,
    [queue, user],
  );

  const notifyServerConnectivityIssue = useCallback(() => {
    reportNetworkFailure();
    const browserOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
    noticeTypeRef.current = "network";
    setOfflineNotice(
      browserOnline
        ? lang === "fa"
          ? "ارتباط با سرور ناپایدار است - اتصال اینترنت یا فیلترشکن را بررسی کنید (تلاش خودکار برای اتصال مجدد...)"
          : "Server connection unstable - check internet or VPN (auto-reconnecting...)"
        : lang === "fa"
          ? "اتصال اینترنت قطع شده است - به محض برقراری اتصال، پخش خودکار ادامه می‌یابد"
          : "Internet disconnected - playback will auto-resume when back online",
    );
    void triggerImmediateNetworkProbe();
  }, [lang]);

  const startNativeStreamForTrack = useCallback(
    async (targetTrack: Track, streamSource: string, startSec = 0, expectedReqId?: number) => {
      if (expectedReqId !== undefined && (playRequestIdRef.current !== expectedReqId || userPausedIntentRef.current)) {
        return;
      }
      const audio = getSingletonAudio();
      if (audio) {
        isSettingSourceRef.current = true;
        try {
          if (!audio.paused) audio.pause();
          if (audio.src || audio.getAttribute("src")) {
            audio.removeAttribute("src");
            audio.load();
          }
        } catch {}
        isSettingSourceRef.current = false;
      }
      if (audioCtxRef.current?.state === "running") {
        void audioCtxRef.current.suspend().catch(() => {});
      }
      nativeAudioActiveRef.current = true;
      clearExternalFailure();
      const sanitizedStreamSource = stripFastStartParam(streamSource);
      lastNativeStreamUrlRef.current = sanitizedStreamSource;

      const resolvedCover =
        targetTrack.coverUrl && !targetTrack.coverUrl.startsWith("blob:")
          ? resolveMediaUrl(targetTrack.coverUrl)
          : originalCoverUrlsRef.current[targetTrack.id]
            ? resolveMediaUrl(originalCoverUrlsRef.current[targetTrack.id])
            : "";
      let artworkUrl = resolvedCover;
      try {
        if (resolvedCover) {
          artworkUrl = new URL(resolvedCover, window.location.origin).toString();
        }
      } catch {}

      void nativeAudioSetRepeatMode(repeatRef.current);
      if (expectedReqId !== undefined && (playRequestIdRef.current !== expectedReqId || userPausedIntentRef.current)) {
        return;
      }
      nativeLoadedTrackIdRef.current = targetTrack.id;
      await nativeAudioPlayStream({
        url: stripMediaAuthTokenQuery(sanitizedStreamSource),
        authToken: getApiToken() || "",
        startSec: startSec > 0 ? startSec : 0,
        playbackRate: playbackRateRef.current || 1,
        volume: mutedRef.current ? 0 : volumeRef.current,
        title: targetTrack.title,
        artist: targetTrack.artistName,
        album: targetTrack.album,
        coverUrl: artworkUrl,
        duration: targetTrack.durationSec || durationRef.current || 0,
        trackId: targetTrack.id,
      });
      if (expectedReqId !== undefined && (playRequestIdRef.current !== expectedReqId || userPausedIntentRef.current)) {
        void nativeAudioPause();
      }
    },
    [],
  );

  const attemptPlayWithRetry = useCallback(
    async (
      audio: HTMLAudioElement,
      track: Track,
      isDownloaded: boolean,
      baseAudioSource?: string,
      targetStartSec?: number,
      forceWebAudio = false,
      expectedReqId?: number,
    ): Promise<boolean> => {
      if (expectedReqId !== undefined && playRequestIdRef.current !== expectedReqId) {
        return false;
      }
      const reqId = expectedReqId ?? ++playRequestIdRef.current;
      userPausedIntentRef.current = false;
      isRetryingPlayRef.current = true;
      setIsPlaying(true);
      isPlayingRef.current = true;
      setIsBuffering(true);
      isBufferingRef.current = true;

      const desiredPos =
        typeof targetStartSec === "number"
          ? Math.max(0, targetStartSec)
          : nativeAudioActiveRef.current
            ? currentTimeRef.current
            : audio.currentTime > 0
              ? audio.currentTime
              : currentTimeRef.current;
      preservePlaybackIntent(track.id, desiredPos, true);

      // Fast path on Android: route remote HTTP streams directly through Media3 ExoPlayer
      // instead of WebView's HTML5 <audio> element for rapid startup and rock-solid buffering.
      const candidateStreamUrl = baseAudioSource || resolveMediaUrl(track.audioUrl);
      const isLocalNativeFile =
        Boolean(candidateStreamUrl) &&
        (candidateStreamUrl.startsWith("content://") || candidateStreamUrl.startsWith("file://"));
      if (
        !forceWebAudio &&
        isNativeAudioAvailable() &&
        (!isDownloaded || isLocalNativeFile) &&
        candidateStreamUrl &&
        (candidateStreamUrl.startsWith("http://") ||
          candidateStreamUrl.startsWith("https://") ||
          isLocalNativeFile)
      ) {
        if (playRequestIdRef.current !== reqId || userPausedIntentRef.current) {
          isRetryingPlayRef.current = false;
          isSettingSourceRef.current = false;
          return false;
        }
        try {
          isRetryingPlayRef.current = false;
          isSettingSourceRef.current = false;
          await startNativeStreamForTrack(track, candidateStreamUrl, desiredPos, reqId);
          return playRequestIdRef.current === reqId;
        } catch {
          nativeAudioActiveRef.current = false;
          nativeLoadedTrackIdRef.current = null;
          // Fall through cleanly to HTML5 <audio> if native bridge rejected
        }
      } else if (nativeAudioActiveRef.current) {
        nativeAudioActiveRef.current = false;
        nativeLoadedTrackIdRef.current = null;
        nativeStopIssuedAtRef.current = Date.now();
        lastNativeStreamUrlRef.current = "";
        void nativeAudioStop();
      }

      const isExternalTrackItem = isExternalTrack(track);

      const retryDelays = isExternalTrackItem ? [0, 500, 1200] : [0, 400, 1000];
      for (let attempt = 0; attempt < retryDelays.length; attempt++) {
        if (playRequestIdRef.current !== reqId || userPausedIntentRef.current) {
          isRetryingPlayRef.current = false;
          isSettingSourceRef.current = false;
          return false;
        }

        if (attempt > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
          if (playRequestIdRef.current !== reqId || userPausedIntentRef.current) {
            isRetryingPlayRef.current = false;
            isSettingSourceRef.current = false;
            return false;
          }

          // If the audio element is already playing or ready to play, do NOT disrupt it!
          if (!audio.paused && audio.readyState >= 3) {
            isRetryingPlayRef.current = false;
            isSettingSourceRef.current = false;
            return true;
          }

          const isActivelyBuffering =
            typeof HTMLMediaElement !== "undefined" &&
            audio.networkState === HTMLMediaElement.NETWORK_LOADING;

          // Re-establish fresh HTTP socket on retry for online streams ONLY if not downloaded locally and stream stalled without active buffering
          const rawSource =
            baseAudioSource ||
            (isDownloaded
              ? audio.src && (audio.src.startsWith("blob:") || audio.src.startsWith("file:") || audio.src.startsWith("content:"))
                ? audio.src
                : ""
              : resolveMediaUrl(track.audioUrl));
          if (
            rawSource &&
            !rawSource.startsWith("blob:") &&
            !rawSource.startsWith("data:") &&
            audio.readyState < 2 &&
            (!isActivelyBuffering || Boolean(audio.error))
          ) {
            const cleanedSource = rawSource.replace(/([?&])_rt=\d+/g, "$1").replace(/[?&]$/, "").replace(/\?&/, "?");
            const resumeAt = audio.currentTime > 0 ? audio.currentTime : desiredPos;
            isSettingSourceRef.current = true;
            // Only add cache-buster if actual media error occurred
            const retrySrc = audio.error ? `${cleanedSource}${cleanedSource.includes("?") ? "&" : "?"}_rt=${Date.now()}` : cleanedSource;
            audio.src = retrySrc;
            if (resumeAt > 0) {
              const onMeta = () => {
                try {
                  audio.currentTime = resumeAt;
                } catch {}
                audio.removeEventListener("loadedmetadata", onMeta);
              };
              audio.addEventListener("loadedmetadata", onMeta);
            }
          }
        }

        try {
          await audio.play();
          if (playRequestIdRef.current !== reqId || userPausedIntentRef.current) {
            try {
              audio.pause();
            } catch {}
            isSettingSourceRef.current = false;
            isRetryingPlayRef.current = false;
            setIsBuffering(false);
            isBufferingRef.current = false;
            return false;
          }
          isSettingSourceRef.current = false;
          isRetryingPlayRef.current = false;
          setIsBuffering(false);
          isBufferingRef.current = false;
          reportNetworkSuccess();
          setOfflineNotice(null);
          setIsPlaying(true);
          isPlayingRef.current = true;
          broadcastLeaderState();
          void broadcastLocalState({
            trackId: track.id,
            isPlaying: true,
            currentTime: audio.currentTime || desiredPos || 0,
            duration: audio.duration || durationRef.current || track.durationSec || 0,
            volume: volumeRef.current,
            repeat: repeatRef.current,
            shuffle: shuffleRef.current,
          });
          return true;
        } catch (err: unknown) {
          if (playRequestIdRef.current !== reqId || userPausedIntentRef.current) {
            return false;
          }
          const errName = (err as { name?: string })?.name || "";
          // Autoplay restriction cannot be fixed by retrying without user gesture
          if (errName === "NotAllowedError") {
            isSettingSourceRef.current = false;
            isRetryingPlayRef.current = false;
            setIsPlaying(false);
            isPlayingRef.current = false;
            broadcastLeaderState();
            return false;
          }
          // For AbortError / network hiccup / VPN jitter, continue to next retry attempt
        }
      }

      // If initial stream playback failed on an online external track, trigger immediate cascade fallback to SoundCloud or clean YouTube mirror
      if (
        isExternalTrackItem &&
        !isDownloaded &&
        !streamFallbackAttemptsRef.current[track.id] &&
        playRequestIdRef.current === reqId &&
        !userPausedIntentRef.current
      ) {
        streamFallbackAttemptsRef.current[track.id] = true;
        const { title: cleanT, artist: cleanA } = extractCleanTitleAndArtist(track.title, track.artistName);
        const fallbackQ = `${cleanA ? `${cleanA} ` : ""}${cleanT}`.trim();
        if (fallbackQ) {
          const candidates: Array<{
            source: "soundcloud" | "youtube";
            audioUrl: string;
            pageUrl?: string;
            coverUrl?: string;
          }> = [];

          // Collect SoundCloud + alternative YouTube candidates concurrently for fast playback failover
          const [scSettled, ytSettled] = await Promise.allSettled([
            track.source !== "soundcloud"
              ? api.searchExternal(fallbackQ, "soundcloud", 3)
              : Promise.resolve({ results: [] as Track[] }),
            api.searchExternal(`${fallbackQ} audio`, "youtube", 3),
          ]);

          if (scSettled.status === "fulfilled" && scSettled.value.results && scSettled.value.results.length > 0) {
            for (const r of scSettled.value.results) {
              if (
                r.audioUrl &&
                isMatchingExternalFallback(
                  track.title,
                  track.artistName,
                  r.title,
                  r.artistName,
                  track.durationSec,
                  r.durationSec,
                )
              ) {
                candidates.push({
                  source: "soundcloud",
                  audioUrl: r.audioUrl,
                  pageUrl: r.pageUrl || track.pageUrl,
                  coverUrl: r.coverUrl || track.coverUrl,
                });
              }
            }
          }

          const currentYtId = extractYouTubeIdClient(track.pageUrl || track.audioUrl || track.id);
          if (ytSettled.status === "fulfilled" && ytSettled.value.results && ytSettled.value.results.length > 0) {
            for (const r of ytSettled.value.results) {
              const rId = extractYouTubeIdClient(r.pageUrl || r.audioUrl || r.id);
              if (
                r.audioUrl &&
                (!rId || rId !== currentYtId) &&
                r.id !== track.id &&
                isMatchingExternalFallback(
                  track.title,
                  track.artistName,
                  r.title,
                  r.artistName,
                  track.durationSec,
                  r.durationSec,
                )
              ) {
                candidates.push({
                  source: "youtube",
                  audioUrl: r.audioUrl,
                  pageUrl: r.pageUrl || track.pageUrl,
                  coverUrl: r.coverUrl || track.coverUrl,
                });
              }
            }
          }

          // 3. Fallback for soundcloud tracks: try alternative soundcloud or standard youtube query
          if (track.source === "soundcloud") {
            try {
              const ytSearch = await api.searchExternal(fallbackQ, "youtube", 3);
              if (ytSearch.results && ytSearch.results.length > 0) {
                for (const r of ytSearch.results) {
                  if (
                    r.audioUrl &&
                    isMatchingExternalFallback(
                      track.title,
                      track.artistName,
                      r.title,
                      r.artistName,
                      track.durationSec,
                      r.durationSec,
                    )
                  ) {
                    candidates.push({
                      source: "youtube",
                      audioUrl: r.audioUrl,
                      pageUrl: r.pageUrl || track.pageUrl,
                      coverUrl: r.coverUrl || track.coverUrl,
                    });
                  }
                }
              }
            } catch {}
          }

          // Try each candidate sequentially until audio playback succeeds
          for (const candidate of candidates) {
            if (playRequestIdRef.current !== reqId || userPausedIntentRef.current) {
              return false;
            }
            try {
              const fallbackTrack: Track = {
                ...track,
                source: candidate.source,
                audioUrl: candidate.audioUrl,
                pageUrl: candidate.pageUrl || track.pageUrl,
                coverUrl: candidate.coverUrl || track.coverUrl,
              };
              currentTrackRef.current = fallbackTrack;
              setCurrentTrack(fallbackTrack);
              setQueue((prevQueue) => {
                const nextQ = prevQueue.map((t) => (t.id === track.id ? fallbackTrack : t));
                queueRef.current = nextQ;
                return nextQ;
              });
              externalTracksCache.set(track.id, fallbackTrack);
              const fbSource = resolveMediaUrl(fallbackTrack.audioUrl);
              isSettingSourceRef.current = true;
              audio.src = fbSource;
              if (desiredPos > 0) {
                const onMeta = () => {
                  try {
                    audio.currentTime = desiredPos;
                  } catch {}
                  audio.removeEventListener("loadedmetadata", onMeta);
                };
                audio.addEventListener("loadedmetadata", onMeta);
              }
              await audio.play();
              isSettingSourceRef.current = false;
              isRetryingPlayRef.current = false;
              setIsPlaying(true);
              isPlayingRef.current = true;
              broadcastLeaderState();
              noticeTypeRef.current = null;
              setOfflineNotice(null);
              return true;
            } catch {
              // Try next candidate
            }
          }
        }
      }

      if (playRequestIdRef.current === reqId) {
        isSettingSourceRef.current = false;
        isRetryingPlayRef.current = false;
        setIsBuffering(false);
        isBufferingRef.current = false;
        setIsPlaying(false);
        isPlayingRef.current = false;
        broadcastLeaderState();
        if (isExternalTrackItem) {
          const isOfflineNow = typeof navigator !== "undefined" && navigator.onLine === false;
          const recentFailure = getRecentExternalFailure(track.id) || getRecentExternalFailure();
          const kind = isOfflineNow
            ? "offline"
            : recentFailure?.kind === "vpn_required" || recentFailure?.kind === "bot_blocked"
              ? recentFailure.kind
              : "unavailable";
          noticeTypeRef.current = "stream";
          setOfflineNotice(
            formatExternalPlaybackErrorMessage(
              kind,
              lang,
              getPlatformDisplayName(track.source, lang),
            ),
          );
        } else if (!isDownloaded) {
          notifyServerConnectivityIssue();
        }
      }
      return false;
    },
    [broadcastLeaderState, broadcastLocalState, lang, notifyServerConnectivityIssue, startNativeStreamForTrack],
  );

  const pauseActivePlayback = useCallback(() => {
    userPausedIntentRef.current = true;
    lastUserPauseAtRef.current = Date.now();
    const curr = currentTrackRef.current;
    const safeSec = Math.max(
      currentTimeRef.current || 0,
      curr && lastValidProgressRef.current.trackId === curr.id ? lastValidProgressRef.current.sec : 0,
    );
    if ((isBufferingRef.current || isRetryingPlayRef.current || Boolean(inFlightPlayTrackIdRef.current)) && curr && safeSec > 0.5) {
      pauseBufferingResumeRef.current = { trackId: curr.id, sec: safeSec };
      lastValidProgressRef.current = { trackId: curr.id, sec: safeSec };
      currentTimeRef.current = safeSec;
    }
    inFlightPlayTrackIdRef.current = null;
    cancelAutoMixRef.current();
    playRequestIdRef.current += 1;
    isSettingSourceRef.current = false;
    isRetryingPlayRef.current = false;
    if (bufferingDebounceTimerRef.current) {
      clearTimeout(bufferingDebounceTimerRef.current);
      bufferingDebounceTimerRef.current = null;
    }
    if (stallProbeTimerRef.current) {
      clearTimeout(stallProbeTimerRef.current);
      stallProbeTimerRef.current = null;
    }
    clearPreservedPlaybackIntent();
    if (isNativeAudioAvailable()) {
      void nativeAudioPause();
    }
    const currentAudio = getSingletonAudio();
    if (currentAudio) {
      try {
        currentAudio.pause();
      } catch {}
      if (
        !nativeAudioActiveRef.current &&
        currentAudio.currentTime <= 0.1 &&
        typeof HTMLMediaElement !== "undefined" &&
        currentAudio.networkState === HTMLMediaElement.NETWORK_LOADING
      ) {
        isSettingSourceRef.current = true;
        try {
          currentAudio.removeAttribute("src");
          currentAudio.load();
        } catch {}
        isSettingSourceRef.current = false;
      }
    }
    setIsPlaying(false);
    isPlayingRef.current = false;
    setIsBuffering(false);
    isBufferingRef.current = false;
    savePlayerState(currentTimeRef.current);
    broadcastLeaderState();
    broadcastCurrentState();
  }, [broadcastCurrentState, broadcastLeaderState, savePlayerState]);

  const pauseActivePlaybackRef = useRef(pauseActivePlayback);
  useEffect(() => {
    pauseActivePlaybackRef.current = pauseActivePlayback;
  }, [pauseActivePlayback]);

  const playTrack = useCallback(
    async (
      track: Track,
      newQueue?: Track[],
      startTime?: number,
      autoPlay?: boolean,
      nextPlaybackContextId?: string | null,
    ) => {
      const normalizedTrack = normalizeTrack(track);
      const normalizedQueue = Array.isArray(newQueue) && newQueue.length > 0 ? newQueue.map(normalizeTrack) : undefined;
      const startSec = typeof startTime === "number" && startTime > 0 ? startTime : 0;
      const isUiToggleCall = startTime === undefined && autoPlay === undefined;
      const resolvedAutoPlay = autoPlay ?? true;
      if (startTime !== undefined || autoPlay !== undefined || currentTrackRef.current?.id !== normalizedTrack.id) {
        autoSkipGuardRef.current.reset();
      }
      const targetContextId = nextPlaybackContextId ?? null;
      const sameContextOrUnspecified =
        nextPlaybackContextId === undefined || nextPlaybackContextId === playbackContextIdRef.current;

      // Fast path: if user taps Pause or Cancels loading on the currently active track card / hero button,
      // pause immediately without requiring online checks or re-buffering.
      if (isUiToggleCall && currentTrackRef.current?.id === normalizedTrack.id) {
        const currentAudio = getSingletonAudio();
        const pastInitialTapWindow =
          !isBufferingRef.current ||
          currentTimeRef.current > 0 ||
          Date.now() - inFlightPlayStartedAtRef.current >= 350;
        const isCurrentlyPlayingAudible = Boolean(
          sameContextOrUnspecified &&
            (isPlayingRef.current || isBufferingRef.current) &&
            pastInitialTapWindow &&
            (nativeAudioActiveRef.current
              ? true
              : (currentAudio && !currentAudio.paused && currentAudio.currentTime > 0) || isBufferingRef.current),
        );
        if (isCurrentlyPlayingAudible) {
          if (shouldActAsRemoteController()) {
            remotePlayStateLockUntilRef.current = Date.now() + 2500;
            setIsPlaying(false);
            isPlayingRef.current = false;
            setIsBuffering(false);
            isBufferingRef.current = false;
            void sendRemoteCommand("PAUSE");
            void updateAndroidPlaybackState({
              isPlaying: false,
              position: currentTimeRef.current,
              duration: durationRef.current,
              playbackRate: 1,
            });
            return;
          }
          pauseActivePlaybackRef.current();
          return;
        }
      }

      const isTrackChanging = currentTrackRef.current?.id !== normalizedTrack.id;

      // Prevent rapid duplicate taps on the exact same loading track from cancelling the in-flight request
      if (
        resolvedAutoPlay &&
        !isTrackChanging &&
        inFlightPlayTrackIdRef.current === normalizedTrack.id &&
        Date.now() - inFlightPlayStartedAtRef.current < 8_000 &&
        !userPausedIntentRef.current
      ) {
        return;
      }

      const myPlaySeq = ++playRequestIdRef.current;
      const isStalePlay = () => playRequestIdRef.current !== myPlaySeq;
      inFlightPlayTrackIdRef.current = normalizedTrack.id;
      inFlightPlayStartedAtRef.current = Date.now();

      try {
      if (isTrackChanging) {
        cancelAutoMixRef.current();
        resetLyricsForTrackSwitch();
        clearPreservedPlaybackIntent();
        userPausedIntentRef.current = !resolvedAutoPlay;
        lastUserTrackSwitchAtRef.current = Date.now();
        if (nativeAudioActiveRef.current || isNativeAudioAvailable()) {
          nativeAudioActiveRef.current = false;
          nativeLoadedTrackIdRef.current = null;
          nativeStopIssuedAtRef.current = Date.now();
          lastNativeStreamUrlRef.current = "";
          void nativeAudioStop();
        }
        const existingAudio = getSingletonAudio();
        if (existingAudio && !existingAudio.paused) {
          isSettingSourceRef.current = true;
          try { existingAudio.pause(); } catch {}
          isSettingSourceRef.current = false;
        }
        recordedPlayForIdRef.current = null;
        currentTrackRef.current = normalizedTrack;
        setCurrentTrack(normalizedTrack);
        warmTrackCoverImage(normalizedTrack.coverUrl, normalizedTrack.id, "card");
        const activeQ = normalizedQueue ?? queueRef.current;
        const activeIdx = activeQ.findIndex((t) => t.id === normalizedTrack.id);
        if (activeIdx >= 0 && activeIdx + 1 < activeQ.length) {
          const nextQTrack = activeQ[activeIdx + 1];
          if (nextQTrack?.coverUrl) {
            warmTrackCoverImage(nextQTrack.coverUrl, nextQTrack.id, "card");
          }
        }
        currentTimeRef.current = startSec;
        lastAdvancingPlaybackPosRef.current = startSec;
        lastValidProgressRef.current = { trackId: normalizedTrack.id, sec: startSec };
        lastSavedStateTimeRef.current = startSec;
        savePlayerState(startSec);
        networkInterruptedResumeRef.current = null;
        setCurrentTime(startSec);
        durationRef.current = normalizedTrack.durationSec || 0;
        setDuration(normalizedTrack.durationSec || 0);
        setCurrentlyPlayingTrackId(normalizedTrack.id);
        setOfflineNotice(null);
        if (playbackContextIdRef.current !== targetContextId) {
          playbackContextIdRef.current = targetContextId;
          setPlaybackContextId(targetContextId);
          if (!targetContextId?.startsWith("radio:")) {
            radioSeedTrackRef.current = null;
            radioSeenTracksRef.current = [];
          }
        }
        if (resolvedAutoPlay) {
          setIsPlaying(true);
          isPlayingRef.current = true;
          setIsBuffering(true);
          isBufferingRef.current = true;
        } else {
          setIsPlaying(false);
          isPlayingRef.current = false;
          setIsBuffering(false);
          isBufferingRef.current = false;
        }
        nativeErrorRetryCountRef.current[normalizedTrack.id] = 0;
        streamFallbackAttemptsRef.current[normalizedTrack.id] = false;
        refreshAttemptsRef.current[normalizedTrack.id] = 0;
        delete triedFallbackUrlsRef.current[normalizedTrack.id];
        delete fallbackCandidatesRef.current[normalizedTrack.id];
      } else if (resolvedAutoPlay) {
        userPausedIntentRef.current = false;
        setIsPlaying(true);
        isPlayingRef.current = true;
        setIsBuffering(true);
        isBufferingRef.current = true;
        // Reset retry counters when user explicitly clicks Play again on a previously failed track
        nativeErrorRetryCountRef.current[normalizedTrack.id] = 0;
        streamFallbackAttemptsRef.current[normalizedTrack.id] = false;
        refreshAttemptsRef.current[normalizedTrack.id] = 0;
        delete triedFallbackUrlsRef.current[normalizedTrack.id];
        delete fallbackCandidatesRef.current[normalizedTrack.id];
        if (typeof startTime === "number" && startTime > 0.5) {
          currentTimeRef.current = startTime;
          lastAdvancingPlaybackPosRef.current = startTime;
          setCurrentTime(startTime);
        }
      }

      // Playing a track from mobile/local UI ALWAYS takes sovereignty immediately
      localSessionStartedRef.current = true;
      isThisDeviceActiveRef.current = true;
      activeDeviceIdRef.current = deviceId;
      setActiveDeviceId(deviceId);
      isLeaderRef.current = true;

      if (normalizedQueue && normalizedQueue.length > 0) {
        const hasTrack = normalizedQueue.some((t) => t.id === normalizedTrack.id);
        const finalQueue = hasTrack ? normalizedQueue : [normalizedTrack, ...normalizedQueue];
        queueRef.current = finalQueue;
        setQueue(finalQueue);
      } else {
        const prev = queueRef.current;
        const nextQ = prev.some((t) => t.id === normalizedTrack.id) ? prev : [normalizedTrack, ...prev];
        queueRef.current = nextQ;
        setQueue(nextQ);
      }

      const matchedDownloadedId = await resolveDownloadedTrackIdAsync(normalizedTrack);
      if (isStalePlay()) return;
      const directLocalIntentUri =
        normalizedTrack.audioUrl &&
        (normalizedTrack.audioUrl.startsWith("file://") || normalizedTrack.audioUrl.startsWith("content://"))
          ? normalizedTrack.audioUrl
          : null;
      const localDeviceUri = resolveLocalDeviceAudioUri(normalizedTrack) || directLocalIntentUri;
      const isDownloaded = Boolean(matchedDownloadedId || localDeviceUri);
      const offlineStorageId = matchedDownloadedId || normalizedTrack.id;

      setCurrentlyPlayingTrackId(offlineStorageId);
      setOfflineNotice(null);
      if (playbackContextIdRef.current !== targetContextId) {
        playbackContextIdRef.current = targetContextId;
        setPlaybackContextId(targetContextId);
        if (!targetContextId?.startsWith("radio:")) {
          radioSeedTrackRef.current = null;
          radioSeenTracksRef.current = [];
        }
      }
      if (
        normalizedTrack.coverUrl &&
        !normalizedTrack.coverUrl.startsWith("data:") &&
        !normalizedTrack.coverUrl.startsWith("blob:")
      ) {
        if (normalizedTrack.coverUrl && !getDataSaverEnabled()) {
        void prefetchCover(resolveMediaUrl(normalizedTrack.coverUrl)).catch(() => false);
      }
      }

      void claimThisDevice({
        track: normalizedTrack,
        trackId: normalizedTrack.id,
        isPlaying: resolvedAutoPlay,
        currentTime: startSec,
        duration: normalizedTrack.durationSec || 0,
        volume: volumeRef.current,
        repeat: repeatRef.current,
        shuffle: shuffleRef.current,
      });

      const audio = getSingletonAudio();
      if (!audio) return;

      // Guarantee auth token is hydrated in memory before resolveMediaUrl attaches ?token= to external stream URLs
      try {
        await getApiTokenAsync();
      } catch {}
      if (isStalePlay()) return;

      // Resolve audio source URL and offline cover if downloaded
      let audioSource = resolveMediaUrl(normalizedTrack.audioUrl);
      let trackToPlay = normalizedTrack;

      const isExternal = isExternalTrack(trackToPlay);

      if (isExternal && !isDownloaded) {
        const isNativePlayer = isNativeAudioAvailable();
        const useDirectMobileEngine = isNativePlayer && isYouTubeDirectAvailable();
        const existingYtId = extractYouTubeIdClient(trackToPlay.pageUrl || trackToPlay.audioUrl || trackToPlay.id);
        const hasDirectCdnAudio = Boolean(
          trackToPlay.audioUrl &&
          (trackToPlay.audioUrl.includes("googlevideo.com") ||
            trackToPlay.audioUrl.includes("sndcdn.com") ||
            trackToPlay.audioUrl.includes("soundcloud.cloud") ||
            (/\.(?:mp3|m4a|aac|flac)(?:$|\?)/i.test(trackToPlay.audioUrl) &&
              /^https?:\/\//i.test(trackToPlay.audioUrl) &&
              !trackToPlay.audioUrl.includes("/api/stream/external"))),
        );
        const needsSpotifyResolution =
          !useDirectMobileEngine &&
          (trackToPlay.source === "spotify" || trackToPlay.source === "apple" || trackToPlay.source === "deezer") &&
          !existingYtId &&
          !hasDirectCdnAudio;
        if (needsSpotifyResolution) {
          try {
            trackToPlay = await resolveSpotifyTrackStream(trackToPlay);
          } catch {}
          if (isStalePlay()) return;
          if (trackToPlay.coverUrl && trackToPlay.coverUrl !== normalizedTrack.coverUrl) {
            currentTrackRef.current = trackToPlay;
            setCurrentTrack(trackToPlay);
          }
        }
        const canonical = extractCanonicalExternalUrl(trackToPlay.pageUrl || trackToPlay.audioUrl, trackToPlay.id);
        const { title: cleanTitle, artist: cleanArtist } = extractCleanTitleAndArtist(trackToPlay.title, trackToPlay.artistName);
        const trackTitleParam = cleanTitle || trackToPlay.title || "";
        const trackArtistParam = cleanArtist || trackToPlay.artistName || "";
        const rawResolved = trackToPlay.audioUrl && !trackToPlay.audioUrl.includes("fallback-preview.mp3")
          ? trackToPlay.audioUrl
          : `/api/stream/external?url=${encodeURIComponent(canonical || trackToPlay.id)}&id=${encodeURIComponent(trackToPlay.id)}&title=${encodeURIComponent(trackTitleParam)}&artist=${encodeURIComponent(trackArtistParam)}${isNativePlayer ? "" : "&fastStart=true"}&appVersion=${encodeURIComponent(APP_VERSION)}`;
        let resolvedAudio = rawResolved;
        if (resolvedAudio.includes("/api/stream/external")) {
          if (isNativePlayer) {
            resolvedAudio = stripFastStartParam(resolvedAudio);
          } else if (!resolvedAudio.includes("fastStart=")) {
            resolvedAudio = `${resolvedAudio}${resolvedAudio.includes("?") ? "&" : "?"}fastStart=true`;
          }
          if (!resolvedAudio.includes("title=") && trackTitleParam) {
            resolvedAudio = `${resolvedAudio}&title=${encodeURIComponent(trackTitleParam)}`;
          }
          if (!resolvedAudio.includes("artist=") && trackArtistParam) {
            resolvedAudio = `${resolvedAudio}&artist=${encodeURIComponent(trackArtistParam)}`;
          }
          if (!resolvedAudio.includes("appVersion=")) {
            resolvedAudio = `${resolvedAudio}&appVersion=${encodeURIComponent(APP_VERSION)}`;
          }
        }

        let directAudioSource: string | null = hasDirectCdnAudio ? trackToPlay.audioUrl : null;
        let directStreamMeta: { userAgent?: string; mimeType?: string; protocol?: string } | null = null;
        const cachedVerifiedStream = !directAudioSource ? getVerifiedPlayableStream(trackToPlay.id) : null;
        if (cachedVerifiedStream?.url) {
          directAudioSource = cachedVerifiedStream.url;
          directStreamMeta = {
            userAgent: cachedVerifiedStream.userAgent,
            mimeType: cachedVerifiedStream.mimeType,
            protocol: cachedVerifiedStream.protocol,
          };
          if (
            cachedVerifiedStream.durationSec &&
            (!trackToPlay.durationSec || trackToPlay.durationSec === 210)
          ) {
            trackToPlay = { ...trackToPlay, durationSec: cachedVerifiedStream.durationSec };
          }
        }
        if (!directAudioSource && useDirectMobileEngine) {
          let mirrorAlreadyAttempted = false;
          const ytId = extractYouTubeIdClient(canonical || trackToPlay.audioUrl || trackToPlay.id);
          const fastAllowed = hasGlobalSearchPrivilege(userRef.current);
          let directAllowed = fastAllowed || hasPersistedGlobalAccess();
          if (directAllowed) {
            void verifyGlobalSearchAccessFromServer(() => api.me()).catch(() => {});
          }
          if (ytId) {
            const hasMirrorQuery = Boolean(
              trackToPlay.title &&
                trackToPlay.artistName &&
                trackToPlay.title !== "External Track" &&
                !/^(?:spotify|spotify\s*artist|apple|apple\s*music|artist|youtube|soundcloud|deezer)$/i.test(
                  trackToPlay.artistName.trim(),
                ),
            );
            try {
              const ytResolvePromise = resolveYouTubeStreamDirect(ytId).catch(() => null);
              const mirrorHeadStartPromise =
                hasMirrorQuery && directAllowed
                  ? resolveDirectMirrorOnDevice(trackToPlay, ytId).catch(() => null)
                  : Promise.resolve(null);
              if (hasMirrorQuery && directAllowed) {
                mirrorAlreadyAttempted = true;
              }

              const ytOrMirrorWinnerPromise = new Promise<
                | { kind: "yt"; stream: NonNullable<Awaited<ReturnType<typeof resolveYouTubeStreamDirect>>> }
                | { kind: "mirror"; mirror: NonNullable<Awaited<ReturnType<typeof resolveDirectMirrorOnDevice>>> }
                | null
              >((resolve) => {
                let settled = false;
                let ytDone = false;
                let mirrorDone = !(hasMirrorQuery && directAllowed);
                let mirrorResult: Awaited<ReturnType<typeof resolveDirectMirrorOnDevice>> = null;
                let preferWindowElapsed = false;

                const finishRace = (
                  val:
                    | { kind: "yt"; stream: NonNullable<Awaited<ReturnType<typeof resolveYouTubeStreamDirect>>> }
                    | { kind: "mirror"; mirror: NonNullable<Awaited<ReturnType<typeof resolveDirectMirrorOnDevice>>> }
                    | null,
                ) => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(preferTimer);
                  resolve(val);
                };

                const preferTimer = setTimeout(() => {
                  preferWindowElapsed = true;
                  if (!settled && mirrorDone && mirrorResult?.url) {
                    finishRace({ kind: "mirror", mirror: mirrorResult });
                  }
                }, 850);

                void ytResolvePromise.then((res) => {
                  ytDone = true;
                  if (settled) return;
                  if (res?.url) {
                    finishRace({ kind: "yt", stream: res });
                    return;
                  }
                  if (mirrorDone) {
                    finishRace(mirrorResult?.url ? { kind: "mirror", mirror: mirrorResult } : null);
                  }
                });

                void mirrorHeadStartPromise.then((mir) => {
                  mirrorDone = true;
                  mirrorResult = mir;
                  if (settled) return;
                  if (mir?.url && (ytDone || preferWindowElapsed)) {
                    finishRace({ kind: "mirror", mirror: mir });
                    return;
                  }
                  if (ytDone && !mir?.url) {
                    finishRace(null);
                  }
                });
              });

              const [allowed, winner] = directAllowed
                ? [true, await ytOrMirrorWinnerPromise]
                : await Promise.all([
                    verifyGlobalSearchAccessFromServer(() => api.me()),
                    ytOrMirrorWinnerPromise,
                  ]);
              directAllowed = Boolean(allowed);
              if (isStalePlay()) return;
              if (allowed && winner?.kind === "yt") {
                const directYt = winner.stream;
                directAudioSource = directYt.url;
                directStreamMeta = {
                  userAgent: directYt.userAgent,
                  mimeType: directYt.mimeType,
                };
                if (directYt.durationSec > 0 && (!trackToPlay.durationSec || trackToPlay.durationSec === 210)) {
                  trackToPlay = { ...trackToPlay, durationSec: directYt.durationSec };
                }
              } else if (allowed && winner?.kind === "mirror") {
                const mir = winner.mirror;
                directAudioSource = mir.url;
                directStreamMeta = {
                  userAgent: mir.userAgent,
                  mimeType: mir.mimeType,
                  protocol: mir.protocol,
                };
                trackToPlay = {
                  ...trackToPlay,
                  source: mir.source,
                  pageUrl: mir.pageUrl || trackToPlay.pageUrl,
                  durationSec:
                    mir.durationSec && (!trackToPlay.durationSec || trackToPlay.durationSec === 210)
                      ? mir.durationSec
                      : trackToPlay.durationSec,
                };
              }
            } catch {}
            if (isStalePlay()) return;
          } else if (
            canonical &&
            (canonical.includes("soundcloud.com/") || canonical.includes("api.soundcloud.com/tracks/"))
          ) {
            try {
              const [allowed, directSc] = directAllowed
                ? [true, await resolveSoundCloudStreamDirect(canonical)]
                : await Promise.all([
                    verifyGlobalSearchAccessFromServer(() => api.me()),
                    resolveSoundCloudStreamDirect(canonical),
                  ]);
              directAllowed = Boolean(allowed);
              if (isStalePlay()) return;
              if (allowed && directSc?.url) {
                directAudioSource = directSc.url;
                directStreamMeta = {
                  userAgent: directSc.userAgent,
                  mimeType: directSc.mimeType,
                  protocol: directSc.protocol,
                };
                if (directSc.durationSec > 0 && (!trackToPlay.durationSec || trackToPlay.durationSec === 210)) {
                  trackToPlay = { ...trackToPlay, durationSec: directSc.durationSec };
                }
              }
            } catch {}
            if (isStalePlay()) return;
          } else if (trackToPlay.source === "direct" && canonical && /^https?:\/\//i.test(canonical)) {
            try {
              const [allowed, portalAudio] = directAllowed
                ? [true, await resolveDirectPortalAudio(canonical)]
                : await Promise.all([
                    verifyGlobalSearchAccessFromServer(() => api.me()),
                    resolveDirectPortalAudio(canonical),
                  ]);
              directAllowed = Boolean(allowed);
              if (isStalePlay()) return;
              if (allowed && portalAudio) {
                directAudioSource = portalAudio;
              }
            } catch {}
            if (isStalePlay()) return;
          }

          const isExplicitSoundCloudUrl = Boolean(
            canonical && (canonical.includes("soundcloud.com/") || canonical.includes("api.soundcloud.com/tracks/")),
          );
          const isExplicitPortalUrl = Boolean(trackToPlay.source === "direct" && canonical && /^https?:\/\//i.test(canonical));
          const isExplicitDirectUrl =
            Boolean(ytId) || isExplicitSoundCloudUrl || isExplicitPortalUrl || Boolean(directAudioSource);

          const isGenericTrackMeta =
            !trackToPlay.title ||
            trackToPlay.title === "External Track" ||
            trackToPlay.title === "Spotify Stream" ||
            trackToPlay.title === "Spotify Track" ||
            trackToPlay.title.startsWith("Track ") ||
            trackToPlay.title.startsWith("ext-spotify-") ||
            trackToPlay.title.startsWith("spotify-") ||
            !trackToPlay.artistName ||
            /^(?:spotify|spotify\s*artist|apple|apple\s*music|artist|youtube|soundcloud|deezer)$/i.test(
              trackToPlay.artistName.trim(),
            );

          if (
            !directAudioSource &&
            !isExplicitDirectUrl &&
            (trackToPlay.source === "spotify" || trackToPlay.source === "apple" || trackToPlay.source === "deezer")
          ) {
            if (!directAllowed && isGenericTrackMeta) {
              directAllowed = await verifyGlobalSearchAccessFromServer(() => api.me()).catch(() => false);
            }
            if (isStalePlay()) return;
            if (directAllowed || !isGenericTrackMeta) {
              // 1. If metadata is generic (e.g. raw Spotify link), hydrate title/artist first so mirror search has real tokens.
              if (isGenericTrackMeta) {
                try {
                  const hydrated = await Promise.race([
                    resolveSpotifyTrackStream(trackToPlay),
                    new Promise<Track | null>((resolve) => setTimeout(() => resolve(null), 4000)),
                  ]);
                  if (isStalePlay()) return;
                  if (hydrated) {
                    trackToPlay = hydrated;
                  }
                } catch {}
              }

              // 2. Race on-device mirror engine FIRST (YouTube + SoundCloud + Direct Portals, Monochrome verified backup).
              // When directAllowed is not yet confirmed locally, verify server access in parallel instead of blocking sequentially.
              try {
                mirrorAlreadyAttempted = true;
                const [allowedNow, mirror] = directAllowed
                  ? [true, await resolveDirectMirrorOnDevice(trackToPlay, null)]
                  : await Promise.all([
                      verifyGlobalSearchAccessFromServer(() => api.me()).catch(() => false),
                      resolveDirectMirrorOnDevice(trackToPlay, null),
                    ]);
                directAllowed = Boolean(allowedNow);
                if (isStalePlay()) return;
                if (directAllowed && mirror?.url) {
                  directAudioSource = mirror.url;
                  directStreamMeta = {
                    userAgent: mirror.userAgent,
                    mimeType: mirror.mimeType,
                    protocol: mirror.protocol,
                  };
                  trackToPlay = {
                    ...trackToPlay,
                    source: mirror.source,
                    pageUrl: mirror.pageUrl || trackToPlay.pageUrl,
                    durationSec:
                      mirror.durationSec && (!trackToPlay.durationSec || trackToPlay.durationSec === 210)
                        ? mirror.durationSec
                        : trackToPlay.durationSec,
                  };
                }
              } catch {}
              if (isStalePlay()) return;

              // 3. Only if on-device mirror returned null, try resolveSpotifyTrackStream (4000ms budget).
              if (!directAudioSource && !isGenericTrackMeta) {
                try {
                  const spotifyResolved = await Promise.race([
                    resolveSpotifyTrackStream(trackToPlay),
                    new Promise<Track | null>((resolve) => setTimeout(() => resolve(null), 7000)),
                  ]);
                  if (isStalePlay()) return;
                  if (spotifyResolved) {
                    trackToPlay = spotifyResolved;
                    const spUrl = spotifyResolved.audioUrl || spotifyResolved.pageUrl || "";
                    const spYtId = extractYouTubeIdClient(spUrl);
                    if (spYtId) {
                      const directYt = await resolveYouTubeStreamDirect(spYtId).catch(() => null);
                      if (isStalePlay()) return;
                      if (directYt?.url) {
                        directAudioSource = directYt.url;
                        directStreamMeta = { userAgent: directYt.userAgent, mimeType: directYt.mimeType };
                      }
                    } else if (spUrl.includes("soundcloud.com/") || spUrl.includes("api.soundcloud.com/tracks/")) {
                      const directSc = await resolveSoundCloudStreamDirect(spUrl).catch(() => null);
                      if (isStalePlay()) return;
                      if (directSc?.url) {
                        directAudioSource = directSc.url;
                        directStreamMeta = {
                          userAgent: directSc.userAgent,
                          mimeType: directSc.mimeType,
                          protocol: directSc.protocol,
                        };
                      }
                    } else if (
                      spotifyResolved.audioUrl &&
                      /^https?:\/\//i.test(spotifyResolved.audioUrl) &&
                      !spotifyResolved.audioUrl.includes("/api/stream/external") &&
                      !spotifyResolved.audioUrl.includes("fallback-preview.mp3")
                    ) {
                      directAudioSource = spotifyResolved.audioUrl;
                    }
                  }
                } catch {}
                if (isStalePlay()) return;
              }
            }
          }

          if (!directAudioSource && !mirrorAlreadyAttempted) {
            try {
              if (!directAllowed) {
                directAllowed = await verifyGlobalSearchAccessFromServer(() => api.me());
              }
              if (isStalePlay()) return;
              if (directAllowed) {
                mirrorAlreadyAttempted = true;
                const mirror = await resolveDirectMirrorOnDevice(trackToPlay, ytId);
                if (isStalePlay()) return;
                if (mirror?.url) {
                  directAudioSource = mirror.url;
                  directStreamMeta = {
                    userAgent: mirror.userAgent,
                    mimeType: mirror.mimeType,
                    protocol: mirror.protocol,
                  };
                  trackToPlay = {
                    ...trackToPlay,
                    source: mirror.source,
                    pageUrl: mirror.pageUrl || trackToPlay.pageUrl,
                    durationSec:
                      mirror.durationSec && (!trackToPlay.durationSec || trackToPlay.durationSec === 210)
                        ? mirror.durationSec
                        : trackToPlay.durationSec,
                  };
                }
              }
            } catch {}
          }

          if (!directAudioSource && directAllowed) {
            // Only use server-side refresh when native on-device direct engine is unavailable
            if (!useDirectMobileEngine) {
              try {
                const exactRefreshed = await api
                  .refreshStreamUrl(
                    trackToPlay.id,
                    canonical || trackToPlay.pageUrl || trackToPlay.id,
                    trackTitleParam,
                    trackArtistParam,
                  )
                  .catch(() => null);
                if (isStalePlay()) return;
                if (exactRefreshed?.ok && (exactRefreshed.streamUrl || exactRefreshed.audioUrl)) {
                  const candidateDirect =
                    exactRefreshed.streamUrl && !exactRefreshed.streamUrl.includes("googlevideo.com")
                      ? exactRefreshed.streamUrl
                      : resolveMediaUrl(exactRefreshed.audioUrl || exactRefreshed.streamUrl || "");
                  if (candidateDirect && (candidateDirect.startsWith("http://") || candidateDirect.startsWith("https://"))) {
                    directAudioSource = stripFastStartParam(candidateDirect);
                  }
                }
              } catch {}
            }
            if (!directAudioSource && ytId && !mirrorAlreadyAttempted) {
              try {
                mirrorAlreadyAttempted = true;
                const ytMirror = await resolveDirectMirrorOnDevice(trackToPlay, ytId);
                if (isStalePlay()) return;
                if (ytMirror?.url) {
                  directAudioSource = ytMirror.url;
                  directStreamMeta = {
                    userAgent: ytMirror.userAgent,
                    mimeType: ytMirror.mimeType,
                    protocol: ytMirror.protocol,
                  };
                  trackToPlay = {
                    ...trackToPlay,
                    source: ytMirror.source,
                    pageUrl: ytMirror.pageUrl || trackToPlay.pageUrl,
                    durationSec:
                      ytMirror.durationSec && (!trackToPlay.durationSec || trackToPlay.durationSec === 210)
                        ? ytMirror.durationSec
                        : trackToPlay.durationSec,
                  };
                }
              } catch {}
            }
          }

          if (!directAudioSource && directAllowed && !useDirectMobileEngine) {
            const serverFallbackUrl = stripFastStartParam(resolveMediaUrl(resolvedAudio));
            if (
              serverFallbackUrl &&
              (serverFallbackUrl.startsWith("http://") || serverFallbackUrl.startsWith("https://"))
            ) {
              directAudioSource = serverFallbackUrl;
            }
          }

          if (!directAudioSource) {
            if (nativeAudioActiveRef.current) {
              void nativeAudioPause().catch(() => {});
            }
            const ytAuth = directAllowed ? await getYouTubeAuthStatus().catch(() => ({ signedIn: false, botBlocked: false })) : { signedIn: false, botBlocked: false };
            if (isStalePlay()) return;
            setIsPlaying(false);
            isPlayingRef.current = false;
            setIsBuffering(false);
            isBufferingRef.current = false;
            noticeTypeRef.current = "stream";
            const isOfflineNow = typeof navigator !== "undefined" && navigator.onLine === false;
            const recentFailure = getRecentExternalFailure(trackToPlay.id) || getRecentExternalFailure();
            const failureKind = !directAllowed
              ? null
              : isOfflineNow
                ? "offline"
                : ytAuth.botBlocked && !ytAuth.signedIn
                  ? "bot_blocked"
                  : recentFailure?.kind === "vpn_required"
                    ? "vpn_required"
                    : "unavailable";
            setOfflineNotice(
              !directAllowed
                ? lang === "fa"
                  ? "دسترسی به بخش پخش جهانی نیازمند تایید مدیر است."
                  : "Global playback access requires admin approval"
                : formatExternalPlaybackErrorMessage(
                    failureKind || "unavailable",
                    lang,
                    getPlatformDisplayName(trackToPlay.source, lang),
                  ),
            );
            broadcastLeaderState();
            return;
          }
        }
        if (directAudioSource) {
          const verifiedPayload = {
            url: directAudioSource,
            userAgent: directStreamMeta?.userAgent,
            mimeType: directStreamMeta?.mimeType,
            protocol: directStreamMeta?.protocol,
            source: trackToPlay.source,
            pageUrl: canonical || trackToPlay.pageUrl,
            durationSec: trackToPlay.durationSec,
          };
          rememberVerifiedPlayableStream(trackToPlay.id, verifiedPayload);
          if (normalizedTrack.id !== trackToPlay.id) {
            rememberVerifiedPlayableStream(normalizedTrack.id, verifiedPayload);
          }
        }

        trackToPlay = {
          ...trackToPlay,
          pageUrl: canonical || trackToPlay.pageUrl,
          audioUrl:
            useDirectMobileEngine && resolvedAudio.includes("/api/stream/external")
              ? ""
              : resolvedAudio,
        };
        if (currentTrackRef.current?.id === trackToPlay.id) {
          currentTrackRef.current = trackToPlay;
          setCurrentTrack(trackToPlay);
        }
        audioSource = directAudioSource || resolveMediaUrl(resolvedAudio);
        externalTracksCache.set(trackToPlay.id, trackToPlay);
        setQueue((prevQueue) => {
          const nextQ = prevQueue.map((t) => (t.id === trackToPlay.id ? trackToPlay : t));
          queueRef.current = nextQ;
          return nextQ;
        });

        // Let the current decoder start before preparing upcoming streams (skipped in Data Saver mode).
        if (isNativePlayer && isYouTubeDirectAvailable() && !getDataSaverEnabled()) {
          const trackId = trackToPlay.id;
          const request = playRequestIdRef.current;
          const prepareNext = (offset: number) => {
            if (playRequestIdRef.current !== request || currentTrackRef.current?.id !== trackId ||
                !isPlayingRef.current || userPausedIntentRef.current) return;
            const currQ = queueRef.current;
            const idx = currQ.findIndex(t => t.id === trackId);
            const nextTrack = idx >= 0 && idx + offset < currQ.length ? currQ[idx + offset] : null;
            if (nextTrack && isExternalTrack(nextTrack)) {
              const nextCanonical = extractCanonicalExternalUrl(nextTrack.pageUrl || nextTrack.audioUrl, nextTrack.id);
              const nextYtId = extractYouTubeIdClient(nextCanonical || nextTrack.audioUrl || nextTrack.id);
              if (nextYtId) {
                void prefetchExternalStreamDirect({ videoId: nextYtId });
              } else if (
                nextCanonical &&
                (nextCanonical.includes("soundcloud.com/") || nextCanonical.includes("api.soundcloud.com/tracks/"))
              ) {
                void prefetchExternalStreamDirect({ soundcloudUrl: nextCanonical });
              } else if (nextTrack.source === "spotify" || nextTrack.source === "apple" || nextTrack.source === "deezer") {
                if (!getVerifiedPlayableStream(nextTrack.id)) {
                  void resolveDirectMirrorOnDevice(nextTrack)
                    .then((m) => {
                      if (m?.url) {
                        rememberVerifiedPlayableStream(nextTrack.id, {
                          url: m.url,
                          userAgent: m.userAgent,
                          mimeType: m.mimeType,
                          protocol: m.protocol,
                          source: m.source,
                          pageUrl: m.pageUrl || nextTrack.pageUrl,
                          durationSec: m.durationSec || nextTrack.durationSec,
                        });
                        syncNativeQueueSnapshotRef.current(
                          queueRef.current,
                          currentTrackRef.current,
                          shuffleRef.current,
                          repeatRef.current,
                        );
                        if (m.url.includes("tracks.monochrome.st/track/")) {
                          void prefetchExternalStreamDirect({ monochromeUrl: m.url });
                        }
                      }
                    })
                    .catch(() => {});
                }
              }
            }
          };
          window.setTimeout(() => prepareNext(1), 2500);
          window.setTimeout(() => prepareNext(2), 7500);
        }
      }

      if (normalizedTrack.coverUrl && !normalizedTrack.coverUrl.startsWith("blob:")) {
        originalCoverUrlsRef.current[normalizedTrack.id] = normalizedTrack.coverUrl;
      }

      if (isDownloaded) {
        try {
          const [blobUrlRaw, coverBlobUrl] = await Promise.all([
            matchedDownloadedId ? getDownloadedTrackBlobUrl(offlineStorageId) : Promise.resolve(null),
            matchedDownloadedId ? getDownloadedCoverBlobUrl(offlineStorageId) : Promise.resolve(null),
          ]);
          if (isStalePlay()) return;
          let resolvedBlobUrl = blobUrlRaw;
          let directRec: Awaited<ReturnType<typeof getDownloadedTrack>> = null;
          if (!resolvedBlobUrl && matchedDownloadedId) {
            directRec = await getDownloadedTrack(offlineStorageId).catch(() => null);
            if (isStalePlay()) return;
            if (directRec?.audioBlob && directRec.audioBlob.size > 0 && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
              resolvedBlobUrl = URL.createObjectURL(directRec.audioBlob);
            }
          }
          let nativeFileUri = localDeviceUri;
          if (!nativeFileUri && isNativeAudioAvailable() && matchedDownloadedId) {
            if (!directRec) {
              directRec = await getDownloadedTrack(offlineStorageId).catch(() => null);
              if (isStalePlay()) return;
            }
            if (
              directRec?.track?.audioUrl &&
              (directRec.track.audioUrl.startsWith("file://") || directRec.track.audioUrl.startsWith("content://"))
            ) {
              nativeFileUri = directRec.track.audioUrl;
            }
            if (!nativeFileUri && directRec?.audioBlob && directRec.audioBlob.size > 0) {
              const exported = await exportTrackToDeviceStorage(
                trackToPlay,
                directRec.audioBlob,
                directRec.coverBlob,
              ).catch(() => null);
              if (isStalePlay()) return;
              const exportedUri = exported?.privateUri || exported?.uri;
              if (exportedUri) {
                nativeFileUri = exportedUri;
                registerDeviceLocalAudioFile({
                  uri: exportedUri,
                  fileName: `${trackToPlay.artistName || "Soundify"} - ${trackToPlay.title || trackToPlay.id}.mp3`,
                  title: trackToPlay.title || trackToPlay.id,
                  artist: trackToPlay.artistName || "Soundify",
                  trackId: offlineStorageId,
                  durationSec: trackToPlay.durationSec || 0,
                  sizeBytes: directRec.audioBlob.size,
                });
              }
            }
          }
          if (nativeFileUri && isNativeAudioAvailable()) {
            audioSource = nativeFileUri;
          } else if (resolvedBlobUrl) {
            audioSource = resolvedBlobUrl;
          } else if (localDeviceUri) {
            audioSource = localDeviceUri;
          } else if (audioSource.startsWith("http://") || audioSource.startsWith("https://") || audioSource.startsWith("/")) {
            // Do NOT silently fall back to server streaming if track is locally downloaded; force offline source resolution
            audioSource = "";
          }
          if (coverBlobUrl) {
            trackToPlay = { ...trackToPlay, coverUrl: coverBlobUrl };
          } else {
            const rawLocalCoverUri = resolveLocalDeviceCoverUri(normalizedTrack);
            // Android WebView blocks file:// in <img>; prefer renderable URIs or native base64 dataUrl.
            const safeLocalCoverUri =
              rawLocalCoverUri && !rawLocalCoverUri.startsWith("file://") ? rawLocalCoverUri : null;
            const fallbackCover =
              safeLocalCoverUri ||
              (await getLocalDeviceCoverDataUrl({
                trackId: offlineStorageId,
                audioUri: nativeFileUri || undefined,
                coverUri:
                  normalizedTrack.coverUrl && normalizedTrack.coverUrl.startsWith("content://")
                    ? normalizedTrack.coverUrl
                    : undefined,
              }));
            if (isStalePlay()) return;
            if (fallbackCover) {
              trackToPlay = { ...trackToPlay, coverUrl: fallbackCover };
            }
          }
        } catch {}

        const isDeviceOffline = typeof navigator !== "undefined" && navigator.onLine === false;
        const hasLocalAudio =
          audioSource.startsWith("blob:") ||
          audioSource.startsWith("content://") ||
          audioSource.startsWith("file://");
        if (isDeviceOffline && !hasLocalAudio) {
          setOfflineNotice(
            t
              ? t("downloadFailed")
              : "خطا در بارگذاری فایل صوتی ذخیره‌شده برای پخش آفلاین",
          );
          setIsPlaying(false);
          isPlayingRef.current = false;
          broadcastLeaderState();
          return;
        }
      }

      const getResolvedSourceUrl = (src: string) => {
        try {
          return new URL(src, window.location.href).href;
        } catch {
          return src;
        }
      };

      if (isStalePlay()) return;

      const isLocalNativeStream =
        Boolean(audioSource) &&
        (audioSource.startsWith("content://") || audioSource.startsWith("file://"));
      const willUseNativeStream =
        isNativeAudioAvailable() &&
        Boolean(audioSource) &&
        ((!isDownloaded && (audioSource.startsWith("http://") || audioSource.startsWith("https://"))) ||
          isLocalNativeStream);

      if (!isTrackChanging) {
        if (!willUseNativeStream) {
          const absSrc = getResolvedSourceUrl(audioSource);
          if (audio.src !== absSrc && audio.src !== audioSource) {
            const prevTime = audio.currentTime;
            isSettingSourceRef.current = true;
            audio.src = audioSource;
            if (startSec > 0) {
              try { audio.currentTime = startSec; } catch {}
            } else if (prevTime > 0) {
              try { audio.currentTime = prevTime; } catch {}
            }
          }
        }
        if (trackToPlay.coverUrl !== currentTrackRef.current?.coverUrl) {
          currentTrackRef.current = trackToPlay;
          setCurrentTrack(trackToPlay);
        }
        if (needsSmartMetadataRepair(trackToPlay)) {
          const repairTargetId = trackToPlay.id;
          const repairSourceTrack = trackToPlay;
          const repairedOfflineId = offlineStorageId || repairTargetId;
          void resolveSmartTrackMetadata(repairSourceTrack).then((repaired) => {
            if (
              repaired.title === repairSourceTrack.title &&
              repaired.artistName === repairSourceTrack.artistName &&
              repaired.coverUrl === repairSourceTrack.coverUrl
            ) {
              return;
            }
            if (currentTrackRef.current?.id === repairTargetId) {
              const mergedCurrent: Track = {
                ...currentTrackRef.current,
                title: repaired.title,
                titleFa: repaired.titleFa || repaired.title,
                artistName: repaired.artistName,
                artistNameFa: repaired.artistNameFa || repaired.artistName,
                coverUrl: repaired.coverUrl || currentTrackRef.current.coverUrl,
                pageUrl: repaired.pageUrl || currentTrackRef.current.pageUrl,
              };
              currentTrackRef.current = mergedCurrent;
              setCurrentTrack(mergedCurrent);
            }
            setQueue((prevQueue) => {
              const nextQ = prevQueue.map((qItem) =>
                qItem.id === repairTargetId
                  ? {
                      ...qItem,
                      title: repaired.title,
                      titleFa: repaired.titleFa || repaired.title,
                      artistName: repaired.artistName,
                      artistNameFa: repaired.artistNameFa || repaired.artistName,
                      coverUrl: repaired.coverUrl || qItem.coverUrl,
                      pageUrl: repaired.pageUrl || qItem.pageUrl,
                    }
                  : qItem,
              );
              queueRef.current = nextQ;
              return nextQ;
            });
            if (isDownloaded) {
              void updateDownloadedTrackMetadata(repairedOfflineId, {
                title: repaired.title,
                titleFa: repaired.titleFa || repaired.title,
                artistName: repaired.artistName,
                artistNameFa: repaired.artistNameFa || repaired.artistName,
                coverUrl: repaired.coverUrl || repairSourceTrack.coverUrl,
                pageUrl: repaired.pageUrl || repairSourceTrack.pageUrl,
              }).catch(() => false);
            }
          }).catch(() => {});
        }
        if (lyricsRef.current.length === 0) {
          void loadLyricsForTrack(track.id, false);
        }
        if (resolvedAutoPlay) {
          if (!willUseNativeStream && !nativeAudioActiveRef.current) {
            initAudioGraph();
            if (audioCtxRef.current?.state === "suspended") {
              void audioCtxRef.current.resume();
            }
          }
          if (
            nativeAudioActiveRef.current &&
            nativeLoadedTrackIdRef.current === trackToPlay.id &&
            Boolean(lastNativeStreamUrlRef.current) &&
            (!isDownloaded || isLocalNativeStream) &&
            (typeof startTime !== "number" || startTime === 0) &&
            !isPlayingRef.current
          ) {
            userPausedIntentRef.current = false;
            setIsPlaying(true);
            isPlayingRef.current = true;
            await nativeAudioPlay();
            return;
          }
          const needsAttempt = nativeAudioActiveRef.current
            ? !isPlayingRef.current || isBufferingRef.current
            : audio.paused || audio.readyState < 2 || isBufferingRef.current || Boolean(audio.error);
          if (needsAttempt) {
            if (isStalePlay()) return;
            await attemptPlayWithRetry(audio, trackToPlay, isDownloaded, audioSource, startSec, false, myPlaySeq);
          } else if (typeof startTime === "number" && startTime >= 0) {
            if (nativeAudioActiveRef.current) {
              void nativeAudioSeek(startSec);
            } else {
              try {
                audio.currentTime = startSec;
              } catch {}
            }
            currentTimeRef.current = startSec;
            setCurrentTime(startSec);
          }
        } else if (!audio.paused || nativeAudioActiveRef.current) {
          userPausedIntentRef.current = true;
          playRequestIdRef.current += 1;
          clearPreservedPlaybackIntent();
          isSettingSourceRef.current = false;
          isRetryingPlayRef.current = false;
          if (nativeAudioActiveRef.current) {
            void nativeAudioPause();
          }
          if (!audio.paused) {
            audio.pause();
          }
          setIsPlaying(false);
          isPlayingRef.current = false;
          setIsBuffering(false);
          isBufferingRef.current = false;
          broadcastLeaderState();
          broadcastCurrentState();
        }
        return;
      }

      // Track is changing! Immediately reset lyrics & request sequence to avoid showing previous song lyrics
      resetLyricsForTrackSwitch();

      recordedPlayForIdRef.current = null;
      refreshAttemptsRef.current[track.id] = 0;
      refreshAttemptsRef.current[trackToPlay.id] = 0;
      currentTrackRef.current = trackToPlay;
      currentTimeRef.current = startSec;
      lastAdvancingPlaybackPosRef.current = startSec;
      durationRef.current = trackToPlay.durationSec || track.durationSec || 0;
      setCurrentTrack(trackToPlay);
      setCurrentTime(startSec);
      setDuration(trackToPlay.durationSec || track.durationSec || 0);
      lastSavedStateTimeRef.current = startSec;
      savePlayerState(startSec);

      const targetAbsSrc = getResolvedSourceUrl(audioSource);
      if (!willUseNativeStream) {
        if (audio.src !== targetAbsSrc && audio.src !== audioSource) {
          isSettingSourceRef.current = true;
          audio.src = audioSource;
          try { audio.load(); } catch {}
        }
      } else if (!audio.paused) {
        isSettingSourceRef.current = true;
        try { audio.pause(); } catch {}
        isSettingSourceRef.current = false;
      }
      setCurrentlyPlayingTrackId(trackToPlay.id);
      recordPlaybackSessionStep(audio);
      audio.playbackRate = playbackRateRef.current;
      audio.volume = mutedRef.current ? 0 : volumeRef.current;
      if (startSec > 0) {
        if (audio.readyState >= 1) {
          try { audio.currentTime = startSec; } catch {}
        } else {
          const onLoaded = () => {
            try { audio.currentTime = startSec; } catch {}
            audio.removeEventListener("loadedmetadata", onLoaded);
          };
          audio.addEventListener("loadedmetadata", onLoaded);
        }
      }

      if (!willUseNativeStream) {
        initAudioGraph();
        if (audioCtxRef.current?.state === "suspended") {
          void audioCtxRef.current.resume();
        }
      }

      if (!resolvedAutoPlay) {
        userPausedIntentRef.current = true;
        playRequestIdRef.current += 1;
        clearPreservedPlaybackIntent();
        isSettingSourceRef.current = false;
        isRetryingPlayRef.current = false;
        setIsPlaying(false);
        isPlayingRef.current = false;
        broadcastLeaderState();
        broadcastCurrentState();
        void loadLyricsForTrack(track.id, false);
        return;
      }

      if (isStalePlay()) return;
      await attemptPlayWithRetry(audio, trackToPlay, isDownloaded, audioSource, startSec, false, myPlaySeq);
      if (isStalePlay()) return;
      void loadLyricsForTrack(track.id, false);
      } finally {
        if (playRequestIdRef.current === myPlaySeq) {
          inFlightPlayTrackIdRef.current = null;
        }
      }
    },
    [attemptPlayWithRetry, broadcastCurrentState, broadcastLeaderState, claimThisDevice, deviceId, initAudioGraph, lang, loadLyricsForTrack, resetLyricsForTrackSwitch, savePlayerState, sendRemoteCommand, setActiveDeviceId, shouldActAsRemoteController, t],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onNetworkRestored = () => {
      const interrupted = networkInterruptedResumeRef.current;
      const activeCurr = currentTrackRef.current;
      if (
        !interrupted ||
        !activeCurr ||
        interrupted.trackId !== activeCurr.id ||
        userPausedIntentRef.current ||
        isPlayingRef.current ||
        isBufferingRef.current ||
        Date.now() < networkResumeInFlightUntilRef.current
      ) {
        return;
      }
      const resumeAt = Math.max(
        interrupted.sec,
        lastValidProgressRef.current.trackId === activeCurr.id ? lastValidProgressRef.current.sec : 0,
        currentTimeRef.current > 0.5 ? currentTimeRef.current : 0,
      );
      networkInterruptedResumeRef.current = null;
      networkResumeInFlightUntilRef.current = Date.now() + 2500;
      nativeErrorRetryCountRef.current[activeCurr.id] = 0;
      refreshAttemptsRef.current[activeCurr.id] = 0;
      streamFallbackAttemptsRef.current[activeCurr.id] = false;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (
          currentTrackRef.current?.id === activeCurr.id &&
          !userPausedIntentRef.current &&
          !isPlayingRef.current &&
          !isBufferingRef.current
        ) {
          if (isNativeAudioAvailable()) {
            void nativeAudioGetState()
              .then((st) => {
                if (st && st.active && (st.isPlaying || st.isBuffering || (st.trackId && st.trackId !== activeCurr.id))) {
                  hydrateFromNativeAudioStateRef.current?.(st);
                  return;
                }
                if (
                  currentTrackRef.current?.id === activeCurr.id &&
                  !userPausedIntentRef.current &&
                  !isPlayingRef.current &&
                  !isBufferingRef.current
                ) {
                  void playTrack(
                    activeCurr,
                    queueRef.current,
                    resumeAt > 0.5 ? resumeAt : undefined,
                    true,
                    playbackContextIdRef.current,
                  );
                }
              })
              .catch(() => {});
            return;
          }
          void playTrack(
            activeCurr,
            queueRef.current,
            resumeAt > 0.5 ? resumeAt : undefined,
            true,
            playbackContextIdRef.current,
          );
        }
      }, 450);
    };
    window.addEventListener("soundify-network-restored", onNetworkRestored);
    return () => {
      window.removeEventListener("soundify-network-restored", onNetworkRestored);
      if (timer) clearTimeout(timer);
    };
  }, [playTrack]);

  const next = useCallback(
    (fromEnded = false) => {
      if (shouldActAsRemoteController()) {
        void sendRemoteCommand("NEXT");
        return;
      }

      if (!isLeaderRef.current && leaderTabIdRef.current && channelRef.current) {
        channelRef.current.postMessage({
          type: "COMMAND_NEXT",
          fromTabId: getTabId(),
          fromEnded,
        });
        return;
      }

      const curr = currentTrackRef.current;
      const q = queueRef.current;
      if (!curr || q.length === 0) return;
      const audio = getSingletonAudio();
      if (fromEnded && repeatRef.current === "one" && audio) {
        if (nativeAudioActiveRef.current) {
          currentTimeRef.current = 0;
          setCurrentTime(0);
          setIsPlaying(true);
          isPlayingRef.current = true;
          void nativeAudioReplay();
        } else {
          audio.currentTime = 0;
          void audio.play().catch(() => {
            try {
              audio.load();
              void audio.play();
            } catch {}
          });
        }
        broadcastLeaderState();
        return;
      }
      const idx = q.findIndex((t) => t.id === curr.id);
      let nextIdx = idx + 1;

      // When offline, seek next downloaded track in queue to avoid stopping or throwing network errors
      const activeRepeat = repeatRef.current;
      const activeShuffle = shuffleRef.current;
      if (checkIsOffline()) {
        const nextDownloaded = q.find((t, i) => i > idx && Boolean(resolveDownloadedTrackId(t)));
        if (nextDownloaded) {
          playTrack(nextDownloaded, undefined, 0, true, playbackContextIdRef.current);
          return;
        }
        if (activeRepeat === "all" || (!fromEnded && q.some((t) => Boolean(resolveDownloadedTrackId(t))))) {
          const wrapDownloaded = q.find((t) => Boolean(resolveDownloadedTrackId(t)));
          if (wrapDownloaded && wrapDownloaded.id !== curr.id) {
            playTrack(wrapDownloaded, undefined, 0, true, playbackContextIdRef.current);
            return;
          }
          if (wrapDownloaded && wrapDownloaded.id === curr.id && activeRepeat === "all") {
            playTrack(wrapDownloaded, undefined, 0, true, playbackContextIdRef.current);
            return;
          }
        }
        // Graceful stop when offline and no further downloaded tracks exist in queue
        setIsPlaying(false);
        isPlayingRef.current = false;
        broadcastLeaderState();
        return;
      }

      if (activeShuffle && q.length > 1) {
        do {
          nextIdx = Math.floor(Math.random() * q.length);
        } while (nextIdx === idx);
      } else if (nextIdx >= q.length) {
        const activeCtx = playbackContextIdRef.current;
        if (activeCtx?.startsWith("radio:") && !checkIsOffline() && replenishRadioQueueRef.current) {
          const activeTrackId = curr.id;
          void replenishRadioQueueRef.current(true).then((added) => {
            if (playbackContextIdRef.current !== activeCtx) return;
            if (added.length > 0 && currentTrackRef.current?.id === activeTrackId) {
              void playTrack(added[0], undefined, 0, true, activeCtx);
              return;
            }
            if (activeRepeat === "all" || !fromEnded) {
              if (q[0]) void playTrack(q[0], undefined, 0, true, activeCtx);
            } else {
              setIsPlaying(false);
              isPlayingRef.current = false;
              broadcastLeaderState();
            }
          });
          return;
        }
        if (activeRepeat === "all" || !fromEnded) nextIdx = 0;
        else {
          setIsPlaying(false);
          isPlayingRef.current = false;
          broadcastLeaderState();
          return;
        }
      }
      const target = q[nextIdx];
      if (target) {
        if (target.id === curr.id && (activeRepeat === "all" || !fromEnded)) {
          if (nativeAudioActiveRef.current) {
            void nativeAudioSeek(0);
            void nativeAudioPlay();
          } else if (audio) {
            try {
              audio.currentTime = 0;
              void audio.play().catch(() => {});
            } catch {}
          }
          currentTimeRef.current = 0;
          setCurrentTime(0);
          setIsPlaying(true);
          isPlayingRef.current = true;
          broadcastLeaderState();
          return;
        }
        playTrack(target, undefined, 0, true, playbackContextIdRef.current);
      }
    },
    [broadcastLeaderState, getTabId, playTrack, sendRemoteCommand, shouldActAsRemoteController],
  );

  const prev = useCallback((forcePrev = false) => {
    if (shouldActAsRemoteController()) {
      void sendRemoteCommand("PREV");
      return;
    }

    if (!isLeaderRef.current && leaderTabIdRef.current && channelRef.current) {
      channelRef.current.postMessage({
        type: "COMMAND_PREV",
        fromTabId: getTabId(),
      });
      return;
    }

    const audio = getSingletonAudio();
    const curr = currentTrackRef.current;
    const q = queueRef.current;
    if (!curr || q.length === 0) return;
    const currPos = nativeAudioActiveRef.current ? currentTimeRef.current : (audio ? audio.currentTime : 0);
    if (!forcePrev && currPos > 3 && Date.now() - lastPrevReplayAtRef.current > 2_500) {
      lastPrevReplayAtRef.current = Date.now();
      if (nativeAudioActiveRef.current) {
        void nativeAudioSeek(0);
      } else if (audio) {
        audio.currentTime = 0;
      }
      currentTimeRef.current = 0;
      lastValidProgressRef.current = { trackId: curr.id, sec: 0 };
      setCurrentTime(0);
      broadcastLeaderState();
      return;
    }
    lastPrevReplayAtRef.current = 0;
    const idx = q.findIndex((t) => t.id === curr.id);

    // When offline, seek previous downloaded track in queue
    if (checkIsOffline()) {
      const prevDownloaded = [...q].reverse().find((t, i) => {
        const origIdx = q.length - 1 - i;
        return origIdx < idx && Boolean(resolveDownloadedTrackId(t));
      });
      if (prevDownloaded) {
        playTrack(prevDownloaded, undefined, 0, true, playbackContextIdRef.current);
        return;
      }
      const wrapDownloaded = [...q].reverse().find((t) => Boolean(resolveDownloadedTrackId(t)));
      if (wrapDownloaded && wrapDownloaded.id !== curr.id) {
        playTrack(wrapDownloaded, undefined, 0, true, playbackContextIdRef.current);
        return;
      }
      if (audio) {
        audio.currentTime = 0;
        currentTimeRef.current = 0;
        setCurrentTime(0);
        broadcastLeaderState();
      }
      return;
    }

    const prevIdx = idx <= 0 ? q.length - 1 : idx - 1;
    const target = q[prevIdx];
    if (target) playTrack(target, undefined, 0, true, playbackContextIdRef.current);
  }, [broadcastLeaderState, getTabId, playTrack, sendRemoteCommand, shouldActAsRemoteController]);

  const togglePlay = useCallback(async () => {
    if (shouldActAsRemoteController()) {
      const nextPlaying = !isPlayingRef.current;
      remotePlayStateLockUntilRef.current = Date.now() + 2500;
      setIsPlaying(nextPlaying);
      isPlayingRef.current = nextPlaying;
      void sendRemoteCommand(nextPlaying ? "PLAY" : "PAUSE");
      void updateAndroidPlaybackState({
        isPlaying: nextPlaying,
        position: currentTimeRef.current,
        duration: durationRef.current,
        playbackRate: 1,
      });
      return;
    }

    if (!isLeaderRef.current && leaderTabIdRef.current && channelRef.current) {
      channelRef.current.postMessage({
        type: "COMMAND_TOGGLE_PLAY",
        fromTabId: getTabId(),
      });
      setIsPlaying((p) => !p);
      isPlayingRef.current = !isPlayingRef.current;
      return;
    }

    const audio = getSingletonAudio();
    if (!audio) return;
    let curr = currentTrackRef.current;
    if (!curr && queueRef.current.length > 0) {
      playTrack(queueRef.current[0]);
      return;
    }
    if (!curr) return;

    // Ensure audio element has source loaded (e.g. after page refresh)
    const matchedOfflineId = await resolveDownloadedTrackIdAsync(curr);
    const localDeviceUri = resolveLocalDeviceAudioUri(curr);
    const isDownloadedSync = Boolean(matchedOfflineId || localDeviceUri);
    const offlineId = matchedOfflineId || curr.id;

    const hasActiveLoadingOrPlayback =
      isPlayingRef.current ||
      isBufferingRef.current ||
      isRetryingPlayRef.current ||
      Boolean(inFlightPlayTrackIdRef.current) ||
      (!nativeAudioActiveRef.current && !audio.paused);

    if (hasActiveLoadingOrPlayback) {
      pauseActivePlaybackRef.current();
      void updateAndroidPlaybackState({
        isPlaying: false,
        position: currentTimeRef.current,
        duration: durationRef.current,
        playbackRate: playbackRateRef.current || 1,
      });
      return;
    }

    const shouldStartPlaying =
      (nativeAudioActiveRef.current ? !isPlayingRef.current : audio.paused) &&
      !isBufferingRef.current &&
      !isPlayingRef.current &&
      !isRetryingPlayRef.current;
    if (shouldStartPlaying) {
      const interrupted = networkInterruptedResumeRef.current;
      const pauseBufResume = pauseBufferingResumeRef.current;
      const resumeOffset = Math.max(
        interrupted && interrupted.trackId === curr.id ? interrupted.sec : 0,
        pauseBufResume && pauseBufResume.trackId === curr.id ? pauseBufResume.sec : 0,
        lastValidProgressRef.current.trackId === curr.id ? lastValidProgressRef.current.sec : 0,
        currentTimeRef.current || 0,
      );
      if (pauseBufResume && pauseBufResume.trackId === curr.id) {
        pauseBufferingResumeRef.current = null;
      }
      const needsFullTrackStart =
        !isDownloadedSync &&
        (Boolean(interrupted && interrupted.trackId === curr.id) ||
          (isNativeAudioAvailable() && !nativeLoadedTrackIdRef.current) ||
          (!nativeAudioActiveRef.current &&
            (!audio.src || (isExternalTrack(curr) && audio.src.includes("/api/stream/external")))));
      if (needsFullTrackStart) {
        if (interrupted?.trackId === curr.id) {
          networkInterruptedResumeRef.current = null;
          nativeErrorRetryCountRef.current[curr.id] = 0;
          refreshAttemptsRef.current[curr.id] = 0;
          streamFallbackAttemptsRef.current[curr.id] = false;
        }
        void playTrack(
          curr,
          queueRef.current,
          resumeOffset > 0.5 ? resumeOffset : undefined,
          true,
          playbackContextIdRef.current,
        );
        return;
      }
      if ((curr.source === "spotify" || curr.source === "apple" || curr.source === "deezer") && !isDownloadedSync && (!curr.pageUrl || !curr.pageUrl.includes("youtube"))) {
        try {
          const resolved = await resolveSpotifyTrackStream(curr);
          if (resolved) {
            curr = resolved;
            currentTrackRef.current = resolved;
            setCurrentTrack(resolved);
            setQueue((prevQ) => {
              const nextQ = prevQ.map((t) => (t.id === resolved.id ? resolved : t));
              queueRef.current = nextQ;
              return nextQ;
            });
          }
        } catch {}
      }

      if (isDownloadedSync) {
        setOfflineNotice(null);
        setCurrentlyPlayingTrackId(offlineId);
        let cachedBlob = getCachedAudioBlobUrl(offlineId);
        if (!cachedBlob && matchedOfflineId) {
          cachedBlob = await getDownloadedTrackBlobUrl(offlineId);
        }
        if (localDeviceUri && isNativeAudioAvailable()) {
          // Local Music/Soundify or private offline file plays natively on ExoPlayer
        } else if (cachedBlob && audio.src !== cachedBlob) {
          const curT = audio.currentTime;
          isSettingSourceRef.current = true;
          audio.src = cachedBlob;
          if (curT > 0) {
            try {
              audio.currentTime = curT;
            } catch {}
          }
        }
        let cachedCover = getCachedCoverBlobUrl(offlineId);
        if (!cachedCover && matchedOfflineId) {
          cachedCover = await getDownloadedCoverBlobUrl(offlineId);
        }
        if (!cachedCover) {
          const rawLocalCoverUri = resolveLocalDeviceCoverUri(curr);
          const safeLocalCoverUri =
            rawLocalCoverUri && !rawLocalCoverUri.startsWith("file://") ? rawLocalCoverUri : null;
          cachedCover =
            safeLocalCoverUri ||
            (await getLocalDeviceCoverDataUrl({
              trackId: offlineId,
              audioUri: localDeviceUri || undefined,
              coverUri: curr.coverUrl && curr.coverUrl.startsWith("content://") ? curr.coverUrl : undefined,
            }));
        }
        if (cachedCover && curr.coverUrl !== cachedCover) {
          if (curr.coverUrl && !curr.coverUrl.startsWith("blob:")) {
            originalCoverUrlsRef.current[curr.id] = curr.coverUrl;
          }
          const enriched = { ...curr, coverUrl: cachedCover };
          currentTrackRef.current = enriched;
          setCurrentTrack(enriched);
        }
      } else if (nativeAudioActiveRef.current) {
        setCurrentlyPlayingTrackId(curr.id);
      } else {
        setCurrentlyPlayingTrackId(curr.id);
        const targetUrl = resolveMediaUrl(curr.audioUrl);
        const liveSrc = audio.getAttribute("src") || audio.src || "";
        if (targetUrl && (!liveSrc || (!liveSrc.includes(targetUrl) && liveSrc !== targetUrl && !liveSrc.startsWith("blob:")))) {
          isSettingSourceRef.current = true;
          audio.src = targetUrl;
        }
      }

      if (!nativeAudioActiveRef.current) {
        ensureAudioPrepared(curr, resumeOffset);
      }
      if (lyricsRef.current.length === 0) {
        void loadLyricsForTrack(curr.id, false);
      }

      if (!(nativeAudioActiveRef.current && !isDownloadedSync)) {
        initAudioGraph();
        if (audioCtxRef.current?.state === "suspended") {
          void audioCtxRef.current.resume();
        }
      }
      localSessionStartedRef.current = true;
      if (!isThisDeviceActiveRef.current || activeDeviceIdRef.current !== deviceId) {
        isThisDeviceActiveRef.current = true;
        void claimThisDevice({
          track: curr,
          trackId: curr.id,
          isPlaying: true,
          currentTime: nativeAudioActiveRef.current ? currentTimeRef.current : audio.currentTime,
          duration: (nativeAudioActiveRef.current ? durationRef.current : audio.duration) || durationRef.current || curr.durationSec || 0,
          volume: volumeRef.current,
          repeat: repeatRef.current,
          shuffle: shuffleRef.current,
        });
      }
      if (
        nativeAudioActiveRef.current &&
        nativeLoadedTrackIdRef.current === curr.id &&
        Boolean(lastNativeStreamUrlRef.current) &&
        (!isDownloadedSync || Boolean(localDeviceUri))
      ) {
        userPausedIntentRef.current = false;
        const shouldShowResumeBuffering = !isDownloadedSync && isExternalTrack(curr);
        if (shouldShowResumeBuffering) {
          pendingExternalResumeRef.current = {
            trackId: curr.id,
            at: Date.now(),
            startPos: resumeOffset,
          };
          setIsBuffering(true);
          isBufferingRef.current = true;
        }
        setIsPlaying(true);
        isPlayingRef.current = true;
        await nativeAudioPlay(resumeOffset);
      } else if (isDownloadedSync) {
        const offlineResumeSrc =
          localDeviceUri ||
          getCachedAudioBlobUrl(offlineId) ||
          (matchedOfflineId ? await getDownloadedTrackBlobUrl(offlineId).catch(() => null) : null) ||
          (audio.src && audio.src.startsWith("blob:") ? audio.src : undefined);
        await attemptPlayWithRetry(audio, curr, true, offlineResumeSrc, currentTimeRef.current || audio.currentTime || 0);
      } else {
        if (isExternalTrack(curr) && audio.readyState < 3) {
          pendingExternalResumeRef.current = {
            trackId: curr.id,
            at: Date.now(),
            startPos: resumeOffset,
          };
          setIsBuffering(true);
          isBufferingRef.current = true;
        }
        await attemptPlayWithRetry(audio, curr, false);
      }
    } else {
      userPausedIntentRef.current = true;
      pendingExternalResumeRef.current = null;
      const pauseSec = Math.max(
        currentTimeRef.current || 0,
        lastValidProgressRef.current.trackId === curr.id ? lastValidProgressRef.current.sec : 0,
      );
      if ((isBufferingRef.current || isRetryingPlayRef.current || Boolean(inFlightPlayTrackIdRef.current)) && pauseSec > 0.5) {
        pauseBufferingResumeRef.current = { trackId: curr.id, sec: pauseSec };
        lastValidProgressRef.current = { trackId: curr.id, sec: pauseSec };
        currentTimeRef.current = pauseSec;
      }
      inFlightPlayTrackIdRef.current = null;
      cancelAutoMixRef.current();
      playRequestIdRef.current += 1;
      isSettingSourceRef.current = false;
      isRetryingPlayRef.current = false;
      clearPreservedPlaybackIntent();
      if (nativeAudioActiveRef.current) {
        void nativeAudioPause();
      }
      audio.pause();
      setIsPlaying(false);
      isPlayingRef.current = false;
      setIsBuffering(false);
      isBufferingRef.current = false;
      savePlayerState(pauseSec);
      broadcastLeaderState();
      broadcastCurrentState();
    }
  }, [attemptPlayWithRetry, broadcastCurrentState, broadcastLeaderState, claimThisDevice, deviceId, ensureAudioPrepared, getTabId, initAudioGraph, loadLyricsForTrack, playTrack, savePlayerState, sendRemoteCommand, shouldActAsRemoteController]);

  const seek = useCallback(
    (seconds: number) => {
      if (shouldActAsRemoteController()) {
        void sendRemoteCommand("SEEK", { seconds });
        currentTimeRef.current = seconds;
        setCurrentTime(seconds);
        return;
      }

      if (!isLeaderRef.current && leaderTabIdRef.current && channelRef.current) {
        channelRef.current.postMessage({
          type: "COMMAND_SEEK",
          fromTabId: getTabId(),
          seconds,
        });
        currentTimeRef.current = seconds;
        setCurrentTime(seconds);
        return;
      }

      const audio = getSingletonAudio();
      if (!audio || !Number.isFinite(seconds)) return;
      if (autoMixStartedRef.current) {
        cancelAutoMixRef.current();
      }
      const curr = currentTrackRef.current;
      if (curr && !nativeAudioActiveRef.current) {
        ensureAudioPrepared(curr, seconds);
      }
      const effectiveDur = (nativeAudioActiveRef.current ? durationRef.current : audio.duration) || durationRef.current || seconds;
      const clamped = Math.max(0, Math.min(effectiveDur, seconds));
      if (nativeAudioActiveRef.current) {
        void nativeAudioSeek(clamped);
      } else {
        audio.currentTime = clamped;
      }
      currentTimeRef.current = clamped;
      if (curr) {
        manualSeekGuardRef.current = { trackId: curr.id, targetSec: clamped, untilMs: Date.now() + 2500 };
        lastValidProgressRef.current = { trackId: curr.id, sec: clamped };
        if (networkInterruptedResumeRef.current?.trackId === curr.id) {
          networkInterruptedResumeRef.current.sec = clamped;
        }
      }
      setCurrentTime(clamped);
      lastSavedStateTimeRef.current = clamped;
      savePlayerState(clamped);
      if (!nativeAudioActiveRef.current) {
        void updateAndroidPlaybackState({
          isPlaying: isPlayingRef.current,
          position: clamped,
          duration: effectiveDur,
          playbackRate: audio.playbackRate || playbackRateRef.current || 1,
        });
      }
      broadcastCurrentState();
      if (isLeaderRef.current && channelRef.current) {
        channelRef.current.postMessage({
          type: "TIME_SYNC",
          leaderTabId: getTabId(),
          currentTime: clamped,
          duration: audio.duration || durationRef.current,
          isPlaying: isPlayingRef.current,
        });
      }
    },
    [broadcastCurrentState, ensureAudioPrepared, getTabId, savePlayerState, sendRemoteCommand, shouldActAsRemoteController],
  );

  const setVolume = useCallback(
    (vol: number) => {
      const clamped = Math.max(0, Math.min(1, vol));
      setVolumeState(clamped);
      volumeRef.current = clamped;
      setMuted(clamped === 0);
      mutedRef.current = clamped === 0;

      if (shouldActAsRemoteController()) {
        void sendRemoteCommand("SET_VOLUME", { volume: clamped });
        return;
      }

      if (!isLeaderRef.current && leaderTabIdRef.current && channelRef.current) {
        channelRef.current.postMessage({
          type: "COMMAND_SET_VOLUME",
          fromTabId: getTabId(),
          volume: clamped,
        });
        return;
      }

      const audio = getSingletonAudio();
      if (audio) {
        audio.volume = clamped;
      }
      if (nativeAudioActiveRef.current) {
        void nativeAudioSetVolume(clamped);
      }
      broadcastLeaderState();
      broadcastCurrentState();
    },
    [broadcastCurrentState, broadcastLeaderState, getTabId, sendRemoteCommand, shouldActAsRemoteController],
  );

  const toggleMute = useCallback(() => {
    const nextMuted = !mutedRef.current;
    setMuted(nextMuted);
    mutedRef.current = nextMuted;

    if (shouldActAsRemoteController()) {
      void sendRemoteCommand("SET_VOLUME", { volume: nextMuted ? 0 : volumeRef.current || 0.8 });
      return;
    }

    if (!isLeaderRef.current && leaderTabIdRef.current && channelRef.current) {
      channelRef.current.postMessage({
        type: "COMMAND_TOGGLE_MUTE",
        fromTabId: getTabId(),
      });
      return;
    }

    const audio = getSingletonAudio();
    if (audio) {
      audio.volume = nextMuted ? 0 : volumeRef.current;
    }
    if (nativeAudioActiveRef.current) {
      void nativeAudioSetVolume(nextMuted ? 0 : volumeRef.current);
    }
    broadcastLeaderState();
  }, [broadcastLeaderState, getTabId, sendRemoteCommand, shouldActAsRemoteController]);

  const syncNativeQueueSnapshot = useCallback(
    (qList: Track[], active: Track | null, shuf: boolean, rep: RepeatMode) => {
      if (!isNativeAudioAvailable()) return;
      const directEngine = isYouTubeDirectAvailable();
      const items = qList
        .filter((tr): tr is Track => Boolean(tr && tr.id))
        .map((tr) => {
          const localUri = resolveLocalDeviceAudioUri(tr);
          let resolvedUrl = localUri || "";
          if (!resolvedUrl) {
            const norm = normalizeTrack(tr);
            let rawAudio = norm.audioUrl || "";
            if (directEngine && isExternalTrack(norm)) {
              const cachedDirect = getVerifiedPlayableStream(norm.id)?.url || "";
              const isDirectCdn =
                Boolean(cachedDirect) ||
                (/^https?:\/\//i.test(rawAudio) &&
                  !rawAudio.includes("/api/stream/external") &&
                  !rawAudio.includes("open.spotify.com") &&
                  !rawAudio.includes("fallback-preview.mp3"));
              resolvedUrl = cachedDirect || (isDirectCdn ? stripFastStartParam(resolveMediaUrl(rawAudio)) : "");
            } else {
              if (
                isExternalTrack(norm) &&
                (!rawAudio || rawAudio.includes("open.spotify.com") || rawAudio.includes("fallback-preview.mp3"))
              ) {
                const canonical = extractCanonicalExternalUrl(norm.pageUrl || norm.audioUrl, norm.id);
                const { title: cleanT, artist: cleanA } = extractCleanTitleAndArtist(norm.title, norm.artistName);
                rawAudio = resolveMediaUrl(
                  `/api/stream/external?url=${encodeURIComponent(canonical || norm.id)}&id=${encodeURIComponent(norm.id)}&title=${encodeURIComponent(cleanT || norm.title || "")}&artist=${encodeURIComponent(cleanA || norm.artistName || "")}`,
                );
              }
              resolvedUrl = stripFastStartParam(resolveMediaUrl(rawAudio));
            }
          }
          const rawCover =
            tr.coverUrl && !tr.coverUrl.startsWith("blob:")
              ? resolveMediaUrl(tr.coverUrl)
              : originalCoverUrlsRef.current[tr.id]
                ? resolveMediaUrl(originalCoverUrlsRef.current[tr.id])
                : "";
          return {
            id: tr.id,
            url: stripMediaAuthTokenQuery(resolvedUrl),
            pageUrl: tr.pageUrl || "",
            source: tr.source || "",
            title: tr.title || "Soundify",
            artist: tr.artistName || "",
            album: tr.album || "",
            coverUrl: rawCover,
            duration: tr.durationSec || 0,
          };
        })
        .filter((item) => directEngine || Boolean(item.url));
      const curIdx = active ? items.findIndex((it) => it.id === active.id) : -1;
      void nativeAudioSyncQueue({
        queue: items,
        currentIndex: curIdx,
        currentTrackId: active?.id || "",
        shuffle: shuf,
        repeatMode: rep,
        autoMixEnabled: getAutoMixEnabled(),
        authToken: getApiToken() || "",
      });
    },
    [],
  );
  const syncNativeQueueSnapshotRef = useRef(syncNativeQueueSnapshot);
  useEffect(() => {
    syncNativeQueueSnapshotRef.current = syncNativeQueueSnapshot;
  }, [syncNativeQueueSnapshot]);

  useEffect(() => {
    if (!isNativeAudioAvailable()) return;
    if (nativeMountHydratingRef.current) return;
    syncNativeQueueSnapshot(queue, currentTrack, shuffle, repeat);
  }, [queue, currentTrack, shuffle, repeat, downloadVersion, syncNativeQueueSnapshot]);

  useEffect(() => {
    if (typeof window === "undefined" || !isNativeAudioAvailable()) return;
    const syncAutoMixSetting = () => {
      void nativeAudioSetAutoMixEnabled(getAutoMixEnabled());
    };
    syncAutoMixSetting();
    window.addEventListener("soundify-automix-changed", syncAutoMixSetting);
    window.addEventListener("storage", syncAutoMixSetting);
    return () => {
      window.removeEventListener("soundify-automix-changed", syncAutoMixSetting);
      window.removeEventListener("storage", syncAutoMixSetting);
    };
  }, []);

  const toggleShuffle = useCallback(() => {
    setShuffle((s) => {
      const nextS = !s;
      shuffleRef.current = nextS;
      if (isNativeAudioAvailable()) {
        syncNativeQueueSnapshot(queueRef.current, currentTrackRef.current, nextS, repeatRef.current);
      }
      if (!isThisDeviceActive) {
        void sendRemoteCommand("SET_SHUFFLE", { shuffle: nextS });
        return nextS;
      }
      if (!isLeaderRef.current && leaderTabIdRef.current && channelRef.current) {
        channelRef.current.postMessage({
          type: "COMMAND_TOGGLE_SHUFFLE",
          fromTabId: getTabId(),
        });
      } else {
        broadcastLeaderState();
        broadcastCurrentState();
      }
      return nextS;
    });
  }, [broadcastCurrentState, broadcastLeaderState, getTabId, isThisDeviceActive, sendRemoteCommand, syncNativeQueueSnapshot]);

  const cycleRepeat = useCallback(() => {
    setRepeat((r) => {
      const nextR = r === "off" ? "all" : r === "all" ? "one" : "off";
      repeatRef.current = nextR;
      persistRepeatMode(nextR);
      if (isNativeAudioAvailable()) {
        void nativeAudioSetRepeatMode(nextR);
        syncNativeQueueSnapshot(queueRef.current, currentTrackRef.current, shuffleRef.current, nextR);
      }
      if (!isThisDeviceActive) {
        void sendRemoteCommand("SET_REPEAT", { repeat: nextR });
        return nextR;
      }
      if (!isLeaderRef.current && leaderTabIdRef.current && channelRef.current) {
        channelRef.current.postMessage({
          type: "COMMAND_CYCLE_REPEAT",
          fromTabId: getTabId(),
        });
      } else {
        broadcastLeaderState();
        broadcastCurrentState();
      }
      return nextR;
    });
  }, [broadcastCurrentState, broadcastLeaderState, getTabId, isThisDeviceActive, sendRemoteCommand, syncNativeQueueSnapshot]);

  const setPlaybackRate = useCallback(
    (rate: number) => {
      setPlaybackRateState(rate);
      playbackRateRef.current = rate;

      if (!isLeaderRef.current && leaderTabIdRef.current && channelRef.current) {
        channelRef.current.postMessage({
          type: "COMMAND_SET_RATE",
          fromTabId: getTabId(),
          rate,
        });
        return;
      }

      const audio = getSingletonAudio();
      if (audio) audio.playbackRate = rate;
      if (nativeAudioActiveRef.current) {
        void nativeAudioSetPlaybackRate(rate);
      }
      broadcastLeaderState();
    },
    [broadcastLeaderState, getTabId],
  );

  const getCurrentTime = useCallback(() => currentTimeRef.current, []);

  const refreshLyrics = useCallback(
    async (
      forceFetch = false,
      customQuery?: { queryTitle?: string; queryArtist?: string; preferredSource?: string },
    ): Promise<LyricsRefreshResult> => {
      const curr = currentTrackRef.current;
      if (!curr) return { found: false, source: "none" };
      return loadLyricsForTrack(curr.id, forceFetch, customQuery);
    },
    [loadLyricsForTrack],
  );

  const setLyricsLines = useCallback(
    (lines: LyricLine[], source: string) => {
      lyricsRef.current = lines;
      lyricsSourceRef.current = source;
      setLyrics(lines);
      setLyricsSource(source);
      broadcastLeaderState();
    },
    [broadcastLeaderState],
  );

  const updateTrackInQueue = useCallback(
    (updated: Track) => {
      setCurrentTrack((prevTrack) => {
        const matches =
          prevTrack &&
          (prevTrack.id === updated.id || areTracksSameIdentity(prevTrack, updated));
        const next = matches
          ? {
              ...prevTrack,
              ...updated,
              coverUrl: updated.coverUrl || prevTrack.coverUrl,
              audioUrl: updated.audioUrl || prevTrack.audioUrl,
            }
          : prevTrack;
        currentTrackRef.current = next;
        return next;
      });
      setQueue((prevQueue) => {
        const nextQ = prevQueue.map((t) =>
          t.id === updated.id || areTracksSameIdentity(t, updated)
            ? {
                ...t,
                ...updated,
                coverUrl: updated.coverUrl || t.coverUrl,
                audioUrl: updated.audioUrl || t.audioUrl,
              }
            : t,
        );
        queueRef.current = nextQ;
        return nextQ;
      });
      broadcastLeaderState();
    },
    [broadcastLeaderState],
  );

  const emitQueueToast = useCallback(
    (action: "playNext" | "addToQueue" | "radio", trackItem: Track) => {
      if (typeof window === "undefined") return;
      window.dispatchEvent(
        new CustomEvent("soundify-queue-toast", {
          detail: {
            action,
            trackId: trackItem.id,
            title: lang === "fa" ? trackItem.titleFa || trackItem.title : trackItem.title,
          },
        }),
      );
    },
    [lang],
  );

  const playNextInQueue = useCallback(
    (trackItem: Track) => {
      const normalized = normalizeTrack(trackItem);
      const curr = currentTrackRef.current;
      const existingQ = queueRef.current;
      if (!curr || existingQ.length === 0) {
        void playTrack(normalized, [normalized], 0, true);
        return;
      }
      if (areTracksSameIdentity(curr, normalized)) {
        emitQueueToast("playNext", normalized);
        return;
      }
      const withoutDup = existingQ.filter(
        (t) => t.id !== normalized.id && !areTracksSameIdentity(t, normalized),
      );
      const curIdx = withoutDup.findIndex(
        (t) => t.id === curr.id || areTracksSameIdentity(t, curr),
      );
      const insertAt = curIdx >= 0 ? curIdx + 1 : 0;
      const nextQ = [
        ...withoutDup.slice(0, insertAt),
        normalized,
        ...withoutDup.slice(insertAt),
      ];
      queueRef.current = nextQ;
      setQueue(nextQ);
      savePlayerState(currentTimeRef.current);
      broadcastLeaderState();
      broadcastCurrentState();
      emitQueueToast("playNext", normalized);
    },
    [broadcastCurrentState, broadcastLeaderState, emitQueueToast, playTrack, savePlayerState],
  );

  const addToQueue = useCallback(
    (trackItem: Track) => {
      const normalized = normalizeTrack(trackItem);
      const curr = currentTrackRef.current;
      const existingQ = queueRef.current;
      if (!curr || existingQ.length === 0) {
        void playTrack(normalized, [normalized], 0, true);
        return;
      }
      const alreadyExists = existingQ.some(
        (t) => t.id === normalized.id || areTracksSameIdentity(t, normalized),
      );
      const nextQ = alreadyExists ? existingQ : [...existingQ, normalized];
      queueRef.current = nextQ;
      setQueue(nextQ);
      savePlayerState(currentTimeRef.current);
      broadcastLeaderState();
      broadcastCurrentState();
      emitQueueToast("addToQueue", normalized);
    },
    [broadcastCurrentState, broadcastLeaderState, emitQueueToast, playTrack, savePlayerState],
  );

  const removeFromQueue = useCallback(
    (trackId: string) => {
      const existingQ = queueRef.current;
      if (existingQ.length === 0) return;
      const curr = currentTrackRef.current;
      const nextQ = existingQ.filter((t) => {
        if (curr && t.id === curr.id) return true;
        return t.id !== trackId;
      });
      if (nextQ.length !== existingQ.length) {
        queueRef.current = nextQ;
        setQueue(nextQ);
        savePlayerState(currentTimeRef.current);
        broadcastLeaderState();
        broadcastCurrentState();
      }
    },
    [broadcastCurrentState, broadcastLeaderState, savePlayerState],
  );

  const replenishRadioQueueIfNeeded = useCallback(
    async (forceNow = false): Promise<Track[]> => {
      const activeContextId = playbackContextIdRef.current;
      const curr = currentTrackRef.current;
      if (!activeContextId?.startsWith("radio:") || checkIsOffline() || !curr) {
        return [];
      }
      const q = queueRef.current;
      const currIdx = q.findIndex((t) => t.id === curr.id);
      const remaining = currIdx >= 0 ? q.length - 1 - currIdx : 0;
      if (!forceNow && remaining > 5) {
        return [];
      }
      if (radioReplenishInFlightRef.current) {
        return radioReplenishInFlightRef.current;
      }

      const seed = radioSeedTrackRef.current || curr;
      const account = String(user?.id ?? "guest");
      const task = (async () => {
        try {
          const fresh = await buildRadioContinuationTracks(
            seed,
            queueRef.current,
            radioSeenTracksRef.current,
            25,
            account,
          );
          if (playbackContextIdRef.current !== activeContextId || fresh.length === 0) {
            return [];
          }
          const latestQ = queueRef.current;
          const seenPool = radioSeenTracksRef.current;
          const added: Track[] = [];
          for (const cand of fresh) {
            if (
              latestQ.some((t) => t.id === cand.id || areTracksSameIdentity(t, cand)) ||
              seenPool.some((t) => t.id === cand.id || areTracksSameIdentity(t, cand)) ||
              added.some((t) => t.id === cand.id || areTracksSameIdentity(t, cand))
            ) {
              continue;
            }
            added.push(cand);
          }
          if (added.length === 0) return [];

          const nextQ = [...latestQ, ...added];
          queueRef.current = nextQ;
          setQueue(nextQ);
          radioSeenTracksRef.current = [...seenPool, ...added].slice(-400);
          rememberRadioQueue(added, account);
          if (currentTrackRef.current) {
            syncNativeQueueSnapshot(nextQ, currentTrackRef.current, shuffleRef.current, repeatRef.current);
          }
          savePlayerState(currentTimeRef.current);
          broadcastLeaderState();
          broadcastCurrentState();
          return added;
        } catch {
          return [];
        } finally {
          radioReplenishInFlightRef.current = null;
        }
      })();
      radioReplenishInFlightRef.current = task;
      return task;
    },
    [broadcastCurrentState, broadcastLeaderState, savePlayerState, syncNativeQueueSnapshot, user?.id],
  );

  useEffect(() => {
    replenishRadioQueueRef.current = replenishRadioQueueIfNeeded;
  }, [replenishRadioQueueIfNeeded]);

  useEffect(() => {
    if (!playbackContextId?.startsWith("radio:") || !currentTrack?.id || queue.length === 0) return;
    const currIdx = queue.findIndex((t) => t.id === currentTrack.id);
    const remaining = currIdx >= 0 ? queue.length - 1 - currIdx : 0;
    if (remaining <= 5) {
      void replenishRadioQueueIfNeeded(false);
    }
  }, [currentTrack?.id, playbackContextId, queue, replenishRadioQueueIfNeeded]);

  const radioRequestRef = useRef(0);
  const startSongRadio = useCallback(
    async (seedTrack: Track, options?: { forceRebuild?: boolean }) => {
      const normalizedSeed = normalizeTrack(seedTrack);
      const request = ++radioRequestRef.current;
      const originalTrack = currentTrackRef.current?.id;
      const originalContext = playbackContextIdRef.current;
      const account = String(user?.id ?? "guest");
      const excludeCurrent = options?.forceRebuild
        ? queueRef.current.filter(
            (t) => t.id !== normalizedSeed.id && !areTracksSameIdentity(t, normalizedSeed),
          )
        : [];
      setRadioLoading(true);
      try {
        const radioQueue = await buildSongRadioQueue(
          normalizedSeed,
          [],
          DEFAULT_RADIO_QUEUE_SIZE,
          account,
          excludeCurrent,
          options,
        );
        if (request !== radioRequestRef.current || originalTrack !== currentTrackRef.current?.id ||
            originalContext !== playbackContextIdRef.current) return;
        if (radioQueue.length < 2) {
          setOfflineNotice(lang === "fa" ? "آهنگ تازه و هم‌سبک پیدا نشد. صف قبلی حفظ شد." : "No fresh matches. Your queue is unchanged.");
          return;
        }
        if (repeatRef.current === "one") {
          repeatRef.current = "off";
          setRepeat("off");
          persistRepeatMode("off");
          if (isNativeAudioAvailable()) void nativeAudioSetRepeatMode("off");
        }
        shuffleRef.current = false;
        setShuffle(false);
        const curr = currentTrackRef.current;
        const alreadyPlayingSeed =
          Boolean(curr) && (curr!.id === normalizedSeed.id || areTracksSameIdentity(curr!, normalizedSeed));
        const radioContextId = `radio:${normalizedSeed.id}`;
        if (alreadyPlayingSeed && curr) {
          const mergedQueue = [curr, ...radioQueue.slice(1)];
          queueRef.current = mergedQueue;
          setQueue(mergedQueue);
          playbackContextIdRef.current = radioContextId;
          setPlaybackContextId(radioContextId);
          radioSeedTrackRef.current = normalizedSeed;
          radioSeenTracksRef.current = [...mergedQueue];
          syncNativeQueueSnapshot(mergedQueue, curr, false, repeatRef.current);
          if (!isPlayingRef.current && !isBufferingRef.current) await togglePlay();
          savePlayerState(currentTimeRef.current);
          broadcastLeaderState();
          broadcastCurrentState();
        } else {
          await playTrack(normalizedSeed, radioQueue, 0, true, radioContextId);
          radioSeedTrackRef.current = normalizedSeed;
          radioSeenTracksRef.current = [...radioQueue];
        }
        if (request !== radioRequestRef.current || playbackContextIdRef.current !== radioContextId) return;
        rememberRadioQueue(radioQueue, account);
        emitQueueToast("radio", normalizedSeed);
        if (radioQueue.length < 36 && !checkIsOffline()) {
          void replenishRadioQueueIfNeeded(true);
        }
      } catch {
        if (request === radioRequestRef.current) {
          setOfflineNotice(lang === "fa" ? "شروع رادیو ممکن نشد." : "Could not start radio.");
        }
      } finally {
        if (request === radioRequestRef.current) setRadioLoading(false);
      }
    },
    [broadcastCurrentState, broadcastLeaderState, emitQueueToast, playTrack, replenishRadioQueueIfNeeded, savePlayerState, lang, user?.id, syncNativeQueueSnapshot, togglePlay],
  );

  const adjustLyricsOffset = useCallback((deltaMs: number) => {
    if (!Number.isFinite(deltaMs) || deltaMs === 0) return;
    // Keep lyric line timestamps immutable; offset is applied ONCE during matching
    // (findActiveLyricIndex & Android native car lyrics) to avoid double-shifting or clamping lines to 0.
    setLyricsOffsetMs((prev) => Math.max(-30_000, Math.min(30_000, prev + deltaMs)));
  }, []);

  const saveLyricsOffset = useCallback(
    async (targetOffsetMs?: number): Promise<boolean> => {
      const curr = currentTrackRef.current;
      if (!curr) return false;
      const finalOffset = Math.max(-30_000, Math.min(30_000, targetOffsetMs ?? lyricsOffsetMs));
      const offlineStorageId = resolveDownloadedTrackId(curr) || curr.id;
      const trackFingerprint = computeTrackDownloadFingerprint(curr);
      const currentLines = lyricsRef.current;
      const currentSource = lyricsSourceRef.current || "synced";

      setLyricsOffsetMs(finalOffset);
      broadcastLeaderState();

      // Always persist offset locally (works offline and for external/downloaded tracks)
      let savedLocally = false;
      if (Array.isArray(currentLines) && currentLines.length > 0) {
        const payload = {
          lines: currentLines,
          source: currentSource,
          lyricsOffsetMs: finalOffset,
        };
        try {
          await updateDownloadedLyrics(offlineStorageId, payload);
          await savePersistedOfflineLyrics(
            { trackId: offlineStorageId, fingerprint: trackFingerprint },
            payload,
          );
          if (offlineStorageId !== curr.id) {
            await savePersistedOfflineLyrics(
              { trackId: curr.id, fingerprint: trackFingerprint },
              payload,
            );
          }
          savedLocally = true;
        } catch {}
      }

      if (!curr.id.startsWith("ext-") && !curr.id.startsWith("device-") && !curr.id.startsWith("local-")) {
        try {
          const res = await api.updateLyricsOffset(curr.id, finalOffset);
          setLyricsOffsetMs(res.lyricsOffsetMs);
          broadcastLeaderState();
          return true;
        } catch {
          return savedLocally;
        }
      }
      return savedLocally;
    },
    [broadcastLeaderState, lyricsOffsetMs],
  );

  const applyLyricsSource = useCallback(
    async (source: string, lrcContent: string): Promise<boolean> => {
      const curr = currentTrackRef.current;
      if (!curr) return false;
      const cleanContent = (lrcContent || "").trim();
      if (!cleanContent) return false;

      let resolvedLines = parseLrc(cleanContent);
      let resolvedLrc = cleanContent;
      let resolvedSource = source || "lyrics-direct";

      if (resolvedLines.length === 0) {
        const plain = convertPlainLyricsToLines(cleanContent, curr.durationSec);
        resolvedLines = plain.lines;
        resolvedLrc = plain.lrcContent;
      }

      if (!curr.id.startsWith("ext-") && !curr.id.startsWith("local-")) {
        try {
          const res = await api.applyLyricsSource(curr.id, resolvedSource, resolvedLrc);
          if (res && Array.isArray(res.lines) && res.lines.length > 0) {
            resolvedLines = res.lines;
            resolvedSource = res.source || resolvedSource;
          }
        } catch {
          // Apply locally even if offline or catalog backend unavailable
        }
      }

      if (resolvedLines.length === 0) return false;

      const offlineStorageId = resolveDownloadedTrackId(curr) || curr.id;
      const trackFingerprint = computeTrackDownloadFingerprint(curr);
      lyricsTrackIdRef.current = curr.id;
      setLyrics(resolvedLines);
      lyricsRef.current = resolvedLines;
      setLyricsSource(resolvedSource);
      lyricsSourceRef.current = resolvedSource;
      setLyricsOffsetMs(0);
      broadcastLeaderState();
      const lyricsPayload = {
        lines: resolvedLines,
        source: resolvedSource,
        lyricsOffsetMs: 0,
      };
      void updateDownloadedLyrics(offlineStorageId, lyricsPayload).catch(() => {});
      void savePersistedOfflineLyrics(
        { trackId: offlineStorageId, fingerprint: trackFingerprint },
        lyricsPayload,
      ).catch(() => {});
      if (offlineStorageId !== curr.id) {
        void savePersistedOfflineLyrics(
          { trackId: curr.id, fingerprint: trackFingerprint },
          lyricsPayload,
        ).catch(() => {});
      }
      return true;
    },
    [broadcastLeaderState],
  );

  const handlersRef = useRef({
    playTrack,
    togglePlay,
    seek,
    next,
    prev,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    setPlaybackRate,
  });

  useEffect(() => {
    handlersRef.current = {
      playTrack,
      togglePlay,
      seek,
      next,
      prev,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      setPlaybackRate,
    };
  });

  const hydrateFromNativeAudioState = useCallback(
    (st: NativeAudioStateEvent | null) => {
      if (!st || !st.active) return;

      const targetId = typeof st.trackId === "string" ? st.trackId.trim() : "";
      // Never let a trailing native event hijack while paused, switching tracks, right after nativeAudioStop,
      // or while HTML5 <audio> is actively playing a downloaded track.
      if (userPausedIntentRef.current && currentTrackRef.current) {
        return;
      }
      if (inFlightPlayTrackIdRef.current && targetId !== inFlightPlayTrackIdRef.current) {
        return;
      }
      if (
        (Date.now() - nativeStopIssuedAtRef.current < 3_500 ||
          Date.now() - lastUserTrackSwitchAtRef.current < 4_500) &&
        currentTrackRef.current &&
        targetId &&
        targetId !== currentTrackRef.current.id
      ) {
        return;
      }
      const activeWebAudio = getSingletonAudio();
      if (
        activeWebAudio &&
        !activeWebAudio.paused &&
        !activeWebAudio.ended &&
        currentTrackRef.current &&
        targetId &&
        targetId !== currentTrackRef.current.id
      ) {
        nativeStopIssuedAtRef.current = Date.now();
        void nativeAudioStop();
        return;
      }
      // Never let a paused/idle old track in native background service hijack a newer selected track
      if (
        currentTrackRef.current &&
        targetId &&
        currentTrackRef.current.id !== targetId &&
        !st.isPlaying &&
        !st.isBuffering
      ) {
        return;
      }

      nativeAudioActiveRef.current = true;
      nativeLoadedTrackIdRef.current = targetId || null;
      localSessionStartedRef.current = true;
      let resolvedTrack: Track | null =
        currentTrackRef.current && (!targetId || currentTrackRef.current.id === targetId)
          ? currentTrackRef.current
          : null;

      if (!resolvedTrack && targetId) {
        resolvedTrack =
          queueRef.current.find((t) => t.id === targetId || areTracksSameIdentity(t, { id: targetId, title: st.title || "", artistName: st.artist || "" } as Track)) ||
          externalTracksCache.get(targetId) ||
          null;
      }

      if (!resolvedTrack && targetId && typeof window !== "undefined") {
        try {
          const savedRaw = window.localStorage.getItem("soundify_player_state");
          if (savedRaw) {
            const parsed = JSON.parse(savedRaw) as { track?: Track; queue?: Track[] };
            if (parsed.track && (parsed.track.id === targetId || areTracksSameIdentity(parsed.track, { id: targetId, title: st.title || "", artistName: st.artist || "" } as Track))) {
              resolvedTrack = parsed.track;
            } else if (Array.isArray(parsed.queue)) {
              resolvedTrack = parsed.queue.find((t) => t.id === targetId) || null;
            }
            if (Array.isArray(parsed.queue) && parsed.queue.length > 0 && queueRef.current.length === 0) {
              queueRef.current = parsed.queue;
              setQueue(parsed.queue);
            }
          }
        } catch {}
      }

      if (!resolvedTrack && (targetId || st.title)) {
        const cleanDur =
          typeof st.duration === "number" && Number.isFinite(st.duration) && st.duration > 0
            ? Math.round(st.duration)
            : 0;
        resolvedTrack = {
          id: targetId || "native-active-track",
          title: st.title || "Soundify",
          titleFa: st.title || "Soundify",
          artistId: "native-artist",
          artistName: st.artist || "",
          artistNameFa: st.artist || "",
          artistAvatarColor: "#4F46E5",
          album: "",
          albumFa: "",
          genre: "",
          mood: "",
          durationSec: cleanDur,
          coverUrl: st.coverUrl || "",
          audioUrl: "",
          accentColor: "#4F46E5",
          waveform: [],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          createdAt: new Date().toISOString(),
          qualityLabel: "Native",
        };
      }

      if (resolvedTrack && currentTrackRef.current?.id !== resolvedTrack.id) {
        resetLyricsForTrackSwitch();
        recordedPlayForIdRef.current = null;
        currentTrackRef.current = resolvedTrack;
        setCurrentTrack(resolvedTrack);
        setCurrentlyPlayingTrackId(resolvedTrack.id);
        void loadLyricsForTrack(resolvedTrack.id, false);
        if (queueRef.current.length === 0) {
          queueRef.current = [resolvedTrack];
          setQueue([resolvedTrack]);
        }
        savePlayerState(
          typeof st.position === "number" && Number.isFinite(st.position) && st.position >= 0
            ? st.position
            : 0,
        );
      }

      if (typeof st.position === "number" && Number.isFinite(st.position) && st.position >= 0) {
        currentTimeRef.current = st.position;
        setCurrentTime(st.position);
      }
      if (typeof st.duration === "number" && Number.isFinite(st.duration) && st.duration > 0) {
        durationRef.current = st.duration;
        setDuration(st.duration);
      }
      if (typeof st.isPlaying === "boolean") {
        isPlayingRef.current = st.isPlaying;
        setIsPlaying(st.isPlaying);
      }
      setIsBuffering(Boolean(st.isBuffering));
      isBufferingRef.current = Boolean(st.isBuffering);

      const parsedRepeat = parseRepeatMode(st.repeatMode);
      if (parsedRepeat && repeatRef.current !== parsedRepeat) {
        repeatRef.current = parsedRepeat;
        setRepeat(parsedRepeat);
      }
      if (typeof st.shuffle === "boolean" && shuffleRef.current !== st.shuffle) {
        shuffleRef.current = st.shuffle;
        setShuffle(st.shuffle);
      }
      setIsCrossfading(false);
      setCrossfadeFromTrack(null);
    },
    [loadLyricsForTrack, resetLyricsForTrackSwitch, savePlayerState],
  );
  useEffect(() => {
    hydrateFromNativeAudioStateRef.current = hydrateFromNativeAudioState;
  }, [hydrateFromNativeAudioState]);

  // Immediate state restoration on mount (so refreshed or force-closed page has latest track, position, and queue immediately)
  useEffect(() => {
    const timer = setTimeout(() => {
      let localUpdatedAt = 0;
      try {
        const saved = localStorage.getItem("soundify_player_state");
        if (saved) {
          const parsed = JSON.parse(saved);
          localUpdatedAt = typeof parsed?.updatedAt === "number" ? parsed.updatedAt : 0;
          if (parsed.track && !currentTrackRef.current) {
            currentTrackRef.current = parsed.track;
            setCurrentTrack(parsed.track);
            durationRef.current = parsed.track.durationSec || 0;
            setDuration(parsed.track.durationSec || 0);

            if (typeof parsed.currentTime === "number" && parsed.currentTime > 0) {
              currentTimeRef.current = parsed.currentTime;
              lastValidProgressRef.current = { trackId: parsed.track.id, sec: parsed.currentTime };
              setCurrentTime(parsed.currentTime);
            }

            ensureAudioPrepared(parsed.track, parsed.currentTime);
            void loadLyricsForTrack(parsed.track.id, false);
            void getDownloadedCoverBlobUrl(parsed.track.id).then((coverBlobUrl) => {
              if (coverBlobUrl && currentTrackRef.current?.id === parsed.track.id) {
                const enrichedTrack = { ...parsed.track, coverUrl: coverBlobUrl };
                currentTrackRef.current = enrichedTrack;
                setCurrentTrack(enrichedTrack);
              }
            });
          }
          if (Array.isArray(parsed.queue) && queueRef.current.length === 0) {
            queueRef.current = parsed.queue;
            setQueue(parsed.queue);
          }
          if (typeof parsed.volume === "number") {
            volumeRef.current = parsed.volume;
            setVolumeState(parsed.volume);
          }
          const explicitRepeat = readStoredRepeatMode();
          const restoredRepeat = explicitRepeat ?? parseRepeatMode(parsed.repeat);
          if (restoredRepeat) {
            repeatRef.current = restoredRepeat;
            setRepeat(restoredRepeat);
          }
          if (typeof parsed.shuffle === "boolean") {
            shuffleRef.current = parsed.shuffle;
            setShuffle(parsed.shuffle);
          }
          if (typeof parsed.playbackContextId === "string" && parsed.playbackContextId) {
            playbackContextIdRef.current = parsed.playbackContextId;
            setPlaybackContextId(parsed.playbackContextId);
          }
        } else {
          const explicitRepeat = readStoredRepeatMode();
          if (explicitRepeat) {
            repeatRef.current = explicitRepeat;
            setRepeat(explicitRepeat);
          }
        }
      } catch {}

      if (isNativeAudioAvailable()) {
        nativeMountHydratingRef.current = true;
        const mountSyncSeq = playRequestIdRef.current;
        void Promise.all([nativeAudioGetState(), nativeAudioGetLastSnapshot()])
          .then(([st, snap]) => {
            nativeMountHydratingRef.current = false;
            if (playRequestIdRef.current !== mountSyncSeq) return;
            if (
              !localSessionStartedRef.current &&
              st &&
              st.active &&
              (st.isPlaying || st.isBuffering)
            ) {
              hydrateFromNativeAudioState(st);
              return;
            }
            if (!localSessionStartedRef.current) {
              userPausedIntentRef.current = true;
              setIsPlaying(false);
              isPlayingRef.current = false;
              setIsBuffering(false);
              isBufferingRef.current = false;
              clearPreservedPlaybackIntent();
              networkInterruptedResumeRef.current = null;
              setOfflineNotice(null);
            }
            if (!snap || localSessionStartedRef.current) return;

            let bestTrack: Track | null = currentTrackRef.current;
            let bestQueue: Track[] = queueRef.current;
            let bestTime = currentTimeRef.current || 0;
            let clientTs = localUpdatedAt;

            const nativeClientTs = typeof snap.clientUpdatedAt === "number" ? snap.clientUpdatedAt : 0;
            if (snap.clientSnapshotJson && nativeClientTs > localUpdatedAt) {
              try {
                const parsedNative = JSON.parse(snap.clientSnapshotJson);
                if (parsedNative?.track) {
                  bestTrack = parsedNative.track;
                  clientTs = nativeClientTs;
                  if (typeof parsedNative.currentTime === "number" && parsedNative.currentTime >= 0) {
                    bestTime = parsedNative.currentTime;
                  }
                  if (Array.isArray(parsedNative.queue) && parsedNative.queue.length > 0) {
                    bestQueue = parsedNative.queue;
                  }
                  if (typeof parsedNative.volume === "number") {
                    volumeRef.current = parsedNative.volume;
                    setVolumeState(parsedNative.volume);
                  }
                  const nRepeat = parseRepeatMode(parsedNative.repeat);
                  if (nRepeat) {
                    repeatRef.current = nRepeat;
                    setRepeat(nRepeat);
                  }
                  if (typeof parsedNative.shuffle === "boolean") {
                    shuffleRef.current = parsedNative.shuffle;
                    setShuffle(parsedNative.shuffle);
                  }
                  if (typeof parsedNative.playbackContextId === "string") {
                    playbackContextIdRef.current = parsedNative.playbackContextId || null;
                    setPlaybackContextId(parsedNative.playbackContextId || null);
                  }
                }
              } catch {}
            }

            const liveId = typeof snap.liveTrackId === "string" ? snap.liveTrackId.trim() : "";
            const liveTs = typeof snap.liveUpdatedAt === "number" ? snap.liveUpdatedAt : 0;
            const livePos =
              typeof snap.livePositionSec === "number" && Number.isFinite(snap.livePositionSec) && snap.livePositionSec >= 0
                ? snap.livePositionSec
                : 0;
            if (liveId && liveTs >= clientTs - 2500) {
              if (bestTrack && bestTrack.id === liveId) {
                if (livePos > 0.5) {
                  bestTime = livePos;
                }
              } else {
                const liveMatch =
                  bestQueue.find((t) => t.id === liveId) ||
                  externalTracksCache.get(liveId) ||
                  findTrackInAutoCatalogCache(liveId) ||
                  (snap.liveTitle
                    ? ({
                        id: liveId,
                        title: snap.liveTitle,
                        titleFa: snap.liveTitle,
                        artistId: "native-artist",
                        artistName: snap.liveArtist || "",
                        artistNameFa: snap.liveArtist || "",
                        artistAvatarColor: "#4F46E5",
                        album: "",
                        albumFa: "",
                        genre: "",
                        mood: "",
                        durationSec:
                          typeof snap.liveDurationSec === "number" && snap.liveDurationSec > 0
                            ? Math.round(snap.liveDurationSec)
                            : 0,
                        coverUrl: snap.liveCoverUrl || "",
                        audioUrl: "",
                        accentColor: "#4F46E5",
                        waveform: [],
                        hasLyrics: false,
                        lyricsSource: "none",
                        playsCount: 0,
                        likesCount: 0,
                        repostsCount: 0,
                        likedByMe: false,
                        repostedByMe: false,
                        createdAt: new Date().toISOString(),
                        qualityLabel: "Native",
                      } as Track)
                    : null);
                if (liveMatch) {
                  bestTrack = liveMatch;
                  bestTime = livePos;
                }
              }
            }

            if (bestTrack && (!currentTrackRef.current || bestTrack.id !== currentTrackRef.current.id || Math.abs(bestTime - currentTimeRef.current) > 1.5)) {
              userPausedIntentRef.current = true;
              setIsPlaying(false);
              isPlayingRef.current = false;
              setIsBuffering(false);
              isBufferingRef.current = false;
              clearPreservedPlaybackIntent();
              networkInterruptedResumeRef.current = null;
              currentTrackRef.current = bestTrack;
              setCurrentTrack(bestTrack);
              durationRef.current = bestTrack.durationSec || 0;
              setDuration(bestTrack.durationSec || 0);
              currentTimeRef.current = bestTime;
              lastValidProgressRef.current = { trackId: bestTrack.id, sec: bestTime };
              setCurrentTime(bestTime);
              if (bestQueue.length > 0) {
                queueRef.current = bestQueue;
                setQueue(bestQueue);
              }
              ensureAudioPrepared(bestTrack, bestTime);
              void loadLyricsForTrack(bestTrack.id, false);
              savePlayerState(bestTime);
            }
          })
          .catch(() => {
            nativeMountHydratingRef.current = false;
          });
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [ensureAudioPrepared, hydrateFromNativeAudioState, loadLyricsForTrack, savePlayerState]);

  // Listen for account reset on logout / token wipe to prevent leftover playback state
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleAccountReset = () => {
      try {
        localStorage.removeItem("soundify_player_state");
      } catch {}
      cancelAutoMixRef.current();
      localSessionStartedRef.current = false;
      const audio = getSingletonAudio();
      if (audio && !audio.paused) {
        audio.pause();
      }
      setIsPlaying(false);
      isPlayingRef.current = false;
    };

    window.addEventListener("soundify:account-reset", handleAccountReset);
    return () => {
      window.removeEventListener("soundify:account-reset", handleAccountReset);
    };
  }, []);

  // Soundify Connect Multi-Device Command Listener
  useEffect(() => {
    const unregister = registerCommandHandler((command, rawPayload) => {
      // 1. In a multi-tab browser session, follower tabs must yield command actuation to the Leader tab
      if (!isLeaderRef.current) {
        return;
      }

      const payloadObj = isRecord(rawPayload) ? rawPayload : {};
      const parsedCmd = parseRemoteCommand(command, payloadObj);
      if (!parsedCmd) {
        return;
      }

      const audio = getSingletonAudio();

      const resolveAndPlayRemoteTrack = (
        candidateTrack: Track | undefined,
        candidateTrackId: string | undefined,
        candidateQueue: Track[] | undefined,
        resumeSec: number,
        shouldPlay: boolean,
      ) => {
        const directMatch =
          candidateTrack && (!candidateTrackId || candidateTrack.id === candidateTrackId)
            ? candidateTrack
            : undefined;
        if (directMatch) {
          playTrack(directMatch, candidateQueue, resumeSec, shouldPlay, playbackContextIdRef.current);
          return;
        }
        const resolvedId = candidateTrackId || candidateTrack?.id;
        if (!resolvedId) {
          if (currentTrackRef.current) {
            playTrack(currentTrackRef.current, candidateQueue, resumeSec, shouldPlay, playbackContextIdRef.current);
          }
          return;
        }
        const inQueue = queueRef.current.find((t) => t.id === resolvedId);
        const cachedExt = externalTracksCache.get(resolvedId);
        if (inQueue) {
          playTrack(inQueue, candidateQueue, resumeSec, shouldPlay, playbackContextIdRef.current);
          return;
        }
        void api.getTrack(resolvedId).then((res) => {
          if (res?.track) {
            playTrack(res.track, candidateQueue, resumeSec, shouldPlay, playbackContextIdRef.current);
            return;
          }
          if (cachedExt) {
            playTrack(cachedExt, candidateQueue, resumeSec, shouldPlay, playbackContextIdRef.current);
          } else if (isExternalTrack(resolvedId)) {
            playTrack(synthesizeExternalTrack(resolvedId, candidateTrack), candidateQueue, resumeSec, shouldPlay, playbackContextIdRef.current);
          }
        }).catch(() => {
          if (cachedExt) {
            playTrack(cachedExt, candidateQueue, resumeSec, shouldPlay, playbackContextIdRef.current);
          } else if (isExternalTrack(resolvedId)) {
            playTrack(synthesizeExternalTrack(resolvedId, candidateTrack), candidateQueue, resumeSec, shouldPlay, playbackContextIdRef.current);
          }
        });
      };

      const stopOrPauseLocalAudio = () => {
        userPausedIntentRef.current = true;
        lastUserPauseAtRef.current = Date.now();
        const curr = currentTrackRef.current;
    const safeSec = Math.max(
      currentTimeRef.current || 0,
      curr && lastValidProgressRef.current.trackId === curr.id ? lastValidProgressRef.current.sec : 0,
    );
    if ((isBufferingRef.current || isRetryingPlayRef.current || Boolean(inFlightPlayTrackIdRef.current)) && curr && safeSec > 0.5) {
      pauseBufferingResumeRef.current = { trackId: curr.id, sec: safeSec };
      lastValidProgressRef.current = { trackId: curr.id, sec: safeSec };
      currentTimeRef.current = safeSec;
    }
    inFlightPlayTrackIdRef.current = null;
        playRequestIdRef.current += 1;
        isSettingSourceRef.current = false;
        isRetryingPlayRef.current = false;
        clearPreservedPlaybackIntent();
        if (nativeAudioActiveRef.current || isNativeAudioAvailable()) {
          void nativeAudioPause();
        }
        if (audio && !audio.paused) {
          audio.pause();
        }
        if (audioCtxRef.current?.state === "running") {
          void audioCtxRef.current.suspend().catch(() => {});
        }
        setIsBuffering(false);
        isBufferingRef.current = false;
        setIsPlaying(false);
        isPlayingRef.current = false;
      };

      if (parsedCmd.type === "TRANSFER") {
        if (parsedCmd.targetDeviceId === deviceId) {
          localSessionStartedRef.current = true;
          isThisDeviceActiveRef.current = true;
          const targetTrackId = parsedCmd.state?.trackId || parsedCmd.state?.track?.id || parsedCmd.trackId;
          const sameAsCurrent = !targetTrackId || targetTrackId === currentTrackRef.current?.id;
          const targetTrack =
            parsedCmd.state?.track ||
            parsedCmd.track ||
            (sameAsCurrent ? (currentTrackRef.current ?? undefined) : undefined);
          const resumeTime = typeof parsedCmd.state?.currentTime === "number" ? parsedCmd.state.currentTime : 0;
          const shouldPlay = parsedCmd.state?.isPlaying ?? true;
          resolveAndPlayRemoteTrack(targetTrack, targetTrackId, undefined, resumeTime, shouldPlay);
        } else {
          localSessionStartedRef.current = false;
          isThisDeviceActiveRef.current = false;
          nativeAudioActiveRef.current = false;
          nativeLoadedTrackIdRef.current = null;
          lastNativeStreamUrlRef.current = "";
          stopOrPauseLocalAudio();
        }
        return;
      }

      // 2. For all other actuation commands: if this device is NOT the active player (and was not targeted),
      // ignore the command locally so inactive remote controllers do not re-broadcast in an infinite ping-pong loop.
      const targetDeviceId = typeof payloadObj.targetDeviceId === "string" ? payloadObj.targetDeviceId : undefined;
      if (!isThisDeviceActiveRef.current && targetDeviceId !== deviceId) {
        return;
      }

      switch (parsedCmd.type) {
        case "PAUSE":
          stopOrPauseLocalAudio();
          break;
        case "PLAY":
          userPausedIntentRef.current = false;
          if (
            nativeAudioActiveRef.current &&
            nativeLoadedTrackIdRef.current &&
            lastNativeStreamUrlRef.current
          ) {
            setIsPlaying(true);
            isPlayingRef.current = true;
            void nativeAudioPlay();
          } else if (audio && audio.src) {
            if (audio.paused) {
              audio.play().catch(() => {});
            }
            setIsPlaying(true);
            isPlayingRef.current = true;
          } else if (currentTrackRef.current) {
            playTrack(currentTrackRef.current, undefined, currentTimeRef.current || 0, true, playbackContextIdRef.current);
          }
          break;
        case "TOGGLE_PLAY":
          togglePlay();
          break;
        case "SEEK":
          seek(parsedCmd.seconds);
          break;
        case "NEXT":
          next(Boolean(parsedCmd.auto));
          break;
        case "PREV":
          prev();
          break;
        case "SET_VOLUME":
          setVolume(parsedCmd.volume);
          break;
        case "SET_REPEAT":
          setRepeat(parsedCmd.repeat as RepeatMode);
          repeatRef.current = parsedCmd.repeat as RepeatMode;
          break;
        case "SET_SHUFFLE":
          setShuffle(parsedCmd.shuffle);
          shuffleRef.current = parsedCmd.shuffle;
          break;
        case "PLAY_TRACK":
          if (parsedCmd.trackId && currentTrackRef.current?.id === parsedCmd.trackId) {
            if (
              nativeAudioActiveRef.current &&
              nativeLoadedTrackIdRef.current === parsedCmd.trackId &&
              lastNativeStreamUrlRef.current
            ) {
              userPausedIntentRef.current = false;
              setIsPlaying(true);
              isPlayingRef.current = true;
              void nativeAudioPlay();
            } else if (audio && audio.src) {
              userPausedIntentRef.current = false;
              if (audio.paused) {
                audio.play().catch(() => {});
              }
              setIsPlaying(true);
              isPlayingRef.current = true;
            } else {
              resolveAndPlayRemoteTrack(parsedCmd.track, parsedCmd.trackId, parsedCmd.queue, 0, true);
            }
          } else {
            resolveAndPlayRemoteTrack(parsedCmd.track, parsedCmd.trackId, parsedCmd.queue, 0, true);
          }
          break;
        case "REQUEST_LOCAL_RELAY":
          if (
            parsedCmd.requesterDeviceId &&
            parsedCmd.requesterDeviceId !== deviceId &&
            currentTrackRef.current &&
            isDeviceLocalOnlyTrack(currentTrackRef.current, currentTrackRef.current.id)
          ) {
            void transferToDeviceRef.current(parsedCmd.requesterDeviceId, {
              track: currentTrackRef.current,
              trackId: currentTrackRef.current.id,
              currentTime: currentTimeRef.current || 0,
              isPlaying: isPlayingRef.current,
            });
          }
          break;
        default:
          assertNever(parsedCmd);
      }
    });

    return unregister;
  }, [registerCommandHandler, deviceId, playTrack, togglePlay, seek, next, prev, setVolume]);

  // Sync state from remote active device into local UI with timestamp-based drift compensation
  useEffect(() => {
    if (
      !isSyncEnabled ||
      isThisDeviceActive ||
      isThisDeviceActiveRef.current ||
      localSessionStartedRef.current ||
      !syncState?.track
    ) {
      return;
    }
    const audio = getSingletonAudio();
    if (
      (audio && !audio.paused) ||
      nativeAudioActiveRef.current ||
      isPlayingRef.current ||
      isBufferingRef.current ||
      userPausedIntentRef.current ||
      Boolean(inFlightPlayTrackIdRef.current) ||
      isSettingSourceRef.current ||
      Date.now() - lastUserTrackSwitchAtRef.current < 10_000
    ) {
      return;
    }
    if (syncState.activeDeviceId && activeDeviceId && syncState.activeDeviceId !== activeDeviceId) {
      return;
    }
    if (currentTrackRef.current?.id !== syncState.track.id) {
      const normalizedTrack = normalizeTrack(syncState.track);
      currentTrackRef.current = normalizedTrack;
      setCurrentTrack(normalizedTrack);
      setDuration(syncState.duration || normalizedTrack.durationSec || 0);
      durationRef.current = syncState.duration || normalizedTrack.durationSec || 0;
      void loadLyricsForTrack(normalizedTrack.id, false);

      // Immediately propagate updated remote metadata to native Android Notification shade & lockscreen
      const rawNonBlobCover =
        normalizedTrack.coverUrl && !normalizedTrack.coverUrl.startsWith("blob:")
          ? normalizedTrack.coverUrl
          : originalCoverUrlsRef.current[normalizedTrack.id] || "";
      const resolvedCover = rawNonBlobCover ? resolveMediaUrl(rawNonBlobCover) : "";
      let artworkSrc = "";
      try {
        artworkSrc = resolvedCover && !resolvedCover.startsWith("blob:")
          ? new URL(resolvedCover, window.location.origin).toString()
          : "";
      } catch {
        artworkSrc = resolvedCover && !resolvedCover.startsWith("blob:") ? resolvedCover : "";
      }
      void (async () => {
        const localBlobCover =
          normalizedTrack.coverUrl && normalizedTrack.coverUrl.startsWith("blob:")
            ? normalizedTrack.coverUrl
            : getCachedCoverBlobUrl(normalizedTrack.id) || (await getDownloadedCoverBlobUrl(normalizedTrack.id).catch(() => null));
        const inlineArtwork = localBlobCover ? await blobUrlToJpegDataUrl(localBlobCover, 256) : null;
        await updateAndroidMediaMetadata({
          title: normalizedTrack.title,
          artist: normalizedTrack.artistName,
          album: normalizedTrack.album,
          coverUrl: inlineArtwork || artworkSrc,
          duration: syncState.duration || normalizedTrack.durationSec || 0,
          trackId: normalizedTrack.id,
        });
      })();
      void updateAndroidPlaybackState({
        isPlaying: syncState.isPlaying,
        position: syncState.currentTime,
        duration: syncState.duration || normalizedTrack.durationSec || 0,
        playbackRate: 1,
      });
    }
    if (isPlayingRef.current !== syncState.isPlaying && Date.now() >= remotePlayStateLockUntilRef.current) {
      isPlayingRef.current = syncState.isPlaying;
      setIsPlaying(syncState.isPlaying);
      void updateAndroidPlaybackState({
        isPlaying: syncState.isPlaying,
        position: syncState.currentTime,
        duration: durationRef.current || syncState.duration || 0,
        playbackRate: 1,
      });
    }

    // Timestamp-based drift compensation: compute elapsed seconds since server timestamp
    const elapsedSec = syncState.isPlaying && syncState.updatedAt
      ? Math.max(0, (Date.now() - syncState.updatedAt) / 1000)
      : 0;
    const maxDur = durationRef.current || syncState.duration || Infinity;
    const compensatedTime = Math.min(maxDur, syncState.currentTime + elapsedSec);

    if (Math.abs(currentTimeRef.current - compensatedTime) > 1.2) {
      currentTimeRef.current = compensatedTime;
      setCurrentTime(compensatedTime);
    }
    if (!isThisDeviceActive && syncState.repeat && repeatRef.current !== syncState.repeat) {
      repeatRef.current = syncState.repeat;
      setRepeat(syncState.repeat);
      persistRepeatMode(syncState.repeat);
    }
    if (typeof syncState.shuffle === "boolean" && shuffleRef.current !== syncState.shuffle) {
      shuffleRef.current = syncState.shuffle;
      setShuffle(syncState.shuffle);
    }
    if (typeof syncState.volume === "number" && Math.abs(volumeRef.current - syncState.volume) > 0.05) {
      volumeRef.current = syncState.volume;
      setVolumeState(syncState.volume);
    }
  }, [activeDeviceId, isThisDeviceActive, isSyncEnabled, syncState, loadLyricsForTrack]);

  // Smooth local ticker when listening to remote playback (battery-aware: pauses UI updates when hidden)
  useEffect(() => {
    if (isThisDeviceActive || localSessionStartedRef.current || !isPlaying) return;
    return startForegroundInterval(() => {
      setCurrentTime((prev) => {
        const nextTime = prev + 0.25;
        const maxDur = durationRef.current || 0;
        const clamped = maxDur > 0 ? Math.min(maxDur, nextTime) : nextTime;
        currentTimeRef.current = clamped;
        return clamped;
      });
    }, 250);
  }, [isThisDeviceActive, isPlaying]);

  // Cross-tab coordination via BroadcastChannel
  useEffect(() => {
    if (typeof window === "undefined" || !("BroadcastChannel" in window)) return;
    const myTabId = getTabId();
    const channel = new BroadcastChannel("soundify-audio-sync");
    channelRef.current = channel;

    // Send query to see if there is an existing leader
    channel.postMessage({ type: "QUERY_LEADER", fromTabId: myTabId });

    // Election timer: if no leader responds in 220ms, this tab claims leadership and restores state
    const electionTimeout = setTimeout(() => {
      if (!leaderTabIdRef.current) {
        isLeaderRef.current = true;
        leaderTabIdRef.current = myTabId;
        const curr = currentTrackRef.current;
        if (curr) {
          ensureAudioPrepared(curr);
        }
      }
    }, 220);

    const onMessage = (event: MessageEvent<SyncMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "QUERY_LEADER") {
        if (isLeaderRef.current) {
          channel.postMessage({
            type: "LEADER_ANNOUNCE",
            leaderTabId: myTabId,
            track: currentTrackRef.current,
            queue: queueRef.current,
            isPlaying: isPlayingRef.current,
            currentTime: currentTimeRef.current,
            duration: durationRef.current,
            volume: volumeRef.current,
            muted: mutedRef.current,
            repeat: repeatRef.current,
            shuffle: shuffleRef.current,
            playbackRate: playbackRateRef.current,
            lyrics: lyricsRef.current,
            lyricsSource: lyricsSourceRef.current,
          });
        }
        return;
      }

      if (msg.type === "LEADER_ANNOUNCE" || msg.type === "LEADER_STATE_CHANGE") {
        if (msg.leaderTabId !== myTabId) {
          clearTimeout(electionTimeout);
          isLeaderRef.current = false;
          leaderTabIdRef.current = msg.leaderTabId;

          currentTrackRef.current = msg.track;
          setCurrentTrack(msg.track);

          queueRef.current = msg.queue;
          setQueue(msg.queue);

          isPlayingRef.current = msg.isPlaying;
          setIsPlaying(msg.isPlaying);

          currentTimeRef.current = msg.currentTime;
          setCurrentTime(msg.currentTime);

          durationRef.current = msg.duration;
          setDuration(msg.duration);

          volumeRef.current = msg.volume;
          setVolumeState(msg.volume);

          mutedRef.current = msg.muted;
          setMuted(msg.muted);

          repeatRef.current = msg.repeat;
          setRepeat(msg.repeat);

          shuffleRef.current = msg.shuffle;
          setShuffle(msg.shuffle);

          playbackRateRef.current = msg.playbackRate;
          setPlaybackRateState(msg.playbackRate);

          if (
            Array.isArray(msg.lyrics) &&
            msg.lyrics.length > 0 &&
            (!msg.track || msg.track.id === currentTrackRef.current?.id)
          ) {
            lyricsRef.current = msg.lyrics;
            setLyrics(msg.lyrics);
            lyricsSourceRef.current = msg.lyricsSource;
            setLyricsSource(msg.lyricsSource);
          }

          // Ensure secondary tab does not output physical sound
          const audio = getSingletonAudio();
          if (audio && !audio.paused) {
            audio.pause();
          }
        }
        return;
      }

      if (msg.type === "TIME_SYNC") {
        if (!isLeaderRef.current && msg.leaderTabId === leaderTabIdRef.current) {
          currentTimeRef.current = msg.currentTime;
          setCurrentTime(msg.currentTime);
          if (msg.duration > 0 && msg.duration !== durationRef.current) {
            durationRef.current = msg.duration;
            setDuration(msg.duration);
          }
          if (isPlayingRef.current !== msg.isPlaying) {
            isPlayingRef.current = msg.isPlaying;
            setIsPlaying(msg.isPlaying);
          }
        }
        return;
      }

      if (isLeaderRef.current) {
        if (msg.type === "COMMAND_PLAY_TRACK") {
          handlersRef.current.playTrack(msg.track, msg.newQueue);
          return;
        }
        if (msg.type === "COMMAND_TOGGLE_PLAY") {
          handlersRef.current.togglePlay();
          return;
        }
        if (msg.type === "COMMAND_SEEK") {
          handlersRef.current.seek(msg.seconds);
          return;
        }
        if (msg.type === "COMMAND_NEXT") {
          handlersRef.current.next(msg.fromEnded);
          return;
        }
        if (msg.type === "COMMAND_PREV") {
          handlersRef.current.prev();
          return;
        }
        if (msg.type === "COMMAND_SET_VOLUME") {
          handlersRef.current.setVolume(msg.volume);
          return;
        }
        if (msg.type === "COMMAND_TOGGLE_MUTE") {
          handlersRef.current.toggleMute();
          return;
        }
        if (msg.type === "COMMAND_TOGGLE_SHUFFLE") {
          handlersRef.current.toggleShuffle();
          return;
        }
        if (msg.type === "COMMAND_CYCLE_REPEAT") {
          handlersRef.current.cycleRepeat();
          return;
        }
        if (msg.type === "COMMAND_SET_RATE") {
          handlersRef.current.setPlaybackRate(msg.rate);
          return;
        }
      }

      if (msg.type === "LEADER_LEAVING") {
        if (!isLeaderRef.current && msg.leaderTabId === leaderTabIdRef.current) {
          // Stagger claim among secondary tabs based on deterministic tab priority
          let hash = 0;
          for (let i = 0; i < myTabId.length; i++) {
            hash = (hash * 31 + myTabId.charCodeAt(i)) & 0xffffffff;
          }
          const delay = Math.abs(hash % 70);

          setTimeout(() => {
            // If another tab already claimed leadership during the delay, defer
            if (leaderTabIdRef.current && leaderTabIdRef.current !== msg.leaderTabId && leaderTabIdRef.current !== myTabId) {
              return;
            }
            isLeaderRef.current = true;
            leaderTabIdRef.current = myTabId;
            channel.postMessage({ type: "CLAIM_LEADERSHIP", newLeaderTabId: myTabId });
            const audio = getSingletonAudio();
            if (audio && msg.track) {
              audio.src = resolveMediaUrl(msg.track.audioUrl);
              audio.currentTime = msg.currentTime;
              audio.volume = mutedRef.current ? 0 : volumeRef.current;
              audio.playbackRate = playbackRateRef.current;
              if (msg.isPlaying) {
                audio.play().catch(() => {
                  setIsPlaying(false);
                  isPlayingRef.current = false;
                });
              }
            }
          }, delay);
        }
        return;
      }

      if (msg.type === "CLAIM_LEADERSHIP") {
        if (msg.newLeaderTabId !== myTabId) {
          isLeaderRef.current = false;
          leaderTabIdRef.current = msg.newLeaderTabId;
          const audio = getSingletonAudio();
          if (audio && !audio.paused) {
            audio.pause();
          }
        }
        return;
      }
    };

    channel.addEventListener("message", onMessage);

    const onBeforeUnload = () => {
      if (isLeaderRef.current) {
        channel.postMessage({
          type: "LEADER_LEAVING",
          leaderTabId: myTabId,
          track: currentTrackRef.current,
          queue: queueRef.current,
          currentTime: currentTimeRef.current,
          isPlaying: isPlayingRef.current,
        });
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      clearTimeout(electionTimeout);
      window.removeEventListener("beforeunload", onBeforeUnload);
      channel.removeEventListener("message", onMessage);
      channel.close();
      channelRef.current = null;
    };
  }, [ensureAudioPrepared, getTabId]);

  const triggerExternalFallback = useCallback(
    async (curr: Track, resumePosSec = 0): Promise<boolean> => {
      const audio = getSingletonAudio();
      if (!audio || !isExternalTrack(curr)) return false;
      const isDownloaded = Boolean(resolveDownloadedTrackId(curr));
      if (isDownloaded || (!nativeAudioActiveRef.current && audio.src.startsWith("blob:"))) return false;

      const fallbackSeq = playRequestIdRef.current;
      const isStaleFallback = () =>
        playRequestIdRef.current !== fallbackSeq ||
        currentTrackRef.current?.id !== curr.id ||
        userPausedIntentRef.current;

      const attempts = refreshAttemptsRef.current[curr.id] || 0;
      const pendingMirrors = fallbackCandidatesRef.current[curr.id]?.length || 0;
      const maxAttempts = pendingMirrors > 0 ? 5 : 3;
      if (attempts >= maxAttempts) return false;
      refreshAttemptsRef.current[curr.id] = attempts + 1;

      const tried = triedFallbackUrlsRef.current[curr.id] ?? (triedFallbackUrlsRef.current[curr.id] = new Set());
      if (curr.audioUrl) tried.add(curr.audioUrl);
      if (curr.pageUrl) tried.add(curr.pageUrl);
      if (lastNativeStreamUrlRef.current) tried.add(lastNativeStreamUrlRef.current);

      let recovered = false;
      setIsBuffering(true);
      isBufferingRef.current = true;

      try {
        const { title: cleanT, artist: cleanA } = extractCleanTitleAndArtist(curr.title, curr.artistName);
        const canonical = extractCanonicalExternalUrl(curr.pageUrl || curr.audioUrl, curr.id);

        // Step 1 (First recovery attempt): For explicit pasted YouTube/SoundCloud links, retry/refresh
        // the EXACT canonical URL first before considering any alternate mirror.
        if (attempts === 0) {
          invalidateVerifiedPlayableStream(curr.id);
          if (curr.source === "spotify" || curr.source === "apple" || curr.source === "deezer") {
            invalidateSpotifyStreamCache(curr.id);
          }
          const skipYtId = extractYouTubeIdClient(canonical || curr.pageUrl || curr.audioUrl || curr.id);
          const isExplicitUserLink =
            (isExternalTrack(curr) && curr.source === "youtube" && Boolean(skipYtId)) ||
            (curr.source === "soundcloud" && Boolean(canonical?.includes("soundcloud.com/")));

          if (isExplicitUserLink) {
            try {
              if (skipYtId && isYouTubeDirectAvailable()) {
                await invalidateYouTubeStreamCache({ videoId: skipYtId });
                const refreshedYt = await resolveYouTubeStreamDirect(skipYtId, true).catch(() => null);
                if (isStaleFallback()) return false;
                if (refreshedYt?.url) {
                  rememberVerifiedPlayableStream(curr.id, {
                    url: refreshedYt.url,
                    userAgent: refreshedYt.userAgent,
                    mimeType: refreshedYt.mimeType,
                    source: "youtube",
                    pageUrl: canonical || curr.pageUrl,
                    durationSec: refreshedYt.durationSec || curr.durationSec,
                  });
                  await startNativeStreamForTrack(curr, refreshedYt.url, resumePosSec, fallbackSeq);
                  if (isStaleFallback()) return false;
                  setIsPlaying(true);
                  isPlayingRef.current = true;
                  broadcastLeaderState();
                  broadcastCurrentState();
                  noticeTypeRef.current = null;
                  setOfflineNotice(null);
                  recovered = true;
                  return true;
                }
              }
              if (canonical?.includes("soundcloud.com/") && isYouTubeDirectAvailable()) {
                await invalidateYouTubeStreamCache({ soundcloudUrl: canonical });
                const refreshedSc = await resolveSoundCloudStreamDirect(canonical, true).catch(() => null);
                if (isStaleFallback()) return false;
                if (refreshedSc?.url) {
                  rememberVerifiedPlayableStream(curr.id, {
                    url: refreshedSc.url,
                    userAgent: refreshedSc.userAgent,
                    mimeType: refreshedSc.mimeType,
                    protocol: refreshedSc.protocol,
                    source: "soundcloud",
                    pageUrl: canonical || curr.pageUrl,
                    durationSec: refreshedSc.durationSec || curr.durationSec,
                  });
                  await startNativeStreamForTrack(curr, refreshedSc.url, resumePosSec, fallbackSeq);
                  if (isStaleFallback()) return false;
                  setIsPlaying(true);
                  isPlayingRef.current = true;
                  broadcastLeaderState();
                  broadcastCurrentState();
                  noticeTypeRef.current = null;
                  setOfflineNotice(null);
                  recovered = true;
                  return true;
                }
              }
              if (!(isNativeAudioAvailable() && isYouTubeDirectAvailable())) {
                const refreshedExact = await api.refreshStreamUrl(
                  curr.id,
                  canonical || curr.pageUrl || curr.audioUrl || curr.id,
                  cleanT || curr.title,
                  cleanA || curr.artistName,
                );
                if (isStaleFallback()) return false;
                if (refreshedExact.ok && (refreshedExact.audioUrl || refreshedExact.streamUrl)) {
                  const rawRefreshed = refreshedExact.audioUrl
                    ? `${refreshedExact.audioUrl}${refreshedExact.audioUrl.includes("?") ? "&" : "?"}_t=${Date.now()}`
                    : refreshedExact.streamUrl;
                  const refreshedTrack: Track = {
                    ...curr,
                    audioUrl: rawRefreshed,
                    pageUrl: refreshedExact.canonicalUrl || curr.pageUrl || canonical,
                  };
                  currentTrackRef.current = refreshedTrack;
                  setCurrentTrack(refreshedTrack);
                  updateTrackInQueue(refreshedTrack);
                  externalTracksCache.set(curr.id, refreshedTrack);
                  const fbSource = resolveMediaUrl(refreshedTrack.audioUrl);
                  if (
                    isNativeAudioAvailable() &&
                    Boolean(fbSource) &&
                    (fbSource.startsWith("http://") || fbSource.startsWith("https://"))
                  ) {
                    await startNativeStreamForTrack(refreshedTrack, stripFastStartParam(fbSource), resumePosSec, fallbackSeq);
                    if (isStaleFallback()) return false;
                    setIsPlaying(true);
                    isPlayingRef.current = true;
                    broadcastLeaderState();
                    broadcastCurrentState();
                    noticeTypeRef.current = null;
                    setOfflineNotice(null);
                    recovered = true;
                    return true;
                  }
                }
              }
            } catch {}
            if (isStaleFallback()) return false;
          }

          if (isNativeAudioAvailable() && isYouTubeDirectAvailable()) {
            try {
              const directMirror = await resolveDirectMirrorOnDevice(curr, skipYtId);
              if (isStaleFallback()) return false;
              if (directMirror?.url) {
                const rescuedTrack: Track = {
                  ...curr,
                  source: directMirror.source,
                  pageUrl: directMirror.pageUrl || curr.pageUrl,
                  durationSec:
                    directMirror.durationSec && (!curr.durationSec || curr.durationSec === 210)
                      ? directMirror.durationSec
                      : curr.durationSec,
                };
                currentTrackRef.current = rescuedTrack;
                setCurrentTrack(rescuedTrack);
                updateTrackInQueue(rescuedTrack);
                externalTracksCache.set(curr.id, rescuedTrack);
                const rescuedStreamPayload = {
                  url: directMirror.url,
                  userAgent: directMirror.userAgent,
                  mimeType: directMirror.mimeType,
                  protocol: directMirror.protocol,
                  source: directMirror.source,
                  pageUrl: directMirror.pageUrl || curr.pageUrl,
                  durationSec: rescuedTrack.durationSec,
                };
                rememberVerifiedPlayableStream(rescuedTrack.id, rescuedStreamPayload);
                if (curr.id !== rescuedTrack.id) {
                  rememberVerifiedPlayableStream(curr.id, rescuedStreamPayload);
                }
                await startNativeStreamForTrack(rescuedTrack, directMirror.url, resumePosSec, fallbackSeq);
                if (isStaleFallback()) return false;
                setIsPlaying(true);
                isPlayingRef.current = true;
                broadcastLeaderState();
                broadcastCurrentState();
                noticeTypeRef.current = null;
                setOfflineNotice(null);
                recovered = true;
                return true;
              }
            } catch {}
            if (isStaleFallback()) return false;
          }

          if (!(isNativeAudioAvailable() && isYouTubeDirectAvailable())) {
            try {
              const refreshed = await api.refreshStreamUrl(
                curr.id,
                canonical || curr.pageUrl || curr.audioUrl || curr.id,
                cleanT || curr.title,
                cleanA || curr.artistName,
              );
              if (isStaleFallback()) return false;
              if (refreshed.ok && (refreshed.audioUrl || refreshed.streamUrl)) {
                const rawRefreshed = refreshed.audioUrl
                  ? `${refreshed.audioUrl}${refreshed.audioUrl.includes("?") ? "&" : "?"}_t=${Date.now()}`
                  : refreshed.streamUrl;
                const refreshedTrack: Track = {
                  ...curr,
                  audioUrl: rawRefreshed,
                  pageUrl: refreshed.canonicalUrl || curr.pageUrl || canonical,
                };
                if (isStaleFallback()) return false;
                currentTrackRef.current = refreshedTrack;
                setCurrentTrack(refreshedTrack);
                updateTrackInQueue(refreshedTrack);
                externalTracksCache.set(curr.id, refreshedTrack);
                const fbSource = resolveMediaUrl(refreshedTrack.audioUrl);
                const useNativeFallback =
                  isNativeAudioAvailable() &&
                  Boolean(fbSource) &&
                  (fbSource.startsWith("http://") || fbSource.startsWith("https://"));
                if (useNativeFallback) {
                  await startNativeStreamForTrack(refreshedTrack, stripFastStartParam(fbSource), resumePosSec, fallbackSeq);
                } else {
                  isSettingSourceRef.current = true;
                  audio.src = fbSource;
                  try { audio.load(); } catch {}
                  if (resumePosSec > 0) {
                    try { audio.currentTime = resumePosSec; } catch {}
                  }
                  await audio.play();
                  isSettingSourceRef.current = false;
                  setIsBuffering(false);
                  isBufferingRef.current = false;
                }
                if (isStaleFallback()) return false;
                setIsPlaying(true);
                isPlayingRef.current = true;
                broadcastLeaderState();
                broadcastCurrentState();
                noticeTypeRef.current = null;
                setOfflineNotice(null);
                recovered = true;
                return true;
              }
            } catch {}
          }
          if (isStaleFallback()) return false;
        }

        // Native on-device direct engine must never fall back to backend searchExternal / stream proxy
        if (isNativeAudioAvailable() && isYouTubeDirectAvailable()) return false;

        // Step 2: Populate & iterate verified cross-platform mirror queue (opposite provider prioritized)
        const fallbackQuery = `${cleanA ? `${cleanA} ` : ""}${cleanT}`.trim();
        if (!fallbackQuery) return false;

        if (!fallbackCandidatesRef.current[curr.id]) {
          const collected: Array<{
            source: "soundcloud" | "youtube";
            audioUrl: string;
            pageUrl?: string;
            coverUrl?: string;
          }> = [];

          const [scRes, ytRes] = await Promise.allSettled([
            api.searchExternal(fallbackQuery, "soundcloud", 8),
            api.searchExternal(fallbackQuery, "youtube", 8),
          ]);
          if (isStaleFallback()) return false;

          const scItems = scRes.status === "fulfilled" && scRes.value.results ? scRes.value.results : [];
          const ytItems = ytRes.status === "fulfilled" && ytRes.value.results ? ytRes.value.results : [];

          const currentYtId = extractYouTubeIdClient(curr.pageUrl || curr.audioUrl || curr.id);
          const orderedBatches: Array<{ source: "soundcloud" | "youtube"; items: Track[] }> =
            curr.source === "soundcloud"
              ? [
                  { source: "youtube", items: ytItems },
                  { source: "soundcloud", items: scItems },
                ]
              : [
                  { source: "soundcloud", items: scItems },
                  { source: "youtube", items: ytItems },
                ];

          const seenUrls = new Set<string>(tried);
          for (const batch of orderedBatches) {
            for (const r of batch.items) {
              if (!r.audioUrl || r.id === curr.id) continue;
              if (seenUrls.has(r.audioUrl) || (r.pageUrl && seenUrls.has(r.pageUrl))) continue;
              if (batch.source === "youtube") {
                const rId = extractYouTubeIdClient(r.pageUrl || r.audioUrl || r.id);
                if (currentYtId && rId && rId === currentYtId) continue;
              }
              if (
                !isMatchingExternalFallback(
                  curr.title,
                  curr.artistName,
                  r.title,
                  r.artistName,
                  curr.durationSec,
                  r.durationSec,
                )
              ) {
                continue;
              }
              seenUrls.add(r.audioUrl);
              if (r.pageUrl) seenUrls.add(r.pageUrl);
              collected.push({
                source: batch.source,
                audioUrl: r.audioUrl,
                pageUrl: r.pageUrl || curr.pageUrl,
                coverUrl: r.coverUrl || curr.coverUrl,
              });
            }
          }
          fallbackCandidatesRef.current[curr.id] = collected.slice(0, 5);
        }

        const queueList = fallbackCandidatesRef.current[curr.id] || [];
        const nextCandidate = queueList.shift();
        if (nextCandidate) {
          if (isStaleFallback()) return false;
          tried.add(nextCandidate.audioUrl);
          if (nextCandidate.pageUrl) tried.add(nextCandidate.pageUrl);
          const fallbackTrack: Track = {
            ...curr,
            source: nextCandidate.source,
            audioUrl: nextCandidate.audioUrl,
            pageUrl: nextCandidate.pageUrl || curr.pageUrl,
            coverUrl: nextCandidate.coverUrl || curr.coverUrl,
          };
          currentTrackRef.current = fallbackTrack;
          setCurrentTrack(fallbackTrack);
          updateTrackInQueue(fallbackTrack);
          externalTracksCache.set(curr.id, fallbackTrack);
          const fbSource = resolveMediaUrl(fallbackTrack.audioUrl);
          const useNativeFallback =
            isNativeAudioAvailable() &&
            Boolean(fbSource) &&
            (fbSource.startsWith("http://") || fbSource.startsWith("https://"));
          if (useNativeFallback) {
            let nativeTargetUrl = stripFastStartParam(fbSource);
            if (isYouTubeDirectAvailable()) {
              const candYtId = extractYouTubeIdClient(nextCandidate.pageUrl || nextCandidate.audioUrl);
              if (candYtId) {
                const directYt = await resolveYouTubeStreamDirect(candYtId).catch(() => null);
                if (directYt?.url) nativeTargetUrl = directYt.url;
              } else if (
                nextCandidate.pageUrl &&
                (nextCandidate.pageUrl.includes("soundcloud.com/") || nextCandidate.pageUrl.includes("api.soundcloud.com/tracks/"))
              ) {
                const directSc = await resolveSoundCloudStreamDirect(nextCandidate.pageUrl).catch(() => null);
                if (directSc?.url) nativeTargetUrl = directSc.url;
              }
              if (isStaleFallback()) return false;
            }
            await startNativeStreamForTrack(fallbackTrack, nativeTargetUrl, resumePosSec, fallbackSeq);
          } else {
            isSettingSourceRef.current = true;
            audio.src = fbSource;
            try { audio.load(); } catch {}
            await audio.play();
            isSettingSourceRef.current = false;
            setIsBuffering(false);
            isBufferingRef.current = false;
          }
          if (isStaleFallback()) return false;
          setIsPlaying(true);
          isPlayingRef.current = true;
          broadcastLeaderState();
          broadcastCurrentState();
          noticeTypeRef.current = null;
          setOfflineNotice(null);
          recovered = true;
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        if (!recovered && !isStaleFallback()) {
          setIsBuffering(false);
          isBufferingRef.current = false;
        }
      }
    },
    [broadcastCurrentState, broadcastLeaderState, startNativeStreamForTrack, updateTrackInQueue],
  );

  // Setup persistent singleton <audio> element events
  useEffect(() => {
    if (audioDeckVersion < 0) return;
    const audio = getSingletonAudio();
    if (!audio) return;
    if (document.body && !document.body.contains(audio)) {
      document.body.appendChild(audio);
    }

    const onPlay = () => {
      if (audio !== getSingletonAudio() || nativeAudioActiveRef.current) return;
      if (audioCtxRef.current?.state === "suspended") {
        void audioCtxRef.current.resume().catch(() => {});
      }
      localSessionStartedRef.current = true;
      if ((!isThisDeviceActiveRef.current || activeDeviceIdRef.current !== deviceId) && currentTrackRef.current) {
        isThisDeviceActiveRef.current = true;
        void claimThisDevice({
          track: currentTrackRef.current,
          trackId: currentTrackRef.current.id,
          isPlaying: true,
          currentTime: audio.currentTime,
          duration: audio.duration || durationRef.current || currentTrackRef.current.durationSec || 0,
          volume: volumeRef.current,
          repeat: repeatRef.current,
          shuffle: shuffleRef.current,
        });
      }
      setIsPlaying(true);
      isPlayingRef.current = true;
      broadcastLeaderState();
      broadcastCurrentState();
      void updateAndroidPlaybackState({
        isPlaying: true,
        position: audio.currentTime,
        duration: audio.duration || durationRef.current || 0,
        playbackRate: audio.playbackRate || 1,
      });
    };
    const onPlaying = () => {
      if (audio !== getSingletonAudio() || nativeAudioActiveRef.current) return;
      isSettingSourceRef.current = false;
      isRetryingPlayRef.current = false;
      setIsBuffering(false);
      isBufferingRef.current = false;
      if (bufferingDebounceTimerRef.current) {
        clearTimeout(bufferingDebounceTimerRef.current);
        bufferingDebounceTimerRef.current = null;
      }
      if (stallProbeTimerRef.current) {
        clearTimeout(stallProbeTimerRef.current);
        stallProbeTimerRef.current = null;
      }
      reportNetworkSuccess();
      setOfflineNotice(null);
      if (!isPlayingRef.current) {
        setIsPlaying(true);
        isPlayingRef.current = true;
      }
    };
    const onStalledOrWaiting = () => {
      if (audio !== getSingletonAudio() || nativeAudioActiveRef.current) return;
      // Keep UI in playing/buffering state during VPN/mobile network stalls instead of auto-pausing
      const curr = currentTrackRef.current;
      if (curr && !userPausedIntentRef.current && (isPlayingRef.current || isRetryingPlayRef.current)) {
        const probeStartPos = audio.currentTime || 0;
        preservePlaybackIntent(curr.id, probeStartPos || currentTimeRef.current, true);

        // If playback already started (>0.25s), debounce the buffering spinner by 450ms so brief
        // fastStart chunk handoffs at ~1s never flash loading -> playing -> resume in the UI.
        if (probeStartPos > 0.25) {
          if (!bufferingDebounceTimerRef.current && !isBufferingRef.current) {
            bufferingDebounceTimerRef.current = setTimeout(() => {
              bufferingDebounceTimerRef.current = null;
              if (
                currentTrackRef.current?.id === curr.id &&
                !userPausedIntentRef.current &&
                (isPlayingRef.current || isRetryingPlayRef.current) &&
                !audio.paused &&
                audio.readyState < 3
              ) {
                setIsBuffering(true);
                isBufferingRef.current = true;
              }
            }, 450);
          }
        } else {
          setIsBuffering(true);
          isBufferingRef.current = true;
        }

        if (!stallProbeTimerRef.current) {
          const probeDelayMs = probeStartPos > 0.5 ? 9000 : 2800;
          stallProbeTimerRef.current = setTimeout(() => {
            stallProbeTimerRef.current = null;
            const stillStuckAtSamePos = Math.abs((audio.currentTime || 0) - probeStartPos) < 0.05;
            if (
              !userPausedIntentRef.current &&
              (isPlayingRef.current || isRetryingPlayRef.current) &&
              audio.readyState < 3 &&
              stillStuckAtSamePos
            ) {
              if (probeStartPos <= 0.5 && isExternalTrack(curr) && audio.readyState < 2 && !audio.src.startsWith("blob:")) {
                void triggerExternalFallback(curr);
              } else {
                void triggerImmediateNetworkProbe();
              }
            }
          }, probeDelayMs);
        }
      }
    };
    const onPause = () => {
      if (audio !== getSingletonAudio() || nativeAudioActiveRef.current) return;
      if (autoMixStartedRef.current && !userPausedIntentRef.current) return;
      // Ignore synthetic pause events fired by the browser during audio.src swaps or active retries
      if (isSettingSourceRef.current || isRetryingPlayRef.current) {
        return;
      }
      if (bufferingDebounceTimerRef.current) {
        clearTimeout(bufferingDebounceTimerRef.current);
        bufferingDebounceTimerRef.current = null;
      }
      setIsBuffering(false);
      isBufferingRef.current = false;
      // Battery optimization: suspend WebAudio DSP thread immediately when paused
      if (audioCtxRef.current?.state === "running") {
        void audioCtxRef.current.suspend().catch(() => {});
      }
      setIsPlaying(false);
      isPlayingRef.current = false;
      const playbackPos = audio.currentTime;
      currentTimeRef.current = playbackPos;
      setCurrentTime(playbackPos);
      savePlayerState(playbackPos);
      broadcastLeaderState();
      broadcastCurrentState();
      void updateAndroidPlaybackState({
        isPlaying: false,
        position: playbackPos,
        duration: audio.duration || durationRef.current || 0,
        playbackRate: audio.playbackRate || 1,
      });
    };
    let lastTimeUpdate = 0;
    const onTimeUpdate = () => {
      if (audio !== getSingletonAudio() || nativeAudioActiveRef.current) return;
      const playbackPos = audio.currentTime;
      currentTimeRef.current = playbackPos;
      const now = performance.now();

      if (playbackPos > lastAdvancingPlaybackPosRef.current + 0.05 && !audio.paused) {
        lastAdvancingPlaybackPosRef.current = playbackPos;
        if (bufferingDebounceTimerRef.current) {
          clearTimeout(bufferingDebounceTimerRef.current);
          bufferingDebounceTimerRef.current = null;
        }
        if (isBufferingRef.current) {
          setIsBuffering(false);
          isBufferingRef.current = false;
        }
        if (stallProbeTimerRef.current && audio.readyState >= 3) {
          clearTimeout(stallProbeTimerRef.current);
          stallProbeTimerRef.current = null;
        }
      } else if (playbackPos < lastAdvancingPlaybackPosRef.current) {
        lastAdvancingPlaybackPosRef.current = playbackPos;
      }

      // Battery & thermal optimization: skip React UI re-renders 4x/sec while app is in background / multitasking / screen locked
      const inForeground = isAppInForeground() && (typeof document === "undefined" || !document.hidden);
      if (inForeground) {
        // Throttle React state updates to at most once every 250ms
        if (now - lastTimeUpdate >= 250) {
          lastTimeUpdate = now;
          setCurrentTime(playbackPos);
        }
      }

      // Throttle player state persistence updates to every 2 seconds
      if (Math.abs(playbackPos - lastSavedStateTimeRef.current) >= 2) {
        lastSavedStateTimeRef.current = playbackPos;
        savePlayerState(playbackPos);
      }

      // Periodic Soundify Connect state broadcast (every 4 seconds while active to reduce battery wakeups)
      if (isThisDeviceActiveRef.current && isPlayingRef.current && currentTrackRef.current) {
        if (now - lastBroadcastTimeRef.current >= 4000) {
          lastBroadcastTimeRef.current = now;
          broadcastCurrentState();
        }
      }

      if (isLeaderRef.current && channelRef.current) {
        if (now - lastTimeSyncSentRef.current > 250) {
          lastTimeSyncSentRef.current = now;
          channelRef.current.postMessage({
            type: "TIME_SYNC",
            leaderTabId: getTabId(),
            currentTime: playbackPos,
            duration: audio.duration || durationRef.current,
            isPlaying: !audio.paused,
          });
        }
      }

      const curr = currentTrackRef.current;
      if (curr && isPlayingRef.current && !audio.paused) {
        const wallNow = Date.now();
        const prevAcc = replaySecondsAccumRef.current;
        if (!prevAcc || prevAcc.trackId !== curr.id) {
          if (prevAcc && prevAcc.pendingSec >= 2) {
            recordReplaySeconds(prevAcc.track, Math.round(prevAcc.pendingSec));
          }
          replaySecondsAccumRef.current = { trackId: curr.id, track: curr, lastWallMs: wallNow, pendingSec: 0 };
        } else {
          const deltaSec = (wallNow - prevAcc.lastWallMs) / 1000;
          prevAcc.lastWallMs = wallNow;
          if (deltaSec > 0 && deltaSec <= 5) {
            prevAcc.pendingSec += deltaSec;
            if (prevAcc.pendingSec >= 5) {
              const flush = Math.floor(prevAcc.pendingSec);
              prevAcc.pendingSec -= flush;
              recordReplaySeconds(curr, flush);
            }
          }
        }
      }
      if (curr && playbackPos >= 3 && recordedPlayForIdRef.current !== curr.id) {
        recordedPlayForIdRef.current = curr.id;
        recordListeningEvent(curr);
        void api
          .recordPlay(curr.id)
          .then((res) => {
            setCurrentTrack((prevTrack) =>
              prevTrack?.id === curr.id ? { ...prevTrack, playsCount: res.playsCount } : prevTrack,
            );
          })
          .catch(() => {});
      }

      // Proactive pre-buffering of the upcoming track in the queue once current track is playing comfortably (>12s)
      if (
        curr &&
        playbackPos >= 12 &&
        isPlayingRef.current &&
        isAppInForeground() &&
        (typeof document === "undefined" || !document.hidden)
      ) {
        const q = queueRef.current;
        if (q.length > 1) {
          const curIdx = q.findIndex((item) => item.id === curr.id);
          if (curIdx >= 0 && curIdx < q.length - 1) {
            void prebufferTrack(q[curIdx + 1]);
          } else if (repeatRef.current === "all" && q.length > 0) {
            void prebufferTrack(q[0]);
          }
        }
      }

      if (curr && isPlayingRef.current) {
        if (
          Number.isFinite(audio.duration) &&
          audio.duration > 1 &&
          Math.abs(durationRef.current - audio.duration) > 0.35
        ) {
          durationRef.current = audio.duration;
          setDuration(audio.duration);
        }
        checkAutoMixProgressRef.current(
          playbackPos,
          audio.duration || durationRef.current || curr.durationSec || 0,
        );
      }
    };
    const onLoadedMetadata = () => {
      if (audio !== getSingletonAudio() || nativeAudioActiveRef.current) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        const roundedDur = Math.round(audio.duration);
        durationRef.current = audio.duration;
        setDuration(audio.duration);
        const curr = currentTrackRef.current;
        if (curr && (curr.durationSec <= 0 || Math.abs(curr.durationSec - roundedDur) > 2)) {
          const updatedCurr = { ...curr, durationSec: roundedDur };
          currentTrackRef.current = updatedCurr;
          setCurrentTrack(updatedCurr);
          updateTrackInQueue(updatedCurr);
          void updateDownloadedTrackMetadata(curr.id, { durationSec: roundedDur }).catch(() => false);
        }
        broadcastLeaderState();
      }
    };

    const onError = async () => {
      if (audio !== getSingletonAudio() || nativeAudioActiveRef.current) return;
      if (isRetryingPlayRef.current || userPausedIntentRef.current) {
        // Retry engine is actively handling transient network/VPN hiccups or user paused
        return;
      }
      const curr = currentTrackRef.current;
      if (!curr) {
        setIsPlaying(false);
        isPlayingRef.current = false;
        broadcastLeaderState();
        return;
      }
      const errSeq = playRequestIdRef.current;
      const isStaleErr = () =>
        playRequestIdRef.current !== errSeq ||
        userPausedIntentRef.current ||
        currentTrackRef.current?.id !== curr.id;

      if (!userPausedIntentRef.current) {
        preservePlaybackIntent(curr.id, audio.currentTime || currentTimeRef.current, true);
      }

      // Proactive offline fallback: If this track is downloaded locally, switch audio.src immediately
      const matchedOfflineId = await resolveDownloadedTrackIdAsync(curr);
      if (isStaleErr()) return;
      const isDownloaded = Boolean(matchedOfflineId);

      if (isDownloaded) {
        try {
          const blobUrl = await getDownloadedTrackBlobUrl(matchedOfflineId || curr.id);
          if (isStaleErr()) return;
          if (blobUrl && audio.src !== blobUrl) {
            const resumePos = currentTimeRef.current || 0;
            audio.src = blobUrl;
            if (resumePos > 0) {
              const onMeta = () => {
                try {
                  audio.currentTime = resumePos;
                } catch {}
                audio.removeEventListener("loadedmetadata", onMeta);
              };
              audio.addEventListener("loadedmetadata", onMeta);
            }
            await audio.play();
            if (isStaleErr()) return;
            setIsPlaying(true);
            isPlayingRef.current = true;
            broadcastLeaderState();
            broadcastCurrentState();
            return;
          }
        } catch {
          // If offline blob fallback fails, notify user about saved file error
        }
        if (isStaleErr()) return;
        setOfflineNotice(
          lang === "fa"
            ? "خطا در بارگذاری فایل صوتی ذخیره‌شده برای پخش آفلاین"
            : "Error loading saved audio file for offline playback",
        );
        setIsPlaying(false);
        isPlayingRef.current = false;
        broadcastLeaderState();
        return;
      }

      // Track is an ONLINE streaming track (!isDownloaded)
      // NEVER show offlinePlaybackNotice ("این قطعه دانلود نشده است...") for online tracks!
      const isExternal = isExternalTrack(curr);

      if (isExternal && !isAndroidNative()) {
        const attempts = refreshAttemptsRef.current[curr.id] || 0;
        if (attempts < 2) {
          refreshAttemptsRef.current[curr.id] = attempts + 1;
          const resumeTime = currentTimeRef.current;
          const canonical = extractCanonicalExternalUrl(curr.pageUrl || curr.audioUrl, curr.id);

          api
            .refreshStreamUrl(curr.id, canonical || curr.pageUrl || curr.audioUrl || curr.id)
            .then(async (res) => {
              if (isStaleErr()) return;
              if (res.ok && (res.audioUrl || res.streamUrl)) {
                const refreshedTrack: Track = {
                  ...curr,
                  audioUrl: res.audioUrl
                    ? `${res.audioUrl}${res.audioUrl.includes("?") ? "&" : "?"}_t=${Date.now()}`
                    : res.streamUrl,
                  pageUrl: res.canonicalUrl || curr.pageUrl || canonical,
                };
                if (isStaleErr()) return;
                currentTrackRef.current = refreshedTrack;
                setCurrentTrack(refreshedTrack);
                updateTrackInQueue(refreshedTrack);
                externalTracksCache.set(refreshedTrack.id, refreshedTrack);

                const finalSource = resolveMediaUrl(refreshedTrack.audioUrl);
                isSettingSourceRef.current = true;
                audio.src = finalSource;

                if (resumeTime > 0) {
                  const onMeta = () => {
                    try {
                      audio.currentTime = resumeTime;
                    } catch {}
                    audio.removeEventListener("loadedmetadata", onMeta);
                  };
                  audio.addEventListener("loadedmetadata", onMeta);
                }

                try {
                  await audio.play();
                  if (isStaleErr()) return;
                  isSettingSourceRef.current = false;
                  setIsPlaying(true);
                  isPlayingRef.current = true;
                  broadcastLeaderState();
                  broadcastCurrentState();
                  setOfflineNotice(null);
                  return;
                } catch {
                  if (isStaleErr()) return;
                  // Fallback: direct streamUrl if proxy fails and direct is non-googlevideo (or not domestic blocked)
                  if (
                    res.streamUrl &&
                    res.audioUrl &&
                    finalSource !== res.streamUrl &&
                    !res.streamUrl.includes("googlevideo.com")
                  ) {
                    try {
                      isSettingSourceRef.current = true;
                      audio.src = res.streamUrl;
                      await audio.play();
                      if (isStaleErr()) return;
                      isSettingSourceRef.current = false;
                      setIsPlaying(true);
                      isPlayingRef.current = true;
                      broadcastLeaderState();
                      broadcastCurrentState();
                      setOfflineNotice(null);
                      return;
                    } catch {}
                  }
                }
              }

              if (isStaleErr()) return;
              // Multi-candidate resilient fallback across SoundCloud and YouTube (runs if refresh returned no url OR if playing refreshed url failed)
              const { title: cleanT, artist: cleanA } = extractCleanTitleAndArtist(curr.title, curr.artistName);
                const fallbackQuery = `${cleanA ? `${cleanA} ` : ""}${cleanT}`.trim();
                if (fallbackQuery) {
                  const fallbackCandidates: Array<{
                    source: "soundcloud" | "youtube";
                    audioUrl: string;
                    pageUrl?: string;
                    coverUrl?: string;
                  }> = [];

                  const [scRes, ytRes] = await Promise.allSettled([
                    curr.source !== "soundcloud"
                      ? api.searchExternal(fallbackQuery, "soundcloud", 3)
                      : Promise.resolve({ results: [] as Track[] }),
                    api.searchExternal(fallbackQuery, "youtube", 3),
                  ]);
                  if (isStaleErr()) return;

                  if (scRes.status === "fulfilled" && scRes.value.results) {
                    for (const r of scRes.value.results) {
                      if (
                        r.audioUrl &&
                        isMatchingExternalFallback(
                          curr.title,
                          curr.artistName,
                          r.title,
                          r.artistName,
                          curr.durationSec,
                          r.durationSec,
                        )
                      ) {
                        fallbackCandidates.push({
                          source: "soundcloud",
                          audioUrl: r.audioUrl,
                          pageUrl: r.pageUrl || curr.pageUrl,
                          coverUrl: r.coverUrl || curr.coverUrl,
                        });
                      }
                    }
                  }

                  const currentYtId = extractYouTubeIdClient(curr.pageUrl || curr.audioUrl || curr.id);
                  if (ytRes.status === "fulfilled" && ytRes.value.results) {
                    for (const r of ytRes.value.results) {
                      const rId = extractYouTubeIdClient(r.pageUrl || r.audioUrl || r.id);
                      if (
                        r.audioUrl &&
                        (!rId || rId !== currentYtId) &&
                        r.id !== curr.id &&
                        isMatchingExternalFallback(
                          curr.title,
                          curr.artistName,
                          r.title,
                          r.artistName,
                          curr.durationSec,
                          r.durationSec,
                        )
                      ) {
                        fallbackCandidates.push({
                          source: "youtube",
                          audioUrl: r.audioUrl,
                          pageUrl: r.pageUrl || curr.pageUrl,
                          coverUrl: r.coverUrl || curr.coverUrl,
                        });
                      }
                    }
                  }

                  if (curr.source === "soundcloud" && fallbackCandidates.length === 0) {
                    try {
                      const scSearch = await api.searchExternal(fallbackQuery, "soundcloud", 3);
                      if (isStaleErr()) return;
                      if (scSearch.results) {
                        for (const r of scSearch.results) {
                          if (
                            r.audioUrl &&
                            r.audioUrl !== curr.audioUrl &&
                            isMatchingExternalFallback(
                              curr.title,
                              curr.artistName,
                              r.title,
                              r.artistName,
                              curr.durationSec,
                              r.durationSec,
                            )
                          ) {
                            fallbackCandidates.push({
                              source: "soundcloud",
                              audioUrl: r.audioUrl,
                              pageUrl: r.pageUrl || curr.pageUrl,
                              coverUrl: r.coverUrl || curr.coverUrl,
                            });
                          }
                        }
                      }
                    } catch {}
                  }

                  for (const candidate of fallbackCandidates) {
                    if (isStaleErr()) return;
                    try {
                      const fallbackTrack: Track = {
                        ...curr,
                        source: candidate.source,
                        audioUrl: candidate.audioUrl,
                        pageUrl: candidate.pageUrl || curr.pageUrl,
                        coverUrl: candidate.coverUrl || curr.coverUrl,
                      };
                      currentTrackRef.current = fallbackTrack;
                      setCurrentTrack(fallbackTrack);
                      updateTrackInQueue(fallbackTrack);
                      externalTracksCache.set(curr.id, fallbackTrack);
                      const fbSource = resolveMediaUrl(fallbackTrack.audioUrl);
                      isSettingSourceRef.current = true;
                      audio.src = fbSource;
                      await audio.play();
                      if (isStaleErr()) return;
                      isSettingSourceRef.current = false;
                      setIsPlaying(true);
                      isPlayingRef.current = true;
                      broadcastLeaderState();
                      broadcastCurrentState();
                      noticeTypeRef.current = null;
                      setOfflineNotice(null);
                      return;
                    } catch {}
                  }
                }
                if (isStaleErr()) return;
                setIsPlaying(false);
                isPlayingRef.current = false;
                setIsBuffering(false);
                isBufferingRef.current = false;
                broadcastLeaderState();
                noticeTypeRef.current = null;
                setOfflineNotice(null);
            })
            .catch(() => {
              if (isStaleErr()) return;
              setIsPlaying(false);
              isPlayingRef.current = false;
              setIsBuffering(false);
              isBufferingRef.current = false;
              broadcastLeaderState();
              noticeTypeRef.current = null;
              setOfflineNotice(null);
            });
          return;
        }
      }

      setIsPlaying(false);
      isPlayingRef.current = false;
      setIsBuffering(false);
      isBufferingRef.current = false;
      broadcastLeaderState();
      const isExternalFailed = isExternalTrack(curr);
      if (!isExternalFailed) {
        notifyServerConnectivityIssue();
        const isServerDown = getServerConnectivityStatus() === "vpn_or_server_down" || getServerConnectivityStatus() === "offline";
        noticeTypeRef.current = "stream";
        setOfflineNotice(
          isServerDown
            ? (lang === "fa"
                ? "عدم برقراری ارتباط با سرور - اتصال اینترنت یا وضعیت فیلترشکن خود را بررسی کنید"
                : "Cannot connect to server - check internet connection or VPN status")
            : (lang === "fa"
                ? "خطا در پخش قطعه صوتی آنلاین - لطفاً اتصال اینترنت یا وضعیت سرور را بررسی کنید"
                : "Error playing online audio track - please check connection or server status"),
        );
      } else {
        noticeTypeRef.current = null;
        setOfflineNotice(null);
      }
    };

    audio.addEventListener("play", onPlay);
    audio.addEventListener("playing", onPlaying);
    audio.addEventListener("waiting", onStalledOrWaiting);
    audio.addEventListener("stalled", onStalledOrWaiting);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("durationchange", onLoadedMetadata);
    audio.addEventListener("error", onError);

    const unsubApp = subscribeToAppState((inFg) => {
      if (!inFg) {
        savePlayerState(currentTimeRef.current);
        return;
      }
      if (isNativeAudioAvailable()) {
        const nowMs = Date.now();
        if (nowMs - lastForegroundNativeSyncAtRef.current < 1_000) {
          return;
        }
        lastForegroundNativeSyncAtRef.current = nowMs;
        const syncSeq = playRequestIdRef.current;
        void nativeAudioGetState().then((st) => {
          if (playRequestIdRef.current !== syncSeq) return;
          if (
            inFlightPlayTrackIdRef.current ||
            isSettingSourceRef.current ||
            Date.now() - lastUserTrackSwitchAtRef.current < 3_500 ||
            Date.now() - nativeStopIssuedAtRef.current < 3_500
          ) {
            return;
          }
          const webAudioPlaying = Boolean(audio && !audio.paused && !audio.ended);
          if (st && st.active && !webAudioPlaying) {
            hydrateFromNativeAudioState(st);
          } else if (nativeAudioActiveRef.current && (!st || !st.active)) {
            nativeAudioActiveRef.current = false;
            nativeLoadedTrackIdRef.current = null;
            setIsPlaying(false);
            isPlayingRef.current = false;
            setIsBuffering(false);
            isBufferingRef.current = false;
          } else if (audio) {
            currentTimeRef.current = audio.currentTime;
            setCurrentTime(audio.currentTime);
          }
        }).catch(() => {});
      } else if (audio) {
        currentTimeRef.current = audio.currentTime;
        setCurrentTime(audio.currentTime);
      }
    });

    const onPageHideOrVisibility = () => {
      if (document.visibilityState === "hidden") {
        savePlayerState(currentTimeRef.current);
        if (!isPlayingRef.current) {
          clearPreservedPlaybackIntent();
          networkInterruptedResumeRef.current = null;
        }
      } else if (document.visibilityState === "visible" && isNativeAudioAvailable()) {
        const activeWebAudio = getSingletonAudio();
        const webAudioPlaying = Boolean(activeWebAudio && !activeWebAudio.paused && !activeWebAudio.ended);
        if (
          webAudioPlaying ||
          inFlightPlayTrackIdRef.current ||
          isSettingSourceRef.current ||
          Date.now() - lastUserTrackSwitchAtRef.current < 4_500 ||
          Date.now() - nativeStopIssuedAtRef.current < 4_500
        ) {
          return;
        }
        const nowMs = Date.now();
        if (nowMs - lastForegroundNativeSyncAtRef.current < 1_000) {
          return;
        }
        lastForegroundNativeSyncAtRef.current = nowMs;
        const syncSeq = playRequestIdRef.current;
        void nativeAudioGetState()
          .then((st) => {
            if (
              playRequestIdRef.current !== syncSeq ||
              inFlightPlayTrackIdRef.current ||
              isSettingSourceRef.current ||
              Date.now() - lastUserTrackSwitchAtRef.current < 4_500 ||
              Date.now() - nativeStopIssuedAtRef.current < 4_500
            ) {
              return;
            }
            if (st && st.active && (st.isPlaying || st.isBuffering)) {
              hydrateFromNativeAudioState(st);
            }
          })
          .catch(() => {});
      }
    };
    window.addEventListener("pagehide", onPageHideOrVisibility);
    document.addEventListener("visibilitychange", onPageHideOrVisibility);

    return () => {
      // NOTE: Do not call audio.pause() here so soft client-side navigation
      // never stops playback!
      unsubApp();
      window.removeEventListener("pagehide", onPageHideOrVisibility);
      document.removeEventListener("visibilitychange", onPageHideOrVisibility);
      if (stallProbeTimerRef.current) {
        clearTimeout(stallProbeTimerRef.current);
        stallProbeTimerRef.current = null;
      }
      if (bufferingDebounceTimerRef.current) {
        clearTimeout(bufferingDebounceTimerRef.current);
        bufferingDebounceTimerRef.current = null;
      }
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("playing", onPlaying);
      audio.removeEventListener("waiting", onStalledOrWaiting);
      audio.removeEventListener("stalled", onStalledOrWaiting);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("loadedmetadata", onLoadedMetadata);
      audio.removeEventListener("durationchange", onLoadedMetadata);
      audio.removeEventListener("error", onError);
    };
  }, [audioDeckVersion, broadcastCurrentState, broadcastLeaderState, claimThisDevice, deviceId, getTabId, hydrateFromNativeAudioState, lang, loadLyricsForTrack, notifyServerConnectivityIssue, resetLyricsForTrackSwitch, savePlayerState, t, triggerExternalFallback, updateTrackInQueue]);

  // Intelligent Network Resilience subscription:
  // Keeps offline UI synced and automatically resumes interrupted playback when VPN/network returns.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const unsubscribe = subscribeNetworkResilience((event) => {
      setIsOffline(!event.isOnline);
      if (!event.isOnline) return;

      if (noticeTypeRef.current === "network") {
        setOfflineNotice(null);
        noticeTypeRef.current = null;
      }
      if (!event.recovered) return;

      const intent = getPreservedPlaybackIntent();
      const audio = getSingletonAudio();
      const curr = currentTrackRef.current;
      const nativeActive = nativeAudioActiveRef.current;
      if (nativeActive && (isPlayingRef.current || isBufferingRef.current)) {
        return;
      }
      if (
        userPausedIntentRef.current ||
        !curr ||
        isRetryingPlayRef.current ||
        Date.now() < networkResumeInFlightUntilRef.current
      ) {
        return;
      }

      if (nativeActive || isNativeAudioAvailable()) {
        const interrupted =
          networkInterruptedResumeRef.current?.trackId === curr.id
            ? networkInterruptedResumeRef.current
            : null;
        const hasNativeIntent = Boolean(
          intent && intent.intendedPlaying && intent.trackId === curr.id && !isPlayingRef.current && !isBufferingRef.current,
        );
        if (!interrupted && !hasNativeIntent) {
          return;
        }
        const resumeSec = Math.max(
          interrupted?.sec ?? 0,
          lastValidProgressRef.current.trackId === curr.id ? lastValidProgressRef.current.sec : 0,
          currentTimeRef.current > 0.5 ? currentTimeRef.current : 0,
          intent && intent.trackId === curr.id ? intent.currentTime : 0,
        );
        networkResumeInFlightUntilRef.current = Date.now() + 2500;
        networkInterruptedResumeRef.current = null;
        nativeErrorRetryCountRef.current[curr.id] = 0;
        refreshAttemptsRef.current[curr.id] = 0;
        streamFallbackAttemptsRef.current[curr.id] = false;
        void nativeAudioGetState()
          .then((st) => {
            if (st && st.active && (st.isPlaying || st.isBuffering || (st.trackId && st.trackId !== curr.id))) {
              hydrateFromNativeAudioState(st);
              return;
            }
            if (
              currentTrackRef.current?.id === curr.id &&
              !userPausedIntentRef.current &&
              !isPlayingRef.current &&
              !isBufferingRef.current
            ) {
              void handlersRef.current.playTrack(
                curr,
                queueRef.current,
                resumeSec > 0.5 ? resumeSec : undefined,
                true,
                playbackContextIdRef.current,
              );
            }
          })
          .catch(() => {});
        return;
      }

      if (
        !intent ||
        !intent.intendedPlaying ||
        !audio ||
        curr.id !== intent.trackId ||
        !audio.paused
      ) {
        return;
      }

      const webResumeSec = Math.max(
        intent.currentTime || 0,
        lastValidProgressRef.current.trackId === curr.id ? lastValidProgressRef.current.sec : 0,
        currentTimeRef.current > 0.5 ? currentTimeRef.current : 0,
      );
      networkResumeInFlightUntilRef.current = Date.now() + 2500;
      const isDownloaded = Boolean(resolveDownloadedTrackId(curr));
      const targetUrl = resolveMediaUrl(curr.audioUrl);
      if (!isDownloaded && targetUrl && !targetUrl.startsWith("blob:")) {
        const cleanedTarget = targetUrl.replace(/([?&])_rt=\d+/g, "$1").replace(/[?&]$/, "").replace(/\?&/, "?");
        const sep = cleanedTarget.includes("?") ? "&" : "?";
        const freshUrl = `${cleanedTarget}${sep}_rt=${Date.now()}`;
        isSettingSourceRef.current = true;
        audio.src = freshUrl;
        try {
          audio.load();
        } catch {}
        if (webResumeSec > 0) {
          const onMeta = () => {
            try {
              audio.currentTime = webResumeSec;
            } catch {}
            audio.removeEventListener("loadedmetadata", onMeta);
          };
          audio.addEventListener("loadedmetadata", onMeta);
        }
      }
      void attemptPlayWithRetry(audio, curr, isDownloaded, targetUrl, webResumeSec);
    });
    return unsubscribe;
  }, [attemptPlayWithRetry, hydrateFromNativeAudioState]);

  // Track ended handler bound to latest `next`
  useEffect(() => {
    if (audioDeckVersion < 0) return;
    const audio = getSingletonAudio();
    if (!audio) return;
    const onEnded = () => {
      if (audio !== getSingletonAudio()) return;
      if (
        nativeAudioActiveRef.current ||
        isSettingSourceRef.current ||
        inFlightPlayTrackIdRef.current ||
        Date.now() - lastUserTrackSwitchAtRef.current < 1_500
      ) {
        return;
      }
      if (autoMixStartedRef.current) {
        if (finalizeWebAutoMixRef.current) {
          finalizeWebAutoMixRef.current();
        }
        return;
      }
      next(true);
    };
    audio.addEventListener("ended", onEnded);
    return () => audio.removeEventListener("ended", onEnded);
  }, [audioDeckVersion, next]);

  // Native Android Media Service & Lockscreen Controls & Web MediaSession
  const mediaActionsRef = useRef({
    togglePlay,
    next,
    prev,
    seek,
    playTrack,
    startSongRadio,
    setShuffle,
    setRepeat,
    broadcastLeaderState,
    broadcastCurrentState,
  });
  useEffect(() => {
    mediaActionsRef.current = {
      togglePlay,
      next,
      prev,
      seek,
      playTrack,
      startSongRadio,
      setShuffle,
      setRepeat,
      broadcastLeaderState,
      broadcastCurrentState,
    };
  }, [togglePlay, next, prev, seek, playTrack, startSongRadio, broadcastLeaderState, broadcastCurrentState]);

  useEffect(() => {
    const cleanup = initAndroidMediaSession({
      onPlay: () => {
        if (shouldActAsRemoteControllerRef.current()) {
          remotePlayStateLockUntilRef.current = Date.now() + 2500;
          setIsPlaying(true);
          isPlayingRef.current = true;
          void sendRemoteCommandRef.current("PLAY");
          void updateAndroidPlaybackState({
            isPlaying: true,
            position: currentTimeRef.current,
            duration: durationRef.current,
          });
          return;
        }
        const audio = getSingletonAudio();
        const isPausedNow = nativeAudioActiveRef.current
          ? !isPlayingRef.current
          : Boolean(audio && audio.paused);
        // Never call togglePlay() if playback is already active or retrying/buffering,
        // otherwise togglePlay() would enter its pause branch and kill playback.
        if (isPausedNow && !isPlayingRef.current && !isRetryingPlayRef.current) {
          userPausedIntentRef.current = false;
          void (handlersRef.current?.togglePlay?.() ?? mediaActionsRef.current.togglePlay());
        }
      },
      onPause: () => {
        if (shouldActAsRemoteControllerRef.current()) {
          remotePlayStateLockUntilRef.current = Date.now() + 2500;
          setIsPlaying(false);
          isPlayingRef.current = false;
          void sendRemoteCommandRef.current("PAUSE");
          void updateAndroidPlaybackState({
            isPlaying: false,
            position: currentTimeRef.current,
            duration: durationRef.current,
          });
          return;
        }
        pauseActivePlaybackRef.current();
      },
      onTogglePlay: () => {
        if (shouldActAsRemoteControllerRef.current()) {
          const nextState = !isPlayingRef.current;
          remotePlayStateLockUntilRef.current = Date.now() + 2500;
          setIsPlaying(nextState);
          isPlayingRef.current = nextState;
          void sendRemoteCommandRef.current(nextState ? "PLAY" : "PAUSE");
          void updateAndroidPlaybackState({
            isPlaying: nextState,
            position: currentTimeRef.current,
            duration: durationRef.current,
          });
          return;
        }
        void (handlersRef.current?.togglePlay?.() ?? mediaActionsRef.current.togglePlay());
      },
      onNext: () => {
        autoSkipGuardRef.current.reset();
        if (shouldActAsRemoteControllerRef.current()) {
          void sendRemoteCommandRef.current("NEXT");
          return;
        }
        if (handlersRef.current?.next) {
          handlersRef.current.next(false);
        } else {
          mediaActionsRef.current.next(false);
        }
      },
      onPrev: (forcePrev) => {
        autoSkipGuardRef.current.reset();
        if (shouldActAsRemoteControllerRef.current()) {
          void sendRemoteCommandRef.current("PREV");
          return;
        }
        if (handlersRef.current?.prev) {
          handlersRef.current.prev(Boolean(forcePrev));
        } else {
          mediaActionsRef.current.prev(Boolean(forcePrev));
        }
      },
      onSeek: (seconds) => {
        if (shouldActAsRemoteControllerRef.current()) {
          currentTimeRef.current = seconds;
          setCurrentTime(seconds);
          void sendRemoteCommandRef.current("SEEK", { seconds });
          return;
        }
        if (handlersRef.current?.seek) {
          handlersRef.current.seek(seconds);
        } else {
          mediaActionsRef.current.seek(seconds);
        }
      },
      onStop: () => {
        const audio = getSingletonAudio();
        userPausedIntentRef.current = true;
        inFlightPlayTrackIdRef.current = null;
        playRequestIdRef.current += 1;
        isSettingSourceRef.current = false;
        isRetryingPlayRef.current = false;
        clearPreservedPlaybackIntent();
        if (nativeAudioActiveRef.current) {
          nativeAudioActiveRef.current = false;
          nativeLoadedTrackIdRef.current = null;
          nativeStopIssuedAtRef.current = Date.now();
          lastNativeStreamUrlRef.current = "";
          void nativeAudioStop();
        }
        if (audio && !audio.paused) {
          audio.pause();
        }
        setIsPlaying(false);
        isPlayingRef.current = false;
        mediaActionsRef.current.broadcastLeaderState();
        mediaActionsRef.current.broadcastCurrentState();
      },
      onBecomingNoisy: () => {
        pauseActivePlaybackRef.current();
      },
      onVolumeDuck: (duck) => {
        const targetVol = duck ? Math.max(0, volumeRef.current * 0.25) : mutedRef.current ? 0 : volumeRef.current;
        const audio = getSingletonAudio();
        if (audio) {
          audio.volume = targetVol;
        }
        if (nativeAudioActiveRef.current) {
          void nativeAudioSetVolume(targetVol);
        }
      },
      onPlayFromMediaId: (mediaId) => {
        if (!mediaId) return;
        if (mediaId.startsWith("playlist:")) {
          const rest = mediaId.slice("playlist:".length);
          const colonIdx = rest.lastIndexOf(":");
          const plId = colonIdx > 0 ? rest.slice(0, colonIdx) : "";
          const tid = colonIdx > 0 ? rest.slice(colonIdx + 1) : rest;
          const pl = plId ? findPlaylistInAutoCatalogCache(plId) : null;
          if (pl && pl.tracks.length > 0) {
            const targetTrack = pl.tracks.find((item) => item.id === tid) || pl.tracks[0];
            void mediaActionsRef.current.playTrack(targetTrack, pl.tracks, 0, true, pl.id);
            return;
          }
        }
        const tid = mediaId.startsWith("catalog:")
          ? mediaId.slice("catalog:".length)
          : mediaId.startsWith("queue:")
            ? mediaId.slice("queue:".length)
            : mediaId;
        const localHit =
          queueRef.current.find((item) => item.id === tid) ||
          findTrackInAutoCatalogCache(tid);
        if (localHit) {
          void mediaActionsRef.current.playTrack(localHit, undefined, 0, true);
          return;
        }
        void api
          .getTrack(tid)
          .then((res) => {
            if (res?.track) {
              void mediaActionsRef.current.playTrack(normalizeTrack(res.track), undefined, 0, true);
            }
          })
          .catch(() => {});
      },
      onSetShuffle: (enabled) => {
        mediaActionsRef.current.setShuffle(Boolean(enabled));
      },
      onSetRepeatMode: (mode) => {
        mediaActionsRef.current.setRepeat(mode);
        if (isNativeAudioAvailable()) {
          void nativeAudioSetRepeatMode(mode);
        }
      },
      onToggleLike: (trackId) => {
        const targetId = trackId || currentTrackRef.current?.id || "";
        if (!targetId) return;
        const seedMeta =
          currentTrackRef.current?.id === targetId
            ? currentTrackRef.current
            : findTrackInAutoCatalogCache(targetId) || undefined;
        void api
          .toggleLike(targetId, seedMeta)
          .then((res) => {
            void syncAndroidAutoLikeState(targetId, Boolean(res?.liked));
          })
          .catch(() => {});
      },
      onStartSongRadio: (trackId) => {
        const seedTrack =
          (trackId && queueRef.current.find((t) => t.id === trackId)) ||
          (trackId ? findTrackInAutoCatalogCache(trackId) : null) ||
          currentTrackRef.current;
        if (seedTrack) {
          void mediaActionsRef.current.startSongRadio(seedTrack);
        }
      },
    });

    return () => {
      cleanup();
    };
  }, []);

  // Subscribe to Native Android ExoPlayer state events
  useEffect(() => {
    if (!isNativeAudioAvailable()) return;
    const unsub = subscribeNativeAudioState((state) => {
      if (!nativeAudioActiveRef.current) {
        if (userPausedIntentRef.current && state.isPlaying && Date.now() - lastUserPauseAtRef.current < 4_500) {
          void nativeAudioPause();
          return;
        }
        const activeWebAudio = getSingletonAudio();
        if (
          activeWebAudio &&
          !activeWebAudio.paused &&
          !activeWebAudio.ended &&
          currentTrackRef.current &&
          state.trackId &&
          state.trackId !== currentTrackRef.current.id
        ) {
          nativeStopIssuedAtRef.current = Date.now();
          void nativeAudioStop();
          return;
        }
        if (
          (Date.now() - nativeStopIssuedAtRef.current < 4_500 ||
            Date.now() - lastUserTrackSwitchAtRef.current < 4_500) &&
          currentTrackRef.current &&
          state.trackId &&
          state.trackId !== currentTrackRef.current.id
        ) {
          return;
        }
        const webAudioActive = Boolean(activeWebAudio && !activeWebAudio.paused && !activeWebAudio.ended);
        if (
          webAudioActive ||
          inFlightPlayTrackIdRef.current ||
          isSettingSourceRef.current ||
          userPausedIntentRef.current ||
          Date.now() - nativeStopIssuedAtRef.current < 4_500 ||
          Date.now() - lastUserTrackSwitchAtRef.current < 4_500 ||
          (!state.isPlaying && !state.isBuffering)
        ) {
          return;
        }
        if (state.active && (state.isPlaying || state.isBuffering || state.trackId)) {
          hydrateFromNativeAudioState(state);
        }
        return;
      }

      if (state.event === "crossfadeStarted") {
        autoMixStartedRef.current = true;
        lastUserTrackSwitchAtRef.current = Date.now();
        const outgoingTrack = currentTrackRef.current;
        const promoted =
          (state.trackId && autoMixTargetTrackRef.current?.id === state.trackId
            ? autoMixTargetTrackRef.current
            : null) ||
          (state.trackId ? queueRef.current.find((t) => t.id === state.trackId) || null : null) ||
          autoMixTargetTrackRef.current;
        setIsCrossfading(true);
        setCrossfadeFromTrack(outgoingTrack && promoted && outgoingTrack.id !== promoted.id ? outgoingTrack : null);
        if (promoted) {
          nativeLoadedTrackIdRef.current = promoted.id;
        }
        if (promoted && currentTrackRef.current?.id !== promoted.id) {
          resetLyricsForTrackSwitch();
          recordedPlayForIdRef.current = null;
          currentTrackRef.current = promoted;
          setCurrentTrack(promoted);

          const newPos = typeof state.position === "number" && Number.isFinite(state.position) ? state.position : 0;
          const newDur =
            typeof state.duration === "number" && Number.isFinite(state.duration) && state.duration > 0
              ? state.duration
              : promoted.durationSec || 0;
          crossfadePositionFloorRef.current = newPos;
          crossfadePositionGuardUntilRef.current = Date.now() + 850;
          currentTimeRef.current = newPos;
          setCurrentTime(newPos);
          durationRef.current = newDur;
          setDuration(newDur);
          setCurrentlyPlayingTrackId(promoted.id);
          setIsPlaying(true);
          isPlayingRef.current = true;
          setIsBuffering(Boolean(state.isBuffering));
          isBufferingRef.current = Boolean(state.isBuffering);
          void loadLyricsForTrack(promoted.id, false);
          savePlayerState(newPos);
          broadcastLeaderState();
          broadcastCurrentState();
        }
        return;
      }

      if (state.event === "crossfadeFailed") {
        const failedTarget = autoMixTargetTrackRef.current;
        if (failedTarget && isYouTubeDirectAvailable()) {
          const ytVid = extractYouTubeIdClient(failedTarget.pageUrl || failedTarget.audioUrl || failedTarget.id);
          const scUrl =
            failedTarget.source === "soundcloud" && failedTarget.pageUrl?.includes("soundcloud.com/")
              ? failedTarget.pageUrl
              : "";
          if (ytVid || scUrl) {
            void invalidateYouTubeStreamCache({
              videoId: ytVid || undefined,
              soundcloudUrl: scUrl || undefined,
            }).catch(() => {});
          }
        }
        autoMixStartedRef.current = false;
        autoMixPreparedKeyRef.current = null;
        autoMixPreparingKeyRef.current = null;
        autoMixTargetTrackRef.current = null;
        autoMixPlanRef.current = null;
        autoMixPlanDurRef.current = 0;
        autoMixModeRef.current = null;
        setIsCrossfading(false);
        setCrossfadeFromTrack(null);
        const matchesActiveOrTarget =
          !state.trackId ||
          state.trackId === currentTrackRef.current?.id ||
          state.trackId === failedTarget?.id;
        if (
          matchesActiveOrTarget &&
          !userPausedIntentRef.current &&
          Date.now() - lastUserTrackSwitchAtRef.current >= 2_000 &&
          !state.isPlaying &&
          durationRef.current > 0 &&
          currentTimeRef.current >= durationRef.current - 1.5
        ) {
          if (!autoSkipGuardRef.current.canAutoSkip(Date.now())) {
            void nativeAudioPause().catch(() => {});
            setIsPlaying(false);
            isPlayingRef.current = false;
            setIsBuffering(false);
            isBufferingRef.current = false;
            noticeTypeRef.current = "stream";
            setOfflineNotice(
              lang === "fa"
                ? "تغییر خودکار آهنگ به‌دلیل خطای مکرر متوقف شد — برای ادامه دوباره امتحان کنید"
                : "Auto-skip paused after repeated playback errors — tap play to retry",
            );
            return;
          }
          handlersRef.current.next(true);
        }
        return;
      }

      if (state.event === "crossfadeComplete" || state.event === "trackChanged") {
        lastUserTrackSwitchAtRef.current = Date.now();
        const promoted =
          (state.trackId && autoMixTargetTrackRef.current?.id === state.trackId
            ? autoMixTargetTrackRef.current
            : null) ||
          (state.trackId ? queueRef.current.find((t) => t.id === state.trackId) || null : null) ||
          (state.event === "crossfadeComplete" ? autoMixTargetTrackRef.current : null);
        autoMixStartedRef.current = false;
        autoMixPreparedKeyRef.current = null;
        autoMixPreparingKeyRef.current = null;
        autoMixTargetTrackRef.current = null;
        autoMixPlanRef.current = null;
        autoMixPlanDurRef.current = 0;
        autoMixModeRef.current = null;
        setIsCrossfading(false);
        setCrossfadeFromTrack(null);

        if (promoted) {
          nativeLoadedTrackIdRef.current = promoted.id;
        } else if (state.trackId) {
          hydrateFromNativeAudioState(state);
          return;
        }
        if (promoted && currentTrackRef.current?.id !== promoted.id) {
          resetLyricsForTrackSwitch();
          recordedPlayForIdRef.current = null;
          currentTrackRef.current = promoted;
          setCurrentTrack(promoted);

          const newPos = typeof state.position === "number" && Number.isFinite(state.position) ? state.position : 0;
          const newDur =
            typeof state.duration === "number" && Number.isFinite(state.duration) && state.duration > 0
              ? state.duration
              : promoted.durationSec || 0;
          currentTimeRef.current = newPos;
          setCurrentTime(newPos);
          durationRef.current = newDur;
          setDuration(newDur);
          setCurrentlyPlayingTrackId(promoted.id);
          setIsPlaying(true);
          isPlayingRef.current = true;
          setIsBuffering(Boolean(state.isBuffering));
          isBufferingRef.current = Boolean(state.isBuffering);
          void loadLyricsForTrack(promoted.id, false);
          savePlayerState(newPos);
          broadcastLeaderState();
          broadcastCurrentState();
          if (
            isExternalTrack(promoted) &&
            !resolveDownloadedTrackId(promoted) &&
            Boolean(state.isBuffering) &&
            !getVerifiedPlayableStream(promoted.id)
          ) {
            const promotedId = promoted.id;
            const capturedPlayReqId = playRequestIdRef.current;
            setTimeout(() => {
              if (
                playRequestIdRef.current !== capturedPlayReqId ||
                userPausedIntentRef.current ||
                currentTrackRef.current?.id !== promotedId ||
                !isBufferingRef.current ||
                currentTimeRef.current > 0.8 ||
                getVerifiedPlayableStream(promotedId)
              ) {
                return;
              }
              void triggerExternalFallback(promoted, 0).then((recovered) => {
                if (
                  !recovered &&
                  !userPausedIntentRef.current &&
                  currentTrackRef.current?.id === promotedId
                ) {
                  void nativeAudioPause().catch(() => {});
                  setIsBuffering(false);
                  isBufferingRef.current = false;
                  setIsPlaying(false);
                  isPlayingRef.current = false;
                  noticeTypeRef.current = "stream";
                  setOfflineNotice(
                    lang === "fa"
                      ? "این قطعه در حال حاضر قابل پخش نیست — منبع یا نسخه دیگری را امتحان کنید"
                      : "Stream unavailable right now — try another result or retry",
                  );
                }
              });
            }, 6_500);
          }
        } else if (promoted && currentTrackRef.current?.id === promoted.id) {
          setIsPlaying(typeof state.isPlaying === "boolean" ? state.isPlaying : true);
          isPlayingRef.current = typeof state.isPlaying === "boolean" ? state.isPlaying : true;
          setIsBuffering(Boolean(state.isBuffering));
          isBufferingRef.current = Boolean(state.isBuffering);
        }
        return;
      }

      if (state.trackId && currentTrackRef.current && currentTrackRef.current.id !== state.trackId) {
        // Reconcile automatically if native ExoPlayer advanced tracks in background (screen off / Doze)
        // and the "trackChanged" event was missed while WebView was suspended, but NEVER bounce back
        // during a recent user track switch or while HTML5 <audio> is actively playing a downloaded track.
        const activeWebAudio = getSingletonAudio();
        const webAudioActive = Boolean(activeWebAudio && !activeWebAudio.paused && !activeWebAudio.ended);
        if (
          state.active &&
          state.event !== "error" &&
          state.event !== "ended" &&
          (state.isPlaying || state.isBuffering) &&
          !webAudioActive &&
          !inFlightPlayTrackIdRef.current &&
          !userPausedIntentRef.current &&
          Date.now() - nativeStopIssuedAtRef.current >= 4_500 &&
          Date.now() - lastUserTrackSwitchAtRef.current >= 4_500
        ) {
          hydrateFromNativeAudioState(state);
        }
        return;
      }
      const curr = currentTrackRef.current;

      if (typeof state.duration === "number" && Number.isFinite(state.duration) && state.duration > 0) {
        const roundedDur = Math.round(state.duration);
        const hasAuthoritativeDur = Boolean(curr && curr.durationSec >= 60 && curr.durationSec !== 210);
        const isImplausibleShrink = Boolean(
          hasAuthoritativeDur &&
            curr &&
            roundedDur < curr.durationSec * 0.72 &&
            currentTimeRef.current < roundedDur - 2,
        );
        const isImplausibleFragmentDur =
          isImplausibleShrink ||
          (roundedDur <= 20 &&
            Boolean(
              (curr && curr.durationSec > 30) ||
                currentTimeRef.current > 15 ||
                curr?.audioUrl?.includes(".m4a"),
            ));
        if (!isImplausibleFragmentDur && Math.abs(durationRef.current - state.duration) > 0.2) {
          durationRef.current = state.duration;
          setDuration(state.duration);
        }
        const isCatalogTrackWithAuthDur = Boolean(
          curr &&
            curr.durationSec >= 45 &&
            curr.durationSec !== 210 &&
            (curr.id.startsWith("ext-deezer-") ||
              curr.id.startsWith("ext-spotify-") ||
              curr.id.startsWith("ext-apple-") ||
              curr.id.startsWith("ext-youtube-") ||
              curr.id.startsWith("ext-soundcloud-") ||
              !curr.id.startsWith("ext-")),
        );
        const allowDurationSync = !(isCatalogTrackWithAuthDur && curr && Math.abs(curr.durationSec - roundedDur) > 25);
        if (
          curr &&
          !isImplausibleFragmentDur &&
          allowDurationSync &&
          (curr.durationSec <= 0 || Math.abs(curr.durationSec - roundedDur) > 2)
        ) {
          const updatedCurr = { ...curr, durationSec: roundedDur };
          currentTrackRef.current = updatedCurr;
          setCurrentTrack(updatedCurr);
          updateTrackInQueue(updatedCurr);
          void updateDownloadedTrackMetadata(curr.id, { durationSec: roundedDur }).catch(() => false);
        }
      }
      if (typeof state.position === "number" && Number.isFinite(state.position) && state.position >= 0) {
        const inCrossfadeGuard =
          Date.now() < crossfadePositionGuardUntilRef.current &&
          Math.abs(state.position - crossfadePositionFloorRef.current) > 2.5;
        let stablePos = inCrossfadeGuard ? crossfadePositionFloorRef.current : state.position;
        const seekGuard = manualSeekGuardRef.current;
        if (
          curr &&
          seekGuard.trackId === curr.id &&
          Date.now() < seekGuard.untilMs
        ) {
          if (Math.abs(state.position - seekGuard.targetSec) <= 2.5) {
            seekGuard.untilMs = 0;
          } else {
            stablePos = seekGuard.targetSec;
          }
        }
        if (
          curr &&
          stablePos < 0.8 &&
          lastValidProgressRef.current.trackId === curr.id &&
          lastValidProgressRef.current.sec > 1.2 &&
          (state.isBuffering || state.event === "error" || !state.isPlaying)
        ) {
          stablePos = lastValidProgressRef.current.sec;
        }
        if (!inCrossfadeGuard && Date.now() >= crossfadePositionGuardUntilRef.current) {
          crossfadePositionGuardUntilRef.current = 0;
        }
        currentTimeRef.current = stablePos;
        if (
          stablePos > lastAdvancingPlaybackPosRef.current + 0.15 &&
          state.isPlaying !== false &&
          isPlayingRef.current &&
          isBufferingRef.current
        ) {
          pendingExternalResumeRef.current = null;
          setIsBuffering(false);
          isBufferingRef.current = false;
        }
        const pendingResumePos = pendingExternalResumeRef.current;
        if (
          pendingResumePos &&
          curr?.id === pendingResumePos.trackId &&
          state.isPlaying !== false &&
          stablePos > pendingResumePos.startPos + 0.12
        ) {
          pendingExternalResumeRef.current = null;
          if (isBufferingRef.current) {
            setIsBuffering(false);
            isBufferingRef.current = false;
          }
        }
        if (stablePos > lastAdvancingPlaybackPosRef.current || stablePos < lastAdvancingPlaybackPosRef.current - 1) {
          lastAdvancingPlaybackPosRef.current = stablePos;
        }
        if (curr && stablePos > 1.2) {
          lastValidProgressRef.current = { trackId: curr.id, sec: stablePos };
          if (isPlayingRef.current && !userPausedIntentRef.current) {
            preservePlaybackIntent(curr.id, stablePos, true);
          }
        }
        if (stablePos >= 10 && state.isPlaying !== false && isPlayingRef.current) {
          autoSkipGuardRef.current.reset();
        }
        const inForeground = isAppInForeground() && (typeof document === "undefined" || !document.hidden);
        if (inForeground) {
          setCurrentTime(stablePos);
        }
        if (Math.abs(stablePos - lastSavedStateTimeRef.current) >= 15) {
          lastSavedStateTimeRef.current = stablePos;
          savePlayerState(stablePos, { positionOnly: true });
          if (curr && !userPausedIntentRef.current) {
            preservePlaybackIntent(curr.id, stablePos, isPlayingRef.current);
          }
        }
        if (curr && isPlayingRef.current) {
          const wallNow = Date.now();
          const prevAcc = replaySecondsAccumRef.current;
          if (!prevAcc || prevAcc.trackId !== curr.id) {
            if (prevAcc && prevAcc.pendingSec >= 2) {
              recordReplaySeconds(prevAcc.track, Math.round(prevAcc.pendingSec));
            }
            replaySecondsAccumRef.current = { trackId: curr.id, track: curr, lastWallMs: wallNow, pendingSec: 0 };
          } else {
            const deltaSec = (wallNow - prevAcc.lastWallMs) / 1000;
            prevAcc.lastWallMs = wallNow;
            if (deltaSec > 0 && deltaSec <= 5) {
              prevAcc.pendingSec += deltaSec;
              if (prevAcc.pendingSec >= 5) {
                const flush = Math.floor(prevAcc.pendingSec);
                prevAcc.pendingSec -= flush;
                recordReplaySeconds(curr, flush);
              }
            }
          }
        }
        if (curr && stablePos >= 3 && recordedPlayForIdRef.current !== curr.id) {
          recordedPlayForIdRef.current = curr.id;
          recordListeningEvent(curr);
          void api
            .recordPlay(curr.id)
            .then((res) => {
              setCurrentTrack((prev) =>
                prev?.id === curr.id ? { ...prev, playsCount: res.playsCount } : prev,
              );
            })
            .catch(() => {});
        }
        if (curr && isPlayingRef.current) {
          checkAutoMixProgressRef.current(
            stablePos,
            durationRef.current || curr.durationSec || 0,
          );
        }
        if (inForeground && isThisDeviceActiveRef.current && isPlayingRef.current && curr) {
          const nowMs = performance.now();
          if (nowMs - lastBroadcastTimeRef.current >= 12000) {
            lastBroadcastTimeRef.current = nowMs;
            broadcastCurrentState();
          }
        }
      }

      const pendingExtResume = pendingExternalResumeRef.current;
      const isPendingExtResumeActive = Boolean(
        pendingExtResume &&
        curr?.id === pendingExtResume.trackId &&
        !userPausedIntentRef.current &&
        Date.now() - pendingExtResume.at < 5000,
      );
      if (pendingExtResume && (!curr || curr.id !== pendingExtResume.trackId || userPausedIntentRef.current || Date.now() - pendingExtResume.at >= 5000)) {
        pendingExternalResumeRef.current = null;
      }

      if (state.event !== "buffering" && state.isBuffering === false && isBufferingRef.current) {
        if (!isPendingExtResumeActive || (state.isPlaying === true && Date.now() - (pendingExtResume?.at ?? 0) >= 250)) {
          pendingExternalResumeRef.current = null;
          setIsBuffering(false);
          isBufferingRef.current = false;
        }
      }

      if (state.event === "buffering") {
        if (!userPausedIntentRef.current) {
          setIsBuffering(true);
          isBufferingRef.current = true;
        }
      } else if (state.event === "ready") {
        if (userPausedIntentRef.current && Date.now() - lastUserPauseAtRef.current < 4_500) {
          void nativeAudioPause();
          pendingExternalResumeRef.current = null;
          setIsBuffering(false);
          isBufferingRef.current = false;
          setIsPlaying(false);
          isPlayingRef.current = false;
          return;
        }
        if (curr && networkInterruptedResumeRef.current?.trackId === curr.id) {
          networkInterruptedResumeRef.current = null;
        }
        if (isPendingExtResumeActive && (!state.isPlaying || Date.now() - (pendingExtResume?.at ?? 0) < 220)) {
          setIsBuffering(true);
          isBufferingRef.current = true;
        } else {
          pendingExternalResumeRef.current = null;
          setIsBuffering(false);
          isBufferingRef.current = false;
        }
        reportNetworkSuccess();
        setOfflineNotice(null);
        if (typeof state.isPlaying === "boolean") {
          setIsPlaying(state.isPlaying);
          isPlayingRef.current = state.isPlaying;
        }
        if (isThisDeviceActiveRef.current) {
          lastBroadcastTimeRef.current = performance.now();
          broadcastCurrentState();
        }
      } else if (state.event === "state") {
        if (typeof state.isBuffering === "boolean") {
          const holdResumeSpinner =
            isPendingExtResumeActive &&
            (!state.isPlaying || Date.now() - (pendingExtResume?.at ?? 0) < 250);
          const nextBuffering = userPausedIntentRef.current ? false : state.isBuffering;
          const effectiveBuffering = !userPausedIntentRef.current && holdResumeSpinner ? true : nextBuffering;
          if (!effectiveBuffering && isPendingExtResumeActive && state.isPlaying === true) {
            pendingExternalResumeRef.current = null;
          }
          if (isBufferingRef.current !== effectiveBuffering) {
            setIsBuffering(effectiveBuffering);
            isBufferingRef.current = effectiveBuffering;
          }
        }
        if (typeof state.isPlaying === "boolean") {
          if (userPausedIntentRef.current && state.isPlaying) {
            if (Date.now() - lastUserPauseAtRef.current < 4_500) {
              void nativeAudioPause();
              return;
            }
            userPausedIntentRef.current = false;
          }
          if (isPlayingRef.current !== state.isPlaying) {
            setIsPlaying(state.isPlaying);
            isPlayingRef.current = state.isPlaying;
            if (isThisDeviceActiveRef.current) {
              lastBroadcastTimeRef.current = performance.now();
              broadcastCurrentState();
            }
          }
        }
      } else if (state.event === "ended") {
        const sameAsCurrent = !state.trackId || !curr || state.trackId === curr.id;
        if (
          !sameAsCurrent ||
          userPausedIntentRef.current ||
          Date.now() - nativeStopIssuedAtRef.current < 1_500 ||
          (inFlightPlayTrackIdRef.current && inFlightPlayTrackIdRef.current === curr?.id && isSettingSourceRef.current) ||
          Date.now() - lastUserTrackSwitchAtRef.current < 800
        ) {
          return;
        }
        autoMixStartedRef.current = false;
        autoMixPreparedKeyRef.current = null;
        autoMixPreparingKeyRef.current = null;
        autoMixTargetTrackRef.current = null;
        setIsBuffering(false);
        isBufferingRef.current = false;
        if (!autoSkipGuardRef.current.canAutoSkip(Date.now())) {
          void nativeAudioPause().catch(() => {});
          setIsPlaying(false);
          isPlayingRef.current = false;
          noticeTypeRef.current = "stream";
          setOfflineNotice(
            lang === "fa"
              ? "تغییر خودکار آهنگ به‌دلیل خطای مکرر متوقف شد — برای ادامه دوباره امتحان کنید"
              : "Auto-skip paused after repeated playback errors — tap play to retry",
          );
          return;
        }
        handlersRef.current.next(true);
      } else if (state.event === "error") {
        if (
          userPausedIntentRef.current ||
          !localSessionStartedRef.current ||
          nativeMountHydratingRef.current ||
          (typeof state.trackId === "string" && state.trackId && curr && state.trackId !== curr.id)
        ) {
          return;
        }
        setIsBuffering(false);
        isBufferingRef.current = false;
        if (state.autoSkipHalted) {
          setIsPlaying(false);
          isPlayingRef.current = false;
          noticeTypeRef.current = "stream";
          setOfflineNotice(
            lang === "fa"
              ? "تغییر خودکار آهنگ به‌دلیل خطای مکرر متوقف شد — برای ادامه دوباره امتحان کنید"
              : "Auto-skip paused after repeated playback errors — tap play to retry",
          );
          return;
        }
        const savedValid =
          curr && lastValidProgressRef.current.trackId === curr.id ? lastValidProgressRef.current.sec : 0;
        const resumePos = Math.max(savedValid, currentTimeRef.current > 1.2 ? currentTimeRef.current : 0);
        if (curr) {
          lastValidProgressRef.current = { trackId: curr.id, sec: resumePos };
          networkInterruptedResumeRef.current = { trackId: curr.id, sec: resumePos, track: curr };
          preservePlaybackIntent(curr.id, resumePos, true);
          currentTimeRef.current = resumePos;
          setCurrentTime(resumePos);
          savePlayerState(resumePos);
        }
        const isOfflineNow = typeof navigator !== "undefined" && navigator.onLine === false;
        if (curr) {
          recordExternalFailure(curr.id, {
            message: typeof state.errorMessage === "string" ? state.errorMessage : "",
            errorCode: typeof state.errorCode === "number" ? state.errorCode : undefined,
            isOffline: isOfflineNow,
          });
        }
        if (isOfflineNow && curr) {
          setIsPlaying(false);
          isPlayingRef.current = false;
          noticeTypeRef.current = "stream";
          setOfflineNotice(
            lang === "fa"
              ? "ارتباط اینترنت قطع شد — پس از اتصال از ادامه پخش می‌شود"
              : "Connection lost — playback will resume when back online",
          );
          return;
        }
        if (curr && isExternalTrack(curr)) {
          const retryCount = nativeErrorRetryCountRef.current[curr.id] || 0;
          const remainingCandidates = fallbackCandidatesRef.current[curr.id]?.length || 0;
          const maxRetries = remainingCandidates > 0 ? 5 : 3;
          if (retryCount < maxRetries) {
            nativeErrorRetryCountRef.current[curr.id] = retryCount + 1;
            const errSeq = playRequestIdRef.current;
            void triggerExternalFallback(curr, resumePos).then((recovered) => {
              if (
                playRequestIdRef.current !== errSeq ||
                userPausedIntentRef.current ||
                currentTrackRef.current?.id !== curr.id
              ) {
                return;
              }
              if (!recovered) {
                if (!isYouTubeDirectAvailable()) {
                  const { title: fbT, artist: fbA } = extractCleanTitleAndArtist(curr.title, curr.artistName);
                  const fbCanonical = extractCanonicalExternalUrl(curr.pageUrl || curr.audioUrl, curr.id);
                  const rawProxy =
                    curr.audioUrl && curr.audioUrl.includes("/api/stream/external")
                      ? curr.audioUrl
                      : `/api/stream/external?url=${encodeURIComponent(fbCanonical || curr.id)}&id=${encodeURIComponent(curr.id)}&title=${encodeURIComponent(fbT || curr.title || "")}&artist=${encodeURIComponent(fbA || curr.artistName || "")}`;
                  const proxyUrl = stripFastStartParam(resolveMediaUrl(rawProxy));
                  if (
                    proxyUrl &&
                    (proxyUrl.startsWith("http://") || proxyUrl.startsWith("https://")) &&
                    proxyUrl !== lastNativeStreamUrlRef.current
                  ) {
                    void startNativeStreamForTrack(curr, proxyUrl, resumePos, errSeq);
                    return;
                  }
                }
                setIsBuffering(false);
                isBufferingRef.current = false;
                setIsPlaying(false);
                isPlayingRef.current = false;
                const offlineAfterRetry = typeof navigator !== "undefined" && navigator.onLine === false;
                const classified = classifyExternalPlaybackError({
                  message: typeof state.errorMessage === "string" ? state.errorMessage : getRecentExternalFailure(curr.id)?.reason,
                  errorCode: typeof state.errorCode === "number" ? state.errorCode : undefined,
                  isOffline: offlineAfterRetry,
                });
                const resolvedKind =
                  classified !== "unavailable"
                    ? classified
                    : getRecentExternalFailure(curr.id)?.kind || "unavailable";
                noticeTypeRef.current = "stream";
                setOfflineNotice(
                  formatExternalPlaybackErrorMessage(
                    resolvedKind,
                    lang,
                    getPlatformDisplayName(curr.source, lang),
                  ),
                );
              }
            });
            return;
          }
        }
        setIsBuffering(false);
        isBufferingRef.current = false;
        setIsPlaying(false);
        isPlayingRef.current = false;
        if (curr && isExternalTrack(curr)) {
          const offlineNow = typeof navigator !== "undefined" && navigator.onLine === false;
          const classified = classifyExternalPlaybackError({
            message: typeof state.errorMessage === "string" ? state.errorMessage : getRecentExternalFailure(curr.id)?.reason,
            errorCode: typeof state.errorCode === "number" ? state.errorCode : undefined,
            isOffline: offlineNow,
          });
          const resolvedKind =
            classified !== "unavailable"
              ? classified
              : getRecentExternalFailure(curr.id)?.kind || "unavailable";
          noticeTypeRef.current = "stream";
          setOfflineNotice(
            formatExternalPlaybackErrorMessage(
              resolvedKind,
              lang,
              getPlatformDisplayName(curr.source, lang),
            ),
          );
        }
      }
    });
    return unsub;
  }, [attemptPlayWithRetry, broadcastCurrentState, broadcastLeaderState, hydrateFromNativeAudioState, lang, loadLyricsForTrack, resetLyricsForTrackSwitch, savePlayerState, startNativeStreamForTrack, triggerExternalFallback, updateTrackInQueue]);

  // Open With Soundify: handle cold/warm ACTION_VIEW audio file intents from file managers & Telegram
  useEffect(() => {
    if (!isNativeAudioAvailable()) return;
    const handleOpenedPayload = (payload: ExternalOpenAudioPayload | null | undefined) => {
      if (!payload?.audioUri) return;
      const trackId = payload.trackId || `extopen-${Date.now()}`;
      const openedTrack: Track = normalizeTrack({
        id: trackId,
        title: payload.title || "Audio Track",
        titleFa: payload.title || "Audio Track",
        artistId: "local",
        artistName: payload.artist || "Local Audio",
        artistNameFa: payload.artist || "فایل صوتی",
        artistAvatarColor: "#6366f1",
        album: payload.album || "",
        albumFa: payload.album || "",
        genre: "Local",
        mood: "calm",
        durationSec: typeof payload.durationSec === "number" && payload.durationSec > 0 ? payload.durationSec : 0,
        audioUrl: payload.audioUri,
        coverUrl: payload.coverDataUrl || "",
        accentColor: "#6366f1",
        waveform: [],
        hasLyrics: false,
        lyricsSource: "none",
        likesCount: 0,
        repostsCount: 0,
        likedByMe: false,
        repostedByMe: false,
        playsCount: 0,
        createdAt: new Date().toISOString(),
        source: "local",
      });
      void handlersRef.current.playTrack(openedTrack, [openedTrack], 0, true, `open:${trackId}`);
      setExpanded(true);
    };

    void consumePendingExternalAudioIntent().then((pending) => {
      if (pending) {
        handleOpenedPayload(pending);
      }
    });
    const unsubOpen = subscribeExternalAudioOpen((ev) => {
      handleOpenedPayload(ev);
    });
    return unsubOpen;
  }, []);

  // Synchronize Metadata whenever currentTrack changes
  useEffect(() => {
    if (!currentTrack) return;
    let active = true;
    const rawNonBlobCover =
      currentTrack.coverUrl && !currentTrack.coverUrl.startsWith("blob:")
        ? currentTrack.coverUrl
        : originalCoverUrlsRef.current[currentTrack.id] || "";
    const resolvedCover = rawNonBlobCover ? resolveMediaUrl(rawNonBlobCover) : "";
    let artworkSrc = "";
    try {
      artworkSrc = resolvedCover && !resolvedCover.startsWith("blob:")
        ? new URL(resolvedCover, window.location.origin).toString()
        : "";
    } catch {
      artworkSrc = resolvedCover && !resolvedCover.startsWith("blob:") ? resolvedCover : "";
    }

    const syncMetadata = async () => {
      // Never push stale WebView metadata while native ExoPlayer is actively playing a different track
      // (e.g. Track 4 after background screen-off auto-advance while React still holds Track 1).
      if (
        nativeMountHydratingRef.current ||
        (nativeAudioActiveRef.current &&
          nativeLoadedTrackIdRef.current &&
          nativeLoadedTrackIdRef.current !== currentTrack.id)
      ) {
        return;
      }
      // Prefer offline downloaded cover artwork (converted to compact JPEG data URI)
      // so downloaded tracks display album art reliably in Android notification shade even offline.
      let finalArtwork = artworkSrc;
      const blobCover =
        currentTrack.coverUrl && currentTrack.coverUrl.startsWith("blob:")
          ? currentTrack.coverUrl
          : getCachedCoverBlobUrl(currentTrack.id) || (await getDownloadedCoverBlobUrl(currentTrack.id).catch(() => null));
      if (blobCover) {
        const inlineData = await blobUrlToJpegDataUrl(blobCover, 256);
        if (inlineData) {
          finalArtwork = inlineData;
        }
      }
      if (!active) return;

      void updateAndroidMediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artistName,
        album: currentTrack.album,
        coverUrl: finalArtwork,
        duration: currentTrack.durationSec || duration,
        trackId: currentTrack.id,
      });
    };

    void syncMetadata();
    return () => {
      active = false;
    };
  }, [currentTrack, duration]);

  // 12-second stuck-buffering watchdog for native external streams:
  // Gives slow VPN handshakes sufficient headroom before triggering fallback recovery.
  useEffect(() => {
    if (
      !isNativeAudioAvailable() ||
      !nativeAudioActiveRef.current ||
      !isBuffering ||
      !currentTrack ||
      !isExternalTrack(currentTrack) ||
      userPausedIntentRef.current ||
      !isPlayingRef.current ||
      nativeMountHydratingRef.current
    ) {
      return;
    }
    const targetTrack = currentTrack;
    const timer = setTimeout(() => {
      if (
        !userPausedIntentRef.current &&
        nativeAudioActiveRef.current &&
        isBufferingRef.current &&
        currentTrackRef.current?.id === targetTrack.id &&
        currentTimeRef.current < 0.4 &&
        !(lastValidProgressRef.current.trackId === targetTrack.id && lastValidProgressRef.current.sec > 0.8)
      ) {
        void triggerExternalFallback(targetTrack, 0).then((recovered) => {
          if (
            !recovered &&
            !userPausedIntentRef.current &&
            isPlayingRef.current &&
            localSessionStartedRef.current &&
            currentTrackRef.current?.id === targetTrack.id
          ) {
            void nativeAudioPause().catch(() => {});
            setIsBuffering(false);
            isBufferingRef.current = false;
            setIsPlaying(false);
            isPlayingRef.current = false;
            noticeTypeRef.current = "stream";
            setOfflineNotice(
              lang === "fa"
                ? "این قطعه در حال حاضر قابل پخش نیست — منبع یا نسخه دیگری را امتحان کنید"
                : "Stream unavailable right now — try another result or retry",
            );
          }
        });
      }
    }, 12_000);
    return () => clearTimeout(timer);
  }, [currentTrack, isBuffering, lang, triggerExternalFallback]);

  // Keep Native ExoPlayer Repeat Mode synchronized with repeat toggle
  useEffect(() => {
    if (isNativeAudioAvailable()) {
      void nativeAudioSetRepeatMode(repeat);
    }
  }, [repeat]);

  // Synchronize Android Auto Browse Catalog & Like Status
  useEffect(() => {
    if (!isAndroidNative()) return;
    scheduleAndroidAutoCatalogSync({ lang, queue });
  }, [lang, queue, currentTrack?.id]);

  useEffect(() => {
    if (!isAndroidNative()) return;
    const onPlaylistsChanged = () => {
      scheduleAndroidAutoCatalogSync({ lang, queue: queueRef.current });
    };
    window.addEventListener("soundify-custom-playlists-changed", onPlaylistsChanged);
    return () => window.removeEventListener("soundify-custom-playlists-changed", onPlaylistsChanged);
  }, [lang]);

  useEffect(() => {
    if (!isAndroidNative()) return;
    let active = true;
    void api
      .getTracks({ sort: "trending", limit: 18 })
      .then((res) => {
        if (active && Array.isArray(res?.tracks) && res.tracks.length > 0) {
          registerAutoCatalogTracks("home", res.tracks);
        }
      })
      .catch(() => {});
    if (user?.id) {
      void api
        .getLikedTracks()
        .then((res) => {
          if (active && Array.isArray(res?.tracks) && res.tracks.length > 0) {
            registerAutoCatalogTracks("liked", res.tracks);
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [user?.id]);

  useEffect(() => {
    if (!isAndroidNative() || !currentTrack?.id) return;
    const isLiked = Boolean(userSyncData?.likedTrackIds?.includes(currentTrack.id));
    void syncAndroidAutoLikeState(currentTrack.id, isLiked);
  }, [currentTrack?.id, userSyncData?.likedTrackIds]);

  // Synchronize Playback State whenever isPlaying, duration, or playbackRate changes (WebView <audio> only)
  useEffect(() => {
    if (nativeAudioActiveRef.current) return;
    const audio = getSingletonAudio();
    const pos = audio ? audio.currentTime : currentTimeRef.current;
    void updateAndroidPlaybackState({
      isPlaying,
      position: pos,
      duration,
      playbackRate,
    });
  }, [isPlaying, duration, playbackRate]);

  const activeLyricIndex = useMemo(
    () => findActiveLyricIndex(lyrics, currentTime * 1000 - lyricsOffsetMs),
    [lyrics, currentTime, lyricsOffsetMs],
  );

  // Push full synced lyrics array to Android native Foreground Service so AVRCP car lyrics
  // continue ticking accurately even when WebView is backgrounded or screen is turned off.
  const [carLyricsVersion, setCarLyricsVersion] = useState(0);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onChanged = () => setCarLyricsVersion((v) => v + 1);
    window.addEventListener("soundify-car-lyrics-changed", onChanged);
    return () => window.removeEventListener("soundify-car-lyrics-changed", onChanged);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !currentTrack?.id) return;
    let enabled = true;
    try {
      enabled = window.localStorage?.getItem("soundify_car_live_lyrics") !== "false";
    } catch {}
    void setAndroidSyncedLyrics({
      trackId: currentTrack.id,
      lines: Array.isArray(lyrics) ? lyrics : [],
      offsetMs: lyricsOffsetMs || 0,
      enabled,
    });
  }, [currentTrack?.id, lyrics, lyricsOffsetMs, carLyricsVersion]);

  // WebView fallback push only for non-native HTML5 playback mode (native service already ticks car lyrics)
  useEffect(() => {
    if (typeof window === "undefined") return;
    let enabled = true;
    try {
      enabled = window.localStorage?.getItem("soundify_car_live_lyrics") !== "false";
    } catch {}
    if (nativeAudioActiveRef.current && enabled && isPlaying) {
      return;
    }
    const lineText =
      enabled && isPlaying && activeLyricIndex >= 0
        ? lyrics[activeLyricIndex]?.text?.trim() || ""
        : "";
    void updateAndroidCarLyric(lineText);
  }, [activeLyricIndex, isPlaying, lyrics, carLyricsVersion]);

  const warmingTrackIdsRef = useRef<Set<string>>(new Set());
  const warmTracksForInstantPlay = useCallback((tracks: Track[], maxCount = 3) => {
    if (!isNativeAudioAvailable() || !isYouTubeDirectAvailable()) return;
    if (!hasGlobalSearchPrivilege(userRef.current) && !hasPersistedGlobalAccess()) return;
    const cap = Math.max(1, Math.min(maxCount, 4));
    const candidates = (tracks || [])
      .filter(
        (t) =>
          Boolean(t?.id) &&
          isExternalTrack(t) &&
          !resolveDownloadedTrackId(t) &&
          !getVerifiedPlayableStream(t.id) &&
          !warmingTrackIdsRef.current.has(t.id),
      )
      .slice(0, cap);
    if (candidates.length === 0) return;
    for (const c of candidates) {
      warmingTrackIdsRef.current.add(c.id);
    }
    const runOne = async (tr: Track) => {
      try {
        const canonical = extractCanonicalExternalUrl(tr.pageUrl || tr.audioUrl, tr.id);
        const ytId = extractYouTubeIdClient(canonical || tr.audioUrl || tr.id);
        if (ytId) {
          const ytRes = await resolveYouTubeStreamDirect(ytId).catch(() => null);
          if (ytRes?.url) {
            rememberVerifiedPlayableStream(tr.id, {
              url: ytRes.url,
              userAgent: ytRes.userAgent,
              mimeType: ytRes.mimeType,
              source: "youtube",
              pageUrl: canonical || tr.pageUrl,
              durationSec: ytRes.durationSec || tr.durationSec,
            });
          }
          return;
        }
        if (canonical && (canonical.includes("soundcloud.com/") || canonical.includes("api.soundcloud.com/tracks/"))) {
          const scRes = await resolveSoundCloudStreamDirect(canonical).catch(() => null);
          if (scRes?.url) {
            rememberVerifiedPlayableStream(tr.id, {
              url: scRes.url,
              userAgent: scRes.userAgent,
              mimeType: scRes.mimeType,
              protocol: scRes.protocol,
              source: "soundcloud",
              pageUrl: canonical || tr.pageUrl,
              durationSec: scRes.durationSec || tr.durationSec,
            });
          }
          return;
        }
        if (tr.source === "spotify" || tr.source === "apple" || tr.source === "deezer") {
          const m = await resolveDirectMirrorOnDevice(tr, null).catch(() => null);
          if (m?.url) {
            rememberVerifiedPlayableStream(tr.id, {
              url: m.url,
              userAgent: m.userAgent,
              mimeType: m.mimeType,
              protocol: m.protocol,
              source: m.source,
              pageUrl: m.pageUrl || tr.pageUrl,
              durationSec: m.durationSec || tr.durationSec,
            });
          }
        }
      } finally {
        warmingTrackIdsRef.current.delete(tr.id);
      }
    };
    const concurrency = 2;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
      while (cursor < candidates.length) {
        const nextIdx = cursor++;
        await runOne(candidates[nextIdx]);
      }
    });
    void Promise.allSettled(workers);
  }, []);

  const playerValue = useMemo<PlayerContextValue>(
    () => ({
      currentTrack: effectiveCurrentTrack,
      queue: effectiveQueue,
      isPlaying,
      duration,
      volume,
      muted,
      shuffle,
      repeat,
      playbackRate,
      expanded,
      queueOpen,
      visualizerEnabled,
      lyrics,
      lyricsSource,
      lyricsLoading,
      analyserNode: analyserState,
      playbackContextId,
      getCurrentTime,
      playTrack,
      togglePlay,
      next,
      prev,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      setPlaybackRate,
      setExpanded,
      setQueueOpen,
      setVisualizerEnabled,
      refreshLyrics,
      setLyricsLines,
      updateTrackInQueue,
      addToQueue,
      playNextInQueue,
      removeFromQueue,
      startSongRadio,
      warmTracksForInstantPlay,
      radioLoading,
      lyricsOffsetMs,
      adjustLyricsOffset,
      saveLyricsOffset,
      applyLyricsSource,
      offlineNotice,
      dismissOfflineNotice,
      isOffline,
      isCurrentTrackOffline: Boolean(
        downloadVersion >= 0 &&
          effectiveCurrentTrack &&
          (Boolean(resolveDownloadedTrackId(effectiveCurrentTrack)) ||
            getCachedAudioBlobUrl(effectiveCurrentTrack.id) !== null),
      ),
      isBuffering,
      isCrossfading,
      crossfadeFromTrack,
    }),
    [
      effectiveCurrentTrack,
      effectiveQueue,
      isPlaying,
      duration,
      volume,
      muted,
      shuffle,
      repeat,
      playbackRate,
      expanded,
      queueOpen,
      visualizerEnabled,
      lyrics,
      lyricsSource,
      lyricsLoading,
      lyricsOffsetMs,
      analyserState,
      playbackContextId,
      getCurrentTime,
      playTrack,
      togglePlay,
      next,
      prev,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      setPlaybackRate,
      refreshLyrics,
      setLyricsLines,
      updateTrackInQueue,
      addToQueue,
      playNextInQueue,
      removeFromQueue,
      startSongRadio,
      warmTracksForInstantPlay,
      radioLoading,
      adjustLyricsOffset,
      saveLyricsOffset,
      applyLyricsSource,
      offlineNotice,
      dismissOfflineNotice,
      isOffline,
      downloadVersion,
      isBuffering,
      isCrossfading,
      crossfadeFromTrack,
    ],
  );

  const [queueToast, setQueueToast] = useState<{
    action: "playNext" | "addToQueue" | "radio";
    trackId?: string;
    title: string;
  } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onQueueToast = (ev: Event) => {
      const detail = (ev as CustomEvent<{ action?: "playNext" | "addToQueue" | "radio"; trackId?: string; title?: string }>)?.detail;
      if (!detail?.title) return;
      setQueueToast({
        action: detail.action || "addToQueue",
        trackId: detail.trackId,
        title: detail.title,
      });
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setQueueToast(null), 3200);
    };
    window.addEventListener("soundify-queue-toast", onQueueToast);
    return () => {
      window.removeEventListener("soundify-queue-toast", onQueueToast);
      if (timer) clearTimeout(timer);
    };
  }, []);

  const progressValue = useMemo<PlayerProgressContextValue>(
    () => ({
      currentTime,
      duration,
      activeLyricIndex,
    }),
    [currentTime, duration, activeLyricIndex],
  );

  return (
    <PlayerContext.Provider value={playerValue}>
      <PlayerProgressContext.Provider value={progressValue}>
        {children}
        {queueToast && (
          <aside
            role="status"
            aria-live="polite"
            style={{
              top: "calc(env(safe-area-inset-top, 0px) + 64px)",
            }}
            className="fixed inset-x-4 sm:inset-x-auto sm:start-1/2 sm:-translate-x-1/2 max-w-sm w-[calc(100%-32px)] sm:w-auto z-[9998] pointer-events-auto transition-all duration-200 animate-in fade-in slide-in-from-top-3"
          >
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-full bg-slate-900/92 dark:bg-[#161925]/95 text-white text-xs font-semibold shadow-xl border border-white/15 backdrop-blur-2xl">
              <span className="truncate">
                {queueToast.action === "playNext"
                  ? lang === "fa"
                    ? `پخش بعدی: ${queueToast.title}`
                    : `Playing next: ${queueToast.title}`
                  : queueToast.action === "radio"
                    ? lang === "fa"
                      ? `رادیوی «${queueToast.title}» شروع شد`
                      : `Started radio: ${queueToast.title}`
                    : lang === "fa"
                      ? `به صف اضافه شد: ${queueToast.title}`
                      : `Added to queue: ${queueToast.title}`}
              </span>
              {queueToast.trackId && queueToast.action !== "radio" && (
                <button
                  type="button"
                  onClick={() => {
                    if (queueToast.trackId) removeFromQueue(queueToast.trackId);
                    setQueueToast(null);
                  }}
                  className="shrink-0 rounded-full bg-white/15 hover:bg-white/25 px-2.5 py-1 text-[11px] font-bold text-indigo-300 cursor-pointer"
                >
                  {lang === "fa" ? "لغو" : "Undo"}
                </button>
              )}
            </div>
          </aside>
        )}
        {offlineNotice && (
          <aside
            role="alert"
            aria-live="assertive"
            style={{
              top: "calc(env(safe-area-inset-top, 0px) + 64px)",
            }}
            className="fixed inset-x-3.5 sm:inset-x-auto sm:start-1/2 sm:-translate-x-1/2 max-w-md w-[calc(100%-28px)] sm:w-auto z-[9999] pointer-events-auto transition-all duration-300 ease-out animate-in fade-in slide-in-from-top-4"
          >
            <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-[22px] bg-black/85 dark:bg-[#12141c]/95 text-white font-medium text-xs sm:text-[13px] shadow-[0_16px_40px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.18)] backdrop-blur-3xl border border-white/[0.18] ring-1 ring-white/5">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <WarningCircleIcon size={20} weight="fill" className="shrink-0 text-amber-400" aria-hidden="true" />
                <span className="leading-snug text-start font-medium">{offlineNotice}</span>
              </div>
              <button
                type="button"
                onClick={dismissOfflineNotice}
                className="h-7 w-7 min-h-[28px] min-w-[28px] rounded-full bg-white/10 hover:bg-white/20 active:scale-90 flex items-center justify-center transition-all cursor-pointer text-white/70 hover:text-white shrink-0"
                aria-label="بستن"
              >
                <XIcon size={14} weight="bold" aria-hidden="true" />
              </button>
            </div>
          </aside>
        )}
      </PlayerProgressContext.Provider>
    </PlayerContext.Provider>
  );
}

export function usePlayer() {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error("usePlayer must be used inside PlayerProvider");
  return ctx;
}

export function useOptionalPlayer() {
  return useContext(PlayerContext);
}

export function usePlayerProgress() {
  const ctx = useContext(PlayerProgressContext);
  if (!ctx) throw new Error("usePlayerProgress must be used inside PlayerProvider");
  return ctx;
}
