package com.soundify.app.media;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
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

    public static final int VIDEO_WIDTH = 1080;
    public static final int VIDEO_HEIGHT = 1920;
    public static final int VIDEO_FPS = 30;
    private static final int VIDEO_BITRATE = 8_500_000;
    private static final int TARGET_AUDIO_SAMPLE_RATE = 44100;
    private static final int TARGET_AUDIO_CHANNELS = 2;
    private static final int AUDIO_BITRATE = 192_000;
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
        final long durationMs = Math.max(5_000L, Math.min(45_000L, params.durationMs > 0 ? params.durationMs : 15_000L));
        final long startMs = Math.max(0L, params.startMs);

        if (params.callback != null) params.callback.onProgress(8, "preparing");

        Bitmap blurredBg = buildBlurredBackground(params.coverBitmap, params.theme);
        Bitmap roundedCover = buildSquareCover(params.coverBitmap, 320);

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
            format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileHigh);
            format.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel41);
        } catch (Throwable ignored) {}

        MediaCodec encoder = null;
        Surface inputSurface = null;
        MediaMuxer muxer = null;
        boolean muxerStarted = false;

        try {
            encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
            try {
                encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            } catch (Exception highProfileFallback) {
                try {
                    MediaFormat mainFormat = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, VIDEO_WIDTH, VIDEO_HEIGHT);
                    mainFormat.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
                    mainFormat.setInteger(MediaFormat.KEY_BIT_RATE, VIDEO_BITRATE);
                    mainFormat.setInteger(MediaFormat.KEY_FRAME_RATE, VIDEO_FPS);
                    mainFormat.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
                    mainFormat.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileMain);
                    mainFormat.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel4);
                    encoder.configure(mainFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                } catch (Exception basicFallback) {
                    MediaFormat basicFormat = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, VIDEO_WIDTH, VIDEO_HEIGHT);
                    basicFormat.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
                    basicFormat.setInteger(MediaFormat.KEY_BIT_RATE, VIDEO_BITRATE);
                    basicFormat.setInteger(MediaFormat.KEY_FRAME_RATE, VIDEO_FPS);
                    basicFormat.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
                    encoder.configure(basicFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                }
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
            final long fadeInSamples = (240L * TARGET_AUDIO_SAMPLE_RATE) / 1000L;
            // Short smooth cosine tail fade only in the final 220ms so final lyrics play at full volume
            final long fadeOutSamples = (220L * TARGET_AUDIO_SAMPLE_RATE) / 1000L;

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
                        if (sampleSize < 0 || sampleTime > endUs + 500_000L) {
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
                                                double tIn = (double) globalSample / fadeInSamples;
                                                env *= 0.5 * (1.0 - Math.cos(Math.PI * tIn));
                                            }
                                            long distFromEnd = targetOutSamples - 1L - globalSample;
                                            if (distFromEnd < fadeOutSamples && fadeOutSamples > 0) {
                                                double tOut = Math.max(0.0, (double) distFromEnd / fadeOutSamples);
                                                env *= 0.5 * (1.0 - Math.cos(Math.PI * tOut));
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

        MeasuredLyricBlock(StaticLayout textLayout, StaticLayout transLayout, float transGap) {
            this.textLayout = textLayout;
            this.transLayout = transLayout;
            this.textHeight = textLayout.getHeight();
            this.transHeight = transLayout != null ? transLayout.getHeight() : 0f;
            this.totalBlockHeight = this.textHeight + (this.transHeight > 0f ? (transGap + this.transHeight) : 0f);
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
        private final int[] vibrantPrimaryRgb;
        private final int[] vibrantSecondaryRgb;

        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG | Paint.DITHER_FLAG);
        private final Paint scrimPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
        private final Paint glowPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
        private final Paint cardShadowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cardPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
        private final Paint cardHighlightPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint coverShadowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint logoPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        private final Paint barBgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint barFillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint dividerPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint eqCapsulePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint eqCapsuleBorderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint badgeBgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint badgeTextPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint titlePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint artistPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint lyricPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint transPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint brandPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final Paint wavePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint coverBorderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

        private final boolean isLightMinimal;
        private final int primaryTextColor;
        private final int secondaryTextColor;
        private final float cardWidth = VIDEO_WIDTH - 128f;
        private final float innerPadX = 56f;
        private final float lyricAreaWidth = cardWidth - (innerPadX * 2f);
        private float lyricLineGap = 32f;
        private float transTopGap = 10f;
        private float totalMeasuredLyricsHeight = 0f;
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
            this.vibrantPrimaryRgb = boostRgbToVibrant(this.coverAccentRgb);
            this.vibrantSecondaryRgb = shiftHueRgb(this.vibrantPrimaryRgb, 42f);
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
                32
            );

            if (isLightMinimal) {
                primaryTextColor = Color.rgb(17, 19, 24);
                secondaryTextColor = Color.argb(182, 42, 46, 58);
                barBgPaint.setColor(Color.argb(26, 0, 0, 0));
                barFillPaint.setColor(Color.rgb(17, 19, 24));
                logoPaint.setColorFilter(new PorterDuffColorFilter(Color.rgb(17, 19, 24), PorterDuff.Mode.SRC_IN));
                eqCapsulePaint.setColor(Color.argb(14, 17, 19, 24));
                eqCapsuleBorderPaint.setColor(Color.argb(24, 17, 19, 24));
                badgeBgPaint.setColor(Color.argb(16, 17, 19, 24));
                badgeTextPaint.setColor(Color.argb(175, 17, 19, 24));
            } else {
                primaryTextColor = Color.WHITE;
                secondaryTextColor = Color.argb(198, 238, 240, 248);
                barBgPaint.setColor(Color.argb(52, 255, 255, 255));
                barFillPaint.setColor(Color.argb(245, 255, 255, 255));
                logoPaint.setColorFilter(new PorterDuffColorFilter(Color.argb(242, 255, 255, 255), PorterDuff.Mode.SRC_IN));
                eqCapsulePaint.setColor(Color.argb("glass".equals(this.theme) ? 34 : 26, 255, 255, 255));
                eqCapsuleBorderPaint.setColor(Color.argb("glass".equals(this.theme) ? 64 : 40, 255, 255, 255));
                badgeBgPaint.setColor(Color.argb(28, 255, 255, 255));
                badgeTextPaint.setColor(Color.argb(196, 244, 245, 250));
            }

            eqCapsuleBorderPaint.setStyle(Paint.Style.STROKE);
            eqCapsuleBorderPaint.setStrokeWidth(1.5f);

            badgeTextPaint.setTypeface(baseBold);
            badgeTextPaint.setTextSize(20f);
            badgeTextPaint.setTextAlign(Paint.Align.CENTER);
            badgeTextPaint.setLetterSpacing(0.12f);

            coverShadowPaint.setColor(Color.argb(isLightMinimal ? 36 : 128, 0, 0, 0));
            coverShadowPaint.setShadowLayer(28f, 0f, 12f, Color.argb(isLightMinimal ? 44 : 150, 0, 0, 0));

            coverBorderPaint.setStyle(Paint.Style.STROKE);
            coverBorderPaint.setStrokeWidth(1.8f);
            coverBorderPaint.setColor(isLightMinimal ? Color.argb(24, 0, 0, 0) : Color.argb(72, 255, 255, 255));

            wavePaint.setColor(isLightMinimal
                ? Color.argb(220, vibrantPrimaryRgb[0], vibrantPrimaryRgb[1], vibrantPrimaryRgb[2])
                : Color.argb(230, 255, 255, 255));

            titlePaint.setColor(primaryTextColor);
            titlePaint.setTextSize(38f);
            titlePaint.setTypeface(baseBold);
            titlePaint.setTextAlign(Paint.Align.LEFT);

            artistPaint.setColor(secondaryTextColor);
            artistPaint.setTextSize(26f);
            artistPaint.setTypeface(bodyFont);
            artistPaint.setTextAlign(Paint.Align.LEFT);

            lyricPaint.setTypeface(baseBold);
            lyricPaint.setColor(primaryTextColor);
            lyricPaint.setTextSize(54f);

            transPaint.setTypeface(bodyFont);
            transPaint.setColor(secondaryTextColor);
            transPaint.setTextSize(32f);

            brandPaint.setColor(isLightMinimal ? Color.rgb(17, 19, 24) : Color.argb(236, 246, 248, 252));
            brandPaint.setTextSize(26f);
            brandPaint.setTypeface(baseBold);
            brandPaint.setTextAlign(Paint.Align.LEFT);

            // Pre-measure selected lyric blocks with an adaptive typographic ladder so 1-4 lines keep editorial
            // hero proportions while 5-10 lines (20s/30s clips) fit cleanly without chopping off lines.
            float topGap = 56f;
            float coverSize = 144f;
            float postCoverGap = 36f;
            float postDividerGap = 44f;
            float footerGap = 44f;
            float footerHeight = 114f;
            float maxCardH = VIDEO_HEIGHT - 200f;
            float maxLyricsBudget = maxCardH - (topGap + coverSize + postCoverGap + postDividerGap + footerGap + footerHeight);

            float[] mainSizes = new float[]{ 54f, 46f, 40f, 34f, 30f };
            float[] transSizes = new float[]{ 32f, 28f, 24f, 22f, 20f };
            float[] lineGaps = new float[]{ 32f, 24f, 18f, 14f, 12f };
            float[] transGaps = new float[]{ 10f, 8f, 6f, 5f, 4f };

            float totalLyricsHeight = 0f;
            List<StoryLyricLine> lines = params.lines;
            if (lines != null && !lines.isEmpty()) {
                for (int t = 0; t < mainSizes.length; t++) {
                    measuredBlocks.clear();
                    lyricPaint.setTextSize(mainSizes[t]);
                    transPaint.setTextSize(transSizes[t]);
                    this.lyricLineGap = lineGaps[t];
                    this.transTopGap = transGaps[t];
                    float runningH = 0f;
                    for (int i = 0; i < lines.size(); i++) {
                        StoryLyricLine line = lines.get(i);
                        String balancedMain = balanceOrphanLines(line.text, lyricPaint, lyricAreaWidth);
                        StaticLayout tLayout = buildLayout(balancedMain, lyricPaint, (int) lyricAreaWidth, Layout.Alignment.ALIGN_CENTER);

                        StaticLayout trLayout = null;
                        if (line.translation != null && !line.translation.trim().isEmpty()) {
                            String balancedTrans = balanceOrphanLines(line.translation.trim(), transPaint, lyricAreaWidth);
                            trLayout = buildLayout(balancedTrans, transPaint, (int) lyricAreaWidth, Layout.Alignment.ALIGN_CENTER);
                        }
                        MeasuredLyricBlock blk = new MeasuredLyricBlock(tLayout, trLayout, this.transTopGap);
                        measuredBlocks.add(blk);
                        runningH += blk.totalBlockHeight;
                        if (i < lines.size() - 1) runningH += this.lyricLineGap;
                    }
                    totalLyricsHeight = runningH;
                    if (runningH <= maxLyricsBudget) {
                        break;
                    }
                }
            } else {
                totalLyricsHeight = 84f;
            }
            this.totalMeasuredLyricsHeight = totalLyricsHeight;

            float computedCardH = topGap + coverSize + postCoverGap + postDividerGap + totalLyricsHeight + footerGap + footerHeight;
            float minCardH = 760f;
            float finalCardH = Math.max(minCardH, Math.min(maxCardH, computedCardH));
            float cardTop = (VIDEO_HEIGHT - finalCardH) / 2f;
            float cardLeft = (VIDEO_WIDTH - cardWidth) / 2f;
            this.cardRect = new RectF(cardLeft, cardTop, cardLeft + cardWidth, cardTop + finalCardH);

            cardShadowPaint.setColor(Color.argb(isLightMinimal ? 30 : 120, 0, 0, 0));
            cardShadowPaint.setShadowLayer(64f, 0f, 24f, Color.argb(isLightMinimal ? 42 : 165, 0, 0, 0));

            cardHighlightPaint.setStyle(Paint.Style.STROKE);
            cardHighlightPaint.setStrokeWidth("glass".equals(this.theme) ? 2.6f : 2.0f);
            int[] rimColors;
            if (isLightMinimal) {
                rimColors = new int[]{ Color.argb(235, 255, 255, 255), Color.argb(28, 0, 0, 0) };
            } else if ("glass".equals(this.theme)) {
                rimColors = new int[]{ Color.argb(132, 255, 255, 255), Color.argb(36, 255, 255, 255) };
            } else if ("vibrant".equals(this.theme)) {
                rimColors = new int[]{ Color.argb(88, 255, 255, 255), Color.argb(26, 255, 255, 255) };
            } else {
                rimColors = new int[]{ Color.argb(46, 255, 255, 255), Color.argb(14, 255, 255, 255) };
            }
            cardHighlightPaint.setShader(new LinearGradient(
                cardRect.left,
                cardRect.top,
                cardRect.right,
                cardRect.bottom,
                rimColors,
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
            int ar = vibrantPrimaryRgb[0];
            int ag = vibrantPrimaryRgb[1];
            int ab = vibrantPrimaryRgb[2];
            int ar2 = vibrantSecondaryRgb[0];
            int ag2 = vibrantSecondaryRgb[1];
            int ab2 = vibrantSecondaryRgb[2];

            // 1. Full-bleed Backdrop by Theme (unmistakably distinct per preset)
            if ("obsidian".equals(theme)) {
                scrimPaint.setShader(new LinearGradient(
                    0, 0, 0, VIDEO_HEIGHT,
                    Color.rgb(4, 4, 6),
                    Color.rgb(10, 10, 14),
                    Shader.TileMode.CLAMP
                ));
                canvas.drawRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, scrimPaint);
            } else if ("vibrant".equals(theme)) {
                scrimPaint.setShader(new LinearGradient(
                    0, 0, VIDEO_WIDTH, VIDEO_HEIGHT,
                    new int[]{
                        Color.rgb(Math.max(24, (int) (ar * 0.65)), Math.max(24, (int) (ag * 0.65)), Math.max(32, (int) (ab * 0.65))),
                        Color.rgb(Math.max(16, (int) (ar2 * 0.42)), Math.max(16, (int) (ag2 * 0.42)), Math.max(24, (int) (ab2 * 0.42))),
                        Color.rgb(12, 13, 20)
                    },
                    null,
                    Shader.TileMode.CLAMP
                ));
                canvas.drawRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, scrimPaint);
                if (blurredBg != null) {
                    bgPaint.setAlpha(78);
                    canvas.drawBitmap(blurredBg, null, new Rect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT), bgPaint);
                    bgPaint.setAlpha(255);
                }
            } else if (isLightMinimal) {
                scrimPaint.setShader(new LinearGradient(
                    0, 0, 0, VIDEO_HEIGHT,
                    Color.rgb(243, 244, 248),
                    Color.rgb(230, 232, 240),
                    Shader.TileMode.CLAMP
                ));
                canvas.drawRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, scrimPaint);
            } else {
                // "glass": bright saturated blurred cover backdrop + subtle light scrim so frosted card pops
                if (blurredBg != null) {
                    canvas.drawBitmap(blurredBg, null, new Rect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT), bgPaint);
                } else {
                    canvas.drawColor(Color.rgb(18, 22, 34));
                }
                scrimPaint.setShader(new LinearGradient(
                    0, 0, 0, VIDEO_HEIGHT,
                    Color.argb(72, 8, 10, 16),
                    Color.argb(132, 6, 8, 14),
                    Shader.TileMode.CLAMP
                ));
                canvas.drawRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, scrimPaint);
            }

            // 2. Drifting Ambient Orbs
            float orbX = (float) (VIDEO_WIDTH * (0.32 + 0.16 * Math.sin(progress * Math.PI * 2.0)));
            float orbY = (float) (VIDEO_HEIGHT * (0.28 + 0.08 * Math.cos(progress * Math.PI * 2.0)));
            int orb1Alpha = isLightMinimal ? 32 : ("vibrant".equals(theme) ? 185 : ("obsidian".equals(theme) ? 28 : 112));
            glowPaint.setShader(new RadialGradient(
                orbX, orbY, 760f,
                Color.argb(orb1Alpha, ar, ag, ab),
                Color.TRANSPARENT,
                Shader.TileMode.CLAMP
            ));
            canvas.drawRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, glowPaint);

            if (!"obsidian".equals(theme)) {
                float orb2X = (float) (VIDEO_WIDTH * (0.72 - 0.14 * Math.sin(progress * Math.PI * 2.0)));
                float orb2Y = (float) (VIDEO_HEIGHT * (0.72 - 0.06 * Math.cos(progress * Math.PI * 2.0)));
                int orb2Alpha = isLightMinimal ? 22 : ("vibrant".equals(theme) ? 132 : 76);
                glowPaint.setShader(new RadialGradient(
                    orb2X, orb2Y, 680f,
                    Color.argb(orb2Alpha, ar2, ag2, ab2),
                    Color.TRANSPARENT,
                    Shader.TileMode.CLAMP
                ));
                canvas.drawRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, glowPaint);
            }

            // 3. Tightly-fitted Centered Editorial Card
            canvas.drawRoundRect(cardRect, 56f, 56f, cardShadowPaint);
            if (isLightMinimal) {
                cardPaint.setShader(new LinearGradient(
                    cardRect.left, cardRect.top, cardRect.left, cardRect.bottom,
                    Color.argb(252, 255, 255, 255),
                    Color.argb(246, 248, 249, 252),
                    Shader.TileMode.CLAMP
                ));
            } else if ("vibrant".equals(theme)) {
                cardPaint.setShader(new LinearGradient(
                    cardRect.left, cardRect.top, cardRect.right, cardRect.bottom,
                    Color.argb(226, Math.max(24, (int) (ar * 0.52)), Math.max(24, (int) (ag * 0.52)), Math.max(30, (int) (ab * 0.52))),
                    Color.argb(232, Math.max(16, (int) (ar2 * 0.34)), Math.max(16, (int) (ag2 * 0.34)), Math.max(24, (int) (ab2 * 0.34))),
                    Shader.TileMode.CLAMP
                ));
            } else if ("obsidian".equals(theme)) {
                cardPaint.setShader(new LinearGradient(
                    cardRect.left, cardRect.top, cardRect.left, cardRect.bottom,
                    Color.rgb(18, 19, 24),
                    Color.rgb(10, 11, 14),
                    Shader.TileMode.CLAMP
                ));
            } else {
                // "glass": true translucent frosted glass letting blurred cover shine through
                cardPaint.setShader(new LinearGradient(
                    cardRect.left, cardRect.top, cardRect.left, cardRect.bottom,
                    Color.argb(56, 255, 255, 255),
                    Color.argb(24, 255, 255, 255),
                    Shader.TileMode.CLAMP
                ));
            }
            canvas.drawRoundRect(cardRect, 56f, 56f, cardPaint);
            canvas.drawRoundRect(cardRect, 56f, 56f, cardHighlightPaint);

            // 4. Sleek Horizontal Editorial Header (144x144 Cover + Title/Artist + 5-bar EQ Capsule)
            float contentLeft = cardRect.left + innerPadX;
            float contentRight = cardRect.right - innerPadX;
            float centerX = VIDEO_WIDTH / 2f;
            float headerTop = cardRect.top + 56f;
            float coverSize = 144f;

            glowPaint.setShader(new RadialGradient(
                contentLeft + coverSize / 2f,
                headerTop + coverSize / 2f,
                coverSize * 0.85f,
                Color.argb(isLightMinimal ? 42 : 96, ar, ag, ab),
                Color.TRANSPARENT,
                Shader.TileMode.CLAMP
            ));
            canvas.drawCircle(contentLeft + coverSize / 2f, headerTop + coverSize / 2f, coverSize * 0.85f, glowPaint);

            RectF coverRect = new RectF(contentLeft, headerTop, contentLeft + coverSize, headerTop + coverSize);
            canvas.drawRoundRect(coverRect, 28f, 28f, coverShadowPaint);
            if (roundedCover != null) {
                canvas.drawBitmap(roundedCover, null, coverRect, bgPaint);
            } else {
                canvas.drawRoundRect(coverRect, 28f, 28f, barBgPaint);
            }
            canvas.drawRoundRect(coverRect, 28f, 28f, coverBorderPaint);

            // Far-right EQ wave pill capsule
            float eqPillW = 108f;
            float eqPillH = 56f;
            float eqPillLeft = contentRight - eqPillW;
            float eqPillTop = headerTop + (coverSize - eqPillH) / 2f;
            RectF eqPillRect = new RectF(eqPillLeft, eqPillTop, eqPillLeft + eqPillW, eqPillTop + eqPillH);
            canvas.drawRoundRect(eqPillRect, 28f, 28f, eqCapsulePaint);
            canvas.drawRoundRect(eqPillRect, 28f, 28f, eqCapsuleBorderPaint);

            float eqBarW = 5f;
            float eqBarGap = 6f;
            float[] baseH = new float[]{ 12f, 22f, 32f, 20f, 13f };
            float eqTotalW = baseH.length * eqBarW + (baseH.length - 1) * eqBarGap;
            float eqStartX = eqPillRect.centerX() - eqTotalW / 2f;
            float eqCenterY = eqPillRect.centerY();
            for (int b = 0; b < baseH.length; b++) {
                float animScale = (float) (0.72 + 0.36 * Math.abs(Math.sin(progress * Math.PI * 10.0 + b * 1.1)));
                float bh = Math.max(8f, Math.min(36f, baseH[b] * animScale));
                float bx = eqStartX + b * (eqBarW + eqBarGap);
                canvas.drawRoundRect(new RectF(bx, eqCenterY - bh / 2f, bx + eqBarW, eqCenterY + bh / 2f), 2.5f, 2.5f, wavePaint);
            }

            // Middle Title + Artist vertically centered between Cover & EQ Pill
            float textLeft = contentLeft + coverSize + 28f;
            float availTitleW = Math.max(120f, (eqPillLeft - 24f) - textLeft);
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
            float textCenterY = headerTop + coverSize / 2f;
            canvas.drawText(titleStr, textLeft, textCenterY - 8f, titlePaint);
            canvas.drawText(artistStr, textLeft, textCenterY + 32f, artistPaint);

            // Subtle Gradient Hairline Divider below header
            float dividerY = headerTop + coverSize + 36f;
            dividerPaint.setStrokeWidth(1.5f);
            int divClr = isLightMinimal ? Color.argb(36, 17, 19, 24) : Color.argb(54, 255, 255, 255);
            dividerPaint.setShader(new LinearGradient(
                contentLeft, dividerY, contentRight, dividerY,
                new int[]{ Color.TRANSPARENT, divClr, divClr, Color.TRANSPARENT },
                new float[]{ 0f, 0.16f, 0.84f, 1f },
                Shader.TileMode.CLAMP
            ));
            canvas.drawLine(contentLeft, dividerY, contentRight, dividerY, dividerPaint);

            // 5. Center Karaoke-Focused Lyrics with Crisp 220ms Glow, Scale Lift & Safe Viewport Auto-Scroll
            float lyricsTop = dividerY + 44f;
            float lyricsMaxY = cardRect.bottom - 148f;
            float viewportH = Math.max(120f, lyricsMaxY - lyricsTop);
            List<StoryLyricLine> lines = params.lines;
            if (lines != null && !measuredBlocks.isEmpty()) {
                int activeIdx = 0;
                for (int i = 0; i < lines.size(); i++) {
                    if (currentSongMs >= lines.get(i).timeMs) {
                        activeIdx = i;
                    }
                }

                float scrollY = 0f;
                if (totalMeasuredLyricsHeight > viewportH) {
                    float activeTopY = 0f;
                    for (int i = 0; i < activeIdx && i < measuredBlocks.size(); i++) {
                        activeTopY += measuredBlocks.get(i).totalBlockHeight + lyricLineGap;
                    }
                    float activeH = activeIdx < measuredBlocks.size() ? measuredBlocks.get(activeIdx).totalBlockHeight : 0f;
                    float activeCenterY = activeTopY + activeH * 0.5f;
                    scrollY = Math.max(0f, Math.min(totalMeasuredLyricsHeight - viewportH, activeCenterY - viewportH * 0.45f));
                }

                float yCursor = lyricsTop - scrollY;
                canvas.save();
                canvas.clipRect(contentLeft - 12f, lyricsTop - 8f, contentRight + 12f, lyricsMaxY + 8f);
                for (int i = 0; i < measuredBlocks.size(); i++) {
                    MeasuredLyricBlock blk = measuredBlocks.get(i);
                    float blockBottom = yCursor + blk.totalBlockHeight;
                    if (blockBottom < lyricsTop - 24f) {
                        yCursor += blk.totalBlockHeight + lyricLineGap;
                        continue;
                    }
                    if (yCursor > lyricsMaxY + 24f) {
                        break;
                    }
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
                        activeAlphaFactor = 0.48f;
                    }

                    int textAlpha = Math.max(85, Math.min(255, Math.round(activeAlphaFactor * 255f)));
                    lyricPaint.setColor(primaryTextColor);
                    lyricPaint.setAlpha(textAlpha);
                    if (isActive && !isLightMinimal) {
                        lyricPaint.setShadowLayer(18f, 0f, 0f, Color.argb(95, 255, 255, 255));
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

                    if (blk.transLayout != null) {
                        yCursor += transTopGap;
                        transPaint.setColor(secondaryTextColor);
                        transPaint.setAlpha(isActive ? 235 : 145);
                        canvas.save();
                        canvas.translate(contentLeft, yCursor);
                        blk.transLayout.draw(canvas);
                        canvas.restore();
                        yCursor += blk.transHeight;
                    }
                    yCursor += lyricLineGap;
                }
                canvas.restore();
            }

            // 6. Editorial Footer Row: Full-Width Slim Progress Track + Playhead Dot + Logo Left / LYRICS Badge Right
            float barLeft = contentLeft;
            float barW = lyricAreaWidth;
            float footerBarY = cardRect.bottom - 118f;
            RectF trackBar = new RectF(barLeft, footerBarY, barLeft + barW, footerBarY + 6f);
            canvas.drawRoundRect(trackBar, 3f, 3f, barBgPaint);
            float fillRight = barLeft + (float) Math.max(0.02, Math.min(1.0, progress)) * barW;
            canvas.drawRoundRect(new RectF(barLeft, footerBarY, fillRight, footerBarY + 6f), 3f, 3f, barFillPaint);
            canvas.drawCircle(fillRight, footerBarY + 3f, 8f, barFillPaint);

            float brandTop = cardRect.bottom - 76f;
            float logoW = logoBitmap != null ? logoBitmap.getWidth() : 0f;
            float logoH = logoBitmap != null ? logoBitmap.getHeight() : 32f;
            float logoGap = logoBitmap != null ? 12f : 0f;
            if (logoBitmap != null) {
                canvas.drawBitmap(logoBitmap, contentLeft, brandTop, logoPaint);
            }
            Paint.FontMetrics bfm = brandPaint.getFontMetrics();
            float brandBaselineY = brandTop + (logoH / 2f) - ((bfm.ascent + bfm.descent) / 2f);
            canvas.drawText("Soundify", contentLeft + logoW + logoGap, brandBaselineY, brandPaint);

            float badgeW = 114f;
            float badgeH = 34f;
            float badgeTop = brandTop + (logoH - badgeH) / 2f;
            RectF badgeRect = new RectF(contentRight - badgeW, badgeTop, contentRight, badgeTop + badgeH);
            canvas.drawRoundRect(badgeRect, 17f, 17f, badgeBgPaint);
            Paint.FontMetrics bdgFm = badgeTextPaint.getFontMetrics();
            float bdgBaseY = badgeRect.centerY() - ((bdgFm.ascent + bdgFm.descent) / 2f);
            canvas.drawText("LYRICS", badgeRect.centerX(), bdgBaseY, badgeTextPaint);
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

        private static int[] boostRgbToVibrant(int[] rgb) {
            float[] hsv = new float[3];
            Color.RGBToHSV(rgb[0], rgb[1], rgb[2], hsv);
            if (hsv[1] < 0.72f) hsv[1] = 0.78f;
            if (hsv[2] < 0.58f) hsv[2] = 0.68f;
            if (hsv[2] > 0.82f) hsv[2] = 0.80f;
            int c = Color.HSVToColor(hsv);
            return new int[]{ Color.red(c), Color.green(c), Color.blue(c) };
        }

        private static int[] shiftHueRgb(int[] rgb, float deg) {
            float[] hsv = new float[3];
            Color.RGBToHSV(rgb[0], rgb[1], rgb[2], hsv);
            hsv[0] = (hsv[0] + deg + 360f) % 360f;
            int c = Color.HSVToColor(hsv);
            return new int[]{ Color.red(c), Color.green(c), Color.blue(c) };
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
        float radius = (sizePx * 28f) / 144f;
        clip.addRoundRect(new RectF(0, 0, sizePx, sizePx), radius, radius, Path.Direction.CW);
        c.clipPath(clip);
        c.drawBitmap(scaled, 0f, 0f, new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG));
        if (scaled != src) scaled.recycle();
        return out;
    }

    private static Bitmap buildBlurredBackground(Bitmap src, String theme) {
        if ("obsidian".equals(theme) || src == null || src.isRecycled()) return null;
        // Center-crop source to 9:16 aspect ratio first to prevent vertical stretching
        int sw = src.getWidth();
        int sh = src.getHeight();
        float targetAspect = 9f / 16f;
        float srcAspect = (float) sw / Math.max(1, sh);
        int cw = sw;
        int ch = sh;
        int cx = 0;
        int cy = 0;
        if (srcAspect > targetAspect) {
            cw = Math.max(1, Math.round(sh * targetAspect));
            cx = Math.max(0, (sw - cw) / 2);
        } else if (srcAspect < targetAspect) {
            ch = Math.max(1, Math.round(sw / targetAspect));
            cy = Math.max(0, (sh - ch) / 2);
        }
        Bitmap cropped = Bitmap.createBitmap(src, cx, cy, cw, ch);
        Bitmap tiny = Bitmap.createScaledBitmap(cropped, 144, 256, true);
        if (cropped != src && cropped != tiny) cropped.recycle();

        Bitmap blurredTiny = boxBlurBitmap(tiny, 6);
        if (tiny != src && tiny != blurredTiny) tiny.recycle();

        float sat = "vibrant".equals(theme) ? 1.90f : ("minimal".equals(theme) ? 1.15f : 1.65f);
        Bitmap full = Bitmap.createBitmap(VIDEO_WIDTH, VIDEO_HEIGHT, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(full);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG | Paint.DITHER_FLAG);
        ColorMatrix cm = new ColorMatrix();
        cm.setSaturation(sat);
        p.setColorFilter(new ColorMatrixColorFilter(cm));
        c.drawBitmap(blurredTiny, null, new Rect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT), p);
        if (blurredTiny != full) blurredTiny.recycle();
        return full;
    }

    private static Bitmap boxBlurBitmap(Bitmap src, int radius) {
        int w = src.getWidth();
        int h = src.getHeight();
        int[] pix = new int[w * h];
        src.getPixels(pix, 0, w, 0, 0, w, h);
        int[] tmp = new int[w * h];
        for (int pass = 0; pass < 3; pass++) {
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
