package com.soundify.app.media;

import android.app.Activity;
import android.app.Dialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.security.MessageDigest;
import java.security.SecureRandom;
import java.net.URLDecoder;

import com.getcapacitor.JSArray;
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
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLEncoder;
import java.net.UnknownHostException;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLSocketFactory;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletionService;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Direct on-device YouTube InnerTube & SoundCloud CDN resolver for Android.
 * Offloads search & stream URL resolution onto the user's device while keeping
 * global search access gated by the Soundify server.
 */
@CapacitorPlugin(name = "YouTubeDirect")
public class YouTubeDirectPlugin extends Plugin {

    private static final AtomicBoolean sBootPrewarmScheduled = new AtomicBoolean(false);

    @Override
    public void load() {
        super.load();
        if (getContext() != null) {
            final Context appCtx = getContext().getApplicationContext();
            sAppContext = appCtx;
            // Defer heavy BotGuard/cookie/visitor prewarm until after initial WebView paint
            // so cold boot does not contend on CookieManager IPC or CPU/network during launch.
            if (sBootPrewarmScheduled.compareAndSet(false, true)) {
                new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
                    YouTubeBotGuardEngine.prewarmAsync(appCtx);
                    PREFETCH_EXECUTOR.execute(() -> getYouTubeVisitorData(appCtx, false));
                    PREFETCH_EXECUTOR.execute(() -> refillSwVisitorPool(appCtx, 2));
                    PREFETCH_EXECUTOR.execute(() -> getSoundCloudClientId(appCtx, false));
                }, 2400L);
            }
        }
    }

    private static final class LazySslHolder {
        static final SSLSocketFactory DEFAULT_SSL_FACTORY = HttpsURLConnection.getDefaultSSLSocketFactory();
    }

    private static volatile Context sAppContext;
    private static final Set<String> IPV4_REQUIRED_NETWORK_KEYS =
        Collections.newSetFromMap(new ConcurrentHashMap<>());
    private static final SSLSocketFactory IPV4_SSL_SOCKET_FACTORY = new SSLSocketFactory() {
        private InetAddress resolveIpv4(String host) throws UnknownHostException {
            InetAddress[] all = InetAddress.getAllByName(host);
            for (InetAddress addr : all) {
                if (addr instanceof Inet4Address) {
                    return addr;
                }
            }
            return all.length > 0 ? all[0] : InetAddress.getByName(host);
        }

        @Override
        public String[] getDefaultCipherSuites() {
            return LazySslHolder.DEFAULT_SSL_FACTORY.getDefaultCipherSuites();
        }

        @Override
        public String[] getSupportedCipherSuites() {
            return LazySslHolder.DEFAULT_SSL_FACTORY.getSupportedCipherSuites();
        }

        @Override
        public Socket createSocket(Socket s, String host, int port, boolean autoClose) throws IOException {
            return LazySslHolder.DEFAULT_SSL_FACTORY.createSocket(s, host, port, autoClose);
        }

        @Override
        public Socket createSocket(String host, int port) throws IOException {
            InetAddress v4 = resolveIpv4(host);
            Socket raw = new Socket(v4, port);
            return LazySslHolder.DEFAULT_SSL_FACTORY.createSocket(raw, host, port, true);
        }

        @Override
        public Socket createSocket(String host, int port, InetAddress localHost, int localPort) throws IOException {
            InetAddress v4 = resolveIpv4(host);
            Socket raw = new Socket(v4, port, localHost, localPort);
            return LazySslHolder.DEFAULT_SSL_FACTORY.createSocket(raw, host, port, true);
        }

        @Override
        public Socket createSocket(InetAddress host, int port) throws IOException {
            return LazySslHolder.DEFAULT_SSL_FACTORY.createSocket(host, port);
        }

        @Override
        public Socket createSocket(InetAddress address, int port, InetAddress localAddress, int localPort) throws IOException {
            return LazySslHolder.DEFAULT_SSL_FACTORY.createSocket(address, port, localAddress, localPort);
        }
    };

    private static String getActiveNetworkKey(Context ctx) {
        if (ctx == null) return "default";
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return "default";
            Network active = cm.getActiveNetwork();
            if (active == null) return "none";
            NetworkCapabilities caps = cm.getNetworkCapabilities(active);
            String transport = "other";
            if (caps != null) {
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) transport = "vpn";
                else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) transport = "wifi";
                else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) transport = "cell";
                else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) transport = "eth";
            }
            return transport + ":" + active.hashCode();
        } catch (Throwable ignored) {
            return "default";
        }
    }

    private static void rememberIpv4Required(String networkKey) {
        if (networkKey == null || networkKey.isEmpty() || "none".equals(networkKey)) return;
        if (IPV4_REQUIRED_NETWORK_KEYS.size() >= 32) {
            IPV4_REQUIRED_NETWORK_KEYS.clear();
        }
        IPV4_REQUIRED_NETWORK_KEYS.add(networkKey);
    }

    private static HttpURLConnection openHttpWithIpv4Fallback(String endpoint, boolean forceIpv4) throws IOException {
        URL url = new URL(endpoint);
        String networkKey = getActiveNetworkKey(sAppContext);
        boolean useIpv4 = forceIpv4 || IPV4_REQUIRED_NETWORK_KEYS.contains(networkKey);
        if (useIpv4 && "http".equalsIgnoreCase(url.getProtocol()) && url.getHost() != null && !url.getHost().isEmpty()) {
            try {
                InetAddress[] all = InetAddress.getAllByName(url.getHost());
                for (InetAddress addr : all) {
                    if (addr instanceof Inet4Address) {
                        int port = url.getPort();
                        String hostPort = url.getHost() + (port > 0 ? ":" + port : "");
                        URL v4Url = new URL(url.getProtocol(), addr.getHostAddress(), port, url.getFile());
                        HttpURLConnection conn = (HttpURLConnection) v4Url.openConnection();
                        conn.setRequestProperty("Host", hostPort);
                        return conn;
                    }
                }
            } catch (Throwable ignored) {}
        }
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        if (useIpv4 && conn instanceof HttpsURLConnection) {
            ((HttpsURLConnection) conn).setSSLSocketFactory(IPV4_SSL_SOCKET_FACTORY);
        }
        return conn;
    }

    private static void disconnectOffMainThread(final HttpURLConnection conn) {
        if (conn == null) return;
        if (Looper.myLooper() == Looper.getMainLooper()) {
            PREFETCH_EXECUTOR.execute(() -> {
                try {
                    conn.disconnect();
                } catch (Throwable ignored) {}
            });
            return;
        }
        try {
            conn.disconnect();
        } catch (Throwable ignored) {}
    }

    private static final long STREAM_CACHE_TTL_MS = 2L * 60L * 60L * 1000L; // 2 hours
    private static final long VISITOR_DATA_TTL_MS = 20L * 60L * 1000L; // 20 minutes
    private static final long SC_STREAM_CACHE_TTL_MS = 25L * 60L * 1000L; // 25 minutes
    private static final long SC_CLIENT_ID_TTL_MS = 24L * 60L * 60L * 1000L; // 24 hours

    private static final String YT_PREFS_NAME = "soundify_yt_direct";
    private static final String YT_PREF_VISITOR_DATA = "visitor_data_sw_v2";
    private static final String YT_PREF_VISITOR_AT = "visitor_at_sw_v2_ms";

    private static final String SC_PREFS_NAME = "soundify_sc_direct";
    private static final String SC_PREF_CLIENT_ID = "client_id";
    private static final String SC_PREF_FETCHED_AT = "fetched_at_ms";
    private static final String FALLBACK_SC_CLIENT_ID = "9jxFKcjbLJBh4lVn35d7CIMYIGb6OboF";

    private static final String WEB_USER_AGENT =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private static final ExecutorService IO_EXECUTOR = Executors.newFixedThreadPool(16);
    private static final ExecutorService PROBE_EXECUTOR = Executors.newCachedThreadPool();
    private static final ExecutorService BRIDGE_EXECUTOR = Executors.newCachedThreadPool();
    private static final ExecutorService SEARCH_EXECUTOR = Executors.newCachedThreadPool();
    private static final ExecutorService PREFETCH_EXECUTOR = Executors.newFixedThreadPool(4);
    private static final long SEARCH_CACHE_TTL_MS = 120_000L;

    private static final class CachedSearchPayload {
        final JSArray results;
        final long expiresAtMs;

        CachedSearchPayload(JSArray results, long expiresAtMs) {
            this.results = results;
            this.expiresAtMs = expiresAtMs;
        }
    }

    private static final Map<String, CachedSearchPayload> SEARCH_QUERY_CACHE = new ConcurrentHashMap<>();

    private static JSArray getCachedSearch(String cacheKey) {
        CachedSearchPayload hit = SEARCH_QUERY_CACHE.get(cacheKey);
        if (hit == null) return null;
        if (System.currentTimeMillis() > hit.expiresAtMs) {
            SEARCH_QUERY_CACHE.remove(cacheKey);
            return null;
        }
        return hit.results;
    }

    private static void putCachedSearch(String cacheKey, JSArray results) {
        if (results == null || results.length() == 0) return;
        if (SEARCH_QUERY_CACHE.size() > 80) {
            SEARCH_QUERY_CACHE.clear();
        }
        SEARCH_QUERY_CACHE.put(cacheKey, new CachedSearchPayload(results, System.currentTimeMillis() + SEARCH_CACHE_TTL_MS));
    }

    private static void trimMapIfOversized(Map<?, ?> map, int maxSize) {
        if (map == null || map.size() <= maxSize) return;
        int targetRemove = Math.max(1, map.size() - (maxSize * 3 / 4));
        int removed = 0;
        java.util.Iterator<?> it = map.keySet().iterator();
        while (it.hasNext() && removed < targetRemove) {
            try {
                it.next();
                it.remove();
                removed++;
            } catch (Throwable ignored) {
                break;
            }
        }
    }

    private static final Pattern SC_ASSET_PATTERN = Pattern.compile("https://a-v2\\.sndcdn\\.com/assets/[^\"'\\s]+\\.js");
    private static final Pattern SC_CLIENT_ID_QUOTE = Pattern.compile("client_id\\s*[:=]\\s*[\"']([a-zA-Z0-9]{20,40})[\"']");
    private static final Pattern SC_CLIENT_ID_QUERY = Pattern.compile("client_id=([a-zA-Z0-9]{20,40})");
    private static final Pattern SC_API_TRACK_ID = Pattern.compile("api\\.soundcloud\\.com/tracks/(\\d+)");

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

    private static final class CachedSoundCloudStream {
        final String url;
        final String mimeType;
        final String protocol;
        final int durationSec;
        final String userAgent;
        final long expiresAtMs;

        CachedSoundCloudStream(
            String url,
            String mimeType,
            String protocol,
            int durationSec,
            String userAgent
        ) {
            this.url = url;
            this.mimeType = mimeType;
            this.protocol = protocol;
            this.durationSec = durationSec;
            this.userAgent = userAgent;
            this.expiresAtMs = System.currentTimeMillis() + SC_STREAM_CACHE_TTL_MS;
        }
    }

    private static final class PendingResolve<T> {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile T result = null;

        void complete(T value) {
            this.result = value;
            latch.countDown();
        }

        T await(long timeoutMs) {
            try {
                latch.await(timeoutMs, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            return result;
        }
    }

    private static final class ScTranscodingHint {
        final String transcodingUrl;
        final String protocol;
        final String mimeType;
        final int durationSec;
        final long expiresAtMs;

        ScTranscodingHint(String transcodingUrl, String protocol, String mimeType, int durationSec) {
            this.transcodingUrl = transcodingUrl;
            this.protocol = protocol;
            this.mimeType = mimeType;
            this.durationSec = durationSec;
            this.expiresAtMs = System.currentTimeMillis() + 20L * 60L * 1000L;
        }
    }

    private static final ConcurrentHashMap<String, CachedStream> STREAM_CACHE = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, CachedStream> PROGRESSIVE_CACHE = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, CachedSoundCloudStream> SC_STREAM_CACHE = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, ScTranscodingHint> SC_TRANSCODING_HINT_CACHE = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, String> STREAM_UA_BY_URL = new ConcurrentHashMap<>();
    private static final Set<String> INFLIGHT_PREFETCH = ConcurrentHashMap.newKeySet();
    private static final ConcurrentLinkedQueue<String> SW_VISITOR_POOL = new ConcurrentLinkedQueue<>();
    private static final ConcurrentHashMap<String, PendingResolve<CachedStream>> INFLIGHT_YT_RESOLVES = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, PendingResolve<CachedSoundCloudStream>> INFLIGHT_SC_RESOLVES = new ConcurrentHashMap<>();

    private static volatile String cachedVisitorData = null;
    private static volatile long visitorDataFetchedAtMs = 0L;
    private static volatile long ytAnonBotBlockedUntilMs = 0L;
    private static volatile long webAdaptive403UntilMs = 0L;
    private static volatile String lastYtResolveError = "";
    private static volatile String lastScResolveError = "";
    private static volatile boolean stealthAttemptedSinceBlock = false;

    private static volatile String cachedScClientId = null;
    private static volatile long scClientIdFetchedAtMs = 0L;

    private static final String DEFAULT_VR_USER_AGENT =
        "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip";
    private static final String DEFAULT_IOS_USER_AGENT =
        "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)";
    private static final String DEFAULT_IOS_PRODUCER_USER_AGENT =
        "com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)";

    private static final String[] INVIDIOUS_BRIDGE_HOSTS = new String[] {
        "https://yt.chocolatemoo53.com",
        "https://inv.nadeko.net",
        "https://invidious.nerdvpn.de",
        "https://invidious.tiekoetter.com",
    };

    private static final String[] PIPED_BRIDGE_HOSTS = new String[] {
        "https://pipedapi.kavin.rocks",
        "https://pipedapi.leptons.xyz",
        "https://pipedapi-libre.kavin.rocks",
    };

    private static volatile String[] discoveredInvidiousHosts = new String[0];
    private static volatile long discoveredInvidiousExpiresAtMs = 0L;
    private static final long DISCOVERED_HOSTS_TTL_MS = 20L * 60L * 1000L;

    private static String[] getInvidiousHosts() {
        long now = System.currentTimeMillis();
        String[] extra = discoveredInvidiousHosts;
        if (now >= discoveredInvidiousExpiresAtMs) {
            try {
                String raw = getText("https://api.invidious.io/instances.json", WEB_USER_AGENT, null, 2500, 3200);
                JSONArray arr = new JSONArray(raw);
                List<String> found = new ArrayList<>();
                for (int i = 0; i < arr.length() && found.size() < 8; i++) {
                    JSONArray row = arr.optJSONArray(i);
                    if (row == null || row.length() < 2) continue;
                    String domain = row.optString(0, "").trim();
                    JSONObject meta = row.optJSONObject(1);
                    if (domain.isEmpty() || meta == null) continue;
                    if (meta.optBoolean("api", false) && "https".equalsIgnoreCase(meta.optString("type", ""))) {
                        found.add("https://" + domain);
                    }
                }
                if (!found.isEmpty()) {
                    extra = found.toArray(new String[0]);
                    discoveredInvidiousHosts = extra;
                }
            } catch (Throwable ignored) {}
            discoveredInvidiousExpiresAtMs = now + DISCOVERED_HOSTS_TTL_MS;
        }
        LinkedHashSet<String> merged = new LinkedHashSet<>();
        for (String h : extra) merged.add(h);
        for (String h : INVIDIOUS_BRIDGE_HOSTS) merged.add(h);
        return merged.toArray(new String[0]);
    }

    public static void invalidateCachedUrl(String url) {
        if (url == null || url.trim().isEmpty()) return;
        String target = url.trim();
        STREAM_UA_BY_URL.remove(target);
        for (Iterator<Map.Entry<String, CachedStream>> it = STREAM_CACHE.entrySet().iterator(); it.hasNext();) {
            CachedStream cs = it.next().getValue();
            if (cs != null && target.equals(cs.url)) it.remove();
        }
        for (Iterator<Map.Entry<String, CachedStream>> it = PROGRESSIVE_CACHE.entrySet().iterator(); it.hasNext();) {
            CachedStream cs = it.next().getValue();
            if (cs != null && target.equals(cs.url)) it.remove();
        }
        for (Iterator<Map.Entry<String, CachedSoundCloudStream>> it = SC_STREAM_CACHE.entrySet().iterator(); it.hasNext();) {
            CachedSoundCloudStream sc = it.next().getValue();
            if (sc != null && target.equals(sc.url)) it.remove();
        }
    }

    public static boolean isSoundifyBackendUrl(String url) {
        if (url == null) return false;
        String trimmed = url.trim();
        if (trimmed.isEmpty()) return false;
        if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) return true;
        String lower = trimmed.toLowerCase(Locale.ROOT);
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) return false;
        try {
            URL parsed = new URL(trimmed);
            if (parsed.getUserInfo() != null) return false;
            String authority = parsed.getAuthority();
            if (authority != null && (authority.indexOf('@') >= 0 || authority.indexOf('\\') >= 0)) return false;
            String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.ROOT) : "";
            if (host.isEmpty() || host.indexOf('@') >= 0 || host.indexOf('\\') >= 0) return false;
            int port = parsed.getPort();
            if (port != -1 && (port < 1 || port > 65535)) return false;
            if (host.equals("localhost")
                || host.equals("127.0.0.1")
                || host.equals("10.0.2.2")
                || host.matches("^192\\.168\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)$")
                || host.matches("^10\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)$")
                || host.equals("soundify.ir")
                || host.endsWith(".soundify.ir")
                || host.equals("mashhad-ix.ir")
                || host.endsWith(".mashhad-ix.ir")) {
                return true;
            }
            return false;
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static boolean isExternalCdnUrl(String url) {
        if (url == null) return false;
        String trimmed = url.trim();
        if (trimmed.isEmpty()) return false;
        String lower = trimmed.toLowerCase(Locale.ROOT);
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) return false;
        return !isSoundifyBackendUrl(trimmed);
    }

    public static String getUserAgentForStreamUrl(String url) {
        if (url == null || url.isEmpty()) return DEFAULT_IOS_PRODUCER_USER_AGENT;
        String ua = STREAM_UA_BY_URL.get(url);
        if (ua != null && !ua.isEmpty()) return ua;
        String lower = url.toLowerCase(Locale.ROOT);
        if (lower.contains("manifest.googlevideo.com/api/manifest/hls_")) {
            return DEFAULT_IOS_PRODUCER_USER_AGENT;
        }
        if (lower.contains("googlevideo.com")) {
            return DEFAULT_IOS_PRODUCER_USER_AGENT;
        }
        if (lower.contains("sndcdn.com") || lower.contains("soundcloud.cloud") || lower.contains("soundcloud.com")) {
            return WEB_USER_AGENT;
        }
        return WEB_USER_AGENT;
    }

    private static final class InnerTubeClientProfile {
        final String clientName;
        final String clientNameId;
        final String clientVersion;
        final String userAgent;
        final String osName;
        final String osVersion;
        final String deviceMake;
        final String deviceModel;
        final String androidSdkVersion;
        final String apiHost;
        final boolean useNativeCleanHeaders;
        final boolean usePoToken;
        final boolean useSts;

        InnerTubeClientProfile(
            String clientName,
            String clientNameId,
            String clientVersion,
            String userAgent,
            String osName,
            String osVersion,
            String deviceMake,
            String deviceModel,
            String androidSdkVersion,
            String apiHost,
            boolean useNativeCleanHeaders,
            boolean usePoToken,
            boolean useSts
        ) {
            this.clientName = clientName;
            this.clientNameId = clientNameId;
            this.clientVersion = clientVersion;
            this.userAgent = userAgent;
            this.osName = osName;
            this.osVersion = osVersion;
            this.deviceMake = deviceMake;
            this.deviceModel = deviceModel;
            this.androidSdkVersion = androidSdkVersion;
            this.apiHost = apiHost;
            this.useNativeCleanHeaders = useNativeCleanHeaders;
            this.usePoToken = usePoToken;
            this.useSts = useSts;
        }
    }

    private static final InnerTubeClientProfile[] PLAYER_PROFILES = new InnerTubeClientProfile[] {
        new InnerTubeClientProfile(
            "IOS_PRODUCER",
            "92",
            "0.147.945",
            DEFAULT_IOS_PRODUCER_USER_AGENT,
            "iPhone",
            "18.3.2.22D82",
            "Apple",
            "iPhone16,2",
            null,
            "https://youtubei.googleapis.com",
            true,
            false,
            false
        ),
        new InnerTubeClientProfile(
            "VISIONOS",
            "101",
            "1.02",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
            "visionOS",
            "26.5.23O471",
            "Apple",
            "RealityDevice17,1",
            null,
            "https://youtubei.googleapis.com",
            true,
            false,
            false
        ),
        new InnerTubeClientProfile(
            "IOS",
            "5",
            "21.26.4",
            "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
            "iPhone",
            "18.3.2.22D82",
            "Apple",
            "iPhone16,2",
            null,
            "https://youtubei.googleapis.com",
            true,
            true,
            true
        ),
        new InnerTubeClientProfile(
            "ANDROID_VR",
            "28",
            "1.65.10",
            DEFAULT_VR_USER_AGENT,
            "Android",
            "12L",
            "Oculus",
            "Quest 3",
            "32",
            "https://youtubei.googleapis.com",
            true,
            true,
            false
        ),
        new InnerTubeClientProfile(
            "ANDROID",
            "3",
            "21.26.364",
            "com.google.android.youtube/21.26.364 (Linux; U; Android 11) gzip",
            "Android",
            "11",
            "Google",
            "Pixel 7",
            "30",
            "https://youtubei.googleapis.com",
            true,
            true,
            true
        ),
        new InnerTubeClientProfile(
            "WEB_REMIX",
            "67",
            "1.20260707.12.00",
            "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
            "Android",
            "14",
            "Google",
            "Pixel 8",
            null,
            "https://music.youtube.com",
            false,
            true,
            true
        ),
        new InnerTubeClientProfile(
            "MWEB",
            "2",
            "2.20260708.05.00",
            "Mozilla/5.0 (iPad; CPU OS 16_7_10 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1",
            "iPad",
            "16.7.10",
            "Apple",
            "iPad",
            null,
            "https://www.youtube.com",
            false,
            true,
            true
        ),
        new InnerTubeClientProfile(
            "TVHTML5",
            "7",
            "7.20260707.07.00",
            "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/25.lts.30.1034943-gold (unlike Gecko), Unknown_TV_Unknown_0/Unknown (Unknown, Unknown)",
            "Cobalt",
            "25",
            "Samsung",
            "SmartTV",
            null,
            "https://www.youtube.com",
            false,
            true,
            true
        ),
        new InnerTubeClientProfile(
            "TVHTML5_SIMPLY",
            "75",
            "1.0",
            "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/25.lts.30.1034943-gold (unlike Gecko), Unknown_TV_Unknown_0/Unknown (Unknown, Unknown)",
            "Cobalt",
            "25",
            "Samsung",
            "SmartTV",
            null,
            "https://www.youtube.com",
            false,
            true,
            true
        ),
        new InnerTubeClientProfile(
            "WEB_EMBEDDED_PLAYER",
            "56",
            "1.20260707.01.00",
            WEB_USER_AGENT,
            "Web",
            "",
            "Google",
            "Web",
            null,
            "https://www.youtube.com",
            false,
            true,
            true
        ),
    };

    private static boolean isWebClientProfile(String clientName) {
        return "WEB_REMIX".equals(clientName)
            || "MWEB".equals(clientName)
            || "WEB_EMBEDDED_PLAYER".equals(clientName)
            || "WEB".equals(clientName);
    }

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

    private static String deriveReleaseDateFromRelativeText(String raw) {
        if (raw == null || raw.trim().isEmpty()) return "";
        String lower = normalizeDigits(raw).toLowerCase(Locale.ROOT).trim();
        Matcher m = Pattern.compile("(\\d+)\\s+(year|month|week|day|hour|minute)s?\\s+ago").matcher(lower);
        if (!m.find()) return "";
        int amount;
        try {
            amount = Integer.parseInt(m.group(1));
        } catch (NumberFormatException ignored) {
            return "";
        }
        String unit = m.group(2);
        java.util.Calendar cal = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC"));
        if ("year".equals(unit)) {
            cal.add(java.util.Calendar.YEAR, -amount);
        } else if ("month".equals(unit)) {
            cal.add(java.util.Calendar.MONTH, -amount);
        } else if ("week".equals(unit)) {
            cal.add(java.util.Calendar.WEEK_OF_YEAR, -amount);
        } else if ("day".equals(unit)) {
            cal.add(java.util.Calendar.DAY_OF_YEAR, -amount);
        }
        return String.format(
            Locale.US,
            "%04d-%02d-%02d",
            cal.get(java.util.Calendar.YEAR),
            cal.get(java.util.Calendar.MONTH) + 1,
            cal.get(java.util.Calendar.DAY_OF_MONTH)
        );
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
            if (obj.has("compactVideoRenderer")) {
                JSONObject cvr = obj.optJSONObject("compactVideoRenderer");
                if (cvr != null) {
                    out.add(cvr);
                    if (out.size() >= limit) return;
                }
            }
            JSONArray names = obj.names();
            if (names != null) {
                for (int i = 0; i < names.length() && out.size() < limit; i++) {
                    String key = names.optString(i, "");
                    if (!key.isEmpty() && !"videoRenderer".equals(key) && !"compactVideoRenderer".equals(key)) {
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

    private static String getText(
        String endpoint,
        String userAgent,
        Map<String, String> extraHeaders,
        int connectTimeoutMs,
        int readTimeoutMs
    ) throws Exception {
        String netKey = getActiveNetworkKey(sAppContext);
        boolean startWithIpv4 = IPV4_REQUIRED_NETWORK_KEYS.contains(netKey);
        try {
            return getTextOnce(endpoint, userAgent, extraHeaders, connectTimeoutMs, readTimeoutMs, startWithIpv4);
        } catch (IOException ioEx) {
            if (startWithIpv4) throw ioEx;
            String res = getTextOnce(endpoint, userAgent, extraHeaders, connectTimeoutMs, readTimeoutMs, true);
            rememberIpv4Required(netKey);
            return res;
        }
    }

    private static String getTextOnce(
        String endpoint,
        String userAgent,
        Map<String, String> extraHeaders,
        int connectTimeoutMs,
        int readTimeoutMs,
        boolean forceIpv4
    ) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = openHttpWithIpv4Fallback(endpoint, forceIpv4);
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
            if (userAgent != null && !userAgent.isEmpty()) {
                conn.setRequestProperty("User-Agent", userAgent);
            }
            if (extraHeaders != null) {
                for (Map.Entry<String, String> e : extraHeaders.entrySet()) {
                    conn.setRequestProperty(e.getKey(), e.getValue());
                }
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
            disconnectOffMainThread(conn);
        }
    }

    private static String scanStreamForSoundCloudClientId(String urlStr) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(8000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", WEB_USER_AGENT);
            conn.setRequestProperty("Accept", "*/*");
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) return null;

            String tail = "";
            try (InputStream is = new BufferedInputStream(conn.getInputStream())) {
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = is.read(buf)) > 0) {
                    String chunk = tail + new String(buf, 0, n, StandardCharsets.UTF_8);
                    Matcher qm = SC_CLIENT_ID_QUOTE.matcher(chunk);
                    if (qm.find()) {
                        return qm.group(1);
                    }
                    Matcher uqm = SC_CLIENT_ID_QUERY.matcher(chunk);
                    if (uqm.find()) {
                        return uqm.group(1);
                    }
                    tail = chunk.length() > 256 ? chunk.substring(chunk.length() - 256) : chunk;
                }
            }
        } catch (Throwable ignored) {
        } finally {
            disconnectOffMainThread(conn);
        }
        return null;
    }

    private static String postJson(
        String endpoint,
        JSONObject payload,
        String userAgent,
        Map<String, String> extraHeaders,
        int connectTimeoutMs,
        int readTimeoutMs
    ) throws Exception {
        String netKey = getActiveNetworkKey(sAppContext);
        boolean startWithIpv4 = IPV4_REQUIRED_NETWORK_KEYS.contains(netKey);
        try {
            return postJsonOnce(endpoint, payload, userAgent, extraHeaders, connectTimeoutMs, readTimeoutMs, startWithIpv4);
        } catch (IOException ioEx) {
            if (startWithIpv4) throw ioEx;
            String res = postJsonOnce(endpoint, payload, userAgent, extraHeaders, connectTimeoutMs, readTimeoutMs, true);
            rememberIpv4Required(netKey);
            return res;
        }
    }

    private static String postJsonOnce(
        String endpoint,
        JSONObject payload,
        String userAgent,
        Map<String, String> extraHeaders,
        int connectTimeoutMs,
        int readTimeoutMs,
        boolean forceIpv4
    ) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = openHttpWithIpv4Fallback(endpoint, forceIpv4);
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
            disconnectOffMainThread(conn);
        }
    }

    private static void refillSwVisitorPool(Context ctx, int targetCount) {
        try {
            while (SW_VISITOR_POOL.size() < targetCount) {
                String token = YouTubeBotGuardEngine.fetchSwVisitorData();
                if (token == null || token.isEmpty()) {
                    break;
                }
                if (!token.equals(cachedVisitorData) && !SW_VISITOR_POOL.contains(token)) {
                    SW_VISITOR_POOL.offer(token);
                } else {
                    break;
                }
            }
        } catch (Throwable ignored) {}
    }

    private static String getYouTubeVisitorData(Context ctx, boolean forceRefresh) {
        long now = System.currentTimeMillis();
        if (!forceRefresh && cachedVisitorData != null && cachedVisitorData.length() >= 100 && (now - visitorDataFetchedAtMs) < VISITOR_DATA_TTL_MS) {
            return cachedVisitorData;
        }
        if (forceRefresh) {
            String pooled = SW_VISITOR_POOL.poll();
            if (pooled != null && !pooled.isEmpty()) {
                cachedVisitorData = pooled;
                visitorDataFetchedAtMs = now;
                if (ctx != null) {
                    try {
                        ctx.getSharedPreferences(YT_PREFS_NAME, Context.MODE_PRIVATE)
                            .edit()
                            .putString(YT_PREF_VISITOR_DATA, pooled)
                            .putLong(YT_PREF_VISITOR_AT, now)
                            .apply();
                    } catch (Throwable ignored) {}
                }
                if (SW_VISITOR_POOL.size() < 2) {
                    final Context refillCtx = ctx != null ? ctx.getApplicationContext() : null;
                    PREFETCH_EXECUTOR.execute(() -> refillSwVisitorPool(refillCtx, 2));
                }
                return pooled;
            }
        }
        if (!forceRefresh && ctx != null) {
            try {
                SharedPreferences prefs = ctx.getSharedPreferences(YT_PREFS_NAME, Context.MODE_PRIVATE);
                String saved = prefs.getString(YT_PREF_VISITOR_DATA, null);
                long savedAt = prefs.getLong(YT_PREF_VISITOR_AT, 0L);
                if (saved != null && !saved.isEmpty() && (now - savedAt) < VISITOR_DATA_TTL_MS) {
                    cachedVisitorData = saved;
                    visitorDataFetchedAtMs = savedAt;
                    return saved;
                }
            } catch (Throwable ignored) {}
        }

        try {
            String watchVd = YouTubeBotGuardEngine.ensureWatchPageMeta(null);
            if (watchVd != null && watchVd.length() >= 80) {
                cachedVisitorData = watchVd;
                visitorDataFetchedAtMs = now;
                if (ctx != null) {
                    try {
                        ctx.getSharedPreferences(YT_PREFS_NAME, Context.MODE_PRIVATE)
                            .edit()
                            .putString(YT_PREF_VISITOR_DATA, watchVd)
                            .putLong(YT_PREF_VISITOR_AT, now)
                            .apply();
                    } catch (Throwable ignored) {}
                }
                return watchVd;
            }
            String fresh = YouTubeBotGuardEngine.fetchSwVisitorData();
            if (fresh != null && !fresh.isEmpty()) {
                cachedVisitorData = fresh;
                visitorDataFetchedAtMs = now;
                if (ctx != null) {
                    try {
                        ctx.getSharedPreferences(YT_PREFS_NAME, Context.MODE_PRIVATE)
                            .edit()
                            .putString(YT_PREF_VISITOR_DATA, fresh)
                            .putLong(YT_PREF_VISITOR_AT, now)
                            .apply();
                    } catch (Throwable ignored) {}
                }
                return fresh;
            }
        } catch (Throwable ignored) {}
        return cachedVisitorData != null ? cachedVisitorData : "";
    }

    private static List<JSONObject> executeYouTubeSearchRequest(
        String clientName,
        String clientVersion,
        String userAgent,
        String query,
        int maxRenderers
    ) {
        List<JSONObject> renderers = new ArrayList<>();
        try {
            JSONObject client = new JSONObject();
            client.put("clientName", clientName);
            client.put("clientVersion", clientVersion);
            client.put("hl", "en");
            client.put("gl", "US");

            JSONObject context = new JSONObject();
            context.put("client", client);

            JSONObject body = new JSONObject();
            body.put("context", context);
            body.put("query", query);
            body.put("params", "EgIQAQ==");

            Map<String, String> headers = new java.util.HashMap<>();
            headers.put("Origin", "https://www.youtube.com");
            headers.put("Referer", "https://www.youtube.com/");

            String raw = postJson(
                "https://www.youtube.com/youtubei/v1/search?prettyPrint=false",
                body,
                userAgent,
                headers,
                4500,
                5500
            );

            JSONObject json = new JSONObject(raw);
            collectVideoRenderers(json.optJSONObject("contents"), renderers, maxRenderers);
        } catch (Throwable ignored) {}
        return renderers;
    }

    private static List<JSObject> searchWithInvidiousBridge(String query, int limit) {
        String[] hosts = getInvidiousHosts();
        CompletionService<List<JSObject>> ecs = new ExecutorCompletionService<>(SEARCH_EXECUTOR);
        List<Future<List<JSObject>>> futures = new ArrayList<>(hosts.length);
        for (final String host : hosts) {
            futures.add(ecs.submit(() -> {
                List<JSObject> items = new ArrayList<>();
                try {
                    String endpoint = host + "/api/v1/search?q="
                        + URLEncoder.encode(query, "UTF-8") + "&type=video";
                    String raw = getText(endpoint, WEB_USER_AGENT, null, 4000, 4800);
                    JSONArray arr = new JSONArray(raw);
                    for (int i = 0; i < arr.length() && items.size() < limit; i++) {
                        JSONObject o = arr.optJSONObject(i);
                        if (o == null) continue;
                        String videoId = o.optString("videoId", "").trim();
                        String title = o.optString("title", "").trim();
                        int durSec = o.optInt("lengthSeconds", 0);
                        if (videoId.length() != 11 || title.isEmpty() || durSec <= 0) continue;
                        String artist = o.optString("author", "YouTube").trim();
                        if (artist.isEmpty()) artist = "YouTube";
                        String cover = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";

                        JSObject item = new JSObject();
                        item.put("id", "ext-youtube-" + videoId);
                        item.put("videoId", videoId);
                        item.put("title", title);
                        item.put("artistName", artist);
                        item.put("durationSec", durSec);
                        item.put("coverUrl", cover);
                        item.put("pageUrl", "https://www.youtube.com/watch?v=" + videoId);
                        item.put("source", "youtube");
                        item.put("isExplicit", false);
                        items.add(item);
                    }
                } catch (Throwable ignored) {}
                return items;
            }));
        }
        try {
            long deadline = System.currentTimeMillis() + 2000L;
            for (int i = 0; i < futures.size(); i++) {
                long rem = Math.max(150L, deadline - System.currentTimeMillis());
                try {
                    Future<List<JSObject>> f = ecs.poll(rem, TimeUnit.MILLISECONDS);
                    if (f == null) break;
                    List<JSObject> res = f.get();
                    if (res != null && !res.isEmpty()) {
                        return res;
                    }
                } catch (Throwable ignored) {}
            }
        } finally {
            for (Future<List<JSObject>> f : futures) {
                if (!f.isDone()) f.cancel(true);
            }
        }
        return Collections.emptyList();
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
        final String cacheKey = "yt::" + cleanQuery.toLowerCase(Locale.ROOT) + "::" + limit;
        JSArray cached = getCachedSearch(cacheKey);
        if (cached != null) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("results", cached);
            call.resolve(ret);
            return;
        }

        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        SEARCH_EXECUTOR.execute(() -> {
            try {
                List<JSONObject> renderers = executeYouTubeSearchRequest("WEB", "2.20260708.00.00", WEB_USER_AGENT, cleanQuery, limit * 2);
                if (renderers.isEmpty()) {
                    renderers = executeYouTubeSearchRequest("MWEB", "2.20260708.00.00", WEB_USER_AGENT, cleanQuery, limit * 2);
                }
                JSArray results = buildJsArrayFromRenderers(renderers, limit);
                if (results.length() == 0) {
                    long deadline = System.currentTimeMillis() + 5500L;
                    List<JSObject> bridgeList = searchWithInvidiousBridge(cleanQuery, limit);
                    if (System.currentTimeMillis() < deadline && bridgeList != null) {
                        for (JSObject it : bridgeList) {
                            results.put(it);
                        }
                    }
                }

                putCachedSearch(cacheKey, results);
                // Pre-warm top 2 YouTube stream URLs in background so playback starts almost instantaneously
                if (appCtx != null && results.length() > 0) {
                    final int warmCount = Math.min(2, results.length());
                    for (int i = 0; i < warmCount; i++) {
                        org.json.JSONObject item = results.optJSONObject(i);
                        if (item == null) continue;
                        final String warmVid = item.optString("videoId", "").trim();
                        if (!warmVid.isEmpty()
                            && !STREAM_CACHE.containsKey(warmVid)
                            && INFLIGHT_PREFETCH.add("yt:" + warmVid)) {
                            PREFETCH_EXECUTOR.execute(() -> {
                                try {
                                    resolveYouTubeInternal(appCtx, warmVid, false, false, false);
                                } catch (Throwable ignored) {
                                } finally {
                                    INFLIGHT_PREFETCH.remove("yt:" + warmVid);
                                }
                            });
                        }
                    }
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

    private static JSArray buildJsArrayFromRenderers(List<JSONObject> renderers, int limit) {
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
                            if ("BADGE_STYLE_TYPE_EXPLICIT".equals(style)
                                || iconType.contains("EXPLICIT")
                                || "Explicit".equalsIgnoreCase(label.trim())
                                || "Explicit".equalsIgnoreCase(tooltip.trim())) {
                                isExplicit = true;
                                break;
                            }
                        }
                    }
                    if (!isExplicit) {
                        String lowerTitle = title.toLowerCase(Locale.ROOT);
                        if (lowerTitle.contains("[explicit]") || lowerTitle.contains("(explicit)")) {
                            isExplicit = true;
                        }
                    }

                    String publishedText = extractTextField(vr.optJSONObject("publishedTimeText"));
                    String derivedReleaseDate = deriveReleaseDateFromRelativeText(publishedText);

                    JSObject item = new JSObject();
                    item.put("id", "ext-youtube-" + videoId);
                    item.put("videoId", videoId);
                    item.put("title", title);
                    item.put("artistName", artist);
                    item.put("durationSec", durationSec);
                    item.put("coverUrl", coverUrl);
                    item.put("pageUrl", "https://www.youtube.com/watch?v=" + videoId);
                    if (!derivedReleaseDate.isEmpty()) {
                        item.put("releaseDate", derivedReleaseDate);
                    }
                    item.put("source", "youtube");
                    item.put("isExplicit", isExplicit);
                    results.put(item);
                }
        return results;
    }

    private static int scoreAudioFormat(JSONObject fmt, boolean adaptive) {
        String url = fmt.optString("url", "");
        String sigCipher = fmt.optString("signatureCipher", fmt.optString("cipher", ""));
        if ((url.isEmpty() || !url.startsWith("http")) && sigCipher.trim().isEmpty()) return -1;
        if (fmt.has("contentLength")) {
            try {
                if (Long.parseLong(fmt.optString("contentLength", "-1")) == 0L) return -1;
            } catch (NumberFormatException ignored) {}
        }
        int itag = fmt.optInt("itag", 0);
        String mime = fmt.optString("mimeType", "").toLowerCase(Locale.ROOT);
        int bitrate = fmt.optInt("bitrate", 0);
        boolean isAudio = adaptive ? mime.startsWith("audio/") : (itag == 18 || itag == 22 || mime.startsWith("audio/"));
        if (!isAudio) return -1;

        int score = bitrate / 1000;
        if (itag == 140) score += 20000;
        else if (itag == 141) score += 19000;
        else if (itag == 139) score += 16000;
        else if (mime.contains("audio/mp4")) score += 15000;
        else if (itag == 251) score += 12000;
        else if (itag == 250) score += 11000;
        else if (itag == 249) score += 10000;
        else if (mime.contains("audio/webm")) score += 9000;
        else if (!adaptive && itag == 18) score += 2000;
        else if (!adaptive && itag == 22) score += 1500;
        return score;
    }

    private static List<JSONObject> collectOrderedAudioCandidates(JSONObject streamingData) {
        return collectOrderedAudioCandidates(streamingData, false);
    }

    private static List<JSONObject> collectOrderedAudioCandidates(JSONObject streamingData, boolean preferMuxedFirst) {
        List<JSONObject> candidates = new ArrayList<>();
        if (streamingData == null) return candidates;

        JSONObject bestMp4 = null;
        int bestMp4Score = -1;
        JSONObject bestWebm = null;
        int bestWebmScore = -1;

        JSONArray adaptive = streamingData.optJSONArray("adaptiveFormats");
        if (adaptive != null) {
            for (int i = 0; i < adaptive.length(); i++) {
                JSONObject fmt = adaptive.optJSONObject(i);
                if (fmt == null) continue;
                int s = scoreAudioFormat(fmt, true);
                if (s < 0) continue;
                String mime = fmt.optString("mimeType", "").toLowerCase(Locale.ROOT);
                if (mime.contains("mp4")) {
                    if (s > bestMp4Score) {
                        bestMp4Score = s;
                        bestMp4 = fmt;
                    }
                } else {
                    if (s > bestWebmScore) {
                        bestWebmScore = s;
                        bestWebm = fmt;
                    }
                }
            }
        }

        JSONObject bestMuxed = null;
        int bestMuxedScore = -1;
        JSONArray muxed = streamingData.optJSONArray("formats");
        if (muxed != null) {
            for (int i = 0; i < muxed.length(); i++) {
                JSONObject fmt = muxed.optJSONObject(i);
                if (fmt == null) continue;
                int s = scoreAudioFormat(fmt, false);
                if (s > bestMuxedScore) {
                    bestMuxedScore = s;
                    bestMuxed = fmt;
                }
            }
        }

        if (preferMuxedFirst && bestMuxed != null) {
            candidates.add(bestMuxed);
            if (bestMp4 != null) candidates.add(bestMp4);
            if (bestWebm != null) candidates.add(bestWebm);
        } else {
            if (bestMp4 != null) candidates.add(bestMp4);
            if (bestWebm != null) candidates.add(bestWebm);
            if (bestMuxed != null) candidates.add(bestMuxed);
        }
        return candidates;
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

    private static final String CPN_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

    private static String generateRandomAlphaNum(int len) {
        StringBuilder sb = new StringBuilder(len);
        java.util.concurrent.ThreadLocalRandom rng = java.util.concurrent.ThreadLocalRandom.current();
        for (int i = 0; i < len; i++) {
            sb.append(CPN_ALPHABET.charAt(rng.nextInt(CPN_ALPHABET.length())));
        }
        return sb.toString();
    }

    private static String decodeHtmlEntities(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        return raw
            .replace("&quot;", "\"")
            .replace("&#039;", "'")
            .replace("&apos;", "'")
            .replace("&#39;", "'")
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .trim();
    }

    private static String extractSapisidFromCookie(String cookie) {
        if (cookie == null || cookie.isEmpty()) return "";
        for (String name : new String[] {"__Secure-3PAPISID=", "SAPISID="}) {
            int idx = cookie.indexOf(name);
            if (idx >= 0) {
                int start = idx + name.length();
                int end = cookie.indexOf(';', start);
                String val = (end > start ? cookie.substring(start, end) : cookie.substring(start)).trim();
                if (!val.isEmpty()) return val;
            }
        }
        return "";
    }

    private static String getYouTubeAuthCookieString() {
        try {
            CookieManager cm = CookieManager.getInstance();
            if (cm == null) return "";
            for (String domain : new String[] {"https://www.youtube.com", "https://music.youtube.com"}) {
                String c = cm.getCookie(domain);
                if (c != null && !extractSapisidFromCookie(c).isEmpty()) {
                    return c;
                }
            }
        } catch (Throwable ignored) {}
        return "";
    }

    public static String getYouTubeAuthCookieStringPublic() {
        return getYouTubeAuthCookieString();
    }

    private static boolean hasSignedInYouTubeCookie() {
        return !extractSapisidFromCookie(getYouTubeAuthCookieString()).isEmpty();
    }

    public static boolean hasSignedInYouTubeCookiePublic() {
        return hasSignedInYouTubeCookie();
    }

    public static void attachYouTubeCookieAuthPublic(Map<String, String> headers, String apiHost) {
        attachYouTubeCookieAuth(headers, apiHost);
    }

    public static void clearYouTubeSignInStatic() {
        try {
            CookieManager cm = CookieManager.getInstance();
            if (cm != null) {
                String[] domains = new String[] {
                    "https://www.youtube.com",
                    "https://music.youtube.com",
                    "https://accounts.google.com",
                    "https://.youtube.com",
                    "https://.google.com"
                };
                String[] authNames = new String[] {
                    "SAPISID", "__Secure-3PAPISID", "__Secure-1PAPISID",
                    "SID", "__Secure-3PSID", "__Secure-1PSID",
                    "HSID", "SSID", "APISID", "LOGIN_INFO", "__Secure-3PSIDTS", "__Secure-1PSIDTS"
                };
                for (String domain : domains) {
                    for (String name : authNames) {
                        cm.setCookie(domain, name + "=; Max-Age=0; Path=/; Secure");
                    }
                }
                cm.flush();
            }
        } catch (Throwable ignored) {}
        STREAM_CACHE.clear();
        PROGRESSIVE_CACHE.clear();
        ytAnonBotBlockedUntilMs = 0L;
        stealthAttemptedSinceBlock = false;
    }

    private static void attachYouTubeCookieAuth(Map<String, String> headers, String apiHost) {
        try {
            String cookie = getYouTubeAuthCookieString();
            if (cookie == null || cookie.isEmpty()) return;
            String sapisid = extractSapisidFromCookie(cookie);
            if (sapisid.isEmpty()) return;
            long ts = System.currentTimeMillis() / 1000L;
            String origin = (apiHost != null && apiHost.contains("music.youtube.com"))
                ? "https://music.youtube.com"
                : "https://www.youtube.com";
            String input = ts + " " + sapisid + " " + origin;
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(40);
            for (byte b : digest) {
                hex.append(String.format(Locale.ROOT, "%02x", b & 0xff));
            }
            headers.put("Cookie", cookie);
            headers.put("Authorization", "SAPISIDHASH " + ts + "_" + hex);
            headers.put("X-Origin", origin);
        } catch (Throwable ignored) {}
    }

    private static CachedStream resolveWithProfile(
        Context ctx,
        String videoId,
        InnerTubeClientProfile profile,
        String initialVisitorData
    ) throws Exception {
        return resolveWithProfile(ctx, videoId, profile, initialVisitorData, null);
    }

    private static CachedStream resolveWithProfile(
        Context ctx,
        String videoId,
        InnerTubeClientProfile profile,
        String initialVisitorData,
        AtomicBoolean botCheckFlag
    ) throws Exception {
        String visitorData = initialVisitorData;
        if ((visitorData == null || visitorData.isEmpty()) && profile.usePoToken) {
            visitorData = YouTubeBotGuardEngine.getCachedVisitorData();
        }
        String effectiveUa = isWebClientProfile(profile.clientName)
            ? YouTubeBotGuardEngine.getWebViewUserAgent()
            : profile.userAgent;
        int maxAttempts = "IOS_PRODUCER".equals(profile.clientName) ? 3 : 1;
        for (int attempt = 0; attempt < maxAttempts; attempt++) {
            JSONObject client = new JSONObject();
            client.put("clientName", profile.clientName);
            client.put("clientVersion", profile.clientVersion);
            client.put("userAgent", effectiveUa);
            client.put("osName", profile.osName);
            client.put("osVersion", profile.osVersion);
            client.put("deviceMake", profile.deviceMake);
            client.put("deviceModel", profile.deviceModel);
            if (profile.androidSdkVersion != null) {
                client.put("androidSdkVersion", Integer.parseInt(profile.androidSdkVersion));
            }
            if (visitorData != null && !visitorData.isEmpty()) {
                client.put("visitorData", visitorData);
            }
            client.put("hl", "en");
            client.put("gl", "US");

            JSONObject context = new JSONObject();
            context.put("client", client);
            if ("TVHTML5_SIMPLY".equals(profile.clientName) || "WEB_EMBEDDED_PLAYER".equals(profile.clientName)) {
                JSONObject thirdParty = new JSONObject();
                thirdParty.put("embedUrl", "https://www.youtube.com/watch?v=" + videoId);
                context.put("thirdParty", thirdParty);
            }

            JSONObject body = new JSONObject();
            body.put("context", context);
            body.put("videoId", videoId);
            body.put("cpn", generateRandomAlphaNum(16));
            body.put("contentCheckOk", true);
            body.put("racyCheckOk", true);

            if (profile.useSts) {
                JSONObject cpc = new JSONObject();
                cpc.put("signatureTimestamp", YouTubeBotGuardEngine.getCachedSts());
                cpc.put("html5Preference", "HTML5_PREF_WANTS");
                JSONObject pc = new JSONObject();
                pc.put("contentPlaybackContext", cpc);
                body.put("playbackContext", pc);
            }
            if (profile.usePoToken) {
                String contentPot = YouTubeBotGuardEngine.mintPoTokenIfWarm(ctx, videoId);
                String sessionPot = (contentPot != null && !contentPot.isEmpty())
                    ? contentPot
                    : YouTubeBotGuardEngine.mintPoTokenIfWarm(ctx, visitorData);
                if (sessionPot != null && !sessionPot.isEmpty()) {
                    JSONObject sid = new JSONObject();
                    sid.put("poToken", sessionPot);
                    body.put("serviceIntegrityDimensions", sid);
                }
            }

            Map<String, String> headers = new java.util.HashMap<>();
            headers.put("X-YouTube-Client-Name", profile.clientNameId);
            headers.put("X-YouTube-Client-Version", profile.clientVersion);
            boolean signedInNow = hasSignedInYouTubeCookie();
            if (!profile.useNativeCleanHeaders) {
                headers.put("Origin", profile.apiHost);
                headers.put("Referer", profile.apiHost + "/watch?v=" + videoId);
                headers.put("Cookie", YouTubeBotGuardEngine.getCookieForUrl(profile.apiHost + "/"));
                attachYouTubeCookieAuth(headers, profile.apiHost);
            } else if (signedInNow && ("ANDROID".equals(profile.clientName) || "IOS".equals(profile.clientName))) {
                attachYouTubeCookieAuth(headers, "https://www.youtube.com");
            }
            if (visitorData != null && !visitorData.isEmpty()) {
                headers.put("X-Goog-Visitor-Id", visitorData);
            }

            String reqUrl = profile.apiHost
                + "/youtubei/v1/player?prettyPrint=false&t="
                + generateRandomAlphaNum(12)
                + "&id="
                + URLEncoder.encode(videoId, "UTF-8");

            String raw = postJson(
                reqUrl,
                body,
                effectiveUa,
                headers,
                3800,
                4500
            );
            JSONObject json = new JSONObject(raw);
            JSONObject playability = json.optJSONObject("playabilityStatus");
            String status = playability != null ? playability.optString("status", "").trim() : "";
            String reason = playability != null ? playability.optString("reason", "").trim() : "";
            JSONObject sdLog = json.optJSONObject("streamingData");
            int adapCnt = sdLog != null && sdLog.optJSONArray("adaptiveFormats") != null ? sdLog.optJSONArray("adaptiveFormats").length() : 0;
            int muxCnt = sdLog != null && sdLog.optJSONArray("formats") != null ? sdLog.optJSONArray("formats").length() : 0;
            boolean hasHlsLog = sdLog != null && sdLog.optString("hlsManifestUrl", "").startsWith("http");
            Log.w("SoundifyYT", "profile=" + profile.clientName + " att=" + attempt + " vdLen=" + (visitorData != null ? visitorData.length() : 0) + " status=" + status + " reason=" + reason + " adap=" + adapCnt + " mux=" + muxCnt + " hls=" + hasHlsLog);

            boolean isBotCheck = (!status.isEmpty() && !"OK".equalsIgnoreCase(status))
                && ("LOGIN_REQUIRED".equalsIgnoreCase(status) || reason.toLowerCase(Locale.ROOT).contains("not a bot"));
            if (isBotCheck && botCheckFlag != null) {
                botCheckFlag.set(true);
            }
            if (isBotCheck && attempt == 0 && visitorData != null && !visitorData.isEmpty()) {
                return null;
            }
            boolean shouldRotateVisitor = (!status.isEmpty() && !"OK".equalsIgnoreCase(status));
            if (shouldRotateVisitor && attempt < maxAttempts - 1) {
                String refreshed = getYouTubeVisitorData(ctx, true);
                visitorData = (refreshed != null) ? refreshed : "";
                continue;
            }
            if (!status.isEmpty() && !"OK".equalsIgnoreCase(status)) {
                return null;
            }

            JSONObject streamingData = json.optJSONObject("streamingData");
            boolean isWebClient = isWebClientProfile(profile.clientName);
            List<JSONObject> candidates = collectOrderedAudioCandidates(
                streamingData,
                isWebClient && System.currentTimeMillis() < webAdaptive403UntilMs
            );
            String streamUrl = "";
            String mimeType = "audio/mp4";
            int bitrate = 128000;
            long contentLength = 0L;
            long approxDurationMs = 0L;
            boolean adaptiveAudioFailedInProfile = false;

            for (JSONObject cand : candidates) {
                String rawMime = cand.optString("mimeType", "audio/mp4");
                String candMime = rawMime.contains(";") ? rawMime.substring(0, rawMime.indexOf(";")).trim() : rawMime.trim();
                int candItag = cand.optInt("itag", 0);
                boolean isMuxedProgressive = !candMime.toLowerCase(Locale.ROOT).startsWith("audio/") && (candItag == 18 || candItag == 22 || candMime.toLowerCase(Locale.ROOT).startsWith("video/"));
                if (adaptiveAudioFailedInProfile && isWebClient && !isMuxedProgressive) {
                    continue;
                }
                String rawUrl = cand.optString("url", "").trim();
                String sigCipher = cand.optString("signatureCipher", cand.optString("cipher", "")).trim();
                String candidateUrl = (!sigCipher.isEmpty() || rawUrl.contains("n="))
                    ? YouTubeBotGuardEngine.solveStreamUrl(ctx, rawUrl, sigCipher)
                    : rawUrl;
                if (candidateUrl == null || candidateUrl.isEmpty() || !candidateUrl.startsWith("http")) {
                    continue;
                }
                int candBitrate = cand.optInt("bitrate", 128000);
                long candApproxDur = cand.optLong("approxDurationMs", 0L);
                long candCl = 0L;
                try {
                    candCl = Long.parseLong(cand.optString("contentLength", "0"));
                } catch (NumberFormatException ignored) {}

                if (profile.usePoToken && !isMuxedProgressive && candidateUrl.contains("googlevideo.com") && !candidateUrl.contains("pot=")) {
                    String sessionGvsPot = (visitorData != null && !visitorData.isEmpty())
                        ? YouTubeBotGuardEngine.mintPoTokenIfWarm(ctx, visitorData)
                        : "";
                    String videoPot = (sessionGvsPot != null && !sessionGvsPot.isEmpty())
                        ? sessionGvsPot
                        : YouTubeBotGuardEngine.mintPoTokenIfWarm(ctx, videoId);
                    if (videoPot != null && !videoPot.isEmpty()) {
                        candidateUrl += (candidateUrl.contains("?") ? "&" : "?") + "pot=" + URLEncoder.encode(videoPot, "UTF-8");
                    }
                }
                boolean isHlsStream = false;
                boolean skipProducerProbe = "IOS_PRODUCER".equals(profile.clientName) && candidateUrl.contains("googlevideo.com");
                streamUrl = candidateUrl;
                boolean probeOk = skipProducerProbe
                    || (isMuxedProgressive
                        ? probePlayableUrl(streamUrl, effectiveUa, isHlsStream, 0, true)
                        : probePlayableUrl(streamUrl, effectiveUa, isHlsStream));
                if (probeOk) {
                    mimeType = candMime.isEmpty() ? "audio/mp4" : candMime;
                    bitrate = candBitrate;
                    contentLength = candCl;
                    approxDurationMs = candApproxDur;
                    Log.w("SoundifyYT", "profile=" + profile.clientName + " SUCCESS itag=" + candItag + " mime=" + mimeType + " skipProbe=" + skipProducerProbe);
                    break;
                }
                if (!isMuxedProgressive) {
                    adaptiveAudioFailedInProfile = true;
                    if (isWebClient && YouTubeBotGuardEngine.isPlayerSolverReady()) {
                        webAdaptive403UntilMs = System.currentTimeMillis() + 15L * 60L * 1000L;
                    }
                }
                streamUrl = "";
                Log.w("SoundifyYT", "profile=" + profile.clientName + " CAND_PROBE_FAILED itag=" + candItag + " mime=" + candMime);
            }

            if (streamUrl.isEmpty() && streamingData != null) {
                String hlsManifest = streamingData.optString("hlsManifestUrl", "").trim();
                if (hlsManifest.startsWith("http")) {
                    boolean isHlsStream = true;
                    streamUrl = hlsManifest;
                    if (probePlayableUrl(streamUrl, effectiveUa, isHlsStream)) {
                        mimeType = "application/x-mpegURL";
                        Log.w("SoundifyYT", "profile=" + profile.clientName + " SUCCESS hls=true");
                    } else {
                        streamUrl = "";
                    }
                }
            }

            if (streamUrl.isEmpty() || !streamUrl.startsWith("http")) {
                Log.w("SoundifyYT", "profile=" + profile.clientName + " NO_PLAYABLE_URL candidates=" + candidates.size());
                return null;
            }

            JSONObject videoDetails = json.optJSONObject("videoDetails");
            String title = videoDetails != null ? videoDetails.optString("title", "") : "";
            String artist = videoDetails != null ? videoDetails.optString("author", "") : "";
            int durationSec = videoDetails != null ? videoDetails.optInt("lengthSeconds", 0) : 0;
            if (durationSec <= 0 && approxDurationMs > 0L) {
                durationSec = (int) Math.round(approxDurationMs / 1000.0);
            }
            String coverUrl = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";

            return new CachedStream(
                streamUrl,
                mimeType.isEmpty() ? "audio/mp4" : mimeType,
                bitrate,
                contentLength,
                durationSec,
                effectiveUa,
                title,
                artist,
                coverUrl
            );
        }
        return null;
    }

    private static CachedStream resolveWithInvidiousBridge(String videoId) {
        String[] hosts = getInvidiousHosts();
        CompletionService<CachedStream> ecs = new ExecutorCompletionService<>(BRIDGE_EXECUTOR);
        List<Future<CachedStream>> futures = new ArrayList<>(hosts.length);
        for (final String host : hosts) {
            futures.add(ecs.submit(() -> {
                try {
                    String encodedId = URLEncoder.encode(videoId, "UTF-8");
                    String raw = null;
                    try {
                        raw = getText(host + "/api/v1/videos/" + encodedId + "?local=true", WEB_USER_AGENT, null, 3800, 4600);
                    } catch (Throwable ignored) {}
                    if (raw == null || raw.isEmpty()) {
                        raw = getText(host + "/api/v1/videos/" + encodedId, WEB_USER_AGENT, null, 3800, 4600);
                    }
                    JSONObject json = new JSONObject(raw);
                    JSONArray formats = json.optJSONArray("adaptiveFormats");
                    if (formats == null || formats.length() == 0) return null;

                    String bestUrl = "";
                    String bestMime = "audio/mp4";
                    int bestBitrate = 128000;
                    long bestCl = 0L;
                    int bestScore = Integer.MIN_VALUE;

                    for (int i = 0; i < formats.length(); i++) {
                        JSONObject fmt = formats.optJSONObject(i);
                        if (fmt == null) continue;
                        String rawUrl = fmt.optString("url", "").trim();
                        if (rawUrl.isEmpty()) continue;
                        if (rawUrl.startsWith("/")) rawUrl = host + rawUrl;
                        if (!rawUrl.startsWith("http")) continue;

                        String type = fmt.optString("type", "").toLowerCase(Locale.ROOT);
                        if (!type.isEmpty() && !type.startsWith("audio/")) continue;

                        int itag = fmt.optInt("itag", 0);
                        int bitrate = fmt.optInt("bitrate", 128000);
                        int score = bitrate / 1000;
                        if (itag == 140) score += 20000;
                        else if (itag == 141) score += 19000;
                        else if (itag == 139) score += 16000;
                        else if (type.contains("audio/mp4")) score += 15000;
                        else if (itag == 251 || type.contains("webm") || type.contains("opus")) score += 11000;
                        if (!rawUrl.contains("googlevideo.com")) score += 5000;

                        if (score > bestScore) {
                            bestScore = score;
                            bestUrl = rawUrl;
                            bestMime = type.contains(";") ? type.substring(0, type.indexOf(";")).trim() : (type.isEmpty() ? "audio/mp4" : type);
                            bestBitrate = bitrate;
                            try {
                                bestCl = Long.parseLong(fmt.optString("clen", "0"));
                            } catch (NumberFormatException ignored) {}
                        }
                    }

                    if (!bestUrl.isEmpty() && probePlayableUrl(bestUrl, WEB_USER_AGENT, false)) {
                        String title = json.optString("title", "");
                        String author = json.optString("author", "");
                        int durSec = json.optInt("lengthSeconds", 0);
                        String cover = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
                        return new CachedStream(
                            bestUrl,
                            bestMime,
                            bestBitrate,
                            bestCl,
                            durSec,
                            WEB_USER_AGENT,
                            title,
                            author,
                            cover
                        );
                    }
                } catch (Throwable ignored) {}
                return null;
            }));
        }
        try {
            long deadline = System.currentTimeMillis() + 2000L;
            for (int i = 0; i < futures.size(); i++) {
                long rem = Math.max(150L, deadline - System.currentTimeMillis());
                try {
                    Future<CachedStream> f = ecs.poll(rem, TimeUnit.MILLISECONDS);
                    if (f == null) break;
                    CachedStream hit = f.get();
                    if (hit != null && hit.url != null && !hit.url.isEmpty()) {
                        return hit;
                    }
                } catch (Throwable ignored) {}
            }
        } finally {
            for (Future<CachedStream> f : futures) {
                if (!f.isDone()) f.cancel(true);
            }
        }
        return null;
    }

    private static CachedStream resolveWithPipedBridge(String videoId) {
        CompletionService<CachedStream> ecs = new ExecutorCompletionService<>(BRIDGE_EXECUTOR);
        List<Future<CachedStream>> futures = new ArrayList<>(PIPED_BRIDGE_HOSTS.length);
        for (final String host : PIPED_BRIDGE_HOSTS) {
            futures.add(ecs.submit(() -> {
                try {
                    String endpoint = host + "/streams/" + URLEncoder.encode(videoId, "UTF-8");
                    String raw = getText(endpoint, WEB_USER_AGENT, null, 4000, 5000);
                    JSONObject json = new JSONObject(raw);
                    JSONArray audioStreams = json.optJSONArray("audioStreams");
                    String bestUrl = "";
                    String bestMime = "audio/mp4";
                    int bestBitrate = 128000;
                    long bestCl = 0L;
                    int bestScore = Integer.MIN_VALUE;

                    if (audioStreams != null) {
                        for (int i = 0; i < audioStreams.length(); i++) {
                            JSONObject fmt = audioStreams.optJSONObject(i);
                            if (fmt == null) continue;
                            String rawUrl = fmt.optString("url", "").trim();
                            if (rawUrl.isEmpty() || !rawUrl.startsWith("http")) continue;
                            String mime = fmt.optString("mimeType", "").toLowerCase(Locale.ROOT);
                            if (!mime.isEmpty() && !mime.startsWith("audio/")) continue;
                            int bitrate = fmt.optInt("bitrate", 128000);
                            int score = bitrate / 1000;
                            if (mime.contains("audio/mp4") || mime.contains("m4a")) score += 18000;
                            else if (mime.contains("webm") || mime.contains("opus")) score += 11000;
                            if (!rawUrl.contains("googlevideo.com")) score += 4000;
                            if (score > bestScore) {
                                bestScore = score;
                                bestUrl = rawUrl;
                                bestMime = mime.contains(";") ? mime.substring(0, mime.indexOf(";")).trim() : (mime.isEmpty() ? "audio/mp4" : mime);
                                bestBitrate = bitrate;
                                bestCl = fmt.optLong("contentLength", 0L);
                            }
                        }
                    }
                    boolean isHls = false;
                    if (bestUrl.isEmpty()) {
                        String hls = json.optString("hls", "").trim();
                        if (hls.startsWith("http")) {
                            bestUrl = hls;
                            bestMime = "application/x-mpegURL";
                            isHls = true;
                        }
                    }
                    if (!bestUrl.isEmpty() && probePlayableUrl(bestUrl, WEB_USER_AGENT, isHls)) {
                        String title = json.optString("title", "");
                        String author = json.optString("uploader", "");
                        int durSec = json.optInt("duration", 0);
                        String cover = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
                        return new CachedStream(
                            bestUrl,
                            bestMime,
                            bestBitrate,
                            bestCl,
                            durSec,
                            WEB_USER_AGENT,
                            title,
                            author,
                            cover
                        );
                    }
                } catch (Throwable ignored) {}
                return null;
            }));
        }
        try {
            long deadline = System.currentTimeMillis() + 2000L;
            for (int i = 0; i < futures.size(); i++) {
                long rem = Math.max(150L, deadline - System.currentTimeMillis());
                try {
                    Future<CachedStream> f = ecs.poll(rem, TimeUnit.MILLISECONDS);
                    if (f == null) break;
                    CachedStream hit = f.get();
                    if (hit != null && hit.url != null && !hit.url.isEmpty()) {
                        return hit;
                    }
                } catch (Throwable ignored) {}
            }
        } finally {
            for (Future<CachedStream> f : futures) {
                if (!f.isDone()) f.cancel(true);
            }
        }
        return null;
    }

    private static long parseQueryLongParam(String streamUrl, String paramName) {
        if (streamUrl == null || streamUrl.isEmpty() || paramName == null) return 0L;
        try {
            Matcher m = Pattern.compile("[?&]" + Pattern.quote(paramName) + "=(\\d+)").matcher(streamUrl);
            if (m.find()) {
                return Long.parseLong(m.group(1));
            }
        } catch (Throwable ignored) {}
        return 0L;
    }

    private static boolean probePlayableUrl(String streamUrl, String userAgent, boolean isHls) {
        return probePlayableUrl(streamUrl, userAgent, isHls, 0, false);
    }

    private static boolean probePlayableUrl(String streamUrl, String userAgent, boolean isHls, int hlsDepth) {
        return probePlayableUrl(streamUrl, userAgent, isHls, hlsDepth, false);
    }

    private static boolean probePlayableUrl(String streamUrl, String userAgent, boolean isHls, int hlsDepth, boolean skipTailProbe) {
        String netKey = getActiveNetworkKey(sAppContext);
        boolean startWithIpv4 = IPV4_REQUIRED_NETWORK_KEYS.contains(netKey);
        try {
            return probePlayableUrlOnce(streamUrl, userAgent, isHls, hlsDepth, skipTailProbe, startWithIpv4);
        } catch (IOException ioEx) {
            if (startWithIpv4) {
                Log.w("SoundifyYT", "probe EXC=" + ioEx.getClass().getSimpleName() + ": " + ioEx.getMessage());
                return false;
            }
            try {
                boolean okV4 = probePlayableUrlOnce(streamUrl, userAgent, isHls, hlsDepth, skipTailProbe, true);
                if (okV4) {
                    rememberIpv4Required(netKey);
                }
                return okV4;
            } catch (Throwable retryEx) {
                Log.w("SoundifyYT", "probe IPv4 EXC=" + retryEx.getClass().getSimpleName() + ": " + retryEx.getMessage());
                return false;
            }
        } catch (Throwable ex) {
            Log.w("SoundifyYT", "probe EXC=" + ex.getClass().getSimpleName() + ": " + ex.getMessage());
            return false;
        }
    }

    private static boolean probePlayableUrlOnce(String streamUrl, String userAgent, boolean isHls, int hlsDepth, boolean skipTailProbe, boolean forceIpv4) throws IOException {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(streamUrl);
            String lowerReq = streamUrl.toLowerCase(Locale.ROOT);
            boolean hasPathOrQueryRange = lowerReq.contains("/range/") || lowerReq.contains("range=");
            conn = openHttpWithIpv4Fallback(streamUrl, forceIpv4);
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(3800);
            conn.setReadTimeout(4500);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", "*/*");
            if (userAgent != null && !userAgent.isEmpty()) {
                conn.setRequestProperty("User-Agent", userAgent);
            }
            boolean isBrowserUa = userAgent == null || !userAgent.startsWith("com.google.");
            if ((lowerReq.contains("googlevideo.com") || lowerReq.contains("youtube.com")) && isBrowserUa) {
                conn.setRequestProperty("Origin", "https://m.youtube.com");
                conn.setRequestProperty("Referer", "https://m.youtube.com/");
                String ytCookie = YouTubeBotGuardEngine.getCookieForUrl(streamUrl);
                if (ytCookie != null && !ytCookie.isEmpty()) {
                    conn.setRequestProperty("Cookie", ytCookie);
                }
            }
            if (!isHls && !hasPathOrQueryRange) {
                long clen = parseQueryLongParam(streamUrl, "clen");
                if (!skipTailProbe && lowerReq.contains("googlevideo.com") && clen > 1_200_000L) {
                    conn.setRequestProperty("Range", "bytes=" + Math.max(0L, clen - 16384L) + "-" + (clen - 1L));
                } else {
                    conn.setRequestProperty("Range", "bytes=0-1023");
                }
            }
            int code = conn.getResponseCode();
            String ctype = conn.getContentType();
            if (isHls) {
                if (code < 200 || code >= 300) {
                    Log.w("SoundifyYT", "probe FAIL hls code=" + code + " ct=" + ctype);
                    return false;
                }
            } else {
                if (code != 200 && code != 206) {
                    Log.w("SoundifyYT", "probe FAIL code=" + code + " ct=" + ctype + " skipTail=" + skipTailProbe);
                    return false;
                }
            }
            if (ctype != null) {
                String lower = ctype.toLowerCase(Locale.ROOT);
                if (lower.contains("text/html") || lower.contains("application/json")) {
                    Log.w("SoundifyYT", "probe FAIL badCT=" + ctype);
                    return false;
                }
            }
            try (InputStream is = conn.getInputStream()) {
                if (!isHls) {
                    byte[] buf = new byte[64];
                    int n = is.read(buf);
                    return n > 0;
                }
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                byte[] buf = new byte[1024];
                int total = 0;
                int n;
                while (total < 16384 && (n = is.read(buf)) != -1) {
                    baos.write(buf, 0, n);
                    total += n;
                }
                String playlist = baos.toString(StandardCharsets.UTF_8.name());
                if (playlist.trim().isEmpty()) return false;
                // Verify at least one underlying HLS variant or media segment is actually readable (prevents 403 manifest traps)
                if (hlsDepth < 2) {
                    String audioMediaUri = null;
                    String segmentOrVariantUri = null;
                    String initMapUri = null;
                    for (String rawLine : playlist.split("\\r?\\n")) {
                        String line = rawLine.trim();
                        if (line.isEmpty()) continue;
                        if (line.startsWith("#EXT-X-MEDIA:") && line.toUpperCase(Locale.ROOT).contains("TYPE=AUDIO")) {
                            int uriIdx = line.indexOf("URI=\"");
                            if (uriIdx >= 0) {
                                int endIdx = line.indexOf('"', uriIdx + 5);
                                if (endIdx > uriIdx + 5) {
                                    audioMediaUri = line.substring(uriIdx + 5, endIdx).trim();
                                    break;
                                }
                            }
                            continue;
                        }
                        if (line.startsWith("#EXT-X-MAP:") && initMapUri == null) {
                            int uriIdx = line.indexOf("URI=\"");
                            if (uriIdx >= 0) {
                                int endIdx = line.indexOf('"', uriIdx + 5);
                                if (endIdx > uriIdx + 5) {
                                    initMapUri = line.substring(uriIdx + 5, endIdx).trim();
                                }
                            }
                            continue;
                        }
                        if (line.startsWith("#")) continue;
                        if (segmentOrVariantUri == null) {
                            segmentOrVariantUri = line;
                        }
                    }
                    String firstUri = audioMediaUri != null ? audioMediaUri : (segmentOrVariantUri != null ? segmentOrVariantUri : initMapUri);
                    if (firstUri != null && !firstUri.isEmpty()) {
                        String resolvedChild = new URL(u, firstUri).toString();
                        boolean childIsHls = resolvedChild.toLowerCase(Locale.ROOT).contains(".m3u8")
                            || resolvedChild.toLowerCase(Locale.ROOT).contains("/playlist/index.m3u8");
                        return probePlayableUrl(resolvedChild, userAgent, childIsHls, hlsDepth + 1);
                    }
                }
                return true;
            }
        } catch (IOException ioEx) {
            throw ioEx;
        } catch (Throwable ex) {
            Log.w("SoundifyYT", "probe EXC=" + ex.getClass().getSimpleName() + ": " + ex.getMessage());
            return false;
        } finally {
            disconnectOffMainThread(conn);
        }
    }

    private static boolean isHlsStreamEntry(CachedStream s) {
        if (s == null || s.url == null) return false;
        String lowerUrl = s.url.toLowerCase(Locale.ROOT);
        String lowerMime = s.mimeType != null ? s.mimeType.toLowerCase(Locale.ROOT) : "";
        return lowerUrl.contains(".m3u8") || lowerMime.contains("mpegurl");
    }

    private static CachedStream resolveYouTubeInternal(Context ctx, String videoId, boolean forceRefresh) {
        return resolveYouTubeInternal(ctx, videoId, forceRefresh, false, false);
    }

    private static CachedStream resolveYouTubeInternal(
        Context ctx,
        String videoId,
        boolean forceRefresh,
        boolean preferProgressive
    ) {
        return resolveYouTubeInternal(ctx, videoId, forceRefresh, preferProgressive, false);
    }

    private static CachedStream resolveYouTubeInternal(
        Context ctx,
        String videoId,
        boolean forceRefresh,
        boolean preferProgressive,
        boolean allowStealthFallback
    ) {
        if (!forceRefresh) {
            if (preferProgressive) {
                CachedStream progCached = PROGRESSIVE_CACHE.get(videoId);
                if (progCached != null && System.currentTimeMillis() < progCached.expiresAtMs && !isHlsStreamEntry(progCached)) {
                    if (progCached.userAgent != null && !progCached.userAgent.isEmpty()) {
                        STREAM_UA_BY_URL.put(progCached.url, progCached.userAgent);
                    }
                    return progCached;
                }
            }
            CachedStream cached = STREAM_CACHE.get(videoId);
            if (cached != null && System.currentTimeMillis() < cached.expiresAtMs && (!preferProgressive || !isHlsStreamEntry(cached))) {
                if (cached.userAgent != null && !cached.userAgent.isEmpty()) {
                    STREAM_UA_BY_URL.put(cached.url, cached.userAgent);
                }
                return cached;
            }
        }

        if (!forceRefresh && !hasSignedInYouTubeCookie() && System.currentTimeMillis() < ytAnonBotBlockedUntilMs) {
            return null;
        }
        final String inflightKey = preferProgressive ? (videoId + "#prog") : videoId;
        PendingResolve<CachedStream> mine = new PendingResolve<>();
        if (!forceRefresh) {
            PendingResolve<CachedStream> existing = INFLIGHT_YT_RESOLVES.putIfAbsent(inflightKey, mine);
            if (existing != null) {
                CachedStream joined = existing.await(8000L);
                if (joined != null && (!preferProgressive || !isHlsStreamEntry(joined))) return joined;
            }
        } else {
            STREAM_CACHE.remove(videoId);
            if (preferProgressive) {
                PROGRESSIVE_CACHE.remove(videoId);
            }
            INFLIGHT_YT_RESOLVES.put(inflightKey, mine);
        }

        CachedStream resolved = null;
        CachedStream hlsFallback = null;
        try {
            // Ensure player JS URL is known via fast /iframe_api (immune to /watch HTTP_429)
            if (YouTubeBotGuardEngine.getCachedPlayerJsUrl().isEmpty()) {
                PREFETCH_EXECUTOR.execute(YouTubeBotGuardEngine::ensurePlayerJsUrlFromIframeApi);
            }
            // Fetch full watch-page visitorData (~452 chars) + STS + player jsUrl before launching InnerTube race
            String vd = YouTubeBotGuardEngine.getCachedVisitorData();
            boolean hasAuthCookie = hasSignedInYouTubeCookie();
            if ((!hasAuthCookie || vd == null || vd.length() < 20) && (vd == null || vd.length() < 100)) {
                try {
                    Future<String> vdFuture = PREFETCH_EXECUTOR.submit(() -> YouTubeBotGuardEngine.ensureWatchPageMeta(videoId));
                    vd = vdFuture.get(1800L, TimeUnit.MILLISECONDS);
                } catch (Throwable ignored) {
                    vd = YouTubeBotGuardEngine.getCachedVisitorData();
                }
            }
            if (vd == null || vd.isEmpty()) {
                vd = cachedVisitorData;
            }
            final String visitorData = vd;
            InnerTubeClientProfile producerProfile = null;
            for (final InnerTubeClientProfile profile : PLAYER_PROFILES) {
                if ("IOS_PRODUCER".equals(profile.clientName)) {
                    producerProfile = profile;
                    break;
                }
            }

            // Authenticated Fast-Path: When user signed into YouTube in-app, prioritize authenticated web/TV clients
            if (hasSignedInYouTubeCookie()) {
                if (!YouTubeBotGuardEngine.isPlayerSolverReady()) {
                    YouTubeBotGuardEngine.ensurePlayerJsUrlFromIframeApi();
                }
                CompletionService<CachedStream> authEcs = new ExecutorCompletionService<>(PROBE_EXECUTOR);
                List<Future<CachedStream>> authFutures = new ArrayList<>(4);
                for (final InnerTubeClientProfile profile : PLAYER_PROFILES) {
                    if ("WEB_REMIX".equals(profile.clientName)
                        || "TVHTML5".equals(profile.clientName)
                        || "MWEB".equals(profile.clientName)) {
                        authFutures.add(authEcs.submit((Callable<CachedStream>) () -> {
                            try {
                                return resolveWithProfile(ctx, videoId, profile, visitorData, null);
                            } catch (Throwable ex) {
                                return null;
                            }
                        }));
                    }
                }
                try {
                    long authDeadline = System.currentTimeMillis() + 5500L;
                    for (int i = 0; i < authFutures.size(); i++) {
                        long rem = Math.max(120L, authDeadline - System.currentTimeMillis());
                        Future<CachedStream> fin = authEcs.poll(rem, TimeUnit.MILLISECONDS);
                        if (fin == null) break;
                        CachedStream hit = fin.get();
                        if (hit != null && hit.url != null && !hit.url.isEmpty()) {
                            if (!isHlsStreamEntry(hit)) {
                                resolved = hit;
                                break;
                            } else if (hlsFallback == null) {
                                hlsFallback = hit;
                            }
                        }
                    }
                } catch (Throwable ignored) {
                } finally {
                    for (Future<CachedStream> f : authFutures) {
                        if (!f.isDone()) f.cancel(true);
                    }
                }
            }

            // Phase 1A: Single clean IOS_PRODUCER request first (zero 7-client burst spam or IP flagging)
            final AtomicBoolean phase1aBotCheck = new AtomicBoolean(false);
            final AtomicBoolean phase1bBotCheck = new AtomicBoolean(false);
            if (resolved == null && producerProfile != null) {
                final InnerTubeClientProfile targetProfile = producerProfile;
                Future<CachedStream> producerFuture = PROBE_EXECUTOR.submit(
                    (Callable<CachedStream>) () -> {
                        try {
                            return resolveWithProfile(ctx, videoId, targetProfile, visitorData, phase1aBotCheck);
                        } catch (Throwable ex) {
                            lastYtResolveError = ex.getClass().getSimpleName() + ": " + (ex.getMessage() != null ? ex.getMessage() : "");
                            Log.w("SoundifyYT", "Phase1A exc=" + lastYtResolveError);
                            return null;
                        }
                    }
                );
                try {
                    CachedStream producerAttempt = producerFuture.get(4800L, TimeUnit.MILLISECONDS);
                    if (producerAttempt != null && producerAttempt.url != null && !producerAttempt.url.isEmpty()) {
                        if (!isHlsStreamEntry(producerAttempt)) {
                            resolved = producerAttempt;
                        } else if (hlsFallback == null) {
                            hlsFallback = producerAttempt;
                        }
                    }
                } catch (Throwable ex) {
                    lastYtResolveError = ex.getClass().getSimpleName() + ": " + (ex.getMessage() != null ? ex.getMessage() : "");
                    Log.w("SoundifyYT", "Phase1A futureErr=" + lastYtResolveError);
                } finally {
                    if (!producerFuture.isDone()) {
                        producerFuture.cancel(true);
                    }
                }
            }

            // Phase 1B: Fallback parallel race ONLY if IOS_PRODUCER did not return a progressive stream
            if (resolved == null) {
                CompletionService<CachedStream> ecs = new ExecutorCompletionService<>(PROBE_EXECUTOR);
                List<Future<CachedStream>> futures = new ArrayList<>(PLAYER_PROFILES.length);
                for (final InnerTubeClientProfile profile : PLAYER_PROFILES) {
                    if ("IOS_PRODUCER".equals(profile.clientName)) continue;
                    futures.add(ecs.submit((Callable<CachedStream>) () -> {
                        try {
                            return resolveWithProfile(ctx, videoId, profile, visitorData, phase1bBotCheck);
                        } catch (Throwable ex) {
                            lastYtResolveError = ex.getClass().getSimpleName() + ": " + (ex.getMessage() != null ? ex.getMessage() : "");
                            Log.w("SoundifyYT", "Phase1B " + profile.clientName + " exc=" + lastYtResolveError);
                            return null;
                        }
                    }));
                }

                try {
                    long deadlineMs = System.currentTimeMillis() + 2600L;
                    deadlineMs += 4400L; // Extra budget for first cold PlayerJsSolver base.js load/solve
                    for (int i = 0; i < futures.size(); i++) {
                        long remainingMs = (!preferProgressive && hlsFallback != null)
                            ? Math.min(1200L, Math.max(120L, deadlineMs - System.currentTimeMillis()))
                            : Math.max(180L, deadlineMs - System.currentTimeMillis());
                        try {
                            Future<CachedStream> finished = ecs.poll(remainingMs, java.util.concurrent.TimeUnit.MILLISECONDS);
                            if (finished == null) {
                                break;
                            }
                            CachedStream attempt = finished.get();
                            if (attempt != null && attempt.url != null && !attempt.url.isEmpty()) {
                                boolean isAttemptHls = isHlsStreamEntry(attempt);
                                if (!isAttemptHls) {
                                    resolved = attempt;
                                    break;
                                }
                                if (hlsFallback == null) {
                                    hlsFallback = attempt;
                                }
                            }
                        } catch (Throwable ignored) {}
                    }
                } finally {
                    for (Future<CachedStream> f : futures) {
                        if (!f.isDone()) {
                            f.cancel(true);
                        }
                    }
                }
            }

            if (resolved == null && hlsFallback != null && !preferProgressive) {
                resolved = hlsFallback;
            }

            boolean anonBotBlocked = phase1aBotCheck.get() && phase1bBotCheck.get() && !hasSignedInYouTubeCookie();
            // Phase 2: Stealth Chromium WebView Rescue ONLY when explicitly resolving playback (never on search/prefetch)
            if (allowStealthFallback && resolved == null && ctx != null && (forceRefresh || !anonBotBlocked || !stealthAttemptedSinceBlock)) {
                if (anonBotBlocked) {
                    stealthAttemptedSinceBlock = true;
                }
                YouTubeBotGuardEngine.CapturedAudioResult stealth =
                    YouTubeBotGuardEngine.captureAudioStreamViaStealthWebView(ctx, videoId, 4500L);
                if (stealth != null
                    && stealth.url != null
                    && !stealth.url.isEmpty()
                    && !stealth.url.contains("sabr=1")) {
                    boolean isStealthHls = stealth.url.contains(".m3u8")
                        || "application/x-mpegURL".equalsIgnoreCase(stealth.mimeType);
                    boolean stealthProbeOk = !(preferProgressive && isStealthHls)
                        && (isStealthHls
                            ? probePlayableUrl(stealth.url, stealth.userAgent, true, 0, true)
                            : probePlayableUrl(stealth.url, stealth.userAgent, false, 0, true));
                    if (stealthProbeOk) {
                        String resolvedMime = (stealth.mimeType != null && !stealth.mimeType.isEmpty())
                            ? stealth.mimeType
                            : (isStealthHls ? "application/x-mpegURL" : "audio/mp4");
                        resolved = new CachedStream(
                            stealth.url,
                            resolvedMime,
                            128000,
                            stealth.contentLength,
                            0,
                            stealth.userAgent,
                            "",
                            "",
                            "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"
                        );
                    }
                }
            }
            if (resolved == null) {
                try {
                    Future<CachedStream> invFut = BRIDGE_EXECUTOR.submit(() -> resolveWithInvidiousBridge(videoId));
                    Future<CachedStream> pipFut = BRIDGE_EXECUTOR.submit(() -> resolveWithPipedBridge(videoId));
                    long bridgeDeadline = System.currentTimeMillis() + 2200L;
                    try {
                        CachedStream invRes = invFut.get(Math.max(200L, bridgeDeadline - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
                        if (invRes != null && invRes.url != null && !invRes.url.isEmpty()) {
                            if (!isHlsStreamEntry(invRes)) resolved = invRes;
                            else if (hlsFallback == null) hlsFallback = invRes;
                        }
                    } catch (Throwable ignored) {}
                    if (resolved == null) {
                        try {
                            CachedStream pipRes = pipFut.get(Math.max(200L, bridgeDeadline - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
                            if (pipRes != null && pipRes.url != null && !pipRes.url.isEmpty()) {
                                if (!isHlsStreamEntry(pipRes)) resolved = pipRes;
                                else if (hlsFallback == null) hlsFallback = pipRes;
                            }
                        } catch (Throwable ignored) {}
                    }
                    if (!invFut.isDone()) invFut.cancel(true);
                    if (!pipFut.isDone()) pipFut.cancel(true);
                } catch (Throwable ignored) {}
            }
            if (resolved == null && hlsFallback != null) {
                resolved = hlsFallback;
            }

            if (resolved != null) {
                ytAnonBotBlockedUntilMs = 0L;
                stealthAttemptedSinceBlock = false;
                trimMapIfOversized(STREAM_CACHE, 160);
                STREAM_CACHE.put(videoId, resolved);
                if (!isHlsStreamEntry(resolved)) {
                    trimMapIfOversized(PROGRESSIVE_CACHE, 160);
                    PROGRESSIVE_CACHE.put(videoId, resolved);
                }
                if (resolved.userAgent != null && !resolved.userAgent.isEmpty()) {
                    trimMapIfOversized(STREAM_UA_BY_URL, 160);
                    STREAM_UA_BY_URL.put(resolved.url, resolved.userAgent);
                }
            } else if (anonBotBlocked) {
                ytAnonBotBlockedUntilMs = System.currentTimeMillis() + 60_000L;
            }
            return resolved;
        } finally {
            mine.complete(resolved);
            INFLIGHT_YT_RESOLVES.remove(inflightKey, mine);
        }
    }

    public static synchronized void updateSoundCloudClientIdPublic(Context ctx, String clientId) {
        if (clientId == null) return;
        String trimmed = clientId.trim();
        if (trimmed.length() < 20 || trimmed.length() > 48 || !trimmed.matches("^[a-zA-Z0-9_-]+$")) return;
        long now = System.currentTimeMillis();
        cachedScClientId = trimmed;
        scClientIdFetchedAtMs = now;
        if (ctx != null) {
            try {
                ctx.getSharedPreferences(SC_PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(SC_PREF_CLIENT_ID, trimmed)
                    .putLong(SC_PREF_FETCHED_AT, now)
                    .apply();
            } catch (Throwable ignored) {}
        }
    }

    public static String getSoundCloudClientIdPublic(Context ctx, boolean forceRefresh) {
        return getSoundCloudClientId(ctx, forceRefresh);
    }

    private static synchronized String getSoundCloudClientId(Context ctx, boolean forceRefresh) {
        long now = System.currentTimeMillis();
        if (!forceRefresh && cachedScClientId != null && (now - scClientIdFetchedAtMs) < SC_CLIENT_ID_TTL_MS) {
            return cachedScClientId;
        }
        if (!forceRefresh && ctx != null) {
            try {
                SharedPreferences prefs = ctx.getSharedPreferences(SC_PREFS_NAME, Context.MODE_PRIVATE);
                String savedId = prefs.getString(SC_PREF_CLIENT_ID, null);
                long savedAt = prefs.getLong(SC_PREF_FETCHED_AT, 0L);
                if (savedId != null && !savedId.isEmpty() && (now - savedAt) < SC_CLIENT_ID_TTL_MS) {
                    cachedScClientId = savedId;
                    scClientIdFetchedAtMs = savedAt;
                    return savedId;
                }
            } catch (Throwable ignored) {}
        }

        try {
            String html = getText("https://soundcloud.com", WEB_USER_AGENT, null, 6000, 8000);
            Set<String> assetUrlsSet = new LinkedHashSet<>();
            Matcher m = SC_ASSET_PATTERN.matcher(html);
            while (m.find()) {
                assetUrlsSet.add(m.group());
            }
            List<String> assetUrls = new ArrayList<>(assetUrlsSet);
            int checked = 0;
            for (int i = assetUrls.size() - 1; i >= 0 && checked < 12; i--) {
                checked++;
                String foundId = scanStreamForSoundCloudClientId(assetUrls.get(i));
                if (foundId != null && !foundId.isEmpty()) {
                    cachedScClientId = foundId;
                    scClientIdFetchedAtMs = now;
                    if (ctx != null) {
                        try {
                            ctx.getSharedPreferences(SC_PREFS_NAME, Context.MODE_PRIVATE)
                                .edit()
                                .putString(SC_PREF_CLIENT_ID, foundId)
                                .putLong(SC_PREF_FETCHED_AT, now)
                                .apply();
                        } catch (Throwable ignored) {}
                    }
                    return foundId;
                }
            }
        } catch (Throwable ignored) {}
        if (cachedScClientId == null || cachedScClientId.isEmpty()) {
            cachedScClientId = FALLBACK_SC_CLIENT_ID;
        }
        // Cache fallback only briefly (5 minutes) instead of 24h so scraping retries quickly
        scClientIdFetchedAtMs = now - SC_CLIENT_ID_TTL_MS + 5L * 60L * 1000L;
        return cachedScClientId;
    }

    public static void cacheSoundCloudTranscodingHintFromTrackJson(JSONObject tr) {
        if (tr == null) return;
        try {
            String permalink = tr.optString("permalink_url", "").trim();
            if (permalink.isEmpty()) return;
            JSONObject media = tr.optJSONObject("media");
            JSONArray transcodings = media != null ? media.optJSONArray("transcodings") : null;
            if (transcodings == null || transcodings.length() == 0) return;
            String bestTcUrl = "";
            String bestTcProto = "hls";
            String bestTcMime = "audio/mpeg";
            int bestTcScore = Integer.MIN_VALUE;
            for (int j = 0; j < transcodings.length(); j++) {
                JSONObject tc = transcodings.optJSONObject(j);
                if (tc == null || tc.optBoolean("snipped", false)) continue;
                String tcUrl = tc.optString("url", "").trim();
                if (tcUrl.isEmpty()) continue;
                JSONObject tcFmt = tc.optJSONObject("format");
                String proto = tcFmt != null ? tcFmt.optString("protocol", "").toLowerCase(Locale.ROOT) : "";
                String mime = tcFmt != null ? tcFmt.optString("mime_type", "").toLowerCase(Locale.ROOT) : "";
                if (proto.contains("encrypted") || proto.contains("drm")) continue;
                if ("hls".equals(proto) && (mime.contains("ogg") || mime.contains("opus"))) continue;
                int s = -1;
                if ("progressive".equals(proto)) {
                    s = 1000 + (mime.contains("mpeg") ? 200 : (mime.contains("mp4") || mime.contains("aac") ? 150 : 0));
                } else if ("hls".equals(proto)) {
                    s = 500 + (mime.contains("mp4") || mime.contains("aac") ? 200 : 150);
                }
                if (s > bestTcScore) {
                    bestTcScore = s;
                    bestTcUrl = tcUrl;
                    bestTcProto = proto;
                    bestTcMime = mime.contains(";") ? mime.substring(0, mime.indexOf(";")).trim() : (mime.isEmpty() ? "audio/mpeg" : mime);
                }
            }
            if (bestTcUrl.isEmpty()) return;
            int durationSec = (int) Math.round(tr.optLong("duration", 0L) / 1000.0);
            trimMapIfOversized(SC_TRANSCODING_HINT_CACHE, 160);
            SC_TRANSCODING_HINT_CACHE.put(
                permalink,
                new ScTranscodingHint(bestTcUrl, bestTcProto, bestTcMime, Math.max(1, durationSec))
            );
        } catch (Throwable ignored) {}
    }

    private static CachedSoundCloudStream resolveSoundCloudInternal(Context ctx, String targetUrl, boolean forceRefresh) {
        if (targetUrl == null || targetUrl.trim().isEmpty()) return null;
        String cleanUrl = targetUrl.trim();
        if (!forceRefresh) {
            CachedSoundCloudStream cached = SC_STREAM_CACHE.get(cleanUrl);
            if (cached != null && System.currentTimeMillis() < cached.expiresAtMs) {
                STREAM_UA_BY_URL.put(cached.url, cached.userAgent);
                return cached;
            }
        }

        PendingResolve<CachedSoundCloudStream> mine = new PendingResolve<>();
        if (!forceRefresh) {
            PendingResolve<CachedSoundCloudStream> existing = INFLIGHT_SC_RESOLVES.putIfAbsent(cleanUrl, mine);
            if (existing != null) {
                CachedSoundCloudStream joined = existing.await(5200L);
                if (joined != null) return joined;
            }
        } else {
            INFLIGHT_SC_RESOLVES.put(cleanUrl, mine);
        }

        CachedSoundCloudStream resolvedResult = null;
        try {
        String clientId = getSoundCloudClientId(ctx, false);
        if (clientId == null || clientId.isEmpty()) {
            clientId = getSoundCloudClientId(ctx, true);
        }
        if (clientId == null || clientId.isEmpty()) return null;

        // 1-Step SoundCloud fast path using cached transcoding hint from searchSoundCloud
        if (!forceRefresh) {
            ScTranscodingHint hint = SC_TRANSCODING_HINT_CACHE.get(cleanUrl);
            if (hint != null && System.currentTimeMillis() < hint.expiresAtMs && hint.transcodingUrl != null && !hint.transcodingUrl.isEmpty()) {
                try {
                    String sep = hint.transcodingUrl.contains("?") ? "&" : "?";
                    String directReqUrl = hint.transcodingUrl + sep + "client_id=" + URLEncoder.encode(clientId, "UTF-8");
                    String streamJsonRaw = getText(directReqUrl, WEB_USER_AGENT, null, 3500, 4500);
                    String finalStreamUrl = new JSONObject(streamJsonRaw).optString("url", "").trim();
                    if (!finalStreamUrl.isEmpty() && finalStreamUrl.startsWith("http")) {
                        CachedSoundCloudStream fastSc = new CachedSoundCloudStream(
                            finalStreamUrl,
                            hint.mimeType,
                            hint.protocol,
                            hint.durationSec,
                            WEB_USER_AGENT
                        );
                        trimMapIfOversized(SC_STREAM_CACHE, 160);
                        SC_STREAM_CACHE.put(cleanUrl, fastSc);
                        trimMapIfOversized(STREAM_UA_BY_URL, 160);
                        STREAM_UA_BY_URL.put(fastSc.url, fastSc.userAgent);
                        resolvedResult = fastSc;
                        return fastSc;
                    }
                } catch (Throwable ignored) {
                    SC_TRANSCODING_HINT_CACHE.remove(cleanUrl);
                }
            }
        }

        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                String apiUrl;
                Matcher trackIdMatch = SC_API_TRACK_ID.matcher(cleanUrl);
                if (trackIdMatch.find()) {
                    apiUrl = "https://api-v2.soundcloud.com/tracks/" + trackIdMatch.group(1)
                        + "?client_id=" + URLEncoder.encode(clientId, "UTF-8");
                } else {
                    apiUrl = "https://api-v2.soundcloud.com/resolve?url="
                        + URLEncoder.encode(cleanUrl, "UTF-8")
                        + "&client_id=" + URLEncoder.encode(clientId, "UTF-8");
                }

                String metaRaw;
                try {
                    metaRaw = getText(apiUrl, WEB_USER_AGENT, null, 4000, 5000);
                } catch (Exception e) {
                    String msg = e.getMessage() != null ? e.getMessage() : "";
                    lastScResolveError = e.getClass().getSimpleName() + ": " + msg;
                    if (attempt == 0 && (msg.contains("HTTP_401") || msg.contains("HTTP_403"))) {
                        clientId = getSoundCloudClientId(ctx, true);
                        if (clientId == null || clientId.isEmpty()) return null;
                        continue;
                    }
                    return null;
                }

                JSONObject trackObj = new JSONObject(metaRaw);
                JSONObject media = trackObj.optJSONObject("media");
                JSONArray transcodings = media != null ? media.optJSONArray("transcodings") : null;
                if (transcodings == null || transcodings.length() == 0) return null;

                JSONObject chosen = null;
                int bestScore = Integer.MIN_VALUE;

                for (int i = 0; i < transcodings.length(); i++) {
                    JSONObject tc = transcodings.optJSONObject(i);
                    if (tc == null) continue;
                    String tcUrl = tc.optString("url", "").trim();
                    if (tcUrl.isEmpty()) continue;
                    // Reject 30-second Go+ snippets cleanly so caller can fall back to full playable mirror.
                    boolean snipped = tc.optBoolean("snipped", false);
                    if (snipped) continue;

                    JSONObject fmt = tc.optJSONObject("format");
                    String protocol = fmt != null ? fmt.optString("protocol", "").toLowerCase(Locale.ROOT) : "";
                    String mime = fmt != null ? fmt.optString("mime_type", "").toLowerCase(Locale.ROOT) : "";

                    // Reject AES-CTR / AES-CBC encrypted SoundCloud HLS (ExoPlayer cannot decrypt SoundCloud keys)
                    // and Ogg/Opus inside HLS (unsupported by Android media3-exoplayer-hls -> silent/fail).
                    if (protocol.contains("encrypted") || protocol.contains("drm")) continue;
                    if ("hls".equals(protocol) && (mime.contains("ogg") || mime.contains("opus"))) continue;

                    int score = -1;
                    if ("progressive".equals(protocol)) {
                        score = 1000;
                        if (mime.contains("mpeg")) score += 200;
                        else if (mime.contains("mp4") || mime.contains("aac")) score += 150;
                    } else if ("hls".equals(protocol)) {
                        score = 500;
                        if (mime.contains("mp4") || mime.contains("mp4a") || mime.contains("aac")) score += 200;
                        else if (mime.contains("mpegurl") || mime.contains("mpeg")) score += 150;
                    }
                    if (score > bestScore) {
                        bestScore = score;
                        chosen = tc;
                    }
                }

                if (chosen == null) return null;

                String transcodingUrl = chosen.optString("url", "").trim();
                JSONObject fmt = chosen.optJSONObject("format");
                String chosenProtocol = fmt != null ? fmt.optString("protocol", "hls") : "hls";
                String chosenMime = fmt != null ? fmt.optString("mime_type", "audio/mpeg") : "audio/mpeg";
                if (chosenMime.contains(";")) {
                    chosenMime = chosenMime.substring(0, chosenMime.indexOf(";")).trim();
                }

                String sep = transcodingUrl.contains("?") ? "&" : "?";
                String streamReqUrl = transcodingUrl + sep + "client_id=" + URLEncoder.encode(clientId, "UTF-8");
                String streamJsonRaw;
                try {
                    streamJsonRaw = getText(streamReqUrl, WEB_USER_AGENT, null, 4000, 5000);
                } catch (Exception streamErr) {
                    String sMsg = streamErr.getMessage() != null ? streamErr.getMessage() : "";
                    if (attempt == 0 && (sMsg.contains("HTTP_401") || sMsg.contains("HTTP_403"))) {
                        clientId = getSoundCloudClientId(ctx, true);
                        if (clientId != null && !clientId.isEmpty()) continue;
                    }
                    return null;
                }
                JSONObject streamJson = new JSONObject(streamJsonRaw);
                String finalStreamUrl = streamJson.optString("url", "").trim();
                if (finalStreamUrl.isEmpty() || !finalStreamUrl.startsWith("http")) {
                    return null;
                }

                int durationSec = (int) Math.round(trackObj.optLong("duration", 0L) / 1000.0);
                CachedSoundCloudStream resolved = new CachedSoundCloudStream(
                    finalStreamUrl,
                    chosenMime.isEmpty() ? "audio/mpeg" : chosenMime,
                    chosenProtocol,
                    Math.max(0, durationSec),
                    WEB_USER_AGENT
                );
                trimMapIfOversized(SC_STREAM_CACHE, 160);
                SC_STREAM_CACHE.put(cleanUrl, resolved);
                trimMapIfOversized(STREAM_UA_BY_URL, 160);
                STREAM_UA_BY_URL.put(resolved.url, resolved.userAgent);
                resolvedResult = resolved;
                return resolved;
            } catch (Throwable ignored) {}
        }
        return null;
        } finally {
            mine.complete(resolvedResult);
            INFLIGHT_SC_RESOLVES.remove(cleanUrl, mine);
        }
    }

    @PluginMethod
    public void resolveStream(PluginCall call) {
        final String videoId = call.getString("videoId", "").trim();
        final boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh", false));
        final boolean preferProgressive = Boolean.TRUE.equals(call.getBoolean("preferProgressive", false));
        if (!videoId.matches("^[a-zA-Z0-9_-]{11}$")) {
            call.reject("Invalid videoId");
            return;
        }

        if (!forceRefresh) {
            CachedStream cached = preferProgressive ? PROGRESSIVE_CACHE.get(videoId) : STREAM_CACHE.get(videoId);
            if (cached == null && preferProgressive) {
                CachedStream anyCached = STREAM_CACHE.get(videoId);
                if (anyCached != null && !isHlsStreamEntry(anyCached)) {
                    cached = anyCached;
                }
            }
            if (cached != null && System.currentTimeMillis() < cached.expiresAtMs && (!preferProgressive || !isHlsStreamEntry(cached))) {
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

        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        IO_EXECUTOR.execute(() -> {
            CachedStream resolved = resolveYouTubeInternal(appCtx, videoId, forceRefresh, preferProgressive, true);
            if (resolved == null) {
                String reason = lastYtResolveError != null && !lastYtResolveError.isEmpty()
                    ? lastYtResolveError
                    : "No playable audio format";
                call.reject("YT_DIRECT_RESOLVE_FAILED: " + reason);
                return;
            }
            lastYtResolveError = "";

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

    @PluginMethod
    public void invalidateStream(PluginCall call) {
        String videoId = call.getString("videoId", "").trim();
        String soundcloudUrl = call.getString("soundcloudUrl", "").trim();
        if (!videoId.isEmpty()) {
            STREAM_CACHE.remove(videoId);
            PROGRESSIVE_CACHE.remove(videoId);
            INFLIGHT_YT_RESOLVES.remove(videoId);
            INFLIGHT_YT_RESOLVES.remove(videoId + "#prog");
        }
        if (!soundcloudUrl.isEmpty()) {
            SC_STREAM_CACHE.remove(soundcloudUrl);
            INFLIGHT_SC_RESOLVES.remove(soundcloudUrl);
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void resolveSoundCloudStream(PluginCall call) {
        final String targetUrl = call.getString("url", "").trim();
        final boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh", false));
        if (targetUrl.isEmpty() || (!targetUrl.contains("soundcloud.com/") && !targetUrl.contains("soundcloud.cloud/"))) {
            call.reject("Invalid SoundCloud URL");
            return;
        }

        if (!forceRefresh) {
            CachedSoundCloudStream cached = SC_STREAM_CACHE.get(targetUrl);
            if (cached != null && System.currentTimeMillis() < cached.expiresAtMs) {
                STREAM_UA_BY_URL.put(cached.url, cached.userAgent);
                JSObject hit = new JSObject();
                hit.put("ok", true);
                hit.put("url", cached.url);
                hit.put("mimeType", cached.mimeType);
                hit.put("protocol", cached.protocol);
                hit.put("durationSec", cached.durationSec);
                hit.put("userAgent", cached.userAgent);
                call.resolve(hit);
                return;
            }
        }

        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        IO_EXECUTOR.execute(() -> {
            CachedSoundCloudStream resolved = resolveSoundCloudInternal(appCtx, targetUrl, forceRefresh);
            if (resolved == null) {
                String reason = lastScResolveError != null && !lastScResolveError.isEmpty()
                    ? lastScResolveError
                    : "No playable SoundCloud stream";
                call.reject("SC_DIRECT_RESOLVE_FAILED: " + reason);
                return;
            }
            lastScResolveError = "";
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("url", resolved.url);
            ret.put("mimeType", resolved.mimeType);
            ret.put("protocol", resolved.protocol);
            ret.put("durationSec", resolved.durationSec);
            ret.put("userAgent", resolved.userAgent);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void prefetchStream(PluginCall call) {
        final String videoId = call.getString("videoId", "").trim();
        final String soundcloudUrl = call.getString("soundcloudUrl", "").trim();
        final String monochromeUrl = call.getString("monochromeUrl", "").trim();
        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;

        if (!videoId.isEmpty() && videoId.matches("^[a-zA-Z0-9_-]{11}$")) {
            CachedStream cached = STREAM_CACHE.get(videoId);
            if ((cached == null || System.currentTimeMillis() >= cached.expiresAtMs)
                && INFLIGHT_PREFETCH.add("yt:" + videoId)) {
                PREFETCH_EXECUTOR.execute(() -> {
                    try {
                        resolveYouTubeInternal(appCtx, videoId, false, false, false);
                    } finally {
                        INFLIGHT_PREFETCH.remove("yt:" + videoId);
                    }
                });
            }
        }

        if (!soundcloudUrl.isEmpty() && soundcloudUrl.contains("soundcloud.com/")) {
            CachedSoundCloudStream cached = SC_STREAM_CACHE.get(soundcloudUrl);
            if ((cached == null || System.currentTimeMillis() >= cached.expiresAtMs)
                && INFLIGHT_PREFETCH.add("sc:" + soundcloudUrl)) {
                PREFETCH_EXECUTOR.execute(() -> {
                    try {
                        resolveSoundCloudInternal(appCtx, soundcloudUrl, false);
                    } finally {
                        INFLIGHT_PREFETCH.remove("sc:" + soundcloudUrl);
                    }
                });
            }
        }

        if (!monochromeUrl.isEmpty()
            && monochromeUrl.contains("tracks.monochrome.st/track/")
            && INFLIGHT_PREFETCH.add("mono:" + monochromeUrl)) {
            PREFETCH_EXECUTOR.execute(() -> {
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) new URL(monochromeUrl).openConnection();
                    conn.setRequestMethod("GET");
                    conn.setConnectTimeout(6000);
                    conn.setReadTimeout(12000);
                    conn.setRequestProperty("Accept", "application/octet-stream");
                    conn.setRequestProperty("Range", "bytes=0-4095");
                    conn.setRequestProperty("User-Agent", WEB_USER_AGENT);
                    int code = conn.getResponseCode();
                    if (code >= 200 && code < 300) {
                        try (InputStream is = conn.getInputStream()) {
                            byte[] discard = new byte[4096];
                            //noinspection ResultOfMethodCallIgnored
                            is.read(discard);
                        }
                    }
                } catch (Throwable ignored) {
                } finally {
                    disconnectOffMainThread(conn);
                    INFLIGHT_PREFETCH.remove("mono:" + monochromeUrl);
                }
            });
        }

        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void searchSoundCloud(PluginCall call) {
        final String query = call.getString("query", "").trim();
        final int limit = Math.max(1, Math.min(call.getInt("limit", 6), 12));
        if (query.length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }

        final String scCacheKey = "sc::" + query.toLowerCase(Locale.ROOT) + "::" + limit;
        JSArray scCached = getCachedSearch(scCacheKey);
        if (scCached != null) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("results", scCached);
            call.resolve(ret);
            return;
        }

        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        SEARCH_EXECUTOR.execute(() -> {
            String clientId = getSoundCloudClientId(appCtx, false);
            if (clientId == null || clientId.isEmpty()) {
                clientId = getSoundCloudClientId(appCtx, true);
            }
            JSArray results = new JSArray();
            boolean ok = false;

            for (int attempt = 0; attempt < 2; attempt++) {
                try {
                    final int fetchLimit = Math.min(25, Math.max(limit * 3, 18));
                    String apiUrl = "https://api-v2.soundcloud.com/search/tracks?q="
                        + URLEncoder.encode(query, "UTF-8")
                        + "&limit=" + fetchLimit
                        + "&client_id=" + URLEncoder.encode(clientId, "UTF-8");
                    String raw;
                    try {
                        raw = getText(apiUrl, WEB_USER_AGENT, null, 4500, 5500);
                    } catch (Exception e) {
                        String msg = e.getMessage() != null ? e.getMessage() : "";
                        if (attempt == 0 && (msg.contains("HTTP_401") || msg.contains("HTTP_403"))) {
                            clientId = getSoundCloudClientId(appCtx, true);
                            if (clientId != null && !clientId.isEmpty()) continue;
                        }
                        break;
                    }
                    ok = true;
                    JSONArray collection = new JSONObject(raw).optJSONArray("collection");
                    if (collection != null) {
                        for (int i = 0; i < collection.length() && results.length() < limit; i++) {
                            JSONObject tr = collection.optJSONObject(i);
                            if (tr == null) continue;
                            long id = tr.optLong("id", 0L);
                            String title = tr.optString("title", "").trim();
                            String permalink = tr.optString("permalink_url", "").trim();
                            if (id <= 0L || title.isEmpty() || permalink.isEmpty()) continue;

                            JSONObject media = tr.optJSONObject("media");
                            JSONArray transcodings = media != null ? media.optJSONArray("transcodings") : null;
                            if (transcodings == null || transcodings.length() == 0) continue;
                            String bestTcUrl = "";
                            String bestTcProto = "hls";
                            String bestTcMime = "audio/mpeg";
                            int bestTcScore = Integer.MIN_VALUE;
                            for (int j = 0; j < transcodings.length(); j++) {
                                JSONObject tc = transcodings.optJSONObject(j);
                                if (tc == null || tc.optBoolean("snipped", false)) continue;
                                String tcUrl = tc.optString("url", "").trim();
                                if (tcUrl.isEmpty()) continue;
                                JSONObject tcFmt = tc.optJSONObject("format");
                                String proto = tcFmt != null ? tcFmt.optString("protocol", "").toLowerCase(Locale.ROOT) : "";
                                String mime = tcFmt != null ? tcFmt.optString("mime_type", "").toLowerCase(Locale.ROOT) : "";
                                if (proto.contains("encrypted") || proto.contains("drm")) continue;
                                if ("hls".equals(proto) && (mime.contains("ogg") || mime.contains("opus"))) continue;
                                int s = -1;
                                if ("progressive".equals(proto)) {
                                    s = 1000 + (mime.contains("mpeg") ? 200 : (mime.contains("mp4") || mime.contains("aac") ? 150 : 0));
                                } else if ("hls".equals(proto)) {
                                    s = 500 + (mime.contains("mp4") || mime.contains("aac") ? 200 : 150);
                                }
                                if (s > bestTcScore) {
                                    bestTcScore = s;
                                    bestTcUrl = tcUrl;
                                    bestTcProto = proto;
                                    bestTcMime = mime.contains(";") ? mime.substring(0, mime.indexOf(";")).trim() : (mime.isEmpty() ? "audio/mpeg" : mime);
                                }
                            }
                            if (bestTcUrl.isEmpty()) continue;

                            JSONObject userObj = tr.optJSONObject("user");
                            String artistName = userObj != null ? userObj.optString("username", "").trim() : "";
                            if (artistName.isEmpty()) artistName = "SoundCloud";

                            String coverUrl = tr.optString("artwork_url", "").trim();
                            if (coverUrl.isEmpty() && userObj != null) {
                                coverUrl = userObj.optString("avatar_url", "").trim();
                            }
                            if (!coverUrl.isEmpty()) {
                                coverUrl = coverUrl.replace("-large.", "-t500x500.");
                            }
                            int durationSec = (int) Math.round(tr.optLong("duration", 0L) / 1000.0);
                            trimMapIfOversized(SC_TRANSCODING_HINT_CACHE, 160);
                            SC_TRANSCODING_HINT_CACHE.put(
                                permalink,
                                new ScTranscodingHint(bestTcUrl, bestTcProto, bestTcMime, Math.max(1, durationSec))
                            );

                            JSObject item = new JSObject();
                            item.put("id", "ext-sc-" + id);
                            item.put("title", title);
                            item.put("artistName", artistName);
                            item.put("durationSec", Math.max(1, durationSec));
                            item.put("coverUrl", coverUrl);
                            item.put("pageUrl", permalink);
                            item.put("source", "soundcloud");
                            results.put(item);
                        }
                    }
                    break;
                } catch (Throwable ignored) {}
            }

            putCachedSearch(scCacheKey, results);
            JSObject ret = new JSObject();
            ret.put("ok", ok);
            ret.put("results", results);
            call.resolve(ret);
        });
    }

    private static String normalizeStrictKey(String raw) {
        if (raw == null) return "";
        String cleaned = raw.toLowerCase(Locale.ROOT)
            .replaceAll("\\s*-\\s*topic$", "")
            .replaceAll("\\b(?:official|music|channel|records|vevo|tv)\\b", " ")
            .replaceAll("[^\\p{L}\\p{N}\\s]", " ")
            .replaceAll("\\s+", " ")
            .trim();
        return cleaned;
    }

    private static boolean isCompilationOrGarbageVideo(String title, String channel, int durationSec) {
        if (durationSec < 20 || durationSec > 660) return true;
        String t = title != null ? title.toLowerCase(Locale.ROOT) : "";
        String c = channel != null ? channel.toLowerCase(Locale.ROOT) : "";
        return t.contains("terbaru")
            || t.contains("koplo")
            || t.contains("dangdut")
            || t.contains("full album")
            || t.contains("megamix")
            || t.contains("nonstop")
            || t.contains("compilation")
            || t.contains("playlist mix")
            || t.contains("1 hour")
            || t.contains("2 hour")
            || t.contains("full concert")
            || c.contains("terbaru")
            || c.contains("koplo");
    }

    private static boolean isStrictArtistChannelOrHeader(String targetArtist, String channelName, String videoTitle) {
        String target = normalizeStrictKey(targetArtist);
        if (target.length() < 2) return false;
        String targetCompact = target.replace(" ", "");

        String chan = normalizeStrictKey(channelName);
        if (!chan.isEmpty()) {
            if (chan.equals(target) || chan.replace(" ", "").equals(targetCompact)) {
                return true;
            }
            if (Pattern.compile("(^|\\s)" + Pattern.quote(target) + "(\\s|$)").matcher(chan).find() && target.length() >= 3) {
                return true;
            }
        }

        String rawChanLower = channelName != null ? channelName.toLowerCase(Locale.ROOT) : "";
        boolean isTopicOrOfficial = rawChanLower.contains("- topic") || rawChanLower.contains("vevo");
        if (isTopicOrOfficial && !chan.isEmpty() && chan.contains(target) && target.length() >= 3) {
            return true;
        }

        // Allow strict "Artist - Song" title header only when channel isn't unrelated spam
        String titleClean = videoTitle != null ? videoTitle.trim() : "";
        int dashIdx = titleClean.indexOf(" - ");
        if (dashIdx > 0) {
            String leftPart = normalizeStrictKey(titleClean.substring(0, dashIdx));
            if (leftPart.equals(target) || Pattern.compile("(^|\\s)" + Pattern.quote(target) + "(\\s|$)").matcher(leftPart).find()) {
                return true;
            }
        }
        return false;
    }

    private static List<JSObject> fetchYouTubeSearchItemsInternal(String query, int limit) throws Exception {
        JSONObject client = new JSONObject();
        client.put("clientName", "WEB");
        client.put("clientVersion", "2.20241126.01.00");
        client.put("hl", "en");
        client.put("gl", "US");

        JSONObject context = new JSONObject();
        context.put("client", client);

        JSONObject body = new JSONObject();
        body.put("context", context);
        body.put("query", query);
        body.put("params", "EgIQAQ%3D%3D");

        Map<String, String> headers = new HashMap<>();
        headers.put("Origin", "https://www.youtube.com");
        headers.put("Referer", "https://www.youtube.com/");

        String raw = postJson(
            "https://www.youtube.com/youtubei/v1/search?prettyPrint=false",
            body,
            WEB_USER_AGENT,
            headers,
            2200,
            3000
        );

        JSONObject json = new JSONObject(raw);
        List<JSONObject> renderers = new ArrayList<>();
        collectVideoRenderers(json.optJSONObject("contents"), renderers, limit * 2);

        List<JSObject> items = new ArrayList<>();
        for (JSONObject vr : renderers) {
            if (items.size() >= limit) break;
            String videoId = vr.optString("videoId", "").trim();
            if (videoId.isEmpty() || videoId.length() != 11) continue;
            String title = extractTextField(vr.optJSONObject("title"));
            if (title.isEmpty()) continue;

            String artist = extractTextField(vr.optJSONObject("ownerText"));
            if (artist.isEmpty()) artist = extractTextField(vr.optJSONObject("longBylineText"));
            if (artist.isEmpty()) artist = "YouTube";

            String lengthText = extractTextField(vr.optJSONObject("lengthText"));
            int durationSec = parseDurationTextSec(lengthText);
            if (durationSec <= 0) continue;

            String coverUrl = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
            JSONObject thumbObj = vr.optJSONObject("thumbnail");
            if (thumbObj != null) {
                JSONArray thumbs = thumbObj.optJSONArray("thumbnails");
                if (thumbs != null && thumbs.length() > 0) {
                    String bestThumb = thumbs.optJSONObject(thumbs.length() - 1).optString("url", "");
                    if (bestThumb.startsWith("https://")) coverUrl = bestThumb;
                }
            }

            String publishedText = extractTextField(vr.optJSONObject("publishedTimeText"));
            String derivedReleaseDate = deriveReleaseDateFromRelativeText(publishedText);

            JSObject item = new JSObject();
            item.put("id", "ext-youtube-" + videoId);
            item.put("videoId", videoId);
            item.put("title", title);
            item.put("artistName", artist);
            item.put("durationSec", durationSec);
            item.put("coverUrl", coverUrl);
            item.put("pageUrl", "https://www.youtube.com/watch?v=" + videoId);
            if (!derivedReleaseDate.isEmpty()) {
                item.put("releaseDate", derivedReleaseDate);
            }
            item.put("source", "youtube");
            items.add(item);
        }
        return items;
    }

    private static final class CachedArtistTracks {
        final long cachedAtMs;
        final List<JSObject> items;
        CachedArtistTracks(long cachedAtMs, List<JSObject> items) {
            this.cachedAtMs = cachedAtMs;
            this.items = items;
        }
    }
    private static final long YT_ARTIST_TRACKS_CACHE_TTL_MS = 5 * 60 * 1000L;
    private static final Map<String, CachedArtistTracks> YT_ARTIST_TRACKS_CACHE =
        Collections.synchronizedMap(new LinkedHashMap<String, CachedArtistTracks>(48, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, CachedArtistTracks> eldest) {
                return size() > 48;
            }
        });

    @PluginMethod
    public void searchYouTubeArtistTracks(PluginCall call) {
        final String artist = call.getString("artist", "").trim();
        final int limit = Math.max(4, Math.min(call.getInt("limit", 24), 40));
        if (artist.length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }

        final String cacheKey = normalizeStrictKey(artist) + ":" + limit;
        CachedArtistTracks cached = YT_ARTIST_TRACKS_CACHE.get(cacheKey);
        if (cached != null && (System.currentTimeMillis() - cached.cachedAtMs) < YT_ARTIST_TRACKS_CACHE_TTL_MS) {
            JSArray cachedArr = new JSArray();
            for (JSObject it : cached.items) cachedArr.put(it);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("results", cachedArr);
            call.resolve(ret);
            return;
        }

        IO_EXECUTOR.execute(() -> {
            JSArray results = new JSArray();
            List<JSObject> resultList = new ArrayList<>();
            boolean ok = false;
            try {
                Future<List<JSObject>> topicF = SEARCH_EXECUTOR.submit(() ->
                    fetchYouTubeSearchItemsInternal(artist + " - Topic", 24)
                );
                Future<List<JSObject>> directF = SEARCH_EXECUTOR.submit(() ->
                    fetchYouTubeSearchItemsInternal(artist + " official audio", 16)
                );
                long deadline = System.currentTimeMillis() + 2800L;
                List<JSObject> topicItems = Collections.emptyList();
                List<JSObject> directItems = Collections.emptyList();
                try {
                    long rem = Math.max(200L, deadline - System.currentTimeMillis());
                    topicItems = topicF.get(rem, TimeUnit.MILLISECONDS);
                    ok = true;
                } catch (Throwable ignored) {
                    topicF.cancel(true);
                }
                try {
                    long rem = Math.max(200L, deadline - System.currentTimeMillis());
                    directItems = directF.get(rem, TimeUnit.MILLISECONDS);
                    ok = true;
                } catch (Throwable ignored) {
                    directF.cancel(true);
                }

                Set<String> seenIds = new HashSet<>();
                List<JSObject> combined = new ArrayList<>(topicItems.size() + directItems.size());
                combined.addAll(topicItems);
                combined.addAll(directItems);

                for (JSObject item : combined) {
                    if (results.length() >= limit) break;
                    String vid = item.optString("videoId", "");
                    String title = item.optString("title", "");
                    String chan = item.optString("artistName", "");
                    int dur = item.optInt("durationSec", 0);

                    if (vid.isEmpty() || !seenIds.add(vid)) continue;
                    if (isCompilationOrGarbageVideo(title, chan, dur)) continue;
                    if (!isStrictArtistChannelOrHeader(artist, chan, title)) continue;

                    // Normalize "- Topic" channel labels cleanly to target artist display name
                    if (chan.toLowerCase(Locale.ROOT).contains("- topic")) {
                        item.put("artistName", artist);
                    }
                    results.put(item);
                    resultList.add(item);
                }
                if (ok && !resultList.isEmpty()) {
                    YT_ARTIST_TRACKS_CACHE.put(cacheKey, new CachedArtistTracks(System.currentTimeMillis(), resultList));
                }
            } catch (Throwable ignored) {}

            JSObject ret = new JSObject();
            ret.put("ok", ok);
            ret.put("results", results);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void searchSoundCloudArtistTracks(PluginCall call) {
        final String artist = call.getString("artist", "").trim();
        final int limit = Math.max(4, Math.min(call.getInt("limit", 24), 40));
        final JSArray rawKnown = call.getArray("knownTitles");
        final Set<String> knownTitleKeys = new HashSet<>();
        if (rawKnown != null) {
            for (int i = 0; i < rawKnown.length(); i++) {
                String k = normalizeStrictKey(rawKnown.optString(i, ""));
                if (k.length() >= 3) knownTitleKeys.add(k);
            }
        }

        if (artist.length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("verifiedCreator", false);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }

        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        final String wantNorm = normalizeStrictKey(artist);
        final String wantCompact = wantNorm.replace(" ", "");

        IO_EXECUTOR.execute(() -> {
            String clientId = getSoundCloudClientId(appCtx, false);
            if (clientId == null || clientId.isEmpty()) {
                clientId = getSoundCloudClientId(appCtx, true);
            }
            JSArray verifiedTracks = new JSArray();
            boolean verifiedCreator = false;
            boolean ok = false;

            try {
                String userSearchUrl = "https://api-v2.soundcloud.com/search/users?q="
                    + URLEncoder.encode(artist, "UTF-8")
                    + "&limit=8&client_id=" + URLEncoder.encode(clientId, "UTF-8");
                String usersRaw;
                try {
                    usersRaw = getText(userSearchUrl, WEB_USER_AGENT, null, 4500, 6500);
                } catch (Exception authErr) {
                    String m = authErr.getMessage() != null ? authErr.getMessage() : "";
                    if (m.contains("HTTP_401") || m.contains("HTTP_403")) {
                        clientId = getSoundCloudClientId(appCtx, true);
                        usersRaw = getText(
                            "https://api-v2.soundcloud.com/search/users?q=" + URLEncoder.encode(artist, "UTF-8")
                                + "&limit=8&client_id=" + URLEncoder.encode(clientId, "UTF-8"),
                            WEB_USER_AGENT, null, 4500, 6500
                        );
                    } else {
                        throw authErr;
                    }
                }
                ok = true;

                JSONArray users = new JSONObject(usersRaw).optJSONArray("collection");
                List<JSONObject> matchingUsers = new ArrayList<>();
                if (users != null) {
                    for (int i = 0; i < users.length(); i++) {
                        JSONObject u = users.optJSONObject(i);
                        if (u == null) continue;
                        long uid = u.optLong("id", 0L);
                        String uname = normalizeStrictKey(u.optString("username", ""));
                        String permalink = normalizeStrictKey(u.optString("permalink", ""));
                        int trackCount = u.optInt("track_count", 0);
                        if (uid <= 0L || trackCount <= 0) continue;

                        boolean exactName = uname.equals(wantNorm)
                            || uname.replace(" ", "").equals(wantCompact)
                            || permalink.replace(" ", "").equals(wantCompact);
                        if (!exactName) continue;
                        matchingUsers.add(u);
                    }
                }

                // Sort candidate users: verified badge first, then follower count descending
                Collections.sort(matchingUsers, (a, b) -> {
                    boolean va = a.optBoolean("verified", false);
                    boolean vb = b.optBoolean("verified", false);
                    if (va != vb) return vb ? 1 : -1;
                    return Long.compare(b.optLong("followers_count", 0L), a.optLong("followers_count", 0L));
                });

                JSONArray bestCreatorRawTracks = null;
                String bestCreatorName = artist;
                int bestAuthenticityScore = Integer.MIN_VALUE;

                int probeLimit = Math.min(3, matchingUsers.size());
                for (int i = 0; i < probeLimit; i++) {
                    JSONObject u = matchingUsers.get(i);
                    long uid = u.optLong("id", 0L);
                    boolean isVerifiedBadge = u.optBoolean("verified", false);
                    long followers = u.optLong("followers_count", 0L);

                    String trUrl = "https://api-v2.soundcloud.com/users/" + uid + "/tracks?limit=35&client_id="
                        + URLEncoder.encode(clientId, "UTF-8");
                    String trBody = getText(trUrl, WEB_USER_AGENT, null, 4500, 6500);
                    JSONArray col = new JSONObject(trBody).optJSONArray("collection");
                    if (col == null || col.length() == 0) continue;

                    int catalogTitleMatches = 0;
                    for (int t = 0; t < col.length(); t++) {
                        JSONObject tr = col.optJSONObject(t);
                        if (tr == null) continue;
                        String trTitleKey = normalizeStrictKey(tr.optString("title", ""));
                        for (String kt : knownTitleKeys) {
                            if (trTitleKey.equals(kt) || trTitleKey.contains(kt) || kt.contains(trTitleKey)) {
                                catalogTitleMatches++;
                                break;
                            }
                        }
                    }

                    // Authenticity gate: verified badge OR catalog cross-match OR substantial real creator following
                    boolean passesGate = isVerifiedBadge
                        || (catalogTitleMatches >= 1 && followers >= 25)
                        || (knownTitleKeys.isEmpty() && followers >= 150 && col.length() >= 2);
                    if (!passesGate) continue;

                    int score = (isVerifiedBadge ? 10000 : 0)
                        + (catalogTitleMatches * 2000)
                        + (int) Math.min(followers, 5000L);
                    if (score > bestAuthenticityScore) {
                        bestAuthenticityScore = score;
                        bestCreatorRawTracks = col;
                        bestCreatorName = u.optString("username", artist).trim();
                        verifiedCreator = true;
                    }
                }

                if (verifiedCreator && bestCreatorRawTracks != null) {
                    for (int i = 0; i < bestCreatorRawTracks.length() && verifiedTracks.length() < limit; i++) {
                        JSONObject tr = bestCreatorRawTracks.optJSONObject(i);
                        if (tr == null) continue;
                        long tid = tr.optLong("id", 0L);
                        String title = tr.optString("title", "").trim();
                        String permalink = tr.optString("permalink_url", "").trim();
                        int durSec = (int) Math.round(tr.optLong("duration", 0L) / 1000.0);
                        if (tid <= 0L || title.isEmpty() || permalink.isEmpty()) continue;
                        if (durSec < 20 || durSec > 660) continue;

                        JSONObject media = tr.optJSONObject("media");
                        JSONArray transcodings = media != null ? media.optJSONArray("transcodings") : null;
                        boolean hasPlayable = false;
                        if (transcodings != null) {
                            for (int j = 0; j < transcodings.length(); j++) {
                                JSONObject tc = transcodings.optJSONObject(j);
                                if (tc == null || tc.optBoolean("snipped", false)) continue;
                                JSONObject tcFmt = tc.optJSONObject("format");
                                String proto = tcFmt != null ? tcFmt.optString("protocol", "").toLowerCase(Locale.ROOT) : "";
                                String mime = tcFmt != null ? tcFmt.optString("mime_type", "").toLowerCase(Locale.ROOT) : "";
                                if (proto.contains("encrypted") || proto.contains("drm")) continue;
                                if ("hls".equals(proto) && (mime.contains("ogg") || mime.contains("opus"))) continue;
                                if ("progressive".equals(proto) || "hls".equals(proto)) {
                                    hasPlayable = true;
                                    break;
                                }
                            }
                        }
                        if (!hasPlayable) continue;

                        String coverUrl = tr.optString("artwork_url", "").trim();
                        if (!coverUrl.isEmpty()) {
                            coverUrl = coverUrl.replace("-large.", "-t500x500.");
                        }
                        String createdAt = tr.optString("release_date", "").trim();
                        if (createdAt.isEmpty()) createdAt = tr.optString("created_at", "").trim();
                        if (createdAt.length() >= 10) createdAt = createdAt.substring(0, 10);

                        JSObject item = new JSObject();
                        item.put("id", "ext-sc-" + tid);
                        item.put("title", title);
                        item.put("artistName", bestCreatorName);
                        item.put("durationSec", durSec);
                        item.put("coverUrl", coverUrl);
                        item.put("pageUrl", permalink);
                        item.put("releaseDate", createdAt);
                        item.put("source", "soundcloud");
                        verifiedTracks.put(item);
                    }
                }
            } catch (Throwable ignored) {}

            JSObject ret = new JSObject();
            ret.put("ok", ok);
            ret.put("verifiedCreator", verifiedCreator);
            ret.put("results", verifiedTracks);
            call.resolve(ret);
        });
    }

    private String canonicalizeSoundCloudUrl(String rawUrl) {
        String url = rawUrl != null ? rawUrl.trim() : "";
        if (url.isEmpty()) return "";
        if (url.contains("m.soundcloud.com/")) {
            url = url.replace("m.soundcloud.com/", "soundcloud.com/");
        }
        if (url.contains("on.soundcloud.com/")) {
            try {
                String current = url;
                for (int hop = 0; hop < 4; hop++) {
                    HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
                    conn.setRequestMethod("GET");
                    conn.setConnectTimeout(4500);
                    conn.setReadTimeout(4500);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestProperty("User-Agent", WEB_USER_AGENT);
                    int code = conn.getResponseCode();
                    String loc = conn.getHeaderField("Location");
                    disconnectOffMainThread(conn);
                    if (code >= 300 && code < 400 && loc != null && !loc.isEmpty()) {
                        current = new URL(new URL(current), loc).toString();
                        if (current.contains("soundcloud.com/") && !current.contains("on.soundcloud.com/")) {
                            break;
                        }
                        continue;
                    }
                    break;
                }
                int q = current.indexOf('?');
                if (q > 0) current = current.substring(0, q);
                if (current.contains("m.soundcloud.com/")) {
                    current = current.replace("m.soundcloud.com/", "soundcloud.com/");
                }
                if (current.contains("soundcloud.com/") && !current.contains("on.soundcloud.com/")) {
                    return current;
                }
            } catch (Throwable ignored) {}
        }
        return url;
    }

    @PluginMethod
    public void resolveSoundCloudLink(PluginCall call) {
        final String rawUrl = call.getString("url", "").trim();
        if (rawUrl.isEmpty() || (!rawUrl.contains("soundcloud.com/") && !rawUrl.contains("soundcloud.cloud/"))) {
            JSObject invalid = new JSObject();
            invalid.put("ok", false);
            call.resolve(invalid);
            return;
        }

        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        IO_EXECUTOR.execute(() -> {
            String targetUrl = canonicalizeSoundCloudUrl(rawUrl);
            String clientId = getSoundCloudClientId(appCtx, false);
            if (clientId == null || clientId.isEmpty()) {
                clientId = getSoundCloudClientId(appCtx, true);
            }
            if (clientId == null || clientId.isEmpty()) {
                JSObject noCid = new JSObject();
                noCid.put("ok", false);
                call.resolve(noCid);
                return;
            }

            for (int attempt = 0; attempt < 2; attempt++) {
                try {
                    String resolveEndpoint = "https://api-v2.soundcloud.com/resolve?url="
                        + URLEncoder.encode(targetUrl, "UTF-8")
                        + "&client_id=" + URLEncoder.encode(clientId, "UTF-8");
                    String rawJson;
                    try {
                        rawJson = getText(resolveEndpoint, WEB_USER_AGENT, null, 6500, 9500);
                    } catch (Exception err) {
                        String msg = err.getMessage() != null ? err.getMessage() : "";
                        if (attempt == 0 && (msg.contains("HTTP_401") || msg.contains("HTTP_403"))) {
                            clientId = getSoundCloudClientId(appCtx, true);
                            if (clientId != null && !clientId.isEmpty()) continue;
                        }
                        break;
                    }

                    JSONObject obj = new JSONObject(rawJson);
                    String kind = obj.optString("kind", "").toLowerCase(Locale.ROOT);
                    if ("track".equals(kind)) {
                        long tid = obj.optLong("id", 0L);
                        String title = obj.optString("title", "").trim();
                        String permalink = obj.optString("permalink_url", targetUrl).trim();
                        JSONObject userObj = obj.optJSONObject("user");
                        String artist = userObj != null ? userObj.optString("username", "").trim() : "";
                        if (artist.isEmpty()) artist = "SoundCloud";
                        String cover = obj.optString("artwork_url", "").trim();
                        if (cover.isEmpty() && userObj != null) cover = userObj.optString("avatar_url", "").trim();
                        if (!cover.isEmpty()) cover = cover.replace("-large.", "-t500x500.");
                        int durSec = Math.max(1, (int) Math.round(obj.optLong("duration", 0L) / 1000.0));
                        String relDate = obj.optString("release_date", "").trim();
                        if (relDate.isEmpty()) relDate = obj.optString("created_at", "").trim();
                        if (relDate.length() >= 10) relDate = relDate.substring(0, 10);

                        if (tid > 0L && !title.isEmpty()) {
                            JSObject tr = new JSObject();
                            tr.put("id", "ext-sc-" + tid);
                            tr.put("title", title);
                            tr.put("artistName", artist);
                            tr.put("durationSec", durSec);
                            tr.put("coverUrl", cover);
                            tr.put("pageUrl", permalink);
                            tr.put("releaseDate", relDate);
                            tr.put("source", "soundcloud");

                            JSArray arr = new JSArray();
                            arr.put(tr);
                            JSObject pl = new JSObject();
                            pl.put("id", "ext-pl-sc-" + tid);
                            pl.put("title", title);
                            pl.put("creator", artist);
                            pl.put("coverUrl", cover);
                            pl.put("source", "soundcloud");
                            pl.put("sourceUrl", permalink);

                            JSObject ret = new JSObject();
                            ret.put("ok", true);
                            ret.put("kind", "track");
                            ret.put("playlist", pl);
                            ret.put("tracks", arr);
                            call.resolve(ret);
                            return;
                        }
                    } else if ("playlist".equals(kind) || "system-playlist".equals(kind)) {
                        long pid = obj.optLong("id", 0L);
                        String plTitle = obj.optString("title", "SoundCloud Playlist").trim();
                        JSONObject plUser = obj.optJSONObject("user");
                        String plCreator = plUser != null ? plUser.optString("username", "SoundCloud").trim() : "SoundCloud";
                        String plCover = obj.optString("artwork_url", "").trim();
                        if (!plCover.isEmpty()) plCover = plCover.replace("-large.", "-t500x500.");
                        String plPermalink = obj.optString("permalink_url", targetUrl).trim();
                        JSONArray rawTracks = obj.optJSONArray("tracks");

                        List<JSONObject> hydratedList = new ArrayList<>();
                        List<Long> missingIds = new ArrayList<>();
                        if (rawTracks != null) {
                            for (int i = 0; i < rawTracks.length() && hydratedList.size() + missingIds.size() < 80; i++) {
                                JSONObject t = rawTracks.optJSONObject(i);
                                if (t == null) continue;
                                if (!t.optString("title", "").trim().isEmpty() && !t.optString("permalink_url", "").trim().isEmpty()) {
                                    hydratedList.add(t);
                                } else if (t.optLong("id", 0L) > 0L) {
                                    missingIds.add(t.optLong("id", 0L));
                                }
                            }
                        }

                        if (!missingIds.isEmpty()) {
                            for (int off = 0; off < missingIds.size(); off += 45) {
                                int end = Math.min(missingIds.size(), off + 45);
                                StringBuilder csv = new StringBuilder();
                                for (int j = off; j < end; j++) {
                                    if (j > off) csv.append(",");
                                    csv.append(missingIds.get(j));
                                }
                                try {
                                    String tUrl = "https://api-v2.soundcloud.com/tracks?ids=" + csv + "&client_id=" + URLEncoder.encode(clientId, "UTF-8");
                                    String tBody = getText(tUrl, WEB_USER_AGENT, null, 5000, 8000);
                                    JSONArray extra = new JSONArray(tBody);
                                    for (int k = 0; k < extra.length(); k++) {
                                        JSONObject et = extra.optJSONObject(k);
                                        if (et != null) hydratedList.add(et);
                                    }
                                } catch (Throwable ignored) {}
                            }
                        }

                        JSArray arr = new JSArray();
                        for (JSONObject trObj : hydratedList) {
                            long tid = trObj.optLong("id", 0L);
                            String tTitle = trObj.optString("title", "").trim();
                            String tUrl = trObj.optString("permalink_url", "").trim();
                            if (tid <= 0L || tTitle.isEmpty() || tUrl.isEmpty()) continue;
                            JSONObject tu = trObj.optJSONObject("user");
                            String tArtist = tu != null ? tu.optString("username", plCreator).trim() : plCreator;
                            String tCover = trObj.optString("artwork_url", "").trim();
                            if (tCover.isEmpty() && tu != null) tCover = tu.optString("avatar_url", "").trim();
                            if (!tCover.isEmpty()) tCover = tCover.replace("-large.", "-t500x500.");
                            if (plCover.isEmpty() && !tCover.isEmpty()) plCover = tCover;
                            int durSec = Math.max(1, (int) Math.round(trObj.optLong("duration", 0L) / 1000.0));
                            String relDate = trObj.optString("release_date", "").trim();
                            if (relDate.isEmpty()) relDate = trObj.optString("created_at", "").trim();
                            if (relDate.length() >= 10) relDate = relDate.substring(0, 10);

                            JSObject tr = new JSObject();
                            tr.put("id", "ext-sc-" + tid);
                            tr.put("title", tTitle);
                            tr.put("artistName", tArtist);
                            tr.put("durationSec", durSec);
                            tr.put("coverUrl", tCover);
                            tr.put("pageUrl", tUrl);
                            tr.put("releaseDate", relDate);
                            tr.put("source", "soundcloud");
                            arr.put(tr);
                        }

                        if (arr.length() > 0) {
                            JSObject pl = new JSObject();
                            pl.put("id", "ext-pl-sc-" + pid);
                            pl.put("title", plTitle);
                            pl.put("creator", plCreator);
                            pl.put("coverUrl", plCover);
                            pl.put("source", "soundcloud");
                            pl.put("sourceUrl", plPermalink);

                            JSObject ret = new JSObject();
                            ret.put("ok", true);
                            ret.put("kind", "playlist");
                            ret.put("playlist", pl);
                            ret.put("tracks", arr);
                            call.resolve(ret);
                            return;
                        }
                    }
                    break;
                } catch (Throwable ignored) {
                    break;
                }
            }

            JSObject fail = new JSObject();
            fail.put("ok", false);
            call.resolve(fail);
        });
    }

    @PluginMethod
    public void searchAppleDirect(PluginCall call) {
        final String query = call.getString("query", "").trim();
        final int limit = Math.max(5, Math.min(call.getInt("limit", 24), 40));
        if (query.length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }
        final String appleCacheKey = "apple::" + query.toLowerCase(Locale.ROOT) + "::" + limit;
        JSArray appleCached = getCachedSearch(appleCacheKey);
        if (appleCached != null) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("results", appleCached);
            call.resolve(ret);
            return;
        }
        SEARCH_EXECUTOR.execute(() -> {
            JSArray out = new JSArray();
            boolean ok = false;
            try {
                String url = "https://itunes.apple.com/search?term="
                    + URLEncoder.encode(query, "UTF-8")
                    + "&media=music&entity=song&limit=" + limit + "&country=US";
                String raw = getText(url, WEB_USER_AGENT, null, 2500, 3200);
                JSONObject json = new JSONObject(raw);
                JSONArray items = json.optJSONArray("results");
                if (items != null) {
                    ok = true;
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject r = items.optJSONObject(i);
                        if (r == null) continue;
                        long tid = r.optLong("trackId", 0L);
                        String title = r.optString("trackName", "").trim();
                        if (tid <= 0L || title.isEmpty()) continue;
                        String artist = r.optString("artistName", "Artist").trim();
                        String album = r.optString("collectionName", "Apple Music").trim();
                        String cover = r.optString("artworkUrl100", "").trim();
                        if (!cover.isEmpty()) {
                            cover = cover.replaceAll("\\d+x\\d+bb", "600x600bb");
                        }
                        int durSec = Math.max(1, (int) Math.round(r.optLong("trackTimeMillis", 0L) / 1000.0));
                        String pageUrl = r.optString("trackViewUrl", "https://music.apple.com/us/song/" + tid).trim();
                        String relDate = r.optString("releaseDate", "").trim();
                        if (relDate.length() >= 10) relDate = relDate.substring(0, 10);

                        JSObject tr = new JSObject();
                        tr.put("id", "ext-apple-" + tid);
                        tr.put("title", title);
                        tr.put("artistName", artist);
                        tr.put("album", album);
                        tr.put("durationSec", durSec);
                        tr.put("coverUrl", cover);
                        tr.put("pageUrl", pageUrl);
                        tr.put("releaseDate", relDate);
                        tr.put("isExplicit", "explicit".equalsIgnoreCase(r.optString("trackExplicitness", "")));
                        tr.put("source", "apple");
                        out.put(tr);
                    }
                }
            } catch (Throwable ignored) {}
            putCachedSearch(appleCacheKey, out);
            JSObject ret = new JSObject();
            ret.put("ok", ok);
            ret.put("results", out);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void searchDeezerDirect(PluginCall call) {
        final String query = call.getString("query", "").trim();
        final int limit = Math.max(5, Math.min(call.getInt("limit", 24), 40));
        if (query.length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }
        final String dzCacheKey = "deezer::" + query.toLowerCase(Locale.ROOT) + "::" + limit;
        JSArray dzCached = getCachedSearch(dzCacheKey);
        if (dzCached != null) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("results", dzCached);
            call.resolve(ret);
            return;
        }
        SEARCH_EXECUTOR.execute(() -> {
            JSArray out = new JSArray();
            boolean ok = false;
            try {
                String url = "https://api.deezer.com/search/track?q="
                    + URLEncoder.encode(query, "UTF-8")
                    + "&limit=" + limit;
                String raw = getText(url, WEB_USER_AGENT, null, 2400, 3200);
                JSONObject json = new JSONObject(raw);
                JSONArray items = json.optJSONArray("data");
                if (items != null) {
                    ok = true;
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject r = items.optJSONObject(i);
                        if (r == null) continue;
                        long tid = r.optLong("id", 0L);
                        String title = r.optString("title", "").trim();
                        if (tid <= 0L || title.isEmpty()) continue;
                        JSONObject artistObj = r.optJSONObject("artist");
                        JSONObject albumObj = r.optJSONObject("album");
                        String artist = artistObj != null ? artistObj.optString("name", "Artist").trim() : "Artist";
                        String album = albumObj != null ? albumObj.optString("title", "Deezer").trim() : "Deezer";
                        String cover = albumObj != null ? albumObj.optString("cover_big", albumObj.optString("cover_medium", "")).trim() : "";
                        int durSec = Math.max(1, r.optInt("duration", 180));
                        String pageUrl = r.optString("link", "https://www.deezer.com/track/" + tid).trim();

                        boolean isExplicitDeezer = r.has("explicit_content_lyrics")
                            ? (r.optInt("explicit_content_lyrics", 0) == 1 || r.optInt("explicit_content_lyrics", 0) == 4)
                            : r.optBoolean("explicit_lyrics", false);
                        JSObject tr = new JSObject();
                        tr.put("id", "ext-deezer-" + tid);
                        tr.put("title", title);
                        tr.put("artistName", artist);
                        tr.put("album", album);
                        tr.put("durationSec", durSec);
                        tr.put("coverUrl", cover);
                        tr.put("pageUrl", pageUrl);
                        tr.put("isExplicit", isExplicitDeezer);
                        tr.put("source", "deezer");
                        out.put(tr);
                    }
                }
            } catch (Throwable ignored) {}
            putCachedSearch(dzCacheKey, out);
            JSObject ret = new JSObject();
            ret.put("ok", ok);
            ret.put("results", out);
            call.resolve(ret);
        });
    }

    private static int parseTrackCountDigits(String raw) {
        if (raw == null || raw.isEmpty()) return 0;
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < raw.length(); i++) {
            char ch = raw.charAt(i);
            if (ch >= '0' && ch <= '9') {
                sb.append(ch);
            } else if (ch >= '\u06F0' && ch <= '\u06F9') {
                sb.append((char) ('0' + (ch - '\u06F0')));
            } else if (sb.length() > 0 && ch != ',' && ch != '.' && ch != '\u066C') {
                break;
            }
        }
        if (sb.length() == 0) return 0;
        try {
            return Integer.parseInt(sb.toString());
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private static String pickBestThumbnail(JSONArray thumbs) {
        if (thumbs == null || thumbs.length() == 0) return "";
        String bestUrl = "";
        int bestW = -1;
        for (int i = 0; i < thumbs.length(); i++) {
            JSONObject t = thumbs.optJSONObject(i);
            if (t == null) continue;
            String u = t.optString("url", "").trim();
            if (u.isEmpty()) continue;
            if (u.startsWith("//")) u = "https:" + u;
            int w = t.optInt("width", 0);
            if (w >= bestW) {
                bestW = w;
                bestUrl = u;
            }
        }
        return bestUrl;
    }

    private static String readRunsText(JSONObject obj) {
        if (obj == null) return "";
        String simple = obj.optString("simpleText", "").trim();
        if (!simple.isEmpty()) return simple;
        String direct = obj.optString("content", "").trim();
        if (!direct.isEmpty()) return direct;
        JSONArray runs = obj.optJSONArray("runs");
        if (runs != null && runs.length() > 0) {
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < runs.length(); i++) {
                JSONObject r = runs.optJSONObject(i);
                if (r != null) sb.append(r.optString("text", ""));
            }
            return sb.toString().trim();
        }
        return "";
    }

    private void collectYouTubePlaylistItems(Object node, List<JSObject> out, Set<String> seen, int maxItems, int depth) {
        if (node == null || depth > 26 || out.size() >= maxItems) return;
        if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length() && out.size() < maxItems; i++) {
                collectYouTubePlaylistItems(arr.opt(i), out, seen, maxItems, depth + 1);
            }
            return;
        }
        if (!(node instanceof JSONObject)) return;
        JSONObject obj = (JSONObject) node;

        JSONObject pr = obj.optJSONObject("playlistRenderer");
        if (pr != null) {
            String pid = pr.optString("playlistId", "").trim();
            String title = readRunsText(pr.optJSONObject("title"));
            if (!pid.isEmpty() && !title.isEmpty() && seen.add(pid)) {
                String creator = readRunsText(pr.optJSONObject("shortBylineText"));
                if (creator.isEmpty()) creator = readRunsText(pr.optJSONObject("longBylineText"));
                int count = pr.optInt("videoCount", 0);
                if (count <= 0) count = parseTrackCountDigits(readRunsText(pr.optJSONObject("videoCountText")));
                String cover = "";
                JSONArray thumbsArr = pr.optJSONArray("thumbnails");
                if (thumbsArr != null && thumbsArr.length() > 0) {
                    JSONObject first = thumbsArr.optJSONObject(0);
                    if (first != null) cover = pickBestThumbnail(first.optJSONArray("thumbnails"));
                }
                if (cover.isEmpty()) {
                    JSONObject thumbObj = pr.optJSONObject("thumbnail");
                    if (thumbObj != null) cover = pickBestThumbnail(thumbObj.optJSONArray("thumbnails"));
                }
                JSObject pl = new JSObject();
                pl.put("id", "ext-pl-youtube-" + pid);
                pl.put("title", title);
                pl.put("creator", creator.isEmpty() ? "YouTube" : creator);
                pl.put("coverUrl", cover);
                pl.put("trackCount", count);
                pl.put("pageUrl", "https://www.youtube.com/playlist?list=" + pid);
                pl.put("source", "youtube");
                out.add(pl);
            }
            return;
        }

        JSONObject lvm = obj.optJSONObject("lockupViewModel");
        if (lvm != null) {
            String ctype = lvm.optString("contentType", "").toUpperCase(Locale.ROOT);
            String cid = lvm.optString("contentId", "").trim();
            boolean isPl = ctype.contains("PLAYLIST") || cid.startsWith("PL") || cid.startsWith("OLAK") || cid.startsWith("RDCLAK");
            if (isPl && !cid.isEmpty() && seen.add(cid)) {
                JSONObject meta = lvm.optJSONObject("metadata");
                JSONObject lmv = meta != null ? meta.optJSONObject("lockupMetadataViewModel") : null;
                String title = lmv != null ? readRunsText(lmv.optJSONObject("title")) : "";
                String creator = "YouTube";
                if (lmv != null) {
                    JSONObject md = lmv.optJSONObject("metadata");
                    JSONObject cmv = md != null ? md.optJSONObject("contentMetadataViewModel") : null;
                    JSONArray rows = cmv != null ? cmv.optJSONArray("metadataRows") : null;
                    if (rows != null && rows.length() > 0) {
                        JSONObject row0 = rows.optJSONObject(0);
                        JSONArray parts = row0 != null ? row0.optJSONArray("metadataParts") : null;
                        if (parts != null && parts.length() > 0) {
                            JSONObject p0 = parts.optJSONObject(0);
                            String cText = p0 != null ? readRunsText(p0.optJSONObject("text")) : "";
                            if (!cText.isEmpty()) creator = cText;
                        }
                    }
                }
                String cover = "";
                int count = 0;
                JSONObject ci = lvm.optJSONObject("contentImage");
                if (ci != null) {
                    JSONObject ctv = ci.optJSONObject("collectionThumbnailViewModel");
                    JSONObject pt = ctv != null ? ctv.optJSONObject("primaryThumbnail") : null;
                    JSONObject tvm = pt != null ? pt.optJSONObject("thumbnailViewModel") : null;
                    JSONObject img = tvm != null ? tvm.optJSONObject("image") : null;
                    if (img != null) cover = pickBestThumbnail(img.optJSONArray("sources"));
                    JSONArray overlays = tvm != null ? tvm.optJSONArray("overlays") : null;
                    if (overlays != null) {
                        for (int i = 0; i < overlays.length(); i++) {
                            JSONObject ov = overlays.optJSONObject(i);
                            JSONObject bov = ov != null ? ov.optJSONObject("thumbnailOverlayBadgeViewModel") : null;
                            JSONArray badges = bov != null ? bov.optJSONArray("thumbnailBadges") : null;
                            if (badges != null) {
                                for (int j = 0; j < badges.length(); j++) {
                                    JSONObject b = badges.optJSONObject(j);
                                    JSONObject tbvm = b != null ? b.optJSONObject("thumbnailBadgeViewModel") : null;
                                    if (tbvm != null) {
                                        int parsed = parseTrackCountDigits(tbvm.optString("text", ""));
                                        if (parsed > count) count = parsed;
                                    }
                                }
                            }
                        }
                    }
                }
                if (!title.isEmpty()) {
                    JSObject pl = new JSObject();
                    pl.put("id", "ext-pl-youtube-" + cid);
                    pl.put("title", title);
                    pl.put("creator", creator);
                    pl.put("coverUrl", cover);
                    pl.put("trackCount", count);
                    pl.put("pageUrl", "https://www.youtube.com/playlist?list=" + cid);
                    pl.put("source", "youtube");
                    out.add(pl);
                }
            }
            return;
        }

        Iterator<String> keys = obj.keys();
        while (keys.hasNext() && out.size() < maxItems) {
            String k = keys.next();
            collectYouTubePlaylistItems(obj.opt(k), out, seen, maxItems, depth + 1);
        }
    }

    private List<JSObject> searchYouTubePlaylistsInternal(String query, int limit) {
        List<JSObject> out = new ArrayList<>();
        try {
            JSONObject client = new JSONObject();
            client.put("clientName", "WEB");
            client.put("clientVersion", "2.20250101.01.00");
            client.put("hl", "en");
            client.put("gl", "US");
            JSONObject context = new JSONObject();
            context.put("client", client);
            JSONObject body = new JSONObject();
            body.put("context", context);
            body.put("query", query);
            body.put("params", "EgIQAw==");

            Map<String, String> headers = new java.util.HashMap<>();
            headers.put("Origin", "https://www.youtube.com");
            headers.put("Referer", "https://www.youtube.com/");
            String raw = postJson(
                "https://www.youtube.com/youtubei/v1/search?prettyPrint=false",
                body,
                WEB_USER_AGENT,
                headers,
                5000,
                7000
            );
            JSONObject json = new JSONObject(raw);
            Set<String> seen = new HashSet<>();
            collectYouTubePlaylistItems(json.optJSONObject("contents"), out, seen, limit, 0);
        } catch (Throwable ignored) {}
        return out;
    }

    private List<JSObject> searchSoundCloudPlaylistsInternal(Context appCtx, String query, int limit) {
        List<JSObject> out = new ArrayList<>();
        String clientId = getSoundCloudClientId(appCtx, false);
        if (clientId == null || clientId.isEmpty()) {
            clientId = getSoundCloudClientId(appCtx, true);
        }
        if (clientId == null || clientId.isEmpty()) return out;

        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                String apiUrl = "https://api-v2.soundcloud.com/search/playlists_without_albums?q="
                    + URLEncoder.encode(query, "UTF-8")
                    + "&limit=" + limit
                    + "&client_id=" + URLEncoder.encode(clientId, "UTF-8");
                String raw;
                try {
                    raw = getText(apiUrl, WEB_USER_AGENT, null, 4500, 6500);
                } catch (Exception e) {
                    String msg = e.getMessage() != null ? e.getMessage() : "";
                    if (attempt == 0 && (msg.contains("HTTP_401") || msg.contains("HTTP_403"))) {
                        clientId = getSoundCloudClientId(appCtx, true);
                        if (clientId != null && !clientId.isEmpty()) continue;
                    }
                    break;
                }
                JSONArray collection = new JSONObject(raw).optJSONArray("collection");
                if (collection != null) {
                    List<Long> missingCoverTrackIds = new ArrayList<>();
                    Map<Long, List<JSObject>> playlistsAwaitingTrackId = new java.util.HashMap<>();
                    Map<JSObject, String> avatarFallbackByPlaylist = new java.util.IdentityHashMap<>();
                    for (int i = 0; i < collection.length() && out.size() < limit; i++) {
                        JSONObject item = collection.optJSONObject(i);
                        if (item == null) continue;
                        long pid = item.optLong("id", 0L);
                        String title = item.optString("title", "").trim();
                        String permalink = item.optString("permalink_url", "").trim();
                        if (pid <= 0L || title.isEmpty() || permalink.isEmpty()) continue;
                        JSONObject user = item.optJSONObject("user");
                        String creator = user != null ? user.optString("username", "SoundCloud").trim() : "SoundCloud";
                        String userAvatar = user != null ? user.optString("avatar_url", "").trim() : "";
                        if (userAvatar.contains("default_avatar")) userAvatar = "";
                        int count = item.optInt("track_count", 0);
                        String cover = item.optString("artwork_url", "").trim();
                        if ("null".equalsIgnoreCase(cover)) cover = "";
                        long firstStubTrackId = 0L;
                        if (cover.isEmpty()) {
                            JSONArray tracks = item.optJSONArray("tracks");
                            if (tracks != null) {
                                for (int j = 0; j < tracks.length(); j++) {
                                    JSONObject tr = tracks.optJSONObject(j);
                                    if (tr == null) continue;
                                    String tArt = tr.optString("artwork_url", "").trim();
                                    if (!tArt.isEmpty() && !"null".equalsIgnoreCase(tArt)) {
                                        cover = tArt;
                                        break;
                                    }
                                    if (firstStubTrackId <= 0L && tr.optLong("id", 0L) > 0L) {
                                        firstStubTrackId = tr.optLong("id", 0L);
                                    }
                                }
                            }
                        }
                        if (!cover.isEmpty()) {
                            cover = cover.replace("-large.", "-t500x500.");
                        }
                        JSObject pl = new JSObject();
                        pl.put("id", "ext-pl-soundcloud-" + pid);
                        pl.put("title", title);
                        pl.put("creator", creator.isEmpty() ? "SoundCloud" : creator);
                        pl.put("coverUrl", cover);
                        pl.put("trackCount", count);
                        pl.put("pageUrl", permalink);
                        pl.put("source", "soundcloud");
                        out.add(pl);

                        if (cover.isEmpty()) {
                            if (firstStubTrackId > 0L) {
                                List<JSObject> waiters = playlistsAwaitingTrackId.get(firstStubTrackId);
                                if (waiters == null) {
                                    waiters = new ArrayList<>();
                                    playlistsAwaitingTrackId.put(firstStubTrackId, waiters);
                                    missingCoverTrackIds.add(firstStubTrackId);
                                }
                                waiters.add(pl);
                            }
                            if (!userAvatar.isEmpty()) {
                                avatarFallbackByPlaylist.put(pl, userAvatar.replace("-large.", "-t500x500."));
                            }
                        }
                    }

                    // SoundCloud playlist search stubs omit track artwork_url; hydrate first-track covers in one batch call.
                    if (!missingCoverTrackIds.isEmpty()) {
                        StringBuilder csv = new StringBuilder();
                        int cap = Math.min(30, missingCoverTrackIds.size());
                        for (int idx = 0; idx < cap; idx++) {
                            if (idx > 0) csv.append(',');
                            csv.append(missingCoverTrackIds.get(idx));
                        }
                        try {
                            String tracksUrl = "https://api-v2.soundcloud.com/tracks?ids="
                                + csv
                                + "&client_id=" + URLEncoder.encode(clientId, "UTF-8");
                            String tracksRaw = getText(tracksUrl, WEB_USER_AGENT, null, 3500, 5500);
                            JSONArray hydrated = new JSONArray(tracksRaw);
                            for (int k = 0; k < hydrated.length(); k++) {
                                JSONObject trObj = hydrated.optJSONObject(k);
                                if (trObj == null) continue;
                                long tid = trObj.optLong("id", 0L);
                                String art = trObj.optString("artwork_url", "").trim();
                                if (art.isEmpty() || "null".equalsIgnoreCase(art)) {
                                    JSONObject tu = trObj.optJSONObject("user");
                                    art = tu != null ? tu.optString("avatar_url", "").trim() : "";
                                    if (art.contains("default_avatar")) art = "";
                                }
                                if (tid > 0L && !art.isEmpty() && !"null".equalsIgnoreCase(art)) {
                                    String upgraded = art.replace("-large.", "-t500x500.");
                                    List<JSObject> waiters = playlistsAwaitingTrackId.get(tid);
                                    if (waiters != null) {
                                        for (JSObject wpl : waiters) {
                                            wpl.put("coverUrl", upgraded);
                                        }
                                    }
                                }
                            }
                        } catch (Throwable ignored) {}
                    }

                    // Final fallback to creator avatar when neither playlist nor first track exposes artwork
                    for (Map.Entry<JSObject, String> e : avatarFallbackByPlaylist.entrySet()) {
                        JSObject pl = e.getKey();
                        if (pl.optString("coverUrl", "").trim().isEmpty()) {
                            pl.put("coverUrl", e.getValue());
                        }
                    }
                }
                break;
            } catch (Throwable ignored) {
                break;
            }
        }
        return out;
    }

    private List<JSObject> searchDeezerPlaylistsInternal(String query, int limit) {
        List<JSObject> out = new ArrayList<>();
        try {
            String url = "https://api.deezer.com/search/playlist?q="
                + URLEncoder.encode(query, "UTF-8")
                + "&limit=" + limit;
            String raw = getText(url, WEB_USER_AGENT, null, 3500, 5000);
            JSONArray data = new JSONObject(raw).optJSONArray("data");
            if (data != null) {
                for (int i = 0; i < data.length() && out.size() < limit; i++) {
                    JSONObject item = data.optJSONObject(i);
                    if (item == null) continue;
                    long pid = item.optLong("id", 0L);
                    String title = item.optString("title", "").trim();
                    if (pid <= 0L || title.isEmpty()) continue;
                    JSONObject user = item.optJSONObject("user");
                    String creator = user != null ? user.optString("name", "Deezer").trim() : "Deezer";
                    String cover = item.optString("picture_big", item.optString("picture_medium", "")).trim();
                    int count = item.optInt("nb_tracks", 0);
                    String pageUrl = item.optString("link", "https://www.deezer.com/playlist/" + pid).trim();
                    JSObject pl = new JSObject();
                    pl.put("id", "ext-pl-deezer-" + pid);
                    pl.put("title", title);
                    pl.put("creator", creator.isEmpty() ? "Deezer" : creator);
                    pl.put("coverUrl", cover);
                    pl.put("trackCount", count);
                    pl.put("pageUrl", pageUrl);
                    pl.put("source", "deezer");
                    out.add(pl);
                }
            }
        } catch (Throwable ignored) {}
        return out;
    }

    private List<JSObject> searchApplePlaylistsInternal(String query, int limit) {
        List<JSObject> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        try {
            String pageUrl = "https://music.apple.com/us/search?term=" + URLEncoder.encode(query, "UTF-8");
            String html = getText(pageUrl, WEB_USER_AGENT, null, 4000, 6000);
            Matcher m = Pattern.compile("\\\"id\\\":\\\"(pl\\.[a-zA-Z0-9._-]+)\\\"[^{}]{0,400}\\\"name\\\":\\\"([^\\\"]+)\\\"").matcher(html);
            while (m.find() && out.size() < limit) {
                String pid = m.group(1);
                String name = m.group(2);
                if (pid == null || name == null || !seen.add(pid)) continue;
                String snippet = html.substring(m.start(), Math.min(html.length(), m.end() + 700));
                String curator = "Apple Music";
                Matcher cm = Pattern.compile("\\\"curatorName\\\":\\\"([^\\\"]+)\\\"").matcher(snippet);
                if (cm.find() && cm.group(1) != null && !cm.group(1).trim().isEmpty()) {
                    curator = cm.group(1).trim();
                }
                String cover = "";
                Matcher am = Pattern.compile("\\\"url\\\":\\\"(https://[^\\\"]*mzstatic\\.com/[^\\\"]+)\\\"").matcher(snippet);
                if (am.find() && am.group(1) != null) {
                    cover = am.group(1).replace("{w}", "400").replace("{h}", "400").replace("{f}", "jpg");
                }
                JSObject pl = new JSObject();
                pl.put("id", "ext-pl-apple-" + pid);
                pl.put("title", name);
                pl.put("creator", curator);
                pl.put("coverUrl", cover);
                pl.put("trackCount", 0);
                pl.put("pageUrl", "https://music.apple.com/us/playlist/playlist/" + pid);
                pl.put("source", "apple");
                out.add(pl);
            }
        } catch (Throwable ignored) {}

        if (out.size() < 4) {
            try {
                String itunesUrl = "https://itunes.apple.com/search?term="
                    + URLEncoder.encode(query, "UTF-8")
                    + "&media=music&entity=album&limit=" + limit + "&country=US";
                String raw = getText(itunesUrl, WEB_USER_AGENT, null, 3000, 4500);
                JSONArray items = new JSONObject(raw).optJSONArray("results");
                if (items != null) {
                    for (int i = 0; i < items.length() && out.size() < limit; i++) {
                        JSONObject r = items.optJSONObject(i);
                        if (r == null) continue;
                        long cid = r.optLong("collectionId", 0L);
                        String title = r.optString("collectionName", "").trim();
                        int count = r.optInt("trackCount", 0);
                        String viewUrl = r.optString("collectionViewUrl", "").trim();
                        if (cid <= 0L || title.isEmpty() || count < 2 || viewUrl.isEmpty() || !seen.add("alb-" + cid)) continue;
                        String creator = r.optString("artistName", "Apple Music").trim();
                        String cover = r.optString("artworkUrl100", "").trim();
                        if (!cover.isEmpty()) cover = cover.replaceAll("\\d+x\\d+bb", "600x600bb");
                        JSObject pl = new JSObject();
                        pl.put("id", "ext-pl-apple-alb-" + cid);
                        pl.put("title", title);
                        pl.put("creator", creator.isEmpty() ? "Apple Music" : creator);
                        pl.put("coverUrl", cover);
                        pl.put("trackCount", count);
                        pl.put("pageUrl", viewUrl);
                        pl.put("source", "apple");
                        out.add(pl);
                    }
                }
            } catch (Throwable ignored) {}
        }
        return out;
    }

    private List<JSObject> searchSpotifyPlaylistsInternal(Context appCtx, String query, int limit) {
        List<JSObject> out = new ArrayList<>();
        String bearer = ConnectedAccountsPlugin.getCachedSpotifyBearer(appCtx);
        if (bearer == null || bearer.trim().isEmpty()) {
            try {
                String tokRaw = getText(
                    "https://open.spotify.com/get_access_token?reason=transport&productType=web_player",
                    WEB_USER_AGENT,
                    null,
                    3000,
                    4500
                );
                bearer = new JSONObject(tokRaw).optString("accessToken", "").trim();
            } catch (Throwable ignored) {}
        }
        if (bearer == null || bearer.trim().isEmpty()) return out;

        try {
            String apiUrl = "https://api.spotify.com/v1/search?q="
                + URLEncoder.encode(query, "UTF-8")
                + "&type=playlist&limit=" + limit;
            Map<String, String> headers = new java.util.HashMap<>();
            headers.put("Authorization", "Bearer " + bearer.trim());
            String raw = getText(apiUrl, WEB_USER_AGENT, headers, 3500, 5000);
            JSONObject pls = new JSONObject(raw).optJSONObject("playlists");
            JSONArray items = pls != null ? pls.optJSONArray("items") : null;
            if (items != null) {
                List<JSObject> missingCovers = new ArrayList<>();
                for (int i = 0; i < items.length() && out.size() < limit; i++) {
                    JSONObject item = items.optJSONObject(i);
                    if (item == null) continue;
                    String pid = item.optString("id", "").trim();
                    String name = item.optString("name", "").trim();
                    if (pid.isEmpty() || name.isEmpty()) continue;
                    JSONObject owner = item.optJSONObject("owner");
                    String creator = owner != null ? owner.optString("display_name", "Spotify").trim() : "Spotify";
                    JSONObject tracksObj = item.optJSONObject("tracks");
                    int count = tracksObj != null ? tracksObj.optInt("total", 0) : 0;
                    String cover = "";
                    JSONArray imgs = item.optJSONArray("images");
                    if (imgs != null) {
                        for (int j = 0; j < imgs.length(); j++) {
                            JSONObject im = imgs.optJSONObject(j);
                            if (im == null) continue;
                            String u = im.optString("url", "").trim();
                            if (!u.isEmpty() && !"null".equalsIgnoreCase(u)) {
                                cover = u;
                                int w = im.optInt("width", 0);
                                if (w >= 220 && w <= 640) break;
                            }
                        }
                    }
                    JSONObject ext = item.optJSONObject("external_urls");
                    String pageUrl = ext != null ? ext.optString("spotify", "https://open.spotify.com/playlist/" + pid).trim() : ("https://open.spotify.com/playlist/" + pid);
                    JSObject pl = new JSObject();
                    pl.put("id", "ext-pl-spotify-" + pid);
                    pl.put("title", name);
                    pl.put("creator", creator.isEmpty() ? "Spotify" : creator);
                    pl.put("coverUrl", cover);
                    pl.put("trackCount", count);
                    pl.put("pageUrl", pageUrl);
                    pl.put("source", "spotify");
                    out.add(pl);
                    if (cover.isEmpty() && missingCovers.size() < 10) {
                        missingCovers.add(pl);
                    }
                }

                // Backfill missing Spotify playlist search covers via auth-free Spotify oEmbed
                if (!missingCovers.isEmpty()) {
                    List<Future<?>> coverFutures = new ArrayList<>();
                    for (JSObject pl : missingCovers) {
                        final String pUrl = pl.optString("pageUrl", "");
                        coverFutures.add(IO_EXECUTOR.submit(() -> {
                            try {
                                String oRaw = getText(
                                    "https://open.spotify.com/oembed?url=" + URLEncoder.encode(pUrl, "UTF-8"),
                                    WEB_USER_AGENT,
                                    null,
                                    2500,
                                    3500
                                );
                                String thumb = new JSONObject(oRaw).optString("thumbnail_url", "").trim();
                                if (thumb.startsWith("https://")) {
                                    synchronized (pl) {
                                        pl.put("coverUrl", thumb);
                                    }
                                }
                            } catch (Throwable ignored) {}
                        }));
                    }
                    for (Future<?> f : coverFutures) {
                        try {
                            f.get(4000, TimeUnit.MILLISECONDS);
                        } catch (Throwable ignored) {}
                    }
                }
            }
        } catch (Throwable ignored) {}
        return out;
    }

    @PluginMethod
    public void searchPlaylistsDirect(PluginCall call) {
        final String query = call.getString("query", "").trim();
        final String source = call.getString("source", "all").trim().toLowerCase(Locale.ROOT);
        final int limit = Math.max(4, Math.min(call.getInt("limit", 18), 30));
        if (query.length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }

        final String cacheKey = "plsearch::" + source + "::" + query.toLowerCase(Locale.ROOT) + "::" + limit;
        JSArray cached = getCachedSearch(cacheKey);
        if (cached != null) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("results", cached);
            call.resolve(ret);
            return;
        }

        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        SEARCH_EXECUTOR.execute(() -> {
            JSArray out = new JSArray();
            if ("youtube".equals(source)) {
                for (JSObject item : searchYouTubePlaylistsInternal(query, limit)) out.put(item);
            } else if ("soundcloud".equals(source)) {
                for (JSObject item : searchSoundCloudPlaylistsInternal(appCtx, query, limit)) out.put(item);
            } else if ("deezer".equals(source)) {
                for (JSObject item : searchDeezerPlaylistsInternal(query, limit)) out.put(item);
            } else if ("apple".equals(source)) {
                for (JSObject item : searchApplePlaylistsInternal(query, limit)) out.put(item);
            } else if ("spotify".equals(source)) {
                for (JSObject item : searchSpotifyPlaylistsInternal(appCtx, query, limit)) out.put(item);
            } else {
                int perSource = Math.max(4, Math.min(8, limit));
                Future<List<JSObject>> fYt = SEARCH_EXECUTOR.submit(() -> searchYouTubePlaylistsInternal(query, perSource));
                Future<List<JSObject>> fSc = SEARCH_EXECUTOR.submit(() -> searchSoundCloudPlaylistsInternal(appCtx, query, perSource));
                Future<List<JSObject>> fDz = SEARCH_EXECUTOR.submit(() -> searchDeezerPlaylistsInternal(query, perSource));
                Future<List<JSObject>> fAp = SEARCH_EXECUTOR.submit(() -> searchApplePlaylistsInternal(query, perSource));
                Future<List<JSObject>> fSp = SEARCH_EXECUTOR.submit(() -> searchSpotifyPlaylistsInternal(appCtx, query, perSource));

                List<List<JSObject>> buckets = new ArrayList<>();
                try { buckets.add(fYt.get(7, TimeUnit.SECONDS)); } catch (Throwable ignored) {}
                try { buckets.add(fDz.get(5, TimeUnit.SECONDS)); } catch (Throwable ignored) {}
                try { buckets.add(fSc.get(6, TimeUnit.SECONDS)); } catch (Throwable ignored) {}
                try { buckets.add(fAp.get(5, TimeUnit.SECONDS)); } catch (Throwable ignored) {}
                try { buckets.add(fSp.get(5, TimeUnit.SECONDS)); } catch (Throwable ignored) {}

                int maxLen = 0;
                for (List<JSObject> b : buckets) if (b != null && b.size() > maxLen) maxLen = b.size();
                Set<String> seenIds = new HashSet<>();
                for (int i = 0; i < maxLen && out.length() < limit; i++) {
                    for (List<JSObject> b : buckets) {
                        if (b == null || i >= b.size()) continue;
                        JSObject item = b.get(i);
                        String id = item.optString("id", "");
                        if (id.isEmpty() || !seenIds.add(id)) continue;
                        out.put(item);
                        if (out.length() >= limit) break;
                    }
                }
            }

            if (out.length() > 0) {
                putCachedSearch(cacheKey, out);
            }
            JSObject ret = new JSObject();
            ret.put("ok", out.length() > 0);
            ret.put("results", out);
            call.resolve(ret);
        });
    }

    private void appendYouTubePlaylistTrack(
        JSArray out,
        Set<String> seen,
        String vid,
        String title,
        String artist,
        int durSec,
        String cover,
        String fallbackArtist
    ) {
        if (vid == null || vid.length() != 11) return;
        if (title == null || title.trim().isEmpty()) return;
        String cleanTitle = title.trim();
        if ("[Private video]".equals(cleanTitle) || "[Deleted video]".equals(cleanTitle)) return;
        if (!seen.add(vid)) return;
        String cleanArtist = (artist != null && !artist.trim().isEmpty()) ? artist.trim() : fallbackArtist;
        String cleanCover = (cover != null && !cover.trim().isEmpty())
            ? cover.trim()
            : ("https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg");
        JSObject tr = new JSObject();
        tr.put("id", "ext-youtube-" + vid);
        tr.put("videoId", vid);
        tr.put("title", cleanTitle);
        tr.put("artistName", cleanArtist);
        tr.put("durationSec", durSec > 0 ? durSec : 180);
        tr.put("coverUrl", cleanCover);
        tr.put("pageUrl", "https://www.youtube.com/watch?v=" + vid);
        tr.put("source", "youtube");
        out.put(tr);
    }

    private void parseYtWebPlaylistVideoNode(JSONObject node, JSArray out, Set<String> seen) {
        if (node == null) return;
        String vid = node.optString("videoId", "").trim();
        String title = readRunsText(node.optJSONObject("title"));
        String artist = readRunsText(node.optJSONObject("shortBylineText"));
        if (artist.isEmpty()) artist = readRunsText(node.optJSONObject("longBylineText"));
        int durSec = parseTrackCountDigits(node.optString("lengthSeconds", ""));
        if (durSec <= 0) durSec = parseDurationTextSec(readRunsText(node.optJSONObject("lengthText")));
        JSONObject th = node.optJSONObject("thumbnail");
        String cover = th != null ? pickBestThumbnail(th.optJSONArray("thumbnails")) : "";
        appendYouTubePlaylistTrack(out, seen, vid, title, artist, durSec, cover, "YouTube");
    }

    private void parseYtMusicPlaylistVideoNode(JSONObject row, JSArray out, Set<String> seen) {
        if (row == null) return;
        String vid = "";
        JSONObject pData = row.optJSONObject("playlistItemData");
        if (pData != null) vid = pData.optString("videoId", "").trim();
        if (vid.isEmpty() && row.optJSONObject("overlay") != null) {
            JSONObject ov = row.optJSONObject("overlay").optJSONObject("musicItemThumbnailOverlayRenderer");
            if (ov != null && ov.optJSONObject("content") != null) {
                JSONObject pb = ov.optJSONObject("content").optJSONObject("musicPlayButtonRenderer");
                if (pb != null && pb.optJSONObject("playNavigationEndpoint") != null) {
                    JSONObject we = pb.optJSONObject("playNavigationEndpoint").optJSONObject("watchEndpoint");
                    if (we != null) vid = we.optString("videoId", "").trim();
                }
            }
        }
        if (vid.length() != 11) return;

        String title = "";
        String artist = "";
        int durSec = 0;
        JSONArray cols = row.optJSONArray("flexColumns");
        if (cols != null) {
            if (cols.length() > 0 && cols.optJSONObject(0) != null) {
                JSONObject col0 = cols.optJSONObject(0).optJSONObject("musicResponsiveListItemFlexColumnRenderer");
                if (col0 != null) title = readRunsText(col0.optJSONObject("text"));
            }
            if (cols.length() > 1 && cols.optJSONObject(1) != null) {
                JSONObject col1 = cols.optJSONObject(1).optJSONObject("musicResponsiveListItemFlexColumnRenderer");
                if (col1 != null) {
                    String sub = readRunsText(col1.optJSONObject("text"));
                    String[] parts = sub.split(" • ");
                    artist = parts.length > 0 ? parts[0].trim() : sub.trim();
                    durSec = parseDurationTextSec(sub);
                }
            }
        }
        if (durSec <= 0) {
            JSONArray fixedCols = row.optJSONArray("fixedColumns");
            if (fixedCols != null && fixedCols.length() > 0 && fixedCols.optJSONObject(0) != null) {
                JSONObject fc0 = fixedCols.optJSONObject(0).optJSONObject("musicResponsiveListItemFixedColumnRenderer");
                if (fc0 != null) durSec = parseDurationTextSec(readRunsText(fc0.optJSONObject("text")));
            }
        }
        String cover = "";
        JSONObject thObj = row.optJSONObject("thumbnail");
        JSONObject mtr = thObj != null ? thObj.optJSONObject("musicThumbnailRenderer") : null;
        JSONObject innerTh = mtr != null ? mtr.optJSONObject("thumbnail") : thObj;
        if (innerTh != null) cover = pickBestThumbnail(innerTh.optJSONArray("thumbnails"));
        appendYouTubePlaylistTrack(out, seen, vid, title, artist, durSec, cover, "YouTube Music");
    }

    private void parseYtLockupPlaylistVideoNode(JSONObject row, JSArray out, Set<String> seen) {
        if (row == null) return;
        String vid = row.optString("contentId", "").trim();
        if (vid.length() != 11) return;
        String ctype = row.optString("contentType", "").toUpperCase(Locale.ROOT);
        if (!ctype.isEmpty() && !ctype.contains("VIDEO")) return;

        JSONObject meta = row.optJSONObject("metadata");
        JSONObject lvm = meta != null ? meta.optJSONObject("lockupMetadataViewModel") : null;
        if (lvm == null) return;
        String title = readRunsText(lvm.optJSONObject("title"));
        String artist = "";
        JSONObject contentMeta = lvm.optJSONObject("metadata") != null
            ? lvm.optJSONObject("metadata").optJSONObject("contentMetadataViewModel")
            : null;
        if (contentMeta != null) {
            JSONArray rows = contentMeta.optJSONArray("metadataRows");
            if (rows != null && rows.length() > 0 && rows.optJSONObject(0) != null) {
                JSONArray parts = rows.optJSONObject(0).optJSONArray("metadataParts");
                if (parts != null && parts.length() > 0 && parts.optJSONObject(0) != null) {
                    artist = readRunsText(parts.optJSONObject(0).optJSONObject("text"));
                }
            }
        }
        int durSec = 0;
        String cover = "";
        JSONObject ci = row.optJSONObject("contentImage");
        JSONObject tvm = ci != null ? ci.optJSONObject("thumbnailViewModel") : null;
        if (tvm != null) {
            JSONObject img = tvm.optJSONObject("image");
            if (img != null) cover = pickBestThumbnail(img.optJSONArray("sources"));
            JSONArray overlays = tvm.optJSONArray("overlays");
            if (overlays != null) {
                for (int i = 0; i < overlays.length() && durSec <= 0; i++) {
                    JSONObject ov = overlays.optJSONObject(i);
                    JSONObject bottom = ov != null ? ov.optJSONObject("thumbnailBottomOverlayViewModel") : null;
                    JSONArray badges = bottom != null ? bottom.optJSONArray("badges") : null;
                    if (badges != null) {
                        for (int b = 0; b < badges.length() && durSec <= 0; b++) {
                            JSONObject bObj = badges.optJSONObject(b);
                            JSONObject badge = bObj != null ? bObj.optJSONObject("thumbnailBadgeViewModel") : null;
                            if (badge != null) {
                                int d = parseDurationTextSec(badge.optString("text", ""));
                                if (d > 0) durSec = d;
                            }
                        }
                    }
                }
            }
        }
        appendYouTubePlaylistTrack(out, seen, vid, title, artist, durSec, cover, "YouTube");
    }

    private void collectYouTubePlaylistVideos(Object node, JSArray out, Set<String> seen, int maxItems, int depth) {
        if (node == null || depth > 42 || out.length() >= maxItems) return;
        if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length() && out.length() < maxItems; i++) {
                collectYouTubePlaylistVideos(arr.opt(i), out, seen, maxItems, depth + 1);
            }
            return;
        }
        if (!(node instanceof JSONObject)) return;
        JSONObject obj = (JSONObject) node;

        if (obj.has("playlistVideoRenderer")) {
            parseYtWebPlaylistVideoNode(obj.optJSONObject("playlistVideoRenderer"), out, seen);
            return;
        }
        if (obj.has("musicResponsiveListItemRenderer")) {
            parseYtMusicPlaylistVideoNode(obj.optJSONObject("musicResponsiveListItemRenderer"), out, seen);
            return;
        }
        if (obj.has("playlistPanelVideoRenderer")) {
            parseYtWebPlaylistVideoNode(obj.optJSONObject("playlistPanelVideoRenderer"), out, seen);
            return;
        }
        if (obj.has("videoRenderer")) {
            parseYtWebPlaylistVideoNode(obj.optJSONObject("videoRenderer"), out, seen);
            return;
        }
        if (obj.has("lockupViewModel")) {
            parseYtLockupPlaylistVideoNode(obj.optJSONObject("lockupViewModel"), out, seen);
            return;
        }

        Iterator<String> keys = obj.keys();
        while (keys.hasNext() && out.length() < maxItems) {
            String k = keys.next();
            collectYouTubePlaylistVideos(obj.opt(k), out, seen, maxItems, depth + 1);
        }
    }

    private String[] extractYouTubePlaylistHeaderMeta(JSONObject root) {
        String title = "";
        String creator = "";
        if (root == null) return new String[]{title, creator};
        JSONObject metadata = root.optJSONObject("metadata");
        JSONObject pmr = metadata != null ? metadata.optJSONObject("playlistMetadataRenderer") : null;
        if (pmr != null) {
            title = pmr.optString("title", "").trim();
        }
        JSONObject header = root.optJSONObject("header");
        if (header != null) {
            JSONObject phr = header.optJSONObject("playlistHeaderRenderer");
            if (phr != null) {
                if (title.isEmpty()) title = readRunsText(phr.optJSONObject("title"));
                creator = readRunsText(phr.optJSONObject("ownerText"));
            }
            if (title.isEmpty()) {
                JSONObject mhr = header.optJSONObject("musicResponsiveHeaderRenderer");
                if (mhr == null) mhr = header.optJSONObject("musicDetailHeaderRenderer");
                if (mhr != null) {
                    title = readRunsText(mhr.optJSONObject("title"));
                    if (creator.isEmpty()) creator = readRunsText(mhr.optJSONObject("subtitle"));
                }
            }
            if (title.isEmpty()) {
                JSONObject pgh = header.optJSONObject("pageHeaderRenderer");
                JSONObject phv = pgh != null ? pgh.optJSONObject("content") : null;
                JSONObject vm = phv != null ? phv.optJSONObject("pageHeaderViewModel") : null;
                if (vm != null) {
                    JSONObject tObj = vm.optJSONObject("title");
                    JSONObject dt = tObj != null ? tObj.optJSONObject("dynamicTextViewModel") : null;
                    title = readRunsText(dt != null ? dt.optJSONObject("text") : null);
                }
            }
        }
        if (title.isEmpty()) {
            JSONObject micro = root.optJSONObject("microformat");
            JSONObject mdr = micro != null ? micro.optJSONObject("microformatDataRenderer") : null;
            if (mdr != null) title = mdr.optString("title", "").trim();
        }
        return new String[]{title, creator};
    }

    private JSONObject callYouTubePlaylistEndpoint(String endpointUrl, String clientName, String clientVersion, String origin, JSONObject extraBody) throws Exception {
        JSONObject client = new JSONObject();
        client.put("clientName", clientName);
        client.put("clientVersion", clientVersion);
        client.put("hl", "en");
        client.put("gl", "US");
        JSONObject context = new JSONObject();
        context.put("client", client);
        JSONObject body = new JSONObject();
        body.put("context", context);
        if (extraBody != null) {
            Iterator<String> it = extraBody.keys();
            while (it.hasNext()) {
                String k = it.next();
                body.put(k, extraBody.get(k));
            }
        }
        Map<String, String> headers = new java.util.HashMap<>();
        headers.put("Origin", origin);
        headers.put("Referer", origin + "/");
        String raw = postJson(endpointUrl, body, WEB_USER_AGENT, headers, 6000, 9000);
        return new JSONObject(raw);
    }

    @PluginMethod
    public void resolveYouTubePlaylistDirect(PluginCall call) {
        final String rawId = call.getString("playlistId", "").trim();
        if (rawId.isEmpty()) {
            JSObject empty = new JSObject();
            empty.put("ok", false);
            call.resolve(empty);
            return;
        }
        final String cleanId = rawId.startsWith("VL") ? rawId.substring(2) : rawId;
        final String browseId = (cleanId.startsWith("FE") || cleanId.startsWith("VL")) ? cleanId : ("VL" + cleanId);

        SEARCH_EXECUTOR.execute(() -> {
            JSArray tracks = new JSArray();
            Set<String> seen = new HashSet<>();
            String plTitle = "YouTube Playlist";
            String plCreator = "YouTube";
            String plCover = "";

            // Personalized Radio / Mix playlists (RDCLAK*, RDTMAK*, RD*) resolve best via WEB_REMIX next
            if (cleanId.startsWith("RD")) {
                try {
                    JSONObject extra = new JSONObject();
                    extra.put("playlistId", cleanId);
                    extra.put("isAudioOnly", true);
                    JSONObject root = callYouTubePlaylistEndpoint(
                        "https://music.youtube.com/youtubei/v1/next?prettyPrint=false",
                        "WEB_REMIX",
                        "1.20250101.01.00",
                        "https://music.youtube.com",
                        extra
                    );
                    String[] meta = extractYouTubePlaylistHeaderMeta(root);
                    if (!meta[0].isEmpty()) plTitle = meta[0];
                    if (!meta[1].isEmpty()) plCreator = meta[1];
                    collectYouTubePlaylistVideos(root.optJSONObject("contents"), tracks, seen, 80, 0);
                } catch (Throwable ignored) {}
            }

            // Primary browse via YouTube WEB client
            if (tracks.length() == 0) {
                try {
                    JSONObject extra = new JSONObject();
                    extra.put("browseId", browseId);
                    JSONObject root = callYouTubePlaylistEndpoint(
                        "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false",
                        "WEB",
                        "2.20250101.01.00",
                        "https://www.youtube.com",
                        extra
                    );
                    String[] meta = extractYouTubePlaylistHeaderMeta(root);
                    if (!meta[0].isEmpty()) plTitle = meta[0];
                    if (!meta[1].isEmpty()) plCreator = meta[1];
                    collectYouTubePlaylistVideos(root.optJSONObject("contents"), tracks, seen, 80, 0);
                } catch (Throwable ignored) {}
            }

            // Fallback browse via YouTube Music WEB_REMIX (handles OLAK*, RDCLAK*, musicResponsiveListItemRenderer)
            if (tracks.length() == 0) {
                try {
                    JSONObject extra = new JSONObject();
                    extra.put("browseId", browseId);
                    JSONObject root = callYouTubePlaylistEndpoint(
                        "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false",
                        "WEB_REMIX",
                        "1.20250101.01.00",
                        "https://music.youtube.com",
                        extra
                    );
                    String[] meta = extractYouTubePlaylistHeaderMeta(root);
                    if (plTitle.equals("YouTube Playlist") && !meta[0].isEmpty()) plTitle = meta[0];
                    if (plCreator.equals("YouTube") && !meta[1].isEmpty()) plCreator = meta[1];
                    collectYouTubePlaylistVideos(root.optJSONObject("contents"), tracks, seen, 80, 0);
                } catch (Throwable ignored) {}
            }

            // Fallback queue fetch via YouTube Music next (handles RD*, dynamic mixes, and restricted browse)
            if (tracks.length() == 0 && !cleanId.startsWith("FE")) {
                try {
                    JSONObject extra = new JSONObject();
                    extra.put("playlistId", cleanId);
                    extra.put("isAudioOnly", true);
                    JSONObject root = callYouTubePlaylistEndpoint(
                        "https://music.youtube.com/youtubei/v1/next?prettyPrint=false",
                        "WEB_REMIX",
                        "1.20250101.01.00",
                        "https://music.youtube.com",
                        extra
                    );
                    String[] meta = extractYouTubePlaylistHeaderMeta(root);
                    if (plTitle.equals("YouTube Playlist") && !meta[0].isEmpty()) plTitle = meta[0];
                    if (plCreator.equals("YouTube") && !meta[1].isEmpty()) plCreator = meta[1];
                    collectYouTubePlaylistVideos(root.optJSONObject("contents"), tracks, seen, 80, 0);
                } catch (Throwable ignored) {}
            }

            // Final fallback via YouTube WEB next
            if (tracks.length() == 0 && !cleanId.startsWith("FE")) {
                try {
                    JSONObject extra = new JSONObject();
                    extra.put("playlistId", cleanId);
                    JSONObject root = callYouTubePlaylistEndpoint(
                        "https://www.youtube.com/youtubei/v1/next?prettyPrint=false",
                        "WEB",
                        "2.20250101.01.00",
                        "https://www.youtube.com",
                        extra
                    );
                    String[] meta = extractYouTubePlaylistHeaderMeta(root);
                    if (plTitle.equals("YouTube Playlist") && !meta[0].isEmpty()) plTitle = meta[0];
                    if (plCreator.equals("YouTube") && !meta[1].isEmpty()) plCreator = meta[1];
                    collectYouTubePlaylistVideos(root.optJSONObject("contents"), tracks, seen, 80, 0);
                } catch (Throwable ignored) {}
            }

            if (tracks.length() > 0) {
                JSONObject first = tracks.optJSONObject(0);
                if (first != null) plCover = first.optString("coverUrl", "");
            }

            JSObject pl = new JSObject();
            pl.put("id", "ext-pl-youtube-" + cleanId);
            pl.put("title", plTitle);
            pl.put("creator", plCreator);
            pl.put("coverUrl", plCover);
            pl.put("source", "youtube");
            pl.put("sourceUrl", "https://www.youtube.com/playlist?list=" + cleanId);

            JSObject ret = new JSObject();
            ret.put("ok", tracks.length() > 0);
            ret.put("playlist", pl);
            ret.put("tracks", tracks);
            call.resolve(ret);
        });
    }

    private static final String[] DIRECT_PORTAL_ORIGINS = new String[] {
        "https://nex1music.ir",
        "https://pop-music.ir",
        "https://rozmusic.com",
        "https://tabamusic.com",
        "https://golsarmusic.ir",
        "https://musics-fa.com",
        "https://upmusics.com",
    };

    private static final Pattern PORTAL_ARTICLE_PATTERN =
        Pattern.compile("<article[\\s\\S]*?</article>", Pattern.CASE_INSENSITIVE);
    private static final Pattern PORTAL_HEADING_LINK_PATTERN =
        Pattern.compile("<h[123][^>]*>[\\s\\S]*?<a[^>]+href=[\"'](https?://[^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>", Pattern.CASE_INSENSITIVE);
    private static final Pattern PORTAL_IMG_PATTERN =
        Pattern.compile("<img[^>]+(?:data-src|data-lazy-src|src)=[\"'](https?://[^\"']+\\.(?:jpg|jpeg|png|webp)[^\"']*)[\"']", Pattern.CASE_INSENSITIVE);
    private static final Pattern PORTAL_MP3_PATTERN =
        Pattern.compile("https?://[^\"'\\s<>]+\\.mp3(?:\\?[^\"'\\s<>]*)?", Pattern.CASE_INSENSITIVE);

    private static String stripPortalWatermark(String raw) {
        if (raw == null) return "";
        String cleaned = raw.replaceAll("<[^>]+>", " ")
            .replace("&amp;", "&")
            .replace("&nbsp;", " ")
            .replace("&#8211;", "-")
            .replace("&#8212;", "-")
            .replaceAll("^دانلود\\s+(?:آهنگ|آلبوم|ریمیکس|موزیک\\s+ویدیو)\\s+(?:جدید\\s+)?", "")
            .replaceAll("با\\s+کیفیت.*$", "")
            .replaceAll("(?:آرشیو\\s+)?(?:موزیک[\\s\\u200c_-]*فا|رز[\\s\\u200c_-]*موزیک|آپ[\\s\\u200c_-]*موزیک|گلسار[\\s\\u200c_-]*موزیک|تابا[\\s\\u200c_-]*موزیک|نکس[\\s\\u200c_-]*وان|پاپ[\\s\\u200c_-]*موزیک|Musics[\\s_-]*Fa)", "")
            .replaceAll("\\s+", " ")
            .trim();
        return cleaned;
    }

    @PluginMethod
    public void searchDirectPortals(PluginCall call) {
        final String query = call.getString("query", "").trim();
        final int limit = Math.max(4, Math.min(call.getInt("limit", 12), 24));
        if (query.length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }
        final String portalsCacheKey = "portals::" + query.toLowerCase(Locale.ROOT) + "::" + limit;
        JSArray portalsCached = getCachedSearch(portalsCacheKey);
        if (portalsCached != null) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("results", portalsCached);
            call.resolve(ret);
            return;
        }
        SEARCH_EXECUTOR.execute(() -> {
            JSArray out = new JSArray();
            CompletionService<List<JSObject>> ecs = new ExecutorCompletionService<>(SEARCH_EXECUTOR);
            List<Future<List<JSObject>>> futures = new ArrayList<>(DIRECT_PORTAL_ORIGINS.length);
            for (final String origin : DIRECT_PORTAL_ORIGINS) {
                futures.add(ecs.submit(() -> {
                    List<JSObject> found = new ArrayList<>();
                    try {
                        String url = origin + "/?s=" + URLEncoder.encode(query, "UTF-8");
                        String html = getText(url, WEB_USER_AGENT, null, 3500, 4200);
                        Matcher artMatcher = PORTAL_ARTICLE_PATTERN.matcher(html);
                        while (artMatcher.find() && found.size() < 4) {
                            String art = artMatcher.group();
                            Matcher linkM = PORTAL_HEADING_LINK_PATTERN.matcher(art);
                            if (!linkM.find()) continue;
                            String pageUrl = linkM.group(1).trim();
                            if (pageUrl.contains("?s=")) continue;
                            String heading = stripPortalWatermark(linkM.group(2));
                            if (heading.isEmpty()) continue;

                            String artist = "هنرمند";
                            String title = heading;
                            String[] beNam = heading.split("\\s+به\\s+نام\\s+", 2);
                            if (beNam.length == 2) {
                                artist = stripPortalWatermark(beNam[0]);
                                title = stripPortalWatermark(beNam[1]);
                            } else {
                                String[] dashed = heading.split("\\s*[-–|]\\s*", 2);
                                if (dashed.length == 2) {
                                    artist = stripPortalWatermark(dashed[0]);
                                    title = stripPortalWatermark(dashed[1]);
                                }
                            }
                            if (artist.isEmpty()) artist = "هنرمند";
                            if (title.isEmpty()) title = heading;

                            String cover = "";
                            Matcher imgM = PORTAL_IMG_PATTERN.matcher(art);
                            if (imgM.find()) cover = imgM.group(1).trim();

                            String mp3 = "";
                            Matcher mp3M = PORTAL_MP3_PATTERN.matcher(art);
                            while (mp3M.find()) {
                                String candidate = mp3M.group().replace("&amp;", "&");
                                if (mp3.isEmpty() || candidate.contains("320")) {
                                    mp3 = candidate;
                                    if (candidate.contains("320")) break;
                                }
                            }

                            JSObject tr = new JSObject();
                            tr.put("id", "ext-direct-" + Integer.toHexString(pageUrl.hashCode()));
                            tr.put("title", title);
                            tr.put("artistName", artist);
                            tr.put("album", "Single");
                            tr.put("durationSec", 180);
                            tr.put("coverUrl", cover);
                            tr.put("pageUrl", pageUrl);
                            tr.put("audioUrl", mp3);
                            tr.put("source", "direct");
                            found.add(tr);
                        }
                    } catch (Throwable ignored) {}
                    return found;
                }));
            }

            Set<String> seenPages = new HashSet<>();
            try {
                long deadline = System.currentTimeMillis() + 4500L;
                for (int i = 0; i < futures.size(); i++) {
                    long rem = Math.max(80L, deadline - System.currentTimeMillis());
                    try {
                        Future<List<JSObject>> f = ecs.poll(rem, TimeUnit.MILLISECONDS);
                        if (f == null) break;
                        List<JSObject> list = f.get();
                        if (list == null) continue;
                        for (JSObject item : list) {
                            String p = item.optString("pageUrl", "");
                            if (p.isEmpty() || seenPages.contains(p)) continue;
                            seenPages.add(p);
                            out.put(item);
                            if (out.length() >= limit) break;
                        }
                        if (out.length() >= limit) break;
                    } catch (Throwable ignored) {}
                }
            } finally {
                for (Future<List<JSObject>> f : futures) {
                    if (!f.isDone()) f.cancel(true);
                }
            }

            putCachedSearch(portalsCacheKey, out);
            JSObject ret = new JSObject();
            ret.put("ok", out.length() > 0);
            ret.put("results", out);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void resolveDirectPortalAudio(PluginCall call) {
        final String pageUrl = call.getString("pageUrl", "").trim();
        if (!pageUrl.startsWith("http")) {
            JSObject invalid = new JSObject();
            invalid.put("ok", false);
            call.resolve(invalid);
            return;
        }
        IO_EXECUTOR.execute(() -> {
            String bestMp3 = "";
            try {
                String html = getText(pageUrl, WEB_USER_AGENT, null, 4000, 5000);
                Matcher mp3M = PORTAL_MP3_PATTERN.matcher(html);
                while (mp3M.find()) {
                    String candidate = mp3M.group().replace("&amp;", "&");
                    if (bestMp3.isEmpty() || candidate.contains("320")) {
                        bestMp3 = candidate;
                        if (candidate.contains("320")) break;
                    }
                }
            } catch (Throwable ignored) {}
            JSObject ret = new JSObject();
            ret.put("ok", !bestMp3.isEmpty());
            ret.put("audioUrl", bestMp3);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void probeDirectUrl(PluginCall call) {
        final String targetUrl = call.getString("url", "").trim();
        final int rawTimeout = call.getInt("timeoutMs", 2800);
        final int timeoutMs = Math.max(1200, Math.min(rawTimeout, 5000));
        if (!targetUrl.startsWith("http")) {
            JSObject fail = new JSObject();
            fail.put("ok", false);
            call.resolve(fail);
            return;
        }
        IO_EXECUTOR.execute(() -> {
            boolean reachable = false;
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(targetUrl).openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("Accept", "application/octet-stream, audio/*, */*");
                conn.setRequestProperty("User-Agent", WEB_USER_AGENT);
                conn.setRequestProperty("Range", "bytes=0-1023");
                int code = conn.getResponseCode();
                if (code == 200 || code == 206) {
                    String ct = conn.getContentType();
                    String lowerCt = ct != null ? ct.toLowerCase(Locale.ROOT) : "";
                    if (!lowerCt.contains("text/html") && !lowerCt.contains("application/json")) {
                        try (InputStream is = conn.getInputStream()) {
                            byte[] buf = new byte[32];
                            reachable = is.read(buf) > 0;
                        }
                    }
                }
            } catch (Throwable ignored) {
                reachable = false;
            } finally {
                disconnectOffMainThread(conn);
            }
            JSObject ret = new JSObject();
            ret.put("ok", reachable);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void searchMonochromeDirect(PluginCall call) {
        final String query = call.getString("query", "").trim();
        final int limit = Math.max(4, Math.min(call.getInt("limit", 8), 24));
        if (query.length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }
        final String monoCacheKey = "mono::" + query.toLowerCase(Locale.ROOT) + "::" + limit;
        JSArray monoCached = getCachedSearch(monoCacheKey);
        if (monoCached != null) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("results", monoCached);
            call.resolve(ret);
            return;
        }
        SEARCH_EXECUTOR.execute(() -> {
            JSArray out = new JSArray();
            boolean ok = false;
            try {
                String url = "https://tracks.monochrome.st/search/tracks?q="
                    + URLEncoder.encode(query, "UTF-8")
                    + "&limit=" + limit;
                Map<String, String> headers = new HashMap<>();
                headers.put("Accept", "application/json");
                String raw = getText(url, WEB_USER_AGENT, headers, 3500, 4500);
                JSONObject json = new JSONObject(raw);
                JSONArray items = json.optJSONArray("tracks");
                if (items != null) {
                    ok = true;
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject r = items.optJSONObject(i);
                        if (r == null) continue;
                        if (r.has("playable") && !r.optBoolean("playable", true)) continue;
                        String tid = r.optString("id", "").trim();
                        if (tid.isEmpty()) tid = r.optString("trackId", "").trim();
                        String title = r.optString("title", "").trim();
                        if (tid.isEmpty() || title.isEmpty()) continue;

                        StringBuilder artistBuf = new StringBuilder();
                        JSONArray artistArr = r.optJSONArray("artistNames");
                        if (artistArr != null) {
                            for (int j = 0; j < artistArr.length(); j++) {
                                String an = artistArr.optString(j, "").trim();
                                if (!an.isEmpty()) {
                                    if (artistBuf.length() > 0) artistBuf.append(", ");
                                    artistBuf.append(an);
                                }
                            }
                        }
                        String artist = artistBuf.length() > 0 ? artistBuf.toString() : "Artist";
                        String album = r.optString("albumTitle", "Lossless Studio").trim();
                        if (album.isEmpty()) album = "Lossless Studio";
                        long durMs = r.optLong("duration", 0L);
                        int durSec = Math.max(1, (int) Math.round(durMs / 1000.0));
                        String artwork = r.optString("artwork", "").trim();
                        String cover = artwork.startsWith("http") ? artwork : "";
                        String streamUrl = "https://tracks.monochrome.st/track/" + URLEncoder.encode(tid, "UTF-8");

                        JSObject tr = new JSObject();
                        tr.put("id", "ext-mono-" + tid);
                        tr.put("trackId", tid);
                        tr.put("title", title);
                        tr.put("artistName", artist);
                        tr.put("album", album);
                        tr.put("durationSec", durSec);
                        tr.put("coverUrl", cover);
                        tr.put("audioUrl", streamUrl);
                        tr.put("pageUrl", streamUrl);
                        tr.put("isrc", r.optString("isrc", "").trim());
                        tr.put("isExplicit", r.optBoolean("explicit", false));
                        tr.put("source", "monochrome");
                        out.put(tr);
                    }
                }
            } catch (Throwable ignored) {}
            putCachedSearch(monoCacheKey, out);
            JSObject ret = new JSObject();
            ret.put("ok", ok && out.length() > 0);
            ret.put("results", out);
            call.resolve(ret);
        });
    }

    private static int parseClockDurationSec(String text) {
        if (text == null || text.trim().isEmpty()) return 0;
        String[] parts = text.trim().split(":");
        int sec = 0;
        for (String p : parts) {
            try {
                sec = sec * 60 + Integer.parseInt(p.replaceAll("[^0-9]", ""));
            } catch (NumberFormatException ignored) {}
        }
        return sec;
    }

    private static String extractYtIdSafe(String... inputs) {
        Pattern pat = Pattern.compile("(?:v=|youtu\\.be/|/shorts/|/embed/|ext-yt-)([a-zA-Z0-9_-]{11})");
        for (String s : inputs) {
            if (s == null || s.isEmpty()) continue;
            String t = s.trim();
            if (t.matches("^[a-zA-Z0-9_-]{11}$")) return t;
            Matcher m = pat.matcher(t);
            if (m.find()) return m.group(1);
        }
        return "";
    }

    private static List<JSObject> parseYtMusicRadioPanel(String rawJson, String fallbackGenre) {
        List<JSObject> out = new ArrayList<>();
        try {
            JSONObject root = new JSONObject(rawJson);
            JSONObject contents = root.optJSONObject("contents");
            JSONObject watchNext = contents != null ? contents.optJSONObject("singleColumnMusicWatchNextResultsRenderer") : null;
            JSONObject tabbed = watchNext != null ? watchNext.optJSONObject("tabbedRenderer") : null;
            JSONObject watchNextTabbed = tabbed != null ? tabbed.optJSONObject("watchNextTabbedResultsRenderer") : null;
            JSONArray tabs = watchNextTabbed != null ? watchNextTabbed.optJSONArray("tabs") : null;
            if (tabs == null || tabs.length() == 0) return out;
            JSONObject tab0 = tabs.optJSONObject(0);
            JSONObject tabRenderer = tab0 != null ? tab0.optJSONObject("tabRenderer") : null;
            JSONObject tabContent = tabRenderer != null ? tabRenderer.optJSONObject("content") : null;
            JSONObject queueRenderer = tabContent != null ? tabContent.optJSONObject("musicQueueRenderer") : null;
            JSONObject qContent = queueRenderer != null ? queueRenderer.optJSONObject("content") : null;
            JSONObject panel = qContent != null ? qContent.optJSONObject("playlistPanelRenderer") : null;
            JSONArray panelItems = panel != null ? panel.optJSONArray("contents") : null;
            if (panelItems == null) return out;

            for (int i = 0; i < panelItems.length(); i++) {
                JSONObject wrapper = panelItems.optJSONObject(i);
                JSONObject item = wrapper != null ? wrapper.optJSONObject("playlistPanelVideoRenderer") : null;
                if (item == null) continue;
                String vid = item.optString("videoId", "").trim();
                if (!vid.matches("^[a-zA-Z0-9_-]{11}$")) continue;

                String title = "";
                JSONObject titleObj = item.optJSONObject("title");
                JSONArray titleRuns = titleObj != null ? titleObj.optJSONArray("runs") : null;
                if (titleRuns != null && titleRuns.length() > 0 && titleRuns.optJSONObject(0) != null) {
                    title = titleRuns.optJSONObject(0).optString("text", "").trim();
                }
                if (title.isEmpty()) continue;

                String artist = "";
                JSONObject byline = item.optJSONObject("longBylineText");
                JSONArray bylineRuns = byline != null ? byline.optJSONArray("runs") : null;
                if (bylineRuns != null && bylineRuns.length() > 0 && bylineRuns.optJSONObject(0) != null) {
                    artist = bylineRuns.optJSONObject(0).optString("text", "").trim();
                }
                if (artist.isEmpty()) artist = "Artist";

                JSONObject lenObj = item.optJSONObject("lengthText");
                int durSec = lenObj != null ? parseClockDurationSec(lenObj.optString("simpleText", "")) : 0;
                if (durSec <= 0) durSec = 180;

                String cover = "";
                JSONObject thumbObj = item.optJSONObject("thumbnail");
                JSONArray thumbs = thumbObj != null ? thumbObj.optJSONArray("thumbnails") : null;
                if (thumbs != null && thumbs.length() > 0) {
                    JSONObject bestThumb = thumbs.optJSONObject(thumbs.length() - 1);
                    if (bestThumb != null) cover = bestThumb.optString("url", "").trim();
                }
                if (cover.isEmpty()) {
                    cover = "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg";
                }

                JSObject tr = new JSObject();
                tr.put("id", "ext-yt-" + vid);
                tr.put("videoId", vid);
                tr.put("title", title);
                tr.put("artistName", artist);
                tr.put("durationSec", durSec);
                tr.put("coverUrl", cover);
                tr.put("pageUrl", "https://www.youtube.com/watch?v=" + vid);
                tr.put("source", "youtube");
                tr.put("provider", "ytmusic-radio");
                if (fallbackGenre != null && !fallbackGenre.isEmpty()) {
                    tr.put("genre", fallbackGenre);
                }
                out.add(tr);
            }
        } catch (Throwable ignored) {}
        return out;
    }

    @PluginMethod
    public void fetchTrackRadioDirect(PluginCall call) {
        final String title = call.getString("title", "").trim();
        final String artist = call.getString("artist", "").trim();
        final String source = call.getString("source", "").trim().toLowerCase(Locale.ROOT);
        final String trackId = call.getString("trackId", "").trim();
        final String pageUrl = call.getString("pageUrl", "").trim();
        final String explicitYtId = call.getString("youtubeId", "").trim();
        final int limit = Math.max(8, Math.min(call.getInt("limit", 40), 80));
        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;

        if (title.isEmpty() && trackId.isEmpty() && pageUrl.isEmpty()) {
            JSObject empty = new JSObject();
            empty.put("ok", false);
            empty.put("inferredGenre", "");
            empty.put("tracks", new JSArray());
            call.resolve(empty);
            return;
        }

        SEARCH_EXECUTOR.execute(() -> {
            final String[] inferredGenreHolder = new String[] { "" };
            final List<JSObject> deezerTracks = Collections.synchronizedList(new ArrayList<>());
            final List<JSObject> ytMusicTracks = Collections.synchronizedList(new ArrayList<>());
            final List<JSObject> scTracks = Collections.synchronizedList(new ArrayList<>());

            List<Future<?>> jobs = new ArrayList<>(3);

            // 1. Deezer Artist Radio + Album Genre discovery (~500ms)
            jobs.add(BRIDGE_EXECUTOR.submit(() -> {
                try {
                    long dzTrackId = 0L;
                    Matcher dzIdM = Pattern.compile("(?:^ext-deezer-|deezer\\.com/track/)(\\d+)").matcher(trackId + " " + pageUrl);
                    if (dzIdM.find()) {
                        dzTrackId = Long.parseLong(dzIdM.group(1));
                    }
                    long dzArtistId = 0L;
                    long dzAlbumId = 0L;
                    if (dzTrackId > 0L) {
                        String rawTrack = getText("https://api.deezer.com/track/" + dzTrackId, WEB_USER_AGENT, null, 1800, 2200);
                        JSONObject tj = new JSONObject(rawTrack);
                        if (tj.optJSONObject("artist") != null) dzArtistId = tj.optJSONObject("artist").optLong("id", 0L);
                        if (tj.optJSONObject("album") != null) dzAlbumId = tj.optJSONObject("album").optLong("id", 0L);
                    } else if (!title.isEmpty()) {
                        String q = (artist + " " + title).trim();
                        String rawSearch = getText(
                            "https://api.deezer.com/search/track?q=" + URLEncoder.encode(q, "UTF-8") + "&limit=8",
                            WEB_USER_AGENT, null, 1800, 2200
                        );
                        JSONArray data = new JSONObject(rawSearch).optJSONArray("data");
                        if (data != null && data.length() > 0) {
                            String normSeedTitle = title.toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}\\s]", " ").replaceAll("\\s+", " ").trim();
                            String normSeedArtist = artist.toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}\\s]", " ").replaceAll("\\s+", " ").trim();
                            String[] artistToks = normSeedArtist.isEmpty() ? new String[0] : normSeedArtist.split(" ");
                            JSONObject bestVerified = null;
                            int bestMatchScore = -1;
                            for (int di = 0; di < data.length(); di++) {
                                JSONObject cand = data.optJSONObject(di);
                                if (cand == null) continue;
                                String cTitle = cand.optString("title", "").toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}\\s]", " ").replaceAll("\\s+", " ").trim();
                                String cArtist = cand.optJSONObject("artist") != null
                                    ? cand.optJSONObject("artist").optString("name", "").toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}\\s]", " ").replaceAll("\\s+", " ").trim()
                                    : "";
                                if (cTitle.isEmpty()) continue;
                                boolean titleHit = !normSeedTitle.isEmpty() && (cTitle.equals(normSeedTitle) || cTitle.contains(normSeedTitle) || normSeedTitle.contains(cTitle));
                                int artistTokenHits = 0;
                                for (String tok : artistToks) {
                                    if (tok.length() >= 2 && cArtist.contains(tok)) artistTokenHits++;
                                }
                                boolean artistHit = normSeedArtist.isEmpty() || artistTokenHits > 0 || cArtist.contains(normSeedArtist) || normSeedArtist.contains(cArtist);
                                // Require artist verification whenever a seed artist is known so wrong-artist homonyms never poison Radio
                                if (!normSeedArtist.isEmpty() && !artistHit) continue;
                                int sc = (cTitle.equals(normSeedTitle) ? 5 : (titleHit ? 3 : 0)) + artistTokenHits * 4 + (cArtist.equals(normSeedArtist) ? 6 : 0);
                                if (sc >= 4 && sc > bestMatchScore) {
                                    bestMatchScore = sc;
                                    bestVerified = cand;
                                }
                            }
                            if (bestVerified != null) {
                                dzTrackId = bestVerified.optLong("id", 0L);
                                if (bestVerified.optJSONObject("artist") != null) dzArtistId = bestVerified.optJSONObject("artist").optLong("id", 0L);
                                if (bestVerified.optJSONObject("album") != null) dzAlbumId = bestVerified.optJSONObject("album").optLong("id", 0L);
                            }
                        }
                    }

                    if (dzAlbumId > 0L) {
                        try {
                            String rawAlb = getText("https://api.deezer.com/album/" + dzAlbumId, WEB_USER_AGENT, null, 1500, 1800);
                            JSONObject alb = new JSONObject(rawAlb);
                            JSONObject genresObj = alb.optJSONObject("genres");
                            JSONArray genreArr = genresObj != null ? genresObj.optJSONArray("data") : null;
                            if (genreArr != null && genreArr.length() > 0 && genreArr.optJSONObject(0) != null) {
                                String gName = genreArr.optJSONObject(0).optString("name", "").trim();
                                if (!gName.isEmpty()) {
                                    inferredGenreHolder[0] = gName;
                                }
                            }
                        } catch (Throwable ignored) {}
                    }

                    if (dzArtistId > 0L) {
                        // Fetch Deezer related-artists graph in parallel for genuine multi-artist same-style diversity
                        try {
                            String rawRelated = getText("https://api.deezer.com/artist/" + dzArtistId + "/related?limit=14", WEB_USER_AGENT, null, 1400, 1800);
                            JSONArray relArr = new JSONObject(rawRelated).optJSONArray("data");
                            if (relArr != null && relArr.length() > 0) {
                                List<Long> relIds = new ArrayList<>();
                                for (int i = 0; i < relArr.length(); i++) {
                                    JSONObject ra = relArr.optJSONObject(i);
                                    if (ra != null) {
                                        long rid = ra.optLong("id", 0L);
                                        if (rid > 0L && rid != dzArtistId) relIds.add(rid);
                                    }
                                }
                                Collections.shuffle(relIds);
                                int maxRel = Math.min(8, relIds.size());
                                List<Future<?>> relJobs = new ArrayList<>(maxRel);
                                for (int ri = 0; ri < maxRel; ri++) {
                                    final long relArtistId = relIds.get(ri);
                                    relJobs.add(BRIDGE_EXECUTOR.submit(() -> {
                                        try {
                                            String rawTop = getText("https://api.deezer.com/artist/" + relArtistId + "/top?limit=4", WEB_USER_AGENT, null, 1300, 1700);
                                            JSONArray topArr = new JSONObject(rawTop).optJSONArray("data");
                                            if (topArr != null && topArr.length() > 0) {
                                                List<Integer> pickIndices = new ArrayList<>();
                                                for (int pi = 0; pi < Math.min(4, topArr.length()); pi++) pickIndices.add(pi);
                                                Collections.shuffle(pickIndices);
                                                int pickCount = Math.min(2, pickIndices.size());
                                                for (int pc = 0; pc < pickCount; pc++) {
                                                    JSONObject r = topArr.optJSONObject(pickIndices.get(pc));
                                                    if (r == null) continue;
                                                    long tid = r.optLong("id", 0L);
                                                    String rTitle = r.optString("title", "").trim();
                                                    if (tid <= 0L || rTitle.isEmpty()) continue;
                                                    JSONObject aObj = r.optJSONObject("artist");
                                                    JSONObject alObj = r.optJSONObject("album");
                                                    String rArtist = aObj != null ? aObj.optString("name", "Artist").trim() : "Artist";
                                                    String rAlbum = alObj != null ? alObj.optString("title", "Deezer").trim() : "Deezer";
                                                    String rCover = alObj != null ? alObj.optString("cover_big", alObj.optString("cover_medium", "")).trim() : "";
                                                    int durSec = Math.max(1, r.optInt("duration", 180));
                                                    JSObject item = new JSObject();
                                                    item.put("id", "ext-deezer-" + tid);
                                                    item.put("title", rTitle);
                                                    item.put("artistName", rArtist);
                                                    item.put("album", rAlbum);
                                                    item.put("durationSec", durSec);
                                                    item.put("coverUrl", rCover);
                                                    item.put("pageUrl", r.optString("link", "https://www.deezer.com/track/" + tid).trim());
                                                    item.put("source", "deezer");
                                                    item.put("provider", "deezer-related");
                                                    deezerTracks.add(item);
                                                }
                                            }
                                        } catch (Throwable ignored) {}
                                    }));
                                }
                                long relDeadline = System.currentTimeMillis() + 1800L;
                                for (Future<?> rf : relJobs) {
                                    long rem = Math.max(50L, relDeadline - System.currentTimeMillis());
                                    try {
                                        rf.get(rem, TimeUnit.MILLISECONDS);
                                    } catch (Throwable ignored) {
                                        rf.cancel(true);
                                    }
                                }
                            }
                        } catch (Throwable ignored) {}

                        String rawRadio = getText("https://api.deezer.com/artist/" + dzArtistId + "/radio?limit=" + limit, WEB_USER_AGENT, null, 2000, 2500);
                        JSONArray radioData = new JSONObject(rawRadio).optJSONArray("data");
                        if (radioData != null) {
                            for (int i = 0; i < radioData.length(); i++) {
                                JSONObject r = radioData.optJSONObject(i);
                                if (r == null) continue;
                                long tid = r.optLong("id", 0L);
                                String rTitle = r.optString("title", "").trim();
                                if (tid <= 0L || rTitle.isEmpty()) continue;
                                JSONObject aObj = r.optJSONObject("artist");
                                JSONObject alObj = r.optJSONObject("album");
                                String rArtist = aObj != null ? aObj.optString("name", "Artist").trim() : "Artist";
                                String rAlbum = alObj != null ? alObj.optString("title", "Deezer").trim() : "Deezer";
                                String rCover = alObj != null ? alObj.optString("cover_big", alObj.optString("cover_medium", "")).trim() : "";
                                int durSec = Math.max(1, r.optInt("duration", 180));
                                JSObject item = new JSObject();
                                item.put("id", "ext-deezer-" + tid);
                                item.put("title", rTitle);
                                item.put("artistName", rArtist);
                                item.put("album", rAlbum);
                                item.put("durationSec", durSec);
                                item.put("coverUrl", rCover);
                                item.put("pageUrl", r.optString("link", "https://www.deezer.com/track/" + tid).trim());
                                item.put("source", "deezer");
                                item.put("provider", "deezer-radio");
                                deezerTracks.add(item);
                            }
                        }
                    }
                } catch (Throwable ignored) {}
            }));

            // 2. YouTube Music Radio (RD + videoId) multi-artist vibe queue (~900ms)
            jobs.add(BRIDGE_EXECUTOR.submit(() -> {
                try {
                    String ytVid = extractYtIdSafe(explicitYtId, trackId, pageUrl);
                    if (ytVid.isEmpty() && !title.isEmpty()) {
                        String q = (artist + " " + title).trim();
                        List<JSONObject> found = executeYouTubeSearchRequest("WEB", "2.20260708.00.00", WEB_USER_AGENT, q, 4);
                        if (found != null && !found.isEmpty()) {
                            ytVid = found.get(0).optString("videoId", "").trim();
                        }
                    }
                    if (!ytVid.isEmpty()) {
                        JSONObject client = new JSONObject();
                        client.put("clientName", "WEB_REMIX");
                        client.put("clientVersion", "1.20260707.12.00");
                        client.put("hl", "en");
                        client.put("gl", "US");
                        JSONObject context = new JSONObject();
                        context.put("client", client);
                        JSONObject payload = new JSONObject();
                        payload.put("context", context);
                        payload.put("videoId", ytVid);
                        payload.put("playlistId", "RD" + ytVid);
                        payload.put("isAudioOnly", true);

                        Map<String, String> headers = new HashMap<>();
                        headers.put("Origin", "https://music.youtube.com");
                        headers.put("Referer", "https://music.youtube.com/watch?v=" + ytVid);
                        headers.put("Content-Type", "application/json");
                        headers.put("X-YouTube-Client-Name", "67");
                        headers.put("X-YouTube-Client-Version", "1.20260707.12.00");

                        String rawNext = postJson(
                            "https://music.youtube.com/youtubei/v1/next?prettyPrint=false",
                            payload,
                            WEB_USER_AGENT,
                            headers,
                            2400,
                            3000
                        );
                        ytMusicTracks.addAll(parseYtMusicRadioPanel(rawNext, ""));
                    }
                } catch (Throwable ignored) {}
            }));

            // 3. SoundCloud Related tracks when SoundCloud track ID is known (~600ms)
            jobs.add(BRIDGE_EXECUTOR.submit(() -> {
                try {
                    if (!"soundcloud".equals(source) && !pageUrl.contains("soundcloud.com")) return;
                    String scNumericId = "";
                    Matcher scIdM = Pattern.compile("^ext-sc-(\\d+)$").matcher(trackId);
                    if (scIdM.find()) {
                        scNumericId = scIdM.group(1);
                    }
                    String clientId = getSoundCloudClientId(appCtx, false);
                    if (clientId == null || clientId.isEmpty()) clientId = FALLBACK_SC_CLIENT_ID;

                    if (scNumericId.isEmpty() && !pageUrl.isEmpty() && pageUrl.contains("soundcloud.com")) {
                        String resolveUrl = "https://api-v2.soundcloud.com/resolve?url="
                            + URLEncoder.encode(pageUrl, "UTF-8")
                            + "&client_id=" + URLEncoder.encode(clientId, "UTF-8");
                        String rawResolved = getText(resolveUrl, WEB_USER_AGENT, null, 1800, 2200);
                        long resolvedId = new JSONObject(rawResolved).optLong("id", 0L);
                        if (resolvedId > 0L) scNumericId = String.valueOf(resolvedId);
                    }
                    if (scNumericId.isEmpty()) return;

                    String relUrl = "https://api-v2.soundcloud.com/tracks/" + scNumericId + "/related?client_id="
                        + URLEncoder.encode(clientId, "UTF-8") + "&limit=" + limit;
                    String rawRel = getText(relUrl, WEB_USER_AGENT, null, 2000, 2500);
                    JSONArray col = new JSONObject(rawRel).optJSONArray("collection");
                    if (col == null) return;
                    for (int i = 0; i < col.length(); i++) {
                        JSONObject tr = col.optJSONObject(i);
                        if (tr == null) continue;
                        if (!tr.optBoolean("streamable", true)) continue;
                        if ("SNIP".equalsIgnoreCase(tr.optString("policy", ""))) continue;
                        long tid = tr.optLong("id", 0L);
                        String rTitle = tr.optString("title", "").trim();
                        String permalink = tr.optString("permalink_url", "").trim();
                        if (tid <= 0L || rTitle.isEmpty() || permalink.isEmpty()) continue;

                        JSONObject media = tr.optJSONObject("media");
                        JSONArray transcodings = media != null ? media.optJSONArray("transcodings") : null;
                        if (transcodings == null || transcodings.length() == 0) continue;

                        String bestTcUrl = "";
                        String bestTcProto = "";
                        String bestTcMime = "audio/mpeg";
                        int bestTcScore = -1;
                        for (int j = 0; j < transcodings.length(); j++) {
                            JSONObject tc = transcodings.optJSONObject(j);
                            if (tc == null || tc.optBoolean("snipped", false)) continue;
                            String tcUrl = tc.optString("url", "").trim();
                            if (tcUrl.isEmpty()) continue;
                            JSONObject fmt = tc.optJSONObject("format");
                            String proto = fmt != null ? fmt.optString("protocol", "") : "";
                            String mime = fmt != null ? fmt.optString("mime_type", "") : "";
                            int s = 0;
                            if ("progressive".equals(proto)) {
                                s = 1000 + (mime.contains("mpeg") || mime.contains("mp4") ? 200 : 100);
                            } else if ("hls".equals(proto)) {
                                s = 500 + (mime.contains("mp4") || mime.contains("aac") ? 200 : 150);
                            }
                            if (s > bestTcScore) {
                                bestTcScore = s;
                                bestTcUrl = tcUrl;
                                bestTcProto = proto;
                                bestTcMime = mime.contains(";") ? mime.substring(0, mime.indexOf(";")).trim() : (mime.isEmpty() ? "audio/mpeg" : mime);
                            }
                        }
                        if (bestTcUrl.isEmpty()) continue;

                        int durSec = Math.max(1, (int) Math.round(tr.optLong("duration", 0L) / 1000.0));
                        trimMapIfOversized(SC_TRANSCODING_HINT_CACHE, 160);
                        SC_TRANSCODING_HINT_CACHE.put(permalink, new ScTranscodingHint(bestTcUrl, bestTcProto, bestTcMime, durSec));

                        JSONObject userObj = tr.optJSONObject("user");
                        String artistName = userObj != null ? userObj.optString("username", "").trim() : "";
                        if (artistName.isEmpty()) artistName = "SoundCloud";
                        String cover = tr.optString("artwork_url", "").trim();
                        if (cover.isEmpty() && userObj != null) cover = userObj.optString("avatar_url", "").trim();
                        if (!cover.isEmpty()) cover = cover.replace("-large.", "-t500x500.");

                        JSObject item = new JSObject();
                        item.put("id", "ext-sc-" + tid);
                        item.put("title", rTitle);
                        item.put("artistName", artistName);
                        item.put("durationSec", durSec);
                        item.put("coverUrl", cover);
                        item.put("pageUrl", permalink);
                        item.put("source", "soundcloud");
                        item.put("provider", "soundcloud-related");
                        String scGenre = tr.optString("genre", "").trim();
                        if (!scGenre.isEmpty()) item.put("genre", scGenre);
                        scTracks.add(item);
                    }
                } catch (Throwable ignored) {}
            }));

            long waitDeadline = System.currentTimeMillis() + 4200L;
            for (Future<?> f : jobs) {
                long rem = Math.max(50L, waitDeadline - System.currentTimeMillis());
                try {
                    f.get(rem, TimeUnit.MILLISECONDS);
                } catch (Throwable ignored) {
                    f.cancel(true);
                }
            }

            // The inferred genre belongs to the seed only. Keep candidate tags independent.
            String genre = inferredGenreHolder[0];
            JSArray combined = new JSArray();
            Set<String> seenKeys = new HashSet<>();
            List<List<JSObject>> buckets = new ArrayList<>();
            if (!ytMusicTracks.isEmpty()) buckets.add(ytMusicTracks);
            if (!deezerTracks.isEmpty()) buckets.add(deezerTracks);
            if (!scTracks.isEmpty()) buckets.add(scTracks);

            int maxLen = 0;
            for (List<JSObject> b : buckets) {
                if (b.size() > maxLen) maxLen = b.size();
            }
            for (int idx = 0; idx < maxLen && combined.length() < limit; idx++) {
                for (List<JSObject> b : buckets) {
                    if (idx >= b.size() || combined.length() >= limit) continue;
                    JSObject item = b.get(idx);
                    String tKey = (item.optString("artistName", "") + "::" + item.optString("title", ""))
                        .toLowerCase(Locale.ROOT)
                        .replaceAll("[^\\p{L}\\p{N}]", "");
                    if (tKey.isEmpty() || !seenKeys.add(tKey)) continue;
                    combined.put(item);
                }
            }

            JSObject ret = new JSObject();
            ret.put("ok", combined.length() > 0 || !genre.isEmpty());
            ret.put("inferredGenre", genre);
            ret.put("tracks", combined);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void searchJioSaavnDirect(PluginCall call) {
        final String query = call.getString("query", "").trim();
        final int limit = Math.max(2, Math.min(call.getInt("limit", 8), 16));
        if (query.length() < 2) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }
        final String sanitizedQuery = query
            .replaceAll("[<>/\\\\|?#:*\"'`~^]+", " ")
            .replaceAll("\\s+", " ")
            .trim();
        final String effectiveQuery = sanitizedQuery.length() >= 2 ? sanitizedQuery : query;
        final int fetchLimit = Math.max(15, Math.min(Math.max(limit, 15), 20));
        final String cacheKey = "saavn::" + effectiveQuery.toLowerCase(Locale.ROOT) + "::" + fetchLimit;
        JSArray cached = getCachedSearch(cacheKey);
        if (cached != null) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("results", cached);
            call.resolve(ret);
            return;
        }

        SEARCH_EXECUTOR.execute(() -> {
            final String[] endpoints;
            try {
                String encQ = URLEncoder.encode(effectiveQuery, "UTF-8");
                endpoints = new String[] {
                    "https://jiosaavn-api-privatecvc2.vercel.app/search/songs?limit=" + fetchLimit + "&query=" + encQ,
                    "https://saavn-api-delta.vercel.app/api/search/songs?limit=" + fetchLimit + "&query=" + encQ,
                    "https://jiosaavn-api-beta.vercel.app/search/songs?limit=" + fetchLimit + "&query=" + encQ,
                };
            } catch (Throwable e) {
                JSObject fail = new JSObject();
                fail.put("ok", false);
                fail.put("results", new JSArray());
                call.resolve(fail);
                return;
            }

            CompletionService<JSArray> ecs = new ExecutorCompletionService<>(BRIDGE_EXECUTOR);
            List<Future<JSArray>> futures = new ArrayList<>(endpoints.length);
            for (final String url : endpoints) {
                futures.add(ecs.submit(() -> {
                    JSArray parsed = new JSArray();
                    try {
                        String raw = getText(url, WEB_USER_AGENT, null, 2200, 2800);
                        JSONObject root = new JSONObject(raw);
                        JSONObject data = root.optJSONObject("data");
                        JSONArray items = data != null ? data.optJSONArray("results") : null;
                        if (items == null) items = root.optJSONArray("results");
                        if (items == null) return parsed;

                        for (int i = 0; i < items.length() && parsed.length() < fetchLimit; i++) {
                            JSONObject r = items.optJSONObject(i);
                            if (r == null) continue;
                            String id = r.optString("id", "").trim();
                            String title = decodeHtmlEntities(r.optString("name", r.optString("title", r.optString("song", ""))));
                            if (id.isEmpty() || title.isEmpty()) continue;

                            String artist = decodeHtmlEntities(r.optString("primaryArtists", ""));
                            if (artist.isEmpty()) {
                                JSONObject artistsObj = r.optJSONObject("artists");
                                JSONArray primaryArr = artistsObj != null ? artistsObj.optJSONArray("primary") : null;
                                if (primaryArr != null && primaryArr.length() > 0) {
                                    StringBuilder ab = new StringBuilder();
                                    for (int j = 0; j < primaryArr.length(); j++) {
                                        JSONObject ao = primaryArr.optJSONObject(j);
                                        String an = ao != null ? decodeHtmlEntities(ao.optString("name", "")) : "";
                                        if (!an.isEmpty()) {
                                            if (ab.length() > 0) ab.append(", ");
                                            ab.append(an);
                                        }
                                    }
                                    artist = ab.toString();
                                }
                            }
                            if (artist.isEmpty()) artist = "Artist";

                            JSONArray dls = r.optJSONArray("downloadUrl");
                            String bestAudio = "";
                            int bestBitrate = -1;
                            if (dls != null) {
                                for (int j = 0; j < dls.length(); j++) {
                                    JSONObject d = dls.optJSONObject(j);
                                    if (d == null) continue;
                                    String u = d.optString("link", d.optString("url", "")).trim();
                                    if (!u.startsWith("https://")) continue;
                                    String qStr = d.optString("quality", "").replaceAll("[^0-9]", "");
                                    int qNum = qStr.isEmpty() ? 160 : Integer.parseInt(qStr);
                                    if (qNum > bestBitrate) {
                                        bestBitrate = qNum;
                                        bestAudio = u;
                                    }
                                }
                            }
                            if (bestAudio.isEmpty()) continue;

                            String cover = "";
                            JSONArray imgs = r.optJSONArray("image");
                            if (imgs != null && imgs.length() > 0) {
                                for (int j = imgs.length() - 1; j >= 0; j--) {
                                    JSONObject im = imgs.optJSONObject(j);
                                    if (im == null) continue;
                                    String iu = im.optString("link", im.optString("url", "")).trim();
                                    if (iu.startsWith("http")) {
                                        cover = iu;
                                        break;
                                    }
                                }
                            }

                            String album = "Direct Studio";
                            JSONObject albObj = r.optJSONObject("album");
                            if (albObj != null) {
                                String an = decodeHtmlEntities(albObj.optString("name", ""));
                                if (!an.isEmpty()) album = an;
                            }

                            int durSec = 180;
                            try {
                                String durRaw = r.optString("duration", "180").replaceAll("[^0-9]", "");
                                if (!durRaw.isEmpty()) durSec = Math.max(1, Integer.parseInt(durRaw));
                            } catch (NumberFormatException ignored) {}

                            JSObject item = new JSObject();
                            item.put("id", "ext-saavn-" + id);
                            item.put("trackId", id);
                            item.put("title", title);
                            item.put("artistName", artist);
                            item.put("album", album);
                            item.put("durationSec", durSec);
                            item.put("coverUrl", cover);
                            item.put("audioUrl", bestAudio);
                            item.put("pageUrl", r.optString("url", bestAudio));
                            item.put("isExplicit", r.optInt("explicitContent", 0) == 1 || r.optBoolean("explicitContent", false));
                            item.put("quality", bestBitrate >= 320 ? "AAC 320kbps" : "AAC " + bestBitrate + "kbps");
                            item.put("source", "direct");
                            parsed.put(item);
                        }
                    } catch (Throwable ignored) {}
                    return parsed;
                }));
            }

            JSArray winner = new JSArray();
            long deadline = System.currentTimeMillis() + 3400L;
            try {
                for (int i = 0; i < futures.size(); i++) {
                    long rem = Math.max(80L, deadline - System.currentTimeMillis());
                    try {
                        Future<JSArray> f = ecs.poll(rem, TimeUnit.MILLISECONDS);
                        if (f == null) break;
                        JSArray res = f.get();
                        if (res != null && res.length() > 0) {
                            winner = res;
                            break;
                        }
                    } catch (Throwable ignored) {}
                }
            } finally {
                for (Future<JSArray> f : futures) {
                    if (!f.isDone()) f.cancel(true);
                }
            }

            if (winner.length() > 0) {
                putCachedSearch(cacheKey, winner);
            }
            JSObject ret = new JSObject();
            ret.put("ok", winner.length() > 0);
            ret.put("results", winner);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void getYouTubeAuthStatus(PluginCall call) {
        boolean signedIn = hasSignedInYouTubeCookie();
        boolean botBlocked = !signedIn && System.currentTimeMillis() < ytAnonBotBlockedUntilMs;
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("signedIn", signedIn);
        ret.put("botBlocked", botBlocked);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearYouTubeSignIn(PluginCall call) {
        clearYouTubeSignInStatic();
        boolean stillSignedIn = hasSignedInYouTubeCookie();
        JSObject ret = new JSObject();
        ret.put("ok", !stillSignedIn);
        ret.put("signedIn", stillSignedIn);
        call.resolve(ret);
    }

    @PluginMethod
    public void openYouTubeSignIn(final PluginCall call) {
        final Activity act = getActivity();
        if (act == null || act.isFinishing()) {
            call.reject("Activity unavailable");
            return;
        }
        act.runOnUiThread(() -> {
            final AtomicBoolean resolvedOnce = new AtomicBoolean(false);
            try {
                final Dialog dialog = new Dialog(act, android.R.style.Theme_DeviceDefault_NoActionBar_Fullscreen);
                if (dialog.getWindow() != null) {
                    dialog.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
                }
                LinearLayout root = new LinearLayout(act);
                root.setOrientation(LinearLayout.VERTICAL);
                root.setBackgroundColor(Color.parseColor("#0F0F12"));

                LinearLayout header = new LinearLayout(act);
                header.setOrientation(LinearLayout.HORIZONTAL);
                header.setGravity(Gravity.CENTER_VERTICAL);
                int pad = Math.round(act.getResources().getDisplayMetrics().density * 12);
                header.setPadding(pad, pad, pad, pad);
                header.setBackgroundColor(Color.parseColor("#18181D"));

                TextView titleView = new TextView(act);
                titleView.setText("YouTube Sign-In");
                titleView.setTextColor(Color.WHITE);
                titleView.setTextSize(16f);
                LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                header.addView(titleView, titleLp);

                int btnSz = Math.round(act.getResources().getDisplayMetrics().density * 38);
                Button refreshBtn = new Button(act);
                refreshBtn.setText("↻");
                refreshBtn.setContentDescription("Reload");
                refreshBtn.setTextColor(Color.WHITE);
                refreshBtn.setBackgroundColor(Color.parseColor("#2A2A32"));
                refreshBtn.setMinWidth(0);
                refreshBtn.setMinimumWidth(0);
                refreshBtn.setPadding(0, 0, 0, 0);
                LinearLayout.LayoutParams refreshLp = new LinearLayout.LayoutParams(btnSz, btnSz);
                refreshLp.setMarginEnd(Math.round(act.getResources().getDisplayMetrics().density * 6));

                Button closeBtn = new Button(act);
                closeBtn.setText("Close");
                closeBtn.setTextColor(Color.WHITE);
                closeBtn.setBackgroundColor(Color.parseColor("#2A2A32"));
                closeBtn.setOnClickListener(v -> dialog.dismiss());

                final WebView wv = new WebView(act);
                refreshBtn.setOnClickListener(v -> wv.reload());
                header.addView(refreshBtn, refreshLp);
                header.addView(closeBtn);
                CookieManager cm = CookieManager.getInstance();
                cm.setAcceptCookie(true);
                cm.setAcceptThirdPartyCookies(wv, true);
                WebSettings ws = wv.getSettings();
                ws.setJavaScriptEnabled(true);
                ws.setDomStorageEnabled(true);
                ws.setAllowFileAccess(false);
                ws.setAllowContentAccess(false);
                ws.setAllowFileAccessFromFileURLs(false);
                ws.setAllowUniversalAccessFromFileURLs(false);
                ws.setSaveFormData(false);
                ws.setGeolocationEnabled(false);
                ws.setMediaPlaybackRequiresUserGesture(true);
                ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                // Preserve real installed Chromium version (matching Sec-CH-UA) while stripping only "; wv"
                String baseUa = ws.getUserAgentString();
                if (baseUa != null && !baseUa.trim().isEmpty()) {
                    ws.setUserAgentString(baseUa.replace("; wv)", ")").replace("; wv;", ";").replace(" wv)", ")"));
                } else {
                    ws.setUserAgentString("Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");
                }

                wv.setWebViewClient(new WebViewClient() {
                    private void checkSignedIn() {
                        if (hasSignedInYouTubeCookie() && resolvedOnce.compareAndSet(false, true)) {
                            try {
                                CookieManager.getInstance().flush();
                            } catch (Throwable ignored) {}
                            ytAnonBotBlockedUntilMs = 0L;
                            webAdaptive403UntilMs = 0L;
                            stealthAttemptedSinceBlock = false;
                            STREAM_CACHE.clear();
                            PROGRESSIVE_CACHE.clear();
                            JSObject ret = new JSObject();
                            ret.put("ok", true);
                            ret.put("signedIn", true);
                            call.resolve(ret);
                            dialog.dismiss();
                        }
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        String u = request != null && request.getUrl() != null ? request.getUrl().toString() : "";
                        if (!u.isEmpty()) {
                            android.net.Uri parsed = android.net.Uri.parse(u);
                            String scheme = parsed.getScheme() != null ? parsed.getScheme().toLowerCase(Locale.ROOT) : "";
                            String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.ROOT) : "";
                            if (!"https".equals(scheme) || !(host.equals("accounts.google.com") || host.endsWith(".google.com") || host.equals("youtube.com") || host.endsWith(".youtube.com") || host.endsWith(".gstatic.com"))) {
                                return true;
                            }
                        }
                        checkSignedIn();
                        return false;
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        checkSignedIn();
                    }
                });

                root.addView(header, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                root.addView(wv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
                dialog.setContentView(root);
                dialog.setOnDismissListener(d -> {
                    try {
                        wv.onPause();
                        wv.stopLoading();
                        wv.loadUrl("about:blank");
                        wv.destroy();
                    } catch (Throwable ignored) {}
                    if (resolvedOnce.compareAndSet(false, true)) {
                        boolean signedIn = hasSignedInYouTubeCookie();
                        if (signedIn) {
                            ytAnonBotBlockedUntilMs = 0L;
                            webAdaptive403UntilMs = 0L;
                            stealthAttemptedSinceBlock = false;
                            STREAM_CACHE.clear();
                            PROGRESSIVE_CACHE.clear();
                        }
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        ret.put("signedIn", signedIn);
                        call.resolve(ret);
                    }
                });
                dialog.show();
                wv.loadUrl("https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F");
            } catch (Throwable ex) {
                if (resolvedOnce.compareAndSet(false, true)) {
                    call.reject("Unable to open YouTube sign-in: " + ex.getMessage());
                }
            }
        });
    }

    public static final class ServiceAudioResolution {
        public final String url;
        public final double durationSec;

        public ServiceAudioResolution(String url, double durationSec) {
            this.url = url != null ? url : "";
            this.durationSec = durationSec > 0.0 ? durationSec : 0.0;
        }
    }

    private static String extractYouTubeVideoIdSafe(String trackId, String pageUrl) {
        String[] candidates = new String[] { pageUrl, trackId };
        Pattern p = Pattern.compile("(?:youtube\\.com/watch\\?(?:.*&)?v=|youtu\\.be/|youtube\\.com/shorts/|music\\.youtube\\.com/watch\\?(?:.*&)?v=|ext-yt-)([a-zA-Z0-9_-]{11})");
        for (String raw : candidates) {
            if (raw == null || raw.trim().isEmpty()) continue;
            String trimmed = raw.trim();
            if (trimmed.matches("^[a-zA-Z0-9_-]{11}$")) {
                return trimmed;
            }
            Matcher m = p.matcher(trimmed);
            if (m.find()) {
                return m.group(1);
            }
        }
        return "";
    }

    public static ServiceAudioResolution resolveQueueAudioForService(
        Context ctx,
        String trackId,
        String pageUrl,
        String source,
        String title,
        String artist,
        boolean forceRefresh
    ) {
        try {
            String safeId = trackId != null ? trackId.trim() : "";
            String safePage = pageUrl != null ? pageUrl.trim() : "";
            String safeSrc = source != null ? source.trim().toLowerCase(Locale.ROOT) : "";

            // 1. Direct YouTube tracks
            String ytVid = extractYouTubeVideoIdSafe(safeId, safePage);
            if (!ytVid.isEmpty()) {
                CachedStream yt = resolveYouTubeInternal(ctx, ytVid, forceRefresh, false, true);
                if (yt != null && yt.url != null && (yt.url.startsWith("https://") || yt.url.startsWith("http://"))) {
                    return new ServiceAudioResolution(yt.url, yt.durationSec);
                }
            }

            // 2. Direct SoundCloud tracks
            if (
                safeSrc.equals("soundcloud")
                || safeId.startsWith("ext-sc-")
                || safePage.contains("soundcloud.com/")
                || safePage.contains("api.soundcloud.com/tracks/")
            ) {
                if (safePage.startsWith("http://") || safePage.startsWith("https://")) {
                    CachedSoundCloudStream sc = resolveSoundCloudInternal(ctx, safePage, forceRefresh);
                    if (sc != null && sc.url != null && (sc.url.startsWith("https://") || sc.url.startsWith("http://"))) {
                        return new ServiceAudioResolution(sc.url, sc.durationSec);
                    }
                }
            }

            // 3. Monochrome lossless tracks
            if (safeId.startsWith("ext-mono-") || safePage.contains("tracks.monochrome.st/track/")) {
                if (safePage.startsWith("https://tracks.monochrome.st/track/") || safePage.startsWith("http://tracks.monochrome.st/track/")) {
                    return new ServiceAudioResolution(safePage, 0.0);
                }
                if (safeId.startsWith("ext-mono-") && safeId.length() > "ext-mono-".length()) {
                    String tid = safeId.substring("ext-mono-".length());
                    return new ServiceAudioResolution("https://tracks.monochrome.st/track/" + URLEncoder.encode(tid, "UTF-8"), 0.0);
                }
            }

            // 4. Mirror lookup for Spotify / Apple Music / Deezer / expired metadata entries
            String cleanTitle = title != null ? title.replaceAll("\\([^)]*\\)|\\[[^\\]]*\\]", " ").replaceAll("\\s+", " ").trim() : "";
            String cleanArtist = artist != null ? artist.trim() : "";
            if (cleanArtist.matches("(?i)^(?:spotify|spotify\\s*artist|artist|youtube|soundcloud|apple\\s*music|deezer)$")) {
                cleanArtist = "";
            }
            String primaryArtist = cleanArtist.contains(",")
                ? cleanArtist.substring(0, cleanArtist.indexOf(',')).trim()
                : cleanArtist;
            String query = (!cleanTitle.isEmpty() && !primaryArtist.isEmpty())
                ? (primaryArtist + " " + cleanTitle)
                : (!cleanTitle.isEmpty() ? cleanTitle : primaryArtist);
            if (query.length() >= 2) {
                // Fast lossless Monochrome search first (strictly requiring artist match + live HTTP probe)
                try {
                    String monoSearchUrl = "https://tracks.monochrome.st/search/tracks?q="
                        + URLEncoder.encode(query, "UTF-8")
                        + "&limit=5";
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Accept", "application/json");
                    String rawMono = getText(monoSearchUrl, WEB_USER_AGENT, headers, 2500, 3200);
                    JSONObject monoJson = new JSONObject(rawMono);
                    JSONArray monoItems = monoJson.optJSONArray("tracks");
                    if (monoItems != null) {
                        for (int i = 0; i < monoItems.length(); i++) {
                            JSONObject r = monoItems.optJSONObject(i);
                            if (r == null || (r.has("playable") && !r.optBoolean("playable", true))) continue;
                            String mId = r.optString("id", "").trim();
                            if (mId.isEmpty()) mId = r.optString("trackId", "").trim();
                            String mTitle = r.optString("title", "").trim();
                            if (mId.isEmpty() || mTitle.isEmpty()) continue;
                            StringBuilder mArtSb = new StringBuilder();
                            JSONArray artistArr = r.optJSONArray("artistNames");
                            if (artistArr != null) {
                                for (int j = 0; j < artistArr.length(); j++) {
                                    String an = artistArr.optString(j, "").trim();
                                    if (!an.isEmpty()) {
                                        if (mArtSb.length() > 0) mArtSb.append(", ");
                                        mArtSb.append(an);
                                    }
                                }
                            }
                            if (!isQueueMirrorCandidateMatch(cleanTitle, primaryArtist, mTitle, mArtSb.toString())) {
                                continue;
                            }
                            long durMs = r.optLong("duration", 0L);
                            String streamUrl = "https://tracks.monochrome.st/track/" + URLEncoder.encode(mId, "UTF-8");
                            if (probePlayableUrl(streamUrl, WEB_USER_AGENT, false)) {
                                return new ServiceAudioResolution(streamUrl, durMs > 0 ? durMs / 1000.0 : 0.0);
                            }
                        }
                    }
                } catch (Throwable ignored) {}

                // YouTube mirror resolution (only verified title+artist candidates, rejecting reactions/remixes)
                List<JSONObject> renderers = executeYouTubeSearchRequest("WEB", "2.20260708.00.00", WEB_USER_AGENT, query, 6);
                if (renderers != null) {
                    for (JSONObject vr : renderers) {
                        if (vr == null) continue;
                        String vid = vr.optString("videoId", "").trim();
                        if (!vid.matches("^[a-zA-Z0-9_-]{11}$")) continue;
                        String cTitle = extractTextField(vr.optJSONObject("title"));
                        String cArtist = extractTextField(vr.optJSONObject("ownerText"));
                        if (cArtist.isEmpty()) cArtist = extractTextField(vr.optJSONObject("longBylineText"));
                        int cDur = parseDurationTextSec(extractTextField(vr.optJSONObject("lengthText")));
                        if (cDur > 0 && (cDur < 35 || cDur > 600)) continue;
                        if (!isQueueMirrorCandidateMatch(cleanTitle, primaryArtist, cTitle, cArtist)) continue;
                        CachedStream yt = resolveYouTubeInternal(ctx, vid, forceRefresh, false, true);
                        if (yt != null && yt.url != null && (yt.url.startsWith("https://") || yt.url.startsWith("http://"))) {
                            return new ServiceAudioResolution(yt.url, yt.durationSec);
                        }
                    }
                }

                // SoundCloud mirror fallback (highly reliable for Persian & Spotify catalog tracks)
                try {
                    String clientId = getSoundCloudClientId(ctx, false);
                    if (clientId == null || clientId.isEmpty()) clientId = getSoundCloudClientId(ctx, true);
                    if (clientId != null && !clientId.isEmpty()) {
                        String scSearchUrl = "https://api-v2.soundcloud.com/search/tracks?q="
                            + URLEncoder.encode(query, "UTF-8")
                            + "&limit=6&client_id="
                            + URLEncoder.encode(clientId, "UTF-8");
                        String rawSc = getText(scSearchUrl, WEB_USER_AGENT, null, 3500, 4500);
                        JSONArray col = new JSONObject(rawSc).optJSONArray("collection");
                        if (col != null) {
                            for (int i = 0; i < col.length(); i++) {
                                JSONObject tr = col.optJSONObject(i);
                                if (tr == null) continue;
                                String cTitle = tr.optString("title", "").trim();
                                String permalink = tr.optString("permalink_url", "").trim();
                                JSONObject uObj = tr.optJSONObject("user");
                                String cArtist = uObj != null ? uObj.optString("username", "").trim() : "";
                                int cDur = (int) Math.round(tr.optLong("duration", 0L) / 1000.0);
                                if (permalink.isEmpty() || (cDur > 0 && (cDur < 35 || cDur > 600))) continue;
                                if (!isQueueMirrorCandidateMatch(cleanTitle, primaryArtist, cTitle, cArtist)) continue;
                                CachedSoundCloudStream sc = resolveSoundCloudInternal(ctx, permalink, forceRefresh);
                                if (sc != null && sc.url != null && (sc.url.startsWith("https://") || sc.url.startsWith("http://"))) {
                                    return new ServiceAudioResolution(sc.url, sc.durationSec);
                                }
                            }
                        }
                    }
                } catch (Throwable ignored) {}

                // Invidious search mirror fallback
                List<JSObject> invList = searchWithInvidiousBridge(query, 5);
                if (invList != null) {
                    for (JSObject it : invList) {
                        if (it == null) continue;
                        String vid = it.optString("videoId", "").trim();
                        if (!vid.matches("^[a-zA-Z0-9_-]{11}$")) continue;
                        String cTitle = it.optString("title", "").trim();
                        String cArtist = it.optString("artistName", "").trim();
                        if (!isQueueMirrorCandidateMatch(cleanTitle, primaryArtist, cTitle, cArtist)) continue;
                        CachedStream yt = resolveYouTubeInternal(ctx, vid, forceRefresh, false, true);
                        if (yt != null && yt.url != null && (yt.url.startsWith("https://") || yt.url.startsWith("http://"))) {
                            return new ServiceAudioResolution(yt.url, yt.durationSec);
                        }
                    }
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static final Pattern QUEUE_MIRROR_NOISE_PATTERN = Pattern.compile(
        "\\b(?:karaoke|reaction|1\\s*hour|10\\s*hours|slowed|reverb|bass\\s*boost(?:ed)?|8d|sped\\s*up|speed\\s*up|nightcore|instrumental|tutorial|teaser|trailer|remix|rmx|mash\\s*-?\\s*up|bootleg|cover|unplugged|live|concert)\\b|ریمیکس|رمیکس|کاور|کارائوکه",
        Pattern.CASE_INSENSITIVE
    );

    private static boolean isQueueMirrorCandidateMatch(
        String targetTitle,
        String targetArtist,
        String candTitle,
        String candArtist
    ) {
        if (candTitle == null || candTitle.trim().isEmpty()) return false;
        String cleanTargetTitle = targetTitle != null ? targetTitle.toLowerCase(Locale.ROOT).trim() : "";
        String cleanCandTitle = candTitle.toLowerCase(Locale.ROOT).trim();
        if (!QUEUE_MIRROR_NOISE_PATTERN.matcher(cleanTargetTitle).find()
            && QUEUE_MIRROR_NOISE_PATTERN.matcher(cleanCandTitle).find()) {
            return false;
        }
        String normCandMeta = (cleanCandTitle + " " + (candArtist != null ? candArtist.toLowerCase(Locale.ROOT) : ""))
            .replaceAll("[^\\p{L}\\p{N}\\s]", " ")
            .replaceAll("\\s+", " ")
            .trim();
        String normTitle = cleanTargetTitle
            .replaceAll("[^\\p{L}\\p{N}\\s]", " ")
            .replaceAll("\\s+", " ")
            .trim();
        if (!normTitle.isEmpty()) {
            String[] tWords = normTitle.split("\\s+");
            int hits = 0;
            int checked = 0;
            for (String w : tWords) {
                if (w.length() < 2) continue;
                checked++;
                if (normCandMeta.contains(w)) hits++;
            }
            if (checked > 0 && hits < Math.max(1, (int) Math.ceil(checked * 0.6))) {
                return false;
            }
        }
        if (targetArtist != null && !targetArtist.trim().isEmpty()) {
            String normArtist = targetArtist.toLowerCase(Locale.ROOT)
                .replaceAll("[^\\p{L}\\p{N}\\s]", " ")
                .replaceAll("\\s+", " ")
                .trim();
            boolean artistHit = false;
            for (String aw : normArtist.split("\\s+")) {
                if (aw.length() >= 3 && normCandMeta.contains(aw)) {
                    artistHit = true;
                    break;
                }
            }
            if (!artistHit) {
                String compactCand = normCandMeta.replaceAll("\\s+", "");
                String compactArtist = normArtist.replaceAll("\\s+", "");
                if (compactArtist.length() < 3 || !compactCand.contains(compactArtist)) {
                    return false;
                }
            }
        }
        return true;
    }

    // -------------------------------------------------------------------------
    // YouTube Music Video 15-second Animated Canvas (lightweight 240p-480p MP4)
    // -------------------------------------------------------------------------

    private static final long YT_CANVAS_CLIP_DURATION_US = 15_000_000L;
    private static final long YT_CANVAS_MAX_OUTPUT_BYTES = 2560L * 1024L;
    private static final long YT_CANVAS_MAX_OUTPUT_BYTES_BALANCED = 5120L * 1024L;
    private static final long YT_CANVAS_MAX_OUTPUT_BYTES_HIGH = 9216L * 1024L;
    private static final long YT_CANVAS_MIN_OUTPUT_BYTES = 16L * 1024L;
    private static final long YT_CANVAS_MAX_WALL_MS = 14_000L;
    private static final long YT_CANVAS_MISS_TTL_MS = 10L * 60L * 1000L;
    private static final long YT_CANVAS_TRANSIENT_COOLDOWN_MS = 20L * 1000L;
    private static final long YT_CANVAS_PROFILE_BOT_COOLDOWN_MS = 60L * 1000L;
    private static final long YT_CANVAS_ADAPTIVE_403_COOLDOWN_MS = 5L * 60L * 1000L;
    private static final String YT_CANVAS_FILE_PREFIX = "ytcanvas_v3_";
    private static final int YT_CANVAS_MAX_FILES = 5;
    private static final long YT_CANVAS_MAX_TOTAL_BYTES = 24L * 1024L * 1024L;

    private static String normalizeYtCanvasQuality(String raw) {
        if (raw == null) return "low";
        String q = raw.trim().toLowerCase(Locale.ROOT);
        if ("high".equals(q)) return "high";
        if ("balanced".equals(q)) return "balanced";
        return "low";
    }

    private static long getYtCanvasMaxOutputBytes(String quality) {
        if ("high".equals(quality)) return YT_CANVAS_MAX_OUTPUT_BYTES_HIGH;
        if ("balanced".equals(quality)) return YT_CANVAS_MAX_OUTPUT_BYTES_BALANCED;
        return YT_CANVAS_MAX_OUTPUT_BYTES;
    }
    private static final int YT_CANVAS_MAX_MAP_ENTRIES = 64;
    private static final int YT_CANVAS_MAX_INDEX_ENTRIES = 32;
    private static final ExecutorService YT_CANVAS_CACHE_EXECUTOR = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "SoundifyYtCanvasCache");
        t.setDaemon(true);
        return t;
    });
    private static final ExecutorService YT_CANVAS_EXECUTOR = Executors.newFixedThreadPool(3, r -> {
        Thread t = new Thread(r, "SoundifyYtCanvasCut");
        t.setDaemon(true);
        return t;
    });
    private static final Map<String, Long> YT_CANVAS_MISS_CACHE = new ConcurrentHashMap<>();
    private static final Map<String, Long> YT_CANVAS_TRANSIENT_CACHE = new ConcurrentHashMap<>();
    private static final Map<String, Long> YT_CANVAS_PROFILE_BOT_COOLDOWN = new ConcurrentHashMap<>();
    private static final Map<String, Long> YT_CANVAS_ADAPTIVE_403_COOLDOWN = new ConcurrentHashMap<>();
    private static final Map<String, Object> INFLIGHT_YT_CANVAS_LOCKS = new ConcurrentHashMap<>();

    private static final Pattern YT_CANVAS_EXPLICIT_MV_PATTERN = Pattern.compile(
        "\\b(?:official\\s+(?:music\\s+)?video|music\\s+video|m/v|mv|clip\\s+officiel|video\\s+oficial|video\\s+ufficiale|resmi\\s+klip)\\b|موزیک\\s*ویدیو|ویدیو\\s*رسمی|کلیپ\\s*رسمی",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern YT_CANVAS_STATIC_AUDIO_PATTERN = Pattern.compile(
        "\\b(?:official\\s+audio|audio\\s+only|only\\s+audio|lyric(?:s)?\\s+video|visualizer|full\\s+album|playlist)\\b|فقط\\s*صوتی|لیریک\\s*ویدیو|تکست\\s*ویدیو",
        Pattern.CASE_INSENSITIVE
    );

    private static final class YtCanvasLoopbackServer {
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

        static synchronized int ensureStarted(File cacheDir) throws IOException {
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
            }, "SoundifyYtCanvasLoopback");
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

        private static void writeSimpleResponse(OutputStream out, String status, long len) throws IOException {
            String hdr = "HTTP/1.1 " + status + "\r\nContent-Length: " + len + "\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
        }
    }

    private static File getYtCanvasCacheDir(Context ctx) {
        File dir = new File(ctx.getCacheDir(), "yt_canvas");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private static void putBoundedYtCanvasTimestamp(Map<String, Long> map, String key, long ts) {
        if (map.size() >= YT_CANVAS_MAX_MAP_ENTRIES) {
            long now = System.currentTimeMillis();
            map.entrySet().removeIf(e -> now - e.getValue() > YT_CANVAS_MISS_TTL_MS);
            if (map.size() >= YT_CANVAS_MAX_MAP_ENTRIES) {
                map.clear();
            }
        }
        map.put(key, ts);
    }

    private static File getYtCanvasClipFile(File cacheDir, String videoId) {
        return getYtCanvasClipFile(cacheDir, videoId, "low");
    }

    private static File getYtCanvasClipFile(File cacheDir, String videoId, String rawQuality) {
        String q = normalizeYtCanvasQuality(rawQuality);
        String qPrefix = "high".equals(q) ? "hi_" : ("balanced".equals(q) ? "bal_" : "");
        return new File(cacheDir, YT_CANVAS_FILE_PREFIX + qPrefix + videoId + ".mp4");
    }

    private static void pruneYtCanvasCacheDir(File dir) {
        // Always clean abandoned .tmp fragments and legacy v1 clips (which stripped B-frames)
        File[] stale = dir.listFiles((d, name) ->
            name.endsWith(".tmp") || (name.startsWith("ytcanvas_") && !name.startsWith(YT_CANVAS_FILE_PREFIX) && name.endsWith(".mp4"))
        );
        if (stale != null) {
            for (File t : stale) {
                if (t.getName().endsWith(".mp4") || System.currentTimeMillis() - t.lastModified() > 60_000L) {
                    //noinspection ResultOfMethodCallIgnored
                    t.delete();
                }
            }
        }
        File[] files = dir.listFiles((d, name) -> name.startsWith(YT_CANVAS_FILE_PREFIX) && name.endsWith(".mp4"));
        if (files == null || files.length == 0) return;
        Arrays.sort(files, Comparator.comparingLong(File::lastModified));
        long totalBytes = 0L;
        for (File f : files) totalBytes += f.length();
        int idx = 0;
        int remaining = files.length;
        while (idx < files.length && (remaining > YT_CANVAS_MAX_FILES || totalBytes > YT_CANVAS_MAX_TOTAL_BYTES)) {
            long sz = files[idx].length();
            if (files[idx].delete()) {
                totalBytes -= sz;
                remaining--;
            }
            idx++;
        }
    }

    private static void pruneOrphanYtCanvasIndex(Context ctx, File cacheDir) {
        if (ctx == null || cacheDir == null) return;
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(YT_CANVAS_INDEX_PREFS, Context.MODE_PRIVATE);
            Map<String, ?> all = prefs.getAll();
            if (all == null || all.isEmpty()) return;
            SharedPreferences.Editor editor = prefs.edit();
            boolean changed = false;
            int kept = 0;
            for (Map.Entry<String, ?> entry : all.entrySet()) {
                Object v = entry.getValue();
                if (!(v instanceof String)) {
                    editor.remove(entry.getKey());
                    changed = true;
                    continue;
                }
                File fLow = getYtCanvasClipFile(cacheDir, (String) v, "low");
                File fBal = getYtCanvasClipFile(cacheDir, (String) v, "balanced");
                File fHigh = getYtCanvasClipFile(cacheDir, (String) v, "high");
                boolean exists = (fLow.exists() && fLow.length() >= YT_CANVAS_MIN_OUTPUT_BYTES)
                    || (fBal.exists() && fBal.length() >= YT_CANVAS_MIN_OUTPUT_BYTES)
                    || (fHigh.exists() && fHigh.length() >= YT_CANVAS_MIN_OUTPUT_BYTES);
                if (!exists || kept >= YT_CANVAS_MAX_INDEX_ENTRIES) {
                    editor.remove(entry.getKey());
                    changed = true;
                } else {
                    kept++;
                }
            }
            if (changed) editor.apply();
        } catch (Throwable ignored) {}
    }

    private static boolean isEligibleYouTubeMusicVideo(JSONObject videoDetails, String hintTitle, String hintArtist) {
        String title = videoDetails != null ? videoDetails.optString("title", hintTitle) : hintTitle;
        String author = videoDetails != null ? videoDetails.optString("author", hintArtist) : hintArtist;
        String mvType = videoDetails != null ? videoDetails.optString("musicVideoType", "") : "";

        String safeTitle = title != null ? title.trim() : "";
        String safeAuthor = author != null ? author.trim() : "";

        if ("MUSIC_VIDEO_TYPE_ATV".equalsIgnoreCase(mvType)) {
            return false;
        }
        boolean explicitMv = YT_CANVAS_EXPLICIT_MV_PATTERN.matcher(safeTitle).find();
        if (!explicitMv && safeAuthor.toLowerCase(Locale.ROOT).endsWith("- topic")) {
            return false;
        }
        if (!explicitMv && YT_CANVAS_STATIC_AUDIO_PATTERN.matcher(safeTitle).find()) {
            return false;
        }
        if ("MUSIC_VIDEO_TYPE_OMV".equalsIgnoreCase(mvType) || explicitMv) {
            return true;
        }
        // Check thumbnail aspect ratio: square 1:1 thumbnails are static album covers, 16:9 are videos
        if (videoDetails != null) {
            JSONObject thumbObj = videoDetails.optJSONObject("thumbnail");
            JSONArray thumbs = thumbObj != null ? thumbObj.optJSONArray("thumbnails") : null;
            if (thumbs != null && thumbs.length() > 0) {
                JSONObject last = thumbs.optJSONObject(thumbs.length() - 1);
                if (last != null) {
                    int w = last.optInt("width", 0);
                    int h = last.optInt("height", 0);
                    if (w > 0 && h > 0) {
                        double ratio = (double) w / (double) h;
                        return ratio >= 1.28;
                    }
                }
            }
        }
        return false;
    }

    private static List<JSONObject> collectOrderedVideoCanvasCandidates(JSONObject streamingData, String rawQuality) {
        List<JSONObject> candidates = new ArrayList<>();
        if (streamingData == null) return candidates;
        String quality = normalizeYtCanvasQuality(rawQuality);

        JSONArray muxed = streamingData.optJSONArray("formats");
        JSONArray adaptive = streamingData.optJSONArray("adaptiveFormats");

        java.util.function.IntConsumer addMuxed = (wanted) -> {
            if (muxed == null) return;
            for (int i = 0; i < muxed.length(); i++) {
                JSONObject fmt = muxed.optJSONObject(i);
                if (fmt != null && fmt.optInt("itag", 0) == wanted) {
                    candidates.add(fmt);
                }
            }
        };
        java.util.function.IntConsumer addAdaptiveAvc = (wanted) -> {
            if (adaptive == null) return;
            for (int i = 0; i < adaptive.length(); i++) {
                JSONObject fmt = adaptive.optJSONObject(i);
                if (fmt == null) continue;
                int itag = fmt.optInt("itag", 0);
                String mime = fmt.optString("mimeType", "").toLowerCase(Locale.ROOT);
                if (itag == wanted && mime.startsWith("video/mp4") && mime.contains("avc1")) {
                    candidates.add(fmt);
                    break;
                }
            }
        };

        if ("high".equals(quality)) {
            // High: 1080p AVC (137) -> 720p AVC (136) -> progressive 720p (22) -> 480p AVC (135) -> progressive 360p (18)
            addAdaptiveAvc.accept(137);
            addAdaptiveAvc.accept(136);
            addMuxed.accept(22);
            addAdaptiveAvc.accept(135);
            addMuxed.accept(18);
        } else if ("balanced".equals(quality)) {
            // Balanced: 720p AVC (136) -> 480p AVC (135) -> progressive 720p (22) -> progressive 360p (18) -> 360p AVC (134)
            addAdaptiveAvc.accept(136);
            addAdaptiveAvc.accept(135);
            addMuxed.accept(22);
            addMuxed.accept(18);
            addAdaptiveAvc.accept(134);
        } else {
            // Low (default): exact existing bandwidth-light order — progressive 360p (18) -> 360/240/480/144 AVC
            addMuxed.accept(18);
            int[] preferredAdaptiveItags = new int[] { 134, 133, 135, 160 };
            for (int wanted : preferredAdaptiveItags) {
                addAdaptiveAvc.accept(wanted);
            }
        }
        return candidates;
    }

    private static String appendGoogleVideoRangeParam(String url, long start, long end) {
        if (url == null || url.isEmpty() || start < 0L || end < start) return url;
        String lower = url.toLowerCase(Locale.ROOT);
        if (!lower.contains("googlevideo.com") || lower.contains("range=")) {
            return url;
        }
        return url + (url.contains("?") ? "&" : "?") + "range=" + start + "-" + end;
    }

    private static byte[] downloadHttpBytes(
        String streamUrl,
        String userAgent,
        String originHost,
        long start,
        long end,
        int maxBytes,
        long deadlineMs,
        AtomicBoolean forbiddenFlag
    ) {
        byte[] data = downloadHttpBytesAttempt(streamUrl, userAgent, originHost, start, end, maxBytes, deadlineMs, true, forbiddenFlag);
        if (data != null || (forbiddenFlag != null && forbiddenFlag.get())) {
            return data;
        }
        // Fallback to standard HTTP Range header if googlevideo query-range fails or returns short bytes.
        if (streamUrl != null && streamUrl.toLowerCase(Locale.ROOT).contains("googlevideo.com")
            && !streamUrl.toLowerCase(Locale.ROOT).contains("range=")) {
            return downloadHttpBytesAttempt(streamUrl, userAgent, originHost, start, end, maxBytes, deadlineMs, false, forbiddenFlag);
        }
        return null;
    }

    private static byte[] downloadHttpBytesAttempt(
        String streamUrl,
        String userAgent,
        String originHost,
        long start,
        long end,
        int maxBytes,
        long deadlineMs,
        boolean preferQueryRange,
        AtomicBoolean forbiddenFlag
    ) {
        if (streamUrl == null || streamUrl.isEmpty() || start < 0L || end < start) return null;
        long expectedLen = end - start + 1L;
        if (expectedLen <= 0L || expectedLen > maxBytes) {
            return null;
        }
        long remMs = deadlineMs - System.currentTimeMillis();
        if (remMs < 800L) {
            return null;
        }
        String reqUrl = preferQueryRange ? appendGoogleVideoRangeParam(streamUrl, start, end) : streamUrl;
        boolean usedQueryRange = !reqUrl.equals(streamUrl);
        HttpURLConnection conn = null;
        try {
            URL url = new URL(reqUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout((int) Math.min(4500L, remMs));
            conn.setReadTimeout((int) Math.min(6000L, remMs));
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", (userAgent != null && !userAgent.isEmpty()) ? userAgent : DEFAULT_IOS_PRODUCER_USER_AGENT);
            if (originHost != null && !originHost.isEmpty()) {
                conn.setRequestProperty("Origin", originHost);
                conn.setRequestProperty("Referer", originHost + "/");
            }
            if (!usedQueryRange) {
                conn.setRequestProperty("Range", "bytes=" + start + "-" + end);
            }
            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK && code != HttpURLConnection.HTTP_PARTIAL) {
                if (code == HttpURLConnection.HTTP_FORBIDDEN && start > 0L && forbiddenFlag != null) {
                    forbiddenFlag.set(true);
                }
                return null;
            }
            long cl = conn.getContentLengthLong();
            if (cl > expectedLen + 4096L) {
                // Server ignored range and started sending the full file.
                return null;
            }
            ByteArrayOutputStream baos = new ByteArrayOutputStream((int) Math.min(expectedLen, 512L * 1024L));
            try (InputStream is = new BufferedInputStream(conn.getInputStream())) {
                byte[] buf = new byte[32 * 1024];
                int n;
                while ((n = is.read(buf)) > 0) {
                    if (System.currentTimeMillis() > deadlineMs) {
                        return null;
                    }
                    if (baos.size() + n > maxBytes) {
                        return null;
                    }
                    baos.write(buf, 0, n);
                }
            }
            byte[] out = baos.toByteArray();
            if (out.length != expectedLen) {
                // Reject truncated/mismatched byte ranges so we never corrupt an MP4 slice.
                Log.w("SoundifyYTCanvas", "range dl size mismatch got=" + out.length + " want=" + expectedLen + " qRange=" + usedQueryRange);
                return null;
            }
            return out;
        } catch (Throwable ex) {
            Log.w("SoundifyYTCanvas", "range dl failed: " + ex.getClass().getSimpleName() + ": " + ex.getMessage());
            return null;
        } finally {
            if (conn != null) {
                disconnectOffMainThread(conn);
            }
        }
    }

    private static long readUint32Be(byte[] buf, int off) {
        return ((buf[off] & 0xFFL) << 24)
            | ((buf[off + 1] & 0xFFL) << 16)
            | ((buf[off + 2] & 0xFFL) << 8)
            | (buf[off + 3] & 0xFFL);
    }

    private static long readUint64Be(byte[] buf, int off) {
        return (readUint32Be(buf, off) << 32) | readUint32Be(buf, off + 4);
    }

    private static long computeYtCanvasTargetStartSec(int effDurSec) {
        if (effDurSec <= 20) {
            return 0L;
        } else if (effDurSec <= 45) {
            return Math.max(0L, (effDurSec - 15L) / 2L);
        } else {
            long startSec = Math.max(15L, Math.round((effDurSec / 2.0) - 7.5));
            long maxSafeStart = Math.max(15L, effDurSec - 25L);
            return Math.min(startSec, maxSafeStart);
        }
    }

    private static boolean downloadDashSidxSliceToFile(
        String streamUrl,
        String userAgent,
        String originHost,
        JSONObject fmt,
        int durationSec,
        long maxOutputBytes,
        File sliceFile,
        long deadlineMs,
        AtomicBoolean forbiddenFlag
    ) {
        if (fmt == null || streamUrl == null || sliceFile == null) return false;
        JSONObject initRange = fmt.optJSONObject("initRange");
        JSONObject indexRange = fmt.optJSONObject("indexRange");
        if (initRange == null || indexRange == null) return false;
        try {
            long initStart = Long.parseLong(initRange.optString("start", "-1"));
            long initEnd = Long.parseLong(initRange.optString("end", "-1"));
            long indexStart = Long.parseLong(indexRange.optString("start", "-1"));
            long indexEnd = Long.parseLong(indexRange.optString("end", "-1"));
            if (initStart != 0L || initEnd <= 16L || indexStart <= initEnd || indexEnd <= indexStart || indexEnd > 256L * 1024L) {
                return false;
            }
            byte[] hdrBuf = downloadHttpBytes(streamUrl, userAgent, originHost, 0L, indexEnd, (int) (indexEnd + 1L), deadlineMs, forbiddenFlag);
            if (hdrBuf == null || hdrBuf.length < indexEnd + 1L) return false;

            int sidxOff = (int) indexStart;
            if (sidxOff + 32 > hdrBuf.length) return false;
            if (hdrBuf[sidxOff + 4] != 's' || hdrBuf[sidxOff + 5] != 'i' || hdrBuf[sidxOff + 6] != 'd' || hdrBuf[sidxOff + 7] != 'x') {
                return false;
            }
            long boxSize = readUint32Be(hdrBuf, sidxOff);
            if (boxSize < 32L || sidxOff + boxSize > hdrBuf.length) return false;
            int version = hdrBuf[sidxOff + 8] & 0xFF;
            int p = sidxOff + 16; // skip size(4), 'sidx'(4), version+flags(4), reference_ID(4)
            long timescale = readUint32Be(hdrBuf, p);
            p += 4;
            if (timescale <= 0L) return false;
            long earliestPts;
            long firstOffset;
            if (version == 0) {
                if (p + 12 > hdrBuf.length) return false;
                earliestPts = readUint32Be(hdrBuf, p);
                p += 4;
                firstOffset = readUint32Be(hdrBuf, p);
                p += 4;
            } else {
                if (p + 20 > hdrBuf.length) return false;
                earliestPts = readUint64Be(hdrBuf, p);
                p += 8;
                firstOffset = readUint64Be(hdrBuf, p);
                p += 8;
            }
            p += 2; // reserved
            int refCount = ((hdrBuf[p] & 0xFF) << 8) | (hdrBuf[p + 1] & 0xFF);
            p += 2;
            if (refCount <= 0 || p + (refCount * 12) > sidxOff + boxSize) return false;

            int effDurSec = durationSec > 0 ? durationSec : 0;
            if (effDurSec <= 0) {
                long approxDurMs = fmt.optLong("approxDurationMs", 0L);
                if (approxDurMs > 0L) effDurSec = (int) (approxDurMs / 1000L);
            }
            long targetStartSec = computeYtCanvasTargetStartSec(effDurSec);
            long curOff = indexStart + boxSize + firstOffset;
            double curTimeSec = (double) earliestPts / (double) timescale;
            long sliceStart = -1L;
            long sliceEnd = -1L;
            double sliceDurSec = 0.0;
            long maxSliceBytes = maxOutputBytes + (2L * 1024L * 1024L);

            for (int i = 0; i < refCount; i++) {
                long w1 = readUint32Be(hdrBuf, p);
                long dur = readUint32Be(hdrBuf, p + 4);
                p += 12; // ref_size(4) + subsegment_duration(4) + sap(4)
                long refSize = w1 & 0x7FFFFFFFL;
                double segDurSec = (double) dur / (double) timescale;
                if (sliceStart < 0L && (curTimeSec + segDurSec > targetStartSec || i == refCount - 1)) {
                    sliceStart = curOff;
                }
                if (sliceStart >= 0L) {
                    long nextEnd = curOff + refSize - 1L;
                    long nextLen = nextEnd - sliceStart + 1L;
                    if (sliceEnd >= sliceStart && nextLen > maxSliceBytes) {
                        break;
                    }
                    sliceEnd = nextEnd;
                    sliceDurSec += segDurSec;
                    if (sliceDurSec >= 15.5) {
                        break;
                    }
                }
                curOff += refSize;
                curTimeSec += segDurSec;
            }

            if (sliceStart < 0L || sliceEnd < sliceStart) return false;
            long sliceLen = sliceEnd - sliceStart + 1L;
            int initLen = (int) (initEnd + 1L);
            if (sliceLen <= 16_384L || sliceLen > maxSliceBytes) return false;

            // Bound each sidx slice cleanly while allowing enough time for HD segments over VPN.
            final long sliceBudgetMs = maxOutputBytes > 6L * 1024L * 1024L ? 11_000L : 9_000L;
            final long sliceDeadlineMs = Math.min(deadlineMs, System.currentTimeMillis() + sliceBudgetMs);
            byte[] segBytes = null;
            if (sliceLen > 1_200_000L) {
                final int chunkCount = sliceLen > 3_500_000L ? 3 : 2;
                final long chunkSize = (sliceLen + chunkCount - 1L) / chunkCount;
                List<Future<byte[]>> futures = new ArrayList<>(chunkCount);
                int[] expectedLens = new int[chunkCount];
                for (int ci = 0; ci < chunkCount; ci++) {
                    final long cStart = sliceStart + (ci * chunkSize);
                    final long cEnd = Math.min(sliceEnd, cStart + chunkSize - 1L);
                    if (cStart > cEnd) break;
                    final int cLen = (int) (cEnd - cStart + 1L);
                    expectedLens[futures.size()] = cLen;
                    futures.add(IO_EXECUTOR.submit(() ->
                        downloadHttpBytes(streamUrl, userAgent, originHost, cStart, cEnd, cLen, sliceDeadlineMs, forbiddenFlag)));
                }
                try {
                    byte[] assembled = new byte[(int) sliceLen];
                    int offset = 0;
                    boolean allOk = true;
                    for (int ci = 0; ci < futures.size(); ci++) {
                        if (forbiddenFlag != null && forbiddenFlag.get()) {
                            allOk = false;
                            break;
                        }
                        long remMs = sliceDeadlineMs - System.currentTimeMillis();
                        if (remMs <= 200L) {
                            allOk = false;
                            break;
                        }
                        byte[] part = futures.get(ci).get(remMs, TimeUnit.MILLISECONDS);
                        if (part == null || part.length != expectedLens[ci]) {
                            allOk = false;
                            break;
                        }
                        System.arraycopy(part, 0, assembled, offset, part.length);
                        offset += part.length;
                    }
                    if (allOk && offset == sliceLen) {
                        segBytes = assembled;
                    }
                } catch (Throwable ignored) {
                    segBytes = null;
                } finally {
                    for (Future<byte[]> f : futures) {
                        f.cancel(true);
                    }
                }
                if (segBytes == null && (forbiddenFlag == null || !forbiddenFlag.get())
                    && sliceDeadlineMs - System.currentTimeMillis() > 1_500L) {
                    byte[] single = downloadHttpBytes(streamUrl, userAgent, originHost, sliceStart, sliceEnd, (int) sliceLen, sliceDeadlineMs, forbiddenFlag);
                    if (single != null && single.length == sliceLen) {
                        segBytes = single;
                    }
                }
            } else {
                byte[] single = downloadHttpBytes(streamUrl, userAgent, originHost, sliceStart, sliceEnd, (int) sliceLen, sliceDeadlineMs, forbiddenFlag);
                if (single != null && single.length == sliceLen) {
                    segBytes = single;
                }
            }
            if (segBytes == null || segBytes.length != sliceLen || segBytes.length <= 16_384) {
                return false;
            }

            try (OutputStream fos = new BufferedOutputStream(new FileOutputStream(sliceFile))) {
                // Write ONLY ftyp + moov (exclude sidx so MPEG4Extractor never reads stale full-file offsets)
                fos.write(hdrBuf, 0, initLen);
                fos.write(segBytes);
                fos.flush();
            }
            return sliceFile.exists() && sliceFile.length() == initLen + sliceLen;
        } catch (Throwable ex) {
            Log.w("SoundifyYTCanvas", "sidx slice failed: " + ex.getClass().getSimpleName() + ": " + ex.getMessage());
            if (sliceFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                sliceFile.delete();
            }
            return false;
        }
    }

    private static boolean extractVideoClipToMp4(
        String streamUrl,
        String userAgent,
        int durationSec,
        File outFile
    ) {
        return extractVideoClipToMp4(streamUrl, userAgent, null, durationSec, outFile, "low", null, System.currentTimeMillis() + YT_CANVAS_MAX_WALL_MS, null);
    }

    private static boolean extractVideoClipToMp4(
        String streamUrl,
        String userAgent,
        int durationSec,
        File outFile,
        String rawQuality
    ) {
        return extractVideoClipToMp4(streamUrl, userAgent, null, durationSec, outFile, rawQuality, null, System.currentTimeMillis() + 20_000L, null);
    }

    private static boolean extractVideoClipToMp4(
        String streamUrl,
        String userAgent,
        String originHost,
        int durationSec,
        File outFile,
        String rawQuality,
        JSONObject fmt,
        long overallDeadlineMs,
        AtomicBoolean forbiddenFlag
    ) {
        final String normQuality = normalizeYtCanvasQuality(rawQuality);
        final long maxOutputBytes = getYtCanvasMaxOutputBytes(normQuality);
        final long baseMaxWallMs = "high".equals(normQuality)
            ? 20_000L
            : ("balanced".equals(normQuality) ? 17_000L : YT_CANVAS_MAX_WALL_MS);
        final long maxWallMs = Math.min(baseMaxWallMs, Math.max(4_000L, overallDeadlineMs - System.currentTimeMillis()));
        final boolean isAdaptiveDash = fmt != null && fmt.optJSONObject("indexRange") != null;
        File tmpSliceFile = new File(outFile.getParentFile(), outFile.getName() + ".slice.mp4");
        if (tmpSliceFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            tmpSliceFile.delete();
        }
        try {
            if (isAdaptiveDash) {
                boolean usedLocalSlice = downloadDashSidxSliceToFile(
                    streamUrl, userAgent, originHost, fmt, durationSec, maxOutputBytes, tmpSliceFile, overallDeadlineMs, forbiddenFlag
                );
                if (!usedLocalSlice) {
                    // Never feed an adaptive DASH URL directly into MediaExtractor.setDataSource — it blocks 40s+ natively.
                    return false;
                }
                return muxVideoClipInternal(tmpSliceFile.getAbsolutePath(), streamUrl, userAgent, durationSec, outFile, maxOutputBytes, maxWallMs);
            }
            return muxVideoClipInternal(null, streamUrl, userAgent, durationSec, outFile, maxOutputBytes, maxWallMs);
        } finally {
            if (tmpSliceFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpSliceFile.delete();
            }
        }
    }

    private static boolean muxVideoClipInternal(
        String localSlicePath,
        String streamUrl,
        String userAgent,
        int durationSec,
        File outFile,
        long maxOutputBytes,
        long maxWallMs
    ) {
        final boolean usedLocalSlice = localSlicePath != null && !localSlicePath.isEmpty();
        File tmpFile = new File(outFile.getParentFile(), outFile.getName() + ".tmp");
        if (tmpFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            tmpFile.delete();
        }
        MediaExtractor extractor = null;
        MediaMuxer muxer = null;
        boolean muxerStarted = false;
        long startedAtMs = System.currentTimeMillis();
        try {
            extractor = new MediaExtractor();
            if (usedLocalSlice) {
                extractor.setDataSource(localSlicePath);
            } else {
                Map<String, String> headers = new HashMap<>();
                headers.put("User-Agent", (userAgent != null && !userAgent.isEmpty()) ? userAgent : DEFAULT_IOS_PRODUCER_USER_AGENT);
                extractor.setDataSource(streamUrl, headers);
            }

            int videoTrackIndex = -1;
            MediaFormat videoFormat = null;
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat trackFmt = extractor.getTrackFormat(i);
                String mime = trackFmt.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("video/")) {
                    videoTrackIndex = i;
                    videoFormat = trackFmt;
                    break;
                }
            }
            if (videoTrackIndex < 0 || videoFormat == null) {
                return false;
            }

            long formatDurUs = videoFormat.containsKey(MediaFormat.KEY_DURATION)
                ? videoFormat.getLong(MediaFormat.KEY_DURATION)
                : (durationSec > 0 ? durationSec * 1_000_000L : 0L);
            int effDurSec = durationSec > 0 ? durationSec : (int) (formatDurUs / 1_000_000L);

            // Center the 15s highlight window right in the middle of the music video
            // to skip intro stories/skits, black logos, and outro credits.
            long startSec = computeYtCanvasTargetStartSec(effDurSec);
            long targetStartUs = startSec * 1_000_000L;
            if (formatDurUs > 0L && targetStartUs + 6_000_000L > formatDurUs) {
                targetStartUs = Math.max(0L, formatDurUs - YT_CANVAS_CLIP_DURATION_US);
            }

            extractor.selectTrack(videoTrackIndex);
            if (!usedLocalSlice && targetStartUs > 0L) {
                extractor.seekTo(targetStartUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            }

            muxer = new MediaMuxer(tmpFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            if (videoFormat.containsKey(MediaFormat.KEY_ROTATION)) {
                muxer.setOrientationHint(videoFormat.getInteger(MediaFormat.KEY_ROTATION));
            }
            int muxTrackIndex = muxer.addTrack(videoFormat);
            muxer.start();
            muxerStarted = true;

            int maxInputSize = videoFormat.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)
                ? Math.max(256 * 1024, Math.min(2 * 1024 * 1024, videoFormat.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE)))
                : 512 * 1024;
            ByteBuffer buffer = ByteBuffer.allocate(maxInputSize);
            MediaCodec.BufferInfo bufferInfo = new MediaCodec.BufferInfo();

            long firstSampleTimeUs = -1L;
            long maxSampleTimeUs = 0L;
            long totalBytesWritten = 0L;
            int sampleCount = 0;
            int droppedFrames = 0;

            while (true) {
                if (System.currentTimeMillis() - startedAtMs > maxWallMs) {
                    break;
                }
                bufferInfo.offset = 0;
                bufferInfo.size = extractor.readSampleData(buffer, 0);
                if (bufferInfo.size < 0) {
                    break;
                }
                long sampleTimeUs = extractor.getSampleTime();
                if (sampleTimeUs < 0L) {
                    break;
                }
                if (firstSampleTimeUs < 0L) {
                    firstSampleTimeUs = sampleTimeUs;
                }
                long relTimeUs = sampleTimeUs - firstSampleTimeUs;
                if (relTimeUs < 0L) {
                    relTimeUs = 0L;
                }
                if (relTimeUs > YT_CANVAS_CLIP_DURATION_US) {
                    break;
                }
                // Preserve H.264 B-frames in decode order so 24/30fps videos never drop to ~12-15fps.
                // MediaMuxer writes ctts composition offsets natively on Android 8+.
                bufferInfo.presentationTimeUs = relTimeUs;
                int sampleFlags = extractor.getSampleFlags();
                int codecFlags = 0;
                if ((sampleFlags & MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
                    codecFlags |= MediaCodec.BUFFER_FLAG_KEY_FRAME;
                }
                bufferInfo.flags = codecFlags;
                try {
                    muxer.writeSampleData(muxTrackIndex, buffer, bufferInfo);
                    if (relTimeUs > maxSampleTimeUs) maxSampleTimeUs = relTimeUs;
                    totalBytesWritten += bufferInfo.size;
                    sampleCount++;
                } catch (IllegalArgumentException bFrameEx) {
                    droppedFrames++;
                }
                if (totalBytesWritten >= maxOutputBytes) {
                    break;
                }
                if (!extractor.advance()) {
                    break;
                }
            }

            if (muxerStarted) {
                try {
                    muxer.stop();
                } catch (Throwable ignored) {
                    muxerStarted = false;
                }
            }
            muxer.release();
            muxer = null;
            extractor.release();
            extractor = null;

            if (sampleCount >= 24 && tmpFile.exists() && tmpFile.length() >= YT_CANVAS_MIN_OUTPUT_BYTES) {
                if (outFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    outFile.delete();
                }
                if (tmpFile.renameTo(outFile)) {
                    double estFps = maxSampleTimeUs > 0L ? (sampleCount * 1_000_000.0) / maxSampleTimeUs : 0.0;
                    Log.i("SoundifyYTCanvas", "cut ok samples=" + sampleCount + " dropped=" + droppedFrames + " fps=" + String.format(Locale.US, "%.1f", estFps) + " bytes=" + outFile.length() + " startSec=" + startSec);
                    return true;
                }
            }
            return false;
        } catch (Throwable ex) {
            Log.w("SoundifyYTCanvas", "cut failed: " + ex.getClass().getSimpleName() + ": " + ex.getMessage());
            return false;
        } finally {
            if (muxer != null) {
                try {
                    if (muxerStarted) muxer.stop();
                } catch (Throwable ignored) {}
                try {
                    muxer.release();
                } catch (Throwable ignored) {}
            }
            if (extractor != null) {
                try {
                    extractor.release();
                } catch (Throwable ignored) {}
            }
            if (tmpFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
            }
        }
    }

    private static boolean probeVideoStreamReachable(String streamUrl, String userAgent) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(streamUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(4200);
            conn.setReadTimeout(4800);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", (userAgent != null && !userAgent.isEmpty()) ? userAgent : DEFAULT_IOS_PRODUCER_USER_AGENT);
            conn.setRequestProperty("Range", "bytes=0-0");
            int code = conn.getResponseCode();
            return code == HttpURLConnection.HTTP_OK || code == HttpURLConnection.HTTP_PARTIAL;
        } catch (Throwable ex) {
            Log.w("SoundifyYTCanvas", "probe failed: " + ex.getClass().getSimpleName() + ": " + ex.getMessage());
            return false;
        } finally {
            if (conn != null) {
                disconnectOffMainThread(conn);
            }
        }
    }

    private static String buildYtCanvasLoopbackUrl(File cacheDir, File outFile) throws IOException {
        int port = YtCanvasLoopbackServer.ensureStarted(cacheDir);
        return "http://127.0.0.1:" + port + "/" + outFile.getName()
            + "?token=" + YtCanvasLoopbackServer.getSessionToken()
            + "&v=" + outFile.lastModified();
    }

    private static String tryServeCachedYtCanvas(Context ctx, String videoId, boolean forceRefresh) {
        return tryServeCachedYtCanvas(ctx, videoId, forceRefresh, "low");
    }

    private static String tryServeCachedYtCanvas(Context ctx, String videoId, boolean forceRefresh, String quality) {
        if (forceRefresh || videoId == null || !videoId.matches("^[a-zA-Z0-9_-]{11}$")) {
            return null;
        }
        File cacheDir = getYtCanvasCacheDir(ctx);
        File outFile = getYtCanvasClipFile(cacheDir, videoId, quality);
        if (outFile.exists() && outFile.length() >= YT_CANVAS_MIN_OUTPUT_BYTES) {
            //noinspection ResultOfMethodCallIgnored
            outFile.setLastModified(System.currentTimeMillis());
            try {
                return buildYtCanvasLoopbackUrl(cacheDir, outFile);
            } catch (Throwable ignored) {
                return null;
            }
        }
        return null;
    }

    private static final class YtCanvasResolveResult {
        final String url;
        final boolean transientFailure;
        final boolean botBlocked;

        YtCanvasResolveResult(String url, boolean transientFailure) {
            this(url, transientFailure, false);
        }

        YtCanvasResolveResult(String url, boolean transientFailure, boolean botBlocked) {
            this.url = url;
            this.transientFailure = transientFailure;
            this.botBlocked = botBlocked;
        }
    }

    private static final String YT_CANVAS_INDEX_PREFS = "soundify_yt_canvas_idx";
    private static final Pattern YT_CANVAS_NOISE_TAIL_PATTERN = Pattern.compile(
        "\\s*(?:[\\(\\[](?:official\\s+(?:music\\s+)?video|music\\s+video|official\\s+audio|lyric(?:s)?\\s+video|visualizer|m/v|mv|hd|4k|prod\\.?[^\\)\\]]*|feat\\.?[^\\)\\]]*|ft\\.?[^\\)\\]]*)[\\)\\]]|\\|\\s*(?:official\\s+(?:music\\s+)?video|music\\s+video|official\\s+track|official\\s+audio|lyric(?:s)?\\s+video|موزیک\\s*ویدیو|ویدیو\\s*رسمی).*)$",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern YT_CANVAS_REJECT_TITLE_PATTERN = Pattern.compile(
        "\\b(?:reaction|review|interview|cover|remix|mashup|slowed|sped\\s*up|karaoke|instrumental|8d|teaser|trailer|behind\\s+the\\s+scenes|live\\s+at|concert|podcast|shorts|lyrics?|audio\\s+only|official\\s+audio)\\b|ری\\s*اکشن|ریمیکس|رمیکس|کاور|فقط\\s*صوتی|لیریک|پادکست|مصاحبه|تیزر",
        Pattern.CASE_INSENSITIVE
    );

    private static String normalizeYtCanvasToken(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        for (int i = 0; i < 3; i++) {
            String stripped = YT_CANVAS_NOISE_TAIL_PATTERN.matcher(s).replaceAll("").trim();
            if (stripped.equals(s)) break;
            s = stripped;
        }
        s = s.toLowerCase(Locale.ROOT)
            .replace('\u064a', '\u06cc')
            .replace('\u0643', '\u06a9')
            .replaceAll("\\b(?:feat|ft|featuring)\\b.*$", "")
            .replaceAll("[^\\p{L}\\p{N}\\s]+", " ")
            .replaceAll("\\s+", " ")
            .trim();
        return s;
    }

    private static String buildYtCanvasMetaKey(String artist, String title) {
        String normArtist = normalizeYtCanvasToken(artist);
        String cleanTitle = title != null ? title.trim() : "";
        int dashIdx = cleanTitle.indexOf(" - ");
        if (dashIdx > 0 && dashIdx < 48) {
            String lhs = normalizeYtCanvasToken(cleanTitle.substring(0, dashIdx));
            if (!normArtist.isEmpty() && (lhs.contains(normArtist) || normArtist.contains(lhs))) {
                cleanTitle = cleanTitle.substring(dashIdx + 3).trim();
            }
        }
        String normTitle = normalizeYtCanvasToken(cleanTitle);
        if (normTitle.isEmpty()) return "";
        return normArtist + "|" + normTitle;
    }

    private static void saveYtCanvasIndex(Context ctx, String videoId, String artist, String title) {
        if (ctx == null || videoId == null || !videoId.matches("^[a-zA-Z0-9_-]{11}$")) return;
        String key = buildYtCanvasMetaKey(artist, title);
        if (key.isEmpty() || key.endsWith("|") || key.startsWith("|")) return;
        try {
            ctx.getSharedPreferences(YT_CANVAS_INDEX_PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(key, videoId)
                .apply();
        } catch (Throwable ignored) {}
    }

    private static String lookupYtCanvasIndex(Context ctx, String artist, String title) {
        if (ctx == null) return null;
        String key = buildYtCanvasMetaKey(artist, title);
        if (key.isEmpty() || key.endsWith("|") || key.startsWith("|")) return null;
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(YT_CANVAS_INDEX_PREFS, Context.MODE_PRIVATE);
            String videoId = prefs.getString(key, null);
            if (videoId == null || !videoId.matches("^[a-zA-Z0-9_-]{11}$")) return null;
            File cacheDir = getYtCanvasCacheDir(ctx);
            File fLow = getYtCanvasClipFile(cacheDir, videoId, "low");
            File fBal = getYtCanvasClipFile(cacheDir, videoId, "balanced");
            File fHigh = getYtCanvasClipFile(cacheDir, videoId, "high");
            boolean exists = (fLow.exists() && fLow.length() >= YT_CANVAS_MIN_OUTPUT_BYTES)
                || (fBal.exists() && fBal.length() >= YT_CANVAS_MIN_OUTPUT_BYTES)
                || (fHigh.exists() && fHigh.length() >= YT_CANVAS_MIN_OUTPUT_BYTES);
            if (exists) {
                return videoId;
            }
            prefs.edit().remove(key).apply();
            return null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static boolean isStrictCanvasSearchMatch(
        String hintArtist,
        String hintTitle,
        String candArtist,
        String candTitle,
        int candDurSec
    ) {
        if (candTitle == null || candTitle.trim().isEmpty()) return false;
        if (candDurSec > 0 && (candDurSec < 60 || candDurSec > 480)) return false;
        if (!YT_CANVAS_EXPLICIT_MV_PATTERN.matcher(candTitle).find()) return false;
        String safeArtist = candArtist != null ? candArtist.trim() : "";
        if (safeArtist.toLowerCase(Locale.ROOT).endsWith("- topic")) return false;

        String normHintTitle = normalizeYtCanvasToken(hintTitle);
        String normHintArtist = normalizeYtCanvasToken(hintArtist);
        if (normHintTitle.isEmpty() || normHintArtist.isEmpty()) return false;

        boolean hintHasReject = YT_CANVAS_REJECT_TITLE_PATTERN.matcher(hintTitle != null ? hintTitle : "").find();
        if (!hintHasReject && YT_CANVAS_REJECT_TITLE_PATTERN.matcher(candTitle).find()) {
            return false;
        }

        String normCandTitle = normalizeYtCanvasToken(candTitle);
        String normCandArtist = normalizeYtCanvasToken(safeArtist);
        String compactHintArtist = normHintArtist.replace(" ", "");
        String compactCandCombined = (normCandArtist + " " + normCandTitle).replace(" ", "");
        String compactCandArtist = normCandArtist.replace(" ", "");
        boolean artistMatches = compactHintArtist.length() < 2
            || compactCandCombined.contains(compactHintArtist)
            || (compactCandArtist.length() >= 4 && compactHintArtist.contains(compactCandArtist));
        if (!artistMatches) {
            return false;
        }

        String[] titleTokens = normHintTitle.split(" ");
        for (String tok : titleTokens) {
            if (tok.isEmpty()) continue;
            if (!normCandTitle.contains(tok)) {
                return false;
            }
        }
        return true;
    }

    private static String findYouTubeMusicVideoIdForCanvas(String title, String artist, int hintDurationSec) {
        String cleanTitle = normalizeYtCanvasToken(title);
        String cleanArtist = normalizeYtCanvasToken(artist);
        if (cleanTitle.isEmpty() || cleanArtist.isEmpty()) return null;
        String query = cleanArtist + " " + cleanTitle + " official music video";
        List<JSONObject> renderers = executeYouTubeSearchRequest("WEB", "2.20260708.00.00", WEB_USER_AGENT, query, 10);
        if (renderers.isEmpty()) {
            renderers = executeYouTubeSearchRequest("MWEB", "2.20260708.00.00", WEB_USER_AGENT, query, 10);
        }
        if (renderers.isEmpty()) return null;
        JSArray results = buildJsArrayFromRenderers(renderers, 10);
        String bestId = null;
        int bestScore = Integer.MAX_VALUE;
        for (int i = 0; i < results.length(); i++) {
            JSONObject item = results.optJSONObject(i);
            if (item == null) continue;
            String candId = item.optString("videoId", "").trim();
            if (!candId.matches("^[a-zA-Z0-9_-]{11}$")) continue;
            String candTitle = item.optString("title", "");
            String candArtist = item.optString("artistName", "");
            int candDur = item.optInt("durationSec", 0);
            if (!isStrictCanvasSearchMatch(artist, title, candArtist, candTitle, candDur)) {
                continue;
            }
            int score = Math.abs(candTitle.length() - (artist.length() + title.length()));
            if (hintDurationSec > 0 && candDur > 0) {
                score += Math.abs(candDur - hintDurationSec);
            }
            if (score < bestScore) {
                bestScore = score;
                bestId = candId;
            }
        }
        return bestId;
    }

    private static final Pattern YT_LYRICS_REJECT_TITLE_PATTERN = Pattern.compile(
        "\\b(?:reaction|review|interview|podcast|karaoke|instrumental|cover|remix|mashup|top\\s*\\d+|mix|teaser|trailer|shorts|behind\\s+the\\s+scenes|8d|slowed|sped\\s*up)\\b|ری\\s*اکشن|ریمیکس|رمیکس|کاور|بی\\s*کلام|بیکلام|پادکست|مصاحبه|تیزر",
        Pattern.CASE_INSENSITIVE
    );

    public static String findYouTubeVideoIdForLyrics(String title, String artist, int hintDurationSec) {
        String cleanTitle = normalizeYtCanvasToken(title);
        String cleanArtist = normalizeYtCanvasToken(artist);
        if (cleanTitle.isEmpty() || cleanArtist.isEmpty()) return null;
        String query = cleanArtist + " " + cleanTitle;
        List<JSONObject> renderers = executeYouTubeSearchRequest("WEB", "2.20260708.00.00", WEB_USER_AGENT, query, 10);
        if (renderers.isEmpty()) {
            renderers = executeYouTubeSearchRequest("MWEB", "2.20260708.05.00", WEB_USER_AGENT, query, 10);
        }
        if (renderers.isEmpty()) return null;
        JSArray results = buildJsArrayFromRenderers(renderers, 10);
        boolean hintHasReject = YT_LYRICS_REJECT_TITLE_PATTERN.matcher(title != null ? title : "").find();
        String compactHintArtist = cleanArtist.replace(" ", "");
        String[] titleTokens = cleanTitle.split(" ");
        String bestId = null;
        int bestScore = Integer.MAX_VALUE;
        for (int i = 0; i < results.length(); i++) {
            JSONObject item = results.optJSONObject(i);
            if (item == null) continue;
            String candId = item.optString("videoId", "").trim();
            if (!candId.matches("^[a-zA-Z0-9_-]{11}$")) continue;
            String candTitle = item.optString("title", "");
            if (candTitle.trim().isEmpty()) continue;
            String candArtist = item.optString("artistName", "");
            int candDur = item.optInt("durationSec", 0);
            if (candDur > 0 && (candDur < 45 || candDur > 540)) continue;
            if (hintDurationSec > 20 && candDur > 20 && Math.abs(candDur - hintDurationSec) > 45) continue;
            if (!hintHasReject && YT_LYRICS_REJECT_TITLE_PATTERN.matcher(candTitle).find()) continue;

            String normCandTitle = normalizeYtCanvasToken(candTitle);
            String normCandArtist = normalizeYtCanvasToken(candArtist);
            String compactCandArtist = normCandArtist.replace(" ", "");
            String compactCandCombined = (normCandArtist + " " + normCandTitle).replace(" ", "");
            boolean artistMatches = compactHintArtist.length() < 2
                || compactCandCombined.contains(compactHintArtist)
                || (compactCandArtist.length() >= 4 && compactHintArtist.contains(compactCandArtist));
            if (!artistMatches) continue;

            boolean allTitleTokensMatch = true;
            for (String tok : titleTokens) {
                if (tok.length() < 2) continue;
                if (!normCandTitle.contains(tok)) {
                    allTitleTokensMatch = false;
                    break;
                }
            }
            if (!allTitleTokensMatch) continue;

            int score = 0;
            if (hintDurationSec > 0 && candDur > 0) {
                score += Math.abs(candDur - hintDurationSec);
            }
            score += Math.abs(candTitle.length() - (artist.length() + title.length())) / 4;
            String lowerTitle = candTitle.toLowerCase(Locale.ROOT);
            if (lowerTitle.contains("official")
                || lowerTitle.contains("visualizer")
                || lowerTitle.contains("audio")
                || lowerTitle.contains("music video")
                || lowerTitle.contains("lyrics")) {
                score -= 25;
            }
            if (candArtist.toLowerCase(Locale.ROOT).endsWith("- topic")) {
                score -= 10;
            }
            if (score < bestScore) {
                bestScore = score;
                bestId = candId;
            }
        }
        return bestId;
    }

    private static YtCanvasResolveResult fetchAndCutYouTubeVideoCanvas(
        Context ctx,
        String videoId,
        String hintTitle,
        String hintArtist,
        int hintDurationSec,
        boolean forceRefresh,
        String rawQuality
    ) {
        if (videoId == null || !videoId.matches("^[a-zA-Z0-9_-]{11}$")) {
            return new YtCanvasResolveResult(null, false);
        }
        final String quality = normalizeYtCanvasQuality(rawQuality);
        final String stateKey = videoId + ":" + quality;
        File cacheDir = getYtCanvasCacheDir(ctx);
        File outFile = getYtCanvasClipFile(cacheDir, videoId, quality);
        if (forceRefresh) {
            if (outFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                outFile.delete();
            }
            YT_CANVAS_MISS_CACHE.remove(stateKey);
            YT_CANVAS_TRANSIENT_CACHE.remove(stateKey);
        } else if (outFile.exists() && outFile.length() >= YT_CANVAS_MIN_OUTPUT_BYTES) {
            //noinspection ResultOfMethodCallIgnored
            outFile.setLastModified(System.currentTimeMillis());
            try {
                return new YtCanvasResolveResult(buildYtCanvasLoopbackUrl(cacheDir, outFile), false);
            } catch (Throwable ignored) {
                return new YtCanvasResolveResult(null, true);
            }
        }

        long now = System.currentTimeMillis();
        Long missAt = YT_CANVAS_MISS_CACHE.get(stateKey);
        if (missAt != null && now - missAt < YT_CANVAS_MISS_TTL_MS) {
            return new YtCanvasResolveResult(null, false);
        }
        Long transientAt = YT_CANVAS_TRANSIENT_CACHE.get(stateKey);
        if (transientAt != null && now - transientAt < YT_CANVAS_TRANSIENT_COOLDOWN_MS) {
            return new YtCanvasResolveResult(null, true);
        }

        Object lock = INFLIGHT_YT_CANVAS_LOCKS.computeIfAbsent(stateKey, k -> new Object());
        synchronized (lock) {
            try {
                if (!forceRefresh && outFile.exists() && outFile.length() >= YT_CANVAS_MIN_OUTPUT_BYTES) {
                    try {
                        return new YtCanvasResolveResult(buildYtCanvasLoopbackUrl(cacheDir, outFile), false);
                    } catch (Throwable ignored) {
                        return new YtCanvasResolveResult(null, true);
                    }
                }

                String visitorData = getYouTubeVisitorData(ctx, false);
                if (visitorData == null) visitorData = "";

                List<InnerTubeClientProfile> eligibleProfiles = new ArrayList<>();
                for (InnerTubeClientProfile profile : PLAYER_PROFILES) {
                    if (!"IOS_PRODUCER".equals(profile.clientName)
                        && !"VISIONOS".equals(profile.clientName)
                        && !"IOS".equals(profile.clientName)
                        && !"ANDROID_VR".equals(profile.clientName)
                        && !"ANDROID".equals(profile.clientName)
                        && !"TVHTML5".equals(profile.clientName)
                        && !"TVHTML5_SIMPLY".equals(profile.clientName)
                        && !"WEB_EMBEDDED_PLAYER".equals(profile.clientName)
                        && !"WEB_REMIX".equals(profile.clientName)
                        && !"MWEB".equals(profile.clientName)) {
                        continue;
                    }
                    eligibleProfiles.add(profile);
                }

                long checkNow = System.currentTimeMillis();
                final boolean signedInNow = hasSignedInYouTubeCookie();
                List<InnerTubeClientProfile> orderedProfiles = new ArrayList<>();
                // When the user is signed in, prioritize cookie-authenticated web clients first so we don't waste 2-3s
                // hitting anonymous native profiles that return LOGIN_REQUIRED on VPN IPs.
                if (signedInNow) {
                    for (InnerTubeClientProfile profile : eligibleProfiles) {
                        if ("WEB_REMIX".equals(profile.clientName) || "MWEB".equals(profile.clientName)) {
                            orderedProfiles.add(profile);
                        }
                    }
                }
                for (InnerTubeClientProfile profile : eligibleProfiles) {
                    if (orderedProfiles.contains(profile)) continue;
                    Long botUntil = YT_CANVAS_PROFILE_BOT_COOLDOWN.get(profile.clientName);
                    boolean skipAnonCooldown = signedInNow && ("ANDROID".equals(profile.clientName) || "IOS".equals(profile.clientName));
                    if (skipAnonCooldown || botUntil == null || checkNow - botUntil >= YT_CANVAS_PROFILE_BOT_COOLDOWN_MS) {
                        orderedProfiles.add(profile);
                    }
                }
                if (orderedProfiles.isEmpty()) {
                    orderedProfiles.addAll(eligibleProfiles);
                }

                final long overallDeadlineMs = System.currentTimeMillis() + 28_000L;
                boolean sawTransientFailure = false;
                boolean sawBotCheck = false;
                for (InnerTubeClientProfile profile : orderedProfiles) {
                    if (System.currentTimeMillis() >= overallDeadlineMs) {
                        sawTransientFailure = true;
                        break;
                    }
                    try {
                        String effectiveUa = isWebClientProfile(profile.clientName)
                            ? YouTubeBotGuardEngine.getWebViewUserAgent()
                            : profile.userAgent;
                        JSONObject client = new JSONObject();
                        client.put("clientName", profile.clientName);
                        client.put("clientVersion", profile.clientVersion);
                        client.put("userAgent", effectiveUa);
                        client.put("hl", "en");
                        client.put("gl", "US");
                        if (!visitorData.isEmpty()) client.put("visitorData", visitorData);
                        if (profile.deviceMake != null) client.put("deviceMake", profile.deviceMake);
                        if (profile.deviceModel != null) client.put("deviceModel", profile.deviceModel);
                        if (profile.osName != null) client.put("osName", profile.osName);
                        if (profile.osVersion != null) client.put("osVersion", profile.osVersion);
                        if (profile.androidSdkVersion != null && !profile.androidSdkVersion.isEmpty()) {
                            client.put("androidSdkVersion", Integer.parseInt(profile.androidSdkVersion));
                        }

                        JSONObject context = new JSONObject();
                        context.put("client", client);
                        if ("TVHTML5_SIMPLY".equals(profile.clientName) || "WEB_EMBEDDED_PLAYER".equals(profile.clientName)) {
                            JSONObject thirdParty = new JSONObject();
                            thirdParty.put("embedUrl", "https://www.youtube.com/watch?v=" + videoId);
                            context.put("thirdParty", thirdParty);
                        }
                        JSONObject body = new JSONObject();
                        body.put("context", context);
                        body.put("videoId", videoId);
                        body.put("cpn", generateRandomAlphaNum(16));
                        body.put("contentCheckOk", true);
                        body.put("racyCheckOk", true);

                        if (profile.useSts) {
                            JSONObject cpc = new JSONObject();
                            cpc.put("signatureTimestamp", YouTubeBotGuardEngine.getCachedSts());
                            cpc.put("html5Preference", "HTML5_PREF_WANTS");
                            JSONObject pc = new JSONObject();
                            pc.put("contentPlaybackContext", cpc);
                            body.put("playbackContext", pc);
                        }
                        if (profile.usePoToken) {
                            String contentPot = YouTubeBotGuardEngine.mintPoTokenIfWarm(ctx, videoId);
                            String sessionPot = (contentPot != null && !contentPot.isEmpty())
                                ? contentPot
                                : YouTubeBotGuardEngine.mintPoTokenIfWarm(ctx, visitorData);
                            if ((sessionPot == null || sessionPot.isEmpty()) && !"low".equals(quality)) {
                                String minted = !visitorData.isEmpty()
                                    ? YouTubeBotGuardEngine.mintPoToken(ctx, visitorData)
                                    : "";
                                if (minted == null || minted.isEmpty()) {
                                    minted = YouTubeBotGuardEngine.mintPoToken(ctx, videoId);
                                }
                                sessionPot = minted;
                            }
                            if (sessionPot != null && !sessionPot.isEmpty()) {
                                JSONObject sid = new JSONObject();
                                sid.put("poToken", sessionPot);
                                body.put("serviceIntegrityDimensions", sid);
                            }
                        }

                        Map<String, String> headers = new HashMap<>();
                        headers.put("X-YouTube-Client-Name", profile.clientNameId);
                        headers.put("X-YouTube-Client-Version", profile.clientVersion);
                        if (!profile.useNativeCleanHeaders) {
                            headers.put("Origin", profile.apiHost);
                            headers.put("Referer", profile.apiHost + "/watch?v=" + videoId);
                            headers.put("Cookie", YouTubeBotGuardEngine.getCookieForUrl(profile.apiHost + "/"));
                            attachYouTubeCookieAuth(headers, profile.apiHost);
                        } else if (signedInNow && ("ANDROID".equals(profile.clientName) || "IOS".equals(profile.clientName))) {
                            attachYouTubeCookieAuth(headers, "https://www.youtube.com");
                        }
                        if (!visitorData.isEmpty()) headers.put("X-Goog-Visitor-Id", visitorData);

                        String reqUrl = profile.apiHost
                            + "/youtubei/v1/player?prettyPrint=false&t="
                            + generateRandomAlphaNum(12)
                            + "&id=" + URLEncoder.encode(videoId, "UTF-8");
                        int reqConnTimeout = 4000;
                        int reqReadTimeout = 5500;
                        String raw = postJson(reqUrl, body, effectiveUa, headers, reqConnTimeout, reqReadTimeout);
                        JSONObject json = new JSONObject(raw);
                        JSONObject playability = json.optJSONObject("playabilityStatus");
                        String status = playability != null ? playability.optString("status", "") : "";
                        String reason = playability != null ? playability.optString("reason", "") : "";
                        if (!status.isEmpty() && !"OK".equalsIgnoreCase(status)) {
                            sawTransientFailure = true;
                            String lowerReason = reason != null ? reason.toLowerCase(Locale.ROOT) : "";
                            if ("LOGIN_REQUIRED".equalsIgnoreCase(status)
                                || lowerReason.contains("not a bot")
                                || lowerReason.contains("sign in")) {
                                sawBotCheck = true;
                                YT_CANVAS_PROFILE_BOT_COOLDOWN.put(profile.clientName, System.currentTimeMillis());
                            }
                            Log.w("SoundifyYTCanvas", "profile=" + profile.clientName + " status=" + status + " reason=" + reason);
                            continue;
                        }
                        YT_CANVAS_PROFILE_BOT_COOLDOWN.remove(profile.clientName);

                        JSONObject videoDetails = json.optJSONObject("videoDetails");
                        if (!isEligibleYouTubeMusicVideo(videoDetails, hintTitle, hintArtist)) {
                            Log.i("SoundifyYTCanvas", "skip non-MV videoId=" + videoId + " profile=" + profile.clientName);
                            YT_CANVAS_MISS_CACHE.put(stateKey, System.currentTimeMillis());
                            YT_CANVAS_TRANSIENT_CACHE.remove(stateKey);
                            return new YtCanvasResolveResult(null, false);
                        }
                        String mvAuthor = videoDetails != null ? videoDetails.optString("author", hintArtist) : hintArtist;
                        String mvTitle = videoDetails != null ? videoDetails.optString("title", hintTitle) : hintTitle;
                        int durSec = videoDetails != null ? videoDetails.optInt("lengthSeconds", hintDurationSec) : hintDurationSec;

                        JSONObject streamingData = json.optJSONObject("streamingData");
                        List<JSONObject> videoCands = collectOrderedVideoCanvasCandidates(streamingData, quality);
                        Log.i("SoundifyYTCanvas", "profile=" + profile.clientName + " ok q=" + quality + " cands=" + videoCands.size() + " dur=" + durSec);
                        Long adaptive403At = YT_CANVAS_ADAPTIVE_403_COOLDOWN.get(profile.clientName);
                        boolean adaptiveForbiddenOnProfile = adaptive403At != null
                            && (System.currentTimeMillis() - adaptive403At < YT_CANVAS_ADAPTIVE_403_COOLDOWN_MS);
                        for (JSONObject fmt : videoCands) {
                            if (System.currentTimeMillis() >= overallDeadlineMs) {
                                sawTransientFailure = true;
                                break;
                            }
                            boolean fmtIsAdaptiveDash = fmt.optJSONObject("indexRange") != null;
                            if (adaptiveForbiddenOnProfile && fmtIsAdaptiveDash) {
                                // Skip remaining PO-gated adaptive formats on this profile after a 403 media-byte rejection.
                                continue;
                            }
                            String rawUrl = fmt.optString("url", "").trim();
                            String sigCipher = fmt.optString("signatureCipher", fmt.optString("cipher", "")).trim();
                            // Always solve sigCipher and n-throttle challenges (matches audio path; solveStreamUrl returns immediately if neither is present).
                            boolean needsSolve = !sigCipher.isEmpty() || rawUrl.contains("n=");
                            if (needsSolve && !YouTubeBotGuardEngine.isPlayerSolverReady()) {
                                YouTubeBotGuardEngine.ensurePlayerJsUrlFromIframeApi();
                            }
                            String videoUrl = needsSolve
                                ? YouTubeBotGuardEngine.solveStreamUrl(ctx, rawUrl, sigCipher)
                                : rawUrl;
                            if (videoUrl == null || !videoUrl.startsWith("http")) {
                                continue;
                            }
                            int itag = fmt.optInt("itag", 0);
                            if (profile.usePoToken && itag != 18 && itag != 22 && videoUrl.contains("googlevideo.com") && !videoUrl.contains("pot=")) {
                                String pot = !visitorData.isEmpty() ? YouTubeBotGuardEngine.mintPoTokenIfWarm(ctx, visitorData) : "";
                                if (pot == null || pot.isEmpty()) pot = YouTubeBotGuardEngine.mintPoTokenIfWarm(ctx, videoId);
                                if (pot != null && !pot.isEmpty()) {
                                    videoUrl += (videoUrl.contains("?") ? "&" : "?") + "pot=" + URLEncoder.encode(pot, "UTF-8");
                                }
                            }
                            if (!probeVideoStreamReachable(videoUrl, effectiveUa)) {
                                sawTransientFailure = true;
                                Log.w("SoundifyYTCanvas", "skip unreachable profile=" + profile.clientName + " itag=" + itag);
                                continue;
                            }
                            Log.i("SoundifyYTCanvas", "trying cut profile=" + profile.clientName + " itag=" + itag + " q=" + quality);
                            String originHost = !profile.useNativeCleanHeaders ? profile.apiHost : null;
                            AtomicBoolean forbiddenFlag = new AtomicBoolean(false);
                            if (extractVideoClipToMp4(videoUrl, effectiveUa, originHost, durSec, outFile, quality, fmt, overallDeadlineMs, forbiddenFlag)) {
                                pruneYtCanvasCacheDir(cacheDir);
                                pruneOrphanYtCanvasIndex(ctx, cacheDir);
                                saveYtCanvasIndex(ctx, videoId, hintArtist, hintTitle);
                                saveYtCanvasIndex(ctx, videoId, mvAuthor, mvTitle);
                                String localUrl = buildYtCanvasLoopbackUrl(cacheDir, outFile);
                                YT_CANVAS_MISS_CACHE.remove(stateKey);
                                YT_CANVAS_TRANSIENT_CACHE.remove(stateKey);
                                return new YtCanvasResolveResult(localUrl, false);
                            }
                            if (forbiddenFlag.get() && fmtIsAdaptiveDash) {
                                adaptiveForbiddenOnProfile = true;
                                YT_CANVAS_ADAPTIVE_403_COOLDOWN.put(profile.clientName, System.currentTimeMillis());
                            }
                            sawTransientFailure = true;
                        }
                    } catch (Throwable ex) {
                        sawTransientFailure = true;
                        Log.w("SoundifyYTCanvas", "profile=" + profile.clientName + " err=" + ex.getClass().getSimpleName() + ": " + ex.getMessage());
                    }
                }
                if (sawTransientFailure) {
                    putBoundedYtCanvasTimestamp(YT_CANVAS_TRANSIENT_CACHE, stateKey, System.currentTimeMillis());
                } else {
                    putBoundedYtCanvasTimestamp(YT_CANVAS_MISS_CACHE, stateKey, System.currentTimeMillis());
                }
                return new YtCanvasResolveResult(null, sawTransientFailure, sawBotCheck);
            } finally {
                INFLIGHT_YT_CANVAS_LOCKS.remove(stateKey);
            }
        }
    }

    @PluginMethod
    public void clearCanvasNegativeCache(PluginCall call) {
        YT_CANVAS_MISS_CACHE.clear();
        YT_CANVAS_TRANSIENT_CACHE.clear();
        YT_CANVAS_PROFILE_BOT_COOLDOWN.clear();
        YT_CANVAS_ADAPTIVE_403_COOLDOWN.clear();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void resolveVideoCanvas(PluginCall call) {
        final String requestedVideoId = call.getString("videoId", "").trim();
        final String title = call.getString("title", "").trim();
        final String artist = call.getString("artist", "").trim();
        final int durationSec = call.getInt("durationSec", 0);
        final String quality = normalizeYtCanvasQuality(call.getString("quality", "low"));
        final boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh", false));
        final boolean cacheOnly = Boolean.TRUE.equals(call.getBoolean("cacheOnly", false));

        final boolean hasDirectId = requestedVideoId.matches("^[a-zA-Z0-9_-]{11}$");
        if (!hasDirectId && (title.isEmpty() || artist.isEmpty())) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("found", false);
            ret.put("transient", false);
            call.resolve(ret);
            return;
        }

        final Context appCtx = getContext().getApplicationContext();
        YT_CANVAS_CACHE_EXECUTOR.execute(() -> {
            String cachedVideoId = hasDirectId ? requestedVideoId : lookupYtCanvasIndex(appCtx, artist, title);
            if (cachedVideoId != null) {
                String cachedUrl = tryServeCachedYtCanvas(appCtx, cachedVideoId, forceRefresh, quality);
                if (cachedUrl != null && !cachedUrl.isEmpty()) {
                    if (hasDirectId) {
                        saveYtCanvasIndex(appCtx, cachedVideoId, artist, title);
                    }
                    Log.i("SoundifyYTCanvas", "cache hit videoId=" + cachedVideoId + (hasDirectId ? "" : " (idx)") + (cacheOnly ? " (fast)" : ""));
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("found", true);
                    ret.put("url", cachedUrl);
                    ret.put("source", "youtube-mv");
                    ret.put("cached", true);
                    call.resolve(ret);
                    return;
                }
            }
            if (cacheOnly) {
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("found", false);
                ret.put("cacheMiss", true);
                call.resolve(ret);
                return;
            }
            final String knownVideoId = cachedVideoId != null && cachedVideoId.matches("^[a-zA-Z0-9_-]{11}$")
                ? cachedVideoId
                : "";
            YT_CANVAS_EXECUTOR.execute(() -> {
                String targetVideoId = hasDirectId ? requestedVideoId : knownVideoId;
                if (!hasDirectId && targetVideoId.isEmpty()) {
                    String metaKey = "q:" + buildYtCanvasMetaKey(artist, title);
                    long now = System.currentTimeMillis();
                    Long missAt = YT_CANVAS_MISS_CACHE.get(metaKey);
                    if (!forceRefresh && missAt != null && now - missAt < YT_CANVAS_MISS_TTL_MS) {
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        ret.put("found", false);
                        ret.put("transient", false);
                        call.resolve(ret);
                        return;
                    }
                    Long trAt = YT_CANVAS_TRANSIENT_CACHE.get(metaKey);
                    if (!forceRefresh && trAt != null && now - trAt < YT_CANVAS_TRANSIENT_COOLDOWN_MS) {
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        ret.put("found", false);
                        ret.put("transient", true);
                        call.resolve(ret);
                        return;
                    }
                    try {
                        targetVideoId = findYouTubeMusicVideoIdForCanvas(title, artist, durationSec);
                    } catch (Throwable ex) {
                        Log.w("SoundifyYTCanvas", "search mv failed: " + ex.getMessage());
                        putBoundedYtCanvasTimestamp(YT_CANVAS_TRANSIENT_CACHE, metaKey, System.currentTimeMillis());
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        ret.put("found", false);
                        ret.put("transient", true);
                        call.resolve(ret);
                        return;
                    }
                    if (targetVideoId == null || !targetVideoId.matches("^[a-zA-Z0-9_-]{11}$")) {
                        Log.i("SoundifyYTCanvas", "search mv miss for=" + artist + " - " + title);
                        putBoundedYtCanvasTimestamp(YT_CANVAS_MISS_CACHE, metaKey, System.currentTimeMillis());
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        ret.put("found", false);
                        ret.put("transient", false);
                        call.resolve(ret);
                        return;
                    }
                    Log.i("SoundifyYTCanvas", "search mv hit videoId=" + targetVideoId + " for=" + artist + " - " + title);
                    saveYtCanvasIndex(appCtx, targetVideoId, artist, title);
                    String alreadyCachedUrl = tryServeCachedYtCanvas(appCtx, targetVideoId, forceRefresh, quality);
                    if (alreadyCachedUrl != null && !alreadyCachedUrl.isEmpty()) {
                        Log.i("SoundifyYTCanvas", "cache hit after search videoId=" + targetVideoId);
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        ret.put("found", true);
                        ret.put("url", alreadyCachedUrl);
                        ret.put("source", "youtube-mv");
                        ret.put("cached", true);
                        call.resolve(ret);
                        return;
                    }
                }
                YtCanvasResolveResult result = fetchAndCutYouTubeVideoCanvas(appCtx, targetVideoId, title, artist, durationSec, forceRefresh, quality);
                if ((result.url == null || result.url.isEmpty()) && !"low".equals(quality)) {
                    String lowCached = tryServeCachedYtCanvas(appCtx, targetVideoId, false, "low");
                    if (lowCached != null && !lowCached.isEmpty()) {
                        saveYtCanvasIndex(appCtx, targetVideoId, artist, title);
                        JSObject fallbackRet = new JSObject();
                        fallbackRet.put("ok", true);
                        fallbackRet.put("found", true);
                        fallbackRet.put("url", lowCached);
                        fallbackRet.put("source", "youtube-mv");
                        fallbackRet.put("cached", true);
                        call.resolve(fallbackRet);
                        return;
                    }
                    if (!result.botBlocked) {
                        result = fetchAndCutYouTubeVideoCanvas(appCtx, targetVideoId, title, artist, durationSec, false, "low");
                    }
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                if (result.url != null && !result.url.isEmpty()) {
                    saveYtCanvasIndex(appCtx, targetVideoId, artist, title);
                    ret.put("found", true);
                    ret.put("url", result.url);
                    ret.put("source", "youtube-mv");
                } else {
                    ret.put("found", false);
                    ret.put("transient", result.transientFailure);
                }
                call.resolve(ret);
            });
        });
    }
}
