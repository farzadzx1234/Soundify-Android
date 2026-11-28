package com.soundify.app.media;

import android.content.Intent;
import android.media.session.MediaSession;
import android.net.Uri;
import android.os.Bundle;
import android.support.v4.media.MediaBrowserCompat;
import android.support.v4.media.MediaDescriptionCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.media.MediaBrowserServiceCompat;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Android Auto & Automotive MediaBrowserServiceCompat exposing Soundify's active queue
 * and offline saved tracks cleanly even when launched cold by Android Auto, while forwarding
 * active playback controls to SoundifyMediaService.
 */
public class SoundifyAutoBrowseService extends MediaBrowserServiceCompat {

    private static final String ROOT_ID = "soundify_root";
    private static final String NODE_QUEUE = "soundify_queue";
    private static final String NODE_OFFLINE = "soundify_offline";

    @Nullable
    private MediaSessionCompat fallbackSession;

    private final SoundifyMediaService.SessionTokenListener tokenListener = token -> {
        if (token != null && getSessionToken() == null) {
            try {
                setSessionToken(MediaSessionCompat.Token.fromToken(token));
            } catch (Throwable ignored) {}
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        SoundifyMediaService.registerSessionTokenListener(tokenListener);

        SoundifyMediaService mediaService = SoundifyMediaService.getInstance();
        if (mediaService != null) {
            MediaSession.Token frameworkToken = mediaService.getMediaSessionToken();
            if (frameworkToken != null) {
                try {
                    setSessionToken(MediaSessionCompat.Token.fromToken(frameworkToken));
                    return;
                } catch (Throwable ignored) {}
            }
        }

        // Always provide a valid non-null MediaSessionCompat.Token synchronously on cold bind
        // so Android Auto & Automotive launcher discovery never rejects the service.
        fallbackSession = new MediaSessionCompat(this, "SoundifyAutoBrowse");
        fallbackSession.setFlags(
            MediaSessionCompat.FLAG_HANDLES_MEDIA_BUTTONS
                | MediaSessionCompat.FLAG_HANDLES_TRANSPORT_CONTROLS
        );
        fallbackSession.setPlaybackState(
            new PlaybackStateCompat.Builder()
                .setActions(
                    PlaybackStateCompat.ACTION_PLAY
                        | PlaybackStateCompat.ACTION_PAUSE
                        | PlaybackStateCompat.ACTION_PLAY_PAUSE
                        | PlaybackStateCompat.ACTION_SKIP_TO_NEXT
                        | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS
                        | PlaybackStateCompat.ACTION_PLAY_FROM_MEDIA_ID
                        | PlaybackStateCompat.ACTION_PLAY_FROM_SEARCH
                )
                .setState(PlaybackStateCompat.STATE_PAUSED, 0L, 1.0f)
                .build()
        );
        fallbackSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                dispatchPlaybackAction(SoundifyMediaService.ACTION_PLAY, null);
            }

            @Override
            public void onPause() {
                dispatchPlaybackAction(SoundifyMediaService.ACTION_PAUSE, null);
            }

            @Override
            public void onSkipToNext() {
                dispatchPlaybackAction(SoundifyMediaService.ACTION_NEXT, null);
            }

            @Override
            public void onSkipToPrevious() {
                dispatchPlaybackAction(SoundifyMediaService.ACTION_PREV, null);
            }

            @Override
            public void onStop() {
                dispatchPlaybackAction(SoundifyMediaService.ACTION_STOP, null);
            }

            @Override
            public void onPlayFromMediaId(String mediaId, Bundle extras) {
                if (mediaId == null || mediaId.trim().isEmpty()) return;
                SoundifyMediaService active = SoundifyMediaService.getInstance();
                if (active != null) {
                    active.playFromCarMediaId(mediaId);
                    return;
                }
                Intent intent = new Intent(SoundifyAutoBrowseService.this, SoundifyMediaService.class);
                intent.setAction(SoundifyMediaService.ACTION_START_SERVICE);
                try {
                    ContextCompat.startForegroundService(SoundifyAutoBrowseService.this, intent);
                } catch (Throwable ignored) {}
                SoundifyMediaService.registerSessionTokenListener(new SoundifyMediaService.SessionTokenListener() {
                    @Override
                    public void onTokenReady(MediaSession.Token token) {
                        SoundifyMediaService svc = SoundifyMediaService.getInstance();
                        if (svc != null) {
                            svc.playFromCarMediaId(mediaId);
                        }
                        SoundifyMediaService.unregisterSessionTokenListener(this);
                    }
                });
            }

            @Override
            public void onPlayFromSearch(String query, Bundle extras) {
                SoundifyMediaService active = SoundifyMediaService.getInstance();
                if (active == null) {
                    onPlay();
                    return;
                }
                if (query == null || query.trim().isEmpty()) {
                    dispatchPlaybackAction(SoundifyMediaService.ACTION_PLAY, null);
                    return;
                }
                String q = query.trim().toLowerCase(java.util.Locale.ROOT);
                for (SoundifyMediaService.BrowseTrackInfo entry : active.getQueueEntriesForBrowse()) {
                    if ((entry.title != null && entry.title.toLowerCase(java.util.Locale.ROOT).contains(q))
                        || (entry.artist != null && entry.artist.toLowerCase(java.util.Locale.ROOT).contains(q))) {
                        active.playFromCarMediaId("queue:" + entry.id);
                        return;
                    }
                }
                File privateDir = new File(getFilesDir(), "soundify_offline");
                File[] files = privateDir.listFiles();
                if (files != null) {
                    for (File f : files) {
                        if (!f.isFile() || !f.getName().endsWith(".meta.json")) continue;
                        try {
                            JSONObject meta = readMetaJson(f);
                            String t = meta.optString("title", "").toLowerCase(java.util.Locale.ROOT);
                            String a = meta.optString("artist", "").toLowerCase(java.util.Locale.ROOT);
                            String tid = meta.optString("trackId", "");
                            if (!tid.isEmpty() && (t.contains(q) || a.contains(q))) {
                                active.playFromCarMediaId("offline:" + tid);
                                return;
                            }
                        } catch (Exception ignored) {}
                    }
                }
            }
        });
        fallbackSession.setActive(true);
        setSessionToken(fallbackSession.getSessionToken());
    }

    private void dispatchPlaybackAction(String action, @Nullable Bundle extras) {
        Intent intent = new Intent(this, SoundifyMediaService.class);
        intent.setAction(action);
        if (extras != null) {
            intent.putExtras(extras);
        }
        try {
            ContextCompat.startForegroundService(this, intent);
        } catch (Throwable ignored) {}
    }

    private static JSONObject readMetaJson(File metaFile) throws Exception {
        try (FileInputStream fis = new FileInputStream(metaFile);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = fis.read(buf)) > 0) {
                bos.write(buf, 0, n);
            }
            return new JSONObject(new String(bos.toByteArray(), StandardCharsets.UTF_8));
        }
    }

    @Override
    public void onDestroy() {
        SoundifyMediaService.unregisterSessionTokenListener(tokenListener);
        if (fallbackSession != null) {
            try {
                fallbackSession.setActive(false);
                fallbackSession.release();
            } catch (Throwable ignored) {}
            fallbackSession = null;
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public BrowserRoot onGetRoot(
        @NonNull String clientPackageName,
        int clientUid,
        @Nullable Bundle rootHints
    ) {
        Bundle extras = new Bundle();
        extras.putBoolean("android.media.browse.CONTENT_STYLE_SUPPORTED", true);
        extras.putInt("android.media.browse.CONTENT_STYLE_BROWSABLE_HINT", 1);
        extras.putInt("android.media.browse.CONTENT_STYLE_PLAYABLE_HINT", 1);
        return new BrowserRoot(ROOT_ID, extras);
    }

    @Override
    public void onLoadChildren(
        @NonNull String parentId,
        @NonNull Result<List<MediaBrowserCompat.MediaItem>> result
    ) {
        List<MediaBrowserCompat.MediaItem> items = new ArrayList<>();

        if (ROOT_ID.equals(parentId)) {
            items.add(new MediaBrowserCompat.MediaItem(
                new MediaDescriptionCompat.Builder()
                    .setMediaId(NODE_QUEUE)
                    .setTitle("Now Playing Queue")
                    .setSubtitle("Active playlist & mix")
                    .build(),
                MediaBrowserCompat.MediaItem.FLAG_BROWSABLE
            ));
            items.add(new MediaBrowserCompat.MediaItem(
                new MediaDescriptionCompat.Builder()
                    .setMediaId(NODE_OFFLINE)
                    .setTitle("Downloaded Music")
                    .setSubtitle("Offline Soundify tracks")
                    .build(),
                MediaBrowserCompat.MediaItem.FLAG_BROWSABLE
            ));
            result.sendResult(items);
            return;
        }

        if (NODE_QUEUE.equals(parentId)) {
            SoundifyMediaService mediaService = SoundifyMediaService.getInstance();
            if (mediaService != null) {
                List<SoundifyMediaService.BrowseTrackInfo> qItems = mediaService.getQueueEntriesForBrowse();
                for (SoundifyMediaService.BrowseTrackInfo entry : qItems) {
                    MediaDescriptionCompat.Builder desc = new MediaDescriptionCompat.Builder()
                        .setMediaId("queue:" + entry.id)
                        .setTitle(entry.title)
                        .setSubtitle(entry.artist);
                    if (entry.coverUrl != null && !entry.coverUrl.isEmpty() && !entry.coverUrl.startsWith("data:")) {
                        try {
                            desc.setIconUri(Uri.parse(entry.coverUrl));
                        } catch (Exception ignored) {}
                    }
                    items.add(new MediaBrowserCompat.MediaItem(desc.build(), MediaBrowserCompat.MediaItem.FLAG_PLAYABLE));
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
                        try {
                            JSONObject meta = readMetaJson(metaFile);
                            trackId = meta.optString("trackId", baseName);
                            title = meta.optString("title", baseName);
                            artist = meta.optString("artist", "Soundify");
                        } catch (Exception ignored) {}
                    }
                    MediaDescriptionCompat.Builder desc = new MediaDescriptionCompat.Builder()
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
                    items.add(new MediaBrowserCompat.MediaItem(desc.build(), MediaBrowserCompat.MediaItem.FLAG_PLAYABLE));
                }
            }
            result.sendResult(items);
            return;
        }

        result.sendResult(items);
    }
}
