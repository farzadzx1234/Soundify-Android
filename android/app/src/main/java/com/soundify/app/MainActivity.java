package com.soundify.app;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.Display;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ServiceWorkerController;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.WebViewListener;
import com.soundify.app.media.ConnectedAccountsPlugin;
import com.soundify.app.media.LyricsDirectPlugin;
import com.soundify.app.media.MediaSessionPlugin;
import com.soundify.app.media.MediaStorePlugin;
import com.soundify.app.media.MotionArtworkPlugin;
import com.soundify.app.media.NativeAudioPlugin;
import com.soundify.app.media.YouTubeDirectPlugin;
import com.soundify.app.security.SecureVaultPlugin;
import com.soundify.app.security.SecurityIntegrityPlugin;
import com.soundify.app.update.AppUpdaterPlugin;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {

    private static final int MAX_SAFE_TOP_INSET_DP = 96;
    private static final int MAX_SAFE_BOTTOM_INSET_DP = 120;

    private int mLastBottomInsetDp = 48;
    private int mLastTopInsetDp = 28;
    private int mLastDispatchedBottomInsetDp = -1;
    private int mLastDispatchedTopInsetDp = -1;
    private volatile boolean mPageEverLoaded = false;
    private volatile boolean mRenderProcessLost = false;
    private volatile boolean mIsActivityForeground = true;
    private long mLastRecoveryAtMs = 0L;
    private long mLastForceRepaintAtMs = 0L;

    private void enforceRendererPriorityImportant(WebView wv) {
        if (wv == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            }
        } catch (Throwable ignored) {}
    }

    private void recoverDeadWebView() {
        long now = android.os.SystemClock.elapsedRealtime();
        if (now - mLastRecoveryAtMs < 4000L) {
            return;
        }
        mLastRecoveryAtMs = now;
        mRenderProcessLost = false;
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            try {
                recreate();
            } catch (Throwable ignored) {}
        });
    }

    private void updateWebViewInsets() {
        updateWebViewInsets(false);
    }

    private void updateWebViewInsets(boolean force) {
        try {
            WebView wv = getBridge() != null ? getBridge().getWebView() : null;
            if (wv != null) {
                int safeBottomDp = Math.max(0, Math.min(MAX_SAFE_BOTTOM_INSET_DP, mLastBottomInsetDp));
                int safeTopDp = Math.max(0, Math.min(MAX_SAFE_TOP_INSET_DP, mLastTopInsetDp));
                if (!force && mPageEverLoaded
                    && safeBottomDp == mLastDispatchedBottomInsetDp
                    && safeTopDp == mLastDispatchedTopInsetDp) {
                    return;
                }
                if (mPageEverLoaded) {
                    mLastDispatchedBottomInsetDp = safeBottomDp;
                    mLastDispatchedTopInsetDp = safeTopDp;
                }
                // Force Locale.US so Persian/Arabic device locales (fa_IR/ar) emit ASCII digits (48px, never ۴۸px).
                String script = String.format(
                    Locale.US,
                    // Insets can arrive before the HTML root exists. Page load forces a replay.
                    "if (document.documentElement) {" +
                    "document.documentElement.style.setProperty('--sab', '%dpx');" +
                    "document.documentElement.style.setProperty('--sat', '%dpx');}",
                    safeBottomDp, safeTopDp
                );
                wv.post(() -> {
                    try {
                        wv.evaluateJavascript(script, null);
                    } catch (Exception ignored) {}
                });
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onPause() {
        mIsActivityForeground = false;
        super.onPause();
        try {
            com.soundify.app.media.SoundifyMediaService mediaSvc = com.soundify.app.media.SoundifyMediaService.getInstance();
            if (mediaSvc != null) {
                mediaSvc.setActivityForeground(false);
            }
        } catch (Throwable ignored) {}
        try {
            Window window = getWindow();
            if (window != null) {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        } catch (Throwable ignored) {}
        try {
            WebView wv = getBridge() != null ? getBridge().getWebView() : null;
            if (wv != null) {
                try {
                    WebSettings settings = wv.getSettings();
                    settings.setOffscreenPreRaster(false);
                } catch (Exception ignored) {}
                wv.post(() -> {
                    try {
                        wv.evaluateJavascript("if (typeof window !== 'undefined' && window.__soundifySetBackground) { window.__soundifySetBackground(true); }", null);
                    } catch (Exception ignored) {}
                });
            }
        } catch (Exception ignored) {}
    }

    private void applyHighestRefreshRateMode() {
        try {
            Display display = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                display = getDisplay();
            }
            if (display == null) {
                display = getWindowManager().getDefaultDisplay();
            }
            if (display == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;

            Display.Mode curMode = display.getMode();
            Display.Mode[] modes = display.getSupportedModes();
            if (modes == null || modes.length == 0) return;

            Display.Mode bestMode = null;
            float maxRate = 0f;
            for (Display.Mode mode : modes) {
                if (mode == null) continue;
                boolean sameRes = curMode == null || (
                    mode.getPhysicalWidth() == curMode.getPhysicalWidth()
                    && mode.getPhysicalHeight() == curMode.getPhysicalHeight()
                );
                if (sameRes && mode.getRefreshRate() > maxRate) {
                    maxRate = mode.getRefreshRate();
                    bestMode = mode;
                }
            }
            if (bestMode != null) {
                Window window = getWindow();
                if (window == null) return;
                WindowManager.LayoutParams lp = window.getAttributes();
                if (lp.preferredDisplayModeId != bestMode.getModeId()
                    || Math.abs(lp.preferredRefreshRate - maxRate) > 0.5f) {
                    lp.preferredDisplayModeId = bestMode.getModeId();
                    lp.preferredRefreshRate = maxRate;
                    window.setAttributes(lp);
                }
            }
        } catch (Throwable ignored) {
            // Non-fatal
        }
    }

    @Override
    public void onAttachedToWindow() {
        super.onAttachedToWindow();
        applyHighestRefreshRateMode();
    }

    @Override
    public void onResume() {
        mIsActivityForeground = true;
        super.onResume();
        applyHighestRefreshRateMode();
        try {
            com.soundify.app.media.SoundifyMediaService mediaSvc = com.soundify.app.media.SoundifyMediaService.getInstance();
            if (mediaSvc != null) {
                mediaSvc.setActivityForeground(true);
            }
        } catch (Throwable ignored) {}
        if (mRenderProcessLost) {
            recoverDeadWebView();
            return;
        }
        try {
            WebView wv = getBridge() != null ? getBridge().getWebView() : null;
            if (wv != null) {
                try {
                    wv.onResume();
                    wv.resumeTimers();
                    wv.getSettings().setOffscreenPreRaster(true);
                    enforceRendererPriorityImportant(wv);
                    if (wv.getVisibility() != android.view.View.VISIBLE) {
                        wv.setVisibility(android.view.View.VISIBLE);
                    }
                    if (mPageEverLoaded) {
                        wv.invalidate();
                        wv.requestLayout();
                    }
                } catch (Exception ignored) {}
                if (mPageEverLoaded) {
                    mLastForceRepaintAtMs = android.os.SystemClock.elapsedRealtime();
                    wv.post(() -> {
                        try {
                            wv.evaluateJavascript(
                                "if (typeof window !== 'undefined') {" +
                                "  if (window.__soundifySetBackground) { window.__soundifySetBackground(false); }" +
                                "  if (window.__soundifyForceRepaint) { window.__soundifyForceRepaint(); }" +
                                "}",
                                null
                            );
                        } catch (Exception ignored) {}
                    });
                    // Liveness watchdog after surface re-attach: recover if renderer silently died or DOM wiped out
                    wv.postDelayed(() -> {
                        if (!mIsActivityForeground || isFinishing() || isDestroyed()) return;
                        if (mRenderProcessLost) {
                            recoverDeadWebView();
                            return;
                        }
                        if (!mPageEverLoaded) return;
                        try {
                            wv.invalidate();
                            wv.evaluateJavascript(
                                "(function(){return (document&&document.body&&document.body.childElementCount>0)?'ok':'empty';})()",
                                res -> {
                                    if (res == null || "null".equals(res) || "\"empty\"".equals(res)) {
                                        recoverDeadWebView();
                                    }
                                }
                            );
                        } catch (Throwable ignored) {}
                    }, 420L);
                }
            }
        } catch (Exception ignored) {}
        if (mPageEverLoaded) {
            try {
                ViewCompat.requestApplyInsets(getWindow().getDecorView());
            } catch (Exception ignored) {}
            updateWebViewInsets();
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyHighestRefreshRateMode();
        }
        if (hasFocus && mPageEverLoaded) {
            long now = android.os.SystemClock.elapsedRealtime();
            if (now - mLastForceRepaintAtMs >= 350L) {
                mLastForceRepaintAtMs = now;
                try {
                    WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                    if (wv != null) {
                        wv.invalidate();
                        wv.post(() -> {
                            try {
                                wv.evaluateJavascript(
                                    "if (typeof window !== 'undefined' && window.__soundifyForceRepaint) { window.__soundifyForceRepaint(); }",
                                    null
                                );
                            } catch (Exception ignored) {}
                        });
                    }
                    ViewCompat.requestApplyInsets(getWindow().getDecorView());
                } catch (Exception ignored) {}
                updateWebViewInsets();
            }
        }
    }

    private static void deleteRecursively(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursively(child);
                }
            }
        }
        try {
            //noinspection ResultOfMethodCallIgnored
            target.delete();
        } catch (Exception ignored) {
            // Best-effort cleanup
        }
    }

    private static final String[] STALE_WEBVIEW_CACHE_DIRS = new String[]{
        "Service Worker",
        "Cache",
        "HTTP Cache",
        "CacheStorage",
        "Blob Storage",
        "Code Cache",
        "GPUCache",
        "DawnCache",
        "DawnGraphiteCache",
        "DawnWebGPUCache",
        "Shared Dictionary"
    };

    private static void purgeProfileCacheDirs(File profileDir) {
        if (profileDir == null || !profileDir.isDirectory()) return;
        for (String name : STALE_WEBVIEW_CACHE_DIRS) {
            deleteRecursively(new File(profileDir, name));
        }
    }

    /**
     * Purges stale Chromium WebView Service Worker registrations, CacheStorage, and HTTP/Code caches
     * BEFORE super.onCreate() initializes WebView and loads https://localhost/.
     *
     * Dynamically scans all WebView profile subdirectories under app_webview/ (supporting OEM forks
     * like MIUI/HyperOS) while strictly preserving Local Storage, IndexedDB (downloaded offline tracks),
     * Cookies, Session Storage, Web Data, and SharedPreferences so users never lose login state or
     * offline downloads across APK updates.
     */
    private boolean purgeStaleWebViewCachesBeforeInit() {
        try {
            PackageInfo pInfo = getPackageManager().getPackageInfo(getPackageName(), 0);
            long currentVersionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? pInfo.getLongVersionCode()
                : pInfo.versionCode;
            SharedPreferences metaPrefs = getSharedPreferences("soundify_app_meta", MODE_PRIVATE);
            long lastVersionCode = metaPrefs.getLong("last_version_code", -1L);
            if (lastVersionCode == currentVersionCode) {
                return false;
            }

            String dataDir = getApplicationInfo().dataDir;
            if (dataDir != null && !dataDir.isEmpty()) {
                File base = new File(dataDir);
                // Explicit canonical paths
                deleteRecursively(new File(base, "app_webview/Default/Service Worker"));
                deleteRecursively(new File(base, "app_webview/Service Worker"));
                deleteRecursively(new File(base, "app_webview/Default/Cache"));
                deleteRecursively(new File(base, "app_webview/Default/HTTP Cache"));
                deleteRecursively(new File(base, "app_webview/Default/CacheStorage"));
                deleteRecursively(new File(base, "app_webview/Default/Code Cache"));
                deleteRecursively(new File(base, "app_webview/Default/GPUCache"));
                deleteRecursively(new File(base, "app_webview/Cache"));
                deleteRecursively(new File(base, "app_webview/HTTP Cache"));

                // Also scan any non-Default WebView profile directories (OEM/MIUI/HyperOS safety)
                File appWebViewDir = new File(base, "app_webview");
                if (appWebViewDir.isDirectory()) {
                    purgeProfileCacheDirs(appWebViewDir);
                    File[] children = appWebViewDir.listFiles();
                    if (children != null) {
                        for (File child : children) {
                            if (child.isDirectory()) {
                                String name = child.getName();
                                if (!"Local Storage".equals(name)
                                    && !"IndexedDB".equals(name)
                                    && !"Session Storage".equals(name)
                                    && !"databases".equals(name)) {
                                    purgeProfileCacheDirs(child);
                                }
                            }
                        }
                    }
                }
            }

            File cacheDir = getCacheDir();
            if (cacheDir != null) {
                deleteRecursively(new File(cacheDir, "WebView/Default/HTTP Cache"));
                deleteRecursively(new File(cacheDir, "WebView"));
                deleteRecursively(new File(cacheDir, "org.chromium.android_webview"));
            }

            metaPrefs.edit().putLong("last_version_code", currentVersionCode).commit();
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Must run BEFORE super.onCreate() so Chromium WebView never boots a stale Service Worker from an older APK
        boolean purgedOnUpgrade = purgeStaleWebViewCachesBeforeInit();

        // Register native plugins
        registerPlugin(SecurityIntegrityPlugin.class);
        registerPlugin(SecureVaultPlugin.class);
        registerPlugin(MediaSessionPlugin.class);
        registerPlugin(MediaStorePlugin.class);
        registerPlugin(NativeAudioPlugin.class);
        registerPlugin(YouTubeDirectPlugin.class);
        registerPlugin(ConnectedAccountsPlugin.class);
        registerPlugin(MotionArtworkPlugin.class);
        registerPlugin(LyricsDirectPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);

        super.onCreate(savedInstanceState);
        configureEdgeToEdgeWindow();

        // Request POST_NOTIFICATIONS runtime permission on Android 13+ (API 33+)
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 1001);
            }
        }

        // Enable Hardware Acceleration and request highest native-resolution refresh rate (90Hz / 120Hz / 144Hz)
        try {
            getWindow().setFlags(
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
            );
            applyHighestRefreshRateMode();
        } catch (Exception ignored) {
            // Non-fatal
        }

        // Dispatch exact Android System Navigation Bar and Status Bar insets to WebView CSS variables (--sab, --sat)
        try {
            ViewCompat.setOnApplyWindowInsetsListener(getWindow().getDecorView(), (v, insets) -> {
                Insets systemBars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets imeInsets = insets.getInsets(WindowInsetsCompat.Type.ime());
                boolean keyboardVisible = insets.isVisible(WindowInsetsCompat.Type.ime()) && imeInsets.bottom > 0;

                int effectiveBottomPx = systemBars.bottom;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    v.setPadding(0, 0, 0, keyboardVisible ? imeInsets.bottom : 0);
                    if (keyboardVisible) {
                        effectiveBottomPx = Math.max(0, systemBars.bottom - imeInsets.bottom);
                    }
                }

                float density = getResources().getDisplayMetrics().density;
                int bottomDp = density > 0 ? Math.round(effectiveBottomPx / density) : 0;
                int topDp = density > 0 ? Math.round(systemBars.top / density) : 0;
                mLastBottomInsetDp = Math.max(0, Math.min(MAX_SAFE_BOTTOM_INSET_DP, bottomDp));
                mLastTopInsetDp = Math.max(0, Math.min(MAX_SAFE_TOP_INSET_DP, topDp));
                updateWebViewInsets();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && keyboardVisible) {
                    // Consume only IME insets after applying them as DecorView padding so Chromium WebView >= 139
                    // does not double-shrink the visual viewport above the soft keyboard.
                    return new WindowInsetsCompat.Builder(insets)
                        .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                        .setVisible(WindowInsetsCompat.Type.ime(), false)
                        .build();
                }
                return insets;
            });
            ViewCompat.requestApplyInsets(getWindow().getDecorView());
        } catch (Exception ignored) {
            // Non-fatal
        }

        // Harden the Capacitor WebView and enable uninterrupted media playback
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                try {
                    // Prevent any surviving Service Worker on OEM WebView forks from serving cached /sw.js
                    ServiceWorkerController.getInstance()
                        .getServiceWorkerWebSettings()
                        .setCacheMode(WebSettings.LOAD_NO_CACHE);
                } catch (Exception ignored) {
                    // Best-effort SW cache bypass
                }
            }

            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView != null) {
                if (purgedOnUpgrade) {
                    try {
                        webView.clearCache(true);
                        webView.clearHistory();
                    } catch (Exception ignored) {
                        // Non-blocking cache invalidation
                    }
                }

                webView.setLayerType(android.view.View.LAYER_TYPE_NONE, null);
                enforceRendererPriorityImportant(webView);
                if (getBridge() != null) {
                    getBridge().addWebViewListener(new WebViewListener() {
                        @Override
                        public void onPageLoaded(WebView view) {
                            mPageEverLoaded = true;
                            mRenderProcessLost = false;
                            updateWebViewInsets(true);
                        }

                        @Override
                        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                            mRenderProcessLost = true;
                            if (mIsActivityForeground) {
                                recoverDeadWebView();
                            }
                            return true;
                        }
                    });
                }
                try {
                    final Bitmap transparentVideoPoster = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
                    webView.setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
                        @Override
                        public Bitmap getDefaultVideoPoster() {
                            return transparentVideoPoster;
                        }
                    });
                } catch (Exception ignored) {
                    // Best-effort poster suppression
                }
                WebSettings settings = webView.getSettings();
                // Disable WebView pinch-to-zoom and built-in zoom controls so the app feels native
                settings.setSupportZoom(false);
                settings.setBuiltInZoomControls(false);
                settings.setDisplayZoomControls(false);
                // Pre-rasterize offscreen Chromium tiles in foreground so 120Hz/144Hz flick-scrolling never stutters; disabled in onPause()
                settings.setOffscreenPreRaster(true);
                // Allow background autoplay between queue transitions without user gesture
                settings.setMediaPlaybackRequiresUserGesture(false);
                // Disable direct file access and content scheme access (OWASP MASVS / MSTG-PLATFORM-05)
                settings.setAllowFileAccess(false);
                settings.setAllowContentAccess(false);
                settings.setAllowFileAccessFromFileURLs(false);
                settings.setAllowUniversalAccessFromFileURLs(false);
                // Disable form/password persistence in webview
                settings.setSavePassword(false);
                settings.setGeolocationEnabled(false);
                // Disallow mixed HTTP/HTTPS content in the Capacitor WebView
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

                // Strip legacy/vulnerable JavaScript interfaces if present
                webView.removeJavascriptInterface("searchBoxJavaBridge_");
                webView.removeJavascriptInterface("accessibility");
                webView.removeJavascriptInterface("accessibilityTraversal");
            }
        } catch (Exception ignored) {
            // Safe fallback
        }

        handleIncomingAudioIntent(getIntent());
    }

    @SuppressWarnings("deprecation")
    private void configureEdgeToEdgeWindow() {
        // Enable unified transparent Edge-to-Edge on Android 10+ (API 29+) so Android 10-14 matches Android 15/16
        // while keeping legacy non-edge-to-edge system bar framing safe on Android 7-9 (API 24-28).
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                Window window = getWindow();
                WindowCompat.setDecorFitsSystemWindows(window, false);
                if (Build.VERSION.SDK_INT < 35) {
                    window.setStatusBarColor(Color.TRANSPARENT);
                    window.setNavigationBarColor(Color.TRANSPARENT);
                }
                window.setStatusBarContrastEnforced(false);
                window.setNavigationBarContrastEnforced(false);
                WindowManager.LayoutParams cutoutLp = window.getAttributes();
                cutoutLp.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= 35
                    ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                    : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(cutoutLp);
            }
        } catch (Exception ignored) {
            // Non-fatal
        }
    }

    private final ExecutorService externalOpenExecutor = Executors.newSingleThreadExecutor();
    private volatile String lastHandledExternalUri = "";

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingAudioIntent(intent);
    }

    private static String normalizePathForBoundary(String path) {
        if (path == null) return "";
        String cleaned = path.trim().replace('\\', '/').replaceAll("/+", "/");
        while (cleaned.length() > 1 && cleaned.endsWith("/")) {
            cleaned = cleaned.substring(0, cleaned.length() - 1);
        }
        return cleaned;
    }

    private static void addDirWithCanonical(List<String> out, File dir) {
        if (dir == null) return;
        addDirWithCanonical(out, dir.getAbsolutePath());
    }

    private static void addDirWithCanonical(List<String> out, String path) {
        if (path == null || path.trim().isEmpty()) return;
        String norm = normalizePathForBoundary(path);
        if (!norm.isEmpty() && !"/".equals(norm) && !out.contains(norm)) {
            out.add(norm);
        }
        try {
            String canonical = normalizePathForBoundary(new File(path).getCanonicalPath());
            if (!canonical.isEmpty() && !"/".equals(canonical) && !out.contains(canonical)) {
                out.add(canonical);
            }
        } catch (IOException | SecurityException ignored) {}
    }

    private static boolean isPathWithinBoundary(String candidate, String dir) {
        String normCandidate = normalizePathForBoundary(candidate);
        String normDir = normalizePathForBoundary(dir);
        if (normCandidate.isEmpty() || normDir.isEmpty()) {
            return false;
        }
        return normCandidate.equals(normDir) || normCandidate.startsWith(normDir + File.separator);
    }

    private static boolean matchesUserPackageDir(String normalizedPath, String pkg) {
        if (normalizedPath == null || normalizedPath.isEmpty() || pkg == null || pkg.isEmpty()) {
            return false;
        }
        Pattern userPkgPattern = Pattern.compile(
            "^/data/user(?:_de)?/\\d+/" + Pattern.quote(pkg) + "(?:" + Pattern.quote(File.separator) + ".*)?$"
        );
        return userPkgPattern.matcher(normalizedPath).matches();
    }

    static boolean isDisallowedFileIntentPath(Context ctx, String rawPath) {
        if (ctx == null || rawPath == null || rawPath.trim().isEmpty()) {
            return true;
        }
        String normalizedRaw = normalizePathForBoundary(rawPath);
        if (normalizedRaw.isEmpty()) {
            return true;
        }
        final String canonicalPath;
        try {
            canonicalPath = normalizePathForBoundary(new File(rawPath).getCanonicalPath());
        } catch (IOException | SecurityException e) {
            return true;
        }
        if (canonicalPath.isEmpty()) {
            return true;
        }

        List<String> blockedDirs = new ArrayList<>();
        addDirWithCanonical(blockedDirs, ctx.getApplicationInfo() != null ? ctx.getApplicationInfo().dataDir : null);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            addDirWithCanonical(blockedDirs, ctx.getDataDir());
        }
        addDirWithCanonical(blockedDirs, ctx.getFilesDir());
        addDirWithCanonical(blockedDirs, ctx.getCacheDir());

        String pkg = ctx.getPackageName();
        if (pkg != null && !pkg.isEmpty()) {
            addDirWithCanonical(blockedDirs, "/data/data/" + pkg);
            if (matchesUserPackageDir(normalizedRaw, pkg) || matchesUserPackageDir(canonicalPath, pkg)) {
                return true;
            }
        }
        addDirWithCanonical(blockedDirs, "/proc");
        addDirWithCanonical(blockedDirs, "/sys");

        for (String dir : blockedDirs) {
            if (isPathWithinBoundary(normalizedRaw, dir) || isPathWithinBoundary(canonicalPath, dir)) {
                return true;
            }
        }
        return false;
    }

    private void handleIncomingAudioIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return;
        }
        if (intent.getBooleanExtra("_soundify_handled", false)) {
            return;
        }
        final Uri data = intent.getData();
        if (data == null) return;
        String scheme = data.getScheme() != null ? data.getScheme().toLowerCase(Locale.ROOT) : "";
        if (!"content".equals(scheme) && !"file".equals(scheme)) {
            return;
        }
        final String uriKey = data.toString();
        if (uriKey.equals(lastHandledExternalUri)) {
            return;
        }
        final Context appCtx = getApplicationContext();
        if ("file".equals(scheme) && isDisallowedFileIntentPath(appCtx, data.getPath())) {
            return;
        }
        lastHandledExternalUri = uriKey;
        intent.putExtra("_soundify_handled", true);

        externalOpenExecutor.execute(() -> {
            try {
                File openDir = new File(appCtx.getCacheDir(), "external_open");
                if (!openDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    openDir.mkdirs();
                }
                File[] existing = openDir.listFiles();
                if (existing != null && existing.length >= 5) {
                    Arrays.sort(existing, Comparator.comparingLong(File::lastModified));
                    for (int i = 0; i < existing.length - 4; i++) {
                        //noinspection ResultOfMethodCallIgnored
                        existing[i].delete();
                    }
                }

                ContentResolver resolver = appCtx.getContentResolver();
                String displayName = "";
                try (Cursor cursor = resolver.query(data, new String[]{ OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                    if (cursor != null && cursor.moveToFirst()) {
                        displayName = cursor.getString(0);
                    }
                } catch (Throwable ignored) {}
                if (displayName == null || displayName.trim().isEmpty()) {
                    String seg = data.getLastPathSegment();
                    displayName = seg != null ? seg : "Audio Track";
                }
                String ext = ".mp3";
                String mime = resolver.getType(data);
                String lowerName = displayName.toLowerCase(Locale.ROOT);
                if (lowerName.endsWith(".m4a") || (mime != null && mime.contains("mp4"))) ext = ".m4a";
                else if (lowerName.endsWith(".flac") || (mime != null && mime.contains("flac"))) ext = ".flac";
                else if (lowerName.endsWith(".wav") || (mime != null && mime.contains("wav"))) ext = ".wav";
                else if (lowerName.endsWith(".ogg") || (mime != null && mime.contains("ogg"))) ext = ".ogg";
                else if (lowerName.endsWith(".aac") || (mime != null && mime.contains("aac"))) ext = ".aac";

                long ts = System.currentTimeMillis();
                File destFile = new File(openDir, "open_" + ts + ext);
                try (InputStream is = resolver.openInputStream(data)) {
                    if (is == null) return;
                    try (BufferedInputStream bis = new BufferedInputStream(is, 64 * 1024);
                         BufferedOutputStream bos = new BufferedOutputStream(new FileOutputStream(destFile), 64 * 1024)) {
                        byte[] buf = new byte[32 * 1024];
                        int n;
                        long copied = 0L;
                        while ((n = bis.read(buf)) != -1) {
                            copied += n;
                            if (copied > 250L * 1024L * 1024L) break;
                            bos.write(buf, 0, n);
                        }
                        bos.flush();
                    }
                }
                if (!destFile.exists() || destFile.length() <= 0L) return;

                String fallbackTitle = displayName.replaceFirst("\\.[^.]+$", "").trim();
                if (fallbackTitle.isEmpty()) fallbackTitle = "Audio Track";
                String title = fallbackTitle;
                String artist = "";
                String album = "";
                int durationSec = 0;
                String coverDataUrl = "";

                MediaMetadataRetriever mmr = new MediaMetadataRetriever();
                try {
                    mmr.setDataSource(destFile.getAbsolutePath());
                    String mTitle = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE);
                    String mArtist = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST);
                    String mAlbum = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM);
                    String mDur = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
                    if (mTitle != null && !mTitle.trim().isEmpty()) title = mTitle.trim();
                    if (mArtist != null && !mArtist.trim().isEmpty()) artist = mArtist.trim();
                    if (mAlbum != null && !mAlbum.trim().isEmpty()) album = mAlbum.trim();
                    if (mDur != null && !mDur.trim().isEmpty()) {
                        long ms = Long.parseLong(mDur.trim());
                        if (ms > 0L) durationSec = (int) Math.max(1L, Math.round(ms / 1000.0));
                    }
                    byte[] art = mmr.getEmbeddedPicture();
                    if (art != null && art.length > 0 && art.length <= 4 * 1024 * 1024) {
                        Bitmap decoded = BitmapFactory.decodeByteArray(art, 0, art.length);
                        if (decoded != null) {
                            int maxDim = 320;
                            int w = decoded.getWidth();
                            int h = decoded.getHeight();
                            Bitmap thumb = decoded;
                            if (w > maxDim || h > maxDim) {
                                float scale = Math.min((float) maxDim / Math.max(1, w), (float) maxDim / Math.max(1, h));
                                thumb = Bitmap.createScaledBitmap(decoded, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), true);
                            }
                            ByteArrayOutputStream imgOut = new ByteArrayOutputStream();
                            thumb.compress(Bitmap.CompressFormat.JPEG, 82, imgOut);
                            if (thumb != decoded) thumb.recycle();
                            decoded.recycle();
                            coverDataUrl = "data:image/jpeg;base64," + Base64.encodeToString(imgOut.toByteArray(), Base64.NO_WRAP);
                        }
                    }
                } catch (Throwable ignored) {
                } finally {
                    try { mmr.release(); } catch (Throwable ignored) {}
                }

                JSObject payload = new JSObject();
                payload.put("trackId", "extopen-" + ts);
                payload.put("audioUri", Uri.fromFile(destFile).toString());
                payload.put("title", title);
                payload.put("artist", artist);
                payload.put("album", album);
                payload.put("durationSec", durationSec);
                payload.put("coverDataUrl", coverDataUrl);
                NativeAudioPlugin.dispatchExternalAudioOpen(payload);
            } catch (Throwable ignored) {}
        });
    }

    @Override
    public void onDestroy() {
        try {
            externalOpenExecutor.shutdownNow();
        } catch (Throwable ignored) {}
        super.onDestroy();
    }
}
