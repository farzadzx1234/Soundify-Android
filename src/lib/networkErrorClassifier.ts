/**
 * Classifies external playback/stream resolution failures so filtered or blocked
 * platforms (YouTube, SoundCloud, Spotify, Deezer) produce a clear, actionable
 * VPN prompt instead of a generic "track unavailable" message.
 */

export type ExternalFailureKind = "vpn_required" | "offline" | "bot_blocked" | "unavailable";

interface RecordedFailure {
  trackKey: string;
  kind: ExternalFailureKind;
  reason: string;
  atMs: number;
}

const FAILURE_TTL_MS = 30_000;
let lastFailure: RecordedFailure | null = null;

const FILTER_ERROR_PATTERNS = [
  /sockettimeout/i,
  /timed?\s*out/i,
  /timeout/i,
  /connectexception/i,
  /connection\s*(?:refused|reset|aborted|closed|failed|timed?\s*out)/i,
  /failed\s*to\s*connect/i,
  /econnreset/i,
  /econnrefused/i,
  /etimedout/i,
  /enetunreach/i,
  /ehostunreach/i,
  /sslhandshake/i,
  /ssl\s*exception/i,
  /tls/i,
  /cert(?:ificate)?/i,
  /unknownhost/i,
  /dns/i,
  /eofexception/i,
  /unexpected\s*end\s*of\s*stream/i,
  /network\s*is\s*unreachable/i,
  /geo[\s_-]*block/i,
  /not\s*available\s*in\s*your\s*country/i,
  /region[\s_-]*block/i,
  /restricted/i,
  /forbidden/i,
  /http[\s_-]*(?:403|451)/i,
  /\b(?:403|451)\b/,
];

const BOT_BLOCK_PATTERNS = [
  /sign\s*in\s*to\s*confirm/i,
  /not\s*a\s*bot/i,
  /bot[\s_-]*block/i,
  /captcha/i,
  /recaptcha/i,
];

const EXPLICIT_FILTER_MARKERS = [
  /err_connection_reset/i,
  /err_connection_timed_out/i,
  /err_connection_refused/i,
  /err_ssl_/i,
  /err_name_not_resolved/i,
  /err_network_/i,
  /youtube\.com/i,
  /googlevideo\.com/i,
  /soundcloud\.com/i,
];

/**
 * Classifies a raw error message and optional ExoPlayer errorCode.
 *
 * ExoPlayer IO error codes:
 * - 2001: ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
 * - 2002: ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
 * - 2004: ERROR_CODE_IO_BAD_HTTP_STATUS
 * - 2007: ERROR_CODE_IO_CLEARTEXT_NOT_PERMITTED
 */
export function classifyExternalPlaybackError(params: {
  message?: string | null;
  errorCode?: number | null;
  isOffline?: boolean;
  botBlocked?: boolean;
}): ExternalFailureKind {
  if (params.isOffline) return "offline";
  const msg = String(params.message || "").trim();
  if (params.botBlocked || BOT_BLOCK_PATTERNS.some((re) => re.test(msg))) {
    return "bot_blocked";
  }
  const code = typeof params.errorCode === "number" ? params.errorCode : 0;
  if (code === 2001 || code === 2002) {
    return "vpn_required";
  }
  if (
    FILTER_ERROR_PATTERNS.some((re) => re.test(msg)) ||
    EXPLICIT_FILTER_MARKERS.some((re) => re.test(msg))
  ) {
    return "vpn_required";
  }
  return "unavailable";
}

export function recordExternalFailure(
  trackKey: string,
  params: {
    message?: string | null;
    errorCode?: number | null;
    isOffline?: boolean;
    botBlocked?: boolean;
  },
): ExternalFailureKind {
  const kind = classifyExternalPlaybackError(params);
  lastFailure = {
    trackKey: (trackKey || "").trim(),
    kind,
    reason: String(params.message || "").slice(0, 240),
    atMs: Date.now(),
  };
  return kind;
}

export function getRecentExternalFailure(trackKey?: string): RecordedFailure | null {
  if (!lastFailure) return null;
  if (Date.now() - lastFailure.atMs > FAILURE_TTL_MS) {
    lastFailure = null;
    return null;
  }
  if (trackKey && lastFailure.trackKey && lastFailure.trackKey !== trackKey.trim()) {
    return null;
  }
  return lastFailure;
}

export function clearExternalFailure(): void {
  lastFailure = null;
}

export function formatExternalPlaybackErrorMessage(
  kind: ExternalFailureKind,
  lang: "fa" | "en" | string,
  platformName?: string,
): string {
  const isFa = lang === "fa";
  const platformLabelFa = platformName || "این پلتفرم";
  const platformLabelEn = platformName || "this platform";
  switch (kind) {
    case "offline":
      return isFa
        ? "ارتباط اینترنت قطع شد — پس از اتصال از ادامه پخش می‌شود"
        : "Connection lost — playback will resume when back online";
    case "bot_blocked":
      return isFa
        ? "آی‌پی VPN شما توسط یوتیوب محدود شده — از تنظیمات > «اتصال حساب یوتیوب» وارد شوید یا سرور VPN را عوض کنید."
        : "Your VPN IP is bot-limited by YouTube — sign in via Settings > YouTube Account or switch VPN server.";
    case "vpn_required":
      return isFa
        ? `این آهنگ از ${platformLabelFa} بدون فیلترشکن پخش نمی‌شود — لطفاً فیلترشکن را روشن کنید`
        : `This track from ${platformLabelEn} requires a VPN to play — please turn on your VPN.`;
    default:
      return isFa
        ? "این قطعه در حال حاضر قابل پخش نیست — منبع یا نسخه دیگری را امتحان کنید"
        : "This track is currently unavailable for playback — try another source or retry";
  }
}

export function getPlatformDisplayName(
  source: string | null | undefined,
  lang: "fa" | "en" | string,
): string {
  const s = (source || "").toLowerCase();
  const isFa = lang === "fa";
  if (s.includes("youtube") || s === "yt") return isFa ? "یوتیوب" : "YouTube";
  if (s.includes("soundcloud") || s === "sc") return isFa ? "ساندکلود" : "SoundCloud";
  if (s.includes("spotify") || s === "sp") return isFa ? "اسپاتیفای" : "Spotify";
  if (s.includes("deezer")) return isFa ? "دیزر" : "Deezer";
  if (s.includes("apple")) return isFa ? "اپل موزیک" : "Apple Music";
  return isFa ? "این پلتفرم" : "this platform";
}
