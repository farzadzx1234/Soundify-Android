package com.soundify.app.media;

import android.Manifest;
import android.app.PendingIntent;
import android.content.ContentUris;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;
import android.provider.MediaStore;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.SimpleBasePlayer;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.LibraryResult;
import androidx.media3.session.MediaConstants;
import androidx.media3.session.MediaLibraryService;
import androidx.media3.session.MediaSession;

import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;
import com.soundify.app.MainActivity;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Genuine Media3 MediaLibraryService backing Android Auto & Automotive OS discovery,
 * matching MediaLibrarySession architecture while syncing live state cleanly with SoundifyMediaService.
 */
@OptIn(markerClass = UnstableApi.class)
public class SoundifyAutoBrowseService extends MediaLibraryService {

    private static final String ROOT_ID = "soundify_root";
    private static final String NODE_QUEUE = "soundify_queue";
    private static final String NODE_OFFLINE = "soundify_offline";
    private static final String NODE_LOCAL = "soundify_local";

    @Nullable
    private MediaLibrarySession mediaLibrarySession;
    @Nullable
    private SoundifyBridgePlayer bridgePlayer;

    private final SoundifyMediaService.AutoStateListener stateListener = () -> {
        if (bridgePlayer != null) {
            bridgePlayer.refreshFromService();
        }
    };

    private static JSONObject readMetaJson(File file) throws Exception {
        try (FileInputStream fis = new FileInputStream(file);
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
    public void onCreate() {
        super.onCreate();
        bridgePlayer = new SoundifyBridgePlayer(Looper.getMainLooper());
        SoundifyMediaService.registerAutoStateListener(stateListener);

        Intent launchIntent = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent sessionActivity = PendingIntent.getActivity(this, 0, launchIntent, flags);

        Bundle slotExtras = new Bundle();
        slotExtras.putBoolean(MediaConstants.EXTRAS_KEY_SLOT_RESERVATION_SEEK_TO_PREV, true);
        slotExtras.putBoolean(MediaConstants.EXTRAS_KEY_SLOT_RESERVATION_SEEK_TO_NEXT, true);

        mediaLibrarySession = new MediaLibrarySession.Builder(
            this,
            bridgePlayer,
            new SoundifyLibraryCallback()
        )
            .setId("soundify_auto_library")
            .setSessionActivity(sessionActivity)
            .setSessionExtras(slotExtras)
            .build();
    }

    @Nullable
    @Override
    public MediaLibrarySession onGetSession(@NonNull MediaSession.ControllerInfo controllerInfo) {
        return mediaLibrarySession;
    }

    @Override
    public void onDestroy() {
        SoundifyMediaService.unregisterAutoStateListener(stateListener);
        if (mediaLibrarySession != null) {
            mediaLibrarySession.release();
            mediaLibrarySession = null;
        }
        if (bridgePlayer != null) {
            bridgePlayer.release();
            bridgePlayer = null;
        }
        super.onDestroy();
    }

    private void dispatchPlaybackAction(@NonNull String action, @Nullable Bundle extras) {
        Intent intent = new Intent(this, SoundifyMediaService.class);
        intent.setAction(action);
        if (extras != null) {
            intent.putExtras(extras);
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && SoundifyMediaService.getInstance() == null) {
                ContextCompat.startForegroundService(this, intent);
            } else {
                startService(intent);
            }
        } catch (Throwable ignored) {}
    }

    private Bundle buildContentStyleExtras(int browsableStyle, int playableStyle) {
        Bundle b = new Bundle();
        b.putBoolean("android.media.browse.SEARCH_SUPPORTED", true);
        b.putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE, browsableStyle);
        b.putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE, playableStyle);
        return b;
    }

    private MediaItem buildFolderItem(String mediaId, String title, String subtitle) {
        return new MediaItem.Builder()
            .setMediaId(mediaId)
            .setMediaMetadata(
                new MediaMetadata.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setIsBrowsable(true)
                    .setIsPlayable(false)
                    .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED)
                    .build()
            )
            .build();
    }

    private MediaItem buildPlayableItem(
        @NonNull String mediaId,
        @NonNull String title,
        @Nullable String artist,
        @Nullable Uri artUri,
        @Nullable Uri mediaUri
    ) {
        MediaMetadata.Builder meta = new MediaMetadata.Builder()
            .setTitle(title)
            .setArtist(artist != null ? artist : "Soundify")
            .setSubtitle(artist != null ? artist : "Soundify")
            .setIsBrowsable(false)
            .setIsPlayable(true)
            .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC);
        if (artUri != null) {
            meta.setArtworkUri(artUri);
        }
        MediaItem.Builder item = new MediaItem.Builder()
            .setMediaId(mediaId)
            .setMediaMetadata(meta.build());
        if (mediaUri != null) {
            item.setUri(mediaUri);
        }
        return item.build();
    }

    private List<MediaItem> collectQueueItems() {
        List<MediaItem> out = new ArrayList<>();
        SoundifyMediaService svc = SoundifyMediaService.getInstance();
        if (svc == null) return out;
        for (SoundifyMediaService.BrowseTrackInfo entry : svc.getQueueEntriesForBrowse()) {
            Uri artUri = null;
            if (entry.coverUrl != null && !entry.coverUrl.isEmpty() && !entry.coverUrl.startsWith("data:")) {
                try {
                    artUri = Uri.parse(entry.coverUrl);
                } catch (Exception ignored) {}
            }
            out.add(buildPlayableItem(
                "queue:" + entry.id,
                entry.title != null && !entry.title.isEmpty() ? entry.title : "Soundify",
                entry.artist,
                artUri,
                null
            ));
        }
        return out;
    }

    private List<MediaItem> collectOfflineItems() {
        List<MediaItem> out = new ArrayList<>();
        File privateDir = new File(getFilesDir(), "soundify_offline");
        File[] files = privateDir.listFiles();
        if (files == null) return out;
        for (File f : files) {
            if (!f.isFile() || !f.getName().endsWith(".mp3") || f.length() <= 1024L) continue;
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
            Uri artUri = null;
            File coverFile = new File(privateDir, baseName + ".jpg");
            if (coverFile.exists()) {
                try {
                    artUri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", coverFile);
                    grantUriPermission(
                        "com.google.android.projection.gearhead",
                        artUri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                    );
                } catch (Exception ignored) {
                    artUri = Uri.fromFile(coverFile);
                }
            }
            out.add(buildPlayableItem("offline:" + trackId, title, artist, artUri, Uri.fromFile(f)));
        }
        return out;
    }

    private List<MediaItem> collectLocalDeviceItems() {
        List<MediaItem> out = new ArrayList<>();
        String perm = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? Manifest.permission.READ_MEDIA_AUDIO
            : Manifest.permission.READ_EXTERNAL_STORAGE;
        if (ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
            return out;
        }
        String[] projection = new String[] {
            MediaStore.Audio.Media._ID,
            MediaStore.Audio.Media.TITLE,
            MediaStore.Audio.Media.ARTIST,
            MediaStore.Audio.Media.ALBUM_ID,
            MediaStore.Audio.Media.DURATION
        };
        try (Cursor c = getContentResolver().query(
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
            projection,
            MediaStore.Audio.Media.IS_MUSIC + " != 0 AND " + MediaStore.Audio.Media.DURATION + " > 5000",
            null,
            MediaStore.Audio.Media.DATE_ADDED + " DESC"
        )) {
            if (c == null) return out;
            int idCol = c.getColumnIndexOrThrow(MediaStore.Audio.Media._ID);
            int titleCol = c.getColumnIndexOrThrow(MediaStore.Audio.Media.TITLE);
            int artistCol = c.getColumnIndexOrThrow(MediaStore.Audio.Media.ARTIST);
            int albumCol = c.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM_ID);
            while (c.moveToNext() && out.size() < 80) {
                long id = c.getLong(idCol);
                Uri audioUri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id);
                String title = c.getString(titleCol);
                String artist = c.getString(artistCol);
                long albumId = c.getLong(albumCol);
                Uri artUri = albumId > 0
                    ? ContentUris.withAppendedId(Uri.parse("content://media/external/audio/albumart"), albumId)
                    : null;
                out.add(buildPlayableItem(
                    "local:" + audioUri.toString(),
                    title != null && !title.isEmpty() ? title : "Track",
                    artist != null && !artist.isEmpty() && !"<unknown>".equalsIgnoreCase(artist) ? artist : "On Device",
                    artUri,
                    audioUri
                ));
            }
        } catch (Throwable ignored) {}
        return out;
    }

    private List<MediaItem> searchAllItems(@Nullable String query) {
        String q = query != null ? query.trim().toLowerCase(Locale.ROOT) : "";
        List<MediaItem> pool = new ArrayList<>();
        pool.addAll(collectQueueItems());
        pool.addAll(collectOfflineItems());
        pool.addAll(collectLocalDeviceItems());
        if (q.isEmpty()) return pool;
        List<MediaItem> matches = new ArrayList<>();
        for (MediaItem item : pool) {
            CharSequence t = item.mediaMetadata.title;
            CharSequence a = item.mediaMetadata.artist;
            String ts = t != null ? t.toString().toLowerCase(Locale.ROOT) : "";
            String as = a != null ? a.toString().toLowerCase(Locale.ROOT) : "";
            if (ts.contains(q) || as.contains(q)) {
                matches.add(item);
            }
        }
        return matches;
    }

    private final class SoundifyLibraryCallback implements MediaLibrarySession.Callback {

        @NonNull
        @Override
        public MediaSession.ConnectionResult onConnect(
            @NonNull MediaSession session,
            @NonNull MediaSession.ControllerInfo controller
        ) {
            return MediaSession.ConnectionResult.accept(
                MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS,
                MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS
            );
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<MediaItem>> onGetLibraryRoot(
            @NonNull MediaLibrarySession session,
            @NonNull MediaSession.ControllerInfo browser,
            @Nullable LibraryParams params
        ) {
            Bundle extras = buildContentStyleExtras(
                MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM
            );
            MediaItem rootItem = new MediaItem.Builder()
                .setMediaId(ROOT_ID)
                .setMediaMetadata(
                    new MediaMetadata.Builder()
                        .setTitle("Soundify")
                        .setIsBrowsable(true)
                        .setIsPlayable(false)
                        .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED)
                        .setExtras(extras)
                        .build()
                )
                .build();
            LibraryParams rootParams = new LibraryParams.Builder()
                .setExtras(extras)
                .build();
            return Futures.immediateFuture(LibraryResult.ofItem(rootItem, rootParams));
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> onGetChildren(
            @NonNull MediaLibrarySession session,
            @NonNull MediaSession.ControllerInfo browser,
            @NonNull String parentId,
            int page,
            int pageSize,
            @Nullable LibraryParams params
        ) {
            List<MediaItem> children;
            if (ROOT_ID.equals(parentId)) {
                children = new ArrayList<>();
                children.add(buildFolderItem(NODE_QUEUE, "Now Playing Queue", "Active playlist & mix"));
                children.add(buildFolderItem(NODE_OFFLINE, "Downloaded Music", "Offline Soundify tracks"));
                children.add(buildFolderItem(NODE_LOCAL, "Device Audio", "Local songs on your phone"));
            } else if (NODE_QUEUE.equals(parentId)) {
                children = collectQueueItems();
            } else if (NODE_OFFLINE.equals(parentId)) {
                children = collectOfflineItems();
            } else if (NODE_LOCAL.equals(parentId)) {
                children = collectLocalDeviceItems();
            } else {
                children = new ArrayList<>();
            }

            int safePage = Math.max(0, page);
            int safeSize = Math.max(1, pageSize);
            int from = safePage * safeSize;
            List<MediaItem> paged = from >= children.size()
                ? new ArrayList<>()
                : children.subList(from, Math.min(children.size(), from + safeSize));

            return Futures.immediateFuture(LibraryResult.ofItemList(ImmutableList.copyOf(paged), params));
        }

        @NonNull
        @Override
        public ListenableFuture<List<MediaItem>> onAddMediaItems(
            @NonNull MediaSession mediaSession,
            @NonNull MediaSession.ControllerInfo controller,
            @NonNull List<MediaItem> mediaItems
        ) {
            return Futures.immediateFuture(mediaItems);
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<Void>> onSearch(
            @NonNull MediaLibrarySession session,
            @NonNull MediaSession.ControllerInfo browser,
            @NonNull String query,
            @Nullable LibraryParams params
        ) {
            int count = searchAllItems(query).size();
            session.notifySearchResultChanged(browser, query, count, params);
            return Futures.immediateFuture(LibraryResult.ofVoid(params));
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> onGetSearchResult(
            @NonNull MediaLibrarySession session,
            @NonNull MediaSession.ControllerInfo browser,
            @NonNull String query,
            int page,
            int pageSize,
            @Nullable LibraryParams params
        ) {
            List<MediaItem> hits = searchAllItems(query);
            int from = Math.max(0, page) * Math.max(1, pageSize);
            List<MediaItem> paged = from >= hits.size()
                ? new ArrayList<>()
                : hits.subList(from, Math.min(hits.size(), from + Math.max(1, pageSize)));
            return Futures.immediateFuture(LibraryResult.ofItemList(ImmutableList.copyOf(paged), params));
        }
    }

    private final class SoundifyBridgePlayer extends SimpleBasePlayer {
        private final android.os.Handler handler;

        SoundifyBridgePlayer(@NonNull Looper looper) {
            super(looper);
            this.handler = new android.os.Handler(looper);
        }

        void refreshFromService() {
            handler.post(this::invalidateState);
        }

        @NonNull
        @Override
        protected State getState() {
            SoundifyMediaService svc = SoundifyMediaService.getInstance();
            SoundifyMediaService.AutoStateSnapshot snap = svc != null ? svc.getAutoStateSnapshot() : null;

            boolean playing = snap != null && snap.isPlaying;
            long posMs = snap != null ? Math.max(0L, snap.positionMs) : 0L;
            long durMs = snap != null && snap.durationMs > 0 ? snap.durationMs : C.TIME_UNSET;
            float speed = snap != null && snap.playbackSpeed > 0 ? snap.playbackSpeed : 1.0f;
            boolean shuffle = snap != null && snap.shuffle;
            int repeatMode = Player.REPEAT_MODE_OFF;
            if (snap != null) {
                if ("one".equals(snap.repeatMode)) repeatMode = Player.REPEAT_MODE_ONE;
                else if ("all".equals(snap.repeatMode)) repeatMode = Player.REPEAT_MODE_ALL;
            }

            Player.Commands commands = new Player.Commands.Builder()
                .addAll(
                    Player.COMMAND_PLAY_PAUSE,
                    Player.COMMAND_PREPARE,
                    Player.COMMAND_STOP,
                    Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
                    Player.COMMAND_SEEK_TO_NEXT,
                    Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                    Player.COMMAND_SEEK_TO_PREVIOUS,
                    Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
                    Player.COMMAND_SET_MEDIA_ITEM,
                    Player.COMMAND_SET_SHUFFLE_MODE,
                    Player.COMMAND_SET_REPEAT_MODE,
                    Player.COMMAND_GET_CURRENT_MEDIA_ITEM,
                    Player.COMMAND_GET_METADATA
                )
                .build();

            State.Builder builder = new State.Builder()
                .setAvailableCommands(commands)
                .setPlayWhenReady(playing, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
                .setPlaybackState(snap != null && !snap.trackId.isEmpty() ? Player.STATE_READY : Player.STATE_IDLE)
                .setPlaybackParameters(new PlaybackParameters(speed))
                .setRepeatMode(repeatMode)
                .setShuffleModeEnabled(shuffle)
                .setContentPositionMs(posMs);

            if (snap != null) {
                MediaMetadata.Builder meta = new MediaMetadata.Builder()
                    .setTitle(snap.title)
                    .setArtist(snap.artist)
                    .setAlbumTitle(snap.album)
                    .setIsPlayable(true);
                if (snap.coverUrl != null && !snap.coverUrl.isEmpty() && !snap.coverUrl.startsWith("data:")) {
                    try {
                        meta.setArtworkUri(Uri.parse(snap.coverUrl));
                    } catch (Exception ignored) {}
                }
                MediaItemData itemData = new MediaItemData.Builder(
                    snap.trackId.isEmpty() ? "soundify_current" : snap.trackId
                )
                    .setMediaItem(
                        new MediaItem.Builder()
                            .setMediaId(snap.trackId.isEmpty() ? "soundify_current" : snap.trackId)
                            .setMediaMetadata(meta.build())
                            .build()
                    )
                    .setMediaMetadata(meta.build())
                    .setDurationUs(durMs != C.TIME_UNSET ? durMs * 1000L : C.TIME_UNSET)
                    .setIsSeekable(true)
                    .build();
                builder.setPlaylist(ImmutableList.of(itemData)).setCurrentMediaItemIndex(0);
            }

            return builder.build();
        }

        @NonNull
        @Override
        protected ListenableFuture<?> handleSetPlayWhenReady(boolean playWhenReady) {
            dispatchPlaybackAction(
                playWhenReady ? SoundifyMediaService.ACTION_PLAY : SoundifyMediaService.ACTION_PAUSE,
                null
            );
            return Futures.immediateVoidFuture();
        }

        @NonNull
        @Override
        protected ListenableFuture<?> handlePrepare() {
            return Futures.immediateVoidFuture();
        }

        @NonNull
        @Override
        protected ListenableFuture<?> handleStop() {
            dispatchPlaybackAction(SoundifyMediaService.ACTION_STOP, null);
            return Futures.immediateVoidFuture();
        }

        @NonNull
        @Override
        protected ListenableFuture<?> handleSeek(int mediaItemIndex, long positionMs, int seekCommand) {
            if (seekCommand == Player.COMMAND_SEEK_TO_NEXT || seekCommand == Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM) {
                dispatchPlaybackAction(SoundifyMediaService.ACTION_NEXT, null);
                return Futures.immediateVoidFuture();
            }
            if (seekCommand == Player.COMMAND_SEEK_TO_PREVIOUS || seekCommand == Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM) {
                dispatchPlaybackAction(SoundifyMediaService.ACTION_PREV, null);
                return Futures.immediateVoidFuture();
            }
            Bundle extras = new Bundle();
            extras.putDouble("position", Math.max(0L, positionMs) / 1000.0);
            dispatchPlaybackAction(SoundifyMediaService.ACTION_SEEK, extras);
            return Futures.immediateVoidFuture();
        }

        @NonNull
        @Override
        protected ListenableFuture<?> handleSetMediaItems(
            @NonNull List<MediaItem> mediaItems,
            int startIndex,
            long startPositionMs
        ) {
            if (!mediaItems.isEmpty()) {
                int idx = Math.max(0, Math.min(startIndex, mediaItems.size() - 1));
                String mediaId = mediaItems.get(idx).mediaId;
                SoundifyMediaService svc = SoundifyMediaService.getInstance();
                if (svc != null) {
                    svc.playFromCarMediaId(mediaId);
                } else {
                    Bundle extras = new Bundle();
                    extras.putString("mediaId", mediaId);
                    dispatchPlaybackAction(SoundifyMediaService.ACTION_PLAY_CAR_MEDIA_ID, extras);
                }
            }
            return Futures.immediateVoidFuture();
        }

        @NonNull
        @Override
        protected ListenableFuture<?> handleSetShuffleModeEnabled(boolean shuffleModeEnabled) {
            SoundifyMediaService svc = SoundifyMediaService.getInstance();
            if (svc != null) {
                svc.setShuffleFromCar(shuffleModeEnabled);
            }
            return Futures.immediateVoidFuture();
        }

        @NonNull
        @Override
        protected ListenableFuture<?> handleSetRepeatMode(int repeatMode) {
            SoundifyMediaService svc = SoundifyMediaService.getInstance();
            if (svc != null) {
                String mode = repeatMode == Player.REPEAT_MODE_ONE
                    ? "one"
                    : (repeatMode == Player.REPEAT_MODE_ALL ? "all" : "off");
                svc.setRepeatFromCar(mode);
            }
            return Futures.immediateVoidFuture();
        }
    }
}
