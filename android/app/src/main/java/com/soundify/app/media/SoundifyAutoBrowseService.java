package com.soundify.app.media;

import android.Manifest;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;

import androidx.annotation.DrawableRes;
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
import androidx.media3.session.CommandButton;
import androidx.media3.session.LibraryResult;
import androidx.media3.session.MediaConstants;
import androidx.media3.session.MediaLibraryService;
import androidx.media3.session.MediaSession;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionCommands;
import androidx.media3.session.SessionResult;

import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;
import com.soundify.app.MainActivity;
import com.soundify.app.R;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Flagship Media3 MediaLibraryService backing Android Auto & Automotive OS.
 *
 * Mirrors Soundify's phone experience inside Android Auto's Car Media Template:
 * - 4 Root Tabs (Home, Library, Downloads, Queue) with crisp vector icons
 * - Grid Artwork Cards + Section Group Headers matching Soundify's home & library
 * - Live Custom Player Controls (Like/Unlike, Shuffle, Repeat Off/All/One, Start Song Radio)
 * - Full Interactive Up-Next Queue Timeline & High-Res (512px) Artwork with Ambient Backdrop
 * - Cached FileProvider Content URI Prefetcher & Bilingual Persian/English Labels
 */
@OptIn(markerClass = UnstableApi.class)
public class SoundifyAutoBrowseService extends MediaLibraryService {

    public static final String ROOT_ID = "soundify_root";
    public static final String NODE_HOME = "soundify_home";
    public static final String NODE_LIBRARY = "soundify_library";
    public static final String NODE_DOWNLOADS = "soundify_downloads";
    public static final String NODE_QUEUE = "soundify_queue";

    public static final String NODE_LIKED = "soundify_liked";
    public static final String NODE_PLAYLISTS = "soundify_playlists";
    public static final String NODE_REPLAY = "soundify_replay";
    public static final String PREFIX_PLAYLIST = "pl:";

    public static final String CMD_TOGGLE_LIKE = "com.soundify.app.car.TOGGLE_LIKE";
    public static final String CMD_TOGGLE_SHUFFLE = "com.soundify.app.car.TOGGLE_SHUFFLE";
    public static final String CMD_CYCLE_REPEAT = "com.soundify.app.car.CYCLE_REPEAT";
    public static final String CMD_START_RADIO = "com.soundify.app.car.START_RADIO";

    private static final String CATALOG_FILENAME = "soundify_auto_catalog.json";
    private static final String ANDROID_AUTO_HOST_PKG = "com.google.android.projection.gearhead";
    private static final String AAOS_HOST_PKG = "com.google.android.apps.automotive.templates.host";

    private static volatile SoundifyAutoBrowseService activeInstance;

    @Nullable
    private MediaLibrarySession mediaLibrarySession;
    @Nullable
    private SoundifyBridgePlayer bridgePlayer;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService artworkExecutor = Executors.newFixedThreadPool(3);
    private final Set<String> inflightArtworkKeys = Collections.newSetFromMap(new ConcurrentHashMap<>());
    private final Set<String> failedArtworkKeys = Collections.newSetFromMap(new ConcurrentHashMap<>());

    private volatile CatalogData cachedCatalog = new CatalogData();
    private volatile long cachedCatalogLastModified = -1L;

    private final SoundifyMediaService.AutoStateListener stateListener = () -> {
        mainHandler.post(() -> {
            if (bridgePlayer != null) {
                bridgePlayer.refreshFromService();
            }
            if (mediaLibrarySession != null) {
                SoundifyMediaService svc = SoundifyMediaService.getInstance();
                SoundifyMediaService.AutoStateSnapshot snap = svc != null ? svc.getAutoStateSnapshot() : null;
                try {
                    mediaLibrarySession.setCustomLayout(buildCustomPlayerButtons(snap));
                } catch (Throwable ignored) {}
            }
        });
    };

    private static final class CatalogTrack {
        final String id;
        final String title;
        final String titleFa;
        final String artist;
        final String artistFa;
        final String album;
        final String coverUrl;
        final long durationMs;

        CatalogTrack(
            String id,
            String title,
            String titleFa,
            String artist,
            String artistFa,
            String album,
            String coverUrl,
            long durationMs
        ) {
            this.id = id;
            this.title = title;
            this.titleFa = titleFa;
            this.artist = artist;
            this.artistFa = artistFa;
            this.album = album;
            this.coverUrl = coverUrl;
            this.durationMs = durationMs;
        }
    }

    private static final class CatalogPlaylist {
        final String id;
        final String title;
        final String titleFa;
        final String coverUrl;
        final List<CatalogTrack> tracks;

        CatalogPlaylist(String id, String title, String titleFa, String coverUrl, List<CatalogTrack> tracks) {
            this.id = id;
            this.title = title;
            this.titleFa = titleFa;
            this.coverUrl = coverUrl;
            this.tracks = tracks;
        }
    }

    private static final class CatalogData {
        String lang = Locale.getDefault().getLanguage().startsWith("fa") ? "fa" : "en";
        String authToken = "";
        final List<CatalogTrack> recentTracks = new ArrayList<>();
        final List<CatalogTrack> homeTracks = new ArrayList<>();
        final List<CatalogTrack> likedTracks = new ArrayList<>();
        final List<CatalogTrack> replayTracks = new ArrayList<>();
        final List<CatalogPlaylist> playlists = new ArrayList<>();
    }

    public static void notifyCatalogUpdated() {
        SoundifyAutoBrowseService svc = activeInstance;
        if (svc == null) return;
        svc.mainHandler.post(svc::reloadCatalogAndNotifyCar);
    }

    private void reloadCatalogAndNotifyCar() {
        cachedCatalogLastModified = -1L;
        loadCatalogIfNeeded();
        if (mediaLibrarySession != null) {
            LibraryParams empty = new LibraryParams.Builder().build();
            try {
                mediaLibrarySession.notifyChildrenChanged(ROOT_ID, 4, empty);
                mediaLibrarySession.notifyChildrenChanged(NODE_HOME, 32, empty);
                mediaLibrarySession.notifyChildrenChanged(NODE_LIBRARY, 3, empty);
                mediaLibrarySession.notifyChildrenChanged(NODE_DOWNLOADS, 32, empty);
                mediaLibrarySession.notifyChildrenChanged(NODE_QUEUE, 32, empty);
            } catch (Throwable ignored) {}
        }
    }

    private static JSONObject readJsonFile(File file) throws Exception {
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

    private static void parseTrackArray(@Nullable JSONArray arr, @NonNull List<CatalogTrack> dest) {
        if (arr == null) return;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null) continue;
            String id = o.optString("id", "").trim();
            if (id.isEmpty()) continue;
            String title = o.optString("title", "Soundify");
            String titleFa = o.optString("titleFa", "");
            String artist = o.optString("artist", "Soundify");
            String artistFa = o.optString("artistFa", "");
            String album = o.optString("album", "");
            String cover = o.optString("coverUrl", "");
            long durSec = o.optLong("durationSec", 0L);
            dest.add(new CatalogTrack(id, title, titleFa, artist, artistFa, album, cover, durSec > 0 ? durSec * 1000L : 0L));
        }
    }

    private CatalogData loadCatalogIfNeeded() {
        File catalogFile = new File(getFilesDir(), CATALOG_FILENAME);
        if (!catalogFile.exists() || !catalogFile.isFile()) {
            return cachedCatalog;
        }
        long mod = catalogFile.lastModified();
        if (mod == cachedCatalogLastModified) {
            return cachedCatalog;
        }
        try {
            JSONObject obj = readJsonFile(catalogFile);
            CatalogData data = new CatalogData();
            String parsedLang = obj.optString("lang", "fa");
            data.lang = "en".equalsIgnoreCase(parsedLang) ? "en" : "fa";
            data.authToken = obj.optString("authToken", "");
            parseTrackArray(obj.optJSONArray("recentTracks"), data.recentTracks);
            parseTrackArray(obj.optJSONArray("homeTracks"), data.homeTracks);
            parseTrackArray(obj.optJSONArray("likedTracks"), data.likedTracks);
            parseTrackArray(obj.optJSONArray("replayTracks"), data.replayTracks);

            JSONArray pls = obj.optJSONArray("playlists");
            if (pls != null) {
                for (int i = 0; i < pls.length(); i++) {
                    JSONObject p = pls.optJSONObject(i);
                    if (p == null) continue;
                    String pid = p.optString("id", "").trim();
                    if (pid.isEmpty()) continue;
                    String title = p.optString("title", "Playlist");
                    String titleFa = p.optString("titleFa", "");
                    String cover = p.optString("coverUrl", "");
                    List<CatalogTrack> trks = new ArrayList<>();
                    parseTrackArray(p.optJSONArray("tracks"), trks);
                    if (cover.isEmpty() && !trks.isEmpty()) {
                        cover = trks.get(0).coverUrl;
                    }
                    data.playlists.add(new CatalogPlaylist(pid, title, titleFa, cover, trks));
                }
            }
            cachedCatalog = data;
            cachedCatalogLastModified = mod;
        } catch (Throwable ignored) {}
        return cachedCatalog;
    }

    private boolean isPersian() {
        return !"en".equalsIgnoreCase(loadCatalogIfNeeded().lang);
    }

    private String tr(String fa, String en) {
        return isPersian() ? fa : en;
    }

    private String pickText(String en, String fa) {
        if (isPersian() && fa != null && !fa.trim().isEmpty()) {
            return fa.trim();
        }
        if (en != null && !en.trim().isEmpty()) {
            return en.trim();
        }
        return fa != null && !fa.trim().isEmpty() ? fa.trim() : "Soundify";
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        loadCatalogIfNeeded();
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

        try {
            SoundifyMediaService svc = SoundifyMediaService.getInstance();
            mediaLibrarySession.setCustomLayout(
                buildCustomPlayerButtons(svc != null ? svc.getAutoStateSnapshot() : null)
            );
        } catch (Throwable ignored) {}
    }

    @Override
    public void onUpdateNotification(@NonNull MediaSession session, boolean startInForegroundRequired) {
        // This bound Auto bridge only mirrors playback. SoundifyMediaService owns
        // the foreground service and its single MediaStyle notification.
    }

    @Nullable
    @Override
    public MediaLibrarySession onGetSession(@NonNull MediaSession.ControllerInfo controllerInfo) {
        return mediaLibrarySession;
    }

    @Override
    public void onDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        SoundifyMediaService.unregisterAutoStateListener(stateListener);
        if (mediaLibrarySession != null) {
            mediaLibrarySession.release();
            mediaLibrarySession = null;
        }
        if (bridgePlayer != null) {
            bridgePlayer.release();
            bridgePlayer = null;
        }
        try {
            artworkExecutor.shutdownNow();
        } catch (Throwable ignored) {}
        super.onDestroy();
    }

    private ImmutableList<CommandButton> buildCustomPlayerButtons(
        @Nullable SoundifyMediaService.AutoStateSnapshot snap
    ) {
        boolean isLiked = snap != null && snap.isLiked;
        boolean shuffle = snap != null && snap.shuffle;
        String repeat = snap != null && snap.repeatMode != null ? snap.repeatMode : "off";

        CommandButton likeBtn = new CommandButton.Builder(
            isLiked ? CommandButton.ICON_HEART_FILLED : CommandButton.ICON_HEART_UNFILLED
        )
            .setSessionCommand(new SessionCommand(CMD_TOGGLE_LIKE, Bundle.EMPTY))
            .setCustomIconResId(isLiked ? R.drawable.ic_auto_heart_filled : R.drawable.ic_auto_heart_outline)
            .setDisplayName(isLiked ? tr("حذف از علاقه‌مندی", "Liked") : tr("لایک", "Like"))
            .setEnabled(true)
            .build();

        CommandButton shuffleBtn = new CommandButton.Builder(
            shuffle ? CommandButton.ICON_SHUFFLE_ON : CommandButton.ICON_SHUFFLE_OFF
        )
            .setSessionCommand(new SessionCommand(CMD_TOGGLE_SHUFFLE, Bundle.EMPTY))
            .setCustomIconResId(shuffle ? R.drawable.ic_auto_shuffle_on : R.drawable.ic_auto_shuffle_off)
            .setDisplayName(shuffle ? tr("پخش تصادفی روشن", "Shuffle On") : tr("پخش تصادفی", "Shuffle"))
            .setEnabled(true)
            .build();

        @DrawableRes int repeatRes = R.drawable.ic_auto_repeat_off;
        int repeatIcon = CommandButton.ICON_REPEAT_OFF;
        String repeatLabel = tr("تکرار خاموش", "Repeat Off");
        if ("one".equals(repeat)) {
            repeatRes = R.drawable.ic_auto_repeat_one;
            repeatIcon = CommandButton.ICON_REPEAT_ONE;
            repeatLabel = tr("تکرار همین آهنگ", "Repeat One");
        } else if ("all".equals(repeat)) {
            repeatRes = R.drawable.ic_auto_repeat_all;
            repeatIcon = CommandButton.ICON_REPEAT_ALL;
            repeatLabel = tr("تکرار صف", "Repeat All");
        }
        CommandButton repeatBtn = new CommandButton.Builder(repeatIcon)
            .setSessionCommand(new SessionCommand(CMD_CYCLE_REPEAT, Bundle.EMPTY))
            .setCustomIconResId(repeatRes)
            .setDisplayName(repeatLabel)
            .setEnabled(true)
            .build();

        CommandButton radioBtn = new CommandButton.Builder(CommandButton.ICON_RADIO)
            .setSessionCommand(new SessionCommand(CMD_START_RADIO, Bundle.EMPTY))
            .setCustomIconResId(R.drawable.ic_auto_radio)
            .setDisplayName(tr("رادیو آهنگ", "Song Radio"))
            .setEnabled(true)
            .build();

        return ImmutableList.of(likeBtn, shuffleBtn, repeatBtn, radioBtn);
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

    private Uri drawableResourceUri(@DrawableRes int resId) {
        return new Uri.Builder()
            .scheme(ContentResolver.SCHEME_ANDROID_RESOURCE)
            .authority(getPackageName())
            .appendPath(String.valueOf(resId))
            .build();
    }

    @Nullable
    private Uri exposeLocalFileForCar(@NonNull File file) {
        if (!file.exists() || !file.isFile() || file.length() <= 128L) return null;
        try {
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", file);
            grantUriPermission(ANDROID_AUTO_HOST_PKG, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            grantUriPermission(AAOS_HOST_PKG, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            return uri;
        } catch (Throwable ignored) {
            return Uri.fromFile(file);
        }
    }

    private Uri resolveCarArtworkUri(
        @NonNull String trackId,
        @Nullable String rawCoverUrl,
        @Nullable String notifyParentId
    ) {
        String safeId = trackId.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        if (safeId.isEmpty()) safeId = "unknown";

        File offlineCover = new File(new File(getFilesDir(), "soundify_offline"), safeId + ".jpg");
        Uri offlineUri = exposeLocalFileForCar(offlineCover);
        if (offlineUri != null) return offlineUri;

        File cacheCoverDir = new File(getCacheDir(), "auto_covers");
        File cachedCover = new File(cacheCoverDir, safeId + ".jpg");
        Uri cachedUri = exposeLocalFileForCar(cachedCover);
        if (cachedUri != null) return cachedUri;

        if (rawCoverUrl != null && !rawCoverUrl.trim().isEmpty() && !rawCoverUrl.startsWith("data:") && !rawCoverUrl.startsWith("blob:")) {
            String trimmed = rawCoverUrl.trim();
            if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
                if (!failedArtworkKeys.contains(safeId) && inflightArtworkKeys.add(safeId)) {
                    final String finalSafeId = safeId;
                    final String finalUrl = trimmed;
                    final String parentToNotify = notifyParentId;
                    try {
                        artworkExecutor.execute(() -> prefetchArtworkToCache(finalSafeId, finalUrl, parentToNotify));
                    } catch (Throwable ignored) {
                        inflightArtworkKeys.remove(finalSafeId);
                    }
                }
            }
        }
        return drawableResourceUri(R.drawable.auto_cover_placeholder);
    }

    private void prefetchArtworkToCache(
        @NonNull String safeId,
        @NonNull String coverUrl,
        @Nullable String notifyParentId
    ) {
        try {
            URL url = new URL(coverUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(6000);
            conn.setInstanceFollowRedirects(true);
            String token = loadCatalogIfNeeded().authToken;
            if (token != null && !token.isEmpty() && coverUrl.contains("soundify")) {
                conn.setRequestProperty("Authorization", "Bearer " + token);
            }
            conn.setRequestProperty(
                "User-Agent",
                "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
            );
            conn.setRequestProperty("Accept", "image/webp,image/jpeg,image/png,*/*");
            try {
                conn.connect();
                if (conn.getResponseCode() == 200) {
                    ByteArrayOutputStream raw = new ByteArrayOutputStream();
                    try (InputStream is = conn.getInputStream()) {
                        byte[] buf = new byte[8192];
                        int n;
                        int total = 0;
                        while ((n = is.read(buf)) > 0 && total < 4 * 1024 * 1024) {
                            raw.write(buf, 0, n);
                            total += n;
                        }
                    }
                    byte[] bytes = raw.toByteArray();
                    BitmapFactory.Options bounds = new BitmapFactory.Options();
                    bounds.inJustDecodeBounds = true;
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
                    int sample = 1;
                    int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
                    while (maxDim / sample > 512) {
                        sample *= 2;
                    }
                    BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
                    decodeOpts.inSampleSize = Math.max(1, sample);
                    Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, decodeOpts);
                    if (bmp != null) {
                        File cacheDir = new File(getCacheDir(), "auto_covers");
                        if (!cacheDir.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            cacheDir.mkdirs();
                        }
                        File outFile = new File(cacheDir, safeId + ".jpg");
                        try (FileOutputStream fos = new FileOutputStream(outFile)) {
                            bmp.compress(Bitmap.CompressFormat.JPEG, 88, fos);
                        }
                        bmp.recycle();
                        mainHandler.post(() -> {
                            try {
                                if (mediaLibrarySession != null) {
                                    LibraryParams emptyParams = new LibraryParams.Builder().build();
                                    if (notifyParentId != null) {
                                        mediaLibrarySession.notifyChildrenChanged(notifyParentId, 32, emptyParams);
                                    }
                                    if (!NODE_HOME.equals(notifyParentId)) {
                                        mediaLibrarySession.notifyChildrenChanged(NODE_HOME, 32, emptyParams);
                                    }
                                    if (!NODE_QUEUE.equals(notifyParentId)) {
                                        mediaLibrarySession.notifyChildrenChanged(NODE_QUEUE, 32, emptyParams);
                                    }
                                }
                                if (bridgePlayer != null) {
                                    bridgePlayer.refreshFromService();
                                }
                            } catch (Throwable ignored) {}
                        });
                        return;
                    }
                }
            } finally {
                conn.disconnect();
            }
            failedArtworkKeys.add(safeId);
        } catch (Throwable ignored) {
            failedArtworkKeys.add(safeId);
        } finally {
            inflightArtworkKeys.remove(safeId);
        }
    }

    private Bundle buildContentStyleExtras(int browsableStyle, int playableStyle, @Nullable String groupTitle) {
        Bundle b = new Bundle();
        b.putBoolean("android.media.browse.SEARCH_SUPPORTED", true);
        b.putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE, browsableStyle);
        b.putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE, playableStyle);
        if (groupTitle != null && !groupTitle.isEmpty()) {
            b.putString(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_GROUP_TITLE, groupTitle);
        }
        return b;
    }

    private MediaItem buildFolderItem(
        @NonNull String mediaId,
        @NonNull String title,
        @Nullable String subtitle,
        @Nullable Uri iconUri,
        int childBrowsableStyle,
        int childPlayableStyle,
        @Nullable String groupTitle
    ) {
        Bundle extras = buildContentStyleExtras(childBrowsableStyle, childPlayableStyle, groupTitle);
        MediaMetadata.Builder meta = new MediaMetadata.Builder()
            .setTitle(title)
            .setSubtitle(subtitle != null ? subtitle : "")
            .setIsBrowsable(true)
            .setIsPlayable(false)
            .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED)
            .setExtras(extras);
        if (iconUri != null) {
            meta.setArtworkUri(iconUri);
        }
        return new MediaItem.Builder()
            .setMediaId(mediaId)
            .setMediaMetadata(meta.build())
            .build();
    }

    private MediaItem buildPlayableItem(
        @NonNull String mediaId,
        @NonNull String title,
        @Nullable String artist,
        @Nullable Uri artUri,
        @Nullable Uri mediaUri,
        @Nullable String groupTitle
    ) {
        Bundle extras = new Bundle();
        if (groupTitle != null && !groupTitle.isEmpty()) {
            extras.putString(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_GROUP_TITLE, groupTitle);
        }
        MediaMetadata.Builder meta = new MediaMetadata.Builder()
            .setTitle(title)
            .setArtist(artist != null && !artist.isEmpty() ? artist : "Soundify")
            .setSubtitle(artist != null && !artist.isEmpty() ? artist : "Soundify")
            .setIsBrowsable(false)
            .setIsPlayable(true)
            .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
            .setExtras(extras);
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

    private List<MediaItem> collectQueueItems(@Nullable String groupTitle) {
        List<MediaItem> out = new ArrayList<>();
        SoundifyMediaService svc = SoundifyMediaService.getInstance();
        if (svc == null) return out;
        for (SoundifyMediaService.BrowseTrackInfo entry : svc.getQueueEntriesForBrowse()) {
            Uri artUri = resolveCarArtworkUri(entry.id, entry.coverUrl, NODE_QUEUE);
            out.add(buildPlayableItem(
                "queue:" + entry.id,
                entry.title != null && !entry.title.isEmpty() ? entry.title : "Soundify",
                entry.artist,
                artUri,
                null,
                groupTitle
            ));
        }
        return out;
    }

    private List<MediaItem> collectOfflineItems(@Nullable String groupTitle, String notifyParentId) {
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
                    JSONObject meta = readJsonFile(metaFile);
                    trackId = meta.optString("trackId", baseName);
                    title = meta.optString("title", baseName);
                    artist = meta.optString("artist", "Soundify");
                } catch (Exception ignored) {}
            }
            Uri artUri = null;
            File coverFile = new File(privateDir, baseName + ".jpg");
            if (coverFile.exists()) {
                artUri = exposeLocalFileForCar(coverFile);
            }
            if (artUri == null) {
                artUri = drawableResourceUri(R.drawable.auto_cover_placeholder);
            }
            out.add(buildPlayableItem("offline:" + trackId, title, artist, artUri, Uri.fromFile(f), groupTitle));
        }
        return out;
    }

    private List<MediaItem> collectLocalDeviceItems(@Nullable String groupTitle) {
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
            while (c.moveToNext() && out.size() < 60) {
                long id = c.getLong(idCol);
                Uri audioUri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id);
                String title = c.getString(titleCol);
                String artist = c.getString(artistCol);
                long albumId = c.getLong(albumCol);
                Uri artUri = albumId > 0
                    ? ContentUris.withAppendedId(Uri.parse("content://media/external/audio/albumart"), albumId)
                    : drawableResourceUri(R.drawable.auto_cover_placeholder);
                out.add(buildPlayableItem(
                    "local:" + audioUri.toString(),
                    title != null && !title.isEmpty() ? title : "Track",
                    artist != null && !artist.isEmpty() && !"<unknown>".equalsIgnoreCase(artist) ? artist : tr("آهنگ گوشی", "On Device"),
                    artUri,
                    audioUri,
                    groupTitle
                ));
            }
        } catch (Throwable ignored) {}
        return out;
    }

    private List<MediaItem> buildHomeChildren() {
        CatalogData data = loadCatalogIfNeeded();
        List<MediaItem> out = new ArrayList<>();

        String recentGroup = tr("پخش‌های اخیر", "Recently Played");
        for (int i = 0; i < Math.min(8, data.recentTracks.size()); i++) {
            CatalogTrack t = data.recentTracks.get(i);
            out.add(buildPlayableItem(
                "catalog:" + t.id,
                pickText(t.title, t.titleFa),
                pickText(t.artist, t.artistFa),
                resolveCarArtworkUri(t.id, t.coverUrl, NODE_HOME),
                null,
                recentGroup
            ));
        }

        String picksGroup = tr("پیشنهاد ساندیفای", "Quick Picks");
        for (int i = 0; i < Math.min(10, data.homeTracks.size()); i++) {
            CatalogTrack t = data.homeTracks.get(i);
            out.add(buildPlayableItem(
                "catalog:" + t.id,
                pickText(t.title, t.titleFa),
                pickText(t.artist, t.artistFa),
                resolveCarArtworkUri(t.id, t.coverUrl, NODE_HOME),
                null,
                picksGroup
            ));
        }

        String playlistsGroup = tr("پلی‌لیست‌ها و میکس‌ها", "Playlists & Mixes");
        for (int i = 0; i < Math.min(10, data.playlists.size()); i++) {
            CatalogPlaylist pl = data.playlists.get(i);
            Uri cover = pl.coverUrl != null && !pl.coverUrl.isEmpty()
                ? resolveCarArtworkUri("pl_" + pl.id, pl.coverUrl, NODE_HOME)
                : drawableResourceUri(R.drawable.ic_auto_playlist);
            out.add(buildFolderItem(
                PREFIX_PLAYLIST + pl.id,
                pickText(pl.title, pl.titleFa),
                pl.tracks.size() + " " + tr("آهنگ", "tracks"),
                cover,
                MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                playlistsGroup
            ));
        }

        // Graceful fallback if app catalog hasn't synced yet on cold Android Auto start
        if (out.isEmpty()) {
            out.addAll(collectQueueItems(tr("در حال پخش و صف", "Playing & Queue")));
            List<MediaItem> offline = collectOfflineItems(tr("آهنگ‌های آفلاین", "Offline Music"), NODE_HOME);
            for (int i = 0; i < Math.min(12, offline.size()); i++) {
                out.add(offline.get(i));
            }
            if (out.isEmpty()) {
                List<MediaItem> local = collectLocalDeviceItems(tr("آهنگ‌های دستگاه", "On Device"));
                for (int i = 0; i < Math.min(12, local.size()); i++) {
                    out.add(local.get(i));
                }
            }
        }
        return out;
    }

    private List<MediaItem> buildLibraryChildren() {
        CatalogData data = loadCatalogIfNeeded();
        List<MediaItem> out = new ArrayList<>();
        out.add(buildFolderItem(
            NODE_LIKED,
            tr("موردعلاقه‌ها", "Liked Songs"),
            data.likedTracks.size() + " " + tr("آهنگ", "songs"),
            drawableResourceUri(R.drawable.ic_auto_heart_filled),
            MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
            MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
            null
        ));
        out.add(buildFolderItem(
            NODE_PLAYLISTS,
            tr("پلی‌لیست‌های من", "My Playlists"),
            data.playlists.size() + " " + tr("پلی‌لیست", "playlists"),
            drawableResourceUri(R.drawable.ic_auto_playlist),
            MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM,
            MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
            null
        ));
        out.add(buildFolderItem(
            NODE_REPLAY,
            tr("پربازدیدترین‌ها", "Top Replay"),
            data.replayTracks.size() + " " + tr("آهنگ", "top tracks"),
            drawableResourceUri(R.drawable.ic_auto_home),
            MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
            MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
            null
        ));
        return out;
    }

    private List<MediaItem> buildTrackListForCatalog(
        @NonNull List<CatalogTrack> tracks,
        @NonNull String idPrefix,
        @NonNull String notifyParentId
    ) {
        List<MediaItem> out = new ArrayList<>();
        for (CatalogTrack t : tracks) {
            out.add(buildPlayableItem(
                idPrefix + t.id,
                pickText(t.title, t.titleFa),
                pickText(t.artist, t.artistFa),
                resolveCarArtworkUri(t.id, t.coverUrl, notifyParentId),
                null,
                null
            ));
        }
        return out;
    }

    private List<MediaItem> buildPlaylistsFolderChildren() {
        CatalogData data = loadCatalogIfNeeded();
        List<MediaItem> out = new ArrayList<>();
        for (CatalogPlaylist pl : data.playlists) {
            Uri cover = pl.coverUrl != null && !pl.coverUrl.isEmpty()
                ? resolveCarArtworkUri("pl_" + pl.id, pl.coverUrl, NODE_PLAYLISTS)
                : drawableResourceUri(R.drawable.ic_auto_playlist);
            out.add(buildFolderItem(
                PREFIX_PLAYLIST + pl.id,
                pickText(pl.title, pl.titleFa),
                pl.tracks.size() + " " + tr("آهنگ", "tracks"),
                cover,
                MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                null
            ));
        }
        return out;
    }

    private List<MediaItem> buildPlaylistTracksChildren(@NonNull String playlistId) {
        CatalogData data = loadCatalogIfNeeded();
        for (CatalogPlaylist pl : data.playlists) {
            if (pl.id.equals(playlistId)) {
                return buildTrackListForCatalog(
                    pl.tracks,
                    "playlist:" + pl.id + ":",
                    PREFIX_PLAYLIST + pl.id
                );
            }
        }
        return new ArrayList<>();
    }

    private List<MediaItem> buildDownloadsChildren() {
        List<MediaItem> out = new ArrayList<>();
        out.addAll(collectOfflineItems(tr("آهنگ‌های دانلودشده", "Downloaded Tracks"), NODE_DOWNLOADS));
        out.addAll(collectLocalDeviceItems(tr("حافظه دستگاه", "On Device")));
        return out;
    }

    private List<MediaItem> searchAllItems(@Nullable String query) {
        String q = query != null ? query.trim().toLowerCase(Locale.ROOT) : "";
        List<MediaItem> pool = new ArrayList<>();
        CatalogData data = loadCatalogIfNeeded();
        pool.addAll(collectQueueItems(null));
        pool.addAll(buildTrackListForCatalog(data.homeTracks, "catalog:", NODE_HOME));
        pool.addAll(buildTrackListForCatalog(data.recentTracks, "catalog:", NODE_HOME));
        pool.addAll(buildTrackListForCatalog(data.likedTracks, "catalog:", NODE_LIKED));
        pool.addAll(collectOfflineItems(null, NODE_DOWNLOADS));
        pool.addAll(collectLocalDeviceItems(null));

        Set<String> seenTitles = new HashSet<>();
        List<MediaItem> matches = new ArrayList<>();
        for (MediaItem item : pool) {
            CharSequence t = item.mediaMetadata.title;
            CharSequence a = item.mediaMetadata.artist;
            String ts = t != null ? t.toString().toLowerCase(Locale.ROOT) : "";
            String as = a != null ? a.toString().toLowerCase(Locale.ROOT) : "";
            String dedupKey = ts + "::" + as;
            if ((q.isEmpty() || ts.contains(q) || as.contains(q)) && seenTitles.add(dedupKey)) {
                matches.add(item);
                if (matches.size() >= 30) break;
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
            SessionCommands sessionCommands = MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS
                .buildUpon()
                .add(new SessionCommand(CMD_TOGGLE_LIKE, Bundle.EMPTY))
                .add(new SessionCommand(CMD_TOGGLE_SHUFFLE, Bundle.EMPTY))
                .add(new SessionCommand(CMD_CYCLE_REPEAT, Bundle.EMPTY))
                .add(new SessionCommand(CMD_START_RADIO, Bundle.EMPTY))
                .build();

            SoundifyMediaService svc = SoundifyMediaService.getInstance();
            SoundifyMediaService.AutoStateSnapshot snap = svc != null ? svc.getAutoStateSnapshot() : null;

            return new MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                .setAvailableSessionCommands(sessionCommands)
                .setAvailablePlayerCommands(MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS)
                .setCustomLayout(buildCustomPlayerButtons(snap))
                .build();
        }

        @NonNull
        @Override
        public ListenableFuture<SessionResult> onCustomCommand(
            @NonNull MediaSession session,
            @NonNull MediaSession.ControllerInfo controller,
            @NonNull SessionCommand customCommand,
            @NonNull Bundle args
        ) {
            SoundifyMediaService svc = SoundifyMediaService.getInstance();
            String action = customCommand.customAction;
            if (CMD_TOGGLE_LIKE.equals(action)) {
                if (svc != null) {
                    svc.toggleLikeFromCar();
                }
                return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_SUCCESS));
            }
            if (CMD_TOGGLE_SHUFFLE.equals(action)) {
                if (svc != null) {
                    SoundifyMediaService.AutoStateSnapshot snap = svc.getAutoStateSnapshot();
                    svc.setShuffleFromCar(!(snap != null && snap.shuffle));
                }
                return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_SUCCESS));
            }
            if (CMD_CYCLE_REPEAT.equals(action)) {
                if (svc != null) {
                    SoundifyMediaService.AutoStateSnapshot snap = svc.getAutoStateSnapshot();
                    String cur = snap != null && snap.repeatMode != null ? snap.repeatMode : "off";
                    String next = "off".equals(cur) ? "all" : ("all".equals(cur) ? "one" : "off");
                    svc.setRepeatFromCar(next);
                }
                return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_SUCCESS));
            }
            if (CMD_START_RADIO.equals(action)) {
                if (svc != null) {
                    svc.startSongRadioFromCar();
                }
                return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_SUCCESS));
            }
            return Futures.immediateFuture(new SessionResult(androidx.media3.session.SessionError.ERROR_NOT_SUPPORTED));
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
                MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                null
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
                children.add(buildFolderItem(
                    NODE_HOME,
                    tr("خانه", "Home"),
                    tr("پخش اخیر، پیشنهادها و میکس‌ها", "Recent plays, picks & mixes"),
                    drawableResourceUri(R.drawable.ic_auto_home),
                    MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM,
                    MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM,
                    null
                ));
                children.add(buildFolderItem(
                    NODE_LIBRARY,
                    tr("کتابخانه", "Library"),
                    tr("موردعلاقه‌ها، پلی‌لیست‌ها و ریپلی", "Liked songs, playlists & Replay"),
                    drawableResourceUri(R.drawable.ic_auto_library),
                    MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_CATEGORY_GRID_ITEM,
                    MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                    null
                ));
                children.add(buildFolderItem(
                    NODE_DOWNLOADS,
                    tr("دانلودها", "Downloads"),
                    tr("آفلاین و آهنگ‌های گوشی", "Offline & on-device audio"),
                    drawableResourceUri(R.drawable.ic_auto_downloads),
                    MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                    MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                    null
                ));
                children.add(buildFolderItem(
                    NODE_QUEUE,
                    tr("صف پخش", "Queue"),
                    tr("آهنگ‌های در حال پخش", "Up next & active queue"),
                    drawableResourceUri(R.drawable.ic_auto_queue),
                    MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                    MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                    null
                ));
            } else if (NODE_HOME.equals(parentId)) {
                children = buildHomeChildren();
            } else if (NODE_LIBRARY.equals(parentId)) {
                children = buildLibraryChildren();
            } else if (NODE_LIKED.equals(parentId)) {
                children = buildTrackListForCatalog(loadCatalogIfNeeded().likedTracks, "catalog:", NODE_LIKED);
            } else if (NODE_PLAYLISTS.equals(parentId)) {
                children = buildPlaylistsFolderChildren();
            } else if (NODE_REPLAY.equals(parentId)) {
                children = buildTrackListForCatalog(loadCatalogIfNeeded().replayTracks, "catalog:", NODE_REPLAY);
            } else if (parentId.startsWith(PREFIX_PLAYLIST)) {
                children = buildPlaylistTracksChildren(parentId.substring(PREFIX_PLAYLIST.length()));
            } else if (NODE_DOWNLOADS.equals(parentId)) {
                children = buildDownloadsChildren();
            } else if (NODE_QUEUE.equals(parentId)) {
                children = collectQueueItems(null);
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
        private final Handler handler;
        private volatile List<String> lastTimelineQueueIds = new ArrayList<>();
        private volatile int lastTimelineCurrentIndex = 0;

        SoundifyBridgePlayer(@NonNull Looper looper) {
            super(looper);
            this.handler = new Handler(looper);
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
                    Player.COMMAND_SEEK_TO_MEDIA_ITEM,
                    Player.COMMAND_GET_TIMELINE,
                    Player.COMMAND_SET_MEDIA_ITEM,
                    Player.COMMAND_CHANGE_MEDIA_ITEMS,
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

            List<SoundifyMediaService.BrowseTrackInfo> qEntries =
                svc != null ? svc.getQueueEntriesForBrowse() : Collections.emptyList();

            List<MediaItemData> playlistItems = new ArrayList<>();
            List<String> newQueueIds = new ArrayList<>();
            int resolvedCurrentIdx = 0;

            if (qEntries != null && !qEntries.isEmpty()) {
                String activeId = snap != null ? snap.trackId : "";
                for (int i = 0; i < Math.min(35, qEntries.size()); i++) {
                    SoundifyMediaService.BrowseTrackInfo entry = qEntries.get(i);
                    boolean isCurrent = !activeId.isEmpty() && activeId.equals(entry.id);
                    if (isCurrent) {
                        resolvedCurrentIdx = i;
                    }
                    MediaMetadata.Builder meta = new MediaMetadata.Builder()
                        .setTitle(isCurrent && snap != null ? snap.title : (entry.title != null ? entry.title : "Soundify"))
                        .setArtist(isCurrent && snap != null ? snap.artist : (entry.artist != null ? entry.artist : "Soundify"))
                        .setIsPlayable(true)
                        .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC);
                    if (isCurrent && snap != null && snap.album != null && !snap.album.isEmpty()) {
                        meta.setAlbumTitle(snap.album);
                    }
                    if (isCurrent && snap != null && snap.artworkData != null && snap.artworkData.length > 0) {
                        meta.setArtworkData(snap.artworkData, MediaMetadata.PICTURE_TYPE_FRONT_COVER);
                    }
                    if (isCurrent && snap != null && snap.artworkContentUri != null && !snap.artworkContentUri.isEmpty()) {
                        try {
                            meta.setArtworkUri(Uri.parse(snap.artworkContentUri));
                        } catch (Throwable ignored) {}
                    } else {
                        meta.setArtworkUri(resolveCarArtworkUri(entry.id, entry.coverUrl, NODE_QUEUE));
                    }

                    MediaMetadata builtMeta = meta.build();
                    playlistItems.add(
                        new MediaItemData.Builder(entry.id)
                            .setMediaItem(
                                new MediaItem.Builder()
                                    .setMediaId("queue:" + entry.id)
                                    .setMediaMetadata(builtMeta)
                                    .build()
                            )
                            .setMediaMetadata(builtMeta)
                            .setDurationUs(isCurrent && durMs != C.TIME_UNSET ? durMs * 1000L : C.TIME_UNSET)
                            .setIsSeekable(true)
                            .build()
                    );
                    newQueueIds.add(entry.id);
                }
            } else if (snap != null) {
                MediaMetadata.Builder meta = new MediaMetadata.Builder()
                    .setTitle(snap.title)
                    .setArtist(snap.artist)
                    .setAlbumTitle(snap.album)
                    .setIsPlayable(true)
                    .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC);
                if (snap.artworkData != null && snap.artworkData.length > 0) {
                    meta.setArtworkData(snap.artworkData, MediaMetadata.PICTURE_TYPE_FRONT_COVER);
                }
                if (snap.artworkContentUri != null && !snap.artworkContentUri.isEmpty()) {
                    try {
                        meta.setArtworkUri(Uri.parse(snap.artworkContentUri));
                    } catch (Throwable ignored) {}
                } else {
                    meta.setArtworkUri(resolveCarArtworkUri(snap.trackId, snap.coverUrl, NODE_QUEUE));
                }
                String safeId = snap.trackId.isEmpty() ? "soundify_current" : snap.trackId;
                MediaMetadata builtMeta = meta.build();
                playlistItems.add(
                    new MediaItemData.Builder(safeId)
                        .setMediaItem(
                            new MediaItem.Builder()
                                .setMediaId(safeId)
                                .setMediaMetadata(builtMeta)
                                .build()
                        )
                        .setMediaMetadata(builtMeta)
                        .setDurationUs(durMs != C.TIME_UNSET ? durMs * 1000L : C.TIME_UNSET)
                        .setIsSeekable(true)
                        .build()
                );
                newQueueIds.add(safeId);
            }

            lastTimelineQueueIds = newQueueIds;
            lastTimelineCurrentIndex = resolvedCurrentIdx;

            if (!playlistItems.isEmpty()) {
                builder.setPlaylist(playlistItems).setCurrentMediaItemIndex(resolvedCurrentIdx);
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
            List<String> ids = lastTimelineQueueIds;
            if ((seekCommand == Player.COMMAND_SEEK_TO_MEDIA_ITEM || mediaItemIndex != lastTimelineCurrentIndex)
                && mediaItemIndex >= 0
                && mediaItemIndex < ids.size()) {
                SoundifyMediaService svc = SoundifyMediaService.getInstance();
                String targetId = ids.get(mediaItemIndex);
                if (svc != null && targetId != null && !"soundify_current".equals(targetId)) {
                    svc.playFromCarMediaId("queue:" + targetId);
                    return Futures.immediateVoidFuture();
                }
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
