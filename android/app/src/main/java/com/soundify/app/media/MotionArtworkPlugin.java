package com.soundify.app.media;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Resolves looping animated album/track artwork (Canvas / Motion Artwork)
 * from public Tidal Video Cover and Apple Music Editorial Video endpoints.
 *
 * Uses strict title/artist normalization and an LRU cache (including negative
 * misses) to eliminate wasted requests and prevent mismatched artwork.
 */
@CapacitorPlugin(name = "MotionArtwork")
public class MotionArtworkPlugin extends Plugin {

    private static final String TIDAL_SEARCH_URL = "https://api.tidal.com/v1/search";
    private static final String TIDAL_EMBED_TOKEN = "vNVdglQOjFJJGG2U";
    private static final String APPLE_WEB_PLAYER = "https://music.apple.com/us/browse";
    private static final String APPLE_AMP_URL = "https://amp-api.music.apple.com/v1/catalog";
    private static final String CANVAS_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private static final long TOKEN_RETRY_BACKOFF_MS = 30L * 60L * 1000L;
    private static final int CACHE_CAPACITY = 64;
    private static final ExecutorService IO_EXECUTOR = Executors.newCachedThreadPool();

    private static final Pattern NOISE_PATTERN = Pattern.compile(
        "\\((?:from|official|lyrical?|video|audio|live|feat\\.?|ft\\.?)[^)]*\\)|\\[[^]]*\\]|\\b(?:official\\s+(?:video|audio|music\\s+video)|lyrical?|full\\s+song|4k\\s+video|hd\\s+video)\\b",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern APPLE_SCRIPT_PATTERN = Pattern.compile("/assets/index(?:-legacy)?[~-][A-Za-z0-9_-]+\\.js");
    private static final Pattern JWT_PATTERN = Pattern.compile("ey[A-Za-z0-9_-]+\\.ey[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+");
    private static final Pattern JWT_EXP_PATTERN = Pattern.compile("\"exp\"\\s*:\\s*(\\d+)");

    private static final class CacheEntry {
        final boolean found;
        final String url;
        final String source;
        final boolean isHls;

        CacheEntry(boolean found, String url, String source, boolean isHls) {
            this.found = found;
            this.url = url;
            this.source = source;
            this.isHls = isHls;
        }
    }

    private static final Map<String, CacheEntry> LRU_CACHE = new LinkedHashMap<String, CacheEntry>(CACHE_CAPACITY, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, CacheEntry> eldest) {
            return size() > CACHE_CAPACITY;
        }
    };

    private static volatile String cachedAppleToken = null;
    private static volatile long appleTokenExpiresAtMs = 0L;
    private static volatile long appleRetryAfterMs = 0L;
    private static final Set<String> rejectedAppleTokens = new HashSet<>();

    private static String cleanQueryNoise(String raw) {
        if (raw == null) return "";
        String cleaned = NOISE_PATTERN.matcher(raw).replaceAll(" ");
        int pipeIdx = cleaned.indexOf(" | ");
        if (pipeIdx > 0) {
            cleaned = cleaned.substring(0, pipeIdx);
        }
        cleaned = cleaned.replaceAll("\\s+", " ").trim();
        return cleaned.isEmpty() ? raw.trim() : cleaned;
    }

    private static String normalizeForMatch(String raw) {
        if (raw == null) return "";
        String s = cleanQueryNoise(raw).toLowerCase(Locale.ROOT);
        s = s.replace('\u200c', ' ');
        s = s.replaceAll("[^\\p{L}\\p{Nd}\\s]", " ");
        return s.replaceAll("\\s+", " ").trim();
    }

    private static List<String> splitArtists(String rawArtist) {
        List<String> out = new ArrayList<>();
        if (rawArtist == null) return out;
        String[] parts = rawArtist.split("[,&/]|\\bfeat\\.?\\b|\\bft\\.?\\b|\\band\\b|،");
        for (String p : parts) {
            String n = normalizeForMatch(p);
            if (!n.isEmpty()) out.add(n);
        }
        if (out.isEmpty()) {
            String fallback = normalizeForMatch(rawArtist);
            if (!fallback.isEmpty()) out.add(fallback);
        }
        return out;
    }

    private static boolean isArtistMatch(String wantArtist, List<String> gotArtists) {
        List<String> wanted = splitArtists(wantArtist);
        if (wanted.isEmpty() || gotArtists.isEmpty()) return false;
        for (String w : wanted) {
            boolean hit = false;
            for (String g : gotArtists) {
                if (g.equals(w) || (w.length() >= 4 && (g.contains(w) || w.contains(g)))) {
                    hit = true;
                    break;
                }
            }
            if (hit) return true;
        }
        return false;
    }

    private static boolean isTitleMatch(String wantTitle, String gotTitle) {
        String w = normalizeForMatch(wantTitle);
        String g = normalizeForMatch(gotTitle);
        if (w.isEmpty() || g.isEmpty()) return false;
        return w.equals(g);
    }

    private static String httpGet(String urlStr, Map<String, String> headers, int connectMs, int readMs) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(connectMs);
            conn.setReadTimeout(readMs);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", "*/*");
            if (headers != null) {
                for (Map.Entry<String, String> e : headers.entrySet()) {
                    conn.setRequestProperty(e.getKey(), e.getValue());
                }
            }
            int code = conn.getResponseCode();
            if (code == 401) {
                throw new Exception("HTTP_401");
            }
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
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static CacheEntry searchTidal(String title, String artist, String album) {
        try {
            String q = (album != null && !album.trim().isEmpty())
                ? (album + " " + artist + " " + title)
                : (artist + " " + title);
            String country = Locale.getDefault().getCountry();
            String countryCode = (country != null && country.length() == 2) ? country.toUpperCase(Locale.ROOT) : "US";
            String url = TIDAL_SEARCH_URL
                + "?query=" + URLEncoder.encode(q.trim(), "UTF-8")
                + "&limit=8&types=TRACKS&countryCode=" + URLEncoder.encode(countryCode, "UTF-8");

            Map<String, String> headers = new HashMap<>();
            headers.put("X-Tidal-Token", TIDAL_EMBED_TOKEN);
            headers.put("User-Agent", CANVAS_UA);

            String body = httpGet(url, headers, 3500, 4500);
            if (body == null || body.isEmpty()) return null;

            JSONObject root = new JSONObject(body);
            JSONObject tracksObj = root.optJSONObject("tracks");
            JSONArray items = tracksObj != null ? tracksObj.optJSONArray("items") : null;
            if (items == null) return null;

            for (int i = 0; i < items.length(); i++) {
                JSONObject tr = items.optJSONObject(i);
                if (tr == null) continue;
                String trackTitle = tr.optString("title", "");
                if (!isTitleMatch(title, trackTitle)) continue;

                List<String> gotArtists = new ArrayList<>();
                JSONArray artistsArr = tr.optJSONArray("artists");
                if (artistsArr != null) {
                    for (int j = 0; j < artistsArr.length(); j++) {
                        JSONObject a = artistsArr.optJSONObject(j);
                        if (a != null) {
                            String n = normalizeForMatch(a.optString("name", ""));
                            if (!n.isEmpty()) gotArtists.add(n);
                        }
                    }
                }
                if (!isArtistMatch(artist, gotArtists)) continue;

                JSONObject albumObj = tr.optJSONObject("album");
                String videoCover = albumObj != null ? albumObj.optString("videoCover", "").trim() : "";
                if (videoCover.isEmpty()) continue;

                String[] parts = videoCover.split("-");
                if (parts.length != 5) continue;
                String videoUrl = "https://resources.tidal.com/videos/"
                    + String.join("/", parts)
                    + "/1280x1280.mp4";
                return new CacheEntry(true, videoUrl, "tidal", false);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static synchronized String getAppleWebToken() {
        long now = System.currentTimeMillis();
        if (cachedAppleToken != null && now < appleTokenExpiresAtMs - 60_000L) {
            return cachedAppleToken;
        }
        if (now < appleRetryAfterMs) {
            return null;
        }

        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", CANVAS_UA);
            String html = httpGet(APPLE_WEB_PLAYER, headers, 4000, 5000);
            if (html == null) {
                appleRetryAfterMs = now + TOKEN_RETRY_BACKOFF_MS;
                return null;
            }

            List<String> scripts = new ArrayList<>();
            Matcher mScript = APPLE_SCRIPT_PATTERN.matcher(html);
            while (mScript.find() && scripts.size() < 4) {
                String path = mScript.group();
                if (!scripts.contains(path)) scripts.add(path);
            }

            for (String path : scripts) {
                String js = httpGet("https://music.apple.com" + path, headers, 4000, 6000);
                if (js == null) continue;
                Matcher mJwt = JWT_PATTERN.matcher(js);
                String fallbackJwt = null;
                long fallbackExp = 0L;
                while (mJwt.find()) {
                    String jwt = mJwt.group();
                    if (rejectedAppleTokens.contains(jwt)) continue;
                    String[] parts = jwt.split("\\.");
                    if (parts.length < 2) continue;
                    try {
                        String hdr = new String(android.util.Base64.decode(parts[0], android.util.Base64.URL_SAFE), StandardCharsets.UTF_8);
                        String payload = new String(android.util.Base64.decode(parts[1], android.util.Base64.URL_SAFE), StandardCharsets.UTF_8);
                        Matcher expM = JWT_EXP_PATTERN.matcher(payload);
                        long expMs = expM.find() ? Long.parseLong(expM.group(1)) * 1000L : (now + 3600_000L);
                        if (expMs <= now) continue;
                        if (hdr.contains("WebPlayKid") || payload.contains("AMPWebPlay")) {
                            cachedAppleToken = jwt;
                            appleTokenExpiresAtMs = expMs;
                            return jwt;
                        }
                        if (fallbackJwt == null) {
                            fallbackJwt = jwt;
                            fallbackExp = expMs;
                        }
                    } catch (Throwable ignored) {}
                }
                if (fallbackJwt != null) {
                    cachedAppleToken = fallbackJwt;
                    appleTokenExpiresAtMs = fallbackExp;
                    return fallbackJwt;
                }
            }
        } catch (Throwable ignored) {}

        appleRetryAfterMs = now + TOKEN_RETRY_BACKOFF_MS;
        return null;
    }

    private static String extractEditorialVideoUrl(JSONObject editorialVideo) {
        if (editorialVideo == null) return null;
        String[] keys = new String[] { "motionDetailSquare", "motionSquareVideo1x1", "motionDetailTall" };
        for (String key : keys) {
            JSONObject slot = editorialVideo.optJSONObject(key);
            if (slot == null) continue;
            String video = slot.optString("video", "").trim();
            if (!video.isEmpty() && video.startsWith("http")) {
                return video;
            }
        }
        return null;
    }

    private static CacheEntry searchAppleMusic(String title, String artist, String album) {
        String bearer = getAppleWebToken();
        if (bearer == null || bearer.isEmpty()) return null;

        try {
            StringBuilder term = new StringBuilder();
            if (!title.toLowerCase(Locale.ROOT).contains(artist.toLowerCase(Locale.ROOT))) {
                term.append(artist).append(' ');
            }
            term.append(title);
            if (album != null && !album.trim().isEmpty()
                && !title.toLowerCase(Locale.ROOT).contains(album.toLowerCase(Locale.ROOT))) {
                term.append(' ').append(album);
            }

            String country = Locale.getDefault().getCountry();
            String storefront = (country != null && country.length() == 2) ? country.toLowerCase(Locale.ROOT) : "us";
            String url = APPLE_AMP_URL + "/" + storefront + "/search"
                + "?term=" + URLEncoder.encode(term.toString().trim(), "UTF-8")
                + "&types=songs&limit=8&extend=editorialVideo&include=albums";

            Map<String, String> headers = new HashMap<>();
            headers.put("Authorization", "Bearer " + bearer);
            headers.put("Origin", "https://music.apple.com");
            headers.put("Referer", "https://music.apple.com/");
            headers.put("User-Agent", CANVAS_UA);

            String body;
            try {
                body = httpGet(url, headers, 3500, 4500);
            } catch (Exception e) {
                if ("HTTP_401".equals(e.getMessage())) {
                    synchronized (MotionArtworkPlugin.class) {
                        rejectedAppleTokens.add(bearer);
                        if (bearer.equals(cachedAppleToken)) {
                            cachedAppleToken = null;
                            appleTokenExpiresAtMs = 0L;
                        }
                    }
                }
                return null;
            }
            if (body == null || body.isEmpty()) return null;

            JSONObject root = new JSONObject(body);
            JSONObject results = root.optJSONObject("results");
            JSONObject songs = results != null ? results.optJSONObject("songs") : null;
            JSONArray data = songs != null ? songs.optJSONArray("data") : null;
            if (data == null) return null;

            for (int i = 0; i < data.length(); i++) {
                JSONObject song = data.optJSONObject(i);
                if (song == null) continue;
                JSONObject attrs = song.optJSONObject("attributes");
                if (attrs == null) continue;

                String songTitle = attrs.optString("name", "");
                String songArtist = attrs.optString("artistName", "");
                if (!isTitleMatch(title, songTitle)) continue;
                List<String> gotArtists = splitArtists(songArtist);
                if (!isArtistMatch(artist, gotArtists)) continue;

                JSONObject editorial = attrs.optJSONObject("editorialVideo");
                String videoUrl = extractEditorialVideoUrl(editorial);
                if (videoUrl != null) {
                    return new CacheEntry(true, videoUrl, "apple", videoUrl.contains(".m3u8"));
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    @PluginMethod
    public void lookup(PluginCall call) {
        final String rawTitle = call.getString("title", "");
        final String rawArtist = call.getString("artist", "");
        final String rawAlbum = call.getString("album", "");
        final String trackId = call.getString("trackId", "");

        final String title = cleanQueryNoise(rawTitle);
        final String artist = cleanQueryNoise(rawArtist);
        final String album = cleanQueryNoise(rawAlbum);

        if (title.isEmpty() || artist.isEmpty()
            || artist.equalsIgnoreCase("youtube")
            || artist.equalsIgnoreCase("soundcloud")
            || artist.equalsIgnoreCase("unknown artist")) {
            JSObject miss = new JSObject();
            miss.put("ok", true);
            miss.put("found", false);
            call.resolve(miss);
            return;
        }

        final String cacheKey = (trackId != null && !trackId.trim().isEmpty())
            ? ("id:" + trackId.trim())
            : (normalizeForMatch(title) + "|" + normalizeForMatch(artist));

        synchronized (LRU_CACHE) {
            CacheEntry cached = LRU_CACHE.get(cacheKey);
            if (cached != null) {
                JSObject hit = new JSObject();
                hit.put("ok", true);
                hit.put("found", cached.found);
                if (cached.found) {
                    hit.put("url", cached.url);
                    hit.put("source", cached.source);
                    hit.put("isHls", cached.isHls);
                }
                call.resolve(hit);
                return;
            }
        }

        IO_EXECUTOR.execute(() -> {
            CacheEntry entry = searchTidal(title, artist, album);
            if (entry == null) {
                entry = searchAppleMusic(title, artist, album);
            }
            if (entry == null) {
                entry = new CacheEntry(false, "", "", false);
            }
            synchronized (LRU_CACHE) {
                LRU_CACHE.put(cacheKey, entry);
            }

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("found", entry.found);
            if (entry.found) {
                ret.put("url", entry.url);
                ret.put("source", entry.source);
                ret.put("isHls", entry.isHls);
            }
            call.resolve(ret);
        });
    }
}
