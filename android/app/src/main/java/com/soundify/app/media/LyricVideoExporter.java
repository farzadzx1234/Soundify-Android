package com.soundify.app.media;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffColorFilter;
import android.graphics.RadialGradient;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.media.AudioFormat;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.os.Build;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.text.TextUtils;
import android.view.Surface;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.ArrayList;
import java.util.List;

/**
 * Hardware-accelerated 720x1280 30fps MP4 Lyric Story Exporter.
 * Uses Android MediaCodec (H.264 Canvas Surface + AAC-LC audio segment muxing) with zero native bloat.
 */
public final class LyricVideoExporter {

    public static final int VIDEO_WIDTH = 720;
    public static final int VIDEO_HEIGHT = 1280;
    public static final int VIDEO_FPS = 30;
    private static final int VIDEO_BITRATE = 3_200_000;
    private static final int TARGET_AUDIO_SAMPLE_RATE = 44100;
    private static final int TARGET_AUDIO_CHANNELS = 2;
    private static final int AUDIO_BITRATE = 128_000;
    private static final long CODEC_TIMEOUT_US = 10_000L;

    public static final class StoryLyricLine {
        public final long timeMs;
        public final String text;
        public final String translation;

        public StoryLyricLine(long timeMs, String text, String translation) {
            this.timeMs = Math.max(0L, timeMs);
            this.text = text != null ? text : "";
            this.translation = translation != null ? translation : "";
        }
    }

    public interface ProgressCallback {
        void onProgress(int percent, String stage);
    }

    public static final class ExportParams {
        public Context context;
        public File audioFile;
        public File outputFile;
        public Bitmap coverBitmap;
        public String title;
        public String artist;
        public long startMs;
        public long durationMs;
        public String theme; // "glass" | "vibrant" | "obsidian" | "minimal"
        public List<StoryLyricLine> lines;
        public ProgressCallback callback;
    }

    private LyricVideoExporter() {}

    public static void exportMp4(ExportParams params) throws Exception {
        if (params == null || params.outputFile == null) {
            throw new IllegalArgumentException("Missing output file");
        }
        final long durationMs = Math.max(5_000L, Math.min(35_000L, params.durationMs > 0 ? params.durationMs : 15_000L));
        final long startMs = Math.max(0L, params.startMs);

        if (params.callback != null) params.callback.onProgress(8, "preparing");

        Bitmap blurredBg = buildBlurredBackground(params.coverBitmap, params.theme);
        Bitmap roundedCover = buildSquareCover(params.coverBitmap, 124);

        // Prepare output parent
        File parent = params.outputFile.getParentFile();
        if (parent != null && !parent.exists()) {
            //noinspection ResultOfMethodCallIgnored
            parent.mkdirs();
        }
        if (params.outputFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            params.outputFile.delete();
        }

        // First render video frames + audio in dual-pass or single muxer!
        // Because Canvas Surface timestamps use monotonic frame pts and AAC encoder runs cleanly after/alongside,
        // wait until both tracks are added cleanly before starting MediaMuxer? Wait: MediaMuxer MUST add ALL tracks
        // BEFORE muxer.start()! That means if we configure both encoders first and get BOTH INFO_OUTPUT_FORMAT_CHANGED
        // before feeding frames/samples — OR write video to temp & mux with audio cleanly!
        // Wait: MediaCodec Surface H.264 encoder does NOT emit INFO_OUTPUT_FORMAT_CHANGED until at least 1 frame is drawn,
        // and AAC encoder emits INFO_OUTPUT_FORMAT_CHANGED as soon as an empty input buffer or 1st PCM chunk is fed!
        // Buffer both output formats cleanly BEFORE calling muxer.start(), buffering initial packets cleanly if one format arrives early, OR even simpler:
        // Encode AAC audio track first into a tiny temp .m4a (using MediaMuxer track 0) AND H.264 video into temp .mp4 (track 0),
        // then combine both encoded elementary tracks into final .mp4 using MediaMuxer in ~120ms with ZERO deadlock risk!
        // Actually, that two-step separate encode -> fast MediaExtractor remux eliminates 100% of MediaMuxer interleaving deadlocks across ALL Android vendors!
        File cacheDir = params.outputFile.getParentFile();
        File tempVideoFile = new File(cacheDir, ".tmp_v_" + System.currentTimeMillis() + ".mp4");
        File tempAudioFile = (params.audioFile != null && params.audioFile.exists() && params.audioFile.length() > 512)
            ? new File(cacheDir, ".tmp_a_" + System.currentTimeMillis() + ".m4a")
            : null;

        try {
            if (params.callback != null) params.callback.onProgress(15, "encoding_video");
            encodeVideoOnlyMp4(params, tempVideoFile, blurredBg, roundedCover, startMs, durationMs);

            boolean hasAudio = false;
            if (tempAudioFile != null) {
                if (params.callback != null) params.callback.onProgress(76, "encoding_audio");
                try {
                    hasAudio = encodeAudioSegmentM4a(params.audioFile, tempAudioFile, startMs, durationMs);
                } catch (Throwable audioErr) {
                    hasAudio = false;
                }
            }

            if (params.callback != null) params.callback.onProgress(92, "muxing");
            if (hasAudio && tempAudioFile.exists() && tempAudioFile.length() > 256) {
                remuxVideoAndAudio(tempVideoFile, tempAudioFile, params.outputFile);
            } else {
                remuxVideoAndAudio(tempVideoFile, null, params.outputFile);
            }

            if (params.callback != null) params.callback.onProgress(100, "done");
        } finally {
            if (tempVideoFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tempVideoFile.delete();
            }
            if (tempAudioFile != null && tempAudioFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tempAudioFile.delete();
            }
            if (blurredBg != null && !blurredBg.isRecycled()) {
                blurredBg.recycle();
            }
            if (roundedCover != null && !roundedCover.isRecycled()) {
                roundedCover.recycle();
            }
        }
    }

    private static void encodeVideoOnlyMp4(
        ExportParams params,
        File outFile,
        Bitmap blurredBg,
        Bitmap roundedCover,
        long startMs,
        long durationMs
    ) throws Exception {
        MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, VIDEO_WIDTH, VIDEO_HEIGHT);
        format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        format.setInteger(MediaFormat.KEY_BIT_RATE, VIDEO_BITRATE);
        format.setInteger(MediaFormat.KEY_FRAME_RATE, VIDEO_FPS);
        format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
        try {
            format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline);
            format.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel31);
        } catch (Throwable ignored) {}

        MediaCodec encoder = null;
        Surface inputSurface = null;
        MediaMuxer muxer = null;
        boolean muxerStarted = false;

        try {
            encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
            try {
                encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            } catch (Exception profileFallback) {
                MediaFormat basicFormat = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, VIDEO_WIDTH, VIDEO_HEIGHT);
                basicFormat.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
                basicFormat.setInteger(MediaFormat.KEY_BIT_RATE, VIDEO_BITRATE);
                basicFormat.setInteger(MediaFormat.KEY_FRAME_RATE, VIDEO_FPS);
                basicFormat.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
                encoder.configure(basicFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            }

            inputSurface = encoder.createInputSurface();
            encoder.start();
            muxer = new MediaMuxer(outFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);

            int videoTrackIdx = -1;
            long writtenVideoFrames = 0L;
            final long frameDurationUs = 1_000_000L / VIDEO_FPS;
            final int totalFrames = Math.max(VIDEO_FPS, (int) Math.round((durationMs / 1000.0) * VIDEO_FPS));
            final StoryRenderer renderer = new StoryRenderer(params, blurredBg, roundedCover, startMs, durationMs);
            final MediaCodec.BufferInfo bufferInfo = new MediaCodec.BufferInfo();

            for (int f = 0; f < totalFrames; f++) {
                if (Thread.currentThread().isInterrupted()) {
                    throw new InterruptedException("Video export cancelled");
                }
                double progress = (double) f / Math.max(1, totalFrames - 1);
                long currentSongMs = startMs + Math.round(progress * durationMs);

                Canvas canvas = inputSurface.lockCanvas(null);
                try {
                    renderer.drawFrame(canvas, currentSongMs, progress);
                } finally {
                    inputSurface.unlockCanvasAndPost(canvas);
                }

                // Drain available encoded packets cleanly
                while (true) {
                    int outIdx = encoder.dequeueOutputBuffer(bufferInfo, 2000L);
                    if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER) {
                        break;
                    } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        if (muxerStarted) break;
                        videoTrackIdx = muxer.addTrack(encoder.getOutputFormat());
                        muxer.start();
                        muxerStarted = true;
                    } else if (outIdx >= 0) {
                        ByteBuffer encoded = encoder.getOutputBuffer(outIdx);
                        if (encoded != null && (bufferInfo.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 && bufferInfo.size > 0 && muxerStarted) {
                            encoded.position(bufferInfo.offset);
                            encoded.limit(bufferInfo.offset + bufferInfo.size);
                            MediaCodec.BufferInfo fixed = new MediaCodec.BufferInfo();
                            fixed.set(0, bufferInfo.size, writtenVideoFrames * frameDurationUs, bufferInfo.flags);
                            muxer.writeSampleData(videoTrackIdx, encoded, fixed);
                            writtenVideoFrames++;
                        }
                        encoder.releaseOutputBuffer(outIdx, false);
                    }
                }

                if (params.callback != null && (f % 15 == 0 || f == totalFrames - 1)) {
                    int pct = 15 + (int) Math.round((f * 60.0) / totalFrames);
                    params.callback.onProgress(Math.min(75, pct), "encoding_video");
                }
            }

            encoder.signalEndOfInputStream();
            while (true) {
                int outIdx = encoder.dequeueOutputBuffer(bufferInfo, CODEC_TIMEOUT_US);
                if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER) {
                    break;
                } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    if (!muxerStarted) {
                        videoTrackIdx = muxer.addTrack(encoder.getOutputFormat());
                        muxer.start();
                        muxerStarted = true;
                    }
                } else if (outIdx >= 0) {
                    ByteBuffer encoded = encoder.getOutputBuffer(outIdx);
                    if (encoded != null && (bufferInfo.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 && bufferInfo.size > 0 && muxerStarted) {
                        encoded.position(bufferInfo.offset);
                        encoded.limit(bufferInfo.offset + bufferInfo.size);
                        MediaCodec.BufferInfo fixed = new MediaCodec.BufferInfo();
                        fixed.set(0, bufferInfo.size, writtenVideoFrames * frameDurationUs, bufferInfo.flags);
                        muxer.writeSampleData(videoTrackIdx, encoded, fixed);
                        writtenVideoFrames++;
                    }
                    encoder.releaseOutputBuffer(outIdx, false);
                    if ((bufferInfo.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                        break;
                    }
                }
            }
        } finally {
            if (muxer != null) {
                try {
                    if (muxerStarted) muxer.stop();
                } catch (Throwable ignored) {}
                try {
                    muxer.release();
                } catch (Throwable ignored) {}
            }
            if (encoder != null) {
                try { encoder.stop(); } catch (Throwable ignored) {}
                try { encoder.release(); } catch (Throwable ignored) {}
            }
            if (inputSurface != null) {
                try { inputSurface.release(); } catch (Throwable ignored) {}
            }
        }
    }

    private static boolean encodeAudioSegmentM4a(
        File srcAudio,
        File outM4a,
        long startMs,
        long durationMs
    ) throws Exception {
        MediaExtractor extractor = new MediaExtractor();
        MediaCodec decoder = null;
        MediaCodec encoder = null;
        MediaMuxer muxer = null;
        boolean muxerStarted = false;

        try {
            extractor.setDataSource(srcAudio.getAbsolutePath());
            int audioTrackIdx = -1;
            MediaFormat inputFormat = null;
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat fmt = extractor.getTrackFormat(i);
                String mime = fmt.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/")) {
                    audioTrackIdx = i;
                    inputFormat = fmt;
                    break;
                }
            }
            if (audioTrackIdx < 0 || inputFormat == null) return false;

            extractor.selectTrack(audioTrackIdx);
            final long startUs = startMs * 1000L;
            final long durationUs = durationMs * 1000L;
            final long endUs = startUs + durationUs;
            final long seekTargetUs = Math.max(0L, startUs - 500_000L);
            extractor.seekTo(seekTargetUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            // Fast-skip packets if container seek lands far behind target (common on VBR/unindexed MP3)
            while (extractor.getSampleTime() >= 0 && extractor.getSampleTime() < seekTargetUs) {
                if (!extractor.advance()) break;
            }

            String inMime = inputFormat.getString(MediaFormat.KEY_MIME);
            int inRate = inputFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)
                ? inputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                : 44100;
            int inCh = inputFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)
                ? inputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                : 2;

            decoder = MediaCodec.createDecoderByType(inMime);
            decoder.configure(inputFormat, null, null, 0);
            decoder.start();

            MediaFormat encFmt = MediaFormat.createAudioFormat(
                MediaFormat.MIMETYPE_AUDIO_AAC,
                TARGET_AUDIO_SAMPLE_RATE,
                TARGET_AUDIO_CHANNELS
            );
            encFmt.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
            encFmt.setInteger(MediaFormat.KEY_BIT_RATE, AUDIO_BITRATE);
            encFmt.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384);

            encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC);
            encoder.configure(encFmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            encoder.start();

            muxer = new MediaMuxer(outM4a.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            int muxTrackIdx = -1;

            MediaCodec.BufferInfo decInfo = new MediaCodec.BufferInfo();
            MediaCodec.BufferInfo encInfo = new MediaCodec.BufferInfo();

            boolean extractorDone = false;
            boolean decoderDone = false;
            boolean encoderDone = false;
            boolean isFloatPcm = false;
            int curRate = inRate;
            int curCh = inCh;
            long writtenOutSamples = 0L;
            final long targetOutSamples = (durationMs * TARGET_AUDIO_SAMPLE_RATE) / 1000L;
            final long fadeInSamples = (350L * TARGET_AUDIO_SAMPLE_RATE) / 1000L;
            final long fadeOutSamples = (600L * TARGET_AUDIO_SAMPLE_RATE) / 1000L;

            while (!encoderDone) {
                if (Thread.currentThread().isInterrupted()) {
                    throw new InterruptedException("Audio export cancelled");
                }

                // Feed decoder
                if (!extractorDone && !decoderDone) {
                    int inIdx = decoder.dequeueInputBuffer(CODEC_TIMEOUT_US);
                    if (inIdx >= 0) {
                        ByteBuffer inBuf = decoder.getInputBuffer(inIdx);
                        int sampleSize = inBuf != null ? extractor.readSampleData(inBuf, 0) : -1;
                        long sampleTime = extractor.getSampleTime();
                        if (sampleSize < 0 || sampleTime > endUs + 200_000L) {
                            decoder.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            extractorDone = true;
                        } else {
                            decoder.queueInputBuffer(inIdx, 0, sampleSize, Math.max(0L, sampleTime), 0);
                            extractor.advance();
                        }
                    }
                }

                // Drain decoder -> resample -> feed encoder
                if (!decoderDone) {
                    int decOutIdx = decoder.dequeueOutputBuffer(decInfo, CODEC_TIMEOUT_US);
                    if (decOutIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        MediaFormat fmt = decoder.getOutputFormat();
                        if (fmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                            curRate = Math.max(8000, fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE));
                        }
                        if (fmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                            curCh = Math.max(1, fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT));
                        }
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && fmt.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                            isFloatPcm = fmt.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT;
                        }
                    } else if (decOutIdx >= 0) {
                        ByteBuffer decBuf = decoder.getOutputBuffer(decOutIdx);
                        if (decBuf != null && decInfo.size > 0) {
                            decBuf.position(decInfo.offset);
                            decBuf.limit(decInfo.offset + decInfo.size);

                            long frameCount = isFloatPcm
                                ? (decInfo.size / (4L * curCh))
                                : (decInfo.size / (2L * curCh));
                            long chunkStartUs = decInfo.presentationTimeUs;
                            long chunkEndUs = chunkStartUs + (frameCount * 1_000_000L) / Math.max(1, curRate);

                            if (chunkEndUs >= startUs && chunkStartUs < endUs && writtenOutSamples < targetOutSamples) {
                                short[] stereoIn = extractStereoPcm16(decBuf, decInfo.size, curCh, isFloatPcm);
                                int inFrames = stereoIn.length / 2;
                                // Trim leading frames before startUs if needed
                                int skipInFrames = 0;
                                if (chunkStartUs < startUs) {
                                    long skipUs = startUs - chunkStartUs;
                                    skipInFrames = (int) Math.min(inFrames, (skipUs * curRate) / 1_000_000L);
                                }
                                int usableInFrames = Math.max(0, inFrames - skipInFrames);
                                if (usableInFrames > 0) {
                                    int outFrames = (int) Math.round(usableInFrames * ((double) TARGET_AUDIO_SAMPLE_RATE / curRate));
                                    long remainingAllowed = targetOutSamples - writtenOutSamples;
                                    if (outFrames > remainingAllowed) outFrames = (int) remainingAllowed;
                                    if (outFrames > 0) {
                                        byte[] pcmBytes = new byte[outFrames * 4];
                                        double ratio = (double) curRate / TARGET_AUDIO_SAMPLE_RATE;
                                        for (int i = 0; i < outFrames; i++) {
                                            double srcPos = skipInFrames + i * ratio;
                                            int idx0 = Math.min(inFrames - 1, (int) Math.floor(srcPos));
                                            int idx1 = Math.min(inFrames - 1, idx0 + 1);
                                            double frac = srcPos - idx0;

                                            double l = stereoIn[idx0 * 2] * (1.0 - frac) + stereoIn[idx1 * 2] * frac;
                                            double r = stereoIn[idx0 * 2 + 1] * (1.0 - frac) + stereoIn[idx1 * 2 + 1] * frac;

                                            long globalSample = writtenOutSamples + i;
                                            double env = 1.0;
                                            if (globalSample < fadeInSamples && fadeInSamples > 0) {
                                                env *= (double) globalSample / fadeInSamples;
                                            }
                                            long distFromEnd = targetOutSamples - 1L - globalSample;
                                            if (distFromEnd < fadeOutSamples && fadeOutSamples > 0) {
                                                env *= Math.max(0.0, (double) distFromEnd / fadeOutSamples);
                                            }
                                            short sl = (short) Math.max(-32768, Math.min(32767, Math.round(l * env)));
                                            short sr = (short) Math.max(-32768, Math.min(32767, Math.round(r * env)));
                                            pcmBytes[i * 4] = (byte) (sl & 0xFF);
                                            pcmBytes[i * 4 + 1] = (byte) ((sl >> 8) & 0xFF);
                                            pcmBytes[i * 4 + 2] = (byte) (sr & 0xFF);
                                            pcmBytes[i * 4 + 3] = (byte) ((sr >> 8) & 0xFF);
                                        }
                                        writtenOutSamples = feedEncoderChunks(
                                            encoder,
                                            muxer,
                                            encInfo,
                                            pcmBytes,
                                            writtenOutSamples,
                                            muxTrackIdxHolder(muxerStarted, muxTrackIdx)
                                        );
                                        muxerStarted = sMuxState.started;
                                        muxTrackIdx = sMuxState.trackIdx;
                                    }
                                }
                            }
                        }
                        decoder.releaseOutputBuffer(decOutIdx, false);
                        if ((decInfo.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0 || writtenOutSamples >= targetOutSamples) {
                            decoderDone = true;
                            int eosIdx = encoder.dequeueInputBuffer(CODEC_TIMEOUT_US);
                            if (eosIdx >= 0) {
                                long ptsUs = (writtenOutSamples * 1_000_000L) / TARGET_AUDIO_SAMPLE_RATE;
                                encoder.queueInputBuffer(eosIdx, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            }
                        }
                    }
                }

                // Drain encoder
                while (true) {
                    int encOutIdx = encoder.dequeueOutputBuffer(encInfo, CODEC_TIMEOUT_US);
                    if (encOutIdx == MediaCodec.INFO_TRY_AGAIN_LATER) {
                        break;
                    } else if (encOutIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        if (!muxerStarted) {
                            muxTrackIdx = muxer.addTrack(encoder.getOutputFormat());
                            muxer.start();
                            muxerStarted = true;
                        }
                    } else if (encOutIdx >= 0) {
                        ByteBuffer outBuf = encoder.getOutputBuffer(encOutIdx);
                        if (outBuf != null && (encInfo.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 && encInfo.size > 0 && muxerStarted) {
                            outBuf.position(encInfo.offset);
                            outBuf.limit(encInfo.offset + encInfo.size);
                            muxer.writeSampleData(muxTrackIdx, outBuf, encInfo);
                        }
                        encoder.releaseOutputBuffer(encOutIdx, false);
                        if ((encInfo.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                            encoderDone = true;
                            break;
                        }
                    }
                }

                if (decoderDone && !encoderDone) {
                    int eosIdx = encoder.dequeueInputBuffer(0);
                    if (eosIdx >= 0) {
                        long ptsUs = (writtenOutSamples * 1_000_000L) / TARGET_AUDIO_SAMPLE_RATE;
                        encoder.queueInputBuffer(eosIdx, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                    }
                }
            }
            return muxerStarted && writtenOutSamples > 0;
        } finally {
            try { extractor.release(); } catch (Throwable ignored) {}
            if (decoder != null) {
                try { decoder.stop(); } catch (Throwable ignored) {}
                try { decoder.release(); } catch (Throwable ignored) {}
            }
            if (encoder != null) {
                try { encoder.stop(); } catch (Throwable ignored) {}
                try { encoder.release(); } catch (Throwable ignored) {}
            }
            if (muxer != null) {
                try { if (muxerStarted) muxer.stop(); } catch (Throwable ignored) {}
                try { muxer.release(); } catch (Throwable ignored) {}
            }
        }
    }

    private static final class MuxState {
        boolean started;
        int trackIdx;
    }

    private static final MuxState sMuxState = new MuxState();

    private static MuxState muxTrackIdxHolder(boolean started, int trackIdx) {
        sMuxState.started = started;
        sMuxState.trackIdx = trackIdx;
        return sMuxState;
    }

    private static long feedEncoderChunks(
        MediaCodec encoder,
        MediaMuxer muxer,
        MediaCodec.BufferInfo encInfo,
        byte[] pcmBytes,
        long currentSamples,
        MuxState state
    ) {
        int off = 0;
        while (off < pcmBytes.length) {
            // Drain encoder before blocking on input to prevent buffer starvation
            while (true) {
                int encOutIdx = encoder.dequeueOutputBuffer(encInfo, 0);
                if (encOutIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    if (!state.started) {
                        state.trackIdx = muxer.addTrack(encoder.getOutputFormat());
                        muxer.start();
                        state.started = true;
                    }
                } else if (encOutIdx >= 0) {
                    ByteBuffer outBuf = encoder.getOutputBuffer(encOutIdx);
                    if (outBuf != null && (encInfo.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 && encInfo.size > 0 && state.started) {
                        outBuf.position(encInfo.offset);
                        outBuf.limit(encInfo.offset + encInfo.size);
                        muxer.writeSampleData(state.trackIdx, outBuf, encInfo);
                    }
                    encoder.releaseOutputBuffer(encOutIdx, false);
                } else {
                    break;
                }
            }

            int inIdx = encoder.dequeueInputBuffer(CODEC_TIMEOUT_US);
            if (inIdx < 0) continue;
            ByteBuffer inBuf = encoder.getInputBuffer(inIdx);
            if (inBuf == null) {
                encoder.queueInputBuffer(inIdx, 0, 0, 0, 0);
                break;
            }
            inBuf.clear();
            int maxBytes = Math.min(inBuf.remaining(), pcmBytes.length - off);
            maxBytes -= (maxBytes % 4);
            if (maxBytes <= 0) break;
            inBuf.put(pcmBytes, off, maxBytes);
            long ptsUs = (currentSamples * 1_000_000L) / TARGET_AUDIO_SAMPLE_RATE;
            encoder.queueInputBuffer(inIdx, 0, maxBytes, ptsUs, 0);
            currentSamples += (maxBytes / 4);
            off += maxBytes;
        }
        return currentSamples;
    }

    private static short[] extractStereoPcm16(ByteBuffer buf, int sizeBytes, int channels, boolean isFloat) {
        buf.order(ByteOrder.LITTLE_ENDIAN);
        if (isFloat) {
            FloatBuffer fb = buf.asFloatBuffer();
            int totalFloats = sizeBytes / 4;
            int frames = totalFloats / Math.max(1, channels);
            short[] out = new short[frames * 2];
            for (int i = 0; i < frames; i++) {
                float fl = fb.get(i * channels);
                float fr = channels >= 2 ? fb.get(i * channels + 1) : fl;
                out[i * 2] = (short) Math.max(-32768, Math.min(32767, Math.round(fl * 32767f)));
                out[i * 2 + 1] = (short) Math.max(-32768, Math.min(32767, Math.round(fr * 32767f)));
            }
            return out;
        } else {
            java.nio.ShortBuffer sb = buf.asShortBuffer();
            int totalShorts = sizeBytes / 2;
            int frames = totalShorts / Math.max(1, channels);
            short[] out = new short[frames * 2];
            for (int i = 0; i < frames; i++) {
                short sl = sb.get(i * channels);
                short sr = channels >= 2 ? sb.get(i * channels + 1) : sl;
                out[i * 2] = sl;
                out[i * 2 + 1] = sr;
            }
            return out;
        }
    }

    private static void remuxVideoAndAudio(File videoFile, File audioFile, File outputFile) throws IOException {
        MediaExtractor vExt = new MediaExtractor();
        MediaExtractor aExt = audioFile != null ? new MediaExtractor() : null;
        MediaMuxer muxer = null;
        boolean started = false;
        try {
            vExt.setDataSource(videoFile.getAbsolutePath());
            int vSrcIdx = -1;
            MediaFormat vFmt = null;
            for (int i = 0; i < vExt.getTrackCount(); i++) {
                MediaFormat f = vExt.getTrackFormat(i);
                String m = f.getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith("video/")) {
                    vSrcIdx = i;
                    vFmt = f;
                    break;
                }
            }
            if (vSrcIdx < 0 || vFmt == null) {
                throw new IOException("Encoded video track missing");
            }
            vExt.selectTrack(vSrcIdx);

            int aSrcIdx = -1;
            MediaFormat aFmt = null;
            if (aExt != null) {
                aExt.setDataSource(audioFile.getAbsolutePath());
                for (int i = 0; i < aExt.getTrackCount(); i++) {
                    MediaFormat f = aExt.getTrackFormat(i);
                    String m = f.getString(MediaFormat.KEY_MIME);
                    if (m != null && m.startsWith("audio/")) {
                        aSrcIdx = i;
                        aFmt = f;
                        break;
                    }
                }
                if (aSrcIdx >= 0) aExt.selectTrack(aSrcIdx);
            }

            muxer = new MediaMuxer(outputFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            int vDstIdx = muxer.addTrack(vFmt);
            int aDstIdx = (aFmt != null) ? muxer.addTrack(aFmt) : -1;
            muxer.start();
            started = true;

            ByteBuffer buf = ByteBuffer.allocateDirect(512 * 1024);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();

            while (true) {
                int sampleSize = vExt.readSampleData(buf, 0);
                if (sampleSize < 0) break;
                info.offset = 0;
                info.size = sampleSize;
                info.presentationTimeUs = Math.max(0L, vExt.getSampleTime());
                info.flags = (vExt.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0
                    ? MediaCodec.BUFFER_FLAG_KEY_FRAME
                    : 0;
                muxer.writeSampleData(vDstIdx, buf, info);
                vExt.advance();
            }

            if (aDstIdx >= 0 && aExt != null) {
                long lastAudioPts = -1L;
                while (true) {
                    int sampleSize = aExt.readSampleData(buf, 0);
                    if (sampleSize < 0) break;
                    long pts = Math.max(0L, aExt.getSampleTime());
                    if (pts <= lastAudioPts) pts = lastAudioPts + 1L;
                    lastAudioPts = pts;
                    info.offset = 0;
                    info.size = sampleSize;
                    info.presentationTimeUs = pts;
                    info.flags = 0;
                    muxer.writeSampleData(aDstIdx, buf, info);
                    aExt.advance();
                }
            }
        } finally {
            try { vExt.release(); } catch (Throwable ignored) {}
            if (aExt != null) {
                try { aExt.release(); } catch (Throwable ignored) {}
            }
            if (muxer != null) {
                try { if (started) muxer.stop(); } catch (Throwable ignored) {}
                try { muxer.release(); } catch (Throwable ignored) {}
            }
        }
    }

            // ===================== Story Frame Canvas Renderer (Apple Music Liquid Glass) =====================

    private static final class MeasuredLyricBlock {
        final StaticLayout textLayout;
        final StaticLayout transLayout;
        final float textHeight;
        final float transHeight;
        final float totalBlockHeight;

        MeasuredLyricBlock(StaticLayout textLayout, StaticLayout transLayout) {
            this.textLayout = textLayout;
            this.transLayout = transLayout;
            this.textHeight = textLayout.getHeight();
            this.transHeight = transLayout != null ? transLayout.getHeight() : 0f;
            this.totalBlockHeight = this.textHeight + (this.transHeight > 0f ? (8f + this.transHeight) : 0f);
        }
    }

    private static final class StoryRenderer {
        private final ExportParams params;
        private final Bitmap blurredBg;
        private final Bitmap roundedCover;
        private final Bitmap logoBitmap;
        private final String theme;
        private final long durationMs;
        private final int[] coverAccentRgb;

        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        private final Paint scrimPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint glowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cardShadowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cardPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cardHighlightPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint coverShadowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint logoPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        private final Paint barBgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint barFillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint titlePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint artistPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint lyricPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint transPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint brandPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final Paint wavePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint quotePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final Paint coverBorderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

        private final boolean isLightMinimal;
        private final int primaryTextColor;
        private final int secondaryTextColor;
        private final float cardWidth = VIDEO_WIDTH - 92f;
        private final float innerPadX = 40f;
        private final float lyricAreaWidth = cardWidth - (innerPadX * 2f);
        private final float lyricLineGap = 24f;
        private final RectF cardRect;
        private final List<MeasuredLyricBlock> measuredBlocks = new ArrayList<>();

        StoryRenderer(
            ExportParams params,
            Bitmap blurredBg,
            Bitmap roundedCover,
            long startMs,
            long durationMs
        ) {
            this.params = params;
            this.blurredBg = blurredBg;
            this.roundedCover = roundedCover;
            this.theme = normalizeTheme(params.theme);
            this.durationMs = durationMs;
            this.coverAccentRgb = extractAccentRgb(params.coverBitmap);
            this.isLightMinimal = "minimal".equals(this.theme);

            Typeface iranBold = loadCustomTypeface(params.context, "fonts/IRANYekanX-Bold.ttf");
            Typeface sfArabicBold = loadCustomTypeface(params.context, "public/fonts/sf-arabic/SFArabic-Bold.ttf");
            Typeface baseBold = iranBold != null
                ? iranBold
                : (sfArabicBold != null ? sfArabicBold : Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
            Typeface iranMed = loadCustomTypeface(params.context, "fonts/IRANYekanX-Medium.ttf");
            Typeface bodyFont = iranMed != null ? iranMed : baseBold;

            this.logoBitmap = loadLogoBitmap(
                params.context,
                "public/images/logo-glyph-white.png",
                26
            );

            if (isLightMinimal) {
                primaryTextColor = Color.rgb(18, 20, 26);
                secondaryTextColor = Color.argb(184, 42, 46, 58);
                barBgPaint.setColor(Color.argb(26, 0, 0, 0));
                barFillPaint.setColor(Color.rgb(24, 24, 27));
                logoPaint.setColorFilter(new PorterDuffColorFilter(Color.rgb(22, 24, 31), PorterDuff.Mode.SRC_IN));
            } else {
                primaryTextColor = Color.WHITE;
                secondaryTextColor = Color.argb(192, 236, 239, 248);
                barBgPaint.setColor(Color.argb(46, 255, 255, 255));
                barFillPaint.setColor(Color.argb(235, 255, 255, 255));
                logoPaint.setColorFilter(new PorterDuffColorFilter(Color.argb(235, 255, 255, 255), PorterDuff.Mode.SRC_IN));
            }
            coverShadowPaint.setColor(Color.argb(isLightMinimal ? 40 : 120, 0, 0, 0));
            coverShadowPaint.setShadowLayer(22f, 0f, 10f, Color.argb(isLightMinimal ? 44 : 135, 0, 0, 0));

            coverBorderPaint.setStyle(Paint.Style.STROKE);
            coverBorderPaint.setStrokeWidth(1.4f);
            coverBorderPaint.setColor(isLightMinimal ? Color.argb(24, 0, 0, 0) : Color.argb(56, 255, 255, 255));

            wavePaint.setColor(isLightMinimal
                ? Color.argb(200, coverAccentRgb[0], coverAccentRgb[1], coverAccentRgb[2])
                : Color.argb(200, 255, 255, 255));

            quotePaint.setTypeface(Typeface.create(Typeface.SERIF, Typeface.BOLD));
            quotePaint.setTextSize(48f);
            quotePaint.setTextAlign(Paint.Align.CENTER);
            quotePaint.setColor(isLightMinimal ? Color.argb(22, 18, 20, 26) : Color.argb(22, 255, 255, 255));

            titlePaint.setColor(primaryTextColor);
            titlePaint.setTextSize(28f);
            titlePaint.setTypeface(baseBold);
            titlePaint.setTextAlign(Paint.Align.CENTER);

            artistPaint.setColor(secondaryTextColor);
            artistPaint.setTextSize(21f);
            artistPaint.setTypeface(bodyFont);
            artistPaint.setTextAlign(Paint.Align.CENTER);

            lyricPaint.setTypeface(baseBold);
            lyricPaint.setColor(primaryTextColor);
            lyricPaint.setTextSize(38f);

            transPaint.setTypeface(bodyFont);
            transPaint.setColor(secondaryTextColor);
            transPaint.setTextSize(22f);

            brandPaint.setColor(secondaryTextColor);
            brandPaint.setTextSize(20f);
            brandPaint.setTypeface(baseBold);

            // Pre-measure every selected lyric block cleanly centered with orphan-word balancing
            float totalLyricsHeight = 0f;
            List<StoryLyricLine> lines = params.lines;
            if (lines != null && !lines.isEmpty()) {
                for (int i = 0; i < lines.size(); i++) {
                    StoryLyricLine line = lines.get(i);
                    String balancedMain = balanceOrphanLines(line.text, lyricPaint, lyricAreaWidth);
                    StaticLayout tLayout = buildLayout(balancedMain, lyricPaint, (int) lyricAreaWidth, Layout.Alignment.ALIGN_CENTER);

                    StaticLayout trLayout = null;
                    if (line.translation != null && !line.translation.trim().isEmpty()) {
                        String balancedTrans = balanceOrphanLines(line.translation.trim(), transPaint, lyricAreaWidth);
                        trLayout = buildLayout(balancedTrans, transPaint, (int) lyricAreaWidth, Layout.Alignment.ALIGN_CENTER);
                    }
                    MeasuredLyricBlock blk = new MeasuredLyricBlock(tLayout, trLayout);
                    measuredBlocks.add(blk);
                    totalLyricsHeight += blk.totalBlockHeight;
                    if (i < lines.size() - 1) totalLyricsHeight += lyricLineGap;
                }
            } else {
                totalLyricsHeight = 64f;
            }

            float coverSize = 148f;
            float waveDividerH = 28f;
            float headerBlockHeight = coverSize + 18f + 36f + 28f + waveDividerH;
            float topGap = 44f;
            float midGap = 24f;
            float footerGap = 34f;
            float footerHeight = 76f;
            float bottomPad = 26f;

            float computedCardH = topGap + headerBlockHeight + midGap + totalLyricsHeight + footerGap + footerHeight + bottomPad;
            float maxCardH = VIDEO_HEIGHT - 180f;
            float minCardH = 480f;
            float finalCardH = Math.max(minCardH, Math.min(maxCardH, computedCardH));
            float cardTop = (VIDEO_HEIGHT - finalCardH) / 2f;
            float cardLeft = (VIDEO_WIDTH - cardWidth) / 2f;
            this.cardRect = new RectF(cardLeft, cardTop, cardLeft + cardWidth, cardTop + finalCardH);

            cardShadowPaint.setColor(Color.argb(isLightMinimal ? 34 : 110, 0, 0, 0));
            cardShadowPaint.setShadowLayer(42f, 0f, 18f, Color.argb(isLightMinimal ? 48 : 140, 0, 0, 0));

            cardHighlightPaint.setStyle(Paint.Style.STROKE);
            cardHighlightPaint.setStrokeWidth(2.2f);
            cardHighlightPaint.setShader(new LinearGradient(
                cardRect.left,
                cardRect.top,
                cardRect.left,
                cardRect.bottom,
                isLightMinimal
                    ? new int[]{ Color.argb(210, 255, 255, 255), Color.argb(26, 0, 0, 0) }
                    : new int[]{ Color.argb(88, 255, 255, 255), Color.argb(22, 255, 255, 255) },
                null,
                Shader.TileMode.CLAMP
            ));
        }

        private static String normalizeTheme(String raw) {
            if ("minimal".equals(raw)) return "minimal";
            if ("vibrant".equals(raw) || "sunset".equals(raw)) return "vibrant";
            if ("obsidian".equals(raw) || "midnight".equals(raw)) return "obsidian";
            return "glass";
        }

        void drawFrame(Canvas canvas, long currentSongMs, double progress) {
            // 1. Saturated blurred full-bleed cover canvas
            if (blurredBg != null) {
                canvas.drawBitmap(blurredBg, null, new Rect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT), bgPaint);
            } else {
                canvas.drawColor(Color.rgb(12, 14, 20));
            }

            int ar = coverAccentRgb[0];
            int ag = coverAccentRgb[1];
            int ab = coverAccentRgb[2];

            // 2. Backdrop scrim + subtle drifting ambient light orb derived from cover color
            if (isLightMinimal) {
                scrimPaint.setShader(new LinearGradient(
                    0, 0, 0, VIDEO_HEIGHT,
                    Color.argb(230, 248, 248, 251),
                    Color.argb(242, 238, 240, 246),
                    Shader.TileMode.CLAMP
                ));
            } else if ("obsidian".equals(theme)) {
                scrimPaint.setShader(new LinearGradient(
                    0, 0, 0, VIDEO_HEIGHT,
                    Color.argb(198, 6, 7, 10),
                    Color.argb(242, 4, 4, 6),
                    Shader.TileMode.CLAMP
                ));
            } else if ("vibrant".equals(theme)) {
                scrimPaint.setShader(new LinearGradient(
                    0, 0, 0, VIDEO_HEIGHT,
                    Color.argb(145, Math.max(12, ar / 2), Math.max(12, ag / 2), Math.max(16, ab / 2)),
                    Color.argb(228, 10, 11, 16),
                    Shader.TileMode.CLAMP
                ));
            } else {
                scrimPaint.setShader(new LinearGradient(
                    0, 0, 0, VIDEO_HEIGHT,
                    Color.argb(122, 10, 12, 18),
                    Color.argb(208, 6, 8, 12),
                    Shader.TileMode.CLAMP
                ));
            }
            canvas.drawRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, scrimPaint);

            int ar2 = Math.min(255, ar + 38);
            int ag2 = Math.min(255, Math.round(ag * 0.88f) + 28);
            int ab2 = Math.min(255, ab + 54);
            float orbX = (float) (VIDEO_WIDTH * (0.34 + 0.16 * Math.sin(progress * Math.PI * 2.0)));
            float orbY = (float) (VIDEO_HEIGHT * (0.30 + 0.08 * Math.cos(progress * Math.PI * 2.0)));
            glowPaint.setShader(new RadialGradient(
                orbX,
                orbY,
                520f,
                Color.argb(isLightMinimal ? 34 : ("vibrant".equals(theme) ? 138 : 92), ar, ag, ab),
                Color.TRANSPARENT,
                Shader.TileMode.CLAMP
            ));
            canvas.drawRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, glowPaint);

            float orb2X = (float) (VIDEO_WIDTH * (0.72 - 0.14 * Math.sin(progress * Math.PI * 2.0)));
            float orb2Y = (float) (VIDEO_HEIGHT * (0.68 - 0.06 * Math.cos(progress * Math.PI * 2.0)));
            glowPaint.setShader(new RadialGradient(
                orb2X,
                orb2Y,
                460f,
                Color.argb(isLightMinimal ? 24 : ("vibrant".equals(theme) ? 84 : 54), ar2, ag2, ab2),
                Color.TRANSPARENT,
                Shader.TileMode.CLAMP
            ));
            canvas.drawRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, glowPaint);

            // 3. Tightly-fitted centered Apple Liquid Glass card
            canvas.drawRoundRect(cardRect, 44f, 44f, cardShadowPaint);
            if (isLightMinimal) {
                cardPaint.setShader(new LinearGradient(
                    cardRect.left, cardRect.top, cardRect.left, cardRect.bottom,
                    Color.argb(242, 255, 255, 255),
                    Color.argb(228, 246, 247, 251),
                    Shader.TileMode.CLAMP
                ));
            } else if ("vibrant".equals(theme)) {
                cardPaint.setShader(new LinearGradient(
                    cardRect.left, cardRect.top, cardRect.right, cardRect.bottom,
                    Color.argb(208, Math.max(18, (int) (ar * 0.42)), Math.max(18, (int) (ag * 0.42)), Math.max(24, (int) (ab * 0.42))),
                    Color.argb(224, 14, 15, 20),
                    Shader.TileMode.CLAMP
                ));
            } else if ("obsidian".equals(theme)) {
                cardPaint.setShader(new LinearGradient(
                    cardRect.left, cardRect.top, cardRect.left, cardRect.bottom,
                    Color.argb(228, 16, 17, 22),
                    Color.argb(242, 10, 10, 14),
                    Shader.TileMode.CLAMP
                ));
            } else {
                cardPaint.setShader(new LinearGradient(
                    cardRect.left, cardRect.top, cardRect.left, cardRect.bottom,
                    Color.argb(165, 22, 24, 30),
                    Color.argb(196, 12, 13, 18),
                    Shader.TileMode.CLAMP
                ));
            }
            canvas.drawRoundRect(cardRect, 44f, 44f, cardPaint);
            canvas.drawRoundRect(cardRect, 44f, 44f, cardHighlightPaint);

            // 4. Centered Editorial Header (Cover + Halo + Specular Border + Title + Artist + Sculpted EQ Wave Divider)
            float contentLeft = cardRect.left + innerPadX;
            float centerX = VIDEO_WIDTH / 2f;
            float headerTop = cardRect.top + 44f;
            float coverSize = 148f;
            float coverLeft = centerX - coverSize / 2f;
            glowPaint.setShader(new RadialGradient(
                centerX,
                headerTop + coverSize / 2f,
                coverSize * 0.9f,
                Color.argb(isLightMinimal ? 56 : 108, ar, ag, ab),
                Color.TRANSPARENT,
                Shader.TileMode.CLAMP
            ));
            canvas.drawCircle(centerX, headerTop + coverSize / 2f, coverSize * 0.9f, glowPaint);

            RectF coverRect = new RectF(coverLeft, headerTop, coverLeft + coverSize, headerTop + coverSize);
            canvas.drawRoundRect(coverRect, 26f, 26f, coverShadowPaint);
            if (roundedCover != null) {
                canvas.drawBitmap(roundedCover, null, coverRect, bgPaint);
            } else {
                canvas.drawRoundRect(coverRect, 26f, 26f, barBgPaint);
            }
            canvas.drawRoundRect(coverRect, 26f, 26f, coverBorderPaint);

            float availTitleW = cardWidth - (innerPadX * 2f);
            String titleStr = TextUtils.ellipsize(
                params.title != null ? params.title : "Soundify",
                titlePaint,
                availTitleW,
                TextUtils.TruncateAt.END
            ).toString();
            String artistStr = TextUtils.ellipsize(
                params.artist != null ? params.artist : "",
                artistPaint,
                availTitleW,
                TextUtils.TruncateAt.END
            ).toString();
            float titleY = headerTop + coverSize + 42f;
            float artistY = titleY + 32f;
            canvas.drawText(titleStr, centerX, titleY, titlePaint);
            canvas.drawText(artistStr, centerX, artistY, artistPaint);

            // Sculpted 5-bar EQ divider flanked by soft hairlines
            float waveY = headerTop + coverSize + 96f;
            Paint fadeLinePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
            fadeLinePaint.setStrokeWidth(1.3f);
            int lineClr = isLightMinimal ? Color.argb(46, 18, 20, 26) : Color.argb(62, 255, 255, 255);
            fadeLinePaint.setShader(new LinearGradient(centerX - 160f, waveY, centerX - 32f, waveY, Color.TRANSPARENT, lineClr, Shader.TileMode.CLAMP));
            canvas.drawLine(centerX - 160f, waveY, centerX - 32f, waveY, fadeLinePaint);
            fadeLinePaint.setShader(new LinearGradient(centerX + 32f, waveY, centerX + 160f, waveY, lineClr, Color.TRANSPARENT, Shader.TileMode.CLAMP));
            canvas.drawLine(centerX + 32f, waveY, centerX + 160f, waveY, fadeLinePaint);

            float eqBarW = 3f;
            float eqBarGap = 3.8f;
            float[] baseH = new float[]{ 7f, 13f, 18f, 12f, 8f };
            float eqTotalW = baseH.length * eqBarW + (baseH.length - 1) * eqBarGap;
            float eqStartX = centerX - eqTotalW / 2f;
            for (int b = 0; b < baseH.length; b++) {
                float animScale = (float) (0.72 + 0.36 * Math.abs(Math.sin(progress * Math.PI * 10.0 + b * 1.1)));
                float bh = baseH[b] * animScale;
                float bx = eqStartX + b * (eqBarW + eqBarGap);
                canvas.drawRoundRect(new RectF(bx, waveY - bh / 2f, bx + eqBarW, waveY + bh / 2f), 2f, 2f, wavePaint);
            }

            canvas.drawText("\u275D", centerX, waveY + 40f, quotePaint);

            // 5. Center Karaoke-Focused Lyrics with Crisp 220ms Glow & Center Scale Transition
            float yCursor = headerTop + coverSize + 132f;
            float lyricsMaxY = cardRect.bottom - 108f;
            List<StoryLyricLine> lines = params.lines;
            if (lines != null && !measuredBlocks.isEmpty()) {
                int activeIdx = 0;
                for (int i = 0; i < lines.size(); i++) {
                    if (currentSongMs >= lines.get(i).timeMs) {
                        activeIdx = i;
                    }
                }
                for (int i = 0; i < measuredBlocks.size(); i++) {
                    if (yCursor >= lyricsMaxY) break;
                    MeasuredLyricBlock blk = measuredBlocks.get(i);
                    StoryLyricLine line = lines.get(i);
                    boolean isActive = (i == activeIdx);
                    boolean passed = currentSongMs >= line.timeMs;

                    float activeAlphaFactor;
                    float scaleFactor = 1.0f;
                    if (isActive) {
                        long sinceActive = Math.max(0L, currentSongMs - line.timeMs);
                        float ramp = Math.min(1f, sinceActive / 220f);
                        activeAlphaFactor = 0.65f + 0.35f * ramp;
                        scaleFactor = 1.0f + 0.04f * ramp;
                    } else if (passed) {
                        activeAlphaFactor = 0.65f;
                    } else {
                        activeAlphaFactor = 0.46f;
                    }

                    int textAlpha = Math.max(70, Math.min(255, Math.round(activeAlphaFactor * 255f)));
                    lyricPaint.setColor(primaryTextColor);
                    lyricPaint.setAlpha(textAlpha);
                    if (isActive && !isLightMinimal) {
                        lyricPaint.setShadowLayer(14f, 0f, 0f, Color.argb(90, 255, 255, 255));
                    } else {
                        lyricPaint.clearShadowLayer();
                    }

                    canvas.save();
                    canvas.translate(contentLeft, yCursor);
                    if (scaleFactor > 1.001f) {
                        canvas.scale(scaleFactor, scaleFactor, lyricAreaWidth / 2f, blk.textHeight / 2f);
                    }
                    blk.textLayout.draw(canvas);
                    canvas.restore();
                    yCursor += blk.textHeight;

                    if (blk.transLayout != null && (yCursor + 8f + blk.transHeight) <= lyricsMaxY) {
                        yCursor += 8f;
                        transPaint.setColor(secondaryTextColor);
                        transPaint.setAlpha(isActive ? 225 : 135);
                        canvas.save();
                        canvas.translate(contentLeft, yCursor);
                        blk.transLayout.draw(canvas);
                        canvas.restore();
                        yCursor += blk.transHeight;
                    }
                    yCursor += lyricLineGap;
                }
            }

            // 6. Centered Slim Progress Track + Playhead Dot & Real Soundify Logo Mark
            float barW = cardWidth * 0.72f;
            float barLeft = centerX - barW / 2f;
            float footerBarY = cardRect.bottom - 88f;
            RectF trackBar = new RectF(barLeft, footerBarY, barLeft + barW, footerBarY + 3.5f);
            canvas.drawRoundRect(trackBar, 2f, 2f, barBgPaint);
            float fillRight = barLeft + (float) Math.max(0.02, Math.min(1.0, progress)) * barW;
            canvas.drawRoundRect(new RectF(barLeft, footerBarY, fillRight, footerBarY + 3.5f), 2f, 2f, barFillPaint);
            canvas.drawCircle(fillRight, footerBarY + 1.75f, 4.4f, barFillPaint);

            float brandTop = cardRect.bottom - 58f;
            float wordW = brandPaint.measureText("Soundify");
            float logoW = logoBitmap != null ? logoBitmap.getWidth() : 0f;
            float logoH = logoBitmap != null ? logoBitmap.getHeight() : 26f;
            float logoGap = logoBitmap != null ? 10f : 0f;
            float brandStartX = centerX - (logoW + logoGap + wordW) / 2f;
            if (logoBitmap != null) {
                canvas.drawBitmap(logoBitmap, brandStartX, brandTop, logoPaint);
            }
            Paint.FontMetrics bfm = brandPaint.getFontMetrics();
            float brandBaselineY = brandTop + (logoH / 2f) - ((bfm.ascent + bfm.descent) / 2f);
            brandPaint.setColor(isLightMinimal ? Color.rgb(22, 24, 31) : Color.argb(228, 245, 247, 252));
            canvas.drawText("Soundify", brandStartX + logoW + logoGap, brandBaselineY, brandPaint);
        }

        private static Typeface loadCustomTypeface(Context ctx, String assetPath) {
            if (ctx == null) return null;
            try {
                return Typeface.createFromAsset(ctx.getAssets(), assetPath);
            } catch (Throwable ignored) {
                return null;
            }
        }

        private static Bitmap loadLogoBitmap(Context ctx, String assetPath, int sizePx) {
            if (ctx == null) return null;
            try (InputStream is = ctx.getAssets().open(assetPath)) {
                Bitmap raw = BitmapFactory.decodeStream(is);
                if (raw == null) return null;
                Bitmap scaled = Bitmap.createScaledBitmap(raw, sizePx, sizePx, true);
                if (scaled != raw) raw.recycle();
                return scaled;
            } catch (Throwable ignored) {
                return null;
            }
        }

        private static int[] extractAccentRgb(Bitmap bmp) {
            if (bmp == null || bmp.isRecycled()) return new int[]{ 120, 128, 160 };
            try {
                Bitmap tiny = Bitmap.createScaledBitmap(bmp, 12, 12, true);
                long rSum = 0, gSum = 0, bSum = 0, weightSum = 0;
                for (int y = 0; y < tiny.getHeight(); y++) {
                    for (int x = 0; x < tiny.getWidth(); x++) {
                        int c = tiny.getPixel(x, y);
                        int r = Color.red(c);
                        int g = Color.green(c);
                        int b = Color.blue(c);
                        int maxC = Math.max(r, Math.max(g, b));
                        int minC = Math.min(r, Math.min(g, b));
                        int chroma = maxC - minC;
                        long w = 1L + chroma * 3L;
                        rSum += r * w;
                        gSum += g * w;
                        bSum += b * w;
                        weightSum += w;
                    }
                }
                if (tiny != bmp) tiny.recycle();
                if (weightSum <= 0) return new int[]{ 120, 128, 160 };
                return new int[]{
                    (int) Math.max(40, Math.min(245, rSum / weightSum)),
                    (int) Math.max(40, Math.min(245, gSum / weightSum)),
                    (int) Math.max(40, Math.min(245, bSum / weightSum))
                };
            } catch (Throwable ignored) {
                return new int[]{ 120, 128, 160 };
            }
        }

        private static String balanceOrphanLines(String rawText, TextPaint paint, float maxWidth) {
            if (rawText == null) return "";
            String[] words = rawText.trim().split("\\s+");
            if (words.length <= 2) return rawText.trim();

            List<List<String>> lines = new ArrayList<>();
            List<String> current = new ArrayList<>();
            current.add(words[0]);
            for (int i = 1; i < words.length; i++) {
                StringBuilder cand = new StringBuilder();
                for (String w : current) {
                    cand.append(w).append(' ');
                }
                cand.append(words[i]);
                if (paint.measureText(cand.toString()) <= maxWidth) {
                    current.add(words[i]);
                } else {
                    lines.add(current);
                    current = new ArrayList<>();
                    current.add(words[i]);
                }
            }
            lines.add(current);

            if (lines.size() >= 2) {
                int lastIdx = lines.size() - 1;
                List<String> lastLine = lines.get(lastIdx);
                List<String> prevLine = lines.get(lastIdx - 1);
                if (lastLine.size() == 1 && prevLine.size() >= 3) {
                    String moved = prevLine.get(prevLine.size() - 1);
                    String balancedLast = moved + " " + lastLine.get(0);
                    if (paint.measureText(balancedLast) <= maxWidth) {
                        prevLine.remove(prevLine.size() - 1);
                        lastLine.add(0, moved);
                    }
                }
            }

            StringBuilder out = new StringBuilder();
            for (int i = 0; i < lines.size(); i++) {
                if (i > 0) out.append('\n');
                List<String> row = lines.get(i);
                for (int j = 0; j < row.size(); j++) {
                    if (j > 0) out.append(' ');
                    out.append(row.get(j));
                }
            }
            return out.toString();
        }

        private StaticLayout buildLayout(String text, TextPaint paint, int width, Layout.Alignment align) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                return StaticLayout.Builder.obtain(text, 0, text.length(), paint, Math.max(64, width))
                    .setAlignment(align)
                    .setLineSpacing(4f, 1.18f)
                    .setIncludePad(false)
                    .build();
            }
            //noinspection deprecation
            return new StaticLayout(text, paint, Math.max(64, width), align, 1.18f, 4f, false);
        }

        private static boolean containsRtl(String text) {
            if (text == null) return false;
            for (int i = 0; i < text.length(); i++) {
                char c = text.charAt(i);
                if (c >= 0x0600 && c <= 0x06FF) return true;
            }
            return false;
        }
    }

    private static Bitmap buildSquareCover(Bitmap src, int sizePx) {
        if (src == null || src.isRecycled()) return null;
        int dim = Math.min(src.getWidth(), src.getHeight());
        if (dim <= 0) return null;
        int x = (src.getWidth() - dim) / 2;
        int y = (src.getHeight() - dim) / 2;
        Bitmap cropped = Bitmap.createBitmap(src, x, y, dim, dim);
        Bitmap scaled = Bitmap.createScaledBitmap(cropped, sizePx, sizePx, true);
        if (cropped != src && cropped != scaled) cropped.recycle();

        Bitmap out = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(out);
        Path clip = new Path();
        clip.addRoundRect(new RectF(0, 0, sizePx, sizePx), 22f, 22f, Path.Direction.CW);
        c.clipPath(clip);
        c.drawBitmap(scaled, 0f, 0f, new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG));
        if (scaled != src) scaled.recycle();
        return out;
    }

    private static Bitmap buildBlurredBackground(Bitmap src, String theme) {
        if (src == null || src.isRecycled()) return null;
        // Fast downscale -> box-blur -> smooth upscale (clean hardware-independent blur)
        Bitmap tiny = Bitmap.createScaledBitmap(src, 48, 84, true);
        Bitmap blurredTiny = boxBlurBitmap(tiny, 4);
        if (tiny != src && tiny != blurredTiny) tiny.recycle();
        Bitmap full = Bitmap.createScaledBitmap(blurredTiny, VIDEO_WIDTH, VIDEO_HEIGHT, true);
        if (blurredTiny != full) blurredTiny.recycle();
        return full;
    }

    private static Bitmap boxBlurBitmap(Bitmap src, int radius) {
        int w = src.getWidth();
        int h = src.getHeight();
        int[] pix = new int[w * h];
        src.getPixels(pix, 0, w, 0, 0, w, h);
        int[] tmp = new int[w * h];
        for (int pass = 0; pass < 2; pass++) {
            for (int y = 0; y < h; y++) {
                for (int x = 0; x < w; x++) {
                    int rSum = 0, gSum = 0, bSum = 0, cnt = 0;
                    for (int dx = -radius; dx <= radius; dx++) {
                        int nx = Math.max(0, Math.min(w - 1, x + dx));
                        int c = pix[y * w + nx];
                        rSum += Color.red(c);
                        gSum += Color.green(c);
                        bSum += Color.blue(c);
                        cnt++;
                    }
                    tmp[y * w + x] = Color.rgb(rSum / cnt, gSum / cnt, bSum / cnt);
                }
            }
            for (int x = 0; x < w; x++) {
                for (int y = 0; y < h; y++) {
                    int rSum = 0, gSum = 0, bSum = 0, cnt = 0;
                    for (int dy = -radius; dy <= radius; dy++) {
                        int ny = Math.max(0, Math.min(h - 1, y + dy));
                        int c = tmp[ny * w + x];
                        rSum += Color.red(c);
                        gSum += Color.green(c);
                        bSum += Color.blue(c);
                        cnt++;
                    }
                    pix[y * w + x] = Color.rgb(rSum / cnt, gSum / cnt, bSum / cnt);
                }
            }
        }
        Bitmap out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        out.setPixels(pix, 0, w, 0, 0, w, h);
        return out;
    }
}
