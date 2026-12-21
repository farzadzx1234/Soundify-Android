import { extractCleanTitleAndArtist, normalizePersianChars } from "./lyricsCleaner";

const FALLBACK_NOISE_TOKENS = new Set([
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
  "live",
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
  "extended",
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

function foldDiacriticsAndTurkish(str: string): string {
  return normalizePersianChars(str)
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u0131/g, "i") // Turkish dotless ı
    .replace(/\u0130/g, "i") // Turkish dotted İ
    .replace(/[\u015F\u015E]/g, "s") // ş / Ş
    .replace(/[\u011F\u011E]/g, "g") // ğ / Ğ
    .replace(/[\u00FC\u00DC]/g, "u") // ü / Ü
    .replace(/[\u00F6\u00D6]/g, "o") // ö / Ö
    .replace(/[\u00E7\u00C7]/g, "c") // ç / Ç
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

function stripFallbackDecorators(title: string): string {
  return title
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(
      /\((?:prod\.?|feat\.?|ft\.?|featuring|with|explicit|clean|official|officiel(?:le)?|oficial|ufficiale|audio|video|music\s*video|lyric(?:s)?(?:\s*video)?|paroles|letra(?:s)?|testo|songtext|tekst|traduction|traducida|subtitulad[oa]|subtitled|resmi|hq|hd|4k|remaster(?:ed)?(?:\s*\d{4})?|\d{4}\s*remaster(?:ed)?|radio\s*edit|single\s*version|album\s*version|original\s*mix|deluxe(?:\s*edition)?|bonus\s*track|from\s+[^)]+)[^)]*\)/gi,
      " ",
    )
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\b(?:feat\.?|ft\.?|featuring)\s+[^\-–—|(\[]+$/gi, " ")
    .replace(
      /\s*[-–—]\s*(?:\d{4}\s*remaster(?:ed)?|remaster(?:ed)?(?:\s*\d{4})?|radio\s*edit|single\s*version|album\s*version|explicit|clean|bonus\s*track|from\s+["']?[^\-–—]+)\s*$/gi,
      " ",
    )
    .replace(/\|.*$/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSymbolicTitle(raw: string): string {
  return stripFallbackDecorators((raw || "").replace(/[\u200B-\u200D\uFEFF]/g, ""))
    .replace(/\u1438/g, "<")
    .replace(/\u1433/g, ">")
    .replace(/\uFF0F/g, "/")
    .replace(/💔/g, "</3")
    .replace(/❤️|♥|♡/g, "<3")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

function expandChannelArtistVariants(rawArtist: string): string[] {
  const folded = foldDiacriticsAndTurkish(rawArtist);
  if (!folded) return [];
  const variants = new Set<string>([folded]);
  const tokens = folded.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    variants.add(tok);
    const stripped = tok.replace(/(?:vevo|official|music|records|topic|channel|tv)$/i, "");
    if (stripped.length >= 2 && stripped !== tok) {
      variants.add(stripped);
    }
  }
  if (tokens.length > 0) {
    const compact = tokens.join("");
    const compactStripped = compact.replace(/(?:vevo|official|music|records|topic|channel|tv)$/i, "");
    if (compactStripped.length >= 2 && compactStripped !== compact) {
      variants.add(compactStripped);
    }
  }
  return Array.from(variants);
}

const VERSION_QUALIFIER_PATTERNS: Array<{ key: string; re: RegExp }> = [
  {
    key: "slowed",
    re: /\b(?:slowed(?:\s*[\+&/,_-]\s*reverb|\s+down|\s+version)?|slow\s*(?:[\+&/,_-]\s*reverb|\s+down|\s+version|\s+edit|\s+mix)|reverb|0\.[5-9]\d*x|chopped(?:\s*(?:&|and)\s*screwed)?|screwed|pitch\s*(?:down|shifted))\b|\(\s*slow\s*\)|\[\s*slow\s*\]|s\s+l\s+o\s+w(?:\s+e\s+d)?|اسلو|ریورب/i,
  },
  { key: "spedup", re: /\b(?:sped\s*up|speed\s*up|nightcore|1\.[1-9]\d*x|chipmunk)\b|اسپید\s*آپ/i },
  { key: "instrumental", re: /\binstrumental\b|\bkaraoke\b|بی\s*کلام|بیکلام|کارائوکه/i },
  { key: "8d", re: /\b8d\b/i },
  { key: "acoustic", re: /\bacoustic\b|آکوستیک|اکوستیک/i },
  { key: "live", re: /\blive\b|\bconcert\b|اجرای\s*زنده|کنسرت/i },
  {
    key: "remix",
    re: /\b(?:remix|rmx|rework|bootleg|flip|refix|blend|re-?edit|mega\s*-?\s*mix|non\s*-?\s*stop|mixtape)\b|\b(?:dj|deej|deejay|club|dance|house|techno|trap|drill|dubstep|electro|deep\s*house|party|persian|rap|pop|extended|vip)\s*(?:remix|mix|edit)\b|ریمیکس|رمیکس|میکس\s*(?:شاد|جدید|رپ|پاپ|کلاب|تلفیقی|دی\s*جی)|ادیت/i,
  },
  // "DJ Snake - ..." is an artist credit. DJ Mix/Edit already matches remix above.
  { key: "dj", re: /(?:[\s[(]|^)(?:dj|deej|deejay|دی\s*جی)(?!\s*(?:remix|mix|edit)\b)(?=\s|[\])]|$)/i },
  { key: "podcast", re: /\b(?:podcast|episode|medley|session)\b|پادکست|اپیزود|مدلی/i },
  { key: "cover", re: /\b(?:cover|tribute)\b|کاور/i },
  { key: "mashup", re: /\bmash\s*-?\s*up\b|مشاپ|مش\s*آپ/i },
  { key: "vip", re: /\bvip\s*(?:mix|remix|edit)?\b/i },
  { key: "extended", re: /\bextended\s*(?:mix|version|edit)\b/i },
  { key: "lofi", re: /\blo-?fi\b/i },
  { key: "unplugged", re: /\bunplugged\b/i },
  { key: "acapella", re: /\ba\s*capp?ella\b|آکاپلا/i },
  { key: "demo", re: /\bdemo(?:\s+version|\s+track)?\b|\(\s*demo\s*\)|\[\s*demo\s*\]/i },
  { key: "freestyle", re: /\bfreestyle\b/i },
  { key: "snippet", re: /\b(?:snippet|preview|teaser|trailer|ringtone)\b|دمو|تیزر/i },
  { key: "bassboost", re: /\bbass\s*boost(?:ed)?\b|بیس\s*بوست/i },
  { key: "tiktok", re: /\btik\s*tok\s*(?:version|edit|remix|sound)\b/i },
];

function normalizeForVersionDetection(title: string | null | undefined): string {
  return (title || "")
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[\u064A\u0649]/g, "ی")
    .replace(/\u0643/g, "ک")
    .replace(/[\u0622\u0623\u0625]/g, "ا")
    // Keep decimal speed markers (0.85x, 1.25x) while splitting dotted filenames.
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 15))
    .replace(/(\d)[.٫](\d+)\s*[x×]/gi, "$1.$2x")
    .replace(/[_/\\|]+|\.(?!\d+x\b)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeVersionTitle(title: string | null | undefined): string {
  return normalizeForVersionDetection(title)
    .replace(/^(?:dj|deej|deejay|دی\s*جی) (?=[^()[\]]+? [-–—] )/i, "");
}

const UNOFFICIAL_UPLOADER_NOISE_RE =
  /\b(?:dj|deej|deejay|remix|rmx|rework|bootleg|flip|refix|mash\s*-?\s*up|slowed|slow\s*(?:\+|&|and)?\s*reverb|reverb|sped\s*up|speed\s*up|nightcore|karaoke|instrumental|8d|lo-?fi|bass\s*boost(?:ed)?|mega\s*-?\s*mix|non\s*-?\s*stop|podcast|edit|mixtape|tik\s*tok)\b|دیجی|دی\s*جی|ریمیکس|رمیکس|مشاپ|مش\s*آپ|اسلو|ریورب|اسپید|کارائوکه|پادکست|ادیت/i;

const GENERIC_PLATFORM_ARTIST_RE =
  /^(?:spotify|spotify artist|apple|apple music|artist|youtube|soundcloud|deezer|various artists|music)$/;

function extractUrlSlugText(pageUrl?: string | null): string {
  if (!pageUrl) return "";
  try {
    const u = new URL(pageUrl);
    const decoded = decodeURIComponent(u.pathname || "");
    return decoded
      .replace(/[-_./\\]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  } catch {
    return (pageUrl || "")
      .replace(/^https?:\/\/[^/]+/i, "")
      .replace(/[-_./\\?#&=]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
}

/**
 * Detects unofficial DJ/deej/remix/mashup uploads hidden in title underscores, `.mp3` rips,
 * uploader handles (e.g. `deej.farzad`), URL slugs (`ali_yasini_nesfe_shab_deej`), or
 * third-party mashup leads (`Amin Safari Ft (behnam bani) & (KAGAN) - Kojaye in shahri`).
 */
export function hasUnofficialMirrorNoise(
  targetTitle: string,
  targetArtist: string,
  candidateTitle: string,
  candidateArtist?: string,
  candidatePageUrl?: string,
): boolean {
  const normTargetAll = normalizeForVersionDetection(`${targetTitle || ""} ${targetArtist || ""}`);
  const rawCandLower = (candidateTitle || "").toLowerCase();

  // Raw audio filename rip (e.g. "Ali_yasini_Nesfe_Shab_deej.farzad.mp3")
  if (/\.(?:mp3|wav|m4a|flac|ogg|aac)\b/i.test(rawCandLower) && !/\.(?:mp3|wav|m4a|flac|ogg|aac)\b/i.test(targetTitle || "")) {
    return true;
  }

  // Check explicit version mismatches on normalized (underscore/dot-safe) title
  if (hasMismatchedVersionQualifier(targetTitle, candidateTitle)) {
    return true;
  }

  // Only check uploader/slug noise if the user isn't intentionally requesting that variant
  const targetWantsNoise = UNOFFICIAL_UPLOADER_NOISE_RE.test(normTargetAll);
  if (!targetWantsNoise) {
    const normCandArtist = normalizeForVersionDetection(candidateArtist);
    if (normCandArtist && UNOFFICIAL_UPLOADER_NOISE_RE.test(normCandArtist)) {
      return true;
    }
    const slug = normalizeForVersionDetection(extractUrlSlugText(candidatePageUrl));
    if (slug && UNOFFICIAL_UPLOADER_NOISE_RE.test(slug)) {
      return true;
    }
  }

  // Third-party lead mashup/collab guard: e.g. "Amin Safari Ft (behnam bani) & (KAGAN - Kojaye in shahri"
  const normTargetArtist = foldDiacriticsAndTurkish(targetArtist || "");
  if (normTargetArtist && !GENERIC_PLATFORM_ARTIST_RE.test(normTargetArtist)) {
    const leadMatch = (candidateTitle || "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .match(/^\s*([^()[\]\-–—|]+?)\s+(?:feat\.?|ft\.?|featuring|vs\.?|x|×)\s+/i);
    if (leadMatch?.[1]) {
      const leadArtist = foldDiacriticsAndTurkish(leadMatch[1]);
      if (leadArtist && leadArtist.length >= 3 && !FALLBACK_NOISE_TOKENS.has(leadArtist)) {
        const targetArtistCompact = normTargetArtist.replace(/\s+/g, "");
        const leadTokens = leadArtist.split(/\s+/).filter((t) => t.length >= 3 && !FALLBACK_NOISE_TOKENS.has(t));
        const leadIsTarget =
          targetArtistCompact.includes(leadArtist.replace(/\s+/g, "")) ||
          leadTokens.some((tok) => normTargetArtist.includes(tok));
        if (!leadIsTarget) {
          return true;
        }
      }
    }
  }

  return false;
}

export function extractTrackVersionTag(title: string | null | undefined): string {
  const norm = normalizeVersionTitle(title);
  if (!norm.trim()) return "";
  const keys: string[] = [];
  for (const { key, re } of VERSION_QUALIFIER_PATTERNS) {
    if (re.test(norm)) {
      keys.push(key);
    }
  }
  return keys.join("+");
}

export function hasMismatchedVersionQualifier(targetTitle: string, candidateTitle: string): boolean {
  const t = normalizeVersionTitle(targetTitle);
  const c = normalizeVersionTitle(candidateTitle);
  for (const { re } of VERSION_QUALIFIER_PATTERNS) {
    if (re.test(t) !== re.test(c)) {
      return true;
    }
  }
  return false;
}

function tokenizeSongTitle(raw: string, artistTokens: Set<string>): string[] {
  const folded = foldDiacriticsAndTurkish(stripFallbackDecorators(raw));
  if (!folded) return [];
  const rawTokens = folded
    .split(/\s+/)
    .filter((w) => w.length > 1 && !FALLBACK_NOISE_TOKENS.has(w));
  const withoutArtist = rawTokens.filter((w) => !artistTokens.has(w));
  // If stripping artist tokens removes everything (e.g. candidate was ONLY the artist name), return empty so it is rejected unless explicitly an artist self-titled comparison below.
  return withoutArtist;
}

/**
 * Verifies that an external mirror candidate (SoundCloud / YouTube) actually represents
 * the same requested song title rather than a different track by the same artist.
 */
export function isMatchingExternalFallback(
  targetTitle: string,
  targetArtist: string,
  candidateTitle: string,
  candidateArtist?: string,
  targetDurationSec?: number,
  candidateDurationSec?: number,
  candidatePageUrl?: string,
): boolean {
  if (
    typeof targetDurationSec === "number" &&
    typeof candidateDurationSec === "number" &&
    Number.isFinite(targetDurationSec) &&
    Number.isFinite(candidateDurationSec) &&
    targetDurationSec > 20 &&
    candidateDurationSec > 20 &&
    Math.abs(targetDurationSec - candidateDurationSec) > 20
  ) {
    return false;
  }

  if (hasUnofficialMirrorNoise(targetTitle, targetArtist, candidateTitle, candidateArtist, candidatePageUrl)) {
    return false;
  }

  const { title: cleanTargetTitle, artist: cleanTargetArtist } = extractCleanTitleAndArtist(
    stripFallbackDecorators(targetTitle),
    targetArtist,
  );
  const { title: cleanCandidateTitle, artist: cleanCandArtist } = extractCleanTitleAndArtist(
    stripFallbackDecorators(candidateTitle),
    candidateArtist || cleanTargetArtist,
  );

  // Also strip shared leading "Artist - " prefix OR resolve reversed "Song - Artist" oEmbed headers using candidateArtist
  let resolvedTarget = cleanTargetTitle;
  let resolvedCand = cleanCandidateTitle;
  const targetDash = stripFallbackDecorators(targetTitle).split(/\s*[-–—:]\s*/);
  const candDash = stripFallbackDecorators(candidateTitle).split(/\s*[-–—:]\s*/);
  const sharedDashPrefix =
    targetDash.length >= 2 &&
    candDash.length >= 2 &&
    foldDiacriticsAndTurkish(targetDash[0]) === foldDiacriticsAndTurkish(candDash[0]) &&
    foldDiacriticsAndTurkish(targetDash[0]).length > 1
      ? foldDiacriticsAndTurkish(targetDash[0])
      : "";

  const rawNormTargetArtist = foldDiacriticsAndTurkish(targetArtist || "");
  const isGenericRawTargetArtist =
    !rawNormTargetArtist ||
    /^(?:spotify|spotify artist|artist|youtube|soundcloud)$/.test(rawNormTargetArtist);

  let inferredTargetArtist = cleanTargetArtist || targetArtist || "";
  if (sharedDashPrefix) {
    resolvedTarget = targetDash.slice(1).join(" ").trim();
    resolvedCand = candDash.slice(1).join(" ").trim();
  } else if (targetDash.length >= 2 && isGenericRawTargetArtist) {
    const candA = foldDiacriticsAndTurkish(cleanCandArtist || candidateArtist || "");
    const left = foldDiacriticsAndTurkish(targetDash[0]);
    const right = foldDiacriticsAndTurkish(targetDash.slice(1).join(" "));
    if (candA && right === candA && left.length > 1) {
      resolvedTarget = targetDash[0].trim();
      inferredTargetArtist = targetDash.slice(1).join(" ").trim();
    } else if (candA && left === candA && right.length > 1) {
      resolvedTarget = targetDash.slice(1).join(" ").trim();
      inferredTargetArtist = targetDash[0].trim();
    }
  }

  const normTargetArtist = foldDiacriticsAndTurkish(inferredTargetArtist);
  const normCandidateArtist = foldDiacriticsAndTurkish(cleanCandArtist || candidateArtist || "");

  const normTargetRaw = foldDiacriticsAndTurkish(resolvedTarget || cleanTargetTitle);
  const normCandRaw = foldDiacriticsAndTurkish(resolvedCand || cleanCandidateTitle);
  const symTarget = normalizeSymbolicTitle(resolvedTarget || cleanTargetTitle);
  const symCand = normalizeSymbolicTitle(resolvedCand || cleanCandidateTitle);

  if ((!normTargetRaw && !symTarget) || (!normCandRaw && !symCand)) {
    return false;
  }

  // Prevent matching when candidate's cleaned title is merely the artist's own name
  if (
    normTargetArtist &&
    (normCandRaw === normTargetArtist ||
      (normTargetArtist.split(/\s+/).length >= 1 &&
        normCandRaw === normTargetArtist &&
        normTargetRaw !== normTargetArtist))
  ) {
    return false;
  }

  // Strict artist identity check: never play a random song from a completely unrelated artist
  // when targetArtist is a real artist name (not a generic platform tag).
  const candidateArtistVariants = expandChannelArtistVariants(cleanCandArtist || candidateArtist || "");
  const candidateIdentityHaystack =
    `${normCandidateArtist} ${candidateArtistVariants.join(" ")} ${foldDiacriticsAndTurkish(stripFallbackDecorators(candidateTitle))}`.trim();
  const candidateCompact = candidateIdentityHaystack.replace(/\s+/g, "");
  const splitTargetArtists = (inferredTargetArtist || "")
    .split(/\s*(?:,|&|،|×|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*/i)
    .map((p) => foldDiacriticsAndTurkish(p))
    .filter((p) => p.length >= 2 && !/^(?:spotify|spotify artist|artist|youtube|soundcloud)$/.test(p));
  const expectedArtistPhrases = [normTargetArtist, ...splitTargetArtists, sharedDashPrefix]
    .concat(
      targetDash.length >= 2 && foldDiacriticsAndTurkish(targetDash[0]).length >= 2
        ? [foldDiacriticsAndTurkish(targetDash[0])]
        : [],
    )
    .filter((p) => p.length >= 2 && !/^(?:spotify|spotify artist|artist|youtube|soundcloud)$/.test(p));

  if (expectedArtistPhrases.length > 0 && candidateIdentityHaystack) {
    const artistTokens = new Set<string>();
    for (const phrase of expectedArtistPhrases) {
      for (const tok of phrase.split(/\s+/)) {
        if (tok.length >= 2 && !FALLBACK_NOISE_TOKENS.has(tok)) {
          artistTokens.add(tok);
        }
      }
    }
    const longTokens = Array.from(artistTokens).filter((t) => t.length >= 3);
    const tokensToCheck = longTokens.length > 0 ? longTokens : Array.from(artistTokens);
    const candidateTokensSet = new Set(candidateIdentityHaystack.split(/\s+/).filter(Boolean));
    const matchesArtist =
      expectedArtistPhrases.some((p) => {
        const compactP = p.replace(/\s+/g, "");
        return compactP.length >= 5 && candidateCompact.includes(compactP);
      }) ||
      tokensToCheck.some((tok) => candidateTokensSet.has(tok));
    if (!matchesArtist) {
      return false;
    }
  }

  if (
    symTarget.length >= 1 &&
    symTarget === symCand &&
    (!normTargetArtist || normCandRaw !== normTargetArtist || normTargetRaw === normTargetArtist)
  ) {
    return true;
  }
  if (!normTargetRaw || !normCandRaw) {
    return false;
  }

  const artistTokenSet = new Set<string>();
  const targetArtistWordSet = new Set<string>();
  for (const aStr of [normTargetArtist, ...splitTargetArtists, sharedDashPrefix]) {
    if (!aStr) continue;
    for (const tok of aStr.split(/\s+/)) {
      if (tok.length > 1) {
        artistTokenSet.add(tok);
        targetArtistWordSet.add(tok);
      }
    }
  }
  // Only strip candidate channel/artist tokens that actually belong to the target artist (or channel suffixes
  // like "VEVO"/"Official") so unrelated mashup/DJ uploader names (e.g. "Amin Safari Ft Behnam Bani") stay
  // visible as mismatched extra title tokens instead of erasing themselves!
  for (const aStr of [normCandidateArtist, ...candidateArtistVariants]) {
    if (!aStr) continue;
    for (const tok of aStr.split(/\s+/)) {
      if (tok.length <= 1) continue;
      if (
        targetArtistWordSet.has(tok) ||
        Array.from(targetArtistWordSet).some((tw) => tw.length >= 3 && tok.startsWith(tw))
      ) {
        artistTokenSet.add(tok);
      }
    }
  }

  // Build non-artist song tokens for target and candidate
  let targetTokens = tokenizeSongTitle(resolvedTarget || cleanTargetTitle, artistTokenSet);
  let candTokens = tokenizeSongTitle(resolvedCand || cleanCandidateTitle, artistTokenSet);

  // Edge case: if target song title itself equals artist words (self-titled track), allow exact comparison without stripping
  if (targetTokens.length === 0) {
    const rawTargetToks = normTargetRaw
      .split(/\s+/)
      .filter((w) => w.length > 1 && !FALLBACK_NOISE_TOKENS.has(w));
    const rawCandToks = normCandRaw
      .split(/\s+/)
      .filter((w) => w.length > 1 && !FALLBACK_NOISE_TOKENS.has(w));
    if (rawTargetToks.length === 0 || rawCandToks.length === 0) return false;
    // Only allow if candidate isn't solely the bare artist name for a different title
    if (normCandidateArtist && normCandRaw === normCandidateArtist && normTargetRaw !== normCandidateArtist) {
      return false;
    }
    targetTokens = rawTargetToks;
    candTokens = rawCandToks;
  }

  if (candTokens.length === 0) {
    return false;
  }

  const targetJoin = targetTokens.join(" ");
  const candJoin = candTokens.join(" ");
  if (targetJoin === candJoin) {
    return true;
  }

  const tSet = new Set(targetTokens);
  const cSet = new Set(candTokens);

  let overlap = 0;
  for (const w of tSet) {
    if (cSet.has(w)) overlap++;
  }

  // Single-word song title: require exact single token so unrelated multi-word tracks or unparsed editions don't leak through
  if (tSet.size === 1) {
    const onlyWord = targetTokens[0];
    return cSet.has(onlyWord) && cSet.size === 1;
  }

  const recall = overlap / tSet.size;
  const f1 = (2 * overlap) / (tSet.size + cSet.size);
  return recall >= 0.75 && f1 >= 0.75;
}
