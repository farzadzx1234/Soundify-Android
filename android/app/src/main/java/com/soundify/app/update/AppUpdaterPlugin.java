package com.soundify.app.update;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Secure in-app Android APK downloader & package installer for Soundify GitHub Releases.
 *
 * Security invariants:
 * - Strictly allows HTTPS URLs pointing to Soundify's GitHub repository or GitHub Release CDN
 *   (`github.com/farzadzx1234/Soundify-Android/` or `*.githubusercontent.com`).
 * - Disables automatic redirects and validates every redirect hop against the allowlist.
 * - Verifies downloaded payload size (>= 1 MB) and ZIP/APK magic header (`PK\x03\x04`) before
 *   exposing a FileProvider URI to Android's package installer.
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final String USER_AGENT = "Soundify-Android-Updater/1.1";
    private static final String ALLOWED_GITHUB_PATH_PREFIX = "/farzadzx1234/Soundify-Android/";
    private static final int MAX_REDIRECTS = 6;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 30000;
    private static final long MIN_VALID_APK_BYTES = 1024L * 1024L;
    private static final long PROGRESS_THROTTLE_MS = 120L;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean downloadActive = new AtomicBoolean(false);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private volatile HttpURLConnection activeConnection = null;
    private volatile String lastReadyApkPath = null;
    private volatile String lastReadyExpectedSha256 = null;

    /**
     * Validates that a download URL or redirect hop is HTTPS on Soundify's GitHub Release hosts.
     */
    static boolean isTrustedReleaseUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            return false;
        }
        try {
            URL url = new URL(rawUrl.trim());
            if (!"https".equalsIgnoreCase(url.getProtocol())) {
                return false;
            }
            if (url.getUserInfo() != null) {
                return false;
            }
            String authority = url.getAuthority();
            if (authority != null && (authority.indexOf('@') >= 0 || authority.indexOf('\\') >= 0)) {
                return false;
            }
            String host = url.getHost();
            if (host == null || host.isEmpty() || host.indexOf('@') >= 0 || host.indexOf('\\') >= 0) {
                return false;
            }
            String lowerHost = host.toLowerCase(Locale.ROOT);
            String path = url.getPath() != null ? url.getPath() : "";
            if ("github.com".equals(lowerHost)) {
                return path.startsWith(ALLOWED_GITHUB_PATH_PREFIX);
            }
            return "objects.githubusercontent.com".equals(lowerHost)
                || lowerHost.endsWith(".githubusercontent.com");
        } catch (Exception ignored) {
            return false;
        }
    }

    private static String sanitizeApkFileName(String rawName) {
        String base = (rawName == null || rawName.trim().isEmpty()) ? "Soundify-update.apk" : rawName.trim();
        base = base.replaceAll("[^a-zA-Z0-9._-]", "_");
        while (base.startsWith(".")) {
            base = base.substring(1);
        }
        if (base.isEmpty()) {
            base = "Soundify-update.apk";
        }
        if (!base.toLowerCase(Locale.ROOT).endsWith(".apk")) {
            base = base + ".apk";
        }
        return base;
    }

    private static final long STALE_APK_MAX_AGE_MS = 24L * 60L * 60L * 1000L;

    @Override
    public void load() {
        super.load();
        executor.execute(() -> {
            if (downloadActive.get()) return;
            try {
                File dir = new File(getContext().getCacheDir(), "apk_updates");
                File[] files = dir.listFiles();
                if (files == null || files.length == 0) return;
                long now = System.currentTimeMillis();
                for (File f : files) {
                    if (f != null && f.isFile() && f.getName().toLowerCase(Locale.ROOT).endsWith(".apk")) {
                        if ((now - f.lastModified()) > STALE_APK_MAX_AGE_MS) {
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                        }
                    }
                }
            } catch (Throwable ignored) {}
        });
    }

    private File getUpdatesCacheDir() {
        File dir = new File(getContext().getCacheDir(), "apk_updates");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private void cleanupOldUpdates(File updatesDir, File keepFile) {
        File[] files = updatesDir.listFiles();
        if (files == null) return;
        String keepPath = keepFile != null ? keepFile.getAbsolutePath() : null;
        String keepPartPath = keepPath != null ? keepPath + ".part" : null;
        for (File f : files) {
            String abs = f.getAbsolutePath();
            if (keepPath != null && (abs.equals(keepPath) || abs.equals(keepPartPath))) {
                continue;
            }
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
    }

    private static long parseTotalBytesFromContentRange(String contentRange, long fallbackTotal) {
        if (contentRange == null || contentRange.trim().isEmpty()) {
            return fallbackTotal;
        }
        int slashIdx = contentRange.indexOf('/');
        if (slashIdx < 0 || slashIdx + 1 >= contentRange.length()) {
            return fallbackTotal;
        }
        String totalPart = contentRange.substring(slashIdx + 1).trim();
        if ("*".equals(totalPart)) {
            return fallbackTotal;
        }
        try {
            long parsed = Long.parseLong(totalPart);
            return parsed > 0L ? parsed : fallbackTotal;
        } catch (NumberFormatException ignored) {
            return fallbackTotal;
        }
    }

    private boolean canInstallPackagesCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PackageManager pm = getContext().getPackageManager();
            return pm != null && pm.canRequestPackageInstalls();
        }
        return true;
    }

    private static String normalizeSha256Hex(String rawHash) {
        if (rawHash == null) return "";
        String clean = rawHash.trim();
        if (clean.regionMatches(true, 0, "sha256:", 0, 7)) {
            clean = clean.substring(7).trim();
        }
        return clean.matches("^[a-fA-F0-9]{64}$") ? clean.toLowerCase(Locale.ROOT) : "";
    }

    private static String computeFileSha256Hex(File file) {
        if (file == null || !file.isFile()) return "";
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[64 * 1024];
            try (BufferedInputStream bis = new BufferedInputStream(new FileInputStream(file), 64 * 1024)) {
                int n;
                while ((n = bis.read(buf)) != -1) {
                    md.update(buf, 0, n);
                }
            }
            byte[] digest = md.digest();
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                sb.append(String.format(Locale.US, "%02x", b & 0xFF));
            }
            return sb.toString();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static boolean hasValidApkZipHeader(File file) {
        if (file == null || !file.isFile() || file.length() < MIN_VALID_APK_BYTES) {
            return false;
        }
        byte[] sig = new byte[4];
        try (FileInputStream fis = new FileInputStream(file)) {
            int read = fis.read(sig);
            return read == 4 && sig[0] == 0x50 && sig[1] == 0x4B && sig[2] == 0x03 && sig[3] == 0x04;
        } catch (IOException ignored) {
            return false;
        }
    }

    private static Signature[] extractPackageSignatures(PackageInfo info) {
        if (info == null) return null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            SigningInfo signingInfo = info.signingInfo;
            if (signingInfo == null) return null;
            // Strictly match current APK signers (never accept rotated signing history)
            return signingInfo.getApkContentsSigners();
        }
        @SuppressWarnings("deprecation")
        Signature[] legacySigs = info.signatures;
        return legacySigs;
    }

    private static Set<String> computeSignerSha256Digests(Signature[] sigs) {
        if (sigs == null || sigs.length == 0) return Collections.emptySet();
        Set<String> digests = new HashSet<>(sigs.length);
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            for (Signature sig : sigs) {
                if (sig == null) continue;
                byte[] certBytes = sig.toByteArray();
                if (certBytes == null || certBytes.length == 0) continue;
                md.reset();
                byte[] digest = md.digest(certBytes);
                StringBuilder sb = new StringBuilder(digest.length * 2);
                for (byte b : digest) {
                    sb.append(String.format(Locale.US, "%02x", b & 0xFF));
                }
                digests.add(sb.toString());
            }
        } catch (Throwable ignored) {
            return Collections.emptySet();
        }
        return digests;
    }

    @SuppressWarnings("deprecation")
    static boolean verifyApkSigningCertificate(Context ctx, File apkFile) {
        if (ctx == null || apkFile == null || !apkFile.isFile()) return false;
        PackageManager pm = ctx.getPackageManager();
        if (pm == null) return false;
        try {
            String pkgName = ctx.getPackageName();
            if (pkgName == null || pkgName.isEmpty()) return false;
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;

            PackageInfo installedInfo = pm.getPackageInfo(pkgName, flags);
            PackageInfo archiveInfo = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), flags);
            if (installedInfo == null || archiveInfo == null) return false;
            if (!pkgName.equals(archiveInfo.packageName)) return false;

            Set<String> installedDigests = computeSignerSha256Digests(extractPackageSignatures(installedInfo));
            Set<String> archiveDigests = computeSignerSha256Digests(extractPackageSignatures(archiveInfo));
            if (installedDigests.isEmpty() || archiveDigests.isEmpty()) return false;
            if (installedDigests.size() != archiveDigests.size()) return false;

            for (String expectedDigest : installedDigests) {
                byte[] expectedBytes = expectedDigest.getBytes(StandardCharsets.UTF_8);
                boolean matched = false;
                for (String actualDigest : archiveDigests) {
                    if (MessageDigest.isEqual(expectedBytes, actualDigest.getBytes(StandardCharsets.UTF_8))) {
                        matched = true;
                        break;
                    }
                }
                if (!matched) return false;
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void emitProgress(
        String state,
        long downloadedBytes,
        long totalBytes,
        int percent,
        long bytesPerSecond,
        String error
    ) {
        emitProgress(state, downloadedBytes, totalBytes, percent, bytesPerSecond, error, false, 0L);
    }

    private void emitProgress(
        String state,
        long downloadedBytes,
        long totalBytes,
        int percent,
        long bytesPerSecond,
        String error,
        boolean resumed,
        long resumedFromBytes
    ) {
        JSObject payload = new JSObject();
        payload.put("state", state);
        payload.put("downloadedBytes", downloadedBytes);
        payload.put("totalBytes", totalBytes);
        payload.put("percent", percent);
        payload.put("bytesPerSecond", bytesPerSecond);
        if (resumed) {
            payload.put("resumed", true);
            payload.put("resumedFromBytes", resumedFromBytes);
        }
        if (error != null && !error.isEmpty()) {
            payload.put("error", error);
        }
        notifyListeners("updateDownloadProgress", payload);
    }

    private boolean launchApkInstaller(File apkFile) throws IllegalArgumentException {
        Context context = getContext();
        Uri contentUri = FileProvider.getUriForFile(
            context,
            context.getPackageName() + ".fileprovider",
            apkFile
        );
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(contentUri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true);
        intent.putExtra(Intent.EXTRA_RETURN_RESULT, false);
        context.startActivity(intent);
        return true;
    }

    private HttpURLConnection openTrustedConnection(String initialUrl, long resumeFromBytes) throws IOException {
        String currentUrl = initialUrl;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!isTrustedReleaseUrl(currentUrl)) {
                throw new SecurityException("Untrusted APK download host");
            }
            if (cancelRequested.get()) {
                throw new IOException("CANCELLED");
            }
            URL url = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("Accept", "application/vnd.android.package-archive, application/octet-stream, */*");
            conn.setRequestProperty("Accept-Encoding", "identity");
            if (resumeFromBytes > 0L) {
                conn.setRequestProperty("Range", "bytes=" + resumeFromBytes + "-");
            }
            activeConnection = conn;

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                activeConnection = null;
                if (location == null || location.trim().isEmpty()) {
                    throw new IOException("Redirect without Location header");
                }
                URL resolved = new URL(url, location.trim());
                currentUrl = resolved.toString();
                continue;
            }
            if (code == 416 && resumeFromBytes > 0L) {
                conn.disconnect();
                activeConnection = null;
                throw new RangeNotSatisfiableException("HTTP 416 Range Not Satisfiable");
            }
            if (code != HttpURLConnection.HTTP_OK && code != HttpURLConnection.HTTP_PARTIAL && (code < 200 || code >= 300)) {
                conn.disconnect();
                activeConnection = null;
                throw new IOException("HTTP " + code);
            }
            String contentType = conn.getContentType();
            if (contentType != null && contentType.toLowerCase(Locale.ROOT).contains("text/html")) {
                conn.disconnect();
                activeConnection = null;
                throw new IOException("Unexpected HTML response instead of APK");
            }
            return conn;
        }
        throw new IOException("Too many redirects");
    }

    private static final class RangeNotSatisfiableException extends IOException {
        RangeNotSatisfiableException(String message) {
            super(message);
        }
    }

    @PluginMethod
    public void canRequestInstallPermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", canInstallPackagesCompat());
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        try {
            Context context = getContext();
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName())
                );
            } else {
                intent = new Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + context.getPackageName())
                );
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception err) {
            call.reject("Unable to open install permission settings", err);
        }
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelRequested.set(true);
        HttpURLConnection conn = activeConnection;
        if (conn != null) {
            executor.execute(() -> {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {}
            });
        }
        JSObject ret = new JSObject();
        ret.put("cancelled", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void installDownloadedApk(PluginCall call) {
        String path = lastReadyApkPath;
        String expectedSha = lastReadyExpectedSha256;
        if (path == null || path.isEmpty() || expectedSha == null || expectedSha.isEmpty()) {
            lastReadyApkPath = null;
            lastReadyExpectedSha256 = null;
            call.reject("No verified APK is ready to install");
            return;
        }
        File apkFile = new File(path);
        if (!hasValidApkZipHeader(apkFile)) {
            lastReadyApkPath = null;
            lastReadyExpectedSha256 = null;
            call.reject("Downloaded APK file is missing or invalid");
            return;
        }
        String actualSha = normalizeSha256Hex(computeFileSha256Hex(apkFile));
        if (actualSha.isEmpty()
            || !MessageDigest.isEqual(
                actualSha.getBytes(StandardCharsets.UTF_8),
                expectedSha.getBytes(StandardCharsets.UTF_8))
            || !verifyApkSigningCertificate(getContext(), apkFile)) {
            lastReadyApkPath = null;
            lastReadyExpectedSha256 = null;
            //noinspection ResultOfMethodCallIgnored
            apkFile.delete();
            emitProgress("error", 0L, 0L, 0, 0L, "APK verification failed before install");
            call.reject("Downloaded APK failed integrity or signature verification");
            return;
        }
        if (!canInstallPackagesCompat()) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("needsPermission", true);
            emitProgress("permission_required", apkFile.length(), apkFile.length(), 100, 0, null);
            call.resolve(ret);
            return;
        }
        try {
            emitProgress("installing", apkFile.length(), apkFile.length(), 100, 0, null);
            launchApkInstaller(apkFile);
            JSObject ret = new JSObject();
            ret.put("started", true);
            ret.put("needsPermission", false);
            call.resolve(ret);
        } catch (Exception err) {
            emitProgress("error", apkFile.length(), apkFile.length(), 100, 0, err.getMessage());
            call.reject("Failed to launch APK installer", err);
        }
    }

    @PluginMethod
    public void downloadApk(PluginCall call) {
        final String url = call.getString("url", "");
        final String fileName = sanitizeApkFileName(call.getString("fileName", "Soundify-update.apk"));
        final long expectedBytesHint = Math.max(0L, call.getLong("expectedBytes", 0L));
        final String expectedSha256 = normalizeSha256Hex(call.getString("expectedSha256", ""));
        final boolean autoInstall = !Boolean.FALSE.equals(call.getBoolean("autoInstall", true));

        if (!isTrustedReleaseUrl(url)) {
            call.reject("Untrusted update download URL");
            return;
        }
        if (expectedSha256.isEmpty()) {
            call.reject("Missing expected APK SHA-256 digest");
            return;
        }
        if (!downloadActive.compareAndSet(false, true)) {
            call.reject("An update download is already in progress");
            return;
        }

        cancelRequested.set(false);
        executor.execute(() -> {
            File updatesDir = getUpdatesCacheDir();
            File finalFile = new File(updatesDir, fileName);
            File partFile = new File(updatesDir, fileName + ".part");
            // Preserve partial file for the same release so retries resume via HTTP Range
            cleanupOldUpdates(updatesDir, finalFile);
            lastReadyApkPath = null;
            lastReadyExpectedSha256 = null;

            long existingBytes = (partFile.exists() && partFile.isFile()) ? Math.max(0L, partFile.length()) : 0L;
            if (expectedBytesHint > 0L && existingBytes >= expectedBytesHint) {
                //noinspection ResultOfMethodCallIgnored
                partFile.delete();
                existingBytes = 0L;
            }
            HttpURLConnection conn = null;
            boolean shouldDeletePartOnError = false;
            long lastKnownDownloaded = existingBytes;
            long lastKnownTotal = expectedBytesHint;

            emitProgress(
                "connecting",
                existingBytes,
                expectedBytesHint,
                expectedBytesHint > 0L && existingBytes > 0L
                    ? (int) Math.min(99L, Math.max(0L, (existingBytes * 100L) / expectedBytesHint))
                    : 0,
                0L,
                null,
                existingBytes > 0L,
                existingBytes
            );

            try {
                try {
                    conn = openTrustedConnection(url, existingBytes);
                } catch (RangeNotSatisfiableException rnse) {
                    if (partFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        partFile.delete();
                    }
                    existingBytes = 0L;
                    lastKnownDownloaded = 0L;
                    conn = openTrustedConnection(url, 0L);
                }
                int responseCode = conn.getResponseCode();
                boolean appendMode = existingBytes > 0L && responseCode == HttpURLConnection.HTTP_PARTIAL;
                long resumedFrom = appendMode ? existingBytes : 0L;

                long headerLength = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                    ? conn.getContentLengthLong()
                    : conn.getContentLength();
                if (headerLength <= 0L) {
                    try {
                        String linkedLen = conn.getHeaderField("X-Linked-Content-Length");
                        if (linkedLen != null && !linkedLen.trim().isEmpty()) {
                            headerLength = Long.parseLong(linkedLen.trim());
                        }
                    } catch (NumberFormatException ignored) {}
                }
                long totalBytes;
                if (appendMode) {
                    long fallbackTotal = headerLength > 0L ? (resumedFrom + headerLength) : expectedBytesHint;
                    totalBytes = parseTotalBytesFromContentRange(conn.getHeaderField("Content-Range"), fallbackTotal);
                } else {
                    totalBytes = headerLength > 0L ? headerLength : expectedBytesHint;
                }
                lastKnownTotal = totalBytes;

                long downloaded = resumedFrom;
                lastKnownDownloaded = downloaded;
                long lastEmitTime = 0L;
                int lastPercent = totalBytes > 0L && downloaded > 0L
                    ? (int) Math.min(99L, Math.max(0L, (downloaded * 100L) / totalBytes))
                    : -1;
                final long downloadStartMs = System.currentTimeMillis();
                long speedWindowStart = downloadStartMs;
                long speedWindowBytes = 0L;
                long currentBps = 0L;

                if (appendMode) {
                    emitProgress("downloading", downloaded, totalBytes, Math.max(0, lastPercent), 0L, null, true, resumedFrom);
                }

                byte[] buffer = new byte[32 * 1024];
                try (
                    InputStream in = new BufferedInputStream(conn.getInputStream(), 32 * 1024);
                    FileOutputStream out = new FileOutputStream(partFile, appendMode)
                ) {
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        if (cancelRequested.get()) {
                            throw new IOException("CANCELLED");
                        }
                        out.write(buffer, 0, read);
                        downloaded += read;
                        lastKnownDownloaded = downloaded;
                        speedWindowBytes += read;
                        if (headerLength <= 0L && totalBytes > 0L && downloaded > totalBytes) {
                            totalBytes = downloaded;
                            lastKnownTotal = totalBytes;
                        }

                        long now = System.currentTimeMillis();
                        long elapsedWindow = now - speedWindowStart;
                        if (elapsedWindow >= 350L) {
                            long instantBps = Math.round((speedWindowBytes * 1000.0) / Math.max(1L, elapsedWindow));
                            currentBps = currentBps > 0L ? Math.round(currentBps * 0.4 + instantBps * 0.6) : instantBps;
                            speedWindowStart = now;
                            speedWindowBytes = 0L;
                        } else if (currentBps == 0L && (now - downloadStartMs) >= 120L) {
                            currentBps = Math.round(((downloaded - resumedFrom) * 1000.0) / Math.max(1L, now - downloadStartMs));
                        }

                        int percent = totalBytes > 0
                            ? (int) Math.min(99L, Math.max(0L, (downloaded * 100L) / totalBytes))
                            : -1;
                        if (lastPercent >= 0 && percent >= 0 && percent < lastPercent) {
                            percent = lastPercent;
                        }

                        if (now - lastEmitTime >= PROGRESS_THROTTLE_MS || (percent >= 0 && percent > lastPercent)) {
                            emitProgress("downloading", downloaded, totalBytes, percent, currentBps, null, appendMode, resumedFrom);
                            lastEmitTime = now;
                            if (percent >= 0) {
                                lastPercent = percent;
                            }
                        }
                    }
                    out.flush();
                }

                if (cancelRequested.get()) {
                    throw new IOException("CANCELLED");
                }

                emitProgress("verifying", downloaded, totalBytes > 0 ? totalBytes : downloaded, 100, currentBps, null);

                if (finalFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                }
                if (!partFile.renameTo(finalFile)) {
                    throw new IOException("Failed to finalize downloaded APK");
                }
                if (!hasValidApkZipHeader(finalFile)) {
                    shouldDeletePartOnError = true;
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                    throw new IOException("Downloaded file failed APK integrity verification");
                }
                String actualSha256 = normalizeSha256Hex(computeFileSha256Hex(finalFile));
                if (actualSha256.isEmpty()
                    || !MessageDigest.isEqual(
                        actualSha256.getBytes(StandardCharsets.UTF_8),
                        expectedSha256.getBytes(StandardCharsets.UTF_8))) {
                    shouldDeletePartOnError = true;
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                    throw new SecurityException("APK SHA-256 verification failed");
                }
                if (!verifyApkSigningCertificate(getContext(), finalFile)) {
                    shouldDeletePartOnError = true;
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                    throw new SecurityException("APK signing certificate mismatch");
                }

                lastReadyApkPath = finalFile.getAbsolutePath();
                lastReadyExpectedSha256 = expectedSha256;
                long finalSize = finalFile.length();
                boolean canInstall = canInstallPackagesCompat();

                JSObject ret = new JSObject();
                ret.put("downloaded", true);
                ret.put("fileSize", finalSize);
                ret.put("sha256", actualSha256);
                ret.put("sha256Verified", true);
                ret.put("signatureVerified", true);
                ret.put("canInstall", canInstall);

                if (autoInstall) {
                    if (canInstall) {
                        emitProgress("installing", finalSize, finalSize, 100, 0L, null);
                        launchApkInstaller(finalFile);
                        ret.put("installerStarted", true);
                        ret.put("needsPermission", false);
                    } else {
                        emitProgress("permission_required", finalSize, finalSize, 100, 0L, null);
                        ret.put("installerStarted", false);
                        ret.put("needsPermission", true);
                    }
                } else {
                    emitProgress("ready", finalSize, finalSize, 100, 0L, null);
                    ret.put("installerStarted", false);
                    ret.put("needsPermission", !canInstall);
                }

                call.resolve(ret);
            } catch (Exception err) {
                boolean wasCancelled = cancelRequested.get() || "CANCELLED".equals(err.getMessage());
                String errMsg = err.getMessage() != null ? err.getMessage() : "";
                boolean isDeadRelease = "HTTP 404".equals(errMsg) || "HTTP 410".equals(errMsg);
                if ((wasCancelled || shouldDeletePartOnError || isDeadRelease) && partFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }
                if (wasCancelled) {
                    emitProgress("cancelled", 0L, expectedBytesHint, 0, 0L, null);
                    JSObject ret = new JSObject();
                    ret.put("downloaded", false);
                    ret.put("cancelled", true);
                    call.resolve(ret);
                } else {
                    String msg = err.getMessage() != null ? err.getMessage() : "APK download failed";
                    long keptBytes = (partFile.exists() && partFile.isFile()) ? Math.max(0L, partFile.length()) : lastKnownDownloaded;
                    int keptPercent = lastKnownTotal > 0L && keptBytes > 0L
                        ? (int) Math.min(99L, Math.max(0L, (keptBytes * 100L) / lastKnownTotal))
                        : 0;
                    emitProgress("error", keptBytes, lastKnownTotal, keptPercent, 0L, msg, keptBytes > 0L, keptBytes);
                    call.reject(msg, err);
                }
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {}
                }
                activeConnection = null;
                downloadActive.set(false);
            }
        });
    }
}
