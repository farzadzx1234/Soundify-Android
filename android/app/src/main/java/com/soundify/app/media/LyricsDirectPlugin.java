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
 * Native 8-source parallel lyrics engine inspired by BitChord:
 * LRCLIB, LyricsPlus (binimum.org + mirror), BetterLyrics (boidu.dev),
 * KuGou, NetEase 163, YouTube Music, YouTube Captions, and Lyrics.ovh.
 *
 * Races public synced/plain lyrics endpoints in parallel using CompletionService
 * (early-exit on top-ranked synced hits, up to 7.5s for slower international sources)
 * with strict title-similarity verification and TTL-bounded miss caching.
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
    private static final long FAST_SYNCED_BUDGET_MS = 7_500L;
    private static final ExecutorService IO_EXECUTOR = Executors.newCachedThreadPool();
    private static final Map<String, Long> MISS_CACHE_TIMESTAMPS = new ConcurrentHashMap<>();

    private static final Pattern NOISE_PATTERN = Pattern.compile(
        "\\((?:from|official|lyrical?|video|audio|live|explicit|clean|visualizer|music\\s+video|feat\\.?|ft\\.?)[^)]*\\)|\\[[^]]*\\]|\\b(?:official\\s+(?:video|audio|music\\s+video)|lyrical?|visualizer|explicit|clean|full\\s+song|4k\\s+video|hd\\s+video)\\b",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern TTML_P_PATTERN = Pattern.compile(
        "<p[^>]*begin=\"([^\"]+)\"[^>]*>(.*?)</p>",
        Pattern.CASE_INSENSITIVE | Pattern.DOTALL
    );
    private static final Pattern YT_XML_TEXT_PATTERN = Pattern.compile(
        "<text[^>]*start=\"([0-9.]+)\"[^>]*>(.*?)</text>",
        Pattern.CASE_INSENSITIVE | Pattern.DOTALL
    );
    private static final Pattern LRC_LINE_PATTERN = Pattern.compile("\\[(\\d{1,3}):(\\d{2})(?:\\.(\\d{1,3}))?\\]");

    private static final class LyricsCandidate {
        final String source;
        final boolean isSynced;
        final String lrcContent;
        final String plainLyrics;
        final String providerTrackName;
        final String providerArtistName;
        final int lineCount;
        final int priorityRank;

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
            this.source = source;
            this.isSynced = isSynced;
            this.lrcContent = lrcContent != null ? lrcContent : "";
            this.plainLyrics = plainLyrics != null ? plainLyrics : "";
            this.providerTrackName = providerTrackName != null ? providerTrackName : "";
            this.providerArtistName = providerArtistName != null ? providerArtistName : "";
            this.lineCount = lineCount;
            this.priorityRank = priorityRank;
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
        long totalSec = clamped / 1000L;
        long min = totalSec / 60L;
        long sec = totalSec % 60L;
        long cs = (clamped % 1000L) / 10L;
        return String.format(Locale.US, "[%02d:%02d.%02d]", min, sec, cs);
    }

    private static long parseTimeExpressionToMs(String expr) {
        if (expr == null) return 0L;
        String t = expr.trim();
        if (t.endsWith("s")) {
            try {
                return Math.round(Double.parseDouble(t.substring(0, t.length() - 1)) * 1000.0);
            } catch (NumberFormatException ignored) {
                return 0L;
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
        return 0L;
    }

    private static String decodeHtmlEntities(String s) {
        if (s == null || s.isEmpty()) return "";
        return s.replaceAll("<[^>]+>", " ")
            .replace("&amp;", "&")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&#10;", " ")
            .replaceAll("\\s+", " ")
            .trim();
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
                    if (countSyncedLines(synced) >= 3) {
                        return new LyricsCandidate("lrclib", true, synced, plain, tn, an, countSyncedLines(synced), 1);
                    }
                    if (!plain.isEmpty() && plain.split("\\r?\\n").length >= 3) {
                        return new LyricsCandidate("lrclib-plain", false, "", plain, tn, an, plain.split("\\r?\\n").length, 10);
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
            LyricsCandidate fromCombo = parseLrclibSearchArray(searchBody, title, 0.5, responded);
            if (fromCombo != null && fromCombo.isSynced) return fromCombo;

            // Title-only fallback when artist + title returned nothing (common for featuring/alt spellings)
            if (!artist.isEmpty()) {
                String titleOnlyBody = httpRequest(
                    "GET",
                    "https://lrclib.net/api/search?q=" + URLEncoder.encode(title, "UTF-8"),
                    headers,
                    null
                );
                LyricsCandidate fromTitle = parseLrclibSearchArray(titleOnlyBody, title, 0.65, responded);
                if (fromTitle != null && fromTitle.isSynced) return fromTitle;
                return fromCombo != null ? fromCombo : fromTitle;
            }
            return fromCombo;
        } catch (Throwable ignored) {}
        return null;
    }

    private static LyricsCandidate parseLrclibSearchArray(String searchBody, String title, double minSim, boolean[] responded) {
        if (searchBody == null || searchBody.isEmpty()) return null;
        try {
            responded[0] = true;
            JSONArray arr = new JSONArray(searchBody);
            LyricsCandidate plainFallback = null;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                String tn = item.optString("trackName", "");
                String an = item.optString("artistName", "");
                if (computeSimilarity(title, tn) < minSim) continue;
                String synced = item.optString("syncedLyrics", "").trim();
                String plain = item.optString("plainLyrics", "").trim();
                if (countSyncedLines(synced) >= 3) {
                    return new LyricsCandidate("lrclib", true, synced, plain, tn, an, countSyncedLines(synced), 1);
                }
                if (plainFallback == null && !plain.isEmpty() && plain.split("\\r?\\n").length >= 3) {
                    plainFallback = new LyricsCandidate("lrclib-plain", false, "", plain, tn, an, plain.split("\\r?\\n").length, 10);
                }
            }
            return plainFallback;
        } catch (Throwable ignored) {}
        return null;
    }

    // 2. LyricsPlus (binimum.org primary + vercel mirror — replaces dead prjktla 404)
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
                String lrc = root.optString("lrc", root.optString("syncedLyrics", "")).trim();
                if (countSyncedLines(lrc) >= 3) {
                    return new LyricsCandidate("lyricsplus", true, lrc, "", title, artist, countSyncedLines(lrc), 2);
                }
                JSONArray arr = root.optJSONArray("lyrics");
                if (arr == null) {
                    JSONObject data = root.optJSONObject("data");
                    if (data != null) arr = data.optJSONArray("lyrics");
                }
                if (arr != null && arr.length() >= 3) {
                    StringBuilder sb = new StringBuilder();
                    int count = 0;
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject line = arr.optJSONObject(i);
                        if (line == null) continue;
                        String text = line.optString("text", "").trim();
                        if (text.isEmpty()) continue;
                        long timeMs = line.optLong("time", -1L);
                        if (timeMs < 0L) timeMs = line.optLong("startTimeMs", -1L);
                        if (timeMs >= 0L) {
                            sb.append(formatLrcTimeMs(timeMs)).append(' ').append(text).append('\n');
                            count++;
                        }
                    }
                    if (count >= 3) {
                        return new LyricsCandidate("lyricsplus", true, sb.toString().trim(), "", title, artist, count, 2);
                    }
                }
            } catch (Throwable ignored) {}
        }
        return null;
    }

    // 3. BetterLyrics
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
            if (countSyncedLines(lrc) >= 3) {
                return new LyricsCandidate("betterlyrics", true, lrc, "", title, artist, countSyncedLines(lrc), 3);
            }
            String ttml = root.optString("ttml", "").trim();
            if (!ttml.isEmpty()) {
                Matcher pm = TTML_P_PATTERN.matcher(ttml);
                StringBuilder sb = new StringBuilder();
                int count = 0;
                while (pm.find()) {
                    long ms = parseTimeExpressionToMs(pm.group(1));
                    String text = decodeHtmlEntities(pm.group(2));
                    if (!text.isEmpty()) {
                        sb.append(formatLrcTimeMs(ms)).append(' ').append(text).append('\n');
                        count++;
                    }
                }
                if (count >= 3) {
                    return new LyricsCandidate("betterlyrics", true, sb.toString().trim(), "", title, artist, count, 3);
                }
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
            for (int i = 0; i < Math.min(candidates.length(), 5); i++) {
                JSONObject c = candidates.optJSONObject(i);
                if (c == null) continue;
                String song = c.optString("song", "");
                if (computeSimilarity(title, song) >= 0.45) {
                    best = c;
                    break;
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
            if (count >= 3) {
                return new LyricsCandidate("kugou", true, decoded, "", best.optString("song", title), best.optString("singer", artist), count, 5);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    // 5. NetEase 163
    private static LyricsCandidate fetchFromNetEase(String title, String artist, boolean[] responded) {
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
            String matchedTitle = title;
            String matchedArtist = artist;
            for (int i = 0; i < songs.length(); i++) {
                JSONObject s = songs.optJSONObject(i);
                if (s == null) continue;
                String name = s.optString("name", "");
                if (computeSimilarity(title, name) >= 0.5) {
                    bestId = s.optLong("id", -1L);
                    matchedTitle = name;
                    JSONArray ars = s.optJSONArray("artists");
                    if (ars != null && ars.length() > 0) {
                        matchedArtist = ars.optJSONObject(0).optString("name", artist);
                    }
                    break;
                }
            }
            if (bestId <= 0L) return null;

            String lyrBody = httpRequest("GET", "https://music.163.com/api/song/lyric?os=pc&id=" + bestId + "&lv=-1", headers, null);
            if (lyrBody == null) return null;
            JSONObject lyrRoot = new JSONObject(lyrBody);
            JSONObject lrcObj = lyrRoot.optJSONObject("lrc");
            String lrc = lrcObj != null ? lrcObj.optString("lyric", "").trim() : "";
            int count = countSyncedLines(lrc);
            if (count >= 3) {
                return new LyricsCandidate("netease", true, lrc, "", matchedTitle, matchedArtist, count, 4);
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

    // 7. YouTube Captions (TimedText XML -> LRC)
    private static LyricsCandidate fetchFromYouTubeCaptions(String videoId, String title, String artist, boolean[] responded) {
        if (videoId == null || !videoId.matches("^[a-zA-Z0-9_-]{11}$")) return null;
        try {
            JSONObject client = new JSONObject();
            client.put("clientName", "ANDROID_VR");
            client.put("clientVersion", "1.60.19");
            client.put("hl", "en");
            client.put("gl", "US");
            JSONObject context = new JSONObject();
            context.put("client", client);
            JSONObject body = new JSONObject();
            body.put("context", context);
            body.put("videoId", videoId);

            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", UA);
            String raw = httpRequest("POST", "https://www.youtube.com/youtubei/v1/player?prettyPrint=false", headers, body.toString());
            if (raw == null) return null;
            responded[0] = true;

            JSONObject json = new JSONObject(raw);
            JSONObject captions = json.optJSONObject("captions");
            JSONObject renderer = captions != null ? captions.optJSONObject("playerCaptionsTracklistRenderer") : null;
            JSONArray tracks = renderer != null ? renderer.optJSONArray("captionTracks") : null;
            if (tracks == null || tracks.length() == 0) return null;

            String bestUrl = null;
            for (int i = 0; i < tracks.length(); i++) {
                JSONObject tr = tracks.optJSONObject(i);
                if (tr == null) continue;
                String baseUrl = tr.optString("baseUrl", "");
                if (baseUrl.isEmpty()) continue;
                String kind = tr.optString("kind", "");
                String lang = tr.optString("languageCode", "");
                if (!"asr".equals(kind) && ("en".equals(lang) || "fa".equals(lang))) {
                    bestUrl = baseUrl;
                    break;
                }
                if (bestUrl == null && !"asr".equals(kind)) {
                    bestUrl = baseUrl;
                }
            }
            if (bestUrl == null) {
                bestUrl = tracks.optJSONObject(0).optString("baseUrl", "");
            }
            if (bestUrl.isEmpty()) return null;

            String xml = httpRequest("GET", bestUrl, headers, null);
            if (xml == null || xml.isEmpty()) return null;

            Matcher xm = YT_XML_TEXT_PATTERN.matcher(xml);
            StringBuilder lrc = new StringBuilder();
            int count = 0;
            while (xm.find()) {
                long ms = Math.round(Double.parseDouble(xm.group(1)) * 1000.0);
                String line = decodeHtmlEntities(xm.group(2));
                if (!line.isEmpty()) {
                    lrc.append(formatLrcTimeMs(ms)).append(' ').append(line).append('\n');
                    count++;
                }
            }
            if (count >= 4) {
                return new LyricsCandidate("youtube-captions", true, lrc.toString().trim(), "", title, artist, count, 6);
            }
        } catch (Throwable ignored) {}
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

        final String artist = cleanTitleNoise(rawArtist);
        final String title = cleanTitleNoise(stripLeadingArtist(rawTitle, artist));

        if (title.isEmpty() || title.length() < 2) {
            JSObject miss = new JSObject();
            miss.put("ok", true);
            miss.put("found", false);
            call.resolve(miss);
            return;
        }

        final String cacheKey = normalizeTokens(title) + "|" + normalizeTokens(artist) + "|" + videoId;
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
            tasks.add(() -> fetchFromLyricsPlus(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromBetterLyrics(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromKuGou(title, artist, durationSec, anyResponded));
            tasks.add(() -> fetchFromNetEase(title, artist, anyResponded));
            tasks.add(() -> fetchFromLyricsOvh(title, artist, anyResponded));
            if (!videoId.isEmpty()) {
                tasks.add(() -> fetchFromYouTubeMusic(videoId, title, artist, anyResponded));
                tasks.add(() -> fetchFromYouTubeCaptions(videoId, title, artist, anyResponded));
            }

            CompletionService<LyricsCandidate> ecs = new ExecutorCompletionService<>(IO_EXECUTOR);
            List<Future<LyricsCandidate>> futures = new ArrayList<>(tasks.size());
            for (Callable<LyricsCandidate> t : tasks) {
                futures.add(ecs.submit(t));
            }

            LyricsCandidate bestSynced = null;
            LyricsCandidate bestPlain = null;
            long deadlineMs = System.currentTimeMillis() + FAST_SYNCED_BUDGET_MS;
            for (int i = 0; i < futures.size(); i++) {
                long remainingMs = deadlineMs - System.currentTimeMillis();
                if (remainingMs <= 0L) break;
                try {
                    Future<LyricsCandidate> done = ecs.poll(remainingMs, TimeUnit.MILLISECONDS);
                    if (done == null) break;
                    LyricsCandidate cand = done.get();
                    if (cand == null) continue;
                    if (cand.isSynced && !cand.lrcContent.isEmpty()) {
                        if (bestSynced == null || cand.priorityRank < bestSynced.priorityRank) {
                            bestSynced = cand;
                        }
                        // Return immediately once a top-tier synced match arrives (rank <= 3)
                        if (bestSynced.priorityRank <= 3) {
                            break;
                        }
                    } else if (!cand.plainLyrics.isEmpty()) {
                        if (bestPlain == null || cand.priorityRank < bestPlain.priorityRank) {
                            bestPlain = cand;
                        }
                    }
                } catch (Throwable ignored) {}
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
            case "lyricsplus":
                return "LyricsPlus";
            case "betterlyrics":
                return "BetterLyrics";
            case "kugou":
                return "KuGou";
            case "netease":
                return "NetEase 163";
            case "ytmusic":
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
     * Multi-source interactive lyrics search across all 7 native providers
     * so users can search and choose among LRCLIB, LyricsPlus, BetterLyrics,
     * KuGou, NetEase 163, YouTube Music, and YouTube Captions.
     */
    @PluginMethod
    public void searchAllSources(PluginCall call) {
        final String rawTitle = call.getString("title", "");
        final String rawArtist = call.getString("artist", "");
        final int durationSec = call.getInt("durationSec", 0);
        final String videoId = call.getString("videoId", "").trim();
        final String preferredSource = call.getString("preferredSource", "all").trim().toLowerCase(Locale.ROOT);

        final String artist = cleanTitleNoise(rawArtist);
        final String title = cleanTitleNoise(stripLeadingArtist(rawTitle, artist));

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
            if (searchAll || "lyricsplus".equals(preferredSource)) {
                tasks.add(() -> fetchFromLyricsPlus(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "betterlyrics".equals(preferredSource)) {
                tasks.add(() -> fetchFromBetterLyrics(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "kugou".equals(preferredSource)) {
                tasks.add(() -> fetchFromKuGou(title, artist, durationSec, anyResponded));
            }
            if (searchAll || "netease".equals(preferredSource)) {
                tasks.add(() -> fetchFromNetEase(title, artist, anyResponded));
            }
            if (searchAll || "lyrics-ovh".equals(preferredSource)) {
                tasks.add(() -> fetchFromLyricsOvh(title, artist, anyResponded));
            }
            if (!videoId.isEmpty() && (searchAll || "ytmusic".equals(preferredSource) || "youtube".equals(preferredSource))) {
                tasks.add(() -> fetchFromYouTubeMusic(videoId, title, artist, anyResponded));
            }
            if (!videoId.isEmpty() && (searchAll || "youtube-captions".equals(preferredSource) || "youtube".equals(preferredSource))) {
                tasks.add(() -> fetchFromYouTubeCaptions(videoId, title, artist, anyResponded));
            }

            List<LyricsCandidate> collected = new ArrayList<>();
            try {
                List<Future<LyricsCandidate>> futures = IO_EXECUTOR.invokeAll(tasks, 7500, TimeUnit.MILLISECONDS);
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
        tasks.add(() -> fetchFromLyricsPlus(title, artist, durationSec, anyResponded));
        tasks.add(() -> fetchFromBetterLyrics(title, artist, durationSec, anyResponded));
        tasks.add(() -> fetchFromKuGou(title, artist, durationSec, anyResponded));
        tasks.add(() -> fetchFromNetEase(title, artist, anyResponded));
        if (!safeVid.isEmpty()) {
            tasks.add(() -> fetchFromYouTubeCaptions(safeVid, title, artist, anyResponded));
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
