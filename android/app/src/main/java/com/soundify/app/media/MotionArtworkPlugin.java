package com.soundify.app.media;

import android.content.Context;
import android.content.SharedPreferences;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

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
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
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
 * Resolves looping animated album/track & artist artwork (Motion Canvas)
 * from Apple Music Editorial Video, Community Canvas index, and Apple Music
 * artist editorial pages.
 *
 * Resolves Apple Music CMAF HLS streams to single-file AVC MP4 URLs when available
 * or assembles segmented streams into cached local `.mp4` files served over a
 * loopback HTTP server (127.0.0.1) with Byte-Range support.
 */
@CapacitorPlugin(name = "MotionArtwork")
public class MotionArtworkPlugin extends Plugin {

    private static final String APPLE_WEB_BROWSE = "https://music.apple.com/us/browse";
    private static final String APPLE_WEB_NEW = "https://music.apple.com/us/new";
    private static final String APPLE_AMP_URL = "https://amp-api.music.apple.com/v1/catalog";
    private static final String TIDAL_SEARCH_URL = "https://api.tidal.com/v1/search";
    private static final String TIDAL_EMBED_TOKEN = "vNVdglQOjFJJGG2U";
    private static final String DEEZER_API_URL = "https://api.deezer.com";
    private static final String COMMUNITY_MANIFEST_URL = "https://vivimusicanvas.mkmdevilmi.workers.dev/canvas.json";
    private static final String ITUNES_SEARCH_URL = "https://itunes.apple.com/search";
    private static final String DEEZER_BLANK_ARTIST_HASH = "d41d8cd98f00b204e9800998ecf8427e";
    private static final String CANVAS_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private static final long TOKEN_RETRY_BACKOFF_MS = 8_000L;
    private static final long COMMUNITY_TTL_MS = 30L * 60L * 1000L;
    private static final long COMMUNITY_FAIL_RETRY_MS = 60_000L;
    private static final int MIN_APPLE_SCORE = 20;
    private static final int CACHE_CAPACITY = 64;
    private static final int ARTIST_CACHE_CAPACITY = 32;
    private static final int ARTIST_PROFILE_CACHE_CAPACITY = 32;
    private static final int MAX_ASSEMBLE_SEGMENTS = 12;
    private static final int MAX_ASSEMBLE_BYTES = 8 * 1024 * 1024;
    private static final int MAX_CACHED_MP4_FILES = 30;
    private static final long NEGATIVE_CACHE_TTL_MS = 90_000L;
    private static final Pattern DASH_SPLIT_PATTERN = Pattern.compile("^([^\\-\\u2013\\u2014]{2,60})\\s*[\\-\\u2013\\u2014]\\s+(.+)$");
    private static final String APPLE_JWT_PREFS = "soundify_apple_motion";
    private static final String APPLE_PREF_JWT = "apple_jwt";
    private static final String APPLE_PREF_EXP = "apple_jwt_exp";
    private static final ExecutorService IO_EXECUTOR = Executors.newFixedThreadPool(14);
    private static final ExecutorService COVER_BATCH_EXECUTOR = Executors.newFixedThreadPool(12);

    private static final Pattern APPLE_ALBUM_ID_PATTERN = Pattern.compile("/album/(?:[^/]+/)?(\\d+)");
    private static final Pattern ARTIST_SUFFIX_PATTERN = Pattern.compile(
        "(?:\\s*-\\s*topic|\\s*vevo|\\s+official(?:\\s+channel)?)\\s*$",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern NOISE_PATTERN = Pattern.compile(
        "\\((?:from|official|lyrics?|lyrical?|video|audio|audio\\s*only|hd|hq|4k|320\\s*kbps|prod\\.?\\s+by|live|explicit|clean|visualizer|music\\s+video|feat\\.?|ft\\.?|with)\\s*[^)]*\\)|\\[[^]]*\\]|\\b(?:official\\s+(?:video|audio|lyric\\s+video|music\\s+video)|lyrics?|lyrical?|visualizer|explicit|clean|audio\\s*only|full\\s+song|4k\\s+video|hd\\s+video)\\b",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern APPLE_SCRIPT_PATTERN = Pattern.compile("/assets/index(?:-legacy)?[~-][A-Za-z0-9_-]+\\.js");
    private static final Pattern JWT_PATTERN = Pattern.compile("ey[A-Za-z0-9_-]+\\.ey[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+");
    private static final Pattern JWT_EXP_PATTERN = Pattern.compile("\"exp\"\\s*:\\s*(\\d+)");
    private static final Pattern HLS_RES_PATTERN = Pattern.compile("RESOLUTION=(\\d+)x(\\d+)");
    private static final Pattern HLS_BW_PATTERN = Pattern.compile("(?:AVERAGE-)?BANDWIDTH=(\\d+)");
    private static final Pattern HLS_MAP_URI_PATTERN = Pattern.compile("#EXT-X-MAP:[^\\n]*URI=\"([^\"]+)\"");
    private static final Pattern HLS_MAP_BYTERANGE_PATTERN = Pattern.compile("#EXT-X-MAP:[^\\n]*BYTERANGE=\"(\\d+)(?:@(\\d+))?\"");
    private static final Pattern HLS_BYTERANGE_PATTERN = Pattern.compile("#EXT-X-BYTERANGE:(\\d+)(?:@(\\d+))?");
    private static final Pattern ARTIST_VIDEO_REGEX = Pattern.compile(
        "(?:motionArtistSquare1x1|motionArtistWide16x9|motionArtistFullscreen16x9).{0,600}?(https://[^\"\\\\\\s]+\\.m3u8)",
        Pattern.DOTALL
    );
    private static final Pattern STRICT_EDITION_PATTERN = Pattern.compile(
        "\\b(?:remix|rmx|cover|slowed|sped\\s*up|nightcore|8d|instrumental|karaoke|acoustic|live|concert|mashup|bootleg|rework|vip|lo-?fi|unplugged|acapella)\\b|ریمیکس|رمیکس|کاور|اکوستیک|کارائوکه|اجرای\\s*زنده",
        Pattern.CASE_INSENSITIVE
    );

    private static final String[] EDITION_WORDS = new String[] {
        "deluxe", "expanded", "remastered", "remix", "version", "edit", "mix", "bonus"
    };
    private static final String[] COMPILATION_MARKERS = new String[] {
        "playlist", "set list", "essentials", "dj mix", "mixed",
        "apple music", "today's hits", "session"
    };
    private static final String[] TRACK_VIDEO_KEYS = new String[] {
        "motionDetailSquare", "motionSquareVideo1x1", "motionDetailRaw", "motionDetailTall", "motionTallVideo3x4"
    };
    private static final String[] TRACK_PORTRAIT_KEYS = new String[] {
        "motionDetailTall", "motionTallVideo3x4", "motionDetailSquare", "motionSquareVideo1x1"
    };
    private static final String[] ARTIST_VIDEO_KEYS = new String[] {
        "motionArtistSquare1x1",
        "motionArtistWide16x9",
        "motionArtistFullscreen16x9",
        "motionDetailTall",
        "motionDetailSquare",
        "motionSquareVideo1x1"
    };

    private static final class CacheEntry {
        final boolean found;
        final String url;
        final String fallbackUrl;
        final String portraitUrl;
        final String source;
        final boolean isHls;
        final boolean withAlbum;
        final long cachedAtMs;

        CacheEntry(boolean found, String url, String source, boolean isHls, boolean withAlbum) {
            this(found, url, "", "", source, isHls, withAlbum);
        }

        CacheEntry(
            boolean found,
            String url,
            String fallbackUrl,
            String portraitUrl,
            String source,
            boolean isHls,
            boolean withAlbum
        ) {
            this.found = found;
            this.url = url != null ? url : "";
            this.fallbackUrl = fallbackUrl != null ? fallbackUrl : "";
            this.portraitUrl = portraitUrl != null ? portraitUrl : "";
            this.source = source != null ? source : "";
            this.isHls = isHls;
            this.withAlbum = withAlbum;
            this.cachedAtMs = System.currentTimeMillis();
        }
    }

    private static final class CommunityEntry {
        final String song;
        final String artist;
        final String album;
        final String url;
        final String songNorm;
        final String artistNorm;
        final String albumNorm;

        CommunityEntry(String song, String artist, String album, String url) {
            this.song = song;
            this.artist = artist;
            this.album = album;
            this.url = url;
            this.songNorm = normalizeForMatch(song);
            this.artistNorm = normalizeForMatch(cleanArtistName(artist));
            this.albumNorm = normalizeForMatch(album);
        }
    }

    private static final Map<String, CacheEntry> LRU_CACHE = new LinkedHashMap<String, CacheEntry>(CACHE_CAPACITY, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, CacheEntry> eldest) {
            return size() > CACHE_CAPACITY;
        }
    };

    private static final Map<String, CacheEntry> NORMALIZED_HIT_CACHE = new LinkedHashMap<String, CacheEntry>(CACHE_CAPACITY, 0.75f, true) {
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

    private static final class ArtistProfileCacheEntry {
        final String artistName;
        final String heroImageUrl;
        final long fans;
        final String source;
        final JSONArray albums;
        final JSONArray playlists;
        final JSONArray tracks;

        ArtistProfileCacheEntry(
            String artistName,
            String heroImageUrl,
            long fans,
            String source,
            JSONArray albums,
            JSONArray playlists,
            JSONArray tracks
        ) {
            this.artistName = artistName != null ? artistName : "";
            this.heroImageUrl = heroImageUrl != null ? heroImageUrl : "";
            this.fans = fans;
            this.source = source != null ? source : "";
            this.albums = albums != null ? albums : new JSONArray();
            this.playlists = playlists != null ? playlists : new JSONArray();
            this.tracks = tracks != null ? tracks : new JSONArray();
        }
    }

    private static final Map<String, ArtistProfileCacheEntry> ARTIST_PROFILE_LRU_CACHE =
        new LinkedHashMap<String, ArtistProfileCacheEntry>(ARTIST_PROFILE_CACHE_CAPACITY, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, ArtistProfileCacheEntry> eldest) {
                return size() > ARTIST_PROFILE_CACHE_CAPACITY;
            }
        };

    private static final int TRACK_COVER_CACHE_CAPACITY = 256;
    private static final Map<String, String> TRACK_COVER_LRU_CACHE =
        new LinkedHashMap<String, String>(TRACK_COVER_CACHE_CAPACITY, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, String> eldest) {
                return size() > TRACK_COVER_CACHE_CAPACITY;
            }
        };

    private static volatile String cachedAppleToken = null;
    private static volatile long appleTokenExpiresAtMs = 0L;
    private static volatile long appleRetryAfterMs = 0L;
    private static volatile long tidalRetryAfterMs = 0L;
    private static final Set<String> rejectedAppleTokens = new HashSet<>();

    private static volatile List<CommunityEntry> communityEntries = Collections.emptyList();
    private static volatile long communityNextFetchAtMs = 0L;

    /**
     * Minimal localhost-only HTTP/1.1 Range server for cached `.mp4` animated artwork files.
     */
    private static final class MotionLoopbackServer {
        private static ServerSocket serverSocket;
        private static int serverPort = -1;
        private static File rootDir;
        private static final ExecutorService CLIENT_EXEC = Executors.newCachedThreadPool();
        private static final String SESSION_TOKEN = generateSessionToken();

        private static String generateSessionToken() {
            byte[] bytes = new byte[32];
            new SecureRandom().nextBytes(bytes);
            StringBuilder sb = new StringBuilder(bytes.length * 2);
            for (byte b : bytes) {
                sb.append(String.format(Locale.US, "%02x", b & 0xFF));
            }
            return sb.toString();
        }

        static String getSessionToken() {
            return SESSION_TOKEN;
        }

        private static boolean isValidTokenQuery(String query) {
            if (query == null || query.isEmpty()) return false;
            String supplied = null;
            for (String pair : query.split("&")) {
                if (pair.startsWith("token=")) {
                    supplied = pair.substring("token=".length());
                    break;
                }
            }
            if (supplied == null || supplied.isEmpty()) return false;
            try {
                supplied = URLDecoder.decode(supplied, StandardCharsets.UTF_8.name());
            } catch (Throwable ignored) {
                return false;
            }
            return MessageDigest.isEqual(
                SESSION_TOKEN.getBytes(StandardCharsets.UTF_8),
                supplied.getBytes(StandardCharsets.UTF_8)
            );
        }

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
                String requestTarget = reqLine[1];
                int qIdx = requestTarget.indexOf('?');
                String rawPath = qIdx >= 0 ? requestTarget.substring(0, qIdx) : requestTarget;
                String query = (qIdx >= 0 && qIdx + 1 < requestTarget.length()) ? requestTarget.substring(qIdx + 1) : "";

                if (!isValidTokenQuery(query)) {
                    writeSimpleResponse(out, "403 Forbidden", 0);
                    return;
                }
                if ("OPTIONS".equals(method)) {
                    String hdr = "HTTP/1.1 204 No Content\r\n"
                        + "Access-Control-Allow-Origin: https://localhost\r\n"
                        + "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n"
                        + "Access-Control-Allow-Headers: Range\r\n"
                        + "Vary: Origin\r\n"
                        + "Content-Length: 0\r\n"
                        + "Connection: close\r\n\r\n";
                    out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
                    out.flush();
                    return;
                }
                if (!"GET".equals(method) && !"HEAD".equals(method)) {
                    writeSimpleResponse(out, "405 Method Not Allowed", 0);
                    return;
                }

                if (rawPath.startsWith("/")) rawPath = rawPath.substring(1);

                if (rawPath.isEmpty() || rawPath.contains("..") || rawPath.contains("/") || rawPath.contains("\\") || rootDir == null) {
                    writeSimpleResponse(out, "404 Not Found", 0);
                    return;
                }

                File target = new File(rootDir, rawPath);
                String rootCanonical = rootDir.getCanonicalPath();
                String rootPrefix = rootCanonical.endsWith(File.separator) ? rootCanonical : (rootCanonical + File.separator);
                if (!target.exists() || !target.isFile() || !target.getCanonicalPath().startsWith(rootPrefix)) {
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
                hdr.append("Access-Control-Allow-Origin: https://localhost\r\n");
                hdr.append("Vary: Origin\r\n");
                hdr.append("X-Content-Type-Options: nosniff\r\n");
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

    private static String cleanArtistName(String rawArtist) {
        if (rawArtist == null) return "";
        String s = ARTIST_SUFFIX_PATTERN.matcher(rawArtist.trim()).replaceAll("").trim();
        return cleanQueryNoise(s);
    }

    private static String stripLeadingArtist(String title, String artist) {
        if (title == null) return "";
        String t = title.trim();
        if (artist == null || artist.trim().isEmpty()) return t;
        Matcher sep = DASH_SPLIT_PATTERN.matcher(t);
        if (sep.matches()) {
            String prefix = sep.group(1).trim();
            String rest = sep.group(2).trim();
            List<String> wantArtists = splitArtists(artist);
            List<String> prefixArtists = splitArtists(prefix);
            if (!rest.isEmpty() && !prefixArtists.isEmpty()) {
                for (String pa : prefixArtists) {
                    for (String wa : wantArtists) {
                        if (artistTokenMatches(wa, pa)) {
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
        String cleaned = cleanQueryNoise(raw)
            .replace('\u200c', ' ')
            .replace('\u064A', '\u06CC')
            .replace('\u0649', '\u06CC')
            .replace('\u0643', '\u06A9')
            .replace('\u0622', '\u0627')
            .replace('\u0623', '\u0627')
            .replace('\u0625', '\u0627')
            .replace('\u0131', 'i')
            .replace('\u0130', 'i')
            .replace('\u015F', 's')
            .replace('\u015E', 's')
            .replace('\u011F', 'g')
            .replace('\u011E', 'g')
            .replace('\u00FC', 'u')
            .replace('\u00DC', 'u')
            .replace('\u00F6', 'o')
            .replace('\u00D6', 'o')
            .replace('\u00E7', 'c')
            .replace('\u00C7', 'c');
        String decomposed = Normalizer.normalize(cleaned, Normalizer.Form.NFD)
            .replaceAll("\\p{InCombiningDiacriticalMarks}+", "");
        String s = decomposed.toLowerCase(Locale.ROOT)
            .replaceAll("[^\\p{L}\\p{Nd}\\s]", " ");
        return s.replaceAll("\\s+", " ").trim();
    }

    private static boolean hasMismatchedStrictEdition(String wantTitle, String gotTitle) {
        if (wantTitle == null || gotTitle == null) return false;
        Matcher mw = STRICT_EDITION_PATTERN.matcher(wantTitle);
        Matcher mg = STRICT_EDITION_PATTERN.matcher(gotTitle);
        Set<String> wantTags = new HashSet<>();
        while (mw.find()) wantTags.add(mw.group().toLowerCase(Locale.ROOT).trim());
        Set<String> gotTags = new HashSet<>();
        while (mg.find()) gotTags.add(mg.group().toLowerCase(Locale.ROOT).trim());
        return !wantTags.equals(gotTags);
    }

    private static boolean isGenericAlbumLabel(String album) {
        String norm = normalizeForMatch(album);
        return norm.isEmpty()
            || norm.equals("single")
            || norm.equals("album")
            || norm.equals("youtube")
            || norm.equals("youtube audio")
            || norm.equals("youtube music")
            || norm.equals("soundcloud")
            || norm.equals("apple music")
            || norm.equals("deezer")
            || norm.equals("spotify")
            || norm.equals("spotify stream")
            || norm.equals("lossless studio")
            || norm.equals("direct studio")
            || norm.equals("direct")
            || norm.equals("downloads")
            || norm.equals("online")
            || norm.equals("unknown")
            || norm.equals("unknown album")
            || norm.equals("دانلودها")
            || norm.equals("صوتی یوتیوب")
            || norm.equals("اسپاتیفای")
            || norm.equals("ساندکلود")
            || norm.equals("دیزر")
            || norm.equals("اپل موزیک")
            || norm.equals("تک اهنگ")
            || norm.equals("تکآهنگ");
    }

    private static boolean matchesStrictCanvasTrack(
        String wantTitle,
        String wantArtist,
        String wantAlbum,
        String gotTitle,
        String gotArtist,
        String gotAlbum
    ) {
        if (gotTitle == null || gotTitle.trim().isEmpty() || wantTitle == null || wantTitle.trim().isEmpty()) {
            return false;
        }
        if (hasMismatchedStrictEdition(wantTitle, gotTitle)) {
            return false;
        }
        String wtNorm = normalizeForMatch(stripLeadingArtist(wantTitle, wantArtist));
        String gtNorm = normalizeForMatch(stripLeadingArtist(gotTitle, wantArtist));
        if (wtNorm.isEmpty() || !wtNorm.equals(gtNorm)) {
            return false;
        }
        if (wantArtist != null && !wantArtist.trim().isEmpty()) {
            if (gotArtist == null || gotArtist.trim().isEmpty()) return false;
            if (!isArtistMatchWithTitleFallback(wantArtist, splitArtists(gotArtist), gotTitle)) {
                return false;
            }
        }
        if (!isGenericAlbumLabel(wantAlbum) && !isGenericAlbumLabel(gotAlbum)) {
            String waRaw = normalizeForMatch(wantAlbum);
            String wa = waRaw.replaceFirst("\\s+(?:single|ep)$", "").trim();
            String ga = normalizeForMatch(gotAlbum).replaceFirst("\\s+(?:single|ep)$", "").trim();
            boolean isSingleLike = wa.equals(wtNorm) || waRaw.endsWith(" single") || waRaw.endsWith(" ep");
            if (!isSingleLike && !wa.isEmpty() && !ga.isEmpty() && !wa.equals(ga) && !ga.startsWith(wa + " deluxe") && !wa.startsWith(ga + " deluxe")) {
                return false;
            }
        }
        return true;
    }

    private static List<String> splitArtists(String rawArtist) {
        List<String> out = new ArrayList<>();
        if (rawArtist == null) return out;
        String[] parts = rawArtist.split("[,&/]|\\bfeat\\.?\\b|\\bft\\.?\\b|\\bwith\\b|\\band\\b|\\s+x\\s+|،");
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

    private static boolean artistTokenMatches(String wantToken, String gotToken) {
        if (wantToken.equals(gotToken)) return true;
        if (wantToken.length() >= 4 && gotToken.length() >= 4
            && (gotToken.contains(wantToken) || wantToken.contains(gotToken))) {
            return true;
        }
        String wCompact = wantToken.replace(" ", "");
        String gCompact = gotToken.replace(" ", "");
        return wCompact.length() >= 5 && wCompact.equals(gCompact);
    }

    private static boolean isArtistMatch(String wantArtist, List<String> gotArtists) {
        return isArtistMatchWithTitleFallback(wantArtist, gotArtists, null);
    }

    private static boolean isArtistMatchWithTitleFallback(String wantArtist, List<String> gotArtists, String hitTitleRaw) {
        List<String> wanted = splitArtists(wantArtist);
        if (wanted.isEmpty() || gotArtists.isEmpty()) return false;

        // Primary wanted artist must appear in credited artists.
        String primary = wanted.get(0);
        boolean primaryMatched = false;
        for (String g : gotArtists) {
            if (artistTokenMatches(primary, g)) {
                primaryMatched = true;
                break;
            }
        }
        if (!primaryMatched) {
            // Check if a different wanted artist matched verbatim (e.g. flipped credits).
            boolean anyExact = false;
            for (String w : wanted) {
                for (String g : gotArtists) {
                    if (g.equals(w)) {
                        anyExact = true;
                        break;
                    }
                }
                if (anyExact) break;
            }
            if (!anyExact) return false;
        }

        if (wanted.size() == 1) return true;
        // Catalog APIs (Deezer / Apple Music) often credit only the primary lead artist on tracks
        // whose Spotify credits list multiple featured collaborators ("CAPE, JXNDRO, Sayfalse").
        if (primaryMatched && gotArtists.size() <= 1) return true;

        String hitTitleNorm = hitTitleRaw != null ? normalizeForMatch(hitTitleRaw) : "";
        for (int i = 0; i < wanted.size(); i++) {
            String w = wanted.get(i);
            boolean matchedCredit = false;
            for (String g : gotArtists) {
                if (artistTokenMatches(w, g)) {
                    matchedCredit = true;
                    break;
                }
            }
            if (!matchedCredit && (hitTitleNorm.isEmpty() || w.length() < 3 || !hitTitleNorm.contains(w))) {
                return false;
            }
        }
        return true;
    }

    private static boolean isCompilation(String name) {
        if (name == null || name.isEmpty()) return false;
        String lower = name.toLowerCase(Locale.ROOT);
        for (String marker : COMPILATION_MARKERS) {
            if (lower.contains(marker)) return true;
        }
        return false;
    }

    private static Integer scoreAppleHit(JSONObject obj, String wantTitle, String wantArtist, String wantAlbum, boolean albumIsSelf) {
        if (obj == null) return null;
        JSONObject attrs = obj.optJSONObject("attributes");
        if (attrs == null) return null;

        String hitName = attrs.optString("name", "");
        String hitArtist = attrs.optString("artistName", "");
        String hitAlbum = albumIsSelf ? hitName : attrs.optString("albumName", "");

        if (isCompilation(hitName) || isCompilation(hitAlbum)) return null;
        if (hasMismatchedStrictEdition(wantTitle, hitName)) return null;

        List<String> credited = splitArtists(hitArtist);
        if (!isArtistMatchWithTitleFallback(wantArtist, credited, hitName)) return null;

        int score = 10;
        String wantTitleNorm = normalizeForMatch(wantTitle);
        String hitTitleNorm = normalizeForMatch(hitName);
        if (!wantTitleNorm.isEmpty() && !hitTitleNorm.isEmpty()) {
            if (hitTitleNorm.equals(wantTitleNorm)) {
                score += 15;
            } else if ((hitTitleNorm.length() >= 3 && wantTitleNorm.length() >= 3)
                && (hitTitleNorm.contains(wantTitleNorm) || wantTitleNorm.contains(hitTitleNorm))) {
                score += 7;
            } else {
                score -= 10;
            }
        } else {
            return null;
        }

        if (wantAlbum != null && !wantAlbum.trim().isEmpty() && !hitAlbum.isEmpty()) {
            String wantAlbumNorm = normalizeForMatch(wantAlbum);
            String gotAlbumNorm = normalizeForMatch(hitAlbum);
            if (!wantAlbumNorm.isEmpty() && !gotAlbumNorm.isEmpty()) {
                if (gotAlbumNorm.equals(wantAlbumNorm)) {
                    score += 20;
                } else if (gotAlbumNorm.contains(wantAlbumNorm) || wantAlbumNorm.contains(gotAlbumNorm)) {
                    score += 10;
                }
            }
        }

        String lowerWant = wantTitle.toLowerCase(Locale.ROOT);
        String lowerHit = hitName.toLowerCase(Locale.ROOT);
        for (String word : EDITION_WORDS) {
            boolean inWant = lowerWant.contains(word);
            boolean inHit = lowerHit.contains(word);
            if (inWant && inHit) {
                score += 5;
            } else if (inHit) {
                score -= 3;
            }
        }

        return score;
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
            if (code == 429) {
                android.util.Log.w("MotionArtwork", "HTTP 429 rate limited on " + urlStr);
                throw new Exception("HTTP_429");
            }
            if (code < 200 || code >= 300) {
                android.util.Log.w("MotionArtwork", "HTTP " + code + " on " + urlStr);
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
        return downloadRangeUrlIntoStream(urlStr, out, maxBytes, -1L, -1L);
    }

    private static int downloadRangeUrlIntoStream(
        String urlStr,
        OutputStream out,
        int maxBytes,
        long rangeLen,
        long rangeOffset
    ) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(8000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", CANVAS_UA);
            conn.setRequestProperty("Accept", "*/*");
            if (rangeLen > 0L && rangeOffset >= 0L) {
                long rangeEnd = rangeOffset + rangeLen - 1L;
                conn.setRequestProperty("Range", "bytes=" + rangeOffset + "-" + rangeEnd);
            }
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

    private static void saveAppleJwtToPrefs(Context ctx, String jwt, long expMs) {
        if (ctx == null || jwt == null || jwt.isEmpty()) return;
        try {
            ctx.getSharedPreferences(APPLE_JWT_PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(APPLE_PREF_JWT, jwt)
                .putLong(APPLE_PREF_EXP, expMs)
                .apply();
        } catch (Throwable ignored) {}
    }

    private static void clearAppleJwtInPrefs(Context ctx) {
        if (ctx == null) return;
        try {
            ctx.getSharedPreferences(APPLE_JWT_PREFS, Context.MODE_PRIVATE)
                .edit()
                .remove(APPLE_PREF_JWT)
                .remove(APPLE_PREF_EXP)
                .apply();
        } catch (Throwable ignored) {}
    }

    private static String scanStreamForAppleJwt(Context ctx, String urlStr, Map<String, String> headers, Set<String> rejected, long now) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(7000);
            conn.setReadTimeout(20000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", "*/*");
            if (headers != null) {
                for (Map.Entry<String, String> e : headers.entrySet()) {
                    conn.setRequestProperty(e.getKey(), e.getValue());
                }
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;

            String tail = "";
            String fallbackJwt = null;
            long fallbackExp = 0L;
            try (InputStream is = new BufferedInputStream(conn.getInputStream())) {
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = is.read(buf)) > 0) {
                    String chunk = tail + new String(buf, 0, n, StandardCharsets.UTF_8);
                    Matcher mJwt = JWT_PATTERN.matcher(chunk);
                    while (mJwt.find()) {
                        String jwt = mJwt.group();
                        if (rejected.contains(jwt)) continue;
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
                                saveAppleJwtToPrefs(ctx, jwt, expMs);
                                return jwt;
                            }
                            if (fallbackJwt == null) {
                                fallbackJwt = jwt;
                                fallbackExp = expMs;
                            }
                        } catch (Throwable ignored) {}
                    }
                    tail = chunk.length() > 1024 ? chunk.substring(chunk.length() - 1024) : chunk;
                }
            }
            if (fallbackJwt != null) {
                cachedAppleToken = fallbackJwt;
                appleTokenExpiresAtMs = fallbackExp;
                saveAppleJwtToPrefs(ctx, fallbackJwt, fallbackExp);
                return fallbackJwt;
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
        return null;
    }

    private static synchronized String getAppleWebToken(Context ctx) {
        long now = System.currentTimeMillis();
        if (cachedAppleToken != null && now < appleTokenExpiresAtMs - 60_000L) {
            return cachedAppleToken;
        }
        if (ctx != null) {
            try {
                SharedPreferences prefs = ctx.getSharedPreferences(APPLE_JWT_PREFS, Context.MODE_PRIVATE);
                String savedJwt = prefs.getString(APPLE_PREF_JWT, null);
                long savedExp = prefs.getLong(APPLE_PREF_EXP, 0L);
                if (savedJwt != null && !savedJwt.isEmpty() && !rejectedAppleTokens.contains(savedJwt) && now < savedExp - 60_000L) {
                    cachedAppleToken = savedJwt;
                    appleTokenExpiresAtMs = savedExp;
                    return savedJwt;
                }
            } catch (Throwable ignored) {}
        }
        if (now < appleRetryAfterMs) {
            return null;
        }

        Map<String, String> headers = new HashMap<>();
        headers.put("User-Agent", CANVAS_UA);
        String[] webPages = new String[] { APPLE_WEB_BROWSE, APPLE_WEB_NEW };

        for (String pageUrl : webPages) {
            try {
                String html = httpGet(pageUrl, headers, 7000, 15000);
                if (html == null || html.isEmpty()) continue;

                List<String> scripts = new ArrayList<>();
                Matcher mScript = APPLE_SCRIPT_PATTERN.matcher(html);
                while (mScript.find() && scripts.size() < 4) {
                    String path = mScript.group();
                    if (!scripts.contains(path)) scripts.add(path);
                }

                for (String path : scripts) {
                    String found = scanStreamForAppleJwt(ctx, "https://music.apple.com" + path, headers, rejectedAppleTokens, now);
                    if (found != null) {
                        return found;
                    }
                }
            } catch (Throwable ignored) {}
        }

        appleRetryAfterMs = now + TOKEN_RETRY_BACKOFF_MS;
        return null;
    }

    private static String extractEditorialVideoUrl(JSONObject editorialVideo, String[] preferredKeys) {
        if (editorialVideo == null) return null;
        for (String key : preferredKeys) {
            JSONObject slot = editorialVideo.optJSONObject(key);
            if (slot == null) continue;
            for (String field : new String[] { "video", "videoUrl", "hlsUrl", "url" }) {
                String video = slot.optString(field, "").trim();
                if (!video.isEmpty() && video.startsWith("http")) {
                    return video;
                }
            }
        }
        return null;
    }

    private static String normalizeCanvasQuality(String raw) {
        if (raw == null) return "low";
        String q = raw.trim().toLowerCase(Locale.ROOT);
        if ("high".equals(q)) return "high";
        if ("balanced".equals(q)) return "balanced";
        return "low";
    }

    private static String assembleAppleHlsToLocalMp4(Context ctx, String m3u8Url) {
        return assembleAppleHlsToLocalMp4(ctx, m3u8Url, "low");
    }

    private static String assembleAppleHlsToLocalMp4(Context ctx, String m3u8Url, String rawQuality) {
        if (m3u8Url == null || m3u8Url.trim().isEmpty()) return null;
        final String quality = normalizeCanvasQuality(rawQuality);
        String cleanUrl = m3u8Url.trim();
        if (!cleanUrl.toLowerCase(Locale.ROOT).contains(".m3u8")) {
            return cleanUrl.toLowerCase(Locale.ROOT).contains(".mp4") ? cleanUrl : null;
        }

        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", CANVAS_UA);
            String master = httpGet(cleanUrl, headers, 4000, 6500);
            if (master == null || master.isEmpty()) return null;

            String[] masterLines = master.split("\\r?\\n");
            String bestAvcMobile = null;
            int bestAvcMobileBw = Integer.MAX_VALUE;
            String bestAvcSmall = null;
            int bestAvcSmallWidth = -1;
            String bestAvcBalanced = null;
            int bestAvcBalancedBw = Integer.MAX_VALUE;
            String bestAvcUnder768 = null;
            int bestAvcUnder768Bw = Integer.MAX_VALUE;
            String bestAvcUnder1080 = null;
            int bestAvcUnder1080Bw = Integer.MAX_VALUE;
            String bestAvcHigh960 = null;
            int bestAvcHigh960Bw = Integer.MAX_VALUE;
            String bestAvcHighFullHd = null;
            int bestAvcHighFullHdBw = Integer.MAX_VALUE;
            String bestAvcHigh = null;
            int bestAvcHighWidth = -1;
            int bestAvcHighBw = Integer.MAX_VALUE;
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
                boolean isHdr = lowerInf.contains("video-range=pq")
                    || lowerInf.contains("video-range=hlg")
                    || lowerInf.contains("dvh1")
                    || lowerInf.contains("dvhe");
                int width = 0;
                Matcher rm = HLS_RES_PATTERN.matcher(line);
                if (rm.find()) {
                    try {
                        width = Integer.parseInt(rm.group(1));
                    } catch (Throwable ignored) {}
                }
                int bw = Integer.MAX_VALUE;
                Matcher bm = HLS_BW_PATTERN.matcher(line);
                if (bm.find()) {
                    try {
                        bw = Integer.parseInt(bm.group(1));
                    } catch (Throwable ignored) {}
                }

                if (firstAny == null) firstAny = uri;
                if (!isHevc && !isHdr && firstNonHevc == null) firstNonHevc = uri;
                if (isAvc && !isHdr) {
                    if (bestAvcAny == null) bestAvcAny = uri;
                    // For "high": prefer lowest-bitrate crisp SDR AVC in 1000-1440px (e.g. gr265 1080x1080 ~3.9 Mbps / 9.7 MB instead of gr290 10 Mbps / 25 MB)
                    if (width >= 1000 && width <= 1440) {
                        if (bw < bestAvcHighFullHdBw) {
                            bestAvcHighFullHdBw = bw;
                            bestAvcHighFullHd = uri;
                        }
                    } else if (width >= 900 && width < 1000) {
                        if (bw < bestAvcHigh960Bw) {
                            bestAvcHigh960Bw = bw;
                            bestAvcHigh960 = uri;
                        }
                    }
                    if (width <= 2160 && (width > bestAvcHighWidth || (width == bestAvcHighWidth && bw < bestAvcHighBw))) {
                        bestAvcHighWidth = width;
                        bestAvcHighBw = bw;
                        bestAvcHigh = uri;
                    }
                    // For "balanced": pick lowest-bitrate crisp SDR AVC in 640-860px (720p class)
                    if (width >= 640 && width <= 860 && bw < bestAvcBalancedBw) {
                        bestAvcBalancedBw = bw;
                        bestAvcBalanced = uri;
                    }
                    // Prefer data-friendly 450-640px AVC SDR (456x456 / 486x486 / 540x540) to save mobile data
                    if (width >= 450 && width <= 640) {
                        if (bw < bestAvcMobileBw) {
                            bestAvcMobileBw = bw;
                            bestAvcMobile = uri;
                        }
                    } else if (width >= 360 && width < 450) {
                        if (width >= bestAvcSmallWidth) {
                            bestAvcSmallWidth = width;
                            bestAvcSmall = uri;
                        }
                    } else if (width > 640 && width <= 768) {
                        if (bw < bestAvcUnder768Bw) {
                            bestAvcUnder768Bw = bw;
                            bestAvcUnder768 = uri;
                        }
                    } else if (width > 768 && width <= 1080) {
                        if (bw < bestAvcUnder1080Bw) {
                            bestAvcUnder1080Bw = bw;
                            bestAvcUnder1080 = uri;
                        }
                    }
                }
            }

            String lowVariant = bestAvcMobile != null ? bestAvcMobile
                : (bestAvcSmall != null ? bestAvcSmall
                : (bestAvcUnder768 != null ? bestAvcUnder768
                : (bestAvcUnder1080 != null ? bestAvcUnder1080
                : (bestAvcAny != null ? bestAvcAny
                : (firstNonHevc != null ? firstNonHevc : firstAny)))));

            String chosenVariant;
            if ("high".equals(quality)) {
                chosenVariant = bestAvcHighFullHd != null ? bestAvcHighFullHd
                    : (bestAvcHigh960 != null ? bestAvcHigh960
                    : (bestAvcHigh != null ? bestAvcHigh
                    : (bestAvcUnder1080 != null ? bestAvcUnder1080
                    : (bestAvcUnder768 != null ? bestAvcUnder768
                    : (bestAvcAny != null ? bestAvcAny
                    : (firstNonHevc != null ? firstNonHevc : firstAny))))));
            } else if ("balanced".equals(quality)) {
                chosenVariant = bestAvcBalanced != null ? bestAvcBalanced
                    : (bestAvcUnder1080 != null ? bestAvcUnder1080
                    : (bestAvcMobile != null ? bestAvcMobile
                    : (bestAvcSmall != null ? bestAvcSmall
                    : (bestAvcAny != null ? bestAvcAny
                    : (firstNonHevc != null ? firstNonHevc : firstAny)))));
            } else {
                chosenVariant = lowVariant;
            }

            String primaryMp4 = assembleAppleHlsVariantToLocalMp4(ctx, cleanUrl, master, chosenVariant, quality, headers);
            if (primaryMp4 != null) {
                return primaryMp4;
            }
            if (!"low".equals(quality) && lowVariant != null && !lowVariant.equals(chosenVariant)) {
                return assembleAppleHlsVariantToLocalMp4(ctx, cleanUrl, master, lowVariant, "low", headers);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static String assembleAppleHlsVariantToLocalMp4(
        Context ctx,
        String cleanUrl,
        String masterBody,
        String chosenVariant,
        String quality,
        Map<String, String> headers
    ) {
        try {
            String variantUrl = cleanUrl;
            String variantBody = masterBody;
            if (chosenVariant != null) {
                variantUrl = new URL(new URL(cleanUrl), chosenVariant).toString();
                variantBody = httpGet(variantUrl, headers, 4000, 6500);
            }
            if (variantBody == null || variantBody.isEmpty()) return null;

            boolean hasByteRange = variantBody.contains("#EXT-X-BYTERANGE:");
            String initUrl = null;
            long initRangeLen = -1L;
            long initRangeOffset = 0L;
            Matcher mapM = HLS_MAP_URI_PATTERN.matcher(variantBody);
            if (mapM.find()) {
                String rawInit = mapM.group(1);
                if (rawInit != null && !rawInit.trim().isEmpty()) {
                    initUrl = new URL(new URL(variantUrl), rawInit.trim()).toString();
                }
                Matcher mapBr = HLS_MAP_BYTERANGE_PATTERN.matcher(variantBody);
                if (mapBr.find()) {
                    try {
                        initRangeLen = Long.parseLong(mapBr.group(1));
                        if (mapBr.group(2) != null) initRangeOffset = Long.parseLong(mapBr.group(2));
                    } catch (Throwable ignored) {}
                }
            }

            List<String[]> segmentSpecs = new ArrayList<>();
            LinkedHashSet<String> uniqueMediaUrls = new LinkedHashSet<>();
            String[] varLines = variantBody.split("\\r?\\n");
            long pendingBrLen = -1L;
            long pendingBrOff = -1L;
            long rollingOffset = 0L;
            for (String rawLine : varLines) {
                String line = rawLine.trim();
                if (line.isEmpty()) continue;
                if (line.startsWith("#EXT-X-BYTERANGE:")) {
                    Matcher brM = HLS_BYTERANGE_PATTERN.matcher(line);
                    if (brM.find()) {
                        try {
                            pendingBrLen = Long.parseLong(brM.group(1));
                            pendingBrOff = brM.group(2) != null ? Long.parseLong(brM.group(2)) : rollingOffset;
                        } catch (Throwable ignored) {}
                    }
                    continue;
                }
                if (line.startsWith("#")) continue;
                String lower = line.toLowerCase(Locale.ROOT);
                if (lower.contains(".m4s") || lower.contains(".mp4") || lower.contains(".m4v") || lower.contains(".ts")) {
                    String segUrl = new URL(new URL(variantUrl), line).toString();
                    uniqueMediaUrls.add(segUrl);
                    segmentSpecs.add(new String[] { segUrl, String.valueOf(pendingBrLen), String.valueOf(pendingBrOff) });
                    if (pendingBrLen > 0L && pendingBrOff >= 0L) {
                        rollingOffset = pendingBrOff + pendingBrLen;
                    }
                    pendingBrLen = -1L;
                    pendingBrOff = -1L;
                    if (segmentSpecs.size() >= MAX_ASSEMBLE_SEGMENTS) break;
                }
            }

            if (uniqueMediaUrls.isEmpty()) {
                return null;
            }

            // Fast path ONLY when the segment itself is a standalone self-contained .mp4
            // (no separate init.mp4 #EXT-X-MAP or initUrl points to the same self-contained .mp4).
            if (uniqueMediaUrls.size() == 1) {
                String singleUrl = uniqueMediaUrls.iterator().next();
                if (singleUrl.toLowerCase(Locale.ROOT).contains(".mp4")
                    && (initUrl == null || initUrl.equals(singleUrl))) {
                    return singleUrl;
                }
            }

            if (ctx == null) return null;
            File motionDir = new File(ctx.getCacheDir(), "motion_art");
            if (!motionDir.exists() && !motionDir.mkdirs()) {
                return null;
            }
            int port = MotionLoopbackServer.ensureStarted(motionDir);

            String cachePrefix = "high".equals(quality) ? "hi2:" : ("balanced".equals(quality) ? "bal2:" : "sd2:");
            int maxAssembleBytes = "high".equals(quality)
                ? (18 * 1024 * 1024)
                : ("balanced".equals(quality) ? (12 * 1024 * 1024) : MAX_ASSEMBLE_BYTES);
            String hashName = md5Hex(cachePrefix + cleanUrl) + ".mp4";
            File cachedFile = new File(motionDir, hashName);
            if (cachedFile.exists() && cachedFile.length() > 16_384L) {
                return "http://127.0.0.1:" + port + "/" + cachedFile.getName() + "?token=" + MotionLoopbackServer.getSessionToken();
            }

            List<String[]> downloadSpecs = new ArrayList<>();
            if (initUrl != null && (hasByteRange || !uniqueMediaUrls.contains(initUrl))) {
                downloadSpecs.add(new String[] { initUrl, String.valueOf(initRangeLen), String.valueOf(initRangeOffset) });
            }
            downloadSpecs.addAll(segmentSpecs);

            File tmpFile = new File(motionDir, hashName + ".tmp");
            long totalBytes = 0L;
            boolean ok = true;
            boolean truncated = false;
            try (OutputStream fos = new BufferedOutputStream(new FileOutputStream(tmpFile))) {
                for (String[] spec : downloadSpecs) {
                    int remBudget = maxAssembleBytes - (int) totalBytes;
                    if (remBudget <= 0) {
                        truncated = true;
                        break;
                    }
                    long rLen = -1L;
                    long rOff = -1L;
                    try {
                        rLen = Long.parseLong(spec[1]);
                        rOff = Long.parseLong(spec[2]);
                    } catch (Throwable ignored) {}
                    int written = downloadRangeUrlIntoStream(spec[0], fos, remBudget, rLen, rOff);
                    if (written <= 0) {
                        ok = false;
                        break;
                    }
                    totalBytes += written;
                }
                fos.flush();
            }

            if (!ok || truncated || totalBytes <= 16_384L) {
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
            return "http://127.0.0.1:" + port + "/" + cachedFile.getName() + "?token=" + MotionLoopbackServer.getSessionToken();
        } catch (Throwable ignored) {}
        return null;
    }

    private static String extractAlbumId(JSONObject song) {
        JSONObject relationships = song.optJSONObject("relationships");
        if (relationships != null) {
            JSONObject albums = relationships.optJSONObject("albums");
            JSONArray data = albums != null ? albums.optJSONArray("data") : null;
            if (data != null && data.length() > 0) {
                JSONObject first = data.optJSONObject(0);
                String id = first != null ? first.optString("id", "").trim() : "";
                if (!id.isEmpty() && !id.startsWith("pl.")) {
                    return id;
                }
            }
        }
        JSONObject attrs = song.optJSONObject("attributes");
        String songUrl = attrs != null ? attrs.optString("url", "") : "";
        Matcher albM = APPLE_ALBUM_ID_PATTERN.matcher(songUrl);
        if (albM.find()) {
            return albM.group(1);
        }
        return null;
    }

    private static String resolveValidStorefront(boolean fallbackUs) {
        if (fallbackUs) return "us";
        try {
            String cc = Locale.getDefault().getCountry();
            if (cc != null && cc.length() == 2 && !cc.equalsIgnoreCase("IR")) {
                return cc.toLowerCase(Locale.ROOT);
            }
        } catch (Throwable ignored) {}
        return "us";
    }

    private static CacheEntry searchAppleMusic(Context ctx, String title, String artist, String album, boolean[] anyProviderResponded, String quality) {
        return searchAppleMusic(ctx, title, artist, album, anyProviderResponded, quality, false);
    }

    private static CacheEntry searchAppleMusic(Context ctx, String title, String artist, String album, boolean[] anyProviderResponded, String quality, boolean preferPortrait) {
        CacheEntry hit = searchAppleMusicPass(ctx, title, artist, album, anyProviderResponded, quality, preferPortrait);
        if (hit == null && album != null && !album.trim().isEmpty() && !isGenericAlbumLabel(album)) {
            hit = searchAppleMusicPass(ctx, title, artist, "", anyProviderResponded, quality, preferPortrait);
        }
        return hit;
    }

    private static CacheEntry searchAppleMusicPass(Context ctx, String title, String artist, String album, boolean[] anyProviderResponded, String quality) {
        return searchAppleMusicPass(ctx, title, artist, album, anyProviderResponded, quality, false);
    }

    private static CacheEntry searchAppleMusicPass(Context ctx, String title, String artist, String album, boolean[] anyProviderResponded, String quality, boolean preferPortrait) {
        String bearer = getAppleWebToken(ctx);
        if (bearer == null || bearer.isEmpty()) return null;

        String primarySf = resolveValidStorefront(false);
        String[] storefronts = "us".equals(primarySf) ? new String[] { "us" } : new String[] { primarySf, "us" };

        try {
            StringBuilder term = new StringBuilder();
            if (!title.toLowerCase(Locale.ROOT).contains(artist.toLowerCase(Locale.ROOT))) {
                term.append(artist).append(' ');
            }
            term.append(title);
            String cleanAlbum = album != null
                ? album.replaceAll("(?i)\\s*[-–—]\\s*(?:single|ep)\\s*$", "").trim()
                : "";
            if (!cleanAlbum.isEmpty() && !isGenericAlbumLabel(cleanAlbum) && !title.toLowerCase(Locale.ROOT).contains(cleanAlbum.toLowerCase(Locale.ROOT))) {
                term.append(' ').append(cleanAlbum);
            }

            Map<String, String> headers = new HashMap<>();
            headers.put("Authorization", "Bearer " + bearer);
            headers.put("Origin", "https://music.apple.com");
            headers.put("Referer", "https://music.apple.com/");
            headers.put("User-Agent", CANVAS_UA);

            boolean hasAlbum = album != null && !album.trim().isEmpty();

            for (String sf : storefronts) {
                String url = APPLE_AMP_URL + "/" + sf + "/search"
                    + "?term=" + URLEncoder.encode(term.toString().trim(), "UTF-8")
                    + "&types=songs,albums&limit=10&extend=editorialVideo&include=albums";

                String body = null;
                for (int attempt = 0; attempt < 2; attempt++) {
                    try {
                        body = httpGet(url, headers, 5000, 8000);
                        break;
                    } catch (Exception e) {
                        if ("HTTP_401".equals(e.getMessage())) {
                            synchronized (MotionArtworkPlugin.class) {
                                rejectedAppleTokens.add(bearer);
                                if (bearer.equals(cachedAppleToken)) {
                                    cachedAppleToken = null;
                                    appleTokenExpiresAtMs = 0L;
                                    clearAppleJwtInPrefs(ctx);
                                }
                            }
                            return null;
                        }
                        if ("HTTP_429".equals(e.getMessage()) && attempt == 0) {
                            try { Thread.sleep(650L); } catch (InterruptedException ignored) {}
                            continue;
                        }
                        body = null;
                        break;
                    }
                }
                if (body == null || body.isEmpty()) continue;
                anyProviderResponded[0] = true;
                if (anyProviderResponded.length > 1) {
                    anyProviderResponded[1] = true;
                }

                JSONObject root = new JSONObject(body);
                JSONObject results = root.optJSONObject("results");
                Map<String, JSONObject> inlineAlbumsById = new HashMap<>();
                JSONObject inlineAlbumsObj = results != null ? results.optJSONObject("albums") : null;
                JSONArray inlineAlbumsArr = inlineAlbumsObj != null ? inlineAlbumsObj.optJSONArray("data") : null;
                if (inlineAlbumsArr != null) {
                    for (int ai = 0; ai < inlineAlbumsArr.length(); ai++) {
                        JSONObject albItem = inlineAlbumsArr.optJSONObject(ai);
                        if (albItem == null) continue;
                        String albItemId = albItem.optString("id", "").trim();
                        JSONObject albItemAttrs = albItem.optJSONObject("attributes");
                        if (!albItemId.isEmpty() && albItemAttrs != null) {
                            inlineAlbumsById.put(albItemId, albItemAttrs);
                        }
                    }
                }
                JSONObject songs = results != null ? results.optJSONObject("songs") : null;
                JSONArray data = songs != null ? songs.optJSONArray("data") : null;
                if (data == null || data.length() == 0) continue;

                List<Map.Entry<Integer, JSONObject>> ranked = new ArrayList<>();
                for (int i = 0; i < data.length(); i++) {
                    JSONObject song = data.optJSONObject(i);
                    if (song == null) continue;
                    Integer sc = scoreAppleHit(song, title, artist, album, false);
                    if (sc != null) {
                        ranked.add(new HashMap.SimpleEntry<>(sc, song));
                    }
                }
                ranked.sort((a, b) -> Integer.compare(b.getKey(), a.getKey()));

                Set<String> triedAlbums = new HashSet<>();
                for (Map.Entry<Integer, JSONObject> cand : ranked) {
                    if (cand.getKey() < MIN_APPLE_SCORE) break;
                    JSONObject song = cand.getValue();
                    JSONObject attrs = song.optJSONObject("attributes");
                    if (attrs == null) continue;

                    String hitName = attrs.optString("name", "");
                    String hitArtist = attrs.optString("artistName", "");
                    String hitAlbum = attrs.optString("albumName", "");
                    if (!matchesStrictCanvasTrack(title, artist, album, hitName, hitArtist, hitAlbum)) {
                        continue;
                    }

                    JSONObject inlineVideo = attrs.optJSONObject("editorialVideo");
                    String[] primaryKeys = preferPortrait ? TRACK_PORTRAIT_KEYS : TRACK_VIDEO_KEYS;
                    String[] secondaryKeys = preferPortrait ? TRACK_VIDEO_KEYS : TRACK_PORTRAIT_KEYS;
                    String primaryRaw = extractEditorialVideoUrl(inlineVideo, primaryKeys);
                    String resolvedMp4 = primaryRaw != null ? assembleAppleHlsToLocalMp4(ctx, primaryRaw, quality) : null;
                    if (resolvedMp4 == null) {
                        String secondaryRaw = extractEditorialVideoUrl(inlineVideo, secondaryKeys);
                        if (secondaryRaw != null && !secondaryRaw.equals(primaryRaw)) {
                            resolvedMp4 = assembleAppleHlsToLocalMp4(ctx, secondaryRaw, quality);
                        }
                    }
                    if (resolvedMp4 != null) {
                        String portraitMp4 = preferPortrait ? resolvedMp4 : "";
                        return new CacheEntry(true, resolvedMp4, "", portraitMp4, "apple", false, hasAlbum);
                    }

                    String albumId = extractAlbumId(song);
                    if (albumId == null || !triedAlbums.add(albumId)) continue;
                    if (triedAlbums.size() > 3) break;

                    try {
                        JSONObject albAttrs = inlineAlbumsById.get(albumId);
                        if (albAttrs == null) {
                            String albumUrl = APPLE_AMP_URL + "/" + sf + "/albums/" + albumId + "?extend=editorialVideo";
                            String albumBody = httpGet(albumUrl, headers, 5000, 8000);
                            if (albumBody == null || albumBody.isEmpty()) continue;
                            JSONObject albRoot = new JSONObject(albumBody);
                            JSONArray albArr = albRoot.optJSONArray("data");
                            JSONObject albObj = (albArr != null && albArr.length() > 0) ? albArr.optJSONObject(0) : null;
                            albAttrs = albObj != null ? albObj.optJSONObject("attributes") : null;
                        }
                        String albumName = albAttrs != null ? albAttrs.optString("name", "") : "";
                        if (isCompilation(albumName)) continue;

                        JSONObject albVideo = albAttrs != null ? albAttrs.optJSONObject("editorialVideo") : null;
                        String albPrimaryRaw = extractEditorialVideoUrl(albVideo, primaryKeys);
                        String albResolvedMp4 = albPrimaryRaw != null ? assembleAppleHlsToLocalMp4(ctx, albPrimaryRaw, quality) : null;
                        if (albResolvedMp4 == null) {
                            String albSecondaryRaw = extractEditorialVideoUrl(albVideo, secondaryKeys);
                            if (albSecondaryRaw != null && !albSecondaryRaw.equals(albPrimaryRaw)) {
                                albResolvedMp4 = assembleAppleHlsToLocalMp4(ctx, albSecondaryRaw, quality);
                            }
                        }
                        if (albResolvedMp4 != null) {
                            String albPortraitMp4 = preferPortrait ? albResolvedMp4 : "";
                            return new CacheEntry(true, albResolvedMp4, "", albPortraitMp4, "apple", false, hasAlbum);
                        }
                    } catch (Throwable ignored) {}
                }

                // Also inspect returned album hits from types=songs,albums when relationships.albums wasn't populated
                JSONObject albumsObj = results.optJSONObject("albums");
                JSONArray albumData = albumsObj != null ? albumsObj.optJSONArray("data") : null;
                if (albumData != null) {
                    for (int i = 0; i < Math.min(albumData.length(), 4); i++) {
                        JSONObject alb = albumData.optJSONObject(i);
                        if (alb == null) continue;
                        JSONObject albAttrs = alb.optJSONObject("attributes");
                        if (albAttrs == null) continue;
                        String albArtist = albAttrs.optString("artistName", "");
                        String albName = albAttrs.optString("name", "");
                        if (isCompilation(albName)) continue;
                        if (!artist.isEmpty() && !isArtistMatch(artist, splitArtists(albArtist))) continue;
                        if (!isGenericAlbumLabel(album) && !normalizeForMatch(album).equals(normalizeForMatch(albName))) {
                            continue;
                        }
                        JSONObject albVideo = albAttrs.optJSONObject("editorialVideo");
                        String[] primaryKeys = preferPortrait ? TRACK_PORTRAIT_KEYS : TRACK_VIDEO_KEYS;
                        String[] secondaryKeys = preferPortrait ? TRACK_VIDEO_KEYS : TRACK_PORTRAIT_KEYS;
                        String primaryRaw = extractEditorialVideoUrl(albVideo, primaryKeys);
                        String resolvedMp4 = primaryRaw != null ? assembleAppleHlsToLocalMp4(ctx, primaryRaw, quality) : null;
                        if (resolvedMp4 == null) {
                            String secondaryRaw = extractEditorialVideoUrl(albVideo, secondaryKeys);
                            if (secondaryRaw != null && !secondaryRaw.equals(primaryRaw)) {
                                resolvedMp4 = assembleAppleHlsToLocalMp4(ctx, secondaryRaw, quality);
                            }
                        }
                        if (resolvedMp4 != null) {
                            String portraitMp4 = preferPortrait ? resolvedMp4 : "";
                            return new CacheEntry(true, resolvedMp4, "", portraitMp4, "apple", false, hasAlbum);
                        }
                    }
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static CacheEntry searchTidal(String title, String artist, String album, boolean[] anyProviderResponded, String quality) {
        if (System.currentTimeMillis() < tidalRetryAfterMs) {
            return null;
        }
        try {
            String cc = resolveValidStorefront(false).toUpperCase(Locale.US);
            StringBuilder q = new StringBuilder();
            if (album != null && !album.trim().isEmpty() && !isGenericAlbumLabel(album)) {
                q.append(album.trim()).append(' ');
            }
            q.append(artist).append(' ').append(title);

            String url = TIDAL_SEARCH_URL
                + "?query=" + URLEncoder.encode(q.toString().trim(), "UTF-8")
                + "&limit=10&types=TRACKS&countryCode=" + URLEncoder.encode(cc, "UTF-8");

            Map<String, String> headers = new HashMap<>();
            headers.put("X-Tidal-Token", TIDAL_EMBED_TOKEN);
            headers.put("User-Agent", CANVAS_UA);

            String body;
            try {
                body = httpGet(url, headers, 4500, 6500);
            } catch (Exception e) {
                if ("HTTP_401".equals(e.getMessage())) {
                    tidalRetryAfterMs = System.currentTimeMillis() + 5L * 60L * 1000L;
                }
                return null;
            }
            if (body == null || body.isEmpty()) return null;
            anyProviderResponded[0] = true;

            JSONObject root = new JSONObject(body);
            JSONObject tracksObj = root.optJSONObject("tracks");
            JSONArray items = tracksObj != null ? tracksObj.optJSONArray("items") : null;
            if (items == null || items.length() == 0) return null;

            boolean hasAlbum = album != null && !album.trim().isEmpty();
            for (int i = 0; i < items.length(); i++) {
                JSONObject tr = items.optJSONObject(i);
                if (tr == null) continue;
                String hitTitle = tr.optString("title", "").trim();
                if (hitTitle.isEmpty()) continue;

                JSONArray artistsArr = tr.optJSONArray("artists");
                StringBuilder artistSb = new StringBuilder();
                if (artistsArr != null) {
                    for (int j = 0; j < artistsArr.length(); j++) {
                        JSONObject aObj = artistsArr.optJSONObject(j);
                        String aName = aObj != null ? aObj.optString("name", "").trim() : "";
                        if (!aName.isEmpty()) {
                            if (artistSb.length() > 0) artistSb.append(", ");
                            artistSb.append(aName);
                        }
                    }
                }
                String hitArtist = artistSb.toString();
                JSONObject albObj = tr.optJSONObject("album");
                String hitAlbum = albObj != null ? albObj.optString("title", "").trim() : "";

                if (!matchesStrictCanvasTrack(title, artist, album, hitTitle, hitArtist, hitAlbum)) {
                    continue;
                }

                String videoCover = albObj != null ? albObj.optString("videoCover", "").trim() : "";
                if (videoCover.isEmpty() || "null".equalsIgnoreCase(videoCover)) continue;
                String[] parts = videoCover.split("-");
                if (parts.length != 5) continue;
                String tidalBase = "https://resources.tidal.com/videos/"
                    + parts[0] + "/" + parts[1] + "/" + parts[2] + "/" + parts[3] + "/" + parts[4];
                String url640 = tidalBase + "/640x640.mp4";
                String url1280 = tidalBase + "/1280x1280.mp4";
                String primaryUrl = "low".equals(quality) ? url640 : url1280;
                String fallbackUrl = "low".equals(quality) ? url1280 : url640;
                return new CacheEntry(true, primaryUrl, fallbackUrl, "", "tidal", false, hasAlbum);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static synchronized List<CommunityEntry> getCommunityManifest(boolean[] anyProviderResponded) {
        long now = System.currentTimeMillis();
        if (!communityEntries.isEmpty() && now < communityNextFetchAtMs) {
            anyProviderResponded[0] = true;
            return communityEntries;
        }
        if (communityEntries.isEmpty() && now < communityNextFetchAtMs) {
            return communityEntries;
        }

        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", CANVAS_UA);
            String body = httpGet(COMMUNITY_MANIFEST_URL, headers, 5000, 8000);
            if (body != null && !body.isEmpty()) {
                anyProviderResponded[0] = true;
                JSONObject root = new JSONObject(body);
                JSONArray items = root.optJSONArray("items");
                if (items != null) {
                    List<CommunityEntry> parsed = new ArrayList<>(items.length());
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject obj = items.optJSONObject(i);
                        if (obj == null) continue;
                        String song = obj.optString("song", "").trim();
                        String artist = obj.optString("artist", "").trim();
                        String album = obj.optString("album", "").trim();
                        String url = obj.optString("url", "").trim();
                        if (!song.isEmpty() && !artist.isEmpty() && url.startsWith("http")) {
                            parsed.add(new CommunityEntry(song, artist, album, url));
                        }
                    }
                    if (!parsed.isEmpty()) {
                        communityEntries = Collections.unmodifiableList(parsed);
                    }
                }
                communityNextFetchAtMs = now + COMMUNITY_TTL_MS;
                return communityEntries;
            }
        } catch (Throwable ignored) {}

        communityNextFetchAtMs = now + (communityEntries.isEmpty() ? COMMUNITY_FAIL_RETRY_MS : COMMUNITY_TTL_MS);
        if (!communityEntries.isEmpty()) {
            anyProviderResponded[0] = true;
        }
        return communityEntries;
    }

    private static boolean containsMatch(String a, String b) {
        if (a.isEmpty() || b.isEmpty()) return false;
        if (a.equals(b)) return true;
        int minLen = Math.min(a.length(), b.length());
        return minLen >= 3 && (a.contains(b) || b.contains(a));
    }

    private static CacheEntry searchCommunityCanvas(Context ctx, String title, String artist, String album, boolean[] anyProviderResponded, String quality) {
        List<CommunityEntry> index = getCommunityManifest(anyProviderResponded);
        if (index.isEmpty()) return null;

        boolean hasAlbum = album != null && !album.trim().isEmpty();

        for (CommunityEntry entry : index) {
            if (!matchesStrictCanvasTrack(title, artist, album, entry.song, entry.artist, entry.album)) {
                continue;
            }

            String resolvedUrl = entry.url;
            if (resolvedUrl.toLowerCase(Locale.ROOT).contains(".m3u8")) {
                resolvedUrl = assembleAppleHlsToLocalMp4(ctx, resolvedUrl, quality);
            }
            if (resolvedUrl != null && !resolvedUrl.isEmpty()) {
                return new CacheEntry(true, resolvedUrl, "", "", "community", false, hasAlbum);
            }
        }
        return null;
    }

    private static JSONObject findSerializedArtistHeader(Object node) {
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            if (obj.has("videoArtwork")) {
                JSONObject va = obj.optJSONObject("videoArtwork");
                JSONObject dict = va != null ? va.optJSONObject("dictionary") : null;
                if (dict != null && extractEditorialVideoUrl(dict, ARTIST_VIDEO_KEYS) != null) {
                    return dict;
                }
            }
            if (obj.has("artistLogo") && obj.has("videoArtwork")) {
                JSONObject va = obj.optJSONObject("videoArtwork");
                JSONObject dict = va != null ? va.optJSONObject("dictionary") : null;
                if (dict != null) return dict;
            }
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                JSONObject found = findSerializedArtistHeader(obj.opt(k));
                if (found != null) return found;
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject found = findSerializedArtistHeader(arr.opt(i));
                if (found != null) return found;
            }
        }
        return null;
    }

    private static String extractArtistVideoFromHtml(String html) {
        if (html == null || html.isEmpty()) return null;

        int marker = html.indexOf("id=\"serialized-server-data\"");
        if (marker >= 0) {
            int start = html.indexOf('>', marker);
            int end = start >= 0 ? html.indexOf("</script>", start + 1) : -1;
            if (start >= 0 && end > start + 1) {
                String jsonText = html.substring(start + 1, end).trim();
                try {
                    Object parsed = new JSONTokener(jsonText).nextValue();
                    JSONObject videoDict = findSerializedArtistHeader(parsed);
                    if (videoDict != null) {
                        String url = extractEditorialVideoUrl(videoDict, ARTIST_VIDEO_KEYS);
                        if (url != null) return url;
                    }
                } catch (Throwable ignored) {}
            }
        }

        Matcher regexM = ARTIST_VIDEO_REGEX.matcher(html);
        if (regexM.find()) {
            String cand = regexM.group(1);
            if (cand != null && cand.startsWith("http")) {
                return cand;
            }
        }
        return null;
    }

    private static CacheEntry searchAppleArtistPage(Context ctx, String artist, boolean[] anyProviderResponded) {
        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", CANVAS_UA);

            String searchUrl = ITUNES_SEARCH_URL
                + "?term=" + URLEncoder.encode(artist.trim(), "UTF-8")
                + "&entity=musicArtist&limit=5";
            String searchBody = httpGet(searchUrl, headers, 6000, 10000);
            if (searchBody == null || searchBody.isEmpty()) return null;
            anyProviderResponded[0] = true;

            JSONArray results = new JSONObject(searchBody).optJSONArray("results");
            if (results == null || results.length() == 0) return null;

            String wantKey = normalizeForMatch(artist);
            String bestPageUrl = null;
            String fallbackPageUrl = null;

            for (int i = 0; i < results.length(); i++) {
                JSONObject r = results.optJSONObject(i);
                if (r == null) continue;
                String gotName = r.optString("artistName", "");
                String gotKey = normalizeForMatch(gotName);
                long artistId = r.optLong("artistId", 0L);
                if (artistId <= 0L) continue;

                String link = r.optString("artistLinkUrl", "");
                int q = link.indexOf('?');
                if (q >= 0) link = link.substring(0, q);
                String pageUrl = !link.isEmpty() ? link : ("https://music.apple.com/us/artist/" + artistId);

                if (gotKey.equals(wantKey)) {
                    bestPageUrl = pageUrl;
                    break;
                }
                if (fallbackPageUrl == null && isArtistMatch(artist, splitArtists(gotName))) {
                    fallbackPageUrl = pageUrl;
                }
            }

            String targetPage = bestPageUrl != null ? bestPageUrl : fallbackPageUrl;
            if (targetPage == null) return null;

            String html = httpGet(targetPage, headers, 7000, 15000);
            if (html == null || html.isEmpty()) return null;

            String videoUrl = extractArtistVideoFromHtml(html);
            if (videoUrl == null) return null;

            String resolvedUrl = assembleAppleHlsToLocalMp4(ctx, videoUrl);
            if (resolvedUrl != null) {
                return new CacheEntry(true, resolvedUrl, "apple", false, false);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static CacheEntry searchAppleMusicArtistViaAmpApi(Context ctx, String artist, boolean[] anyProviderResponded) {
        return searchAppleMusicArtistViaAmpApi(ctx, artist, anyProviderResponded, "low");
    }

    private static CacheEntry searchAppleMusicArtistViaAmpApi(Context ctx, String artist, boolean[] anyProviderResponded, String quality) {
        String bearer = getAppleWebToken(ctx);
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
                body = httpGet(url, headers, 5000, 8000);
            } catch (Exception e) {
                if ("HTTP_401".equals(e.getMessage())) {
                    synchronized (MotionArtworkPlugin.class) {
                        rejectedAppleTokens.add(bearer);
                        if (bearer.equals(cachedAppleToken)) {
                            cachedAppleToken = null;
                            appleTokenExpiresAtMs = 0L;
                            clearAppleJwtInPrefs(ctx);
                        }
                    }
                }
                return null;
            }
            if (body == null || body.isEmpty()) return null;
            anyProviderResponded[0] = true;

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

                String videoUrl = extractEditorialVideoUrl(attrs.optJSONObject("editorialVideo"), ARTIST_VIDEO_KEYS);
                if (videoUrl != null) {
                    String localMp4Url = assembleAppleHlsToLocalMp4(ctx, videoUrl, quality);
                    if (localMp4Url != null) {
                        return new CacheEntry(true, localMp4Url, "apple", false, false);
                    }
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static boolean isLoopbackEntryFileAlive(Context ctx, CacheEntry entry) {
        if (entry == null || !entry.found) return true;
        if (entry.url == null || !entry.url.startsWith("http://127.0.0.1:")) return true;
        if (ctx == null) return false;
        try {
            String withoutQuery = entry.url.split("\\?", 2)[0];
            int slash = withoutQuery.lastIndexOf('/');
            if (slash < 0 || slash + 1 >= withoutQuery.length()) return false;
            String fileName = withoutQuery.substring(slash + 1);
            File file = new File(new File(ctx.getCacheDir(), "motion_art"), fileName);
            return file.exists() && file.length() > 16_384L;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @PluginMethod
    public void clearNegativeCache(PluginCall call) {
        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        synchronized (LRU_CACHE) {
            Iterator<Map.Entry<String, CacheEntry>> it = LRU_CACHE.entrySet().iterator();
            while (it.hasNext()) {
                CacheEntry entry = it.next().getValue();
                if (entry == null || !entry.found || !isLoopbackEntryFileAlive(appCtx, entry)) {
                    it.remove();
                }
            }
        }
        synchronized (NORMALIZED_HIT_CACHE) {
            Iterator<Map.Entry<String, CacheEntry>> it = NORMALIZED_HIT_CACHE.entrySet().iterator();
            while (it.hasNext()) {
                CacheEntry entry = it.next().getValue();
                if (entry == null || !entry.found || !isLoopbackEntryFileAlive(appCtx, entry)) {
                    it.remove();
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void lookup(PluginCall call) {
        final String rawTitle = call.getString("title", "");
        final String rawArtist = call.getString("artist", "");
        final String rawAlbum = call.getString("album", "");
        final String trackId = call.getString("trackId", "");
        final String quality = normalizeCanvasQuality(call.getString("quality", "low"));
        final boolean preferPortrait = Boolean.TRUE.equals(call.getBoolean("preferPortrait", false));

        final String origCleanArtist = cleanArtistName(rawArtist);
        final String origCleanTitle = cleanQueryNoise(stripLeadingArtist(rawTitle, origCleanArtist));
        final String cleanedRawAlbum = cleanQueryNoise(rawAlbum);

        String resolvedTitle = origCleanTitle;
        String resolvedArtist = origCleanArtist;
        boolean usedUploaderSplit = false;
        if (rawTitle != null) {
            Matcher dashM = DASH_SPLIT_PATTERN.matcher(cleanQueryNoise(rawTitle));
            if (dashM.matches()) {
                String parsedArtist = cleanArtistName(dashM.group(1));
                String parsedTitle = cleanQueryNoise(dashM.group(2));
                if (!parsedArtist.isEmpty() && !parsedTitle.isEmpty()
                    && !isArtistMatch(origCleanArtist, splitArtists(parsedArtist))) {
                    resolvedArtist = parsedArtist;
                    resolvedTitle = parsedTitle;
                    usedUploaderSplit = true;
                }
            }
        }

        final String title = resolvedTitle;
        final String artist = resolvedArtist;
        final String album = (usedUploaderSplit || isGenericAlbumLabel(cleanedRawAlbum)) ? "" : cleanedRawAlbum;
        final boolean hasAlbum = !album.isEmpty();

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

        final String orientSuffix = preferPortrait ? "|p:1" : "|p:0";
        final String normKey = normalizeForMatch(title) + "|" + normalizeForMatch(artist) + "|q:" + quality + orientSuffix;
        final String baseCacheKey = (trackId != null && !trackId.trim().isEmpty())
            ? ("id:" + trackId.trim())
            : (normalizeForMatch(title) + "|" + normalizeForMatch(artist));
        final String cacheKey = baseCacheKey + "|q:" + quality + orientSuffix;

        final Context appCtxForCache = getContext() != null ? getContext().getApplicationContext() : null;
        synchronized (NORMALIZED_HIT_CACHE) {
            CacheEntry normCached = NORMALIZED_HIT_CACHE.get(normKey);
            if (normCached != null && normCached.found) {
                if (!isLoopbackEntryFileAlive(appCtxForCache, normCached)) {
                    NORMALIZED_HIT_CACHE.remove(normKey);
                } else {
                    JSObject hit = new JSObject();
                    hit.put("ok", true);
                    hit.put("found", true);
                    hit.put("url", normCached.url);
                    if (!normCached.fallbackUrl.isEmpty()) hit.put("fallbackUrl", normCached.fallbackUrl);
                    if (!normCached.portraitUrl.isEmpty()) hit.put("portraitUrl", normCached.portraitUrl);
                    hit.put("source", normCached.source);
                    hit.put("isHls", normCached.isHls);
                    call.resolve(hit);
                    return;
                }
            }
        }

        synchronized (LRU_CACHE) {
            CacheEntry cached = LRU_CACHE.get(cacheKey);
            boolean deadLoopback = cached != null && cached.found && !isLoopbackEntryFileAlive(appCtxForCache, cached);
            if (deadLoopback) {
                LRU_CACHE.remove(cacheKey);
                cached = null;
            }
            boolean missExpired = cached != null && !cached.found
                && (System.currentTimeMillis() - cached.cachedAtMs) > NEGATIVE_CACHE_TTL_MS;
            if (cached != null && !missExpired && (cached.found || cached.withAlbum || !hasAlbum)) {
                JSObject hit = new JSObject();
                hit.put("ok", true);
                hit.put("found", cached.found);
                if (cached.found) {
                    hit.put("url", cached.url);
                    if (!cached.fallbackUrl.isEmpty()) hit.put("fallbackUrl", cached.fallbackUrl);
                    if (!cached.portraitUrl.isEmpty()) hit.put("portraitUrl", cached.portraitUrl);
                    hit.put("source", cached.source);
                    hit.put("isHls", cached.isHls);
                }
                call.resolve(hit);
                return;
            }
        }

        final boolean retryOriginalMeta = usedUploaderSplit;
        final String retryOrigAlbum = isGenericAlbumLabel(cleanedRawAlbum) ? "" : cleanedRawAlbum;
        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        IO_EXECUTOR.execute(() -> {
            // [0] = anyProviderResponded, [1] = appleRespondedOk (HTTP 200)
            boolean[] anyProviderResponded = new boolean[] { false, false };
            CacheEntry entry = searchAppleMusic(appCtx, title, artist, album, anyProviderResponded, quality, preferPortrait);
            if (entry == null) {
                entry = searchTidal(title, artist, album, anyProviderResponded, quality);
            }
            if (entry == null) {
                entry = searchCommunityCanvas(appCtx, title, artist, album, anyProviderResponded, quality);
            }
            if (entry == null && retryOriginalMeta && !origCleanTitle.isEmpty() && !origCleanArtist.isEmpty()
                && !origCleanArtist.equalsIgnoreCase("youtube")
                && !origCleanArtist.equalsIgnoreCase("soundcloud")) {
                entry = searchAppleMusic(appCtx, origCleanTitle, origCleanArtist, retryOrigAlbum, anyProviderResponded, quality, preferPortrait);
                if (entry == null) {
                    entry = searchTidal(origCleanTitle, origCleanArtist, retryOrigAlbum, anyProviderResponded, quality);
                }
            }
            if (entry == null && rawTitle != null && !STRICT_EDITION_PATTERN.matcher(rawTitle).find()) {
                Matcher dashSwap = DASH_SPLIT_PATTERN.matcher(cleanQueryNoise(rawTitle));
                if (dashSwap.matches()) {
                    String swappedTitle = cleanQueryNoise(dashSwap.group(1));
                    String swappedArtist = cleanArtistName(dashSwap.group(2));
                    if (!swappedTitle.isEmpty() && !swappedArtist.isEmpty()
                        && !normalizeForMatch(swappedArtist).equals(normalizeForMatch(artist))) {
                        entry = searchAppleMusic(appCtx, swappedTitle, swappedArtist, "", anyProviderResponded, quality, preferPortrait);
                        if (entry == null) {
                            entry = searchTidal(swappedTitle, swappedArtist, "", anyProviderResponded, quality);
                        }
                    }
                }
            }
            if (entry == null && artist.length() >= 3
                && !(retryOriginalMeta && rawTitle != null && STRICT_EDITION_PATTERN.matcher(rawTitle).find())) {
                entry = searchAppleMusicArtistViaAmpApi(appCtx, artist, anyProviderResponded, quality);
            }

            if (entry != null && entry.found) {
                synchronized (LRU_CACHE) {
                    LRU_CACHE.put(cacheKey, entry);
                }
                synchronized (NORMALIZED_HIT_CACHE) {
                    NORMALIZED_HIT_CACHE.put(normKey, entry);
                }
            } else {
                entry = new CacheEntry(false, "", "", false, hasAlbum);
                if (anyProviderResponded[1]) {
                    synchronized (LRU_CACHE) {
                        LRU_CACHE.put(cacheKey, entry);
                    }
                }
            }

            JSObject ret = new JSObject();
            ret.put("ok", entry.found || anyProviderResponded[1]);
            ret.put("found", entry.found);
            if (entry.found) {
                ret.put("url", entry.url);
                if (!entry.fallbackUrl.isEmpty()) ret.put("fallbackUrl", entry.fallbackUrl);
                if (!entry.portraitUrl.isEmpty()) ret.put("portraitUrl", entry.portraitUrl);
                ret.put("source", entry.source);
                ret.put("isHls", entry.isHls);
            }
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void lookupArtist(PluginCall call) {
        final String rawArtist = call.getString("artist", "");
        final String artist = cleanArtistName(rawArtist);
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
            CacheEntry entry = searchAppleArtistPage(appCtx, artist, anyProviderResponded);
            if (entry == null) {
                entry = searchAppleMusicArtistViaAmpApi(appCtx, artist, anyProviderResponded);
            }

            if (entry != null) {
                synchronized (ARTIST_LRU_CACHE) {
                    ARTIST_LRU_CACHE.put(cacheKey, entry);
                }
            } else {
                entry = new CacheEntry(false, "", "", false, false);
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

    private static boolean isDeezerTrackExplicit(JSONObject obj) {
        if (obj == null) return false;
        if (obj.has("explicit_content_lyrics")) {
            int ecl = obj.optInt("explicit_content_lyrics", -1);
            if (ecl >= 0) {
                return ecl == 1 || ecl == 4;
            }
        }
        return obj.optBoolean("explicit_lyrics", false);
    }

    private static boolean isValidArtistPortraitUrl(String url) {
        if (url == null) return false;
        String trimmed = url.trim();
        if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) return false;
        if (trimmed.contains("/images/artist//") || trimmed.contains(DEEZER_BLANK_ARTIST_HASH)) return false;
        if (trimmed.endsWith("/default.jpg") || trimmed.endsWith("/placeholder.png")) return false;
        return true;
    }

    private static String resolveAppleArtworkTemplateUrl(String templateUrl) {
        if (templateUrl == null || templateUrl.trim().isEmpty()) return "";
        return templateUrl
            .replace("{w}", "1200")
            .replace("{h}", "1200")
            .replace("{f}", "jpg")
            .replace("{c}", "bb");
    }

    private static String extractApplePortraitFromNode(Object node) {
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            if (obj.has("artistLogo") || obj.has("videoArtwork") || obj.has("colorBackdropArtwork")) {
                for (String key : new String[] { "artwork", "colorBackdropArtwork" }) {
                    JSONObject art = obj.optJSONObject(key);
                    JSONObject dict = art != null ? art.optJSONObject("dictionary") : art;
                    if (dict != null) {
                        String rawUrl = dict.optString("url", "");
                        String resolved = resolveAppleArtworkTemplateUrl(rawUrl);
                        if (isValidArtistPortraitUrl(resolved)) {
                            return resolved;
                        }
                    }
                }
            }
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String found = extractApplePortraitFromNode(obj.opt(k));
                if (!found.isEmpty()) return found;
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                String found = extractApplePortraitFromNode(arr.opt(i));
                if (!found.isEmpty()) return found;
            }
        }
        return "";
    }

    private static String extractAppleArtistPortraitFromHtml(String html) {
        if (html == null || html.isEmpty()) return "";

        int marker = html.indexOf("id=\"serialized-server-data\"");
        if (marker >= 0) {
            int start = html.indexOf('>', marker);
            int end = start >= 0 ? html.indexOf("</script>", start + 1) : -1;
            if (start >= 0 && end > start + 1) {
                String jsonText = html.substring(start + 1, end).trim();
                try {
                    Object parsed = new JSONTokener(jsonText).nextValue();
                    String found = extractApplePortraitFromNode(parsed);
                    if (isValidArtistPortraitUrl(found)) {
                        return found;
                    }
                } catch (Throwable ignored) {}
            }
        }

        Matcher ogM = Pattern.compile(
            "<meta[^>]+property=[\"']og:image[\"'][^>]+content=[\"']([^\"']+)[\"']",
            Pattern.CASE_INSENSITIVE
        ).matcher(html);
        if (ogM.find()) {
            String ogUrl = ogM.group(1);
            if (ogUrl != null && ogUrl.contains("mzstatic.com/image/thumb/")) {
                ogUrl = ogUrl.replaceAll("/\\d+x\\d+[^/]*\\.(jpg|png|webp)$", "/1200x1200bb.jpg");
                if (isValidArtistPortraitUrl(ogUrl)) {
                    return ogUrl;
                }
            }
        }
        return "";
    }

    private static String fetchAppleArtistPortraitUrl(String artist, boolean[] anyResponded) {
        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", CANVAS_UA);

            String searchUrl = ITUNES_SEARCH_URL
                + "?term=" + URLEncoder.encode(artist.trim(), "UTF-8")
                + "&entity=musicArtist&limit=5";
            String searchBody = httpGet(searchUrl, headers, 5000, 8000);
            if (searchBody == null || searchBody.isEmpty()) return "";
            anyResponded[0] = true;

            JSONArray results = new JSONObject(searchBody).optJSONArray("results");
            if (results == null || results.length() == 0) return "";

            String wantKey = normalizeForMatch(artist);
            String bestPageUrl = null;
            String fallbackPageUrl = null;

            for (int i = 0; i < results.length(); i++) {
                JSONObject r = results.optJSONObject(i);
                if (r == null) continue;
                String gotName = r.optString("artistName", "");
                String gotKey = normalizeForMatch(gotName);
                long artistId = r.optLong("artistId", 0L);
                if (artistId <= 0L) continue;

                String link = r.optString("artistLinkUrl", "");
                int q = link.indexOf('?');
                if (q >= 0) link = link.substring(0, q);
                String pageUrl = !link.isEmpty() ? link : ("https://music.apple.com/us/artist/" + artistId);

                if (gotKey.equals(wantKey)) {
                    bestPageUrl = pageUrl;
                    break;
                }
                if (fallbackPageUrl == null && isArtistMatch(artist, splitArtists(gotName))) {
                    fallbackPageUrl = pageUrl;
                }
            }

            String targetPage = bestPageUrl != null ? bestPageUrl : fallbackPageUrl;
            if (targetPage == null) return "";

            String html = httpGet(targetPage, headers, 5500, 9000);
            if (html == null || html.isEmpty()) return "";
            return extractAppleArtistPortraitFromHtml(html);
        } catch (Throwable ignored) {}
        return "";
    }

    private static JSObject serializeArtistProfileEntry(boolean ok, ArtistProfileCacheEntry entry) {
        JSObject ret = new JSObject();
        ret.put("ok", ok);
        ret.put("found", !entry.heroImageUrl.isEmpty() || entry.albums.length() > 0 || entry.playlists.length() > 0 || entry.tracks.length() > 0);
        ret.put("artistName", entry.artistName);
        ret.put("heroImageUrl", entry.heroImageUrl);
        ret.put("fans", entry.fans);
        ret.put("source", entry.source);
        ret.put("albums", entry.albums);
        ret.put("playlists", entry.playlists);
        ret.put("tracks", entry.tracks);
        return ret;
    }

    private static boolean containsWholeWordPhrase(String haystackNorm, String phraseNorm) {
        if (haystackNorm == null || phraseNorm == null || haystackNorm.isEmpty() || phraseNorm.isEmpty()) {
            return false;
        }
        if (haystackNorm.equals(phraseNorm)) {
            return true;
        }
        return Pattern.compile("(^|\\s)" + Pattern.quote(phraseNorm) + "(\\s|$)").matcher(haystackNorm).find();
    }

    private static boolean verifyDeezerPlaylistForArtist(
        long playlistId,
        long targetDeezerArtistId,
        String artist,
        String artistNorm,
        Map<String, String> headers
    ) {
        if (playlistId <= 0L) return false;
        try {
            String url = DEEZER_API_URL + "/playlist/" + playlistId + "/tracks?limit=12";
            String body = httpGet(url, headers, 2200, 3000);
            if (body == null || body.isEmpty()) return false;
            JSONArray tracks = new JSONObject(body).optJSONArray("data");
            if (tracks == null || tracks.length() == 0) return false;

            int checked = 0;
            int matched = 0;
            for (int i = 0; i < tracks.length(); i++) {
                JSONObject tr = tracks.optJSONObject(i);
                if (tr == null) continue;
                JSONObject artObj = tr.optJSONObject("artist");
                if (artObj == null) continue;
                long trackArtistId = artObj.optLong("id", 0L);
                String trackArtistName = artObj.optString("name", "").trim();
                if (trackArtistName.isEmpty() && trackArtistId <= 0L) continue;

                checked++;
                String trackArtistNorm = normalizeForMatch(trackArtistName);
                boolean isMatch =
                    (targetDeezerArtistId > 0L && trackArtistId == targetDeezerArtistId)
                    || (!artistNorm.isEmpty() && trackArtistNorm.equals(artistNorm))
                    || containsWholeWordPhrase(trackArtistNorm, artistNorm)
                    || isArtistMatch(artist, splitArtists(trackArtistName));
                if (isMatch) {
                    matched++;
                }
            }
            return checked >= 3 && matched >= 3 && (matched * 100 / checked) >= 40;
        } catch (Throwable ignored) {}
        return false;
    }

    private static String resolveCanonicalPersianArtistAlias(String artist) {
        if (artist == null) return "";
        String norm = normalizeForMatch(artist);
        switch (norm) {
            case "شروین":
            case "شروین حاجی پور":
            case "شروین حاجیپور":
                return "Shervin Hajipour";
            case "یاس":
                return "Yas";
            case "تتلو":
            case "امیر تتلو":
                return "Amir Tataloo";
            case "پیشرو":
            case "رضا پیشرو":
                return "Reza Pishro";
            case "هیچکس":
                return "Hichkas";
            case "حصین":
                return "Ho3ein";
            case "شایع":
                return "Shayea";
            case "چاوشی":
            case "محسن چاوشی":
                return "Mohsen Chavoshi";
            case "یگانه":
            case "محسن یگانه":
                return "Mohsen Yeganeh";
            case "شادمهر":
            case "شادمهر عقیلی":
                return "Shadmehr Aghili";
            case "معین":
                return "Moein";
            case "قمیشی":
            case "سیاوش قمیشی":
                return "Siavash Ghomayshi";
            case "ابی":
                return "Ebi";
            case "داریوش":
                return "Dariush";
            case "هایده":
                return "Hayedeh";
            case "مهستی":
                return "Mahasti";
            case "گوگوش":
                return "Googoosh";
            case "شجریان":
            case "محمدرضا شجریان":
                return "Mohammad Reza Shajarian";
            case "همایون شجریان":
                return "Homayoun Shajarian";
            case "علیرضا قربانی":
                return "Alireza Ghorbani";
            default:
                return "";
        }
    }

    private static double computeNormalizedTokenOverlap(String aRaw, String bRaw) {
        String a = normalizeForMatch(aRaw);
        String b = normalizeForMatch(bRaw);
        if (a.isEmpty() || b.isEmpty()) return 0.0;
        if (a.equals(b)) return 1.0;
        if (a.length() >= 4 && b.length() >= 4 && (a.contains(b) || b.contains(a))) return 0.85;
        String[] ta = a.split("\\s+");
        String[] tb = b.split("\\s+");
        Set<String> setA = new HashSet<>(Arrays.asList(ta));
        Set<String> setB = new HashSet<>(Arrays.asList(tb));
        int shared = 0;
        for (String s : setA) {
            if (setB.contains(s)) shared++;
        }
        int denom = Math.max(setA.size(), setB.size());
        return denom > 0 ? ((double) shared / (double) denom) : 0.0;
    }

    private static boolean isProfileArtistCandidateMatch(String wantArtist, String canonicalAlias, String gotArtist) {
        String wantNorm = normalizeForMatch(wantArtist);
        String aliasNorm = normalizeForMatch(canonicalAlias);
        String gotNorm = normalizeForMatch(gotArtist);
        if (gotNorm.isEmpty()) return false;
        if (gotNorm.equals(wantNorm) || (!aliasNorm.isEmpty() && gotNorm.equals(aliasNorm))) {
            return true;
        }
        List<String> gotParts = splitArtists(gotArtist);
        for (String part : gotParts) {
            if (part.equals(wantNorm) || (!aliasNorm.isEmpty() && part.equals(aliasNorm))) {
                return true;
            }
        }
        // When disambiguating via a confirmed seed track, allow a single-token stage name like
        // "Shervin" to match the full artist name "Shervin Hajipour".
        if (!wantNorm.isEmpty() && !wantNorm.contains(" ") && gotNorm.startsWith(wantNorm + " ")) {
            return true;
        }
        return false;
    }

    @PluginMethod
    public void lookupArtistProfile(PluginCall call) {
        final String rawArtist = call.getString("artist", "");
        final String rawSeedTitle = call.getString("seedTitle", "");
        final String artist = cleanArtistName(rawArtist);
        if (artist.isEmpty()
            || artist.equalsIgnoreCase("youtube")
            || artist.equalsIgnoreCase("soundcloud")
            || artist.equalsIgnoreCase("spotify")
            || artist.equalsIgnoreCase("unknown artist")) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("found", false);
            empty.put("heroImageUrl", "");
            empty.put("albums", new JSONArray());
            empty.put("playlists", new JSONArray());
            empty.put("tracks", new JSONArray());
            call.resolve(empty);
            return;
        }

        final String canonicalAlias = resolveCanonicalPersianArtistAlias(artist);
        final String lookupArtist = !canonicalAlias.isEmpty() ? canonicalAlias : artist;
        String cleanedSeed = stripLeadingArtist(rawSeedTitle, artist);
        cleanedSeed = stripLeadingArtist(cleanedSeed, artist);
        if (!canonicalAlias.isEmpty()) {
            cleanedSeed = stripLeadingArtist(cleanedSeed, canonicalAlias);
        }
        cleanedSeed = cleanQueryNoise(cleanedSeed);
        // Strip appended bilingual Persian/Arabic subtitle (e.g. "Vali Man شروین - ولی من" -> "Vali Man")
        // so Apple Music / Deezer seed lookups match the canonical Latin catalog track.
        String latinOnlySeed = cleanedSeed
            .replaceAll("[\\u0600-\\u06FF\\u0750-\\u077F\\uFB50-\\uFDFF\\uFE70-\\uFEFF\\u200c]+", " ")
            .replaceAll("^\\s*[\\-\\u2013\\u2014|/:]+\\s*|\\s*[\\-\\u2013\\u2014|/:]+\\s*$", "")
            .replaceAll("\\s+", " ")
            .trim();
        if (latinOnlySeed.matches(".*[A-Za-z]{2,}.*")) {
            cleanedSeed = latinOnlySeed;
        }
        final String cleanSeedTitle = cleanedSeed;
        final String artistNormKey = normalizeForMatch(lookupArtist);
        final String origArtistNormKey = normalizeForMatch(artist);
        final String seedNormKey = normalizeForMatch(cleanSeedTitle);
        final String cacheKey = artistNormKey;
        final String scopedProfileCacheKey = seedNormKey.isEmpty() ? cacheKey : (cacheKey + "::" + seedNormKey);
        synchronized (ARTIST_PROFILE_LRU_CACHE) {
            ArtistProfileCacheEntry cached = ARTIST_PROFILE_LRU_CACHE.get(scopedProfileCacheKey);
            if (cached != null) {
                call.resolve(serializeArtistProfileEntry(true, cached));
                return;
            }
        }

        IO_EXECUTOR.execute(() -> {
            final boolean[] anyResponded = new boolean[] { false };
            final Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", CANVAS_UA);

            final long[] deezerArtistIdRef = new long[] { 0L };
            final long[] fansRef = new long[] { 0L };
            final String[] matchedArtistNameRef = new String[] { lookupArtist };
            final String[] heroImageUrlRef = new String[] { "" };
            final String[] imageSourceRef = new String[] { "" };
            final List<JSONObject> albumEntries = Collections.synchronizedList(new ArrayList<>());
            final List<JSONObject> appleAlbumEntries = Collections.synchronizedList(new ArrayList<>());
            final List<JSONObject> playlistEntries = Collections.synchronizedList(new ArrayList<>());
            final List<JSONObject> deezerTrackEntries = Collections.synchronizedList(new ArrayList<>());
            final List<JSONObject> appleTrackEntries = Collections.synchronizedList(new ArrayList<>());
            final String[] applePortraitRef = new String[] { "" };
            final String[] appleMatchedNameRef = new String[] { "" };
            final boolean[] appleMatchedBySeed = new boolean[] { false };
            final boolean[] deezerMatchedBySeed = new boolean[] { false };

            final long overallDeadlineMs = System.currentTimeMillis() + 3000L;

            Future<?> deezerFuture = COVER_BATCH_EXECUTOR.submit(() -> {
                try {
                    Future<String> parallelArtistSearch = null;
                    if (!cleanSeedTitle.isEmpty()) {
                        final String artistSearchUrlParallel = DEEZER_API_URL + "/search/artist?q="
                            + URLEncoder.encode(lookupArtist.trim(), "UTF-8") + "&limit=8";
                        parallelArtistSearch = COVER_BATCH_EXECUTOR.submit(() ->
                            httpGet(artistSearchUrlParallel, headers, 1400, 2000)
                        );
                        String seedQuery = (lookupArtist + " " + cleanSeedTitle).trim();
                        String trackSearchUrl = DEEZER_API_URL + "/search/track?q="
                            + URLEncoder.encode(seedQuery, "UTF-8") + "&limit=10";
                        String trackBody = httpGet(trackSearchUrl, headers, 1200, 1800);
                        if (trackBody != null && !trackBody.isEmpty()) {
                            anyResponded[0] = true;
                            JSONArray data = new JSONObject(trackBody).optJSONArray("data");
                            if (data != null) {
                                long bestArtId = 0L;
                                double bestScore = 0.0;
                                for (int i = 0; i < data.length(); i++) {
                                    JSONObject tr = data.optJSONObject(i);
                                    if (tr == null) continue;
                                    String trTitle = tr.optString("title", "").trim();
                                    double titleScore = computeNormalizedTokenOverlap(cleanSeedTitle, trTitle);
                                    if (titleScore < 0.55) continue;
                                    JSONObject artObj = tr.optJSONObject("artist");
                                    if (artObj == null) continue;
                                    long aid = artObj.optLong("id", 0L);
                                    String aName = artObj.optString("name", "").trim();
                                    if (aid <= 0L || aName.isEmpty()) continue;
                                    if (!isProfileArtistCandidateMatch(artist, canonicalAlias, aName)) continue;
                                    double rankBonus = normalizeForMatch(aName).equals(artistNormKey) ? 0.25 : 0.0;
                                    if (titleScore + rankBonus > bestScore) {
                                        bestScore = titleScore + rankBonus;
                                        bestArtId = aid;
                                    }
                                }
                                if (bestArtId > 0L) {
                                    String artDetailBody = httpGet(DEEZER_API_URL + "/artist/" + bestArtId, headers, 1200, 1800);
                                    if (artDetailBody != null && !artDetailBody.isEmpty()) {
                                        JSONObject chosen = new JSONObject(artDetailBody);
                                        if (chosen.optLong("id", 0L) > 0L) {
                                            deezerArtistIdRef[0] = chosen.optLong("id", 0L);
                                            fansRef[0] = chosen.optLong("nb_fan", 0L);
                                            String resolvedName = chosen.optString("name", "").trim();
                                            if (!resolvedName.isEmpty()) matchedArtistNameRef[0] = resolvedName;
                                            String picXl = chosen.optString("picture_xl", "");
                                            String picBig = chosen.optString("picture_big", "");
                                            if (isValidArtistPortraitUrl(picXl)) {
                                                heroImageUrlRef[0] = picXl;
                                                imageSourceRef[0] = "deezer";
                                            } else if (isValidArtistPortraitUrl(picBig)) {
                                                heroImageUrlRef[0] = picBig;
                                                imageSourceRef[0] = "deezer";
                                            }
                                            deezerMatchedBySeed[0] = true;
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if (deezerArtistIdRef[0] <= 0L) {
                        String artistBody = null;
                        if (parallelArtistSearch != null) {
                            try {
                                long rem = Math.max(250L, overallDeadlineMs - System.currentTimeMillis());
                                artistBody = parallelArtistSearch.get(rem, TimeUnit.MILLISECONDS);
                            } catch (Throwable ignored) {
                                parallelArtistSearch.cancel(true);
                            }
                        } else {
                            String artistSearchUrl = DEEZER_API_URL + "/search/artist?q="
                                + URLEncoder.encode(lookupArtist.trim(), "UTF-8") + "&limit=8";
                            artistBody = httpGet(artistSearchUrl, headers, 1400, 2000);
                        }
                        if (artistBody != null && !artistBody.isEmpty()) {
                            anyResponded[0] = true;
                            JSONArray data = new JSONObject(artistBody).optJSONArray("data");
                            if (data != null) {
                                JSONObject bestExact = null;
                                long bestExactFans = -1L;
                                JSONObject bestFallback = null;
                                long bestFallbackFans = -1L;
                                boolean allowFuzzyArtist = lookupArtist.trim().contains(" ") || artistNormKey.length() >= 8;

                                for (int i = 0; i < data.length(); i++) {
                                    JSONObject item = data.optJSONObject(i);
                                    if (item == null) continue;
                                    String gotName = item.optString("name", "");
                                    if (gotName.isEmpty()) continue;
                                    long gotFans = item.optLong("nb_fan", 0L);
                                    String gotKey = normalizeForMatch(gotName);
                                    if (gotKey.equals(artistNormKey) || (!origArtistNormKey.isEmpty() && gotKey.equals(origArtistNormKey))) {
                                        if (bestExact == null || gotFans > bestExactFans) {
                                            bestExact = item;
                                            bestExactFans = gotFans;
                                        }
                                    } else if (allowFuzzyArtist && isArtistMatch(lookupArtist, splitArtists(gotName))) {
                                        if (bestFallback == null || gotFans > bestFallbackFans) {
                                            bestFallback = item;
                                            bestFallbackFans = gotFans;
                                        }
                                    }
                                }

                                JSONObject chosen = bestExact != null ? bestExact : bestFallback;
                                if (chosen != null) {
                                    deezerArtistIdRef[0] = chosen.optLong("id", 0L);
                                    fansRef[0] = chosen.optLong("nb_fan", 0L);
                                    String resolvedName = chosen.optString("name", "").trim();
                                    if (!resolvedName.isEmpty()) matchedArtistNameRef[0] = resolvedName;

                                    String picXl = chosen.optString("picture_xl", "");
                                    String picBig = chosen.optString("picture_big", "");
                                    if (isValidArtistPortraitUrl(picXl)) {
                                        heroImageUrlRef[0] = picXl;
                                        imageSourceRef[0] = "deezer";
                                    } else if (isValidArtistPortraitUrl(picBig)) {
                                        heroImageUrlRef[0] = picBig;
                                        imageSourceRef[0] = "deezer";
                                    }
                                }
                            }
                        }
                    }
                } catch (Throwable ignored) {}

                final long dId = deezerArtistIdRef[0];
                final String resolvedArt = matchedArtistNameRef[0];
                final boolean singleWordTarget = !artistNormKey.contains(" ");
                List<Future<?>> dzSubTasks = new ArrayList<>();

                if (dId > 0L) {
                    dzSubTasks.add(COVER_BATCH_EXECUTOR.submit(() -> {
                        try {
                            String albumsUrl = DEEZER_API_URL + "/artist/" + dId + "/albums?limit=24";
                            String albumsBody = httpGet(albumsUrl, headers, 1400, 2000);
                            if (albumsBody != null && !albumsBody.isEmpty()) {
                                anyResponded[0] = true;
                                JSONArray data = new JSONObject(albumsBody).optJSONArray("data");
                                if (data != null) {
                                    List<JSONObject> albumList = new ArrayList<>();
                                    Set<String> seenAlbumTitles = new HashSet<>();
                                    for (int i = 0; i < data.length(); i++) {
                                        JSONObject item = data.optJSONObject(i);
                                        if (item == null) continue;
                                        long albId = item.optLong("id", 0L);
                                        String albTitle = item.optString("title", "").trim();
                                        if (albId <= 0L || albTitle.isEmpty()) continue;
                                        String dedupKey = normalizeForMatch(albTitle);
                                        if (!seenAlbumTitles.add(dedupKey)) continue;

                                        String cover = item.optString("cover_big", "");
                                        if (cover.isEmpty()) cover = item.optString("cover_xl", "");
                                        String releaseDate = item.optString("release_date", "").trim();
                                        String recordType = item.optString("record_type", "album").trim();

                                        JSONObject entry = new JSONObject();
                                        entry.put("id", String.valueOf(albId));
                                        entry.put("title", albTitle);
                                        entry.put("coverUrl", cover);
                                        entry.put("releaseDate", releaseDate);
                                        entry.put("recordType", recordType);
                                        entry.put("explicit", isDeezerTrackExplicit(item));
                                        entry.put("source", "deezer");
                                        albumList.add(entry);
                                    }
                                    Collections.sort(albumList, (a, b) -> b.optString("releaseDate", "").compareTo(a.optString("releaseDate", "")));
                                    albumEntries.addAll(albumList);
                                }
                            }
                        } catch (Throwable ignored) {}
                    }));

                    dzSubTasks.add(COVER_BATCH_EXECUTOR.submit(() -> {
                        try {
                            String topUrl = DEEZER_API_URL + "/artist/" + dId + "/top?limit=50";
                            String topBody = httpGet(topUrl, headers, 1400, 2000);
                            if (topBody != null && !topBody.isEmpty()) {
                                anyResponded[0] = true;
                                JSONArray data = new JSONObject(topBody).optJSONArray("data");
                                if (data != null) {
                                    for (int i = 0; i < data.length(); i++) {
                                        JSONObject tr = data.optJSONObject(i);
                                        if (tr == null) continue;
                                        long trId = tr.optLong("id", 0L);
                                        String title = tr.optString("title", "").trim();
                                        int durSec = tr.optInt("duration", 0);
                                        if (trId <= 0L || title.isEmpty() || durSec <= 15 || durSec > 900) continue;

                                        JSONObject artObj = tr.optJSONObject("artist");
                                        long trArtId = artObj != null ? artObj.optLong("id", 0L) : 0L;
                                        String trArtist = artObj != null ? artObj.optString("name", "").trim() : resolvedArt;
                                        if (trArtist.isEmpty()) trArtist = resolvedArt;

                                        JSONArray contribs = tr.optJSONArray("contributors");
                                        if (contribs != null && contribs.length() > 1) {
                                            List<String> names = new ArrayList<>();
                                            boolean hasTarget = (trArtId == dId);
                                            if (singleWordTarget && trArtId > 0L && trArtId != dId) {
                                                continue;
                                            }
                                            if (singleWordTarget) {
                                                JSONObject leadContrib = contribs.optJSONObject(0);
                                                long leadId = leadContrib != null ? leadContrib.optLong("id", 0L) : 0L;
                                                String leadName = leadContrib != null ? leadContrib.optString("name", "").trim() : "";
                                                if ((leadId > 0L && leadId != dId) || (!leadName.isEmpty() && !normalizeForMatch(leadName).equals(origArtistNormKey))) {
                                                    continue;
                                                }
                                            }
                                            for (int c = 0; c < contribs.length(); c++) {
                                                JSONObject cb = contribs.optJSONObject(c);
                                                if (cb == null) continue;
                                                String cn = cb.optString("name", "").trim();
                                                if (!cn.isEmpty()) names.add(cn);
                                                if (cb.optLong("id", 0L) == dId) hasTarget = true;
                                            }
                                            if (!hasTarget && !isArtistMatch(resolvedArt, splitArtists(trArtist))) continue;
                                            if (!names.isEmpty()) trArtist = String.join(", ", names);
                                        } else if (trArtId > 0L && trArtId != dId && !isArtistMatch(resolvedArt, splitArtists(trArtist))) {
                                            continue;
                                        }

                                        JSONObject albObj = tr.optJSONObject("album");
                                        String trAlbum = albObj != null ? albObj.optString("title", "").trim() : "Spotify";
                                        String trCover = "";
                                        if (albObj != null) {
                                            trCover = albObj.optString("cover_big", "");
                                            if (trCover.isEmpty()) trCover = albObj.optString("cover_xl", "");
                                        }

                                        String trRel = tr.optString("release_date", "").trim();
                                        if (trRel.isEmpty() && albObj != null) {
                                            trRel = albObj.optString("release_date", "").trim();
                                        }

                                        JSONObject entry = new JSONObject();
                                        entry.put("id", "ext-spotify-dz-" + trId);
                                        entry.put("title", title);
                                        entry.put("artistName", trArtist);
                                        entry.put("album", trAlbum.isEmpty() ? "Spotify" : trAlbum);
                                        entry.put("coverUrl", trCover);
                                        entry.put("durationSec", durSec);
                                        if (!trRel.isEmpty()) entry.put("releaseDate", trRel);
                                        entry.put("explicit", isDeezerTrackExplicit(tr));
                                        entry.put("source", "spotify");
                                        deezerTrackEntries.add(entry);
                                    }
                                }
                            }
                        } catch (Throwable ignored) {}
                    }));
                }

                dzSubTasks.add(COVER_BATCH_EXECUTOR.submit(() -> {
                    try {
                        String plSearchUrl = DEEZER_API_URL + "/search/playlist?q="
                            + URLEncoder.encode(lookupArtist.trim(), "UTF-8") + "&limit=8";
                        String plBody = httpGet(plSearchUrl, headers, 1100, 1500);
                        if (plBody != null && !plBody.isEmpty()) {
                            anyResponded[0] = true;
                            JSONArray data = new JSONObject(plBody).optJSONArray("data");
                            if (data != null) {
                                final List<JSONObject> scoredPlaylists = new ArrayList<>();
                                final Map<JSONObject, Integer> plScoreMap = new HashMap<>();
                                for (int i = 0; i < data.length(); i++) {
                                    JSONObject item = data.optJSONObject(i);
                                    if (item == null) continue;
                                    long plId = item.optLong("id", 0L);
                                    String plTitle = item.optString("title", "").trim();
                                    int nbTracks = item.optInt("nb_tracks", 0);
                                    if (plId <= 0L || plTitle.isEmpty() || nbTracks < 5) continue;

                                    String plNorm = normalizeForMatch(plTitle);
                                    if (!containsWholeWordPhrase(plNorm, cacheKey)) continue;

                                    String cover = item.optString("picture_big", "");
                                    if (cover.isEmpty()) cover = item.optString("picture_xl", "");
                                    if (cover.isEmpty()) continue;

                                    JSONObject userObj = item.optJSONObject("user");
                                    String creator = userObj != null ? userObj.optString("name", "").trim() : "";

                                    int score = Math.min(nbTracks, 100);
                                    String lowerTitle = plTitle.toLowerCase(Locale.ROOT);
                                    if (plNorm.equals(cacheKey)) score += 120;
                                    if (lowerTitle.contains("this is") || lowerTitle.contains("complete") || lowerTitle.contains("essentials")) score += 80;
                                    if (lowerTitle.contains("best") || lowerTitle.contains("top") || lowerTitle.contains("hits")) score += 50;

                                    JSONObject plEntry = new JSONObject();
                                    plEntry.put("id", String.valueOf(plId));
                                    plEntry.put("title", plTitle);
                                    plEntry.put("coverUrl", cover);
                                    plEntry.put("trackCount", nbTracks);
                                    plEntry.put("creator", creator);
                                    plEntry.put("source", "deezer");
                                    scoredPlaylists.add(plEntry);
                                    plScoreMap.put(plEntry, score);
                                }

                                Collections.sort(scoredPlaylists, (a, b) -> Integer.compare(
                                    plScoreMap.containsKey(b) ? plScoreMap.get(b) : 0,
                                    plScoreMap.containsKey(a) ? plScoreMap.get(a) : 0
                                ));

                                List<Future<?>> verifyTasks = new ArrayList<>();
                                if (overallDeadlineMs - System.currentTimeMillis() >= 900L) {
                                    for (int i = 0; i < scoredPlaylists.size() && i < 2; i++) {
                                        final JSONObject cand = scoredPlaylists.get(i);
                                        final long candId = Long.parseLong(cand.optString("id", "0"));
                                        verifyTasks.add(COVER_BATCH_EXECUTOR.submit(() -> {
                                            if (verifyDeezerPlaylistForArtist(candId, dId, lookupArtist, cacheKey, headers)) {
                                                playlistEntries.add(cand);
                                            }
                                        }));
                                    }
                                    for (Future<?> vf : verifyTasks) {
                                        try {
                                            long rem = Math.max(150L, overallDeadlineMs - System.currentTimeMillis());
                                            vf.get(rem, TimeUnit.MILLISECONDS);
                                        } catch (Throwable ignored) {
                                            vf.cancel(true);
                                        }
                                    }
                                }
                            }
                        }
                    } catch (Throwable ignored) {}
                }));

                for (Future<?> subF : dzSubTasks) {
                    try {
                        long rem = Math.max(150L, overallDeadlineMs - System.currentTimeMillis());
                        subF.get(rem, TimeUnit.MILLISECONDS);
                    } catch (Throwable ignored) {
                        subF.cancel(true);
                    }
                }
            });

            Future<?> appleFuture = COVER_BATCH_EXECUTOR.submit(() -> {
                String appleArtName = lookupArtist;
                try {
                    long appleArtistId = 0L;
                    if (!cleanSeedTitle.isEmpty()) {
                        String seedTerm = (lookupArtist + " " + cleanSeedTitle).trim();
                        String amSeedUrl = ITUNES_SEARCH_URL
                            + "?term=" + URLEncoder.encode(seedTerm, "UTF-8")
                            + "&entity=song&limit=10";
                        String amSeedBody = httpGet(amSeedUrl, headers, 1200, 1800);
                        if (amSeedBody != null && !amSeedBody.isEmpty()) {
                            anyResponded[0] = true;
                            JSONArray seedRes = new JSONObject(amSeedBody).optJSONArray("results");
                            if (seedRes != null) {
                                double bestSeedScore = 0.0;
                                for (int i = 0; i < seedRes.length(); i++) {
                                    JSONObject r = seedRes.optJSONObject(i);
                                    if (r == null) continue;
                                    long aid = r.optLong("artistId", 0L);
                                    String gotArt = r.optString("artistName", "").trim();
                                    String gotTrack = r.optString("trackName", "").trim();
                                    if (aid <= 0L || gotArt.isEmpty() || gotTrack.isEmpty()) continue;
                                    double tScore = computeNormalizedTokenOverlap(cleanSeedTitle, gotTrack);
                                    if (tScore < 0.55) continue;
                                    if (!isProfileArtistCandidateMatch(artist, canonicalAlias, gotArt)) continue;
                                    double bonus = normalizeForMatch(gotArt).equals(artistNormKey) ? 0.25 : 0.0;
                                    if (tScore + bonus > bestSeedScore) {
                                        bestSeedScore = tScore + bonus;
                                        appleArtistId = aid;
                                        appleArtName = gotArt;
                                    }
                                }
                                if (appleArtistId > 0L) {
                                    appleMatchedBySeed[0] = true;
                                }
                            }
                        }
                    }

                    if (appleArtistId <= 0L) {
                        String amArtistUrl = ITUNES_SEARCH_URL
                            + "?term=" + URLEncoder.encode(lookupArtist.trim(), "UTF-8")
                            + "&entity=musicArtist&limit=8";
                        String amArtistBody = httpGet(amArtistUrl, headers, 1400, 2000);
                        if (amArtistBody != null && !amArtistBody.isEmpty()) {
                            anyResponded[0] = true;
                            JSONArray amRes = new JSONObject(amArtistBody).optJSONArray("results");
                            if (amRes != null) {
                                boolean allowFuzzyAm = lookupArtist.trim().contains(" ") || artistNormKey.length() >= 8;
                                for (int i = 0; i < amRes.length(); i++) {
                                    JSONObject r = amRes.optJSONObject(i);
                                    if (r == null) continue;
                                    String gotName = r.optString("artistName", "").trim();
                                    long aid = r.optLong("artistId", 0L);
                                    if (aid <= 0L) continue;
                                    String gotNorm = normalizeForMatch(gotName);
                                    if (gotNorm.equals(artistNormKey) || (!origArtistNormKey.isEmpty() && gotNorm.equals(origArtistNormKey))) {
                                        appleArtistId = aid;
                                        appleArtName = gotName;
                                        break;
                                    }
                                    if (appleArtistId == 0L && allowFuzzyAm && isArtistMatch(lookupArtist, splitArtists(gotName))) {
                                        appleArtistId = aid;
                                        appleArtName = gotName;
                                    }
                                }
                            }
                        }
                    }

                    if (!appleArtName.isEmpty()) {
                        appleMatchedNameRef[0] = appleArtName;
                    }

                    if (appleArtistId > 0L) {
                        final long resolvedAmId = appleArtistId;
                        final String resolvedAmName = appleArtName;
                        final String portraitQueryName = appleArtName;
                        Future<?> portraitF = COVER_BATCH_EXECUTOR.submit(() -> {
                            try {
                                String apPortrait = fetchAppleArtistPortraitUrl(portraitQueryName, anyResponded);
                                if (isValidArtistPortraitUrl(apPortrait)) {
                                    applePortraitRef[0] = apPortrait;
                                }
                            } catch (Throwable ignored) {}
                        });
                        Future<?> amSongsF = COVER_BATCH_EXECUTOR.submit(() -> {
                            try {
                                String amSongsUrl = "https://itunes.apple.com/lookup?id=" + resolvedAmId + "&entity=song&limit=50&sort=recent";
                                String amSongsBody = httpGet(amSongsUrl, headers, 1400, 2200);
                                if (amSongsBody != null && !amSongsBody.isEmpty()) {
                                    JSONArray songs = new JSONObject(amSongsBody).optJSONArray("results");
                                    if (songs != null) {
                                        for (int i = 0; i < songs.length(); i++) {
                                            JSONObject tr = songs.optJSONObject(i);
                                            if (tr == null) continue;
                                            if (!"track".equalsIgnoreCase(tr.optString("wrapperType", ""))) continue;
                                            long trArtistId = tr.optLong("artistId", 0L);
                                            String trArtist = tr.optString("artistName", "").trim();
                                            if (trArtistId > 0L && trArtistId != resolvedAmId && !isArtistMatch(resolvedAmName, splitArtists(trArtist))) {
                                                continue;
                                            }
                                            long trId = tr.optLong("trackId", 0L);
                                            String title = tr.optString("trackName", "").trim();
                                            int durSec = (int) Math.round(tr.optLong("trackTimeMillis", 0L) / 1000.0);
                                            if (trId <= 0L || title.isEmpty() || durSec <= 15 || durSec > 900) continue;

                                            String art = tr.optString("artworkUrl100", "").trim().replaceAll("\\d+x\\d+bb", "300x300bb");
                                            String relDate = tr.optString("releaseDate", "").trim();
                                            if (relDate.length() >= 10) relDate = relDate.substring(0, 10);

                                            JSONObject entry = new JSONObject();
                                            entry.put("id", "ext-spotify-am-" + trId);
                                            entry.put("title", title);
                                            entry.put("artistName", trArtist.isEmpty() ? resolvedAmName : trArtist);
                                            entry.put("album", tr.optString("collectionName", "").trim());
                                            entry.put("coverUrl", art);
                                            entry.put("durationSec", durSec);
                                            entry.put("releaseDate", relDate);
                                            entry.put("explicit", "explicit".equalsIgnoreCase(tr.optString("trackExplicitness", "")));
                                            entry.put("source", "spotify");
                                            appleTrackEntries.add(entry);
                                        }
                                    }
                                }
                            } catch (Throwable ignored) {}
                        });

                        Future<?> amAlbumsF = COVER_BATCH_EXECUTOR.submit(() -> {
                            try {
                                String amAlbUrl = "https://itunes.apple.com/lookup?id=" + resolvedAmId + "&entity=album&limit=16&sort=recent";
                                String amAlbBody = httpGet(amAlbUrl, headers, 1400, 2200);
                                if (amAlbBody != null && !amAlbBody.isEmpty()) {
                                    JSONArray colls = new JSONObject(amAlbBody).optJSONArray("results");
                                    if (colls != null) {
                                        Set<String> seenAmAlb = new HashSet<>();
                                        for (int i = 0; i < colls.length(); i++) {
                                            JSONObject col = colls.optJSONObject(i);
                                            if (col == null) continue;
                                            if (!"collection".equalsIgnoreCase(col.optString("wrapperType", ""))) continue;
                                            long colId = col.optLong("collectionId", 0L);
                                            String colTitle = col.optString("collectionName", "").trim();
                                            if (colId <= 0L || colTitle.isEmpty()) continue;
                                            String dedup = normalizeForMatch(colTitle);
                                            if (!seenAmAlb.add(dedup)) continue;

                                            String art = col.optString("artworkUrl100", "").trim().replaceAll("\\d+x\\d+bb", "300x300bb");
                                            String relDate = col.optString("releaseDate", "").trim();
                                            if (relDate.length() >= 10) relDate = relDate.substring(0, 10);
                                            int trkCnt = col.optInt("trackCount", 0);

                                            JSONObject entry = new JSONObject();
                                            entry.put("id", "am-" + colId);
                                            entry.put("title", colTitle);
                                            entry.put("coverUrl", art);
                                            entry.put("releaseDate", relDate);
                                            entry.put("recordType", trkCnt <= 3 ? "single" : "album");
                                            entry.put("explicit", "explicit".equalsIgnoreCase(col.optString("collectionExplicitness", "")));
                                            entry.put("source", "apple");
                                            appleAlbumEntries.add(entry);
                                        }
                                    }
                                }
                            } catch (Throwable ignored) {}
                        });

                        for (Future<?> af : Arrays.asList(amSongsF, amAlbumsF)) {
                            try {
                                long rem = Math.max(150L, overallDeadlineMs - System.currentTimeMillis());
                                af.get(rem, TimeUnit.MILLISECONDS);
                            } catch (Throwable ignored) {
                                af.cancel(true);
                            }
                        }
                        try {
                            long remPortrait = Math.min(1100L, Math.max(150L, overallDeadlineMs - System.currentTimeMillis()));
                            portraitF.get(remPortrait, TimeUnit.MILLISECONDS);
                        } catch (Throwable ignored) {
                            portraitF.cancel(true);
                        }
                    } else {
                        final String portraitQueryName = appleArtName;
                        Future<?> portraitF = COVER_BATCH_EXECUTOR.submit(() -> {
                            try {
                                String apPortrait = fetchAppleArtistPortraitUrl(portraitQueryName, anyResponded);
                                if (isValidArtistPortraitUrl(apPortrait)) {
                                    applePortraitRef[0] = apPortrait;
                                }
                            } catch (Throwable ignored) {}
                        });
                        try {
                            long remPortrait = Math.min(1100L, Math.max(150L, overallDeadlineMs - System.currentTimeMillis()));
                            portraitF.get(remPortrait, TimeUnit.MILLISECONDS);
                        } catch (Throwable ignored) {
                            portraitF.cancel(true);
                        }
                    }
                } catch (Throwable ignored) {}
            });

            for (Future<?> rootTask : Arrays.asList(deezerFuture, appleFuture)) {
                try {
                    long rem = Math.max(150L, overallDeadlineMs - System.currentTimeMillis());
                    rootTask.get(rem, TimeUnit.MILLISECONDS);
                } catch (Throwable ignored) {
                    rootTask.cancel(true);
                }
            }

            // Cross-provider homonym reconciliation:
            // When Apple Music confirmed a specific artist (via seed track or canonical alias),
            // strip polluted homonyms merged under single-word Deezer buckets (e.g. "Yas", "Shervin").
            Set<String> appleVerifiedTitleKeys = new HashSet<>();
            for (JSONObject tObj : appleTrackEntries) {
                String k = normalizeForMatch(tObj.optString("title", ""));
                if (!k.isEmpty()) appleVerifiedTitleKeys.add(k);
                String ak = normalizeForMatch(tObj.optString("album", ""));
                if (!ak.isEmpty()) appleVerifiedTitleKeys.add(ak);
            }
            for (JSONObject aObj : appleAlbumEntries) {
                String k = normalizeForMatch(aObj.optString("title", ""));
                if (!k.isEmpty()) appleVerifiedTitleKeys.add(k);
            }

            final boolean hasAppleConfirmation =
                appleMatchedBySeed[0] || (!canonicalAlias.isEmpty() && !appleTrackEntries.isEmpty());
            if (hasAppleConfirmation && !appleMatchedNameRef[0].isEmpty()) {
                matchedArtistNameRef[0] = appleMatchedNameRef[0];
            }

            if (hasAppleConfirmation && !appleVerifiedTitleKeys.isEmpty()) {
                int overlapCount = 0;
                for (JSONObject dt : deezerTrackEntries) {
                    String k = normalizeForMatch(dt.optString("title", ""));
                    if (appleVerifiedTitleKeys.contains(k) || (!seedNormKey.isEmpty() && computeNormalizedTokenOverlap(seedNormKey, k) >= 0.7)) {
                        overlapCount++;
                    }
                }
                for (JSONObject da : albumEntries) {
                    String k = normalizeForMatch(da.optString("title", ""));
                    if (appleVerifiedTitleKeys.contains(k) || (!seedNormKey.isEmpty() && computeNormalizedTokenOverlap(seedNormKey, k) >= 0.7)) {
                        overlapCount++;
                    }
                }

                boolean dzNameMoreGeneric = !normalizeForMatch(matchedArtistNameRef[0]).equals(origArtistNormKey)
                    && origArtistNormKey.length() <= 7;
                boolean singleWordOrDisambiguated =
                    !origArtistNormKey.contains(" ") || !deezerMatchedBySeed[0] || overlapCount == 0;

                if (overlapCount == 0 && !deezerMatchedBySeed[0]) {
                    deezerTrackEntries.clear();
                    albumEntries.clear();
                    playlistEntries.clear();
                    if (!applePortraitRef[0].isEmpty()) {
                        heroImageUrlRef[0] = applePortraitRef[0];
                        imageSourceRef[0] = "apple";
                    }
                } else if (singleWordOrDisambiguated || dzNameMoreGeneric) {
                    if (dzNameMoreGeneric) {
                        playlistEntries.clear();
                        if (!applePortraitRef[0].isEmpty()) {
                            heroImageUrlRef[0] = applePortraitRef[0];
                            imageSourceRef[0] = "apple";
                        }
                    }
                    List<JSONObject> keptDzTracks = new ArrayList<>();
                    for (JSONObject dt : deezerTrackEntries) {
                        String tk = normalizeForMatch(dt.optString("title", ""));
                        String ak = normalizeForMatch(dt.optString("album", ""));
                        if (appleVerifiedTitleKeys.contains(tk)
                            || appleVerifiedTitleKeys.contains(ak)
                            || (!seedNormKey.isEmpty() && computeNormalizedTokenOverlap(seedNormKey, tk) >= 0.7)) {
                            keptDzTracks.add(dt);
                        }
                    }
                    deezerTrackEntries.clear();
                    deezerTrackEntries.addAll(keptDzTracks);

                    List<JSONObject> keptDzAlbums = new ArrayList<>();
                    for (JSONObject da : albumEntries) {
                        String ak = normalizeForMatch(da.optString("title", ""));
                        if (appleVerifiedTitleKeys.contains(ak)
                            || (!seedNormKey.isEmpty() && computeNormalizedTokenOverlap(seedNormKey, ak) >= 0.7)) {
                            keptDzAlbums.add(da);
                        }
                    }
                    albumEntries.clear();
                    albumEntries.addAll(keptDzAlbums);
                }
            }

            if (albumEntries.isEmpty() && !appleAlbumEntries.isEmpty()) {
                albumEntries.addAll(appleAlbumEntries);
            }

            if (heroImageUrlRef[0].isEmpty() && !applePortraitRef[0].isEmpty()) {
                heroImageUrlRef[0] = applePortraitRef[0];
                imageSourceRef[0] = "apple";
            }

            JSONArray albums = new JSONArray();
            for (JSONObject obj : albumEntries) {
                albums.put(obj);
            }
            JSONArray playlists = new JSONArray();
            for (JSONObject pl : playlistEntries) {
                playlists.put(pl);
            }
            // Build releaseDate lookup maps so Deezer tracks inherit exact YYYY-MM-DD dates
            Map<String, String> albumRelMap = new HashMap<>();
            for (JSONObject aObj : appleAlbumEntries) {
                String ak = normalizeForMatch(aObj.optString("title", ""));
                String rd = aObj.optString("releaseDate", "").trim();
                if (!ak.isEmpty() && !rd.isEmpty()) albumRelMap.put(ak, rd);
            }
            for (JSONObject aObj : albumEntries) {
                String ak = normalizeForMatch(aObj.optString("title", ""));
                String rd = aObj.optString("releaseDate", "").trim();
                if (!ak.isEmpty() && !rd.isEmpty() && !albumRelMap.containsKey(ak)) {
                    albumRelMap.put(ak, rd);
                }
            }
            Map<String, String> appleTrackRelMap = new HashMap<>();
            for (JSONObject tObj : appleTrackEntries) {
                String tk = normalizeForMatch(tObj.optString("title", ""));
                String rd = tObj.optString("releaseDate", "").trim();
                if (!tk.isEmpty() && !rd.isEmpty()) appleTrackRelMap.put(tk, rd);
            }
            for (JSONObject tObj : deezerTrackEntries) {
                if (tObj.optString("releaseDate", "").trim().isEmpty()) {
                    String tk = normalizeForMatch(tObj.optString("title", ""));
                    String ak = normalizeForMatch(tObj.optString("album", ""));
                    String rd = appleTrackRelMap.get(tk);
                    if (rd == null || rd.isEmpty()) rd = albumRelMap.get(ak);
                    if (rd != null && !rd.isEmpty()) {
                        try {
                            tObj.put("releaseDate", rd);
                        } catch (Throwable ignored) {}
                    }
                }
            }

            List<JSONObject> officialTracksList = new ArrayList<>();
            Set<String> seenTrackKeys = new HashSet<>();
            // Merge Apple Music FIRST so exact YYYY-MM-DD release dates take priority
            for (JSONObject tObj : appleTrackEntries) {
                String k = normalizeForMatch(tObj.optString("title", ""));
                if (!k.isEmpty() && seenTrackKeys.add(k)) {
                    officialTracksList.add(tObj);
                }
            }
            for (JSONObject tObj : deezerTrackEntries) {
                String k = normalizeForMatch(tObj.optString("title", ""));
                if (!k.isEmpty() && seenTrackKeys.add(k)) {
                    officialTracksList.add(tObj);
                }
            }
            Collections.sort(officialTracksList, (a, b) -> {
                String ra = a.optString("releaseDate", "").trim();
                String rb = b.optString("releaseDate", "").trim();
                if (!ra.isEmpty() && !rb.isEmpty()) return rb.compareTo(ra);
                if (!rb.isEmpty()) return 1;
                if (!ra.isEmpty()) return -1;
                return 0;
            });
            JSONArray officialTracks = new JSONArray();
            for (JSONObject tObj : officialTracksList) {
                officialTracks.put(tObj);
            }

            ArtistProfileCacheEntry result = new ArtistProfileCacheEntry(
                matchedArtistNameRef[0],
                heroImageUrlRef[0],
                fansRef[0],
                imageSourceRef[0],
                albums,
                playlists,
                officialTracks
            );

            if (anyResponded[0]) {
                synchronized (ARTIST_PROFILE_LRU_CACHE) {
                    ARTIST_PROFILE_LRU_CACHE.put(scopedProfileCacheKey, result);
                }
            }

            call.resolve(serializeArtistProfileEntry(anyResponded[0], result));
        });
    }

    @PluginMethod
    public void fetchArtistCollectionTracks(PluginCall call) {
        final String type = call.getString("type", "album");
        final String rawId = call.getString("id", "");
        final String fallbackArtist = call.getString("artistName", "");
        final String fallbackAlbum = call.getString("albumTitle", "");
        final String fallbackCover = call.getString("coverUrl", "");
        final String fallbackReleaseDate = call.getString("releaseDate", "");

        final String cleanId = rawId != null ? rawId.trim() : "";
        final boolean isAppleAlbum = "album".equals(type) && cleanId.matches("^am-\\d+$");
        if ((!cleanId.matches("^\\d+$") && !isAppleAlbum) || (!"album".equals(type) && !"playlist".equals(type))) {
            JSObject invalid = new JSObject();
            invalid.put("ok", false);
            invalid.put("tracks", new JSONArray());
            call.resolve(invalid);
            return;
        }

        IO_EXECUTOR.execute(() -> {
            JSONArray outTracks = new JSONArray();
            boolean ok = false;
            try {
                Map<String, String> headers = new HashMap<>();
                headers.put("User-Agent", CANVAS_UA);

                if (isAppleAlbum) {
                    String amId = cleanId.substring(3);
                    String endpoint = "https://itunes.apple.com/lookup?id=" + amId + "&entity=song&limit=50";
                    String body = httpGet(endpoint, headers, 5000, 9000);
                    if (body != null && !body.isEmpty()) {
                        ok = true;
                        JSONArray results = new JSONObject(body).optJSONArray("results");
                        if (results != null) {
                            for (int i = 0; i < results.length(); i++) {
                                JSONObject tr = results.optJSONObject(i);
                                if (tr == null) continue;
                                if (!"track".equalsIgnoreCase(tr.optString("wrapperType", ""))) continue;
                                long trId = tr.optLong("trackId", 0L);
                                String title = tr.optString("trackName", "").trim();
                                int durSec = (int) Math.round(tr.optLong("trackTimeMillis", 0L) / 1000.0);
                                if (trId <= 0L || title.isEmpty()) continue;

                                String trArtist = tr.optString("artistName", "").trim();
                                if (trArtist.isEmpty()) trArtist = fallbackArtist != null ? fallbackArtist : "";
                                String trAlbum = tr.optString("collectionName", "").trim();
                                if (trAlbum.isEmpty()) trAlbum = fallbackAlbum != null ? fallbackAlbum : "";
                                String trCover = tr.optString("artworkUrl100", "").trim().replaceAll("\\d+x\\d+bb", "300x300bb");
                                if (trCover.isEmpty() && fallbackCover != null) trCover = fallbackCover;
                                String relDate = tr.optString("releaseDate", "").trim();
                                if (relDate.length() >= 10) {
                                    relDate = relDate.substring(0, 10);
                                } else if (fallbackReleaseDate != null && !fallbackReleaseDate.isEmpty()) {
                                    relDate = fallbackReleaseDate;
                                }

                                JSONObject item = new JSONObject();
                                item.put("id", "ext-spotify-am-" + trId);
                                item.put("title", title);
                                item.put("artistName", trArtist);
                                item.put("album", trAlbum);
                                item.put("coverUrl", trCover);
                                item.put("durationSec", durSec);
                                item.put("explicit", "explicit".equalsIgnoreCase(tr.optString("trackExplicitness", "")));
                                if (!relDate.isEmpty()) {
                                    item.put("releaseDate", relDate);
                                }
                                outTracks.put(item);
                            }
                        }
                    }
                } else {
                    String endpoint = "playlist".equals(type)
                        ? (DEEZER_API_URL + "/playlist/" + cleanId + "/tracks?limit=50")
                        : (DEEZER_API_URL + "/album/" + cleanId + "/tracks?limit=50");
                    String body = httpGet(endpoint, headers, 5000, 9000);
                    if (body != null && !body.isEmpty()) {
                        ok = true;
                        JSONArray data = new JSONObject(body).optJSONArray("data");
                        if (data != null) {
                            for (int i = 0; i < data.length(); i++) {
                                JSONObject tr = data.optJSONObject(i);
                                if (tr == null) continue;
                                long trId = tr.optLong("id", 0L);
                                String title = tr.optString("title", "").trim();
                                if (trId <= 0L || title.isEmpty()) continue;

                                JSONObject artObj = tr.optJSONObject("artist");
                                String trArtist = artObj != null ? artObj.optString("name", "").trim() : "";
                                if (trArtist.isEmpty()) trArtist = fallbackArtist != null ? fallbackArtist : "";

                                JSONObject albObj = tr.optJSONObject("album");
                                String trAlbum = albObj != null ? albObj.optString("title", "").trim() : "";
                                if (trAlbum.isEmpty()) trAlbum = fallbackAlbum != null ? fallbackAlbum : "";

                                String trCover = "";
                                if (albObj != null) {
                                    trCover = albObj.optString("cover_big", "");
                                    if (trCover.isEmpty()) trCover = albObj.optString("cover_xl", "");
                                }
                                if (trCover.isEmpty() && fallbackCover != null) trCover = fallbackCover;

                                JSONObject item = new JSONObject();
                                item.put("id", String.valueOf(trId));
                                item.put("title", title);
                                item.put("artistName", trArtist);
                                item.put("album", trAlbum);
                                item.put("coverUrl", trCover);
                                item.put("durationSec", tr.optInt("duration", 0));
                                item.put("explicit", isDeezerTrackExplicit(tr));
                                if (fallbackReleaseDate != null && !fallbackReleaseDate.isEmpty()) {
                                    item.put("releaseDate", fallbackReleaseDate);
                                }
                                outTracks.put(item);
                            }
                        }
                    }
                }
            } catch (Throwable ignored) {}

            JSObject ret = new JSObject();
            ret.put("ok", ok);
            ret.put("tracks", outTracks);
            call.resolve(ret);
        });
    }

    private static boolean hasSharedNormalizedWord(String normA, String normB) {
        if (normA.isEmpty() || normB.isEmpty()) return false;
        if (normA.contains(normB) || normB.contains(normA)) return true;
        String[] toksA = normA.split("\\s+");
        for (String t : toksA) {
            if (t.length() >= 3 && normB.contains(t)) return true;
        }
        return false;
    }

    private static String resolveSingleTrackCover(String rawTitle, String rawArtist, Map<String, String> headers) {
        String artist = cleanArtistName(rawArtist);
        String title = cleanQueryNoise(stripLeadingArtist(rawTitle, artist));
        if (title.isEmpty()) return "";

        boolean genericArtist = artist.isEmpty()
            || artist.equalsIgnoreCase("spotify")
            || artist.equalsIgnoreCase("youtube")
            || artist.equalsIgnoreCase("soundcloud")
            || artist.equalsIgnoreCase("unknown artist");

        String titleNorm = normalizeForMatch(title);
        String artistNorm = genericArtist ? "" : normalizeForMatch(artist);
        String cacheKey = artistNorm + "|" + titleNorm;

        synchronized (TRACK_COVER_LRU_CACHE) {
            String hit = TRACK_COVER_LRU_CACHE.get(cacheKey);
            if (hit != null) return hit;
        }

        String resolvedCover = "";
        boolean responded = false;
        List<String> wantedArtists = splitArtists(artist);
        String primaryArtist = (!genericArtist && !wantedArtists.isEmpty()) ? wantedArtists.get(0) : "";
        String q = (genericArtist ? title : (artist + " " + title)).trim();
        String primaryQuery = (!genericArtist && !primaryArtist.isEmpty() && wantedArtists.size() > 1)
            ? (primaryArtist + " " + title).trim()
            : q;

        // 1. Primary: Deezer Search API (fast 500px/1000px square artwork, zero auth).
        // Start directly with primaryArtist query on multi-artist collab tracks because Deezer often
        // indexes under the lead artist alone and full comma-separated queries can miss or stall.
        String[] deezerQueries = primaryQuery.equals(q) ? new String[]{q} : new String[]{primaryQuery, q};
        for (String dzQuery : deezerQueries) {
            if (!resolvedCover.isEmpty()) break;
            try {
                String dzUrl = DEEZER_API_URL + "/search?q=" + URLEncoder.encode(dzQuery, "UTF-8") + "&limit=5";
                String dzBody = httpGet(dzUrl, headers, 3500, 5000);
                if (dzBody != null && !dzBody.isEmpty()) {
                    responded = true;
                    JSONArray data = new JSONObject(dzBody).optJSONArray("data");
                    if (data != null && data.length() > 0) {
                        String exactCover = "";
                        String artistCover = "";
                        for (int i = 0; i < data.length(); i++) {
                            JSONObject item = data.optJSONObject(i);
                            if (item == null) continue;
                            JSONObject alb = item.optJSONObject("album");
                            if (alb == null) continue;
                            String candCover = alb.optString("cover_big", "");
                            if (candCover.isEmpty()) candCover = alb.optString("cover_xl", "");
                            if (!candCover.startsWith("http")) continue;

                            String gotTitle = normalizeForMatch(item.optString("title", ""));
                            JSONObject artObj = item.optJSONObject("artist");
                            String gotArtist = artObj != null ? artObj.optString("name", "") : "";
                            List<String> gotSplit = splitArtists(gotArtist);
                            boolean titleOk = hasSharedNormalizedWord(titleNorm, gotTitle);
                            boolean artistOk = genericArtist
                                || isArtistMatch(artist, gotSplit)
                                || (titleOk && !primaryArtist.isEmpty() && isArtistMatch(primaryArtist, gotSplit));

                            if (artistOk && titleOk) {
                                exactCover = candCover;
                                break;
                            }
                            if (artistOk && artistCover.isEmpty()) {
                                artistCover = candCover;
                            }
                        }
                        resolvedCover = !exactCover.isEmpty() ? exactCover : artistCover;
                    }
                }
            } catch (Throwable ignored) {}
        }

        // 2. Fallback: Apple Music / iTunes Search API
        if (resolvedCover.isEmpty()) {
            try {
                String itUrl = ITUNES_SEARCH_URL + "?term=" + URLEncoder.encode(primaryQuery, "UTF-8") + "&entity=song&limit=5";
                String itBody = httpGet(itUrl, headers, 3500, 5000);
                if (itBody != null && !itBody.isEmpty()) {
                    responded = true;
                    JSONArray res = new JSONObject(itBody).optJSONArray("results");
                    if (res != null) {
                        for (int i = 0; i < res.length(); i++) {
                            JSONObject item = res.optJSONObject(i);
                            if (item == null) continue;
                            String art = item.optString("artworkUrl100", "").trim();
                            if (!art.startsWith("http")) continue;
                            String gotArtist = item.optString("artistName", "");
                            String gotTitle = normalizeForMatch(item.optString("trackName", ""));
                            List<String> gotSplit = splitArtists(gotArtist);
                            boolean titleOk = hasSharedNormalizedWord(titleNorm, gotTitle);
                            boolean artistOk = genericArtist
                                || isArtistMatch(artist, gotSplit)
                                || (titleOk && !primaryArtist.isEmpty() && isArtistMatch(primaryArtist, gotSplit));
                            if (artistOk && titleOk) {
                                resolvedCover = art.replaceAll("\\d+x\\d+bb", "600x600bb");
                                break;
                            }
                        }
                    }
                }
            } catch (Throwable ignored) {}
        }

        if (responded && !resolvedCover.isEmpty()) {
            synchronized (TRACK_COVER_LRU_CACHE) {
                TRACK_COVER_LRU_CACHE.put(cacheKey, resolvedCover);
            }
        }
        return resolvedCover;
    }

    @PluginMethod
    public void resolveTrackCovers(PluginCall call) {
        JSONArray rawTracks = call.getArray("tracks");
        if (rawTracks == null || rawTracks.length() == 0) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("covers", new JSObject());
            call.resolve(empty);
            return;
        }

        final int cap = Math.min(24, rawTracks.length());
        final List<String[]> items = new ArrayList<>(cap);
        for (int i = 0; i < cap; i++) {
            JSONObject obj = rawTracks.optJSONObject(i);
            if (obj == null) continue;
            String id = obj.optString("id", "").trim();
            String title = obj.optString("title", "").trim();
            String artist = obj.optString("artist", "").trim();
            if (!id.isEmpty() && !title.isEmpty()) {
                items.add(new String[] { id, title, artist });
            }
        }

        if (items.isEmpty()) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("covers", new JSObject());
            call.resolve(empty);
            return;
        }

        IO_EXECUTOR.execute(() -> {
            final Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", CANVAS_UA);
            final Map<String, String> resolvedMap = new ConcurrentHashMap<>();
            // Isolate inner cover resolution tasks on COVER_BATCH_EXECUTOR so outer IO_EXECUTOR
            // threads never deadlock when waiting on concurrent track/artist lookups.
            CompletionService<Void> ecs = new ExecutorCompletionService<>(COVER_BATCH_EXECUTOR);
            List<Future<Void>> futures = new ArrayList<>(items.size());

            for (final String[] entry : items) {
                futures.add(ecs.submit((Callable<Void>) () -> {
                    String cov = resolveSingleTrackCover(entry[1], entry[2], headers);
                    if (cov != null && !cov.isEmpty()) {
                        resolvedMap.put(entry[0], cov);
                    }
                    return null;
                }));
            }

            long deadlineMs = System.currentTimeMillis() + 6500L;
            for (int i = 0; i < futures.size(); i++) {
                long remainingMs = Math.max(200L, deadlineMs - System.currentTimeMillis());
                try {
                    Future<Void> done = ecs.poll(remainingMs, java.util.concurrent.TimeUnit.MILLISECONDS);
                    if (done == null) break;
                    done.get();
                } catch (Throwable ignored) {}
            }
            for (Future<Void> f : futures) {
                if (!f.isDone()) {
                    f.cancel(true);
                }
            }

            JSObject covers = new JSObject();
            for (Map.Entry<String, String> e : resolvedMap.entrySet()) {
                covers.put(e.getKey(), e.getValue());
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("covers", covers);
            call.resolve(ret);
        });
    }

    private static int parseIsoDurationSec(String iso) {
        if (iso == null || iso.isEmpty()) return 0;
        Matcher m = Pattern.compile("PT(?:(\\d+)H)?(?:(\\d+)M)?(?:(\\d+)S)?", Pattern.CASE_INSENSITIVE).matcher(iso);
        if (!m.find()) return 0;
        int h = m.group(1) != null ? Integer.parseInt(m.group(1)) : 0;
        int min = m.group(2) != null ? Integer.parseInt(m.group(2)) : 0;
        int s = m.group(3) != null ? Integer.parseInt(m.group(3)) : 0;
        return h * 3600 + min * 60 + s;
    }

    private static String extractSpotifyCoverUrl(JSONObject ent) {
        if (ent == null) return "";
        JSONObject coverArt = ent.optJSONObject("coverArt");
        if (coverArt != null) {
            JSONArray sources = coverArt.optJSONArray("sources");
            if (sources != null && sources.length() > 0) {
                for (int i = 0; i < sources.length(); i++) {
                    JSONObject s = sources.optJSONObject(i);
                    String u = s != null ? s.optString("url", "").trim() : "";
                    if (!u.isEmpty()) return u;
                }
            }
        }
        JSONObject vi = ent.optJSONObject("visualIdentity");
        if (vi != null) {
            JSONArray imgs = vi.optJSONArray("image");
            if (imgs != null && imgs.length() > 0) {
                for (int i = 0; i < imgs.length(); i++) {
                    JSONObject im = imgs.optJSONObject(i);
                    String u = im != null ? im.optString("url", "").trim() : "";
                    if (!u.isEmpty()) return u;
                }
            }
        }
        return "";
    }

    @PluginMethod
    public void resolveExternalLink(PluginCall call) {
        final String rawUrl = call.getString("url", "").trim();
        if (rawUrl.isEmpty() || !rawUrl.startsWith("http")) {
            JSObject invalid = new JSObject();
            invalid.put("ok", false);
            call.resolve(invalid);
            return;
        }

        IO_EXECUTOR.execute(() -> {
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", CANVAS_UA);
            headers.put("Accept-Language", "en-US,en;q=0.9");

            try {
                URL parsed = new URL(rawUrl);
                String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.ROOT) : "";
                String path = parsed.getPath() != null ? parsed.getPath() : "";
                String query = parsed.getQuery() != null ? parsed.getQuery() : "";

                // 1. Apple Music: song, album?i=songId, album, or playlist
                if (host.contains("music.apple.com")) {
                    String iParam = "";
                    Matcher qi = Pattern.compile("(?:^|&)i=(\\d+)(?:&|$)").matcher(query);
                    if (qi.find()) iParam = qi.group(1);

                    Matcher songPath = Pattern.compile("/song/(?:[^/]+/)?(\\d+)").matcher(path);
                    Matcher albumPath = Pattern.compile("/album/(?:[^/]+/)?(\\d+)").matcher(path);
                    Matcher playlistPath = Pattern.compile("/playlist/(?:[^/]+/)?(pl\\.[a-zA-Z0-9._-]+|\\d+)").matcher(path);

                    String targetTrackId = !iParam.isEmpty() ? iParam : (songPath.find() ? songPath.group(1) : "");
                    if (!targetTrackId.isEmpty()) {
                        String body = httpGet("https://itunes.apple.com/lookup?id=" + targetTrackId, headers, 4500, 7500);
                        if (body != null && !body.isEmpty()) {
                            JSONArray results = new JSONObject(body).optJSONArray("results");
                            if (results != null) {
                                for (int i = 0; i < results.length(); i++) {
                                    JSONObject item = results.optJSONObject(i);
                                    if (item == null) continue;
                                    String title = item.optString("trackName", "").trim();
                                    String artist = item.optString("artistName", "").trim();
                                    if (title.isEmpty()) continue;
                                    String cover = item.optString("artworkUrl100", "").trim().replaceAll("\\d+x\\d+bb", "600x600bb");
                                    int durSec = Math.max(1, (int) Math.round(item.optLong("trackTimeMillis", 0L) / 1000.0));
                                    String relDate = item.optString("releaseDate", "").trim();
                                    if (relDate.length() >= 10) relDate = relDate.substring(0, 10);

                                    JSObject tr = new JSObject();
                                    tr.put("id", "ext-apple-" + targetTrackId);
                                    tr.put("title", title);
                                    tr.put("artistName", artist.isEmpty() ? "Apple Music" : artist);
                                    tr.put("album", item.optString("collectionName", "Apple Music").trim());
                                    tr.put("coverUrl", cover);
                                    tr.put("durationSec", durSec);
                                    tr.put("releaseDate", relDate);
                                    tr.put("explicit", "explicit".equalsIgnoreCase(item.optString("trackExplicitness", "")));
                                    tr.put("pageUrl", rawUrl);
                                    tr.put("source", "apple");

                                    JSArray arr = new JSArray();
                                    arr.put(tr);
                                    JSObject pl = new JSObject();
                                    pl.put("id", "ext-pl-apple-" + targetTrackId);
                                    pl.put("title", title);
                                    pl.put("creator", artist.isEmpty() ? "Apple Music" : artist);
                                    pl.put("coverUrl", cover);
                                    pl.put("source", "apple");
                                    pl.put("sourceUrl", rawUrl);

                                    JSObject ret = new JSObject();
                                    ret.put("ok", true);
                                    ret.put("kind", "track");
                                    ret.put("playlist", pl);
                                    ret.put("tracks", arr);
                                    call.resolve(ret);
                                    return;
                                }
                            }
                        }
                    } else if (albumPath.find()) {
                        String albumId = albumPath.group(1);
                        String body = httpGet("https://itunes.apple.com/lookup?id=" + albumId + "&entity=song&limit=100", headers, 5000, 8500);
                        if (body != null && !body.isEmpty()) {
                            JSONArray results = new JSONObject(body).optJSONArray("results");
                            if (results != null && results.length() > 0) {
                                String colTitle = "";
                                String colArtist = "Apple Music";
                                String colCover = "";
                                JSArray arr = new JSArray();
                                for (int i = 0; i < results.length(); i++) {
                                    JSONObject item = results.optJSONObject(i);
                                    if (item == null) continue;
                                    if ("collection".equalsIgnoreCase(item.optString("wrapperType", ""))) {
                                        colTitle = item.optString("collectionName", "").trim();
                                        colArtist = item.optString("artistName", "Apple Music").trim();
                                        colCover = item.optString("artworkUrl100", "").trim().replaceAll("\\d+x\\d+bb", "600x600bb");
                                        continue;
                                    }
                                    if (!"track".equalsIgnoreCase(item.optString("wrapperType", ""))) continue;
                                    long tid = item.optLong("trackId", 0L);
                                    String title = item.optString("trackName", "").trim();
                                    String artist = item.optString("artistName", colArtist).trim();
                                    if (tid <= 0L || title.isEmpty()) continue;
                                    String cover = item.optString("artworkUrl100", "").trim().replaceAll("\\d+x\\d+bb", "600x600bb");
                                    if (cover.isEmpty()) cover = colCover;
                                    int durSec = Math.max(1, (int) Math.round(item.optLong("trackTimeMillis", 0L) / 1000.0));
                                    String relDate = item.optString("releaseDate", "").trim();
                                    if (relDate.length() >= 10) relDate = relDate.substring(0, 10);

                                    JSObject tr = new JSObject();
                                    tr.put("id", "ext-apple-" + tid);
                                    tr.put("title", title);
                                    tr.put("artistName", artist);
                                    tr.put("album", colTitle.isEmpty() ? item.optString("collectionName", "Apple Music") : colTitle);
                                    tr.put("coverUrl", cover);
                                    tr.put("durationSec", durSec);
                                    tr.put("releaseDate", relDate);
                                    tr.put("explicit", "explicit".equalsIgnoreCase(item.optString("trackExplicitness", "")));
                                    tr.put("pageUrl", item.optString("trackViewUrl", rawUrl));
                                    tr.put("source", "apple");
                                    arr.put(tr);
                                }
                                if (arr.length() > 0) {
                                    JSObject pl = new JSObject();
                                    pl.put("id", "ext-pl-apple-al-" + albumId);
                                    pl.put("title", colTitle.isEmpty() ? "Apple Music Album" : colTitle);
                                    pl.put("creator", colArtist);
                                    pl.put("coverUrl", colCover);
                                    pl.put("source", "apple");
                                    pl.put("sourceUrl", rawUrl);
                                    JSObject ret = new JSObject();
                                    ret.put("ok", true);
                                    ret.put("kind", "playlist");
                                    ret.put("playlist", pl);
                                    ret.put("tracks", arr);
                                    call.resolve(ret);
                                    return;
                                }
                            }
                        }
                    } else if (playlistPath.find()) {
                        String plId = playlistPath.group(1);
                        String html = httpGet(rawUrl, headers, 5500, 9500);
                        if (html != null && !html.isEmpty()) {
                            Matcher ldM = Pattern.compile("<script[^>]*type=[\"']application/ld\\+json[\"'][^>]*>([\\s\\S]*?)</script>", Pattern.CASE_INSENSITIVE).matcher(html);
                            JSONObject playlistObj = null;
                            while (ldM.find()) {
                                try {
                                    JSONObject candidate = new JSONObject(ldM.group(1).trim());
                                    if (candidate.has("track") && candidate.optJSONArray("track") != null) {
                                        playlistObj = candidate;
                                        break;
                                    }
                                } catch (Throwable ignored) {}
                            }
                            if (playlistObj != null) {
                                String plTitle = playlistObj.optString("name", "Apple Music Playlist").trim();
                                String plCover = "";
                                JSONArray rawTracks = playlistObj.optJSONArray("track");
                                List<String> songIds = new ArrayList<>();
                                Map<String, JSONObject> fallbackMeta = new LinkedHashMap<>();
                                if (rawTracks != null) {
                                    for (int i = 0; i < rawTracks.length() && songIds.size() < 80; i++) {
                                        JSONObject t = rawTracks.optJSONObject(i);
                                        if (t == null) continue;
                                        String tUrl = t.optString("url", "").trim();
                                        String tName = t.optString("name", "").trim();
                                        Matcher idM = Pattern.compile("/song/(?:[^/]+/)?(\\d+)").matcher(tUrl);
                                        String sid = idM.find() ? idM.group(1) : "";
                                        if (sid.isEmpty() || tName.isEmpty()) continue;
                                        songIds.add(sid);
                                        fallbackMeta.put(sid, t);
                                    }
                                }

                                Map<String, JSONObject> hydrated = new HashMap<>();
                                for (int off = 0; off < songIds.size(); off += 45) {
                                    int end = Math.min(songIds.size(), off + 45);
                                    StringBuilder idsCsv = new StringBuilder();
                                    for (int j = off; j < end; j++) {
                                        if (j > off) idsCsv.append(",");
                                        idsCsv.append(songIds.get(j));
                                    }
                                    String lookupBody = httpGet("https://itunes.apple.com/lookup?id=" + idsCsv, headers, 5000, 8500);
                                    if (lookupBody != null && !lookupBody.isEmpty()) {
                                        JSONArray resArr = new JSONObject(lookupBody).optJSONArray("results");
                                        if (resArr != null) {
                                            for (int r = 0; r < resArr.length(); r++) {
                                                JSONObject rObj = resArr.optJSONObject(r);
                                                if (rObj == null) continue;
                                                long rid = rObj.optLong("trackId", 0L);
                                                if (rid > 0L) hydrated.put(String.valueOf(rid), rObj);
                                            }
                                        }
                                    }
                                }

                                JSArray arr = new JSArray();
                                for (String sid : songIds) {
                                    JSONObject ldItem = fallbackMeta.get(sid);
                                    JSONObject itItem = hydrated.get(sid);
                                    String title = itItem != null ? itItem.optString("trackName", "").trim() : "";
                                    if (title.isEmpty() && ldItem != null) title = ldItem.optString("name", "").trim();
                                    if (title.isEmpty()) continue;

                                    String artist = itItem != null ? itItem.optString("artistName", "").trim() : "";
                                    if (artist.isEmpty()) artist = "Apple Music";
                                    String cover = itItem != null
                                        ? itItem.optString("artworkUrl100", "").trim().replaceAll("\\d+x\\d+bb", "600x600bb")
                                        : "";
                                    if (cover.isEmpty() && ldItem != null) {
                                        JSONObject audioObj = ldItem.optJSONObject("audio");
                                        if (audioObj != null) cover = audioObj.optString("thumbnailUrl", "").trim();
                                    }
                                    if (plCover.isEmpty() && !cover.isEmpty()) plCover = cover;

                                    int durSec = itItem != null
                                        ? Math.max(1, (int) Math.round(itItem.optLong("trackTimeMillis", 0L) / 1000.0))
                                        : Math.max(1, parseIsoDurationSec(ldItem != null ? ldItem.optString("duration", "") : ""));
                                    String relDate = itItem != null ? itItem.optString("releaseDate", "").trim() : "";
                                    if (relDate.length() >= 10) relDate = relDate.substring(0, 10);

                                    JSObject tr = new JSObject();
                                    tr.put("id", "ext-apple-" + sid);
                                    tr.put("title", title);
                                    tr.put("artistName", artist);
                                    tr.put("album", itItem != null ? itItem.optString("collectionName", plTitle).trim() : plTitle);
                                    tr.put("coverUrl", cover);
                                    tr.put("durationSec", durSec > 0 ? durSec : 180);
                                    tr.put("releaseDate", relDate);
                                    tr.put("explicit", itItem != null && "explicit".equalsIgnoreCase(itItem.optString("trackExplicitness", "")));
                                    tr.put("pageUrl", ldItem != null ? ldItem.optString("url", rawUrl) : rawUrl);
                                    tr.put("source", "apple");
                                    arr.put(tr);
                                }

                                if (arr.length() > 0) {
                                    JSObject pl = new JSObject();
                                    pl.put("id", "ext-pl-apple-" + plId);
                                    pl.put("title", plTitle);
                                    pl.put("creator", "Apple Music");
                                    pl.put("coverUrl", plCover);
                                    pl.put("source", "apple");
                                    pl.put("sourceUrl", rawUrl);
                                    JSObject ret = new JSObject();
                                    ret.put("ok", true);
                                    ret.put("kind", "playlist");
                                    ret.put("playlist", pl);
                                    ret.put("tracks", arr);
                                    call.resolve(ret);
                                    return;
                                }
                            }
                        }
                    }
                }

                // 2. Spotify: track / playlist / album via embed __NEXT_DATA__ (no CORS inside Java)
                if (host.contains("open.spotify.com")) {
                    Matcher spM = Pattern.compile("^/(?:intl-[a-z-]+/)?(track|playlist|album)/([a-zA-Z0-9]+)", Pattern.CASE_INSENSITIVE).matcher(path);
                    if (spM.find()) {
                        String spKind = spM.group(1).toLowerCase(Locale.ROOT);
                        String spId = spM.group(2);
                        String embedUrl = "https://open.spotify.com/embed/" + spKind + "/" + spId;
                        String html = httpGet(embedUrl, headers, 5000, 8500);
                        if (html != null && !html.isEmpty()) {
                            Matcher nd = Pattern.compile("<script[^>]*id=[\"']__NEXT_DATA__[\"'][^>]*>([\\s\\S]*?)</script>", Pattern.CASE_INSENSITIVE).matcher(html);
                            if (nd.find()) {
                                JSONObject root = new JSONObject(nd.group(1));
                                JSONObject ent = root.optJSONObject("props");
                                if (ent != null) ent = ent.optJSONObject("pageProps");
                                if (ent != null) ent = ent.optJSONObject("state");
                                if (ent != null) ent = ent.optJSONObject("data");
                                if (ent != null) ent = ent.optJSONObject("entity");

                                if (ent != null && "track".equals(spKind)) {
                                    String title = ent.optString("name", ent.optString("title", "")).trim();
                                    StringBuilder artistSb = new StringBuilder();
                                    JSONArray arts = ent.optJSONArray("artists");
                                    if (arts != null) {
                                        for (int i = 0; i < arts.length(); i++) {
                                            JSONObject a = arts.optJSONObject(i);
                                            String an = a != null ? a.optString("name", "").trim() : "";
                                            if (!an.isEmpty()) {
                                                if (artistSb.length() > 0) artistSb.append(", ");
                                                artistSb.append(an);
                                            }
                                        }
                                    }
                                    if (!title.isEmpty()) {
                                        String cover = extractSpotifyCoverUrl(ent);
                                        String artist = artistSb.length() > 0 ? artistSb.toString() : "Spotify";
                                        int durSec = Math.max(1, (int) Math.round(ent.optLong("duration", 0L) / 1000.0));
                                        String canonicalTrackUrl = "https://open.spotify.com/track/" + spId;
                                        JSObject tr = new JSObject();
                                        tr.put("id", "ext-spotify-" + spId);
                                        tr.put("title", title);
                                        tr.put("artistName", artist);
                                        tr.put("album", "Spotify");
                                        tr.put("coverUrl", cover);
                                        tr.put("durationSec", durSec > 0 ? durSec : 180);
                                        tr.put("explicit", ent.optBoolean("isExplicit", false));
                                        tr.put("pageUrl", canonicalTrackUrl);
                                        tr.put("source", "spotify");

                                        JSArray arr = new JSArray();
                                        arr.put(tr);
                                        JSObject pl = new JSObject();
                                        pl.put("id", "ext-pl-spotify-" + spId);
                                        pl.put("title", title);
                                        pl.put("creator", artist);
                                        pl.put("coverUrl", cover);
                                        pl.put("source", "spotify");
                                        pl.put("sourceUrl", canonicalTrackUrl);

                                        JSObject ret = new JSObject();
                                        ret.put("ok", true);
                                        ret.put("kind", "track");
                                        ret.put("playlist", pl);
                                        ret.put("tracks", arr);
                                        call.resolve(ret);
                                        return;
                                    }
                                } else if (ent != null) {
                                    String plTitle = ent.optString("name", "Spotify Playlist").trim();
                                    String plCreator = ent.optString("subtitle", "Spotify").trim();
                                    String plCover = extractSpotifyCoverUrl(ent);
                                    JSONArray tList = ent.optJSONArray("trackList");
                                    JSArray arr = new JSArray();
                                    if (tList != null) {
                                        for (int i = 0; i < tList.length() && arr.length() < 80; i++) {
                                            JSONObject ti = tList.optJSONObject(i);
                                            if (ti == null) continue;
                                            String tTitle = ti.optString("title", "").trim();
                                            String tArtist = ti.optString("subtitle", "").trim();
                                            String uri = ti.optString("uri", "").trim();
                                            if (tTitle.isEmpty()) continue;
                                            String tid = uri.startsWith("spotify:track:") ? uri.substring("spotify:track:".length()) : (spId + "-" + i);
                                            int durSec = Math.max(1, (int) Math.round(ti.optLong("duration", 0L) / 1000.0));
                                            JSObject tr = new JSObject();
                                            tr.put("id", "ext-spotify-" + tid);
                                            tr.put("title", tTitle);
                                            tr.put("artistName", tArtist.isEmpty() ? plCreator : tArtist);
                                            tr.put("album", plTitle);
                                            tr.put("coverUrl", plCover);
                                            tr.put("durationSec", durSec > 0 ? durSec : 180);
                                            tr.put("explicit", ti.optBoolean("isExplicit", false));
                                            tr.put("pageUrl", "https://open.spotify.com/track/" + tid);
                                            tr.put("source", "spotify");
                                            arr.put(tr);
                                        }
                                    }
                                    if (arr.length() > 0) {
                                        String canonicalUrl = "https://open.spotify.com/" + spKind + "/" + spId;
                                        JSObject pl = new JSObject();
                                        pl.put("id", "ext-pl-spotify-" + spId);
                                        pl.put("title", plTitle);
                                        pl.put("creator", plCreator.isEmpty() ? "Spotify" : plCreator);
                                        pl.put("coverUrl", plCover);
                                        pl.put("source", "spotify");
                                        pl.put("sourceUrl", canonicalUrl);

                                        JSObject ret = new JSObject();
                                        ret.put("ok", true);
                                        ret.put("kind", "playlist");
                                        ret.put("playlist", pl);
                                        ret.put("tracks", arr);
                                        call.resolve(ret);
                                        return;
                                    }
                                }
                            }
                        }
                        // Fallback when Spotify embed HTML throttles / omits __NEXT_DATA__ on single tracks
                        if ("track".equals(spKind)) {
                            String canonicalTrackUrl = "https://open.spotify.com/track/" + spId;
                            try {
                                String oembedRaw = httpGet(
                                    "https://open.spotify.com/oembed?url=" + java.net.URLEncoder.encode(canonicalTrackUrl, "UTF-8"),
                                    headers,
                                    4500,
                                    6000
                                );
                                if (oembedRaw != null && !oembedRaw.isEmpty()) {
                                    JSONObject odata = new JSONObject(oembedRaw);
                                    String oeTitle = odata.optString("title", "").trim();
                                    String oeCover = odata.optString("thumbnail_url", "").trim();
                                    if (!oeTitle.isEmpty()) {
                                        JSObject tr = new JSObject();
                                        tr.put("id", "ext-spotify-" + spId);
                                        tr.put("title", oeTitle);
                                        tr.put("artistName", "Spotify");
                                        tr.put("album", "Spotify");
                                        tr.put("coverUrl", oeCover);
                                        tr.put("durationSec", 180);
                                        tr.put("explicit", false);
                                        tr.put("pageUrl", canonicalTrackUrl);
                                        tr.put("source", "spotify");

                                        JSArray arr = new JSArray();
                                        arr.put(tr);
                                        JSObject pl = new JSObject();
                                        pl.put("id", "ext-pl-spotify-" + spId);
                                        pl.put("title", oeTitle);
                                        pl.put("creator", "Spotify");
                                        pl.put("coverUrl", oeCover);
                                        pl.put("source", "spotify");
                                        pl.put("sourceUrl", canonicalTrackUrl);

                                        JSObject ret = new JSObject();
                                        ret.put("ok", true);
                                        ret.put("kind", "track");
                                        ret.put("playlist", pl);
                                        ret.put("tracks", arr);
                                        call.resolve(ret);
                                        return;
                                    }
                                }
                            } catch (Throwable ignored) {}
                        }
                    }
                }
            } catch (Throwable ignored) {}

            JSObject fail = new JSObject();
            fail.put("ok", false);
            call.resolve(fail);
        });
    }
}
