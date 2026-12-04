package com.soundify.app.media;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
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
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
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
        public File audioFile;
        public File outputFile;
        public Bitmap coverBitmap;
        public String title;
        public String artist;
        public long startMs;
        public long durationMs;
        public String theme; // "glass" | "midnight" | "sunset" | "minimal"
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
            extractor.seekTo(Math.max(0L, startUs - 500_000L), MediaExtractor.SEEK_TO_PREVIOUS_SYNC);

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

    // ===================== Story Frame Canvas Renderer =====================

    private static final class StoryRenderer {
        private final ExportParams params;
        private final Bitmap blurredBg;
        private final Bitmap roundedCover;
        private final String theme;
        private final long startMs;
        private final long durationMs;

        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        private final Paint scrimPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cardPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cardStrokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint barBgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint barFillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint wavePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint titlePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint artistPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint lyricPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint transPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint brandPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);

        private final int accentColor;
        private final int primaryTextColor;
        private final int secondaryTextColor;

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
            this.theme = params.theme != null ? params.theme : "glass";
            this.startMs = startMs;
            this.durationMs = durationMs;

            boolean isLightMinimal = "minimal".equals(theme);
            if ("sunset".equals(theme)) {
                accentColor = Color.rgb(255, 138, 92);
                primaryTextColor = Color.WHITE;
                secondaryTextColor = Color.argb(200, 255, 224, 212);
            } else if ("midnight".equals(theme)) {
                accentColor = Color.rgb(129, 140, 248);
                primaryTextColor = Color.WHITE;
                secondaryTextColor = Color.argb(185, 210, 218, 255);
            } else if (isLightMinimal) {
                accentColor = Color.rgb(79, 70, 229);
                primaryTextColor = Color.rgb(22, 24, 30);
                secondaryTextColor = Color.rgb(92, 98, 114);
            } else {
                accentColor = Color.rgb(99, 102, 241);
                primaryTextColor = Color.WHITE;
                secondaryTextColor = Color.argb(195, 232, 236, 255);
            }

            if (isLightMinimal) {
                cardPaint.setColor(Color.argb(232, 252, 252, 254));
                cardStrokePaint.setColor(Color.argb(30, 0, 0, 0));
                barBgPaint.setColor(Color.argb(28, 0, 0, 0));
            } else {
                cardPaint.setColor(Color.argb(145, 16, 18, 26));
                cardStrokePaint.setColor(Color.argb(46, 255, 255, 255));
                barBgPaint.setColor(Color.argb(44, 255, 255, 255));
            }
            cardStrokePaint.setStyle(Paint.Style.STROKE);
            cardStrokePaint.setStrokeWidth(2f);
            barFillPaint.setColor(accentColor);
            wavePaint.setColor(accentColor);

            titlePaint.setColor(primaryTextColor);
            titlePaint.setTextSize(31f);
            titlePaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));

            artistPaint.setColor(secondaryTextColor);
            artistPaint.setTextSize(23f);

            lyricPaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
            lyricPaint.setTextSize(38f);

            transPaint.setTextSize(23f);

            brandPaint.setColor(secondaryTextColor);
            brandPaint.setTextSize(20f);
            brandPaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
        }

        void drawFrame(Canvas canvas, long currentSongMs, double progress) {
            if (blurredBg != null) {
                canvas.drawBitmap(blurredBg, null, new Rect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT), bgPaint);
            } else {
                canvas.drawColor(Color.rgb(16, 18, 28));
            }

            // Theme overlay gradient
            int topColor;
            int botColor;
            if ("minimal".equals(theme)) {
                topColor = Color.argb(180, 240, 242, 247);
                botColor = Color.argb(215, 224, 228, 238);
            } else if ("sunset".equals(theme)) {
                topColor = Color.argb(150, 68, 20, 44);
                botColor = Color.argb(215, 20, 10, 22);
            } else if ("midnight".equals(theme)) {
                topColor = Color.argb(190, 8, 12, 28);
                botColor = Color.argb(235, 6, 8, 16);
            } else {
                topColor = Color.argb(135, 14, 16, 24);
                botColor = Color.argb(210, 8, 10, 16);
            }
            scrimPaint.setShader(new LinearGradient(0, 0, 0, VIDEO_HEIGHT, topColor, botColor, Shader.TileMode.CLAMP));
            canvas.drawRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, scrimPaint);

            // Outer glass story card
            RectF cardRect = new RectF(46f, 150f, VIDEO_WIDTH - 46f, VIDEO_HEIGHT - 165f);
            canvas.drawRoundRect(cardRect, 42f, 42f, cardPaint);
            canvas.drawRoundRect(cardRect, 42f, 42f, cardStrokePaint);

            // Header: cover + title + artist
            float padX = cardRect.left + 36f;
            float headerTop = cardRect.top + 38f;
            if (roundedCover != null) {
                canvas.drawBitmap(roundedCover, padX, headerTop, bgPaint);
            } else {
                RectF ph = new RectF(padX, headerTop, padX + 124f, headerTop + 124f);
                canvas.drawRoundRect(ph, 22f, 22f, barBgPaint);
            }

            float textLeft = padX + 148f;
            float availTitleW = cardRect.right - 36f - textLeft;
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
            canvas.drawText(titleStr, textLeft, headerTop + 48f, titlePaint);
            canvas.drawText(artistStr, textLeft, headerTop + 88f, artistPaint);

            // Animated mini equalizer bars next to artist
            float eqStartX = textLeft;
            float eqBaseY = headerTop + 118f;
            double phase = progress * durationMs / 1000.0;
            for (int b = 0; b < 14; b++) {
                double hNorm = 0.25 + 0.75 * Math.abs(Math.sin(phase * 5.2 + b * 0.75));
                float bh = (float) (6.0 + hNorm * 16.0);
                float bx = eqStartX + b * 10f;
                wavePaint.setAlpha(b <= (int) Math.floor(progress * 14) ? 235 : 95);
                canvas.drawRoundRect(new RectF(bx, eqBaseY - bh, bx + 5f, eqBaseY), 2.5f, 2.5f, wavePaint);
            }

            // Center Lyric Lines stage
            float lyricsTop = headerTop + 178f;
            float lyricsBottom = cardRect.bottom - 110f;
            float lyricsWidth = cardRect.width() - 72f;
            List<StoryLyricLine> lines = params.lines;
            if (lines != null && !lines.isEmpty()) {
                int activeIdx = 0;
                for (int i = 0; i < lines.size(); i++) {
                    if (currentSongMs >= lines.get(i).timeMs) {
                        activeIdx = i;
                    }
                }
                float yCursor = lyricsTop + 28f;
                for (int i = 0; i < lines.size(); i++) {
                    if (yCursor >= lyricsBottom - 36f) break;
                    StoryLyricLine line = lines.get(i);
                    boolean isActive = (i == activeIdx);
                    boolean passed = currentSongMs >= line.timeMs;

                    int baseAlpha = isActive ? 255 : (passed ? 165 : 108);
                    lyricPaint.setColor(primaryTextColor);
                    lyricPaint.setAlpha(baseAlpha);
                    lyricPaint.setTextSize(isActive ? 41f : 36f);

                    boolean rtl = containsRtl(line.text);
                    Layout.Alignment align = rtl ? Layout.Alignment.ALIGN_OPPOSITE : Layout.Alignment.ALIGN_NORMAL;
                    StaticLayout layout = buildLayout(line.text, lyricPaint, (int) lyricsWidth, align);

                    canvas.save();
                    canvas.translate(padX, yCursor);
                    layout.draw(canvas);
                    canvas.restore();
                    yCursor += layout.getHeight() + 8f;

                    if (line.translation != null && !line.translation.trim().isEmpty() && yCursor < lyricsBottom - 20f) {
                        transPaint.setColor(secondaryTextColor);
                        transPaint.setAlpha(isActive ? 235 : 135);
                        boolean tRtl = containsRtl(line.translation);
                        Layout.Alignment tAlign = tRtl ? Layout.Alignment.ALIGN_OPPOSITE : Layout.Alignment.ALIGN_NORMAL;
                        StaticLayout tLayout = buildLayout(line.translation.trim(), transPaint, (int) lyricsWidth, tAlign);
                        canvas.save();
                        canvas.translate(padX, yCursor);
                        tLayout.draw(canvas);
                        canvas.restore();
                        yCursor += tLayout.getHeight() + 18f;
                    } else {
                        yCursor += 20f;
                    }
                }
            }

            // Bottom Progress Bar & Soundify watermark
            float barY = cardRect.bottom - 72f;
            RectF trackBar = new RectF(padX, barY, cardRect.right - 36f, barY + 6f);
            canvas.drawRoundRect(trackBar, 3f, 3f, barBgPaint);
            float fillRight = padX + (float) Math.max(0.02, Math.min(1.0, progress)) * trackBar.width();
            canvas.drawRoundRect(new RectF(padX, barY, fillRight, barY + 6f), 3f, 3f, barFillPaint);

            String stamp = formatMmSs(currentSongMs) + "  •  Soundify";
            canvas.drawText(stamp, padX, cardRect.bottom - 26f, brandPaint);
        }

        private StaticLayout buildLayout(String text, TextPaint paint, int width, Layout.Alignment align) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                return StaticLayout.Builder.obtain(text, 0, text.length(), paint, Math.max(64, width))
                    .setAlignment(align)
                    .setLineSpacing(4f, 1.15f)
                    .setIncludePad(false)
                    .build();
            }
            //noinspection deprecation
            return new StaticLayout(text, paint, Math.max(64, width), align, 1.15f, 4f, false);
        }

        private static boolean containsRtl(String text) {
            if (text == null) return false;
            for (int i = 0; i < text.length(); i++) {
                char c = text.charAt(i);
                if (c >= 0x0600 && c <= 0x06FF) return true;
            }
            return false;
        }

        private static String formatMmSs(long ms) {
            long sec = Math.max(0L, ms / 1000L);
            return String.format(java.util.Locale.US, "%d:%02d", sec / 60L, sec % 60L);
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
