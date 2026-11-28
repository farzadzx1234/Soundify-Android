package com.soundify.app.media;

import android.content.Intent;
import android.media.MediaDescription;
import android.media.browse.MediaBrowser;
import android.media.session.MediaSession;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.service.media.MediaBrowserService;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.FileProvider;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Android Auto & Automotive MediaBrowserService exposing Soundify's active queue
 * and offline saved tracks to car infotainment screens cleanly while delegating
 * audio playback and lockscreen/car controls directly to SoundifyMediaService.
 */
public class SoundifyAutoBrowseService extends MediaBrowserService {

    private static final String ROOT_ID = "soundify_root";
    private static final String NODE_QUEUE = "soundify_queue";
    private static final String NODE_OFFLINE = "soundify_offline";

    private final SoundifyMediaService.SessionTokenListener tokenListener = token -> {
        if (token != null && getSessionToken() == null) {
            try {
                setSessionToken(token);
            } catch (Throwable ignored) {}
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        SoundifyMediaService.registerSessionTokenListener(tokenListener);
        attachActiveSessionTokenIfReady();
    }

    @Override
    public void onDestroy() {
        SoundifyMediaService.unregisterSessionTokenListener(tokenListener);
        super.onDestroy();
    }

    private void attachActiveSessionTokenIfReady() {
        SoundifyMediaService mediaService = SoundifyMediaService.getInstance();
        if (mediaService != null) {
            MediaSession.Token token = mediaService.getMediaSessionToken();
            if (token != null) {
                setSessionToken(token);
                return;
            }
        }
        try {
            Intent startIntent = new Intent(this, SoundifyMediaService.class);
            startIntent.setAction(SoundifyMediaService.ACTION_START_SERVICE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(startIntent);
            } else {
                startService(startIntent);
            }
        } catch (Throwable ignored) {}
    }

    @Nullable
    @Override
    public BrowserRoot onGetRoot(
        @NonNull String clientPackageName,
        int clientUid,
        @Nullable Bundle rootHints
    ) {
        attachActiveSessionTokenIfReady();
        Bundle extras = new Bundle();
        extras.putBoolean("android.media.browse.CONTENT_STYLE_SUPPORTED", true);
        extras.putInt("android.media.browse.CONTENT_STYLE_BROWSABLE_HINT", 1);
        extras.putInt("android.media.browse.CONTENT_STYLE_PLAYABLE_HINT", 1);
        return new BrowserRoot(ROOT_ID, extras);
    }

    @Override
    public void onLoadChildren(
        @NonNull String parentId,
        @NonNull Result<List<MediaBrowser.MediaItem>> result
    ) {
        attachActiveSessionTokenIfReady();
        List<MediaBrowser.MediaItem> items = new ArrayList<>();

        if (ROOT_ID.equals(parentId)) {
            items.add(new MediaBrowser.MediaItem(
                new MediaDescription.Builder()
                    .setMediaId(NODE_QUEUE)
                    .setTitle("Now Playing Queue")
                    .setSubtitle("Active playlist & mix")
                    .build(),
                MediaBrowser.MediaItem.FLAG_BROWSABLE
            ));
            items.add(new MediaBrowser.MediaItem(
                new MediaDescription.Builder()
                    .setMediaId(NODE_OFFLINE)
                    .setTitle("Downloaded Music")
                    .setSubtitle("Offline Soundify tracks")
                    .build(),
                MediaBrowser.MediaItem.FLAG_BROWSABLE
            ));
            result.sendResult(items);
            return;
        }

        if (NODE_QUEUE.equals(parentId)) {
            SoundifyMediaService mediaService = SoundifyMediaService.getInstance();
            if (mediaService != null) {
                List<SoundifyMediaService.BrowseTrackInfo> qItems = mediaService.getQueueEntriesForBrowse();
                for (SoundifyMediaService.BrowseTrackInfo entry : qItems) {
                    MediaDescription.Builder desc = new MediaDescription.Builder()
                        .setMediaId("queue:" + entry.id)
                        .setTitle(entry.title)
                        .setSubtitle(entry.artist);
                    if (entry.coverUrl != null && !entry.coverUrl.isEmpty() && !entry.coverUrl.startsWith("data:")) {
                        try {
                            desc.setIconUri(Uri.parse(entry.coverUrl));
                        } catch (Exception ignored) {}
                    }
                    items.add(new MediaBrowser.MediaItem(desc.build(), MediaBrowser.MediaItem.FLAG_PLAYABLE));
                }
            }
            result.sendResult(items);
            return;
        }

        if (NODE_OFFLINE.equals(parentId)) {
            File privateDir = new File(getFilesDir(), "soundify_offline");
            File[] files = privateDir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (!f.isFile() || !f.getName().endsWith(".mp3")) continue;
                    String baseName = f.getName().substring(0, f.getName().length() - 4);
                    String title = baseName;
                    String artist = "Soundify";
                    String trackId = baseName;
                    File metaFile = new File(privateDir, baseName + ".meta.json");
                    if (metaFile.exists()) {
                        try (FileInputStream fis = new FileInputStream(metaFile);
                             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                            byte[] buf = new byte[4096];
                            int n;
                            while ((n = fis.read(buf)) > 0) {
                                bos.write(buf, 0, n);
                            }
                            JSONObject meta = new JSONObject(new String(bos.toByteArray(), StandardCharsets.UTF_8));
                            trackId = meta.optString("trackId", baseName);
                            title = meta.optString("title", baseName);
                            artist = meta.optString("artist", "Soundify");
                        } catch (Exception ignored) {}
                    }
                    MediaDescription.Builder desc = new MediaDescription.Builder()
                        .setMediaId("offline:" + trackId)
                        .setTitle(title)
                        .setSubtitle(artist)
                        .setMediaUri(Uri.fromFile(f));
                    File coverFile = new File(privateDir, baseName + ".jpg");
                    if (coverFile.exists()) {
                        try {
                            Uri artUri = FileProvider.getUriForFile(
                                this,
                                getPackageName() + ".fileprovider",
                                coverFile
                            );
                            grantUriPermission(
                                "com.google.android.projection.gearhead",
                                artUri,
                                Intent.FLAG_GRANT_READ_URI_PERMISSION
                            );
                            desc.setIconUri(artUri);
                        } catch (Exception ignored) {
                            desc.setIconUri(Uri.fromFile(coverFile));
                        }
                    }
                    items.add(new MediaBrowser.MediaItem(desc.build(), MediaBrowser.MediaItem.FLAG_PLAYABLE));
                }
            }
            result.sendResult(items);
            return;
        }

        result.sendResult(items);
    }
}
