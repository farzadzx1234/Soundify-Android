package com.soundify.app.media;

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
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletionService;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * Direct on-device YouTube search & stream resolver via YouTube InnerTube API.
 * Offloads search & stream URL resolution from the Soundify backend to the user's phone
 * while keeping global search access gated by the Soundify server.
 */
@CapacitorPlugin(name = "YouTubeDirect")
public class YouTubeDirectPlugin extends Plugin {

    private static final long STREAM_CACHE_TTL_MS = 2L * 60L * 60L * 1000L; // 2 hours
    private static final String WEB_USER_AGENT =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private static final ExecutorService IO_EXECUTOR = Executors.newCachedThreadPool();

    private static final class CachedStream {
        final String url;
        final String mimeType;
        final int bitrate;
        final long contentLength;
        final int durationSec;
        final String userAgent;
        final String title;
        final String artist;
        final String coverUrl;
        final long expiresAtMs;

        CachedStream(
            String url,
            String mimeType,
            int bitrate,
            long contentLength,
            int durationSec,
            String userAgent,
            String title,
            String artist,
            String coverUrl
        ) {
            this.url = url;
            this.mimeType = mimeType;
            this.bitrate = bitrate;
            this.contentLength = contentLength;
            this.durationSec = durationSec;
            this.userAgent = userAgent;
            this.title = title;
            this.artist = artist;
            this.coverUrl = coverUrl;
            this.expiresAtMs = System.currentTimeMillis() + STREAM_CACHE_TTL_MS;
        }
    }

    private static final ConcurrentHashMap<String, CachedStream> STREAM_CACHE = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, String> STREAM_UA_BY_URL = new ConcurrentHashMap<>();
    private static final String DEFAULT_VR_USER_AGENT =
        "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip";

    public static String getUserAgentForStreamUrl(String url) {
        if (url == null || url.isEmpty()) return DEFAULT_VR_USER_AGENT;
        String ua = STREAM_UA_BY_URL.get(url);
        if (ua != null && !ua.isEmpty()) return ua;
        int q = url.indexOf('?');
        if (q > 0) {
            for (Map.Entry<String, String> e : STREAM_UA_BY_URL.entrySet()) {
                if (url.equals(e.getKey())) return e.getValue();
            }
        }
        return DEFAULT_VR_USER_AGENT;
    }

    private static final class InnerTubeClientProfile {
        final String clientName;
        final String clientVersion;
        final String userAgent;
        final String osName;
        final String osVersion;
        final String deviceMake;
        final String deviceModel;
        final String androidSdkVersion;

        InnerTubeClientProfile(
            String clientName,
            String clientVersion,
            String userAgent,
            String osName,
            String osVersion,
            String deviceMake,
            String deviceModel,
            String androidSdkVersion
        ) {
            this.clientName = clientName;
            this.clientVersion = clientVersion;
            this.userAgent = userAgent;
            this.osName = osName;
            this.osVersion = osVersion;
            this.deviceMake = deviceMake;
            this.deviceModel = deviceModel;
            this.androidSdkVersion = androidSdkVersion;
        }
    }

    private static final InnerTubeClientProfile[] PLAYER_PROFILES = new InnerTubeClientProfile[] {
        new InnerTubeClientProfile(
            "ANDROID_VR",
            "1.60.19",
            "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
            "Android",
            "12L",
            "Oculus",
            "Quest 3",
            "32"
        ),
        new InnerTubeClientProfile(
            "IOS",
            "19.29.1",
            "com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)",
            "iOS",
            "17.5.1.21F90",
            "Apple",
            "iPhone16,2",
            null
        ),
        new InnerTubeClientProfile(
            "TVHTML5_SIMPLY_EMBEDDED_PLAYER",
            "2.0",
            WEB_USER_AGENT,
            "Windows",
            "10.0",
            "Microsoft",
            "Edge",
            null
        ),
    };

    private static String normalizeDigits(String s) {
        if (s == null) return "";
        StringBuilder out = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= '\u06F0' && c <= '\u06F9') {
                out.append((char) ('0' + (c - '\u06F0')));
            } else if (c >= '\u0660' && c <= '\u0669') {
                out.append((char) ('0' + (c - '\u0660')));
            } else {
                out.append(c);
            }
        }
        return out.toString();
    }

    private static int parseDurationTextSec(String raw) {
        if (raw == null || raw.trim().isEmpty()) return 0;
        String clean = normalizeDigits(raw).trim();
        String[] parts = clean.split(":");
        if (parts.length < 2 || parts.length > 3) return 0;
        int total = 0;
        try {
            for (String p : parts) {
                total = total * 60 + Integer.parseInt(p.trim());
            }
            return total > 0 ? total : 0;
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private static String extractTextField(JSONObject obj) {
        if (obj == null) return "";
        if (obj.has("simpleText")) {
            return obj.optString("simpleText", "").trim();
        }
        JSONArray runs = obj.optJSONArray("runs");
        if (runs != null && runs.length() > 0) {
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < runs.length(); i++) {
                JSONObject r = runs.optJSONObject(i);
                if (r != null) {
                    sb.append(r.optString("text", ""));
                }
            }
            return sb.toString().trim();
        }
        return "";
    }

    private static void collectVideoRenderers(Object node, List<JSONObject> out, int limit) {
        if (node == null || out.size() >= limit) return;
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            if (obj.has("videoRenderer")) {
                JSONObject vr = obj.optJSONObject("videoRenderer");
                if (vr != null) {
                    out.add(vr);
                    if (out.size() >= limit) return;
                }
            }
            JSONArray names = obj.names();
            if (names != null) {
                for (int i = 0; i < names.length() && out.size() < limit; i++) {
                    String key = names.optString(i, "");
                    if (!key.isEmpty() && !"videoRenderer".equals(key)) {
                        collectVideoRenderers(obj.opt(key), out, limit);
                    }
                }
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length() && out.size() < limit; i++) {
                collectVideoRenderers(arr.opt(i), out, limit);
            }
        }
    }

    private static String postJson(
        String endpoint,
        JSONObject payload,
        String userAgent,
        Map<String, String> extraHeaders,
        int connectTimeoutMs,
        int readTimeoutMs
    ) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
            if (userAgent != null && !userAgent.isEmpty()) {
                conn.setRequestProperty("User-Agent", userAgent);
            }
            if (extraHeaders != null) {
                for (Map.Entry<String, String> e : extraHeaders.entrySet()) {
                    conn.setRequestProperty(e.getKey(), e.getValue());
                }
            }

            byte[] bodyBytes = payload.toString().getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bodyBytes.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bodyBytes);
                os.flush();
            }

            int status = conn.getResponseCode();
            InputStream stream = status >= 200 && status < 400 ? conn.getInputStream() : conn.getErrorStream();
            if (stream == null) {
                throw new Exception("HTTP_" + status + ": Empty response");
            }
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = stream.read(buf)) > 0) {
                baos.write(buf, 0, n);
            }
            String text = baos.toString(StandardCharsets.UTF_8.name());
            if (status < 200 || status >= 300) {
                throw new Exception("HTTP_" + status);
            }
            return text;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    @PluginMethod
    public void search(PluginCall call) {
        String query = call.getString("query", "");
        int rawLimit = call.getInt("limit", 24);
        final int limit = Math.max(1, Math.min(rawLimit, 40));

        if (query == null || query.trim().length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }
        final String cleanQuery = query.trim();

        IO_EXECUTOR.execute(() -> {
            try {
                JSONObject client = new JSONObject();
                client.put("clientName", "WEB");
                client.put("clientVersion", "2.20241126.01.00");
                client.put("hl", "en");
                client.put("gl", "US");

                JSONObject context = new JSONObject();
                context.put("client", client);

                JSONObject body = new JSONObject();
                body.put("context", context);
                body.put("query", cleanQuery);
                // Filter results to videos only
                body.put("params", "EgIQAQ%3D%3D");

                Map<String, String> headers = new java.util.HashMap<>();
                headers.put("Origin", "https://www.youtube.com");
                headers.put("Referer", "https://www.youtube.com/");

                String raw = postJson(
                    "https://www.youtube.com/youtubei/v1/search?prettyPrint=false",
                    body,
                    WEB_USER_AGENT,
                    headers,
                    4000,
                    6000
                );

                JSONObject json = new JSONObject(raw);
                List<JSONObject> renderers = new ArrayList<>();
                collectVideoRenderers(json.optJSONObject("contents"), renderers, limit * 2);

                JSArray results = new JSArray();
                for (JSONObject vr : renderers) {
                    if (results.length() >= limit) break;
                    String videoId = vr.optString("videoId", "").trim();
                    if (videoId.isEmpty() || videoId.length() != 11) continue;

                    String title = extractTextField(vr.optJSONObject("title"));
                    if (title.isEmpty()) continue;

                    String artist = extractTextField(vr.optJSONObject("ownerText"));
                    if (artist.isEmpty()) {
                        artist = extractTextField(vr.optJSONObject("longBylineText"));
                    }
                    if (artist.isEmpty()) {
                        artist = "YouTube";
                    }

                    String lengthText = extractTextField(vr.optJSONObject("lengthText"));
                    int durationSec = parseDurationTextSec(lengthText);
                    if (durationSec <= 0) {
                        // Skip livestreams without finite duration or short junk when no duration text
                        continue;
                    }

                    String coverUrl = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
                    JSONObject thumbObj = vr.optJSONObject("thumbnail");
                    if (thumbObj != null) {
                        JSONArray thumbs = thumbObj.optJSONArray("thumbnails");
                        if (thumbs != null && thumbs.length() > 0) {
                            String bestThumb = thumbs.optJSONObject(thumbs.length() - 1).optString("url", "");
                            if (bestThumb.startsWith("https://")) {
                                coverUrl = bestThumb;
                            }
                        }
                    }

                    boolean isExplicit = false;
                    JSONArray badges = vr.optJSONArray("badges");
                    if (badges != null) {
                        for (int b = 0; b < badges.length(); b++) {
                            JSONObject badgeObj = badges.optJSONObject(b);
                            if (badgeObj == null) continue;
                            JSONObject mbr = badgeObj.optJSONObject("metadataBadgeRenderer");
                            if (mbr == null) continue;
                            String style = mbr.optString("style", "");
                            String label = mbr.optString("label", "");
                            String tooltip = mbr.optString("tooltip", "");
                            JSONObject iconObj = mbr.optJSONObject("icon");
                            String iconType = iconObj != null ? iconObj.optString("iconType", "") : "";
                            if (style.contains("EXPLICIT")
                                || iconType.contains("EXPLICIT")
                                || "Explicit".equalsIgnoreCase(label)
                                || tooltip.toLowerCase(java.util.Locale.ROOT).contains("explicit")) {
                                isExplicit = true;
                                break;
                            }
                        }
                    }
                    if (!isExplicit) {
                        String lowerTitle = title.toLowerCase(java.util.Locale.ROOT);
                        if (lowerTitle.contains("[explicit]") || lowerTitle.contains("(explicit)") || lowerTitle.contains("[e]")) {
                            isExplicit = true;
                        }
                    }

                    JSObject item = new JSObject();
                    item.put("id", "ext-youtube-" + videoId);
                    item.put("videoId", videoId);
                    item.put("title", title);
                    item.put("artistName", artist);
                    item.put("durationSec", durationSec);
                    item.put("coverUrl", coverUrl);
                    item.put("pageUrl", "https://www.youtube.com/watch?v=" + videoId);
                    item.put("source", "youtube");
                    item.put("isExplicit", isExplicit);
                    results.put(item);
                }

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("results", results);
                call.resolve(ret);
            } catch (Throwable err) {
                call.reject("YT_DIRECT_SEARCH_FAILED: " + (err.getMessage() != null ? err.getMessage() : "unknown"));
            }
        });
    }

    private static int scoreAudioFormat(JSONObject fmt, boolean adaptive) {
        String url = fmt.optString("url", "");
        if (url.isEmpty() || !url.startsWith("http")) return -1;
        int itag = fmt.optInt("itag", 0);
        String mime = fmt.optString("mimeType", "").toLowerCase();
        int bitrate = fmt.optInt("bitrate", 0);
        boolean isAudio = adaptive ? mime.startsWith("audio/") : (itag == 18 || itag == 22 || mime.startsWith("audio/"));
        if (!isAudio) return -1;

        int score = bitrate / 1000;
        if (itag == 140) score += 20000;      // AAC M4A ~128kbps - fastest startup & ExoPlayer native
        else if (itag == 141) score += 19000; // AAC M4A ~256kbps
        else if (itag == 139) score += 16000; // AAC M4A ~48kbps
        else if (mime.contains("audio/mp4")) score += 15000;
        else if (itag == 251) score += 12000; // Opus webm
        else if (itag == 250) score += 11000;
        else if (itag == 249) score += 10000;
        else if (mime.contains("audio/webm")) score += 9000;
        else if (!adaptive && itag == 18) score += 1000; // Last resort muxed MP4
        return score;
    }

    private static JSONObject pickBestAudioFormat(JSONObject streamingData) {
        if (streamingData == null) return null;
        JSONObject best = null;
        int bestScore = -1;

        JSONArray adaptive = streamingData.optJSONArray("adaptiveFormats");
        if (adaptive != null) {
            for (int i = 0; i < adaptive.length(); i++) {
                JSONObject fmt = adaptive.optJSONObject(i);
                if (fmt == null) continue;
                int s = scoreAudioFormat(fmt, true);
                if (s > bestScore) {
                    bestScore = s;
                    best = fmt;
                }
            }
        }
        if (best != null) return best;

        JSONArray muxed = streamingData.optJSONArray("formats");
        if (muxed != null) {
            for (int i = 0; i < muxed.length(); i++) {
                JSONObject fmt = muxed.optJSONObject(i);
                if (fmt == null) continue;
                int s = scoreAudioFormat(fmt, false);
                if (s > bestScore) {
                    bestScore = s;
                    best = fmt;
                }
            }
        }
        return best;
    }

    private static CachedStream resolveWithProfile(String videoId, InnerTubeClientProfile profile) throws Exception {
        JSONObject client = new JSONObject();
        client.put("clientName", profile.clientName);
        client.put("clientVersion", profile.clientVersion);
        client.put("userAgent", profile.userAgent);
        client.put("osName", profile.osName);
        client.put("osVersion", profile.osVersion);
        client.put("deviceMake", profile.deviceMake);
        client.put("deviceModel", profile.deviceModel);
        if (profile.androidSdkVersion != null) {
            client.put("androidSdkVersion", Integer.parseInt(profile.androidSdkVersion));
        }
        client.put("hl", "en");
        client.put("gl", "US");

        JSONObject context = new JSONObject();
        context.put("client", client);

        JSONObject body = new JSONObject();
        body.put("context", context);
        body.put("videoId", videoId);
        body.put("contentCheckOk", true);
        body.put("racyCheckOk", true);

        Map<String, String> headers = new java.util.HashMap<>();
        headers.put("Origin", "https://www.youtube.com");
        if ("IOS".equals(profile.clientName)) {
            headers.put("X-YouTube-Client-Name", "5");
        } else if ("TVHTML5_SIMPLY_EMBEDDED_PLAYER".equals(profile.clientName)) {
            headers.put("X-YouTube-Client-Name", "85");
            JSONObject tp = new JSONObject();
            tp.put("embedUrl", "https://www.youtube.com/");
            body.put("thirdParty", tp);
        } else {
            headers.put("X-YouTube-Client-Name", "28");
        }
        headers.put("X-YouTube-Client-Version", profile.clientVersion);

        String raw = postJson(
            "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
            body,
            profile.userAgent,
            headers,
            3500,
            5000
        );
        JSONObject json = new JSONObject(raw);
        JSONObject streamingData = json.optJSONObject("streamingData");
        JSONObject bestFmt = pickBestAudioFormat(streamingData);
        if (bestFmt == null) {
            return null;
        }

        String streamUrl = bestFmt.optString("url", "").trim();
        if (streamUrl.isEmpty() || !probeStreamUrl(streamUrl, profile.userAgent)) {
            return null;
        }
        String rawMime = bestFmt.optString("mimeType", "audio/mp4");
        String mimeType = rawMime.contains(";") ? rawMime.substring(0, rawMime.indexOf(";")).trim() : rawMime.trim();
        int bitrate = bestFmt.optInt("bitrate", 128000);
        long contentLength = 0L;
        try {
            String clStr = bestFmt.optString("contentLength", "0");
            contentLength = Long.parseLong(clStr);
        } catch (NumberFormatException ignored) {}

        JSONObject videoDetails = json.optJSONObject("videoDetails");
        String title = videoDetails != null ? videoDetails.optString("title", "") : "";
        String artist = videoDetails != null ? videoDetails.optString("author", "") : "";
        int durationSec = videoDetails != null ? videoDetails.optInt("lengthSeconds", 0) : 0;
        if (durationSec <= 0) {
            long approxMs = bestFmt.optLong("approxDurationMs", 0L);
            if (approxMs > 0L) durationSec = (int) Math.round(approxMs / 1000.0);
        }
        String coverUrl = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";

        return new CachedStream(
            streamUrl,
            mimeType.isEmpty() ? "audio/mp4" : mimeType,
            bitrate,
            contentLength,
            durationSec,
            profile.userAgent,
            title,
            artist,
            coverUrl
        );
    }

    private static boolean probeStreamUrl(String streamUrl, String userAgent) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(streamUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(1200);
            conn.setReadTimeout(1500);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Range", "bytes=0-4095");
            conn.setRequestProperty("Accept", "*/*");
            if (userAgent != null && !userAgent.isEmpty()) {
                conn.setRequestProperty("User-Agent", userAgent);
            }
            int status = conn.getResponseCode();
            if (status != 200 && status != 206) {
                return false;
            }
            try (InputStream is = conn.getInputStream()) {
                byte[] buf = new byte[64];
                int n = is.read(buf);
                return n > 0;
            }
        } catch (Throwable ignored) {
            return false;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    @PluginMethod
    public void resolveStream(PluginCall call) {
        final String videoId = call.getString("videoId", "").trim();
        final boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh", false));
        if (!videoId.matches("^[a-zA-Z0-9_-]{11}$")) {
            call.reject("Invalid videoId");
            return;
        }

        if (!forceRefresh) {
            CachedStream cached = STREAM_CACHE.get(videoId);
            if (cached != null && System.currentTimeMillis() < cached.expiresAtMs) {
                if (cached.userAgent != null && !cached.userAgent.isEmpty()) {
                    STREAM_UA_BY_URL.put(cached.url, cached.userAgent);
                }
                JSObject hit = new JSObject();
                hit.put("ok", true);
                hit.put("url", cached.url);
                hit.put("mimeType", cached.mimeType);
                hit.put("bitrate", cached.bitrate);
                hit.put("contentLength", cached.contentLength);
                hit.put("durationSec", cached.durationSec);
                hit.put("userAgent", cached.userAgent);
                hit.put("title", cached.title);
                hit.put("artist", cached.artist);
                hit.put("coverUrl", cached.coverUrl);
                call.resolve(hit);
                return;
            }
        }

        IO_EXECUTOR.execute(() -> {
            CachedStream resolved = null;
            String lastErr = "No playable audio format";
            CompletionService<CachedStream> ecs = new ExecutorCompletionService<>(IO_EXECUTOR);
            List<Future<CachedStream>> futures = new ArrayList<>(PLAYER_PROFILES.length);

            for (final InnerTubeClientProfile profile : PLAYER_PROFILES) {
                futures.add(ecs.submit((Callable<CachedStream>) () -> resolveWithProfile(videoId, profile)));
            }

            try {
                for (int i = 0; i < PLAYER_PROFILES.length; i++) {
                    try {
                        Future<CachedStream> finished = ecs.take();
                        CachedStream attempt = finished.get();
                        if (attempt != null && attempt.url != null && !attempt.url.isEmpty()) {
                            resolved = attempt;
                            break;
                        }
                    } catch (Throwable err) {
                        lastErr = err.getMessage() != null ? err.getMessage() : "profile_error";
                    }
                }
            } finally {
                for (Future<CachedStream> f : futures) {
                    if (!f.isDone()) {
                        f.cancel(true);
                    }
                }
            }

            if (resolved == null) {
                call.reject("YT_DIRECT_RESOLVE_FAILED: " + lastErr);
                return;
            }

            STREAM_CACHE.put(videoId, resolved);
            if (resolved.userAgent != null && !resolved.userAgent.isEmpty()) {
                STREAM_UA_BY_URL.put(resolved.url, resolved.userAgent);
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("url", resolved.url);
            ret.put("mimeType", resolved.mimeType);
            ret.put("bitrate", resolved.bitrate);
            ret.put("contentLength", resolved.contentLength);
            ret.put("durationSec", resolved.durationSec);
            ret.put("userAgent", resolved.userAgent);
            ret.put("title", resolved.title);
            ret.put("artist", resolved.artist);
            ret.put("coverUrl", resolved.coverUrl);
            call.resolve(ret);
        });
    }
}
