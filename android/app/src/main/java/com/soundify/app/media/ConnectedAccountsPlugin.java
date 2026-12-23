package com.soundify.app.media;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Dialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Native On-Device Connected Accounts & Cloud Playlist Bridge for YouTube / YouTube Music,
 * SoundCloud, and Spotify. Runs 100% locally on the user's phone via official session cookies/tokens.
 */
@CapacitorPlugin(name = "ConnectedAccounts")
public class ConnectedAccountsPlugin extends Plugin {

    private static final String PREFS_NAME = "soundify_connected_accounts_v1";
    private static final String CHROME_MOBILE_UA =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    private static final String WEB_DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static final ExecutorService IO_EXECUTOR = Executors.newCachedThreadPool();

    private static final class LazyPatterns {
        static final Pattern YT_VIDEO_ID_PATTERN = Pattern.compile("^[a-zA-Z0-9_-]{11}$");
        static final Pattern DURATION_COLON_PATTERN = Pattern.compile("(\\d+):(\\d{2})(?::(\\d{2}))?");
        static final Pattern SP_SESSION_JSON_PATTERN =
            Pattern.compile("<script[^>]*id=[\"']session[\"'][^>]*>([\\s\\S]*?)</script>", Pattern.CASE_INSENSITIVE);
        static final Pattern SP_EMBED_NEXT_DATA_PATTERN =
            Pattern.compile("<script[^>]*id=[\"']__NEXT_DATA__[\"'][^>]*>([\\s\\S]*?)</script>", Pattern.CASE_INSENSITIVE);
    }

    private static final Set<String> ALLOWED_API_HOSTS = Set.of(
        "music.youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "api-v2.soundcloud.com",
        "api.soundcloud.com",
        "m.soundcloud.com",
        "soundcloud.com",
        "api.spotify.com",
        "api-partner.spotify.com",
        "open.spotify.com"
    );

    private static final String KEYSTORE_ALIAS = "soundify_connected_vault_v1";
    private static final String ENC_PREFIX = "enc:v1:";
    private static final String APP_ENC_PREFIX = "enc:appv1:";
    private static final String APP_VAULT_KEY_PREF = "_app_vault_aes256_b64";
    private static final String SP_PLAYLISTS_PREF = "sp_cached_playlists_json";
    private static final String SC_PLAYLISTS_PREF = "sc_cached_playlists_json";
    private static final long SPOTIFY_TOKEN_TTL_MS = 40 * 60 * 1000L;
    private static final long SPOTIFY_WEB_API_COOLDOWN_MS = 90_000L;
    private static final int SPOTIFY_COVER_CACHE_MAX_ENTRIES = 1200;
    private static volatile long spotifyWebApiCooldownUntilMs = 0L;
    private static final Map<String, String> SPOTIFY_TRACK_COVER_CACHE = Collections.synchronizedMap(
        new LinkedHashMap<String, String>(256, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, String> eldest) {
                return size() > SPOTIFY_COVER_CACHE_MAX_ENTRIES;
            }
        }
    );

    private static synchronized SecretKey getOrCreateVaultKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEYSTORE_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEYSTORE_ALIAS, null);
            if (!(entry instanceof KeyStore.SecretKeyEntry)) {
                throw new IllegalStateException("Account key unavailable");
            }
            return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(
            new KeyGenParameterSpec.Builder(
                KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        return kg.generateKey();
    }

    // Read-only compatibility for older installations. Never persist new key material.
    private SecretKey legacyAppKey(Context ctx) {
        byte[] decoded = Base64.decode(getPrefs(ctx).getString(APP_VAULT_KEY_PREF, ""), Base64.NO_WRAP);
        if (decoded.length != 32) throw new IllegalStateException("Legacy key unavailable");
        return new SecretKeySpec(decoded, "AES");
    }

    private String encryptWithKey(String prefix, SecretKey key, String plain) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] iv = cipher.getIV();
        byte[] ct = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        return prefix
            + Base64.encodeToString(iv, Base64.NO_WRAP)
            + ":"
            + Base64.encodeToString(ct, Base64.NO_WRAP);
    }

    private String decryptWithKey(String prefix, SecretKey key, String stored) throws Exception {
        String rest = stored.substring(prefix.length());
        int sep = rest.indexOf(':');
        if (sep <= 0) return "";
        byte[] iv = Base64.decode(rest.substring(0, sep), Base64.NO_WRAP);
        byte[] ct = Base64.decode(rest.substring(sep + 1), Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
        return new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
    }

    private synchronized void putProtectedSecret(Context ctx, String prefKey, String plain) {
        if (plain == null || plain.isEmpty()) return;
        try {
            String encrypted = encryptWithKey(ENC_PREFIX, getOrCreateVaultKey(), plain);
            getPrefs(ctx).edit().putString(prefKey, encrypted).apply();
        } catch (Exception unavailable) {
            // Preserve existing entries. Temporary provider errors must not replace a shared key.
            android.util.Log.w(TAG, "Could not persist protected account data");
        }
    }

    /**
     * Read-only helper allowing sibling native plugins (e.g. YouTubeDirectPlugin global playlist search)
     * to reuse the authenticated Spotify web bearer token stored in this plugin's vault.
     */
    public static String getCachedSpotifyBearer(Context ctx) {
        if (ctx == null) return "";
        try {
            SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String raw = prefs.getString("sp_bearer", "");
            if (raw == null || raw.isEmpty()) return "";
            if (!raw.startsWith(ENC_PREFIX)) {
                return raw.startsWith(APP_ENC_PREFIX) ? "" : raw.trim();
            }
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (!ks.containsAlias(KEYSTORE_ALIAS)) return "";
            KeyStore.Entry entry = ks.getEntry(KEYSTORE_ALIAS, null);
            if (!(entry instanceof KeyStore.SecretKeyEntry)) return "";
            SecretKey key = ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            String rest = raw.substring(ENC_PREFIX.length());
            int sep = rest.indexOf(':');
            if (sep <= 0) return "";
            byte[] iv = Base64.decode(rest.substring(0, sep), Base64.NO_WRAP);
            byte[] ct = Base64.decode(rest.substring(sep + 1), Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(ct), StandardCharsets.UTF_8).trim();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private synchronized String getProtectedSecret(Context ctx, String prefKey) {
        String raw = getPrefs(ctx).getString(prefKey, "");
        if (raw == null || raw.isEmpty()) return "";
        try {
            if (raw.startsWith(ENC_PREFIX)) return decryptWithKey(ENC_PREFIX, getOrCreateVaultKey(), raw);
            String plain = raw.startsWith(APP_ENC_PREFIX)
                ? decryptWithKey(APP_ENC_PREFIX, legacyAppKey(ctx), raw) : raw;
            putProtectedSecret(ctx, prefKey, plain);
            return plain;
        } catch (Exception unavailable) {
            return "";
        }
    }

    private synchronized void migrateAccountStorage(Context ctx) {
        SharedPreferences prefs = getPrefs(ctx);
        String[] fields = {"sc_oauth_token", "sp_dc", "sp_bearer", "sp_client_token",
            SC_PLAYLISTS_PREF, SP_PLAYLISTS_PREF};
        for (String field : fields) {
            String value = prefs.getString(field, "");
            if (value != null && !value.isEmpty() && !value.startsWith(ENC_PREFIX)) {
                getProtectedSecret(ctx, field);
            }
        }
        if (!prefs.contains(APP_VAULT_KEY_PREF)) return;
        for (Object value : prefs.getAll().values()) {
            if (value instanceof String && ((String) value).startsWith(APP_ENC_PREFIX)) return;
        }
        prefs.edit().remove(APP_VAULT_KEY_PREF).apply();
    }

    private static String sanitizeSignInUserAgent(String baseUa) {
        if (baseUa == null || baseUa.trim().isEmpty()) return CHROME_MOBILE_UA;
        return baseUa.replace("; wv)", ")").replace("; wv;", ";").replace(" wv)", ")");
    }

    private static boolean isAllowedSignInUrl(String platform, String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            Uri uri = Uri.parse(rawUrl.trim());
            String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
            if (!"https".equals(scheme)) return false;
            String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
            if (host.isEmpty()) return false;
            if ("youtube".equals(platform)) {
                return host.equals("accounts.google.com")
                    || host.endsWith(".google.com")
                    || host.equals("youtube.com")
                    || host.endsWith(".youtube.com")
                    || host.endsWith(".gstatic.com")
                    || host.endsWith(".googleusercontent.com");
            }
            if ("soundcloud".equals(platform)) {
                return host.equals("soundcloud.com")
                    || host.endsWith(".soundcloud.com")
                    || host.equals("accounts.google.com")
                    || host.endsWith(".google.com")
                    || host.equals("appleid.apple.com")
                    || host.endsWith(".facebook.com");
            }
            if ("spotify".equals(platform)) {
                return host.equals("spotify.com")
                    || host.endsWith(".spotify.com")
                    || host.equals("accounts.google.com")
                    || host.endsWith(".google.com")
                    || host.equals("appleid.apple.com")
                    || host.endsWith(".facebook.com");
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private static String upgradeArtworkUrl(String url) {
        if (url == null || url.isEmpty()) return "";
        if (url.contains("lh3.googleusercontent.com") || url.contains("yt3.ggpht.com") || url.contains("yt3.googleusercontent.com")) {
            if (url.matches(".*=w\\d+-h\\d+.*")) {
                return url.replaceAll("=w\\d+-h\\d+[^/?&]*", "=w544-h544-l90-rj");
            }
            if (url.matches(".*=s\\d+[^/?&]*")) {
                return url.replaceAll("=s\\d+[^/?&]*", "=s512-c-k-c0x00ffffff-no-rj");
            }
        }
        return url;
    }

    private static String urlEncode(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        try {
            return URLEncoder.encode(raw, "UTF-8");
        } catch (Throwable ignored) {
            return raw;
        }
    }

    private static String sanitizeHttpsUrl(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.startsWith("//")) {
            trimmed = "https:" + trimmed;
        }
        if (trimmed.startsWith("http://")) {
            trimmed = "https://" + trimmed.substring(7);
        }
        if (!trimmed.startsWith("https://")) return "";
        if (trimmed.contains("no_thumbnail.jpg")) return "";
        return upgradeArtworkUrl(trimmed);
    }

    private SharedPreferences getPrefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static String extractCookieValue(String cookieHeader, String key) {
        if (cookieHeader == null || cookieHeader.isEmpty() || key == null) return "";
        String target = key + "=";
        for (String part : cookieHeader.split(";")) {
            String t = part.trim();
            if (t.startsWith(target)) {
                String v = t.substring(target.length()).trim();
                if (!v.isEmpty() && !"null".equalsIgnoreCase(v) && !"undefined".equalsIgnoreCase(v)) {
                    return v;
                }
            }
        }
        return "";
    }

    private static String getCookieSafely(String url) {
        try {
            CookieManager cm = CookieManager.getInstance();
            return cm != null ? (cm.getCookie(url) != null ? cm.getCookie(url) : "") : "";
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static String cleanCookieValue(String raw, boolean decodePercent) {
        if (raw == null) return "";
        String v = raw.trim();
        if (v.length() >= 2 && v.startsWith("\"") && v.endsWith("\"")) {
            v = v.substring(1, v.length() - 1).trim();
        }
        if (decodePercent && v.contains("%")) {
            try {
                v = URLDecoder.decode(v, "UTF-8").trim();
            } catch (Throwable ignored) {}
        }
        return v;
    }

    private String getSoundCloudOAuthToken(Context ctx) {
        for (String dom : new String[]{
            "https://soundcloud.com",
            "https://m.soundcloud.com",
            "https://secure.soundcloud.com",
            "https://api-v2.soundcloud.com",
            "https://api.soundcloud.com"
        }) {
            String val = cleanCookieValue(extractCookieValue(getCookieSafely(dom), "oauth_token"), true);
            if (!val.isEmpty()) {
                putProtectedSecret(ctx, "sc_oauth_token", val);
                return val;
            }
        }
        return cleanCookieValue(getProtectedSecret(ctx, "sc_oauth_token"), true);
    }

    private String getSpotifySpDc(Context ctx) {
        for (String dom : new String[]{
            "https://open.spotify.com",
            "https://accounts.spotify.com",
            "https://spotify.com"
        }) {
            String val = cleanCookieValue(extractCookieValue(getCookieSafely(dom), "sp_dc"), false);
            if (!val.isEmpty()) {
                putProtectedSecret(ctx, "sp_dc", val);
                return val;
            }
        }
        return cleanCookieValue(getProtectedSecret(ctx, "sp_dc"), false);
    }

    private boolean isPlatformSignedIn(Context ctx, String platform) {
        if ("youtube".equals(platform)) {
            return YouTubeDirectPlugin.hasSignedInYouTubeCookiePublic();
        }
        if ("soundcloud".equals(platform)) {
            return !getSoundCloudOAuthToken(ctx).isEmpty();
        }
        if ("spotify".equals(platform)) {
            String cachedBearer = getProtectedSecret(ctx, "sp_bearer");
            return !getSpotifySpDc(ctx).isEmpty() || !cachedBearer.isEmpty();
        }
        return false;
    }

    private JSObject buildPlatformStatusObject(Context ctx, String platform) {
        SharedPreferences prefs = getPrefs(ctx);
        boolean signedIn = isPlatformSignedIn(ctx, platform);
        JSObject obj = new JSObject();
        obj.put("platform", platform);
        obj.put("signedIn", signedIn);
        if (signedIn) {
            obj.put("displayName", prefs.getString(platform + "_display_name", ""));
            obj.put("handle", prefs.getString(platform + "_handle", ""));
            obj.put("avatarUrl", prefs.getString(platform + "_avatar_url", ""));
        } else {
            obj.put("displayName", "");
            obj.put("handle", "");
            obj.put("avatarUrl", "");
        }
        return obj;
    }

    private JSObject buildAllStatuses(Context ctx) {
        JSObject accounts = new JSObject();
        accounts.put("youtube", buildPlatformStatusObject(ctx, "youtube"));
        accounts.put("soundcloud", buildPlatformStatusObject(ctx, "soundcloud"));
        accounts.put("spotify", buildPlatformStatusObject(ctx, "spotify"));
        return accounts;
    }

    private void savePlatformProfile(Context ctx, String platform, String displayName, String handle, String avatarUrl) {
        getPrefs(ctx).edit()
            .putString(platform + "_display_name", displayName != null ? displayName.trim() : "")
            .putString(platform + "_handle", handle != null ? handle.trim() : "")
            .putString(platform + "_avatar_url", sanitizeHttpsUrl(avatarUrl))
            .apply();
    }

    private void clearPlatformSession(Context ctx, String platform) {
        SharedPreferences.Editor ed = getPrefs(ctx).edit()
            .remove(platform + "_display_name")
            .remove(platform + "_handle")
            .remove(platform + "_avatar_url");

        try {
            CookieManager cm = CookieManager.getInstance();
            if ("youtube".equals(platform)) {
                YouTubeDirectPlugin.clearYouTubeSignInStatic();
            } else if ("soundcloud".equals(platform)) {
                ed.remove("sc_oauth_token")
                    .remove("sc_user_id")
                    .remove("sc_likes_count")
                    .remove(SC_PLAYLISTS_PREF);
                if (cm != null) {
                    String[] scDomains = new String[]{"https://soundcloud.com", "https://.soundcloud.com", "https://m.soundcloud.com"};
                    String[] scCookies = new String[]{"oauth_token", "sc_anonymous_id", "_soundcloud_session"};
                    for (String d : scDomains) {
                        for (String c : scCookies) {
                            cm.setCookie(d, c + "=; Max-Age=0; Path=/; Secure");
                        }
                    }
                    cm.flush();
                }
            } else if ("spotify".equals(platform)) {
                ed.remove("sp_dc")
                    .remove("sp_bearer")
                    .remove("sp_client_token")
                    .remove("sp_bearer_at")
                    .remove(SP_PLAYLISTS_PREF);
                synchronized (spotifyPathfinderCache) {
                    spotifyPathfinderCache.clear();
                }
                if (cm != null) {
                    String[] spDomains = new String[]{"https://open.spotify.com", "https://accounts.spotify.com", "https://.spotify.com"};
                    String[] spCookies = new String[]{"sp_dc", "sp_key", "sp_t", "__Host-sp_csrf_sid"};
                    for (String d : spDomains) {
                        for (String c : spCookies) {
                            cm.setCookie(d, c + "=; Max-Age=0; Path=/; Secure");
                        }
                    }
                    cm.flush();
                }
            }
        } catch (Throwable ignored) {}
        // Do not hold the vault lock while acquiring the Spotify cache lock.
        synchronized (this) {
            ed.apply();
        }
    }

    private static String httpRequest(
        String method,
        String urlStr,
        Map<String, String> headers,
        String bodyStr,
        int connectTimeoutMs,
        int readTimeoutMs
    ) throws Exception {
        URL parsed = new URL(urlStr);
        String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.ROOT) : "";
        if (!"https".equalsIgnoreCase(parsed.getProtocol()) || !ALLOWED_API_HOSTS.contains(host)) {
            throw new SecurityException("Disallowed target host: " + host);
        }
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) parsed.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setInstanceFollowRedirects(true);
            if (headers != null) {
                for (Map.Entry<String, String> e : headers.entrySet()) {
                    conn.setRequestProperty(e.getKey(), e.getValue());
                }
            }
            if (bodyStr != null) {
                conn.setDoOutput(true);
                byte[] payload = bodyStr.getBytes(StandardCharsets.UTF_8);
                conn.setFixedLengthStreamingMode(payload.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payload);
                }
            }
            int code = conn.getResponseCode();
            InputStream stream = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
            StringBuilder sb = new StringBuilder();
            if (stream != null) {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        sb.append(line).append('\n');
                    }
                }
            }
            if (code < 200 || code >= 300) {
                throw new RuntimeException("HTTP_" + code + ": " + sb.toString());
            }
            return sb.toString();
        } finally {
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Throwable ignored) {}
            }
        }
    }

    @PluginMethod
    public void getConnectedAccountsStatus(PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        migrateAccountStorage(ctx);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("accounts", buildAllStatuses(ctx));
        call.resolve(ret);
    }

    @PluginMethod
    public void disconnectAccount(PluginCall call) {
        String platform = call.getString("platform", "").trim().toLowerCase(Locale.ROOT);
        if (!"youtube".equals(platform) && !"soundcloud".equals(platform) && !"spotify".equals(platform)) {
            call.reject("Unsupported platform");
            return;
        }
        Context ctx = getContext().getApplicationContext();
        clearPlatformSession(ctx, platform);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("platform", platform);
        ret.put("accounts", buildAllStatuses(ctx));
        call.resolve(ret);
    }

    @SuppressLint("SetJavaScriptEnabled")
    @PluginMethod
    public void connectAccount(final PluginCall call) {
        final String platform = call.getString("platform", "").trim().toLowerCase(Locale.ROOT);
        final String lang = call.getString("lang", "fa").trim().toLowerCase(Locale.ROOT);
        if (!"youtube".equals(platform) && !"soundcloud".equals(platform) && !"spotify".equals(platform)) {
            call.reject("Unsupported platform");
            return;
        }

        final Activity act = getActivity();
        if (act == null || act.isFinishing()) {
            call.reject("Activity unavailable");
            return;
        }

        act.runOnUiThread(() -> {
            final AtomicBoolean resolvedOnce = new AtomicBoolean(false);
            final AtomicBoolean spFinalizeDelayed = new AtomicBoolean(false);
            final AtomicReference<String> capturedBearer = new AtomicReference<>("");
            final AtomicReference<String> capturedClientToken = new AtomicReference<>("");
            final AtomicReference<String> capturedScOAuth = new AtomicReference<>("");
            final Context appCtx = act.getApplicationContext();

            try {
                final Dialog dialog = new Dialog(act, android.R.style.Theme_DeviceDefault_NoActionBar_Fullscreen);
                if (dialog.getWindow() != null) {
                    dialog.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
                }
                LinearLayout root = new LinearLayout(act);
                root.setOrientation(LinearLayout.VERTICAL);
                root.setBackgroundColor(Color.parseColor("#0B0C10"));
                root.setLayoutDirection("fa".equals(lang) ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);

                LinearLayout header = new LinearLayout(act);
                header.setOrientation(LinearLayout.HORIZONTAL);
                header.setGravity(Gravity.CENTER_VERTICAL);
                float density = act.getResources().getDisplayMetrics().density;
                int padH = Math.round(16 * density);
                int padV = Math.round(12 * density);
                int fallbackTopPad = padV + Math.round(22 * density);
                header.setPadding(padH, fallbackTopPad, padH, padV);
                header.setBackgroundColor(Color.parseColor("#14161F"));
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    root.setOnApplyWindowInsetsListener((v, insets) -> {
                        int sysTop = insets != null ? insets.getSystemWindowInsetTop() : 0;
                        int effTop = Math.max(padV, sysTop + Math.round(8 * density));
                        header.setPadding(padH, effTop, padH, padV);
                        return insets;
                    });
                }

                String titleText;
                int accentColor;
                String startUrl;
                if ("youtube".equals(platform)) {
                    titleText = "fa".equals(lang) ? "اتصال حساب یوتیوب" : "Connect YouTube";
                    accentColor = Color.parseColor("#FF0033");
                    startUrl = "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F";
                } else if ("soundcloud".equals(platform)) {
                    titleText = "fa".equals(lang) ? "اتصال حساب ساندکلود" : "Connect SoundCloud";
                    accentColor = Color.parseColor("#FF5500");
                    startUrl = "https://soundcloud.com/signin";
                } else {
                    titleText = "fa".equals(lang) ? "اتصال حساب اسپاتیفای" : "Connect Spotify";
                    accentColor = Color.parseColor("#1DB954");
                    startUrl = "https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F";
                }

                View dot = new View(act);
                GradientDrawable dotBg = new GradientDrawable();
                dotBg.setShape(GradientDrawable.OVAL);
                dotBg.setColor(accentColor);
                dot.setBackground(dotBg);
                LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(Math.round(10 * density), Math.round(10 * density));
                dotLp.setMarginEnd(Math.round(10 * density));
                header.addView(dot, dotLp);

                LinearLayout titleCol = new LinearLayout(act);
                titleCol.setOrientation(LinearLayout.VERTICAL);
                TextView titleView = new TextView(act);
                titleView.setText(titleText);
                titleView.setTextColor(Color.WHITE);
                titleView.setTextSize(15f);
                titleView.setTypeface(null, android.graphics.Typeface.BOLD);
                titleView.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
                TextView subView = new TextView(act);
                subView.setText("fa".equals(lang) ? "ورود امن در گوشی شما" : "Encrypted on-device session");
                subView.setTextColor(Color.parseColor("#9CA3AF"));
                subView.setTextSize(11.5f);
                subView.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
                subView.setSingleLine(true);
                titleCol.addView(titleView);
                titleCol.addView(subView);
                LinearLayout.LayoutParams titleColLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                titleColLp.setMarginEnd(Math.round(8 * density));
                header.addView(titleCol, titleColLp);

                final WebView wv = new WebView(act);

                Button refreshBtn = new Button(act);
                refreshBtn.setText("↻");
                refreshBtn.setContentDescription("fa".equals(lang) ? "بارگذاری مجدد" : "Reload");
                refreshBtn.setTextColor(Color.WHITE);
                refreshBtn.setTextSize(15f);
                refreshBtn.setAllCaps(false);
                GradientDrawable refreshBg = new GradientDrawable();
                refreshBg.setCornerRadius(999f);
                refreshBg.setColor(Color.parseColor("#262936"));
                refreshBtn.setBackground(refreshBg);
                refreshBtn.setPadding(0, 0, 0, 0);
                refreshBtn.setMinWidth(0);
                refreshBtn.setMinimumWidth(0);
                refreshBtn.setMinHeight(0);
                refreshBtn.setMinimumHeight(0);
                refreshBtn.setOnClickListener(v -> wv.reload());
                int btnH = Math.round(36 * density);
                LinearLayout.LayoutParams refreshLp = new LinearLayout.LayoutParams(btnH, btnH);
                refreshLp.setMarginEnd(Math.round(6 * density));
                header.addView(refreshBtn, refreshLp);

                Button closeBtn = new Button(act);
                closeBtn.setText("fa".equals(lang) ? "بستن" : "Close");
                closeBtn.setTextColor(Color.WHITE);
                closeBtn.setTextSize(12.5f);
                closeBtn.setAllCaps(false);
                GradientDrawable closeBg = new GradientDrawable();
                closeBg.setCornerRadius(999f);
                closeBg.setColor(Color.parseColor("#262936"));
                closeBtn.setBackground(closeBg);
                closeBtn.setPadding(Math.round(16 * density), 0, Math.round(16 * density), 0);
                closeBtn.setMinWidth(0);
                closeBtn.setMinimumWidth(0);
                closeBtn.setMinHeight(0);
                closeBtn.setMinimumHeight(btnH);
                closeBtn.setOnClickListener(v -> dialog.dismiss());
                header.addView(closeBtn, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, btnH));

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
                ws.setUserAgentString(sanitizeSignInUserAgent(ws.getUserAgentString()));

                Runnable finalizeSuccess = () -> {
                    if (!resolvedOnce.compareAndSet(false, true)) return;
                    try {
                        CookieManager.getInstance().flush();
                    } catch (Throwable ignored) {}
                    if ("spotify".equals(platform)) {
                        synchronized (spotifyPathfinderCache) {
                            spotifyPathfinderCache.clear();
                        }
                        if (!capturedBearer.get().isEmpty()) {
                            putProtectedSecret(appCtx, "sp_bearer", capturedBearer.get());
                            putProtectedSecret(appCtx, "sp_client_token", capturedClientToken.get());
                            getPrefs(appCtx).edit().putLong("sp_bearer_at", System.currentTimeMillis()).apply();
                        }
                        // Ensure sp_dc cookie is persisted immediately after flush
                        getSpotifySpDc(appCtx);
                    } else if ("soundcloud".equals(platform) && !capturedScOAuth.get().isEmpty()) {
                        putProtectedSecret(appCtx, "sc_oauth_token", capturedScOAuth.get());
                    }
                    IO_EXECUTOR.execute(() -> {
                        try {
                            if ("youtube".equals(platform)) refreshYouTubeProfile(appCtx);
                            else if ("soundcloud".equals(platform)) refreshSoundCloudProfile(appCtx);
                            else if ("spotify".equals(platform)) refreshSpotifyProfile(appCtx);
                        } catch (Throwable ignored) {}
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        ret.put("platform", platform);
                        ret.put("signedIn", isPlatformSignedIn(appCtx, platform));
                        ret.put("accounts", buildAllStatuses(appCtx));
                        MAIN_HANDLER.post(() -> {
                            call.resolve(ret);
                            try {
                                dialog.dismiss();
                            } catch (Throwable ignored) {}
                        });
                    });
                };

                wv.setWebChromeClient(new WebChromeClient() {
                    @Override
                    public void onPermissionRequest(PermissionRequest request) {
                        if (request == null) return;
                        try {
                            Uri origin = request.getOrigin();
                            String host = origin != null && origin.getHost() != null ? origin.getHost().toLowerCase(Locale.ROOT) : "";
                            if ("spotify".equals(platform) && (host.equals("spotify.com") || host.endsWith(".spotify.com"))) {
                                List<String> grant = new ArrayList<>();
                                for (String res : request.getResources()) {
                                    if (PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID.equals(res)) {
                                        grant.add(res);
                                    }
                                }
                                if (!grant.isEmpty()) {
                                    request.grant(grant.toArray(new String[0]));
                                    return;
                                }
                            }
                        } catch (Throwable ignored) {}
                        request.deny();
                    }
                });

                wv.setWebViewClient(new WebViewClient() {
                    private void checkSession(String currentUrl) {
                        if (resolvedOnce.get()) return;
                        if ("youtube".equals(platform)) {
                            if (YouTubeDirectPlugin.hasSignedInYouTubeCookiePublic()) {
                                finalizeSuccess.run();
                            }
                        } else if ("soundcloud".equals(platform)) {
                            String tok = getSoundCloudOAuthToken(appCtx);
                            if (!tok.isEmpty() && currentUrl != null && !currentUrl.contains("/signin") && !currentUrl.contains("/login")) {
                                finalizeSuccess.run();
                            }
                        } else if ("spotify".equals(platform)) {
                            try {
                                CookieManager.getInstance().flush();
                            } catch (Throwable ignored) {}
                            String spDc = getSpotifySpDc(appCtx);
                            if (!spDc.isEmpty() && currentUrl != null && currentUrl.startsWith("https://open.spotify.com/")) {
                                if (!capturedBearer.get().isEmpty()) {
                                    finalizeSuccess.run();
                                } else if (spFinalizeDelayed.compareAndSet(false, true)) {
                                    MAIN_HANDLER.postDelayed(finalizeSuccess, 850L);
                                }
                            }
                        }
                    }

                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                        if (request != null && request.getUrl() != null) {
                            String host = request.getUrl().getHost();
                            if ("spotify".equals(platform) && host != null && (host.equals("api.spotify.com") || host.equals("api-partner.spotify.com"))) {
                                Map<String, String> reqHeaders = request.getRequestHeaders();
                                if (reqHeaders != null) {
                                    for (Map.Entry<String, String> e : reqHeaders.entrySet()) {
                                        if ("authorization".equalsIgnoreCase(e.getKey()) && e.getValue() != null && e.getValue().startsWith("Bearer ")) {
                                            capturedBearer.set(e.getValue().substring(7).trim());
                                        } else if ("client-token".equalsIgnoreCase(e.getKey()) && e.getValue() != null) {
                                            capturedClientToken.set(e.getValue().trim());
                                        }
                                    }
                                    if (!capturedBearer.get().isEmpty() && !getSpotifySpDc(appCtx).isEmpty()) {
                                        MAIN_HANDLER.post(finalizeSuccess);
                                    }
                                }
                            } else if ("soundcloud".equals(platform) && host != null && (host.equals("api-v2.soundcloud.com") || host.equals("api.soundcloud.com"))) {
                                try {
                                    String cidParam = request.getUrl().getQueryParameter("client_id");
                                    if (cidParam != null && !cidParam.trim().isEmpty()) {
                                        YouTubeDirectPlugin.updateSoundCloudClientIdPublic(appCtx, cidParam.trim());
                                    }
                                } catch (Throwable ignored) {}
                                Map<String, String> reqHeaders = request.getRequestHeaders();
                                if (reqHeaders != null) {
                                    for (Map.Entry<String, String> e : reqHeaders.entrySet()) {
                                        if ("authorization".equalsIgnoreCase(e.getKey()) && e.getValue() != null) {
                                            String authVal = e.getValue().trim();
                                            if (authVal.regionMatches(true, 0, "OAuth ", 0, 6)) {
                                                String tok = authVal.substring(6).trim();
                                                if (!tok.isEmpty()) {
                                                    capturedScOAuth.set(tok);
                                                    putProtectedSecret(appCtx, "sc_oauth_token", tok);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        return super.shouldInterceptRequest(view, request);
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        String nextUrl = request != null && request.getUrl() != null ? request.getUrl().toString() : "";
                        if (!nextUrl.isEmpty() && !isAllowedSignInUrl(platform, nextUrl)) {
                            return true;
                        }
                        checkSession(nextUrl);
                        return false;
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        if ("soundcloud".equals(platform) && getSoundCloudOAuthToken(appCtx).isEmpty()) {
                            // Capture session cookie string on SoundCloud domain if set asynchronously via JS
                            checkSession(url);
                        } else {
                            checkSession(url);
                        }
                    }

                    @Override
                    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                        return true;
                    }
                });

                dialog.setOnKeyListener((d, keyCode, event) -> {
                    if (keyCode == KeyEvent.KEYCODE_BACK && event.getAction() == KeyEvent.ACTION_UP && wv.canGoBack()) {
                        wv.goBack();
                        return true;
                    }
                    return false;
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
                        try {
                            CookieManager.getInstance().flush();
                        } catch (Throwable ignored) {}
                        if ("spotify".equals(platform)) {
                            synchronized (spotifyPathfinderCache) {
                                spotifyPathfinderCache.clear();
                            }
                            if (!capturedBearer.get().isEmpty()) {
                                putProtectedSecret(appCtx, "sp_bearer", capturedBearer.get());
                                putProtectedSecret(appCtx, "sp_client_token", capturedClientToken.get());
                                getPrefs(appCtx).edit().putLong("sp_bearer_at", System.currentTimeMillis()).apply();
                            }
                            getSpotifySpDc(appCtx);
                        } else if ("soundcloud".equals(platform) && !capturedScOAuth.get().isEmpty()) {
                            putProtectedSecret(appCtx, "sc_oauth_token", capturedScOAuth.get());
                        }
                        IO_EXECUTOR.execute(() -> {
                            boolean signed = isPlatformSignedIn(appCtx, platform);
                            if (signed) {
                                try {
                                    if ("youtube".equals(platform)) refreshYouTubeProfile(appCtx);
                                    else if ("soundcloud".equals(platform)) refreshSoundCloudProfile(appCtx);
                                    else if ("spotify".equals(platform)) refreshSpotifyProfile(appCtx);
                                } catch (Throwable ignored) {}
                            }
                            JSObject ret = new JSObject();
                            ret.put("ok", true);
                            ret.put("platform", platform);
                            ret.put("signedIn", signed);
                            ret.put("accounts", buildAllStatuses(appCtx));
                            MAIN_HANDLER.post(() -> call.resolve(ret));
                        });
                    }
                });
                dialog.show();
                wv.loadUrl(startUrl);
            } catch (Throwable ex) {
                if (resolvedOnce.compareAndSet(false, true)) {
                    call.reject("Unable to open sign-in: " + ex.getMessage());
                }
            }
        });
    }

    // =========================================================================
    // PROFILE FETCHERS
    // =========================================================================

    private Map<String, String> buildYouTubeRemixHeaders(String apiHost) {
        Map<String, String> headers = new HashMap<>();
        String origin = (apiHost != null && apiHost.contains("music.youtube.com"))
            ? "https://music.youtube.com"
            : "https://www.youtube.com";
        headers.put("User-Agent", WEB_DESKTOP_UA);
        headers.put("Content-Type", "application/json");
        headers.put("Accept", "application/json");
        headers.put("Origin", origin);
        headers.put("Referer", origin + "/");
        headers.put("X-Goog-AuthUser", "0");
        headers.put("X-Youtube-Client-Name", "67");
        headers.put("X-Youtube-Client-Version", "1.20250101.01.00");
        YouTubeDirectPlugin.attachYouTubeCookieAuthPublic(headers, apiHost);
        return headers;
    }

    private String postYouTubeInnerTube(String apiUrl, String clientName, String clientVersion, JSONObject extraBody) throws Exception {
        Map<String, String> headers = buildYouTubeRemixHeaders(apiUrl);
        if ("WEB".equals(clientName)) {
            headers.put("X-Youtube-Client-Name", "1");
            headers.put("X-Youtube-Client-Version", clientVersion);
        }
        JSONObject client = new JSONObject();
        client.put("clientName", clientName);
        client.put("clientVersion", clientVersion);
        client.put("hl", "en");
        client.put("gl", "US");
        JSONObject context = new JSONObject();
        context.put("client", client);
        JSONObject body = extraBody != null ? new JSONObject(extraBody.toString()) : new JSONObject();
        body.put("context", context);
        return httpRequest("POST", apiUrl, headers, body.toString(), 6000, 9500);
    }

    private void refreshYouTubeProfile(Context ctx) {
        if (!YouTubeDirectPlugin.hasSignedInYouTubeCookiePublic()) return;
        try {
            String raw = postYouTubeInnerTube(
                "https://music.youtube.com/youtubei/v1/account/account_menu?prettyPrint=false",
                "WEB_REMIX",
                "1.20250101.01.00",
                null
            );
            JSONObject root = new JSONObject(raw);
            JSONObject header = findFirstObjectByKey(root, "activeAccountHeaderRenderer", 0);
            if (header != null) {
                String name = readRunsText(header.optJSONObject("accountName"));
                String handle = readRunsText(header.optJSONObject("channelHandle"));
                String avatar = extractBestThumbnail(header.optJSONObject("accountPhoto"));
                if (!name.isEmpty()) {
                    savePlatformProfile(ctx, "youtube", name, handle, avatar);
                }
            }
        } catch (Throwable ignored) {}
    }

    @SuppressLint("SetJavaScriptEnabled")
    private synchronized String refreshSoundCloudOAuthViaWebView(Context ctx) {
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<String> freshToken = new AtomicReference<>("");
        final AtomicReference<WebView> wvHolder = new AtomicReference<>();
        final AtomicReference<ViewGroup> hostRootHolder = new AtomicReference<>();
        final String oldToken = getSoundCloudOAuthToken(ctx);

        MAIN_HANDLER.post(() -> {
            try {
                Activity act = getActivity();
                Context wvCtx = act != null && !act.isFinishing() ? act : ctx;
                WebView wv = new WebView(wvCtx);
                if (act != null && !act.isFinishing() && act.getWindow() != null && act.getWindow().getDecorView() instanceof ViewGroup) {
                    ViewGroup decor = (ViewGroup) act.getWindow().getDecorView();
                    wv.setAlpha(0.01f);
                    wv.setFocusable(false);
                    wv.setClickable(false);
                    decor.addView(wv, 0, new ViewGroup.LayoutParams(1080, 800));
                    hostRootHolder.set(decor);
                }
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
                ws.setUserAgentString(WEB_DESKTOP_UA);

                wv.setWebViewClient(new WebViewClient() {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                        if (request != null && request.getUrl() != null) {
                            String host = request.getUrl().getHost();
                            if (host != null && (host.equals("api-v2.soundcloud.com") || host.equals("api.soundcloud.com"))) {
                                try {
                                    String cidParam = request.getUrl().getQueryParameter("client_id");
                                    if (cidParam != null && !cidParam.trim().isEmpty()) {
                                        YouTubeDirectPlugin.updateSoundCloudClientIdPublic(ctx, cidParam.trim());
                                    }
                                } catch (Throwable ignored) {}
                                Map<String, String> rh = request.getRequestHeaders();
                                if (rh != null) {
                                    for (Map.Entry<String, String> e : rh.entrySet()) {
                                        if ("authorization".equalsIgnoreCase(e.getKey()) && e.getValue() != null) {
                                            String authVal = e.getValue().trim();
                                            if (authVal.regionMatches(true, 0, "OAuth ", 0, 6)) {
                                                String tok = authVal.substring(6).trim();
                                                if (!tok.isEmpty()) {
                                                    freshToken.set(tok);
                                                    if (!tok.equals(oldToken)) {
                                                        latch.countDown();
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        return super.shouldInterceptRequest(view, request);
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        try {
                            CookieManager.getInstance().flush();
                        } catch (Throwable ignored) {}
                        String cookieTok = cleanCookieValue(extractCookieValue(getCookieSafely("https://soundcloud.com"), "oauth_token"), true);
                        if (!cookieTok.isEmpty()) {
                            if (freshToken.get().isEmpty() || !cookieTok.equals(oldToken)) {
                                freshToken.set(cookieTok);
                            }
                            if (!cookieTok.equals(oldToken)) {
                                latch.countDown();
                            }
                        }
                    }

                    @Override
                    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                        latch.countDown();
                        return true;
                    }
                });
                wvHolder.set(wv);
                wv.loadUrl("https://soundcloud.com/you/library");
            } catch (Throwable ignored) {
                latch.countDown();
            }
        });

        try {
            latch.await(9500L, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        } finally {
            MAIN_HANDLER.post(() -> {
                WebView wv = wvHolder.getAndSet(null);
                ViewGroup hostRoot = hostRootHolder.getAndSet(null);
                if (wv != null) {
                    try {
                        if (hostRoot != null) hostRoot.removeView(wv);
                        wv.onPause();
                        wv.stopLoading();
                        wv.loadUrl("about:blank");
                        wv.destroy();
                    } catch (Throwable ignored) {}
                }
            });
        }

        String result = freshToken.get() != null ? freshToken.get().trim() : "";
        if (!result.isEmpty()) {
            putProtectedSecret(ctx, "sc_oauth_token", result);
            android.util.Log.d(TAG, "sc oauth refreshed via webview changed=" + (!result.equals(oldToken)));
        }
        return result;
    }

    private String soundCloudApiGet(
        Context ctx,
        String pathAndQuery,
        AtomicReference<String> oauthTokenRef,
        AtomicReference<String> cidRef,
        boolean allowPublicFallback,
        AtomicBoolean oauthRefreshedOnce,
        int connectTimeoutMs,
        int readTimeoutMs
    ) throws Exception {
        String lastMsg = "";
        for (int attempt = 0; attempt < 3; attempt++) {
            String cid = cidRef != null && cidRef.get() != null ? cidRef.get() : YouTubeDirectPlugin.getSoundCloudClientIdPublic(ctx, false);
            String sep = pathAndQuery.contains("?") ? "&" : "?";
            String fullUrl = "https://api-v2.soundcloud.com" + pathAndQuery + sep + "client_id=" + urlEncode(cid);
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", WEB_DESKTOP_UA);
            String activeToken = (attempt == 2 && allowPublicFallback)
                ? ""
                : (oauthTokenRef != null && oauthTokenRef.get() != null ? oauthTokenRef.get().trim() : "");
            if (!activeToken.isEmpty()) {
                headers.put("Authorization", "OAuth " + activeToken);
            }
            headers.put("Accept", "application/json");
            headers.put("Origin", "https://soundcloud.com");
            headers.put("Referer", "https://soundcloud.com/");
            try {
                return httpRequest("GET", fullUrl, headers, null, connectTimeoutMs, readTimeoutMs);
            } catch (Exception err) {
                lastMsg = err.getMessage() != null ? err.getMessage() : "";
                boolean isAuthOrForbidden = lastMsg.contains("HTTP_401") || lastMsg.contains("HTTP_403");
                if (attempt == 0 && isAuthOrForbidden) {
                    android.util.Log.w(TAG, "sc api-v2 retry#1 on " + pathAndQuery + ": " + lastMsg);
                    String freshCid = YouTubeDirectPlugin.getSoundCloudClientIdPublic(ctx, true);
                    if (cidRef != null && freshCid != null && !freshCid.isEmpty()) {
                        cidRef.set(freshCid);
                    }
                    if (lastMsg.contains("HTTP_401")
                        && oauthTokenRef != null
                        && !oauthTokenRef.get().isEmpty()
                        && oauthRefreshedOnce != null
                        && oauthRefreshedOnce.compareAndSet(false, true)) {
                        String newTok = refreshSoundCloudOAuthViaWebView(ctx);
                        if (!newTok.isEmpty()) {
                            oauthTokenRef.set(newTok);
                        }
                    }
                    continue;
                }
                if (attempt == 1 && lastMsg.contains("HTTP_401") && allowPublicFallback) {
                    android.util.Log.w(TAG, "sc api-v2 public fallback (stripping expired OAuth) on " + pathAndQuery);
                    continue;
                }
                throw err;
            }
        }
        throw new RuntimeException(lastMsg.isEmpty() ? "SoundCloud API request exhausted retries" : lastMsg);
    }

    private void refreshSoundCloudProfile(Context ctx) {
        String tok = getSoundCloudOAuthToken(ctx);
        AtomicReference<String> tokenRef = new AtomicReference<>(tok);
        AtomicReference<String> cidRef = new AtomicReference<>(YouTubeDirectPlugin.getSoundCloudClientIdPublic(ctx, false));
        AtomicBoolean oauthRefreshedOnce = new AtomicBoolean(false);
        refreshSoundCloudProfile(ctx, tokenRef, cidRef, oauthRefreshedOnce);
    }

    private void refreshSoundCloudProfile(
        Context ctx,
        AtomicReference<String> tokenRef,
        AtomicReference<String> cidRef,
        AtomicBoolean oauthRefreshedOnce
    ) {
        String token = tokenRef != null && tokenRef.get() != null ? tokenRef.get() : "";
        if (!token.isEmpty()) {
            try {
                String raw = soundCloudApiGet(ctx, "/me", tokenRef, cidRef, false, oauthRefreshedOnce, 6000, 9000);
                JSONObject me = new JSONObject(raw);
                String name = me.optString("full_name", "").trim();
                if (name.isEmpty()) name = me.optString("username", "").trim();
                String permalink = me.optString("permalink", "").trim();
                String avatar = me.optString("avatar_url", "").trim().replace("-large.", "-t300x300.");
                SharedPreferences.Editor ed = getPrefs(ctx).edit();
                if (me.optLong("id", 0L) > 0L) {
                    ed.putLong("sc_user_id", me.optLong("id", 0L));
                }
                if (me.optInt("likes_count", 0) > 0) {
                    ed.putInt("sc_likes_count", me.optInt("likes_count", 0));
                }
                ed.apply();
                if (!name.isEmpty()) {
                    savePlatformProfile(ctx, "soundcloud", name, permalink.isEmpty() ? "" : "@" + permalink, avatar);
                }
                return;
            } catch (Throwable err) {
                android.util.Log.w(TAG, "sc /me failed: " + (err != null ? err.getMessage() : "unknown"));
            }
        }

        // Public fallback via saved handle so sc_user_id is available even if OAuth token rotated/expired
        String savedHandle = getPrefs(ctx).getString("soundcloud_handle", "").trim();
        if (savedHandle.startsWith("@")) savedHandle = savedHandle.substring(1).trim();
        if (!savedHandle.isEmpty()) {
            try {
                String resolvedRaw = soundCloudApiGet(
                    ctx,
                    "/resolve?url=" + urlEncode("https://soundcloud.com/" + savedHandle),
                    tokenRef,
                    cidRef,
                    true,
                    oauthRefreshedOnce,
                    5500,
                    8500
                );
                JSONObject u = new JSONObject(resolvedRaw);
                SharedPreferences.Editor ed = getPrefs(ctx).edit();
                if (u.optLong("id", 0L) > 0L) {
                    ed.putLong("sc_user_id", u.optLong("id", 0L));
                }
                if (u.optInt("likes_count", 0) > 0) {
                    ed.putInt("sc_likes_count", u.optInt("likes_count", 0));
                }
                ed.apply();
                android.util.Log.d(TAG, "sc public /resolve recovered user_id=" + u.optLong("id", 0L));
            } catch (Throwable err) {
                android.util.Log.w(TAG, "sc public /resolve fallback failed: " + (err != null ? err.getMessage() : "unknown"));
            }
        }
    }

    private boolean refreshSpotifyProfile(Context ctx) {
        String bearer = ensureSpotifyBearerToken(ctx, false);
        if (bearer.isEmpty()) return true;
        try {
            Map<String, String> headers = buildSpotifyHeaders(ctx, bearer);
            String raw = httpRequest("GET", "https://api.spotify.com/v1/me", headers, null, 5500, 8000);
            JSONObject me = new JSONObject(raw);
            String name = me.optString("display_name", "").trim();
            if (name.isEmpty()) name = me.optString("id", "").trim();
            String handle = me.optString("id", "").trim();
            String avatar = "";
            JSONArray imgs = me.optJSONArray("images");
            if (imgs != null && imgs.length() > 0 && imgs.optJSONObject(0) != null) {
                avatar = imgs.optJSONObject(0).optString("url", "");
            }
            if (!name.isEmpty()) {
                savePlatformProfile(ctx, "spotify", name, handle.isEmpty() ? "" : "@" + handle, avatar);
            }
            return true;
        } catch (Throwable err) {
            String msg = err != null && err.getMessage() != null ? err.getMessage() : "unknown";
            android.util.Log.w(TAG, "sp /v1/me err=" + msg);
            return !msg.contains("HTTP_429");
        }
    }

    // =========================================================================
    // SPOTIFY TOKEN REFRESH VIA SIGNED-IN SP_DC SESSION
    // =========================================================================

    private static final String TAG = "ConnectedAccounts";
    private final Map<String, JSObject> spotifyPathfinderCache = new LinkedHashMap<>();

    private Map<String, String> buildSpotifyHeaders(Context ctx, String bearer) {
        Map<String, String> headers = new HashMap<>();
        headers.put("User-Agent", WEB_DESKTOP_UA);
        headers.put("Authorization", "Bearer " + bearer);
        headers.put("Accept", "application/json");
        headers.put("Origin", "https://open.spotify.com");
        headers.put("Referer", "https://open.spotify.com/");
        SharedPreferences prefs = getPrefs(ctx);
        String appPlatform = prefs.getString("sp_app_platform", "WebPlayer");
        if (!appPlatform.isEmpty()) headers.put("app-platform", appPlatform);
        String appVer = prefs.getString("sp_app_version", "");
        if (!appVer.isEmpty()) headers.put("spotify-app-version", appVer);
        String ct = getProtectedSecret(ctx, "sp_client_token");
        if (!ct.isEmpty()) {
            headers.put("client-token", ct);
        }
        return headers;
    }

    private void savePersistedPlatformPlaylists(Context ctx, String prefKey, Collection<JSObject> items) {
        if (ctx == null || prefKey == null || items == null || items.isEmpty()) return;
        try {
            JSONArray arr = new JSONArray();
            for (JSObject item : items) {
                if (item != null) arr.put(item);
            }
            if (arr.length() > 0) {
                putProtectedSecret(ctx, prefKey, arr.toString());
            }
        } catch (Throwable err) {
            android.util.Log.w(TAG, "persist playlists err=" + err.getMessage());
        }
    }

    private List<JSObject> loadPersistedPlatformPlaylists(Context ctx, String prefKey) {
        List<JSObject> out = new ArrayList<>();
        if (ctx == null || prefKey == null) return out;
        try {
            String raw = getProtectedSecret(ctx, prefKey);
            if (raw == null || raw.isEmpty()) return out;
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null && !o.optString("id", "").isEmpty() && !o.optString("title", "").isEmpty()) {
                    out.add(JSObject.fromJSONObject(o));
                }
            }
        } catch (Throwable err) {
            android.util.Log.w(TAG, "load persisted playlists err=" + err.getMessage());
        }
        return out;
    }

    private void hydrateSpotifyCacheFromPrefsIfEmpty(Context ctx) {
        synchronized (spotifyPathfinderCache) {
            if (!spotifyPathfinderCache.isEmpty()) return;
            for (JSObject pl : loadPersistedPlatformPlaylists(ctx, SP_PLAYLISTS_PREF)) {
                String extId = pl.optString("externalId", "").trim();
                if (!extId.isEmpty()) {
                    spotifyPathfinderCache.putIfAbsent(extId, pl);
                }
            }
        }
    }

    private void extractSpotifyPathfinderNode(Object node, Map<String, JSObject> out, int depth) {
        if (node == null || depth > 28 || out.size() >= 180) return;
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            String uri = obj.optString("uri", "").trim();
            if (uri.startsWith("spotify:playlist:") && obj.has("name")) {
                String rawPid = uri.substring("spotify:playlist:".length()).trim();
                int colon = rawPid.indexOf(':');
                String pid = colon >= 0 ? rawPid.substring(0, colon).trim() : rawPid;
                String title = obj.optString("name", "").trim();
                if (!pid.isEmpty() && !title.isEmpty()) {
                    String creator = "Spotify";
                    JSONObject ownerV2 = obj.optJSONObject("ownerV2");
                    if (ownerV2 != null && ownerV2.optJSONObject("data") != null) {
                        String n = ownerV2.optJSONObject("data").optString("name", "").trim();
                        if (!n.isEmpty()) creator = n;
                    }
                    String cover = "";
                    JSONObject imgsObj = obj.optJSONObject("images");
                    if (imgsObj != null && imgsObj.optJSONArray("items") != null) {
                        JSONArray imgItems = imgsObj.optJSONArray("items");
                        for (int ii = 0; ii < imgItems.length() && cover.isEmpty(); ii++) {
                            JSONObject imgItem = imgItems.optJSONObject(ii);
                            if (imgItem != null && imgItem.optJSONArray("sources") != null) {
                                cover = extractSpotifyImages(imgItem.optJSONArray("sources"));
                            }
                        }
                    }
                    if (cover.isEmpty() && obj.optJSONArray("images") != null) {
                        cover = extractSpotifyImages(obj.optJSONArray("images"));
                    }
                    if (cover.isEmpty() && obj.optJSONObject("coverArt") != null) {
                        JSONArray sources = obj.optJSONObject("coverArt").optJSONArray("sources");
                        if (sources != null) cover = extractSpotifyImages(sources);
                    }
                    if (cover.isEmpty() && obj.optJSONObject("imageV2") != null) {
                        JSONArray sources = obj.optJSONObject("imageV2").optJSONArray("sources");
                        if (sources != null) cover = extractSpotifyImages(sources);
                    }
                    if (cover.isEmpty() && obj.optJSONObject("thumbnail") != null) {
                        JSONArray sources = obj.optJSONObject("thumbnail").optJSONArray("sources");
                        if (sources != null) cover = extractSpotifyImages(sources);
                    }
                    String lowerTitle = title.toLowerCase(Locale.ROOT);
                    String lowerCreator = creator.toLowerCase(Locale.ROOT);
                    boolean isPersonalized = lowerCreator.equals("spotify")
                        || pid.startsWith("37i9dQZF1E3")
                        || pid.startsWith("37i9dQZF1E4")
                        || pid.startsWith("37i9dQZF1EI")
                        || pid.startsWith("37i9dQZF1DZ06")
                        || pid.startsWith("37i9dQZEVX")
                        || lowerTitle.contains("daily mix")
                        || lowerTitle.contains("discover weekly")
                        || lowerTitle.contains("release radar")
                        || lowerTitle.contains("on repeat")
                        || lowerTitle.contains("repeat rewind")
                        || lowerTitle.contains("daylist")
                        || lowerTitle.contains("blend")
                        || lowerTitle.contains("made for");

                    String cleanCover = sanitizeHttpsUrl(cover);
                    JSObject existing = out.get(pid);
                    if (existing != null) {
                        if (existing.optString("coverUrl", "").isEmpty() && !cleanCover.isEmpty()) {
                            existing.put("coverUrl", cleanCover);
                        }
                        if (isPersonalized && !"personalized".equals(existing.optString("category", ""))) {
                            existing.put("category", "personalized");
                        }
                    } else {
                        JSObject pl = new JSObject();
                        pl.put("id", "conn-sp-" + pid);
                        pl.put("externalId", pid);
                        pl.put("source", "spotify");
                        pl.put("title", title);
                        pl.put("creator", creator);
                        pl.put("coverUrl", cleanCover);
                        pl.put("trackCount", 0);
                        pl.put("pageUrl", "https://open.spotify.com/playlist/" + pid);
                        pl.put("category", isPersonalized ? "personalized" : "library");
                        out.put(pid, pl);
                    }
                }
            }
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                extractSpotifyPathfinderNode(obj.opt(keys.next()), out, depth + 1);
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                extractSpotifyPathfinderNode(arr.opt(i), out, depth + 1);
            }
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private synchronized String ensureSpotifyBearerToken(Context ctx, boolean forceRefresh) {
        hydrateSpotifyCacheFromPrefsIfEmpty(ctx);
        SharedPreferences prefs = getPrefs(ctx);
        String cached = getProtectedSecret(ctx, "sp_bearer");
        long fetchedAt = prefs.getLong("sp_bearer_at", 0L);
        if (!forceRefresh && !cached.isEmpty() && (System.currentTimeMillis() - fetchedAt) < SPOTIFY_TOKEN_TTL_MS && !spotifyPathfinderCache.isEmpty()) {
            return cached;
        }
        String spDc = getSpotifySpDc(ctx);
        if (spDc.isEmpty()) {
            return cached;
        }

        // Transient headless Desktop-UA WebView (1280x900) with EME permission so open.spotify.com renders full Library sidebar
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<String> webBearer = new AtomicReference<>("");
        final AtomicReference<String> webClientToken = new AtomicReference<>("");
        final AtomicReference<String> webAppVersion = new AtomicReference<>("");
        final AtomicReference<WebView> wvHolder = new AtomicReference<>();
        final AtomicReference<ViewGroup> hostRootHolder = new AtomicReference<>();
        final AtomicInteger lastSeenPlaylistCount = new AtomicInteger(0);
        final Runnable releaseRunnable = latch::countDown;

        final Runnable maybeReleaseEarly = () -> {
            if (!webBearer.get().isEmpty() && !spotifyPathfinderCache.isEmpty()) {
                int currentSize;
                synchronized (spotifyPathfinderCache) {
                    currentSize = spotifyPathfinderCache.size();
                }
                int prevSize = lastSeenPlaylistCount.get();
                if (currentSize > prevSize || prevSize == 0) {
                    lastSeenPlaylistCount.set(currentSize);
                    MAIN_HANDLER.removeCallbacks(releaseRunnable);
                    MAIN_HANDLER.postDelayed(releaseRunnable, 2600L);
                }
            }
        };

        MAIN_HANDLER.post(() -> {
            try {
                Activity act = getActivity();
                Context wvCtx = act != null && !act.isFinishing() ? act : ctx;
                WebView wv = new WebView(wvCtx);
                if (act != null && !act.isFinishing() && act.getWindow() != null && act.getWindow().getDecorView() instanceof ViewGroup) {
                    ViewGroup decor = (ViewGroup) act.getWindow().getDecorView();
                    wv.setAlpha(0.01f);
                    wv.setFocusable(false);
                    wv.setClickable(false);
                    decor.addView(wv, 0, new ViewGroup.LayoutParams(1280, 900));
                    hostRootHolder.set(decor);
                }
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
                ws.setUseWideViewPort(true);
                ws.setLoadWithOverviewMode(true);
                ws.setMediaPlaybackRequiresUserGesture(true);
                ws.setUserAgentString(WEB_DESKTOP_UA);

                wv.addJavascriptInterface(new Object() {
                    @JavascriptInterface
                    public void onToken(String tok) {
                        if (tok != null && tok.trim().length() > 20) {
                            webBearer.set(tok.trim());
                            maybeReleaseEarly.run();
                        }
                    }

                    @JavascriptInterface
                    public void onPathfinder(String jsonStr) {
                        if (jsonStr == null || jsonStr.isEmpty()) return;
                        try {
                            JSONObject root = new JSONObject(jsonStr);
                            synchronized (spotifyPathfinderCache) {
                                extractSpotifyPathfinderNode(root, spotifyPathfinderCache, 0);
                            }
                            maybeReleaseEarly.run();
                        } catch (Throwable ignored) {}
                    }

                    @JavascriptInterface
                    public void onDomPlaylists(String jsonArrStr) {
                        if (jsonArrStr == null || jsonArrStr.isEmpty()) return;
                        try {
                            JSONArray arr = new JSONArray(jsonArrStr);
                            synchronized (spotifyPathfinderCache) {
                                for (int i = 0; i < arr.length(); i++) {
                                    JSONObject item = arr.optJSONObject(i);
                                    if (item == null) continue;
                                    String pid = item.optString("id", "").trim();
                                    String title = item.optString("title", "").trim();
                                    if (pid.isEmpty() || title.isEmpty()) continue;
                                    String lower = title.toLowerCase(Locale.ROOT);
                                    boolean isPers = pid.startsWith("37i9dQZF1E3")
                                        || pid.startsWith("37i9dQZF1E4")
                                        || pid.startsWith("37i9dQZF1EI")
                                        || pid.startsWith("37i9dQZF1DZ06")
                                        || pid.startsWith("37i9dQZEVX")
                                        || lower.contains("daily mix") || lower.contains("discover weekly")
                                        || lower.contains("release radar") || lower.contains("on repeat")
                                        || lower.contains("daylist") || lower.contains("blend") || lower.contains("made for");
                                    String domCover = sanitizeHttpsUrl(item.optString("coverUrl", ""));
                                    JSObject existing = spotifyPathfinderCache.get(pid);
                                    if (existing != null) {
                                        if (existing.optString("coverUrl", "").isEmpty() && !domCover.isEmpty()) {
                                            existing.put("coverUrl", domCover);
                                        }
                                        if (isPers) {
                                            existing.put("category", "personalized");
                                        }
                                    } else if (spotifyPathfinderCache.size() < 180) {
                                        JSObject pl = new JSObject();
                                        pl.put("id", "conn-sp-" + pid);
                                        pl.put("externalId", pid);
                                        pl.put("source", "spotify");
                                        pl.put("title", title);
                                        pl.put("creator", item.optString("creator", "Spotify").trim());
                                        pl.put("coverUrl", domCover);
                                        pl.put("trackCount", 0);
                                        pl.put("pageUrl", "https://open.spotify.com/playlist/" + pid);
                                        pl.put("category", isPers ? "personalized" : "library");
                                        spotifyPathfinderCache.put(pid, pl);
                                    }
                                }
                            }
                            maybeReleaseEarly.run();
                        } catch (Throwable ignored) {}
                    }

                    @JavascriptInterface
                    public void onUser(String displayName, String avatarUrl) {
                        if (displayName != null && !displayName.trim().isEmpty()) {
                            savePlatformProfile(ctx, "spotify", displayName.trim(), "", avatarUrl != null ? avatarUrl.trim() : "");
                        }
                    }

                    @JavascriptInterface
                    public void onDiag(String msg) {
                        if (msg != null && !msg.isEmpty()) {
                            android.util.Log.d(TAG, "sp webview diag: " + msg);
                        }
                    }
                }, "__sfSpTap");

                wv.setWebChromeClient(new WebChromeClient() {
                    @Override
                    public void onPermissionRequest(PermissionRequest request) {
                        if (request == null) return;
                        try {
                            Uri origin = request.getOrigin();
                            String host = origin != null && origin.getHost() != null ? origin.getHost().toLowerCase(Locale.ROOT) : "";
                            if (host.equals("spotify.com") || host.endsWith(".spotify.com")) {
                                List<String> grant = new ArrayList<>();
                                for (String res : request.getResources()) {
                                    if (PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID.equals(res)) {
                                        grant.add(res);
                                    }
                                }
                                if (!grant.isEmpty()) {
                                    android.util.Log.d(TAG, "sp granting EME permission for " + host);
                                    request.grant(grant.toArray(new String[0]));
                                    return;
                                }
                            }
                        } catch (Throwable ignored) {}
                        request.deny();
                    }
                });

                final String spotifyTapJs =
                    "(function(){if(window.__sfTapInstalled||location.hostname!=='open.spotify.com')return;" +
                    "window.__sfTapInstalled=true;var origFetch=window.fetch;" +
                    "function inspectUrlAndText(u,t){try{if(!t)return;" +
                    "if(u.indexOf('/api/token')!==-1||u.indexOf('get_access_token')!==-1){" +
                    "var d=JSON.parse(t);if(window.__sfSpTap)window.__sfSpTap.onDiag('token isAnon='+(d&&d.isAnonymous)+' len='+(d&&d.accessToken?d.accessToken.length:0));" +
                    "if(d&&d.accessToken&&!d.isAnonymous&&window.__sfSpTap)window.__sfSpTap.onToken(d.accessToken);" +
                    "}else if(u.indexOf('pathfinder')!==-1){" +
                    "if(window.__sfSpTap)window.__sfSpTap.onDiag('pf len='+t.length+' hasPl='+(t.indexOf('spotify:playlist:')!==-1));" +
                    "if(t.indexOf('spotify:playlist:')!==-1&&window.__sfSpTap)window.__sfSpTap.onPathfinder(t);" +
                    "}}catch(e){}}" +
                    "window.fetch=function(input,init){var u=typeof input==='string'?input:(input&&input.url)||'';" +
                    "return origFetch.apply(this,arguments).then(function(res){try{" +
                    "if(u.indexOf('/api/token')!==-1||u.indexOf('get_access_token')!==-1||u.indexOf('pathfinder')!==-1){" +
                    "res.clone().text().then(function(t){inspectUrlAndText(u,t);}).catch(function(){});" +
                    "}}catch(e){}return res;});};" +
                    "var origOpen=XMLHttpRequest.prototype.open,origSend=XMLHttpRequest.prototype.send;" +
                    "XMLHttpRequest.prototype.open=function(m,u){this.__sfUrl=String(u||'');return origOpen.apply(this,arguments);};" +
                    "XMLHttpRequest.prototype.send=function(){this.addEventListener('load',function(){try{var u=this.__sfUrl||'';" +
                    "if((u.indexOf('/api/token')!==-1||u.indexOf('get_access_token')!==-1||u.indexOf('pathfinder')!==-1)&&typeof this.responseText==='string'){inspectUrlAndText(u,this.responseText);}" +
                    "}catch(e){}});return origSend.apply(this,arguments);};" +
                    "var __sfDidScroll=false,__sfDidClickChip=false;" +
                    "function scanDom(){try{var out=[],seen={};" +
                    "document.querySelectorAll('a[href*=\"/playlist/\"], [data-testid=\"rootlist-item\"]').forEach(function(el){" +
                    "var a=el.tagName==='A'?el:el.querySelector('a[href*=\"/playlist/\"]');if(!a)return;" +
                    "var h=a.getAttribute('href')||'';var m=h.match(/\\/playlist\\/([A-Za-z0-9]{10,})/);if(!m||seen[m[1]])return;" +
                    "var title=(a.getAttribute('aria-label')||el.textContent||a.textContent||'').trim();if(!title)return;seen[m[1]]=true;" +
                    "var box=el.closest('div,[role]')||a;var img=box.querySelector('img')||a.querySelector('img');" +
                    "out.push({id:m[1],title:title.slice(0,120),coverUrl:img&&img.src?img.src:''});});" +
                    "if(out.length&&window.__sfSpTap)window.__sfSpTap.onDomPlaylists(JSON.stringify(out));" +
                    "var uBtn=document.querySelector('[data-testid=\"user-widget-link\"],[data-testid=\"user-widget-avatar\"]');" +
                    "if(uBtn&&window.__sfSpTap){var uName=uBtn.getAttribute('aria-label')||uBtn.getAttribute('title')||'';" +
                    "var uImg=uBtn.querySelector('img');if(uName)window.__sfSpTap.onUser(uName,uImg&&uImg.src?uImg.src:'');}" +
                    "if(!__sfDidScroll){var vps=document.querySelectorAll('[data-testid=\"your-library-page\"], nav[aria-label], .os-viewport');vps.forEach(function(vp){try{vp.scrollTop=(vp.scrollHeight||0);}catch(e){}});__sfDidScroll=true;}" +
                    "}catch(e){}}" +
                    "setInterval(scanDom,1500);" +
                    "setTimeout(function(){try{scanDom();if(!__sfDidClickChip){var chips=document.querySelectorAll('[role=\"checkbox\"], button');for(var i=0;i<chips.length;i++){var t=(chips[i].textContent||'').trim();if(t==='Playlists'&&chips[i].getAttribute('aria-checked')!=='true'){__sfDidClickChip=true;try{chips[i].click();}catch(e){}break;}}}setTimeout(scanDom,1200);}catch(e){}},3500);" +
                    "})();";

                wv.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageStarted(WebView view, String url, Bitmap favicon) {
                        if (url != null && url.startsWith("https://open.spotify.com/")) {
                            view.evaluateJavascript(spotifyTapJs, null);
                        }
                    }

                    @Override
                    public void onLoadResource(WebView view, String resUrl) {
                        String pageUrl = view != null ? view.getUrl() : null;
                        if (pageUrl != null && pageUrl.startsWith("https://open.spotify.com/") && resUrl != null && (resUrl.contains("open.spotify.com") || resUrl.contains("scdn.co"))) {
                            view.evaluateJavascript(spotifyTapJs, null);
                        }
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        if (url != null && url.startsWith("https://open.spotify.com/")) {
                            view.evaluateJavascript(spotifyTapJs, null);
                        }
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        String u = request != null && request.getUrl() != null ? request.getUrl().toString() : "";
                        return !u.isEmpty() && !isAllowedSignInUrl("spotify", u);
                    }

                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                        if (request != null && request.getUrl() != null) {
                            String host = request.getUrl().getHost();
                            if (host != null && (host.equals("api.spotify.com") || host.equals("api-partner.spotify.com") || host.equals("spclient.wg.spotify.com"))) {
                                Map<String, String> rh = request.getRequestHeaders();
                                if (rh != null) {
                                    for (Map.Entry<String, String> e : rh.entrySet()) {
                                        if ("authorization".equalsIgnoreCase(e.getKey()) && e.getValue() != null && e.getValue().startsWith("Bearer ")) {
                                            webBearer.set(e.getValue().substring(7).trim());
                                        } else if ("client-token".equalsIgnoreCase(e.getKey()) && e.getValue() != null) {
                                            webClientToken.set(e.getValue().trim());
                                        } else if ("spotify-app-version".equalsIgnoreCase(e.getKey()) && e.getValue() != null) {
                                            webAppVersion.set(e.getValue().trim());
                                        }
                                    }
                                    maybeReleaseEarly.run();
                                }
                            }
                        }
                        return super.shouldInterceptRequest(view, request);
                    }

                    @Override
                    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                        latch.countDown();
                        return true;
                    }
                });
                wvHolder.set(wv);
                wv.loadUrl("https://open.spotify.com/");
            } catch (Throwable ignored) {
                latch.countDown();
            }
        });

        try {
            latch.await(15000L, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        } finally {
            MAIN_HANDLER.removeCallbacks(releaseRunnable);
            MAIN_HANDLER.post(() -> {
                WebView wv = wvHolder.getAndSet(null);
                ViewGroup hostRoot = hostRootHolder.getAndSet(null);
                if (wv != null) {
                    try {
                        if (hostRoot != null) hostRoot.removeView(wv);
                        wv.onPause();
                        wv.stopLoading();
                        wv.loadUrl("about:blank");
                        wv.destroy();
                    } catch (Throwable ignored) {}
                }
            });
        }

        synchronized (spotifyPathfinderCache) {
            if (!spotifyPathfinderCache.isEmpty()) {
                savePersistedPlatformPlaylists(ctx, SP_PLAYLISTS_PREF, spotifyPathfinderCache.values());
            }
        }

        if (!webBearer.get().isEmpty()) {
            putProtectedSecret(ctx, "sp_bearer", webBearer.get());
            if (!webClientToken.get().isEmpty()) {
                putProtectedSecret(ctx, "sp_client_token", webClientToken.get());
            }
            if (!webAppVersion.get().isEmpty()) {
                prefs.edit().putString("sp_app_version", webAppVersion.get()).apply();
            }
            prefs.edit().putLong("sp_bearer_at", System.currentTimeMillis()).apply();
            android.util.Log.d(TAG, "sp token refreshed bearerLen=" + webBearer.get().length() + " pfCached=" + spotifyPathfinderCache.size());
            return webBearer.get();
        }
        android.util.Log.w(TAG, "sp token refresh returned cached len=" + cached.length() + " pfCached=" + spotifyPathfinderCache.size());
        return cached;
    }

    // =========================================================================
    // PLAYLIST COLLECTION FETCHERS
    // =========================================================================

    private static final class PlatformFetchResult {
        final String platform;
        final List<JSObject> playlists;
        final boolean ok;
        final boolean authoritative;
        final String error;

        PlatformFetchResult(String platform, List<JSObject> playlists, boolean ok, boolean authoritative, String error) {
            this.platform = platform;
            this.playlists = playlists != null ? playlists : new ArrayList<>();
            this.ok = ok;
            this.authoritative = authoritative;
            this.error = error != null ? error : "";
        }
    }

    @PluginMethod
    public void fetchConnectedPlaylists(PluginCall call) {
        final String filterPlatform = call.getString("platform", "all").trim().toLowerCase(Locale.ROOT);
        final boolean force = Boolean.TRUE.equals(call.getBoolean("force", false));
        final Context ctx = getContext().getApplicationContext();

        IO_EXECUTOR.execute(() -> {
            Map<String, Future<PlatformFetchResult>> futures = new LinkedHashMap<>();
            boolean wantYt = ("all".equals(filterPlatform) || "youtube".equals(filterPlatform)) && isPlatformSignedIn(ctx, "youtube");
            boolean wantSc = ("all".equals(filterPlatform) || "soundcloud".equals(filterPlatform)) && isPlatformSignedIn(ctx, "soundcloud");
            boolean wantSp = ("all".equals(filterPlatform) || "spotify".equals(filterPlatform)) && isPlatformSignedIn(ctx, "spotify");

            if (wantYt) futures.put("youtube", IO_EXECUTOR.submit(() -> new PlatformFetchResult("youtube", loadYouTubePlaylists(ctx), true, true, "")));
            if (wantSc) futures.put("soundcloud", IO_EXECUTOR.submit(() -> loadSoundCloudPlaylistsResult(ctx)));
            if (wantSp) futures.put("spotify", IO_EXECUTOR.submit(() -> loadSpotifyPlaylistsResult(ctx, force)));

            JSArray playlistsArr = new JSArray();
            JSObject platformStatusObj = new JSObject();
            for (Map.Entry<String, Future<PlatformFetchResult>> entry : futures.entrySet()) {
                String plat = entry.getKey();
                PlatformFetchResult pRes;
                try {
                    pRes = entry.getValue().get(28, TimeUnit.SECONDS);
                } catch (TimeoutException tex) {
                    android.util.Log.w(TAG, "fetchConnectedPlaylists timeout for " + plat);
                    List<JSObject> fallback = "spotify".equals(plat)
                        ? loadPersistedPlatformPlaylists(ctx, SP_PLAYLISTS_PREF)
                        : "soundcloud".equals(plat)
                            ? loadPersistedPlatformPlaylists(ctx, SC_PLAYLISTS_PREF)
                            : new ArrayList<>();
                    pRes = new PlatformFetchResult(plat, fallback, false, false, "timeout");
                } catch (Throwable ex) {
                    android.util.Log.w(TAG, "fetchConnectedPlaylists failed for " + plat + ": " + ex.getMessage());
                    List<JSObject> fallback = "spotify".equals(plat)
                        ? loadPersistedPlatformPlaylists(ctx, SP_PLAYLISTS_PREF)
                        : "soundcloud".equals(plat)
                            ? loadPersistedPlatformPlaylists(ctx, SC_PLAYLISTS_PREF)
                            : new ArrayList<>();
                    pRes = new PlatformFetchResult(plat, fallback, false, false, ex.getMessage() != null ? ex.getMessage() : "fetch_failed");
                }

                for (JSObject item : pRes.playlists) {
                    // The private SoundCloud playlist parameter stays in the native cache.
                    item.remove("secretToken");
                    playlistsArr.put(item);
                }
                JSObject st = new JSObject();
                st.put("ok", pRes.ok);
                st.put("authoritative", pRes.authoritative);
                st.put("count", pRes.playlists.size());
                if (!pRes.error.isEmpty()) st.put("error", pRes.error);
                platformStatusObj.put(plat, st);
            }

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("playlists", playlistsArr);
            ret.put("platformStatus", platformStatusObj);
            ret.put("accounts", buildAllStatuses(ctx));
            call.resolve(ret);
        });
    }

    private List<JSObject> loadYouTubePlaylists(Context ctx) {
        refreshYouTubeProfile(ctx);
        Map<String, JSObject> byId = new LinkedHashMap<>();

        // 1. Platform-generated Personalized Mixes from YouTube Music Home (Supermix, My Mix 1..7, Discover, Replay, New Release)
        try {
            JSONObject homeExtra = new JSONObject();
            homeExtra.put("browseId", "FEmusic_home");
            String homeRaw = postYouTubeInnerTube(
                "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false",
                "WEB_REMIX",
                "1.20250101.01.00",
                homeExtra
            );
            JSONObject homeRoot = new JSONObject(homeRaw);
            extractYouTubePersonalizedHomeShelves(homeRoot, byId);
            String ctoken = findFirstContinuationToken(homeRoot, 0);
            if (!ctoken.isEmpty() && byId.size() < 12) {
                try {
                    String contRaw = postYouTubeInnerTube(
                        "https://music.youtube.com/youtubei/v1/browse?ctoken=" + urlEncode(ctoken) + "&continuation=" + urlEncode(ctoken) + "&prettyPrint=false",
                        "WEB_REMIX",
                        "1.20250101.01.00",
                        new JSONObject()
                    );
                    extractYouTubePersonalizedHomeShelves(new JSONObject(contRaw), byId);
                } catch (Throwable ignored) {}
            }
            android.util.Log.d("ConnectedAccounts", "ytm FEmusic_home mixes found=" + byId.size());
        } catch (Throwable err) {
            android.util.Log.w("ConnectedAccounts", "ytm FEmusic_home failed: " + err.getMessage());
        }

        // 2. User's Library Playlists
        String[] musicBrowseIds = new String[]{"FEmusic_liked_playlists", "FEmusic_library_landing"};
        for (String bId : musicBrowseIds) {
            try {
                JSONObject extra = new JSONObject();
                extra.put("browseId", bId);
                String raw = postYouTubeInnerTube(
                    "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false",
                    "WEB_REMIX",
                    "1.20250101.01.00",
                    extra
                );
                extractYouTubePlaylistsFromNode(new JSONObject(raw), byId, 0);
                android.util.Log.d("ConnectedAccounts", "ytm " + bId + " bytes=" + raw.length() + " found=" + byId.size());
            } catch (Throwable err) {
                android.util.Log.w("ConnectedAccounts", "ytm " + bId + " failed: " + err.getMessage());
            }
        }

        if (byId.size() <= 2) {
            String[] webBrowseIds = new String[]{"FEplaylist_aggregation", "FElibrary"};
            for (String bId : webBrowseIds) {
                try {
                    JSONObject extra = new JSONObject();
                    extra.put("browseId", bId);
                    String raw = postYouTubeInnerTube(
                        "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false",
                        "WEB",
                        "2.20250101.01.00",
                        extra
                    );
                    extractYouTubePlaylistsFromNode(new JSONObject(raw), byId, 0);
                    android.util.Log.d("ConnectedAccounts", "yt " + bId + " bytes=" + raw.length() + " found=" + byId.size());
                } catch (Throwable err) {
                    android.util.Log.w("ConnectedAccounts", "yt " + bId + " failed: " + err.getMessage());
                }
            }
        }

        // 3. Liked Music playlist
        if (!byId.containsKey("LM")) {
            try {
                JSONObject extra = new JSONObject();
                extra.put("browseId", "FEmusic_liked_videos");
                String raw = postYouTubeInnerTube(
                    "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false",
                    "WEB_REMIX",
                    "1.20250101.01.00",
                    extra
                );
                JSONObject root = new JSONObject(raw);
                JSArray likedPreview = new JSArray();
                extractYouTubeTracksFromNode(root, likedPreview, new HashSet<>(), "Liked Music", 0);
                if (likedPreview.length() > 0) {
                    JSONObject first = likedPreview.optJSONObject(0);
                    String cover = first != null ? first.optString("coverUrl", "") : "";
                    JSObject lm = new JSObject();
                    lm.put("id", "conn-yt-FEmusic_liked_videos");
                    lm.put("externalId", "FEmusic_liked_videos");
                    lm.put("source", "youtube");
                    lm.put("title", "Liked Music");
                    lm.put("creator", getPrefs(ctx).getString("youtube_display_name", "YouTube Music"));
                    lm.put("coverUrl", sanitizeHttpsUrl(cover));
                    lm.put("trackCount", likedPreview.length());
                    lm.put("pageUrl", "https://music.youtube.com/playlist?list=LM");
                    lm.put("category", "personalized");
                    byId.putIfAbsent("LM", lm);
                }
            } catch (Throwable err) {
                android.util.Log.w("ConnectedAccounts", "ytm liked_videos check failed: " + err.getMessage());
            }
        }
        return new ArrayList<>(byId.values());
    }

    private static String findFirstContinuationToken(Object node, int depth) {
        if (node == null || depth > 14) return "";
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            if (obj.has("nextContinuationData") && obj.optJSONObject("nextContinuationData") != null) {
                String tok = obj.optJSONObject("nextContinuationData").optString("continuation", "").trim();
                if (!tok.isEmpty()) return tok;
            }
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                String found = findFirstContinuationToken(obj.opt(keys.next()), depth + 1);
                if (!found.isEmpty()) return found;
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                String found = findFirstContinuationToken(arr.opt(i), depth + 1);
                if (!found.isEmpty()) return found;
            }
        }
        return "";
    }

    private static boolean isPersonalizedYouTubeShelfTitle(String headerTitle) {
        if (headerTitle == null) return false;
        String lower = headerTitle.toLowerCase(Locale.ROOT);
        return lower.contains("mixed for you")
            || lower.contains("your mix")
            || lower.contains("made for you")
            || lower.contains("replay")
            || lower.contains("forgotten")
            || lower.contains("listen again")
            || lower.contains("favorites")
            || lower.contains("discover")
            || lower.contains("archive")
            || lower.contains("میکس")
            || lower.contains("اختصاصی")
            || lower.contains("برای شما");
    }

    private static boolean isPersonalizedYouTubePlaylistId(String id) {
        if (id == null) return false;
        return id.startsWith("RDTMAK")
            || id.startsWith("RDAT")
            || id.startsWith("RDEM")
            || id.startsWith("RDQM")
            || id.startsWith("RDM")
            || id.equals("LM")
            || id.equals("FEmusic_liked_videos");
    }

    private void extractYouTubePersonalizedHomeShelves(Object node, Map<String, JSObject> out) {
        if (node == null) return;
        extractYouTubeHomeNode(node, out, 0);
    }

    private void extractYouTubeHomeNode(Object node, Map<String, JSObject> out, int depth) {
        if (node == null || depth > 28 || out.size() >= 60) return;
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            if (obj.has("musicCarouselShelfRenderer")) {
                JSONObject shelf = obj.optJSONObject("musicCarouselShelfRenderer");
                if (shelf != null) {
                    JSONObject hdr = shelf.optJSONObject("header");
                    JSONObject bh = hdr != null ? hdr.optJSONObject("musicCarouselShelfBasicHeaderRenderer") : null;
                    String shelfTitle = bh != null ? readRunsText(bh.optJSONObject("title")) : "";
                    boolean personalizedShelf = isPersonalizedYouTubeShelfTitle(shelfTitle);
                    JSONArray contents = shelf.optJSONArray("contents");
                    if (contents != null) {
                        for (int i = 0; i < contents.length(); i++) {
                            JSONObject item = contents.optJSONObject(i);
                            if (item == null) continue;
                            JSONObject mtr = item.optJSONObject("musicTwoRowItemRenderer");
                            if (mtr != null) {
                                parseYouTubeHomeItem(mtr, shelfTitle, personalizedShelf, out);
                            }
                        }
                    }
                }
            }
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                extractYouTubeHomeNode(obj.opt(keys.next()), out, depth + 1);
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                extractYouTubeHomeNode(arr.opt(i), out, depth + 1);
            }
        }
    }

    private void parseYouTubeHomeItem(JSONObject r, String shelfTitle, boolean personalizedShelf, Map<String, JSObject> out) {
        if (r == null) return;
        String playlistId = "";
        JSONObject nav = r.optJSONObject("navigationEndpoint");
        if (nav != null) {
            JSONObject be = nav.optJSONObject("browseEndpoint");
            if (be != null) {
                String b = be.optString("browseId", "").trim();
                if (b.startsWith("VL")) playlistId = b.substring(2);
                else if (b.startsWith("PL") || b.startsWith("RD")) playlistId = b;
            }
            if (playlistId.isEmpty() && nav.optJSONObject("watchPlaylistEndpoint") != null) {
                playlistId = nav.optJSONObject("watchPlaylistEndpoint").optString("playlistId", "").trim();
            }
        }
        if (playlistId.isEmpty()) return;
        if (!personalizedShelf && !isPersonalizedYouTubePlaylistId(playlistId)) return;
        if (playlistId.startsWith("UC") || playlistId.startsWith("FE") || playlistId.startsWith("MPRE")) return;

        String title = readRunsText(r.optJSONObject("title"));
        if (title.isEmpty()) return;
        String subtitle = readRunsText(r.optJSONObject("subtitle"));
        int trackCount = parseLeadingOrInlineCount(subtitle);
        String cover = extractBestThumbnail(r.optJSONObject("thumbnailRenderer"));
        if (cover.isEmpty()) cover = extractBestThumbnail(r.optJSONObject("thumbnail"));

        JSObject pl = new JSObject();
        pl.put("id", "conn-yt-" + playlistId);
        pl.put("externalId", playlistId);
        pl.put("source", "youtube");
        pl.put("title", title);
        pl.put("creator", !shelfTitle.isEmpty() ? shelfTitle : (!subtitle.isEmpty() ? subtitle : "YouTube Music"));
        pl.put("coverUrl", sanitizeHttpsUrl(cover));
        pl.put("trackCount", Math.max(0, trackCount));
        pl.put("pageUrl", "https://music.youtube.com/playlist?list=" + urlEncode(playlistId));
        pl.put("category", "personalized");
        out.putIfAbsent(playlistId, pl);
    }

    private void extractYouTubePlaylistsFromNode(Object node, Map<String, JSObject> out, int depth) {
        if (node == null || depth > 40 || out.size() >= 60) return;
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            if (obj.has("musicTwoRowItemRenderer")) {
                parseYouTubePlaylistRenderer(obj.optJSONObject("musicTwoRowItemRenderer"), out);
            }
            if (obj.has("gridPlaylistRenderer")) {
                parseYouTubePlaylistRenderer(obj.optJSONObject("gridPlaylistRenderer"), out);
            }
            if (obj.has("playlistRenderer")) {
                parseYouTubePlaylistRenderer(obj.optJSONObject("playlistRenderer"), out);
            }
            if (obj.has("compactPlaylistRenderer")) {
                parseYouTubePlaylistRenderer(obj.optJSONObject("compactPlaylistRenderer"), out);
            }
            if (obj.has("musicResponsiveListItemRenderer")) {
                parseYouTubeLibraryListItemPlaylist(obj.optJSONObject("musicResponsiveListItemRenderer"), out);
            }
            if (obj.has("lockupViewModel")) {
                parseYouTubeLockupPlaylist(obj.optJSONObject("lockupViewModel"), out);
            }
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                extractYouTubePlaylistsFromNode(obj.opt(k), out, depth + 1);
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                extractYouTubePlaylistsFromNode(arr.opt(i), out, depth + 1);
            }
        }
    }

    private void parseYouTubeLibraryListItemPlaylist(JSONObject r, Map<String, JSObject> out) {
        if (r == null) return;
        String browseId = "";
        JSONObject nav = r.optJSONObject("navigationEndpoint");
        if (nav != null && nav.optJSONObject("browseEndpoint") != null) {
            browseId = nav.optJSONObject("browseEndpoint").optString("browseId", "").trim();
        }
        String playlistId = browseId.startsWith("VL") ? browseId.substring(2) : "";
        if (playlistId.isEmpty() && "FEmusic_liked_videos".equals(browseId)) {
            playlistId = "FEmusic_liked_videos";
        }
        if (playlistId.isEmpty()) return;
        if (playlistId.startsWith("UC") || playlistId.startsWith("MPRE") || playlistId.startsWith("FE") && !"FEmusic_liked_videos".equals(playlistId)) {
            return;
        }
        JSONArray cols = r.optJSONArray("flexColumns");
        String title = "";
        String subtitle = "";
        if (cols != null) {
            if (cols.length() > 0 && cols.optJSONObject(0) != null) {
                JSONObject fc0 = cols.optJSONObject(0).optJSONObject("musicResponsiveListItemFlexColumnRenderer");
                if (fc0 != null) title = readRunsText(fc0.optJSONObject("text"));
            }
            if (cols.length() > 1 && cols.optJSONObject(1) != null) {
                JSONObject fc1 = cols.optJSONObject(1).optJSONObject("musicResponsiveListItemFlexColumnRenderer");
                if (fc1 != null) subtitle = readRunsText(fc1.optJSONObject("text"));
            }
        }
        if (title.isEmpty()) return;
        String cover = extractBestThumbnail(r.optJSONObject("thumbnail"));
        int trackCount = parseLeadingOrInlineCount(subtitle);
        JSObject pl = new JSObject();
        pl.put("id", "conn-yt-" + playlistId);
        pl.put("externalId", playlistId);
        pl.put("source", "youtube");
        pl.put("title", title);
        pl.put("creator", !subtitle.isEmpty() ? subtitle : "YouTube Music");
        pl.put("coverUrl", sanitizeHttpsUrl(cover));
        pl.put("trackCount", Math.max(0, trackCount));
        pl.put("pageUrl", "https://music.youtube.com/playlist?list=" + urlEncode("FEmusic_liked_videos".equals(playlistId) ? "LM" : playlistId));
        out.putIfAbsent("FEmusic_liked_videos".equals(playlistId) ? "LM" : playlistId, pl);
    }

    private void parseYouTubePlaylistRenderer(JSONObject r, Map<String, JSObject> out) {
        if (r == null) return;
        String browseId = "";
        String watchPlaylistId = "";
        JSONObject nav = r.optJSONObject("navigationEndpoint");
        if (nav != null) {
            if (nav.optJSONObject("browseEndpoint") != null) {
                browseId = nav.optJSONObject("browseEndpoint").optString("browseId", "").trim();
            }
            if (nav.optJSONObject("watchPlaylistEndpoint") != null) {
                watchPlaylistId = nav.optJSONObject("watchPlaylistEndpoint").optString("playlistId", "").trim();
            }
        }
        String playlistId = r.optString("playlistId", "").trim();
        if (playlistId.isEmpty() && browseId.startsWith("VL")) {
            playlistId = browseId.substring(2);
        }
        if (playlistId.isEmpty() && !watchPlaylistId.isEmpty()) {
            playlistId = watchPlaylistId;
        }
        if (playlistId.isEmpty()) return;
        if (playlistId.startsWith("UC") || playlistId.startsWith("FE") || playlistId.startsWith("MPRE")) return;

        String title = readRunsText(r.optJSONObject("title"));
        if (title.isEmpty()) title = r.optString("title", "").trim();
        if (title.isEmpty()) return;

        String subtitle = readRunsText(r.optJSONObject("subtitle"));
        int trackCount = parseLeadingOrInlineCount(subtitle);
        if (trackCount <= 0) {
            trackCount = parseLeadingOrInlineCount(readRunsText(r.optJSONObject("videoCountText")));
        }

        String cover = extractBestThumbnail(r.optJSONObject("thumbnailRenderer"));
        if (cover.isEmpty()) {
            cover = extractBestThumbnail(r.optJSONObject("thumbnail"));
        }

        JSObject pl = new JSObject();
        pl.put("id", "conn-yt-" + playlistId);
        pl.put("externalId", playlistId);
        pl.put("source", "youtube");
        pl.put("title", title);
        pl.put("creator", !subtitle.isEmpty() ? subtitle : "YouTube");
        pl.put("coverUrl", sanitizeHttpsUrl(cover));
        pl.put("trackCount", Math.max(0, trackCount));
        pl.put("pageUrl", "https://music.youtube.com/playlist?list=" + urlEncode(playlistId));
        if (isPersonalizedYouTubePlaylistId(playlistId) || subtitle.contains("Auto playlist")) {
            pl.put("category", "personalized");
        } else {
            pl.put("category", "library");
        }
        out.putIfAbsent(playlistId, pl);
    }

    private void parseYouTubeLockupPlaylist(JSONObject r, Map<String, JSObject> out) {
        if (r == null) return;
        String rawId = r.optString("contentId", "").trim();
        String contentId = rawId.startsWith("VL") ? rawId.substring(2) : rawId;
        String contentType = r.optString("contentType", "").trim();
        boolean isPlaylistType = contentType.contains("PLAYLIST")
            || contentId.startsWith("PL")
            || contentId.startsWith("OLAK")
            || contentId.startsWith("RDCLAK")
            || "LM".equals(contentId)
            || "LL".equals(contentId)
            || "WL".equals(contentId);
        if (contentId.isEmpty() || !isPlaylistType) return;
        JSONObject meta = r.optJSONObject("metadata");
        JSONObject lockupMeta = meta != null ? meta.optJSONObject("lockupMetadataViewModel") : null;
        if (lockupMeta == null) return;
        String title = lockupMeta.optJSONObject("title") != null ? lockupMeta.optJSONObject("title").optString("content", "").trim() : "";
        if (title.isEmpty()) return;
        String cover = extractBestThumbnail(r.optJSONObject("contentImage"));
        String creator = "YouTube";
        int trackCount = 0;
        JSONObject contentMeta = lockupMeta.optJSONObject("metadata") != null
            ? lockupMeta.optJSONObject("metadata").optJSONObject("contentMetadataViewModel")
            : null;
        if (contentMeta != null) {
            JSONArray rows = contentMeta.optJSONArray("metadataRows");
            if (rows != null) {
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject rowObj = rows.optJSONObject(i);
                    JSONArray parts = rowObj != null ? rowObj.optJSONArray("metadataParts") : null;
                    if (parts == null) continue;
                    for (int p = 0; p < parts.length(); p++) {
                        JSONObject partObj = parts.optJSONObject(p);
                        String txt = partObj != null && partObj.optJSONObject("text") != null
                            ? partObj.optJSONObject("text").optString("content", "").trim()
                            : "";
                        if (txt.isEmpty()) continue;
                        int cnt = parseLeadingOrInlineCount(txt);
                        if (cnt > 0 && trackCount == 0) trackCount = cnt;
                        else if ("YouTube".equals(creator) && !txt.contains("Playlist") && !txt.contains("View full")
                            && !txt.startsWith("Updated ") && !"Private".equalsIgnoreCase(txt)
                            && !"Public".equalsIgnoreCase(txt) && !"Unlisted".equalsIgnoreCase(txt)) {
                            creator = txt;
                        }
                    }
                }
            }
        }
        JSObject pl = new JSObject();
        pl.put("id", "conn-yt-" + contentId);
        pl.put("externalId", contentId);
        pl.put("source", "youtube");
        pl.put("title", title);
        pl.put("creator", creator);
        pl.put("coverUrl", sanitizeHttpsUrl(cover));
        pl.put("trackCount", Math.max(0, trackCount));
        pl.put("pageUrl", "https://www.youtube.com/playlist?list=" + urlEncode(contentId));
        out.putIfAbsent(contentId, pl);
    }

    private static boolean isSoundCloudGenericShelfUrn(String selUrn, String plUrn) {
        String s = selUrn != null ? selUrn.toLowerCase(Locale.ROOT) : "";
        String p = plUrn != null ? plUrn.toLowerCase(Locale.ROOT) : "";
        return s.contains("trending-by-genre")
            || s.contains("buzzing")
            || s.contains("promo-campaign")
            || s.contains("personalised-curated-global")
            || s.contains("charts-top")
            || s.contains("charts-new")
            || p.contains("trending-by-genre")
            || p.contains("charts-top")
            || p.contains("charts-new");
    }

    private static boolean isSoundCloudPersonalizedPlaylist(String urn, String title, String selUrn) {
        if (isSoundCloudGenericShelfUrn(selUrn, urn)) {
            return false;
        }
        String combined = ((urn != null ? urn : "") + " " + (title != null ? title : "") + " " + (selUrn != null ? selUrn : "")).toLowerCase(Locale.ROOT);
        return combined.contains("personalized-tracks")
            || combined.contains("daily-drop")
            || combined.contains("daily drop")
            || combined.contains("weekly-wave")
            || combined.contains("weekly wave")
            || combined.contains("the-upload")
            || combined.contains("the upload")
            || combined.contains("discovery-mix")
            || combined.contains("discovery mix")
            || combined.contains("mixed-for")
            || combined.contains("mixed for")
            || combined.contains("more-of-what-you-like")
            || combined.contains("more of what you like")
            || combined.contains("made-for")
            || combined.contains("made for")
            || combined.contains("because-you")
            || combined.contains("because you")
            || combined.contains("station")
            || combined.contains("your-mix")
            || combined.contains("your mix")
            || combined.contains("for-you")
            || combined.contains("for you")
            || combined.contains("playback")
            || combined.contains("recently-played")
            || combined.contains("recently played")
            || combined.contains("liked")
            || combined.contains("stream");
    }

    private void addSoundCloudPlaylistObject(
        JSONObject plObj,
        String fallbackCreator,
        boolean forcePersonalized,
        Map<String, JSObject> out
    ) {
        if (plObj == null) return;
        String urn = plObj.optString("urn", "").trim();
        boolean isSystemPlaylist = urn.startsWith("soundcloud:system-playlists:");
        long numId = plObj.optLong("id", 0L);
        String rawId = isSystemPlaylist
            ? urn
            : (numId > 0L ? String.valueOf(numId) : plObj.optString("id", "").trim());
        String title = plObj.optString("title", "").trim();
        if (title.isEmpty()) title = fallbackCreator;
        if (rawId.isEmpty() || title.isEmpty()) return;

        String slug = isSystemPlaylist
            ? ("sys-" + urn.substring("soundcloud:system-playlists:".length()).replaceAll("[^a-zA-Z0-9_-]", "-"))
            : (rawId.contains(":") ? rawId.substring(rawId.lastIndexOf(':') + 1) : rawId);
        if (slug.isEmpty()) return;

        JSONObject u = plObj.optJSONObject("user");
        String creator = u != null ? u.optString("username", "").trim() : "";
        if (creator.isEmpty()) creator = (fallbackCreator != null && !fallbackCreator.isEmpty()) ? fallbackCreator : "SoundCloud";

        String cover = plObj.optString("artwork_url", "").trim();
        if (cover.isEmpty() && plObj.optJSONArray("tracks") != null && plObj.optJSONArray("tracks").length() > 0) {
            JSONObject ft = plObj.optJSONArray("tracks").optJSONObject(0);
            if (ft != null) cover = ft.optString("artwork_url", "").trim();
        }
        if (!cover.isEmpty()) cover = cover.replace("-large.", "-t500x500.");
        int trackCount = plObj.optInt("track_count", plObj.optJSONArray("tracks") != null ? plObj.optJSONArray("tracks").length() : 0);

        String externalId = isSystemPlaylist ? urn : slug;
        String mapKey = isSystemPlaylist ? urn : slug;
        boolean isGeneric = isSoundCloudGenericShelfUrn("", urn);
        boolean personalized = !plObj.optBoolean("is_album", false)
            && (forcePersonalized || (!isGeneric && isSoundCloudPersonalizedPlaylist(urn, title, "")));

        JSObject existing = out.get(mapKey);
        String cleanCover = sanitizeHttpsUrl(cover);
        if (existing != null) {
            if (existing.optString("coverUrl", "").isEmpty() && !cleanCover.isEmpty()) {
                existing.put("coverUrl", cleanCover);
            }
            if (existing.optInt("trackCount", 0) <= 0 && trackCount > 0) {
                existing.put("trackCount", trackCount);
            }
            return;
        }

        JSObject pl = new JSObject();
        pl.put("id", "conn-sc-" + slug);
        pl.put("externalId", externalId);
        pl.put("source", "soundcloud");
        pl.put("title", title);
        pl.put("creator", creator);
        pl.put("coverUrl", cleanCover);
        pl.put("trackCount", Math.max(0, trackCount));
        pl.put("pageUrl", sanitizeHttpsUrl(plObj.optString("permalink_url", "")));
        pl.put("secretToken", plObj.optString("secret_token", ""));
        pl.put("category", personalized ? "personalized" : "library");
        out.put(mapKey, pl);
    }

    private void processSoundCloudMixedSelectionsJson(
        JSONObject mixRoot,
        Map<String, JSObject> personalizedOut,
        Map<String, JSObject> genericDiscoverOut
    ) {
        if (mixRoot == null) return;
        JSONArray mixCol = mixRoot.optJSONArray("collection");
        if (mixCol == null) return;
        for (int i = 0; i < mixCol.length(); i++) {
            JSONObject sel = mixCol.optJSONObject(i);
            if (sel == null) continue;
            String selUrn = sel.optString("urn", "").trim();
            String selTitle = sel.optString("title", "").trim();
            boolean isGenericShelf = isSoundCloudGenericShelfUrn(selUrn, "");
            JSONObject playlistsHolder = sel.optJSONObject("items");
            JSONArray subPlaylists = playlistsHolder != null ? playlistsHolder.optJSONArray("collection") : sel.optJSONArray("playlists");
            if (subPlaylists == null) continue;
            for (int j = 0; j < subPlaylists.length(); j++) {
                JSONObject pObj = subPlaylists.optJSONObject(j);
                if (pObj == null) continue;
                String plUrn = pObj.optString("urn", "").trim();
                String plTitle = pObj.optString("title", "").trim();
                if (!isGenericShelf && !isSoundCloudGenericShelfUrn(selUrn, plUrn)) {
                    addSoundCloudPlaylistObject(
                        pObj,
                        selTitle.isEmpty() ? "SoundCloud Mix" : selTitle,
                        true,
                        personalizedOut
                    );
                } else if (isSoundCloudPersonalizedPlaylist(plUrn, plTitle, selUrn)) {
                    addSoundCloudPlaylistObject(
                        pObj,
                        selTitle.isEmpty() ? "SoundCloud Mix" : selTitle,
                        true,
                        personalizedOut
                    );
                } else {
                    addSoundCloudPlaylistObject(
                        pObj,
                        selTitle.isEmpty() ? "SoundCloud" : selTitle,
                        false,
                        genericDiscoverOut
                    );
                }
            }
        }
    }

    private final class ScDiscoverBridge {
        private final Map<String, JSObject> personalizedOut;
        private final Map<String, JSObject> genericOut;
        private final CountDownLatch doneLatch;

        ScDiscoverBridge(Map<String, JSObject> personalizedOut, Map<String, JSObject> genericOut, CountDownLatch doneLatch) {
            this.personalizedOut = personalizedOut;
            this.genericOut = genericOut;
            this.doneLatch = doneLatch;
        }

        @JavascriptInterface
        public void onApiJson(String url, String body) {
            if (url == null || body == null || body.isEmpty()) return;
            try {
                if (url.contains("/mixed-selections") || url.contains("/selections")) {
                    JSONObject root = new JSONObject(body);
                    synchronized (personalizedOut) {
                        processSoundCloudMixedSelectionsJson(root, personalizedOut, genericOut);
                    }
                    if (!personalizedOut.isEmpty()) {
                        doneLatch.countDown();
                    } else if (url.contains("/mixed-selections")) {
                        MAIN_HANDLER.postDelayed(doneLatch::countDown, 450L);
                    }
                } else if (url.contains("/system-playlists/")) {
                    JSONObject obj = new JSONObject(body);
                    if (obj.optJSONArray("tracks") != null && obj.optJSONArray("tracks").length() > 0) {
                        synchronized (personalizedOut) {
                            addSoundCloudPlaylistObject(obj, "Made for you · SoundCloud", true, personalizedOut);
                        }
                        doneLatch.countDown();
                    }
                } else if (url.contains("/me/library/stations") || url.contains("/me/play-history/contexts")) {
                    JSONObject root = new JSONObject(body);
                    JSONArray col = root.optJSONArray("collection");
                    if (col != null) {
                        synchronized (personalizedOut) {
                            for (int i = 0; i < col.length(); i++) {
                                JSONObject entry = col.optJSONObject(i);
                                if (entry == null) continue;
                                JSONObject spObj = entry.has("system_playlist")
                                    ? entry.optJSONObject("system_playlist")
                                    : (entry.has("playlist") ? entry.optJSONObject("playlist") : entry);
                                if (spObj != null) {
                                    addSoundCloudPlaylistObject(spObj, "SoundCloud Station", true, personalizedOut);
                                }
                            }
                        }
                        if (!personalizedOut.isEmpty()) {
                            doneLatch.countDown();
                        }
                    }
                }
            } catch (Throwable ignored) {}
        }

        @JavascriptInterface
        public void onHydration(String hydrationJson) {
            if (hydrationJson == null || hydrationJson.isEmpty()) return;
            try {
                JSONArray arr = new JSONArray(hydrationJson);
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject item = arr.optJSONObject(i);
                    if (item == null) continue;
                    String hyd = item.optString("hydratable", "");
                    if ("mixedSelections".equalsIgnoreCase(hyd) || "selections".equalsIgnoreCase(hyd)) {
                        JSONObject data = item.optJSONObject("data");
                        if (data != null) {
                            synchronized (personalizedOut) {
                                processSoundCloudMixedSelectionsJson(data, personalizedOut, genericOut);
                            }
                        }
                    } else if ("systemPlaylist".equalsIgnoreCase(hyd)) {
                        JSONObject data = item.optJSONObject("data");
                        if (data != null) {
                            synchronized (personalizedOut) {
                                addSoundCloudPlaylistObject(data, "SoundCloud Mix", true, personalizedOut);
                            }
                        }
                    }
                }
                if (!personalizedOut.isEmpty()) {
                    doneLatch.countDown();
                }
            } catch (Throwable ignored) {}
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void captureSoundCloudDiscoverViaWebView(
        Context ctx,
        AtomicReference<String> tokenRef,
        AtomicReference<String> cidRef,
        Map<String, JSObject> personalizedOut,
        Map<String, JSObject> genericOut
    ) {
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<WebView> wvHolder = new AtomicReference<>();
        final AtomicReference<ViewGroup> hostRootHolder = new AtomicReference<>();
        final String bridgeName = "ScDiscoverBridge";

        MAIN_HANDLER.post(() -> {
            try {
                Activity act = getActivity();
                Context wvCtx = act != null && !act.isFinishing() ? act : ctx;
                WebView wv = new WebView(wvCtx);
                if (act != null && !act.isFinishing() && act.getWindow() != null && act.getWindow().getDecorView() instanceof ViewGroup) {
                    ViewGroup decor = (ViewGroup) act.getWindow().getDecorView();
                    wv.setAlpha(0.01f);
                    wv.setFocusable(false);
                    wv.setClickable(false);
                    decor.addView(wv, 0, new ViewGroup.LayoutParams(1280, 900));
                    hostRootHolder.set(decor);
                }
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
                ws.setUserAgentString(WEB_DESKTOP_UA);
                wv.addJavascriptInterface(new ScDiscoverBridge(personalizedOut, genericOut, latch), bridgeName);

                wv.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageStarted(WebView view, String url, Bitmap favicon) {
                        String hookJs = "(function(){if(window.__sfScHooked)return;window.__sfScHooked=true;"
                            + "var ok=function(u){return typeof u==='string'&&u.indexOf('api-v2.soundcloud.com')>=0&&(u.indexOf('mixed-selections')>=0||u.indexOf('/selections')>=0||u.indexOf('system-playlists')>=0||u.indexOf('play-history')>=0||u.indexOf('library/stations')>=0);};"
                            + "var of=window.fetch;if(of){window.fetch=function(input){var u=typeof input==='string'?input:(input&&input.url)||'';return of.apply(this,arguments).then(function(r){try{if(ok(u)){r.clone().text().then(function(t){try{window.ScDiscoverBridge.onApiJson(u,t);}catch(_){}}).catch(function(){});}}catch(_){}return r;});};}"
                            + "var ox=XMLHttpRequest.prototype.open;var os=XMLHttpRequest.prototype.send;"
                            + "XMLHttpRequest.prototype.open=function(m,u){this.__sfScUrl=String(u||'');return ox.apply(this,arguments);};"
                            + "XMLHttpRequest.prototype.send=function(){var self=this;if(ok(self.__sfScUrl)){self.addEventListener('load',function(){try{window.ScDiscoverBridge.onApiJson(self.__sfScUrl,self.responseText||'');}catch(_){}});}return os.apply(this,arguments);};"
                            + "})();";
                        try {
                            view.evaluateJavascript(hookJs, null);
                        } catch (Throwable ignored) {}
                    }

                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                        if (request != null && request.getUrl() != null) {
                            String host = request.getUrl().getHost();
                            if (host != null && (host.equals("api-v2.soundcloud.com") || host.equals("api.soundcloud.com"))) {
                                try {
                                    String cidParam = request.getUrl().getQueryParameter("client_id");
                                    if (cidParam != null && !cidParam.trim().isEmpty()) {
                                        YouTubeDirectPlugin.updateSoundCloudClientIdPublic(ctx, cidParam.trim());
                                        if (cidRef != null) cidRef.set(cidParam.trim());
                                    }
                                } catch (Throwable ignored) {}
                                Map<String, String> rh = request.getRequestHeaders();
                                if (rh != null) {
                                    for (Map.Entry<String, String> e : rh.entrySet()) {
                                        if ("authorization".equalsIgnoreCase(e.getKey()) && e.getValue() != null) {
                                            String authVal = e.getValue().trim();
                                            if (authVal.regionMatches(true, 0, "OAuth ", 0, 6)) {
                                                String tok = authVal.substring(6).trim();
                                                if (!tok.isEmpty()) {
                                                    putProtectedSecret(ctx, "sc_oauth_token", tok);
                                                    if (tokenRef != null) tokenRef.set(tok);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        return super.shouldInterceptRequest(view, request);
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        try {
                            CookieManager.getInstance().flush();
                        } catch (Throwable ignored) {}
                        String readHyd = "(function(){try{if(Array.isArray(window.__sc_hydration)){window.ScDiscoverBridge.onHydration(JSON.stringify(window.__sc_hydration));}}catch(_){}})();";
                        try {
                            view.evaluateJavascript(readHyd, null);
                        } catch (Throwable ignored) {}
                    }

                    @Override
                    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                        latch.countDown();
                        return true;
                    }
                });
                wvHolder.set(wv);
                wv.loadUrl("https://soundcloud.com/discover");
            } catch (Throwable ignored) {
                latch.countDown();
            }
        });

        try {
            latch.await(4500L, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        } finally {
            MAIN_HANDLER.post(() -> {
                WebView wv = wvHolder.getAndSet(null);
                ViewGroup hostRoot = hostRootHolder.getAndSet(null);
                if (wv != null) {
                    try {
                        if (hostRoot != null) hostRoot.removeView(wv);
                        wv.removeJavascriptInterface(bridgeName);
                        wv.onPause();
                        wv.stopLoading();
                        wv.loadUrl("about:blank");
                        wv.destroy();
                    } catch (Throwable ignored) {}
                }
            });
        }
    }

    private PlatformFetchResult loadSoundCloudPlaylistsResult(Context ctx) {
        String token = getSoundCloudOAuthToken(ctx);
        if (token.isEmpty()) {
            return new PlatformFetchResult("soundcloud", new ArrayList<>(), false, false, "SoundCloud session token missing");
        }
        AtomicReference<String> tokenRef = new AtomicReference<>(token);
        AtomicReference<String> cidRef = new AtomicReference<>(YouTubeDirectPlugin.getSoundCloudClientIdPublic(ctx, false));
        AtomicBoolean oauthRefreshedOnce = new AtomicBoolean(false);
        refreshSoundCloudProfile(ctx, tokenRef, cidRef, oauthRefreshedOnce);

        long scUserId = getPrefs(ctx).getLong("sc_user_id", 0L);
        int savedLikesCount = getPrefs(ctx).getInt("sc_likes_count", 0);
        String displayName = getPrefs(ctx).getString("soundcloud_display_name", "SoundCloud");
        Map<String, JSObject> personalizedOut = new LinkedHashMap<>();
        Map<String, JSObject> libraryOut = new LinkedHashMap<>();
        Map<String, JSObject> genericDiscoverOut = new LinkedHashMap<>();
        int successfulEndpoints = 0;
        String lastErr = "";

        // 1. User's Liked Tracks as a playable SoundCloud personalized playlist
        String likesPath = scUserId > 0L
            ? ("/users/" + scUserId + "/track_likes?limit=10")
            : "/me/track_likes?limit=10";
        try {
            String likesRaw = soundCloudApiGet(ctx, likesPath, tokenRef, cidRef, scUserId > 0L, oauthRefreshedOnce, 6000, 9000);
            successfulEndpoints++;
            JSONObject likesObj = new JSONObject(likesRaw);
            JSONArray col = likesObj.optJSONArray("collection");
            if (col != null && col.length() > 0) {
                String firstCover = "";
                for (int i = 0; i < col.length(); i++) {
                    JSONObject tr = col.optJSONObject(i) != null ? col.optJSONObject(i).optJSONObject("track") : null;
                    if (tr != null) {
                        firstCover = tr.optString("artwork_url", "").trim().replace("-large.", "-t500x500.");
                        if (!firstCover.isEmpty()) break;
                    }
                }
                JSObject likedPl = new JSObject();
                likedPl.put("id", "conn-sc-likes");
                likedPl.put("externalId", "likes");
                likedPl.put("source", "soundcloud");
                likedPl.put("title", "Liked Tracks");
                likedPl.put("creator", displayName);
                likedPl.put("coverUrl", sanitizeHttpsUrl(firstCover));
                likedPl.put("trackCount", Math.max(col.length(), savedLikesCount));
                likedPl.put("pageUrl", "https://soundcloud.com/you/likes");
                likedPl.put("category", "personalized");
                personalizedOut.put("likes", likedPl);
            }
        } catch (Throwable err) {
            lastErr = err.getMessage() != null ? err.getMessage() : "likes_error";
            android.util.Log.w(TAG, "sc likes failed (" + likesPath + "): " + lastErr);
        }

        // 1b. Direct personalized SoundCloud system-playlist URNs (Daily Drops, Weekly Wave, personalized-tracks)
        if (scUserId > 0L) {
            String[] directUrns = new String[] {
                "soundcloud:system-playlists:personalized-tracks:" + scUserId,
                "soundcloud:system-playlists:daily-drops:" + scUserId,
                "soundcloud:system-playlists:weekly-wave:" + scUserId
            };
            for (String urn : directUrns) {
                try {
                    String raw = soundCloudApiGet(
                        ctx,
                        "/system-playlists/" + urlEncode(urn) + "?representation=full",
                        tokenRef,
                        cidRef,
                        false,
                        oauthRefreshedOnce,
                        4500,
                        7000
                    );
                    JSONObject spObj = new JSONObject(raw);
                    JSONArray tracks = spObj.optJSONArray("tracks");
                    if (tracks != null && tracks.length() > 0) {
                        successfulEndpoints++;
                        addSoundCloudPlaylistObject(spObj, "Made for you · SoundCloud", true, personalizedOut);
                    }
                } catch (Throwable ignored) {}
            }
        }

        // 1c. Stations, liked system playlists, play-history contexts, recently played tracks, and user feed stream
        try {
            String stRaw = soundCloudApiGet(ctx, "/me/library/stations?limit=30", tokenRef, cidRef, false, oauthRefreshedOnce, 5000, 7500);
            successfulEndpoints++;
            JSONArray stCol = new JSONObject(stRaw).optJSONArray("collection");
            if (stCol != null) {
                for (int i = 0; i < stCol.length(); i++) {
                    JSONObject entry = stCol.optJSONObject(i);
                    if (entry == null) continue;
                    JSONObject plObj = entry.has("system_playlist")
                        ? entry.optJSONObject("system_playlist")
                        : (entry.has("playlist") ? entry.optJSONObject("playlist") : entry);
                    if (plObj != null) {
                        addSoundCloudPlaylistObject(plObj, "SoundCloud Station", true, personalizedOut);
                    }
                }
            }
        } catch (Throwable ignored) {}

        try {
            String urnRaw = soundCloudApiGet(ctx, "/me/system_playlist_likes/urns?limit=25", tokenRef, cidRef, false, oauthRefreshedOnce, 5000, 7500);
            successfulEndpoints++;
            JSONArray urnCol = new JSONObject(urnRaw).optJSONArray("collection");
            if (urnCol != null) {
                for (int i = 0; i < Math.min(urnCol.length(), 10); i++) {
                    String likedUrn = urnCol.optString(i, "").trim();
                    if (!likedUrn.startsWith("soundcloud:system-playlists:")) continue;
                    try {
                        String spRaw = soundCloudApiGet(
                            ctx,
                            "/system-playlists/" + urlEncode(likedUrn) + "?representation=full",
                            tokenRef,
                            cidRef,
                            true,
                            oauthRefreshedOnce,
                            4500,
                            7000
                        );
                        addSoundCloudPlaylistObject(new JSONObject(spRaw), "SoundCloud Mix", true, personalizedOut);
                    } catch (Throwable ignored) {}
                }
            }
        } catch (Throwable ignored) {}

        try {
            String ctxRaw = soundCloudApiGet(ctx, "/me/play-history/contexts?limit=25", tokenRef, cidRef, false, oauthRefreshedOnce, 5000, 7500);
            successfulEndpoints++;
            JSONArray ctxCol = new JSONObject(ctxRaw).optJSONArray("collection");
            if (ctxCol != null) {
                for (int i = 0; i < ctxCol.length(); i++) {
                    JSONObject entry = ctxCol.optJSONObject(i);
                    if (entry == null) continue;
                    if (entry.optJSONObject("system_playlist") != null) {
                        addSoundCloudPlaylistObject(entry.optJSONObject("system_playlist"), "SoundCloud Mix", true, personalizedOut);
                    } else if (entry.optJSONObject("playlist") != null) {
                        addSoundCloudPlaylistObject(entry.optJSONObject("playlist"), "SoundCloud", false, libraryOut);
                    }
                }
            }
        } catch (Throwable ignored) {}

        try {
            String histRaw = soundCloudApiGet(ctx, "/me/play-history/tracks?limit=40", tokenRef, cidRef, false, oauthRefreshedOnce, 5000, 7500);
            successfulEndpoints++;
            JSONArray histCol = new JSONObject(histRaw).optJSONArray("collection");
            if (histCol != null && histCol.length() > 0) {
                String firstCover = "";
                for (int i = 0; i < histCol.length(); i++) {
                    JSONObject tr = histCol.optJSONObject(i) != null ? histCol.optJSONObject(i).optJSONObject("track") : null;
                    if (tr != null) {
                        firstCover = tr.optString("artwork_url", "").trim().replace("-large.", "-t500x500.");
                        if (!firstCover.isEmpty()) break;
                    }
                }
                JSObject histPl = new JSObject();
                histPl.put("id", "conn-sc-play-history");
                histPl.put("externalId", "play-history");
                histPl.put("source", "soundcloud");
                histPl.put("title", "Recently Played");
                histPl.put("creator", displayName);
                histPl.put("coverUrl", sanitizeHttpsUrl(firstCover));
                histPl.put("trackCount", histCol.length());
                histPl.put("pageUrl", "https://soundcloud.com/you/history");
                histPl.put("category", "personalized");
                personalizedOut.put("play-history", histPl);
            }
        } catch (Throwable ignored) {}

        try {
            String streamRaw = soundCloudApiGet(ctx, "/stream?limit=40", tokenRef, cidRef, false, oauthRefreshedOnce, 5000, 7500);
            successfulEndpoints++;
            JSONArray sCol = new JSONObject(streamRaw).optJSONArray("collection");
            if (sCol != null && sCol.length() > 0) {
                String firstCover = "";
                int count = 0;
                for (int i = 0; i < sCol.length(); i++) {
                    JSONObject entry = sCol.optJSONObject(i);
                    if (entry == null) continue;
                    JSONObject tr = entry.optJSONObject("track");
                    if (tr != null) {
                        count++;
                        if (firstCover.isEmpty()) {
                            firstCover = tr.optString("artwork_url", "").trim().replace("-large.", "-t500x500.");
                        }
                    }
                }
                if (count > 0) {
                    JSObject streamPl = new JSObject();
                    streamPl.put("id", "conn-sc-stream");
                    streamPl.put("externalId", "stream");
                    streamPl.put("source", "soundcloud");
                    streamPl.put("title", "Your Feed · Following");
                    streamPl.put("creator", displayName);
                    streamPl.put("coverUrl", sanitizeHttpsUrl(firstCover));
                    streamPl.put("trackCount", count);
                    streamPl.put("pageUrl", "https://soundcloud.com/feed");
                    streamPl.put("category", "personalized");
                    personalizedOut.put("stream", streamPl);
                }
            }
        } catch (Throwable ignored) {}

        // 2. Personalized Platform Mixes (/mixed-selections -> Daily Drop, Discover Mixes, Stations vs generic charts)
        try {
            String mixRaw = soundCloudApiGet(ctx, "/mixed-selections?variant_ids=&limit=25&app_locale=en", tokenRef, cidRef, true, oauthRefreshedOnce, 6500, 9500);
            successfulEndpoints++;
            JSONObject mixRoot = new JSONObject(mixRaw);
            processSoundCloudMixedSelectionsJson(mixRoot, personalizedOut, genericDiscoverOut);
            String nextHref = mixRoot.optString("next_href", "").trim();
            if (nextHref.startsWith("https://api-v2.soundcloud.com/")) {
                String nextPath = nextHref.substring("https://api-v2.soundcloud.com".length());
                try {
                    String mixRaw2 = soundCloudApiGet(ctx, nextPath, tokenRef, cidRef, true, oauthRefreshedOnce, 5500, 8000);
                    processSoundCloudMixedSelectionsJson(new JSONObject(mixRaw2), personalizedOut, genericDiscoverOut);
                } catch (Throwable ignored) {}
            }
        } catch (Throwable err) {
            lastErr = err.getMessage() != null ? err.getMessage() : "mixed_selections_error";
            android.util.Log.w(TAG, "sc mixed-selections failed: " + lastErr);
        }

        // 2b. Discovery playlists endpoint (/playlists/discovery)
        try {
            String discRaw = soundCloudApiGet(ctx, "/playlists/discovery?limit=20", tokenRef, cidRef, true, oauthRefreshedOnce, 4500, 6500);
            JSONObject discRoot = new JSONObject(discRaw);
            JSONArray discCol = discRoot.optJSONArray("collection");
            if (discCol != null) {
                for (int i = 0; i < discCol.length(); i++) {
                    JSONObject entry = discCol.optJSONObject(i);
                    if (entry == null) continue;
                    JSONObject plObj = entry.has("system_playlist")
                        ? entry.optJSONObject("system_playlist")
                        : (entry.has("playlist") ? entry.optJSONObject("playlist") : entry);
                    if (plObj == null) continue;
                    String plUrn = plObj.optString("urn", "").trim();
                    String plTitle = plObj.optString("title", "").trim();
                    if (!isSoundCloudGenericShelfUrn("", plUrn) && isSoundCloudPersonalizedPlaylist(plUrn, plTitle, "")) {
                        addSoundCloudPlaylistObject(plObj, "SoundCloud Mix", true, personalizedOut);
                    }
                }
            }
        } catch (Throwable ignored) {}

        // 3. Created + Saved + Liked Playlists across SoundCloud v2 user & library endpoints
        List<String> scEndpoints = new ArrayList<>();
        if (scUserId > 0L) {
            scEndpoints.add("/users/" + scUserId + "/playlists_without_albums?limit=50");
            scEndpoints.add("/users/" + scUserId + "/playlists?limit=50");
            scEndpoints.add("/users/" + scUserId + "/playlist_likes?limit=50");
            scEndpoints.add("/users/" + scUserId + "/likes?limit=50");
        }
        scEndpoints.add("/me/library/all?limit=50");

        for (String ep : scEndpoints) {
            boolean allowPublic = ep.startsWith("/users/");
            try {
                String raw = soundCloudApiGet(ctx, ep, tokenRef, cidRef, allowPublic, oauthRefreshedOnce, 6500, 9500);
                successfulEndpoints++;
                JSONObject root = new JSONObject(raw);
                JSONArray col = root.optJSONArray("collection");
                if (col != null) {
                    for (int i = 0; i < col.length(); i++) {
                        JSONObject entry = col.optJSONObject(i);
                        if (entry == null) continue;
                        boolean isSystemEntry = entry.has("system_playlist")
                            || entry.optString("type", "").toLowerCase(Locale.ROOT).contains("system-playlist");
                        JSONObject plObj = entry.has("playlist")
                            ? entry.optJSONObject("playlist")
                            : (entry.has("system_playlist") ? entry.optJSONObject("system_playlist") : entry);
                        if (plObj == null) continue;
                        String kind = plObj.optString("kind", "").toLowerCase(Locale.ROOT);
                        String type = entry.optString("type", "").toLowerCase(Locale.ROOT);
                        if (!"playlist".equals(kind)
                            && !kind.contains("playlist")
                            && !type.contains("playlist")
                            && !plObj.has("track_count")
                            && !plObj.has("tracks")) {
                            continue;
                        }
                        if (isSystemEntry) {
                            addSoundCloudPlaylistObject(plObj, "SoundCloud Mix", true, personalizedOut);
                        } else {
                            addSoundCloudPlaylistObject(plObj, "SoundCloud", false, libraryOut);
                        }
                    }
                }
                // Follow 1 next_href page on user created playlists when available
                if (ep.contains("/playlists_without_albums")) {
                    String nextHref = root.optString("next_href", "").trim();
                    if (nextHref.startsWith("https://api-v2.soundcloud.com/")) {
                        String nextPath = nextHref.substring("https://api-v2.soundcloud.com".length());
                        try {
                            String raw2 = soundCloudApiGet(ctx, nextPath, tokenRef, cidRef, true, oauthRefreshedOnce, 6000, 9000);
                            JSONArray col2 = new JSONObject(raw2).optJSONArray("collection");
                            if (col2 != null) {
                                for (int i = 0; i < col2.length(); i++) {
                                    JSONObject p2 = col2.optJSONObject(i);
                                    if (p2 != null) addSoundCloudPlaylistObject(p2, "SoundCloud", false, libraryOut);
                                }
                            }
                        } catch (Throwable ignored) {}
                    }
                }
            } catch (Throwable err) {
                lastErr = err.getMessage() != null ? err.getMessage() : "sc_endpoint_error";
                android.util.Log.w(TAG, "sc endpoint failed (" + ep + "): " + lastErr);
            }
        }

        // 4. Headless Discover Capture fallback when raw api-v2 withheld personalized shelves
        if (personalizedOut.isEmpty()) {
            captureSoundCloudDiscoverViaWebView(ctx, tokenRef, cidRef, personalizedOut, genericDiscoverOut);
        }

        Map<String, JSObject> out = new LinkedHashMap<>();
        out.putAll(personalizedOut);
        for (Map.Entry<String, JSObject> e : libraryOut.entrySet()) {
            out.putIfAbsent(e.getKey(), e.getValue());
        }
        int genericCap = (personalizedOut.isEmpty() && libraryOut.isEmpty()) ? 24 : 10;
        int addedGeneric = 0;
        for (Map.Entry<String, JSObject> e : genericDiscoverOut.entrySet()) {
            if (addedGeneric >= genericCap) break;
            if (!out.containsKey(e.getKey())) {
                out.put(e.getKey(), e.getValue());
                addedGeneric++;
            }
        }

        android.util.Log.d(
            TAG,
            "sc playlists total=" + out.size()
                + " personalized=" + personalizedOut.size()
                + " library=" + libraryOut.size()
                + " generic=" + addedGeneric
                + " okEndpoints=" + successfulEndpoints
        );
        if (!out.isEmpty()) {
            List<JSObject> list = new ArrayList<>(out.values());
            savePersistedPlatformPlaylists(ctx, SC_PLAYLISTS_PREF, list);
            return new PlatformFetchResult("soundcloud", list, true, successfulEndpoints >= 2, "");
        }
        List<JSObject> persisted = loadPersistedPlatformPlaylists(ctx, SC_PLAYLISTS_PREF);
        if (successfulEndpoints == 0) {
            return new PlatformFetchResult("soundcloud", persisted, false, false, lastErr.isEmpty() ? "SoundCloud unreachable" : lastErr);
        }
        return new PlatformFetchResult("soundcloud", persisted, true, persisted.isEmpty() && successfulEndpoints >= 3, lastErr);
    }

    private PlatformFetchResult loadSpotifyPlaylistsResult(Context ctx, boolean forceRefresh) {
        hydrateSpotifyCacheFromPrefsIfEmpty(ctx);
        String bearer = ensureSpotifyBearerToken(ctx, forceRefresh || spotifyPathfinderCache.isEmpty());
        boolean spotifyRateLimited = !refreshSpotifyProfile(ctx);

        Map<String, JSObject> out = new LinkedHashMap<>();
        synchronized (spotifyPathfinderCache) {
            for (Map.Entry<String, JSObject> entry : spotifyPathfinderCache.entrySet()) {
                out.putIfAbsent(entry.getKey(), entry.getValue());
            }
        }

        boolean liveApiOk = false;
        boolean webviewRefreshedThisCall = false;
        String lastErr = "";

        if (!bearer.isEmpty() && !spotifyRateLimited) {
            for (int attempt = 0; attempt < 2 && !spotifyRateLimited; attempt++) {
                try {
                    Map<String, String> headers = buildSpotifyHeaders(ctx, bearer);

                    // 1. User's Personalized Top Affinity Mixes
                    String[][] topRanges = new String[][]{
                        {"top-short", "short_term", "On Repeat · Top Mix"},
                        {"top-medium", "medium_term", "Your Favorites Mix"}
                    };
                    for (String[] trSpec : topRanges) {
                        if (spotifyRateLimited) break;
                        try {
                            String topRaw = httpRequest("GET", "https://api.spotify.com/v1/me/top/tracks?limit=30&time_range=" + trSpec[1], headers, null, 5500, 8000);
                            liveApiOk = true;
                            JSONObject topObj = new JSONObject(topRaw);
                            JSONArray tItems = topObj.optJSONArray("items");
                            if (tItems != null && tItems.length() > 0) {
                                String firstCover = "";
                                JSONObject t0 = tItems.optJSONObject(0);
                                if (t0 != null && t0.optJSONObject("album") != null) {
                                    firstCover = extractSpotifyImages(t0.optJSONObject("album").optJSONArray("images"));
                                }
                                JSObject mix = new JSObject();
                                mix.put("id", "conn-sp-" + trSpec[0]);
                                mix.put("externalId", trSpec[0]);
                                mix.put("source", "spotify");
                                mix.put("title", trSpec[2]);
                                mix.put("creator", "Made for " + getPrefs(ctx).getString("spotify_display_name", "You"));
                                mix.put("coverUrl", sanitizeHttpsUrl(firstCover));
                                mix.put("trackCount", tItems.length());
                                mix.put("pageUrl", "https://open.spotify.com/collection/tracks");
                                mix.put("category", "personalized");
                                out.put(trSpec[0], mix);
                            }
                        } catch (Throwable err) {
                            String em = err.getMessage() != null ? err.getMessage() : "";
                            if (em.contains("HTTP_429")) {
                                spotifyRateLimited = true;
                                android.util.Log.w(TAG, "sp /v1/me/top/tracks HTTP_429 -> bailing out of /v1 calls");
                                break;
                            }
                        }
                    }

                    if (spotifyRateLimited) break;

                    // 2. Liked Songs virtual playlist
                    try {
                        String savedRaw = httpRequest("GET", "https://api.spotify.com/v1/me/tracks?limit=1", headers, null, 5500, 8000);
                        liveApiOk = true;
                        JSONObject savedObj = new JSONObject(savedRaw);
                        int total = savedObj.optInt("total", 0);
                        if (total > 0) {
                            String cover = "";
                            JSONArray items = savedObj.optJSONArray("items");
                            if (items != null && items.length() > 0 && items.optJSONObject(0) != null) {
                                JSONObject tr = items.optJSONObject(0).optJSONObject("track");
                                if (tr != null && tr.optJSONObject("album") != null) {
                                    cover = extractSpotifyImages(tr.optJSONObject("album").optJSONArray("images"));
                                }
                            }
                            JSObject liked = new JSObject();
                            liked.put("id", "conn-sp-liked");
                            liked.put("externalId", "liked");
                            liked.put("source", "spotify");
                            liked.put("title", "Liked Songs");
                            liked.put("creator", getPrefs(ctx).getString("spotify_display_name", "Spotify"));
                            liked.put("coverUrl", sanitizeHttpsUrl(cover));
                            liked.put("trackCount", total);
                            liked.put("pageUrl", "https://open.spotify.com/collection/tracks");
                            liked.put("category", "personalized");
                            out.put("liked", liked);
                        }
                    } catch (Exception err) {
                        lastErr = err.getMessage() != null ? err.getMessage() : "sp_tracks_err";
                        android.util.Log.w(TAG, "sp /v1/me/tracks err=" + lastErr);
                        if (lastErr.contains("HTTP_429")) {
                            spotifyRateLimited = true;
                            break;
                        }
                        if (attempt == 0 && !webviewRefreshedThisCall && (lastErr.contains("HTTP_401") || lastErr.contains("HTTP_403"))) {
                            webviewRefreshedThisCall = true;
                            bearer = ensureSpotifyBearerToken(ctx, true);
                            if (!bearer.isEmpty()) continue;
                        }
                    }

                    // 3. Saved & Followed User Playlists (paginated up to 4 pages = 200 playlists)
                    String nextUrl = "https://api.spotify.com/v1/me/playlists?limit=50";
                    for (int page = 0; page < 4 && nextUrl != null && nextUrl.startsWith("https://api.spotify.com/v1/"); page++) {
                        String plsRaw = httpRequest("GET", nextUrl, headers, null, 6500, 9500);
                        liveApiOk = true;
                        JSONObject plsObj = new JSONObject(plsRaw);
                        JSONArray items = plsObj.optJSONArray("items");
                        if (items != null) {
                            for (int i = 0; i < items.length(); i++) {
                                JSONObject p = items.optJSONObject(i);
                                if (p == null) continue;
                                String pid = p.optString("id", "").trim();
                                String title = p.optString("name", "").trim();
                                if (pid.isEmpty() || title.isEmpty()) continue;
                                JSONObject owner = p.optJSONObject("owner");
                                String ownerId = owner != null ? owner.optString("id", "").trim() : "";
                                String creator = owner != null ? owner.optString("display_name", "Spotify").trim() : "Spotify";
                                String lowerTitle = title.toLowerCase(Locale.ROOT);
                                boolean isPersonalized = "spotify".equalsIgnoreCase(ownerId)
                                    || lowerTitle.contains("daily mix")
                                    || lowerTitle.contains("discover weekly")
                                    || lowerTitle.contains("release radar")
                                    || lowerTitle.contains("on repeat")
                                    || lowerTitle.contains("daylist")
                                    || lowerTitle.contains("blend")
                                    || lowerTitle.contains("time capsule");
                                String cover = sanitizeHttpsUrl(extractSpotifyImages(p.optJSONArray("images")));
                                JSONObject tracksMeta = p.optJSONObject("tracks");
                                int count = tracksMeta != null ? tracksMeta.optInt("total", 0) : 0;
                                JSObject existing = out.get(pid);
                                if (existing != null) {
                                    existing.put("title", title);
                                    if (!cover.isEmpty()) {
                                        existing.put("coverUrl", cover);
                                    }
                                    if (tracksMeta != null && tracksMeta.has("total")) {
                                        existing.put("trackCount", count);
                                    }
                                    if (isPersonalized) {
                                        existing.put("category", "personalized");
                                    }
                                } else {
                                    JSObject pl = new JSObject();
                                    pl.put("id", "conn-sp-" + pid);
                                    pl.put("externalId", pid);
                                    pl.put("source", "spotify");
                                    pl.put("title", title);
                                    pl.put("creator", creator.isEmpty() ? "Spotify" : creator);
                                    pl.put("coverUrl", cover);
                                    pl.put("trackCount", Math.max(0, count));
                                    pl.put("pageUrl", "https://open.spotify.com/playlist/" + pid);
                                    pl.put("category", isPersonalized ? "personalized" : "library");
                                    out.put(pid, pl);
                                }
                            }
                        }
                        String rawNext = plsObj.optString("next", "").trim();
                        nextUrl = (!rawNext.isEmpty() && !"null".equalsIgnoreCase(rawNext) && rawNext.startsWith("https://api.spotify.com/v1/"))
                            ? rawNext
                            : null;
                    }
                    break;
                } catch (Exception err) {
                    lastErr = err.getMessage() != null ? err.getMessage() : "sp_playlists_err";
                    android.util.Log.w(TAG, "sp /v1/me/playlists err=" + lastErr);
                    if (lastErr.contains("HTTP_429")) {
                        spotifyRateLimited = true;
                        break;
                    }
                    if (attempt == 0 && !webviewRefreshedThisCall && (lastErr.contains("HTTP_401") || lastErr.contains("HTTP_403"))) {
                        webviewRefreshedThisCall = true;
                        bearer = ensureSpotifyBearerToken(ctx, true);
                        if (!bearer.isEmpty()) continue;
                    }
                    break;
                }
            }
        }

        synchronized (spotifyPathfinderCache) {
            for (Map.Entry<String, JSObject> entry : spotifyPathfinderCache.entrySet()) {
                JSObject pf = entry.getValue();
                JSObject existing = out.get(entry.getKey());
                if (existing == null) {
                    out.put(entry.getKey(), pf);
                } else {
                    if (existing.optString("coverUrl", "").isEmpty() && !pf.optString("coverUrl", "").isEmpty()) {
                        existing.put("coverUrl", pf.optString("coverUrl", ""));
                    }
                    if ("personalized".equals(pf.optString("category", ""))) {
                        existing.put("category", "personalized");
                    }
                }
            }
        }

        // Backfill missing Spotify playlist covers via auth-free Spotify oEmbed (covers Daily Mix,
        // Phonk Mix, Discover Weekly, and playlists whose API/Pathfinder items omit image sources).
        List<JSObject> missingCoverPlaylists = new ArrayList<>();
        for (JSObject pl : out.values()) {
            if (pl == null) continue;
            String existingCover = pl.optString("coverUrl", "").trim();
            String extId = pl.optString("externalId", "").trim();
            if (existingCover.isEmpty() && !extId.isEmpty() && !"liked".equals(extId) && !extId.contains(":")) {
                missingCoverPlaylists.add(pl);
                if (missingCoverPlaylists.size() >= 18) break;
            }
        }
        if (!missingCoverPlaylists.isEmpty()) {
            ExecutorService coverPool = Executors.newFixedThreadPool(Math.min(4, missingCoverPlaylists.size()));
            try {
                List<Future<?>> tasks = new ArrayList<>();
                for (JSObject pl : missingCoverPlaylists) {
                    final String pid = pl.optString("externalId", "").trim();
                    final String targetUrl = "https://open.spotify.com/playlist/" + pid;
                    tasks.add(coverPool.submit(() -> {
                        try {
                            String oembedUrl = "https://open.spotify.com/oembed?url=" + URLEncoder.encode(targetUrl, "UTF-8");
                            String raw = httpRequest("GET", oembedUrl, null, null, 3500, 5000);
                            String thumb = sanitizeHttpsUrl(new JSONObject(raw).optString("thumbnail_url", ""));
                            if (!thumb.isEmpty()) {
                                synchronized (pl) {
                                    pl.put("coverUrl", thumb);
                                }
                            }
                        } catch (Throwable ignored) {}
                    }));
                }
                for (Future<?> f : tasks) {
                    try {
                        f.get(5500, TimeUnit.MILLISECONDS);
                    } catch (Throwable ignored) {}
                }
            } finally {
                coverPool.shutdownNow();
            }
        }

        android.util.Log.d(TAG, "sp playlists total=" + out.size() + " liveApiOk=" + liveApiOk + " rateLimited=" + spotifyRateLimited + " backfilled=" + missingCoverPlaylists.size());
        if (!out.isEmpty()) {
            List<JSObject> list = new ArrayList<>(out.values());
            savePersistedPlatformPlaylists(ctx, SP_PLAYLISTS_PREF, list);
            return new PlatformFetchResult("spotify", list, true, liveApiOk && !spotifyRateLimited, "");
        }
        List<JSObject> persisted = loadPersistedPlatformPlaylists(ctx, SP_PLAYLISTS_PREF);
        return new PlatformFetchResult("spotify", persisted, liveApiOk, false, lastErr.isEmpty() ? "Spotify playlists unavailable" : lastErr);
    }

    // =========================================================================
    // TRACKS INSIDE CONNECTED PLAYLIST
    // =========================================================================

    @PluginMethod
    public void fetchConnectedPlaylistTracks(PluginCall call) {
        final String platform = call.getString("platform", "").trim().toLowerCase(Locale.ROOT);
        final String externalId = call.getString("externalId", "").trim();
        final String pageUrl = call.getString("pageUrl", "").trim();
        final Context ctx = getContext().getApplicationContext();

        if (externalId.isEmpty() || (!"youtube".equals(platform) && !"soundcloud".equals(platform) && !"spotify".equals(platform))) {
            call.reject("Invalid playlist specifier");
            return;
        }

        IO_EXECUTOR.execute(() -> {
            try {
                JSArray tracks = new JSArray();
                AtomicBoolean confirmedEmpty = new AtomicBoolean();
                if ("youtube".equals(platform)) {
                    tracks = fetchYouTubePlaylistTracksInternal(externalId);
                } else if ("soundcloud".equals(platform)) {
                    String secretToken = "";
                    if (isPlatformSignedIn(ctx, platform)) {
                        for (JSObject item : loadPersistedPlatformPlaylists(ctx, SC_PLAYLISTS_PREF)) {
                            if (externalId.equals(item.optString("externalId", ""))) {
                                secretToken = item.optString("secretToken", "");
                                break;
                            }
                        }
                    }
                    tracks = fetchSoundCloudPlaylistTracksInternal(ctx, externalId, secretToken);
                } else if ("spotify".equals(platform)) {
                    tracks = fetchSpotifyPlaylistTracksInternal(ctx, externalId, pageUrl, confirmedEmpty);
                }

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("platform", platform);
                ret.put("externalId", externalId);
                ret.put("confirmedEmpty", confirmedEmpty.get());
                ret.put("tracks", tracks);
                call.resolve(ret);
            } catch (Throwable ex) {
                JSObject fail = new JSObject();
                fail.put("ok", false);
                fail.put("error", ex.getMessage() != null ? ex.getMessage() : "Unable to load tracks");
                fail.put("tracks", new JSArray());
                call.resolve(fail);
            }
        });
    }

    private JSArray fetchYouTubePlaylistTracksInternal(String playlistId) throws Exception {
        String cleanId = playlistId.startsWith("VL") ? playlistId.substring(2) : playlistId;
        String browseId = (playlistId.startsWith("VL") || playlistId.startsWith("FE")) ? playlistId : ("VL" + playlistId);
        JSArray out = new JSArray();
        Set<String> seen = new HashSet<>();

        // Personalized Radio/Mix playlists (RDTMAK*, RDAT*, RDQM*, RDM*) resolve best via youtubei/v1/next
        if (cleanId.startsWith("RD")) {
            try {
                JSONObject extra = new JSONObject();
                extra.put("playlistId", cleanId);
                extra.put("isAudioOnly", true);
                String raw = postYouTubeInnerTube(
                    "https://music.youtube.com/youtubei/v1/next?prettyPrint=false",
                    "WEB_REMIX",
                    "1.20250101.01.00",
                    extra
                );
                extractYouTubeTracksFromNode(new JSONObject(raw), out, seen, playlistId, 0);
                android.util.Log.d("ConnectedAccounts", "ytm next " + cleanId + " bytes=" + raw.length() + " out=" + out.length());
            } catch (Throwable err) {
                android.util.Log.w("ConnectedAccounts", "ytm next " + cleanId + " err=" + err.getMessage());
            }
            if (out.length() > 0) return out;
        }

        try {
            JSONObject extra = new JSONObject();
            extra.put("browseId", browseId);
            String raw = postYouTubeInnerTube(
                "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false",
                "WEB_REMIX",
                "1.20250101.01.00",
                extra
            );
            extractYouTubeTracksFromNode(new JSONObject(raw), out, seen, playlistId, 0);
            android.util.Log.d("ConnectedAccounts", "ytm tracks " + browseId + " bytes=" + raw.length() + " out=" + out.length());
        } catch (Throwable err) {
            android.util.Log.w("ConnectedAccounts", "ytm tracks " + browseId + " err=" + err.getMessage());
        }

        if (out.length() == 0) {
            try {
                JSONObject extra = new JSONObject();
                extra.put("browseId", browseId);
                String raw = postYouTubeInnerTube(
                    "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false",
                    "WEB",
                    "2.20250101.01.00",
                    extra
                );
                extractYouTubeTracksFromNode(new JSONObject(raw), out, seen, playlistId, 0);
                android.util.Log.d("ConnectedAccounts", "yt tracks " + browseId + " bytes=" + raw.length() + " out=" + out.length());
            } catch (Throwable err) {
                android.util.Log.w("ConnectedAccounts", "yt tracks " + browseId + " err=" + err.getMessage());
            }
        }

        if (out.length() == 0 && !cleanId.startsWith("FE")) {
            try {
                JSONObject extra = new JSONObject();
                extra.put("playlistId", cleanId);
                extra.put("isAudioOnly", true);
                String raw = postYouTubeInnerTube(
                    "https://music.youtube.com/youtubei/v1/next?prettyPrint=false",
                    "WEB_REMIX",
                    "1.20250101.01.00",
                    extra
                );
                extractYouTubeTracksFromNode(new JSONObject(raw), out, seen, playlistId, 0);
            } catch (Throwable ignored) {}
        }
        return out;
    }

    private void extractYouTubeTracksFromNode(Object node, JSArray out, Set<String> seen, String playlistTitleFallback, int depth) {
        if (node == null || depth > 42 || out.length() >= 100) return;
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            if (obj.has("musicResponsiveListItemRenderer")) {
                parseYouTubeMusicRow(obj.optJSONObject("musicResponsiveListItemRenderer"), out, seen);
            }
            if (obj.has("playlistVideoRenderer")) {
                parseYouTubeWebVideoRow(obj.optJSONObject("playlistVideoRenderer"), out, seen);
            }
            if (obj.has("playlistPanelVideoRenderer")) {
                parseYouTubeWebVideoRow(obj.optJSONObject("playlistPanelVideoRenderer"), out, seen);
            }
            if (obj.has("videoRenderer")) {
                parseYouTubeWebVideoRow(obj.optJSONObject("videoRenderer"), out, seen);
            }
            if (obj.has("lockupViewModel")) {
                parseYouTubeLockupVideoRow(obj.optJSONObject("lockupViewModel"), out, seen);
            }
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                extractYouTubeTracksFromNode(obj.opt(keys.next()), out, seen, playlistTitleFallback, depth + 1);
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                extractYouTubeTracksFromNode(arr.opt(i), out, seen, playlistTitleFallback, depth + 1);
            }
        }
    }

    private void parseYouTubeMusicRow(JSONObject row, JSArray out, Set<String> seen) {
        if (row == null) return;
        String videoId = "";
        JSONObject pData = row.optJSONObject("playlistItemData");
        if (pData != null) videoId = pData.optString("videoId", "").trim();
        if (videoId.isEmpty() && row.optJSONObject("overlay") != null) {
            JSONObject ov = row.optJSONObject("overlay").optJSONObject("musicItemThumbnailOverlayRenderer");
            if (ov != null && ov.optJSONObject("content") != null) {
                JSONObject pb = ov.optJSONObject("content").optJSONObject("musicPlayButtonRenderer");
                if (pb != null && pb.optJSONObject("playNavigationEndpoint") != null) {
                    JSONObject we = pb.optJSONObject("playNavigationEndpoint").optJSONObject("watchEndpoint");
                    if (we != null) videoId = we.optString("videoId", "").trim();
                }
            }
        }
        if (!LazyPatterns.YT_VIDEO_ID_PATTERN.matcher(videoId).matches() || !seen.add(videoId)) return;

        String title = "";
        String artist = "";
        int durationSec = 0;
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
                    durationSec = parseDurationSeconds(sub);
                }
            }
        }
        if (durationSec <= 0) {
            JSONArray fixedCols = row.optJSONArray("fixedColumns");
            if (fixedCols != null && fixedCols.length() > 0 && fixedCols.optJSONObject(0) != null) {
                JSONObject fc0 = fixedCols.optJSONObject(0).optJSONObject("musicResponsiveListItemFixedColumnRenderer");
                if (fc0 != null) durationSec = parseDurationSeconds(readRunsText(fc0.optJSONObject("text")));
            }
        }
        if (title.isEmpty()) return;
        String cover = extractBestThumbnail(row.optJSONObject("thumbnail"));
        if (cover.isEmpty()) {
            cover = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
        }
        JSObject tr = new JSObject();
        tr.put("id", "ext-youtube-" + videoId);
        tr.put("title", title);
        tr.put("artistName", artist.isEmpty() ? "YouTube Music" : artist);
        tr.put("durationSec", durationSec > 0 ? durationSec : 180);
        tr.put("coverUrl", sanitizeHttpsUrl(cover));
        tr.put("pageUrl", "https://www.youtube.com/watch?v=" + videoId);
        tr.put("source", "youtube");
        out.put(tr);
    }

    private void parseYouTubeWebVideoRow(JSONObject row, JSArray out, Set<String> seen) {
        if (row == null) return;
        String videoId = row.optString("videoId", "").trim();
        if (!LazyPatterns.YT_VIDEO_ID_PATTERN.matcher(videoId).matches() || !seen.add(videoId)) return;
        String title = readRunsText(row.optJSONObject("title"));
        if (title.isEmpty()) title = row.optString("title", "").trim();
        if (title.isEmpty() || "[Private video]".equals(title) || "[Deleted video]".equals(title)) return;
        String artist = readRunsText(row.optJSONObject("shortBylineText"));
        if (artist.isEmpty()) artist = readRunsText(row.optJSONObject("longBylineText"));
        int dur = 0;
        try {
            dur = Integer.parseInt(row.optString("lengthSeconds", "0").trim());
        } catch (Throwable ignored) {}
        if (dur <= 0) {
            dur = parseDurationSeconds(readRunsText(row.optJSONObject("lengthText")));
        }
        String cover = extractBestThumbnail(row.optJSONObject("thumbnail"));
        if (cover.isEmpty()) cover = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";

        JSObject tr = new JSObject();
        tr.put("id", "ext-youtube-" + videoId);
        tr.put("title", title);
        tr.put("artistName", artist.isEmpty() ? "YouTube" : artist);
        tr.put("durationSec", dur > 0 ? dur : 180);
        tr.put("coverUrl", sanitizeHttpsUrl(cover));
        tr.put("pageUrl", "https://www.youtube.com/watch?v=" + videoId);
        tr.put("source", "youtube");
        out.put(tr);
    }

    private void parseYouTubeLockupVideoRow(JSONObject row, JSArray out, Set<String> seen) {
        if (row == null) return;
        String videoId = row.optString("contentId", "").trim();
        String ctype = row.optString("contentType", "").trim();
        if (!"LOCKUP_CONTENT_TYPE_VIDEO".equals(ctype) && !ctype.isEmpty() && !LazyPatterns.YT_VIDEO_ID_PATTERN.matcher(videoId).matches()) {
            return;
        }
        if (!LazyPatterns.YT_VIDEO_ID_PATTERN.matcher(videoId).matches() || !seen.add(videoId)) return;

        JSONObject meta = row.optJSONObject("metadata");
        JSONObject lvm = meta != null ? meta.optJSONObject("lockupMetadataViewModel") : null;
        if (lvm == null) return;
        String title = lvm.optJSONObject("title") != null ? lvm.optJSONObject("title").optString("content", "").trim() : "";
        if (title.isEmpty()) return;

        String artist = "";
        JSONObject contentMeta = lvm.optJSONObject("metadata") != null
            ? lvm.optJSONObject("metadata").optJSONObject("contentMetadataViewModel")
            : null;
        if (contentMeta != null) {
            JSONArray rows = contentMeta.optJSONArray("metadataRows");
            if (rows != null && rows.length() > 0 && rows.optJSONObject(0) != null) {
                JSONArray parts = rows.optJSONObject(0).optJSONArray("metadataParts");
                if (parts != null && parts.length() > 0 && parts.optJSONObject(0) != null) {
                    JSONObject tObj = parts.optJSONObject(0).optJSONObject("text");
                    if (tObj != null) artist = tObj.optString("content", "").trim();
                }
            }
        }

        int durationSec = 0;
        JSONObject ci = row.optJSONObject("contentImage");
        JSONObject tvm = ci != null ? ci.optJSONObject("thumbnailViewModel") : null;
        if (tvm != null) {
            JSONArray overlays = tvm.optJSONArray("overlays");
            if (overlays != null) {
                for (int i = 0; i < overlays.length() && durationSec <= 0; i++) {
                    JSONObject ov = overlays.optJSONObject(i);
                    JSONObject bottom = ov != null ? ov.optJSONObject("thumbnailBottomOverlayViewModel") : null;
                    JSONArray badges = bottom != null ? bottom.optJSONArray("badges") : null;
                    if (badges != null) {
                        for (int b = 0; b < badges.length() && durationSec <= 0; b++) {
                            JSONObject bObj = badges.optJSONObject(b);
                            JSONObject badge = bObj != null ? bObj.optJSONObject("thumbnailBadgeViewModel") : null;
                            if (badge != null) {
                                int d = parseDurationSeconds(badge.optString("text", ""));
                                if (d > 0) durationSec = d;
                            }
                        }
                    }
                }
            }
        }

        String cover = extractBestThumbnail(ci);
        if (cover.isEmpty()) cover = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";

        JSObject tr = new JSObject();
        tr.put("id", "ext-youtube-" + videoId);
        tr.put("title", title);
        tr.put("artistName", artist.isEmpty() ? "YouTube" : artist);
        tr.put("durationSec", durationSec > 0 ? durationSec : 180);
        tr.put("coverUrl", sanitizeHttpsUrl(cover));
        tr.put("pageUrl", "https://www.youtube.com/watch?v=" + videoId);
        tr.put("source", "youtube");
        out.put(tr);
    }

    private JSArray fetchSoundCloudPlaylistTracksInternal(Context ctx, String externalId, String secretToken) throws Exception {
        String token = getSoundCloudOAuthToken(ctx);
        AtomicReference<String> tokenRef = new AtomicReference<>(token);
        AtomicReference<String> cidRef = new AtomicReference<>(YouTubeDirectPlugin.getSoundCloudClientIdPublic(ctx, false));
        AtomicBoolean oauthRefreshedOnce = new AtomicBoolean(false);
        long scUserId = getPrefs(ctx).getLong("sc_user_id", 0L);

        JSArray out = new JSArray();
        if ("play-history".equals(externalId)) {
            String raw = soundCloudApiGet(ctx, "/me/play-history/tracks?limit=60", tokenRef, cidRef, false, oauthRefreshedOnce, 6000, 9000);
            JSONArray col = new JSONObject(raw).optJSONArray("collection");
            if (col != null) {
                for (int i = 0; i < col.length(); i++) {
                    JSONObject item = col.optJSONObject(i);
                    JSONObject t = item != null ? item.optJSONObject("track") : null;
                    if (t != null) appendSoundCloudTrack(t, "SoundCloud", out);
                }
            }
            return out;
        }
        if ("stream".equals(externalId)) {
            String raw = soundCloudApiGet(ctx, "/stream?limit=60", tokenRef, cidRef, false, oauthRefreshedOnce, 6000, 9000);
            JSONArray col = new JSONObject(raw).optJSONArray("collection");
            if (col != null) {
                for (int i = 0; i < col.length(); i++) {
                    JSONObject item = col.optJSONObject(i);
                    if (item == null) continue;
                    JSONObject t = item.optJSONObject("track");
                    if (t != null) {
                        appendSoundCloudTrack(t, "SoundCloud", out);
                    } else if (item.optJSONObject("playlist") != null) {
                        JSONArray pts = item.optJSONObject("playlist").optJSONArray("tracks");
                        if (pts != null) {
                            for (int j = 0; j < pts.length(); j++) {
                                JSONObject pt = pts.optJSONObject(j);
                                if (pt != null) appendSoundCloudTrack(pt, "SoundCloud", out);
                            }
                        }
                    }
                }
            }
            return out;
        }
        if ("likes".equals(externalId)) {
            String path = scUserId > 0L
                ? ("/users/" + scUserId + "/track_likes?limit=80")
                : "/me/track_likes?limit=80";
            String raw = soundCloudApiGet(ctx, path, tokenRef, cidRef, scUserId > 0L, oauthRefreshedOnce, 6500, 9500);
            JSONObject obj = new JSONObject(raw);
            JSONArray col = obj.optJSONArray("collection");
            if (col != null) {
                for (int i = 0; i < col.length(); i++) {
                    JSONObject item = col.optJSONObject(i);
                    JSONObject t = item != null ? item.optJSONObject("track") : null;
                    if (t != null) appendSoundCloudTrack(t, "SoundCloud", out);
                }
            }
            return out;
        }

        StringBuilder pathSb;
        if (externalId != null && externalId.startsWith("soundcloud:system-playlists:")) {
            pathSb = new StringBuilder("/system-playlists/")
                .append(urlEncode(externalId))
                .append("?representation=full");
        } else {
            pathSb = new StringBuilder("/playlists/")
                .append(urlEncode(externalId))
                .append("?representation=full");
        }
        if (secretToken != null && !secretToken.isEmpty()) {
            pathSb.append("&secret_token=").append(urlEncode(secretToken));
        }

        String raw = soundCloudApiGet(ctx, pathSb.toString(), tokenRef, cidRef, true, oauthRefreshedOnce, 6500, 9500);
        JSONObject plObj = new JSONObject(raw);
        JSONObject plUser = plObj.optJSONObject("user");
        String plCreator = plUser != null ? plUser.optString("username", "SoundCloud").trim() : "SoundCloud";
        JSONArray rawTracks = plObj.optJSONArray("tracks");
        if (rawTracks == null) return out;

        List<JSONObject> hydrated = new ArrayList<>();
        List<Long> missingIds = new ArrayList<>();
        for (int i = 0; i < rawTracks.length() && hydrated.size() + missingIds.size() < 90; i++) {
            JSONObject t = rawTracks.optJSONObject(i);
            if (t == null) continue;
            if (!t.optString("title", "").trim().isEmpty() && !t.optString("permalink_url", "").trim().isEmpty()) {
                hydrated.add(t);
            } else if (t.optLong("id", 0L) > 0L) {
                missingIds.add(t.optLong("id", 0L));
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
                    String extraRaw = soundCloudApiGet(ctx, "/tracks?ids=" + csv, tokenRef, cidRef, true, oauthRefreshedOnce, 5500, 8500);
                    JSONArray extra = new JSONArray(extraRaw);
                    for (int k = 0; k < extra.length(); k++) {
                        if (extra.optJSONObject(k) != null) hydrated.add(extra.optJSONObject(k));
                    }
                } catch (Throwable err) {
                    android.util.Log.w(TAG, "sc /tracks?ids hydration err: " + err.getMessage());
                }
            }
        }
        for (JSONObject t : hydrated) {
            appendSoundCloudTrack(t, plCreator, out);
        }
        return out;
    }

    private void appendSoundCloudTrack(JSONObject trObj, String fallbackArtist, JSArray out) {
        long tid = trObj.optLong("id", 0L);
        String title = trObj.optString("title", "").trim();
        String pageUrl = sanitizeHttpsUrl(trObj.optString("permalink_url", ""));
        if (tid <= 0L || title.isEmpty() || pageUrl.isEmpty()) return;
        YouTubeDirectPlugin.cacheSoundCloudTranscodingHintFromTrackJson(trObj);
        JSONObject tu = trObj.optJSONObject("user");
        String artist = tu != null ? tu.optString("username", fallbackArtist).trim() : fallbackArtist;
        String cover = trObj.optString("artwork_url", "").trim();
        if (cover.isEmpty() && tu != null) cover = tu.optString("avatar_url", "").trim();
        if (!cover.isEmpty()) cover = cover.replace("-large.", "-t500x500.");
        int durSec = Math.max(1, (int) Math.round(trObj.optLong("duration", 0L) / 1000.0));
        JSObject tr = new JSObject();
        tr.put("id", "ext-sc-" + tid);
        tr.put("title", title);
        tr.put("artistName", artist.isEmpty() ? "SoundCloud" : artist);
        tr.put("durationSec", durSec);
        tr.put("coverUrl", sanitizeHttpsUrl(cover));
        tr.put("pageUrl", pageUrl);
        tr.put("source", "soundcloud");
        out.put(tr);
    }

    private JSArray fetchSpotifyPlaylistTracksInternal(Context ctx, String externalId, String pageUrl, AtomicBoolean confirmedEmpty) throws Exception {
        String bearer = ensureSpotifyBearerToken(ctx, false);
        JSArray out = new JSArray();

        boolean canTryWebApi =
            !bearer.isEmpty() &&
            ("liked".equals(externalId)
                || "top-short".equals(externalId)
                || "top-medium".equals(externalId)
                || System.currentTimeMillis() >= spotifyWebApiCooldownUntilMs);

        if (canTryWebApi) {
            for (int attempt = 0; attempt < 2; attempt++) {
                try {
                    Map<String, String> headers = buildSpotifyHeaders(ctx, bearer);
                    String endpoint = "liked".equals(externalId)
                        ? "https://api.spotify.com/v1/me/tracks?limit=50"
                        : "top-short".equals(externalId)
                            ? "https://api.spotify.com/v1/me/top/tracks?limit=35&time_range=short_term"
                            : "top-medium".equals(externalId)
                                ? "https://api.spotify.com/v1/me/top/tracks?limit=35&time_range=medium_term"
                                : "https://api.spotify.com/v1/playlists/" + urlEncode(externalId) + "/tracks?limit=100";
                    String raw = httpRequest("GET", endpoint, headers, null, 6000, 9500);
                    JSONObject obj = new JSONObject(raw);
                    JSONArray items = obj.optJSONArray("items");
                    if (items != null) {
                        if (items.length() == 0 && obj.optInt("total", -1) == 0) {
                            confirmedEmpty.set(true);
                            return out;
                        }
                        for (int i = 0; i < items.length(); i++) {
                            JSONObject entry = items.optJSONObject(i);
                            if (entry == null) continue;
                            JSONObject trObj = entry.has("track") ? entry.optJSONObject("track") : entry;
                            if (trObj == null) continue;
                            String spId = trObj.optString("id", "").trim();
                            String title = trObj.optString("name", "").trim();
                            if (spId.isEmpty() || title.isEmpty()) continue;

                            StringBuilder artistSb = new StringBuilder();
                            JSONArray arts = trObj.optJSONArray("artists");
                            if (arts != null) {
                                for (int j = 0; j < arts.length(); j++) {
                                    String an = arts.optJSONObject(j) != null ? arts.optJSONObject(j).optString("name", "").trim() : "";
                                    if (!an.isEmpty()) {
                                        if (artistSb.length() > 0) artistSb.append(", ");
                                        artistSb.append(an);
                                    }
                                }
                            }
                            JSONObject albumObj = trObj.optJSONObject("album");
                            String albumName = albumObj != null ? albumObj.optString("name", "Spotify").trim() : "Spotify";
                            String cover = albumObj != null ? extractSpotifyImages(albumObj.optJSONArray("images")) : "";
                            String safeCover = sanitizeHttpsUrl(cover);
                            if (!safeCover.isEmpty()) {
                                SPOTIFY_TRACK_COVER_CACHE.put(spId, safeCover);
                            }
                            int durSec = Math.max(1, (int) Math.round(trObj.optLong("duration_ms", 0L) / 1000.0));

                            JSObject tr = new JSObject();
                            tr.put("id", "ext-spotify-" + spId);
                            tr.put("title", title);
                            tr.put("artistName", artistSb.length() > 0 ? artistSb.toString() : "Spotify");
                            tr.put("album", albumName);
                            tr.put("durationSec", durSec);
                            tr.put("coverUrl", safeCover);
                            tr.put("explicit", trObj.optBoolean("explicit", false));
                            tr.put("pageUrl", "https://open.spotify.com/track/" + spId);
                            tr.put("source", "spotify");
                            out.put(tr);
                        }
                    }
                    if (out.length() > 0) return out;
                    break;
                } catch (Exception err) {
                    String msg = err.getMessage() != null ? err.getMessage() : "";
                    if (msg.contains("HTTP_429") || msg.contains("HTTP_403")) {
                        spotifyWebApiCooldownUntilMs = System.currentTimeMillis() + SPOTIFY_WEB_API_COOLDOWN_MS;
                        break;
                    }
                    if (attempt == 0 && msg.contains("HTTP_401")) {
                        bearer = ensureSpotifyBearerToken(ctx, true);
                        if (!bearer.isEmpty()) continue;
                    }
                    break;
                }
            }
        }

        // Embed fallback for playlists if API token lacked scope (supports personalized mixes with sp_dc)
        if (out.length() == 0 && !"liked".equals(externalId) && !"top-short".equals(externalId) && !"top-medium".equals(externalId)) {
            try {
                Map<String, String> h = new HashMap<>();
                h.put("User-Agent", WEB_DESKTOP_UA);
                String spDc = getSpotifySpDc(ctx);
                if (!spDc.isEmpty()) {
                    h.put("Cookie", "sp_dc=" + spDc);
                }
                String html = httpRequest("GET", "https://open.spotify.com/embed/playlist/" + urlEncode(externalId), h, null, 5500, 8500);
                Matcher nd = LazyPatterns.SP_EMBED_NEXT_DATA_PATTERN.matcher(html);
                if (nd.find()) {
                    JSONObject root = new JSONObject(nd.group(1));
                    JSONObject ent = root.optJSONObject("props");
                    if (ent != null) ent = ent.optJSONObject("pageProps");
                    if (ent != null) ent = ent.optJSONObject("state");
                    if (ent != null) ent = ent.optJSONObject("data");
                    if (ent != null) ent = ent.optJSONObject("entity");
                    if (ent != null) {
                        String plTitle = ent.optString("name", "Spotify Playlist").trim();
                        String embedCover = "";
                        if (ent.optJSONObject("coverArt") != null && ent.optJSONObject("coverArt").optJSONArray("sources") != null) {
                            embedCover = extractSpotifyImages(ent.optJSONObject("coverArt").optJSONArray("sources"));
                        } else if (ent.optJSONObject("visualIdentity") != null && ent.optJSONObject("visualIdentity").optJSONArray("image") != null) {
                            embedCover = extractSpotifyImages(ent.optJSONObject("visualIdentity").optJSONArray("image"));
                        }
                        JSONArray tList = ent.optJSONArray("trackList");
                        if (tList != null) {
                            List<JSObject> pendingTracks = new ArrayList<>();
                            List<String> pendingTids = new ArrayList<>();
                            for (int i = 0; i < tList.length() && pendingTracks.size() < 100; i++) {
                                JSONObject ti = tList.optJSONObject(i);
                                if (ti == null) continue;
                                String tTitle = ti.optString("title", "").trim();
                                String tArtist = ti.optString("subtitle", "").trim();
                                String uri = ti.optString("uri", "").trim();
                                if (tTitle.isEmpty()) continue;
                                String tid = uri.startsWith("spotify:track:") ? uri.substring("spotify:track:".length()) : (externalId + "-" + i);
                                JSObject tr = new JSObject();
                                tr.put("id", "ext-spotify-" + tid);
                                tr.put("title", tTitle);
                                tr.put("artistName", tArtist.isEmpty() ? "Spotify" : tArtist);
                                tr.put("album", plTitle);
                                tr.put("durationSec", Math.max(1, (int) Math.round(ti.optLong("duration", 0L) / 1000.0)));
                                tr.put("coverUrl", "");
                                tr.put("pageUrl", "https://open.spotify.com/track/" + tid);
                                tr.put("source", "spotify");
                                pendingTracks.add(tr);
                                pendingTids.add(tid);
                            }
                            enrichSpotifyEmbedTracksWithAlbumCovers(ctx, bearer, embedCover, pendingTracks, pendingTids);
                            for (JSObject tr : pendingTracks) {
                                out.put(tr);
                            }
                        }
                    }
                }
            } catch (Throwable ignored) {}
        }
        return out;
    }

    @PluginMethod
    public void enrichSpotifyTrackCovers(PluginCall call) {
        JSArray idsArr = call.getArray("trackIds");
        if (idsArr == null || idsArr.length() == 0) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("covers", new JSObject());
            call.resolve(empty);
            return;
        }
        List<String> validIds = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (int i = 0; i < idsArr.length() && validIds.size() < 40; i++) {
            String tid = idsArr.optString(i, "").trim();
            if (tid.matches("^[A-Za-z0-9]{22}$") && seen.add(tid)) {
                validIds.add(tid);
            }
        }
        IO_EXECUTOR.execute(() -> {
            JSObject covers = new JSObject();
            List<String> missing = new ArrayList<>();
            for (String tid : validIds) {
                String cached = SPOTIFY_TRACK_COVER_CACHE.get(tid);
                if (cached != null && !cached.isEmpty()) {
                    covers.put(tid, cached);
                } else {
                    missing.add(tid);
                }
            }
            if (!missing.isEmpty()) {
                ExecutorService pool = Executors.newFixedThreadPool(Math.min(10, missing.size()));
                List<Future<?>> futures = new ArrayList<>(missing.size());
                final Map<String, String> fetched = new java.util.concurrent.ConcurrentHashMap<>();
                for (final String tid : missing) {
                    futures.add(pool.submit(() -> {
                        try {
                            Map<String, String> headers = new HashMap<>();
                            headers.put("User-Agent", WEB_DESKTOP_UA);
                            headers.put("Accept", "application/json");
                            String raw = httpRequest(
                                "GET",
                                "https://open.spotify.com/oembed?url=" + urlEncode("https://open.spotify.com/track/" + tid),
                                headers,
                                null,
                                2200,
                                2800
                            );
                            String thumb = sanitizeHttpsUrl(new JSONObject(raw).optString("thumbnail_url", ""));
                            if (!thumb.isEmpty()) {
                                fetched.put(tid, thumb);
                                SPOTIFY_TRACK_COVER_CACHE.put(tid, thumb);
                            }
                        } catch (Throwable ignored) {}
                    }));
                }
                long deadline = System.currentTimeMillis() + 3200L;
                for (Future<?> f : futures) {
                    long rem = Math.max(40L, deadline - System.currentTimeMillis());
                    try {
                        f.get(rem, TimeUnit.MILLISECONDS);
                    } catch (Throwable ignored) {
                        f.cancel(true);
                    }
                }
                pool.shutdownNow();
                for (Map.Entry<String, String> entry : fetched.entrySet()) {
                    covers.put(entry.getKey(), entry.getValue());
                }
            }
            JSObject out = new JSObject();
            out.put("ok", true);
            out.put("covers", covers);
            call.resolve(out);
        });
    }

    private void enrichSpotifyEmbedTracksWithAlbumCovers(
        Context ctx,
        String bearer,
        String fallbackPlaylistCover,
        List<JSObject> tracks,
        List<String> trackIds
    ) {
        if (tracks.isEmpty() || tracks.size() != trackIds.size()) return;
        final Map<String, String> trackCovers = new java.util.concurrent.ConcurrentHashMap<>();
        final Map<String, String> trackAlbums = new java.util.concurrent.ConcurrentHashMap<>();
        final Map<String, Boolean> trackExplicit = new java.util.concurrent.ConcurrentHashMap<>();

        List<String> validSpotifyIds = new ArrayList<>();
        for (String tid : trackIds) {
            if (tid != null && tid.matches("^[A-Za-z0-9]{22}$")) {
                validSpotifyIds.add(tid);
                String cached = SPOTIFY_TRACK_COVER_CACHE.get(tid);
                if (cached != null && !cached.isEmpty()) {
                    trackCovers.put(tid, cached);
                }
            }
        }

        // Fast batch lookup via /v1/tracks?ids= (50 per request) only when Web API is not in cooldown
        boolean anyMissingForApi = trackCovers.size() < validSpotifyIds.size();
        if (anyMissingForApi && bearer != null && !bearer.isEmpty() && !validSpotifyIds.isEmpty()
            && System.currentTimeMillis() >= spotifyWebApiCooldownUntilMs) {
            String activeBearer = bearer;
            for (int start = 0; start < validSpotifyIds.size(); start += 50) {
                if (System.currentTimeMillis() < spotifyWebApiCooldownUntilMs) break;
                int end = Math.min(validSpotifyIds.size(), start + 50);
                StringBuilder idsParam = new StringBuilder();
                for (int k = start; k < end; k++) {
                    if (idsParam.length() > 0) idsParam.append(",");
                    idsParam.append(validSpotifyIds.get(k));
                }
                for (int attempt = 0; attempt < 2; attempt++) {
                    try {
                        Map<String, String> headers = buildSpotifyHeaders(ctx, activeBearer);
                        String raw = httpRequest(
                            "GET",
                            "https://api.spotify.com/v1/tracks?ids=" + urlEncode(idsParam.toString()),
                            headers,
                            null,
                            3500,
                            5000
                        );
                        JSONArray arr = new JSONObject(raw).optJSONArray("tracks");
                        if (arr != null) {
                            for (int i = 0; i < arr.length(); i++) {
                                JSONObject trObj = arr.optJSONObject(i);
                                if (trObj == null) continue;
                                String tid = trObj.optString("id", "").trim();
                                if (tid.isEmpty()) continue;
                                JSONObject albumObj = trObj.optJSONObject("album");
                                if (albumObj != null) {
                                    String cov = sanitizeHttpsUrl(extractSpotifyImages(albumObj.optJSONArray("images")));
                                    if (!cov.isEmpty()) {
                                        trackCovers.put(tid, cov);
                                        SPOTIFY_TRACK_COVER_CACHE.put(tid, cov);
                                    }
                                    String alb = albumObj.optString("name", "").trim();
                                    if (!alb.isEmpty()) trackAlbums.put(tid, alb);
                                }
                                trackExplicit.put(tid, trObj.optBoolean("explicit", false));
                            }
                        }
                        break;
                    } catch (Exception err) {
                        String msg = err.getMessage() != null ? err.getMessage() : "";
                        if (msg.contains("HTTP_429") || msg.contains("HTTP_403")) {
                            spotifyWebApiCooldownUntilMs = System.currentTimeMillis() + SPOTIFY_WEB_API_COOLDOWN_MS;
                            start = validSpotifyIds.size();
                            break;
                        }
                        if (attempt == 0 && msg.contains("HTTP_401")) {
                            activeBearer = ensureSpotifyBearerToken(ctx, true);
                            if (!activeBearer.isEmpty()) continue;
                        }
                        break;
                    }
                }
            }
        }

        // Fast above-the-fold oEmbed enrichment ONLY for the first 14 uncached tracks (strict 1.8s budget)
        // Remaining tracks hydrate asynchronously via enrichSpotifyTrackCovers without stalling modal open.
        final int syncLimit = 14;
        List<String> priorityMissingIds = new ArrayList<>();
        for (int i = 0; i < validSpotifyIds.size() && i < syncLimit; i++) {
            String tid = validSpotifyIds.get(i);
            if (!trackCovers.containsKey(tid)) {
                priorityMissingIds.add(tid);
            }
        }
        if (!priorityMissingIds.isEmpty()) {
            ExecutorService pool = Executors.newFixedThreadPool(Math.min(12, priorityMissingIds.size()));
            List<Future<?>> futures = new ArrayList<>(priorityMissingIds.size());
            for (final String tid : priorityMissingIds) {
                futures.add(pool.submit(() -> {
                    try {
                        Map<String, String> headers = new HashMap<>();
                        headers.put("User-Agent", WEB_DESKTOP_UA);
                        headers.put("Accept", "application/json");
                        String raw = httpRequest(
                            "GET",
                            "https://open.spotify.com/oembed?url=" + urlEncode("https://open.spotify.com/track/" + tid),
                            headers,
                            null,
                            2000,
                            2600
                        );
                        String thumb = sanitizeHttpsUrl(new JSONObject(raw).optString("thumbnail_url", ""));
                        if (!thumb.isEmpty()) {
                            trackCovers.put(tid, thumb);
                            SPOTIFY_TRACK_COVER_CACHE.put(tid, thumb);
                        }
                    } catch (Throwable ignored) {}
                }));
            }
            long deadline = System.currentTimeMillis() + 1800L;
            for (Future<?> f : futures) {
                long rem = Math.max(30L, deadline - System.currentTimeMillis());
                try {
                    f.get(rem, TimeUnit.MILLISECONDS);
                } catch (Throwable ignored) {
                    f.cancel(true);
                }
            }
            pool.shutdownNow();
        }

        String safeFallback = sanitizeHttpsUrl(fallbackPlaylistCover);
        for (int i = 0; i < tracks.size(); i++) {
            JSObject tr = tracks.get(i);
            String tid = trackIds.get(i);
            String cov = tid != null ? trackCovers.get(tid) : null;
            if (cov != null && !cov.isEmpty()) {
                tr.put("coverUrl", sanitizeHttpsUrl(cov));
            } else if (i < syncLimit && !safeFallback.isEmpty()) {
                tr.put("coverUrl", safeFallback);
            }
            String alb = tid != null ? trackAlbums.get(tid) : null;
            if (alb != null && !alb.isEmpty()) {
                tr.put("album", alb);
            }
            Boolean exp = tid != null ? trackExplicit.get(tid) : null;
            if (exp != null) {
                tr.put("explicit", exp);
            }
        }
    }

    // =========================================================================
    // JSON PARSE HELPERS
    // =========================================================================

    private static String readRunsText(JSONObject obj) {
        if (obj == null) return "";
        String simple = obj.optString("simpleText", "").trim();
        if (!simple.isEmpty()) return simple;
        JSONArray runs = obj.optJSONArray("runs");
        if (runs == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < runs.length(); i++) {
            JSONObject r = runs.optJSONObject(i);
            if (r != null) sb.append(r.optString("text", ""));
        }
        return sb.toString().trim();
    }

    private static String extractBestThumbnail(JSONObject obj) {
        if (obj == null) return "";
        JSONArray thumbs = obj.optJSONArray("thumbnails");
        if (thumbs == null && obj.optJSONObject("musicThumbnailRenderer") != null) {
            JSONObject mt = obj.optJSONObject("musicThumbnailRenderer").optJSONObject("thumbnail");
            if (mt != null) thumbs = mt.optJSONArray("thumbnails");
        }
        if (thumbs == null && obj.optJSONObject("croppedSquareThumbnailRenderer") != null) {
            JSONObject mt = obj.optJSONObject("croppedSquareThumbnailRenderer").optJSONObject("thumbnail");
            if (mt != null) thumbs = mt.optJSONArray("thumbnails");
        }
        if (thumbs == null && obj.optJSONObject("musicAnimatedThumbnailRenderer") != null) {
            JSONObject mt = obj.optJSONObject("musicAnimatedThumbnailRenderer");
            thumbs = mt.optJSONArray("thumbnails");
            if (thumbs == null && mt.optJSONObject("backupRenderer") != null) {
                return extractBestThumbnail(mt.optJSONObject("backupRenderer"));
            }
        }
        if (thumbs == null && obj.optJSONObject("thumbnail") != null) {
            thumbs = obj.optJSONObject("thumbnail").optJSONArray("thumbnails");
        }
        if (thumbs == null && obj.optJSONObject("collectionThumbnailViewModel") != null) {
            JSONObject primary = obj.optJSONObject("collectionThumbnailViewModel").optJSONObject("primaryThumbnail");
            if (primary != null && primary.optJSONObject("thumbnailViewModel") != null) {
                JSONObject img = primary.optJSONObject("thumbnailViewModel").optJSONObject("image");
                if (img != null) thumbs = img.optJSONArray("sources");
            }
        }
        if (thumbs == null && obj.optJSONObject("thumbnailViewModel") != null) {
            JSONObject img = obj.optJSONObject("thumbnailViewModel").optJSONObject("image");
            if (img != null) thumbs = img.optJSONArray("sources");
        }
        if (thumbs == null || thumbs.length() == 0) return "";
        JSONObject best = null;
        int bestDelta = Integer.MAX_VALUE;
        for (int i = 0; i < thumbs.length(); i++) {
            JSONObject cand = thumbs.optJSONObject(i);
            if (cand == null) continue;
            int w = cand.optInt("width", 0);
            String u = cand.optString("url", "");
            if (u.isEmpty()) continue;
            if (w >= 200 && w <= 480) {
                int delta = Math.abs(w - 320);
                if (delta < bestDelta) {
                    bestDelta = delta;
                    best = cand;
                }
            }
        }
        if (best == null) {
            best = thumbs.optJSONObject(thumbs.length() - 1);
        }
        return best != null ? sanitizeHttpsUrl(best.optString("url", "")) : "";
    }

    private static String extractSpotifyImages(JSONArray imgs) {
        if (imgs == null || imgs.length() == 0) return "";
        JSONObject best = null;
        int bestDelta = Integer.MAX_VALUE;
        for (int i = 0; i < imgs.length(); i++) {
            JSONObject cand = imgs.optJSONObject(i);
            if (cand == null) continue;
            int w = cand.optInt("width", 0);
            String u = cand.optString("url", "");
            if (u.isEmpty()) continue;
            if (w >= 220 && w <= 420) {
                int delta = Math.abs(w - 300);
                if (delta < bestDelta) {
                    bestDelta = delta;
                    best = cand;
                }
            }
        }
        if (best == null) {
            best = imgs.optJSONObject(0);
        }
        return best != null ? sanitizeHttpsUrl(best.optString("url", "")) : "";
    }

    private static int parseLeadingOrInlineCount(String text) {
        if (text == null || text.isEmpty()) return 0;
        Matcher m = Pattern.compile("(\\d+)\\s*(?:song|track|video|tracks|songs|videos|آهنگ|ویدیو)", Pattern.CASE_INSENSITIVE).matcher(text);
        if (m.find()) {
            try {
                return Integer.parseInt(m.group(1));
            } catch (Throwable ignored) {}
        }
        return 0;
    }

    private static int parseDurationSeconds(String raw) {
        if (raw == null || raw.isEmpty()) return 0;
        Matcher m = LazyPatterns.DURATION_COLON_PATTERN.matcher(raw);
        if (m.find()) {
            try {
                int a = Integer.parseInt(m.group(1));
                int b = Integer.parseInt(m.group(2));
                String g3 = m.group(3);
                if (g3 != null && !g3.isEmpty()) {
                    return a * 3600 + b * 60 + Integer.parseInt(g3);
                }
                return a * 60 + b;
            } catch (Throwable ignored) {}
        }
        return 0;
    }

    private static JSONObject findFirstObjectByKey(Object node, String targetKey, int depth) {
        if (node == null || depth > 14) return null;
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            if (obj.has(targetKey) && obj.optJSONObject(targetKey) != null) {
                return obj.optJSONObject(targetKey);
            }
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                JSONObject res = findFirstObjectByKey(obj.opt(keys.next()), targetKey, depth + 1);
                if (res != null) return res;
            }
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject res = findFirstObjectByKey(arr.opt(i), targetKey, depth + 1);
                if (res != null) return res;
            }
        }
        return null;
    }
}
