package com.soundify.app.media;

import android.content.Context;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Resolves looping animated album/track & artist artwork (Canvas / Motion Artwork)
 * from public Tidal Video Cover and Apple Music Editorial Video endpoints.
 *
 * Assembles Apple Music CMAF HLS streams (init + media segments) into cached local
 * `.mp4` files served over a loopback HTTP server (127.0.0.1) with Byte-Range
 * support so Android WebView `<video>` plays hardware-decoded H.264 reliably.
 */
@CapacitorPlugin(name = "MotionArtwork")
public class MotionArtworkPlugin extends Plugin {

    private static final String TIDAL_SEARCH_URL = "https://api.tidal.com/v1/search";
    private static final String[] TIDAL_TOKENS = new String[] {
        "vNVdglQOjFJJGG2U",
        "CzET4vdadNUFQ5JU"
    };
    private static final String APPLE_WEB_PLAYER = "https://music.apple.com/us/browse";
    private static final String APPLE_AMP_URL = "https://amp-api.music.apple.com/v1/catalog";
    private static final String CANVAS_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private static final long TOKEN_RETRY_BACKOFF_MS = 30L * 60L * 1000L;
    private static final int CACHE_CAPACITY = 64;
    private static final int ARTIST_CACHE_CAPACITY = 32;
    private static final int MAX_ASSEMBLE_SEGMENTS = 12;
    private static final int MAX_ASSEMBLE_BYTES = 8 * 1024 * 1024;
    private static final int MAX_CACHED_MP4_FILES = 30;
    private static final ExecutorService IO_EXECUTOR = Executors.newCachedThreadPool();

    private static final Pattern NOISE_PATTERN = Pattern.compile(
        "\\((?:from|official|lyrical?|video|audio|live|explicit|clean|visualizer|music\\s+video|feat\\.?|ft\\.?)[^)]*\\)|\\[[^]]*\\]|\\b(?:official\\s+(?:video|audio|music\\s+video)|lyrical?|visualizer|explicit|clean|full\\s+song|4k\\s+video|hd\\s+video)\\b",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern APPLE_SCRIPT_PATTERN = Pattern.compile("/assets/index(?:-legacy)?[~-][A-Za-z0-9_-]+\\.js");
    private static final Pattern JWT_PATTERN = Pattern.compile("ey[A-Za-z0-9_-]+\\.ey[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+");
    private static final Pattern JWT_EXP_PATTERN = Pattern.compile("\"exp\"\\s*:\\s*(\\d+)");
    private static final Pattern HLS_RES_PATTERN = Pattern.compile("RESOLUTION=(\\d+)x(\\d+)");
    private static final Pattern HLS_MAP_URI_PATTERN = Pattern.compile("#EXT-X-MAP:[^\\n]*URI=\"([^\"]+)\"");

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

    private static final Map<String, CacheEntry> ARTIST_LRU_CACHE = new LinkedHashMap<String, CacheEntry>(ARTIST_CACHE_CAPACITY, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, CacheEntry> eldest) {
            return size() > ARTIST_CACHE_CAPACITY;
        }
    };

    private static volatile String cachedAppleToken = null;
    private static volatile long appleTokenExpiresAtMs = 0L;
    private static volatile long appleRetryAfterMs = 0L;
    private static final Set<String> rejectedAppleTokens = new HashSet<>();

    /**
     * Minimal localhost-only HTTP/1.1 Range server for cached `.mp4` animated artwork files.
     */
    private static final class MotionLoopbackServer {
        private static ServerSocket serverSocket;
        private static int serverPort = -1;
        private static File rootDir;
        private static final ExecutorService CLIENT_EXEC = Executors.newCachedThreadPool();

        static synchronized int ensureStarted(File cacheDir) throws Exception {
            rootDir = cacheDir;
            if (serverSocket != null && !serverSocket.isClosed() && serverPort > 0) {
                return serverPort;
            }
            serverSocket = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
            serverPort = serverSocket.getLocalPort();
            Thread acceptThread = new Thread(() -> {
                while (serverSocket != null && !serverSocket.isClosed()) {
                    try {
                        final Socket client = serverSocket.accept();
                        CLIENT_EXEC.execute(() -> handleClient(client));
                    } catch (Throwable ignored) {
                        if (serverSocket == null || serverSocket.isClosed()) break;
                    }
                }
            }, "SoundifyMotionLoopback");
            acceptThread.setDaemon(true);
            acceptThread.start();
            return serverPort;
        }

        private static void handleClient(Socket client) {
            try (Socket s = client) {
                s.setSoTimeout(8000);
                InputStream in = s.getInputStream();
                OutputStream out = new BufferedOutputStream(s.getOutputStream());

                ByteArrayOutputStream reqBuf = new ByteArrayOutputStream();
                byte[] b = new byte[2048];
                int total = 0;
                while (total < 8192) {
                    int n = in.read(b);
                    if (n <= 0) break;
                    reqBuf.write(b, 0, n);
                    total += n;
                    String partial = reqBuf.toString(StandardCharsets.ISO_8859_1.name());
                    if (partial.contains("\r\n\r\n")) break;
                }
                String reqStr = reqBuf.toString(StandardCharsets.ISO_8859_1.name());
                String[] lines = reqStr.split("\r\n");
                if (lines.length == 0) return;

                String[] reqLine = lines[0].split(" ");
                if (reqLine.length < 2) return;
                String method = reqLine[0].toUpperCase(Locale.US);
                String rawPath = reqLine[1];
                int qIdx = rawPath.indexOf('?');
                if (qIdx >= 0) rawPath = rawPath.substring(0, qIdx);
                if (rawPath.startsWith("/")) rawPath = rawPath.substring(1);

                if (rawPath.isEmpty() || rawPath.contains("..") || rawPath.contains("/") || rawPath.contains("\\") || rootDir == null) {
                    writeSimpleResponse(out, "404 Not Found", 0);
                    return;
                }

                File target = new File(rootDir, rawPath);
                if (!target.exists() || !target.isFile() || !target.getCanonicalPath().startsWith(rootDir.getCanonicalPath())) {
                    writeSimpleResponse(out, "404 Not Found", 0);
                    return;
                }

                long fileLen = target.length();
                String rangeHdr = null;
                for (int i = 1; i < lines.length; i++) {
                    int colon = lines[i].indexOf(':');
                    if (colon > 0 && "range".equalsIgnoreCase(lines[i].substring(0, colon).trim())) {
                        rangeHdr = lines[i].substring(colon + 1).trim();
                        break;
                    }
                }

                long start = 0L;
                long end = fileLen - 1L;
                boolean isPartial = false;
                if (rangeHdr != null && rangeHdr.startsWith("bytes=")) {
                    String spec = rangeHdr.substring(6).trim();
                    int comma = spec.indexOf(',');
                    if (comma > 0) spec = spec.substring(0, comma).trim();
                    int dash = spec.indexOf('-');
                    if (dash >= 0) {
                        String sPart = spec.substring(0, dash).trim();
                        String ePart = spec.substring(dash + 1).trim();
                        try {
                            if (!sPart.isEmpty()) {
                                start = Math.max(0L, Long.parseLong(sPart));
                                end = ePart.isEmpty() ? (fileLen - 1L) : Math.min(fileLen - 1L, Long.parseLong(ePart));
                            } else if (!ePart.isEmpty()) {
                                long suffix = Long.parseLong(ePart);
                                start = Math.max(0L, fileLen - suffix);
                                end = fileLen - 1L;
                            }
                            isPartial = start <= end && start < fileLen;
                        } catch (NumberFormatException ignored) {}
                    }
                }

                if (start >= fileLen || start > end) {
                    String hdr = "HTTP/1.1 416 Range Not Satisfiable\r\n"
                        + "Content-Range: bytes */" + fileLen + "\r\n"
                        + "Connection: close\r\n\r\n";
                    out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
                    out.flush();
                    return;
                }

                long contentLen = end - start + 1L;
                StringBuilder hdr = new StringBuilder();
                hdr.append(isPartial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
                hdr.append("Content-Type: video/mp4\r\n");
                hdr.append("Accept-Ranges: bytes\r\n");
                hdr.append("Access-Control-Allow-Origin: *\r\n");
                hdr.append("Cache-Control: public, max-age=3600\r\n");
                hdr.append("Content-Length: ").append(contentLen).append("\r\n");
                if (isPartial) {
                    hdr.append("Content-Range: bytes ").append(start).append("-").append(end).append("/").append(fileLen).append("\r\n");
                }
                hdr.append("Connection: close\r\n\r\n");
                out.write(hdr.toString().getBytes(StandardCharsets.ISO_8859_1));

                if (!"HEAD".equals(method)) {
                    try (RandomAccessFile raf = new RandomAccessFile(target, "r")) {
                        raf.seek(start);
                        byte[] buf = new byte[32 * 1024];
                        long rem = contentLen;
                        while (rem > 0) {
                            int r = raf.read(buf, 0, (int) Math.min(buf.length, rem));
                            if (r <= 0) break;
                            out.write(buf, 0, r);
                            rem -= r;
                        }
                    }
                }
                out.flush();
            } catch (Throwable ignored) {}
        }

        private static void writeSimpleResponse(OutputStream out, String status, long len) throws Exception {
            String hdr = "HTTP/1.1 " + status + "\r\nContent-Length: " + len + "\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
        }
    }

    private static String stripLeadingArtist(String title, String artist) {
        if (title == null) return "";
        String t = title.trim();
        if (artist == null || artist.trim().isEmpty()) return t;
        Matcher sep = Pattern.compile("^([^\\-–—]{2,60})\\s*[\\-–—]\\s+(.+)$").matcher(t);
        if (sep.matches()) {
            String prefix = sep.group(1).trim();
            String rest = sep.group(2).trim();
            List<String> wantArtists = splitArtists(artist);
            List<String> prefixArtists = splitArtists(prefix);
            if (!rest.isEmpty() && !prefixArtists.isEmpty()) {
                for (String pa : prefixArtists) {
                    for (String wa : wantArtists) {
                        if (pa.equals(wa) || (wa.length() >= 4 && (pa.contains(wa) || wa.contains(pa)))) {
                            return rest;
                        }
                    }
                }
            }
        }
        return t;
    }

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
        if (w.equals(g)) return true;
        return w.length() >= 4 && g.length() >= 4 && (g.startsWith(w + " ") || w.startsWith(g + " "));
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

    private static int downloadUrlIntoStream(String urlStr, OutputStream out, int maxBytes) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(3500);
            conn.setReadTimeout(5000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", CANVAS_UA);
            conn.setRequestProperty("Accept", "*/*");
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                return -1;
            }
            int written = 0;
            try (InputStream is = new BufferedInputStream(conn.getInputStream())) {
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = is.read(buf)) > 0) {
                    if (written + n > maxBytes) {
                        return -1;
                    }
                    out.write(buf, 0, n);
                    written += n;
                }
            }
            return written;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String md5Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("MD5");
            byte[] dig = md.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(dig.length * 2);
            for (byte b : dig) {
                sb.append(String.format(Locale.US, "%02x", b & 0xff));
            }
            return sb.toString();
        } catch (Throwable ignored) {
            return String.valueOf(Math.abs(input.hashCode()));
        }
    }

    private static void pruneCacheDir(File dir) {
        File[] files = dir.listFiles((d, name) -> name.endsWith(".mp4"));
        if (files == null || files.length <= MAX_CACHED_MP4_FILES) return;
        Arrays.sort(files, Comparator.comparingLong(File::lastModified));
        int toDelete = files.length - MAX_CACHED_MP4_FILES;
        for (int i = 0; i < toDelete; i++) {
            //noinspection ResultOfMethodCallIgnored
            files[i].delete();
        }
    }

    private static CacheEntry searchTidal(String title, String artist, boolean[] anyProviderResponded) {
        String q = (artist + " " + title).trim();
        for (String token : TIDAL_TOKENS) {
            try {
                String url = TIDAL_SEARCH_URL
                    + "?query=" + URLEncoder.encode(q, "UTF-8")
                    + "&limit=8&types=TRACKS,ALBUMS&countryCode=US";

                Map<String, String> headers = new HashMap<>();
                headers.put("X-Tidal-Token", token);
                headers.put("User-Agent", CANVAS_UA);

                String body = httpGet(url, headers, 3500, 4500);
                if (body == null || body.isEmpty()) continue;
                anyProviderResponded[0] = true;

                JSONObject root = new JSONObject(body);
                JSONObject tracksObj = root.optJSONObject("tracks");
                JSONArray items = tracksObj != null ? tracksObj.optJSONArray("items") : null;
                if (items != null) {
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
                }

                JSONObject albumsObj = root.optJSONObject("albums");
                JSONArray albItems = albumsObj != null ? albumsObj.optJSONArray("items") : null;
                if (albItems != null) {
                    for (int i = 0; i < albItems.length(); i++) {
                        JSONObject alb = albItems.optJSONObject(i);
                        if (alb == null) continue;
                        String albTitle = alb.optString("title", "");
                        if (!isTitleMatch(title, albTitle)) continue;
                        List<String> gotArtists = new ArrayList<>();
                        JSONArray artistsArr = alb.optJSONArray("artists");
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
                        String videoCover = alb.optString("videoCover", "").trim();
                        if (videoCover.isEmpty()) continue;
                        String[] parts = videoCover.split("-");
                        if (parts.length != 5) continue;
                        String videoUrl = "https://resources.tidal.com/videos/"
                            + String.join("/", parts)
                            + "/1280x1280.mp4";
                        return new CacheEntry(true, videoUrl, "tidal", false);
                    }
                }
                return null;
            } catch (Throwable ignored) {}
        }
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

    private static String extractEditorialVideoUrl(JSONObject editorialVideo, String[] preferredKeys) {
        if (editorialVideo == null) return null;
        for (String key : preferredKeys) {
            JSONObject slot = editorialVideo.optJSONObject(key);
            if (slot == null) continue;
            String video = slot.optString("video", "").trim();
            if (!video.isEmpty() && video.startsWith("http")) {
                return video;
            }
        }
        return null;
    }

    private static String assembleAppleHlsToLocalMp4(Context ctx, String m3u8Url) {
        if (ctx == null || m3u8Url == null || m3u8Url.trim().isEmpty()) return null;
        String cleanUrl = m3u8Url.trim();
        if (!cleanUrl.toLowerCase(Locale.ROOT).contains(".m3u8")) {
            return cleanUrl.toLowerCase(Locale.ROOT).contains(".mp4") ? cleanUrl : null;
        }

        try {
            File motionDir = new File(ctx.getCacheDir(), "motion_art");
            if (!motionDir.exists() && !motionDir.mkdirs()) {
                return null;
            }
            int port = MotionLoopbackServer.ensureStarted(motionDir);

            String hashName = md5Hex(cleanUrl) + ".mp4";
            File cachedFile = new File(motionDir, hashName);
            if (cachedFile.exists() && cachedFile.length() > 16_384L) {
                return "http://127.0.0.1:" + port + "/" + cachedFile.getName();
            }

            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", CANVAS_UA);
            String master = httpGet(cleanUrl, headers, 3500, 4500);
            if (master == null || master.isEmpty()) return null;

            String[] masterLines = master.split("\\r?\\n");
            String bestAvcUnder1080 = null;
            int bestAvcUnder1080Width = -1;
            String bestAvcAny = null;
            String firstNonHevc = null;
            String firstAny = null;

            for (int i = 0; i < masterLines.length; i++) {
                String line = masterLines[i].trim();
                if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
                String uri = null;
                for (int j = i + 1; j < masterLines.length; j++) {
                    String cand = masterLines[j].trim();
                    if (cand.isEmpty() || cand.startsWith("#")) continue;
                    uri = cand;
                    i = j;
                    break;
                }
                if (uri == null) continue;

                String lowerInf = line.toLowerCase(Locale.ROOT);
                boolean isAvc = lowerInf.contains("avc1");
                boolean isHevc = lowerInf.contains("hvc1") || lowerInf.contains("hev1");
                int width = 0;
                Matcher rm = HLS_RES_PATTERN.matcher(line);
                if (rm.find()) {
                    try {
                        width = Integer.parseInt(rm.group(1));
                    } catch (Throwable ignored) {}
                }

                if (firstAny == null) firstAny = uri;
                if (!isHevc && firstNonHevc == null) firstNonHevc = uri;
                if (isAvc) {
                    if (bestAvcAny == null) bestAvcAny = uri;
                    if (width > 0 && width <= 1080 && width >= bestAvcUnder1080Width) {
                        bestAvcUnder1080Width = width;
                        bestAvcUnder1080 = uri;
                    }
                }
            }

            String chosenVariant = bestAvcUnder1080 != null ? bestAvcUnder1080
                : (bestAvcAny != null ? bestAvcAny
                : (firstNonHevc != null ? firstNonHevc : firstAny));

            String variantUrl = cleanUrl;
            String variantBody = master;
            if (chosenVariant != null) {
                variantUrl = new URL(new URL(cleanUrl), chosenVariant).toString();
                variantBody = httpGet(variantUrl, headers, 3500, 4500);
            }
            if (variantBody == null || variantBody.isEmpty()) return null;

            String initUrl = null;
            Matcher mapM = HLS_MAP_URI_PATTERN.matcher(variantBody);
            if (mapM.find()) {
                String rawInit = mapM.group(1);
                if (rawInit != null && !rawInit.trim().isEmpty()) {
                    initUrl = new URL(new URL(variantUrl), rawInit.trim()).toString();
                }
            }

            LinkedHashSet<String> uniqueMediaUrls = new LinkedHashSet<>();
            String[] varLines = variantBody.split("\\r?\\n");
            for (String rawLine : varLines) {
                String line = rawLine.trim();
                if (line.isEmpty() || line.startsWith("#")) continue;
                String lower = line.toLowerCase(Locale.ROOT);
                if (lower.contains(".m4s") || lower.contains(".mp4") || lower.contains(".m4v") || lower.contains(".ts")) {
                    String segUrl = new URL(new URL(variantUrl), line).toString();
                    uniqueMediaUrls.add(segUrl);
                    if (uniqueMediaUrls.size() >= MAX_ASSEMBLE_SEGMENTS) break;
                }
            }

            if (uniqueMediaUrls.isEmpty()) {
                return null;
            }

            List<String> downloadList = new ArrayList<>();
            if (initUrl != null && !uniqueMediaUrls.contains(initUrl)) {
                downloadList.add(initUrl);
            }
            downloadList.addAll(uniqueMediaUrls);

            File tmpFile = new File(motionDir, hashName + ".tmp");
            long totalBytes = 0L;
            boolean ok = true;
            try (OutputStream fos = new BufferedOutputStream(new FileOutputStream(tmpFile))) {
                for (String u : downloadList) {
                    int remBudget = MAX_ASSEMBLE_BYTES - (int) totalBytes;
                    if (remBudget <= 0) break;
                    int written = downloadUrlIntoStream(u, fos, remBudget);
                    if (written <= 0) {
                        ok = false;
                        break;
                    }
                    totalBytes += written;
                }
                fos.flush();
            }

            if (!ok || totalBytes <= 16_384L) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
                return null;
            }
            if (cachedFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                cachedFile.delete();
            }
            if (!tmpFile.renameTo(cachedFile)) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
                return null;
            }
            pruneCacheDir(motionDir);
            return "http://127.0.0.1:" + port + "/" + cachedFile.getName();
        } catch (Throwable ignored) {}
        return null;
    }

    private static CacheEntry searchAppleMusic(Context ctx, String title, String artist, boolean[] anyProviderResponded) {
        String bearer = getAppleWebToken();
        if (bearer == null || bearer.isEmpty()) return null;

        try {
            String term = title.toLowerCase(Locale.ROOT).contains(artist.toLowerCase(Locale.ROOT))
                ? title
                : (artist + " " + title);

            String url = APPLE_AMP_URL + "/us/search"
                + "?term=" + URLEncoder.encode(term.trim(), "UTF-8")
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
            anyProviderResponded[0] = true;

            String[] trackVideoKeys = new String[] { "motionDetailSquare", "motionSquareVideo1x1", "motionDetailTall" };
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

                String videoUrl = extractEditorialVideoUrl(attrs.optJSONObject("editorialVideo"), trackVideoKeys);
                if (videoUrl == null) {
                    JSONObject rels = song.optJSONObject("relationships");
                    JSONObject relAlbums = rels != null ? rels.optJSONObject("albums") : null;
                    JSONArray albData = relAlbums != null ? relAlbums.optJSONArray("data") : null;
                    JSONObject firstAlbum = (albData != null && albData.length() > 0) ? albData.optJSONObject(0) : null;
                    JSONObject albAttrs = firstAlbum != null ? firstAlbum.optJSONObject("attributes") : null;
                    videoUrl = extractEditorialVideoUrl(albAttrs != null ? albAttrs.optJSONObject("editorialVideo") : null, trackVideoKeys);
                }
                if (videoUrl != null) {
                    String localMp4Url = assembleAppleHlsToLocalMp4(ctx, videoUrl);
                    if (localMp4Url != null) {
                        return new CacheEntry(true, localMp4Url, "apple", false);
                    }
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static CacheEntry searchAppleMusicArtist(Context ctx, String artist, boolean[] anyProviderResponded) {
        String bearer = getAppleWebToken();
        if (bearer == null || bearer.isEmpty()) return null;

        try {
            String url = APPLE_AMP_URL + "/us/search"
                + "?term=" + URLEncoder.encode(artist.trim(), "UTF-8")
                + "&types=artists&limit=5&extend=editorialVideo";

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
            anyProviderResponded[0] = true;

            String[] artistVideoKeys = new String[] {
                "motionArtistWide16x9",
                "motionArtistSquare1x1",
                "motionArtistFullscreen16x9",
                "motionDetailTall",
                "motionDetailSquare",
                "motionSquareVideo1x1"
            };

            JSONObject root = new JSONObject(body);
            JSONObject results = root.optJSONObject("results");
            JSONObject artistsObj = results != null ? results.optJSONObject("artists") : null;
            JSONArray data = artistsObj != null ? artistsObj.optJSONArray("data") : null;
            if (data == null) return null;

            for (int i = 0; i < data.length(); i++) {
                JSONObject item = data.optJSONObject(i);
                if (item == null) continue;
                JSONObject attrs = item.optJSONObject("attributes");
                if (attrs == null) continue;
                String gotName = attrs.optString("name", "");
                if (!isArtistMatch(artist, splitArtists(gotName))) continue;

                String videoUrl = extractEditorialVideoUrl(attrs.optJSONObject("editorialVideo"), artistVideoKeys);
                if (videoUrl != null) {
                    String localMp4Url = assembleAppleHlsToLocalMp4(ctx, videoUrl);
                    if (localMp4Url != null) {
                        return new CacheEntry(true, localMp4Url, "apple", false);
                    }
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    @PluginMethod
    public void lookup(PluginCall call) {
        final String rawTitle = call.getString("title", "");
        final String rawArtist = call.getString("artist", "");
        final String trackId = call.getString("trackId", "");

        final String artist = cleanQueryNoise(rawArtist);
        final String title = cleanQueryNoise(stripLeadingArtist(rawTitle, artist));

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

        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        IO_EXECUTOR.execute(() -> {
            boolean[] anyProviderResponded = new boolean[] { false };
            CacheEntry entry = searchTidal(title, artist, anyProviderResponded);
            if (entry == null) {
                entry = searchAppleMusic(appCtx, title, artist, anyProviderResponded);
            }
            if (entry != null) {
                synchronized (LRU_CACHE) {
                    LRU_CACHE.put(cacheKey, entry);
                }
            } else {
                entry = new CacheEntry(false, "", "", false);
                if (anyProviderResponded[0]) {
                    synchronized (LRU_CACHE) {
                        LRU_CACHE.put(cacheKey, entry);
                    }
                }
            }

            JSObject ret = new JSObject();
            ret.put("ok", anyProviderResponded[0] || entry.found);
            ret.put("found", entry.found);
            if (entry.found) {
                ret.put("url", entry.url);
                ret.put("source", entry.source);
                ret.put("isHls", entry.isHls);
            }
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void lookupArtist(PluginCall call) {
        final String rawArtist = call.getString("artist", "");
        final String artist = cleanQueryNoise(rawArtist);
        if (artist.isEmpty()
            || artist.equalsIgnoreCase("youtube")
            || artist.equalsIgnoreCase("soundcloud")
            || artist.equalsIgnoreCase("unknown artist")) {
            JSObject miss = new JSObject();
            miss.put("ok", true);
            miss.put("found", false);
            call.resolve(miss);
            return;
        }

        final String cacheKey = normalizeForMatch(artist);
        synchronized (ARTIST_LRU_CACHE) {
            CacheEntry cached = ARTIST_LRU_CACHE.get(cacheKey);
            if (cached != null) {
                JSObject hit = new JSObject();
                hit.put("ok", true);
                hit.put("found", cached.found);
                if (cached.found) {
                    hit.put("url", cached.url);
                    hit.put("source", cached.source);
                }
                call.resolve(hit);
                return;
            }
        }

        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        IO_EXECUTOR.execute(() -> {
            boolean[] anyProviderResponded = new boolean[] { false };
            CacheEntry entry = searchAppleMusicArtist(appCtx, artist, anyProviderResponded);
            if (entry != null) {
                synchronized (ARTIST_LRU_CACHE) {
                    ARTIST_LRU_CACHE.put(cacheKey, entry);
                }
            } else {
                entry = new CacheEntry(false, "", "", false);
                if (anyProviderResponded[0]) {
                    synchronized (ARTIST_LRU_CACHE) {
                        ARTIST_LRU_CACHE.put(cacheKey, entry);
                    }
                }
            }

            JSObject ret = new JSObject();
            ret.put("ok", anyProviderResponded[0] || entry.found);
            ret.put("found", entry.found);
            if (entry.found) {
                ret.put("url", entry.url);
                ret.put("source", entry.source);
            }
            call.resolve(ret);
        });
    }
}
