package com.soundify.app.media;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Binder;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Base64;
import android.view.KeyEvent;

import androidx.core.content.FileProvider;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.database.StandaloneDatabaseProvider;
import androidx.media3.datasource.BaseDataSource;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.datasource.TransferListener;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.CacheKeyFactory;
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor;
import androidx.media3.datasource.cache.SimpleCache;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy;
import androidx.media3.extractor.DefaultExtractorsFactory;
import androidx.media3.extractor.mp3.Mp3Extractor;

import com.getcapacitor.JSObject;
import com.soundify.app.MainActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Soundify Android Foreground Media Service
 *
 * Implements:
 * - Ongoing media foreground service with FOREGROUND_SERVICE_MEDIA_PLAYBACK (Android 14+ strict compliant)
 * - PowerManager.WakeLock for uninterrupted audio playback in Doze mode
 * - Platform MediaSession with Lockscreen controls, Quick Settings shade media widget, and seekbar
 * - Audio Focus management (loss, transient loss on phone calls, ducking on navigation, gain resumption)
 * - Becoming Noisy broadcast receiver (auto-pauses on headphone / Bluetooth disconnection)
 * - Hardware media buttons & Bluetooth AVRCP headset control
 */
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
public class SoundifyMediaService extends Service {

    public static final String ACTION_START_SERVICE = "com.soundify.app.action.START_SERVICE";
    public static final String ACTION_SYNC_STATE = "com.soundify.app.action.SYNC_STATE";
    public static final String ACTION_PLAY = "com.soundify.app.action.PLAY";
    public static final String ACTION_PAUSE = "com.soundify.app.action.PAUSE";
    public static final String ACTION_PLAY_PAUSE = "com.soundify.app.action.PLAY_PAUSE";
    public static final String ACTION_NEXT = "com.soundify.app.action.NEXT";
    public static final String ACTION_PREV = "com.soundify.app.action.PREV";
    public static final String ACTION_STOP = "com.soundify.app.action.STOP";
    public static final String ACTION_SEEK = "com.soundify.app.action.SEEK";
    public static final String ACTION_UPDATE_METADATA = "com.soundify.app.action.UPDATE_METADATA";
    public static final String ACTION_PLAY_NATIVE_STREAM = "com.soundify.app.action.PLAY_NATIVE_STREAM";
    public static final String ACTION_PLAY_CAR_MEDIA_ID = "com.soundify.app.action.PLAY_CAR_MEDIA_ID";
    public static final String ACTION_MEDIA_BUTTON = "android.intent.action.MEDIA_BUTTON";

    private static final String APP_USER_AGENT = "Soundify-Android/1.4.27";
    private static final String APP_VERSION_HEADER = "1.4.27";

    private static final String CHANNEL_ID = "soundify_media_playback";
    private static final String PREFS_PLAYBACK_SNAPSHOT = "soundify_playback_snapshot";
    private static final int NOTIFICATION_ID = 2001;
    private static final String WAKE_LOCK_TAG = "Soundify:MediaPlaybackWakeLock";
    private static final String WIFI_LOCK_TAG = "Soundify:MediaPlaybackWifiLock";
    private static final String DEFAULT_BASE_URL = "https://soundify.mashhad-ix.ir";

    private static SoundifyMediaService instance;

    private MediaSession mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executorService = Executors.newSingleThreadExecutor();
    private final ExecutorService artworkExecutor = Executors.newFixedThreadPool(2);
    private final ExecutorService queueResolverExecutor = Executors.newCachedThreadPool();
    private final ExecutorService autoMixAnalyzerExecutor = Executors.newSingleThreadExecutor();

    private boolean isPlaying = false;
    private boolean isForeground = false;
    private boolean wasPlayingBeforeTransientLoss = false;
    private boolean isBecomingNoisyRegistered = false;

    private String currentTitle = "Soundify";
    private String currentArtist = "";
    private String currentAlbum = "";
    private String currentCoverUrl = "";
    private String currentTrackId = "";
    private String currentCarLyricLine = "";

    private static final class NativeLyricLine {
        final long timeMs;
        final String text;
        NativeLyricLine(long timeMs, String text) {
            this.timeMs = timeMs;
            this.text = text;
        }
    }

    private static final long MIN_CAR_LYRIC_INTERVAL_MS = 750L;
    private static final long AVRCP_LYRIC_LEAD_MS = 320L;
    private static final long PLAYBACK_STATE_HEARTBEAT_MS = 5000L;
    private static final long BLUETOOTH_STATE_CACHE_TTL_MS = 2000L;
    private static final int MAX_CAR_LYRIC_LENGTH = 64;
    private static final int MAX_AVRCP_META_LENGTH = 96;

    private List<NativeLyricLine> nativeSyncedLyrics = new ArrayList<>();
    private String nativeSyncedLyricsTrackId = "";
    private long nativeLyricsOffsetMs = 0L;
    private volatile boolean carLiveLyricsEnabled = true;
    private volatile boolean smartTrackBufferingEnabled = false;
    private static final String PREF_KEY_SMART_TRACK_BUFFERING = "smart_track_buffering";
    private static final long SMART_TRACK_CACHE_MAX_BYTES = 512L * 1024L * 1024L;
    private static final Object SMART_CACHE_LOCK = new Object();
    private static SimpleCache smartTrackCache = null;
    private static StandaloneDatabaseProvider smartTrackCacheDb = null;
    private static final Set<String> VOLATILE_CACHE_QUERY_KEYS = new java.util.HashSet<>(java.util.Arrays.asList(
        "token", "sig", "signature", "lsig", "expire", "pot", "n", "ip", "ipbits",
        "mn", "ms", "mv", "mt", "mh", "sparams", "key", "txp", "ei", "lsparams", "appversion"
    ));
    private volatile String nativeLyricsFetchingTrackId = "";
    private long lastCarLyricPushElapsedMs = 0L;
    private long lastBluetoothCheckElapsedMs = 0L;
    private long lastPlaybackPosAnchorMs = 0L;
    private long lastPlaybackAnchorElapsedMs = 0L;
    private long lastLiveSnapshotCommitElapsedMs = 0L;

    public static void saveClientSnapshotJson(Context ctx, String stateJson) {
        saveClientSnapshotJson(ctx, stateJson, false);
    }

    public static void saveClientSnapshotJson(Context ctx, String stateJson, boolean syncCommit) {
        if (ctx == null || stateJson == null || stateJson.isEmpty()) return;
        try {
            android.content.SharedPreferences.Editor editor = ctx.getSharedPreferences(PREFS_PLAYBACK_SNAPSHOT, MODE_PRIVATE)
                .edit()
                .putString("client_snapshot_json", stateJson)
                .putLong("client_updated_at", System.currentTimeMillis());
            if (syncCommit) {
                editor.commit();
            } else {
                editor.apply();
            }
        } catch (Throwable ignored) {}
    }

    public static void saveLivePositionSnapshot(
        Context ctx,
        String trackId,
        String title,
        String artist,
        String coverUrl,
        double positionSec,
        double durationSec
    ) {
        saveLivePositionSnapshot(ctx, trackId, title, artist, coverUrl, positionSec, durationSec, true);
    }

    public static void saveLivePositionSnapshot(
        Context ctx,
        String trackId,
        String title,
        String artist,
        String coverUrl,
        double positionSec,
        double durationSec,
        boolean syncCommit
    ) {
        if (ctx == null || trackId == null || trackId.trim().isEmpty()) return;
        try {
            double safePos = Double.isFinite(positionSec) && positionSec >= 0.0 ? positionSec : 0.0;
            double safeDur = Double.isFinite(durationSec) && durationSec > 0.0 ? durationSec : 0.0;
            android.content.SharedPreferences.Editor editor = ctx.getSharedPreferences(PREFS_PLAYBACK_SNAPSHOT, MODE_PRIVATE)
                .edit()
                .putString("live_track_id", trackId.trim())
                .putString("live_title", title != null ? title : "")
                .putString("live_artist", artist != null ? artist : "")
                .putString("live_cover_url", coverUrl != null ? coverUrl : "")
                .putFloat("live_position_sec", (float) safePos)
                .putFloat("live_duration_sec", (float) safeDur)
                .putLong("live_updated_at", System.currentTimeMillis());
            if (syncCommit) {
                editor.commit();
            } else {
                editor.apply();
            }
        } catch (Throwable ignored) {}
    }

    public static JSObject getLastPlaybackSnapshot(Context ctx) {
        JSObject ret = new JSObject();
        if (ctx == null) {
            ret.put("clientSnapshotJson", "");
            ret.put("clientUpdatedAt", 0L);
            ret.put("liveTrackId", "");
            ret.put("liveUpdatedAt", 0L);
            return ret;
        }
        try {
            android.content.SharedPreferences prefs = ctx.getSharedPreferences(PREFS_PLAYBACK_SNAPSHOT, MODE_PRIVATE);
            ret.put("clientSnapshotJson", prefs.getString("client_snapshot_json", ""));
            ret.put("clientUpdatedAt", prefs.getLong("client_updated_at", 0L));
            ret.put("liveTrackId", prefs.getString("live_track_id", ""));
            ret.put("liveTitle", prefs.getString("live_title", ""));
            ret.put("liveArtist", prefs.getString("live_artist", ""));
            ret.put("liveCoverUrl", prefs.getString("live_cover_url", ""));
            ret.put("livePositionSec", (double) prefs.getFloat("live_position_sec", 0f));
            ret.put("liveDurationSec", (double) prefs.getFloat("live_duration_sec", 0f));
            ret.put("liveUpdatedAt", prefs.getLong("live_updated_at", 0L));
        } catch (Throwable ignored) {
            ret.put("clientSnapshotJson", "");
            ret.put("clientUpdatedAt", 0L);
            ret.put("liveTrackId", "");
            ret.put("liveUpdatedAt", 0L);
        }
        return ret;
    }

    private void persistLiveSnapshotIfDue(boolean forceImmediate) {
        String safeTrack = currentTrackId != null ? currentTrackId.trim() : "";
        if (safeTrack.isEmpty()) return;
        long nowMs = SystemClock.elapsedRealtime();
        if (!forceImmediate && (nowMs - lastLiveSnapshotCommitElapsedMs) < 15000L) {
            return;
        }
        lastLiveSnapshotCommitElapsedMs = nowMs;
        double posToSave = currentPositionSec;
        if (nativeAudioActive && nativePlayer != null && !isSwitchingNativeTrack) {
            try {
                long pMs = nativePlayer.getCurrentPosition();
                if (pMs > 0L) {
                    posToSave = pMs / 1000.0;
                } else if (lastKnownGoodTrackId != null && safeTrack.equals(lastKnownGoodTrackId) && lastKnownGoodPositionMs > 500L) {
                    posToSave = lastKnownGoodPositionMs / 1000.0;
                }
            } catch (Throwable ignored) {}
        }
        saveLivePositionSnapshot(
            this,
            safeTrack,
            currentTitle,
            currentArtist,
            currentCoverUrl,
            posToSave,
            currentDurationSec,
            forceImmediate
        );
    }
    private boolean cachedBluetoothConnected = false;
    private boolean playbackStateForceNext = true;
    private boolean lastPushedPlaybackPlaying = false;
    private double lastPushedPlaybackRate = 1.0;
    private long lastPushedPlaybackPosMs = -1L;
    private long lastPushedPlaybackElapsedMs = 0L;
    private final Map<String, List<NativeLyricLine>> nativeLyricsCacheByTrackId =
        new LinkedHashMap<String, List<NativeLyricLine>>(32, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, List<NativeLyricLine>> eldest) {
                return size() > 32;
            }
        };
    private double currentPositionSec = 0.0;
    private double currentDurationSec = 0.0;
    private double currentPlaybackRate = 1.0;
    private Bitmap cachedArtworkBitmap = null;
    private volatile byte[] cachedArtworkJpegBytes = null;
    private volatile String cachedArtworkContentUri = "";
    private volatile boolean currentTrackLiked = false;
    private volatile String likedTrackId = "";
    private final AtomicInteger artworkRequestSeq = new AtomicInteger(0);
    private final AtomicLong nativeStreamEpoch = new AtomicLong(0L);
    private static final AtomicLong GLOBAL_STREAM_EPOCH = new AtomicLong(0L);

    public static long nextStaticStreamEpoch() {
        return GLOBAL_STREAM_EPOCH.incrementAndGet();
    }

    public static void bumpStaticStreamEpochForCancel() {
        GLOBAL_STREAM_EPOCH.incrementAndGet();
    }

    public static boolean isStaticStreamEpochStale(long epoch) {
        return epoch >= 0L && epoch != GLOBAL_STREAM_EPOCH.get();
    }

    private ExoPlayer nativePlayer = null;
    private ExoPlayer nextDeckPlayer = null;
    private ExoPlayer fadingOutPlayer = null;
    private AutoMixDspProcessor nativeDeckDsp = null;
    private AutoMixDspProcessor nextDeckDsp = null;
    private AutoMixDspProcessor fadingOutDsp = null;
    private DataSource.Factory nativeHttpFactory = null;
    private volatile boolean nativeAudioActive = false;
    private volatile boolean isCrossfading = false;
    private volatile boolean isSwitchingNativeTrack = false;
    private volatile long lastNativeStreamStartElapsedMs = 0L;
    private volatile long lastSkipPrevReplayElapsedMs = 0L;
    private static final int MAX_CONSECUTIVE_AUTO_SKIPS = 3;
    private static final long AUTO_SKIP_WINDOW_MS = 12_000L;
    private int consecutiveAutoSkipCount = 0;
    private long autoSkipWindowStartMs = 0L;
    private final Set<String> failedStreamUrls = Collections.synchronizedSet(new LinkedHashSet<>());

    private void recordFailedStreamUrl(final String url) {
        if (url == null || url.trim().isEmpty()) return;
        String trimmed = url.trim();
        synchronized (failedStreamUrls) {
            if (failedStreamUrls.size() >= 64) {
                java.util.Iterator<String> it = failedStreamUrls.iterator();
                if (it.hasNext()) {
                    it.next();
                    it.remove();
                }
            }
            failedStreamUrls.add(trimmed);
        }
    }

    private void clearFailedStreamUrl(final String url) {
        if (url == null || url.trim().isEmpty()) return;
        failedStreamUrls.remove(url.trim());
    }

    private boolean isFailedStreamUrl(final String url) {
        if (url == null || url.trim().isEmpty()) return false;
        return failedStreamUrls.contains(url.trim());
    }

    private void resetAutoSkipGuard() {
        consecutiveAutoSkipCount = 0;
        autoSkipWindowStartMs = 0L;
    }

    private boolean canAutoSkipNow() {
        long now = SystemClock.elapsedRealtime();
        if (autoSkipWindowStartMs <= 0L || (now - autoSkipWindowStartMs) > AUTO_SKIP_WINDOW_MS) {
            autoSkipWindowStartMs = now;
            consecutiveAutoSkipCount = 1;
            return true;
        }
        consecutiveAutoSkipCount += 1;
        return consecutiveAutoSkipCount <= MAX_CONSECUTIVE_AUTO_SKIPS;
    }

    private void haltAutoSkipOnMainThread(final String reason) {
        mainHandler.removeCallbacks(nativeProgressTicker);
        cancelCrossfadeOnMainThread();
        isPlaying = false;
        nativeSnapshotPlaying = false;
        nativeSnapshotBuffering = false;
        if (nativePlayer != null) {
            try {
                nativePlayer.setPlayWhenReady(false);
                nativePlayer.pause();
            } catch (Throwable ignored) {}
        }
        releaseWakeLock();
        playbackStateForceNext = true;
        updatePlaybackState(false, currentPositionSec, currentDurationSec, currentPlaybackRate);
        JSObject payload = getNativeStateSnapshot();
        payload.put("event", "error");
        payload.put("autoSkipHalted", true);
        payload.put("errorMessage", reason != null ? reason : "Auto-skip halted after repeated playback errors");
        NativeAudioPlugin.emitState(payload);
    }
    private int quietOutroTicks = 0;
    private int silenceOutroTicks = 0;
    private int instrumentalOutroTicks = 0;
    private int vocalDipTicks = 0;
    private int fadeOutSlopeTicks = 0;
    private float prevFadeLiveRms = 1.0f;
    private volatile boolean nextDeckIntroScanning = false;
    private volatile boolean nextDeckIntroScanDone = false;
    private volatile boolean nextDeckIntroScanStartedPlayback = false;
    private long nextDeckIntroScanPrepWallMs = 0L;
    private long nextDeckIntroScanStartWallMs = 0L;
    private long nextDeckFirstAudibleMs = -1L;
    private long nextDeckFirstMusicBodyMs = -1L;
    private int nextDeckAudibleTicks = 0;
    private float nextDeckTargetPlaybackRate = 1.0f;
    private String nextDeckTrackId = "";
    private String nextDeckStreamUrl = "";
    private String nextDeckTitle = "Soundify";
    private String nextDeckArtist = "";
    private String nextDeckAlbum = "";
    private String nextDeckCoverUrl = "";
    private double nextDeckDurationSec = 0.0;
    private long nextDeckStartMs = 0L;
    private volatile long pendingInitialSeekMs = 0L;
    private volatile long lastErrorResumeMs = 0L;
    private volatile String lastErrorTrackId = "";
    private volatile long lastKnownGoodPositionMs = 0L;
    private volatile String lastKnownGoodTrackId = "";
    private volatile long lastManualSeekTargetMs = 0L;
    private volatile long lastManualSeekUntilElapsedMs = 0L;
    private volatile String lastManualSeekTrackId = "";
    private volatile double authoritativeDurationSec = 0.0;
    private String lastNativeStreamUrl = "";
    private String lastNativeAuthToken = "";
    private volatile String nativeRepeatMode = "off";
    private volatile boolean nativeShuffle = false;
    private volatile boolean nativeAutoMixEnabled = true;
    private volatile PowerManager powerManager;
    private volatile boolean activityForeground = true;
    private long lastNativeBridgeStateEmitMs = 0L;

    public void setActivityForeground(final boolean foreground) {
        this.activityForeground = foreground;
        if (foreground && nativeAudioActive) {
            mainHandler.post(() -> {
                if (nativeAudioActive) {
                    emitNativeState("state", null);
                    if (nativePlayer != null && nativePlayer.isPlaying()) {
                        mainHandler.removeCallbacks(nativeProgressTicker);
                        mainHandler.postDelayed(nativeProgressTicker, 250L);
                    }
                }
            });
        }
    }
    private String lastNotificationSignature = "";
    private static final class NativeQueueEntry {
        final String id;
        final String url;
        final String pageUrl;
        final String source;
        final String title;
        final String artist;
        final String album;
        final String coverUrl;
        final double durationSec;

        NativeQueueEntry(
            String id,
            String url,
            String pageUrl,
            String source,
            String title,
            String artist,
            String album,
            String coverUrl,
            double durationSec
        ) {
            this.id = id;
            this.url = url;
            this.pageUrl = pageUrl != null ? pageUrl : "";
            this.source = source != null ? source : "";
            this.title = title;
            this.artist = artist;
            this.album = album;
            this.coverUrl = coverUrl;
            this.durationSec = durationSec;
        }
    }
    private final List<NativeQueueEntry> nativeQueue = new ArrayList<>();
    private int nativeQueueIndex = -1;
    private int pendingNextQueueIndex = -1;
    private final AtomicLong nativeQueueResolveSeq = new AtomicLong(0L);
    private volatile String lastPreResolvingTrackId = "";
    private volatile String lastFailedResolveTrackId = "";
    private volatile String lastAutoErrorRecoveryTrackId = "";
    private final Random queueShuffleRandom = new Random();
    private long crossfadeStartMs = 0L;
    private long crossfadeInvokedMs = 0L;
    private long crossfadePositionFloorMs = 0L;
    private long crossfadePositionGuardUntilMs = 0L;
    private boolean crossfadeIncomingReady = false;
    private boolean crossfadeFadeInOnly = false;
    private long crossfadeDurationMs = 7500L;
    private volatile AutoMixPcmAnalyzer.AutoMixPlanNative scheduledAutoMixPlan = null;
    private final AtomicInteger autoMixPlanSeq = new AtomicInteger(0);
    private volatile boolean sampleAccurateDspCrossfade = false;
    private volatile boolean crossfadeTempoSync = false;
    private float crossfadeInitialTempoRatioB = 1.0f;
    private float crossfadeTargetTempoRatioA = 1.0f;
    private double crossfadeTempoLockCompleteProgress = 0.75;
    private float crossfadeGainCompLinear = 1.0f;
    private volatile boolean crossfadeIsCustomMix = false;
    private String crossfadeVolumeCurve = "equal-power";
    private float crossfadeEqLowSwap = 0.55f;
    private double crossfadeBassSwapPoint = 0.50;
    private float crossfadeEqMidDip = 0.35f;
    private float crossfadeEqHighBlend = 0.15f;
    private String crossfadeEffectType = "none";
    private float crossfadeEffectIntensity = 0.0f;
    private volatile boolean pendingCrossfade = false;
    private long pendingCrossfadeMs = 7500L;
    private float pendingCrossfadeTargetVolume = 1.0f;
    private String pendingCrossfadeTitle = "Soundify";
    private String pendingCrossfadeArtist = "";
    private String pendingCrossfadeAlbum = "";
    private String pendingCrossfadeCoverUrl = "";
    private double pendingCrossfadeDurationSec = 0.0;
    private String pendingCrossfadeTrackId = "";
    private long fadeOutStartMs = 0L;
    private long fadeOutDurationMs = 7500L;
    private float fadeOutInitialVolume = 1.0f;
    private float currentNativeVolume = 1.0f;
    private float crossfadeTargetVolume = 1.0f;
    private String crossfadeTitle = "Soundify";
    private String crossfadeArtist = "";
    private String crossfadeAlbum = "";
    private String crossfadeCoverUrl = "";
    private double crossfadeNextDurationSec = 0.0;
    private String crossfadeNextTrackId = "";

    private void resetOutroCounters() {
        quietOutroTicks = 0;
        silenceOutroTicks = 0;
        instrumentalOutroTicks = 0;
        vocalDipTicks = 0;
        fadeOutSlopeTicks = 0;
        prevFadeLiveRms = 1.0f;
    }

    private long computeSmartScannedCueMs() {
        // Soundify Mix: only trim leading dead silence (<= 3.5s max) so Track B NEVER jumps randomly mid-song
        long cueMs = nextDeckStartMs;
        if (nextDeckFirstAudibleMs > 450L) {
            cueMs = Math.max(0L, nextDeckFirstAudibleMs - 200L);
        }
        if (nextDeckDurationSec > 0.0) {
            long maxSafeCueMs = Math.max(0L, (long) (nextDeckDurationSec * 250.0));
            cueMs = Math.min(cueMs, maxSafeCueMs);
        }
        return Math.max(0L, Math.min(3500L, cueMs));
    }

    private void finishNextDeckIntroScanOnMainThread(long cueMs) {
        mainHandler.removeCallbacks(nextDeckIntroScanTicker);
        nextDeckIntroScanning = false;
        nextDeckIntroScanDone = true;
        nextDeckIntroScanStartedPlayback = false;
        if (nextDeckPlayer != null) {
            try {
                nextDeckPlayer.setPlayWhenReady(false);
                nextDeckPlayer.pause();
                nextDeckPlayer.setVolume(0.0f);
                nextDeckPlayer.setPlaybackParameters(new PlaybackParameters(nextDeckTargetPlaybackRate > 0 ? nextDeckTargetPlaybackRate : 1.0f));
                if (nextDeckPlayer.getPlaybackState() != Player.STATE_IDLE && nextDeckPlayer.isCurrentMediaItemSeekable()) {
                    nextDeckPlayer.seekTo(Math.max(0L, cueMs));
                }
            } catch (Exception ignored) {}
        }
        nextDeckStartMs = Math.max(0L, cueMs);
        if (nextDeckDsp != null) {
            nextDeckDsp.resetTrackStats();
        }
    }

    private void abortNextDeckIntroScanOnMainThread() {
        mainHandler.removeCallbacks(nextDeckIntroScanTicker);
        if (!nextDeckIntroScanning && !nextDeckIntroScanStartedPlayback) {
            return;
        }
        long resolvedCue = nextDeckStartMs;
        if (nextDeckFirstAudibleMs >= 0L || nextDeckFirstMusicBodyMs >= 0L) {
            resolvedCue = computeSmartScannedCueMs();
        }
        finishNextDeckIntroScanOnMainThread(resolvedCue);
    }

    private final Runnable nextDeckIntroScanTicker = new Runnable() {
        @Override
        public void run() {
            try {
                if (!nextDeckIntroScanning || isCrossfading || pendingCrossfade || !nativeAudioActive) {
                    nextDeckIntroScanning = false;
                    mainHandler.removeCallbacks(this);
                    return;
                }
                if (nextDeckPlayer == null || nextDeckTrackId.isEmpty() || nextDeckDsp == null) {
                    nextDeckIntroScanning = false;
                    return;
                }
                PlaybackException err = nextDeckPlayer.getPlayerError();
                int st = nextDeckPlayer.getPlaybackState();
                if (err != null) {
                    nextDeckIntroScanning = false;
                    return;
                }
                long now = SystemClock.elapsedRealtime();

                if (!nextDeckIntroScanStartedPlayback) {
                    if (st == Player.STATE_READY) {
                        if (!nextDeckPlayer.isCurrentMediaItemSeekable()) {
                            nextDeckIntroScanning = false;
                            nextDeckIntroScanDone = true;
                            try {
                                nextDeckPlayer.setPlaybackParameters(new PlaybackParameters(nextDeckTargetPlaybackRate > 0 ? nextDeckTargetPlaybackRate : 1.0f));
                            } catch (Exception ignored) {}
                            return;
                        }
                        nextDeckIntroScanStartedPlayback = true;
                        nextDeckIntroScanStartWallMs = now;
                        nextDeckAudibleTicks = 0;
                        nextDeckFirstAudibleMs = -1L;
                        nextDeckFirstMusicBodyMs = -1L;
                        try {
                            nextDeckPlayer.setAudioAttributes(buildMediaAudioAttributes(), false);
                            nextDeckPlayer.setVolume(0.0f);
                            nextDeckPlayer.setPlaybackParameters(new PlaybackParameters(3.0f));
                            nextDeckPlayer.setPlayWhenReady(true);
                            nextDeckPlayer.play();
                        } catch (Exception ignored) {
                            finishNextDeckIntroScanOnMainThread(nextDeckStartMs);
                            return;
                        }
                        mainHandler.postDelayed(this, 40L);
                        return;
                    }
                    if (now - nextDeckIntroScanPrepWallMs >= 10_000L) {
                        nextDeckIntroScanning = false;
                        return;
                    }
                    mainHandler.postDelayed(this, 60L);
                    return;
                }

                if (nextDeckDsp.getProcessedBlocks() < 2) {
                    if ((now - nextDeckIntroScanStartWallMs) >= 4800L) {
                        finishNextDeckIntroScanOnMainThread(nextDeckStartMs);
                        return;
                    }
                    mainHandler.postDelayed(this, 40L);
                    return;
                }

                long posMs = Math.max(0L, nextDeckPlayer.getCurrentPosition());
                float live = nextDeckDsp.getLiveRms();
                float bass = nextDeckDsp.getBassRms();

                if (live >= 0.024f || bass >= 0.015f) {
                    nextDeckAudibleTicks++;
                    if (nextDeckAudibleTicks >= 2 && nextDeckFirstAudibleMs < 0L) {
                        nextDeckFirstAudibleMs = Math.max(0L, posMs - 160L);
                    }
                } else {
                    nextDeckAudibleTicks = 0;
                }

                if (live >= 0.062f || bass >= 0.038f) {
                    nextDeckFirstMusicBodyMs = posMs;
                }

                boolean timedOut = (now - nextDeckIntroScanStartWallMs) >= 4800L;
                if (nextDeckFirstMusicBodyMs >= 0L || posMs >= 14500L || timedOut || st == Player.STATE_ENDED) {
                    finishNextDeckIntroScanOnMainThread(computeSmartScannedCueMs());
                    return;
                }
                mainHandler.postDelayed(this, 40L);
            } catch (Throwable ignored) {
                nextDeckIntroScanning = false;
            }
        }
    };

    private double resolveSafeDurationSec(double nativeDurSec) {
        if (!Double.isFinite(nativeDurSec) || nativeDurSec <= 0.0) {
            return authoritativeDurationSec > 0.0 ? authoritativeDurationSec : currentDurationSec;
        }
        if (nativeDurSec <= 20.0 && (authoritativeDurationSec > 30.0 || currentDurationSec > 30.0 || currentPositionSec > 10.0)) {
            return authoritativeDurationSec > 0.0 ? authoritativeDurationSec : currentDurationSec;
        }
        if (authoritativeDurationSec >= 60.0) {
            if (nativeDurSec < authoritativeDurationSec * 0.72 && currentPositionSec < nativeDurSec - 2.0) {
                return authoritativeDurationSec;
            }
            if (nativeDurSec > authoritativeDurationSec * 1.45 && currentPositionSec < authoritativeDurationSec - 2.0) {
                return authoritativeDurationSec;
            }
        }
        return nativeDurSec;
    }

    private long resolveSafePositionMs(long candidatePosMs) {
        long safeMs = Math.max(0L, candidatePosMs);
        long nowElapsed = SystemClock.elapsedRealtime();
        if (
            nowElapsed < lastManualSeekUntilElapsedMs &&
            currentTrackId != null &&
            currentTrackId.equals(lastManualSeekTrackId)
        ) {
            if (Math.abs(safeMs - lastManualSeekTargetMs) <= 2500L) {
                lastManualSeekUntilElapsedMs = 0L;
            } else {
                return lastManualSeekTargetMs;
            }
        }
        if (pendingInitialSeekMs > 500L && safeMs < 500L) {
            safeMs = pendingInitialSeekMs;
        }
        if (
            safeMs < 500L &&
            currentTrackId != null &&
            !currentTrackId.isEmpty() &&
            currentTrackId.equals(lastKnownGoodTrackId) &&
            lastKnownGoodPositionMs > 500L
        ) {
            safeMs = lastKnownGoodPositionMs;
        }
        if (
            safeMs < 500L &&
            currentTrackId != null &&
            !currentTrackId.isEmpty() &&
            currentTrackId.equals(lastErrorTrackId) &&
            lastErrorResumeMs > 500L
        ) {
            safeMs = lastErrorResumeMs;
        }
        if (safeMs > 500L && currentTrackId != null && !currentTrackId.isEmpty() && !isSwitchingNativeTrack) {
            lastKnownGoodTrackId = currentTrackId;
            lastKnownGoodPositionMs = safeMs;
        }
        return safeMs;
    }

    private final Runnable nativeProgressTicker = new Runnable() {
        @Override
        public void run() {
            try {
                runNativeProgressTickInternal();
            } catch (Throwable ignored) {
                if (nativeAudioActive) {
                    mainHandler.postDelayed(this, 500L);
                }
            }
        }

        private void runNativeProgressTickInternal() {
            if (nativeAudioActive && nativePlayer != null && nativePlayer.isPlaying()) {
                if (isSwitchingNativeTrack) {
                    mainHandler.postDelayed(this, 250L);
                    return;
                }
                long posMs = resolveSafePositionMs(Math.max(0L, nativePlayer.getCurrentPosition()));
                long nowMs = SystemClock.elapsedRealtime();
                if (nowMs < crossfadePositionGuardUntilMs && Math.abs(posMs - crossfadePositionFloorMs) > 2500L) {
                    posMs = crossfadePositionFloorMs;
                } else if (nowMs >= crossfadePositionGuardUntilMs) {
                    crossfadePositionGuardUntilMs = 0L;
                }
                int tickState = nativePlayer.getPlaybackState();
                if (pendingInitialSeekMs > 500L && posMs < 500L && (tickState == Player.STATE_IDLE || tickState == Player.STATE_BUFFERING || isSwitchingNativeTrack)) {
                    posMs = pendingInitialSeekMs;
                }
                if (posMs > 500L && currentTrackId != null && !currentTrackId.isEmpty() && !isSwitchingNativeTrack) {
                    lastKnownGoodTrackId = currentTrackId;
                    lastKnownGoodPositionMs = posMs;
                }
                if (posMs >= 10_000L && consecutiveAutoSkipCount > 0) {
                    resetAutoSkipGuard();
                }
                long durMs = nativePlayer.getDuration();
                currentPositionSec = posMs / 1000.0;
                if (durMs > 0 && durMs != androidx.media3.common.C.TIME_UNSET) {
                    double durSecCand = resolveSafeDurationSec(durMs / 1000.0);
                    if (durSecCand > 20.0 || (currentDurationSec <= 0.0 && currentPositionSec <= 10.0)) {
                        currentDurationSec = durSecCand;
                    }
                }
                lastPlaybackPosAnchorMs = posMs;
                lastPlaybackAnchorElapsedMs = nowMs;
                syncNativeCarLyricForPosition(posMs);
                // Autonomous screen-off queue pre-buffer so AutoMix & Loop never stall when Chromium JS sleeps
                double quickRemSec = currentDurationSec > 0 ? Math.max(0.0, currentDurationSec - currentPositionSec) : 999.0;
                boolean screenInteractive = activityForeground && isScreenInteractive();
                boolean uiVisible = activityForeground && screenInteractive;
                boolean transitionImminent =
                    isCrossfading ||
                    pendingCrossfade ||
                    nextDeckIntroScanning ||
                    nextDeckIntroScanStartedPlayback ||
                    (quickRemSec <= 25.0) ||
                    (currentDurationSec <= 0.0 && currentPositionSec >= 8.0);
                if (nativeDeckDsp != null) {
                    boolean needOutroRms = isCrossfading || (nativeAutoMixEnabled && quickRemSec <= 32.0);
                    nativeDeckDsp.setRmsAnalysisActive(needOutroRms);
                }
                applyPlaybackState();
                persistLiveSnapshotIfDue(false);
                if (uiVisible) {
                    emitNativeState("state", null);
                }

                double prePrepareWindowSec = nativeAutoMixEnabled ? 20.0 : 12.0;
                if (
                    !"one".equals(nativeRepeatMode) &&
                    !isCrossfading &&
                    !pendingCrossfade &&
                    (nextDeckTrackId == null || nextDeckTrackId.isEmpty()) &&
                    !nativeQueue.isEmpty() &&
                    (quickRemSec <= prePrepareWindowSec || (currentDurationSec <= 0.0 && currentPositionSec >= 10.0))
                ) {
                    maybeAutoPrepareNextFromQueueOnMainThread();
                }

                long nextTickMs = transitionImminent ? 250L : (uiVisible ? 450L : 1500L);
                // Queue preparation, live lyrics and MediaSession updates above always run.
                // Skip only the mix analysis when there is no second deck to blend.
                if (!nativeAutoMixEnabled || nextDeckPlayer == null || nextDeckTrackId.isEmpty()) {
                    resetOutroCounters();
                    mainHandler.postDelayed(this, nextTickMs);
                    return;
                }

                // Sample-Accurate Stage 2 Native Plan Trigger (zero JS timer jitter)
                long syncedVocalEndMs = getLastSyncedVocalMsForActiveTrack();
                if (durMs > 0 && durMs != androidx.media3.common.C.TIME_UNSET && syncedVocalEndMs > durMs - 400L) {
                    syncedVocalEndMs = Math.max(0L, durMs - 400L);
                }
                boolean lrcVocalsStillActive = syncedVocalEndMs > 0L && posMs < syncedVocalEndMs && quickRemSec > 0.55;

                float body = nativeDeckDsp != null ? nativeDeckDsp.getBodyRms() : 0.1f;
                float live = nativeDeckDsp != null ? nativeDeckDsp.getLiveRms() : 0.1f;
                float bodyBass = nativeDeckDsp != null ? nativeDeckDsp.getBodyBassRms() : 0.08f;
                float bass = nativeDeckDsp != null ? nativeDeckDsp.getBassRms() : 0.08f;
                float bodyVocal = nativeDeckDsp != null ? nativeDeckDsp.getBodyVocalRms() : 0.08f;
                float vocal = nativeDeckDsp != null ? nativeDeckDsp.getVocalMidRms() : 0.08f;

                // Protect genuine lead/acappella vocals without blocking instrumental/synth/reverb outros
                boolean whisperedVocalPresent =
                    vocal >= 0.0055f &&
                    vocal >= bass * 0.85f &&
                    live < body * 0.55f;
                boolean leadVocalPresent =
                    bodyVocal > 0.015f && vocal >= bodyVocal * 0.34f;
                boolean vocalSafeNow = !whisperedVocalPresent && !leadVocalPresent;

                // Anti ping-pong guard: never start an automatic transition right after a track starts/gets promoted,
                // or while the reported duration is implausible (stale/short metadata would make remSec tiny and chain A->B->A).
                boolean autoMixWindowOpen =
                    (nowMs - lastNativeStreamStartElapsedMs) >= 12000L &&
                    currentPositionSec >= 10.0 &&
                    currentDurationSec >= 30.0 &&
                    currentPositionSec <= currentDurationSec + 1.0;

                AutoMixPcmAnalyzer.AutoMixPlanNative activePlan = scheduledAutoMixPlan;
                boolean hasValidPlanForPair =
                    nativeAutoMixEnabled &&
                    activePlan != null &&
                    currentTrackId.equals(activePlan.trackAId) &&
                    !nextDeckTrackId.isEmpty() &&
                    nextDeckTrackId.equals(activePlan.trackBId);

                if (
                    autoMixWindowOpen &&
                    nativeAutoMixEnabled &&
                    !isCrossfading &&
                    !pendingCrossfade &&
                    !"one".equals(nativeRepeatMode) &&
                    hasValidPlanForPair &&
                    activePlan.isCustomPlaylistMix &&
                    nextDeckPlayer != null &&
                    nextDeckPlayer.getPlaybackState() == Player.STATE_READY
                ) {
                    long customStartMsA = (activePlan.startSampleOnTrackA * 1000L) / Math.max(8000, activePlan.sampleRate);
                    if (posMs >= customStartMsA) {
                        long customPlanDurMs = Math.min(16000L, Math.max(1500L, (activePlan.durationSamples * 1000L) / Math.max(8000, activePlan.sampleRate)));
                        long remCapMs = Math.max(1200L, (long) ((quickRemSec - 0.15) * 1000.0));
                        long effectiveCustomDurMs = Math.min(customPlanDurMs, Math.max(1200L, remCapMs));
                        resetOutroCounters();
                        executeReadyNativeCrossfade(
                            effectiveCustomDurMs,
                            currentNativeVolume,
                            nextDeckTitle,
                            nextDeckArtist,
                            nextDeckAlbum,
                            nextDeckCoverUrl,
                            nextDeckDurationSec,
                            nextDeckTrackId,
                            false
                        );
                        return;
                    }
                }

                if (
                    autoMixWindowOpen &&
                    nativeAutoMixEnabled &&
                    !isCrossfading &&
                    !pendingCrossfade &&
                    !"one".equals(nativeRepeatMode) &&
                    !lrcVocalsStillActive &&
                    (vocalSafeNow || quickRemSec <= 2.6) &&
                    hasValidPlanForPair &&
                    nextDeckPlayer != null &&
                    nextDeckPlayer.getPlaybackState() == Player.STATE_READY
                ) {
                    long planStartMsA = (activePlan.startSampleOnTrackA * 1000L) / Math.max(8000, activePlan.sampleRate);
                    if (durMs > 0 && durMs != androidx.media3.common.C.TIME_UNSET) {
                        planStartMsA = Math.max(planStartMsA, Math.max(0L, durMs - 20000L));
                    }
                    if (syncedVocalEndMs > 0L) {
                        planStartMsA = Math.max(planStartMsA, syncedVocalEndMs);
                    }
                    long planDurMs = Math.min(7000L, Math.max(1800L, (activePlan.durationSamples * 1000L) / Math.max(8000, activePlan.sampleRate)));
                    boolean shouldStartPlan =
                        (vocalSafeNow && (posMs >= planStartMsA || (currentDurationSec >= 12.0 && quickRemSec <= 5.5 && quickRemSec >= 0.8))) ||
                        (!vocalSafeNow && quickRemSec <= 2.6);
                    if (shouldStartPlan) {
                        long remCapMs = Math.max(900L, (long) ((quickRemSec - 0.15) * 1000.0));
                        long effectivePlanDurMs = !vocalSafeNow
                            ? Math.min(2600L, Math.max(1200L, remCapMs))
                            : Math.min(planDurMs, Math.max(1500L, remCapMs));
                        resetOutroCounters();
                        executeReadyNativeCrossfade(
                            effectivePlanDurMs,
                            currentNativeVolume,
                            nextDeckTitle,
                            nextDeckArtist,
                            nextDeckAlbum,
                            nextDeckCoverUrl,
                            nextDeckDurationSec,
                            nextDeckTrackId,
                            false
                        );
                        return;
                    }
                }

                // Early recovery if pre-buffered nextDeckPlayer hit a source/network error before transition
                if (
                    nativeAutoMixEnabled &&
                    !isCrossfading &&
                    !pendingCrossfade &&
                    nextDeckPlayer != null &&
                    !nextDeckTrackId.isEmpty() &&
                    nextDeckPlayer.getPlayerError() != null
                ) {
                    PlaybackException prepErr = nextDeckPlayer.getPlayerError();
                    nextDeckTrackId = "";
                    nextDeckStreamUrl = "";
                    try {
                        nextDeckPlayer.setPlayWhenReady(false);
                        nextDeckPlayer.pause();
                        nextDeckPlayer.stop();
                        nextDeckPlayer.clearMediaItems();
                        nextDeckPlayer.release();
                    } catch (Exception ignored) {}
                    nextDeckPlayer = null;
                    nextDeckDsp = null;
                    emitNativeState("crossfadeFailed", prepErr);
                }

                // Live DSP Fade-Out & Seamless DJ Blend Trigger
                if (
                    autoMixWindowOpen &&
                    nativeAutoMixEnabled &&
                    !isCrossfading &&
                    !pendingCrossfade &&
                    !"one".equals(nativeRepeatMode) &&
                    (!lrcVocalsStillActive || quickRemSec <= 2.2) &&
                    nextDeckPlayer != null &&
                    !nextDeckTrackId.isEmpty() &&
                    currentDurationSec >= 12.0
                ) {
                    double remSec = currentDurationSec - currentPositionSec;
                    int nextState = nextDeckPlayer.getPlaybackState();

                    if (nextDeckIntroScanning && (remSec <= 9.0 || live < Math.max(0.014f, body * 0.14f))) {
                        abortNextDeckIntroScanOnMainThread();
                    }

                    if (!nextDeckIntroScanning && nextState == Player.STATE_READY && nativeDeckDsp != null && nativeDeckDsp.getProcessedBlocks() >= 16) {
                        // 1. Near-silence tail
                        if (remSec <= 18.0 && remSec >= 1.0 && vocalSafeNow && live < Math.max(0.012f, body * 0.13f)) {
                            silenceOutroTicks++;
                        } else {
                            silenceOutroTicks = 0;
                        }

                        // 2. Sustained monotonic fade-out slope (catches 7..15s fade-outs cleanly)
                        if (
                            remSec <= 15.0 &&
                            remSec >= 2.0 &&
                            body > 0.025f &&
                            live < body * 0.48f &&
                            (live <= prevFadeLiveRms * 1.05f || live < body * 0.28f) &&
                            vocalSafeNow
                        ) {
                            fadeOutSlopeTicks++;
                        } else {
                            fadeOutSlopeTicks = 0;
                        }
                        prevFadeLiveRms = live;

                        // 3-5. Seamless DJ outro triggers (<= 7.0s ceiling when no Stage 2 plan is active)
                        if (!hasValidPlanForPair) {
                            if (remSec <= 7.0 && remSec >= 2.4 && body > 0.025f && live < body * 0.50f && vocalSafeNow) {
                                quietOutroTicks++;
                            } else {
                                quietOutroTicks = 0;
                            }

                            if (
                                remSec <= 7.0 &&
                                remSec >= 2.6 &&
                                bodyBass > 0.02f &&
                                bass < bodyBass * 0.44f &&
                                vocalSafeNow
                            ) {
                                instrumentalOutroTicks++;
                            } else {
                                instrumentalOutroTicks = 0;
                            }

                            if (remSec <= 7.0 && remSec >= 2.6 && vocalSafeNow && bodyVocal > 0.02f && vocal < bodyVocal * 0.34f) {
                                vocalDipTicks++;
                            } else {
                                vocalDipTicks = 0;
                            }
                        } else {
                            quietOutroTicks = 0;
                            instrumentalOutroTicks = 0;
                            vocalDipTicks = 0;
                        }

                        long maxSafeMs = Math.max(1400L, Math.min(6800L, (long) ((remSec - 0.18) * 1000.0)));
                        long triggerCrossfadeMs = -1L;
                        if (silenceOutroTicks >= 3) {
                            triggerCrossfadeMs = Math.min(5200L, maxSafeMs);
                        } else if (fadeOutSlopeTicks >= 4) {
                            triggerCrossfadeMs = Math.min(6500L, maxSafeMs);
                        } else if (!hasValidPlanForPair && quietOutroTicks >= 3) {
                            triggerCrossfadeMs = Math.min(6500L, maxSafeMs);
                        } else if (!hasValidPlanForPair && instrumentalOutroTicks >= 3) {
                            triggerCrossfadeMs = Math.min(6800L, maxSafeMs);
                        } else if (!hasValidPlanForPair && vocalDipTicks >= 3) {
                            triggerCrossfadeMs = Math.min(6200L, maxSafeMs);
                        } else if (vocalSafeNow && remSec <= 6.2 && remSec >= 0.8) {
                            triggerCrossfadeMs = Math.max(1600L, Math.min(6200L, maxSafeMs));
                        } else if (!vocalSafeNow && remSec <= 2.8 && remSec >= 0.45) {
                            // Soft DJ overlap in final 2.8s so late outro phrases glide smoothly instead of 300ms hard-cuts
                            triggerCrossfadeMs = Math.min(2800L, Math.max(1200L, maxSafeMs));
                        }

                        if (triggerCrossfadeMs > 0L) {
                            resetOutroCounters();
                            executeReadyNativeCrossfade(
                                triggerCrossfadeMs,
                                currentNativeVolume,
                                nextDeckTitle,
                                nextDeckArtist,
                                nextDeckAlbum,
                                nextDeckCoverUrl,
                                nextDeckDurationSec,
                                nextDeckTrackId,
                                false
                            );
                            return;
                        }
                    } else if (
                        !nextDeckIntroScanning &&
                        nextState == Player.STATE_READY &&
                        ((vocalSafeNow && remSec <= 6.2 && remSec >= 0.8) || (!vocalSafeNow && remSec <= 2.8 && remSec >= 0.45))
                    ) {
                        long maxSafeMs = !vocalSafeNow
                            ? Math.min(2800L, Math.max(1200L, (long) ((remSec - 0.15) * 1000.0)))
                            : Math.max(1600L, Math.min(6200L, (long) ((remSec - 0.18) * 1000.0)));
                        resetOutroCounters();
                        executeReadyNativeCrossfade(
                            maxSafeMs,
                            currentNativeVolume,
                            nextDeckTitle,
                            nextDeckArtist,
                            nextDeckAlbum,
                            nextDeckCoverUrl,
                            nextDeckDurationSec,
                            nextDeckTrackId,
                            false
                        );
                        return;
                    } else if (
                        !nextDeckIntroScanning &&
                        nextState == Player.STATE_BUFFERING &&
                        ((vocalSafeNow && remSec <= 4.3) || (!vocalSafeNow && remSec <= 2.8)) &&
                        remSec >= 0.65
                    ) {
                        long waitFadeMs = Math.max(1400L, Math.min(5800L, (long) ((remSec - 0.18) * 1000.0)));
                        startNativeCrossfade(
                            waitFadeMs,
                            currentNativeVolume,
                            nextDeckTitle,
                            nextDeckArtist,
                            nextDeckAlbum,
                            nextDeckCoverUrl,
                            nextDeckDurationSec,
                            nextDeckTrackId
                        );
                    }
                } else {
                    resetOutroCounters();
                }

                mainHandler.postDelayed(this, nextTickMs);
            }
        }
    };

    private final Player.Listener primaryPlayerListener = new Player.Listener() {
        @Override
        public void onPlaybackStateChanged(int playbackState) {
            try {
                if (nativePlayer == null || !nativeAudioActive) return;
                long posMs = resolveSafePositionMs(nativePlayer.getCurrentPosition());
                currentPositionSec = posMs / 1000.0;
                long durMs = nativePlayer.getDuration();
                if (durMs > 0 && durMs != androidx.media3.common.C.TIME_UNSET) {
                    double durSecCand = resolveSafeDurationSec(durMs / 1000.0);
                    if (durSecCand > 20.0 || (currentDurationSec <= 0.0 && posMs <= 10000L)) {
                        currentDurationSec = durSecCand;
                    }
                }

                if (playbackState == Player.STATE_BUFFERING) {
                    if (nativePlayer.getPlayWhenReady()) {
                        if (!nativePlayer.isPlaying()) {
                            emitNativeState("buffering", null);
                        } else {
                            nativeSnapshotBuffering = false;
                            emitNativeState("ready", null);
                        }
                    } else {
                        nativeSnapshotBuffering = false;
                        emitNativeState("state", null);
                    }
                } else if (playbackState == Player.STATE_READY) {
                    if (pendingInitialSeekMs > 500L) {
                        long targetResumeMs = pendingInitialSeekMs;
                        pendingInitialSeekMs = 0L;
                        try {
                            long currentPosNow = Math.max(0L, nativePlayer.getCurrentPosition());
                            if (nativePlayer.isCurrentMediaItemSeekable() && Math.abs(currentPosNow - targetResumeMs) > 1500L) {
                                nativePlayer.seekTo(targetResumeMs);
                                posMs = targetResumeMs;
                                currentPositionSec = targetResumeMs / 1000.0;
                            }
                        } catch (Throwable ignored) {}
                    }
                    if (!isCrossfading && currentNativeVolume > 0.01f && nativePlayer.getVolume() <= 0.01f) {
                        nativePlayer.setVolume(currentNativeVolume);
                    }
                    // Keep ExoPlayer (handleAudioFocus = true) as sole AudioFocus owner; do NOT invoke
                    // manual requestAudioFocus() here or MIUI/HyperOS fires AUDIOFOCUS_LOSS immediately.
                    boolean hasSuppression = nativePlayer.getPlaybackSuppressionReason() != Player.PLAYBACK_SUPPRESSION_REASON_NONE;
                    boolean readyPlaying = nativePlayer.isPlaying() || (nativePlayer.getPlayWhenReady() && !hasSuppression);
                    updatePlaybackState(readyPlaying, currentPositionSec, currentDurationSec, currentPlaybackRate);
                    emitNativeState("ready", null);
                } else if (playbackState == Player.STATE_ENDED) {
                    if (isSwitchingNativeTrack) {
                        return;
                    }
                    long actualEndedPosMs = 0L;
                    long actualEndedDurMs = 0L;
                    try {
                        actualEndedPosMs = Math.max(0L, nativePlayer.getCurrentPosition());
                        long rawDur = nativePlayer.getDuration();
                        if (rawDur > 0L && rawDur != androidx.media3.common.C.TIME_UNSET) {
                            actualEndedDurMs = rawDur;
                        }
                    } catch (Throwable ignored) {}
                    boolean endedTooSoon =
                        (SystemClock.elapsedRealtime() - lastNativeStreamStartElapsedMs < 3500L) &&
                        actualEndedPosMs < 5000L;
                    boolean endedFarBeforeDuration =
                        actualEndedDurMs >= 30_000L &&
                        actualEndedPosMs < 5000L;
                    if (endedTooSoon || endedFarBeforeDuration) {
                        if (lastNativeStreamUrl != null && !lastNativeStreamUrl.isEmpty() && YouTubeDirectPlugin.isExternalCdnUrl(lastNativeStreamUrl)) {
                            recordFailedStreamUrl(lastNativeStreamUrl);
                            YouTubeDirectPlugin.invalidateCachedUrl(lastNativeStreamUrl);
                        }
                        haltAutoSkipOnMainThread("Stream ended prematurely before playback completed");
                        return;
                    }
                    if (isCrossfading) {
                        mainHandler.removeCallbacks(crossfadeTicker);
                        mainHandler.post(crossfadeTicker);
                        return;
                    }
                    if ("one".equals(nativeRepeatMode)) {
                        nativeReplayOnMainThread();
                        return;
                    }
                    if ("all".equals(nativeRepeatMode) && nativeQueue.size() == 1) {
                        nativeReplayOnMainThread();
                        return;
                    }
                    if (!canAutoSkipNow()) {
                        haltAutoSkipOnMainThread("Auto-skip halted after repeated track endings");
                        return;
                    }
                    if (
                        nextDeckPlayer != null &&
                        !nextDeckTrackId.isEmpty() &&
                        (nextDeckPlayer.getPlaybackState() == Player.STATE_READY || nextDeckPlayer.getPlaybackState() == Player.STATE_BUFFERING) &&
                        nextDeckPlayer.getPlaybackState() != Player.STATE_ENDED &&
                        nextDeckPlayer.getPlayerError() == null
                    ) {
                        mainHandler.removeCallbacks(nativeProgressTicker);
                        pendingCrossfade = false;
                        mainHandler.removeCallbacks(pendingCrossfadeWaitTicker);
                        executeReadyNativeCrossfade(
                            nativeAutoMixEnabled ? 650L : 120L,
                            currentNativeVolume,
                            nextDeckTitle,
                            nextDeckArtist,
                            nextDeckAlbum,
                            nextDeckCoverUrl,
                            nextDeckDurationSec,
                            nextDeckTrackId,
                            true
                        );
                        return;
                    }
                    int nextIdx = resolveNextQueueIndex(true);
                    if (nextIdx >= 0 && nextIdx < nativeQueue.size()) {
                        advanceOrResolveQueueEntryOnMainThread(nextIdx, false, "next", true);
                        return;
                    }
                    mainHandler.removeCallbacks(nativeProgressTicker);
                    isPlaying = false;
                    releaseWakeLock();
                    updatePlaybackState(false, currentDurationSec, currentDurationSec, currentPlaybackRate);
                    emitNativeState("ended", null);
                }
            } catch (Throwable ignored) {}
        }

        @Override
        public void onIsPlayingChanged(boolean playing) {
            try {
                if (nativePlayer == null || !nativeAudioActive) return;
                if ((isCrossfading || isSwitchingNativeTrack) && !playing) {
                    return;
                }
                if (!playing && nativePlayer.getPlayWhenReady()) {
                    int pbState = nativePlayer.getPlaybackState();
                    if (pbState == Player.STATE_BUFFERING) {
                        isPlaying = true;
                        acquireWakeLock();
                        emitNativeState("buffering", null);
                        return;
                    }
                    // Transient decoder/seek pause in READY with playWhenReady=true and no focus suppression
                    // must not briefly flip UI to Paused while audio resumes immediately.
                    if (
                        pbState == Player.STATE_READY &&
                        nativePlayer.getPlaybackSuppressionReason() == Player.PLAYBACK_SUPPRESSION_REASON_NONE
                    ) {
                        return;
                    }
                }
                isPlaying = playing;
                long posMs = resolveSafePositionMs(nativePlayer.getCurrentPosition());
                currentPositionSec = posMs / 1000.0;
                mainHandler.removeCallbacks(nativeProgressTicker);
                if (playing) {
                    nativeSnapshotBuffering = false;
                    nativeSnapshotPlaying = true;
                    playbackStateForceNext = true;
                    acquireWakeLock();
                    mainHandler.postDelayed(nativeProgressTicker, 250L);
                } else {
                    releaseWakeLock();
                }
                updatePlaybackState(playing, currentPositionSec, currentDurationSec, currentPlaybackRate);
                emitNativeState(playing ? "ready" : "state", null);
            } catch (Throwable ignored) {}
        }

        @Override
        public void onPlayerError(PlaybackException error) {
            try {
                if (lastNativeStreamUrl != null && !lastNativeStreamUrl.isEmpty()) {
                    recordFailedStreamUrl(lastNativeStreamUrl);
                    if (YouTubeDirectPlugin.isExternalCdnUrl(lastNativeStreamUrl)) {
                        YouTubeDirectPlugin.invalidateCachedUrl(lastNativeStreamUrl);
                    }
                }
            } catch (Throwable ignored) {}
            try {
                if (!nativeAudioActive || isCrossfading) return;
                mainHandler.removeCallbacks(nativeProgressTicker);
                long errPosMs = 0L;
                if (nativePlayer != null) {
                    try {
                        errPosMs = Math.max(0L, nativePlayer.getCurrentPosition());
                    } catch (Throwable ignored) {}
                }
                long knownGoodMs = (currentTrackId != null && currentTrackId.equals(lastKnownGoodTrackId))
                    ? lastKnownGoodPositionMs
                    : 0L;
                long preservedMs = Math.max(
                    Math.max(errPosMs, knownGoodMs),
                    Math.max(pendingInitialSeekMs, (long) (currentPositionSec * 1000.0))
                );
                if (preservedMs > 500L) {
                    if (currentTrackId != null && !currentTrackId.isEmpty()) {
                        lastKnownGoodTrackId = currentTrackId;
                        lastKnownGoodPositionMs = preservedMs;
                    }
                    lastErrorResumeMs = preservedMs;
                    lastErrorTrackId = currentTrackId != null ? currentTrackId : "";
                    currentPositionSec = preservedMs / 1000.0;
                    nativeSnapshotPosSec = currentPositionSec;
                }
                final long failedTrackPosMs = Math.max(errPosMs, (long) (currentPositionSec * 1000.0));
                final String failedTrackId = currentTrackId != null ? currentTrackId : "";
                final int failedIdx = !failedTrackId.isEmpty() ? findQueueIndexById(failedTrackId) : -1;
                final NativeQueueEntry failedEntry = (failedIdx >= 0 && failedIdx < nativeQueue.size())
                    ? nativeQueue.get(failedIdx)
                    : null;
                if (
                    failedEntry != null &&
                    !failedTrackId.isEmpty() &&
                    failedTrackPosMs < 5000L &&
                    !failedTrackId.equals(lastAutoErrorRecoveryTrackId) &&
                    isResolvableQueueEntry(failedEntry)
                ) {
                    lastAutoErrorRecoveryTrackId = failedTrackId;
                    updateQueueEntryUrlLocked(failedTrackId, "", failedEntry.durationSec);
                    final long recoverySeq = nativeQueueResolveSeq.incrementAndGet();
                    final long recoveryEpoch = nextStaticStreamEpoch();
                    final Context appCtx = getApplicationContext();
                    nativeSnapshotBuffering = true;
                    isPlaying = true;
                    playbackStateForceNext = true;
                    updatePlaybackState(true, currentPositionSec, currentDurationSec, currentPlaybackRate);
                    queueResolverExecutor.execute(() -> {
                        YouTubeDirectPlugin.ServiceAudioResolution res = YouTubeDirectPlugin.resolveQueueAudioForService(
                            appCtx,
                            failedEntry.id,
                            failedEntry.pageUrl,
                            failedEntry.source,
                            failedEntry.title,
                            failedEntry.artist,
                            true
                        );
                        mainHandler.post(() -> {
                            if (nativeQueueResolveSeq.get() != recoverySeq || isStaticStreamEpochStale(recoveryEpoch)) {
                                return;
                            }
                            if (res != null && isPlayableDirectQueueUrl(res.url)) {
                                double nextDur = res.durationSec > 0 ? res.durationSec : failedEntry.durationSec;
                                NativeQueueEntry recoveredEntry = new NativeQueueEntry(
                                    failedEntry.id,
                                    res.url,
                                    failedEntry.pageUrl,
                                    failedEntry.source,
                                    failedEntry.title,
                                    failedEntry.artist,
                                    failedEntry.album,
                                    failedEntry.coverUrl,
                                    nextDur
                                );
                                updateQueueEntryUrlLocked(recoveredEntry.id, res.url, nextDur);
                                playNativeQueueEntryOnMainThread(recoveredEntry);
                                emitNativeState("trackChanged", null);
                                return;
                            }
                            isPlaying = false;
                            nativeSnapshotPlaying = false;
                            nativeSnapshotBuffering = false;
                            releaseWakeLock();
                            updatePlaybackState(false, currentPositionSec, currentDurationSec, currentPlaybackRate);
                            emitNativeState("error", error);
                        });
                    });
                    return;
                }
                isPlaying = false;
                releaseWakeLock();
                updatePlaybackState(false, currentPositionSec, currentDurationSec, currentPlaybackRate);
                emitNativeState("error", error);
            } catch (Throwable ignored) {}
        }
    };

    private final Runnable pendingCrossfadeWaitTicker = new Runnable() {
        @Override
        public void run() {
            try {
                runPendingCrossfadeWaitInternal();
            } catch (Throwable ignored) {
                pendingCrossfade = false;
            }
        }

        private void runPendingCrossfadeWaitInternal() {
            if (!pendingCrossfade) return;
            if (
                !nativeAudioActive ||
                nativePlayer == null ||
                nextDeckPlayer == null ||
                !pendingCrossfadeTrackId.equals(nextDeckTrackId)
            ) {
                pendingCrossfade = false;
                emitNativeState("crossfadeFailed", null);
                return;
            }
            PlaybackException nextErr = nextDeckPlayer.getPlayerError();
            int nextState = nextDeckPlayer.getPlaybackState();
            if (nextErr != null || nextState == Player.STATE_IDLE) {
                pendingCrossfade = false;
                cancelCrossfadeOnMainThread();
                emitNativeState("crossfadeFailed", nextErr);
                return;
            }
            if (nativePlayer.getPlaybackState() == Player.STATE_ENDED) {
                pendingCrossfade = false;
                executeReadyNativeCrossfade(
                    650L,
                    pendingCrossfadeTargetVolume,
                    pendingCrossfadeTitle,
                    pendingCrossfadeArtist,
                    pendingCrossfadeAlbum,
                    pendingCrossfadeCoverUrl,
                    pendingCrossfadeDurationSec,
                    pendingCrossfadeTrackId,
                    true
                );
                return;
            }
            if (nextState == Player.STATE_READY) {
                pendingCrossfade = false;
                executeReadyNativeCrossfade(
                    pendingCrossfadeMs,
                    pendingCrossfadeTargetVolume,
                    pendingCrossfadeTitle,
                    pendingCrossfadeArtist,
                    pendingCrossfadeAlbum,
                    pendingCrossfadeCoverUrl,
                    pendingCrossfadeDurationSec,
                    pendingCrossfadeTrackId,
                    false
                );
                return;
            }
            mainHandler.postDelayed(this, 32L);
        }
    };

    private final Runnable nativeFadeOutTicker = new Runnable() {
        @Override
        public void run() {
            try {
                if (fadingOutPlayer == null) return;
                int st = fadingOutPlayer.getPlaybackState();
                long elapsedMs = SystemClock.elapsedRealtime() - fadeOutStartMs;
                double p = Math.max(0.0, Math.min(1.0, (double) elapsedMs / Math.max(300L, fadeOutDurationMs)));
                double easedOut = 0.5 - 0.5 * Math.cos(p * Math.PI);
                float outGain = (float) (Math.pow(Math.max(0.0, Math.cos(easedOut * Math.PI * 0.5)), 1.35) * fadeOutInitialVolume);
                try {
                    fadingOutPlayer.setVolume(Math.max(0.0f, outGain));
                } catch (Exception ignored) {}
                if (fadingOutDsp != null) {
                    double outT = Math.max(0.0, Math.min(1.0, (p - 0.18) / 0.72));
                    double outSmooth = outT * outT * (3.0 - 2.0 * outT);
                    fadingOutDsp.setHighPassHz(outT <= 0.0 ? 0.0f : (float) (30.0 + outSmooth * 650.0));
                }

                if (p < 1.0 && st != Player.STATE_ENDED && st != Player.STATE_IDLE) {
                    mainHandler.postDelayed(this, 16L);
                    return;
                }
                stopFadingOutPlayerOnMainThread();
            } catch (Throwable ignored) {
                stopFadingOutPlayerOnMainThread();
            }
        }
    };

    private final Runnable crossfadeTicker = new Runnable() {
        @Override
        public void run() {
            try {
                runCrossfadeTickInternal();
            } catch (Throwable ignored) {
                isCrossfading = false;
            }
        }

        private void runCrossfadeTickInternal() {
            if (!isCrossfading || nativePlayer == null || (!crossfadeFadeInOnly && nextDeckPlayer == null) || !nativeAudioActive) {
                isCrossfading = false;
                return;
            }
            PlaybackException activeErr = nativePlayer.getPlayerError();
            if (activeErr != null || nativePlayer.getPlaybackState() == Player.STATE_IDLE) {
                cancelCrossfadeOnMainThread();
                emitNativeState("crossfadeFailed", activeErr);
                return;
            }
            boolean outgoingEnded = crossfadeFadeInOnly
                || nextDeckPlayer == null
                || nextDeckPlayer.getPlaybackState() == Player.STATE_ENDED
                || nextDeckPlayer.getPlaybackState() == Player.STATE_IDLE;

            if (!crossfadeIncomingReady) {
                int inState = nativePlayer.getPlaybackState();
                if (inState == Player.STATE_READY) {
                    crossfadeIncomingReady = true;
                    crossfadeStartMs = SystemClock.elapsedRealtime();
                } else if (inState == Player.STATE_BUFFERING && !outgoingEnded && nextDeckPlayer != null) {
                    long waitMs = SystemClock.elapsedRealtime() - crossfadeInvokedMs;
                    long outDurMs = nextDeckPlayer.getDuration();
                    long outPosMs = Math.max(0L, nextDeckPlayer.getCurrentPosition());
                    boolean outHasHeadroom = (outDurMs <= 0 || outDurMs == androidx.media3.common.C.TIME_UNSET)
                        || (outDurMs - outPosMs > 1800L);
                    if (waitMs < 3000L && outHasHeadroom) {
                        try {
                            nextDeckPlayer.setVolume(crossfadeTargetVolume);
                            nativePlayer.setVolume(0.0f);
                        } catch (Exception ignored) {}
                        crossfadeStartMs = SystemClock.elapsedRealtime();
                        mainHandler.postDelayed(this, 16L);
                        return;
                    }
                    crossfadeIncomingReady = true;
                    crossfadeStartMs = SystemClock.elapsedRealtime();
                } else {
                    crossfadeIncomingReady = true;
                    crossfadeStartMs = SystemClock.elapsedRealtime();
                }
            }

            long elapsedMs = SystemClock.elapsedRealtime() - crossfadeStartMs;
            double p = Math.max(0.0, Math.min(1.0, (double) elapsedMs / Math.max(500L, crossfadeDurationMs)));

            if (sampleAccurateDspCrossfade && !crossfadeFadeInOnly && crossfadeIsCustomMix) {
                double pOut = Math.pow(p, 1.15);
                double pIn = Math.pow(p, 0.95);
                double rawOut;
                double rawIn;
                if ("linear".equals(crossfadeVolumeCurve)) {
                    rawOut = 1.0 - pOut;
                    rawIn = pIn;
                } else if ("smooth-s".equals(crossfadeVolumeCurve)) {
                    double sOut = pOut * pOut * (3.0 - 2.0 * pOut);
                    double sIn = pIn * pIn * (3.0 - 2.0 * pIn);
                    rawOut = Math.cos(sOut * Math.PI * 0.5);
                    rawIn = Math.sin(sIn * Math.PI * 0.5);
                } else if ("cut".equals(crossfadeVolumeCurve)) {
                    double tCut = Math.max(0.0, Math.min(1.0, (p - 0.42) / 0.16));
                    double sCut = tCut * tCut * (3.0 - 2.0 * tCut);
                    rawOut = 1.0 - sCut;
                    rawIn = sCut;
                } else {
                    rawOut = Math.cos(pOut * Math.PI * 0.5);
                    rawIn = Math.sin(pIn * Math.PI * 0.5);
                }
                if ("echo-tail".equals(crossfadeEffectType) && crossfadeEffectIntensity > 0.01f) {
                    rawOut = Math.min(1.0, rawOut + crossfadeEffectIntensity * 0.18 * (1.0 - p) * Math.sin(p * Math.PI));
                }

                float outGain = outgoingEnded ? 0.0f : (float) (rawOut * crossfadeTargetVolume);
                float inGain = (float) Math.min(1.0, rawIn * crossfadeTargetVolume * crossfadeGainCompLinear);
                try {
                    if (nextDeckPlayer != null) {
                        nextDeckPlayer.setVolume(Math.max(0.0f, outGain));
                    }
                    nativePlayer.setVolume(Math.max(0.0f, inGain));
                } catch (Exception ignored) {}

                double swapHalf = 0.06;
                double sT = Math.max(0.0, Math.min(1.0, (p - (crossfadeBassSwapPoint - swapHalf)) / (swapHalf * 2.0)));
                double swapSmooth = sT * sT * (3.0 - 2.0 * sT);
                double maxLowCutDb = -24.0 * crossfadeEqLowSwap;
                double outLowGain = Math.pow(10.0, (maxLowCutDb * swapSmooth) / 20.0);
                double inLowGain = Math.pow(10.0, (maxLowCutDb * (1.0 - swapSmooth)) / 20.0);
                double midDipT = Math.max(0.0, Math.min(1.0, (p - 0.35) / 0.55));
                double midSmooth = midDipT * midDipT * (3.0 - 2.0 * midDipT);
                double outMidGain = Math.pow(10.0, (-9.0 * crossfadeEqMidDip * midSmooth) / 20.0);
                double outHighDb = crossfadeEqHighBlend * 4.0 * (1.0 - p) - Math.max(0.0, crossfadeEqHighBlend) * 6.0 * p;
                double inHighDb = crossfadeEqHighBlend * 4.0 * p;
                double outHighGain = Math.pow(10.0, outHighDb / 20.0);
                double inHighGain = Math.pow(10.0, inHighDb / 20.0);

                if (nextDeckDsp != null) {
                    nextDeckDsp.setCustomBandGains((float) outLowGain, (float) outMidGain, (float) outHighGain);
                }
                if (nativeDeckDsp != null) {
                    nativeDeckDsp.setCustomBandGains((float) inLowGain, 1.0f, (float) inHighGain);
                }

                double fxSmooth = p * p * (3.0 - 2.0 * p);
                float fxInt = crossfadeEffectIntensity;
                if ("lowpass-out".equals(crossfadeEffectType) && fxInt > 0.01f) {
                    double minLp = 360.0 + (1.0 - fxInt) * 4200.0;
                    float lpHz = (float) (18000.0 * Math.pow(minLp / 18000.0, fxSmooth));
                    if (nextDeckDsp != null) nextDeckDsp.setLowPassHz(lpHz);
                    if (nativeDeckDsp != null) nativeDeckDsp.setHighPassHz(0.0f);
                } else if ("highpass-in".equals(crossfadeEffectType) && fxInt > 0.01f) {
                    double maxHp = 180.0 + fxInt * 2400.0;
                    float hpHz = (float) (maxHp * Math.pow(20.0 / maxHp, fxSmooth));
                    if (nativeDeckDsp != null) nativeDeckDsp.setHighPassHz(hpHz < 26.0f ? 0.0f : hpHz);
                    if (nextDeckDsp != null) nextDeckDsp.setLowPassHz(0.0f);
                } else if ("filter-sweep".equals(crossfadeEffectType) && fxInt > 0.01f) {
                    double minLp = 420.0 + (1.0 - fxInt) * 3800.0;
                    double maxHp = 220.0 + fxInt * 2200.0;
                    float lpHz = (float) (18000.0 * Math.pow(minLp / 18000.0, fxSmooth));
                    float hpHz = (float) (maxHp * Math.pow(20.0 / maxHp, fxSmooth));
                    if (nextDeckDsp != null) nextDeckDsp.setLowPassHz(lpHz);
                    if (nativeDeckDsp != null) nativeDeckDsp.setHighPassHz(hpHz < 26.0f ? 0.0f : hpHz);
                } else if ("echo-tail".equals(crossfadeEffectType) && fxInt > 0.01f) {
                    double minLp = 900.0 + (1.0 - fxInt) * 4500.0;
                    float lpHz = (float) (16000.0 * Math.pow(minLp / 16000.0, fxSmooth));
                    if (nextDeckDsp != null) nextDeckDsp.setLowPassHz(lpHz);
                } else {
                    if (nextDeckDsp != null) nextDeckDsp.setLowPassHz(0.0f);
                    if (nativeDeckDsp != null) nativeDeckDsp.setHighPassHz(0.0f);
                }

                if (crossfadeTempoSync) {
                    double lockEnd = Math.max(0.25, Math.min(0.95, crossfadeTempoLockCompleteProgress));
                    double x = Math.max(0.0, Math.min(1.0, p / lockEnd));
                    double s = x * x * (3.0 - 2.0 * x);
                    float speedA = (float) Math.max(0.92, Math.min(1.08, 1.0 + (crossfadeTargetTempoRatioA - 1.0) * s));
                    float speedB = (float) Math.max(0.92, Math.min(1.08, crossfadeInitialTempoRatioB + (1.0 - crossfadeInitialTempoRatioB) * s));
                    try {
                        nativePlayer.setPlaybackParameters(new PlaybackParameters(speedB, 1.0f));
                        if (!outgoingEnded && nextDeckPlayer != null) {
                            nextDeckPlayer.setPlaybackParameters(new PlaybackParameters(speedA, 1.0f));
                        }
                    } catch (Exception ignored) {}
                }
            } else if (sampleAccurateDspCrossfade && !crossfadeFadeInOnly) {
                // Smooth hardware-synced equal-power S-curve right on ExoPlayer AudioTrack (0ms lag, zero abrupt cutoff)
                double smoothP = p * p * (3.0 - 2.0 * p);
                float outGain = outgoingEnded ? 0.0f : (float) (Math.cos(smoothP * Math.PI * 0.5) * crossfadeTargetVolume);
                float inGain = (float) Math.min(1.0, Math.sin(smoothP * Math.PI * 0.5) * crossfadeTargetVolume * crossfadeGainCompLinear);
                try {
                    if (nextDeckPlayer != null) {
                        nextDeckPlayer.setVolume(Math.max(0.0f, outGain));
                    }
                    nativePlayer.setVolume(Math.max(0.0f, inGain));
                } catch (Exception ignored) {}

                // Gentle, continuous sub-bass handoff without harsh 120ms bass chops
                double outT = Math.max(0.0, Math.min(1.0, (p - 0.25) / 0.63));
                double outSmooth = outT * outT * (3.0 - 2.0 * outT);
                if (nextDeckDsp != null) nextDeckDsp.setHighPassHz(outT <= 0.0 ? 0.0f : (float) (25.0 + outSmooth * 240.0));

                double inT = Math.max(0.0, Math.min(1.0, (p - 0.10) / 0.45));
                double inSmooth = inT * inT * (3.0 - 2.0 * inT);
                if (nativeDeckDsp != null) nativeDeckDsp.setHighPassHz(inT >= 1.0 ? 0.0f : (float) (220.0 * (1.0 - inSmooth)));

                if (crossfadeTempoSync) {
                    double lockEnd = Math.max(0.25, Math.min(0.95, crossfadeTempoLockCompleteProgress));
                    double x = Math.max(0.0, Math.min(1.0, p / lockEnd));
                    double s = x * x * (3.0 - 2.0 * x);
                    float speedA = (float) Math.max(0.92, Math.min(1.08, 1.0 + (crossfadeTargetTempoRatioA - 1.0) * s));
                    float speedB = (float) Math.max(0.92, Math.min(1.08, crossfadeInitialTempoRatioB + (1.0 - crossfadeInitialTempoRatioB) * s));
                    try {
                        nativePlayer.setPlaybackParameters(new PlaybackParameters(speedB, 1.0f));
                        if (!outgoingEnded && nextDeckPlayer != null) {
                            nextDeckPlayer.setPlaybackParameters(new PlaybackParameters(speedA, 1.0f));
                        }
                    } catch (Exception ignored) {}
                }
            } else {
                // Fallback smoothness curve when no Stage 5 sample-accurate DSP plan is active
                double inP = Math.min(1.0, p / 0.82);
                double easedIn = 0.5 - 0.5 * Math.cos(inP * Math.PI);
                float inGain = (float) (Math.sin(easedIn * Math.PI * 0.5) * crossfadeTargetVolume);
                double easedOut = 0.5 - 0.5 * Math.cos(p * Math.PI);
                float outGain = outgoingEnded
                    ? 0.0f
                    : (float) (Math.pow(Math.max(0.0, Math.cos(easedOut * Math.PI * 0.5)), 1.35) * crossfadeTargetVolume);

                if (!crossfadeFadeInOnly) {
                    double outT = Math.max(0.0, Math.min(1.0, (p - 0.18) / 0.72));
                    double outSmooth = outT * outT * (3.0 - 2.0 * outT);
                    float outHpHz = outT <= 0.0 ? 0.0f : (float) (30.0 + outSmooth * 650.0);
                    if (nextDeckDsp != null) nextDeckDsp.setHighPassHz(outHpHz);

                    double inT = Math.max(0.0, Math.min(1.0, (p - 0.28) / 0.34));
                    double inSmooth = inT * inT * (3.0 - 2.0 * inT);
                    float inHpHz = inT >= 1.0 ? 0.0f : (float) (360.0 * (1.0 - inSmooth));
                    if (nativeDeckDsp != null) nativeDeckDsp.setHighPassHz(inHpHz);
                } else if (nativeDeckDsp != null) {
                    nativeDeckDsp.setHighPassHz(0.0f);
                }

                try {
                    if (!crossfadeFadeInOnly && nextDeckPlayer != null) {
                        nextDeckPlayer.setVolume(Math.max(0.0f, outGain));
                    }
                    nativePlayer.setVolume(Math.max(0.0f, inGain));
                } catch (Exception ignored) {}
            }

            if (p < 1.0 && (!outgoingEnded || crossfadeFadeInOnly)) {
                mainHandler.postDelayed(this, 16L);
                return;
            }

            isCrossfading = false;
            crossfadeIncomingReady = false;
            crossfadeFadeInOnly = false;
            sampleAccurateDspCrossfade = false;
            crossfadeTempoSync = false;
            crossfadeIsCustomMix = false;
            crossfadeEffectType = "none";
            crossfadeEffectIntensity = 0.0f;
            scheduledAutoMixPlan = null;
            if (nativeDeckDsp != null) {
                nativeDeckDsp.stopSampleAccurateAutoMix();
                nativeDeckDsp.setHighPassHz(0.0f);
                nativeDeckDsp.clearCustomMixDsp();
            }
            if (nextDeckDsp != null) {
                nextDeckDsp.stopSampleAccurateAutoMix();
                nextDeckDsp.setHighPassHz(0.0f);
                nextDeckDsp.clearCustomMixDsp();
            }
            try {
                nativePlayer.setVolume(crossfadeTargetVolume);
                nativePlayer.setPlaybackParameters(new PlaybackParameters((float) (currentPlaybackRate > 0 ? currentPlaybackRate : 1.0), 1.0f));
            } catch (Exception ignored) {}
            if (nextDeckPlayer != null) {
                try {
                    nextDeckPlayer.setPlayWhenReady(false);
                    nextDeckPlayer.pause();
                    nextDeckPlayer.stop();
                    nextDeckPlayer.clearMediaItems();
                    nextDeckPlayer.release();
                } catch (Exception ignored) {}
                nextDeckPlayer = null;
                nextDeckDsp = null;
            }
            try {
                nativePlayer.setAudioAttributes(buildMediaAudioAttributes(), true);
            } catch (Exception ignored) {}
            emitNativeState("crossfadeComplete", null);
        }
    };

    private final IBinder binder = new LocalBinder();

    public class LocalBinder extends Binder {
        public SoundifyMediaService getService() {
            return SoundifyMediaService.this;
        }
    }

    public static SoundifyMediaService getInstance() {
        return instance;
    }

    public interface AutoStateListener {
        void onAutoStateChanged();
    }

    public static final class AutoStateSnapshot {
        public final String trackId;
        public final String title;
        public final String artist;
        public final String album;
        public final String coverUrl;
        public final byte[] artworkData;
        public final String artworkContentUri;
        public final boolean isPlaying;
        public final long positionMs;
        public final long durationMs;
        public final float playbackSpeed;
        public final boolean shuffle;
        public final String repeatMode;
        public final boolean isLiked;
        public final boolean hasPrevious;
        public final boolean hasNext;

        AutoStateSnapshot(
            String trackId,
            String title,
            String artist,
            String album,
            String coverUrl,
            byte[] artworkData,
            String artworkContentUri,
            boolean isPlaying,
            long positionMs,
            long durationMs,
            float playbackSpeed,
            boolean shuffle,
            String repeatMode,
            boolean isLiked,
            boolean hasPrevious,
            boolean hasNext
        ) {
            this.trackId = trackId;
            this.title = title;
            this.artist = artist;
            this.album = album;
            this.coverUrl = coverUrl;
            this.artworkData = artworkData;
            this.artworkContentUri = artworkContentUri;
            this.isPlaying = isPlaying;
            this.positionMs = positionMs;
            this.durationMs = durationMs;
            this.playbackSpeed = playbackSpeed;
            this.shuffle = shuffle;
            this.repeatMode = repeatMode;
            this.isLiked = isLiked;
            this.hasPrevious = hasPrevious;
            this.hasNext = hasNext;
        }
    }

    private static final java.util.concurrent.CopyOnWriteArrayList<AutoStateListener> autoStateListeners =
        new java.util.concurrent.CopyOnWriteArrayList<>();

    public static void registerAutoStateListener(AutoStateListener listener) {
        if (listener != null) {
            autoStateListeners.addIfAbsent(listener);
        }
    }

    public static void unregisterAutoStateListener(AutoStateListener listener) {
        if (listener != null) {
            autoStateListeners.remove(listener);
        }
    }

    private void notifyAutoStateListeners() {
        for (AutoStateListener l : autoStateListeners) {
            try {
                l.onAutoStateChanged();
            } catch (Throwable ignored) {}
        }
    }

    public AutoStateSnapshot getAutoStateSnapshot() {
        long durMs = currentDurationSec > 0 ? Math.round(currentDurationSec * 1000.0) : 0L;
        long posMs = Math.max(0L, Math.round(currentPositionSec * 1000.0));
        if (nativeAudioActive && nativePlayer != null) {
            try {
                posMs = Math.max(0L, nativePlayer.getCurrentPosition());
                long nd = nativePlayer.getDuration();
                if (nd > 0 && nd != androidx.media3.common.C.TIME_UNSET) {
                    durMs = nd;
                }
            } catch (Throwable ignored) {}
        }
        String effectiveAlbum = (currentCarLyricLine != null && !currentCarLyricLine.isEmpty())
            ? currentCarLyricLine
            : currentAlbum;
        String safeId = currentTrackId != null ? currentTrackId : "";
        boolean liked = !safeId.isEmpty() && safeId.equals(likedTrackId) && currentTrackLiked;
        return new AutoStateSnapshot(
            safeId,
            currentTitle != null && !currentTitle.isEmpty() ? currentTitle : "Soundify",
            currentArtist != null ? currentArtist : "",
            effectiveAlbum != null ? effectiveAlbum : "",
            currentCoverUrl != null ? currentCoverUrl : "",
            cachedArtworkJpegBytes,
            cachedArtworkContentUri != null ? cachedArtworkContentUri : "",
            isPlaying,
            posMs,
            durMs,
            (float) (currentPlaybackRate > 0 ? currentPlaybackRate : 1.0),
            nativeShuffle,
            nativeRepeatMode,
            liked,
            !nativeQueue.isEmpty() || (currentTitle != null && !currentTitle.isEmpty()),
            !nativeQueue.isEmpty() || (currentTitle != null && !currentTitle.isEmpty())
        );
    }

    public void setLikedStateFromApp(final String trackId, final boolean liked) {
        mainHandler.post(() -> {
            likedTrackId = trackId != null ? trackId : "";
            currentTrackLiked = liked;
            notifyAutoStateListeners();
        });
    }

    public void toggleLikeFromCar() {
        mainHandler.post(() -> {
            String tid = currentTrackId != null ? currentTrackId : "";
            if (!tid.isEmpty()) {
                boolean next = !(tid.equals(likedTrackId) && currentTrackLiked);
                likedTrackId = tid;
                currentTrackLiked = next;
                JSObject data = new JSObject();
                data.put("trackId", tid);
                data.put("liked", next);
                MediaSessionPlugin.sendMediaAction("toggleLike", data);
                notifyAutoStateListeners();
            }
        });
    }

    public void startSongRadioFromCar() {
        mainHandler.post(() -> {
            JSObject data = new JSObject();
            data.put("trackId", currentTrackId != null ? currentTrackId : "");
            MediaSessionPlugin.sendMediaAction("startSongRadio", data);
        });
    }

    public void setShuffleFromCar(final boolean shuffle) {
        nativeShuffle = shuffle;
        JSObject data = new JSObject();
        data.put("shuffle", shuffle);
        MediaSessionPlugin.sendMediaAction("setShuffle", data);
        notifyAutoStateListeners();
    }

    public void setRepeatFromCar(final String mode) {
        nativeSetRepeatMode(mode);
        JSObject data = new JSObject();
        data.put("repeatMode", nativeRepeatMode);
        MediaSessionPlugin.sendMediaAction("setRepeatMode", data);
        notifyAutoStateListeners();
    }

    public interface SessionTokenListener {
        void onTokenReady(MediaSession.Token token);
    }

    private static final java.util.concurrent.CopyOnWriteArrayList<SessionTokenListener> sessionTokenListeners =
        new java.util.concurrent.CopyOnWriteArrayList<>();

    public static void registerSessionTokenListener(SessionTokenListener listener) {
        if (listener == null) return;
        sessionTokenListeners.addIfAbsent(listener);
        SoundifyMediaService current = instance;
        if (current != null && current.mediaSession != null) {
            try {
                listener.onTokenReady(current.mediaSession.getSessionToken());
            } catch (Throwable ignored) {}
        }
    }

    public static void unregisterSessionTokenListener(SessionTokenListener listener) {
        if (listener != null) {
            sessionTokenListeners.remove(listener);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;

        createNotificationChannel();
        loadSavedAudioEffects();
        loadSavedSmartTrackBuffering();
        initMediaSession();
        initAudioManager();
        initWakeLock();
        registerBecomingNoisyReceiver();
        if (mediaSession != null) {
            MediaSession.Token token = mediaSession.getSessionToken();
            for (SessionTokenListener l : sessionTokenListeners) {
                try {
                    l.onTokenReady(token);
                } catch (Throwable ignored) {}
            }
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureForegroundNotification();
        if (intent != null && intent.getAction() != null) {
            handleAction(intent);
        }
        MediaSessionPlugin.applyPendingLyricsToService(this);
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return binder;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        try {
            mainHandler.removeCallbacks(nativeProgressTicker);
            mainHandler.removeCallbacks(pendingCrossfadeWaitTicker);
            cancelCrossfadeOnMainThread();
            if (nativePlayer != null) {
                try {
                    long posMs = resolveSafePositionMs(nativePlayer.getCurrentPosition());
                    if (posMs > 0L) {
                        currentPositionSec = posMs / 1000.0;
                    }
                    nativePlayer.setPlayWhenReady(false);
                    nativePlayer.pause();
                } catch (Throwable ignored) {}
            }
            isPlaying = false;
            nativeSnapshotPlaying = false;
            nativeSnapshotBuffering = false;
            nativeSnapshotPosSec = currentPositionSec;
            playbackStateForceNext = true;
            updatePlaybackState(false, currentPositionSec, currentDurationSec, currentPlaybackRate);
            persistLiveSnapshotIfDue(true);
            releaseWakeLock();
            stopForegroundService();
            stopSelf();
        } catch (Throwable ignored) {
            persistLiveSnapshotIfDue(true);
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        persistLiveSnapshotIfDue(true);
        instance = null;
        mainHandler.removeCallbacks(nativeProgressTicker);
        mainHandler.removeCallbacks(carLyricSchedulerRunnable);
        mainHandler.removeCallbacks(crossfadeTicker);
        mainHandler.removeCallbacks(pendingCrossfadeWaitTicker);
        mainHandler.removeCallbacks(nativeFadeOutTicker);
        mainHandler.removeCallbacks(nextDeckIntroScanTicker);
        nextDeckIntroScanning = false;
        pendingCrossfade = false;
        isCrossfading = false;
        nativeAudioActive = false;
        stopFadingOutPlayerOnMainThread();
        if (nativePlayer != null) {
            try {
                nativePlayer.release();
            } catch (Exception ignored) {}
            nativePlayer = null;
        }
        if (nextDeckPlayer != null) {
            try {
                nextDeckPlayer.release();
            } catch (Exception ignored) {}
            nextDeckPlayer = null;
        }
        unregisterBecomingNoisyReceiver();
        releaseWakeLock();
        abandonAudioFocus();
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Exception ignored) {}
            mediaSession = null;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {}
        isForeground = false;
        try {
            executorService.shutdownNow();
        } catch (Exception ignored) {}
        try {
            artworkExecutor.shutdownNow();
        } catch (Exception ignored) {}
        try {
            queueResolverExecutor.shutdownNow();
        } catch (Exception ignored) {}
        try {
            autoMixAnalyzerExecutor.shutdownNow();
        } catch (Exception ignored) {}
        synchronized (SMART_CACHE_LOCK) {
            if (smartTrackCache != null) {
                try {
                    smartTrackCache.release();
                } catch (Throwable ignored) {}
                smartTrackCache = null;
            }
        }
        super.onDestroy();
    }

    private void handleAction(Intent intent) {
        String action = intent.getAction();
        if (action == null) return;

        switch (action) {
            case ACTION_START_SERVICE:
                String startTitle = intent.getStringExtra("title");
                if (startTitle != null && !startTitle.isEmpty()) {
                    updateMetadataFromBridge(
                        startTitle,
                        intent.getStringExtra("artist"),
                        intent.getStringExtra("album"),
                        intent.getStringExtra("coverUrl"),
                        intent.getDoubleExtra("duration", 0.0),
                        intent.getStringExtra("trackId")
                    );
                }
                ensureForegroundNotification();
                break;

            case ACTION_PLAY_CAR_MEDIA_ID:
                String carMediaId = intent.getStringExtra("mediaId");
                ensureForegroundNotification();
                if (carMediaId != null && !carMediaId.isEmpty()) {
                    playFromCarMediaId(carMediaId);
                }
                break;

            case ACTION_SYNC_STATE:
                String syncTitle = intent.getStringExtra("title");
                if (syncTitle != null && !syncTitle.isEmpty()) {
                    updateMetadataFromBridge(
                        syncTitle,
                        intent.getStringExtra("artist"),
                        intent.getStringExtra("album"),
                        intent.getStringExtra("coverUrl"),
                        intent.getDoubleExtra("duration", currentDurationSec),
                        intent.getStringExtra("trackId")
                    );
                }
                boolean syncPlaying = intent.getBooleanExtra("isPlaying", true);
                double syncPos = intent.getDoubleExtra("position", currentPositionSec);
                double syncDuration = intent.getDoubleExtra("duration", currentDurationSec);
                double syncRate = intent.getDoubleExtra("playbackRate", currentPlaybackRate);
                if (nativeAudioActive && nativePlayer != null) {
                    // Authoritative position lives in ExoPlayer; never let hidden <audio> position overwrite it.
                    mainHandler.post(() -> {
                        if (nativePlayer != null && nativeAudioActive) {
                            long posMs = Math.max(0L, nativePlayer.getCurrentPosition());
                            long durMs = nativePlayer.getDuration();
                            currentPositionSec = posMs / 1000.0;
                            if (durMs > 0 && durMs != androidx.media3.common.C.TIME_UNSET) {
                                currentDurationSec = durMs / 1000.0;
                            }
                            updatePlaybackState(nativePlayer.isPlaying(), currentPositionSec, currentDurationSec, currentPlaybackRate);
                        }
                    });
                } else {
                    // Sync service/notification state from JS without echoing mediaAction back to JS
                    // and without stealing AudioFocus from Chromium WebView's <audio> element.
                    updatePlaybackState(syncPlaying, syncPos, syncDuration, syncRate);
                }
                break;

            case ACTION_PLAY:
                String playTitle = intent.getStringExtra("title");
                if (playTitle != null && !playTitle.isEmpty()) {
                    updateMetadataFromBridge(
                        playTitle,
                        intent.getStringExtra("artist"),
                        intent.getStringExtra("album"),
                        intent.getStringExtra("coverUrl"),
                        intent.getDoubleExtra("duration", currentDurationSec),
                        intent.getStringExtra("trackId")
                    );
                }
                boolean hasExplicitPlayPos = intent.hasExtra("position");
                double explicitPlayPos = hasExplicitPlayPos
                    ? Math.max(0.0, intent.getDoubleExtra("position", 0.0))
                    : currentPositionSec;
                double playRate = intent.getDoubleExtra("playbackRate", currentPlaybackRate);
                currentPlaybackRate = playRate > 0 ? playRate : 1.0;
                if (nativeAudioActive && nativePlayer != null) {
                    if (hasExplicitPlayPos) {
                        nativeSeek(explicitPlayPos);
                    }
                    nativePlay();
                    MediaSessionPlugin.sendMediaAction("play", null);
                } else {
                    currentPositionSec = explicitPlayPos;
                    acquireWakeLock();
                    if ((currentTrackId == null || currentTrackId.isEmpty())
                        && nativeQueue.isEmpty()
                        && (currentTitle == null || currentTitle.isEmpty() || "Soundify".equals(currentTitle))) {
                        java.io.File privateDir = new java.io.File(getFilesDir(), "soundify_offline");
                        java.io.File[] files = privateDir.listFiles();
                        if (files != null) {
                            for (java.io.File f : files) {
                                if (!f.isFile() || !f.getName().endsWith(".mp3") || f.length() <= 1024L) continue;
                                String baseName = f.getName().substring(0, f.getName().length() - 4);
                                String offlineId = baseName;
                                java.io.File metaFile = new java.io.File(privateDir, baseName + ".meta.json");
                                if (metaFile.exists()) {
                                    try {
                                        String raw = new String(
                                            readMetadataBytes(metaFile),
                                            java.nio.charset.StandardCharsets.UTF_8
                                        );
                                        JSONObject meta = new JSONObject(raw);
                                        String parsedId = meta.optString("trackId", "");
                                        if (!parsedId.isEmpty()) offlineId = parsedId;
                                    } catch (Exception ignored) {}
                                }
                                playFromCarMediaId("offline:" + offlineId);
                                break;
                            }
                        }
                    }
                    isPlaying = true;
                    updatePlaybackState(true, currentPositionSec, currentDurationSec, currentPlaybackRate);
                    MediaSessionPlugin.sendMediaAction("play", null);
                }
                break;

            case ACTION_PAUSE:
                if (nativeAudioActive && nativePlayer != null) {
                    nativePause();
                    MediaSessionPlugin.sendMediaAction("pause", null);
                } else {
                    isPlaying = false;
                    releaseWakeLock();
                    updatePlaybackState(false, currentPositionSec, currentDurationSec, currentPlaybackRate);
                    MediaSessionPlugin.sendMediaAction("pause", null);
                }
                break;

            case ACTION_PLAY_PAUSE:
                if (nativeAudioActive && nativePlayer != null) {
                    mainHandler.post(() -> {
                        if (nativePlayer != null) {
                            if (nativePlayer.getPlaybackState() == Player.STATE_ENDED) {
                                nativeReplayOnMainThread();
                                MediaSessionPlugin.sendMediaAction("play", null);
                            } else if (nativePlayer.getPlayWhenReady() || nativePlayer.isPlaying() || isCrossfading) {
                                nativePause();
                                MediaSessionPlugin.sendMediaAction("pause", null);
                            } else {
                                nativePlay();
                                MediaSessionPlugin.sendMediaAction("play", null);
                            }
                        }
                    });
                } else {
                    isPlaying = !isPlaying;
                    if (isPlaying) {
                        acquireWakeLock();
                    } else {
                        releaseWakeLock();
                    }
                    updatePlaybackState(isPlaying, currentPositionSec, currentDurationSec, currentPlaybackRate);
                    MediaSessionPlugin.sendMediaAction("togglePlay", null);
                }
                break;

            case ACTION_NEXT:
                if (nativeAudioActive || nativePlayer != null) {
                    mainHandler.post(this::nativeSkipNextFromServiceOnMainThread);
                } else if (!nativeQueue.isEmpty()) {
                    final String beforeTrackId = currentTrackId != null ? currentTrackId : "";
                    final boolean beforePlaying = isPlaying;
                    MediaSessionPlugin.sendMediaAction("next", null);
                    mainHandler.postDelayed(() -> {
                        if (!nativeAudioActive && !nativeQueue.isEmpty()) {
                            String afterTrackId = currentTrackId != null ? currentTrackId : "";
                            if (afterTrackId.equals(beforeTrackId) && isPlaying == beforePlaying) {
                                nativeSkipNextFromServiceOnMainThread();
                            }
                        }
                    }, 750L);
                } else {
                    MediaSessionPlugin.sendMediaAction("next", null);
                }
                break;

            case ACTION_PREV:
                if (nativeAudioActive || nativePlayer != null) {
                    mainHandler.post(this::nativeSkipPrevFromServiceOnMainThread);
                } else if (!nativeQueue.isEmpty()) {
                    final String beforeTrackId = currentTrackId != null ? currentTrackId : "";
                    final boolean beforePlaying = isPlaying;
                    MediaSessionPlugin.sendMediaAction("prev", null);
                    mainHandler.postDelayed(() -> {
                        if (!nativeAudioActive && !nativeQueue.isEmpty()) {
                            String afterTrackId = currentTrackId != null ? currentTrackId : "";
                            if (afterTrackId.equals(beforeTrackId) && isPlaying == beforePlaying) {
                                nativeSkipPrevFromServiceOnMainThread();
                            }
                        }
                    }, 750L);
                } else {
                    MediaSessionPlugin.sendMediaAction("prev", null);
                }
                break;

            case ACTION_STOP:
                nativeStop();
                stopForegroundService();
                MediaSessionPlugin.sendMediaAction("stop", null);
                break;

            case ACTION_SEEK:
                double seekPos = intent.getDoubleExtra("position", currentPositionSec);
                currentPositionSec = seekPos;
                if (nativeAudioActive && nativePlayer != null) {
                    nativeSeek(seekPos);
                }
                JSObject seekData = new JSObject();
                seekData.put("position", seekPos);
                MediaSessionPlugin.sendMediaAction("seek", seekData);
                updatePlaybackState(isPlaying, seekPos, currentDurationSec, currentPlaybackRate);
                break;

            case ACTION_PLAY_NATIVE_STREAM:
                String streamUrl = intent.getStringExtra("url");
                long intentStreamEpoch = intent.getLongExtra("streamEpoch", -1L);
                if (intentStreamEpoch >= 0L && isStaticStreamEpochStale(intentStreamEpoch)) {
                    break;
                }
                if (streamUrl != null && !streamUrl.isEmpty()) {
                    playNativeStreamWithEpoch(
                        streamUrl,
                        intent.getStringExtra("authToken"),
                        intent.getDoubleExtra("startSec", 0.0),
                        (float) intent.getDoubleExtra("playbackRate", 1.0),
                        (float) intent.getDoubleExtra("volume", 1.0),
                        intent.getStringExtra("title"),
                        intent.getStringExtra("artist"),
                        intent.getStringExtra("album"),
                        intent.getStringExtra("coverUrl"),
                        intent.getDoubleExtra("duration", 0.0),
                        intent.getStringExtra("trackId"),
                        intentStreamEpoch
                    );
                }
                break;

            case ACTION_UPDATE_METADATA:
                String title = intent.getStringExtra("title");
                String artist = intent.getStringExtra("artist");
                String album = intent.getStringExtra("album");
                String coverUrl = intent.getStringExtra("coverUrl");
                double duration = intent.getDoubleExtra("duration", 0.0);
                String trackId = intent.getStringExtra("trackId");
                updateMetadataFromBridge(title, artist, album, coverUrl, duration, trackId);
                break;

            case ACTION_MEDIA_BUTTON:
                KeyEvent keyEvent = intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                if (keyEvent != null && keyEvent.getAction() == KeyEvent.ACTION_DOWN) {
                    handleMediaKeyEvent(keyEvent);
                }
                break;

            default:
                break;
        }
    }

    private void handleMediaKeyEvent(KeyEvent event) {
        switch (event.getKeyCode()) {
            case KeyEvent.KEYCODE_MEDIA_PLAY:
                handleAction(new Intent(ACTION_PLAY));
                break;
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                handleAction(new Intent(ACTION_PAUSE));
                break;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_HEADSETHOOK:
                handleAction(new Intent(ACTION_PLAY_PAUSE));
                break;
            case KeyEvent.KEYCODE_MEDIA_NEXT:
                handleAction(new Intent(ACTION_NEXT));
                break;
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS:
                handleAction(new Intent(ACTION_PREV));
                break;
            case KeyEvent.KEYCODE_MEDIA_STOP:
                handleAction(new Intent(ACTION_STOP));
                break;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                Intent ff = new Intent(ACTION_SEEK);
                ff.putExtra("position", currentPositionSec + 10.0);
                handleAction(ff);
                break;
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                Intent rw = new Intent(ACTION_SEEK);
                rw.putExtra("position", Math.max(0.0, currentPositionSec - 10.0));
                handleAction(rw);
                break;
            default:
                break;
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Soundify Audio Playback",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Background audio controls and media notification");
            channel.setShowBadge(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);

            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private void initMediaSession() {
        mediaSession = new MediaSession(this, "SoundifyMediaSession");
        mediaSession.setFlags(
            MediaSession.FLAG_HANDLES_MEDIA_BUTTONS |
            MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS
        );

        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                handleAction(new Intent(ACTION_PLAY));
            }

            @Override
            public void onPause() {
                handleAction(new Intent(ACTION_PAUSE));
            }

            @Override
            public void onSkipToNext() {
                handleAction(new Intent(ACTION_NEXT));
            }

            @Override
            public void onSkipToPrevious() {
                handleAction(new Intent(ACTION_PREV));
            }

            @Override
            public void onSeekTo(long pos) {
                Intent seekIntent = new Intent(ACTION_SEEK);
                seekIntent.putExtra("position", pos / 1000.0);
                handleAction(seekIntent);
            }

            @Override
            public void onStop() {
                handleAction(new Intent(ACTION_STOP));
            }

            @Override
            public void onPlayFromMediaId(String mediaId, android.os.Bundle extras) {
                playFromCarMediaId(mediaId);
            }

            @Override
            public void onPlayFromSearch(String query, android.os.Bundle extras) {
                String q = query != null ? query.trim().toLowerCase(java.util.Locale.ROOT) : "";
                if (q.isEmpty()) {
                    handleAction(new Intent(ACTION_PLAY));
                    return;
                }
                for (BrowseTrackInfo entry : getQueueEntriesForBrowse()) {
                    if ((entry.title != null && entry.title.toLowerCase(java.util.Locale.ROOT).contains(q))
                        || (entry.artist != null && entry.artist.toLowerCase(java.util.Locale.ROOT).contains(q))) {
                        playFromCarMediaId("queue:" + entry.id);
                        return;
                    }
                }
                java.io.File privateDir = new java.io.File(getFilesDir(), "soundify_offline");
                java.io.File[] files = privateDir.listFiles();
                if (files != null) {
                    for (java.io.File f : files) {
                        if (!f.isFile() || !f.getName().endsWith(".meta.json")) continue;
                        try {
                            String raw = new String(
                                readMetadataBytes(f),
                                java.nio.charset.StandardCharsets.UTF_8
                            );
                            JSONObject meta = new JSONObject(raw);
                            String t = meta.optString("title", "").toLowerCase(java.util.Locale.ROOT);
                            String a = meta.optString("artist", "").toLowerCase(java.util.Locale.ROOT);
                            String tid = meta.optString("trackId", "");
                            if (!tid.isEmpty() && (t.contains(q) || a.contains(q))) {
                                playFromCarMediaId("offline:" + tid);
                                return;
                            }
                        } catch (Exception ignored) {}
                    }
                }
            }

            @Override
            public boolean onMediaButtonEvent(Intent mediaButtonIntent) {
                if (mediaButtonIntent != null && ACTION_MEDIA_BUTTON.equals(mediaButtonIntent.getAction())) {
                    KeyEvent event = mediaButtonIntent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                    if (event != null && event.getAction() == KeyEvent.ACTION_DOWN) {
                        handleMediaKeyEvent(event);
                        return true;
                    }
                }
                return super.onMediaButtonEvent(mediaButtonIntent);
            }
        });

        // Setup PendingIntent for media buttons
        Intent mediaButtonIntent = new Intent(Intent.ACTION_MEDIA_BUTTON);
        mediaButtonIntent.setClass(this, MediaButtonReceiver.class);
        PendingIntent mbrPendingIntent = PendingIntent.getBroadcast(
            this,
            0,
            mediaButtonIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0)
        );
        mediaSession.setMediaButtonReceiver(mbrPendingIntent);
        mediaSession.setActive(true);
    }

    private void initAudioManager() {
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audioManager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                audioManager.registerAudioDeviceCallback(new android.media.AudioDeviceCallback() {
                    @Override
                    public void onAudioDevicesAdded(AudioDeviceInfo[] addedDevices) {
                        lastBluetoothCheckElapsedMs = 0L;
                        if (isPlaying) {
                            mainHandler.post(() -> {
                                isBluetoothAudioOutputConnectedCached(true);
                                long posMs = resolveEffectiveCarPositionMs();
                                lastPlaybackPosAnchorMs = posMs;
                                lastPlaybackAnchorElapsedMs = SystemClock.elapsedRealtime();
                                syncNativeCarLyricForPosition(posMs);
                                if (carLiveLyricsEnabled && nativeSyncedLyrics.isEmpty() && !currentTitle.isEmpty()) {
                                    triggerNativeBackgroundLyricsFetch(currentTrackId, currentTitle, currentArtist, (int) Math.round(currentDurationSec));
                                }
                            });
                        }
                    }

                    @Override
                    public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
                        lastBluetoothCheckElapsedMs = 0L;
                    }
                }, mainHandler);
            } catch (Throwable ignored) {}
        }
    }

    private boolean isScreenInteractive() {
        try {
            return powerManager == null || powerManager.isInteractive();
        } catch (Throwable ignored) {
            return true;
        }
    }

    private boolean isRemoteStreamUrl(String url) {
        if (url == null) return false;
        String trimmed = url.trim().toLowerCase();
        return trimmed.startsWith("http://") || trimmed.startsWith("https://");
    }

    private void initWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            this.powerManager = pm;
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG);
                wakeLock.setReferenceCounted(false);
            }
        } catch (Exception ignored) {}
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, WIFI_LOCK_TAG);
                    wifiLock.setReferenceCounted(false);
                }
            } else {
                // Android 10+ foreground media services stream cleanly under standard Wi-Fi power-save;
                // avoid holding a low-latency Wi-Fi lock that disables 802.11 PSM and drains battery.
                wifiLock = null;
            }
        } catch (Exception ignored) {}
    }

    public synchronized void acquireWakeLock() {
        boolean exoHoldsWakeLock = nativeAudioActive && nativePlayer != null && nativePlayer.isPlaying();
        try {
            if (wakeLock != null) {
                if (exoHoldsWakeLock) {
                    // nativePlayer.setWakeMode(C.WAKE_MODE_LOCAL) already holds ExoPlayer:WakeLockManager.
                    // Avoid holding a duplicate PARTIAL_WAKE_LOCK simultaneously.
                    if (wakeLock.isHeld()) {
                        wakeLock.release();
                    }
                } else if (!wakeLock.isHeld()) {
                    wakeLock.acquire(10 * 60 * 1000L);
                }
            }
        } catch (Exception ignored) {}
        try {
            boolean needsWifi = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && isRemoteStreamUrl(lastNativeStreamUrl);
            if (wifiLock != null) {
                if (needsWifi && !wifiLock.isHeld()) {
                    wifiLock.acquire();
                } else if (!needsWifi && wifiLock.isHeld()) {
                    wifiLock.release();
                }
            }
        } catch (Exception ignored) {}
    }

    public synchronized void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {}
        try {
            if (wifiLock != null && wifiLock.isHeld()) {
                wifiLock.release();
            }
        } catch (Exception ignored) {}
    }

    public boolean requestAudioFocus() {
        if (audioManager == null) return false;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (audioFocusRequest == null) {
                AudioAttributes playbackAttributes = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build();

                audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(playbackAttributes)
                    .setAcceptsDelayedFocusGain(true)
                    .setOnAudioFocusChangeListener(audioFocusChangeListener)
                    .build();
            }
            int res = audioManager.requestAudioFocus(audioFocusRequest);
            return res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        } else {
            int res = audioManager.requestAudioFocus(
                audioFocusChangeListener,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN
            );
            return res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        }
    }

    public void abandonAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (audioFocusRequest != null) {
                    audioManager.abandonAudioFocusRequest(audioFocusRequest);
                }
            } else {
                audioManager.abandonAudioFocus(audioFocusChangeListener);
            }
        } catch (Exception ignored) {}
    }

    private final AudioManager.OnAudioFocusChangeListener audioFocusChangeListener = new AudioManager.OnAudioFocusChangeListener() {
        @Override
        public void onAudioFocusChange(int focusChange) {
            if (nativeAudioActive) {
                // ExoPlayer natively owns AudioFocus when handleAudioFocus = true; ignore
                // legacy WebView focus listener callbacks so MIUI/Android never force-pause.
                return;
            }
            JSObject data = new JSObject();
            switch (focusChange) {
                case AudioManager.AUDIOFOCUS_GAIN:
                    data.put("state", "gain");
                    data.put("shouldResume", wasPlayingBeforeTransientLoss);
                    if (wasPlayingBeforeTransientLoss) {
                        acquireWakeLock();
                        isPlaying = true;
                        updatePlaybackState(true, currentPositionSec, currentDurationSec, currentPlaybackRate);
                    }
                    wasPlayingBeforeTransientLoss = false;
                    MediaSessionPlugin.sendMediaAction("audioFocusChange", data);
                    break;

                case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT:
                    wasPlayingBeforeTransientLoss = isPlaying;
                    isPlaying = false;
                    releaseWakeLock();
                    updatePlaybackState(false, currentPositionSec, currentDurationSec, currentPlaybackRate);
                    data.put("state", "transientLoss");
                    MediaSessionPlugin.sendMediaAction("audioFocusChange", data);
                    break;

                case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK:
                    data.put("state", "duck");
                    MediaSessionPlugin.sendMediaAction("audioFocusChange", data);
                    break;

                case AudioManager.AUDIOFOCUS_LOSS:
                    wasPlayingBeforeTransientLoss = false;
                    isPlaying = false;
                    releaseWakeLock();
                    updatePlaybackState(false, currentPositionSec, currentDurationSec, currentPlaybackRate);
                    data.put("state", "loss");
                    MediaSessionPlugin.sendMediaAction("audioFocusChange", data);
                    break;

                default:
                    break;
            }
        }
    };

    private final BroadcastReceiver becomingNoisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                wasPlayingBeforeTransientLoss = false;
                if (nativeAudioActive && nativePlayer != null) {
                    // Pause native ExoPlayer immediately, cancel any active/pending crossfade
                    // and nextDeckPlayer, bump nativeStreamEpoch so in-flight opens cannot
                    // resume onto the phone speaker, and keep notification state in sync.
                    nativePause();
                } else {
                    isPlaying = false;
                    nativeSnapshotPlaying = false;
                    nativeSnapshotBuffering = false;
                    cancelCrossfadeOnMainThread();
                    releaseWakeLock();
                    updatePlaybackState(false, currentPositionSec, currentDurationSec, currentPlaybackRate);
                }
                MediaSessionPlugin.sendMediaAction("becomingNoisy", null);
            }
        }
    };

    private void registerBecomingNoisyReceiver() {
        if (!isBecomingNoisyRegistered) {
            try {
                IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    registerReceiver(becomingNoisyReceiver, filter, Context.RECEIVER_EXPORTED);
                } else {
                    registerReceiver(becomingNoisyReceiver, filter);
                }
                isBecomingNoisyRegistered = true;
            } catch (Exception ignored) {}
        }
    }

    private void unregisterBecomingNoisyReceiver() {
        if (isBecomingNoisyRegistered) {
            try {
                unregisterReceiver(becomingNoisyReceiver);
                isBecomingNoisyRegistered = false;
            } catch (Exception ignored) {}
        }
    }

    /**
     * Guards external JS/WebView metadata pushes so a waking or remounting WebView holding a stale
     * trackId (e.g. Track 1 after background auto-advance reached Track 4) can never clobber the
     * live native ExoPlayer trackId or notification metadata.
     */
    public void updateMetadataFromBridge(
        final String title,
        final String artist,
        final String album,
        final String coverUrl,
        final double durationSec,
        final String trackId
    ) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post(() -> updateMetadataFromBridge(title, artist, album, coverUrl, durationSec, trackId));
            return;
        }
        String safeTrackId = (trackId != null) ? trackId.trim() : "";
        String liveTrackId = (this.currentTrackId != null) ? this.currentTrackId.trim() : "";
        if (this.nativeAudioActive && !liveTrackId.isEmpty() && !safeTrackId.isEmpty() && !safeTrackId.equals(liveTrackId)) {
            return;
        }
        updateMetadata(title, artist, album, coverUrl, durationSec, trackId);
    }

    public void updateMetadata(
        final String title,
        final String artist,
        final String album,
        final String coverUrl,
        final double durationSec,
        final String trackId
    ) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post(() -> updateMetadata(title, artist, album, coverUrl, durationSec, trackId));
            return;
        }
        this.currentTitle = (title != null && !title.isEmpty()) ? title : "Soundify";
        this.currentArtist = (artist != null) ? artist : "";
        this.currentAlbum = (album != null) ? album : "";
        this.currentDurationSec = durationSec;

        String safeCoverUrl = (coverUrl != null) ? coverUrl : "";
        String safeTrackId = (trackId != null) ? trackId : "";
        boolean trackChanged = !safeTrackId.equals(this.currentTrackId);
        boolean coverChanged = !safeCoverUrl.equals(this.currentCoverUrl);
        this.currentTrackId = safeTrackId;
        this.currentCoverUrl = safeCoverUrl;

        if (trackChanged || coverChanged) {
            if (trackChanged) {
                MediaSessionPlugin.syncLastMetadata(
                    this.currentTitle,
                    this.currentArtist,
                    this.currentAlbum,
                    this.currentCoverUrl,
                    this.currentDurationSec,
                    safeTrackId
                );
                this.currentCarLyricLine = "";
                this.lastCarLyricPushElapsedMs = 0L;
                this.playbackStateForceNext = true;
                this.nativeSyncedLyricsTrackId = safeTrackId;
                List<NativeLyricLine> cachedLines;
                synchronized (nativeLyricsCacheByTrackId) {
                    cachedLines = nativeLyricsCacheByTrackId.get(safeTrackId);
                }
                if (cachedLines != null && !cachedLines.isEmpty()) {
                    this.nativeSyncedLyrics = cachedLines;
                    syncNativeCarLyricForPosition((long) (this.currentPositionSec * 1000.0));
                } else {
                    this.nativeSyncedLyrics = new ArrayList<>();
                    if (carLiveLyricsEnabled && !this.currentTitle.isEmpty()) {
                        triggerNativeBackgroundLyricsFetch(safeTrackId, this.currentTitle, this.currentArtist, (int) Math.round(durationSec));
                    }
                }
            }
            if (trackChanged) {
                this.cachedArtworkBitmap = null;
                this.cachedArtworkJpegBytes = null;
                this.cachedArtworkContentUri = "";
                artworkRequestSeq.incrementAndGet();
                applyMediaMetadata(false);
                updateNotification();
                loadArtworkAsync(this.currentCoverUrl);
            } else if ((safeCoverUrl.isEmpty() || safeCoverUrl.startsWith("blob:"))
                && this.cachedArtworkBitmap != null && !this.cachedArtworkBitmap.isRecycled()) {
                // Keep existing decoded cover when same track emits a transient empty/blob URL.
                applyMediaMetadata(false);
                updateNotification();
            } else {
                // Keep previous valid bitmap for this track until the new URL finishes decoding.
                artworkRequestSeq.incrementAndGet();
                loadArtworkAsync(this.currentCoverUrl);
            }
        } else {
            applyMediaMetadata(false);
            updateNotification();
        }
    }

    private long getLastSyncedVocalMsForActiveTrack() {
        List<NativeLyricLine> lines = this.nativeSyncedLyrics;
        String activeId = this.currentTrackId != null ? this.currentTrackId : "";
        if (lines == null || lines.isEmpty() || (!this.nativeSyncedLyricsTrackId.isEmpty() && !activeId.equals(this.nativeSyncedLyricsTrackId))) {
            return -1L;
        }
        NativeLyricLine lastLine = lines.get(lines.size() - 1);
        long lastLineMs = lastLine.timeMs;
        if (lastLineMs <= 0L) return -1L;
        int textLen = lastLine.text != null ? lastLine.text.trim().length() : 0;
        long lineDurMs = Math.max(4200L, Math.min(8500L, 2600L + textLen * 75L));
        return lastLineMs + this.nativeLyricsOffsetMs + lineDurMs;
    }

    public void setSyncedLyricsForTrack(final String trackId, final String lyricsJson, final long offsetMs, final boolean enabled) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post(() -> setSyncedLyricsForTrack(trackId, lyricsJson, offsetMs, enabled));
            return;
        }
        this.carLiveLyricsEnabled = enabled;
        this.nativeLyricsOffsetMs = offsetMs;
        String safeId = trackId != null ? trackId : "";
        List<NativeLyricLine> parsed = parseLyricsJson(lyricsJson);
        if (!safeId.isEmpty() && !parsed.isEmpty()) {
            synchronized (nativeLyricsCacheByTrackId) {
                nativeLyricsCacheByTrackId.put(safeId, parsed);
            }
        }
        if (safeId.isEmpty() || safeId.equals(this.currentTrackId)) {
            boolean alreadyHasNativeForTrack =
                !this.nativeSyncedLyrics.isEmpty() && safeId.equals(this.nativeSyncedLyricsTrackId);
            if (!parsed.isEmpty() || !alreadyHasNativeForTrack) {
                this.nativeSyncedLyricsTrackId = safeId;
                this.nativeSyncedLyrics = parsed;
            }
        }
        if (!enabled) {
            mainHandler.removeCallbacks(carLyricSchedulerRunnable);
            this.lastCarLyricPushElapsedMs = 0L;
            setCarLyricLine("");
            return;
        }
        if ((safeId.isEmpty() || safeId.equals(this.currentTrackId))
            && this.nativeSyncedLyrics.isEmpty()
            && !this.currentTitle.isEmpty()) {
            triggerNativeBackgroundLyricsFetch(
                !safeId.isEmpty() ? safeId : this.currentTrackId,
                this.currentTitle,
                this.currentArtist,
                (int) Math.round(this.currentDurationSec)
            );
        }
        if (safeId.isEmpty() || safeId.equals(this.currentTrackId)) {
            syncNativeCarLyricForPosition(resolveEffectiveCarPositionMs());
        }
    }

    private static List<NativeLyricLine> parseLyricsJson(String lyricsJson) {
        List<NativeLyricLine> out = new ArrayList<>();
        if (lyricsJson == null || lyricsJson.trim().isEmpty()) return out;
        try {
            JSONArray arr = new JSONArray(lyricsJson);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                long timeMs = obj.optLong("timeMs", -1L);
                String text = obj.optString("text", "").trim();
                if (timeMs >= 0L && !text.isEmpty()) {
                    out.add(new NativeLyricLine(timeMs, text));
                }
            }
        } catch (Throwable ignored) {}
        return out;
    }

    private static List<NativeLyricLine> parseLrcStringToNative(String lrcContent) {
        List<NativeLyricLine> out = new ArrayList<>();
        if (lrcContent == null || lrcContent.trim().isEmpty()) return out;
        Pattern linePat = Pattern.compile("\\[(\\d{1,3}):(\\d{2})(?:\\.(\\d{1,3}))?\\](.*)");
        for (String raw : lrcContent.split("\\r?\\n")) {
            Matcher m = linePat.matcher(raw.trim());
            if (!m.matches()) continue;
            try {
                long min = Long.parseLong(m.group(1));
                long sec = Long.parseLong(m.group(2));
                String msRaw = m.group(3);
                long msPart = 0L;
                if (msRaw != null && !msRaw.isEmpty()) {
                    if (msRaw.length() == 1) msPart = Long.parseLong(msRaw) * 100L;
                    else if (msRaw.length() == 2) msPart = Long.parseLong(msRaw) * 10L;
                    else msPart = Long.parseLong(msRaw.substring(0, 3));
                }
                String txt = m.group(4).trim();
                if (!txt.isEmpty()) {
                    out.add(new NativeLyricLine(min * 60_000L + sec * 1000L + msPart, txt));
                }
            } catch (NumberFormatException ignored) {}
        }
        return out;
    }

    private boolean isBluetoothAudioOutputConnected() {
        if (!autoStateListeners.isEmpty()) {
            return true;
        }
        try {
            AudioManager am = audioManager != null
                ? audioManager
                : (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return false;
            AudioDeviceInfo[] outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            for (AudioDeviceInfo dev : outputs) {
                int type = dev.getType();
                if (
                    type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
                    type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                    type == AudioDeviceInfo.TYPE_USB_ACCESSORY ||
                    (Build.VERSION.SDK_INT >= 31 && (
                        type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                        type == AudioDeviceInfo.TYPE_BLE_SPEAKER ||
                        type == AudioDeviceInfo.TYPE_BLE_BROADCAST
                    ))
                ) {
                    return true;
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private void triggerNativeBackgroundLyricsFetch(final String trackId, final String title, final String artist, final int durationSec) {
        if (!carLiveLyricsEnabled || !isBluetoothAudioOutputConnected()) {
            return;
        }
        if (trackId == null || trackId.isEmpty() || trackId.equals(nativeLyricsFetchingTrackId)) {
            return;
        }
        nativeLyricsFetchingTrackId = trackId;
        String videoId = "";
        if (trackId.startsWith("ext-youtube-") && trackId.length() == 23) {
            videoId = trackId.substring(12);
        } else if (trackId.startsWith("yt-") && trackId.length() == 14) {
            videoId = trackId.substring(3);
        }
        final String resolvedVid = videoId;
        executorService.execute(() -> {
            try {
                String lrc = LyricsDirectPlugin.fetchBestSyncedLrcForService(title, artist, durationSec, resolvedVid);
                List<NativeLyricLine> lines = parseLrcStringToNative(lrc);
                if (!lines.isEmpty()) {
                    synchronized (nativeLyricsCacheByTrackId) {
                        nativeLyricsCacheByTrackId.put(trackId, lines);
                    }
                    mainHandler.post(() -> {
                        if (trackId.equals(this.currentTrackId) && this.nativeSyncedLyrics.isEmpty()) {
                            this.nativeSyncedLyricsTrackId = trackId;
                            this.nativeSyncedLyrics = lines;
                            syncNativeCarLyricForPosition((long) (this.currentPositionSec * 1000.0));
                        }
                    });
                }
            } catch (Throwable ignored) {}
        });
    }

    private boolean isBluetoothAudioOutputConnectedCached(boolean forceRefresh) {
        long now = SystemClock.elapsedRealtime();
        if (!forceRefresh && lastBluetoothCheckElapsedMs > 0L && (now - lastBluetoothCheckElapsedMs) < BLUETOOTH_STATE_CACHE_TTL_MS) {
            return cachedBluetoothConnected;
        }
        cachedBluetoothConnected = isBluetoothAudioOutputConnected();
        lastBluetoothCheckElapsedMs = now;
        return cachedBluetoothConnected;
    }

    /**
     * Strips 4-byte astral emojis (UTF-16 surrogates), control chars, newlines, directional marks,
     * and enforces car-stereo-safe AVRCP string lengths so embedded head-unit parsers never overflow.
     */
    private static String sanitizeAvrcpText(String raw, int maxLen) {
        if (raw == null || raw.isEmpty()) return "";
        StringBuilder sb = new StringBuilder(Math.min(raw.length(), maxLen + 8));
        boolean prevSpace = true;
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (Character.isSurrogate(c)) continue;
            if (c < 0x20 || c == 0x7F) {
                if (!prevSpace && sb.length() > 0) {
                    sb.append(' ');
                    prevSpace = true;
                }
                continue;
            }
            if ((c >= '\u200B' && c <= '\u200F')
                || (c >= '\u202A' && c <= '\u202E')
                || (c >= '\u2066' && c <= '\u2069')
                || (c >= '\uFE00' && c <= '\uFE0F')) {
                if (c == '\u200C' && !prevSpace && sb.length() > 0) {
                    sb.append(' ');
                    prevSpace = true;
                }
                continue;
            }
            if (Character.isWhitespace(c)) {
                if (!prevSpace && sb.length() > 0) {
                    sb.append(' ');
                    prevSpace = true;
                }
                continue;
            }
            sb.append(c);
            prevSpace = false;
        }
        String cleaned = sb.toString().trim();
        if (cleaned.length() <= maxLen) return cleaned;
        int cut = Math.max(8, maxLen - 3);
        int lastSpace = cleaned.lastIndexOf(' ', cut);
        if (lastSpace > maxLen / 2) {
            cut = lastSpace;
        }
        return cleaned.substring(0, cut).trim() + "...";
    }

    private long resolveEffectiveCarPositionMs() {
        if (nativeAudioActive && nativePlayer != null) {
            try {
                long nativePos = Math.max(0L, nativePlayer.getCurrentPosition());
                currentPositionSec = nativePos / 1000.0;
                lastPlaybackPosAnchorMs = nativePos;
                lastPlaybackAnchorElapsedMs = SystemClock.elapsedRealtime();
                return nativePos;
            } catch (Throwable ignored) {}
        }
        long baseMs = Math.max(0L, lastPlaybackPosAnchorMs > 0L ? lastPlaybackPosAnchorMs : Math.round(currentPositionSec * 1000.0));
        if (isPlaying && lastPlaybackAnchorElapsedMs > 0L) {
            long elapsed = Math.max(0L, SystemClock.elapsedRealtime() - lastPlaybackAnchorElapsedMs);
            double rate = currentPlaybackRate > 0.1 ? currentPlaybackRate : 1.0;
            baseMs += Math.round(elapsed * rate);
        }
        if (currentDurationSec > 0.0) {
            long maxMs = Math.round(currentDurationSec * 1000.0);
            if (maxMs > 0L && baseMs > maxMs) {
                baseMs = maxMs;
            }
        }
        return baseMs;
    }

    private final Runnable carLyricSchedulerRunnable = new Runnable() {
        @Override
        public void run() {
            if (!isPlaying || !carLiveLyricsEnabled) return;
            syncNativeCarLyricForPosition(resolveEffectiveCarPositionMs());
        }
    };

    private void scheduleNextCarLyricLocked(long posMs, List<NativeLyricLine> lines, int nextIdx) {
        mainHandler.removeCallbacks(carLyricSchedulerRunnable);
        if (!isPlaying || !carLiveLyricsEnabled || lines == null || nextIdx < 0 || nextIdx >= lines.size()) {
            return;
        }
        long targetPosMs = lines.get(nextIdx).timeMs + this.nativeLyricsOffsetMs - AVRCP_LYRIC_LEAD_MS;
        double rate = currentPlaybackRate > 0.1 ? currentPlaybackRate : 1.0;
        long deltaAudioMs = Math.max(0L, targetPosMs - posMs);
        long delayRealMs = Math.round(deltaAudioMs / rate);
        long nowElapsed = SystemClock.elapsedRealtime();
        if (this.lastCarLyricPushElapsedMs > 0L) {
            long cooldownRem = (this.lastCarLyricPushElapsedMs + MIN_CAR_LYRIC_INTERVAL_MS) - nowElapsed;
            if (cooldownRem > delayRealMs) {
                delayRealMs = cooldownRem;
            }
        }
        // Clamp wakeups (50ms min, 1200ms max) so CPU wakeups align tightly even when screen is off
        long boundedDelay = Math.max(50L, Math.min(1200L, delayRealMs));
        mainHandler.postDelayed(carLyricSchedulerRunnable, boundedDelay);
    }

    private void syncNativeCarLyricForPosition(long posMs) {
        mainHandler.removeCallbacks(carLyricSchedulerRunnable);
        if (!carLiveLyricsEnabled || !isBluetoothAudioOutputConnectedCached(false)) {
            if (!this.currentCarLyricLine.isEmpty()) {
                this.lastCarLyricPushElapsedMs = 0L;
                setCarLyricLine("");
            }
            return;
        }
        List<NativeLyricLine> lines = this.nativeSyncedLyrics;
        if (lines == null || lines.isEmpty() || !this.isPlaying) {
            return;
        }
        // Apply predictive Bluetooth AVRCP lead so head-unit text lands on the vocal beat
        long targetMs = posMs - this.nativeLyricsOffsetMs + AVRCP_LYRIC_LEAD_MS;
        if (targetMs < lines.get(0).timeMs) {
            if (!this.currentCarLyricLine.isEmpty()) {
                this.lastCarLyricPushElapsedMs = 0L;
                setCarLyricLine("");
            }
            scheduleNextCarLyricLocked(posMs, lines, 0);
            return;
        }
        int lo = 0;
        int hi = lines.size() - 1;
        int bestIdx = 0;
        while (lo <= hi) {
            int mid = (lo + hi) >>> 1;
            if (lines.get(mid).timeMs <= targetMs) {
                bestIdx = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        String sanitized = sanitizeAvrcpText(lines.get(bestIdx).text, MAX_CAR_LYRIC_LENGTH);
        if (sanitized.isEmpty() || sanitized.equals(this.currentCarLyricLine)) {
            scheduleNextCarLyricLocked(posMs, lines, bestIdx + 1);
            return;
        }
        long nowElapsed = SystemClock.elapsedRealtime();
        if (this.lastCarLyricPushElapsedMs > 0L
            && (nowElapsed - this.lastCarLyricPushElapsedMs) < MIN_CAR_LYRIC_INTERVAL_MS) {
            scheduleNextCarLyricLocked(posMs, lines, bestIdx);
            return;
        }
        setCarLyricLine(sanitized);
        scheduleNextCarLyricLocked(posMs, lines, bestIdx + 1);
    }

    public void setCarLyricLine(final String lyricLine) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post(() -> setCarLyricLine(lyricLine));
            return;
        }
        String safe = sanitizeAvrcpText(lyricLine, MAX_CAR_LYRIC_LENGTH);
        if (!safe.isEmpty() && (!carLiveLyricsEnabled || !isBluetoothAudioOutputConnectedCached(false))) {
            safe = "";
        }
        if (safe.equals(this.currentCarLyricLine)) {
            return;
        }
        long nowElapsed = SystemClock.elapsedRealtime();
        if (!safe.isEmpty()
            && this.lastCarLyricPushElapsedMs > 0L
            && (nowElapsed - this.lastCarLyricPushElapsedMs) < MIN_CAR_LYRIC_INTERVAL_MS) {
            return;
        }
        this.currentCarLyricLine = safe;
        this.lastCarLyricPushElapsedMs = safe.isEmpty() ? 0L : nowElapsed;
        applyMediaMetadata(true);
    }

    private Notification buildMinimalFallbackNotification() {
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);
        return builder
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(currentTitle != null && !currentTitle.isEmpty() ? currentTitle : "Soundify")
            .setContentText(currentArtist != null ? currentArtist : "")
            .setOngoing(isPlaying)
            .setOnlyAlertOnce(true)
            .build();
    }

    private boolean startForegroundSafely(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            isForeground = true;
            return true;
        } catch (Throwable primaryErr) {
            try {
                Notification fallback = buildMinimalFallbackNotification();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(NOTIFICATION_ID, fallback, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                } else {
                    startForeground(NOTIFICATION_ID, fallback);
                }
                isForeground = true;
                return true;
            } catch (Throwable fallbackErr) {
                try {
                    startForeground(NOTIFICATION_ID, buildMinimalFallbackNotification());
                    isForeground = true;
                    return true;
                } catch (Throwable ignored) {
                    return false;
                }
            }
        }
    }

    public void ensureForegroundNotification() {
        Notification notification;
        try {
            notification = buildNotification();
        } catch (Throwable t) {
            notification = buildMinimalFallbackNotification();
        }
        startForegroundSafely(notification);
    }

    public void updatePlaybackState(
        final boolean playing,
        final double positionSec,
        final double durationSec,
        final double playbackRate
    ) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post(() -> updatePlaybackState(playing, positionSec, durationSec, playbackRate));
            return;
        }
        this.isPlaying = playing;
        this.currentPositionSec = Math.max(0.0, positionSec);
        this.lastPlaybackPosAnchorMs = Math.round(this.currentPositionSec * 1000.0);
        this.lastPlaybackAnchorElapsedMs = SystemClock.elapsedRealtime();
        if (durationSec > 0) {
            this.currentDurationSec = durationSec;
        }
        this.currentPlaybackRate = playbackRate > 0 ? playbackRate : 1.0;

        this.nativeSnapshotPlaying = playing;
        this.nativeSnapshotPosSec = this.currentPositionSec;
        this.nativeSnapshotDurSec = this.currentDurationSec;
        this.nativeSnapshotSpeed = (float) this.currentPlaybackRate;

        // Note: Do NOT call requestAudioFocus() here. Audio decoding runs inside Chromium WebView's
        // <audio> element, which already acquires and manages Android Audio Focus natively.
        // Requesting a second competing AudioFocusRequest here causes Android (especially MIUI/HyperOS)
        // to immediately dispatch AUDIOFOCUS_LOSS to either this service or WebView, auto-pausing playback.
        if (playing) {
            acquireWakeLock();
        } else {
            mainHandler.removeCallbacks(carLyricSchedulerRunnable);
            releaseWakeLock();
        }

        applyPlaybackState();
        syncNativeCarLyricForPosition(this.lastPlaybackPosAnchorMs);
        updateNotification();
        notifyAutoStateListeners();
    }

    private void applyMediaMetadata() {
        applyMediaMetadata(false);
    }

    private void applyMediaMetadata(boolean isLyricUpdate) {
        if (!isLyricUpdate) {
            notifyAutoStateListeners();
        }
        if (mediaSession == null) return;
        try {
            boolean hasLyric = carLiveLyricsEnabled
                && currentCarLyricLine != null
                && !currentCarLyricLine.isEmpty();
            String safeTitle = sanitizeAvrcpText(currentTitle, MAX_AVRCP_META_LENGTH);
            String safeArtist = sanitizeAvrcpText(currentArtist, MAX_AVRCP_META_LENGTH);
            String effectiveAlbum = hasLyric
                ? currentCarLyricLine
                : sanitizeAvrcpText(currentAlbum, MAX_AVRCP_META_LENGTH);
            MediaMetadata.Builder builder = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, !safeTitle.isEmpty() ? safeTitle : "Soundify")
                .putString(MediaMetadata.METADATA_KEY_ARTIST, safeArtist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, effectiveAlbum)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE, !safeTitle.isEmpty() ? safeTitle : "Soundify")
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, safeArtist)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_DESCRIPTION, effectiveAlbum)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, (long) (currentDurationSec * 1000));

            // Always attach compact content:// artwork URIs even on car lyric updates so HyperOS
            // lockscreen/control center keep the cover art with zero heavy Bitmap Binder/AVRCP load.
            if (cachedArtworkContentUri != null && !cachedArtworkContentUri.isEmpty()) {
                builder.putString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI, cachedArtworkContentUri);
                builder.putString(MediaMetadata.METADATA_KEY_ART_URI, cachedArtworkContentUri);
                builder.putString(MediaMetadata.METADATA_KEY_DISPLAY_ICON_URI, cachedArtworkContentUri);
            }

            // Never push heavy Bitmap artwork repeatedly on lyric updates: re-sending artwork over
            // Bluetooth AVRCP triggers BIP cover image invalidations/allocations that crash car stereos.
            if (!isLyricUpdate && cachedArtworkBitmap != null && !cachedArtworkBitmap.isRecycled()) {
                builder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cachedArtworkBitmap);
                builder.putBitmap(MediaMetadata.METADATA_KEY_ART, cachedArtworkBitmap);
            }

            mediaSession.setMetadata(builder.build());
        } catch (Throwable ignored) {}
    }

    private void applyPlaybackState() {
        if (mediaSession == null) return;
        try {
            long positionMs = Math.max(0L, (long) (currentPositionSec * 1000));
            long nowElapsed = SystemClock.elapsedRealtime();
            double safeRate = currentPlaybackRate > 0 ? currentPlaybackRate : 1.0;

            if (!playbackStateForceNext && lastPushedPlaybackElapsedMs > 0L) {
                long elapsedDeltaMs = Math.max(0L, nowElapsed - lastPushedPlaybackElapsedMs);
                long expectedPosMs = lastPushedPlaybackPlaying
                    ? lastPushedPlaybackPosMs + Math.round(elapsedDeltaMs * lastPushedPlaybackRate)
                    : lastPushedPlaybackPosMs;
                boolean samePlaying = (isPlaying == lastPushedPlaybackPlaying);
                boolean sameRate = Math.abs(safeRate - lastPushedPlaybackRate) <= 0.01;
                boolean minorDrift = Math.abs(positionMs - expectedPosMs) <= 2500L;
                if (samePlaying && sameRate && minorDrift && elapsedDeltaMs < PLAYBACK_STATE_HEARTBEAT_MS) {
                    return;
                }
            }

            long actions = PlaybackState.ACTION_PLAY |
                PlaybackState.ACTION_PAUSE |
                PlaybackState.ACTION_PLAY_PAUSE |
                PlaybackState.ACTION_SKIP_TO_NEXT |
                PlaybackState.ACTION_SKIP_TO_PREVIOUS |
                PlaybackState.ACTION_SEEK_TO |
                PlaybackState.ACTION_PLAY_FROM_MEDIA_ID |
                PlaybackState.ACTION_PLAY_FROM_SEARCH |
                PlaybackState.ACTION_STOP;

            int state = isPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;

            PlaybackState.Builder stateBuilder = new PlaybackState.Builder()
                .setActions(actions)
                .setState(state, positionMs, (float) safeRate);

            mediaSession.setPlaybackState(stateBuilder.build());
            playbackStateForceNext = false;
            lastPushedPlaybackPlaying = isPlaying;
            lastPushedPlaybackRate = safeRate;
            lastPushedPlaybackPosMs = positionMs;
            lastPushedPlaybackElapsedMs = nowElapsed;
        } catch (Throwable ignored) {}
    }

    private static Bitmap decodeSampledBitmap(byte[] bytes, int maxDim) {
        if (bytes == null || bytes.length == 0) return null;
        BitmapFactory.Options boundsOpts = new BitmapFactory.Options();
        boundsOpts.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, boundsOpts);
        int rawW = boundsOpts.outWidth;
        int rawH = boundsOpts.outHeight;
        if (rawW <= 0 || rawH <= 0) return null;

        int inSampleSize = 1;
        while ((rawW / inSampleSize) > maxDim * 2 || (rawH / inSampleSize) > maxDim * 2) {
            inSampleSize *= 2;
        }
        BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
        decodeOpts.inSampleSize = Math.max(1, inSampleSize);
        decodeOpts.inPreferredConfig = Bitmap.Config.RGB_565;
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, decodeOpts);
    }

    private static byte[] readMetadataBytes(java.io.File file) throws java.io.IOException {
        try (InputStream input = new java.io.FileInputStream(file)) {
            byte[] data = readArtworkBytesCapped(input, 4 * 1024 * 1024);
            if (data == null) throw new java.io.IOException("Metadata exceeds size limit");
            return data;
        }
    }

    private static byte[] readArtworkBytesCapped(InputStream is, int maxBytes) throws java.io.IOException {
        if (is == null) return null;
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        int total = 0;
        while ((n = is.read(buf)) > 0) {
            total += n;
            if (total > maxBytes) {
                return null;
            }
            bos.write(buf, 0, n);
        }
        return bos.toByteArray();
    }

    private static final String ARTWORK_BROWSER_USER_AGENT =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";

    private static Bitmap decodeSampledFile(File file, int maxDim) {
        if (file == null || !file.exists() || !file.isFile() || file.length() <= 0L) return null;
        BitmapFactory.Options boundsOpts = new BitmapFactory.Options();
        boundsOpts.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getAbsolutePath(), boundsOpts);
        int rawW = boundsOpts.outWidth;
        int rawH = boundsOpts.outHeight;
        if (rawW <= 0 || rawH <= 0) return null;

        int inSampleSize = 1;
        while ((rawW / inSampleSize) > maxDim * 2 || (rawH / inSampleSize) > maxDim * 2) {
            inSampleSize *= 2;
        }
        BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
        decodeOpts.inSampleSize = Math.max(1, inSampleSize);
        decodeOpts.inPreferredConfig = Bitmap.Config.RGB_565;
        return BitmapFactory.decodeFile(file.getAbsolutePath(), decodeOpts);
    }

    private static Bitmap scaleBitmapMaxDim(Bitmap source, int maxDim) {
        if (source == null || source.isRecycled()) return null;
        int width = source.getWidth();
        int height = source.getHeight();
        if (width <= 0 || height <= 0) return null;
        if (width <= maxDim && height <= maxDim) return source;
        float ratio = Math.min((float) maxDim / width, (float) maxDim / height);
        int targetW = Math.max(1, Math.round(ratio * width));
        int targetH = Math.max(1, Math.round(ratio * height));
        return Bitmap.createScaledBitmap(source, targetW, targetH, true);
    }

    private String sanitizeArtworkKey(String trackId, String fallbackSeed) {
        if (trackId != null && !trackId.trim().isEmpty()) {
            return trackId.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        }
        return "cover_" + Integer.toHexString((fallbackSeed != null ? fallbackSeed : "").hashCode());
    }

    private Bitmap loadLocalCachedArtwork(String trackId) {
        if (trackId == null || trackId.trim().isEmpty()) return null;
        String safeId = trackId.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        File[] candidates = new File[]{
            new File(new File(getFilesDir(), "soundify_offline"), safeId + ".jpg"),
            new File(new File(getCacheDir(), "auto_covers"), safeId + ".jpg")
        };
        for (File candidate : candidates) {
            try {
                if (candidate.exists() && candidate.isFile() && candidate.length() > 128L) {
                    Bitmap decoded = decodeSampledFile(candidate, 512);
                    if (decoded != null) {
                        return decoded;
                    }
                }
            } catch (Throwable ignored) {}
        }
        return null;
    }

    private void grantArtworkUriPermissions(android.net.Uri contentUri) {
        if (contentUri == null) return;
        String[] targetPackages = new String[]{
            "com.android.systemui",
            "com.google.android.projection.gearhead",
            "com.google.android.apps.automotive.templates.host"
        };
        for (String pkg : targetPackages) {
            try {
                grantUriPermission(pkg, contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Throwable ignored) {}
        }
    }

    private static void addUniqueCandidate(List<String> list, String url) {
        if (url == null) return;
        String trimmed = url.trim();
        if (trimmed.isEmpty() || list.contains(trimmed)) return;
        list.add(trimmed);
    }

    private Bitmap fetchArtworkBitmapFollowingRedirects(String initialUrl) {
        String currentUrl = initialUrl;
        for (int hops = 0; hops < 6; hops++) {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(currentUrl);
                String protocol = url.getProtocol() != null ? url.getProtocol().toLowerCase(java.util.Locale.US) : "";
                if (!"http".equals(protocol) && !"https".equals(protocol)) {
                    return null;
                }
                conn = (HttpURLConnection) url.openConnection();
                boolean isBackend = YouTubeDirectPlugin.isSoundifyBackendUrl(currentUrl);
                // Fail fast on direct third-party CDNs so VPN-blocked hosts fall back to backend proxy promptly.
                conn.setConnectTimeout(isBackend ? 7000 : 4500);
                conn.setReadTimeout(isBackend ? 8000 : 6000);
                conn.setInstanceFollowRedirects(false);
                if (isBackend) {
                    conn.setRequestProperty("User-Agent", APP_USER_AGENT);
                    conn.setRequestProperty("X-App-Version", APP_VERSION_HEADER);
                    String tok = lastNativeAuthToken;
                    if (tok != null && !tok.trim().isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + tok.trim());
                    }
                } else {
                    conn.setRequestProperty("User-Agent", ARTWORK_BROWSER_USER_AGENT);
                }
                conn.setRequestProperty("Accept", "image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8");
                conn.connect();
                int code = conn.getResponseCode();
                if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                    String location = conn.getHeaderField("Location");
                    if (location == null || location.trim().isEmpty()) {
                        return null;
                    }
                    URL nextUrl = new URL(url, location.trim());
                    String nextProtocol = nextUrl.getProtocol() != null
                        ? nextUrl.getProtocol().toLowerCase(java.util.Locale.US)
                        : "";
                    if ("https".equals(protocol) && "http".equals(nextProtocol)) {
                        return null;
                    }
                    currentUrl = nextUrl.toString();
                    continue;
                }
                if (code == HttpURLConnection.HTTP_OK) {
                    try (InputStream is = conn.getInputStream()) {
                        byte[] imgBytes = readArtworkBytesCapped(is, 4 * 1024 * 1024);
                        if (imgBytes != null && imgBytes.length > 0) {
                            return decodeSampledBitmap(imgBytes, 512);
                        }
                    }
                } else {
                    android.util.Log.w("SoundifyArtwork", "HTTP " + code + " for " + currentUrl);
                }
                return null;
            } catch (Throwable err) {
                android.util.Log.w("SoundifyArtwork", "Fetch failed for " + currentUrl + ": " + err.getMessage());
                return null;
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        }
        return null;
    }

    private void loadArtworkAsync(final String rawCoverUrl) {
        final int reqSeq = artworkRequestSeq.incrementAndGet();
        final String capturedTrackId = currentTrackId != null ? currentTrackId : "";
        final String safeRawUrl = rawCoverUrl != null ? rawCoverUrl.trim() : "";

        try {
            artworkExecutor.execute(() -> {
                if (reqSeq != artworkRequestSeq.get()) {
                    return;
                }
                try {
                    Bitmap bitmap = null;
                    boolean loadedFromLocalCache = false;

                    // Serve locally persisted offline/auto-cached artwork immediately when URL is absent/blob,
                    // or as a fast check before remote fetches when offline covers exist.
                    if (safeRawUrl.isEmpty() || safeRawUrl.startsWith("blob:")) {
                        bitmap = loadLocalCachedArtwork(capturedTrackId);
                        loadedFromLocalCache = (bitmap != null);
                    }

                    if (bitmap == null && safeRawUrl.startsWith("data:image/")) {
                        int commaIndex = safeRawUrl.indexOf(',');
                        if (commaIndex != -1) {
                            byte[] decoded = Base64.decode(safeRawUrl.substring(commaIndex + 1), Base64.DEFAULT);
                            bitmap = decodeSampledBitmap(decoded, 512);
                        }
                    } else if (bitmap == null && safeRawUrl.startsWith("file://")) {
                        String filePath = android.net.Uri.parse(safeRawUrl).getPath();
                        if (filePath != null && !filePath.isEmpty()) {
                            bitmap = decodeSampledFile(new File(filePath), 512);
                        }
                    } else if (bitmap == null && safeRawUrl.startsWith("content://")) {
                        try (InputStream is = getContentResolver().openInputStream(android.net.Uri.parse(safeRawUrl))) {
                            byte[] imgBytes = readArtworkBytesCapped(is, 4 * 1024 * 1024);
                            if (imgBytes != null) {
                                bitmap = decodeSampledBitmap(imgBytes, 512);
                            }
                        } catch (Throwable err) {
                            android.util.Log.w("SoundifyArtwork", "content:// read failed: " + err.getMessage());
                        }
                    } else if (bitmap == null && !safeRawUrl.isEmpty() && !safeRawUrl.startsWith("blob:")) {
                        String normalizedUrl;
                        if (safeRawUrl.startsWith("http://localhost") || safeRawUrl.startsWith("https://localhost")) {
                            normalizedUrl = safeRawUrl.replaceFirst("^https?://localhost(:[0-9]+)?", DEFAULT_BASE_URL);
                        } else if (safeRawUrl.startsWith("/")) {
                            normalizedUrl = DEFAULT_BASE_URL + safeRawUrl;
                        } else if (!safeRawUrl.startsWith("http://") && !safeRawUrl.startsWith("https://")) {
                            normalizedUrl = DEFAULT_BASE_URL + "/" + safeRawUrl;
                        } else {
                            normalizedUrl = safeRawUrl;
                        }

                        List<String> candidates = new ArrayList<>();
                        // Unwrap backend external-cover proxy so direct CDN URLs are tried first.
                        if (normalizedUrl.contains("/api/stream/external-cover")) {
                            try {
                                String directParam = android.net.Uri.parse(normalizedUrl).getQueryParameter("url");
                                if (directParam != null && (directParam.startsWith("http://") || directParam.startsWith("https://"))) {
                                    addUniqueCandidate(candidates, directParam);
                                }
                            } catch (Throwable ignored) {}
                        }
                        addUniqueCandidate(candidates, normalizedUrl);

                        // Add hqdefault.jpg fallback for YouTube thumbnails missing high-res variants.
                        int initialSize = candidates.size();
                        for (int i = 0; i < initialSize; i++) {
                            String cand = candidates.get(i);
                            if (cand.contains("i.ytimg.com/vi/") && !cand.contains("/hqdefault.jpg")) {
                                String qStripped = cand.contains("?") ? cand.substring(0, cand.indexOf('?')) : cand;
                                int lastSlash = qStripped.lastIndexOf('/');
                                if (lastSlash > 0) {
                                    addUniqueCandidate(candidates, qStripped.substring(0, lastSlash + 1) + "hqdefault.jpg");
                                }
                            }
                        }

                        // Always add backend external-cover proxy fallback for direct third-party CDNs
                        // (e.g. Apple Music is1-ssl.mzstatic.com timing out over VPN/filtered networks).
                        if (!YouTubeDirectPlugin.isSoundifyBackendUrl(normalizedUrl)
                            && (normalizedUrl.startsWith("http://") || normalizedUrl.startsWith("https://"))) {
                            try {
                                String encoded = java.net.URLEncoder.encode(normalizedUrl, "UTF-8");
                                addUniqueCandidate(candidates, DEFAULT_BASE_URL + "/api/stream/external-cover?url=" + encoded);
                            } catch (Throwable ignored) {}
                        }

                        // Check cached disk artwork immediately if we've already fetched this track before.
                        Bitmap cachedBeforeNet = loadLocalCachedArtwork(capturedTrackId);
                        if (cachedBeforeNet != null && reqSeq == artworkRequestSeq.get()) {
                            bitmap = cachedBeforeNet;
                            loadedFromLocalCache = true;
                        } else {
                            for (String candidateUrl : candidates) {
                                if (reqSeq != artworkRequestSeq.get()) {
                                    return;
                                }
                                bitmap = fetchArtworkBitmapFollowingRedirects(candidateUrl);
                                if (bitmap != null) {
                                    break;
                                }
                            }
                        }
                    }

                    if (reqSeq != artworkRequestSeq.get()) {
                        return;
                    }

                    // Fallback to locally persisted offline/cache artwork before app icon.
                    if (bitmap == null && !loadedFromLocalCache) {
                        bitmap = loadLocalCachedArtwork(capturedTrackId);
                    }

                    if (reqSeq != artworkRequestSeq.get()) {
                        return;
                    }

                    boolean usingFallbackIcon = false;
                    if (bitmap == null) {
                        if (capturedTrackId.equals(currentTrackId)
                            && cachedArtworkBitmap != null
                            && !cachedArtworkBitmap.isRecycled()) {
                            return;
                        }
                        usingFallbackIcon = true;
                        try {
                            bitmap = BitmapFactory.decodeResource(getResources(), com.soundify.app.R.mipmap.ic_launcher);
                        } catch (Throwable ignored) {}
                    }

                    if (bitmap != null && reqSeq == artworkRequestSeq.get() && capturedTrackId.equals(currentTrackId)) {
                        Bitmap fileBitmap = scaleBitmapMaxDim(bitmap, 512);
                        Bitmap mediaBitmap = scaleBitmapMaxDim(fileBitmap != null ? fileBitmap : bitmap, 384);
                        byte[] encodedJpeg = null;
                        String contentUriStr = "";
                        try {
                            Bitmap jpegSource = fileBitmap != null ? fileBitmap : mediaBitmap;
                            ByteArrayOutputStream baos = new ByteArrayOutputStream();
                            jpegSource.compress(Bitmap.CompressFormat.JPEG, 88, baos);
                            encodedJpeg = baos.toByteArray();
                            if (!usingFallbackIcon) {
                                File coverDir = new File(getCacheDir(), "auto_covers");
                                if (!coverDir.exists()) {
                                    //noinspection ResultOfMethodCallIgnored
                                    coverDir.mkdirs();
                                }
                                String safeKey = sanitizeArtworkKey(capturedTrackId, safeRawUrl);
                                File coverFile = new File(coverDir, safeKey + ".jpg");
                                try (FileOutputStream fos = new FileOutputStream(coverFile)) {
                                    fos.write(encodedJpeg);
                                }
                                android.net.Uri contentUri = FileProvider.getUriForFile(
                                    SoundifyMediaService.this,
                                    getPackageName() + ".fileprovider",
                                    coverFile
                                );
                                grantArtworkUriPermissions(contentUri);
                                contentUriStr = contentUri.toString();
                            }
                        } catch (Throwable err) {
                            android.util.Log.w("SoundifyArtwork", "Cache/FileProvider write failed: " + err.getMessage());
                        }
                        final Bitmap finalBitmap = mediaBitmap != null ? mediaBitmap : bitmap;
                        final byte[] finalJpegBytes = encodedJpeg;
                        final String finalContentUri = contentUriStr;
                        mainHandler.post(() -> {
                            if (reqSeq == artworkRequestSeq.get() && capturedTrackId.equals(currentTrackId)) {
                                cachedArtworkBitmap = finalBitmap;
                                cachedArtworkJpegBytes = finalJpegBytes;
                                cachedArtworkContentUri = finalContentUri;
                                applyMediaMetadata();
                                updateNotification();
                                notifyAutoStateListeners();
                            }
                        });
                    }
                } catch (Throwable err) {
                    android.util.Log.w("SoundifyArtwork", "loadArtworkAsync error: " + err.getMessage());
                }
            });
        } catch (Throwable ignored) {}
    }

    private Notification buildNotification() {
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder = new Notification.Builder(this, CHANNEL_ID);
        } else {
            builder = new Notification.Builder(this);
        }

        Notification.MediaStyle mediaStyle = new Notification.MediaStyle();
        if (mediaSession != null) {
            mediaStyle.setMediaSession(mediaSession.getSessionToken());
        }
        mediaStyle.setShowActionsInCompactView(0, 1, 2);

        Intent deleteIntent = new Intent(this, SoundifyMediaService.class);
        deleteIntent.setAction(ACTION_STOP);
        int deleteFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent deletePendingIntent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            deletePendingIntent = PendingIntent.getForegroundService(this, 1099, deleteIntent, deleteFlags);
        } else {
            deletePendingIntent = PendingIntent.getService(this, 1099, deleteIntent, deleteFlags);
        }

        builder.setStyle(mediaStyle)
            .setSmallIcon(com.soundify.app.R.mipmap.ic_launcher)
            .setColor(0xFF6366F1)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
            .setContentTitle(currentTitle)
            .setContentText(currentArtist)
            .setSubText(!currentAlbum.isEmpty() ? currentAlbum : null)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(isPlaying)
            .setDeleteIntent(deletePendingIntent)
            .setContentIntent(createContentIntent());

        if (cachedArtworkBitmap != null && !cachedArtworkBitmap.isRecycled()) {
            builder.setLargeIcon(cachedArtworkBitmap);
        }

        builder.addAction(createAction(android.R.drawable.ic_media_previous, "Previous", ACTION_PREV, 101));
        if (isPlaying) {
            builder.addAction(createAction(android.R.drawable.ic_media_pause, "Pause", ACTION_PAUSE, 102));
        } else {
            builder.addAction(createAction(android.R.drawable.ic_media_play, "Play", ACTION_PLAY, 102));
        }
        builder.addAction(createAction(android.R.drawable.ic_media_next, "Next", ACTION_NEXT, 103));

        return builder.build();
    }

    private PendingIntent createContentIntent() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0)
        );
    }

    private Notification.Action createAction(int icon, String title, String action, int requestCode) {
        Intent intent = new Intent(this, SoundifyMediaService.class);
        intent.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pendingIntent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            pendingIntent = PendingIntent.getForegroundService(this, requestCode, intent, flags);
        } else {
            pendingIntent = PendingIntent.getService(this, requestCode, intent, flags);
        }
        return new Notification.Action.Builder(icon, title, pendingIntent).build();
    }

    private synchronized void updateNotification() {
        try {
            String nextSignature =
                isPlaying + "|" + isForeground + "|" +
                (currentTitle != null ? currentTitle : "") + "|" +
                (currentArtist != null ? currentArtist : "") + "|" +
                (currentAlbum != null ? currentAlbum : "") + "|" +
                (currentCoverUrl != null ? currentCoverUrl : "") + "|" +
                (cachedArtworkContentUri != null ? cachedArtworkContentUri : "") + "|" +
                (cachedArtworkBitmap != null && !cachedArtworkBitmap.isRecycled() ? cachedArtworkBitmap.hashCode() : 0);
            if (isPlaying && isForeground && nextSignature.equals(lastNotificationSignature)) {
                return;
            }
            Notification notification = buildNotification();
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            if (isPlaying || isForeground) {
                startForegroundSafely(notification);
            } else {
                nm.notify(NOTIFICATION_ID, notification);
            }
            lastNotificationSignature = nextSignature;
        } catch (Throwable ignored) {}
    }

    private androidx.media3.common.AudioAttributes buildMediaAudioAttributes() {
        return new androidx.media3.common.AudioAttributes.Builder()
            .setUsage(androidx.media3.common.C.USAGE_MEDIA)
            .setContentType(androidx.media3.common.C.AUDIO_CONTENT_TYPE_MUSIC)
            .build();
    }

    private void stopFadingOutPlayerOnMainThread() {
        mainHandler.removeCallbacks(nativeFadeOutTicker);
        if (fadingOutDsp != null) {
            fadingOutDsp.stopSampleAccurateAutoMix();
            fadingOutDsp.setHighPassHz(0.0f);
            fadingOutDsp = null;
        }
        if (fadingOutPlayer != null) {
            try {
                fadingOutPlayer.setPlayWhenReady(false);
                fadingOutPlayer.pause();
                fadingOutPlayer.stop();
                fadingOutPlayer.clearMediaItems();
                fadingOutPlayer.release();
            } catch (Exception ignored) {}
            fadingOutPlayer = null;
        }
    }

    public void fadeOutAndStopNative(final long fadeMs) {
        mainHandler.post(() -> {
            mainHandler.removeCallbacks(nativeProgressTicker);
            mainHandler.removeCallbacks(crossfadeTicker);
            mainHandler.removeCallbacks(pendingCrossfadeWaitTicker);
            abortNextDeckIntroScanOnMainThread();
            pendingCrossfade = false;
            isCrossfading = false;
            crossfadeIncomingReady = false;
            crossfadeFadeInOnly = false;
            resetOutroCounters();
            nextDeckTrackId = "";
            if (nextDeckDsp != null) {
                nextDeckDsp.setHighPassHz(0.0f);
            }
            if (nextDeckPlayer != null) {
                try {
                    nextDeckPlayer.setPlayWhenReady(false);
                    nextDeckPlayer.pause();
                    nextDeckPlayer.stop();
                    nextDeckPlayer.clearMediaItems();
                    nextDeckPlayer.release();
                } catch (Exception ignored) {}
                nextDeckPlayer = null;
                nextDeckDsp = null;
            }
            stopFadingOutPlayerOnMainThread();
            if (nativePlayer != null && nativeAudioActive) {
                ExoPlayer outgoing = nativePlayer;
                AutoMixDspProcessor outgoingDsp = nativeDeckDsp;
                nativePlayer = null;
                nativeDeckDsp = null;
                nativeAudioActive = false;
                nativeSnapshotPlaying = false;
                nativeSnapshotBuffering = false;
                currentTrackId = "";
                try {
                    outgoing.removeListener(primaryPlayerListener);
                    outgoing.setAudioAttributes(buildMediaAudioAttributes(), false);
                } catch (Exception ignored) {}
                fadingOutPlayer = outgoing;
                fadingOutDsp = outgoingDsp;
                fadeOutInitialVolume = currentNativeVolume;
                fadeOutDurationMs = Math.max(400L, fadeMs);
                fadeOutStartMs = SystemClock.elapsedRealtime();
                mainHandler.post(nativeFadeOutTicker);
            } else {
                nativeAudioActive = false;
            }
        });
    }

    private void cancelCrossfadeOnMainThread() {
        mainHandler.removeCallbacks(crossfadeTicker);
        mainHandler.removeCallbacks(pendingCrossfadeWaitTicker);
        abortNextDeckIntroScanOnMainThread();
        autoMixPlanSeq.incrementAndGet();
        scheduledAutoMixPlan = null;
        pendingCrossfade = false;
        isCrossfading = false;
        crossfadeIncomingReady = false;
        crossfadeFadeInOnly = false;
        sampleAccurateDspCrossfade = false;
        crossfadeTempoSync = false;
        resetOutroCounters();
        nextDeckTrackId = "";
        if (nativeDeckDsp != null) {
            nativeDeckDsp.stopSampleAccurateAutoMix();
            nativeDeckDsp.setHighPassHz(0.0f);
        }
        if (nextDeckDsp != null) {
            nextDeckDsp.stopSampleAccurateAutoMix();
            nextDeckDsp.setHighPassHz(0.0f);
        }
        stopFadingOutPlayerOnMainThread();
        if (nextDeckPlayer != null) {
            try {
                nextDeckPlayer.setPlayWhenReady(false);
                nextDeckPlayer.pause();
                nextDeckPlayer.stop();
                nextDeckPlayer.clearMediaItems();
                nextDeckPlayer.release();
            } catch (Exception ignored) {}
            nextDeckPlayer = null;
            nextDeckDsp = null;
        }
        if (nativePlayer != null && nativeAudioActive) {
            try {
                nativePlayer.setAudioAttributes(buildMediaAudioAttributes(), true);
                nativePlayer.setVolume(currentNativeVolume);
            } catch (Exception ignored) {}
        }
    }

    private DefaultExtractorsFactory buildExtractorsFactory() {
        return new DefaultExtractorsFactory()
            .setConstantBitrateSeekingEnabled(true)
            .setMp3ExtractorFlags(
                Mp3Extractor.FLAG_ENABLE_INDEX_SEEKING
                    | Mp3Extractor.FLAG_ENABLE_CONSTANT_BITRATE_SEEKING
            );
    }

    private DefaultLoadControl buildLoadControl() {
        return new DefaultLoadControl.Builder()
            .setBufferDurationsMs(20_000, 60_000, 200, 800)
            .setBackBuffer(30_000, true)
            .setPrioritizeTimeOverSizeThresholds(true)
            .build();
    }

    private LoadErrorHandlingPolicy buildResilientLoadErrorPolicy() {
        return new DefaultLoadErrorHandlingPolicy(6) {
            @Override
            public long getRetryDelayMsFor(LoadErrorInfo loadErrorInfo) {
                if (loadErrorInfo.exception instanceof HttpDataSource.InvalidResponseCodeException) {
                    int code = ((HttpDataSource.InvalidResponseCodeException) loadErrorInfo.exception).responseCode;
                    // Expired signed CDN URL or permanent denial: fail fast so JS refreshes stream URL at resumePos.
                    if (code == 401 || code == 403 || code == 404 || code == 410) {
                        return C.TIME_UNSET;
                    }
                    // Rate-limited source (HTTP 429): bail out immediately so playback fails over to the next source.
                    if (code == 429) {
                        return C.TIME_UNSET;
                    }
                }
                if (loadErrorInfo.errorCount <= 6) {
                    return Math.min(loadErrorInfo.errorCount * 450L, 2500L);
                }
                return super.getRetryDelayMsFor(loadErrorInfo);
            }
        };
    }

    private static long parseTotalLengthFromContentRange(Map<String, List<String>> respHeaders) {
        if (respHeaders == null) return -1L;
        for (Map.Entry<String, List<String>> entry : respHeaders.entrySet()) {
            if (entry.getKey() != null && "content-range".equalsIgnoreCase(entry.getKey()) && entry.getValue() != null) {
                for (String val : entry.getValue()) {
                    if (val == null) continue;
                    int slashIdx = val.lastIndexOf('/');
                    if (slashIdx >= 0 && slashIdx + 1 < val.length()) {
                        String totalPart = val.substring(slashIdx + 1).trim();
                        if (!"*".equals(totalPart)) {
                            try {
                                long total = Long.parseLong(totalPart);
                                if (total > 0L) return total;
                            } catch (NumberFormatException ignored) {}
                        }
                    }
                }
            }
        }
        return -1L;
    }

    private static long parseClenFromUrlQuery(String urlStr) {
        if (urlStr == null || urlStr.isEmpty()) return -1L;
        try {
            Matcher m = Pattern.compile("[?&]clen=(\\d+)").matcher(urlStr);
            if (m.find()) {
                long parsed = Long.parseLong(m.group(1));
                if (parsed > 0L) return parsed;
            }
        } catch (Throwable ignored) {}
        return -1L;
    }

    private static String buildStableSmartCacheKey(DataSpec dataSpec) {
        if (dataSpec.key != null && !dataSpec.key.isEmpty()) {
            return dataSpec.key;
        }
        android.net.Uri uri = dataSpec.uri;
        if (uri == null) return "";
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(java.util.Locale.ROOT) : "";
        if (!"http".equals(scheme) && !"https".equals(scheme)) {
            return uri.toString();
        }
        String host = uri.getHost() != null ? uri.getHost().toLowerCase(java.util.Locale.ROOT) : "";
        String path = uri.getPath() != null ? uri.getPath() : "";
        List<String> stableParams = new ArrayList<>();
        try {
            for (String paramName : uri.getQueryParameterNames()) {
                if (paramName == null) continue;
                String lowerParam = paramName.toLowerCase(java.util.Locale.ROOT);
                if (VOLATILE_CACHE_QUERY_KEYS.contains(lowerParam)) continue;
                String val = uri.getQueryParameter(paramName);
                if (val != null && !val.isEmpty()) {
                    stableParams.add(lowerParam + "=" + val);
                }
            }
            Collections.sort(stableParams);
        } catch (Throwable ignored) {}
        StringBuilder sb = new StringBuilder(scheme).append("://").append(host).append(path);
        if (!stableParams.isEmpty()) {
            sb.append("?");
            for (int i = 0; i < stableParams.size(); i++) {
                if (i > 0) sb.append("&");
                sb.append(stableParams.get(i));
            }
        }
        return sb.toString();
    }

    private static boolean shouldUseSmartCacheForUri(android.net.Uri uri) {
        if (uri == null) return false;
        String raw = uri.toString();
        String lower = raw.toLowerCase(java.util.Locale.ROOT);
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) return false;
        if (lower.contains(".m3u8") || lower.contains("format=hls") || lower.contains("/manifest/hls_")) return false;
        if (lower.contains("127.0.0.1") || lower.contains("localhost")) return false;
        return true;
    }

    private SimpleCache getOrCreateSmartTrackCache() {
        synchronized (SMART_CACHE_LOCK) {
            if (smartTrackCache != null) return smartTrackCache;
            try {
                File cacheDir = new File(getCacheDir(), "soundify_smart_track_cache");
                if (!cacheDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    cacheDir.mkdirs();
                }
                if (smartTrackCacheDb == null) {
                    smartTrackCacheDb = new StandaloneDatabaseProvider(getApplicationContext());
                }
                smartTrackCache = new SimpleCache(
                    cacheDir,
                    new LeastRecentlyUsedCacheEvictor(SMART_TRACK_CACHE_MAX_BYTES),
                    smartTrackCacheDb
                );
                return smartTrackCache;
            } catch (Throwable err) {
                android.util.Log.w("SoundifyMediaService", "SmartTrackCache init failed", err);
                return null;
            }
        }
    }

    private void loadSavedSmartTrackBuffering() {
        try {
            android.content.SharedPreferences prefs = getSharedPreferences("soundify_audio_fx", MODE_PRIVATE);
            this.smartTrackBufferingEnabled = prefs.getBoolean(PREF_KEY_SMART_TRACK_BUFFERING, false);
        } catch (Throwable ignored) {}
    }

    public boolean isSmartTrackBufferingEnabled() {
        return smartTrackBufferingEnabled;
    }

    public void setSmartTrackBufferingEnabled(final boolean enabled) {
        this.smartTrackBufferingEnabled = enabled;
        try {
            getSharedPreferences("soundify_audio_fx", MODE_PRIVATE)
                .edit()
                .putBoolean(PREF_KEY_SMART_TRACK_BUFFERING, enabled)
                .apply();
        } catch (Throwable ignored) {}
        if (!enabled) {
            clearSmartTrackCacheAsync();
        }
    }

    public void clearSmartTrackCacheAsync() {
        new Thread(() -> {
            synchronized (SMART_CACHE_LOCK) {
                if (smartTrackCache != null) {
                    try {
                        smartTrackCache.release();
                    } catch (Throwable ignored) {}
                    smartTrackCache = null;
                }
                try {
                    File cacheDir = new File(getCacheDir(), "soundify_smart_track_cache");
                    deleteDirRecursively(cacheDir);
                } catch (Throwable ignored) {}
            }
        }, "SoundifySmartCacheClear").start();
    }

    private static void deleteDirRecursively(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteDirRecursively(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private DataSource.Factory buildUrlAwareDataSourceFactory() {
        DataSource.Factory upstreamFactory = () -> new DataSource() {
            private static final long FIRST_CHUNK_BYTES = 256L * 1024L;
            private static final long FAST_START_FIRST_CHUNK_BYTES = 96L * 1024L;
            private static final long NEXT_CHUNK_BYTES = 2048L * 1024L;

            private final List<TransferListener> listeners = new ArrayList<>();
            private DataSource delegate = null;
            private boolean chunkedMode = false;
            private android.net.Uri chunkedUri = null;
            private DataSpec chunkedBaseSpec = null;
            private DefaultHttpDataSource.Factory chunkedHttpFactory = null;
            private long chunkedPosition = 0L;
            private long chunkedTotalLength = -1L;
            private long chunkedEndLimit = C.LENGTH_UNSET;

            private void attachListeners(DataSource ds) {
                for (TransferListener tl : listeners) {
                    ds.addTransferListener(tl);
                }
            }

            private void closeDelegateQuietly() {
                if (delegate != null) {
                    try {
                        delegate.close();
                    } catch (Throwable ignored) {
                    } finally {
                        delegate = null;
                    }
                }
            }

            private boolean openNextChunk() throws java.io.IOException {
                if (!chunkedMode || chunkedHttpFactory == null || chunkedBaseSpec == null) {
                    return false;
                }
                if (chunkedEndLimit != C.LENGTH_UNSET && chunkedPosition >= chunkedEndLimit) {
                    return false;
                }
                if (chunkedTotalLength > 0L && chunkedPosition >= chunkedTotalLength) {
                    return false;
                }
                long nextLen = NEXT_CHUNK_BYTES;
                if (chunkedTotalLength > 0L) {
                    nextLen = Math.min(nextLen, chunkedTotalLength - chunkedPosition);
                }
                if (chunkedEndLimit != C.LENGTH_UNSET) {
                    nextLen = Math.min(nextLen, chunkedEndLimit - chunkedPosition);
                }
                if (nextLen <= 0L) {
                    return false;
                }
                DataSpec nextSpec = chunkedBaseSpec.buildUpon()
                    .setPosition(chunkedPosition)
                    .setLength(nextLen)
                    .build();
                DefaultHttpDataSource nextDs = (DefaultHttpDataSource) chunkedHttpFactory.createDataSource();
                attachListeners(nextDs);
                try {
                    nextDs.open(nextSpec);
                    delegate = nextDs;
                    if (nextDs.getUri() != null) {
                        chunkedUri = nextDs.getUri();
                    }
                    return true;
                } catch (HttpDataSource.InvalidResponseCodeException httpErr) {
                    try {
                        nextDs.close();
                    } catch (Throwable ignored) {}
                    if (httpErr.responseCode == 416) {
                        return false;
                    }
                    throw httpErr;
                } catch (java.io.IOException ioErr) {
                    try {
                        nextDs.close();
                    } catch (Throwable ignored) {}
                    throw ioErr;
                }
            }

            @Override
            public void addTransferListener(TransferListener transferListener) {
                if (transferListener != null && !listeners.contains(transferListener)) {
                    listeners.add(transferListener);
                }
            }

            @Override
            public long open(DataSpec dataSpec) throws java.io.IOException {
                closeDelegateQuietly();
                chunkedMode = false;
                chunkedUri = dataSpec.uri;
                chunkedBaseSpec = null;
                chunkedHttpFactory = null;
                chunkedPosition = dataSpec.position;
                chunkedTotalLength = -1L;
                chunkedEndLimit = C.LENGTH_UNSET;

                String uriStr = dataSpec.uri != null ? dataSpec.uri.toString() : "";
                boolean isExternal = YouTubeDirectPlugin.isExternalCdnUrl(uriStr);
                boolean isBackend = !isExternal && YouTubeDirectPlugin.isSoundifyBackendUrl(uriStr);
                String lower = uriStr.toLowerCase(java.util.Locale.ROOT);
                boolean isMonochrome = lower.contains("tracks.monochrome.st");
                String streamUa = isExternal
                    ? YouTubeDirectPlugin.getUserAgentForStreamUrl(uriStr)
                    : APP_USER_AGENT;

                DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
                    .setUserAgent(streamUa)
                    .setAllowCrossProtocolRedirects(isExternal)
                    .setConnectTimeoutMs(isMonochrome ? 10_000 : 6_000)
                    .setReadTimeoutMs(60_000);
                Map<String, String> headers = new HashMap<>();
                String tok = lastNativeAuthToken;
                if (isExternal) {
                    if (isMonochrome) {
                        headers.put("Accept", "application/octet-stream");
                    } else if (lower.contains("soundcloud") || lower.contains("sndcdn")) {
                        headers.put("Referer", "https://soundcloud.com/");
                        headers.put("Origin", "https://soundcloud.com");
                    } else if (lower.contains("youtube") || lower.contains("googlevideo")) {
                        boolean isBrowserYtUa = streamUa == null || !streamUa.startsWith("com.google.");
                        if (isBrowserYtUa) {
                            headers.put("Origin", "https://www.youtube.com");
                            headers.put("Referer", "https://www.youtube.com/");
                            String ytCookie = YouTubeBotGuardEngine.getCookieForUrl(uriStr);
                            if (ytCookie != null && !ytCookie.isEmpty()) {
                                headers.put("Cookie", ytCookie);
                            }
                        }
                    }
                } else if (isBackend) {
                    headers.put("X-App-Version", APP_VERSION_HEADER);
                    if (tok != null && !tok.trim().isEmpty()) {
                        headers.put("Authorization", "Bearer " + tok.trim());
                    }
                }
                if (!headers.isEmpty()) {
                    httpFactory.setDefaultRequestProperties(headers);
                }

                if (isBackend && (lower.startsWith("http://") || lower.startsWith("https://"))) {
                    delegate = new RedirectGuardedBackendDataSource(
                        APP_USER_AGENT,
                        APP_VERSION_HEADER,
                        tok != null ? tok.trim() : ""
                    );
                    attachListeners(delegate);
                    return delegate.open(dataSpec);
                }

                boolean useChunkedYt = isExternal
                    && lower.contains("googlevideo.com/videoplayback")
                    && !lower.contains(".m3u8")
                    && !lower.contains("/range/")
                    && !lower.contains("range=");

                if (useChunkedYt) {
                    chunkedMode = true;
                    chunkedBaseSpec = dataSpec;
                    chunkedHttpFactory = httpFactory;
                    chunkedPosition = dataSpec.position;
                    long queryClen = parseClenFromUrlQuery(uriStr);
                    if (queryClen > 0L) {
                        chunkedTotalLength = queryClen;
                    }
                    if (dataSpec.length != C.LENGTH_UNSET) {
                        chunkedEndLimit = dataSpec.position + dataSpec.length;
                    }

                    long firstLen = FAST_START_FIRST_CHUNK_BYTES;
                    if (dataSpec.position > 0L) {
                        firstLen = NEXT_CHUNK_BYTES;
                    }
                    if (dataSpec.length != C.LENGTH_UNSET) {
                        firstLen = Math.min(firstLen, dataSpec.length);
                    }
                    if (chunkedTotalLength > 0L) {
                        long avail = Math.max(0L, chunkedTotalLength - dataSpec.position);
                        if (avail == 0L) {
                            return 0L;
                        }
                        firstLen = Math.min(firstLen, avail);
                    }
                    DataSpec firstSpec = dataSpec.buildUpon()
                        .setPosition(dataSpec.position)
                        .setLength(firstLen)
                        .build();
                    delegate = httpFactory.createDataSource();
                    attachListeners(delegate);
                    delegate.open(firstSpec);
                    if (delegate.getUri() != null) {
                        chunkedUri = delegate.getUri();
                    }
                    long rangeTotal = parseTotalLengthFromContentRange(delegate.getResponseHeaders());
                    if (rangeTotal > 0L) {
                        chunkedTotalLength = rangeTotal;
                    }
                    if (chunkedTotalLength > 0L) {
                        long remaining = Math.max(0L, chunkedTotalLength - dataSpec.position);
                        return dataSpec.length != C.LENGTH_UNSET
                            ? Math.min(dataSpec.length, remaining)
                            : remaining;
                    }
                    return dataSpec.length != C.LENGTH_UNSET ? dataSpec.length : C.LENGTH_UNSET;
                }

                delegate = httpFactory.createDataSource();
                attachListeners(delegate);
                return delegate.open(dataSpec);
            }

            @Override
            public int read(byte[] buffer, int offset, int length) throws java.io.IOException {
                if (delegate == null) {
                    if (!chunkedMode || !openNextChunk()) {
                        return C.RESULT_END_OF_INPUT;
                    }
                }
                int read = delegate.read(buffer, offset, length);
                if (read == C.RESULT_END_OF_INPUT && chunkedMode) {
                    closeDelegateQuietly();
                    if (!openNextChunk()) {
                        return C.RESULT_END_OF_INPUT;
                    }
                    read = delegate.read(buffer, offset, length);
                }
                if (read > 0 && chunkedMode) {
                    chunkedPosition += read;
                }
                return read;
            }

            @Override
            public android.net.Uri getUri() {
                if (delegate != null && delegate.getUri() != null) {
                    return delegate.getUri();
                }
                return chunkedUri;
            }

            @Override
            public Map<String, List<String>> getResponseHeaders() {
                return delegate != null ? delegate.getResponseHeaders() : java.util.Collections.emptyMap();
            }

            @Override
            public void close() throws java.io.IOException {
                chunkedMode = false;
                chunkedBaseSpec = null;
                chunkedHttpFactory = null;
                chunkedUri = null;
                closeDelegateQuietly();
            }
        };

        final CacheKeyFactory stableKeyFactory = SoundifyMediaService::buildStableSmartCacheKey;
        return () -> new DataSource() {
            private final List<TransferListener> wrapperListeners = new ArrayList<>();
            private DataSource activeDs = null;

            @Override
            public void addTransferListener(TransferListener transferListener) {
                if (transferListener != null && !wrapperListeners.contains(transferListener)) {
                    wrapperListeners.add(transferListener);
                }
            }

            @Override
            public long open(DataSpec dataSpec) throws java.io.IOException {
                if (activeDs != null) {
                    try { activeDs.close(); } catch (Throwable ignored) {}
                    activeDs = null;
                }
                DataSource chosen = null;
                if (smartTrackBufferingEnabled && shouldUseSmartCacheForUri(dataSpec.uri)) {
                    SimpleCache cache = getOrCreateSmartTrackCache();
                    if (cache != null) {
                        chosen = new CacheDataSource.Factory()
                            .setCache(cache)
                            .setUpstreamDataSourceFactory(upstreamFactory)
                            .setCacheKeyFactory(stableKeyFactory)
                            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
                            .createDataSource();
                    }
                }
                if (chosen == null) {
                    chosen = upstreamFactory.createDataSource();
                }
                for (TransferListener tl : wrapperListeners) {
                    chosen.addTransferListener(tl);
                }
                activeDs = chosen;
                return activeDs.open(dataSpec);
            }

            @Override
            public int read(byte[] buffer, int offset, int length) throws java.io.IOException {
                return activeDs != null ? activeDs.read(buffer, offset, length) : C.RESULT_END_OF_INPUT;
            }

            @Override
            public android.net.Uri getUri() {
                return activeDs != null ? activeDs.getUri() : null;
            }

            @Override
            public Map<String, List<String>> getResponseHeaders() {
                return activeDs != null ? activeDs.getResponseHeaders() : Collections.emptyMap();
            }

            @Override
            public void close() throws java.io.IOException {
                if (activeDs != null) {
                    try { activeDs.close(); } finally { activeDs = null; }
                }
            }
        };
    }

    private static final class RedirectGuardedBackendDataSource extends BaseDataSource {
        private static final int MAX_REDIRECTS = 5;
        private final String backendUserAgent;
        private final String appVersionHeader;
        private final String authToken;

        private HttpURLConnection connection;
        private InputStream inputStream;
        private android.net.Uri resolvedUri;
        private Map<String, List<String>> responseHeaders = Collections.emptyMap();
        private long bytesToRead = C.LENGTH_UNSET;
        private long bytesRead = 0L;
        private boolean opened = false;

        RedirectGuardedBackendDataSource(String backendUserAgent, String appVersionHeader, String authToken) {
            super(true);
            this.backendUserAgent = backendUserAgent;
            this.appVersionHeader = appVersionHeader;
            this.authToken = authToken != null ? authToken : "";
        }

        @Override
        public long open(DataSpec dataSpec) throws java.io.IOException {
            transferInitializing(dataSpec);
            String currentUrl = dataSpec.uri != null ? dataSpec.uri.toString() : "";
            for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                URL url = new URL(currentUrl);
                String protocol = url.getProtocol() != null
                    ? url.getProtocol().toLowerCase(java.util.Locale.ROOT)
                    : "";
                if (!"http".equals(protocol) && !"https".equals(protocol)) {
                    throw new HttpDataSource.HttpDataSourceException(
                        "Unsupported stream protocol",
                        dataSpec,
                        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
                        HttpDataSource.HttpDataSourceException.TYPE_OPEN
                    );
                }

                boolean hopIsBackend = YouTubeDirectPlugin.isSoundifyBackendUrl(currentUrl);
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(6_000);
                conn.setReadTimeout(60_000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod(dataSpec.httpMethod == DataSpec.HTTP_METHOD_HEAD ? "HEAD" : "GET");
                conn.setRequestProperty(
                    "User-Agent",
                    hopIsBackend ? backendUserAgent : YouTubeDirectPlugin.getUserAgentForStreamUrl(currentUrl)
                );
                conn.setRequestProperty("Accept-Encoding", "identity");

                if (dataSpec.httpRequestHeaders != null) {
                    for (Map.Entry<String, String> entry : dataSpec.httpRequestHeaders.entrySet()) {
                        String hdrName = entry.getKey();
                        if (hdrName == null) continue;
                        if (!hopIsBackend && ("authorization".equalsIgnoreCase(hdrName) || "x-app-version".equalsIgnoreCase(hdrName))) {
                            continue;
                        }
                        conn.setRequestProperty(hdrName, entry.getValue());
                    }
                }

                if (hopIsBackend) {
                    conn.setRequestProperty("X-App-Version", appVersionHeader);
                    if (!authToken.isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + authToken);
                    }
                }

                if (dataSpec.position > 0 || dataSpec.length != C.LENGTH_UNSET) {
                    StringBuilder range = new StringBuilder("bytes=").append(dataSpec.position).append("-");
                    if (dataSpec.length != C.LENGTH_UNSET) {
                        range.append(dataSpec.position + dataSpec.length - 1);
                    }
                    conn.setRequestProperty("Range", range.toString());
                }

                int code;
                try {
                    conn.connect();
                    code = conn.getResponseCode();
                } catch (java.io.IOException ioe) {
                    conn.disconnect();
                    throw HttpDataSource.HttpDataSourceException.createForIOException(
                        ioe,
                        dataSpec,
                        HttpDataSource.HttpDataSourceException.TYPE_OPEN
                    );
                }

                if (code == HttpURLConnection.HTTP_MULT_CHOICE
                    || code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (location == null || location.trim().isEmpty()) {
                        throw new HttpDataSource.HttpDataSourceException(
                            "Redirect missing Location header",
                            dataSpec,
                            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
                            HttpDataSource.HttpDataSourceException.TYPE_OPEN
                        );
                    }
                    URL nextUrl = new URL(url, location.trim());
                    String nextProtocol = nextUrl.getProtocol() != null
                        ? nextUrl.getProtocol().toLowerCase(java.util.Locale.ROOT)
                        : "";
                    if (!protocol.equals(nextProtocol)) {
                        throw new HttpDataSource.HttpDataSourceException(
                            "Cross-protocol redirect blocked for backend stream",
                            dataSpec,
                            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
                            HttpDataSource.HttpDataSourceException.TYPE_OPEN
                        );
                    }
                    currentUrl = nextUrl.toString();
                    continue;
                }

                if (code < 200 || code >= 300) {
                    Map<String, List<String>> hdrs = conn.getHeaderFields();
                    String msg = conn.getResponseMessage();
                    conn.disconnect();
                    throw new HttpDataSource.InvalidResponseCodeException(
                        code,
                        msg,
                        null,
                        hdrs != null ? hdrs : Collections.emptyMap(),
                        dataSpec,
                        new byte[0]
                    );
                }

                this.connection = conn;
                this.resolvedUri = android.net.Uri.parse(currentUrl);
                this.responseHeaders = conn.getHeaderFields() != null
                    ? conn.getHeaderFields()
                    : Collections.emptyMap();
                this.inputStream = conn.getInputStream();

                long bytesToSkip = (code == 200 && dataSpec.position > 0) ? dataSpec.position : 0L;
                if (bytesToSkip > 0) {
                    byte[] skipBuf = new byte[4096];
                    while (bytesToSkip > 0) {
                        int skipped = inputStream.read(skipBuf, 0, (int) Math.min(bytesToSkip, skipBuf.length));
                        if (skipped == -1) {
                            close();
                            throw new HttpDataSource.HttpDataSourceException(
                                dataSpec,
                                PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE,
                                HttpDataSource.HttpDataSourceException.TYPE_OPEN
                            );
                        }
                        bytesToSkip -= skipped;
                    }
                }

                if (dataSpec.length != C.LENGTH_UNSET) {
                    this.bytesToRead = dataSpec.length;
                } else {
                    long contentLength = -1L;
                    String clHeader = conn.getHeaderField("Content-Length");
                    if (clHeader != null) {
                        try {
                            contentLength = Long.parseLong(clHeader.trim());
                        } catch (NumberFormatException ignored) {}
                    }
                    this.bytesToRead = contentLength >= 0L
                        ? (code == 200 && dataSpec.position > 0L
                            ? Math.max(0L, contentLength - dataSpec.position)
                            : contentLength)
                        : C.LENGTH_UNSET;
                }

                this.bytesRead = 0L;
                this.opened = true;
                transferStarted(dataSpec);
                return this.bytesToRead;
            }

            throw new HttpDataSource.HttpDataSourceException(
                "Too many redirects",
                dataSpec,
                PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
                HttpDataSource.HttpDataSourceException.TYPE_OPEN
            );
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws java.io.IOException {
            if (length == 0) {
                return 0;
            }
            if (inputStream == null) {
                return C.RESULT_END_OF_INPUT;
            }
            if (bytesToRead != C.LENGTH_UNSET) {
                long remaining = bytesToRead - bytesRead;
                if (remaining <= 0L) {
                    return C.RESULT_END_OF_INPUT;
                }
                length = (int) Math.min(length, remaining);
            }
            int read = inputStream.read(buffer, offset, length);
            if (read == -1) {
                return C.RESULT_END_OF_INPUT;
            }
            bytesRead += read;
            bytesTransferred(read);
            return read;
        }

        @Override
        public android.net.Uri getUri() {
            return resolvedUri;
        }

        @Override
        public Map<String, List<String>> getResponseHeaders() {
            return responseHeaders;
        }

        @Override
        public void close() throws java.io.IOException {
            try {
                if (inputStream != null) {
                    inputStream.close();
                }
            } finally {
                inputStream = null;
                if (connection != null) {
                    connection.disconnect();
                    connection = null;
                }
                resolvedUri = null;
                responseHeaders = Collections.emptyMap();
                if (opened) {
                    opened = false;
                    transferEnded();
                }
            }
        }
    }

    private ExoPlayer buildDspExoPlayer(final AutoMixDspProcessor dspProcessor) {
        DefaultRenderersFactory renderersFactory = new DefaultRenderersFactory(this) {
            @Override
            protected AudioSink buildAudioSink(
                Context context,
                boolean enableFloatOutput,
                boolean enableAudioTrackPlaybackParams
            ) {
                return new DefaultAudioSink.Builder(context)
                    .setEnableFloatOutput(false)
                    .setEnableAudioTrackPlaybackParams(false)
                    .setAudioProcessors(new AudioProcessor[] { dspProcessor })
                    .build();
            }
        };
        ExoPlayer player = new ExoPlayer.Builder(this, renderersFactory)
            // Let the audio renderer schedule its next write from queued PCM and
            // playback speed instead of polling every 10 ms while the sink is full.
            .experimentalSetDynamicSchedulingEnabled(true)
            .setLoadControl(buildLoadControl())
            .setMediaSourceFactory(
                new DefaultMediaSourceFactory(
                    new ChunkedDataSource.Factory(new DefaultDataSource.Factory(this, nativeHttpFactory), 2560L * 1024L),
                    buildExtractorsFactory()
                ).setLoadErrorHandlingPolicy(buildResilientLoadErrorPolicy())
            )
            .build();
        // Audio-only service: never allocate hardware video decoders for muxed streams (e.g., YouTube itag=18)
        // so WebView animated covers retain full decoder headroom across all Android SoCs.
        player.setTrackSelectionParameters(
            player.getTrackSelectionParameters()
                .buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true)
                .build()
        );
        return player;
    }

    private static MediaItem buildMediaItemForStream(String rawUrl) {
        String cleanUrl = rawUrl != null ? rawUrl.trim() : "";
        String lower = cleanUrl.toLowerCase(java.util.Locale.ROOT);
        boolean isHls = lower.contains(".m3u8")
            || lower.contains("cf-hls-media.sndcdn.com")
            || lower.contains("cf-hls-opus-media.sndcdn.com")
            || lower.contains("/manifest/hls_")
            || lower.contains("format=hls");
        if (isHls) {
            return new MediaItem.Builder()
                .setUri(cleanUrl)
                .setMimeType(MimeTypes.APPLICATION_M3U8)
                .build();
        }
        return MediaItem.fromUri(cleanUrl);
    }

    private void ensureNativePlayerOnMainThread(String authToken) {
        ensureNativePlayerOnMainThread(authToken, null);
    }

    private void ensureNativePlayerOnMainThread(String authToken, String targetStreamUrl) {
        if (authToken != null && !authToken.trim().isEmpty()) {
            lastNativeAuthToken = authToken.trim();
        }
        if (nativeHttpFactory == null) {
            nativeHttpFactory = buildUrlAwareDataSourceFactory();
        }

        if (nativePlayer == null) {
            nativeDeckDsp = new AutoMixDspProcessor();
            nativePlayer = buildDspExoPlayer(nativeDeckDsp);

            nativePlayer.setAudioAttributes(buildMediaAudioAttributes(), true);
            nativePlayer.setHandleAudioBecomingNoisy(true);
            nativePlayer.setWakeMode(androidx.media3.common.C.WAKE_MODE_LOCAL);
            nativePlayer.setRepeatMode("one".equals(nativeRepeatMode) ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
            nativePlayer.addListener(primaryPlayerListener);
        }
    }

    private void emitNativeState(String eventType, PlaybackException error) {
        lastNativeBridgeStateEmitMs = SystemClock.elapsedRealtime();
        JSObject payload = getNativeStateSnapshot();
        payload.put("event", eventType);
        if (error != null) {
            payload.put("errorCode", error.errorCode);
            payload.put("errorMessage", error.getMessage() != null ? error.getMessage() : "ExoPlayer error");
        }
        NativeAudioPlugin.emitState(payload);
    }

    private volatile boolean nativeSnapshotPlaying = false;
    private volatile boolean nativeSnapshotBuffering = false;
    private volatile double nativeSnapshotPosSec = 0.0;
    private volatile double nativeSnapshotDurSec = 0.0;
    private volatile float nativeSnapshotSpeed = 1.0f;

    public JSObject getNativeStateSnapshot() {
        JSObject obj = new JSObject();
        obj.put("active", nativeAudioActive);
        obj.put("trackId", currentTrackId != null ? currentTrackId : "");
        obj.put("title", currentTitle != null ? currentTitle : "Soundify");
        obj.put("artist", currentArtist != null ? currentArtist : "");
        obj.put("coverUrl", currentCoverUrl != null ? currentCoverUrl : "");
        obj.put("queueIndex", nativeQueueIndex);
        obj.put("repeatMode", nativeRepeatMode);
        obj.put("shuffle", nativeShuffle);
        if (nativePlayer != null && nativeAudioActive && Looper.myLooper() == Looper.getMainLooper()) {
            try {
                int state = nativePlayer.getPlaybackState();
                long posMs = resolveSafePositionMs(Math.max(0L, nativePlayer.getCurrentPosition()));
                long nowMs = SystemClock.elapsedRealtime();
                if (nowMs < crossfadePositionGuardUntilMs && Math.abs(posMs - crossfadePositionFloorMs) > 2500L) {
                    posMs = crossfadePositionFloorMs;
                }
                if (pendingInitialSeekMs > 500L && posMs < 500L && (state == Player.STATE_IDLE || state == Player.STATE_BUFFERING || isSwitchingNativeTrack)) {
                    posMs = pendingInitialSeekMs;
                }
                if (state == Player.STATE_IDLE && currentTrackId != null && currentTrackId.equals(lastErrorTrackId) && lastErrorResumeMs > 500L) {
                    posMs = Math.max(posMs, lastErrorResumeMs);
                }
                long durMs = nativePlayer.getDuration();
                double durSec = (durMs > 0 && durMs != androidx.media3.common.C.TIME_UNSET)
                    ? resolveSafeDurationSec(durMs / 1000.0)
                    : (authoritativeDurationSec > 0.0 ? authoritativeDurationSec : currentDurationSec);
                if (durSec > 0 && (currentDurationSec <= 0 || durSec > currentDurationSec)) {
                    currentDurationSec = durSec;
                }
                boolean isBufferingState = (state == Player.STATE_BUFFERING);
                boolean hasSuppression = nativePlayer.getPlaybackSuppressionReason() != Player.PLAYBACK_SUPPRESSION_REASON_NONE;
                boolean playWhenReady = nativePlayer.getPlayWhenReady();
                boolean isReadyIntent = (state == Player.STATE_READY && playWhenReady && !hasSuppression);
                boolean effectivePlaying = (isBufferingState && playWhenReady && !hasSuppression)
                    || isReadyIntent
                    || nativePlayer.isPlaying();
                boolean activeBuffering = isBufferingState && playWhenReady && !hasSuppression;
                if (nativePlayer.isPlaying()) {
                    activeBuffering = false;
                }
                double posSec = posMs / 1000.0;
                float spd = nativePlayer.getPlaybackParameters().speed;

                nativeSnapshotPlaying = effectivePlaying;
                nativeSnapshotBuffering = activeBuffering;
                nativeSnapshotPosSec = posSec;
                nativeSnapshotDurSec = durSec;
                nativeSnapshotSpeed = spd;

                obj.put("isPlaying", effectivePlaying);
                obj.put("isBuffering", activeBuffering);
                obj.put("position", posSec);
                obj.put("duration", durSec);
                obj.put("playbackRate", spd);
                return obj;
            } catch (Throwable ignored) {}
        }
        if (nativeAudioActive) {
            obj.put("isPlaying", nativeSnapshotPlaying);
            obj.put("isBuffering", nativeSnapshotBuffering);
            obj.put("position", nativeSnapshotPosSec);
            obj.put("duration", nativeSnapshotDurSec > 0 ? nativeSnapshotDurSec : currentDurationSec);
            obj.put("playbackRate", nativeSnapshotSpeed > 0 ? nativeSnapshotSpeed : (float) currentPlaybackRate);
        } else {
            obj.put("isPlaying", isPlaying);
            obj.put("isBuffering", false);
            obj.put("position", currentPositionSec);
            obj.put("duration", currentDurationSec);
            obj.put("playbackRate", currentPlaybackRate);
        }
        return obj;
    }

    public void playNativeStream(
        final String url,
        final String authToken,
        final double startSec,
        final float playbackRate,
        final float volume,
        final String title,
        final String artist,
        final String album,
        final String coverUrl,
        final double durationSec,
        final String trackId
    ) {
        playNativeStreamWithEpoch(
            url,
            authToken,
            startSec,
            playbackRate,
            volume,
            title,
            artist,
            album,
            coverUrl,
            durationSec,
            trackId,
            nextStaticStreamEpoch()
        );
    }

    public void playNativeStreamWithEpoch(
        final String url,
        final String authToken,
        final double startSec,
        final float playbackRate,
        final float volume,
        final String title,
        final String artist,
        final String album,
        final String coverUrl,
        final double durationSec,
        final String trackId,
        final long staticEpoch
    ) {
        if (staticEpoch >= 0L && isStaticStreamEpochStale(staticEpoch)) {
            return;
        }
        nativeQueueResolveSeq.incrementAndGet();
        lastAutoErrorRecoveryTrackId = "";
        lastFailedResolveTrackId = "";
        resetAutoSkipGuard();
        clearFailedStreamUrl(url);
        final long myEpoch = nativeStreamEpoch.incrementAndGet();
        mainHandler.post(() -> {
            if (nativeStreamEpoch.get() != myEpoch) {
                return;
            }
            if (staticEpoch >= 0L && isStaticStreamEpochStale(staticEpoch)) {
                return;
            }
            if (url == null || url.trim().isEmpty()) {
                return;
            }
            mainHandler.removeCallbacks(nativeProgressTicker);
            ensureNativePlayerOnMainThread(authToken, url);
            currentNativeVolume = Math.max(0.0f, Math.min(1.0f, volume));
            wasPlayingBeforeTransientLoss = false;
            cancelCrossfadeOnMainThread();
            resetOutroCounters();
            if (nativeDeckDsp != null) {
                nativeDeckDsp.resetTrackStats();
            }
            if (title != null && !title.isEmpty()) {
                updateMetadata(title, artist, album, coverUrl, durationSec, trackId);
            }
            nativeAudioActive = true;
            lastNativeStreamUrl = url.trim();
            lastNativeAuthToken = authToken != null ? authToken : "";
            currentPositionSec = Math.max(0.0, startSec);
            if (currentTrackId != null && !currentTrackId.isEmpty()) {
                lastKnownGoodTrackId = currentTrackId;
                lastKnownGoodPositionMs = startSec > 0.5 ? (long) (startSec * 1000.0) : 0L;
            }
            currentPlaybackRate = playbackRate > 0 ? playbackRate : 1.0f;
            authoritativeDurationSec = (durationSec > 30.0 && Math.abs(durationSec - 210.0) > 1.0) ? durationSec : 0.0;
            currentDurationSec = durationSec > 0 ? durationSec : 0.0;
            lastNativeStreamStartElapsedMs = SystemClock.elapsedRealtime();
            isPlaying = true;
            nativeSnapshotPlaying = true;
            nativeSnapshotBuffering = true;
            nativeSnapshotPosSec = currentPositionSec;
            nativeSnapshotDurSec = currentDurationSec;
            nativeSnapshotSpeed = (float) currentPlaybackRate;
            if (nativePlayer != null) {
                isSwitchingNativeTrack = true;
                try {
                    nativePlayer.clearMediaItems();
                    nativePlayer.setAudioAttributes(buildMediaAudioAttributes(), true);
                    nativePlayer.setVolume(currentNativeVolume);
                    nativePlayer.setRepeatMode("one".equals(nativeRepeatMode) ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
                    nativePlayer.setPlaybackParameters(new PlaybackParameters(playbackRate > 0 ? playbackRate : 1.0f));
                    nativePlayer.setMediaItem(buildMediaItemForStream(url));
                    long initialSeekTargetMs = startSec > 0 ? (long) (startSec * 1000.0) : 0L;
                    pendingInitialSeekMs = initialSeekTargetMs;
                    nativePlayer.seekTo(initialSeekTargetMs);
                    nativePlayer.setPlayWhenReady(true);
                    nativePlayer.prepare();
                    nativePlayer.play();
                } catch (Throwable ignored) {
                } finally {
                    isSwitchingNativeTrack = false;
                }
            }
            acquireWakeLock();
            ensureForegroundNotification();
            persistLiveSnapshotIfDue(true);
            boolean postReady = nativePlayer != null && (nativePlayer.isPlaying() || nativePlayer.getPlaybackState() == Player.STATE_READY);
            nativeSnapshotBuffering = !postReady;
            playbackStateForceNext = true;
            updatePlaybackState(true, currentPositionSec, currentDurationSec, currentPlaybackRate);
            mainHandler.removeCallbacks(nativeProgressTicker);
            mainHandler.postDelayed(nativeProgressTicker, 250L);
            emitNativeState(postReady ? "ready" : "buffering", null);
        });
    }

    public void prepareNextNativeStream(
        final String url,
        final String authToken,
        final double startSec,
        final float playbackRate,
        final String trackId
    ) {
        prepareNextNativeStream(url, authToken, startSec, playbackRate, trackId, "Soundify", "", "", "", 0.0);
    }

    public void prepareNextNativeStream(
        final String url,
        final String authToken,
        final double startSec,
        final float playbackRate,
        final String trackId,
        final String title,
        final String artist,
        final String album,
        final String coverUrl,
        final double durationSec
    ) {
        if (url == null || url.trim().isEmpty()) return;
        mainHandler.post(() -> {
            if (!nativeQueue.isEmpty() && findQueueIndexById(currentTrackId) >= 0
                    && trackId != null && !trackId.isEmpty() && !isQueuedSuccessor(trackId)) return;
            ensureNativePlayerOnMainThread(authToken);
            mainHandler.removeCallbacks(nextDeckIntroScanTicker);
            nextDeckIntroScanning = false;
            nextDeckIntroScanDone = false;
            nextDeckIntroScanStartedPlayback = false;
            nextDeckFirstAudibleMs = -1L;
            nextDeckFirstMusicBodyMs = -1L;
            nextDeckAudibleTicks = 0;
            nextDeckTargetPlaybackRate = playbackRate > 0 ? playbackRate : 1.0f;
            if (nextDeckPlayer == null) {
                nextDeckDsp = new AutoMixDspProcessor();
                nextDeckDsp.setRmsAnalysisActive(nativeAutoMixEnabled);
                nextDeckPlayer = buildDspExoPlayer(nextDeckDsp);
                nextDeckPlayer.setWakeMode(androidx.media3.common.C.WAKE_MODE_NONE);
            }
            if (nextDeckDsp != null) {
                nextDeckDsp.resetTrackStats();
                nextDeckDsp.setRmsAnalysisActive(nativeAutoMixEnabled);
            }
            nextDeckPlayer.setAudioAttributes(buildMediaAudioAttributes(), false);
            nextDeckTrackId = trackId != null ? trackId : "";
            nextDeckStreamUrl = url.trim();
            nextDeckTitle = (title != null && !title.isEmpty()) ? title : "Soundify";
            nextDeckArtist = artist != null ? artist : "";
            nextDeckAlbum = album != null ? album : "";
            nextDeckCoverUrl = coverUrl != null ? coverUrl : "";
            nextDeckDurationSec = Math.max(0.0, durationSec);
            nextDeckStartMs = 0L;
            nextDeckPlayer.setPlayWhenReady(false);
            nextDeckPlayer.pause();
            nextDeckPlayer.stop();
            nextDeckPlayer.clearMediaItems();
            nextDeckPlayer.setVolume(0.0f);
            nextDeckPlayer.setPlaybackParameters(new PlaybackParameters(nextDeckTargetPlaybackRate));
            nextDeckPlayer.setMediaItem(buildMediaItemForStream(url));
            nextDeckPlayer.seekTo(nextDeckStartMs);
            nextDeckPlayer.prepare();

            if (nativeAutoMixEnabled && !isCrossfading) {
                nextDeckIntroScanning = true;
                nextDeckIntroScanPrepWallMs = SystemClock.elapsedRealtime();
                mainHandler.postDelayed(nextDeckIntroScanTicker, 60L);
            }

            // Asynchronously run Stage 1-2 MediaExtractor+MediaCodec PCM analysis on both decks (~20s ahead)
            if (nativeAutoMixEnabled && (scheduledAutoMixPlan == null || !nextDeckTrackId.equals(scheduledAutoMixPlan.trackBId))) {
                scheduledAutoMixPlan = null;
                final int planSeq = autoMixPlanSeq.incrementAndGet();
                final String captureAId = currentTrackId != null ? currentTrackId : "";
                final String captureAUrl = lastNativeStreamUrl != null ? lastNativeStreamUrl : "";
                final double captureDurA = currentDurationSec;
                final String captureBId = nextDeckTrackId;
                final String captureBUrl = nextDeckStreamUrl;
                final Map<String, String> analyzerHeaders = new HashMap<>();
                analyzerHeaders.put("User-Agent", APP_USER_AGENT);
                analyzerHeaders.put("X-App-Version", APP_VERSION_HEADER);
                final boolean isBackendPair =
                    YouTubeDirectPlugin.isSoundifyBackendUrl(captureAUrl) &&
                    YouTubeDirectPlugin.isSoundifyBackendUrl(captureBUrl);
                if (authToken != null && !authToken.trim().isEmpty() && isBackendPair) {
                    analyzerHeaders.put("Authorization", "Bearer " + authToken.trim());
                }

                final boolean isExternalPair =
                    YouTubeDirectPlugin.isExternalCdnUrl(captureAUrl) ||
                    YouTubeDirectPlugin.isExternalCdnUrl(captureBUrl) ||
                    captureAUrl.contains("/api/stream/external") ||
                    captureBUrl.contains("/api/stream/external");

                if (nativeAutoMixEnabled && !isExternalPair && !captureAUrl.isEmpty() && !captureBUrl.isEmpty()) {
                    try {
                        autoMixAnalyzerExecutor.execute(() -> {
                            try {
                                AutoMixPcmAnalyzer.AutoMixPlanNative analyzedPlan = AutoMixPcmAnalyzer.analyzeStreamPair(
                                    getApplicationContext(),
                                    captureAId,
                                    captureAUrl,
                                    captureDurA,
                                    captureBId,
                                    captureBUrl,
                                    analyzerHeaders
                                );
                                if (analyzedPlan == null) {
                                    return;
                                }
                                mainHandler.post(() -> {
                                    if (planSeq != autoMixPlanSeq.get() || isCrossfading) {
                                        return;
                                    }
                                    if (!captureAId.equals(currentTrackId) || !captureBId.equals(nextDeckTrackId)) {
                                        return;
                                    }
                                    scheduledAutoMixPlan = analyzedPlan;
                                    abortNextDeckIntroScanOnMainThread();
                                    long offsetMsB = Math.max(0L, (analyzedPlan.startOffsetSampleOnTrackB * 1000L) / Math.max(8000, analyzedPlan.sampleRate));
                                    nextDeckStartMs = offsetMsB;
                                    if (nextDeckPlayer != null && nextDeckPlayer.getPlaybackState() != Player.STATE_IDLE && nextDeckPlayer.isCurrentMediaItemSeekable()) {
                                        try {
                                            nextDeckPlayer.seekTo(offsetMsB);
                                        } catch (Exception ignored) {}
                                    }
                                });
                            } catch (Throwable ignored) {}
                        });
                    } catch (Throwable ignored) {}
                }
            }
        });
    }

    public void scheduleNativeAutoMixPlan(
        final AutoMixPcmAnalyzer.AutoMixPlanNative plan,
        final float volume,
        final String title,
        final String artist,
        final String album,
        final String coverUrl,
        final double durationSec
    ) {
        if (plan == null) return;
        mainHandler.post(() -> {
            autoMixPlanSeq.incrementAndGet();
            scheduledAutoMixPlan = plan;
            currentNativeVolume = Math.max(0.0f, Math.min(1.0f, volume));
            if (title != null && !title.isEmpty()) nextDeckTitle = title;
            if (artist != null) nextDeckArtist = artist;
            if (album != null) nextDeckAlbum = album;
            if (coverUrl != null) nextDeckCoverUrl = coverUrl;
            if (durationSec > 0) nextDeckDurationSec = durationSec;

            if (!isCrossfading && nextDeckPlayer != null && plan.trackBId.equals(nextDeckTrackId)) {
                abortNextDeckIntroScanOnMainThread();
                long offsetMsB = Math.max(0L, (plan.startOffsetSampleOnTrackB * 1000L) / Math.max(8000, plan.sampleRate));
                nextDeckStartMs = offsetMsB;
                if (nextDeckPlayer.getPlaybackState() != Player.STATE_IDLE && nextDeckPlayer.isCurrentMediaItemSeekable()) {
                    try {
                        nextDeckPlayer.seekTo(offsetMsB);
                    } catch (Exception ignored) {}
                }
            }
        });
    }

    private void executeReadyNativeCrossfade(
        final long crossfadeMs,
        final float targetVolume,
        final String title,
        final String artist,
        final String album,
        final String coverUrl,
        final double durationSec,
        final String safeTrackId,
        final boolean fadeInOnly
    ) {
        if (nextDeckPlayer == null) {
            cancelCrossfadeOnMainThread();
            emitNativeState("crossfadeFailed", null);
            return;
        }
        int incomingCheckState = nextDeckPlayer.getPlaybackState();
        PlaybackException incomingCheckErr = nextDeckPlayer.getPlayerError();
        if (
            incomingCheckErr != null ||
            incomingCheckState == Player.STATE_IDLE ||
            incomingCheckState == Player.STATE_ENDED
        ) {
            cancelCrossfadeOnMainThread();
            emitNativeState("crossfadeFailed", incomingCheckErr);
            return;
        }
        abortNextDeckIntroScanOnMainThread();
        crossfadeTitle = (title != null && !title.isEmpty()) ? title : "Soundify";
        crossfadeArtist = artist != null ? artist : "";
        crossfadeAlbum = album != null ? album : "";
        crossfadeCoverUrl = coverUrl != null ? coverUrl : "";
        crossfadeNextDurationSec = Math.max(0.0, durationSec);
        crossfadeNextTrackId = safeTrackId;
        crossfadeTargetVolume = Math.max(0.0f, Math.min(1.0f, targetVolume));
        currentNativeVolume = crossfadeTargetVolume;
        crossfadeFadeInOnly = fadeInOnly;

        AutoMixPcmAnalyzer.AutoMixPlanNative matchedPlan = null;
        AutoMixPcmAnalyzer.AutoMixPlanNative candidatePlan = scheduledAutoMixPlan;
        String outgoingId = currentTrackId != null ? currentTrackId : "";
        if (!fadeInOnly && candidatePlan != null && outgoingId.equals(candidatePlan.trackAId) && safeTrackId.equals(candidatePlan.trackBId)) {
            matchedPlan = candidatePlan;
        }

        long clampedFadeMs = Math.min(7000L, Math.max(fadeInOnly ? 400L : 1200L, crossfadeMs));
        if (matchedPlan != null) {
            long maxPlanMs = matchedPlan.isCustomPlaylistMix ? 16000L : 7000L;
            clampedFadeMs = Math.min(maxPlanMs, Math.max(1200L, (matchedPlan.durationSamples * 1000L) / Math.max(8000, matchedPlan.sampleRate)));
        }
        if (!fadeInOnly && nativePlayer != null) {
            long nativeDurMs = nativePlayer.getDuration();
            long nativePosMs = Math.max(0L, nativePlayer.getCurrentPosition());
            if (nativeDurMs > 0 && nativeDurMs != androidx.media3.common.C.TIME_UNSET) {
                long remainingMs = nativeDurMs - nativePosMs - 200L;
                if (remainingMs > 1200L) {
                    clampedFadeMs = Math.min(clampedFadeMs, remainingMs);
                } else {
                    clampedFadeMs = 1200L;
                }
            }
        }
        crossfadeDurationMs = clampedFadeMs;
        crossfadeInvokedMs = SystemClock.elapsedRealtime();
        crossfadeStartMs = crossfadeInvokedMs;

        // Promote incoming deck upfront so Player UI, lockscreen metadata & live progress switch immediately,
        // while outgoingDeck keeps Android AudioFocus undisturbed until the crossfade completes.
        resetOutroCounters();
        ExoPlayer outgoingDeck = nativePlayer;
        ExoPlayer incomingDeck = nextDeckPlayer;
        AutoMixDspProcessor outgoingDsp = nativeDeckDsp;
        AutoMixDspProcessor incomingDsp = nextDeckDsp;
        isSwitchingNativeTrack = true;
        if (outgoingDeck != null) {
            try {
                outgoingDeck.removeListener(primaryPlayerListener);
                if (fadeInOnly) {
                    outgoingDeck.setPlayWhenReady(false);
                    outgoingDeck.pause();
                    outgoingDeck.stop();
                    outgoingDeck.clearMediaItems();
                }
            } catch (Exception ignored) {}
        }

        nativePlayer = incomingDeck;
        nextDeckPlayer = outgoingDeck;
        nativeDeckDsp = incomingDsp;
        nextDeckDsp = outgoingDsp;
        if (nativePlayer != null) {
            nativePlayer.setWakeMode(androidx.media3.common.C.WAKE_MODE_LOCAL);
        }
        if (nextDeckPlayer != null) {
            nextDeckPlayer.setWakeMode(androidx.media3.common.C.WAKE_MODE_NONE);
        }

        sampleAccurateDspCrossfade = !fadeInOnly;
        crossfadeIsCustomMix = matchedPlan != null && matchedPlan.isCustomPlaylistMix && !fadeInOnly;
        if (crossfadeIsCustomMix && matchedPlan != null) {
            crossfadeVolumeCurve = matchedPlan.volumeCurve;
            crossfadeEqLowSwap = matchedPlan.eqLowSwap;
            crossfadeBassSwapPoint = Math.max(0.2, Math.min(0.8, matchedPlan.bassSwapProgress));
            crossfadeEqMidDip = matchedPlan.eqMidDip;
            crossfadeEqHighBlend = matchedPlan.eqHighBlend;
            crossfadeEffectType = matchedPlan.effectType;
            crossfadeEffectIntensity = matchedPlan.effectIntensity;
        } else {
            crossfadeVolumeCurve = "equal-power";
            crossfadeEffectType = "none";
            crossfadeEffectIntensity = 0.0f;
        }
        crossfadeTempoSync = matchedPlan != null && "BEAT_SYNC_PHRASE".equals(matchedPlan.mode) && !fadeInOnly;
        if (matchedPlan != null && !fadeInOnly) {
            crossfadeInitialTempoRatioB = matchedPlan.initialTempoRatioB;
            crossfadeTargetTempoRatioA = matchedPlan.targetTempoRatioA;
            crossfadeTempoLockCompleteProgress = matchedPlan.tempoLockCompleteProgress;
            crossfadeGainCompLinear = (float) Math.pow(10.0, Math.max(-4.0, Math.min(4.0, matchedPlan.gainCompensationDbB)) / 20.0);
            if (nativeDeckDsp != null) {
                nativeDeckDsp.resetTrackStats();
                nativeDeckDsp.setHighPassHz(220.0f);
            }
            if (nextDeckDsp != null) {
                nextDeckDsp.stopSampleAccurateAutoMix();
                nextDeckDsp.setHighPassHz(0.0f);
            }
        } else {
            crossfadeGainCompLinear = 1.0f;
            if (nativeDeckDsp != null) {
                nativeDeckDsp.resetTrackStats();
                nativeDeckDsp.setHighPassHz(fadeInOnly ? 0.0f : 220.0f);
            }
            if (nextDeckDsp != null) {
                nextDeckDsp.stopSampleAccurateAutoMix();
                nextDeckDsp.setHighPassHz(0.0f);
            }
        }
        nativeAudioActive = true;
        crossfadeIncomingReady = (nativePlayer.getPlaybackState() == Player.STATE_READY);

        try {
            nativePlayer.setVolume(0.0f);
            if (crossfadeTempoSync) {
                nativePlayer.setPlaybackParameters(new PlaybackParameters(crossfadeInitialTempoRatioB, 1.0f));
                if (nextDeckPlayer != null) {
                    nextDeckPlayer.setPlaybackParameters(new PlaybackParameters(1.0f, 1.0f));
                }
            }
            if (Math.abs(nativePlayer.getCurrentPosition() - nextDeckStartMs) > 600L) {
                nativePlayer.seekTo(nextDeckStartMs);
            }
            nativePlayer.setRepeatMode("one".equals(nativeRepeatMode) ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
            nativePlayer.addListener(primaryPlayerListener);
            nativePlayer.setPlayWhenReady(true);
            nativePlayer.play();
        } catch (Exception ignored) {} finally {
            isSwitchingNativeTrack = false;
        }

        if (nextDeckStreamUrl != null && !nextDeckStreamUrl.isEmpty()) {
            lastNativeStreamUrl = nextDeckStreamUrl;
        }
        nextDeckStreamUrl = "";
        nextDeckTrackId = "";

        if (crossfadeNextTrackId != null && !crossfadeNextTrackId.isEmpty()) {
            int matchedIdx = findQueueIndexById(crossfadeNextTrackId);
            if (matchedIdx >= 0) {
                nativeQueueIndex = matchedIdx;
            } else if (pendingNextQueueIndex >= 0 && pendingNextQueueIndex < nativeQueue.size()) {
                nativeQueueIndex = pendingNextQueueIndex;
            }
        }
        pendingNextQueueIndex = -1;
        lastNativeStreamStartElapsedMs = SystemClock.elapsedRealtime();
        lastAutoErrorRecoveryTrackId = "";
        lastFailedResolveTrackId = "";
        lastErrorTrackId = "";
        lastErrorResumeMs = 0L;
        pendingInitialSeekMs = 0L;

        long initialPosMs = Math.max(0L, nextDeckStartMs);
        lastKnownGoodTrackId = safeTrackId != null ? safeTrackId : "";
        lastKnownGoodPositionMs = initialPosMs;
        crossfadePositionFloorMs = initialPosMs;
        crossfadePositionGuardUntilMs = SystemClock.elapsedRealtime() + 750L;
        long durMs = nativePlayer.getDuration();
        currentPositionSec = initialPosMs / 1000.0;
        authoritativeDurationSec = (crossfadeNextDurationSec > 30.0 && Math.abs(crossfadeNextDurationSec - 210.0) > 1.0)
            ? crossfadeNextDurationSec
            : 0.0;
        currentDurationSec = (durMs > 0 && durMs != androidx.media3.common.C.TIME_UNSET)
            ? resolveSafeDurationSec(durMs / 1000.0)
            : (crossfadeNextDurationSec > 0 ? crossfadeNextDurationSec : currentDurationSec);
        isPlaying = true;

        if (crossfadeTitle != null && !crossfadeTitle.isEmpty()) {
            updateMetadata(
                crossfadeTitle,
                crossfadeArtist,
                crossfadeAlbum,
                crossfadeCoverUrl,
                currentDurationSec,
                crossfadeNextTrackId
            );
        }

        mainHandler.removeCallbacks(nativeProgressTicker);
        acquireWakeLock();
        ensureForegroundNotification();
        mainHandler.postDelayed(nativeProgressTicker, 250L);
        updatePlaybackState(true, currentPositionSec, currentDurationSec, currentPlaybackRate);

        isCrossfading = true;
        mainHandler.removeCallbacks(crossfadeTicker);
        mainHandler.post(crossfadeTicker);
        persistLiveSnapshotIfDue(true);
        emitNativeState("crossfadeStarted", null);
    }

    public void startNativeCrossfade(
        final long crossfadeMs,
        final float targetVolume,
        final String title,
        final String artist,
        final String album,
        final String coverUrl,
        final double durationSec,
        final String trackId
    ) {
        mainHandler.post(() -> {
            abortNextDeckIntroScanOnMainThread();
            String safeTrackId = trackId != null ? trackId : "";
            PlaybackException nextErr = nextDeckPlayer != null ? nextDeckPlayer.getPlayerError() : null;
            if (
                nextDeckPlayer == null ||
                !safeTrackId.equals(nextDeckTrackId) ||
                nextDeckPlayer.getPlaybackState() == Player.STATE_IDLE ||
                nextErr != null
            ) {
                cancelCrossfadeOnMainThread();
                emitNativeState("crossfadeFailed", nextErr);
                return;
            }
            if (!nativeAudioActive || nativePlayer == null) {
                // Hybrid web-to-native crossfade: outgoing track fades in WebView while incoming fades in on ExoPlayer
                stopFadingOutPlayerOnMainThread();
                executeReadyNativeCrossfade(
                    crossfadeMs,
                    targetVolume,
                    title,
                    artist,
                    album,
                    coverUrl,
                    durationSec,
                    safeTrackId,
                    true
                );
                return;
            }
            if (nativeAudioActive && nativePlayer != null && nativeAutoMixEnabled) {
                long posMsNow = Math.max(0L, nativePlayer.getCurrentPosition());
                long durMsNow = nativePlayer.getDuration();
                double effDurSecNow = durMsNow > 0 && durMsNow != androidx.media3.common.C.TIME_UNSET
                    ? (durMsNow / 1000.0)
                    : currentDurationSec;
                double remSecNow = effDurSecNow > 0 ? Math.max(0.0, effDurSecNow - (posMsNow / 1000.0)) : 99.0;
                long syncedVocalEndMsNow = getLastSyncedVocalMsForActiveTrack();
                if (durMsNow > 0 && durMsNow != androidx.media3.common.C.TIME_UNSET && syncedVocalEndMsNow > durMsNow - 400L) {
                    syncedVocalEndMsNow = Math.max(0L, durMsNow - 400L);
                }
                boolean lrcVocalsActive = syncedVocalEndMsNow > 0L && posMsNow < syncedVocalEndMsNow && remSecNow > 2.2;
                float bVoc = nativeDeckDsp != null ? nativeDeckDsp.getBodyVocalRms() : 0.08f;
                float voc = nativeDeckDsp != null ? nativeDeckDsp.getVocalMidRms() : 0.08f;
                float bss = nativeDeckDsp != null ? nativeDeckDsp.getBassRms() : 0.08f;
                float liveNow = nativeDeckDsp != null ? nativeDeckDsp.getLiveRms() : 0.08f;
                float bodyNow = nativeDeckDsp != null ? nativeDeckDsp.getBodyRms() : 0.08f;
                boolean acappellaWhisper =
                    voc >= 0.0055f && voc >= bss * 0.85f && liveNow < bodyNow * 0.55f;
                boolean leadVocalPresent = bVoc > 0.015f && voc >= bVoc * 0.34f;
                boolean vocalSafe = !acappellaWhisper && !leadVocalPresent;
                if (remSecNow > 2.8 && (lrcVocalsActive || !vocalSafe)) {
                    return;
                }
            }
            if (nextDeckPlayer.getPlaybackState() == Player.STATE_BUFFERING) {
                // Wait until incoming stream has decoded audio ready before switching UI or ducking outgoing audio
                pendingCrossfadeMs = crossfadeMs;
                pendingCrossfadeTargetVolume = targetVolume;
                pendingCrossfadeTitle = title != null ? title : "Soundify";
                pendingCrossfadeArtist = artist != null ? artist : "";
                pendingCrossfadeAlbum = album != null ? album : "";
                pendingCrossfadeCoverUrl = coverUrl != null ? coverUrl : "";
                pendingCrossfadeDurationSec = durationSec;
                pendingCrossfadeTrackId = safeTrackId;
                pendingCrossfade = true;
                mainHandler.removeCallbacks(pendingCrossfadeWaitTicker);
                mainHandler.postDelayed(pendingCrossfadeWaitTicker, 32L);
                return;
            }
            pendingCrossfade = false;
            mainHandler.removeCallbacks(pendingCrossfadeWaitTicker);
            executeReadyNativeCrossfade(
                crossfadeMs,
                targetVolume,
                title,
                artist,
                album,
                coverUrl,
                durationSec,
                safeTrackId,
                false
            );
        });
    }

    public void cancelNativeCrossfade() {
        mainHandler.post(this::cancelCrossfadeOnMainThread);
    }

    public void nativePlay() {
        mainHandler.post(() -> {
            if (nativeAudioActive && nativePlayer != null) {
                acquireWakeLock();
                if (nativeDeckDsp != null) {
                    nativeDeckDsp.stopSampleAccurateAutoMix();
                    nativeDeckDsp.setHighPassHz(0.0f);
                }
                int st = nativePlayer.getPlaybackState();
                if (st == Player.STATE_ENDED) {
                    nativeReplayOnMainThread();
                    return;
                }
                if (!isCrossfading) {
                    nativePlayer.setVolume(currentNativeVolume);
                }
                long knownTrackGoodMs = (currentTrackId != null && currentTrackId.equals(lastKnownGoodTrackId))
                    ? lastKnownGoodPositionMs
                    : 0L;
                long errResumeTrackMs = (currentTrackId != null && currentTrackId.equals(lastErrorTrackId))
                    ? lastErrorResumeMs
                    : 0L;
                long hintResumeMs = pendingResumeHintSec > 0.5 ? (long) (pendingResumeHintSec * 1000.0) : 0L;
                pendingResumeHintSec = -1.0;

                if (st == Player.STATE_IDLE && lastNativeStreamUrl != null && !lastNativeStreamUrl.isEmpty()) {
                    ensureNativePlayerOnMainThread(lastNativeAuthToken, lastNativeStreamUrl);
                    nativePlayer.setVolume(currentNativeVolume);
                    nativePlayer.setMediaItem(buildMediaItemForStream(lastNativeStreamUrl));
                    long resumeMs = Math.max(
                        Math.max(pendingInitialSeekMs, hintResumeMs),
                        Math.max(
                            (long) (currentPositionSec * 1000.0),
                            Math.max(knownTrackGoodMs, errResumeTrackMs)
                        )
                    );
                    pendingInitialSeekMs = resumeMs;
                    if (resumeMs > 0L) {
                        lastKnownGoodTrackId = currentTrackId != null ? currentTrackId : "";
                        lastKnownGoodPositionMs = resumeMs;
                        currentPositionSec = resumeMs / 1000.0;
                        nativePlayer.seekTo(resumeMs);
                    }
                    nativePlayer.setPlayWhenReady(true);
                    nativePlayer.prepare();
                } else if (st == Player.STATE_BUFFERING && lastNativeStreamUrl != null && !lastNativeStreamUrl.isEmpty()) {
                    long curPlayerPosMs = Math.max(0L, nativePlayer.getCurrentPosition());
                    // Only tear down & re-prepare when stalled at 0:00 on an initial load;
                    // never destroy an active in-flight seek buffer with a Math.max(old positions) snap!
                    if (curPlayerPosMs <= 500L && currentPositionSec > 1.0 && SystemClock.elapsedRealtime() >= lastManualSeekUntilElapsedMs) {
                        long resumeMs = Math.max(
                            Math.max(pendingInitialSeekMs, hintResumeMs),
                            Math.max((long) (currentPositionSec * 1000.0), Math.max(knownTrackGoodMs, errResumeTrackMs))
                        );
                        try {
                            nativePlayer.stop();
                            nativePlayer.clearMediaItems();
                        } catch (Throwable ignored) {}
                        ensureNativePlayerOnMainThread(lastNativeAuthToken, lastNativeStreamUrl);
                        nativePlayer.setVolume(currentNativeVolume);
                        nativePlayer.setMediaItem(buildMediaItemForStream(lastNativeStreamUrl));
                        pendingInitialSeekMs = resumeMs;
                        if (resumeMs > 0L) {
                            lastKnownGoodTrackId = currentTrackId != null ? currentTrackId : "";
                            lastKnownGoodPositionMs = resumeMs;
                            currentPositionSec = resumeMs / 1000.0;
                            nativePlayer.seekTo(resumeMs);
                        }
                        nativePlayer.setPlayWhenReady(true);
                        nativePlayer.prepare();
                    } else {
                        nativePlayer.setPlayWhenReady(true);
                    }
                } else {
                    nativePlayer.setPlayWhenReady(true);
                }
                nativePlayer.play();
                int postPlayState = nativePlayer.getPlaybackState();
                isPlaying = nativePlayer.isPlaying() || postPlayState == Player.STATE_BUFFERING;
                updatePlaybackState(isPlaying, currentPositionSec, currentDurationSec, currentPlaybackRate);
                emitNativeState(postPlayState == Player.STATE_BUFFERING ? "buffering" : "state", null);
            }
        });
    }

    private volatile double pendingResumeHintSec = -1.0;

    public void nativePlayWithResumeSec(final double resumeSecHint) {
        pendingResumeHintSec = resumeSecHint;
        nativePlay();
    }

    public void nativePause() {
        bumpStaticStreamEpochForCancel();
        nativeStreamEpoch.incrementAndGet();
        mainHandler.post(() -> {
            mainHandler.removeCallbacks(nativeProgressTicker);
            wasPlayingBeforeTransientLoss = false;
            isPlaying = false;
            nativeSnapshotPlaying = false;
            nativeSnapshotBuffering = false;
            cancelCrossfadeOnMainThread();
            if (nativePlayer != null) {
                int pbState = nativePlayer.getPlaybackState();
                long posMs = Math.max(0L, nativePlayer.getCurrentPosition());
                long preservedMs = Math.max(
                    posMs,
                    Math.max(
                        pendingInitialSeekMs,
                        Math.max(
                            (long) (currentPositionSec * 1000.0),
                            (currentTrackId != null && currentTrackId.equals(lastKnownGoodTrackId))
                                ? lastKnownGoodPositionMs
                                : 0L
                        )
                    )
                );
                if (preservedMs > 500L && currentTrackId != null && !currentTrackId.isEmpty()) {
                    lastKnownGoodTrackId = currentTrackId;
                    lastKnownGoodPositionMs = preservedMs;
                    lastErrorTrackId = currentTrackId;
                    lastErrorResumeMs = preservedMs;
                    pendingInitialSeekMs = preservedMs;
                    currentPositionSec = preservedMs / 1000.0;
                    nativeSnapshotPosSec = currentPositionSec;
                }
                nativePlayer.setPlayWhenReady(false);
                nativePlayer.pause();
                // If user pauses while buffering (either at track start or mid-track stall),
                // cancel the active loader socket cleanly while keeping preservedMs + lastNativeStreamUrl
                // so tapping Resume opens a fresh range stream directly from preservedMs instead of 0:00.
                if (pbState == Player.STATE_BUFFERING && posMs <= 500L) {
                    try {
                        nativePlayer.stop();
                        nativePlayer.clearMediaItems();
                    } catch (Exception ignored) {}
                } else if (pbState == Player.STATE_BUFFERING || (pbState == Player.STATE_IDLE && preservedMs > 500L)) {
                    try {
                        nativePlayer.stop();
                        nativePlayer.clearMediaItems();
                    } catch (Exception ignored) {}
                }
            }
            releaseWakeLock();
            updatePlaybackState(false, currentPositionSec, currentDurationSec, currentPlaybackRate);
            persistLiveSnapshotIfDue(true);
            if (nativeAudioActive) {
                emitNativeState("state", null);
            }
        });
    }

    public void nativeStop() {
        bumpStaticStreamEpochForCancel();
        nativeStreamEpoch.incrementAndGet();
        nativeAudioActive = false;
        wasPlayingBeforeTransientLoss = false;
        isPlaying = false;
        nativeSnapshotPlaying = false;
        nativeSnapshotBuffering = false;
        currentTrackId = "";
        lastNativeStreamUrl = "";
        mainHandler.post(() -> {
            mainHandler.removeCallbacks(nativeProgressTicker);
            cancelCrossfadeOnMainThread();
            wasPlayingBeforeTransientLoss = false;
            isPlaying = false;
            nativeSnapshotPlaying = false;
            nativeSnapshotBuffering = false;
            nativeAudioActive = false;
            currentTrackId = "";
            lastNativeStreamUrl = "";
            if (nativePlayer != null) {
                try {
                    nativePlayer.setPlayWhenReady(false);
                    nativePlayer.stop();
                    nativePlayer.clearMediaItems();
                } catch (Exception ignored) {}
            }
            releaseWakeLock();
        });
    }

    private void nativeReplayOnMainThread() {
        cancelCrossfadeOnMainThread();
        if (!nativeAudioActive || nativePlayer == null) return;
        acquireWakeLock();
        isPlaying = true;
        currentPositionSec = 0.0;
        boolean seekable = nativePlayer.isCurrentMediaItemSeekable();
        if (seekable && nativePlayer.getPlaybackState() != Player.STATE_IDLE) {
            nativePlayer.seekTo(0L);
            nativePlayer.prepare();
            nativePlayer.play();
        } else if (lastNativeStreamUrl != null && !lastNativeStreamUrl.isEmpty()) {
            ensureNativePlayerOnMainThread(lastNativeAuthToken, lastNativeStreamUrl);
            nativePlayer.stop();
            nativePlayer.clearMediaItems();
            nativePlayer.setVolume(currentNativeVolume);
            nativePlayer.setRepeatMode("one".equals(nativeRepeatMode) ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
            nativePlayer.setPlaybackParameters(new PlaybackParameters((float) (currentPlaybackRate > 0 ? currentPlaybackRate : 1.0)));
            nativePlayer.setMediaItem(buildMediaItemForStream(lastNativeStreamUrl));
            nativePlayer.prepare();
            nativePlayer.play();
        } else {
            nativePlayer.seekTo(0L);
            nativePlayer.prepare();
            nativePlayer.play();
        }
        mainHandler.removeCallbacks(nativeProgressTicker);
        mainHandler.postDelayed(nativeProgressTicker, 250L);
        playbackStateForceNext = true;
        updatePlaybackState(true, 0.0, currentDurationSec, currentPlaybackRate);
        emitNativeState("state", null);
    }

    public void nativeReplay() {
        mainHandler.post(this::nativeReplayOnMainThread);
    }

    private int findQueueIndexById(final String trackId) {
        if (trackId == null || trackId.isEmpty()) return -1;
        for (int i = 0; i < nativeQueue.size(); i++) {
            if (trackId.equals(nativeQueue.get(i).id)) {
                return i;
            }
        }
        return -1;
    }

    private int resolveNextQueueIndex(final boolean allowWrap) {
        int size = nativeQueue.size();
        if (size == 0) return -1;
        int curIdx = findQueueIndexById(currentTrackId);
        if (curIdx < 0) curIdx = nativeQueueIndex;
        if (curIdx < 0 || curIdx >= size) curIdx = 0;

        if (nativeShuffle && size > 1) {
            int candidate = queueShuffleRandom.nextInt(size);
            if (candidate == curIdx) {
                candidate = (curIdx + 1) % size;
            }
            return candidate;
        }

        int nextIdx = curIdx + 1;
        if (nextIdx >= size) {
            if ("all".equals(nativeRepeatMode) && allowWrap) {
                return 0;
            }
            return -1;
        }
        return nextIdx;
    }

    public static final class BrowseTrackInfo {
        public final String id;
        public final String title;
        public final String artist;
        public final String coverUrl;

        BrowseTrackInfo(String id, String title, String artist, String coverUrl) {
            this.id = id;
            this.title = title;
            this.artist = artist;
            this.coverUrl = coverUrl;
        }
    }

    public boolean isNativeAudioActive() {
        return nativeAudioActive;
    }

    public MediaSession.Token getMediaSessionToken() {
        return mediaSession != null ? mediaSession.getSessionToken() : null;
    }

    public List<BrowseTrackInfo> getQueueEntriesForBrowse() {
        List<BrowseTrackInfo> out = new ArrayList<>();
        synchronized (nativeQueue) {
            for (NativeQueueEntry e : nativeQueue) {
                if (e == null || e.id == null) continue;
                out.add(new BrowseTrackInfo(e.id, e.title, e.artist, e.coverUrl));
            }
        }
        return out;
    }

    private void nativeSkipNextFromServiceOnMainThread() {
        resetAutoSkipGuard();
        playbackStateForceNext = true;
        lastAutoErrorRecoveryTrackId = "";
        lastFailedResolveTrackId = "";
        if (nativeQueue.isEmpty()) {
            MediaSessionPlugin.sendMediaAction("next", null);
            return;
        }
        int size = nativeQueue.size();
        int curIdx = findQueueIndexById(currentTrackId);
        if (curIdx < 0) curIdx = nativeQueueIndex;
        if (curIdx < 0 || curIdx >= size) curIdx = 0;

        if (size == 1) {
            if ("all".equals(nativeRepeatMode) || "one".equals(nativeRepeatMode) || !nativeAudioActive) {
                if (isPlayableDirectQueueUrl(nativeQueue.get(0).url)) {
                    playNativeQueueEntryOnMainThread(nativeQueue.get(0));
                    emitNativeState("trackChanged", null);
                    return;
                }
                advanceOrResolveQueueEntryOnMainThread(0, true, "next");
                return;
            }
            nativeReplayOnMainThread();
            return;
        }

        int nextIdx;
        if (nativeShuffle) {
            nextIdx = queueShuffleRandom.nextInt(size);
            if (nextIdx == curIdx) {
                nextIdx = (curIdx + 1) % size;
            }
        } else {
            nextIdx = (curIdx + 1) % size;
        }
        advanceOrResolveQueueEntryOnMainThread(nextIdx, true, "next");
    }

    private void nativeSkipPrevFromServiceOnMainThread() {
        resetAutoSkipGuard();
        playbackStateForceNext = true;
        lastAutoErrorRecoveryTrackId = "";
        lastFailedResolveTrackId = "";
        long nowElapsed = SystemClock.elapsedRealtime();
        if (nativePlayer != null && nativeAudioActive) {
            long posMs = Math.max(0L, nativePlayer.getCurrentPosition());
            if (posMs > 3500L && (nowElapsed - lastSkipPrevReplayElapsedMs > 2500L)) {
                lastSkipPrevReplayElapsedMs = nowElapsed;
                nativeReplayOnMainThread();
                return;
            }
        }
        lastSkipPrevReplayElapsedMs = 0L;
        if (nativeQueue.isEmpty()) {
            JSObject prevData = new JSObject();
            prevData.put("forcePrev", true);
            updatePlaybackState(isPlaying, currentPositionSec, currentDurationSec, currentPlaybackRate);
            MediaSessionPlugin.sendMediaAction("prev", prevData);
            return;
        }
        int size = nativeQueue.size();
        int curIdx = findQueueIndexById(currentTrackId);
        if (curIdx < 0) curIdx = nativeQueueIndex;
        if (curIdx < 0 || curIdx >= size) curIdx = 0;

        if (size == 1) {
            if (isPlayableDirectQueueUrl(nativeQueue.get(0).url)) {
                playNativeQueueEntryOnMainThread(nativeQueue.get(0));
                emitNativeState("trackChanged", null);
                return;
            }
            advanceOrResolveQueueEntryOnMainThread(0, true, "prev");
            return;
        }

        int prevIdx = curIdx <= 0 ? size - 1 : curIdx - 1;
        advanceOrResolveQueueEntryOnMainThread(prevIdx, true, "prev");
    }

    public void playFromCarMediaId(final String mediaId) {
        if (mediaId == null || mediaId.trim().isEmpty()) return;
        mainHandler.post(() -> {
            resetAutoSkipGuard();
            String rawId = mediaId;
            if (rawId.startsWith("queue:")) {
                String tid = rawId.substring("queue:".length());
                int idx = findQueueIndexById(tid);
                if (idx >= 0 && idx < nativeQueue.size()) {
                    NativeQueueEntry qEntry = nativeQueue.get(idx);
                    if (qEntry != null && isPlayableDirectQueueUrl(qEntry.url)) {
                        nativeQueueIndex = idx;
                        playNativeQueueEntryOnMainThread(qEntry);
                        emitNativeState("trackChanged", null);
                        return;
                    }
                }
            } else if (rawId.startsWith("offline:")) {
                String tid = rawId.substring("offline:".length());
                int idx = findQueueIndexById(tid);
                if (idx >= 0 && idx < nativeQueue.size()) {
                    NativeQueueEntry qEntry = nativeQueue.get(idx);
                    if (qEntry != null && isPlayableDirectQueueUrl(qEntry.url)) {
                        nativeQueueIndex = idx;
                        playNativeQueueEntryOnMainThread(qEntry);
                        emitNativeState("trackChanged", null);
                        return;
                    }
                }
                java.io.File privateDir = new java.io.File(getFilesDir(), "soundify_offline");
                String safeId = tid.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
                java.io.File mp3 = new java.io.File(privateDir, safeId + ".mp3");
                if (mp3.exists() && mp3.length() > 1024L) {
                    String title = tid;
                    String artist = "Soundify";
                    java.io.File metaFile = new java.io.File(privateDir, safeId + ".meta.json");
                    if (metaFile.exists()) {
                        try (java.io.FileInputStream fis = new java.io.FileInputStream(metaFile);
                             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                            byte[] buf = new byte[4096];
                            int n;
                            while ((n = fis.read(buf)) > 0) {
                                bos.write(buf, 0, n);
                            }
                            JSONObject meta = new JSONObject(new String(bos.toByteArray(), java.nio.charset.StandardCharsets.UTF_8));
                            title = meta.optString("title", tid);
                            artist = meta.optString("artist", "Soundify");
                        } catch (Exception ignored) {}
                    }
                    java.io.File coverFile = new java.io.File(privateDir, safeId + ".jpg");
                    String coverUri = coverFile.exists() ? android.net.Uri.fromFile(coverFile).toString() : "";
                    playNativeStream(
                        android.net.Uri.fromFile(mp3).toString(),
                        "",
                        0.0,
                        1.0f,
                        currentNativeVolume,
                        title,
                        artist,
                        "Soundify",
                        coverUri,
                        0.0,
                        tid
                    );
                    return;
                }
            } else if (rawId.startsWith("catalog:") || rawId.startsWith("playlist:")) {
                String tid = rawId;
                if (rawId.startsWith("catalog:")) {
                    tid = rawId.substring("catalog:".length());
                } else {
                    String rest = rawId.substring("playlist:".length());
                    int colonIdx = rest.lastIndexOf(':');
                    if (colonIdx >= 0 && colonIdx + 1 < rest.length()) {
                        tid = rest.substring(colonIdx + 1);
                    }
                }
                int qIdx = findQueueIndexById(tid);
                if (qIdx >= 0 && qIdx < nativeQueue.size()) {
                    NativeQueueEntry qEntry = nativeQueue.get(qIdx);
                    if (qEntry != null && isPlayableDirectQueueUrl(qEntry.url)) {
                        nativeQueueIndex = qIdx;
                        playNativeQueueEntryOnMainThread(qEntry);
                        emitNativeState("trackChanged", null);
                        return;
                    }
                }
                File privateDir = new File(getFilesDir(), "soundify_offline");
                String safeId = tid.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
                File mp3 = new File(privateDir, safeId + ".mp3");
                if (mp3.exists() && mp3.length() > 1024L && !rawId.startsWith("playlist:")) {
                    playFromCarMediaId("offline:" + tid);
                    return;
                }
            } else if (rawId.startsWith("local:")) {
                String contentUri = rawId.substring("local:".length());
                if (contentUri.startsWith("content://")) {
                    String title = "Device Audio";
                    String artist = "On Device";
                    String coverUri = "";
                    try (android.database.Cursor c = getContentResolver().query(
                        android.net.Uri.parse(contentUri),
                        new String[] {
                            android.provider.MediaStore.Audio.Media.TITLE,
                            android.provider.MediaStore.Audio.Media.ARTIST,
                            android.provider.MediaStore.Audio.Media.ALBUM_ID,
                            android.provider.MediaStore.Audio.Media.DURATION
                        },
                        null,
                        null,
                        null
                    )) {
                        if (c != null && c.moveToFirst()) {
                            String t = c.getString(0);
                            String a = c.getString(1);
                            long albumId = c.getLong(2);
                            if (t != null && !t.isEmpty()) title = t;
                            if (a != null && !a.isEmpty() && !"<unknown>".equalsIgnoreCase(a)) artist = a;
                            if (albumId > 0) {
                                coverUri = android.content.ContentUris.withAppendedId(
                                    android.net.Uri.parse("content://media/external/audio/albumart"),
                                    albumId
                                ).toString();
                            }
                        }
                    } catch (Throwable ignored) {}
                    playNativeStream(
                        contentUri,
                        "",
                        0.0,
                        1.0f,
                        currentNativeVolume,
                        title,
                        artist,
                        "On Device",
                        coverUri,
                        0.0,
                        rawId
                    );
                    return;
                }
            }
            JSObject data = new JSObject();
            data.put("mediaId", mediaId);
            MediaSessionPlugin.sendMediaAction("playFromMediaId", data);
        });
    }

    // A queue replacement can race both a WebView prefetch and a native URL lookup.
    private boolean isQueuedSuccessor(String id) {
        int index = findQueueIndexById(id);
        return index >= 0 && !id.equals(currentTrackId)
            && (nativeShuffle || index == resolveNextQueueIndex(true));
    }

    private void maybeAutoPrepareNextFromQueueOnMainThread() {
        if (!nativeAudioActive || nativePlayer == null || isCrossfading || pendingCrossfade) return;
        if ("one".equals(nativeRepeatMode)) return;
        if (nextDeckTrackId != null && !nextDeckTrackId.isEmpty()) return;
        if (nativeQueue.isEmpty()) return;

        int nextIdx = resolveNextQueueIndex(true);
        if (nextIdx < 0 || nextIdx >= nativeQueue.size()) return;
        NativeQueueEntry nextEntry = nativeQueue.get(nextIdx);
        if (nextEntry == null || (nextEntry.id != null && nextEntry.id.equals(currentTrackId))) return;

        if (isPlayableDirectQueueUrl(nextEntry.url)) {
            pendingNextQueueIndex = nextIdx;
            prepareNextNativeStream(
                nextEntry.url,
                lastNativeAuthToken,
                0.0,
                (float) (currentPlaybackRate > 0 ? currentPlaybackRate : 1.0),
                nextEntry.id,
                nextEntry.title,
                nextEntry.artist,
                nextEntry.album,
                nextEntry.coverUrl,
                nextEntry.durationSec
            );
            return;
        }

        if (
            nextEntry.id != null &&
            !nextEntry.id.isEmpty() &&
            !nextEntry.id.equals(lastPreResolvingTrackId) &&
            !nextEntry.id.equals(lastFailedResolveTrackId) &&
            isResolvableQueueEntry(nextEntry)
        ) {
            lastPreResolvingTrackId = nextEntry.id;
            final String anchorTrackId = currentTrackId != null ? currentTrackId : "";
            final NativeQueueEntry targetEntry = nextEntry;
            final Context appCtx = getApplicationContext();
            queueResolverExecutor.execute(() -> {
                YouTubeDirectPlugin.ServiceAudioResolution res = YouTubeDirectPlugin.resolveQueueAudioForService(
                    appCtx,
                    targetEntry.id,
                    targetEntry.pageUrl,
                    targetEntry.source,
                    targetEntry.title,
                    targetEntry.artist,
                    false
                );
                mainHandler.post(() -> {
                    if (targetEntry.id.equals(lastPreResolvingTrackId)) {
                        lastPreResolvingTrackId = "";
                    }
                    if (res == null || !isPlayableDirectQueueUrl(res.url)) {
                        return;
                    }
                    double nextDur = res.durationSec > 0 ? res.durationSec : targetEntry.durationSec;
                    updateQueueEntryUrlLocked(targetEntry.id, res.url, nextDur);
                    if (
                        nativeAudioActive &&
                        nativePlayer != null &&
                        !isCrossfading &&
                        !pendingCrossfade &&
                        !"one".equals(nativeRepeatMode) &&
                        anchorTrackId.equals(currentTrackId) &&
                        (nextDeckTrackId == null || nextDeckTrackId.isEmpty())
                    ) {
                        if (!isQueuedSuccessor(targetEntry.id)) return;
                        pendingNextQueueIndex = findQueueIndexById(targetEntry.id);
                        prepareNextNativeStream(
                            res.url,
                            lastNativeAuthToken,
                            0.0,
                            (float) (currentPlaybackRate > 0 ? currentPlaybackRate : 1.0),
                            targetEntry.id,
                            targetEntry.title,
                            targetEntry.artist,
                            targetEntry.album,
                            targetEntry.coverUrl,
                            nextDur
                        );
                    }
                });
            });
        }
    }

    private static boolean isResolvableQueueEntry(final NativeQueueEntry entry) {
        if (entry == null) return false;
        String id = entry.id != null ? entry.id.trim() : "";
        String pageUrl = entry.pageUrl != null ? entry.pageUrl.trim() : "";
        String src = entry.source != null ? entry.source.trim().toLowerCase(java.util.Locale.ROOT) : "";
        if (id.startsWith("ext-") || !pageUrl.isEmpty() || !src.isEmpty()) {
            return true;
        }
        return entry.title != null && !entry.title.trim().isEmpty() && !"Soundify".equals(entry.title.trim());
    }

    private void updateQueueEntryUrlLocked(final String trackId, final String newUrl, final double newDurSec) {
        if (trackId == null || trackId.isEmpty()) return;
        for (int i = 0; i < nativeQueue.size(); i++) {
            NativeQueueEntry cur = nativeQueue.get(i);
            if (cur != null && trackId.equals(cur.id)) {
                double dur = newDurSec > 0 ? newDurSec : cur.durationSec;
                nativeQueue.set(i, new NativeQueueEntry(
                    cur.id,
                    newUrl != null ? newUrl : "",
                    cur.pageUrl,
                    cur.source,
                    cur.title,
                    cur.artist,
                    cur.album,
                    cur.coverUrl,
                    dur
                ));
                break;
            }
        }
    }

    private void advanceOrResolveQueueEntryOnMainThread(
        final int targetIdx,
        final boolean allowJsFallbackOnFail,
        final String jsFallbackAction
    ) {
        advanceOrResolveQueueEntryOnMainThread(targetIdx, allowJsFallbackOnFail, jsFallbackAction, false);
    }

    private void advanceOrResolveQueueEntryOnMainThread(
        final int targetIdx,
        final boolean allowJsFallbackOnFail,
        final String jsFallbackAction,
        final boolean isAutoAdvance
    ) {
        if (targetIdx < 0 || targetIdx >= nativeQueue.size()) return;
        final NativeQueueEntry target = nativeQueue.get(targetIdx);
        if (target == null) return;

        nativeQueueIndex = targetIdx;
        pendingNextQueueIndex = -1;
        if (isPlayableDirectQueueUrl(target.url)) {
            nativeQueueResolveSeq.incrementAndGet();
            playNativeQueueEntryOnMainThread(target);
            emitNativeState("trackChanged", null);
            return;
        }

        if (!isResolvableQueueEntry(target)) {
            if (allowJsFallbackOnFail) {
                if ("prev".equals(jsFallbackAction)) {
                    JSObject prevData = new JSObject();
                    prevData.put("forcePrev", true);
                    MediaSessionPlugin.sendMediaAction("prev", prevData);
                } else {
                    MediaSessionPlugin.sendMediaAction("next", null);
                }
            }
            return;
        }

        final long resolveSeq = nativeQueueResolveSeq.incrementAndGet();
        final long streamEpoch = nextStaticStreamEpoch();
        final Context appCtx = getApplicationContext();

        cancelCrossfadeOnMainThread();
        resetOutroCounters();
        if (nativeDeckDsp != null) {
            nativeDeckDsp.resetTrackStats();
        }
        if (nativePlayer != null) {
            isSwitchingNativeTrack = true;
            try {
                nativePlayer.setPlayWhenReady(false);
                nativePlayer.pause();
                nativePlayer.stop();
                nativePlayer.clearMediaItems();
            } catch (Throwable ignored) {
            } finally {
                isSwitchingNativeTrack = false;
            }
        }
        mainHandler.removeCallbacks(nativeProgressTicker);
        nativeAudioActive = true;
        lastNativeStreamUrl = "";
        lastNativeStreamStartElapsedMs = SystemClock.elapsedRealtime();
        pendingInitialSeekMs = 0L;
        currentPositionSec = 0.0;
        currentDurationSec = target.durationSec > 0 ? target.durationSec : 0.0;
        isPlaying = true;
        nativeSnapshotPlaying = true;
        nativeSnapshotBuffering = true;
        nativeSnapshotPosSec = 0.0;
        nativeSnapshotDurSec = currentDurationSec;
        nativeSnapshotSpeed = (float) (currentPlaybackRate > 0 ? currentPlaybackRate : 1.0);
        acquireWakeLock();
        updateMetadata(target.title, target.artist, target.album, target.coverUrl, currentDurationSec, target.id);
        ensureForegroundNotification();
        playbackStateForceNext = true;
        updatePlaybackState(true, 0.0, currentDurationSec, currentPlaybackRate);
        emitNativeState("trackChanged", null);

        queueResolverExecutor.execute(() -> {
            YouTubeDirectPlugin.ServiceAudioResolution res = YouTubeDirectPlugin.resolveQueueAudioForService(
                appCtx,
                target.id,
                target.pageUrl,
                target.source,
                target.title,
                target.artist,
                false
            );
            mainHandler.post(() -> {
                if (nativeQueueResolveSeq.get() != resolveSeq || isStaticStreamEpochStale(streamEpoch)) {
                    return;
                }
                if (res != null && isPlayableDirectQueueUrl(res.url)) {
                    double resolvedDur = res.durationSec > 0 ? res.durationSec : target.durationSec;
                    NativeQueueEntry updated = new NativeQueueEntry(
                        target.id,
                        res.url,
                        target.pageUrl,
                        target.source,
                        target.title,
                        target.artist,
                        target.album,
                        target.coverUrl,
                        resolvedDur
                    );
                    updateQueueEntryUrlLocked(target.id, res.url, resolvedDur);
                    playNativeQueueEntryOnMainThread(updated);
                    emitNativeState("trackChanged", null);
                    return;
                }

                lastFailedResolveTrackId = target.id;
                nativeSnapshotBuffering = false;
                nativeSnapshotPlaying = false;
                isPlaying = false;
                releaseWakeLock();
                playbackStateForceNext = true;
                updatePlaybackState(false, 0.0, currentDurationSec, currentPlaybackRate);
                if (!isAutoAdvance && allowJsFallbackOnFail) {
                    // For explicit user Next/Prev only: delegate once to JS without also emitting error (avoids double-skip).
                    if ("prev".equals(jsFallbackAction)) {
                        JSObject prevData = new JSObject();
                        prevData.put("forcePrev", true);
                        MediaSessionPlugin.sendMediaAction("prev", prevData);
                    } else {
                        MediaSessionPlugin.sendMediaAction("next", null);
                    }
                    return;
                }
                emitNativeState("error", null);
            });
        });
    }

    private boolean isPlayableDirectQueueUrl(final String url) {
        if (url == null || url.trim().isEmpty()) return false;
        String trimmed = url.trim();
        if (trimmed.contains("/api/stream/external")) return false;
        if (isFailedStreamUrl(trimmed)) return false;
        if (trimmed.startsWith("file://")) {
            try {
                String path = android.net.Uri.parse(trimmed).getPath();
                return path != null && new java.io.File(path).exists();
            } catch (Throwable ignored) {
                return false;
            }
        }
        return true;
    }

    private void playNativeQueueEntryOnMainThread(final NativeQueueEntry entry) {
        if (entry == null || !isPlayableDirectQueueUrl(entry.url)) return;
        ensureNativePlayerOnMainThread(lastNativeAuthToken, entry.url);
        cancelCrossfadeOnMainThread();
        resetOutroCounters();
        if (nativeDeckDsp != null) {
            nativeDeckDsp.resetTrackStats();
        }
        updateMetadata(entry.title, entry.artist, entry.album, entry.coverUrl, entry.durationSec, entry.id);
        nativeAudioActive = true;
        lastNativeStreamUrl = entry.url;
        lastNativeStreamStartElapsedMs = SystemClock.elapsedRealtime();
        lastAutoErrorRecoveryTrackId = "";
        lastFailedResolveTrackId = "";
        lastErrorTrackId = "";
        lastErrorResumeMs = 0L;
        pendingInitialSeekMs = 0L;
        lastKnownGoodTrackId = entry.id != null ? entry.id : "";
        lastKnownGoodPositionMs = 0L;
        currentPositionSec = 0.0;
        authoritativeDurationSec = (entry.durationSec > 30.0 && Math.abs(entry.durationSec - 210.0) > 1.0)
            ? entry.durationSec
            : 0.0;
        if (entry.durationSec > 0) {
            currentDurationSec = entry.durationSec;
        }
        isPlaying = true;
        nativeSnapshotPlaying = true;
        nativeSnapshotBuffering = true;
        nativeSnapshotPosSec = 0.0;
        nativeSnapshotDurSec = currentDurationSec;
        nativeSnapshotSpeed = (float) (currentPlaybackRate > 0 ? currentPlaybackRate : 1.0);
        acquireWakeLock();
        ensureForegroundNotification();
        if (nativePlayer != null) {
            isSwitchingNativeTrack = true;
            try {
                nativePlayer.clearMediaItems();
                nativePlayer.setAudioAttributes(buildMediaAudioAttributes(), true);
                nativePlayer.setVolume(currentNativeVolume);
                nativePlayer.setRepeatMode("one".equals(nativeRepeatMode) ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
                nativePlayer.setPlaybackParameters(new PlaybackParameters((float) (currentPlaybackRate > 0 ? currentPlaybackRate : 1.0)));
                nativePlayer.setMediaItem(buildMediaItemForStream(entry.url));
                nativePlayer.setPlayWhenReady(true);
                nativePlayer.prepare();
                nativePlayer.play();
            } catch (Throwable ignored) {
            } finally {
                isSwitchingNativeTrack = false;
            }
        }
        boolean postReady = nativePlayer != null && (nativePlayer.isPlaying() || nativePlayer.getPlaybackState() == Player.STATE_READY);
        nativeSnapshotBuffering = !postReady;
        playbackStateForceNext = true;
        mainHandler.removeCallbacks(nativeProgressTicker);
        mainHandler.postDelayed(nativeProgressTicker, 250L);
        updatePlaybackState(true, 0.0, currentDurationSec, currentPlaybackRate);
        persistLiveSnapshotIfDue(true);
    }

    public void syncNativeQueue(
        final String queueJson,
        final int currentIndex,
        final String activeTrackId,
        final boolean shuffle,
        final String repeatMode,
        final boolean autoMixEnabled,
        final String authToken
    ) {
        final String safeMode = "one".equals(repeatMode) ? "one" : ("all".equals(repeatMode) ? "all" : "off");
        nativeShuffle = shuffle;
        nativeRepeatMode = safeMode;
        nativeAutoMixEnabled = autoMixEnabled;
        if (authToken != null && !authToken.isEmpty()) {
            lastNativeAuthToken = authToken;
        }

        final List<NativeQueueEntry> parsed = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(queueJson != null ? queueJson : "[]");
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                String id = item.optString("id", "");
                String url = item.optString("url", "");
                if (id.isEmpty()) continue;
                if (url.contains("/api/stream/external")) {
                    url = "";
                }
                parsed.add(new NativeQueueEntry(
                    id,
                    url,
                    item.optString("pageUrl", ""),
                    item.optString("source", ""),
                    item.optString("title", "Soundify"),
                    item.optString("artist", ""),
                    item.optString("album", ""),
                    item.optString("coverUrl", ""),
                    item.optDouble("duration", 0.0)
                ));
            }
        } catch (Exception ignored) {}

        mainHandler.post(() -> {
            Map<String, String> existingPlayableUrls = new HashMap<>();
            for (NativeQueueEntry existing : nativeQueue) {
                if (existing != null && existing.id != null && isPlayableDirectQueueUrl(existing.url)) {
                    existingPlayableUrls.put(existing.id, existing.url);
                }
            }
            for (int i = 0; i < parsed.size(); i++) {
                NativeQueueEntry ne = parsed.get(i);
                if (!isPlayableDirectQueueUrl(ne.url)) {
                    String preserved = existingPlayableUrls.get(ne.id);
                    if (preserved != null && !preserved.isEmpty()) {
                        parsed.set(i, new NativeQueueEntry(
                            ne.id,
                            preserved,
                            ne.pageUrl,
                            ne.source,
                            ne.title,
                            ne.artist,
                            ne.album,
                            ne.coverUrl,
                            ne.durationSec
                        ));
                    }
                }
            }
            nativeQueue.clear();
            nativeQueue.addAll(parsed);
            // When ExoPlayer is actively playing a track (e.g. after background auto-advance to Track 4),
            // NEVER let a stale WebView syncQueue (reporting Track 1 / index 0 on screen wake) overwrite
            // nativeQueueIndex back to 0.
            String liveId = (this.currentTrackId != null) ? this.currentTrackId.trim() : "";
            String jsId = (activeTrackId != null) ? activeTrackId.trim() : "";
            int idxByLive = (this.nativeAudioActive && !liveId.isEmpty()) ? findQueueIndexById(liveId) : -1;
            int idxByJs = (!jsId.isEmpty()) ? findQueueIndexById(jsId) : -1;
            if (idxByLive >= 0) {
                nativeQueueIndex = idxByLive;
            } else if (idxByJs >= 0) {
                nativeQueueIndex = idxByJs;
            } else if (currentIndex >= 0 && currentIndex < nativeQueue.size()) {
                nativeQueueIndex = currentIndex;
            } else {
                nativeQueueIndex = nativeQueue.isEmpty() ? -1 : 0;
            }
            if (idxByLive >= 0 && nextDeckTrackId != null && !nextDeckTrackId.isEmpty()
                    && !isQueuedSuccessor(nextDeckTrackId)) {
                cancelCrossfadeOnMainThread();
                pendingNextQueueIndex = -1;
                maybeAutoPrepareNextFromQueueOnMainThread();
            }
            if (nativePlayer != null) {
                nativePlayer.setRepeatMode("one".equals(nativeRepeatMode) ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
            }
        });
    }

    public void setNativeAutoMixEnabled(final boolean enabled) {
        nativeAutoMixEnabled = enabled;
    }

    public void nativeSetRepeatMode(final String mode) {
        nativeRepeatMode = "one".equals(mode) ? "one" : ("all".equals(mode) ? "all" : "off");
        mainHandler.post(() -> {
            if (nativePlayer != null) {
                nativePlayer.setRepeatMode("one".equals(nativeRepeatMode) ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
            }
        });
    }

    public void nativeSeek(final double positionSec) {
        mainHandler.post(() -> {
            if (isCrossfading || pendingCrossfade) {
                cancelCrossfadeOnMainThread();
            }
            crossfadePositionGuardUntilMs = 0L;
            resetOutroCounters();
            double safePos = Math.max(0.0, positionSec);
            long explicitTargetMs = (long) (safePos * 1000.0);
            // Any explicit user seek MUST supersede stale pending initial / error resume seeks
            // so STATE_READY after buffering can never snap the track back to an earlier timestamp.
            pendingInitialSeekMs = 0L;
            lastErrorResumeMs = 0L;
            if (currentTrackId != null && !currentTrackId.isEmpty()) {
                lastKnownGoodTrackId = currentTrackId;
                lastKnownGoodPositionMs = explicitTargetMs;
                lastManualSeekTrackId = currentTrackId;
                lastManualSeekTargetMs = explicitTargetMs;
                lastManualSeekUntilElapsedMs = SystemClock.elapsedRealtime() + 2500L;
            }
            if (nativeAudioActive && nativePlayer != null) {
                long targetMs = (long) (safePos * 1000.0);
                int playbackState = nativePlayer.getPlaybackState();
                boolean seekable = nativePlayer.isCurrentMediaItemSeekable();
                long bufferedMs = Math.max(0L, nativePlayer.getBufferedPosition());

                if (playbackState == Player.STATE_ENDED) {
                    if (seekable || (targetMs == 0L && bufferedMs > 0L)) {
                        nativePlayer.seekTo(targetMs);
                        nativePlayer.prepare();
                        nativePlayer.play();
                    } else if (lastNativeStreamUrl != null && !lastNativeStreamUrl.isEmpty()) {
                        nativeReplayOnMainThread();
                        return;
                    }
                } else if (seekable) {
                    nativePlayer.seekTo(targetMs);
                } else {
                    // For unseekable live/transcoded pipes (e.g. SoundCloud HLS -> FFmpeg Accept-Ranges: none),
                    // seeking beyond buffered memory resets HTTP from byte 0 (0:00). Clamp strictly inside buffer.
                    if (bufferedMs > 1000L) {
                        long clampedMs = Math.min(targetMs, Math.max(0L, bufferedMs - 500L));
                        nativePlayer.seekTo(clampedMs);
                        safePos = clampedMs / 1000.0;
                    } else {
                        safePos = Math.max(0L, nativePlayer.getCurrentPosition()) / 1000.0;
                    }
                }
                currentPositionSec = safePos;
                updatePlaybackState(nativePlayer.isPlaying(), safePos, currentDurationSec, currentPlaybackRate);
                persistLiveSnapshotIfDue(true);
                emitNativeState("state", null);
            } else {
                currentPositionSec = safePos;
                persistLiveSnapshotIfDue(true);
            }
        });
    }

    public void nativeSetVolume(final float volume) {
        mainHandler.post(() -> {
            float safeVol = Math.max(0.0f, Math.min(1.0f, volume));
            currentNativeVolume = safeVol;
            crossfadeTargetVolume = safeVol;
            if (!isCrossfading && nativePlayer != null) {
                nativePlayer.setVolume(safeVol);
            }
        });
    }

    private void loadSavedAudioEffects() {
        try {
            android.content.SharedPreferences prefs = getSharedPreferences("soundify_audio_fx", MODE_PRIVATE);
            boolean eqEnabled = prefs.getBoolean("eq_enabled", false);
            boolean normEnabled = prefs.getBoolean("norm_enabled", false);
            float[] bands = new float[] {
                prefs.getFloat("b0", 0f),
                prefs.getFloat("b1", 0f),
                prefs.getFloat("b2", 0f),
                prefs.getFloat("b3", 0f),
                prefs.getFloat("b4", 0f),
            };
            AutoMixDspProcessor.setGlobalUserAudioEffects(eqEnabled, bands, normEnabled);
        } catch (Throwable ignored) {}
    }

    public void nativeSetAudioEffects(boolean eqEnabled, float[] bandsDb, boolean normEnabled) {
        AutoMixDspProcessor.setGlobalUserAudioEffects(eqEnabled, bandsDb, normEnabled);
        try {
            float[] safe = AutoMixDspProcessor.getGlobalEqBandsDb();
            getSharedPreferences("soundify_audio_fx", MODE_PRIVATE)
                .edit()
                .putBoolean("eq_enabled", eqEnabled)
                .putBoolean("norm_enabled", normEnabled)
                .putFloat("b0", safe[0])
                .putFloat("b1", safe[1])
                .putFloat("b2", safe[2])
                .putFloat("b3", safe[3])
                .putFloat("b4", safe[4])
                .apply();
        } catch (Throwable ignored) {}
    }

    public void nativeSetPlaybackRate(final float rate) {
        mainHandler.post(() -> {
            float safeRate = rate > 0 ? rate : 1.0f;
            currentPlaybackRate = safeRate;
            if (nativePlayer != null) {
                nativePlayer.setPlaybackParameters(new PlaybackParameters(safeRate));
            }
        });
    }

    public void stopForegroundService() {
        isPlaying = false;
        releaseWakeLock();
        abandonAudioFocus();
        if (isForeground) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
            isForeground = false;
        }
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(NOTIFICATION_ID);
        }
        stopSelf();
    }
}
