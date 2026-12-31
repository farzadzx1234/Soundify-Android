package com.soundify.app.media;

import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletionService;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Native 11-source parallel lyrics engine:
 * LRCLIB, LRC.RED (Apple-grade TTML), Unison (word-synced TTML),
 * BetterLyrics (boidu.dev), QQ Music (QRC karaoke), LyricsPlus (binimum.org + mirror),
 * NetEase 163, KuGou, YouTube Captions, YouTube Music, and Lyrics.ovh.
 *
 * Races live-verified public synced/plain lyrics endpoints in parallel using CompletionService
 * (early-exit on top-ranked synced hits, up to 8s for slower international sources)
 * with strict title/duration verification, anti-collapse timestamp validation, and TTL-bounded miss caching.
 */
@CapacitorPlugin(name = "LyricsDirect")
public class LyricsDirectPlugin extends Plugin {

    private static final String UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    private static final String LRCLIB_UA =
        "Soundify-Android/1.0 (+https://github.com/farzadzx1234/Soundify-Android)";

    private static final int CACHE_CAPACITY = 96;
    private static final int TRANSLATE_CACHE_CAPACITY = 96;
    private static final long MISS_CACHE_TTL_MS = 90_000L; // Never trap a track on "none" forever
    private static final long FAST_SYNCED_BUDGET_MS = 8_000L;
    private static final long SYNCED_CONSENSUS_WINDOW_MS = 2_800L;
    private static final Pattern FOREIGN_SCRIPT_PATTERN = Pattern.compile(
        "[\\u0900-\\u09FF\\u0B00-\\u0BFF\\u0C00-\\u0C7F\\u0E00-\\u0E7F\\u0400-\\u04FF\\u3040-\\u30FF\\u4E00-\\u9FFF\\uAC00-\\uD7AF]"
    );
    private static final Pattern PERSIAN_ARABIC_SCRIPT_PATTERN = Pattern.compile("[\\u0600-\\u06FF]");
    private static final Pattern LATIN_SCRIPT_PATTERN = Pattern.compile("[a-zA-Z]");
    private static final Set<String> GENERIC_ARTIST_TOKENS = new HashSet<>(java.util.Arrays.asList(
        "the", "and", "feat", "ft", "with", "music", "official", "records", "record",
        "entertainment", "media", "studio", "studios", "channel", "vevo", "topic",
        "production", "productions", "audio", "video", "lyrics", "lyric", "live",
        "remix", "radio", "club", "band", "sound", "sounds", "persian", "rap", "hiphop",
        "tv", "hd", "hq", "pm", "avang", "javan", "bia2", "nex1", "taraneh", "moltafet",
        "label", "distribution", "network", "presents", "original"
    ));
    private static final ExecutorService IO_EXECUTOR = Executors.newCachedThreadPool();
    private static final Map<String, Long> MISS_CACHE_TIMESTAMPS = new ConcurrentHashMap<>();

    private static final Pattern NOISE_PATTERN = Pattern.compile(
        "\\((?:from|official|lyrical?|video|audio|live|explicit|clean|visualizer|music\\s+video|feat\\.?|ft\\.?)[^)]*\\)|\\[[^]]*\\]|\\b(?:official\\s+(?:video|audio|music\\s+video)|lyrical?|visualizer|explicit|clean|full\\s+song|4k\\s+video|hd\\s+video)\\b",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern TTML_P_PATTERN = Pattern.compile(
        "<p[^>]*\\bbegin=\"([^\"]+)\"[^>]*>(.*?)</p>",
        Pattern.CASE_INSENSITIVE | Pattern.DOTALL
    );
    private static final Pattern TTML_NON_VOCAL_SPAN_PATTERN = Pattern.compile(
        "<span[^>]*ttm:role=\"(?:x-translation|x-roman)\"[^>]*>.*?</span>",
        Pattern.CASE_INSENSITIVE | Pattern.DOTALL
    );
    private static final Pattern QRC_CONTENT_ATTR_PATTERN = Pattern.compile(
        "LyricContent=\"([^\"]+)\"",
        Pattern.CASE_INSENSITIVE | Pattern.DOTALL
    );
    private static final Pattern QRC_LINE_PATTERN = Pattern.compile(
        "^\\[(\\d+),(\\d+)\\](.*)$"
    );
    private static final Pattern QRC_SYLLABLE_PATTERN = Pattern.compile(
        "\\(\\d+,\\d+\\)"
    );
    private static final Pattern YT_XML_TEXT_PATTERN = Pattern.compile(
        "<text[^>]*start=\"([0-9.]+)\"[^>]*>(.*?)</text>",
        Pattern.CASE_INSENSITIVE | Pattern.DOTALL
    );
    private static final Pattern YT_SRV3_P_PATTERN = Pattern.compile(
        "<p[^>]*\\bt=\"([0-9]+)\"[^>]*>(.*?)</p>",
        Pattern.CASE_INSENSITIVE | Pattern.DOTALL
    );
    private static final Pattern YT_SRV3_S_PATTERN = Pattern.compile(
        "<s\\b([^>]*)>(.*?)</s>",
        Pattern.CASE_INSENSITIVE | Pattern.DOTALL
    );
    private static final Pattern YT_SRV3_S_OFFSET_PATTERN = Pattern.compile(
        "\\bt=\"([0-9]+)\"",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern YT_NON_VOCAL_CUE_PATTERN = Pattern.compile(
        "(?:\\[|\\()\\s*(?:(?:صدای\\s+|افکت\\s+)?(?:موسیقی|موزیک|آواز|اواز|آهنگ|اهنگ|هم[\\u200c\\s]?خوانی|بی[\\u200c\\s]?کلام|اینترو|اوترو|سکوت|تشویق|دست\\s*زدن|خنده|گریه|سرفه|نفس|هق[\\u200c\\s]?هق|فریاد|جیغ|آه|پس[\\u200c\\s]?زمینه|متن|صوت[یی])(?:\\s*(?:و|یا|پس[\\u200c\\s]?زمینه|متن|بی[\\u200c\\s]?کلام|بیکلام|ملایم|شاد|غمگین|آرام|بلند|کوتاه|صوتی|موسیقی|موزیک|آواز|اواز|هم[\\u200c\\s]?خوانی|تشویق|خنده|گریه|نفس|آه))*|(?:music|singing|applause|cheering|laughter|laughing|laughs?|chuckle[sd]?|sigh[sd]?|gasp[sd]?|cough[sd]?|groan[sd]?|grunt[sd]?|scream[sd]?|screaming|whisper[sd]?|whispering|crying|sobbing|panting|snort[sd]?|snicker[sd]?|clearing\\s+throat|instrumental|intro|outro|silence|beat(?:\\s+drops?)?|background\\s+music|upbeat\\s+music|dramatic\\s+music|sad\\s+music|slow\\s+music|soft\\s+music|loud\\s+music|guitar|piano|drums|bass|synth|vocals?|vocalizing|humming|rapping|sound\\s+effects?|sfx|crowd|clapping|snapping|whistling|no\\s+music|foreign|inaudible|unintelligible|speaking|talking)(?:\\s*(?:and|&|or|/|,)\\s*(?:music|singing|applause|cheering|laughter|laughing|vocals?|vocalizing|humming|instrumental|guitar|piano|drums|bass|beat|crowd|clapping|sfx|sound\\s+effects?|whistling|sighs?|screaming|whispering))*)\\s*(?:\\]|\\))",
        Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE
    );
    private static final Pattern YT_MUSIC_NOTE_SYMBOL_PATTERN = Pattern.compile("[\\u266A\\u266B\\u266C\\uD83C\\uDFB5\\uD83C\\uDFB6]+");
    private static final Pattern YT_LEADING_MARKER_PATTERN = Pattern.compile("^(?:>>+|>\\s*|[-\\u2022]\\s+)+");
    private static final Pattern HTML_NUMERIC_ENTITY_PATTERN = Pattern.compile("&#(x[0-9a-fA-F]+|\\d+);");
    private static final Map<String, String> YT_LYRICS_VID_CACHE = new LinkedHashMap<String, String>(96, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, String> eldest) {
            return size() > 96;
        }
    };
    private static final Pattern LRC_LINE_PATTERN = Pattern.compile("\\[(\\d{1,3}):(\\d{2})(?:[.:](\\d{1,3}))?\\]");

    private static final class TimedLine {
        final long timeMs;
        final String text;
        TimedLine(long timeMs, String text) {
            this.timeMs = timeMs;
            this.text = text;
        }
    }

    private static final class LyricsCandidate {
        final String source;
        final boolean isSynced;
        final String lrcContent;
        final String plainLyrics;
        final String providerTrackName;
        final String providerArtistName;
        final int lineCount;
        final int priorityRank;
        final double durationSec;

        LyricsCandidate(
            String source,
            boolean isSynced,
            String lrcContent,
            String plainLyrics,
            String providerTrackName,
            String providerArtistName,
            int lineCount,
            int priorityRank
        ) {
            this(source, isSynced, lrcContent, plainLyrics, providerTrackName, providerArtistName, lineCount, priorityRank, 0.0);
        }

        LyricsCandidate(
            String source,
            boolean isSynced,
            String lrcContent,
            String plainLyrics,
            String providerTrackName,
            String providerArtistName,
            int lineCount,
            int priorityRank,
            double durationSec
        ) {
            this.source = source;
            this.isSynced = isSynced;
            this.lrcContent = lrcContent != null ? lrcContent : "";
            this.plainLyrics = plainLyrics != null ? plainLyrics : "";
            this.providerTrackName = providerTrackName != null ? providerTrackName : "";
            this.providerArtistName = providerArtistName != null ? providerArtistName : "";
            this.lineCount = lineCount;
            this.priorityRank = priorityRank;
            this.durationSec = durationSec > 0.0 ? durationSec : 0.0;
        }
    }

    private static final Map<String, LyricsCandidate> LRU_CACHE = new LinkedHashMap<String, LyricsCandidate>(CACHE_CAPACITY, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, LyricsCandidate> eldest) {
            return size() > CACHE_CAPACITY;
        }
    };

    private static final Map<String, List<String>> TRANSLATE_LRU_CACHE =
        new LinkedHashMap<String, List<String>>(TRANSLATE_CACHE_CAPACITY, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, List<String>> eldest) {
                return size() > TRANSLATE_CACHE_CAPACITY;
            }
        };

    private static String cleanTitleNoise(String raw) {
        if (raw == null) return "";
        String cleaned = NOISE_PATTERN.matcher(raw).replaceAll(" ");
        int pipeIdx = cleaned.indexOf(" | ");
        if (pipeIdx > 0) {
            cleaned = cleaned.substring(0, pipeIdx);
        }
        cleaned = cleaned.replaceAll("\\s+", " ").trim();
        return cleaned.isEmpty() ? raw.trim() : cleaned;
    }

    private static String stripLeadingArtist(String title, String artist) {
        if (title == null) return "";
        String t = title.trim();
        if (artist == null || artist.trim().isEmpty()) return t;
        Matcher sep = Pattern.compile("^([^\\-–—]{2,60})\\s*[\\-–—]\\s+(.+)$").matcher(t);
        if (sep.matches()) {
            String prefix = normalizeTokens(sep.group(1));
            String rest = sep.group(2).trim();
            String normArtist = normalizeTokens(artist);
            if (!rest.isEmpty() && !prefix.isEmpty() && !normArtist.isEmpty()) {
                if (prefix.equals(normArtist) || prefix.contains(normArtist) || normArtist.contains(prefix)) {
                    return rest;
                }
            }
        }
        return t;
    }

    private static String normalizeTokens(String raw) {
        if (raw == null) return "";
        return cleanTitleNoise(raw)
            .toLowerCase(Locale.ROOT)
            .replace('\u200c', ' ')
            .replaceAll("[^\\p{L}\\p{Nd}\\s]", " ")
            .replaceAll("\\s+", " ")
            .trim();
    }

    private static double computeSimilarity(String a, String b) {
        String na = normalizeTokens(a);
        String nb = normalizeTokens(b);
        if (na.isEmpty() || nb.isEmpty()) return 0.0;
        if (na.equals(nb)) return 1.0;
        if (na.length() >= 4 && nb.length() >= 4 && (na.contains(nb) || nb.contains(na))) return 0.85;

        Set<String> setA = new HashSet<>();
        for (String tok : na.split("\\s+")) {
            if (!tok.isEmpty()) setA.add(tok);
        }
        Set<String> setB = new HashSet<>();
        for (String tok : nb.split("\\s+")) {
            if (!tok.isEmpty()) setB.add(tok);
        }
        if (setA.isEmpty() || setB.isEmpty()) return 0.0;
        int inter = 0;
        for (String t : setA) {
            if (setB.contains(t)) inter++;
        }
        return (2.0 * inter) / (setA.size() + setB.size());
    }

    private static boolean isChannelOrLabelArtist(String artist) {
        String na = normalizeTokens(artist);
        if (na.isEmpty()) return true;
        String[] parts = na.split("\\s+");
        for (String p : parts) {
            if (p.length() >= 3 && !GENERIC_ARTIST_TOKENS.contains(p)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Extracts real artist & title when tracks from YouTube/SoundCloud have format
     * "Habib - Bezan Baran" under an uploader channel like "Lyra Entertainment" or "Moltafet".
     */
    private static String[] extractEmbeddedArtistTitle(String rawTitle, String rawArtist) {
        String cleanArtist = cleanTitleNoise(rawArtist);
        String stripped = cleanTitleNoise(stripLeadingArtist(rawTitle, cleanArtist));
        Matcher sep = Pattern.compile("^([^\\-–—]{2,48})\\s*[\\-–—]\\s+(.+)$").matcher(stripped);
        if (sep.matches()) {
            String embeddedArtist = cleanTitleNoise(sep.group(1));
            String embeddedTitle = cleanTitleNoise(sep.group(2));
            String normRight = normalizeTokens(embeddedTitle);
            boolean rightIsVersionTag = normRight.isEmpty()
                || normRight.matches("^(?:remix|live|acoustic|instrumental|slowed|reverb|sped up|extended|radio edit|explicit|clean|demo|edit|version|remaster(?:ed)?|official|audio|video|part\\s*\\d+|pt\\s*\\d+)$");
            if (!rightIsVersionTag
                && !embeddedArtist.isEmpty()
                && embeddedTitle.length() >= 2
                && embeddedArtist.split("\\s+").length <= 4
                && !isChannelOrLabelArtist(embeddedArtist)) {
                return new String[] { embeddedTitle, embeddedArtist };
            }
        }
        return new String[] { stripped, cleanArtist };
    }

    private static boolean isValidLyricsArtistMatch(String targetArtist, String candArtist) {
        String nt = normalizeTokens(targetArtist);
        if (nt.isEmpty()) return true;
        String nc = normalizeTokens(candArtist);
        if (nc.isEmpty()) return false;
        if (nt.equals(nc)) return true;
        if (computeSimilarity(nt, nc) >= 0.45) return true;

        // Whole-token distinctive overlap: allows "Pooria Putak" <-> "Putak & Alkonoiz",
        // "Reza Pishro" <-> "Pishro", "MiyaGi & Эндшпиль" <-> "Miyagi", while blocking "ali" <-> "alireza".
        Set<String> targetToks = new HashSet<>();
        for (String tok : nt.split("\\s+")) {
            if (tok.length() >= 2 && !GENERIC_ARTIST_TOKENS.contains(tok)) targetToks.add(tok);
        }
        Set<String> candToks = new HashSet<>();
        for (String tok : nc.split("\\s+")) {
            if (tok.length() >= 2 && !GENERIC_ARTIST_TOKENS.contains(tok)) candToks.add(tok);
        }
        if (targetToks.isEmpty() || candToks.isEmpty()) return false;
        for (String t : targetToks) {
            if (t.length() >= 4 && candToks.contains(t)) {
                return true;
            }
        }
        int matched = 0;
        for (String t : targetToks) {
            if (candToks.contains(t)) matched++;
        }
        if (targetToks.size() == 1) {
            return matched == 1;
        }
        return matched >= Math.min(2, targetToks.size())
            || (matched == 1 && candToks.size() == 1);
    }

    private static boolean isCrossScriptArtistPair(String a, String b) {
        if (a == null || b == null || a.trim().isEmpty() || b.trim().isEmpty()) return false;
        boolean aFa = PERSIAN_ARABIC_SCRIPT_PATTERN.matcher(a).find();
        boolean bFa = PERSIAN_ARABIC_SCRIPT_PATTERN.matcher(b).find();
        boolean aLat = LATIN_SCRIPT_PATTERN.matcher(a).find();
        boolean bLat = LATIN_SCRIPT_PATTERN.matcher(b).find();
        return (aFa && !aLat && bLat && !bFa) || (bFa && !bLat && aLat && !aFa);
    }

    private static boolean isScriptCompatible(String title, String artist, String lyricsText) {
        if (lyricsText == null || lyricsText.isEmpty()) return true;
        String meta = (title != null ? title : "") + " " + (artist != null ? artist : "");
        if (FOREIGN_SCRIPT_PATTERN.matcher(meta).find()) {
            return true;
        }
        int foreignChars = 0;
        int sampleLen = Math.min(lyricsText.length(), 800);
        for (int i = 0; i < sampleLen; i++) {
            char ch = lyricsText.charAt(i);
            if ((ch >= '\u0900' && ch <= '\u09FF')
                || (ch >= '\u0B00' && ch <= '\u0BFF')
                || (ch >= '\u0C00' && ch <= '\u0C7F')
                || (ch >= '\u0E00' && ch <= '\u0E7F')
                || (ch >= '\u0400' && ch <= '\u04FF')
                || (ch >= '\u3040' && ch <= '\u30FF')
                || (ch >= '\u4E00' && ch <= '\u9FFF')
                || (ch >= '\uAC00' && ch <= '\uD7AF')) {
                foreignChars++;
                if (foreignChars >= 4) return false;
            }
        }
        return true;
    }

    private static double scoreLyricsCandidate(LyricsCandidate c, String title, String artist) {
        return scoreLyricsCandidate(c, title, artist, 0);
    }

    private static double scoreLyricsCandidate(LyricsCandidate c, String title, String artist, int targetDurationSec) {
        double titleSim = computeSimilarity(title, c.providerTrackName != null && !c.providerTrackName.isEmpty() ? c.providerTrackName : title);
        String nt = normalizeTokens(title);
        String ncTitle = normalizeTokens(c.providerTrackName);
        double titleScore = (!ncTitle.isEmpty() && nt.equals(ncTitle)) ? 50.0 : (titleSim * 36.0);

        double artistScore = 20.0;
        if (artist != null && !artist.trim().isEmpty()) {
            String na = normalizeTokens(artist);
            String ncArtist = normalizeTokens(c.providerArtistName);
            if (!ncArtist.isEmpty() && na.equals(ncArtist)) {
                artistScore = 36.0;
            } else if (isValidLyricsArtistMatch(artist, c.providerArtistName)) {
                artistScore = 24.0;
            } else {
                artistScore = -40.0;
            }
        }

        // Exact duration matching eliminates ±1–3s radio-edit / music-video sync drift
        double durationScore = 0.0;
        if (targetDurationSec > 20 && c.durationSec > 20.0) {
            double delta = Math.abs(targetDurationSec - c.durationSec);
            if (delta <= 1.0) durationScore = 24.0;
            else if (delta <= 2.0) durationScore = 14.0;
            else if (delta <= 3.5) durationScore = 4.0;
            else if (delta <= 6.0) durationScore = -10.0;
            else durationScore = -28.0;
        }

        double sourceBonus = 4.0;
        if ("lrc-red".equals(c.source)) sourceBonus = 20.0;
        else if ("unison".equals(c.source)) sourceBonus = 16.0;
        else if ("lrclib".equals(c.source)) sourceBonus = 14.0;
        else if ("betterlyrics".equals(c.source)) sourceBonus = 11.0;
        else if ("lyricsplus".equals(c.source)) sourceBonus = 10.0;
        else if ("qq-music".equals(c.source)) sourceBonus = 8.0;
        else if ("netease".equals(c.source)) sourceBonus = 7.0;
        else if ("kugou".equals(c.source)) sourceBonus = 6.0;
        else if ("youtube-captions".equals(c.source)) sourceBonus = 3.0;

        return titleScore + artistScore + durationScore + sourceBonus + (c.isSynced ? 15.0 : 0.0);
    }

    private static boolean isValidLyricsMatch(
        String targetArtist,
        String candArtist,
        int targetDurationSec,
        double candDurationSec
    ) {
        if (!isValidLyricsArtistMatch(targetArtist, candArtist)) {
            return false;
        }
        if (targetDurationSec > 20 && candDurationSec > 20.0 && Math.abs(targetDurationSec - candDurationSec) > 22.0) {
            return false;
        }
        return true;
    }

    private static boolean isValidLyricsMatchWithTitle(
        String targetArtist,
        String candArtist,
        String targetTitle,
        String candTitle,
        int targetDurationSec,
        double candDurationSec
    ) {
        if (targetDurationSec > 20 && candDurationSec > 20.0 && Math.abs(targetDurationSec - candDurationSec) > 22.0) {
            return false;
        }
        if (isValidLyricsArtistMatch(targetArtist, candArtist)) {
            return true;
        }
        // Allow Persian <-> Finglish artist transliteration when title matches tightly and duration matches closely
        if (isCrossScriptArtistPair(targetArtist, candArtist)
            && computeSimilarity(targetTitle, candTitle) >= 0.85
            && targetDurationSec > 20 && candDurationSec > 20.0
            && Math.abs(targetDurationSec - candDurationSec) <= 12.0) {
            return true;
        }
        return false;
    }

    private static int countSyncedLines(String lrc) {
        if (lrc == null || lrc.trim().isEmpty()) return 0;
        int count = 0;
        for (String line : lrc.split("\\r?\\n")) {
            if (LRC_LINE_PATTERN.matcher(line).find()) {
                String txt = line.replaceAll("\\[\\d{1,3}:\\d{2}(?:\\.\\d{1,3})?\\]", "").trim();
                if (!txt.isEmpty()) count++;
            }
        }
        return count;
    }

    private static String formatLrcTimeMs(long ms) {
        long clamped = Math.max(0L, ms);
        long roundedCs = (clamped + 5L) / 10L;
        long totalSec = roundedCs / 100L;
        long min = totalSec / 60L;
        long sec = totalSec % 60L;
        long cs = roundedCs % 100L;
        return String.format(Locale.US, "[%02d:%02d.%02d]", min, sec, cs);
    }

    private static long parseTimeExpressionToMs(String expr) {
        if (expr == null) return -1L;
        String t = expr.trim();
        if (t.isEmpty()) return -1L;
        if (t.endsWith("ms")) {
            try {
                return Math.round(Double.parseDouble(t.substring(0, t.length() - 2)));
            } catch (NumberFormatException ignored) {
                return -1L;
            }
        }
        if (t.endsWith("s")) {
            try {
                return Math.round(Double.parseDouble(t.substring(0, t.length() - 1)) * 1000.0);
            } catch (NumberFormatException ignored) {
                return -1L;
            }
        }
        String[] parts = t.split(":");
        try {
            if (parts.length == 3) {
                long h = Long.parseLong(parts[0]);
                long m = Long.parseLong(parts[1]);
                double s = Double.parseDouble(parts[2]);
                return h * 3600_000L + m * 60_000L + Math.round(s * 1000.0);
            } else if (parts.length == 2) {
                long m = Long.parseLong(parts[0]);
                double s = Double.parseDouble(parts[1]);
                return m * 60_000L + Math.round(s * 1000.0);
            } else if (parts.length == 1) {
                return Math.round(Double.parseDouble(parts[0]) * 1000.0);
            }
        } catch (NumberFormatException ignored) {}
        return -1L;
    }

    /**
     * Rejects broken/collapsed timestamps (such as LyricsPlus entries where every line is 0ms,
     * timestamps are in seconds instead of ms, or the final line ends at 10s of a 3-minute track),
     * which otherwise cause the player to lock onto the last lyric line right after playback starts.
     */
    private static boolean isValidSyncedTiming(List<Long> timesMs, int durationSec) {
        if (timesMs == null || timesMs.size() < 3) return false;
        long min = Long.MAX_VALUE;
        long max = Long.MIN_VALUE;
        int nearZeroCount = 0;
        Set<Long> unique = new HashSet<>();
        for (Long raw : timesMs) {
            if (raw == null || raw < 0L) continue;
            long v = raw;
            if (v < min) min = v;
            if (v > max) max = v;
            if (v <= 1500L) nearZeroCount++;
            unique.add(v / 100L);
        }
        if (unique.size() < 3) return false;
        if (nearZeroCount * 2 >= timesMs.size()) return false;
        if (timesMs.size() >= 6 && (max - min) < 10_000L) return false;
        if (durationSec >= 35 && max < 10_000L) return false;
        if (durationSec >= 45 && max < (long) (durationSec * 1000.0 * 0.25)) return false;
        if (durationSec >= 30 && max > (long) ((durationSec + 90) * 1000.0)) return false;
        return true;
    }

    private static boolean isValidSyncedLrc(String lrc, int durationSec) {
        if (lrc == null || lrc.trim().isEmpty()) return false;
        List<Long> times = new ArrayList<>();
        for (String raw : lrc.split("\\r?\\n")) {
            Matcher m = LRC_LINE_PATTERN.matcher(raw);
            if (m.find()) {
                try {
                    long min = Long.parseLong(m.group(1));
                    long sec = Long.parseLong(m.group(2));
                    String frac = m.group(3);
                    long ms = 0L;
                    if (frac != null) {
                        if (frac.length() == 1) ms = Long.parseLong(frac) * 100L;
                        else if (frac.length() == 2) ms = Long.parseLong(frac) * 10L;
                        else ms = Long.parseLong(frac.substring(0, 3));
                    }
                    times.add(min * 60_000L + sec * 1000L + ms);
                } catch (NumberFormatException ignored) {}
            }
        }
        return isValidSyncedTiming(times, durationSec);
    }

    private static String extractPlainTextFromLrc(String lrc) {
        if (lrc == null || lrc.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        for (String raw : lrc.split("\\r?\\n")) {
            String text = raw.replaceAll("\\[\\d{1,3}:\\d{2}(?:[.:]\\d{1,3})?\\]", "").trim();
            if (!text.isEmpty() && !text.matches("^\\[[a-zA-Z]+:.*\\]$")) {
                if (sb.length() > 0) sb.append('\n');
                sb.append(text);
            }
        }
        return sb.toString().trim();
    }

    private static String buildSortedLrcFromTimedLines(List<TimedLine> lines, int durationSec) {
        if (lines == null || lines.size() < 3) return null;
        Collections.sort(lines, (a, b) -> Long.compare(a.timeMs, b.timeMs));
        List<Long> times = new ArrayList<>(lines.size());
        StringBuilder sb = new StringBuilder();
        for (TimedLine tl : lines) {
            times.add(tl.timeMs);
            sb.append(formatLrcTimeMs(tl.timeMs)).append(' ').append(tl.text).append('\n');
        }
        if (!isValidSyncedTiming(times, durationSec)) return null;
        return sb.toString().trim();
    }

    private static String parseTtmlToLrc(String ttml, int durationSec) {
        if (ttml == null || ttml.isEmpty()) return null;
        Matcher pm = TTML_P_PATTERN.matcher(ttml);
        List<TimedLine> timed = new ArrayList<>();
        while (pm.find()) {
            long ms = parseTimeExpressionToMs(pm.group(1));
            if (ms < 0L) continue;
            String inner = TTML_NON_VOCAL_SPAN_PATTERN.matcher(pm.group(2)).replaceAll("");
            String text = decodeHtmlEntities(inner);
            if (!text.isEmpty()) {
                timed.add(new TimedLine(ms, text));
            }
        }
        return buildSortedLrcFromTimedLines(timed, durationSec);
    }

    private static String decodeHtmlEntitiesPreserveWhitespace(String s) {
        if (s == null || s.isEmpty()) return "";
        String decoded = s.replaceAll("<[^>]+>", "")
            .replace("&amp;", "&")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&nbsp;", " ")
            .replace("&#10;", "\n")
            .replace("&#13;", "");
        Matcher nm = HTML_NUMERIC_ENTITY_PATTERN.matcher(decoded);
        StringBuffer sb = new StringBuffer(decoded.length());
        while (nm.find()) {
            String tok = nm.group(1);
            try {
                int cp = (tok.startsWith("x") || tok.startsWith("X"))
                    ? Integer.parseInt(tok.substring(1), 16)
                    : Integer.parseInt(tok, 10);
                if (cp > 0 && cp <= 0x10FFFF) {
                    nm.appendReplacement(sb, Matcher.quoteReplacement(new String(Character.toChars(cp))));
                } else {
                    nm.appendReplacement(sb, "");
                }
            } catch (Throwable ignored) {
                nm.appendReplacement(sb, "");
            }
        }
        nm.appendTail(sb);
        return sb.toString();
    }

    private static String decodeHtmlEntities(String s) {
        if (s == null || s.isEmpty()) return "";
        return decodeHtmlEntitiesPreserveWhitespace(s.replaceAll("<[^>]+>", " "))
            .replaceAll("\\s+", " ")
            .trim();
    }

    private static String cleanYouTubeCaptionLine(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        String s = decodeHtmlEntities(raw);
        if (s.isEmpty()) return "";
        s = YT_MUSIC_NOTE_SYMBOL_PATTERN.matcher(s).replaceAll(" ");
        s = YT_NON_VOCAL_CUE_PATTERN.matcher(s).replaceAll(" ");
        s = s.replaceAll("\\s+", " ").trim();
        s = YT_LEADING_MARKER_PATTERN.matcher(s).replaceAll("").trim();
        if (s.isEmpty()) return "";
        boolean hasLetterOrDigit = false;
        for (int i = 0; i < s.length(); i++) {
            if (Character.isLetterOrDigit(s.charAt(i))) {
                hasLetterOrDigit = true;
                break;
            }
        }
        return hasLetterOrDigit ? s : "";
    }

    private static final class CaptionSegment {
        final long offsetMs;
        final String text;
        CaptionSegment(long offsetMs, String text) {
            this.offsetMs = Math.max(0L, offsetMs);
            this.text = text != null ? text : "";
        }
    }

    private static void maskMatchesWithSpaces(char[] chars, Pattern pattern, String source) {
        Matcher m = pattern.matcher(source);
        while (m.find()) {
            for (int idx = m.start(); idx < m.end(); idx++) {
                chars[idx] = ' ';
            }
        }
    }

    /**
     * Resolves the exact timestamp of a logical YouTube caption line using segment-level
     * `tOffsetMs` / `<s t="...">` offsets so stripped leading non-vocal cues (`[موسیقی]`,
     * `[Music]`, `♪`, whitespace, or embedded `\n` splits) never pull the line seconds early.
     */
    private static TimedLine buildTimedLineFromCaptionSegments(long baseStartMs, List<CaptionSegment> segs) {
        if (segs == null || segs.isEmpty()) return null;
        StringBuilder raw = new StringBuilder();
        int[] segStartIdx = new int[segs.size()];
        int[] segEndIdx = new int[segs.size()];
        for (int i = 0; i < segs.size(); i++) {
            segStartIdx[i] = raw.length();
            raw.append(segs.get(i).text);
            segEndIdx[i] = raw.length();
        }
        String joined = raw.toString();
        String cleaned = cleanYouTubeCaptionLine(joined);
        if (cleaned.isEmpty()) return null;

        char[] masked = joined.toCharArray();
        maskMatchesWithSpaces(masked, YT_MUSIC_NOTE_SYMBOL_PATTERN, joined);
        maskMatchesWithSpaces(masked, YT_NON_VOCAL_CUE_PATTERN, joined);

        int firstCharIdx = -1;
        for (int i = 0; i < masked.length; i++) {
            if (Character.isLetterOrDigit(masked[i])) {
                firstCharIdx = i;
                break;
            }
        }
        long offsetMs = 0L;
        if (firstCharIdx >= 0) {
            for (int i = 0; i < segs.size(); i++) {
                if (firstCharIdx >= segStartIdx[i] && firstCharIdx < segEndIdx[i]) {
                    offsetMs = segs.get(i).offsetMs;
                    break;
                }
            }
        }
        return new TimedLine(Math.max(0L, baseStartMs + offsetMs), cleaned);
    }

    private static void appendCaptionSegmentsAsLines(
        long baseStartMs,
        List<CaptionSegment> rawSegs,
        List<TimedLine> out,
        String[] lastTextHolder,
        long[] lastMsHolder
    ) {
        if (rawSegs == null || rawSegs.isEmpty()) return;
        List<CaptionSegment> currentLine = new ArrayList<>();
        for (CaptionSegment seg : rawSegs) {
            if (seg == null || seg.text.isEmpty()) continue;
            String normalized = seg.text.replace("\r\n", "\n").replace('\r', '\n');
            int start = 0;
            int nl;
            while ((nl = normalized.indexOf('\n', start)) >= 0) {
                if (nl > start) {
                    currentLine.add(new CaptionSegment(seg.offsetMs, normalized.substring(start, nl)));
                }
                TimedLine built = buildTimedLineFromCaptionSegments(baseStartMs, currentLine);
                if (built != null && !(built.text.equals(lastTextHolder[0]) && Math.abs(built.timeMs - lastMsHolder[0]) < 1500L)) {
                    out.add(built);
                    lastTextHolder[0] = built.text;
                    lastMsHolder[0] = built.timeMs;
                }
                currentLine.clear();
                start = nl + 1;
            }
            if (start < normalized.length()) {
                currentLine.add(new CaptionSegment(seg.offsetMs, normalized.substring(start)));
            }
        }
        if (!currentLine.isEmpty()) {
            TimedLine built = buildTimedLineFromCaptionSegments(baseStartMs, currentLine);
            if (built != null && !(built.text.equals(lastTextHolder[0]) && Math.abs(built.timeMs - lastMsHolder[0]) < 1500L)) {
                out.add(built);
                lastTextHolder[0] = built.text;
                lastMsHolder[0] = built.timeMs;
            }
        }
    }

    private static List<TimedLine> parseYouTubeJson3ToTimedLines(String jsonRaw) {
        List<TimedLine> out = new ArrayList<>();
        if (jsonRaw == null || jsonRaw.trim().isEmpty()) return out;
        try {
            JSONObject root = new JSONObject(jsonRaw);
            JSONArray events = root.optJSONArray("events");
            if (events == null || events.length() == 0) return out;
            String[] lastText = new String[] { "" };
            long[] lastMs = new long[] { -10_000L };
            for (int i = 0; i < events.length(); i++) {
                JSONObject ev = events.optJSONObject(i);
                if (ev == null) continue;
                long tStartMs = ev.optLong("tStartMs", -1L);
                if (tStartMs < 0L) continue;
                JSONArray segs = ev.optJSONArray("segs");
                if (segs == null || segs.length() == 0) continue;
                List<CaptionSegment> parsedSegs = new ArrayList<>(segs.length());
                for (int j = 0; j < segs.length(); j++) {
                    JSONObject seg = segs.optJSONObject(j);
                    if (seg == null) continue;
                    String utf8 = seg.optString("utf8", "");
                    if (utf8.isEmpty()) continue;
                    long tOffsetMs = Math.max(0L, seg.optLong("tOffsetMs", 0L));
                    parsedSegs.add(new CaptionSegment(tOffsetMs, utf8));
                }
                appendCaptionSegmentsAsLines(tStartMs, parsedSegs, out, lastText, lastMs);
            }
        } catch (Throwable ignored) {}
        return out;
    }

    private static List<TimedLine> parseYouTubeCaptionXmlToTimedLines(String xmlRaw) {
        List<TimedLine> out = new ArrayList<>();
        if (xmlRaw == null || xmlRaw.trim().isEmpty()) return out;
        String[] lastText = new String[] { "" };
        long[] lastMs = new long[] { -10_000L };
        Matcher pm = YT_SRV3_P_PATTERN.matcher(xmlRaw);
        while (pm.find()) {
            try {
                long ms = Long.parseLong(pm.group(1));
                String inner = pm.group(2);
                Matcher sm = YT_SRV3_S_PATTERN.matcher(inner);
                List<CaptionSegment> parsedSegs = new ArrayList<>();
                while (sm.find()) {
                    long sOffsetMs = 0L;
                    Matcher tm = YT_SRV3_S_OFFSET_PATTERN.matcher(sm.group(1));
                    if (tm.find()) {
                        sOffsetMs = Math.max(0L, Long.parseLong(tm.group(1)));
                    }
                    String segText = decodeHtmlEntitiesPreserveWhitespace(sm.group(2));
                    if (!segText.isEmpty()) {
                        parsedSegs.add(new CaptionSegment(sOffsetMs, segText));
                    }
                }
                if (!parsedSegs.isEmpty()) {
                    appendCaptionSegmentsAsLines(ms, parsedSegs, out, lastText, lastMs);
                } else {
                    String normalizedInner = decodeHtmlEntitiesPreserveWhitespace(inner);
                    parsedSegs.add(new CaptionSegment(0L, normalizedInner));
                    appendCaptionSegmentsAsLines(ms, parsedSegs, out, lastText, lastMs);
                }
            } catch (Throwable ignored) {}
        }
        if (out.size() >= 4) return out;
        out.clear();
        lastText[0] = "";
        lastMs[0] = -10_000L;
        Matcher xm = YT_XML_TEXT_PATTERN.matcher(xmlRaw);
        while (xm.find()) {
            try {
                long ms = Math.round(Double.parseDouble(xm.group(1)) * 1000.0);
                String cleaned = cleanYouTubeCaptionLine(xm.group(2));
                if (cleaned.isEmpty()) continue;
                if (cleaned.equals(lastText[0]) && Math.abs(ms - lastMs[0]) < 1500L) continue;
                out.add(new TimedLine(ms, cleaned));
                lastText[0] = cleaned;
                lastMs[0] = ms;
            } catch (Throwable ignored) {}
        }
        return out;
    }

    private static String[] selectBestYouTubeCaptionTrack(JSONArray tracks) {
        return selectBestYouTubeCaptionTrack(tracks, "", "");
    }

    private static String[] selectBestYouTubeCaptionTrack(JSONArray tracks, String title, String artist) {
        if (tracks == null || tracks.length() == 0) return null;
        String meta = (title != null ? title : "") + " " + (artist != null ? artist : "");
        boolean preferPersian = PERSIAN_ARABIC_SCRIPT_PATTERN.matcher(meta).find();
        String primaryLang = preferPersian ? "fa" : "en";
        String secondaryLang = preferPersian ? "en" : "fa";

        String manualPrimaryUrl = null;
        String manualSecondaryUrl = null;
        String manualAnyUrl = null;
        String asrPrimaryUrl = null;
        String asrSecondaryUrl = null;
        String asrAnyUrl = null;
        String firstAnyUrl = null;
        String firstAnyKind = "";

        for (int i = 0; i < tracks.length(); i++) {
            JSONObject tr = tracks.optJSONObject(i);
            if (tr == null) continue;
            String baseUrl = tr.optString("baseUrl", "").trim();
            if (baseUrl.isEmpty()) continue;
            // Skip machine-translated tracks (`tlang=`) whenever an original track exists
            boolean isTranslated = baseUrl.contains("tlang=");
            String kind = tr.optString("kind", "").trim().toLowerCase(Locale.ROOT);
            String lang = tr.optString("languageCode", "").trim().toLowerCase(Locale.ROOT);
            boolean isAsr = "asr".equals(kind);
            boolean isPrimary = lang.startsWith(primaryLang);
            boolean isSecondary = lang.startsWith(secondaryLang);

            if (firstAnyUrl == null) {
                firstAnyUrl = baseUrl;
                firstAnyKind = kind;
            }
            if (isTranslated) continue;

            if (!isAsr) {
                if (isPrimary && manualPrimaryUrl == null) {
                    manualPrimaryUrl = baseUrl;
                    break;
                }
                if (isSecondary && manualSecondaryUrl == null) {
                    manualSecondaryUrl = baseUrl;
                }
                if (manualAnyUrl == null) {
                    manualAnyUrl = baseUrl;
                }
            } else {
                if (isPrimary && asrPrimaryUrl == null) {
                    asrPrimaryUrl = baseUrl;
                } else if (isSecondary && asrSecondaryUrl == null) {
                    asrSecondaryUrl = baseUrl;
                }
                if (asrAnyUrl == null) {
                    asrAnyUrl = baseUrl;
                }
            }
        }
        if (manualPrimaryUrl != null) return new String[] { manualPrimaryUrl, "0" };
        if (manualSecondaryUrl != null) return new String[] { manualSecondaryUrl, "0" };
        if (manualAnyUrl != null) return new String[] { manualAnyUrl, "0" };
        if (asrPrimaryUrl != null) return new String[] { asrPrimaryUrl, "1" };
        if (asrSecondaryUrl != null) return new String[] { asrSecondaryUrl, "1" };
        if (asrAnyUrl != null) return new String[] { asrAnyUrl, "1" };
        if (firstAnyUrl != null) return new String[] { firstAnyUrl, "asr".equals(firstAnyKind) ? "1" : "0" };
        return null;
    }

    private static String appendYouTubeFmtJson3(String baseUrl) {
        if (baseUrl == null || baseUrl.isEmpty()) return "";
        if (baseUrl.contains("fmt=")) {
            return baseUrl.replaceAll("([?&])fmt=[^&]*", "$1fmt=json3");
        }
        return baseUrl + (baseUrl.contains("?") ? "&" : "?") + "fmt=json3";
    }

    private static String httpRequest(String method, String urlStr, Map<String, String> headers, String jsonBody) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(3200);
            conn.setReadTimeout(5000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", "*/*");
            if (headers != null) {
                for (Map.Entry<String, String> e : headers.entrySet()) {
                    conn.setRequestProperty(e.getKey(), e.getValue());
                }
            }
            if (jsonBody != null) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                byte[] b = jsonBody.getBytes(StandardCharsets.UTF_8);
                conn.setFixedLengthStreamingMode(b.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(b);
                }
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                return null;
            }
            try (InputStream is = conn.getInputStream();
                 ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = is.read(buf)) > 0) {
                    baos.write(buf, 0, n);
                }
                return baos.toString(StandardCharsets.UTF_8.name());
            }
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    // 1. LRCLIB
    private static LyricsCandidate fetchFromLrclib(String title, String artist, int durationSec, boolean[] responded) {
        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("L-User-Agent", LRCLIB_UA);
            headers.put("User-Agent", UA);

            if (!artist.isEmpty()) {
                String url = "https://lrclib.net/api/get?track_name=" + URLEncoder.encode(title, "UTF-8")
                    + "&artist_name=" + URLEncoder.encode(artist, "UTF-8")
                    + (durationSec > 0 ? "&duration=" + durationSec : "");
                String body = httpRequest("GET", url, headers, null);
                if (body != null) {
                    responded[0] = true;
                    JSONObject obj = new JSONObject(body);
                    String synced = obj.optString("syncedLyrics", "").trim();
                    String plain = obj.optString("plainLyrics", "").trim();
                    String tn = obj.optString("trackName", "");
                    String an = obj.optString("artistName", "");
                    double dur = obj.optDouble("duration", 0.0);
                    if (isValidLyricsMatch(artist, an, durationSec, dur)
                        && (tn.isEmpty() || computeSimilarity(title, tn) >= 0.45)) {
                        if (countSyncedLines(synced) >= 3 && isValidSyncedLrc(synced, durationSec)) {
                            return new LyricsCandidate("lrclib", true, synced, plain, tn, an, countSyncedLines(synced), 1, dur);
                        }
                        if (!plain.isEmpty() && plain.split("\\r?\\n").length >= 3) {
                            return new LyricsCandidate("lrclib-plain", false, "", plain, tn, an, plain.split("\\r?\\n").length, 10, dur);
                        }
                    }
                }
            }

            String q = (artist.isEmpty() ? title : artist + " " + title).trim();
            String searchBody = httpRequest(
                "GET",
                "https://lrclib.net/api/search?q=" + URLEncoder.encode(q, "UTF-8"),
                headers,
                null
            );
            LyricsCandidate fromCombo = parseLrclibSearchArray(searchBody, title, artist, durationSec, 0.48, responded);
            if (fromCombo != null && fromCombo.isSynced) return fromCombo;

            // Title-only fallback when artist + title returned nothing (strictly gated by artist & duration)
            if (!artist.isEmpty()) {
                String titleOnlyBody = httpRequest(
                    "GET",
                    "https://lrclib.net/api/search?q=" + URLEncoder.encode(title, "UTF-8"),
                    headers,
                    null
                );
                LyricsCandidate fromTitle = parseLrclibSearchArray(titleOnlyBody, title, artist, durationSec, 0.58, responded);
                if (fromTitle != null && fromTitle.isSynced) return fromTitle;
                return fromCombo != null ? fromCombo : fromTitle;
            }
            return fromCombo;
        } catch (Throwable ignored) {}
        return null;
    }

    private static LyricsCandidate parseLrclibSearchArray(
        String searchBody,
        String title,
        String artist,
        int durationSec,
        double minSim,
        boolean[] responded
    ) {
        if (searchBody == null || searchBody.isEmpty()) return null;
        try {
            responded[0] = true;
            JSONArray arr = new JSONArray(searchBody);
            LyricsCandidate bestSynced = null;
            double bestSyncedScore = -1.0;
            LyricsCandidate bestPlain = null;
            double bestPlainScore = -1.0;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                String tn = item.optString("trackName", "");
                String an = item.optString("artistName", "");
                double titleSim = computeSimilarity(title, tn);
                if (titleSim < minSim) continue;
                double candDur = item.optDouble("duration", 0.0);
                if (!isValidLyricsMatch(artist, an, durationSec, candDur)
                    && !isValidLyricsMatchWithTitle(artist, an, title, tn, durationSec, candDur)) continue;
                double artistSim = artist.isEmpty() ? 1.0 : computeSimilarity(artist, an);
                double durPenalty = (durationSec > 20 && candDur > 20.0) ? Math.abs(durationSec - candDur) * 3.0 : 8.0;
                double score = titleSim * 40.0 + artistSim * 30.0 - durPenalty;
                String synced = item.optString("syncedLyrics", "").trim();
                String plain = item.optString("plainLyrics", "").trim();
                if (countSyncedLines(synced) >= 3 && isValidSyncedLrc(synced, durationSec) && isScriptCompatible(title, artist, synced)) {
                    if (score > bestSyncedScore) {
                        bestSyncedScore = score;
                        bestSynced = new LyricsCandidate("lrclib", true, synced, plain, tn, an, countSyncedLines(synced), 1, candDur);
                    }
                    continue;
                }
                if (!plain.isEmpty() && plain.split("\\r?\\n").length >= 3 && isScriptCompatible(title, artist, plain) && score > bestPlainScore) {
                    bestPlainScore = score;
                    bestPlain = new LyricsCandidate("lrclib-plain", false, "", plain, tn, an, plain.split("\\r?\\n").length, 10, candDur);
                }
            }
            return bestSynced != null ? bestSynced : bestPlain;
        } catch (Throwable ignored) {}
        return null;
    }

    // 2. LyricsPlus (binimum.org primary + vercel mirror) with strict metadata & timing guards
    private static LyricsCandidate fetchFromLyricsPlus(String title, String artist, int durationSec, boolean[] responded) {
        String[] endpoints = new String[] {
            "https://lyricsplus.binimum.org/v2/lyrics/get",
            "https://lyricsplus-seven.vercel.app/v2/lyrics/get",
        };
        Map<String, String> headers = new HashMap<>();
        headers.put("User-Agent", UA);
        for (String base : endpoints) {
            try {
                String url = base + "?title="
                    + URLEncoder.encode(title, "UTF-8")
                    + "&artist=" + URLEncoder.encode(artist, "UTF-8")
                    + (durationSec > 0 ? "&duration=" + durationSec : "");
                String body = httpRequest("GET", url, headers, null);
                if (body == null || body.isEmpty()) continue;
                responded[0] = true;

                JSONObject root = new JSONObject(body);
                String type = root.optString("type", "").trim().toLowerCase(Locale.ROOT);
                JSONObject meta = root.optJSONObject("metadata");
                String metaTitle = title;
                String metaArtist = artist;
                if (meta != null) {
                    JSONObject sel = null;
                    JSONObject proc = root.optJSONObject("processingTime");
                    if (proc != null) sel = proc.optJSONObject("selectedSongMetadata");
                    if (sel != null) {
                        metaTitle = sel.optString("title", title);
                        metaArtist = sel.optString("artist", artist);
                        double selDur = sel.optDouble("duration", 0.0);
                        if (!metaTitle.isEmpty() && computeSimilarity(title, metaTitle) < 0.45) {
                            continue;
                        }
                        if (!isValidLyricsMatch(artist, metaArtist, durationSec, selDur)) {
                            continue;
                        }
                    }
                }

                String lrc = root.optString("lrc", root.optString("syncedLyrics", "")).trim();
                boolean staticType = "static".equals(type) || "plain".equals(type) || "none".equals(type);
                if (!lrc.isEmpty() && countSyncedLines(lrc) >= 3) {
                    if (!staticType && isValidSyncedLrc(lrc, durationSec)) {
                        return new LyricsCandidate("lyricsplus", true, lrc, "", metaTitle, metaArtist, countSyncedLines(lrc), 4);
                    }
                    String plainFallback = extractPlainTextFromLrc(lrc);
                    if (!plainFallback.isEmpty() && plainFallback.split("\\r?\\n").length >= 3) {
                        return new LyricsCandidate("lyricsplus", false, "", plainFallback, metaTitle, metaArtist, plainFallback.split("\\r?\\n").length, 10);
                    }
                }
                JSONArray arr = root.optJSONArray("lyrics");
                if (arr == null) {
                    JSONObject data = root.optJSONObject("data");
                    if (data != null) arr = data.optJSONArray("lyrics");
                }
                if (arr != null && arr.length() >= 3) {
                    List<TimedLine> timed = new ArrayList<>();
                    StringBuilder plainSb = new StringBuilder();
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject line = arr.optJSONObject(i);
                        if (line == null) continue;
                        String text = line.optString("text", "").trim();
                        if (text.isEmpty()) continue;
                        if (plainSb.length() > 0) plainSb.append('\n');
                        plainSb.append(text);
                        long timeMs = line.optLong("time", -1L);
                        if (timeMs < 0L) timeMs = line.optLong("startTimeMs", -1L);
                        if (timeMs >= 0L) {
                            timed.add(new TimedLine(timeMs, text));
                        }
                    }
                    if (!staticType) {
                        String validatedLrc = buildSortedLrcFromTimedLines(timed, durationSec);
                        if (validatedLrc != null) {
                            return new LyricsCandidate("lyricsplus", true, validatedLrc, "", metaTitle, metaArtist, timed.size(), 4);
                        }
                    }
                    String plainOut = plainSb.toString().trim();
                    if (!plainOut.isEmpty() && plainOut.split("\\r?\\n").length >= 3) {
                        return new LyricsCandidate("lyricsplus", false, "", plainOut, metaTitle, metaArtist, plainOut.split("\\r?\\n").length, 10);
                    }
                }
            } catch (Throwable ignored) {}
        }
        return null;
    }

    // 3. BetterLyrics (Apple-grade TTML / LRC)
    private static LyricsCandidate fetchFromBetterLyrics(String title, String artist, int durationSec, boolean[] responded) {
        try {
            String url = "https://lyrics-api.boidu.dev/getLyrics?s="
                + URLEncoder.encode(title, "UTF-8")
                + "&a=" + URLEncoder.encode(artist, "UTF-8")
                + (durationSec > 0 ? "&d=" + durationSec : "");
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", UA);
            String body = httpRequest("GET", url, headers, null);
            if (body == null || body.isEmpty()) return null;
            responded[0] = true;

            JSONObject root = new JSONObject(body);
            String lrc = root.optString("lrc", root.optString("lyrics", "")).trim();
            if (lrc.startsWith("<tt") || lrc.contains("<p ")) {
                String fromTtml = parseTtmlToLrc(lrc, durationSec);
                if (fromTtml != null && isScriptCompatible(title, artist, fromTtml)) {
                    return new LyricsCandidate("betterlyrics", true, fromTtml, "", title, artist, countSyncedLines(fromTtml), 3);
                }
            }
            if (countSyncedLines(lrc) >= 3 && isValidSyncedLrc(lrc, durationSec) && isScriptCompatible(title, artist, lrc)) {
                return new LyricsCandidate("betterlyrics", true, lrc, "", title, artist, countSyncedLines(lrc), 3);
            }
            String ttml = root.optString("ttml", "").trim();
            if (!ttml.isEmpty()) {
                String fromTtml = parseTtmlToLrc(ttml, durationSec);
                if (fromTtml != null && isScriptCompatible(title, artist, fromTtml)) {
                    return new LyricsCandidate("betterlyrics", true, fromTtml, "", title, artist, countSyncedLines(fromTtml), 3);
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    // 3b. LRC.RED (Apple-grade Word/Line TTML — strong Persian + Global catalog)
    private static LyricsCandidate fetchFromLrcRed(String title, String artist, int durationSec, boolean[] responded) {
        try {
            String q = (artist.isEmpty() ? title : title + " " + artist).trim();
            String url = "https://lrc.red/api/v1?q=" + URLEncoder.encode(q, "UTF-8")
                + (durationSec > 0 ? "&duration=" + durationSec : "");
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", UA);
            String body = httpRequest("GET", url, headers, null);
            if (body == null || body.isEmpty()) return null;
            responded[0] = true;

            JSONObject root = new JSONObject(body);
            JSONArray results = root.optJSONArray("results");
            if (results == null) results = root.optJSONArray("hits");
            if (results == null || results.length() == 0) return null;

            JSONObject best = null;
            double bestScore = -1.0;
            for (int i = 0; i < Math.min(results.length(), 15); i++) {
                JSONObject item = results.optJSONObject(i);
                if (item == null) continue;
                String timing = item.optString("timing_type", "").toLowerCase(Locale.ROOT);
                String tn = item.optString("track_name", item.optString("title", ""));
                String an = item.optString("artist_name", item.optString("artist", ""));
                double titleSim = computeSimilarity(title, tn);
                if (titleSim < 0.45) continue;
                double artistSim = artist.isEmpty() ? 1.0 : computeSimilarity(artist, an);
                if (!artist.isEmpty() && !isValidLyricsArtistMatch(artist, an)
                    && !(isCrossScriptArtistPair(artist, an) && titleSim >= 0.85)) {
                    continue;
                }
                int itemDur = item.optInt("duration", 0);
                double durDelta = (durationSec > 0 && itemDur > 0) ? Math.abs(durationSec - itemDur) : 5.0;
                if (durationSec > 20 && itemDur > 20 && durDelta > 20.0) continue;
                double timingBonus = "word".equals(timing) ? 28.0 : ("line".equals(timing) ? 20.0 : 0.0);
                double score = titleSim * 40.0 + artistSim * 25.0 + timingBonus - durDelta;
                if (score > bestScore) {
                    bestScore = score;
                    best = item;
                }
            }
            if (best == null) return null;

            String lyricsUrl = best.optString("lyricsUrl", "").trim();
            if (lyricsUrl.isEmpty()) {
                String isrc = best.optString("isrc", "").trim().toUpperCase(Locale.ROOT);
                if (!isrc.isEmpty()) {
                    lyricsUrl = "https://lrc.red/s/" + isrc + ".ttml";
                }
            }
            if (lyricsUrl.isEmpty() || !lyricsUrl.startsWith("https://")) return null;

            String ttml = httpRequest("GET", lyricsUrl, headers, null);
            if (ttml == null || ttml.isEmpty()) return null;
            String tn = best.optString("track_name", best.optString("title", title));
            String an = best.optString("artist_name", best.optString("artist", artist));
            double bestDur = best.optDouble("duration", 0.0);
            String lrc = parseTtmlToLrc(ttml, durationSec);
            if (lrc != null) {
                return new LyricsCandidate("lrc-red", true, lrc, "", tn, an, countSyncedLines(lrc), 1, bestDur);
            }
            // Fall back to clean plain text lines for lrc:timing="None" entries
            Matcher pm = Pattern.compile("<p[^>]*>(.*?)</p>", Pattern.CASE_INSENSITIVE | Pattern.DOTALL).matcher(ttml);
            StringBuilder plainSb = new StringBuilder();
            int plainCount = 0;
            while (pm.find()) {
                String inner = TTML_NON_VOCAL_SPAN_PATTERN.matcher(pm.group(1)).replaceAll("");
                String lineText = decodeHtmlEntities(inner);
                if (!lineText.isEmpty()) {
                    if (plainSb.length() > 0) plainSb.append('\n');
                    plainSb.append(lineText);
                    plainCount++;
                }
            }
            if (plainCount >= 3) {
                return new LyricsCandidate("lrc-red", false, "", plainSb.toString().trim(), tn, an, plainCount, 9);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    // 3c. Unison (unison.boidu.dev — Word-synced TTML community catalog)
    private static LyricsCandidate fetchFromUnison(String title, String artist, int durationSec, boolean[] responded) {
        if (artist == null || artist.trim().isEmpty()) return null;
        try {
            String url = "https://unison.boidu.dev/lyrics?song="
                + URLEncoder.encode(title, "UTF-8")
                + "&artist=" + URLEncoder.encode(artist, "UTF-8")
                + (durationSec > 0 ? "&duration=" + durationSec : "");
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", UA);
            String body = httpRequest("GET", url, headers, null);
            if (body == null || body.isEmpty()) return null;
            responded[0] = true;

            JSONObject root = new JSONObject(body);
            if (!root.optBoolean("success", false)) return null;
            JSONObject data = root.optJSONObject("data");
            if (data == null) return null;
            String tn = data.optString("song", title);
            String an = data.optString("artist", artist);
            if (computeSimilarity(title, tn) < 0.45 || !isValidLyricsArtistMatch(artist, an)) return null;
            String raw = data.optString("lyrics", "").trim();
            if (raw.isEmpty()) return null;
            String lrc = (raw.contains("<p ") || raw.startsWith("<tt"))
                ? parseTtmlToLrc(raw, durationSec)
                : (isValidSyncedLrc(raw, durationSec) ? raw : null);
            if (lrc != null && countSyncedLines(lrc) >= 3) {
                return new LyricsCandidate("unison", true, lrc, "", tn, an, countSyncedLines(lrc), 2);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    // 3d. QQ Music / Portato (QRC karaoke timings through boidu.dev)
    private static LyricsCandidate fetchFromQQMusic(String title, String artist, int durationSec, boolean[] responded) {
        try {
            String url = "https://lyrics-api.boidu.dev/qq/getLyrics?s="
                + URLEncoder.encode(title, "UTF-8")
                + "&a=" + URLEncoder.encode(artist, "UTF-8")
                + (durationSec > 0 ? "&d=" + durationSec : "");
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", UA);
            String body = httpRequest("GET", url, headers, null);
            if (body == null || body.isEmpty()) return null;
            responded[0] = true;

            JSONObject root = new JSONObject(body);
            String qrcXml = root.optString("lyrics", "").trim();
            if (qrcXml.isEmpty()) return null;
            Matcher cm = QRC_CONTENT_ATTR_PATTERN.matcher(qrcXml);
            String content = cm.find() ? cm.group(1) : qrcXml;
            content = content
                .replace("&amp;", "&")
                .replace("&quot;", "\"")
                .replace("&#39;", "'")
                .replace("&apos;", "'")
                .replace("&lt;", "<")
                .replace("&gt;", ">");

            List<TimedLine> timed = new ArrayList<>();
            for (String rawLine : content.split("\\r?\\n")) {
                String trimmed = rawLine.trim();
                Matcher lm = QRC_LINE_PATTERN.matcher(trimmed);
                if (!lm.matches()) continue;
                long startMs = Long.parseLong(lm.group(1));
                String text = QRC_SYLLABLE_PATTERN.matcher(lm.group(3)).replaceAll("").replaceAll("\\s+", " ").trim();
                if (!text.isEmpty() && !text.matches("^\\[[a-zA-Z]+:.*\\]$")) {
                    timed.add(new TimedLine(startMs, text));
                }
            }
            // Drop QQ's opening credit header line ("Title - Artist") when it starts at 0ms
            if (timed.size() >= 4 && timed.get(0).timeMs <= 500L) {
                String firstLower = timed.get(0).text.toLowerCase(Locale.ROOT);
                if (firstLower.contains(" - ") && firstLower.contains(title.toLowerCase(Locale.ROOT).split(" ")[0])) {
                    timed.remove(0);
                }
            }
            String lrc = buildSortedLrcFromTimedLines(timed, durationSec);
            if (lrc != null && isScriptCompatible(title, artist, lrc)) {
                return new LyricsCandidate("qq-music", true, lrc, "", title, artist, timed.size(), 5);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    // 4. KuGou
    private static LyricsCandidate fetchFromKuGou(String title, String artist, int durationSec, boolean[] responded) {
        try {
            String keyword = (artist.isEmpty() ? title : artist + " - " + title).trim();
            long durMs = durationSec > 0 ? durationSec * 1000L : 0L;
            String searchUrl = "https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword="
                + URLEncoder.encode(keyword, "UTF-8")
                + (durMs > 0 ? "&duration=" + durMs : "");
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", UA);
            String searchBody = httpRequest("GET", searchUrl, headers, null);
            if (searchBody == null) return null;
            responded[0] = true;

            JSONObject root = new JSONObject(searchBody);
            JSONArray candidates = root.optJSONArray("candidates");
            if (candidates == null || candidates.length() == 0) return null;

            JSONObject best = null;
            double bestCandDur = 0.0;
            for (int i = 0; i < Math.min(candidates.length(), 5); i++) {
                JSONObject c = candidates.optJSONObject(i);
                if (c == null) continue;
                String song = c.optString("song", "");
                String singer = c.optString("singer", "");
                double candDur = c.optLong("duration", 0L) / 1000.0;
                if (computeSimilarity(title, song) >= 0.45 && isValidLyricsMatch(artist, singer, durationSec, candDur)) {
                    if (best == null || (durationSec > 20 && Math.abs(durationSec - candDur) < Math.abs(durationSec - bestCandDur))) {
                        best = c;
                        bestCandDur = candDur;
                    }
                }
            }
            if (best == null) return null;

            String id = best.optString("id", "");
            String accesskey = best.optString("accesskey", "");
            if (id.isEmpty() || accesskey.isEmpty()) return null;

            String dlUrl = "https://lyrics.kugou.com/download?ver=1&client=pc&id="
                + URLEncoder.encode(id, "UTF-8")
                + "&accesskey=" + URLEncoder.encode(accesskey, "UTF-8")
                + "&fmt=lrc&charset=utf8";
            String dlBody = httpRequest("GET", dlUrl, headers, null);
            if (dlBody == null) return null;

            JSONObject dlObj = new JSONObject(dlBody);
            String contentB64 = dlObj.optString("content", "").trim();
            if (contentB64.isEmpty()) return null;
            String decoded = new String(Base64.decode(contentB64, Base64.DEFAULT), StandardCharsets.UTF_8).trim();
            int count = countSyncedLines(decoded);
            if (count >= 3 && isValidSyncedLrc(decoded, durationSec)) {
                return new LyricsCandidate("kugou", true, decoded, "", best.optString("song", title), best.optString("singer", artist), count, 6, bestCandDur);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    // 5. NetEase 163
    private static LyricsCandidate fetchFromNetEase(String title, String artist, int durationSec, boolean[] responded) {
        try {
            String q = (artist.isEmpty() ? title : artist + " " + title).trim();
            String searchUrl = "https://music.163.com/api/search/get?type=1&limit=5&s="
                + URLEncoder.encode(q, "UTF-8");
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", UA);
            headers.put("Referer", "https://music.163.com/");
            headers.put("Cookie", "appver=2.0.2");
            String body = httpRequest("GET", searchUrl, headers, null);
            if (body == null) return null;
            responded[0] = true;

            JSONObject root = new JSONObject(body);
            JSONObject result = root.optJSONObject("result");
            JSONArray songs = result != null ? result.optJSONArray("songs") : null;
            if (songs == null) return null;

            long bestId = -1L;
            double bestCandDur = 0.0;
            String matchedTitle = title;
            String matchedArtist = artist;
            for (int i = 0; i < songs.length(); i++) {
                JSONObject s = songs.optJSONObject(i);
                if (s == null) continue;
                String name = s.optString("name", "");
                String candArtist = "";
                JSONArray ars = s.optJSONArray("artists");
                if (ars != null && ars.length() > 0) {
                    candArtist = ars.optJSONObject(0).optString("name", "");
                }
                double candDur = s.optLong("duration", 0L) / 1000.0;
                if (computeSimilarity(title, name) >= 0.5 && isValidLyricsMatch(artist, candArtist, durationSec, candDur)) {
                    if (bestId <= 0L || (durationSec > 20 && Math.abs(durationSec - candDur) < Math.abs(durationSec - bestCandDur))) {
                        bestId = s.optLong("id", -1L);
                        bestCandDur = candDur;
                        matchedTitle = name;
                        if (!candArtist.isEmpty()) matchedArtist = candArtist;
                    }
                }
            }
            if (bestId <= 0L) return null;

            String lyrBody = httpRequest("GET", "https://music.163.com/api/song/lyric?os=pc&id=" + bestId + "&lv=-1", headers, null);
            if (lyrBody == null) return null;
            JSONObject lyrRoot = new JSONObject(lyrBody);
            JSONObject lrcObj = lyrRoot.optJSONObject("lrc");
            String lrc = lrcObj != null ? lrcObj.optString("lyric", "").trim() : "";
            int count = countSyncedLines(lrc);
            if (count >= 3 && isValidSyncedLrc(lrc, 0)) {
                return new LyricsCandidate("netease", true, lrc, "", matchedTitle, matchedArtist, count, 5, bestCandDur);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static String findBrowseLyricsId(Object node) {
        if (node == null) return null;
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            String bid = obj.optString("browseId", "");
            if (bid.startsWith("MPLYt")) {
                return bid;
            }
            JSONArray names = obj.names();
            if (names != null) {
                for (int i = 0; i < names.length(); i++) {
                    String found = findBrowseLyricsId(obj.opt(names.optString(i)));
                    if (found != null) return found;
                }
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                String found = findBrowseLyricsId(arr.opt(i));
                if (found != null) return found;
            }
        }
        return null;
    }

    private static void findPlainLyricsRuns(Object node, StringBuilder out) {
        if (node == null || out.length() > 0) return;
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            if (obj.has("musicDescriptionShelfRenderer")) {
                JSONObject shelf = obj.optJSONObject("musicDescriptionShelfRenderer");
                JSONObject desc = shelf != null ? shelf.optJSONObject("description") : null;
                JSONArray runs = desc != null ? desc.optJSONArray("runs") : null;
                if (runs != null) {
                    for (int i = 0; i < runs.length(); i++) {
                        out.append(runs.optJSONObject(i).optString("text", ""));
                    }
                    if (out.length() > 0) return;
                }
            }
            JSONArray names = obj.names();
            if (names != null) {
                for (int i = 0; i < names.length(); i++) {
                    findPlainLyricsRuns(obj.opt(names.optString(i)), out);
                    if (out.length() > 0) return;
                }
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                findPlainLyricsRuns(arr.opt(i), out);
                if (out.length() > 0) return;
            }
        }
    }

    // 6. YouTube Music Lyrics
    private static LyricsCandidate fetchFromYouTubeMusic(String videoId, String title, String artist, boolean[] responded) {
        if (videoId == null || !videoId.matches("^[a-zA-Z0-9_-]{11}$")) return null;
        try {
            JSONObject client = new JSONObject();
            client.put("clientName", "WEB_REMIX");
            client.put("clientVersion", "1.20241127.01.00");
            client.put("hl", "en");
            client.put("gl", "US");
            JSONObject context = new JSONObject();
            context.put("client", client);

            JSONObject nextBody = new JSONObject();
            nextBody.put("context", context);
            nextBody.put("videoId", videoId);

            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", UA);
            headers.put("Origin", "https://music.youtube.com");
            headers.put("Referer", "https://music.youtube.com/");

            String nextRes = httpRequest("POST", "https://music.youtube.com/youtubei/v1/next?prettyPrint=false", headers, nextBody.toString());
            if (nextRes == null) return null;
            responded[0] = true;

            String browseId = findBrowseLyricsId(new JSONObject(nextRes));
            if (browseId == null || browseId.isEmpty()) return null;

            JSONObject browseBody = new JSONObject();
            browseBody.put("context", context);
            browseBody.put("browseId", browseId);
            String browseRes = httpRequest("POST", "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false", headers, browseBody.toString());
            if (browseRes == null) return null;

            StringBuilder plain = new StringBuilder();
            findPlainLyricsRuns(new JSONObject(browseRes), plain);
            String text = plain.toString().trim();
            if (!text.isEmpty() && text.split("\\r?\\n").length >= 3) {
                return new LyricsCandidate("youtube-music", false, "", text, title, artist, text.split("\\r?\\n").length, 11);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    // 7. YouTube Captions / Transcripts (json3 / srv3 / legacy TimedText XML -> cleaned LRC)
    private static LyricsCandidate fetchYouTubeCaptionsForVideoId(String safeVid, String title, String artist, int durationSec, boolean[] responded) {
        if (safeVid == null || !safeVid.matches("^[a-zA-Z0-9_-]{11}$")) return null;
        try {
            boolean signedIn = YouTubeDirectPlugin.hasSignedInYouTubeCookiePublic();
            String authCookie = signedIn ? YouTubeDirectPlugin.getYouTubeAuthCookieStringPublic() : "";
            String visitorData = "";
            try {
                visitorData = YouTubeBotGuardEngine.getCachedVisitorData();
            } catch (Throwable ignored) {}

            // Order ANDROID / ANDROID_VR / IOS first: they return direct timedtext URLs without PO tokens.
            // { clientName, clientVersion, apiHost, origin, referer, userAgent, androidSdkVersion, useCookie }
            List<String[]> profiles = new ArrayList<>();
            profiles.add(new String[] {
                "ANDROID", "21.26.364", "https://youtubei.googleapis.com",
                "", "", "com.google.android.youtube/21.26.364 (Linux; U; Android 11) gzip",
                "30", "0"
            });
            profiles.add(new String[] {
                "ANDROID_VR", "1.65.10", "https://youtubei.googleapis.com",
                "", "", "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
                "32", "0"
            });
            profiles.add(new String[] {
                "IOS", "21.26.4", "https://youtubei.googleapis.com",
                "", "", "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
                "", "0"
            });
            if (signedIn) {
                profiles.add(new String[] {
                    "WEB_REMIX", "1.20260707.12.00", "https://music.youtube.com",
                    "https://music.youtube.com", "https://music.youtube.com/",
                    "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
                    "", "1"
                });
                profiles.add(new String[] {
                    "WEB", "2.20260708.00.00", "https://www.youtube.com",
                    "https://www.youtube.com", "https://www.youtube.com/watch?v=" + safeVid,
                    UA, "", "1"
                });
                profiles.add(new String[] {
                    "MWEB", "2.20260708.05.00", "https://m.youtube.com",
                    "https://m.youtube.com", "https://m.youtube.com/watch?v=" + safeVid,
                    "Mozilla/5.0 (iPad; CPU OS 16_7_10 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1",
                    "", "1"
                });
            } else {
                profiles.add(new String[] {
                    "WEB", "2.20260708.00.00", "https://www.youtube.com",
                    "https://www.youtube.com", "https://www.youtube.com/watch?v=" + safeVid,
                    UA, "", "0"
                });
            }

            for (String[] p : profiles) {
                try {
                    String clientName = p[0];
                    String clientVersion = p[1];
                    String apiHost = p[2];
                    String origin = p[3];
                    String referer = p[4];
                    String userAgent = p[5];
                    String androidSdk = p[6];
                    boolean useCookie = "1".equals(p[7]);

                    JSONObject client = new JSONObject();
                    client.put("clientName", clientName);
                    client.put("clientVersion", clientVersion);
                    client.put("hl", "fa");
                    client.put("gl", "US");
                    if (!androidSdk.isEmpty()) {
                        client.put("androidSdkVersion", Integer.parseInt(androidSdk));
                    }
                    if (visitorData != null && !visitorData.isEmpty()) {
                        client.put("visitorData", visitorData);
                    }
                    JSONObject context = new JSONObject();
                    context.put("client", client);
                    JSONObject body = new JSONObject();
                    body.put("context", context);
                    body.put("videoId", safeVid);
                    body.put("contentCheckOk", true);
                    body.put("racyCheckOk", true);

                    Map<String, String> headers = new HashMap<>();
                    headers.put("User-Agent", userAgent);
                    headers.put("Accept-Language", "fa,en;q=0.9");
                    if (!origin.isEmpty()) headers.put("Origin", origin);
                    if (!referer.isEmpty()) headers.put("Referer", referer);
                    if (visitorData != null && !visitorData.isEmpty()) {
                        headers.put("X-Goog-Visitor-Id", visitorData);
                    }
                    if (useCookie) {
                        YouTubeDirectPlugin.attachYouTubeCookieAuthPublic(headers, apiHost);
                    } else if ("WEB".equals(clientName)) {
                        headers.put("Cookie", "CONSENT=YES+cb.20210328-17-p0.en+FX+917;");
                    }

                    String raw = httpRequest("POST", apiHost + "/youtubei/v1/player?prettyPrint=false", headers, body.toString());
                    if (raw == null || raw.isEmpty()) continue;
                    responded[0] = true;

                    JSONObject json = new JSONObject(raw);
                    JSONObject videoDetails = json.optJSONObject("videoDetails");
                    double videoDurationSec = videoDetails != null ? videoDetails.optDouble("lengthSeconds", 0.0) : 0.0;
                    JSONObject captions = json.optJSONObject("captions");
                    JSONObject renderer = captions != null ? captions.optJSONObject("playerCaptionsTracklistRenderer") : null;
                    JSONArray tracks = renderer != null ? renderer.optJSONArray("captionTracks") : null;
                    if (tracks == null || tracks.length() == 0) continue;

                    String[] selected = selectBestYouTubeCaptionTrack(tracks, title, artist);
                    if (selected == null || selected[0].isEmpty()) continue;

                    String baseUrl = selected[0];
                    boolean isAsr = "1".equals(selected[1]);

                    Map<String, String> capHeaders = new HashMap<>();
                    capHeaders.put("User-Agent", userAgent);
                    capHeaders.put("Accept-Language", "fa,en;q=0.9");
                    if (!referer.isEmpty()) capHeaders.put("Referer", referer);
                    if (useCookie && authCookie != null && !authCookie.isEmpty()) {
                        capHeaders.put("Cookie", authCookie);
                    }

                    // Validate json3/XML payload immediately so a PO-token-gated client falls through to the next profile.
                    List<TimedLine> timedLines = null;
                    String json3Url = appendYouTubeFmtJson3(baseUrl);
                    if (!json3Url.isEmpty()) {
                        String json3Body = httpRequest("GET", json3Url, capHeaders, null);
                        if (json3Body != null && !json3Body.isEmpty()) {
                            List<TimedLine> parsedJson3 = parseYouTubeJson3ToTimedLines(json3Body);
                            if (parsedJson3.size() >= 4) {
                                timedLines = parsedJson3;
                            }
                        }
                    }
                    if (timedLines == null || timedLines.size() < 4) {
                        String xmlBody = httpRequest("GET", baseUrl, capHeaders, null);
                        if (xmlBody != null && !xmlBody.isEmpty()) {
                            List<TimedLine> parsedXml = parseYouTubeCaptionXmlToTimedLines(xmlBody);
                            if (parsedXml.size() >= 4) {
                                timedLines = parsedXml;
                            }
                        }
                    }
                    if (timedLines == null || timedLines.size() < 4) continue;

                    int effDurSec = durationSec;
                    if (effDurSec <= 0 && videoDurationSec > 10.0) {
                        effDurSec = (int) Math.round(videoDurationSec);
                    }
                    if (effDurSec <= 0) {
                        long lastMs = timedLines.get(timedLines.size() - 1).timeMs;
                        if (lastMs > 10_000L) {
                            effDurSec = (int) Math.ceil((lastMs + 5_000L) / 1000.0);
                        }
                    }
                    String lrc = buildSortedLrcFromTimedLines(timedLines, effDurSec);
                    int syncedCount = countSyncedLines(lrc);
                    if (lrc != null && syncedCount >= 4) {
                        return new LyricsCandidate("youtube-captions", true, lrc, "", title, artist, syncedCount, isAsr ? 8 : 6, videoDurationSec);
                    }
                } catch (Throwable ignored) {}
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static LyricsCandidate fetchFromYouTubeCaptions(String videoId, String title, String artist, int durationSec, boolean[] responded) {
        String safeVid = videoId != null ? videoId.trim() : "";
        if (safeVid.matches("^[a-zA-Z0-9_-]{11}$")) {
            LyricsCandidate direct = fetchYouTubeCaptionsForVideoId(safeVid, title, artist, durationSec, responded);
            if (direct != null) return direct;
        }

        int durBucket = durationSec > 0 ? (durationSec / 5) : 0;
        String baseMetaKey = normalizeTokens(artist) + "|" + normalizeTokens(title);
        String metaKey = baseMetaKey + "|d" + durBucket;
        if (!baseMetaKey.equals("|") && !baseMetaKey.endsWith("|") && !baseMetaKey.startsWith("|")) {
            String fallbackVid = null;
            synchronized (YT_LYRICS_VID_CACHE) {
                String cachedVid = YT_LYRICS_VID_CACHE.get(metaKey);
                if (cachedVid != null && cachedVid.matches("^[a-zA-Z0-9_-]{11}$")) {
                    fallbackVid = cachedVid;
                }
            }
            if (fallbackVid == null || !fallbackVid.matches("^[a-zA-Z0-9_-]{11}$")) {
                String foundVid = YouTubeDirectPlugin.findYouTubeVideoIdForLyrics(title, artist, durationSec);
                if (foundVid != null && foundVid.matches("^[a-zA-Z0-9_-]{11}$")) {
                    fallbackVid = foundVid;
                    synchronized (YT_LYRICS_VID_CACHE) {
                        YT_LYRICS_VID_CACHE.put(metaKey, fallbackVid);
                    }
                }
            }
            if (fallbackVid != null && fallbackVid.matches("^[a-zA-Z0-9_-]{11}$") && !fallbackVid.equals(safeVid)) {
                return fetchYouTubeCaptionsForVideoId(fallbackVid, title, artist, durationSec, responded);
            }
        }
        return null;
    }

    // 8. Lyrics.ovh (plain-lyrics global fallback)
    private static LyricsCandidate fetchFromLyricsOvh(String title, String artist, boolean[] responded) {
        if (artist == null || artist.trim().isEmpty()) return null;
        try {
            String url = "https://api.lyrics.ovh/v1/"
                + URLEncoder.encode(artist, "UTF-8").replace("+", "%20")
                + "/" + URLEncoder.encode(title, "UTF-8").replace("+", "%20");
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", UA);
            String body = httpRequest("GET", url, headers, null);
            if (body == null || body.isEmpty()) return null;
            responded[0] = true;
            JSONObject obj = new JSONObject(body);
            String plain = obj.optString("lyrics", "").trim();
            if (!plain.isEmpty() && plain.split("\\r?\\n").length >= 3) {
                return new LyricsCandidate("lyrics-ovh", false, "", plain, title, artist, plain.split("\\r?\\n").length, 12);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    @PluginMethod
    public void fetchLyrics(PluginCall call) {
        final String rawTitle = call.getString("title", "");
        final String rawArtist = call.getString("artist", "");
        final int durationSec = call.getInt("durationSec", 0);
        final String videoId = call.getString("videoId", "").trim();
        final boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh", false));

        String[] resolvedMeta = extractEmbeddedArtistTitle(rawTitle, rawArtist);
        final String title = resolvedMeta[0];
        final String artist = resolvedMeta[1];

        if (title.isEmpty() || title.length() < 2) {
            JSObject miss = new JSObject();
            miss.put("ok", true);
            miss.put("found", false);
            call.resolve(miss);
            return;
        }

        int durBucket = durationSec > 0 ? (durationSec / 10) : 0;
        final String cacheKey = normalizeTokens(title) + "|" + normalizeTokens(artist) + "|" + videoId + "|" + durBucket;
        if (!forceRefresh) {
            synchronized (LRU_CACHE) {
                LyricsCandidate cached = LRU_CACHE.get(cacheKey);
                if (cached != null) {
                    boolean isMiss = cached.lrcContent.isEmpty() && cached.plainLyrics.isEmpty();
                    Long missAt = MISS_CACHE_TIMESTAMPS.get(cacheKey);
                    boolean missExpired = isMiss && (missAt == null || (System.currentTimeMillis() - missAt) > MISS_CACHE_TTL_MS);
                    if (missExpired) {
                        LRU_CACHE.remove(cacheKey);
                        MISS_CACHE_TIMESTAMPS.remove(cacheKey);
                    } else {
                        JSObject hit = new JSObject();
                        hit.put("ok", true);
                        hit.put("found", !isMiss);
                        hit.put("source", cached.source);
                        hit.put("isSynced", cached.isSynced);
                        hit.put("lrcContent", cached.lrcContent);
                        hit.put("plainLyrics", cached.plainLyrics);
                        hit.put("providerTrackName", cached.providerTrackName);
                        hit.put("providerArtistName", cached.providerArtistName);
                        call.resolve(hit);
                        return;
                    }
                }
            }
        }

        IO_EXECUTOR.execute(() -> {
            final boolean[] anyResponded = new boolean[] { false };
            List<Callable<LyricsCandidate>> tasks = new ArrayList<>();
            tasks.add(() -> fetchFromLrclib(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromLrcRed(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromUnison(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromBetterLyrics(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromLyricsPlus(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromQQMusic(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromKuGou(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromNetEase(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromLyricsOvh(title, artist, anyResponded));
            if (!videoId.isEmpty()) {
                tasks.add(() -> fetchFromYouTubeMusic(videoId, title, artist, anyResponded));
                tasks.add(() -> fetchFromYouTubeCaptions(videoId, title, artist, durationSec, anyResponded));
            }

            CompletionService<LyricsCandidate> ecs = new ExecutorCompletionService<>(IO_EXECUTOR);
            List<Future<LyricsCandidate>> futures = new ArrayList<>(tasks.size());
            for (Callable<LyricsCandidate> t : tasks) {
                futures.add(ecs.submit(t));
            }

            LyricsCandidate bestSynced = null;
            double bestSyncedScore = -1.0;
            LyricsCandidate bestPlain = null;
            double bestPlainScore = -1.0;
            long deadlineMs = System.currentTimeMillis() + FAST_SYNCED_BUDGET_MS;
            long consensusDeadlineMs = -1L;
            for (int i = 0; i < futures.size(); i++) {
                long now = System.currentTimeMillis();
                long effectiveDeadline = (consensusDeadlineMs > 0L) ? Math.min(deadlineMs, consensusDeadlineMs) : deadlineMs;
                long remainingMs = effectiveDeadline - now;
                if (remainingMs <= 0L) break;
                try {
                    Future<LyricsCandidate> done = ecs.poll(remainingMs, TimeUnit.MILLISECONDS);
                    if (done == null) break;
                    LyricsCandidate cand = done.get();
                    if (cand == null) continue;
                    String checkBody = cand.isSynced ? cand.lrcContent : cand.plainLyrics;
                    if (!isScriptCompatible(title, artist, checkBody)) continue;
                    double candScore = scoreLyricsCandidate(cand, title, artist, durationSec);
                    if (candScore < 10.0) continue;
                    if (cand.isSynced && !cand.lrcContent.isEmpty()) {
                        if (bestSynced == null || candScore > bestSyncedScore) {
                            bestSynced = cand;
                            bestSyncedScore = candScore;
                        }
                        if (consensusDeadlineMs < 0L) {
                            consensusDeadlineMs = System.currentTimeMillis() + SYNCED_CONSENSUS_WINDOW_MS;
                        }
                        // Early-exit only on an exact, tightly duration-matched (<=1.5s) Apple-grade LRC.RED hit
                        boolean tightDurationMatch = durationSec <= 20 || (bestSynced.durationSec > 20.0 && Math.abs(durationSec - bestSynced.durationSec) <= 1.5);
                        if ("lrc-red".equals(bestSynced.source) && tightDurationMatch && bestSyncedScore >= 132.0) {
                            break;
                        }
                    } else if (!cand.plainLyrics.isEmpty()) {
                        if (bestPlain == null || candScore > bestPlainScore) {
                            bestPlain = cand;
                            bestPlainScore = candScore;
                        }
                    }
                } catch (Throwable ignored) {}
            }

            if (bestSynced == null && videoId.isEmpty() && !artist.isEmpty()) {
                LyricsCandidate ytFallback = fetchFromYouTubeCaptions("", title, artist, durationSec, anyResponded);
                boolean fallbackDurationOk = durationSec <= 20
                    || ytFallback == null
                    || ytFallback.durationSec <= 20.0
                    || Math.abs(durationSec - ytFallback.durationSec) <= 18.0;
                if (ytFallback != null && ytFallback.isSynced && !ytFallback.lrcContent.isEmpty()
                    && fallbackDurationOk
                    && isScriptCompatible(title, artist, ytFallback.lrcContent)
                    && scoreLyricsCandidate(ytFallback, title, artist, durationSec) >= 10.0) {
                    bestSynced = ytFallback;
                }
            }

            LyricsCandidate winner = bestSynced != null ? bestSynced : bestPlain;
            if (winner != null) {
                synchronized (LRU_CACHE) {
                    LRU_CACHE.put(cacheKey, winner);
                    MISS_CACHE_TIMESTAMPS.remove(cacheKey);
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("found", true);
                ret.put("source", winner.source);
                ret.put("isSynced", winner.isSynced);
                ret.put("lrcContent", winner.lrcContent);
                ret.put("plainLyrics", winner.plainLyrics);
                ret.put("providerTrackName", winner.providerTrackName);
                ret.put("providerArtistName", winner.providerArtistName);
                call.resolve(ret);
                return;
            }

            if (anyResponded[0]) {
                synchronized (LRU_CACHE) {
                    LRU_CACHE.put(cacheKey, new LyricsCandidate("none", false, "", "", "", "", 0, 99));
                    MISS_CACHE_TIMESTAMPS.put(cacheKey, System.currentTimeMillis());
                }
            }
            JSObject miss = new JSObject();
            miss.put("ok", true);
            miss.put("found", false);
            call.resolve(miss);
        });
    }

    private static String getDisplayNameForSource(String source) {
        if (source == null) return "Lyrics";
        switch (source) {
            case "lrclib":
                return "LRCLIB";
            case "lrc-red":
                return "LRC.RED";
            case "unison":
                return "Unison";
            case "betterlyrics":
                return "BetterLyrics";
            case "lyricsplus":
                return "LyricsPlus";
            case "qq-music":
                return "QQ Music";
            case "kugou":
                return "KuGou";
            case "netease":
                return "NetEase 163";
            case "ytmusic":
            case "youtube-music":
                return "YouTube Music";
            case "youtube-captions":
                return "YouTube Captions";
            case "lyrics-ovh":
                return "Lyrics.ovh";
            default:
                return source;
        }
    }

    /**
     * Multi-source interactive lyrics search across all 11 live-verified native providers.
     */
    @PluginMethod
    public void searchAllSources(PluginCall call) {
        final String rawTitle = call.getString("title", "");
        final String rawArtist = call.getString("artist", "");
        final int durationSec = call.getInt("durationSec", 0);
        final String videoId = call.getString("videoId", "").trim();
        final String preferredSource = call.getString("preferredSource", "all").trim().toLowerCase(Locale.ROOT);

        String[] resolvedMeta = extractEmbeddedArtistTitle(rawTitle, rawArtist);
        final String title = resolvedMeta[0];
        final String artist = resolvedMeta[1];

        if (title.isEmpty() || title.length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("sources", new JSArray());
            call.resolve(empty);
            return;
        }

        IO_EXECUTOR.execute(() -> {
            final boolean[] anyResponded = new boolean[] { false };
            boolean searchAll = preferredSource.isEmpty() || "all".equals(preferredSource);
            List<Callable<LyricsCandidate>> tasks = new ArrayList<>();
            if (searchAll || "lrclib".equals(preferredSource)) {
                tasks.add(() -> fetchFromLrclib(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "lrc-red".equals(preferredSource) || "lrc.red".equals(preferredSource)) {
                tasks.add(() -> fetchFromLrcRed(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "unison".equals(preferredSource)) {
                tasks.add(() -> fetchFromUnison(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "betterlyrics".equals(preferredSource)) {
                tasks.add(() -> fetchFromBetterLyrics(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "lyricsplus".equals(preferredSource)) {
                tasks.add(() -> fetchFromLyricsPlus(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "qq-music".equals(preferredSource) || "qq".equals(preferredSource)) {
                tasks.add(() -> fetchFromQQMusic(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "kugou".equals(preferredSource)) {
                tasks.add(() -> fetchFromKuGou(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "netease".equals(preferredSource)) {
                tasks.add(() -> fetchFromNetEase(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "lyrics-ovh".equals(preferredSource)) {
                tasks.add(() -> fetchFromLyricsOvh(title, artist, anyResponded));
            }
            if (!videoId.isEmpty() && (searchAll || "ytmusic".equals(preferredSource) || "youtube".equals(preferredSource))) {
                tasks.add(() -> fetchFromYouTubeMusic(videoId, title, artist, anyResponded));
            }
            if (searchAll || "youtube-captions".equals(preferredSource) || "youtube".equals(preferredSource)) {
                tasks.add(() -> fetchFromYouTubeCaptions(videoId, title, artist, durationSec, anyResponded));
            }

            List<LyricsCandidate> collected = new ArrayList<>();
            try {
                List<Future<LyricsCandidate>> futures = IO_EXECUTOR.invokeAll(tasks, 9000, TimeUnit.MILLISECONDS);
                for (Future<LyricsCandidate> f : futures) {
                    if (!f.isDone() || f.isCancelled()) continue;
                    try {
                        LyricsCandidate cand = f.get();
                        if (cand != null && (!cand.lrcContent.isEmpty() || !cand.plainLyrics.isEmpty())) {
                            collected.add(cand);
                        }
                    } catch (Throwable ignored) {}
                }
            } catch (Throwable ignored) {}

            Collections.sort(collected, (a, b) -> {
                if (a.isSynced != b.isSynced) return a.isSynced ? -1 : 1;
                return Integer.compare(a.priorityRank, b.priorityRank);
            });

            JSArray sourcesArr = new JSArray();
            for (LyricsCandidate c : collected) {
                JSObject obj = new JSObject();
                obj.put("source", c.source);
                obj.put("name", getDisplayNameForSource(c.source));
                obj.put("isSynced", c.isSynced);
                obj.put("lineCount", c.lineCount);
                obj.put("lrcContent", c.lrcContent);
                obj.put("plainLyrics", c.plainLyrics);
                obj.put("providerTrackName", c.providerTrackName);
                obj.put("providerArtistName", c.providerArtistName);
                sourcesArr.put(obj);
            }

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("sources", sourcesArr);
            call.resolve(ret);
        });
    }

    /**
     * Blocking helper used by SoundifyMediaService when advancing tracks with the screen off
     * so car stereo Bluetooth AVRCP lyrics remain synced without Chromium WebView JS.
     */
    public static String fetchBestSyncedLrcForService(
        String rawTitle,
        String rawArtist,
        int durationSec,
        String videoId
    ) {
        final String artist = cleanTitleNoise(rawArtist != null ? rawArtist : "");
        final String title = cleanTitleNoise(stripLeadingArtist(rawTitle != null ? rawTitle : "", artist));
        if (title.isEmpty() || title.length() < 2) {
            return "";
        }
        final String safeVid = videoId != null ? videoId.trim() : "";
        final String cacheKey = normalizeTokens(title) + "|" + normalizeTokens(artist) + "|" + safeVid;

        synchronized (LRU_CACHE) {
            LyricsCandidate cached = LRU_CACHE.get(cacheKey);
            if (cached != null) {
                return (cached.isSynced && !cached.lrcContent.isEmpty()) ? cached.lrcContent : "";
            }
        }

        final boolean[] anyResponded = new boolean[] { false };
        List<Callable<LyricsCandidate>> tasks = new ArrayList<>();
        tasks.add(() -> fetchFromLrclib(title, artist, durationSec, anyResponded));
        tasks.add(() -> fetchFromLrcRed(title, artist, durationSec, anyResponded));
        tasks.add(() -> fetchFromUnison(title, artist, durationSec, anyResponded));
        tasks.add(() -> fetchFromBetterLyrics(title, artist, durationSec, anyResponded));
        tasks.add(() -> fetchFromLyricsPlus(title, artist, durationSec, anyResponded));
        tasks.add(() -> fetchFromQQMusic(title, artist, durationSec, anyResponded));
        tasks.add(() -> fetchFromKuGou(title, artist, durationSec, anyResponded));
        tasks.add(() -> fetchFromNetEase(title, artist, durationSec, anyResponded));
        if (!safeVid.isEmpty()) {
            tasks.add(() -> fetchFromYouTubeCaptions(safeVid, title, artist, durationSec, anyResponded));
        }

        LyricsCandidate bestSynced = null;
        try {
            List<Future<LyricsCandidate>> futures = IO_EXECUTOR.invokeAll(tasks, 3600, TimeUnit.MILLISECONDS);
            for (Future<LyricsCandidate> f : futures) {
                if (!f.isDone() || f.isCancelled()) continue;
                try {
                    LyricsCandidate cand = f.get();
                    if (cand != null && cand.isSynced && !cand.lrcContent.isEmpty()) {
                        if (bestSynced == null || cand.priorityRank < bestSynced.priorityRank) {
                            bestSynced = cand;
                        }
                    }
                } catch (Throwable ignored) {}
            }
        } catch (Throwable ignored) {}

        if (bestSynced != null) {
            synchronized (LRU_CACHE) {
                LRU_CACHE.put(cacheKey, bestSynced);
            }
            return bestSynced.lrcContent;
        }
        return "";
    }

    private static String httpGetTranslate(String urlStr) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(3500);
            conn.setReadTimeout(6500);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", "application/json, text/plain, */*");
            conn.setRequestProperty("User-Agent", UA);
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                return null;
            }
            try (InputStream is = conn.getInputStream();
                 ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = is.read(buf)) > 0) {
                    baos.write(buf, 0, n);
                }
                return baos.toString(StandardCharsets.UTF_8.name());
            }
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String translateSingleGoogle(String text, String targetLang) {
        if (text == null || text.trim().isEmpty()) return "";
        try {
            String url = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl="
                + URLEncoder.encode(targetLang, "UTF-8")
                + "&dt=t&q=" + URLEncoder.encode(text, "UTF-8");
            String body = httpGetTranslate(url);
            if (body == null || body.isEmpty()) return null;
            JSONArray root = new JSONArray(body);
            JSONArray segs = root.optJSONArray(0);
            if (segs == null) return null;
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < segs.length(); i++) {
                JSONArray seg = segs.optJSONArray(i);
                if (seg != null) {
                    String piece = seg.optString(0, "");
                    if (!"null".equals(piece)) {
                        sb.append(piece);
                    }
                }
            }
            return sb.toString();
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static List<String> translateChunkWithAlignedFallback(List<String> chunkLines, String targetLang) {
        if (chunkLines.isEmpty()) return Collections.emptyList();
        if (chunkLines.size() == 1) {
            String single = translateSingleGoogle(chunkLines.get(0), targetLang);
            if (single == null) return null;
            return Collections.singletonList(single.trim());
        }

        StringBuilder joined = new StringBuilder();
        for (int i = 0; i < chunkLines.size(); i++) {
            if (i > 0) joined.append('\n');
            joined.append(chunkLines.get(i).replace('\n', ' ').trim());
        }
        String translatedJoined = translateSingleGoogle(joined.toString(), targetLang);
        if (translatedJoined != null) {
            String[] split = translatedJoined.split("\\r?\\n", -1);
            if (split.length == chunkLines.size()) {
                List<String> aligned = new ArrayList<>(chunkLines.size());
                for (String s : split) {
                    aligned.add(s != null ? s.trim() : "");
                }
                return aligned;
            }
        }

        // Fallback: translate lines in this batch individually in parallel so line count always stays 1:1
        List<Callable<String>> tasks = new ArrayList<>(chunkLines.size());
        for (final String line : chunkLines) {
            tasks.add(() -> translateSingleGoogle(line, targetLang));
        }
        List<String> perLineOut = new ArrayList<>(chunkLines.size());
        int okCount = 0;
        try {
            List<Future<String>> futures = IO_EXECUTOR.invokeAll(tasks, 5000, TimeUnit.MILLISECONDS);
            for (int i = 0; i < futures.size(); i++) {
                String res = null;
                Future<String> f = futures.get(i);
                if (f.isDone() && !f.isCancelled()) {
                    try {
                        res = f.get();
                    } catch (Throwable ignored) {}
                }
                if (res != null && !res.trim().isEmpty()) {
                    perLineOut.add(res.trim());
                    okCount++;
                } else {
                    perLineOut.add("");
                }
            }
        } catch (Throwable ignored) {
            return null;
        }
        return okCount > 0 ? perLineOut : null;
    }

    @PluginMethod
    public void translateLyrics(PluginCall call) {
        JSArray linesArr = call.getArray("lines");
        String targetLangRaw = call.getString("targetLang", "fa");
        final String targetLang = "en".equalsIgnoreCase(targetLangRaw) ? "en" : "fa";
        if (linesArr == null || linesArr.length() == 0) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "empty_lines");
            call.resolve(ret);
            return;
        }

        final List<String> inputLines = new ArrayList<>(linesArr.length());
        final StringBuilder cacheKeyBuilder = new StringBuilder(targetLang).append('|').append(linesArr.length());
        for (int i = 0; i < linesArr.length(); i++) {
            String line = linesArr.optString(i, "");
            if (line == null || "null".equals(line)) line = "";
            line = line.trim();
            inputLines.add(line);
            if (i < 4) {
                cacheKeyBuilder.append('|').append(line);
            }
        }
        final String cacheKey = cacheKeyBuilder.toString();

        synchronized (TRANSLATE_LRU_CACHE) {
            List<String> cached = TRANSLATE_LRU_CACHE.get(cacheKey);
            if (cached != null && cached.size() == inputLines.size()) {
                JSArray outArr = new JSArray();
                for (String s : cached) outArr.put(s);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("translatedLines", outArr);
                ret.put("targetLang", targetLang);
                ret.put("provider", "google-direct-cache");
                call.resolve(ret);
                return;
            }
        }

        IO_EXECUTOR.submit(() -> {
            List<Integer> nonEmptyIndices = new ArrayList<>();
            for (int i = 0; i < inputLines.size(); i++) {
                if (!inputLines.get(i).isEmpty()) {
                    nonEmptyIndices.add(i);
                }
            }

            if (nonEmptyIndices.isEmpty()) {
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("translatedLines", linesArr);
                ret.put("targetLang", targetLang);
                ret.put("provider", "google-direct");
                call.resolve(ret);
                return;
            }

            // Build batches <= 12 lines and <= 750 chars each, then translate batches in parallel
            final List<List<Integer>> indexBatches = new ArrayList<>();
            List<Integer> curBatch = new ArrayList<>();
            int curChars = 0;
            for (int idx : nonEmptyIndices) {
                String txt = inputLines.get(idx);
                if (!curBatch.isEmpty() && (curBatch.size() >= 12 || curChars + txt.length() > 750)) {
                    indexBatches.add(curBatch);
                    curBatch = new ArrayList<>();
                    curChars = 0;
                }
                curBatch.add(idx);
                curChars += txt.length() + 1;
            }
            if (!curBatch.isEmpty()) {
                indexBatches.add(curBatch);
            }

            List<Callable<List<String>>> batchTasks = new ArrayList<>(indexBatches.size());
            for (final List<Integer> batch : indexBatches) {
                final List<String> chunkTexts = new ArrayList<>(batch.size());
                for (int idx : batch) {
                    chunkTexts.add(inputLines.get(idx));
                }
                batchTasks.add(() -> translateChunkWithAlignedFallback(chunkTexts, targetLang));
            }

            List<String> finalOut = new ArrayList<>(Collections.nCopies(inputLines.size(), ""));
            int translatedNonEmpty = 0;
            try {
                List<Future<List<String>>> futures = IO_EXECUTOR.invokeAll(batchTasks, 9500, TimeUnit.MILLISECONDS);
                for (int b = 0; b < futures.size(); b++) {
                    Future<List<String>> f = futures.get(b);
                    if (!f.isDone() || f.isCancelled()) continue;
                    try {
                        List<String> res = f.get();
                        List<Integer> batchIdx = indexBatches.get(b);
                        if (res != null && res.size() == batchIdx.size()) {
                            for (int j = 0; j < batchIdx.size(); j++) {
                                String t = res.get(j);
                                if (t != null && !t.isEmpty()) {
                                    finalOut.set(batchIdx.get(j), t);
                                    translatedNonEmpty++;
                                }
                            }
                        }
                    } catch (Throwable ignored) {}
                }
            } catch (Throwable ignored) {}

            if (translatedNonEmpty <= 0) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", "translation_failed");
                call.resolve(ret);
                return;
            }

            synchronized (TRANSLATE_LRU_CACHE) {
                TRANSLATE_LRU_CACHE.put(cacheKey, finalOut);
            }

            JSArray outArr = new JSArray();
            for (String s : finalOut) outArr.put(s);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("translatedLines", outArr);
            ret.put("targetLang", targetLang);
            ret.put("provider", "google-direct");
            call.resolve(ret);
        });
    }
}
