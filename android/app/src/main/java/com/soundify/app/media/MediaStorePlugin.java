package com.soundify.app.media;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.app.RecoverableSecurityException;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadataRetriever;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Size;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Capacitor Plugin allowing Soundify to save, discover, index, and read audio + artwork files
 * in both Android's public Music/Soundify directory (MediaStore) and app-private soundify_offline storage
 * so downloaded tracks stay 100% playable offline across upgrades/reinstalls without re-downloading.
 */
@CapacitorPlugin(
    name = "MediaStorePlugin",
    permissions = {
        @Permission(alias = "audioRead", strings = { Manifest.permission.READ_MEDIA_AUDIO }),
        @Permission(alias = "storageRead", strings = { Manifest.permission.READ_EXTERNAL_STORAGE })
    }
)
public class MediaStorePlugin extends Plugin {

    private static final String[] SUPPORTED_AUDIO_EXTS = {
        ".mp3", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".flac"
    };

    private ActivityResultLauncher<IntentSenderRequest> deleteRequestLauncher;
    private PluginCall pendingDeleteCall;
    private final ExecutorService ioExecutor = Executors.newFixedThreadPool(2);
    private final ExecutorService downloadExecutor = Executors.newFixedThreadPool(3);
    private final Map<String, File> pendingChunkUploads = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, AtomicBoolean> ACTIVE_DOWNLOAD_CANCEL_FLAGS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, HttpURLConnection> ACTIVE_DOWNLOAD_CONNS = new ConcurrentHashMap<>();

    @Override
    public void load() {
        super.load();
        deleteRequestLauncher = getBridge().registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            result -> {
                PluginCall c = pendingDeleteCall;
                pendingDeleteCall = null;
                if (c != null) {
                    JSObject ret = new JSObject();
                    ret.put("success", result.getResultCode() == Activity.RESULT_OK);
                    ret.put("prompted", true);
                    c.resolve(ret);
                }
            }
        );
    }

    private static File getPrivateOfflineDir(Context context) {
        File dir = new File(context.getFilesDir(), "soundify_offline");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private static String sanitizeIdForFile(String trackId) {
        if (trackId == null || trackId.trim().isEmpty()) {
            return "track_" + System.currentTimeMillis();
        }
        return trackId.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
    }

    private static boolean isSupportedAudioFileName(String name) {
        if (name == null) return false;
        String lower = name.toLowerCase(Locale.US);
        return lower.endsWith(".mp3")
            || lower.endsWith(".m4a")
            || lower.endsWith(".webm")
            || lower.endsWith(".aac")
            || lower.endsWith(".ogg")
            || lower.endsWith(".opus")
            || lower.endsWith(".wav")
            || lower.endsWith(".flac");
    }

    private static byte[] readAllBytesLimited(File file, int maxBytes) {
        if (file == null || !file.exists() || !file.isFile() || file.length() <= 0 || file.length() > maxBytes) {
            return null;
        }
        try (FileInputStream fis = new FileInputStream(file);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            int total = 0;
            while ((n = fis.read(buf)) > 0) {
                total += n;
                if (total > maxBytes) return null;
                bos.write(buf, 0, n);
            }
            return bos.toByteArray();
        } catch (Exception ignored) {
            return null;
        }
    }

    @PluginMethod
    public void beginAudioUpload(PluginCall call) {
        try {
            File cacheDir = new File(getContext().getCacheDir(), "soundify_chunks");
            if (!cacheDir.exists()) {
                //noinspection ResultOfMethodCallIgnored
                cacheDir.mkdirs();
            }
            String uploadId = "up_" + System.currentTimeMillis() + "_" + Math.round(Math.random() * 100000);
            File tempFile = new File(cacheDir, uploadId + ".tmp");
            if (tempFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tempFile.delete();
            }
            pendingChunkUploads.put(uploadId, tempFile);
            JSObject ret = new JSObject();
            ret.put("uploadId", uploadId);
            call.resolve(ret);
        } catch (Throwable e) {
            call.reject("Failed to initialize chunk upload: " + e.getMessage());
        }
    }

    @PluginMethod
    public void appendAudioChunk(PluginCall call) {
        String uploadId = call.getString("uploadId", "");
        String chunkBase64 = call.getString("base64", "");
        File tempFile = uploadId != null ? pendingChunkUploads.get(uploadId) : null;
        if (tempFile == null || chunkBase64 == null || chunkBase64.isEmpty()) {
            call.reject("Invalid chunk upload state");
            return;
        }
        try {
            if (chunkBase64.contains(",")) {
                chunkBase64 = chunkBase64.substring(chunkBase64.indexOf(",") + 1);
            }
            byte[] chunkBytes = Base64.decode(chunkBase64, Base64.DEFAULT);
            try (BufferedOutputStream bos = new BufferedOutputStream(new FileOutputStream(tempFile, true), 32 * 1024)) {
                bos.write(chunkBytes);
                bos.flush();
            }
            call.resolve();
        } catch (Throwable e) {
            call.reject("Failed to append chunk: " + e.getMessage());
        }
    }

    @PluginMethod
    public void finishAudioUpload(PluginCall call) {
        String uploadId = call.getString("uploadId", "");
        File tempFile = uploadId != null ? pendingChunkUploads.remove(uploadId) : null;
        if (tempFile == null || !tempFile.exists() || tempFile.length() == 0L) {
            call.reject("Chunk upload file missing or empty");
            return;
        }
        String fileName = call.getString("fileName");
        String trackId = call.getString("trackId", "");
        String coverBase64 = call.getString("coverBase64", "");
        String lyricsText = call.getString("lyricsText", "");
        String title = call.getString("title", "Unknown Title");
        String artist = call.getString("artist", "Unknown Artist");
        String album = call.getString("album", "Soundify");
        String mimeType = call.getString("mimeType", "audio/mpeg");
        int passedDuration = call.getInt("durationSec", 0);

        ioExecutor.execute(() -> {
            try {
                JSObject result = persistAudioFileFromSource(
                    tempFile,
                    fileName,
                    trackId,
                    coverBase64,
                    null,
                    lyricsText,
                    title,
                    artist,
                    album,
                    mimeType,
                    passedDuration
                );
                call.resolve(result);
            } catch (Throwable e) {
                call.reject("Failed to save audio to device storage: " + e.getMessage());
            } finally {
                //noinspection ResultOfMethodCallIgnored
                tempFile.delete();
            }
        });
    }

    @PluginMethod
    public void cancelAudioDownload(PluginCall call) {
        final String trackId = call.getString("trackId", "").trim();
        if (!trackId.isEmpty()) {
            AtomicBoolean flag = ACTIVE_DOWNLOAD_CANCEL_FLAGS.remove(trackId);
            if (flag != null) {
                flag.set(true);
            }
            final HttpURLConnection activeConn = ACTIVE_DOWNLOAD_CONNS.remove(trackId);
            if (activeConn != null) {
                ioExecutor.execute(() -> {
                    try {
                        activeConn.disconnect();
                    } catch (Throwable ignored) {}
                });
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void downloadAudioDirect(PluginCall call) {
        String urlStr = call.getString("url", "");
        String trackId = call.getString("trackId", "");
        String fileName = call.getString("fileName", "");
        String coverUrl = call.getString("coverUrl", "");
        String authToken = call.getString("authToken", "");
        String customUserAgent = call.getString("userAgent", "");
        String appVersion = call.getString("appVersion", "1.0.56");
        String lyricsText = call.getString("lyricsText", "");
        String title = call.getString("title", "Track");
        String artist = call.getString("artist", "");
        String album = call.getString("album", "Soundify");
        int passedDuration = call.getInt("durationSec", 0);

        if (urlStr == null || urlStr.trim().isEmpty()) {
            call.reject("Audio URL is required");
            return;
        }

        final String cleanTrackKey = trackId != null ? trackId.trim() : "";
        final AtomicBoolean cancelFlag = new AtomicBoolean(false);
        if (!cleanTrackKey.isEmpty()) {
            AtomicBoolean prevFlag = ACTIVE_DOWNLOAD_CANCEL_FLAGS.put(cleanTrackKey, cancelFlag);
            if (prevFlag != null) {
                prevFlag.set(true);
            }
            HttpURLConnection prevConn = ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey);
            if (prevConn != null) {
                ioExecutor.execute(() -> {
                    try { prevConn.disconnect(); } catch (Throwable ignored) {}
                });
            }
        }

        downloadExecutor.execute(() -> {
            File tempRaw = null;
            File partMeta = null;
            boolean downloadCompleted = false;
            boolean usingDeterministicPart = false;
            try {
                if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                    call.reject("Download cancelled");
                    return;
                }
                File cacheDir = new File(getContext().getCacheDir(), "soundify_chunks");
                if (!cacheDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    cacheDir.mkdirs();
                }
                // Prune stale partial audio files older than 24 hours so cache stays bounded
                try {
                    File[] cachedParts = cacheDir.listFiles();
                    if (cachedParts != null) {
                        long cutoff = System.currentTimeMillis() - (24L * 60L * 60L * 1000L);
                        for (File f : cachedParts) {
                            if (f != null && f.isFile() && f.getName().startsWith("dl_part_") && f.lastModified() < cutoff) {
                                //noinspection ResultOfMethodCallIgnored
                                f.delete();
                            }
                        }
                    }
                } catch (Throwable ignored) {}
                String partSourceFingerprint = "";
                try {
                    Uri parsedPartUri = Uri.parse(urlStr.trim());
                    String pHost = parsedPartUri.getHost() != null ? parsedPartUri.getHost().toLowerCase(Locale.ROOT) : "";
                    String pPath = parsedPartUri.getPath() != null ? parsedPartUri.getPath() : "";
                    partSourceFingerprint = pHost + "|" + pPath;
                } catch (Exception ignored) {
                    partSourceFingerprint = urlStr.trim();
                }
                if (!cleanTrackKey.isEmpty()) {
                    String safeKey = cleanTrackKey.replaceAll("[^a-zA-Z0-9._-]", "_");
                    if (safeKey.length() > 72) {
                        safeKey = safeKey.substring(0, 72);
                    }
                    tempRaw = new File(cacheDir, "dl_part_" + safeKey + ".part");
                    partMeta = new File(cacheDir, "dl_part_" + safeKey + ".meta");
                    // Only resume partial bytes if the CDN host/path matches; never mix formats
                    if (tempRaw.exists()) {
                        String savedFp = "";
                        if (partMeta.exists()) {
                            try (BufferedInputStream bis = new BufferedInputStream(new FileInputStream(partMeta))) {
                                byte[] fpBuf = new byte[1024];
                                int n = bis.read(fpBuf);
                                if (n > 0) savedFp = new String(fpBuf, 0, n, java.nio.charset.StandardCharsets.UTF_8).trim();
                            } catch (Throwable ignored) {}
                        }
                        if (savedFp.isEmpty() || !savedFp.equals(partSourceFingerprint)) {
                            //noinspection ResultOfMethodCallIgnored
                            tempRaw.delete();
                        }
                    }
                    try (FileOutputStream mfos = new FileOutputStream(partMeta, false)) {
                        mfos.write(partSourceFingerprint.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    } catch (Throwable ignored) {}
                    usingDeterministicPart = true;
                } else {
                    tempRaw = File.createTempFile("dl_direct_", ".tmp", cacheDir);
                }

                long totalBytes = -1L;
                long receivedBytes = 0L;
                String contentType = "audio/mpeg";
                String currentUrl = urlStr.trim();
                boolean isExternal = !YouTubeDirectPlugin.isSoundifyBackendUrl(currentUrl)
                    || currentUrl.contains("sndcdn.com")
                    || currentUrl.contains("soundcloud.cloud");
                String resolvedStreamUa = YouTubeDirectPlugin.isExternalCdnUrl(currentUrl)
                    ? YouTubeDirectPlugin.getUserAgentForStreamUrl(currentUrl)
                    : "";
                String effectiveUa = (customUserAgent != null && !customUserAgent.trim().isEmpty())
                    ? customUserAgent.trim()
                    : (!resolvedStreamUa.isEmpty()
                        ? resolvedStreamUa
                        : (isExternal
                            ? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                            : "SoundifyAndroid/" + appVersion));

                long lastNotifyAt = 0L;
                final long CHUNK_SIZE = 768L * 1024L;
                byte[] buf = new byte[128 * 1024];

                boolean fallbackToPlainGet = false;
                if (isLikelyHlsUrl(currentUrl)) {
                    HlsDownloadResult hlsRes = downloadHlsAudioPlaylistToFile(
                        currentUrl,
                        tempRaw,
                        effectiveUa,
                        authToken,
                        appVersion,
                        cleanTrackKey,
                        cancelFlag,
                        trackId
                    );
                    receivedBytes = hlsRes.totalBytes;
                    totalBytes = hlsRes.totalBytes;
                    contentType = hlsRes.mimeType;
                } else if (currentUrl.contains("googlevideo.com")
                    && !currentUrl.toLowerCase(Locale.ROOT).contains("/range/")
                    && !currentUrl.toLowerCase(Locale.ROOT).contains("range=")) {
                    // Range-chunked direct CDN download with per-chunk retry & plain-GET fallback if offset=0 rejects Range
                    try {
                        String clenParam = Uri.parse(currentUrl).getQueryParameter("clen");
                        if (clenParam != null && !clenParam.trim().isEmpty()) {
                            long parsedClen = Long.parseLong(clenParam.trim());
                            if (parsedClen > 0L) {
                                totalBytes = parsedClen;
                            }
                        }
                    } catch (Exception ignored) {}
                    boolean switchedToHls = false;
                    try (RandomAccessFile raf = new RandomAccessFile(tempRaw, "rw")) {
                        long offset = 0L;
                        if (usingDeterministicPart && tempRaw.exists() && tempRaw.length() > 0L) {
                            long existingLen = tempRaw.length();
                            if (totalBytes <= 0L || existingLen < totalBytes) {
                                offset = existingLen;
                                receivedBytes = existingLen;
                            } else {
                                raf.setLength(0L);
                            }
                        }
                        boolean done = false;
                        while (!done) {
                            if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                                call.reject("Download cancelled");
                                return;
                            }
                            long chunkRead = 0L;
                            int lastStatus = 0;
                            String lastErrMsg = "CDN download error";
                            boolean chunkSucceeded = false;

                            for (int attempt = 0; attempt < 3; attempt++) {
                                if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                                    call.reject("Download cancelled");
                                    return;
                                }
                                if (attempt > 0) {
                                    try {
                                        Thread.sleep(attempt == 1 ? 350L : 850L);
                                    } catch (InterruptedException ie) {
                                        Thread.currentThread().interrupt();
                                        call.reject("Download interrupted");
                                        return;
                                    }
                                    if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                                        call.reject("Download cancelled");
                                        return;
                                    }
                                }
                                HttpURLConnection conn = null;
                                chunkRead = 0L;
                                try {
                                    raf.seek(offset);
                                    URL u = new URL(currentUrl);
                                    boolean isMono = currentUrl.toLowerCase(Locale.ROOT).contains("tracks.monochrome.st");
                                    boolean isYtMedia = currentUrl.toLowerCase(Locale.ROOT).contains("googlevideo.com") || currentUrl.toLowerCase(Locale.ROOT).contains("youtube.com");
                                    conn = (HttpURLConnection) u.openConnection();
                                    conn.setConnectTimeout(10000);
                                    conn.setReadTimeout(isMono ? 45000 : 20000);
                                    conn.setInstanceFollowRedirects(true);
                                    conn.setRequestProperty("Accept", isMono ? "application/octet-stream" : "*/*");
                                    conn.setRequestProperty("User-Agent", effectiveUa);
                                    boolean isBrowserYtUa = effectiveUa == null
                                        || (!effectiveUa.startsWith("com.google.") && !effectiveUa.contains("Safari/605.1.15"));
                                    if (isYtMedia && isBrowserYtUa) {
                                        String ytCookie = YouTubeBotGuardEngine.getCookieForUrl(currentUrl);
                                        if (ytCookie != null && !ytCookie.isEmpty()) {
                                            conn.setRequestProperty("Cookie", ytCookie);
                                        }
                                    }
                                    long rangeEnd = totalBytes > 0L
                                        ? Math.min(offset + CHUNK_SIZE - 1L, totalBytes - 1L)
                                        : (offset + CHUNK_SIZE - 1L);
                                    conn.setRequestProperty("Range", "bytes=" + offset + "-" + rangeEnd);
                                    if (!cleanTrackKey.isEmpty()) {
                                        ACTIVE_DOWNLOAD_CONNS.put(cleanTrackKey, conn);
                                    }

                                    int status = conn.getResponseCode();
                                    lastStatus = status;
                                    if (cancelFlag.get()) {
                                        call.reject("Download cancelled");
                                        return;
                                    }
                                    if (status < 200 || status >= 300) {
                                        String msg = conn.getResponseMessage();
                                        lastErrMsg = msg != null ? msg : "CDN download error";
                                        if (offset == 0L && (status == 403 || status == 416)) {
                                            fallbackToPlainGet = true;
                                            done = true;
                                            break;
                                        }
                                        if (status == 401 || status == 403 || status == 404 || status == 410 || status == 416) {
                                            call.reject("HTTP_" + status + ": " + lastErrMsg);
                                            return;
                                        }
                                        continue;
                                    }

                                    String hdrType = conn.getContentType();
                                    if (hdrType != null && !hdrType.trim().isEmpty()) {
                                        String lowerHdr = hdrType.toLowerCase(java.util.Locale.ROOT);
                                        if (lowerHdr.contains("mpegurl")) {
                                            if (!cleanTrackKey.isEmpty()) ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey, conn);
                                            conn.disconnect();
                                            switchedToHls = true;
                                            chunkSucceeded = true;
                                            done = true;
                                            break;
                                        }
                                        if (lowerHdr.contains("text/html") || lowerHdr.contains("application/json")) {
                                            conn.disconnect();
                                            call.reject("Unsupported non-audio response: " + hdrType);
                                            return;
                                        }
                                        contentType = hdrType;
                                    }

                                    String contentRange = conn.getHeaderField("Content-Range");
                                    if (contentRange != null && contentRange.contains("/")) {
                                        String totalStr = contentRange.substring(contentRange.indexOf("/") + 1).trim();
                                        try {
                                            long parsedTotal = Long.parseLong(totalStr);
                                            if (parsedTotal > 0L) totalBytes = parsedTotal;
                                        } catch (NumberFormatException ignored) {}
                                    } else if (totalBytes <= 0L) {
                                        long cl = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                                            ? conn.getContentLengthLong()
                                            : conn.getContentLength();
                                        if (status == 200 && cl > 0L) {
                                            totalBytes = cl;
                                        }
                                    }

                                    try (InputStream is = new BufferedInputStream(conn.getInputStream(), 128 * 1024)) {
                                        int n;
                                        while ((n = is.read(buf)) > 0) {
                                            if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                                                call.reject("Download cancelled");
                                                return;
                                            }
                                            raf.write(buf, 0, n);
                                            chunkRead += n;
                                            long curTotalReceived = offset + chunkRead;
                                            receivedBytes = Math.max(receivedBytes, curTotalReceived);
                                            long now = System.currentTimeMillis();
                                            if (now - lastNotifyAt >= 200L) {
                                                lastNotifyAt = now;
                                                JSObject ev = new JSObject();
                                                ev.put("trackId", trackId);
                                                ev.put("bytesDownloaded", curTotalReceived);
                                                ev.put("totalBytes", totalBytes > 0L ? totalBytes : curTotalReceived);
                                                int pct = totalBytes > 0L
                                                    ? Math.min(94, Math.max(1, (int) Math.round((curTotalReceived * 90.0) / totalBytes)))
                                                    : Math.min(90, Math.max(5, (int) Math.round(curTotalReceived / 65536.0)));
                                                ev.put("progress", pct);
                                                notifyListeners("downloadProgress", ev);
                                            }
                                        }
                                    }
                                    offset += chunkRead;
                                    receivedBytes = offset;
                                    raf.setLength(offset);
                                    if (status == 200 || chunkRead == 0L || (totalBytes > 0L && offset >= totalBytes)) {
                                        done = true;
                                    }
                                    chunkSucceeded = true;
                                    break;
                                } catch (IOException ioEx) {
                                    if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                                        call.reject("Download cancelled");
                                        return;
                                    }
                                    lastErrMsg = ioEx.getMessage() != null ? ioEx.getMessage() : "Chunk I/O error";
                                } finally {
                                    if (!cleanTrackKey.isEmpty() && conn != null) {
                                        ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey, conn);
                                    }
                                    if (conn != null) conn.disconnect();
                                }
                            }

                            if (fallbackToPlainGet) {
                                raf.setLength(0L);
                                receivedBytes = 0L;
                                totalBytes = -1L;
                                break;
                            }
                            if (!chunkSucceeded) {
                                if (offset == 0L) {
                                    raf.setLength(0L);
                                    receivedBytes = 0L;
                                    totalBytes = -1L;
                                    fallbackToPlainGet = true;
                                    break;
                                }
                                call.reject("HTTP_" + lastStatus + ": " + lastErrMsg);
                                return;
                            }
                        }
                    }
                    if (switchedToHls) {
                        HlsDownloadResult hlsRes = downloadHlsAudioPlaylistToFile(
                            currentUrl,
                            tempRaw,
                            effectiveUa,
                            authToken,
                            appVersion,
                            cleanTrackKey,
                            cancelFlag,
                            trackId
                        );
                        receivedBytes = hlsRes.totalBytes;
                        totalBytes = hlsRes.totalBytes;
                        contentType = hlsRes.mimeType;
                    }
                } else {
                    fallbackToPlainGet = true;
                }

                if (fallbackToPlainGet) {
                    long existingPlainBytes = (usingDeterministicPart && tempRaw.exists() && tempRaw.isFile())
                        ? Math.max(0L, tempRaw.length())
                        : 0L;
                    HttpURLConnection conn = null;
                    boolean redirectedToHls = false;
                    boolean retriedWithoutRange = false;
                    for (int hop = 0; hop < 6; hop++) {
                        if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                            call.reject("Download cancelled");
                            return;
                        }
                        URL u = new URL(currentUrl);
                        boolean isMono = currentUrl.toLowerCase(Locale.ROOT).contains("tracks.monochrome.st");
                        boolean isYtMedia = currentUrl.toLowerCase(Locale.ROOT).contains("googlevideo.com") || currentUrl.toLowerCase(Locale.ROOT).contains("youtube.com");
                        conn = (HttpURLConnection) u.openConnection();
                        conn.setConnectTimeout(12000);
                        conn.setReadTimeout(isMono ? 45000 : 25000);
                        conn.setInstanceFollowRedirects(false);
                        conn.setRequestProperty("Accept", isMono ? "application/octet-stream" : "audio/*, */*");
                        conn.setRequestProperty("User-Agent", effectiveUa);
                        if (existingPlainBytes > 0L && !retriedWithoutRange) {
                            conn.setRequestProperty("Range", "bytes=" + existingPlainBytes + "-");
                        }
                        boolean isBrowserYtUa = effectiveUa == null
                            || (!effectiveUa.startsWith("com.google.") && !effectiveUa.contains("Safari/605.1.15"));
                        if (isYtMedia && isBrowserYtUa) {
                            String ytCookie = YouTubeBotGuardEngine.getCookieForUrl(currentUrl);
                            if (ytCookie != null && !ytCookie.isEmpty()) {
                                conn.setRequestProperty("Cookie", ytCookie);
                            }
                        }
                        if (!isExternal) {
                            if (appVersion != null && !appVersion.isEmpty()) {
                                conn.setRequestProperty("X-App-Version", appVersion);
                            }
                            if (authToken != null && !authToken.isEmpty()) {
                                conn.setRequestProperty("Authorization", "Bearer " + authToken);
                            }
                        }
                        if (!cleanTrackKey.isEmpty()) {
                            ACTIVE_DOWNLOAD_CONNS.put(cleanTrackKey, conn);
                        }
                        int code = conn.getResponseCode();
                        if (code == 416 && existingPlainBytes > 0L && !retriedWithoutRange) {
                            if (!cleanTrackKey.isEmpty()) ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey, conn);
                            conn.disconnect();
                            //noinspection ResultOfMethodCallIgnored
                            tempRaw.delete();
                            existingPlainBytes = 0L;
                            retriedWithoutRange = true;
                            hop--;
                            continue;
                        }
                        if (code >= 300 && code < 400) {
                            String loc = conn.getHeaderField("Location");
                            if (!cleanTrackKey.isEmpty()) {
                                ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey, conn);
                            }
                            conn.disconnect();
                            if (loc == null || loc.isEmpty()) break;
                            currentUrl = new URL(u, loc).toString();
                            isExternal = !YouTubeDirectPlugin.isSoundifyBackendUrl(currentUrl);
                            if (isExternal && (customUserAgent == null || customUserAgent.trim().isEmpty())) {
                                String redirectUa = YouTubeDirectPlugin.isExternalCdnUrl(currentUrl)
                                    ? YouTubeDirectPlugin.getUserAgentForStreamUrl(currentUrl)
                                    : "";
                                effectiveUa = !redirectUa.isEmpty()
                                    ? redirectUa
                                    : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
                            }
                            if (isLikelyHlsUrl(currentUrl)) {
                                redirectedToHls = true;
                                conn = null;
                                break;
                            }
                            continue;
                        }
                        break;
                    }

                    if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                        if (conn != null) {
                            if (!cleanTrackKey.isEmpty()) ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey, conn);
                            conn.disconnect();
                        }
                        call.reject("Download cancelled");
                        return;
                    }

                    if (redirectedToHls) {
                        HlsDownloadResult hlsRes = downloadHlsAudioPlaylistToFile(
                            currentUrl,
                            tempRaw,
                            effectiveUa,
                            authToken,
                            appVersion,
                            cleanTrackKey,
                            cancelFlag,
                            trackId
                        );
                        receivedBytes = hlsRes.totalBytes;
                        totalBytes = hlsRes.totalBytes;
                        contentType = hlsRes.mimeType;
                    } else {
                        if (conn == null) {
                            call.reject("HTTP_0: Connection failed");
                            return;
                        }
                        int status = conn.getResponseCode();
                        if (status < 200 || status >= 300) {
                            String statusMsg = conn.getResponseMessage();
                            if (!cleanTrackKey.isEmpty()) ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey, conn);
                            conn.disconnect();
                            call.reject("HTTP_" + status + ": " + (statusMsg != null ? statusMsg : "Download error"));
                            return;
                        }

                        String hdrType = conn.getContentType();
                        boolean bodyIsHls = false;
                        if (hdrType != null && !hdrType.trim().isEmpty()) {
                            String lowerHdr = hdrType.toLowerCase(java.util.Locale.ROOT);
                            if (lowerHdr.contains("mpegurl")) {
                                bodyIsHls = true;
                            } else if (lowerHdr.contains("text/html") || lowerHdr.contains("application/json")) {
                                if (!cleanTrackKey.isEmpty()) ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey, conn);
                                conn.disconnect();
                                call.reject("Unsupported non-audio response: " + hdrType);
                                return;
                            } else {
                                contentType = hdrType;
                            }
                        }

                        if (bodyIsHls) {
                            if (!cleanTrackKey.isEmpty()) ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey, conn);
                            conn.disconnect();
                            HlsDownloadResult hlsRes = downloadHlsAudioPlaylistToFile(
                                currentUrl,
                                tempRaw,
                                effectiveUa,
                                authToken,
                                appVersion,
                                cleanTrackKey,
                                cancelFlag,
                                trackId
                            );
                            receivedBytes = hlsRes.totalBytes;
                            totalBytes = hlsRes.totalBytes;
                            contentType = hlsRes.mimeType;
                        } else {
                            boolean appendPlain = existingPlainBytes > 0L && status == HttpURLConnection.HTTP_PARTIAL;
                            long contentLen = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                                ? conn.getContentLengthLong()
                                : conn.getContentLength();
                            if (appendPlain) {
                                receivedBytes = existingPlainBytes;
                                String cr = conn.getHeaderField("Content-Range");
                                if (cr != null && cr.contains("/")) {
                                    try {
                                        long parsedTotal = Long.parseLong(cr.substring(cr.indexOf('/') + 1).trim());
                                        if (parsedTotal > 0L) totalBytes = parsedTotal;
                                    } catch (NumberFormatException ignored) {}
                                }
                                if (totalBytes <= 0L && contentLen > 0L) {
                                    totalBytes = existingPlainBytes + contentLen;
                                }
                            } else {
                                receivedBytes = 0L;
                                totalBytes = contentLen;
                            }

                            try (InputStream is = new BufferedInputStream(conn.getInputStream(), 128 * 1024);
                                 BufferedOutputStream bos = new BufferedOutputStream(new FileOutputStream(tempRaw, appendPlain), 128 * 1024)) {
                                int n;
                                while ((n = is.read(buf)) > 0) {
                                    if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                                        call.reject("Download cancelled");
                                        return;
                                    }
                                    bos.write(buf, 0, n);
                                    receivedBytes += n;
                                    long now = System.currentTimeMillis();
                                    if (now - lastNotifyAt >= 200L) {
                                        lastNotifyAt = now;
                                        JSObject ev = new JSObject();
                                        ev.put("trackId", trackId);
                                        ev.put("bytesDownloaded", receivedBytes);
                                        ev.put("totalBytes", totalBytes > 0L ? totalBytes : receivedBytes);
                                        int pct = totalBytes > 0L
                                            ? Math.min(94, Math.max(1, (int) Math.round((receivedBytes * 90.0) / totalBytes)))
                                            : Math.min(90, Math.max(5, (int) Math.round(receivedBytes / 65536.0)));
                                        ev.put("progress", pct);
                                        notifyListeners("downloadProgress", ev);
                                    }
                                }
                                bos.flush();
                            } finally {
                                if (!cleanTrackKey.isEmpty()) ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey, conn);
                                conn.disconnect();
                            }
                        }
                    }
                }

                if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                    call.reject("Download cancelled");
                    return;
                }

                if (receivedBytes <= 1024L || !tempRaw.exists()) {
                    call.reject("Downloaded audio file is empty");
                    return;
                }

                int probedDuration = probeFileDurationSec(tempRaw);
                int effectiveDuration = resolvePlausibleDurationSec(tempRaw, probedDuration, passedDuration);

                if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                    call.reject("Download cancelled");
                    return;
                }

                byte[] downloadedCoverBytes = null;
                if (coverUrl != null && (coverUrl.startsWith("http://") || coverUrl.startsWith("https://"))) {
                    downloadedCoverBytes = fetchSmallImageBytes(coverUrl, authToken, 1_500_000);
                }

                if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                    call.reject("Download cancelled");
                    return;
                }

                JSObject result = persistAudioFileFromSource(
                    tempRaw,
                    fileName,
                    trackId,
                    "",
                    downloadedCoverBytes,
                    lyricsText,
                    title,
                    artist,
                    album,
                    contentType,
                    effectiveDuration
                );
                result.put("sizeBytes", tempRaw.length());
                result.put("durationSec", effectiveDuration);
                downloadCompleted = true;
                call.resolve(result);
            } catch (Throwable e) {
                call.reject("Failed to download audio natively: " + e.getMessage());
            } finally {
                if (!cleanTrackKey.isEmpty()) {
                    ACTIVE_DOWNLOAD_CANCEL_FLAGS.remove(cleanTrackKey, cancelFlag);
                    ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey);
                }
                if (tempRaw != null && (downloadCompleted || cancelFlag.get() || !usingDeterministicPart || tempRaw.length() == 0L)) {
                    //noinspection ResultOfMethodCallIgnored
                    tempRaw.delete();
                    if (partMeta != null) {
                        //noinspection ResultOfMethodCallIgnored
                        partMeta.delete();
                    }
                }
            }
        });
    }

    private int resolvePlausibleDurationSec(File audioFile, int probedDuration, int passedDuration) {
        boolean largeFile = audioFile != null && audioFile.exists() && audioFile.length() > 400_000L;
        if (probedDuration > 0 && !(largeFile && probedDuration <= 20)) {
            return probedDuration;
        }
        if (passedDuration > 20) {
            return passedDuration;
        }
        if (largeFile) {
            return (int) Math.max(60L, Math.round(audioFile.length() / 16000.0));
        }
        return probedDuration > 0 ? probedDuration : Math.max(0, passedDuration);
    }

    private int probeFileDurationSec(File audioFile) {
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            mmr.setDataSource(audioFile.getAbsolutePath());
            String durStr = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (durStr != null && !durStr.isEmpty()) {
                long ms = Long.parseLong(durStr.trim());
                if (ms > 0L) {
                    return (int) Math.max(1L, Math.round(ms / 1000.0));
                }
            }
        } catch (Throwable ignored) {
        } finally {
            try { mmr.release(); } catch (Throwable ignored) {}
        }
        return 0;
    }

    private byte[] fetchSmallImageBytes(String urlStr, String authToken, int maxBytes) {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(urlStr);
            conn = (HttpURLConnection) u.openConnection();
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(6000);
            conn.setInstanceFollowRedirects(true);
            if (authToken != null && !authToken.isEmpty() && YouTubeDirectPlugin.isSoundifyBackendUrl(urlStr)) {
                conn.setRequestProperty("Authorization", "Bearer " + authToken);
            }
            if (conn.getResponseCode() >= 200 && conn.getResponseCode() < 300) {
                try (InputStream is = new BufferedInputStream(conn.getInputStream(), 16 * 1024);
                     ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[16 * 1024];
                    int n;
                    int total = 0;
                    while ((n = is.read(buf)) > 0) {
                        total += n;
                        if (total > maxBytes) return null;
                        bos.write(buf, 0, n);
                    }
                    return bos.toByteArray();
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return null;
    }

    @PluginMethod
    public void saveAudioToDevice(PluginCall call) {
        String base64Data = call.getString("base64");
        String fileName = call.getString("fileName");
        String trackId = call.getString("trackId", "");
        String coverBase64 = call.getString("coverBase64", "");
        String lyricsText = call.getString("lyricsText", "");
        String title = call.getString("title", "Unknown Title");
        String artist = call.getString("artist", "Unknown Artist");
        String album = call.getString("album", "Soundify");
        String mimeType = call.getString("mimeType", "audio/mpeg");

        if (base64Data == null || base64Data.isEmpty()) {
            call.reject("Audio data (base64) is required");
            return;
        }
        if (base64Data.contains(",")) {
            base64Data = base64Data.substring(base64Data.indexOf(",") + 1);
        }

        final String cleanB64 = base64Data;
        ioExecutor.execute(() -> {
            File tempRaw = null;
            try {
                byte[] audioBytes = Base64.decode(cleanB64, Base64.DEFAULT);
                File cacheDir = new File(getContext().getCacheDir(), "soundify_chunks");
                if (!cacheDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    cacheDir.mkdirs();
                }
                tempRaw = File.createTempFile("raw_audio_", ".tmp", cacheDir);
                try (BufferedOutputStream bos = new BufferedOutputStream(new FileOutputStream(tempRaw), 32 * 1024)) {
                    bos.write(audioBytes);
                    bos.flush();
                }
                audioBytes = null;
                JSObject ret = persistAudioFileFromSource(
                    tempRaw,
                    fileName,
                    trackId,
                    coverBase64,
                    null,
                    lyricsText,
                    title,
                    artist,
                    album,
                    mimeType,
                    0
                );
                call.resolve(ret);
            } catch (Throwable e) {
                call.reject("Failed to save audio to device storage: " + e.getMessage());
            } finally {
                if (tempRaw != null) {
                    //noinspection ResultOfMethodCallIgnored
                    tempRaw.delete();
                }
            }
        });
    }

    private static String sniffAudioMagicMime(File file) {
        if (file == null || !file.exists() || !file.isFile()) return null;
        byte[] hdr = new byte[12];
        int read = 0;
        try (FileInputStream fis = new FileInputStream(file)) {
            while (read < hdr.length) {
                int n = fis.read(hdr, read, hdr.length - read);
                if (n <= 0) break;
                read += n;
            }
        } catch (Throwable ignored) {
            return null;
        }
        if (read >= 4 && hdr[0] == 0x66 && hdr[1] == 0x4C && hdr[2] == 0x61 && hdr[3] == 0x43) {
            return "audio/flac";
        }
        if (read >= 8 && hdr[4] == 'f' && hdr[5] == 't' && hdr[6] == 'y' && hdr[7] == 'p') {
            return "audio/mp4";
        }
        if (read >= 4 && hdr[0] == 'O' && hdr[1] == 'g' && hdr[2] == 'g' && hdr[3] == 'S') {
            return "audio/ogg";
        }
        if ((read >= 3 && hdr[0] == 'I' && hdr[1] == 'D' && hdr[2] == '3')
            || (read >= 2 && (hdr[0] & 0xFF) == 0xFF && ((hdr[1] & 0xE0) == 0xE0))) {
            return "audio/mpeg";
        }
        return null;
    }

    private JSObject persistAudioFileFromSource(
        File rawSourceFile,
        String fileName,
        String trackId,
        String coverBase64,
        byte[] directCoverBytes,
        String lyricsText,
        String title,
        String artist,
        String album,
        String mimeType,
        int passedDurationSec
    ) throws Exception {
        String lowerMime = mimeType != null ? mimeType.toLowerCase(Locale.US) : "";
        if (lowerMime.contains(";")) {
            lowerMime = lowerMime.substring(0, lowerMime.indexOf(";")).trim();
        }
        if (lowerMime.isEmpty() || "application/octet-stream".equals(lowerMime) || "binary/octet-stream".equals(lowerMime)) {
            String sniffedMime = sniffAudioMagicMime(rawSourceFile);
            if (sniffedMime != null) {
                lowerMime = sniffedMime;
            } else if (lowerMime.isEmpty()) {
                lowerMime = "audio/mpeg";
            }
        }
        String audioExt = ".mp3";
        String resolvedMime = "audio/mpeg";
        if (lowerMime.contains("flac")) {
            audioExt = ".flac";
            resolvedMime = "audio/flac";
        } else if (lowerMime.equals("audio/aac") || lowerMime.equals("audio/aacp") || lowerMime.equals("audio/adts")) {
            audioExt = ".aac";
            resolvedMime = "audio/aac";
        } else if (lowerMime.contains("mp4") || lowerMime.contains("m4a") || lowerMime.contains("aac")) {
            audioExt = ".m4a";
            resolvedMime = "audio/mp4";
        } else if (lowerMime.contains("webm")) {
            audioExt = ".webm";
            resolvedMime = "audio/webm";
        } else if (lowerMime.contains("ogg") || lowerMime.contains("opus")) {
            audioExt = ".ogg";
            resolvedMime = "audio/ogg";
        }
        mimeType = resolvedMime;

        if (fileName == null || fileName.isEmpty()) {
            fileName = "Soundify_" + System.currentTimeMillis() + audioExt;
        }
        fileName = fileName.replaceAll("[\\\\/:*?\"<>|]", "_");
        fileName = fileName.replaceFirst("\\.[^.]+$", "") + audioExt;

        Context context = getContext();
        ContentResolver resolver = context.getContentResolver();

        byte[] coverBytes = directCoverBytes;
        if ((coverBytes == null || coverBytes.length == 0) && coverBase64 != null && !coverBase64.trim().isEmpty() && coverBase64.length() <= 2_800_000) {
            try {
                String cleanCoverB64 = coverBase64.contains(",")
                    ? coverBase64.substring(coverBase64.indexOf(",") + 1)
                    : coverBase64;
                coverBytes = Base64.decode(cleanCoverB64, Base64.DEFAULT);
            } catch (Throwable ignored) {
                coverBytes = null;
            }
        }
        int effectiveDurationSec = resolvePlausibleDurationSec(rawSourceFile, 0, passedDurationSec);
        if (effectiveDurationSec <= 0 || effectiveDurationSec == 210) {
            int probed = probeFileDurationSec(rawSourceFile);
            effectiveDurationSec = resolvePlausibleDurationSec(rawSourceFile, probed, passedDurationSec);
        }

        // Write ID3v2.3 tags ONLY for MP3 containers (never prepend ID3 headers to M4A/MP4/WebM/OGG)
        File cacheDir = new File(context.getCacheDir(), "soundify_chunks");
        if (!cacheDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            cacheDir.mkdirs();
        }
        boolean isMp3 = ".mp3".equals(audioExt);
        File taggedSource = File.createTempFile("tagged_", audioExt, cacheDir);
        try {
            boolean tagged = false;
            if (isMp3) {
                try {
                    tagged = Mp3Id3Tagger.writeId3v23ToFile(
                        rawSourceFile,
                        taggedSource,
                        title != null && !title.trim().isEmpty() ? title : fileName.replaceFirst("\\.[^.]+$", ""),
                        artist != null ? artist : "",
                        album != null && !album.trim().isEmpty() ? album : "Soundify",
                        coverBytes,
                        lyricsText != null ? lyricsText : ""
                    );
                } catch (Throwable ignored) {
                    tagged = false;
                }
            }
            File readyFile = (tagged && taggedSource.exists() && taggedSource.length() > 0L) ? taggedSource : rawSourceFile;

            // Always persist a permanent app-private copy + cover + lyrics + metadata
            String privateUriStr = "";
            String coverPathStr = "";
            if (trackId != null && !trackId.trim().isEmpty()) {
                try {
                    File privateDir = getPrivateOfflineDir(context);
                    String safeId = sanitizeIdForFile(trackId);
                    File privateAudioFile = new File(privateDir, safeId + audioExt);
                    if (!privateAudioFile.exists() || privateAudioFile.length() == 0L || (coverBytes != null && coverBytes.length > 0) || (lyricsText != null && !lyricsText.trim().isEmpty())) {
                        Mp3Id3Tagger.copyFileStreaming(readyFile, privateAudioFile);
                    }
                    privateUriStr = Uri.fromFile(privateAudioFile).toString();

                    if (coverBytes != null && coverBytes.length > 0) {
                        File privateCover = new File(privateDir, safeId + ".jpg");
                        try (FileOutputStream cfos = new FileOutputStream(privateCover)) {
                            cfos.write(coverBytes);
                            cfos.flush();
                        }
                        coverPathStr = Uri.fromFile(privateCover).toString();
                    }

                    if (lyricsText != null && !lyricsText.trim().isEmpty()) {
                        File privateLrc = new File(privateDir, safeId + ".lrc");
                        try (FileOutputStream lfos = new FileOutputStream(privateLrc)) {
                            lfos.write(lyricsText.getBytes(StandardCharsets.UTF_8));
                            lfos.flush();
                        }
                    }

                    File metaFile = new File(privateDir, safeId + ".meta.json");
                    JSONObject metaJson = new JSONObject();
                    metaJson.put("trackId", trackId);
                    metaJson.put("fileName", fileName);
                    metaJson.put("title", title != null ? title : "");
                    metaJson.put("artist", artist != null ? artist : "");
                    metaJson.put("sizeBytes", readyFile.length());
                    if (effectiveDurationSec > 0) {
                        metaJson.put("durationSec", effectiveDurationSec);
                    }
                    try (FileOutputStream mfos = new FileOutputStream(metaFile)) {
                        mfos.write(metaJson.toString().getBytes(StandardCharsets.UTF_8));
                        mfos.flush();
                    }
                } catch (Exception ignored) {}
            }

            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    Uri collection = MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                    File publicFile = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
                        "Soundify" + File.separator + fileName
                    );

                    boolean alreadySaved = false;
                    Uri existingPublicUri = null;
                    try (Cursor cursor = resolver.query(
                        collection,
                        new String[]{MediaStore.Audio.Media._ID, MediaStore.Audio.Media.SIZE},
                        MediaStore.Audio.Media.DISPLAY_NAME + " = ? AND " + MediaStore.Audio.Media.RELATIVE_PATH + " LIKE ?",
                        new String[]{fileName, "%Soundify%"},
                        null
                    )) {
                        if (cursor != null && cursor.moveToFirst()) {
                            long id = cursor.getLong(0);
                            int sizeCol = cursor.getColumnIndex(MediaStore.Audio.Media.SIZE);
                            long existingSize = sizeCol >= 0 ? cursor.getLong(sizeCol) : 1L;
                            if (existingSize > 0) {
                                alreadySaved = true;
                                existingPublicUri = ContentUris.withAppendedId(collection, id);
                            }
                        }
                    } catch (Exception ignored) {}

                    if (alreadySaved) {
                        JSObject ret = new JSObject();
                        ret.put("success", true);
                        ret.put("alreadyExists", true);
                        if (existingPublicUri != null) {
                            ret.put("uri", existingPublicUri.toString());
                        }
                        if (!privateUriStr.isEmpty()) ret.put("privateUri", privateUriStr);
                        if (!coverPathStr.isEmpty()) ret.put("coverPath", coverPathStr);
                        ret.put("path", publicFile.getAbsolutePath());
                        return ret;
                    }

                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Audio.Media.DISPLAY_NAME, fileName);
                    values.put(MediaStore.Audio.Media.TITLE, title);
                    values.put(MediaStore.Audio.Media.ARTIST, artist);
                    values.put(MediaStore.Audio.Media.ALBUM, album);
                    values.put(MediaStore.Audio.Media.MIME_TYPE, mimeType);
                    values.put(MediaStore.Audio.Media.RELATIVE_PATH, Environment.DIRECTORY_MUSIC + "/Soundify");
                    values.put(MediaStore.Audio.Media.IS_PENDING, 1);

                    Uri itemUri = resolver.insert(collection, values);
                    if (itemUri == null) {
                        if (!privateUriStr.isEmpty()) {
                            JSObject fallbackRet = new JSObject();
                            fallbackRet.put("success", true);
                            fallbackRet.put("alreadyExists", false);
                            fallbackRet.put("uri", privateUriStr);
                            fallbackRet.put("privateUri", privateUriStr);
                            if (!coverPathStr.isEmpty()) fallbackRet.put("coverPath", coverPathStr);
                            fallbackRet.put("path", privateUriStr);
                            return fallbackRet;
                        }
                        throw new Exception("Failed to create MediaStore audio entry");
                    }

                    try (InputStream is = new BufferedInputStream(new FileInputStream(readyFile), 32 * 1024);
                         OutputStream os = resolver.openOutputStream(itemUri)) {
                        if (os == null) {
                            throw new Exception("Failed to open output stream for MediaStore entry");
                        }
                        byte[] buf = new byte[32 * 1024];
                        int n;
                        while ((n = is.read(buf)) > 0) {
                            os.write(buf, 0, n);
                        }
                        os.flush();
                    }

                    values.clear();
                    values.put(MediaStore.Audio.Media.IS_PENDING, 0);
                    resolver.update(itemUri, values, null, null);

                    MediaScannerConnection.scanFile(
                        context,
                        new String[]{publicFile.getAbsolutePath()},
                        new String[]{mimeType},
                        null
                    );

                    JSObject ret = new JSObject();
                    ret.put("success", true);
                    ret.put("alreadyExists", false);
                    ret.put("uri", itemUri.toString());
                    if (!privateUriStr.isEmpty()) ret.put("privateUri", privateUriStr);
                    if (!coverPathStr.isEmpty()) ret.put("coverPath", coverPathStr);
                    ret.put("path", publicFile.getAbsolutePath());
                    return ret;
                } else {
                    File musicDir = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
                        "Soundify"
                    );
                    if (!musicDir.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        musicDir.mkdirs();
                    }
                    File outFile = new File(musicDir, fileName);
                    boolean already = outFile.exists() && outFile.length() > 0;
                    if (!already) {
                        Mp3Id3Tagger.copyFileStreaming(readyFile, outFile);
                    }

                    MediaScannerConnection.scanFile(
                        context,
                        new String[]{outFile.getAbsolutePath()},
                        new String[]{mimeType},
                        null
                    );

                    JSObject ret = new JSObject();
                    ret.put("success", true);
                    ret.put("alreadyExists", already);
                    ret.put("uri", Uri.fromFile(outFile).toString());
                    if (!privateUriStr.isEmpty()) ret.put("privateUri", privateUriStr);
                    if (!coverPathStr.isEmpty()) ret.put("coverPath", coverPathStr);
                    ret.put("path", outFile.getAbsolutePath());
                    return ret;
                }
            } catch (Exception e) {
                if (!privateUriStr.isEmpty()) {
                    JSObject fallbackRet = new JSObject();
                    fallbackRet.put("success", true);
                    fallbackRet.put("alreadyExists", false);
                    fallbackRet.put("uri", privateUriStr);
                    fallbackRet.put("privateUri", privateUriStr);
                    if (!coverPathStr.isEmpty()) fallbackRet.put("coverPath", coverPathStr);
                    fallbackRet.put("path", privateUriStr);
                    return fallbackRet;
                }
                throw e;
            }
        } finally {
            //noinspection ResultOfMethodCallIgnored
            taggedSource.delete();
        }
    }

    @PluginMethod
    public void listDeviceSoundifyAudio(PluginCall call) {
        JSArray filesArray = new JSArray();
        List<JSObject> collectedItems = new ArrayList<>();
        Set<String> seenFileNames = new HashSet<>();
        Set<String> seenTrackIds = new HashSet<>();
        Context context = getContext();

        // 1. Scan permanent app-private soundify_offline directory first (highest priority, zero permission issues)
        try {
            File privateDir = getPrivateOfflineDir(context);
            File[] children = privateDir.listFiles();
            if (children != null) {
                for (File f : children) {
                    if (!f.isFile() || !isSupportedAudioFileName(f.getName()) || f.length() <= 1024L) {
                        continue;
                    }
                    String baseName = f.getName().replaceFirst("\\.[^.]+$", "");
                    File metaFile = new File(privateDir, baseName + ".meta.json");
                    File coverFile = new File(privateDir, baseName + ".jpg");

                    String trackId = baseName.matches("^\\d{6,}$") ? ("ext-soundcloud-" + baseName) : baseName;
                    String fileName = f.getName();
                    String title = baseName;
                    String artist = "";
                    int durationSec = 0;

                    byte[] metaBytes = readAllBytesLimited(metaFile, 64 * 1024);
                    if (metaBytes != null) {
                        try {
                            JSONObject meta = new JSONObject(new String(metaBytes, StandardCharsets.UTF_8));
                            if (meta.has("trackId") && !meta.optString("trackId").isEmpty()) {
                                trackId = meta.optString("trackId");
                            }
                            if (meta.has("fileName") && !meta.optString("fileName").isEmpty()) {
                                fileName = meta.optString("fileName");
                            }
                            if (meta.has("title") && !meta.optString("title").isEmpty()) {
                                title = meta.optString("title");
                            }
                            if (meta.has("artist") && !meta.optString("artist").isEmpty()) {
                                artist = meta.optString("artist");
                            }
                            if (meta.has("durationSec") && meta.optInt("durationSec", 0) > 0) {
                                int metaDur = meta.optInt("durationSec", 0);
                                if (f.length() > 400_000L && metaDur <= 20) {
                                    durationSec = (int) Math.max(60L, Math.round(f.length() / 16000.0));
                                } else {
                                    durationSec = metaDur;
                                }
                            }
                        } catch (Exception ignored) {}
                    }

                    JSObject item = new JSObject();
                    item.put("uri", Uri.fromFile(f).toString());
                    item.put("trackId", trackId);
                    item.put("fileName", fileName);
                    item.put("title", title);
                    item.put("artist", artist);
                    if (durationSec > 0) {
                        item.put("durationSec", durationSec);
                    }
                    item.put("sizeBytes", f.length());
                    item.put("modifiedAtMs", f.lastModified());
                    item.put("source", "private");
                    if (coverFile.exists() && coverFile.length() > 0L) {
                        item.put("coverUri", Uri.fromFile(coverFile).toString());
                    }
                    collectedItems.add(item);
                    seenFileNames.add(fileName.toLowerCase(Locale.US));
                    seenTrackIds.add(trackId);
                }
            }
        } catch (Exception ignored) {}

        // 2. Scan public MediaStore Music/Soundify directory (includes songs from earlier installs!)
        try {
            ContentResolver resolver = context.getContentResolver();
            Uri collection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
                : MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;

            String selection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? MediaStore.Audio.Media.RELATIVE_PATH + " LIKE ? AND " + MediaStore.Audio.Media.SIZE + " > 1024"
                : MediaStore.Audio.Media.DATA + " LIKE ? AND " + MediaStore.Audio.Media.SIZE + " > 1024";
            String[] selectionArgs = new String[]{
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? "%Soundify%" : "%/Soundify/%"
            };
            String[] projection = new String[]{
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.DISPLAY_NAME,
                MediaStore.Audio.Media.TITLE,
                MediaStore.Audio.Media.ARTIST,
                MediaStore.Audio.Media.DURATION,
                MediaStore.Audio.Media.SIZE,
                MediaStore.Audio.Media.DATE_MODIFIED,
                MediaStore.Audio.Media.DATE_ADDED
            };
            String sortOrder = MediaStore.Audio.Media.DATE_MODIFIED + " DESC, "
                + MediaStore.Audio.Media.DATE_ADDED + " DESC, "
                + MediaStore.Audio.Media._ID + " DESC";

            try (Cursor cursor = resolver.query(collection, projection, selection, selectionArgs, sortOrder)) {
                if (cursor != null) {
                    while (cursor.moveToNext()) {
                        long id = cursor.getLong(0);
                        String displayName = cursor.getString(1);
                        String title = cursor.getString(2);
                        String artist = cursor.getString(3);
                        long durationMs = cursor.getLong(4);
                        long sizeBytes = cursor.getLong(5);
                        long dateModifiedSec = cursor.getLong(6);
                        long dateAddedSec = cursor.getLong(7);
                        long modifiedAtMs = Math.max(dateModifiedSec * 1000L, dateAddedSec * 1000L);

                        if (displayName == null || !isSupportedAudioFileName(displayName)) {
                            continue;
                        }
                        if (seenFileNames.contains(displayName.toLowerCase(Locale.US))) {
                            continue;
                        }

                        Uri contentUri = ContentUris.withAppendedId(collection, id);
                        JSObject item = new JSObject();
                        item.put("uri", contentUri.toString());
                        item.put("fileName", displayName);
                        item.put("title", title != null ? title : "");
                        item.put("artist", (artist != null && !"<unknown>".equalsIgnoreCase(artist)) ? artist : "");
                        if (durationMs > 0L) {
                            item.put("durationSec", Math.round(durationMs / 1000.0));
                        }
                        item.put("sizeBytes", sizeBytes);
                        item.put("modifiedAtMs", modifiedAtMs);
                        item.put("source", "mediastore");
                        collectedItems.add(item);
                        seenFileNames.add(displayName.toLowerCase(Locale.US));
                    }
                }
            }
        } catch (Exception ignored) {}

        // 3. Direct filesystem fallback for Music/Soundify if accessible directly
        try {
            File musicSoundifyDir = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
                "Soundify"
            );
            if (musicSoundifyDir.exists() && musicSoundifyDir.isDirectory()) {
                File[] publicFiles = musicSoundifyDir.listFiles();
                if (publicFiles != null) {
                    for (File pf : publicFiles) {
                        if (!pf.isFile() || !isSupportedAudioFileName(pf.getName()) || pf.length() <= 1024L) {
                            continue;
                        }
                        String key = pf.getName().toLowerCase(Locale.US);
                        if (seenFileNames.contains(key)) continue;
                        seenFileNames.add(key);

                        JSObject item = new JSObject();
                        item.put("uri", Uri.fromFile(pf).toString());
                        item.put("fileName", pf.getName());
                        item.put("title", "");
                        item.put("artist", "");
                        item.put("sizeBytes", pf.length());
                        item.put("modifiedAtMs", pf.lastModified());
                        item.put("source", "filesystem");
                        collectedItems.add(item);
                    }
                }
            }
        } catch (Exception ignored) {}

        // Always return newest-first so reinstalled downloads keep their chronological order
        collectedItems.sort((a, b) -> Long.compare(b.optLong("modifiedAtMs", 0L), a.optLong("modifiedAtMs", 0L)));
        for (JSObject item : collectedItems) {
            filesArray.put(item);
        }

        JSObject ret = new JSObject();
        ret.put("files", filesArray);
        call.resolve(ret);
    }

    @PluginMethod
    public void getLocalCoverDataUrl(PluginCall call) {
        final String trackId = call.getString("trackId", "");
        final String audioUri = call.getString("audioUri", "");
        final String coverUri = call.getString("coverUri", "");
        final Context context = getContext();

        ioExecutor.execute(() -> {
            try {
                if (trackId != null && !trackId.trim().isEmpty()) {
                    File coverFile = new File(getPrivateOfflineDir(context), sanitizeIdForFile(trackId) + ".jpg");
                    byte[] coverBytes = readAllBytesLimited(coverFile, 2 * 1024 * 1024);
                    if (coverBytes != null && coverBytes.length > 0) {
                        JSObject ret = new JSObject();
                        ret.put("dataUrl", "data:image/jpeg;base64," + Base64.encodeToString(coverBytes, Base64.NO_WRAP));
                        call.resolve(ret);
                        return;
                    }
                }

                if (audioUri != null && !audioUri.trim().isEmpty()) {
                    MediaMetadataRetriever retriever = new MediaMetadataRetriever();
                    try {
                        boolean sourceSet = false;
                        if (audioUri.startsWith("content://")) {
                            try {
                                retriever.setDataSource(context, Uri.parse(audioUri));
                                sourceSet = true;
                            } catch (Throwable ignored) {
                                try (ParcelFileDescriptor pfd = context.getContentResolver().openFileDescriptor(Uri.parse(audioUri), "r")) {
                                    if (pfd != null) {
                                        retriever.setDataSource(pfd.getFileDescriptor());
                                        sourceSet = true;
                                    }
                                } catch (Throwable ignoredInner) {}
                            }
                        } else if (audioUri.startsWith("file://")) {
                            retriever.setDataSource(Uri.parse(audioUri).getPath());
                            sourceSet = true;
                        } else {
                            retriever.setDataSource(audioUri);
                            sourceSet = true;
                        }
                        if (sourceSet) {
                            byte[] art = retriever.getEmbeddedPicture();
                            if (art != null && art.length > 0 && art.length <= 2 * 1024 * 1024) {
                                JSObject ret = new JSObject();
                                ret.put("dataUrl", "data:image/jpeg;base64," + Base64.encodeToString(art, Base64.NO_WRAP));
                                call.resolve(ret);
                                return;
                            }
                        }
                    } catch (Throwable ignored) {
                    } finally {
                        try {
                            retriever.release();
                        } catch (Exception ignored) {}
                    }

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && audioUri.startsWith("content://")) {
                        try {
                            Bitmap thumb = context.getContentResolver().loadThumbnail(
                                Uri.parse(audioUri),
                                new Size(512, 512),
                                null
                            );
                            if (thumb != null) {
                                try {
                                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                                    thumb.compress(Bitmap.CompressFormat.JPEG, 88, bos);
                                    byte[] thumbBytes = bos.toByteArray();
                                    if (thumbBytes.length > 0 && thumbBytes.length <= 2 * 1024 * 1024) {
                                        JSObject ret = new JSObject();
                                        ret.put("dataUrl", "data:image/jpeg;base64," + Base64.encodeToString(thumbBytes, Base64.NO_WRAP));
                                        call.resolve(ret);
                                        return;
                                    }
                                } finally {
                                    thumb.recycle();
                                }
                            }
                        } catch (Throwable ignored) {}
                    }
                }

                // Fallback: read directly from MediaStore albumArtUri (content://) when retriever/loadThumbnail miss
                if (coverUri != null && coverUri.startsWith("content://")) {
                    try (InputStream cis = context.getContentResolver().openInputStream(Uri.parse(coverUri))) {
                        if (cis != null) {
                            ByteArrayOutputStream bos = new ByteArrayOutputStream();
                            byte[] buf = new byte[8192];
                            int read;
                            int total = 0;
                            boolean overflow = false;
                            while ((read = cis.read(buf)) != -1) {
                                total += read;
                                if (total > 2 * 1024 * 1024) {
                                    overflow = true;
                                    break;
                                }
                                bos.write(buf, 0, read);
                            }
                            if (!overflow && total > 0) {
                                byte[] bytes = bos.toByteArray();
                                String mime = context.getContentResolver().getType(Uri.parse(coverUri));
                                if (mime == null || !mime.startsWith("image/")) {
                                    mime = "image/jpeg";
                                }
                                JSObject ret = new JSObject();
                                ret.put("dataUrl", "data:" + mime + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP));
                                call.resolve(ret);
                                return;
                            }
                        }
                    } catch (Throwable ignored) {}
                }
            } catch (Exception ignored) {}

            JSObject empty = new JSObject();
            empty.put("dataUrl", JSONObject.NULL);
            call.resolve(empty);
        });
    }

    @PluginMethod
    public void saveLocalCover(PluginCall call) {
        String trackId = call.getString("trackId", "");
        String coverBase64 = call.getString("coverBase64", "");
        if (trackId == null || trackId.trim().isEmpty() || coverBase64 == null || coverBase64.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("success", false);
            call.resolve(ret);
            return;
        }
        try {
            String cleanB64 = coverBase64.contains(",")
                ? coverBase64.substring(coverBase64.indexOf(",") + 1)
                : coverBase64;
            byte[] coverBytes = Base64.decode(cleanB64, Base64.DEFAULT);
            if (coverBytes == null || coverBytes.length == 0 || coverBytes.length > 2 * 1024 * 1024) {
                JSObject ret = new JSObject();
                ret.put("success", false);
                call.resolve(ret);
                return;
            }
            File privateDir = getPrivateOfflineDir(getContext());
            String safeId = sanitizeIdForFile(trackId);
            File privateCover = new File(privateDir, safeId + ".jpg");
            try (FileOutputStream cfos = new FileOutputStream(privateCover)) {
                cfos.write(coverBytes);
                cfos.flush();
            }
            JSObject ret = new JSObject();
            ret.put("success", true);
            ret.put("coverUri", Uri.fromFile(privateCover).toString());
            call.resolve(ret);
        } catch (Exception ignored) {
            JSObject ret = new JSObject();
            ret.put("success", false);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void saveLocalLyrics(PluginCall call) {
        String trackId = call.getString("trackId", "");
        String lyricsJson = call.getString("lyricsJson", "");
        if (trackId == null || trackId.trim().isEmpty() || lyricsJson == null || lyricsJson.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("success", false);
            call.resolve(ret);
            return;
        }
        try {
            File privateDir = getPrivateOfflineDir(getContext());
            String safeId = sanitizeIdForFile(trackId);
            File lrcFile = new File(privateDir, safeId + ".lrc.json");
            try (FileOutputStream fos = new FileOutputStream(lrcFile)) {
                fos.write(lyricsJson.getBytes(StandardCharsets.UTF_8));
                fos.flush();
            }
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
        } catch (Exception ignored) {
            JSObject ret = new JSObject();
            ret.put("success", false);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void getLocalLyrics(PluginCall call) {
        String trackId = call.getString("trackId", "");
        JSObject ret = new JSObject();
        try {
            if (trackId != null && !trackId.trim().isEmpty()) {
                File lrcFile = new File(getPrivateOfflineDir(getContext()), sanitizeIdForFile(trackId) + ".lrc.json");
                byte[] bytes = readAllBytesLimited(lrcFile, 512 * 1024);
                if (bytes != null && bytes.length > 0) {
                    ret.put("lyricsJson", new String(bytes, StandardCharsets.UTF_8));
                    call.resolve(ret);
                    return;
                }
            }
        } catch (Exception ignored) {}
        ret.put("lyricsJson", JSONObject.NULL);
        call.resolve(ret);
    }

    /**
     * Re-writes ID3v2.3 metadata (TIT2, TPE1, TALB, APIC cover, USLT lyrics) directly into
     * both the app-private offline MP3 and the public Music/Soundify MediaStore MP3 file so
     * cover artwork and synced/plain lyrics stay permanently inside the audio file itself.
     */
    @PluginMethod
    public void embedTagsIntoAudioFile(PluginCall call) {
        final String trackId = call.getString("trackId", "");
        final String publicUriStr = call.getString("publicUri", "");
        final String privateUriStr = call.getString("privateUri", "");
        final String fileName = call.getString("fileName", "");
        final String title = call.getString("title", "");
        final String artist = call.getString("artist", "");
        final String album = call.getString("album", "Soundify");
        final String coverBase64 = call.getString("coverBase64", "");
        final String lyricsText = call.getString("lyricsText", "");
        final Context context = getContext();

        ioExecutor.execute(() -> {
            JSObject ret = new JSObject();
            try {
                byte[] coverBytes = null;
                if (coverBase64 != null && !coverBase64.trim().isEmpty() && coverBase64.length() <= 3_000_000) {
                    String cleanB64 = coverBase64.contains(",")
                        ? coverBase64.substring(coverBase64.indexOf(",") + 1)
                        : coverBase64;
                    try {
                        coverBytes = Base64.decode(cleanB64, Base64.DEFAULT);
                    } catch (Throwable ignored) {
                        coverBytes = null;
                    }
                }
                if ((coverBytes == null || coverBytes.length == 0) && trackId != null && !trackId.trim().isEmpty()) {
                    File privateCover = new File(getPrivateOfflineDir(context), sanitizeIdForFile(trackId) + ".jpg");
                    coverBytes = readAllBytesLimited(privateCover, 2 * 1024 * 1024);
                }

                String safeLyrics = lyricsText != null ? lyricsText.trim() : "";
                if ((coverBytes == null || coverBytes.length <= 16) && safeLyrics.isEmpty()) {
                    ret.put("success", false);
                    call.resolve(ret);
                    return;
                }

                File cacheDir = new File(context.getCacheDir(), "soundify_chunks");
                if (!cacheDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    cacheDir.mkdirs();
                }

                boolean updatedAny = false;
                List<String> scanPaths = new ArrayList<>();

                // 1. Update private offline MP3 copy if present
                File privateTarget = null;
                if (privateUriStr != null && privateUriStr.startsWith("file://")) {
                    String p = Uri.parse(privateUriStr).getPath();
                    if (p != null) {
                        File f = new File(p);
                        if (f.exists() && f.isFile() && f.getName().toLowerCase(Locale.US).endsWith(".mp3")) {
                            privateTarget = f;
                        }
                    }
                }
                if (privateTarget == null && trackId != null && !trackId.trim().isEmpty()) {
                    File candidate = new File(getPrivateOfflineDir(context), sanitizeIdForFile(trackId) + ".mp3");
                    if (candidate.exists() && candidate.isFile()) privateTarget = candidate;
                }
                if (privateTarget != null && Mp3Id3Tagger.isLikelyMp3OrTaggable(privateTarget)) {
                    File tmpOut = File.createTempFile("retag_priv_", ".mp3", cacheDir);
                    try {
                        if (Mp3Id3Tagger.writeId3v23ToFile(privateTarget, tmpOut, title, artist, album, coverBytes, safeLyrics)
                            && tmpOut.exists() && tmpOut.length() > 16L) {
                            if (tmpOut.renameTo(privateTarget) || Mp3Id3Tagger.copyFileStreaming(tmpOut, privateTarget)) {
                                updatedAny = true;
                            }
                        }
                    } finally {
                        //noinspection ResultOfMethodCallIgnored
                        tmpOut.delete();
                    }
                }

                // 2. Update public Music/Soundify MP3 (via MediaStore content:// or direct file)
                Uri publicUri = null;
                if (publicUriStr != null && publicUriStr.startsWith("content://")) {
                    publicUri = Uri.parse(publicUriStr);
                }
                if (publicUri == null && fileName != null && !fileName.trim().isEmpty() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    try {
                        String safeName = fileName.replaceAll("[\\\\/:*?\"<>|]", "_");
                        Uri collection = MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                        try (Cursor cursor = context.getContentResolver().query(
                            collection,
                            new String[]{MediaStore.Audio.Media._ID},
                            MediaStore.Audio.Media.DISPLAY_NAME + " = ? AND " + MediaStore.Audio.Media.RELATIVE_PATH + " LIKE ?",
                            new String[]{safeName, "%Soundify%"},
                            null
                        )) {
                            if (cursor != null && cursor.moveToFirst()) {
                                publicUri = ContentUris.withAppendedId(collection, cursor.getLong(0));
                            }
                        }
                    } catch (Throwable ignored) {}
                }

                if (publicUri != null) {
                    File tmpSrc = File.createTempFile("retag_pub_in_", ".mp3", cacheDir);
                    File tmpOut = File.createTempFile("retag_pub_out_", ".mp3", cacheDir);
                    try {
                        boolean copiedIn = false;
                        try (InputStream is = context.getContentResolver().openInputStream(publicUri);
                             OutputStream os = new BufferedOutputStream(new FileOutputStream(tmpSrc), 32 * 1024)) {
                            if (is != null) {
                                byte[] buf = new byte[32 * 1024];
                                int n;
                                while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
                                os.flush();
                                copiedIn = tmpSrc.length() > 16L;
                            }
                        }
                        if (copiedIn && Mp3Id3Tagger.isLikelyMp3OrTaggable(tmpSrc)) {
                            if (Mp3Id3Tagger.writeId3v23ToFile(tmpSrc, tmpOut, title, artist, album, coverBytes, safeLyrics)
                                && tmpOut.exists() && tmpOut.length() > 16L) {
                                try (InputStream is = new BufferedInputStream(new FileInputStream(tmpOut), 32 * 1024);
                                     OutputStream os = context.getContentResolver().openOutputStream(publicUri, "wt")) {
                                    if (os != null) {
                                        byte[] buf = new byte[32 * 1024];
                                        int n;
                                        while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
                                        os.flush();
                                        updatedAny = true;
                                    }
                                }
                            }
                        }
                    } catch (Throwable ignored) {
                    } finally {
                        //noinspection ResultOfMethodCallIgnored
                        tmpSrc.delete();
                        //noinspection ResultOfMethodCallIgnored
                        tmpOut.delete();
                    }
                    if (fileName != null && !fileName.trim().isEmpty()) {
                        File pubFile = new File(
                            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
                            "Soundify" + File.separator + fileName.replaceAll("[\\\\/:*?\"<>|]", "_")
                        );
                        scanPaths.add(pubFile.getAbsolutePath());
                    }
                } else if (fileName != null && !fileName.trim().isEmpty()) {
                    File pubFile = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
                        "Soundify" + File.separator + fileName.replaceAll("[\\\\/:*?\"<>|]", "_")
                    );
                    if (pubFile.exists() && pubFile.isFile() && Mp3Id3Tagger.isLikelyMp3OrTaggable(pubFile)) {
                        File tmpOut = File.createTempFile("retag_dir_", ".mp3", cacheDir);
                        try {
                            if (Mp3Id3Tagger.writeId3v23ToFile(pubFile, tmpOut, title, artist, album, coverBytes, safeLyrics)
                                && tmpOut.exists() && tmpOut.length() > 16L) {
                                if (tmpOut.renameTo(pubFile) || Mp3Id3Tagger.copyFileStreaming(tmpOut, pubFile)) {
                                    updatedAny = true;
                                    scanPaths.add(pubFile.getAbsolutePath());
                                }
                            }
                        } finally {
                            //noinspection ResultOfMethodCallIgnored
                            tmpOut.delete();
                        }
                    }
                }

                if (!scanPaths.isEmpty()) {
                    try {
                        MediaScannerConnection.scanFile(
                            context,
                            scanPaths.toArray(new String[0]),
                            new String[]{"audio/mpeg"},
                            null
                        );
                    } catch (Throwable ignored) {}
                }

                ret.put("success", updatedAny);
                call.resolve(ret);
            } catch (Throwable e) {
                ret.put("success", false);
                call.resolve(ret);
            }
        });
    }

    /**
     * Reads embedded ID3v2 USLT/ULT lyrics directly from a local content:// or file:// MP3 stream
     * without loading the audio payload into memory.
     */
    @PluginMethod
    public void getEmbeddedLyricsFromAudio(PluginCall call) {
        final String audioUri = call.getString("audioUri", "");
        final Context context = getContext();
        ioExecutor.execute(() -> {
            JSObject ret = new JSObject();
            String found = null;
            if (audioUri != null && !audioUri.trim().isEmpty()) {
                InputStream is = null;
                try {
                    if (audioUri.startsWith("content://")) {
                        is = context.getContentResolver().openInputStream(Uri.parse(audioUri));
                    } else if (audioUri.startsWith("file://")) {
                        String p = Uri.parse(audioUri).getPath();
                        if (p != null) is = new FileInputStream(p);
                    } else {
                        File f = new File(audioUri);
                        if (f.exists() && f.isFile()) is = new FileInputStream(f);
                    }
                    if (is != null) {
                        found = parseEmbeddedId3Lyrics(new BufferedInputStream(is, 32 * 1024));
                    }
                } catch (Throwable ignored) {
                } finally {
                    if (is != null) {
                        try { is.close(); } catch (Throwable ignored) {}
                    }
                }
            }
            if (found != null && !found.trim().isEmpty()) {
                ret.put("lyricsText", found.trim());
            } else {
                ret.put("lyricsText", JSONObject.NULL);
            }
            call.resolve(ret);
        });
    }

    private static byte[] readExactBytes(InputStream is, int count) throws IOException {
        byte[] buf = new byte[count];
        int off = 0;
        while (off < count) {
            int n = is.read(buf, off, count - off);
            if (n <= 0) return null;
            off += n;
        }
        return buf;
    }

    private static String decodeId3Text(byte encoding, byte[] data, int start, int end) {
        if (start >= end) return "";
        int len = end - start;
        try {
            if (encoding == 0x00) {
                return new String(data, start, len, StandardCharsets.ISO_8859_1);
            } else if (encoding == 0x01) {
                if (len >= 2) {
                    int b0 = data[start] & 0xFF;
                    int b1 = data[start + 1] & 0xFF;
                    if (b0 == 0xFF && b1 == 0xFE) {
                        return new String(data, start + 2, len - 2, StandardCharsets.UTF_16LE);
                    }
                    if (b0 == 0xFE && b1 == 0xFF) {
                        return new String(data, start + 2, len - 2, StandardCharsets.UTF_16BE);
                    }
                }
                return new String(data, start, len, StandardCharsets.UTF_16LE);
            } else if (encoding == 0x02) {
                return new String(data, start, len, StandardCharsets.UTF_16BE);
            } else {
                return new String(data, start, len, StandardCharsets.UTF_8);
            }
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static String parseEmbeddedId3Lyrics(InputStream is) throws IOException {
        byte[] hdr = readExactBytes(is, 10);
        if (hdr == null || hdr[0] != 'I' || hdr[1] != 'D' || hdr[2] != '3') return null;
        int versionMajor = hdr[3] & 0xFF;
        int tagSize = ((hdr[6] & 0x7F) << 21) | ((hdr[7] & 0x7F) << 14) | ((hdr[8] & 0x7F) << 7) | (hdr[9] & 0x7F);
        if (tagSize <= 0 || tagSize > 16 * 1024 * 1024) return null;

        byte[] tag = readExactBytes(is, tagSize);
        if (tag == null) return null;

        int pos = 0;
        if ((hdr[5] & 0x40) != 0 && tag.length >= 4) {
            int extSize = versionMajor == 4
                ? ((tag[0] & 0x7F) << 21) | ((tag[1] & 0x7F) << 14) | ((tag[2] & 0x7F) << 7) | (tag[3] & 0x7F)
                : ((tag[0] & 0xFF) << 24) | ((tag[1] & 0xFF) << 16) | ((tag[2] & 0xFF) << 8) | (tag[3] & 0xFF);
            if (extSize > 0 && extSize < tag.length) {
                pos = extSize + (versionMajor == 4 ? 0 : 4);
            }
        }

        int frameHeaderLen = versionMajor == 2 ? 6 : 10;
        while (pos + frameHeaderLen <= tag.length) {
            if (tag[pos] == 0) break;
            String frameId;
            int frameSize;
            if (versionMajor == 2) {
                frameId = new String(tag, pos, 3, StandardCharsets.US_ASCII);
                frameSize = ((tag[pos + 3] & 0xFF) << 16) | ((tag[pos + 4] & 0xFF) << 8) | (tag[pos + 5] & 0xFF);
            } else {
                frameId = new String(tag, pos, 4, StandardCharsets.US_ASCII);
                if (versionMajor == 4) {
                    frameSize = ((tag[pos + 4] & 0x7F) << 21) | ((tag[pos + 5] & 0x7F) << 14) | ((tag[pos + 6] & 0x7F) << 7) | (tag[pos + 7] & 0x7F);
                } else {
                    frameSize = ((tag[pos + 4] & 0xFF) << 24) | ((tag[pos + 5] & 0xFF) << 16) | ((tag[pos + 6] & 0xFF) << 8) | (tag[pos + 7] & 0xFF);
                }
            }
            pos += frameHeaderLen;
            if (frameSize <= 0 || pos + frameSize > tag.length) break;

            if ("USLT".equals(frameId) || "ULT".equals(frameId)) {
                if (frameSize > 4) {
                    byte encoding = tag[pos];
                    int descStart = pos + 4; // skip encoding(1) + language(3)
                    int frameEnd = pos + frameSize;
                    int textStart = descStart;
                    if (encoding == 0x01 || encoding == 0x02) {
                        while (textStart + 1 < frameEnd) {
                            if (tag[textStart] == 0 && tag[textStart + 1] == 0) {
                                textStart += 2;
                                break;
                            }
                            textStart += 2;
                        }
                    } else {
                        while (textStart < frameEnd) {
                            if (tag[textStart] == 0) {
                                textStart += 1;
                                break;
                            }
                            textStart++;
                        }
                    }
                    if (textStart < frameEnd) {
                        String decoded = decodeId3Text(encoding, tag, textStart, frameEnd).replace("\u0000", "").trim();
                        if (!decoded.isEmpty()) return decoded;
                    }
                }
            }
            pos += frameSize;
        }
        return null;
    }

    private static String normalizeMatchToken(String input) {
        if (input == null) return "";
        return input.toLowerCase(Locale.US)
            .replace('\u064A', '\u06CC')
            .replace('\u0643', '\u06A9')
            .replaceAll("[\\\\/:*?\"<>|_\\-\\.]+", " ")
            .replaceAll("\\s+", " ")
            .trim();
    }

    private static String sanitizeFilePart(String input) {
        if (input == null) return "";
        return input.trim().replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    private static void deletePrivateBaseFiles(File dir, String baseName) {
        if (dir == null || baseName == null || baseName.trim().isEmpty()) return;
        for (String ext : SUPPORTED_AUDIO_EXTS) {
            File af = new File(dir, baseName + ext);
            if (af.exists()) {
                //noinspection ResultOfMethodCallIgnored
                af.delete();
            }
        }
        for (String sideExt : new String[]{".jpg", ".meta.json", ".lrc.json"}) {
            File sf = new File(dir, baseName + sideExt);
            if (sf.exists()) {
                //noinspection ResultOfMethodCallIgnored
                sf.delete();
            }
        }
    }

    private static boolean deleteFileUriIfMatched(String uriStr) {
        if (uriStr == null || !uriStr.startsWith("file://")) return false;
        try {
            String path = Uri.parse(uriStr).getPath();
            if (path != null && !path.isEmpty()) {
                File f = new File(path);
                if (f.exists() && f.isFile()) {
                    return f.delete();
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    private boolean tryDeleteContentUri(ContentResolver resolver, Uri contentUri, List<Uri> consentUris) {
        if (resolver == null || contentUri == null) return false;
        try {
            int deleted = resolver.delete(contentUri, null, null);
            return deleted > 0;
        } catch (SecurityException secEx) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                consentUris.add(contentUri);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && secEx instanceof RecoverableSecurityException) {
                consentUris.add(contentUri);
            }
            return false;
        } catch (Exception ignored) {
            return false;
        }
    }

    private void launchConsentDeleteIfNeeded(PluginCall call, List<Uri> consentUris) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            !consentUris.isEmpty() &&
            deleteRequestLauncher != null
        ) {
            try {
                PendingIntent pi = MediaStore.createDeleteRequest(getContext().getContentResolver(), consentUris);
                if (pendingDeleteCall != null) {
                    JSObject fallback = new JSObject();
                    fallback.put("success", false);
                    pendingDeleteCall.resolve(fallback);
                }
                pendingDeleteCall = call;
                deleteRequestLauncher.launch(new IntentSenderRequest.Builder(pi.getIntentSender()).build());
                return;
            } catch (Exception ignored) {
                pendingDeleteCall = null;
            }
        }
        JSObject ret = new JSObject();
        ret.put("success", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void deleteOfflineFiles(PluginCall call) {
        String trackId = call.getString("trackId", "");
        String audioUri = call.getString("audioUri", "");
        String fileName = call.getString("fileName", "");
        String title = call.getString("title", "");
        String artist = call.getString("artist", "");
        JSArray extraIdsArr = call.getArray("extraTrackIds");

        Set<String> targetTrackIds = new HashSet<>();
        if (trackId != null && !trackId.trim().isEmpty()) {
            targetTrackIds.add(trackId.trim());
        }
        if (extraIdsArr != null) {
            for (int i = 0; i < extraIdsArr.length(); i++) {
                String eid = extraIdsArr.optString(i, "").trim();
                if (!eid.isEmpty()) {
                    targetTrackIds.add(eid);
                }
            }
        }

        Set<String> targetFileNamesLower = new HashSet<>();
        if (fileName != null && !fileName.trim().isEmpty()) {
            targetFileNamesLower.add(fileName.trim().toLowerCase(Locale.US));
        }
        if (title != null && !title.trim().isEmpty()) {
            String safeArtist = sanitizeFilePart(artist != null && !artist.trim().isEmpty() ? artist : "Soundify");
            String safeTitle = sanitizeFilePart(title);
            for (String ext : SUPPORTED_AUDIO_EXTS) {
                targetFileNamesLower.add((safeArtist + " - " + safeTitle + ext).toLowerCase(Locale.US));
            }
        }

        String normTitle = normalizeMatchToken(title);
        String normArtist = normalizeMatchToken(artist);
        Set<String> deviceSlugs = new HashSet<>();
        for (String tid : targetTrackIds) {
            if (tid.startsWith("device-")) {
                deviceSlugs.add(normalizeMatchToken(tid.substring("device-".length())));
            }
        }

        Context context = getContext();

        // 1. Delete matching app-private soundify_offline files (audio + artwork + metadata + lyrics)
        try {
            File privateDir = getPrivateOfflineDir(context);
            for (String tid : targetTrackIds) {
                deletePrivateBaseFiles(privateDir, sanitizeIdForFile(tid));
            }

            File[] children = privateDir.listFiles();
            if (children != null) {
                for (File f : children) {
                    if (!f.isFile()) continue;
                    String name = f.getName();
                    if (name.endsWith(".meta.json")) {
                        String baseName = name.substring(0, name.length() - ".meta.json".length());
                        byte[] metaBytes = readAllBytesLimited(f, 64 * 1024);
                        if (metaBytes != null) {
                            try {
                                JSONObject meta = new JSONObject(new String(metaBytes, StandardCharsets.UTF_8));
                                String mId = meta.optString("trackId", "").trim();
                                String mFileName = meta.optString("fileName", "").trim();
                                String mTitle = normalizeMatchToken(meta.optString("title", ""));
                                String mArtist = normalizeMatchToken(meta.optString("artist", ""));
                                boolean matchedMeta =
                                    (!mId.isEmpty() && targetTrackIds.contains(mId)) ||
                                    (!mFileName.isEmpty() && targetFileNamesLower.contains(mFileName.toLowerCase(Locale.US))) ||
                                    (!normTitle.isEmpty() && normTitle.equals(mTitle) && (normArtist.isEmpty() || normArtist.equals(mArtist)));
                                if (matchedMeta) {
                                    if (!mFileName.isEmpty()) {
                                        targetFileNamesLower.add(mFileName.toLowerCase(Locale.US));
                                    }
                                    deletePrivateBaseFiles(privateDir, baseName);
                                }
                            } catch (Exception ignored) {}
                        }
                    } else if (isSupportedAudioFileName(name)) {
                        String stem = name.replaceFirst("\\.[^.]+$", "");
                        if (
                            targetFileNamesLower.contains(name.toLowerCase(Locale.US)) ||
                            deviceSlugs.contains(normalizeMatchToken(stem))
                        ) {
                            deletePrivateBaseFiles(privateDir, stem);
                        }
                    }
                }
            }
        } catch (Exception ignored) {}

        // 2. Delete direct file:// URI if supplied
        deleteFileUriIfMatched(audioUri);

        // 3. Delete matching entries in Android MediaStore (Music/Soundify)
        List<Uri> consentUris = new ArrayList<>();
        Set<Uri> deletedUris = new HashSet<>();
        ContentResolver resolver = context.getContentResolver();

        if (audioUri != null && audioUri.startsWith("content://")) {
            try {
                Uri directUri = Uri.parse(audioUri);
                deletedUris.add(directUri);
                tryDeleteContentUri(resolver, directUri, consentUris);
            } catch (Exception ignored) {}
        }

        try {
            Uri collection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
                : MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
            String selection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? MediaStore.Audio.Media.RELATIVE_PATH + " LIKE ?"
                : MediaStore.Audio.Media.DATA + " LIKE ?";
            String[] selectionArgs = new String[]{
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? "%Soundify%" : "%/Soundify/%"
            };
            String[] projection = new String[]{
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.DISPLAY_NAME,
                MediaStore.Audio.Media.TITLE,
                MediaStore.Audio.Media.ARTIST
            };

            try (Cursor cursor = resolver.query(collection, projection, selection, selectionArgs, null)) {
                if (cursor != null) {
                    while (cursor.moveToNext()) {
                        long id = cursor.getLong(0);
                        String displayName = cursor.getString(1);
                        String rowTitle = cursor.getString(2);
                        String rowArtist = cursor.getString(3);

                        String displayLower = displayName != null ? displayName.toLowerCase(Locale.US) : "";
                        String stemNorm = displayName != null ? normalizeMatchToken(displayName.replaceFirst("\\.[^.]+$", "")) : "";
                        String rowTitleNorm = normalizeMatchToken(rowTitle);
                        String rowArtistNorm = normalizeMatchToken(rowArtist);

                        boolean matched =
                            (!displayLower.isEmpty() && targetFileNamesLower.contains(displayLower)) ||
                            (!stemNorm.isEmpty() && deviceSlugs.contains(stemNorm)) ||
                            (!normTitle.isEmpty() && normTitle.equals(rowTitleNorm) &&
                                (normArtist.isEmpty() || rowArtistNorm.isEmpty() || "unknown".equals(rowArtistNorm) || normArtist.equals(rowArtistNorm))) ||
                            (!normTitle.isEmpty() && !normArtist.isEmpty() &&
                                (stemNorm.equals((normArtist + " " + normTitle).trim()) ||
                                 stemNorm.equals((normTitle + " " + normArtist).trim())));

                        if (matched) {
                            Uri rowUri = ContentUris.withAppendedId(collection, id);
                            if (!deletedUris.contains(rowUri)) {
                                deletedUris.add(rowUri);
                                tryDeleteContentUri(resolver, rowUri, consentUris);
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {}

        // 4. Direct filesystem cleanup in public Music/Soundify fallback
        try {
            File musicSoundifyDir = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
                "Soundify"
            );
            if (musicSoundifyDir.exists() && musicSoundifyDir.isDirectory()) {
                File[] publicFiles = musicSoundifyDir.listFiles();
                if (publicFiles != null) {
                    List<String> deletedPaths = new ArrayList<>();
                    for (File pf : publicFiles) {
                        if (!pf.isFile()) continue;
                        String pfName = pf.getName();
                        String pfLower = pfName.toLowerCase(Locale.US);
                        String stemNorm = normalizeMatchToken(pfName.replaceFirst("\\.[^.]+$", ""));
                        boolean matched =
                            targetFileNamesLower.contains(pfLower) ||
                            deviceSlugs.contains(stemNorm) ||
                            (!normTitle.isEmpty() && !normArtist.isEmpty() &&
                                (stemNorm.equals((normArtist + " " + normTitle).trim()) ||
                                 stemNorm.equals((normTitle + " " + normArtist).trim()))) ||
                            (!normTitle.isEmpty() && normArtist.isEmpty() && stemNorm.endsWith(normTitle));
                        if (matched && pf.delete()) {
                            deletedPaths.add(pf.getAbsolutePath());
                        }
                    }
                    if (!deletedPaths.isEmpty()) {
                        MediaScannerConnection.scanFile(
                            context,
                            deletedPaths.toArray(new String[0]),
                            null,
                            null
                        );
                    }
                }
            }
        } catch (Exception ignored) {}

        launchConsentDeleteIfNeeded(call, consentUris);
    }

    @PluginMethod
    public void deleteAllOfflineFiles(PluginCall call) {
        Context context = getContext();

        // 1. Wipe all app-private soundify_offline files
        try {
            File privateDir = getPrivateOfflineDir(context);
            File[] children = privateDir.listFiles();
            if (children != null) {
                for (File f : children) {
                    if (f.isFile()) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
            }
        } catch (Exception ignored) {}

        // 2. Delete all MediaStore entries under Music/Soundify
        List<Uri> consentUris = new ArrayList<>();
        ContentResolver resolver = context.getContentResolver();
        try {
            Uri collection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
                : MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
            String selection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? MediaStore.Audio.Media.RELATIVE_PATH + " LIKE ?"
                : MediaStore.Audio.Media.DATA + " LIKE ?";
            String[] selectionArgs = new String[]{
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? "%Soundify%" : "%/Soundify/%"
            };
            try (Cursor cursor = resolver.query(collection, new String[]{MediaStore.Audio.Media._ID}, selection, selectionArgs, null)) {
                if (cursor != null) {
                    while (cursor.moveToNext()) {
                        Uri rowUri = ContentUris.withAppendedId(collection, cursor.getLong(0));
                        tryDeleteContentUri(resolver, rowUri, consentUris);
                    }
                }
            }
        } catch (Exception ignored) {}

        // 3. Delete direct filesystem files in Music/Soundify
        try {
            File musicSoundifyDir = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
                "Soundify"
            );
            if (musicSoundifyDir.exists() && musicSoundifyDir.isDirectory()) {
                File[] publicFiles = musicSoundifyDir.listFiles();
                if (publicFiles != null) {
                    List<String> deletedPaths = new ArrayList<>();
                    for (File pf : publicFiles) {
                        if (pf.isFile() && pf.delete()) {
                            deletedPaths.add(pf.getAbsolutePath());
                        }
                    }
                    if (!deletedPaths.isEmpty()) {
                        MediaScannerConnection.scanFile(
                            context,
                            deletedPaths.toArray(new String[0]),
                            null,
                            null
                        );
                    }
                }
            }
        } catch (Exception ignored) {}

        launchConsentDeleteIfNeeded(call, consentUris);
    }

    private String getAudioPermissionAlias() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ? "audioRead" : "storageRead";
    }

    private boolean hasAudioReadPermission() {
        return getPermissionState(getAudioPermissionAlias()) == PermissionState.GRANTED;
    }

    @PluginMethod
    public void listDeviceAudioFiles(PluginCall call) {
        if (!hasAudioReadPermission()) {
            requestPermissionForAlias(getAudioPermissionAlias(), call, "audioReadPermissionCallback");
            return;
        }
        resolveDeviceAudioFiles(call);
    }

    @PermissionCallback
    private void audioReadPermissionCallback(PluginCall call) {
        if (!hasAudioReadPermission()) {
            JSObject ret = new JSArray() != null ? new JSObject() : new JSObject();
            ret.put("permissionDenied", true);
            ret.put("tracks", new JSArray());
            call.resolve(ret);
            return;
        }
        resolveDeviceAudioFiles(call);
    }

    private void resolveDeviceAudioFiles(PluginCall call) {
        ioExecutor.execute(() -> {
            JSArray tracks = new JSArray();
            Context context = getContext();
            ContentResolver resolver = context.getContentResolver();
            Uri collection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
                : MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;

            String[] projection = new String[]{
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.TITLE,
                MediaStore.Audio.Media.ARTIST,
                MediaStore.Audio.Media.ALBUM,
                MediaStore.Audio.Media.ALBUM_ID,
                MediaStore.Audio.Media.DURATION,
                MediaStore.Audio.Media.SIZE,
                MediaStore.Audio.Media.DISPLAY_NAME
            };

            String selection = MediaStore.Audio.Media.IS_MUSIC + " != 0 AND " + MediaStore.Audio.Media.DURATION + " >= 10000";
            String sortOrder = MediaStore.Audio.Media.DATE_ADDED + " DESC";

            try (Cursor cursor = resolver.query(collection, projection, selection, null, sortOrder)) {
                if (cursor != null) {
                    int idCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID);
                    int titleCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.TITLE);
                    int artistCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ARTIST);
                    int albumCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM);
                    int albumIdCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM_ID);
                    int durCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DURATION);
                    int sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE);
                    int nameCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME);

                    int count = 0;
                    while (cursor.moveToNext() && count < 500) {
                        long mediaId = cursor.getLong(idCol);
                        Uri contentUri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, mediaId);
                        String title = cursor.getString(titleCol);
                        String displayName = cursor.getString(nameCol);
                        if (title == null || title.trim().isEmpty()) {
                            title = displayName != null ? displayName.replaceFirst("\\.[^.]+$", "") : "Unknown Track";
                        }
                        String artist = cursor.getString(artistCol);
                        if (artist == null || artist.trim().isEmpty() || "<unknown>".equalsIgnoreCase(artist.trim())) {
                            artist = "Unknown Artist";
                        }
                        String album = cursor.getString(albumCol);
                        if (album == null || album.trim().isEmpty() || "<unknown>".equalsIgnoreCase(album.trim())) {
                            album = "Local Music";
                        }
                        long albumId = cursor.getLong(albumIdCol);
                        Uri artUri = ContentUris.withAppendedId(Uri.parse("content://media/external/audio/albumart"), albumId);
                        long durationMs = cursor.getLong(durCol);
                        long sizeBytes = cursor.getLong(sizeCol);

                        JSObject obj = new JSObject();
                        obj.put("id", "device-audio-" + mediaId);
                        obj.put("mediaId", mediaId);
                        obj.put("title", title);
                        obj.put("artistName", artist);
                        obj.put("album", album);
                        obj.put("durationSec", Math.max(1, Math.round(durationMs / 1000.0)));
                        obj.put("contentUri", contentUri.toString());
                        obj.put("albumArtUri", artUri.toString());
                        obj.put("sizeBytes", sizeBytes);
                        obj.put("fileName", displayName != null ? displayName : "");
                        tracks.put(obj);
                        count++;
                    }
                }
            } catch (Exception e) {
                call.reject("LIST_DEVICE_AUDIO_FAILED: " + e.getMessage());
                return;
            }

            JSObject ret = new JSObject();
            ret.put("permissionDenied", false);
            ret.put("tracks", tracks);
            call.resolve(ret);
        });
    }

    private static final String PLAYLISTS_BACKUP_PREFS = "soundify_custom_playlists_vault";
    private static final String PLAYLISTS_BACKUP_PREF_KEY = "playlists_json";
    private static final String PLAYLISTS_BACKUP_FILE = "soundify-playlists-backup.json";

    @PluginMethod
    public void saveCustomPlaylistsBackup(PluginCall call) {
        String rawJson = call.getString("playlistsJson", "");
        if (rawJson == null || rawJson.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }
        final Context ctx = getContext();
        ioExecutor.execute(() -> {
            boolean saved = false;
            try {
                if (ctx != null) {
                    ctx.getSharedPreferences(PLAYLISTS_BACKUP_PREFS, Context.MODE_PRIVATE)
                        .edit()
                        .putString(PLAYLISTS_BACKUP_PREF_KEY, rawJson)
                        .apply();
                    saved = true;

                    // Mirror to public Downloads/Soundify backup JSON so playlists also survive sideloaded APK reinstall
                    byte[] bytes = rawJson.getBytes(StandardCharsets.UTF_8);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentResolver resolver = ctx.getContentResolver();
                        Uri dlCollection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                        String sel = MediaStore.Downloads.DISPLAY_NAME + "=? AND " + MediaStore.Downloads.RELATIVE_PATH + " LIKE ?";
                        String[] selArgs = new String[]{ PLAYLISTS_BACKUP_FILE, "%Soundify%" };
                        try (Cursor c = resolver.query(dlCollection, new String[]{ MediaStore.Downloads._ID }, sel, selArgs, null)) {
                            if (c != null && c.moveToFirst()) {
                                Uri existingUri = ContentUris.withAppendedId(dlCollection, c.getLong(0));
                                try (OutputStream os = resolver.openOutputStream(existingUri, "wt")) {
                                    if (os != null) {
                                        os.write(bytes);
                                        os.flush();
                                    }
                                }
                            } else {
                                ContentValues cv = new ContentValues();
                                cv.put(MediaStore.Downloads.DISPLAY_NAME, PLAYLISTS_BACKUP_FILE);
                                cv.put(MediaStore.Downloads.MIME_TYPE, "application/json");
                                cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Soundify");
                                cv.put(MediaStore.Downloads.IS_PENDING, 1);
                                Uri itemUri = resolver.insert(dlCollection, cv);
                                if (itemUri != null) {
                                    try (OutputStream os = resolver.openOutputStream(itemUri)) {
                                        if (os != null) {
                                            os.write(bytes);
                                            os.flush();
                                        }
                                    }
                                    cv.clear();
                                    cv.put(MediaStore.Downloads.IS_PENDING, 0);
                                    resolver.update(itemUri, cv, null, null);
                                }
                            }
                        } catch (Exception ignored) {}
                    } else {
                        File dlDir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Soundify");
                        if (!dlDir.exists()) dlDir.mkdirs();
                        File backupFile = new File(dlDir, PLAYLISTS_BACKUP_FILE);
                        try (FileOutputStream fos = new FileOutputStream(backupFile)) {
                            fos.write(bytes);
                            fos.flush();
                        } catch (Exception ignored) {}
                    }
                }
            } catch (Exception ignored) {}
            JSObject ret = new JSObject();
            ret.put("ok", saved);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void getCustomPlaylistsBackup(PluginCall call) {
        final Context ctx = getContext();
        ioExecutor.execute(() -> {
            String resultJson = "";
            try {
                if (ctx != null) {
                    resultJson = ctx.getSharedPreferences(PLAYLISTS_BACKUP_PREFS, Context.MODE_PRIVATE)
                        .getString(PLAYLISTS_BACKUP_PREF_KEY, "");
                    if (resultJson == null || resultJson.trim().isEmpty()) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            ContentResolver resolver = ctx.getContentResolver();
                            Uri dlCollection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                            String sel = MediaStore.Downloads.DISPLAY_NAME + "=? AND " + MediaStore.Downloads.RELATIVE_PATH + " LIKE ?";
                            String[] selArgs = new String[]{ PLAYLISTS_BACKUP_FILE, "%Soundify%" };
                            try (Cursor c = resolver.query(dlCollection, new String[]{ MediaStore.Downloads._ID }, sel, selArgs, null)) {
                                if (c != null && c.moveToFirst()) {
                                    Uri itemUri = ContentUris.withAppendedId(dlCollection, c.getLong(0));
                                    try (InputStream is = resolver.openInputStream(itemUri)) {
                                        if (is != null) {
                                            ByteArrayOutputStream baos = new ByteArrayOutputStream();
                                            byte[] buf = new byte[4096];
                                            int n;
                                            int total = 0;
                                            while (total < 4 * 1024 * 1024 && (n = is.read(buf)) != -1) {
                                                baos.write(buf, 0, n);
                                                total += n;
                                            }
                                            resultJson = baos.toString(StandardCharsets.UTF_8.name());
                                        }
                                    }
                                }
                            } catch (Exception ignored) {}
                        }
                        if (resultJson == null || resultJson.trim().isEmpty()) {
                            File dlFile = new File(
                                new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Soundify"),
                                PLAYLISTS_BACKUP_FILE
                            );
                            byte[] bytes = readAllBytesLimited(dlFile, 4 * 1024 * 1024);
                            if (bytes != null && bytes.length > 0) {
                                resultJson = new String(bytes, StandardCharsets.UTF_8);
                            }
                        }
                    }
                }
            } catch (Exception ignored) {}
            JSObject ret = new JSObject();
            ret.put("ok", resultJson != null && !resultJson.trim().isEmpty());
            ret.put("playlistsJson", resultJson != null ? resultJson : "");
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void exportLyricVideo(PluginCall call) {
        final Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context unavailable");
            return;
        }
        org.json.JSONObject rawData = call.getData();
        final String trackId = call.getString("trackId", "");
        final String audioUrl = call.getString("audioUrl", "");
        final String coverUrl = call.getString("coverUrl", "");
        final String coverBase64 = call.getString("coverBase64", "");
        final String authToken = call.getString("authToken", "");
        final String title = call.getString("title", "Soundify");
        final String artist = call.getString("artist", "");
        final String theme = call.getString("theme", "glass");
        final long startMs = Math.max(0L, rawData != null ? rawData.optLong("startMs", 0L) : 0L);
        final long durationMs = Math.max(5_000L, Math.min(35_000L, rawData != null ? rawData.optLong("durationMs", 15_000L) : 15_000L));
        final boolean saveToGallery = call.getBoolean("saveToGallery", true);
        final JSArray lyricsArr = call.getArray("lyrics");

        ioExecutor.execute(() -> {
            File tempDownloadedAudio = null;
            try {
                emitLyricVideoProgress(4, "resolving_audio");
                File sourceAudioFile = null;

                // 1. Check private offline audio file first by trackId
                if (trackId != null && !trackId.trim().isEmpty()) {
                    File privateDir = getPrivateOfflineDir(ctx);
                    String cleanId = sanitizeIdForFile(trackId);
                    File[] candidates = privateDir.listFiles();
                    if (candidates != null) {
                        for (File f : candidates) {
                            if (f.isFile() && f.length() > 512 && isSupportedAudioFileName(f.getName())) {
                                String n = f.getName();
                                int dot = n.lastIndexOf('.');
                                String stem = dot > 0 ? n.substring(0, dot) : n;
                                if (stem.equals(cleanId) || n.startsWith(cleanId + ".")) {
                                    sourceAudioFile = f;
                                    break;
                                }
                            }
                        }
                    }
                }

                // 2. Else inspect audioUrl (file://, content://, or http(s)://)
                File storyDir = new File(ctx.getCacheDir(), "lyric_stories");
                if (!storyDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    storyDir.mkdirs();
                }
                if (sourceAudioFile == null && audioUrl != null && !audioUrl.trim().isEmpty()) {
                    String trimmed = audioUrl.trim();
                    if (trimmed.startsWith("file://")) {
                        File f = new File(Uri.parse(trimmed).getPath());
                        if (f.exists() && f.length() > 512) sourceAudioFile = f;
                    } else if (trimmed.startsWith("/")) {
                        File f = new File(trimmed);
                        if (f.exists() && f.length() > 512) sourceAudioFile = f;
                    } else if (trimmed.startsWith("content://")) {
                        tempDownloadedAudio = File.createTempFile("story_audio_", ".tmp", storyDir);
                        try (InputStream is = ctx.getContentResolver().openInputStream(Uri.parse(trimmed));
                             OutputStream os = new BufferedOutputStream(new FileOutputStream(tempDownloadedAudio))) {
                            if (is != null) {
                                byte[] buf = new byte[64 * 1024];
                                int n;
                                long total = 0;
                                while ((n = is.read(buf)) > 0 && total < 48L * 1024L * 1024L) {
                                    os.write(buf, 0, n);
                                    total += n;
                                }
                            }
                        }
                        if (tempDownloadedAudio.length() > 512) {
                            sourceAudioFile = tempDownloadedAudio;
                        }
                    } else if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
                        tempDownloadedAudio = File.createTempFile("story_http_", ".tmp", storyDir);
                        boolean isExternal = !YouTubeDirectPlugin.isSoundifyBackendUrl(trimmed)
                            || trimmed.contains("sndcdn.com")
                            || trimmed.contains("soundcloud.cloud");
                        String resolvedUa = YouTubeDirectPlugin.isExternalCdnUrl(trimmed)
                            ? YouTubeDirectPlugin.getUserAgentForStreamUrl(trimmed)
                            : "";
                        String ua = !resolvedUa.isEmpty()
                            ? resolvedUa
                            : (isExternal
                                ? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                                : "SoundifyAndroid/1.2.6");
                        if (isLikelyHlsUrl(trimmed)) {
                            downloadHlsAudioPlaylistToFile(
                                trimmed,
                                tempDownloadedAudio,
                                ua,
                                authToken,
                                "1.2.6",
                                "",
                                new AtomicBoolean(false),
                                ""
                            );
                        } else {
                            downloadRemoteFileSimple(trimmed, tempDownloadedAudio, ua, authToken, 36L * 1024L * 1024L);
                        }
                        if (tempDownloadedAudio.length() > 512) {
                            sourceAudioFile = tempDownloadedAudio;
                        }
                    }
                }

                // Resolve cover Bitmap
                Bitmap coverBitmap = decodeStoryCoverBitmap(ctx, trackId, coverBase64, coverUrl, sourceAudioFile);

                List<LyricVideoExporter.StoryLyricLine> lines = new ArrayList<>();
                if (lyricsArr != null) {
                    for (int i = 0; i < lyricsArr.length(); i++) {
                        JSONObject item = lyricsArr.optJSONObject(i);
                        if (item == null) continue;
                        lines.add(new LyricVideoExporter.StoryLyricLine(
                            item.optLong("timeMs", 0L),
                            item.optString("text", ""),
                            item.optString("translation", "")
                        ));
                    }
                }

                // Prune older story files (> 5) to keep cache trim
                pruneOldStoryFiles(storyDir, 5);

                String safeSlug = sanitizeIdForFile(title + "_" + artist);
                if (safeSlug.length() > 36) safeSlug = safeSlug.substring(0, 36);
                File outMp4 = new File(storyDir, "Soundify_" + safeSlug + "_" + System.currentTimeMillis() + ".mp4");

                LyricVideoExporter.ExportParams ep = new LyricVideoExporter.ExportParams();
                ep.context = ctx;
                ep.audioFile = sourceAudioFile;
                ep.outputFile = outMp4;
                ep.coverBitmap = coverBitmap;
                ep.title = title;
                ep.artist = artist;
                ep.startMs = startMs;
                ep.durationMs = durationMs;
                ep.theme = theme;
                ep.lines = lines;
                ep.callback = (pct, stage) -> emitLyricVideoProgress(pct, stage);

                try {
                    LyricVideoExporter.exportMp4(ep);
                } finally {
                    if (coverBitmap != null && !coverBitmap.isRecycled()) {
                        coverBitmap.recycle();
                    }
                }

                if (!outMp4.exists() || outMp4.length() < 1024) {
                    call.reject("Exported video file is empty");
                    return;
                }

                String galleryUri = "";
                if (saveToGallery) {
                    galleryUri = copyMp4ToGallery(ctx, outMp4);
                }

                JSObject res = new JSObject();
                res.put("success", true);
                res.put("filePath", outMp4.getAbsolutePath());
                res.put("fileName", outMp4.getName());
                res.put("contentUri", galleryUri);
                res.put("gallerySaved", !galleryUri.isEmpty());
                res.put("hasAudio", sourceAudioFile != null && sourceAudioFile.exists());
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Video export failed");
            } finally {
                if (tempDownloadedAudio != null && tempDownloadedAudio.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tempDownloadedAudio.delete();
                }
            }
        });
    }

    @PluginMethod
    public void fetchImageAsDataUrl(PluginCall call) {
        final Context ctx = getContext();
        final String rawUrl = call.getString("url", "");
        final String authToken = call.getString("authToken", "");
        final String trackId = call.getString("trackId", "");
        if (ctx == null) {
            JSObject empty = new JSObject();
            empty.put("dataUrl", "");
            call.resolve(empty);
            return;
        }
        ioExecutor.execute(() -> {
            String resultDataUrl = "";
            try {
                byte[] rawBytes = null;
                if (trackId != null && !trackId.trim().isEmpty()) {
                    String safeId = sanitizeIdForFile(trackId);
                    File offlineCover = new File(new File(ctx.getFilesDir(), "soundify_offline"), safeId + ".jpg");
                    if (offlineCover.exists() && offlineCover.isFile() && offlineCover.length() > 128L) {
                        rawBytes = readSmallFileBytes(offlineCover, 6 * 1024 * 1024);
                    }
                    if (rawBytes == null) {
                        File autoCover = new File(new File(ctx.getCacheDir(), "auto_covers"), safeId + ".jpg");
                        if (autoCover.exists() && autoCover.isFile() && autoCover.length() > 128L) {
                            rawBytes = readSmallFileBytes(autoCover, 6 * 1024 * 1024);
                        }
                    }
                }

                String trimmed = rawUrl != null ? rawUrl.trim() : "";
                if (rawBytes == null && (trimmed.startsWith("http://") || trimmed.startsWith("https://"))) {
                    HttpURLConnection conn = null;
                    try {
                        URL url = new URL(trimmed);
                        conn = (HttpURLConnection) url.openConnection();
                        conn.setConnectTimeout(6000);
                        conn.setReadTimeout(8000);
                        conn.setInstanceFollowRedirects(true);
                        conn.setRequestProperty(
                            "User-Agent",
                            "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
                        );
                        conn.setRequestProperty("Accept", "image/webp,image/jpeg,image/png,*/*");
                        if (authToken != null && !authToken.isEmpty() && trimmed.contains("soundify")) {
                            conn.setRequestProperty("Authorization", "Bearer " + authToken);
                        }
                        conn.connect();
                        if (conn.getResponseCode() == 200) {
                            try (InputStream is = conn.getInputStream();
                                 ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                                byte[] buf = new byte[8192];
                                int n;
                                int total = 0;
                                while ((n = is.read(buf)) > 0 && total < 6 * 1024 * 1024) {
                                    bos.write(buf, 0, n);
                                    total += n;
                                }
                                rawBytes = bos.toByteArray();
                            }
                        }
                    } finally {
                        if (conn != null) conn.disconnect();
                    }
                } else if (rawBytes == null && trimmed.startsWith("content://")) {
                    try (InputStream is = ctx.getContentResolver().openInputStream(Uri.parse(trimmed));
                         ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                        if (is != null) {
                            byte[] buf = new byte[8192];
                            int n;
                            int total = 0;
                            while ((n = is.read(buf)) > 0 && total < 6 * 1024 * 1024) {
                                bos.write(buf, 0, n);
                                total += n;
                            }
                            rawBytes = bos.toByteArray();
                        }
                    } catch (Throwable ignored) {}
                }

                if (rawBytes != null && rawBytes.length > 64) {
                    BitmapFactory.Options bounds = new BitmapFactory.Options();
                    bounds.inJustDecodeBounds = true;
                    BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.length, bounds);
                    int sample = 1;
                    int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
                    while (maxDim / sample > 720) {
                        sample *= 2;
                    }
                    BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
                    decodeOpts.inSampleSize = Math.max(1, sample);
                    Bitmap bmp = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.length, decodeOpts);
                    if (bmp != null) {
                        ByteArrayOutputStream jpegOut = new ByteArrayOutputStream();
                        bmp.compress(Bitmap.CompressFormat.JPEG, 90, jpegOut);
                        bmp.recycle();
                        resultDataUrl = "data:image/jpeg;base64," + Base64.encodeToString(jpegOut.toByteArray(), Base64.NO_WRAP);
                    }
                }
            } catch (Throwable ignored) {}

            JSObject ret = new JSObject();
            ret.put("dataUrl", resultDataUrl);
            call.resolve(ret);
        });
    }

    private static byte[] readSmallFileBytes(File f, int maxBytes) {
        if (f == null || !f.exists() || !f.isFile()) return null;
        try (FileInputStream fis = new FileInputStream(f);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            int total = 0;
            while ((n = fis.read(buf)) > 0 && total < maxBytes) {
                bos.write(buf, 0, n);
                total += n;
            }
            return bos.toByteArray();
        } catch (Throwable ignored) {
            return null;
        }
    }

    @PluginMethod
    public void saveImageToGallery(PluginCall call) {
        final Context ctx = getContext();
        final String base64DataUrl = call.getString("base64DataUrl", "");
        final String rawName = call.getString("fileName", "Soundify_Story_" + System.currentTimeMillis() + ".png");
        if (ctx == null || base64DataUrl == null || base64DataUrl.trim().isEmpty()) {
            call.reject("Missing image payload");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                String cleanB64 = base64DataUrl;
                int comma = cleanB64.indexOf(',');
                if (comma >= 0) cleanB64 = cleanB64.substring(comma + 1);
                byte[] bytes = Base64.decode(cleanB64, Base64.DEFAULT);
                if (bytes == null || bytes.length < 64) {
                    call.reject("Invalid image data");
                    return;
                }
                File storyDir = new File(ctx.getCacheDir(), "lyric_stories");
                if (!storyDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    storyDir.mkdirs();
                }
                pruneOldStoryFiles(storyDir, 6);
                String safeName = sanitizeIdForFile(rawName);
                if (!safeName.toLowerCase(Locale.US).endsWith(".png")) safeName += ".png";
                File cacheImg = new File(storyDir, safeName);
                try (FileOutputStream fos = new FileOutputStream(cacheImg)) {
                    fos.write(bytes);
                }

                String galleryUri = "";
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentValues cv = new ContentValues();
                        cv.put(MediaStore.Images.Media.DISPLAY_NAME, safeName);
                        cv.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
                        cv.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Soundify");
                        cv.put(MediaStore.Images.Media.IS_PENDING, 1);
                        ContentResolver resolver = ctx.getContentResolver();
                        Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                        if (uri != null) {
                            try (OutputStream os = resolver.openOutputStream(uri)) {
                                if (os != null) os.write(bytes);
                            }
                            cv.clear();
                            cv.put(MediaStore.Images.Media.IS_PENDING, 0);
                            resolver.update(uri, cv, null, null);
                            galleryUri = uri.toString();
                        }
                    } else {
                        File picDir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "Soundify");
                        if (!picDir.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            picDir.mkdirs();
                        }
                        File dst = new File(picDir, safeName);
                        try (FileOutputStream fos = new FileOutputStream(dst)) {
                            fos.write(bytes);
                        }
                        MediaScannerConnection.scanFile(ctx, new String[]{ dst.getAbsolutePath() }, new String[]{ "image/png" }, null);
                        galleryUri = Uri.fromFile(dst).toString();
                    }
                } catch (Exception ignored) {}

                JSObject res = new JSObject();
                res.put("success", true);
                res.put("filePath", cacheImg.getAbsolutePath());
                res.put("contentUri", galleryUri);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Image save failed");
            }
        });
    }

    @PluginMethod
    public void shareMediaFile(PluginCall call) {
        final Context ctx = getContext();
        final String filePath = call.getString("filePath", "");
        final String mimeType = call.getString("mimeType", "video/mp4");
        final String shareTitle = call.getString("title", "Soundify");
        if (ctx == null || filePath == null || filePath.trim().isEmpty()) {
            call.reject("Missing filePath");
            return;
        }
        try {
            File target = new File(filePath);
            if (!target.exists() || !target.isFile()) {
                call.reject("File not found");
                return;
            }
            String canonicalTarget = target.getCanonicalPath();
            File[] allowedDirs = new File[] {
                new File(ctx.getCacheDir(), "lyric_stories"),
                new File(ctx.getCacheDir(), "auto_covers"),
                new File(ctx.getFilesDir(), "soundify_offline")
            };
            boolean allowed = false;
            for (File dir : allowedDirs) {
                String dirCanonical = dir.getCanonicalPath();
                String dirPrefix = dirCanonical.endsWith(File.separator) ? dirCanonical : (dirCanonical + File.separator);
                if (canonicalTarget.startsWith(dirPrefix)) {
                    allowed = true;
                    break;
                }
            }
            if (!allowed) {
                call.reject("Invalid share file path");
                return;
            }
            Uri shareUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", target);
            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType(mimeType);
            intent.putExtra(Intent.EXTRA_STREAM, shareUri);
            intent.putExtra(Intent.EXTRA_SUBJECT, shareTitle);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(intent, shareTitle);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);
            JSObject res = new JSObject();
            res.put("ok", true);
            call.resolve(res);
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "Share failed");
        }
    }

    private void emitLyricVideoProgress(int progress, String stage) {
        JSObject ev = new JSObject();
        ev.put("progress", progress);
        ev.put("stage", stage != null ? stage : "");
        notifyListeners("lyricVideoProgress", ev);
    }

    private static void pruneOldStoryFiles(File storyDir, int keepMax) {
        File[] files = storyDir.listFiles();
        if (files == null || files.length <= keepMax) return;
        java.util.Arrays.sort(files, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        for (int i = 0; i < files.length - keepMax; i++) {
            //noinspection ResultOfMethodCallIgnored
            files[i].delete();
        }
    }

    private static void downloadRemoteFileSimple(
        String urlStr,
        File destFile,
        String userAgent,
        String authToken,
        long maxBytes
    ) throws IOException {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(25000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", "*/*");
            if (userAgent != null && !userAgent.isEmpty()) {
                conn.setRequestProperty("User-Agent", userAgent);
            }
            if (YouTubeDirectPlugin.isSoundifyBackendUrl(urlStr) && authToken != null && !authToken.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + authToken);
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("Audio download HTTP " + code);
            }
            try (InputStream is = new BufferedInputStream(conn.getInputStream(), 64 * 1024);
                 OutputStream os = new BufferedOutputStream(new FileOutputStream(destFile), 64 * 1024)) {
                byte[] buf = new byte[32 * 1024];
                int n;
                long total = 0;
                while ((n = is.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    total += n;
                    if (total >= maxBytes) break;
                }
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static Bitmap decodeStoryCoverBitmap(
        Context ctx,
        String trackId,
        String coverBase64,
        String coverUrl,
        File audioFile
    ) {
        try {
            if (coverBase64 != null && !coverBase64.trim().isEmpty()) {
                String clean = coverBase64;
                int comma = clean.indexOf(',');
                if (comma >= 0) clean = clean.substring(comma + 1);
                byte[] bytes = Base64.decode(clean, Base64.DEFAULT);
                Bitmap bm = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                if (bm != null) return bm;
            }
        } catch (Throwable ignored) {}

        try {
            if (trackId != null && !trackId.trim().isEmpty()) {
                String safeId = sanitizeIdForFile(trackId);
                File coverFile = new File(getPrivateOfflineDir(ctx), safeId + ".jpg");
                if (coverFile.exists() && coverFile.length() > 100) {
                    Bitmap bm = BitmapFactory.decodeFile(coverFile.getAbsolutePath());
                    if (bm != null) return bm;
                }
                File autoCover = new File(new File(ctx.getCacheDir(), "auto_covers"), safeId + ".jpg");
                if (autoCover.exists() && autoCover.length() > 100) {
                    Bitmap bm = BitmapFactory.decodeFile(autoCover.getAbsolutePath());
                    if (bm != null) return bm;
                }
            }
        } catch (Throwable ignored) {}

        try {
            if (coverUrl != null && (coverUrl.startsWith("http://") || coverUrl.startsWith("https://"))) {
                HttpURLConnection conn = (HttpURLConnection) new URL(coverUrl).openConnection();
                conn.setConnectTimeout(7000);
                conn.setReadTimeout(9000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty(
                    "User-Agent",
                    "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
                );
                conn.setRequestProperty("Accept", "image/webp,image/jpeg,image/png,*/*");
                try {
                    if (conn.getResponseCode() >= 200 && conn.getResponseCode() < 300) {
                        try (InputStream is = conn.getInputStream()) {
                            Bitmap bm = BitmapFactory.decodeStream(is);
                            if (bm != null) return bm;
                        }
                    }
                } finally {
                    conn.disconnect();
                }
            }
        } catch (Throwable ignored) {}

        if (audioFile != null && audioFile.exists()) {
            MediaMetadataRetriever mmr = new MediaMetadataRetriever();
            try {
                mmr.setDataSource(audioFile.getAbsolutePath());
                byte[] art = mmr.getEmbeddedPicture();
                if (art != null && art.length > 64) {
                    return BitmapFactory.decodeByteArray(art, 0, art.length);
                }
            } catch (Throwable ignored) {
            } finally {
                try { mmr.release(); } catch (Throwable ignored) {}
            }
        }
        return null;
    }

    private static String copyMp4ToGallery(Context ctx, File mp4File) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Video.Media.DISPLAY_NAME, mp4File.getName());
                cv.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                cv.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/Soundify");
                cv.put(MediaStore.Video.Media.IS_PENDING, 1);
                ContentResolver resolver = ctx.getContentResolver();
                Uri uri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, cv);
                if (uri != null) {
                    try (InputStream is = new BufferedInputStream(new FileInputStream(mp4File));
                         OutputStream os = resolver.openOutputStream(uri)) {
                        if (os != null) {
                            byte[] buf = new byte[64 * 1024];
                            int n;
                            while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
                        }
                    }
                    cv.clear();
                    cv.put(MediaStore.Video.Media.IS_PENDING, 0);
                    resolver.update(uri, cv, null, null);
                    return uri.toString();
                }
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES), "Soundify");
                if (!dir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    dir.mkdirs();
                }
                File dst = new File(dir, mp4File.getName());
                try (InputStream is = new BufferedInputStream(new FileInputStream(mp4File));
                     OutputStream os = new BufferedOutputStream(new FileOutputStream(dst))) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
                }
                MediaScannerConnection.scanFile(ctx, new String[]{ dst.getAbsolutePath() }, new String[]{ "video/mp4" }, null);
                return Uri.fromFile(dst).toString();
            }
        } catch (Exception ignored) {}
        return "";
    }

    private static boolean isLikelyHlsUrl(String url) {
        if (url == null || url.trim().isEmpty()) return false;
        String lower = url.trim().toLowerCase(Locale.ROOT);
        return lower.contains(".m3u8")
            || lower.contains("/manifest/hls_")
            || lower.contains("cf-hls-media.sndcdn.com")
            || lower.contains("cf-hls-opus-media.sndcdn.com")
            || lower.contains("format=hls");
    }

    private static final class HlsDownloadResult {
        final long totalBytes;
        final String mimeType;

        HlsDownloadResult(long totalBytes, String mimeType) {
            this.totalBytes = totalBytes;
            this.mimeType = mimeType;
        }
    }

    private static final class HlsSegmentSpec {
        final String url;
        final String byteRangeHeader;

        HlsSegmentSpec(String url, String byteRangeHeader) {
            this.url = url;
            this.byteRangeHeader = byteRangeHeader;
        }
    }

    private static String extractHlsAttrUri(String line) {
        int idx = line.indexOf("URI=\"");
        if (idx < 0) return null;
        int end = line.indexOf('"', idx + 5);
        if (end <= idx + 5) return null;
        return line.substring(idx + 5, end).trim();
    }

    private static String parseHlsByteRangeSpec(String rawRange, long[] runningOffsetRef) {
        if (rawRange == null || rawRange.trim().isEmpty()) return null;
        String clean = rawRange.trim().replace("\"", "");
        int atIdx = clean.indexOf('@');
        try {
            long len = Long.parseLong(atIdx >= 0 ? clean.substring(0, atIdx).trim() : clean);
            if (len <= 0L) return null;
            long off = atIdx >= 0 ? Long.parseLong(clean.substring(atIdx + 1).trim()) : runningOffsetRef[0];
            runningOffsetRef[0] = off + len;
            return "bytes=" + off + "-" + (off + len - 1L);
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    private byte[] fetchHlsBinaryWithRetry(
        String urlStr,
        String userAgent,
        String authToken,
        String appVersion,
        String rangeHeader,
        String cleanTrackKey,
        AtomicBoolean cancelFlag
    ) throws IOException {
        IOException lastErr = null;
        boolean skipRange = rangeHeader == null
            || rangeHeader.isEmpty()
            || urlStr.toLowerCase(Locale.ROOT).contains("/range/");
        for (int attempt = 0; attempt < 3; attempt++) {
            if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                throw new IOException("Download cancelled");
            }
            if (attempt > 0) {
                try {
                    Thread.sleep(attempt == 1 ? 300L : 800L);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    throw new IOException("Download interrupted");
                }
            }
            HttpURLConnection conn = null;
            try {
                URL u = new URL(urlStr);
                conn = (HttpURLConnection) u.openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(20000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("Accept", "*/*");
                if (userAgent != null && !userAgent.isEmpty()) {
                    conn.setRequestProperty("User-Agent", userAgent);
                }
                if (YouTubeDirectPlugin.isSoundifyBackendUrl(urlStr)) {
                    if (appVersion != null && !appVersion.isEmpty()) {
                        conn.setRequestProperty("X-App-Version", appVersion);
                    }
                    if (authToken != null && !authToken.isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + authToken);
                    }
                }
                if (!skipRange) {
                    conn.setRequestProperty("Range", rangeHeader);
                }
                if (!cleanTrackKey.isEmpty()) {
                    ACTIVE_DOWNLOAD_CONNS.put(cleanTrackKey, conn);
                }
                int code = conn.getResponseCode();
                if (code == 401 || code == 403 || code == 404 || code == 410) {
                    throw new IOException("HTTP_" + code + ": " + conn.getResponseMessage());
                }
                if (code < 200 || code >= 300) {
                    lastErr = new IOException("HTTP_" + code);
                    continue;
                }
                try (InputStream is = new BufferedInputStream(conn.getInputStream(), 64 * 1024);
                     ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[32 * 1024];
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                            throw new IOException("Download cancelled");
                        }
                        bos.write(buf, 0, n);
                    }
                    return bos.toByteArray();
                }
            } catch (IOException ioEx) {
                lastErr = ioEx;
                if (ioEx.getMessage() != null && (ioEx.getMessage().contains("Download cancelled") || ioEx.getMessage().startsWith("HTTP_4"))) {
                    throw ioEx;
                }
            } finally {
                if (!cleanTrackKey.isEmpty() && conn != null) {
                    ACTIVE_DOWNLOAD_CONNS.remove(cleanTrackKey, conn);
                }
                if (conn != null) conn.disconnect();
            }
        }
        throw lastErr != null ? lastErr : new IOException("HLS segment fetch failed");
    }

    private HlsDownloadResult downloadHlsAudioPlaylistToFile(
        String initialPlaylistUrl,
        File destFile,
        String userAgent,
        String authToken,
        String appVersion,
        String cleanTrackKey,
        AtomicBoolean cancelFlag,
        String trackId
    ) throws IOException {
        String currentPlaylistUrl = initialPlaylistUrl;
        String playlistText = "";
        for (int depth = 0; depth < 3; depth++) {
            byte[] rawManifest = fetchHlsBinaryWithRetry(
                currentPlaylistUrl,
                userAgent,
                authToken,
                appVersion,
                null,
                cleanTrackKey,
                cancelFlag
            );
            playlistText = new String(rawManifest, StandardCharsets.UTF_8);
            if (!playlistText.contains("#EXT-X-STREAM-INF") && !playlistText.contains("#EXT-X-MEDIA:")) {
                break;
            }
            if (playlistText.contains("#EXTINF:")) {
                break;
            }
            // Master playlist: select best audio rendition or variant playlist
            String bestAudioUri = null;
            int bestAudioScore = Integer.MIN_VALUE;
            String bestVariantUri = null;
            int bestVariantScore = Integer.MIN_VALUE;
            String[] lines = playlistText.split("\\r?\\n");
            for (int i = 0; i < lines.length; i++) {
                String line = lines[i].trim();
                if (line.isEmpty()) continue;
                String upper = line.toUpperCase(Locale.ROOT);
                if (line.startsWith("#EXT-X-MEDIA:") && upper.contains("TYPE=AUDIO")) {
                    String uri = extractHlsAttrUri(line);
                    if (uri != null && !uri.isEmpty()) {
                        int score = 100;
                        if (upper.contains("DEFAULT=YES")) score += 50;
                        if (upper.contains("AUTOSELECT=YES")) score += 20;
                        String lowerUri = uri.toLowerCase(Locale.ROOT);
                        if (lowerUri.contains("mp4a") || lowerUri.contains("aac") || lowerUri.contains("mp3")) score += 40;
                        if (lowerUri.contains("opus")) score -= 60;
                        if (score > bestAudioScore) {
                            bestAudioScore = score;
                            bestAudioUri = uri;
                        }
                    }
                } else if (line.startsWith("#EXT-X-STREAM-INF:")) {
                    String nextUri = null;
                    for (int j = i + 1; j < lines.length; j++) {
                        String cand = lines[j].trim();
                        if (cand.isEmpty() || cand.startsWith("#")) continue;
                        nextUri = cand;
                        i = j;
                        break;
                    }
                    if (nextUri != null) {
                        int bw = 0;
                        Matcher m = Pattern.compile("BANDWIDTH=(\\d+)").matcher(upper);
                        if (m.find()) {
                            try { bw = Integer.parseInt(m.group(1)); } catch (NumberFormatException ignored) {}
                        }
                        int score = bw / 1000;
                        if (!upper.contains("RESOLUTION=")) score += 50000;
                        if (upper.contains("MP4A") || upper.contains("AAC") || upper.contains("MP3")) score += 2000;
                        if (score > bestVariantScore) {
                            bestVariantScore = score;
                            bestVariantUri = nextUri;
                        }
                    }
                }
            }
            String chosen = bestAudioUri != null ? bestAudioUri : bestVariantUri;
            if (chosen == null || chosen.isEmpty()) break;
            currentPlaylistUrl = new URL(new URL(currentPlaylistUrl), chosen).toString();
        }

        if (playlistText.trim().isEmpty()) {
            throw new IOException("Empty HLS playlist");
        }

        URL baseMediaUrl = new URL(currentPlaylistUrl);
        HlsSegmentSpec initMapSpec = null;
        List<HlsSegmentSpec> segments = new ArrayList<>();
        long[] initOffsetRef = new long[] { 0L };
        long[] segOffsetRef = new long[] { 0L };
        String pendingSegRange = null;

        for (String rawLine : playlistText.split("\\r?\\n")) {
            String line = rawLine.trim();
            if (line.isEmpty()) continue;
            if (line.startsWith("#EXT-X-KEY:")) {
                String upper = line.toUpperCase(Locale.ROOT);
                if (upper.contains("METHOD=") && !upper.contains("METHOD=NONE")) {
                    throw new IOException("Encrypted HLS stream is not downloadable");
                }
                continue;
            }
            if (line.startsWith("#EXT-X-MAP:")) {
                String mapUri = extractHlsAttrUri(line);
                if (mapUri != null && !mapUri.isEmpty()) {
                    String resolvedMap = new URL(baseMediaUrl, mapUri).toString();
                    String mapRange = null;
                    Matcher bm = Pattern.compile("BYTERANGE=\"([^\"]+)\"").matcher(line);
                    if (bm.find()) {
                        mapRange = parseHlsByteRangeSpec(bm.group(1), initOffsetRef);
                    }
                    initMapSpec = new HlsSegmentSpec(resolvedMap, mapRange);
                }
                continue;
            }
            if (line.startsWith("#EXT-X-BYTERANGE:")) {
                pendingSegRange = parseHlsByteRangeSpec(line.substring("#EXT-X-BYTERANGE:".length()), segOffsetRef);
                continue;
            }
            if (line.startsWith("#")) continue;

            String resolvedSeg = new URL(baseMediaUrl, line).toString();
            segments.add(new HlsSegmentSpec(resolvedSeg, pendingSegRange));
            pendingSegRange = null;
        }

        if (segments.isEmpty()) {
            throw new IOException("HLS playlist has no media segments");
        }

        long writtenBytes = 0L;
        long lastNotifyAt = 0L;
        boolean hasInitMap = (initMapSpec != null);
        boolean isMpegTs = false;
        String detectedMime = hasInitMap ? "audio/mp4" : "audio/mpeg";
        int totalSegments = segments.size();

        try (BufferedOutputStream bos = new BufferedOutputStream(new FileOutputStream(destFile), 128 * 1024)) {
            if (initMapSpec != null) {
                byte[] initBytes = fetchHlsBinaryWithRetry(
                    initMapSpec.url,
                    userAgent,
                    authToken,
                    appVersion,
                    initMapSpec.byteRangeHeader,
                    cleanTrackKey,
                    cancelFlag
                );
                if (initBytes.length > 0) {
                    bos.write(initBytes);
                    writtenBytes += initBytes.length;
                }
            }

            for (int i = 0; i < totalSegments; i++) {
                if (cancelFlag.get() || Thread.currentThread().isInterrupted()) {
                    throw new IOException("Download cancelled");
                }
                HlsSegmentSpec seg = segments.get(i);
                byte[] segBytes = fetchHlsBinaryWithRetry(
                    seg.url,
                    userAgent,
                    authToken,
                    appVersion,
                    seg.byteRangeHeader,
                    cleanTrackKey,
                    cancelFlag
                );
                if (segBytes.length == 0) continue;

                if (i == 0 && !hasInitMap) {
                    if (segBytes.length >= 188
                        && (segBytes[0] & 0xFF) == 0x47
                        && (segBytes.length < 376 || (segBytes[188] & 0xFF) == 0x47)) {
                        isMpegTs = true;
                        ByteArrayOutputStream probeOut = new ByteArrayOutputStream();
                        extractElementaryAudioFromMpegTs(segBytes, probeOut);
                        byte[] es = probeOut.toByteArray();
                        if (es.length >= 2 && (es[0] & 0xFF) == 0xFF && ((es[1] & 0xF6) == 0xF0)) {
                            detectedMime = "audio/aac";
                        } else {
                            detectedMime = "audio/mpeg";
                        }
                        if (es.length > 0) {
                            bos.write(es);
                            writtenBytes += es.length;
                        }
                        continue;
                    } else if (segBytes.length >= 8
                        && segBytes[4] == 'f' && segBytes[5] == 't' && segBytes[6] == 'y' && segBytes[7] == 'p') {
                        detectedMime = "audio/mp4";
                    } else if (segBytes.length >= 8
                        && segBytes[4] == 's' && segBytes[5] == 't' && segBytes[6] == 'y' && segBytes[7] == 'p') {
                        detectedMime = "audio/mp4";
                    } else if (segBytes.length >= 8
                        && segBytes[4] == 'm' && segBytes[5] == 'o' && segBytes[6] == 'o' && segBytes[7] == 'f') {
                        detectedMime = "audio/mp4";
                    } else {
                        detectedMime = "audio/mpeg";
                    }
                }

                if (isMpegTs) {
                    writtenBytes += extractElementaryAudioFromMpegTs(segBytes, bos);
                } else {
                    bos.write(segBytes);
                    writtenBytes += segBytes.length;
                }

                long now = System.currentTimeMillis();
                if (now - lastNotifyAt >= 180L || i == totalSegments - 1) {
                    lastNotifyAt = now;
                    int pct = Math.min(95, Math.max(1, (int) Math.round(((i + 1) * 94.0) / totalSegments)));
                    long estTotal = Math.round(writtenBytes * ((double) totalSegments / (i + 1)));
                    JSObject ev = new JSObject();
                    ev.put("trackId", trackId);
                    ev.put("bytesDownloaded", writtenBytes);
                    ev.put("totalBytes", Math.max(writtenBytes, estTotal));
                    ev.put("progress", pct);
                    notifyListeners("downloadProgress", ev);
                }
            }
            bos.flush();
        }

        if (writtenBytes <= 1024L) {
            throw new IOException("Downloaded HLS audio stream is empty");
        }
        return new HlsDownloadResult(writtenBytes, detectedMime);
    }

    private static long extractElementaryAudioFromMpegTs(byte[] tsData, OutputStream out) throws IOException {
        if (tsData == null || tsData.length < 188) return 0L;
        int start = -1;
        for (int i = 0; i <= tsData.length - 188; i++) {
            if ((tsData[i] & 0xFF) == 0x47 && (i + 188 >= tsData.length || (tsData[i + 188] & 0xFF) == 0x47)) {
                start = i;
                break;
            }
        }
        if (start < 0) return 0L;

        int pmtPid = -1;
        int audioPid = -1;
        Set<Integer> nonAudioPids = new HashSet<>();
        long totalWritten = 0L;
        for (int pos = start; pos + 188 <= tsData.length; pos += 188) {
            if ((tsData[pos] & 0xFF) != 0x47) continue;
            boolean pusi = (tsData[pos + 1] & 0x40) != 0;
            int pid = ((tsData[pos + 1] & 0x1F) << 8) | (tsData[pos + 2] & 0xFF);
            int afc = (tsData[pos + 3] & 0x30) >>> 4;
            if (afc == 0 || afc == 2) continue;

            int payloadIdx = pos + 4;
            if (afc == 3) {
                int afLen = tsData[payloadIdx] & 0xFF;
                payloadIdx += 1 + afLen;
            }
            int packetEnd = pos + 188;
            if (payloadIdx >= packetEnd) continue;

            if (pid == 0x0000) {
                if (pusi) {
                    int pointer = tsData[payloadIdx] & 0xFF;
                    int tableStart = payloadIdx + 1 + pointer;
                    if (tableStart + 12 < packetEnd && (tsData[tableStart] & 0xFF) == 0x00) {
                        int secLen = ((tsData[tableStart + 1] & 0x0F) << 8) | (tsData[tableStart + 2] & 0xFF);
                        int entryStart = tableStart + 8;
                        int entryEnd = Math.min(packetEnd - 4, tableStart + 3 + secLen - 4);
                        for (int p = entryStart; p + 4 <= entryEnd; p += 4) {
                            int progNum = ((tsData[p] & 0xFF) << 8) | (tsData[p + 1] & 0xFF);
                            int candidatePid = ((tsData[p + 2] & 0x1F) << 8) | (tsData[p + 3] & 0xFF);
                            if (progNum != 0) {
                                pmtPid = candidatePid;
                                break;
                            }
                        }
                    }
                }
                continue;
            }
            if (pid == 0x0001 || pid == 0x0002 || pid == 0x0011 || pid == 0x1FFF || (pmtPid != -1 && pid == pmtPid)) {
                continue;
            }

            if (pusi) {
                if (payloadIdx + 9 <= packetEnd
                    && tsData[payloadIdx] == 0x00
                    && tsData[payloadIdx + 1] == 0x00
                    && tsData[payloadIdx + 2] == 0x01) {
                    int streamId = tsData[payloadIdx + 3] & 0xFF;
                    // MPEG/AAC audio PES streams have stream_id 0xC0..0xDF
                    if ((streamId & 0xE0) != 0xC0) {
                        nonAudioPids.add(pid);
                        continue;
                    }
                    audioPid = pid;
                    int pesHeaderDataLen = tsData[payloadIdx + 8] & 0xFF;
                    payloadIdx += 9 + pesHeaderDataLen;
                    if (payloadIdx >= packetEnd) continue;
                }
            }

            if (nonAudioPids.contains(pid) || (audioPid != -1 && pid != audioPid)) {
                continue;
            }

            int len = packetEnd - payloadIdx;
            if (len > 0) {
                out.write(tsData, payloadIdx, len);
                totalWritten += len;
            }
        }
        return totalWritten;
    }

    private static final int MAX_RELAY_AUDIO_BYTES = 30 * 1024 * 1024;
    private static final int MAX_RELAY_COVER_BYTES = 1_572_864;

    private static boolean isAllowedRelayUploadUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            URL parsed = new URL(rawUrl.trim());
            String path = parsed.getPath();
            if (!"/api/devices/local-relay".equals(path)) return false;
            String scheme = parsed.getProtocol() != null ? parsed.getProtocol().toLowerCase(Locale.US) : "";
            if ("https".equals(scheme)) return true;
            if ("http".equals(scheme)) {
                String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.US) : "";
                return "localhost".equals(host)
                    || "127.0.0.1".equals(host)
                    || host.startsWith("10.")
                    || host.startsWith("192.168.")
                    || host.matches("^172\\.(1[6-9]|2\\d|3[0-1])\\..+");
            }
            return false;
        } catch (Exception ignored) {
            return false;
        }
    }

    private static boolean isAllowedLocalAudioFile(Context ctx, File candidate) {
        if (ctx == null || candidate == null) return false;
        try {
            File canonical = candidate.getCanonicalFile();
            if (!canonical.exists() || !canonical.isFile() || !canonical.canRead()) return false;
            String canonPath = canonical.getPath();

            String offlinePath = getPrivateOfflineDir(ctx).getCanonicalPath() + File.separator;
            if (canonPath.startsWith(offlinePath)) return true;

            File extOpenDir = new File(ctx.getCacheDir(), "external_open");
            String extOpenPath = extOpenDir.getCanonicalPath() + File.separator;
            if (canonPath.startsWith(extOpenPath)) return true;

            File extStorage = Environment.getExternalStorageDirectory();
            if (extStorage != null) {
                String extStoragePath = extStorage.getCanonicalPath() + File.separator;
                if (canonPath.startsWith(extStoragePath) && isSupportedAudioFileName(canonical.getName())) {
                    return true;
                }
            }
            return false;
        } catch (Exception ignored) {
            return false;
        }
    }

    @PluginMethod
    public void uploadLocalRelayTrack(PluginCall call) {
        final String rawUri = call.getString("uri", "");
        final String rawCoverUri = call.getString("coverUri", "");
        final String rawCoverB64 = call.getString("coverBase64", "");
        final String uploadUrl = call.getString("uploadUrl", "");
        final String authToken = call.getString("authToken", "");
        final String deviceId = call.getString("deviceId", "");
        final String title = call.getString("title", "Local Track");
        final String artistName = call.getString("artistName", "Local Device");
        final String album = call.getString("album", "Local Music");
        final double durationSec = call.getDouble("durationSec", 0.0);

        if (rawUri == null || rawUri.trim().isEmpty()) {
            call.reject("Missing audio URI");
            return;
        }
        if (deviceId == null || deviceId.trim().isEmpty()) {
            call.reject("Missing deviceId");
            return;
        }
        if (authToken == null || authToken.trim().isEmpty()) {
            call.reject("Authentication required for local relay upload");
            return;
        }
        if (!isAllowedRelayUploadUrl(uploadUrl)) {
            call.reject("Blocked invalid local relay upload URL");
            return;
        }

        ioExecutor.execute(() -> {
            HttpURLConnection conn = null;
            InputStream audioStream = null;
            try {
                Context ctx = getContext();
                ContentResolver resolver = ctx.getContentResolver();
                String trimmedUri = rawUri.trim();
                long knownSize = -1L;
                String audioFileName = "track.mp3";
                String audioMime = "application/octet-stream";

                if (trimmedUri.startsWith("content://")) {
                    if (!trimmedUri.startsWith("content://media/")) {
                        call.reject("Only MediaStore audio URIs can be relayed");
                        return;
                    }
                    Uri parsedUri = Uri.parse(trimmedUri);
                    String resolvedMime = resolver.getType(parsedUri);
                    if (resolvedMime != null && !resolvedMime.toLowerCase(Locale.US).startsWith("audio/")) {
                        call.reject("Selected URI is not an audio file");
                        return;
                    }
                    try (Cursor cursor = resolver.query(
                        parsedUri,
                        new String[]{ MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.SIZE },
                        null,
                        null,
                        null
                    )) {
                        if (cursor != null && cursor.moveToFirst()) {
                            int nameIdx = cursor.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME);
                            int sizeIdx = cursor.getColumnIndex(MediaStore.MediaColumns.SIZE);
                            if (nameIdx >= 0 && cursor.getString(nameIdx) != null) {
                                audioFileName = cursor.getString(nameIdx);
                            }
                            if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                                knownSize = cursor.getLong(sizeIdx);
                            }
                        }
                    } catch (Exception ignored) {}
                    if (resolvedMime == null && !isSupportedAudioFileName(audioFileName)) {
                        call.reject("Unsupported local audio file extension");
                        return;
                    }
                    if (resolvedMime != null) audioMime = resolvedMime;
                    if (knownSize > MAX_RELAY_AUDIO_BYTES) {
                        call.reject("Local audio exceeds 30 MB relay limit");
                        return;
                    }
                    audioStream = resolver.openInputStream(parsedUri);
                } else {
                    String pathPart = trimmedUri.startsWith("file://")
                        ? Uri.parse(trimmedUri).getPath()
                        : trimmedUri;
                    File localFile = pathPart != null ? new File(pathPart) : null;
                    if (localFile == null || !isAllowedLocalAudioFile(ctx, localFile)) {
                        call.reject("Blocked unauthorized local file path");
                        return;
                    }
                    File canonical = localFile.getCanonicalFile();
                    knownSize = canonical.length();
                    if (knownSize <= 0 || knownSize > MAX_RELAY_AUDIO_BYTES) {
                        call.reject("Local audio exceeds 30 MB relay limit");
                        return;
                    }
                    audioFileName = canonical.getName();
                    audioStream = new FileInputStream(canonical);
                }

                if (audioStream == null) {
                    call.reject("Unable to open local audio file");
                    return;
                }

                // Resolve optional cover image bytes safely within 1.5 MB budget
                byte[] coverBytes = null;
                if (rawCoverB64 != null && !rawCoverB64.trim().isEmpty()) {
                    try {
                        String b64 = rawCoverB64.trim();
                        int comma = b64.indexOf(',');
                        if (b64.startsWith("data:") && comma > 0) {
                            b64 = b64.substring(comma + 1);
                        }
                        byte[] decoded = Base64.decode(b64, Base64.DEFAULT);
                        if (decoded.length > 0 && decoded.length <= MAX_RELAY_COVER_BYTES) {
                            coverBytes = decoded;
                        }
                    } catch (Exception ignored) {}
                } else if (rawCoverUri != null && !rawCoverUri.trim().isEmpty()) {
                    String trimCover = rawCoverUri.trim();
                    if (trimCover.startsWith("content://media/")) {
                        try (InputStream cis = resolver.openInputStream(Uri.parse(trimCover))) {
                            if (cis != null) {
                                ByteArrayOutputStream cbos = new ByteArrayOutputStream();
                                byte[] cbuf = new byte[8192];
                                int cn;
                                int ctot = 0;
                                while ((cn = cis.read(cbuf)) > 0) {
                                    ctot += cn;
                                    if (ctot > MAX_RELAY_COVER_BYTES) {
                                        cbos.reset();
                                        break;
                                    }
                                    cbos.write(cbuf, 0, cn);
                                }
                                if (cbos.size() > 0) coverBytes = cbos.toByteArray();
                            }
                        } catch (Exception ignored) {}
                    } else if (trimCover.startsWith("file://") || trimCover.startsWith("/")) {
                        try {
                            String cp = trimCover.startsWith("file://") ? Uri.parse(trimCover).getPath() : trimCover;
                            if (cp != null) {
                                File cf = new File(cp).getCanonicalFile();
                                String offlinePath = getPrivateOfflineDir(ctx).getCanonicalPath() + File.separator;
                                if (cf.getPath().startsWith(offlinePath)) {
                                    coverBytes = readAllBytesLimited(cf, MAX_RELAY_COVER_BYTES);
                                }
                            }
                        } catch (Exception ignored) {}
                    }
                }

                String boundary = "----SoundifyRelay" + System.currentTimeMillis();
                conn = (HttpURLConnection) new URL(uploadUrl.trim()).openConnection();
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setDoInput(true);
                conn.setUseCaches(false);
                conn.setConnectTimeout(15_000);
                conn.setReadTimeout(45_000);
                conn.setChunkedStreamingMode(65_536);
                conn.setRequestProperty("Authorization", "Bearer " + authToken.trim());
                conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);

                try (BufferedOutputStream out = new BufferedOutputStream(conn.getOutputStream(), 65_536)) {
                    writeMultipartTextField(out, boundary, "deviceId", deviceId.trim());
                    writeMultipartTextField(out, boundary, "title", title != null ? title : "Local Track");
                    writeMultipartTextField(out, boundary, "artistName", artistName != null ? artistName : "Local Device");
                    writeMultipartTextField(out, boundary, "album", album != null ? album : "Local Music");
                    if (durationSec > 0) {
                        writeMultipartTextField(out, boundary, "durationSec", String.valueOf(Math.round(durationSec)));
                    }

                    String safeAudioName = audioFileName.replaceAll("[^a-zA-Z0-9._-]", "_");
                    String audioPartHeader = "--" + boundary + "\r\n"
                        + "Content-Disposition: form-data; name=\"audio\"; filename=\"" + safeAudioName + "\"\r\n"
                        + "Content-Type: " + audioMime + "\r\n\r\n";
                    out.write(audioPartHeader.getBytes(StandardCharsets.UTF_8));

                    byte[] buf = new byte[65_536];
                    long totalSent = 0L;
                    int n;
                    while ((n = audioStream.read(buf)) > 0) {
                        totalSent += n;
                        if (totalSent > MAX_RELAY_AUDIO_BYTES) {
                            throw new IOException("Audio exceeds 30 MB limit");
                        }
                        out.write(buf, 0, n);
                    }
                    out.write("\r\n".getBytes(StandardCharsets.UTF_8));

                    if (coverBytes != null && coverBytes.length > 0) {
                        String coverHeader = "--" + boundary + "\r\n"
                            + "Content-Disposition: form-data; name=\"cover\"; filename=\"cover.jpg\"\r\n"
                            + "Content-Type: image/jpeg\r\n\r\n";
                        out.write(coverHeader.getBytes(StandardCharsets.UTF_8));
                        out.write(coverBytes);
                        out.write("\r\n".getBytes(StandardCharsets.UTF_8));
                    }

                    String closing = "--" + boundary + "--\r\n";
                    out.write(closing.getBytes(StandardCharsets.UTF_8));
                    out.flush();
                }

                int code = conn.getResponseCode();
                InputStream respStream = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
                ByteArrayOutputStream respBuf = new ByteArrayOutputStream();
                if (respStream != null) {
                    byte[] rbuf = new byte[4096];
                    int rn;
                    while ((rn = respStream.read(rbuf)) > 0) {
                        respBuf.write(rbuf, 0, rn);
                    }
                    respStream.close();
                }
                String bodyStr = respBuf.toString(StandardCharsets.UTF_8.name());
                if (code < 200 || code >= 300) {
                    call.reject("Relay upload rejected (" + code + "): " + bodyStr);
                    return;
                }

                JSONObject json = new JSONObject(bodyStr);
                JSObject ret = new JSObject();
                ret.put("ok", json.optBoolean("ok", true));
                ret.put("relayId", json.optString("relayId", ""));
                ret.put("expiresAt", json.optLong("expiresAt", 0L));
                JSONObject trackJson = json.optJSONObject("track");
                if (trackJson != null) {
                    ret.put("track", JSObject.fromJSONObject(trackJson));
                }
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Failed to relay local track");
            } finally {
                if (audioStream != null) {
                    try { audioStream.close(); } catch (Exception ignored) {}
                }
                if (conn != null) {
                    try { conn.disconnect(); } catch (Exception ignored) {}
                }
            }
        });
    }

    private static void writeMultipartTextField(
        BufferedOutputStream out,
        String boundary,
        String name,
        String value
    ) throws IOException {
        String header = "--" + boundary + "\r\n"
            + "Content-Disposition: form-data; name=\"" + name + "\"\r\n\r\n"
            + (value != null ? value : "") + "\r\n";
        out.write(header.getBytes(StandardCharsets.UTF_8));
    }

    @Override
    protected void handleOnDestroy() {
        try {
            for (File f : pendingChunkUploads.values()) {
                if (f != null && f.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
            pendingChunkUploads.clear();
        } catch (Throwable ignored) {}
        try {
            ioExecutor.shutdownNow();
        } catch (Throwable ignored) {}
        try {
            downloadExecutor.shutdownNow();
        } catch (Throwable ignored) {}
        super.handleOnDestroy();
    }
}
