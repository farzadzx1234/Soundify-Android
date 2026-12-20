package com.soundify.app.media;

import android.annotation.SuppressLint;
import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Self-contained on-device Chromium BotGuard poToken minter & stealth media interceptor.
 *
 * Uses the device's real Chromium WebView engine + V8 BotGuard VM to mint authentic Proof-of-Origin
 * tokens (poToken) bound to the user's real WebView User-Agent and session, plus a fallback stealth
 * Chromium audio capture path when InnerTube endpoints face aggressive IP bot checks.
 */
public final class YouTubeBotGuardEngine {

    private static final String JS_INTERFACE = "PoTokenBridge";
    private static final String BOTGUARD_REQUEST_KEY = "O43z0dpjhgX20SCx4KAo";
    private static final String BOTGUARD_API_KEY = "AIzaSyDyT5W0Jh49F30Pqqtyfdf7pDLFKLJoAnw";
    private static final String BOTGUARD_WATCH_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ&app=desktop";
    private static final String IFRAME_API_URL = "https://www.youtube.com/iframe_api";
    private static final String ATT_GET_URL = "https://www.youtube.com/youtubei/v1/att/get?prettyPrint=false";
    private static final String SW_JS_DATA_URL = "https://www.youtube.com/sw.js_data";
    private static final Pattern SW_VISITOR_DATA_PATTERN = Pattern.compile("(Cg[a-zA-Z0-9_%-]{18,64})");
    private static final Pattern IFRAME_PLAYER_HASH_PATTERN = Pattern.compile("/s/player/([a-zA-Z0-9_-]{6,16})/");
    private static final Pattern BASE_JS_STS_PATTERN = Pattern.compile("signatureTimestamp\\s*:\\s*(\\d{4,8})");
    private static final String CONSENT_COOKIE = "SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg";
    private static final int DEFAULT_STS = 20796001;
    private static final String WATCH_WEB_USER_AGENT =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15";
    private static final long WATCH_META_TTL_MS = 25L * 60L * 1000L;
    private static final long PLAYER_JS_TTL_MS = 6L * 60L * 60L * 1000L;
    private static final long WATCH_429_BACKOFF_MS = 10L * 60L * 1000L;

    private static final long TOKEN_CACHE_TTL_MS = 20L * 60L * 1000L;
    private static final long MINTER_INIT_TIMEOUT_MS = 15_000L;
    private static final long MINTER_GENERATE_TIMEOUT_MS = 4_000L;
    private static final long EXPIRY_MARGIN_MS = 600_000L;

    private static final ExecutorService ENGINE_EXECUTOR = Executors.newCachedThreadPool();
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static final Object INIT_LOCK = new Object();

    private static final Pattern TRUSTED_TH_PATH_PATTERN =
        Pattern.compile("^/js/th/[A-Za-z0-9_-]{20,256}\\.js$");
    private static final Pattern VISITOR_DATA_PATTERN =
        Pattern.compile("\"VISITOR_DATA\"\\s*:\\s*\"([^\"]+)\"");
    private static final Pattern EVENT_ID_PATTERN =
        Pattern.compile("\"EVENT_ID\"\\s*:\\s*\"([^\"]+)\"");
    private static final Pattern STS_PATTERN =
        Pattern.compile("\"STS\"\\s*:\\s*(\\d+)");
    private static final Pattern PLAYER_JS_URL_PATTERN =
        Pattern.compile("\"jsUrl\"\\s*:\\s*\"([^\"]+base\\.js[^\"]*)\"");
    private static final Pattern FULL_VISITOR_DATA_PATTERN =
        Pattern.compile("\"visitorData\"\\s*:\\s*\"([^\"]{80,})\"");

    private static volatile String cachedWebViewUserAgent =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    private static volatile String cachedVisitorData = "";
    private static volatile int cachedSts = DEFAULT_STS;
    private static volatile String cachedPlayerJsUrl = "";
    private static volatile long playerJsUrlFetchedAtMs = 0L;
    private static volatile long watchMetaFetchedAtMs = 0L;
    private static volatile long watchPage429BackoffUntilMs = 0L;
    private static volatile MinterInstance activeMinter = null;
    private static volatile PlayerJsSolver activePlayerSolver = null;
    private static final Object SOLVER_LOCK = new Object();
    private static final ConcurrentHashMap<String, String> SOLVED_N_CACHE = new ConcurrentHashMap<>();
    private static final AtomicBoolean PREWARM_STARTED = new AtomicBoolean(false);
    private static final java.util.concurrent.Semaphore STEALTH_SEMAPHORE = new java.util.concurrent.Semaphore(1);
    private static final long IDLE_TEARDOWN_MS = 90_000L;
    private static volatile long lastMinterUseAtMs = 0L;
    private static volatile long lastSolverUseAtMs = 0L;
    private static final Runnable IDLE_TEARDOWN_RUNNABLE = () -> ENGINE_EXECUTOR.execute(() -> {
        long now = System.currentTimeMillis();
        boolean stillActive = false;
        synchronized (INIT_LOCK) {
            MinterInstance m = activeMinter;
            if (m != null) {
                if ((now - lastMinterUseAtMs) >= IDLE_TEARDOWN_MS) {
                    activeMinter = null;
                    try { m.close(); } catch (Throwable ignored) {}
                } else {
                    stillActive = true;
                }
            }
        }
        synchronized (SOLVER_LOCK) {
            PlayerJsSolver s = activePlayerSolver;
            if (s != null) {
                if ((now - lastSolverUseAtMs) >= IDLE_TEARDOWN_MS) {
                    activePlayerSolver = null;
                    try { s.close(); } catch (Throwable ignored) {}
                } else {
                    stillActive = true;
                }
            }
        }
        if (stillActive) {
            scheduleIdleTeardown();
        }
    });

    private static void scheduleIdleTeardown() {
        MAIN_HANDLER.removeCallbacks(IDLE_TEARDOWN_RUNNABLE);
        MAIN_HANDLER.postDelayed(IDLE_TEARDOWN_RUNNABLE, IDLE_TEARDOWN_MS + 1000L);
    }

    private static final class CachedPoToken {
        final String token;
        final long expiresAtMs;

        CachedPoToken(String token, long expiresAtMs) {
            this.token = token;
            this.expiresAtMs = expiresAtMs;
        }
    }

    private static final ConcurrentHashMap<String, CachedPoToken> PO_TOKEN_CACHE = new ConcurrentHashMap<>();

    public static final class CapturedAudioResult {
        public final String url;
        public final String mimeType;
        public final long contentLength;
        public final String userAgent;
        public final String cookie;

        CapturedAudioResult(String url, String mimeType, long contentLength, String userAgent, String cookie) {
            this.url = url;
            this.mimeType = mimeType;
            this.contentLength = contentLength;
            this.userAgent = userAgent;
            this.cookie = cookie;
        }
    }

    private static final String BOTGUARD_BOOTSTRAP_HTML =
        "<!DOCTYPE html><html lang=\"en\"><head><title></title><script>\n"
            + "var bgVmFunctions = null;\n"
            + "var poTokenMinter = null;\n"
            + "function loadBotGuard(challengeData) {\n"
            + "  var bgVm = window[challengeData.globalName];\n"
            + "  bgVmFunctions = null;\n"
            + "  if (!bgVm || !bgVm.a) throw new Error('BotGuard VM unavailable');\n"
            + "  var vmLoad = bgVm.a(challengeData.program, function(asyncSnapshotFunction, shutdownFunction, passEventFunction, checkCameraFunction) {\n"
            + "    bgVmFunctions = { asyncSnapshotFunction: asyncSnapshotFunction };\n"
            + "  }, true, undefined, function() {}, [[], []], undefined, false,\n"
            + "      [function() {}, function() {}, function() {}, function() {}, function() {}]);\n"
            + "  return Promise.resolve(vmLoad).then(function() {\n"
            + "    return new Promise(function(resolve, reject) {\n"
            + "      var attempts = 0;\n"
            + "      var interval = setInterval(function() {\n"
            + "        if (bgVmFunctions && bgVmFunctions.asyncSnapshotFunction) {\n"
            + "          clearInterval(interval);\n"
            + "          resolve(bgVmFunctions);\n"
            + "        } else if (++attempts >= 10000) {\n"
            + "          clearInterval(interval);\n"
            + "          reject(new Error('BotGuard snapshot timeout'));\n"
            + "        }\n"
            + "      }, 1);\n"
            + "    });\n"
            + "  });\n"
            + "}\n"
            + "function snapshot(vmFunctions, webPoSignalOutput) {\n"
            + "  return new Promise(function(resolve, reject) {\n"
            + "    try {\n"
            + "      vmFunctions.asyncSnapshotFunction(function(response) { resolve(response); }, [\n"
            + "        undefined, undefined, webPoSignalOutput, undefined\n"
            + "      ]);\n"
            + "    } catch (e) { reject(e); }\n"
            + "  });\n"
            + "}\n"
            + "function runBotGuard(challengeData) {\n"
            + "  var interpreter = challengeData.interpreterJavascript.privateDoNotAccessOrElseSafeScriptWrappedValue;\n"
            + "  if (!interpreter) throw new Error('BotGuard interpreter missing');\n"
            + "  new Function(interpreter)();\n"
            + "  var webPoSignalOutput = [];\n"
            + "  return loadBotGuard({ globalName: challengeData.globalName, program: challengeData.program })\n"
            + "    .then(function(vmFunctions) { return snapshot(vmFunctions, webPoSignalOutput); })\n"
            + "    .then(function(botguardResponse) { return { webPoSignalOutput: webPoSignalOutput, botguardResponse: botguardResponse }; });\n"
            + "}\n"
            + "async function createPoTokenMinter(webPoSignalOutput, integrityToken) {\n"
            + "  var getMinter = webPoSignalOutput[0];\n"
            + "  if (typeof getMinter !== 'function') throw new Error('BotGuard minter factory unavailable');\n"
            + "  poTokenMinter = await getMinter(integrityToken);\n"
            + "  if (typeof poTokenMinter !== 'function') throw new Error('BotGuard minter unavailable');\n"
            + "}\n"
            + "async function obtainPoToken(identifier) {\n"
            + "  if (!poTokenMinter) throw new Error('BotGuard minter not initialized');\n"
            + "  var result = await poTokenMinter(identifier);\n"
            + "  if (!(result instanceof Uint8Array)) throw new Error('Invalid poToken bytes');\n"
            + "  return result;\n"
            + "}\n"
            + "</script></head><body></body></html>";

    private YouTubeBotGuardEngine() {}

    public static String getWebViewUserAgent() {
        return cachedWebViewUserAgent;
    }

    public static String getCachedVisitorData() {
        return cachedVisitorData;
    }

    public static int getCachedSts() {
        return cachedSts > 0 ? cachedSts : DEFAULT_STS;
    }

    public static String fetchSwVisitorData() {
        try {
            String webUa =
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
            String raw = httpGetText(SW_JS_DATA_URL, webUa, null, 4000, 5000);
            if (raw != null && !raw.isEmpty()) {
                Matcher m = SW_VISITOR_DATA_PATTERN.matcher(raw);
                if (m.find()) {
                    String decoded = java.net.URLDecoder.decode(m.group(1), StandardCharsets.UTF_8.name());
                    if (decoded != null && !decoded.trim().isEmpty()) {
                        cachedVisitorData = decoded.trim();
                        return cachedVisitorData;
                    }
                }
            }
        } catch (Throwable ignored) {}
        return "";
    }

    public static String getCookieForUrl(String url) {
        String base = CONSENT_COOKIE;
        try {
            CookieManager cm = CookieManager.getInstance();
            if (cm != null && url != null && !url.isEmpty()) {
                String c = cm.getCookie(url);
                if (c != null && !c.trim().isEmpty()) {
                    if (!c.contains("SOCS=")) {
                        return c.trim() + "; " + CONSENT_COOKIE;
                    }
                    return c.trim();
                }
            }
        } catch (Throwable ignored) {}
        return base;
    }

    public static String getCachedPlayerJsUrl() {
        return cachedPlayerJsUrl;
    }

    public static String ensurePlayerJsUrlFromIframeApi() {
        long now = System.currentTimeMillis();
        if (cachedPlayerJsUrl != null
            && !cachedPlayerJsUrl.isEmpty()
            && (now - playerJsUrlFetchedAtMs) < PLAYER_JS_TTL_MS) {
            return cachedPlayerJsUrl;
        }
        try {
            String apiTxt = httpGetText(IFRAME_API_URL, WATCH_WEB_USER_AGENT, null, 3000, 4000);
            if (apiTxt != null && !apiTxt.isEmpty()) {
                String cleaned = apiTxt.replace("\\/", "/");
                Matcher m = IFRAME_PLAYER_HASH_PATTERN.matcher(cleaned);
                if (m.find()) {
                    String hash = m.group(1);
                    if (hash != null && !hash.isEmpty()) {
                        cachedPlayerJsUrl = "/s/player/" + hash + "/player_ias.vflset/en_US/base.js";
                        playerJsUrlFetchedAtMs = System.currentTimeMillis();
                        Log.w("SoundifyYT", "PlayerJsUrl from iframe_api=" + cachedPlayerJsUrl);
                    }
                }
            }
        } catch (Throwable ex) {
            Log.w("SoundifyYT", "iframe_api err=" + ex.getClass().getSimpleName() + ": " + ex.getMessage());
        }
        return cachedPlayerJsUrl != null ? cachedPlayerJsUrl : "";
    }

    public static boolean isPlayerSolverReady() {
        PlayerJsSolver cur = activePlayerSolver;
        return cur != null
            && cachedPlayerJsUrl != null
            && !cachedPlayerJsUrl.isEmpty()
            && cur.isUsable(cachedPlayerJsUrl);
    }

    public static String ensureWatchPageMeta(String sampleVideoId) {
        long now = System.currentTimeMillis();
        if (cachedPlayerJsUrl == null || cachedPlayerJsUrl.isEmpty()) {
            ensurePlayerJsUrlFromIframeApi();
        }
        if (cachedVisitorData != null
            && cachedVisitorData.length() >= 100
            && cachedPlayerJsUrl != null
            && !cachedPlayerJsUrl.isEmpty()
            && (now - watchMetaFetchedAtMs) < WATCH_META_TTL_MS) {
            return cachedVisitorData;
        }
        if (now < watchPage429BackoffUntilMs) {
            if (cachedVisitorData == null || cachedVisitorData.isEmpty()) {
                fetchSwVisitorData();
            }
            return cachedVisitorData != null ? cachedVisitorData : "";
        }
        String vid = (sampleVideoId != null && sampleVideoId.matches("^[a-zA-Z0-9_-]{11}$"))
            ? sampleVideoId
            : "dQw4w9WgXcQ";
        try {
            String html = httpGetText(
                "https://www.youtube.com/watch?v=" + vid,
                WATCH_WEB_USER_AGENT,
                getCookieForUrl("https://www.youtube.com/"),
                4500,
                6000
            );
            if (html != null && !html.isEmpty()) {
                extractPageMetadata(html);
                String fullVd = extractRegexGroup(FULL_VISITOR_DATA_PATTERN, html);
                if (fullVd != null && fullVd.length() >= 80) {
                    cachedVisitorData = fullVd;
                }
                String jsUrl = extractRegexGroup(PLAYER_JS_URL_PATTERN, html);
                if (jsUrl != null && !jsUrl.trim().isEmpty()) {
                    cachedPlayerJsUrl = jsUrl.trim();
                    playerJsUrlFetchedAtMs = System.currentTimeMillis();
                }
                if (cachedVisitorData != null && cachedVisitorData.length() >= 80) {
                    watchMetaFetchedAtMs = System.currentTimeMillis();
                }
            }
        } catch (Throwable ex) {
            String msg = ex.getMessage() != null ? ex.getMessage() : "";
            Log.w("SoundifyYT", "ensureWatchPageMeta err=" + ex.getClass().getSimpleName() + ": " + msg);
            if (msg.contains("HTTP_429")) {
                watchPage429BackoffUntilMs = System.currentTimeMillis() + WATCH_429_BACKOFF_MS;
                if (cachedVisitorData == null || cachedVisitorData.isEmpty()) {
                    fetchSwVisitorData();
                }
            }
        }
        return cachedVisitorData != null ? cachedVisitorData : "";
    }

    public static void prewarmAsync(final Context ctx) {
        if (ctx == null) return;
        if (!PREWARM_STARTED.compareAndSet(false, true)) return;
        // Keep cold launch RAM ultra-low: only prefetch tiny HTTP metadata here.
        // Hidden BotGuard / PlayerJsSolver WebViews spin up strictly lazily on first YouTube challenge
        // and auto-teardown after 90s idle while keeping PO_TOKEN_CACHE & SOLVED_N_CACHE warm in RAM.
        MAIN_HANDLER.postDelayed(() -> ENGINE_EXECUTOR.execute(() -> {
            try {
                ensurePlayerJsUrlFromIframeApi();
            } catch (Throwable ignored) {}
            try {
                ensureWatchPageMeta(null);
            } catch (Throwable ignored) {}
        }), 300L);
    }

    public static String mintPoTokenIfWarm(Context ctx, String identifier) {
        if (identifier == null || identifier.trim().isEmpty()) return "";
        String key = identifier.trim();
        CachedPoToken cached = PO_TOKEN_CACHE.get(key);
        long now = System.currentTimeMillis();
        if (cached != null && now < cached.expiresAtMs) {
            return cached.token;
        }
        MinterInstance m = activeMinter;
        if (m == null || !m.isUsable()) {
            // Trigger background warm-up without stalling the fast API race
            if (ctx != null) {
                final Context appCtx = ctx.getApplicationContext();
                ENGINE_EXECUTOR.execute(() -> {
                    try {
                        ensureMinterReady(appCtx);
                    } catch (Throwable ignored) {}
                });
            }
            return "";
        }
        lastMinterUseAtMs = now;
        scheduleIdleTeardown();
        try {
            String tok = m.generate(key, 1200L);
            if (tok != null && !tok.isEmpty()) {
                cacheToken(key, tok);
                return tok;
            }
        } catch (Throwable ignored) {}
        return "";
    }

    public static String mintPoToken(Context ctx, String identifier) {
        if (ctx == null || identifier == null || identifier.trim().isEmpty()) return "";
        String key = identifier.trim();
        CachedPoToken cached = PO_TOKEN_CACHE.get(key);
        long now = System.currentTimeMillis();
        if (cached != null && now < cached.expiresAtMs) {
            return cached.token;
        }
        try {
            MinterInstance minter = ensureMinterReady(ctx.getApplicationContext());
            if (minter != null && minter.isUsable()) {
                lastMinterUseAtMs = System.currentTimeMillis();
                scheduleIdleTeardown();
                String tok = minter.generate(key, MINTER_GENERATE_TIMEOUT_MS);
                if (tok != null && !tok.isEmpty()) {
                    cacheToken(key, tok);
                    return tok;
                }
            }
        } catch (Throwable ignored) {}
        return "";
    }

    private static void cacheToken(String key, String token) {
        if (PO_TOKEN_CACHE.size() > 256) {
            long now = System.currentTimeMillis();
            for (Iterator<Map.Entry<String, CachedPoToken>> it = PO_TOKEN_CACHE.entrySet().iterator(); it.hasNext();) {
                if (now >= it.next().getValue().expiresAtMs) {
                    it.remove();
                }
            }
            if (PO_TOKEN_CACHE.size() > 256) PO_TOKEN_CACHE.clear();
        }
        PO_TOKEN_CACHE.put(key, new CachedPoToken(token, System.currentTimeMillis() + TOKEN_CACHE_TTL_MS));
    }

    private static MinterInstance ensureMinterReady(Context ctx) {
        MinterInstance current = activeMinter;
        if (current != null && current.isUsable()) {
            return current;
        }
        synchronized (INIT_LOCK) {
            current = activeMinter;
            if (current != null && current.isUsable()) {
                return current;
            }
            if (current != null) {
                current.close();
                activeMinter = null;
            }
            MinterInstance created = MinterInstance.createSync(ctx);
            if (created != null && created.isUsable()) {
                activeMinter = created;
                lastMinterUseAtMs = System.currentTimeMillis();
                scheduleIdleTeardown();
                return created;
            }
            if (created != null) {
                created.close();
            }
            return null;
        }
    }

    private static final class MinterInstance {
        private final WebView webView;
        private final String userAgent;
        private final CountDownLatch readyLatch = new CountDownLatch(1);
        private final AtomicBoolean closed = new AtomicBoolean(false);
        private final AtomicBoolean dead = new AtomicBoolean(false);
        private final AtomicBoolean ready = new AtomicBoolean(false);
        private final AtomicLong reqSeq = new AtomicLong(0L);
        private final ConcurrentHashMap<String, TokenWaiter> pending = new ConcurrentHashMap<>();
        private volatile long expiresAtMs = Long.MAX_VALUE;

        private static final class TokenWaiter {
            final CountDownLatch latch = new CountDownLatch(1);
            volatile String token = "";
        }

        @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
        private MinterInstance(Context appCtx) {
            final AtomicReference<WebView> wvRef = new AtomicReference<>();
            final AtomicReference<String> uaRef = new AtomicReference<>(cachedWebViewUserAgent);
            final CountDownLatch createLatch = new CountDownLatch(1);

            Runnable createTask = () -> {
                try {
                    WebView wv = new WebView(appCtx);
                    WebSettings ws = wv.getSettings();
                    ws.setJavaScriptEnabled(true);
                    ws.setBlockNetworkLoads(true);
                    ws.setAllowFileAccess(false);
                    ws.setAllowContentAccess(false);
                    ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                    ws.setJavaScriptCanOpenWindowsAutomatically(false);
                    ws.setSupportMultipleWindows(false);
                    String ua = ws.getUserAgentString();
                    if (ua != null && !ua.trim().isEmpty()) {
                        uaRef.set(ua.trim());
                        cachedWebViewUserAgent = ua.trim();
                    }
                    wv.addJavascriptInterface(this, JS_INTERFACE);
                    wv.setWebViewClient(new WebViewClient() {
                        @Override
                        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                            dead.set(true);
                            readyLatch.countDown();
                            return true;
                        }
                    });
                    wvRef.set(wv);
                } catch (Throwable ignored) {
                    dead.set(true);
                } finally {
                    createLatch.countDown();
                }
            };

            if (Looper.myLooper() == Looper.getMainLooper()) {
                createTask.run();
            } else {
                MAIN_HANDLER.post(createTask);
                try {
                    createLatch.await(3000L, TimeUnit.MILLISECONDS);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }
            this.webView = wvRef.get();
            this.userAgent = uaRef.get();
        }

        static MinterInstance createSync(Context appCtx) {
            MinterInstance inst = new MinterInstance(appCtx);
            if (inst.webView == null || inst.dead.get()) {
                return null;
            }
            inst.startBootstrap();
            try {
                inst.readyLatch.await(MINTER_INIT_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            return inst.isUsable() ? inst : null;
        }

        private void startBootstrap() {
            String html = BOTGUARD_BOOTSTRAP_HTML.replaceFirst(
                "</script>",
                "\n" + JS_INTERFACE + ".onPageReady();</script>"
            );
            MAIN_HANDLER.post(() -> {
                if (closed.get() || dead.get()) return;
                try {
                    webView.loadDataWithBaseURL("https://www.youtube.com", html, "text/html", "utf-8", null);
                } catch (Throwable ignored) {
                    dead.set(true);
                    readyLatch.countDown();
                }
            });
        }

        @JavascriptInterface
        public void onPageReady() {
            ENGINE_EXECUTOR.execute(() -> {
                try {
                    JSONObject bgChallenge = null;
                    String eventId = "";

                    // Primary: Official YouTube /youtubei/v1/att/get challenge endpoint
                    try {
                        JSONObject attClient = new JSONObject();
                        attClient.put("clientName", "WEB");
                        attClient.put("clientVersion", "2.20260708.00.00");
                        attClient.put("hl", "en");
                        attClient.put("gl", "US");
                        JSONObject attCtx = new JSONObject();
                        attCtx.put("client", attClient);
                        JSONObject attBody = new JSONObject();
                        attBody.put("context", attCtx);
                        attBody.put("engagementType", "ENGAGEMENT_TYPE_UNBOUND");

                        String attRaw = httpPostAttGet(attBody.toString(), userAgent, 4500, 5500);
                        JSONObject attRoot = new JSONObject(attRaw);
                        JSONObject respCtx = attRoot.optJSONObject("responseContext");
                        if (respCtx != null) {
                            String attVd = respCtx.optString("visitorData", "").trim();
                            if (!attVd.isEmpty()) {
                                cachedVisitorData = attVd;
                            }
                        }
                        bgChallenge = attRoot.optJSONObject("bgChallenge");
                    } catch (Throwable ignored) {}

                    // Secondary fallback: legacy watch page challenge extraction
                    if (bgChallenge == null) {
                        String watchHtml = httpGetText(BOTGUARD_WATCH_URL, userAgent, CONSENT_COOKIE, 5500, 7500);
                        extractPageMetadata(watchHtml);
                        String rawChallenge = extractAttestationChallenge(watchHtml);
                        String extractedEventId = extractRegexGroup(EVENT_ID_PATTERN, watchHtml);
                        if (extractedEventId != null && !extractedEventId.isEmpty()) {
                            eventId = extractedEventId;
                        }
                        if (rawChallenge != null) {
                            JSONObject root = new JSONObject(rawChallenge);
                            bgChallenge = root.optJSONObject("bgChallenge");
                        }
                    }

                    String errLog = "";
                    if (bgChallenge == null) {
                        errLog = "bgChallenge=null";
                        readyLatch.countDown();
                        Log.w("SoundifyYT", "Minter init FAIL: " + errLog);
                        return;
                    }
                    JSONObject interpUrlObj = bgChallenge.optJSONObject("interpreterUrl");
                    String rawInterpUrl = interpUrlObj != null
                        ? interpUrlObj.optString("privateDoNotAccessOrElseTrustedResourceUrlWrappedValue", "")
                        : "";
                    String trustedInterpUrl = validateTrustedInterpreterUrl(rawInterpUrl);
                    if (trustedInterpUrl == null) {
                        readyLatch.countDown();
                        return;
                    }
                    String interpreterJs = httpGetText(trustedInterpUrl, userAgent, null, 5000, 6500);
                    JSONObject challengePayload = new JSONObject();
                    JSONObject jsWrap = new JSONObject();
                    jsWrap.put("privateDoNotAccessOrElseSafeScriptWrappedValue", interpreterJs);
                    jsWrap.put("privateDoNotAccessOrElseTrustedResourceUrlWrappedValue", trustedInterpUrl);
                    challengePayload.put("interpreterJavascript", jsWrap);
                    challengePayload.put("interpreterHash", bgChallenge.get("interpreterHash"));
                    challengePayload.put("program", bgChallenge.get("program"));
                    challengePayload.put("globalName", bgChallenge.get("globalName"));

                    String js =
                        "try {"
                            + "globalThis.yt = { config_: { EVENT_ID: " + JSONObject.quote(eventId) + " } };"
                            + "window.yt = globalThis.yt;"
                            + "var data = " + challengePayload.toString() + ";"
                            + "runBotGuard(data).then(function(res) {"
                            + "  globalThis.webPoSignalOutput = res.webPoSignalOutput;"
                            + "  " + JS_INTERFACE + ".onBotGuardSnapshot(res.botguardResponse);"
                            + "}).catch(function(err) { " + JS_INTERFACE + ".onInitError(String(err)); });"
                            + "} catch (e) { " + JS_INTERFACE + ".onInitError(String(e)); }";
                    MAIN_HANDLER.post(() -> {
                        if (closed.get() || dead.get()) return;
                        try {
                            webView.evaluateJavascript(js, null);
                        } catch (Throwable ignored) {
                            readyLatch.countDown();
                        }
                    });
                } catch (Throwable ignored) {
                    readyLatch.countDown();
                }
            });
        }

        @JavascriptInterface
        public void onBotGuardSnapshot(final String botguardResponse) {
            ENGINE_EXECUTOR.execute(() -> {
                try {
                    if (botguardResponse == null || botguardResponse.isEmpty()) {
                        readyLatch.countDown();
                        return;
                    }
                    String payload = "[" + JSONObject.quote(BOTGUARD_REQUEST_KEY) + "," + JSONObject.quote(botguardResponse) + "]";
                    String resp = httpPostRaw(
                        "https://www.youtube.com/api/jnn/v1/GenerateIT",
                        payload,
                        "application/json+protobuf",
                        userAgent,
                        BOTGUARD_API_KEY,
                        5000,
                        6000
                    );
                    JSONArray arr = new JSONArray(resp);
                    if (arr.length() < 2) {
                        readyLatch.countDown();
                        return;
                    }
                    String tokenB64 = arr.getString(0);
                    long lifetimeSec = arr.optLong(1, 3600L);
                    String tokenUint8Js = base64ToUint8Js(tokenB64);
                    long computedExpiry = System.currentTimeMillis() + Math.max(60_000L, (lifetimeSec * 1000L) - EXPIRY_MARGIN_MS);
                    this.expiresAtMs = computedExpiry;

                    String js =
                        "try {"
                            + "globalThis.integrityToken = " + tokenUint8Js + ";"
                            + "createPoTokenMinter(globalThis.webPoSignalOutput, globalThis.integrityToken).then(function() {"
                            + "  " + JS_INTERFACE + ".onMinterReady();"
                            + "}).catch(function(err) { " + JS_INTERFACE + ".onInitError(String(err)); });"
                            + "} catch (e) { " + JS_INTERFACE + ".onInitError(String(e)); }";
                    MAIN_HANDLER.post(() -> {
                        if (closed.get() || dead.get()) return;
                        try {
                            webView.evaluateJavascript(js, null);
                        } catch (Throwable ignored) {
                            readyLatch.countDown();
                        }
                    });
                } catch (Throwable ignored) {
                    readyLatch.countDown();
                }
            });
        }

        @JavascriptInterface
        public void onMinterReady() {
            ready.set(true);
            readyLatch.countDown();
        }

        @JavascriptInterface
        public void onInitError(String err) {
            Log.w("SoundifyYT", "Minter onInitError: " + err);
            readyLatch.countDown();
        }

        boolean isUsable() {
            return !closed.get() && !dead.get() && ready.get() && System.currentTimeMillis() < expiresAtMs;
        }

        String generate(String identifier, long timeoutMs) {
            if (!isUsable()) return "";
            final String key = String.valueOf(reqSeq.incrementAndGet());
            final TokenWaiter waiter = new TokenWaiter();
            pending.put(key, waiter);
            final String u8Arg = stringToUint8Js(identifier);
            final String js =
                "(function(){try{obtainPoToken(" + u8Arg + ").then(function(tok){"
                    + JS_INTERFACE + ".onTokenBytes(" + JSONObject.quote(key) + ", Array.prototype.join.call(tok, ','));"
                    + "}).catch(function(e){" + JS_INTERFACE + ".onTokenFail(" + JSONObject.quote(key) + ");});"
                    + "}catch(e){" + JS_INTERFACE + ".onTokenFail(" + JSONObject.quote(key) + ");}})();";
            MAIN_HANDLER.post(() -> {
                if (closed.get() || dead.get()) {
                    waiter.latch.countDown();
                    return;
                }
                try {
                    webView.evaluateJavascript(js, null);
                } catch (Throwable ignored) {
                    waiter.latch.countDown();
                }
            });
            try {
                waiter.latch.await(timeoutMs, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            } finally {
                pending.remove(key);
            }
            return waiter.token != null ? waiter.token : "";
        }

        @JavascriptInterface
        public void onTokenBytes(String reqKey, String csvBytes) {
            TokenWaiter waiter = pending.remove(reqKey);
            if (waiter == null) return;
            try {
                if (csvBytes != null && !csvBytes.isEmpty()) {
                    String[] parts = csvBytes.split(",");
                    byte[] raw = new byte[parts.length];
                    for (int i = 0; i < parts.length; i++) {
                        raw[i] = (byte) (Integer.parseInt(parts[i].trim()) & 0xFF);
                    }
                    waiter.token = Base64.encodeToString(raw, Base64.URL_SAFE | Base64.NO_WRAP);
                }
            } catch (Throwable ignored) {
                waiter.token = "";
            } finally {
                waiter.latch.countDown();
            }
        }

        @JavascriptInterface
        public void onTokenFail(String reqKey) {
            TokenWaiter waiter = pending.remove(reqKey);
            if (waiter != null) {
                waiter.latch.countDown();
            }
        }

        void close() {
            if (!closed.compareAndSet(false, true)) return;
            ready.set(false);
            readyLatch.countDown();
            MAIN_HANDLER.post(() -> {
                try {
                    if (webView != null) {
                        webView.stopLoading();
                        webView.removeJavascriptInterface(JS_INTERFACE);
                        webView.destroy();
                    }
                } catch (Throwable ignored) {}
            });
        }
    }

    private static Map<String, String> buildCorsHeaders(WebResourceRequest request) {
        Map<String, String> headers = new HashMap<>();
        String origin = "https://m.youtube.com";
        if (request != null && request.getRequestHeaders() != null) {
            String reqOrigin = request.getRequestHeaders().get("Origin");
            if (reqOrigin != null && reqOrigin.startsWith("https://")) {
                origin = reqOrigin;
            }
        }
        headers.put("Access-Control-Allow-Origin", origin);
        headers.put("Access-Control-Allow-Credentials", "true");
        headers.put("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        headers.put("Access-Control-Allow-Headers", "*");
        headers.put("Cache-Control", "no-store");
        return headers;
    }

    private static String patchWatchHtmlDisableSabr(String html) {
        if (html == null || html.isEmpty()) return html;
        String patched = html.replaceAll("\"serverAbrStreamingUrl\"\\s*:\\s*\"[^\"]*\"", "\"serverAbrStreamingUrl\":\"\"");
        String sabrHook = "<script>(function(){try{var origFetch=window.fetch;if(typeof origFetch==='function'){window.fetch=function(input){var u=typeof input==='string'?input:(input&&input.url)||'';if(u.indexOf('/youtubei/v1/player')>=0){return origFetch.apply(this,arguments).then(function(resp){return resp.clone().text().then(function(txt){if(txt.indexOf('serverAbrStreamingUrl')>=0){var cleaned=txt.replace(/\"serverAbrStreamingUrl\"\\s*:\\s*\"[^\"]*\"/g,'\"serverAbrStreamingUrl\":\"\"');return new Response(cleaned,{status:resp.status,statusText:resp.statusText,headers:resp.headers});}return resp;}).catch(function(){return resp;});});}return origFetch.apply(this,arguments);};}}catch(_){}})();</script>";
        return patched.replaceFirst("(?i)<head[^>]*>", "$0" + Matcher.quoteReplacement(sabrHook));
    }

    /**
     * Real Chromium Stealth Media Interceptor.
     * Loads the video inside an ephemeral headless WebView and intercepts the genuine browser-signed
     * googlevideo.com audio stream URL (stripping chunk range parameters so ExoPlayer can seek cleanly).
     */
    @SuppressLint("SetJavaScriptEnabled")
    public static CapturedAudioResult captureAudioStreamViaStealthWebView(
        Context ctx,
        final String videoId,
        long timeoutMs
    ) {
        if (ctx == null || videoId == null || !videoId.matches("^[a-zA-Z0-9_-]{11}$")) {
            return null;
        }
        if (!STEALTH_SEMAPHORE.tryAcquire()) {
            return null;
        }
        try {
        final Context appCtx = ctx.getApplicationContext();
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<CapturedAudioResult> capturedRef = new AtomicReference<>();
        final AtomicReference<CapturedAudioResult> fallbackProgressiveRef = new AtomicReference<>();
        final AtomicReference<WebView> webViewRef = new AtomicReference<>();
        final AtomicBoolean finished = new AtomicBoolean(false);
        final long budgetMs = Math.max(2500L, Math.min(timeoutMs, 9000L));

        MAIN_HANDLER.post(() -> {
            try {
                try {
                    CookieManager cm = CookieManager.getInstance();
                    cm.setAcceptCookie(true);
                    cm.setCookie("https://www.youtube.com", CONSENT_COOKIE + "; Path=/; Secure");
                    cm.setCookie("https://m.youtube.com", CONSENT_COOKIE + "; Path=/; Secure");
                } catch (Throwable ignored) {}

                final WebView wv = new WebView(appCtx);
                WebSettings ws = wv.getSettings();
                ws.setJavaScriptEnabled(true);
                ws.setDomStorageEnabled(true);
                ws.setMediaPlaybackRequiresUserGesture(true);
                ws.setLoadsImagesAutomatically(false);
                ws.setBlockNetworkImage(true);
                ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                String ua = ws.getUserAgentString();
                final String effectiveUa = (ua != null && !ua.trim().isEmpty()) ? ua.trim() : cachedWebViewUserAgent;
                cachedWebViewUserAgent = effectiveUa;

                wv.setWebViewClient(new WebViewClient() {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                        if (finished.get() || request == null || request.getUrl() == null) {
                            return null;
                        }
                        String urlStr = request.getUrl().toString();
                        String lower = urlStr.toLowerCase(Locale.ROOT);

                        if (request.isForMainFrame()
                            && "GET".equalsIgnoreCase(request.getMethod())
                            && urlStr.startsWith("https://m.youtube.com/watch?v=")) {
                            try {
                                String rawHtml = httpGetText(urlStr, effectiveUa, getCookieForUrl(urlStr), 3200, 4500);
                                if (rawHtml != null && !rawHtml.isEmpty()) {
                                    String patched = patchWatchHtmlDisableSabr(rawHtml);
                                    Map<String, String> htmlHeaders = new HashMap<>();
                                    htmlHeaders.put("Content-Type", "text/html; charset=utf-8");
                                    htmlHeaders.put("Cache-Control", "no-store");
                                    return new WebResourceResponse(
                                        "text/html",
                                        "utf-8",
                                        200,
                                        "OK",
                                        htmlHeaders,
                                        new ByteArrayInputStream(patched.getBytes(StandardCharsets.UTF_8))
                                    );
                                }
                            } catch (Throwable ignored) {}
                        }

                        if (lower.contains("googlevideo.com/videoplayback")) {
                            Log.w("SoundifyYT", "StealthWV gvid sabr=" + lower.contains("sabr=1") + " ump=" + (lower.contains("ump=1") || lower.contains("ump%3d1")) + " audio=" + (lower.contains("mime=audio") || lower.contains("mime%3daudio")));
                            // Reject SABR protobuf payloads AND prevent Chromium from decoding/playing any googlevideo media
                            if (lower.contains("sabr=1")) {
                                return new WebResourceResponse(
                                    "text/plain",
                                    "utf-8",
                                    200,
                                    "OK",
                                    buildCorsHeaders(request),
                                    new ByteArrayInputStream(new byte[0])
                                );
                            }
                            boolean isAudio = lower.contains("mime=audio")
                                || lower.contains("mime%3daudio")
                                || lower.contains("itag=140")
                                || lower.contains("itag=141")
                                || lower.contains("itag=139")
                                || lower.contains("itag=251")
                                || lower.contains("itag=250")
                                || lower.contains("itag=249");
                            String cleanUrl = stripRangeQueryParams(urlStr);
                            String cookie = getCookieForUrl(cleanUrl);
                            if (isAudio) {
                                String mime = parseAudioMimeFromUrl(cleanUrl);
                                long clen = parseClenFromUrl(cleanUrl);
                                if (finished.compareAndSet(false, true)) {
                                    capturedRef.set(new CapturedAudioResult(cleanUrl, mime, clen, effectiveUa, cookie));
                                    latch.countDown();
                                    MAIN_HANDLER.post(() -> {
                                        try {
                                            wv.onPause();
                                            wv.stopLoading();
                                            wv.loadUrl("about:blank");
                                        } catch (Throwable ignored) {}
                                    });
                                }
                                return new WebResourceResponse(
                                    "text/plain",
                                    "utf-8",
                                    200,
                                    "OK",
                                    buildCorsHeaders(request),
                                    new ByteArrayInputStream(new byte[0])
                                );
                            }
                            boolean isMuxedWithAudio = lower.contains("itag=18")
                                || lower.contains("itag=22")
                                || lower.contains("mime=video%2fmp4")
                                || lower.contains("mime=video/mp4");
                            if (isMuxedWithAudio && fallbackProgressiveRef.get() == null) {
                                long clen = parseClenFromUrl(cleanUrl);
                                fallbackProgressiveRef.compareAndSet(
                                    null,
                                    new CapturedAudioResult(cleanUrl, "video/mp4", clen, effectiveUa, cookie)
                                );
                            }
                            return new WebResourceResponse(
                                "text/plain",
                                "utf-8",
                                200,
                                "OK",
                                buildCorsHeaders(request),
                                new ByteArrayInputStream(new byte[0])
                            );
                        }

                        if ((lower.contains(".m3u8") && (lower.contains("googlevideo.com") || lower.contains("manifest.googlevideo.com")))
                            && fallbackProgressiveRef.get() == null) {
                            fallbackProgressiveRef.compareAndSet(
                                null,
                                new CapturedAudioResult(urlStr, "application/x-mpegURL", 0L, effectiveUa, getCookieForUrl(urlStr))
                            );
                        }

                        if (lower.contains("doubleclick.net")
                            || lower.contains("googlesyndication.com")
                            || lower.contains("googleadservices.com")
                            || lower.contains("/pagead/")
                            || lower.contains("/ptracking")
                            || lower.contains("/api/stats/")
                            || lower.contains("/log_event")
                            || lower.contains("i.ytimg.com/")
                            || lower.contains("yt3.ggpht.com/")) {
                            return new WebResourceResponse(
                                "text/plain",
                                "utf-8",
                                200,
                                "OK",
                                buildCorsHeaders(request),
                                new ByteArrayInputStream(new byte[0])
                            );
                        }
                        return super.shouldInterceptRequest(view, request);
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        Log.w("SoundifyYT", "StealthWV onPageFinished url=" + url);
                        if (finished.get()) return;
                        try {
                            view.evaluateJavascript(
                                "(function(){try{var vids=document.querySelectorAll('video,audio');for(var j=0;j<vids.length;j++){vids[j].muted=true;vids[j].volume=0;vids[j].pause();}"
                                    + "var sd=(window.ytInitialPlayerResponse&&window.ytInitialPlayerResponse.streamingData)||null;"
                                    + "if(sd){var h=sd.hlsManifestUrl||'';if(h&&h.indexOf('http')===0&&h.indexOf('sabr=1')<0){fetch(h).catch(function(){});}"
                                    + "var af=sd.adaptiveFormats||[];for(var i=0;i<af.length;i++){var u=af[i]&&af[i].url;var mt=(af[i]&&af[i].mimeType)||'';if(u&&u.indexOf('http')===0&&mt.indexOf('audio/')===0&&u.indexOf('sabr=1')<0&&u.indexOf('ump=1')<0){fetch(u,{headers:{Range:'bytes=0-1023'}}).catch(function(){});break;}}}"
                                    + "}catch(e){}})();",
                                null
                            );
                        } catch (Throwable ignored) {}
                    }

                    @Override
                    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                        finished.set(true);
                        latch.countDown();
                        return true;
                    }
                });

                webViewRef.set(wv);
                java.util.HashMap<String, String> headers = new java.util.HashMap<>();
                headers.put("Referer", "https://m.youtube.com/");
                wv.loadUrl("https://m.youtube.com/watch?v=" + videoId, headers);

                MAIN_HANDLER.postDelayed(() -> {
                    if (!finished.get()) {
                        try {
                            wv.loadUrl("https://www.youtube.com/embed/" + videoId + "?autoplay=0&playsinline=1&mute=1&enablejsapi=1");
                        } catch (Throwable ignored) {}
                    }
                }, Math.min(3800L, (budgetMs * 2L) / 3L));
            } catch (Throwable ignored) {
                finished.set(true);
                latch.countDown();
            }
        });

        try {
            latch.await(budgetMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        } finally {
            finished.set(true);
            MAIN_HANDLER.post(() -> {
                WebView wv = webViewRef.getAndSet(null);
                if (wv != null) {
                    try {
                        wv.onPause();
                        wv.stopLoading();
                        wv.loadUrl("about:blank");
                        wv.destroy();
                    } catch (Throwable ignored) {}
                }
            });
        }
        return capturedRef.get() != null ? capturedRef.get() : fallbackProgressiveRef.get();
        } finally {
            STEALTH_SEMAPHORE.release();
        }
    }

    static String stripRangeQueryParams(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return "";
        String cleaned = rawUrl
            .replaceAll("([?&])(?:range|rn|rbuf|ump|srfvp|alr)=[^&]*", "$1")
            .replaceAll("\\?&+", "?")
            .replaceAll("&{2,}", "&")
            .replaceAll("[?&]$", "");
        return cleaned;
    }

    private static String parseAudioMimeFromUrl(String urlStr) {
        try {
            Uri u = Uri.parse(urlStr);
            String m = u.getQueryParameter("mime");
            if (m != null && !m.trim().isEmpty()) {
                return m.trim();
            }
        } catch (Throwable ignored) {}
        if (urlStr.contains("itag=251") || urlStr.contains("itag=250") || urlStr.contains("itag=249")) {
            return "audio/webm";
        }
        return "audio/mp4";
    }

    private static long parseClenFromUrl(String urlStr) {
        try {
            Uri u = Uri.parse(urlStr);
            String c = u.getQueryParameter("clen");
            if (c != null && !c.trim().isEmpty()) {
                return Long.parseLong(c.trim());
            }
        } catch (Throwable ignored) {}
        return 0L;
    }

    private static void extractPageMetadata(String html) {
        if (html == null || html.isEmpty()) return;
        String vd = extractRegexGroup(VISITOR_DATA_PATTERN, html);
        if (vd == null || vd.trim().isEmpty()) {
            vd = extractRegexGroup(FULL_VISITOR_DATA_PATTERN, html);
        }
        if (vd != null && !vd.isEmpty()) {
            cachedVisitorData = vd;
        }
        String sts = extractRegexGroup(STS_PATTERN, html);
        if (sts != null && !sts.isEmpty()) {
            try {
                int parsed = Integer.parseInt(sts.trim());
                if (parsed > 10000) cachedSts = parsed;
            } catch (NumberFormatException ignored) {}
        }
        String jsUrl = extractRegexGroup(PLAYER_JS_URL_PATTERN, html);
        if (jsUrl != null && !jsUrl.trim().isEmpty()) {
            cachedPlayerJsUrl = jsUrl.trim();
        }
    }

    private static String extractRegexGroup(Pattern p, String input) {
        if (input == null) return null;
        Matcher m = p.matcher(input);
        return m.find() ? m.group(1) : null;
    }

    private static String extractAttestationChallenge(String html) {
        if (html == null || html.isEmpty()) return null;
        int idx = html.indexOf("ytAtN");
        if (idx < 0) idx = html.indexOf("ytAtR");
        if (idx >= 0) {
            int braceStart = html.indexOf('{', idx);
            if (braceStart >= 0) {
                String obj = extractBalancedJsonObject(html, braceStart);
                if (obj != null && obj.contains("bgChallenge")) {
                    try {
                        JSONObject parsed = new JSONObject(obj);
                        JSONObject bg = parsed.optJSONObject("bgChallenge");
                        if (bg != null) {
                            JSONObject wrapper = new JSONObject();
                            wrapper.put("bgChallenge", bg);
                            return wrapper.toString();
                        }
                    } catch (Throwable ignored) {}
                }
            }
        }
        int bgKeyIdx = html.indexOf("\"bgChallenge\"");
        if (bgKeyIdx >= 0) {
            int braceStart = html.indexOf('{', bgKeyIdx);
            if (braceStart >= 0) {
                String bgObjStr = extractBalancedJsonObject(html, braceStart);
                if (bgObjStr != null) {
                    try {
                        JSONObject bg = new JSONObject(bgObjStr);
                        JSONObject wrapper = new JSONObject();
                        wrapper.put("bgChallenge", bg);
                        return wrapper.toString();
                    } catch (Throwable ignored) {}
                }
            }
        }
        return null;
    }

    private static String extractBalancedJsonObject(String src, int openBracePos) {
        if (openBracePos < 0 || openBracePos >= src.length() || src.charAt(openBracePos) != '{') return null;
        int depth = 0;
        boolean inQuote = false;
        boolean escaped = false;
        int limit = Math.min(src.length(), openBracePos + 131_072);
        for (int i = openBracePos; i < limit; i++) {
            char c = src.charAt(i);
            if (inQuote) {
                if (escaped) {
                    escaped = false;
                } else if (c == '\\') {
                    escaped = true;
                } else if (c == '"') {
                    inQuote = false;
                }
            } else {
                if (c == '"') {
                    inQuote = true;
                } else if (c == '{') {
                    depth++;
                } else if (c == '}') {
                    depth--;
                    if (depth == 0) {
                        return src.substring(openBracePos, i + 1);
                    }
                }
            }
        }
        return null;
    }

    private static String validateTrustedInterpreterUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty() || rawUrl.length() > 2048) return null;
        String candidate = rawUrl.trim();
        if (candidate.startsWith("//")) candidate = "https:" + candidate;
        try {
            URL u = new URL(candidate);
            if (!"https".equalsIgnoreCase(u.getProtocol())) return null;
            if (u.getUserInfo() != null) return null;
            String host = u.getHost() != null ? u.getHost().toLowerCase(Locale.ROOT) : "";
            String path = u.getPath() != null ? u.getPath() : "";
            if (!"www.google.com".equals(host) && !"www.gstatic.com".equals(host)) return null;
            if ("/botguard.js".equals(path) || ("www.google.com".equals(host) && TRUSTED_TH_PATH_PATTERN.matcher(path).matches())) {
                return candidate;
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static String stringToUint8Js(String input) {
        byte[] bytes = input.getBytes(StandardCharsets.UTF_8);
        StringBuilder sb = new StringBuilder("new Uint8Array([");
        for (int i = 0; i < Math.min(bytes.length, 1024); i++) {
            if (i > 0) sb.append(',');
            sb.append(bytes[i] & 0xFF);
        }
        sb.append("])");
        return sb.toString();
    }

    private static String base64ToUint8Js(String b64) throws Exception {
        String normalized = b64.replace('+', '-').replace('/', '_').replace('.', '=');
        byte[] bytes = Base64.decode(normalized, Base64.URL_SAFE);
        StringBuilder sb = new StringBuilder("new Uint8Array([");
        for (int i = 0; i < bytes.length; i++) {
            if (i > 0) sb.append(',');
            sb.append(bytes[i] & 0xFF);
        }
        sb.append("])");
        return sb.toString();
    }

    private static String httpGetText(String endpoint, String userAgent, String cookie, int connTimeout, int readTimeout) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(endpoint).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(connTimeout);
            conn.setReadTimeout(readTimeout);
            conn.setInstanceFollowRedirects(true);
            if (userAgent != null && !userAgent.isEmpty()) conn.setRequestProperty("User-Agent", userAgent);
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
            if (cookie != null && !cookie.isEmpty()) conn.setRequestProperty("Cookie", cookie);
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) throw new Exception("HTTP_" + status);
            try (InputStream is = new BufferedInputStream(conn.getInputStream());
                 ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = is.read(buf)) > 0) {
                    baos.write(buf, 0, n);
                    if (baos.size() > 6 * 1024 * 1024) break;
                }
                return baos.toString(StandardCharsets.UTF_8.name());
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String httpPostAttGet(
        String body,
        String userAgent,
        int connTimeout,
        int readTimeout
    ) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(ATT_GET_URL).openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(connTimeout);
            conn.setReadTimeout(readTimeout);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", userAgent);
            conn.setRequestProperty("Origin", "https://www.youtube.com");
            conn.setRequestProperty("Referer", "https://www.youtube.com/");
            conn.setRequestProperty("X-YouTube-Client-Name", "1");
            conn.setRequestProperty("X-YouTube-Client-Version", "2.20260708.00.00");
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
                os.flush();
            }
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) throw new Exception("HTTP_" + status);
            try (InputStream is = new BufferedInputStream(conn.getInputStream());
                 ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = is.read(buf)) > 0) {
                    baos.write(buf, 0, n);
                    if (baos.size() > 1024 * 1024) break;
                }
                return baos.toString(StandardCharsets.UTF_8.name());
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String httpPostRaw(
        String endpoint,
        String body,
        String contentType,
        String userAgent,
        String googApiKey,
        int connTimeout,
        int readTimeout
    ) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(endpoint).openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(connTimeout);
            conn.setReadTimeout(readTimeout);
            conn.setRequestProperty("Content-Type", contentType);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", userAgent);
            if (googApiKey != null && !googApiKey.isEmpty()) {
                conn.setRequestProperty("x-goog-api-key", googApiKey);
                conn.setRequestProperty("x-user-agent", "grpc-web-javascript/0.1");
            }
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
                os.flush();
            }
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) throw new Exception("HTTP_" + status);
            try (InputStream is = new BufferedInputStream(conn.getInputStream());
                 ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = is.read(buf)) > 0) {
                    baos.write(buf, 0, n);
                    if (baos.size() > 1024 * 1024) break;
                }
                return baos.toString(StandardCharsets.UTF_8.name());
            }
            } finally {
                if (conn != null) conn.disconnect();
            }
        }

        private static final String SOLVER_JS_BRIDGE = "PlayerJsBridge";

        private static PlayerJsSolver ensurePlayerSolverReady(Context ctx) {
            if (ctx == null) return null;
            String jsUrl = cachedPlayerJsUrl;
            if (jsUrl == null || jsUrl.isEmpty()) {
                jsUrl = ensurePlayerJsUrlFromIframeApi();
            }
            if (jsUrl == null || jsUrl.isEmpty()) {
                ensureWatchPageMeta(null);
                jsUrl = cachedPlayerJsUrl;
            }
            if (jsUrl == null || jsUrl.isEmpty()) return null;
            PlayerJsSolver cur = activePlayerSolver;
            if (cur != null && cur.isUsable(jsUrl)) {
                return cur;
            }
            synchronized (SOLVER_LOCK) {
                cur = activePlayerSolver;
                if (cur != null && cur.isUsable(jsUrl)) {
                    return cur;
                }
                if (cur != null) {
                    cur.close();
                    activePlayerSolver = null;
                }
                PlayerJsSolver created = PlayerJsSolver.createSync(ctx.getApplicationContext(), jsUrl);
                if (created != null && created.isUsable(jsUrl)) {
                    activePlayerSolver = created;
                    lastSolverUseAtMs = System.currentTimeMillis();
                    scheduleIdleTeardown();
                    return created;
                }
                if (created != null) {
                    created.close();
                }
                return null;
            }
        }

        public static String solveStreamUrl(Context ctx, String rawUrl, String signatureCipher) {
            String baseUrl = rawUrl != null ? rawUrl.trim() : "";
            String sigValue = "";
            String sigParam = "sig";
            if (baseUrl.isEmpty() && signatureCipher != null && !signatureCipher.trim().isEmpty()) {
                try {
                    String cipher = signatureCipher.trim();
                    for (String part : cipher.split("&")) {
                        int eq = part.indexOf('=');
                        if (eq <= 0) continue;
                        String k = java.net.URLDecoder.decode(part.substring(0, eq), "UTF-8");
                        String v = java.net.URLDecoder.decode(part.substring(eq + 1), "UTF-8");
                        if ("url".equals(k)) baseUrl = v;
                        else if ("s".equals(k)) sigValue = v;
                        else if ("sp".equals(k) && !v.isEmpty()) sigParam = v;
                    }
                } catch (Throwable ignored) {}
            }
            if (baseUrl.isEmpty() || !baseUrl.startsWith("http")) {
                return "";
            }

            String rawN = "";
            try {
                Matcher nm = Pattern.compile("[?&]n=([^&]+)").matcher(baseUrl);
                if (nm.find()) {
                    rawN = java.net.URLDecoder.decode(nm.group(1), "UTF-8");
                }
            } catch (Throwable ignored) {}

            if (sigValue.isEmpty() && rawN.isEmpty()) {
                return baseUrl;
            }

            String solvedN = "";
            if (sigValue.isEmpty() && !rawN.isEmpty()) {
                String cachedN = SOLVED_N_CACHE.get(rawN);
                if (cachedN != null && !cachedN.isEmpty()) {
                    solvedN = cachedN;
                }
            }

            String solvedSig = "";
            if ((!rawN.isEmpty() && solvedN.isEmpty()) || !sigValue.isEmpty()) {
                PlayerJsSolver solver = ensurePlayerSolverReady(ctx);
                if (solver != null) {
                    lastSolverUseAtMs = System.currentTimeMillis();
                    scheduleIdleTeardown();
                }
                if (solver != null) {
                    String jsonRes = solver.solve(rawN, sigValue);
                    if (jsonRes != null && !jsonRes.isEmpty()) {
                        try {
                            JSONObject obj = new JSONObject(jsonRes);
                            String nOut = obj.optString("n", "");
                            String sOut = obj.optString("sig", "");
                            if (!nOut.isEmpty() && !"null".equals(nOut)) {
                                solvedN = nOut;
                                if (!rawN.isEmpty() && !nOut.equals(rawN)) {
                                    if (SOLVED_N_CACHE.size() > 256) SOLVED_N_CACHE.clear();
                                    SOLVED_N_CACHE.put(rawN, solvedN);
                                }
                            }
                            if (!sOut.isEmpty() && !"null".equals(sOut)) {
                                solvedSig = sOut;
                            }
                            Log.w("SoundifyYT", "PlayerJsSolver nChanged=" + (!solvedN.isEmpty() && !solvedN.equals(rawN)) + " sigSolved=" + !solvedSig.isEmpty());
                        } catch (Throwable ignored) {}
                    }
                }
            }

            String outUrl = baseUrl;
            if (!solvedN.isEmpty() && !rawN.isEmpty()) {
                try {
                    String encN = java.net.URLEncoder.encode(solvedN, "UTF-8");
                    outUrl = outUrl.replaceAll("([?&]n=)[^&]*", "$1" + Matcher.quoteReplacement(encN));
                } catch (Throwable ignored) {}
            }
            if (!solvedSig.isEmpty()) {
                try {
                    String encSig = java.net.URLEncoder.encode(solvedSig, "UTF-8");
                    String encParam = java.net.URLEncoder.encode(sigParam, "UTF-8");
                    if (!outUrl.contains("&" + encParam + "=") && !outUrl.contains("?" + encParam + "=")) {
                        outUrl += (outUrl.contains("?") ? "&" : "?") + encParam + "=" + encSig;
                    }
                } catch (Throwable ignored) {}
            }
            return outUrl;
        }

        private static final class PlayerJsSolver {
            private final String jsUrl;
            private final WebView webView;
            private final CountDownLatch readyLatch = new CountDownLatch(1);
            private final AtomicBoolean closed = new AtomicBoolean(false);
            private final AtomicBoolean dead = new AtomicBoolean(false);
            private final AtomicBoolean ready = new AtomicBoolean(false);
            private final AtomicLong reqSeq = new AtomicLong(0L);
            private final ConcurrentHashMap<String, MinterInstance.TokenWaiter> pending = new ConcurrentHashMap<>();
            private final long createdAtMs = System.currentTimeMillis();

            @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
            private PlayerJsSolver(Context appCtx, String jsUrl) {
                this.jsUrl = jsUrl;
                final AtomicReference<WebView> wvRef = new AtomicReference<>();
                final CountDownLatch createLatch = new CountDownLatch(1);
                Runnable createTask = () -> {
                    try {
                        WebView wv = new WebView(appCtx);
                        WebSettings ws = wv.getSettings();
                        ws.setJavaScriptEnabled(true);
                        ws.setBlockNetworkLoads(true);
                        ws.setMediaPlaybackRequiresUserGesture(true);
                        ws.setAllowFileAccess(false);
                        ws.setAllowContentAccess(false);
                        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                        ws.setJavaScriptCanOpenWindowsAutomatically(false);
                        ws.setSupportMultipleWindows(false);
                        wv.addJavascriptInterface(this, SOLVER_JS_BRIDGE);
                        wv.setWebViewClient(new WebViewClient() {
                            @Override
                            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                                dead.set(true);
                                readyLatch.countDown();
                                return true;
                            }
                        });
                        wvRef.set(wv);
                    } catch (Throwable ignored) {
                        dead.set(true);
                    } finally {
                        createLatch.countDown();
                    }
                };
                if (Looper.myLooper() == Looper.getMainLooper()) {
                    createTask.run();
                } else {
                    MAIN_HANDLER.post(createTask);
                    try {
                        createLatch.await(3000L, TimeUnit.MILLISECONDS);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                    }
                }
                this.webView = wvRef.get();
            }

            static PlayerJsSolver createSync(Context appCtx, String jsUrl) {
                PlayerJsSolver solver = new PlayerJsSolver(appCtx, jsUrl);
                if (solver.webView == null || solver.dead.get()) return null;
                solver.startInit();
                try {
                    solver.readyLatch.await(10_000L, TimeUnit.MILLISECONDS);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
                return solver.isUsable(jsUrl) ? solver : null;
            }

            private void startInit() {
                ENGINE_EXECUTOR.execute(() -> {
                    try {
                        String fullJsUrl = jsUrl.startsWith("http") ? jsUrl : ("https://www.youtube.com" + jsUrl);
                        String baseJs = httpGetText(fullJsUrl, WATCH_WEB_USER_AGENT, CONSENT_COOKIE, 5000, 8000);
                        try {
                            Matcher stsM = BASE_JS_STS_PATTERN.matcher(baseJs);
                            if (stsM.find()) {
                                int parsedSts = Integer.parseInt(stsM.group(1));
                                if (parsedSts > 10000) {
                                    cachedSts = parsedSts;
                                    Log.w("SoundifyYT", "PlayerJsSolver sts=" + parsedSts);
                                }
                            }
                        } catch (Throwable ignored) {}
                        String patched = buildPatchedSolverJs(baseJs);
                        if (patched == null || patched.isEmpty()) {
                            Log.w("SoundifyYT", "PlayerJsSolver patch failed for " + jsUrl);
                            readyLatch.countDown();
                            return;
                        }
                        String safeScript = patched.replace("</script", "<\\/script");
                        String html =
                            "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><script>\n"
                                + "try {\n"
                                + safeScript
                                + "\n} catch (e) {}\n"
                                + "try { " + SOLVER_JS_BRIDGE + ".onSolverReady(typeof window.__sfSolve === 'function'); } catch (e) {}\n"
                                + "</script></body></html>";
                        MAIN_HANDLER.post(() -> {
                            if (closed.get() || dead.get()) {
                                readyLatch.countDown();
                                return;
                            }
                            try {
                                webView.loadDataWithBaseURL("https://www.youtube.com", html, "text/html", "utf-8", null);
                            } catch (Throwable ignored) {
                                dead.set(true);
                                readyLatch.countDown();
                            }
                        });
                    } catch (Throwable ex) {
                        Log.w("SoundifyYT", "PlayerJsSolver load err=" + ex.getMessage());
                        readyLatch.countDown();
                    }
                });
            }

            @JavascriptInterface
            public void onSolverReady(boolean ok) {
                Log.w("SoundifyYT", "PlayerJsSolver ready=" + ok + " url=" + jsUrl);
                ready.set(ok);
                readyLatch.countDown();
            }

            @JavascriptInterface
            public void onSolveResult(String key, String json) {
                MinterInstance.TokenWaiter w = pending.remove(key);
                if (w != null) {
                    w.token = json != null ? json : "";
                    w.latch.countDown();
                }
            }

            boolean isUsable(String targetJsUrl) {
                return !closed.get()
                    && !dead.get()
                    && ready.get()
                    && targetJsUrl != null
                    && targetJsUrl.equals(jsUrl)
                    && (System.currentTimeMillis() - createdAtMs) < WATCH_META_TTL_MS;
            }

            String solve(String nVal, String sigVal) {
                if (closed.get() || dead.get() || !ready.get()) return "";
                final String key = String.valueOf(reqSeq.incrementAndGet());
                final MinterInstance.TokenWaiter w = new MinterInstance.TokenWaiter();
                pending.put(key, w);
                final String jsCall =
                    "(function(){try{var r=window.__sfSolve("
                        + JSONObject.quote(nVal != null ? nVal : "")
                        + ","
                        + JSONObject.quote(sigVal != null ? sigVal : "")
                        + ");"
                        + SOLVER_JS_BRIDGE + ".onSolveResult(" + JSONObject.quote(key) + ", r);"
                        + "}catch(e){"
                        + SOLVER_JS_BRIDGE + ".onSolveResult(" + JSONObject.quote(key) + ", '');"
                        + "}})();";
                MAIN_HANDLER.post(() -> {
                    if (closed.get() || dead.get()) {
                        w.latch.countDown();
                        return;
                    }
                    try {
                        webView.evaluateJavascript(jsCall, null);
                    } catch (Throwable ignored) {
                        w.latch.countDown();
                    }
                });
                try {
                    w.latch.await(2500L, TimeUnit.MILLISECONDS);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                } finally {
                    pending.remove(key);
                }
                return w.token != null ? w.token : "";
            }

            void close() {
                if (!closed.compareAndSet(false, true)) return;
                ready.set(false);
                readyLatch.countDown();
                MAIN_HANDLER.post(() -> {
                    try {
                        if (webView != null) {
                            webView.stopLoading();
                            webView.removeJavascriptInterface(SOLVER_JS_BRIDGE);
                            webView.destroy();
                        }
                    } catch (Throwable ignored) {}
                });
            }
        }

        private static String buildPatchedSolverJs(String baseJs) {
            if (baseJs == null || baseJs.isEmpty()) return null;
            int searchHeadLen = Math.min(baseJs.length(), 240_000);
            String head = baseJs.substring(0, searchHeadLen);

            int iSet = -1;
            int iAlr = -1;
            int iYes = -1;
            int splitIdx = 0;
            while ((splitIdx = head.indexOf(".split(", splitIdx)) >= 0) {
                int qEnd = splitIdx - 1;
                if (qEnd > 20) {
                    char quoteChar = head.charAt(qEnd);
                    if (quoteChar == '\'' || quoteChar == '"') {
                        int qStart = findJsStringLiteralStart(head, qEnd, quoteChar);
                        int parenClose = head.indexOf(')', splitIdx + 7);
                        if (qStart >= 0 && parenClose > splitIdx + 7 && (parenClose - (splitIdx + 7)) <= 16) {
                            String rawDelimLiteral = head.substring(splitIdx + 7, parenClose).trim();
                            if (rawDelimLiteral.length() >= 2) {
                                String rawStr = decodeJsStringLiteral(head.substring(qStart + 1, qEnd));
                                String rawDelim = decodeJsStringLiteral(rawDelimLiteral.substring(1, rawDelimLiteral.length() - 1));
                                if (!rawDelim.isEmpty() && rawStr.length() > 2000) {
                                    String[] pool = rawStr.split(Pattern.quote(rawDelim), -1);
                                    if (pool.length > 400) {
                                        int cSet = indexOfExact(pool, "set");
                                        int cAlr = indexOfExact(pool, "alr");
                                        int cYes = indexOfExact(pool, "yes");
                                        if (cSet >= 0 && cAlr >= 0 && cYes >= 0) {
                                            iSet = cSet;
                                            iAlr = cAlr;
                                            iYes = cYes;
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                splitIdx += 7;
            }

            int hitIdx = -1;
            int xorKey = -1;
            String fnName = "";
            String fnBodyStart = "";
            Pattern fnPat = Pattern.compile("(?:^|[;\\n,])\\s*([a-zA-Z0-9_$.]+)\\s*=\\s*function\\s*\\([^)]*\\)\\s*\\{([^}]*)$");

            if (iSet >= 0 && iAlr >= 0 && iYes >= 0) {
                int d1 = iSet ^ iAlr;
                int d2 = iAlr ^ iYes;
                Pattern xorCallPat = Pattern.compile(
                    "\\[[a-zA-Z0-9_$.]+\\[(?:\\w+\\^(\\d+)|(\\d+)\\^\\w+|(\\d+))\\]\\]\\([a-zA-Z0-9_$.]+\\[(?:\\w+\\^(\\d+)|(\\d+)\\^\\w+|(\\d+))\\],\\s*[a-zA-Z0-9_$.]+\\[(?:\\w+\\^(\\d+)|(\\d+)\\^\\w+|(\\d+))\\]\\)"
                );
                Matcher xm = xorCallPat.matcher(baseJs);
                while (xm.find()) {
                    int a = firstPresentInt(xm, 1, 2, 3);
                    int b = firstPresentInt(xm, 4, 5, 6);
                    int c = firstPresentInt(xm, 7, 8, 9);
                    if (a >= 0 && b >= 0 && c >= 0 && (a ^ b) == d1 && (b ^ c) == d2) {
                        int mStart = xm.start();
                        String ctxBefore = baseJs.substring(Math.max(0, mStart - 260), mStart);
                        if (!ctxBefore.contains("new ") || (!ctxBefore.contains(",!0)") && !ctxBefore.contains(",true)"))) {
                            continue;
                        }
                        String before = baseJs.substring(Math.max(0, mStart - 500), mStart);
                        Matcher fm = fnPat.matcher(before);
                        String candFn = "";
                        String candBody = "";
                        while (fm.find()) {
                            candFn = fm.group(1);
                            candBody = fm.group(2);
                        }
                        if (!candFn.isEmpty()) {
                            hitIdx = mStart;
                            xorKey = a ^ iSet;
                            fnName = candFn;
                            fnBodyStart = candBody;
                            break;
                        }
                    }
                }
            }

            if (hitIdx < 0) {
                Matcher plainM = Pattern.compile("\\.set\\(\\s*[\"']alr[\"']\\s*,\\s*[\"']yes[\"']\\s*\\)").matcher(baseJs);
                while (plainM.find()) {
                    int mStart = plainM.start();
                    String ctxSlice = baseJs.substring(Math.max(0, mStart - 260), mStart);
                    if (!ctxSlice.contains("new ") || (!ctxSlice.contains(",!0)") && !ctxSlice.contains(",true)") && !ctxSlice.contains("!0"))) {
                        continue;
                    }
                    String before = baseJs.substring(Math.max(0, mStart - 500), mStart);
                    Matcher fm = fnPat.matcher(before);
                    String candFn = "";
                    String candBody = "";
                    while (fm.find()) {
                        candFn = fm.group(1);
                        candBody = fm.group(2);
                    }
                    if (!candFn.isEmpty()) {
                        hitIdx = mStart;
                        xorKey = -1;
                        fnName = candFn;
                        fnBodyStart = candBody;
                        break;
                    }
                }
            }
            if (hitIdx < 0 || fnName.isEmpty()) return null;

            String slotInit = "";
            if (xorKey >= 0) {
                Matcher sm = Pattern.compile("=\\s*([a-zA-Z0-9_$.]+\\[\\d+\\])\\s*(?:([%^+&|-])\\s*(\\d+))?").matcher(fnBodyStart);
                if (sm.find()) {
                    String slot = sm.group(1);
                    String op = sm.group(2);
                    String valStr = sm.group(3);
                    if (op == null || valStr == null) {
                        slotInit = slot + "=" + xorKey + ";";
                    } else {
                        int val = Integer.parseInt(valStr);
                        if ("%".equals(op)) {
                            slotInit = slot + "=" + (val > xorKey ? xorKey : xorKey + val) + ";";
                        } else if ("^".equals(op)) {
                            slotInit = slot + "=" + (xorKey ^ val) + ";";
                        } else if ("+".equals(op)) {
                            slotInit = slot + "=" + (xorKey - val) + ";";
                        } else if ("-".equals(op)) {
                            slotInit = slot + "=" + (xorKey + val) + ";";
                        } else {
                            slotInit = slot + "=" + xorKey + ";";
                        }
                    }
                }
            }

            int lastClose = baseJs.lastIndexOf("})(_yt_player)");
            if (lastClose < 0) return null;
            String exportCode =
                ";window.__sfSolve=function(nVal,sigVal){"
                    + slotInit
                    + "var u=" + fnName + "(\"https://youtube.com/watch?v=sf\",\"s\",sigVal?encodeURIComponent(sigVal):undefined);"
                    + "if(nVal)u.set(\"n\",nVal);"
                    + "var pr=Object.getPrototypeOf(u);"
                    + "var ks=Object.keys(pr).concat(Object.getOwnPropertyNames(pr));"
                    + "for(var i=0;i<ks.length;i++){var k=ks[i];if(k!==\"constructor\"&&k!==\"set\"&&k!==\"get\"&&k!==\"clone\"&&typeof u[k]===\"function\"){u[k]();break;}}"
                    + "return JSON.stringify({n:u.get(\"n\")||null,sig:u.get(\"s\")?decodeURIComponent(u.get(\"s\")):null});"
                    + "};";
            Log.w("SoundifyYT", "PlayerJsSolver matched fn=" + fnName + " key=" + xorKey + " idx=" + hitIdx);
            return baseJs.substring(0, lastClose) + exportCode + baseJs.substring(lastClose);
        }

        private static int findJsStringLiteralStart(String s, int endQuotePos, char quoteChar) {
            for (int i = endQuotePos - 1; i >= 0; i--) {
                if (s.charAt(i) == quoteChar) {
                    int backslashes = 0;
                    for (int j = i - 1; j >= 0 && s.charAt(j) == '\\'; j--) {
                        backslashes++;
                    }
                    if ((backslashes & 1) == 0) {
                        return i;
                    }
                }
            }
            return -1;
        }

        private static String decodeJsStringLiteral(String raw) {
            if (raw == null || raw.isEmpty()) return "";
            StringBuilder out = new StringBuilder(raw.length());
            for (int i = 0; i < raw.length(); i++) {
                char c = raw.charAt(i);
                if (c != '\\' || i + 1 >= raw.length()) {
                    out.append(c);
                    continue;
                }
                char next = raw.charAt(++i);
                if (next == 'n') out.append('\n');
                else if (next == 'r') out.append('\r');
                else if (next == 't') out.append('\t');
                else if (next == 'x' && i + 2 < raw.length()) {
                    try {
                        out.append((char) Integer.parseInt(raw.substring(i + 1, i + 3), 16));
                        i += 2;
                    } catch (NumberFormatException e) {
                        out.append(next);
                    }
                } else if (next == 'u' && i + 4 < raw.length()) {
                    try {
                        out.append((char) Integer.parseInt(raw.substring(i + 1, i + 5), 16));
                        i += 4;
                    } catch (NumberFormatException e) {
                        out.append(next);
                    }
                } else {
                    out.append(next);
                }
            }
            return out.toString();
        }

        private static int indexOfExact(String[] arr, String target) {
            for (int i = 0; i < arr.length; i++) {
                if (target.equals(arr[i])) return i;
            }
            return -1;
        }

        private static int firstPresentInt(Matcher m, int g1, int g2, int g3) {
            for (int g : new int[] {g1, g2, g3}) {
                String s = m.group(g);
                if (s != null && !s.isEmpty()) {
                    try {
                        return Integer.parseInt(s);
                    } catch (NumberFormatException ignored) {}
                }
            }
            return -1;
        }
}
