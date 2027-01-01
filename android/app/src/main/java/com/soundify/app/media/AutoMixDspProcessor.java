package com.soundify.app.media;

import androidx.media3.common.C;
import androidx.media3.common.audio.BaseAudioProcessor;

import java.nio.ByteBuffer;

/**
 * Sample-accurate real-time Media3 PCM AudioProcessor providing:
 * 1) 4th-order Linkwitz-Riley (LR4) 3-Band Crossover (Low < 140 Hz, Mid 140 Hz - 2.8 kHz, High > 2.8 kHz).
 * 2) Sample-counter-driven Equal-Power gain automation, Downbeat Sub-Bass Swap (-24 dB <-> 0 dB in 120 ms),
 *    Outgoing Mid-Range Vocal Dip (-3 dB over 0.50 -> 1.0), and Master Soft Limiter (-0.5 dBFS ceiling).
 * 3) Legacy 2-pole Butterworth High-Pass Biquad fallback for ad-hoc transitions.
 * 4) Lightweight sampled multi-band RMS telemetry + bit-exact pass-through when bypassed.
 */
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
public final class AutoMixDspProcessor extends BaseAudioProcessor {

    private static final int MAX_CHANNELS = 8;
    private static final float BUTTERWORTH_Q = 0.70710678f;
    private static final double LOW_CROSSOVER_HZ = 140.0;
    private static final double HIGH_CROSSOVER_HZ = 2800.0;
    private static final double MINUS_24_DB_GAIN = 0.06309573445; // 10^(-24/20)
    private static final double MINUS_3_DB_GAIN = 0.70794578438;  // 10^(-3/20)
    private static final double LIMITER_CEILING = 0.94406087629;  // -0.5 dBFS
    private static final double LIMITER_KNEE_START = 0.86;
    private static final double TARGET_NORM_RMS = 0.22;
    private static final double[] EQ_BAND_FREQS_HZ = new double[] { 60.0, 230.0, 910.0, 3600.0, 12000.0 };
    private static final double EQ_BAND_Q = 0.95;

    // Global user Audio Effects state shared live across primary & crossfade decks
    private static volatile boolean globalEqEnabled = false;
    private static volatile boolean globalLoudnessNormEnabled = false;
    private static final float[] globalEqBandsDb = new float[] { 0f, 0f, 0f, 0f, 0f };
    private static volatile int globalEqVersion = 1;

    public static void setGlobalUserAudioEffects(boolean eqEnabled, float[] bandsDb, boolean loudnessNormEnabled) {
        globalEqEnabled = eqEnabled;
        globalLoudnessNormEnabled = loudnessNormEnabled;
        if (bandsDb != null) {
            for (int i = 0; i < 5; i++) {
                float val = i < bandsDb.length && Float.isFinite(bandsDb[i]) ? bandsDb[i] : 0f;
                globalEqBandsDb[i] = Math.max(-12.0f, Math.min(12.0f, val));
            }
        }
        globalEqVersion++;
    }

    public static boolean isGlobalEqEnabled() {
        return globalEqEnabled;
    }

    public static boolean isGlobalLoudnessNormEnabled() {
        return globalLoudnessNormEnabled;
    }

    public static float[] getGlobalEqBandsDb() {
        return new float[] {
            globalEqBandsDb[0],
            globalEqBandsDb[1],
            globalEqBandsDb[2],
            globalEqBandsDb[3],
            globalEqBandsDb[4],
        };
    }

    // User 5-band Peaking EQ biquad state & cached coefficients
    private final double[][] eq_z1 = new double[5][MAX_CHANNELS];
    private final double[][] eq_z2 = new double[5][MAX_CHANNELS];
    private final double[] eq_b0 = new double[] { 1.0, 1.0, 1.0, 1.0, 1.0 };
    private final double[] eq_b1 = new double[5];
    private final double[] eq_b2 = new double[5];
    private final double[] eq_a1 = new double[5];
    private final double[] eq_a2 = new double[5];
    private final boolean[] eq_bandActive = new boolean[5];
    private int appliedEqVersion = -1;
    private double eqCachedSampleRate = -1.0;
    private boolean anyEqBandActive = false;
    private double smoothedNormGain = 1.0;

    // Legacy HPF biquad state
    private final double[] z1 = new double[MAX_CHANNELS];
    private final double[] z2 = new double[MAX_CHANNELS];

    // Custom Playlist Mix Low-Pass Filter biquad state
    private final double[] lpFx_z1 = new double[MAX_CHANNELS];
    private final double[] lpFx_z2 = new double[MAX_CHANNELS];

    // LR4 3-band crossover biquad states per channel (cascaded 2-pole Butterworth LP/HP stages)
    private final double[] lp140A_z1 = new double[MAX_CHANNELS];
    private final double[] lp140A_z2 = new double[MAX_CHANNELS];
    private final double[] lp140B_z1 = new double[MAX_CHANNELS];
    private final double[] lp140B_z2 = new double[MAX_CHANNELS];
    private final double[] hp140A_z1 = new double[MAX_CHANNELS];
    private final double[] hp140A_z2 = new double[MAX_CHANNELS];
    private final double[] hp140B_z1 = new double[MAX_CHANNELS];
    private final double[] hp140B_z2 = new double[MAX_CHANNELS];

    private final double[] lp2800A_z1 = new double[MAX_CHANNELS];
    private final double[] lp2800A_z2 = new double[MAX_CHANNELS];
    private final double[] lp2800B_z1 = new double[MAX_CHANNELS];
    private final double[] lp2800B_z2 = new double[MAX_CHANNELS];
    private final double[] hp2800A_z1 = new double[MAX_CHANNELS];
    private final double[] hp2800A_z2 = new double[MAX_CHANNELS];
    private final double[] hp2800B_z1 = new double[MAX_CHANNELS];
    private final double[] hp2800B_z2 = new double[MAX_CHANNELS];

    private double bassLp = 0.0;
    private double midLowLp = 0.0;
    private double midHighLp = 0.0;

    private volatile float targetHighPassHz = 0.0f;
    private volatile float targetLowPassHz = 0.0f;
    private volatile float customLowGain = 1.0f;
    private volatile float customMidGain = 1.0f;
    private volatile float customHighGain = 1.0f;
    private volatile boolean customBandEqActive = false;
    private volatile float liveRms = 0.0f;
    private volatile float bodyRms = 0.0f;
    private volatile float bassRms = 0.0f;
    private volatile float bodyBassRms = 0.0f;
    private volatile float vocalMidRms = 0.0f;
    private volatile float bodyVocalRms = 0.0f;
    private volatile int processedBlocks = 0;

    // Sample-accurate AutoMix automation parameters
    private volatile boolean autoMixActive = false;
    private volatile boolean rmsAnalysisActive = true;
    private volatile boolean autoMixOutgoing = false;
    private volatile boolean autoMix3BandEq = true;
    private volatile long autoMixDurationSamples = 0L;
    private volatile long autoMixFrameIndex = 0L;
    private volatile double autoMixBassSwapProgress = 0.50;
    private volatile double autoMixGainCompLinear = 1.0;

    private float smoothedHighPassHz = 0.0f;
    private float hpWet = 0.0f;
    private double lastCoeffHz = -1.0;
    private double b0 = 1.0, b1 = 0.0, b2 = 0.0, a1 = 0.0, a2 = 0.0;

    private float smoothedLowPassHz = 18000.0f;
    private float lpWet = 0.0f;
    private double lastLpCoeffHz = -1.0;
    private double lpFx_b0 = 1.0, lpFx_b1 = 0.0, lpFx_b2 = 0.0, lpFx_a1 = 0.0, lpFx_a2 = 0.0;

    // Cached LR4 biquad coefficients for current sampleRate
    private double lrSampleRate = -1.0;
    private double lp140_b0, lp140_b1, lp140_b2, lp140_a1, lp140_a2;
    private double hp140_b0, hp140_b1, hp140_b2, hp140_a1, hp140_a2;
    private double lp2800_b0, lp2800_b1, lp2800_b2, lp2800_a1, lp2800_a2;
    private double hp2800_b0, hp2800_b1, hp2800_b2, hp2800_a1, hp2800_a2;

    public void setRmsAnalysisActive(boolean active) {
        this.rmsAnalysisActive = active;
    }

    public void setHighPassHz(float hz) {
        if (!Float.isFinite(hz) || hz <= 25.0f) {
            this.targetHighPassHz = 0.0f;
        } else {
            this.targetHighPassHz = Math.min(2600.0f, hz);
        }
    }

    public void setLowPassHz(float hz) {
        if (!Float.isFinite(hz) || hz <= 0.0f || hz >= 17500.0f) {
            this.targetLowPassHz = 0.0f;
        } else {
            this.targetLowPassHz = Math.max(260.0f, Math.min(17000.0f, hz));
        }
    }

    public void setCustomBandGains(float lowGain, float midGain, float highGain) {
        float l = Float.isFinite(lowGain) ? Math.max(0.05f, Math.min(1.6f, lowGain)) : 1.0f;
        float m = Float.isFinite(midGain) ? Math.max(0.05f, Math.min(1.6f, midGain)) : 1.0f;
        float h = Float.isFinite(highGain) ? Math.max(0.05f, Math.min(1.6f, highGain)) : 1.0f;
        this.customLowGain = l;
        this.customMidGain = m;
        this.customHighGain = h;
        this.customBandEqActive = (Math.abs(l - 1.0f) > 0.02f || Math.abs(m - 1.0f) > 0.02f || Math.abs(h - 1.0f) > 0.02f);
    }

    public void clearCustomMixDsp() {
        this.targetLowPassHz = 0.0f;
        this.smoothedLowPassHz = 18000.0f;
        this.lpWet = 0.0f;
        this.customLowGain = 1.0f;
        this.customMidGain = 1.0f;
        this.customHighGain = 1.0f;
        this.customBandEqActive = false;
        this.lastLpCoeffHz = -1.0;
        for (int i = 0; i < MAX_CHANNELS; i++) {
            lpFx_z1[i] = 0.0;
            lpFx_z2[i] = 0.0;
        }
    }

    public void startSampleAccurateAutoMix(
        boolean isOutgoing,
        long durationSamples,
        double bassSwapProgress,
        double gainCompensationDb,
        boolean enable3BandEq
    ) {
        clearLr4State();
        this.autoMixOutgoing = isOutgoing;
        this.autoMixDurationSamples = Math.max(4096L, durationSamples);
        this.autoMixBassSwapProgress = Math.max(0.25, Math.min(0.75, bassSwapProgress));
        double clampedDb = Math.max(-6.0, Math.min(6.0, gainCompensationDb));
        this.autoMixGainCompLinear = isOutgoing ? 1.0 : Math.pow(10.0, clampedDb / 20.0);
        this.autoMix3BandEq = enable3BandEq;
        this.autoMixFrameIndex = 0L;
        this.targetHighPassHz = 0.0f;
        this.hpWet = 0.0f;
        this.autoMixActive = true;
    }

    public void stopSampleAccurateAutoMix() {
        this.autoMixActive = false;
        this.autoMixFrameIndex = 0L;
        clearLr4State();
    }

    public boolean isSampleAccurateAutoMixActive() {
        return autoMixActive;
    }

    public void resetTrackStats() {
        this.targetHighPassHz = 0.0f;
        this.smoothedHighPassHz = 0.0f;
        this.hpWet = 0.0f;
        clearCustomMixDsp();
        this.smoothedNormGain = 1.0;
        this.autoMixActive = false;
        this.autoMixFrameIndex = 0L;
        this.liveRms = 0.0f;
        this.bodyRms = 0.0f;
        this.bassRms = 0.0f;
        this.bodyBassRms = 0.0f;
        this.vocalMidRms = 0.0f;
        this.bodyVocalRms = 0.0f;
        this.processedBlocks = 0;
        this.lastCoeffHz = -1.0;
        clearBiquadState();
        clearLr4State();
    }

    public int getProcessedBlocks() {
        return processedBlocks;
    }

    public float getLiveRms() {
        return liveRms;
    }

    public float getBodyRms() {
        return bodyRms;
    }

    public float getBassRms() {
        return bassRms;
    }

    public float getBodyBassRms() {
        return bodyBassRms;
    }

    public float getVocalMidRms() {
        return vocalMidRms;
    }

    public float getBodyVocalRms() {
        return bodyVocalRms;
    }

    private void clearBiquadState() {
        for (int i = 0; i < MAX_CHANNELS; i++) {
            z1[i] = 0.0;
            z2[i] = 0.0;
        }
        bassLp = 0.0;
        midLowLp = 0.0;
        midHighLp = 0.0;
    }

    private void clearLr4State() {
        for (int i = 0; i < MAX_CHANNELS; i++) {
            lp140A_z1[i] = 0.0;
            lp140A_z2[i] = 0.0;
            lp140B_z1[i] = 0.0;
            lp140B_z2[i] = 0.0;
            hp140A_z1[i] = 0.0;
            hp140A_z2[i] = 0.0;
            hp140B_z1[i] = 0.0;
            hp140B_z2[i] = 0.0;
            lp2800A_z1[i] = 0.0;
            lp2800A_z2[i] = 0.0;
            lp2800B_z1[i] = 0.0;
            lp2800B_z2[i] = 0.0;
            hp2800A_z1[i] = 0.0;
            hp2800A_z2[i] = 0.0;
            hp2800B_z1[i] = 0.0;
            hp2800B_z2[i] = 0.0;
        }
    }

    private void updateLr4Coefficients(double sampleRate) {
        double safeRate = Math.max(8000.0, sampleRate);
        if (Math.abs(safeRate - lrSampleRate) < 1.0) {
            return;
        }
        lrSampleRate = safeRate;

        // 140 Hz Butterworth Low-Pass & High-Pass
        double wLow = 2.0 * Math.PI * Math.min(safeRate * 0.42, LOW_CROSSOVER_HZ) / safeRate;
        double cosLow = Math.cos(wLow);
        double sinLow = Math.sin(wLow);
        double alphaLow = sinLow / (2.0 * BUTTERWORTH_Q);
        double a0Low = 1.0 + alphaLow;
        lp140_b0 = ((1.0 - cosLow) * 0.5) / a0Low;
        lp140_b1 = (1.0 - cosLow) / a0Low;
        lp140_b2 = lp140_b0;
        lp140_a1 = (-2.0 * cosLow) / a0Low;
        lp140_a2 = (1.0 - alphaLow) / a0Low;

        hp140_b0 = ((1.0 + cosLow) * 0.5) / a0Low;
        hp140_b1 = -(1.0 + cosLow) / a0Low;
        hp140_b2 = hp140_b0;
        hp140_a1 = lp140_a1;
        hp140_a2 = lp140_a2;

        // 2800 Hz Butterworth Low-Pass & High-Pass
        double wHigh = 2.0 * Math.PI * Math.min(safeRate * 0.42, HIGH_CROSSOVER_HZ) / safeRate;
        double cosHigh = Math.cos(wHigh);
        double sinHigh = Math.sin(wHigh);
        double alphaHigh = sinHigh / (2.0 * BUTTERWORTH_Q);
        double a0High = 1.0 + alphaHigh;
        lp2800_b0 = ((1.0 - cosHigh) * 0.5) / a0High;
        lp2800_b1 = (1.0 - cosHigh) / a0High;
        lp2800_b2 = lp2800_b0;
        lp2800_a1 = (-2.0 * cosHigh) / a0High;
        lp2800_a2 = (1.0 - alphaHigh) / a0High;

        hp2800_b0 = ((1.0 + cosHigh) * 0.5) / a0High;
        hp2800_b1 = -(1.0 + cosHigh) / a0High;
        hp2800_b2 = hp2800_b0;
        hp2800_a1 = lp2800_a1;
        hp2800_a2 = lp2800_a2;
    }

    private void updateCoefficients(double cutoffHz, double sampleRate) {
        double safeRate = Math.max(8000.0, sampleRate);
        double clampedHz = Math.max(20.0, Math.min(safeRate * 0.42, cutoffHz));
        if (Math.abs(clampedHz - lastCoeffHz) < 0.75) {
            return;
        }
        double omega = 2.0 * Math.PI * clampedHz / safeRate;
        double cosW = Math.cos(omega);
        double sinW = Math.sin(omega);
        double alpha = sinW / (2.0 * BUTTERWORTH_Q);
        double a0 = 1.0 + alpha;

        b0 = ((1.0 + cosW) * 0.5) / a0;
        b1 = (-(1.0 + cosW)) / a0;
        b2 = ((1.0 + cosW) * 0.5) / a0;
        a1 = (-2.0 * cosW) / a0;
        a2 = (1.0 - alpha) / a0;
        lastCoeffHz = clampedHz;
    }

    private void updateLowPassCoefficients(double cutoffHz, double sampleRate) {
        double safeRate = Math.max(8000.0, sampleRate);
        double clampedHz = Math.max(220.0, Math.min(safeRate * 0.44, cutoffHz));
        if (Math.abs(clampedHz - lastLpCoeffHz) < 1.5) {
            return;
        }
        double omega = 2.0 * Math.PI * clampedHz / safeRate;
        double cosW = Math.cos(omega);
        double sinW = Math.sin(omega);
        double alpha = sinW / (2.0 * BUTTERWORTH_Q);
        double a0 = 1.0 + alpha;

        lpFx_b0 = ((1.0 - cosW) * 0.5) / a0;
        lpFx_b1 = (1.0 - cosW) / a0;
        lpFx_b2 = lpFx_b0;
        lpFx_a1 = (-2.0 * cosW) / a0;
        lpFx_a2 = (1.0 - alpha) / a0;
        lastLpCoeffHz = clampedHz;
    }

    private static double smoothstep(double x) {
        double t = Math.max(0.0, Math.min(1.0, x));
        return t * t * (3.0 - 2.0 * t);
    }

    private static double softLimit(double x) {
        double absX = Math.abs(x);
        if (absX <= LIMITER_KNEE_START) {
            return x;
        }
        double excess = absX - LIMITER_KNEE_START;
        double headroom = LIMITER_CEILING - LIMITER_KNEE_START;
        double compressed = LIMITER_KNEE_START + headroom * Math.tanh(excess / headroom);
        return x >= 0.0 ? compressed : -compressed;
    }

    private void clearUserEqState() {
        for (int b = 0; b < 5; b++) {
            for (int c = 0; c < MAX_CHANNELS; c++) {
                eq_z1[b][c] = 0.0;
                eq_z2[b][c] = 0.0;
            }
        }
    }

    private void updateUserEqCoefficients(double sampleRate) {
        int ver = globalEqVersion;
        if (ver == appliedEqVersion && Math.abs(sampleRate - eqCachedSampleRate) < 1.0) {
            return;
        }
        double safeRate = Math.max(8000.0, sampleRate);
        boolean any = false;
        for (int b = 0; b < 5; b++) {
            double db = globalEqBandsDb[b];
            if (Math.abs(db) < 0.05) {
                eq_bandActive[b] = false;
                eq_b0[b] = 1.0;
                eq_b1[b] = 0.0;
                eq_b2[b] = 0.0;
                eq_a1[b] = 0.0;
                eq_a2[b] = 0.0;
                continue;
            }
            any = true;
            eq_bandActive[b] = true;
            double freq = Math.min(safeRate * 0.43, EQ_BAND_FREQS_HZ[b]);
            double aAmp = Math.pow(10.0, db / 40.0);
            double omega = 2.0 * Math.PI * freq / safeRate;
            double sinW = Math.sin(omega);
            double cosW = Math.cos(omega);
            double alpha = sinW / (2.0 * EQ_BAND_Q);
            double a0 = 1.0 + alpha / aAmp;

            eq_b0[b] = (1.0 + alpha * aAmp) / a0;
            eq_b1[b] = (-2.0 * cosW) / a0;
            eq_b2[b] = (1.0 - alpha * aAmp) / a0;
            eq_a1[b] = (-2.0 * cosW) / a0;
            eq_a2[b] = (1.0 - alpha / aAmp) / a0;
        }
        anyEqBandActive = any;
        appliedEqVersion = ver;
        eqCachedSampleRate = safeRate;
    }

    private double processUserEqSample(int channel, double x) {
        double y = x;
        for (int b = 0; b < 5; b++) {
            if (!eq_bandActive[b]) continue;
            double outS = eq_b0[b] * y + eq_z1[b][channel];
            eq_z1[b][channel] = eq_b1[b] * y - eq_a1[b] * outS + eq_z2[b][channel];
            eq_z2[b][channel] = eq_b2[b] * y - eq_a2[b] * outS;
            y = outS;
        }
        return y;
    }

    private double resolveBufferNormGain(boolean normEnabled) {
        if (!normEnabled) {
            smoothedNormGain = 1.0;
            return 1.0;
        }
        if (processedBlocks >= 6 && bodyRms > 0.015f) {
            double desired = Math.max(0.55, Math.min(1.85, TARGET_NORM_RMS / bodyRms));
            smoothedNormGain = smoothedNormGain * 0.94 + desired * 0.06;
        }
        return smoothedNormGain;
    }

    @Override
    protected AudioFormat onConfigure(AudioFormat inputAudioFormat) throws UnhandledAudioFormatException {
        if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT && inputAudioFormat.encoding != C.ENCODING_PCM_FLOAT) {
            return AudioFormat.NOT_SET;
        }
        return inputAudioFormat;
    }

    @Override
    public void queueInput(ByteBuffer inputBuffer) {
        int remaining = inputBuffer.remaining();
        if (remaining <= 0) {
            return;
        }

        boolean isFloat = inputAudioFormat.encoding == C.ENCODING_PCM_FLOAT;
        int channels = Math.max(1, Math.min(MAX_CHANNELS, inputAudioFormat.channelCount));
        int sampleRate = Math.max(8000, inputAudioFormat.sampleRate);
        int defaultBpf = isFloat ? channels * 4 : channels * 2;
        int bytesPerFrame = Math.max(defaultBpf, inputAudioFormat.bytesPerFrame);
        int sampleStrideBytes = isFloat ? 4 : 2;
        int frameCount = remaining / bytesPerFrame;
        int startPos = inputBuffer.position();

        boolean userEqActive = globalEqEnabled;
        boolean normActive = globalLoudnessNormEnabled;
        boolean needRms = rmsAnalysisActive || normActive || autoMixActive || processedBlocks < 24;

        // Audiophile zero-coloration & low-power fast-path when RMS analysis, AutoMix, HPF, EQ, and Norm are all disengaged
        if (!needRms && !autoMixActive && targetHighPassHz <= 25.0f && hpWet <= 0.001f && !normActive) {
            if (!customBandEqActive && targetLowPassHz <= 0.0f && lpWet <= 0.001f) {
                if (userEqActive) {
                    updateUserEqCoefficients(sampleRate);
                }
                if (!userEqActive || !anyEqBandActive) {
                    ByteBuffer out = replaceOutputBuffer(remaining);
                    out.put(inputBuffer);
                    out.flip();
                    return;
                }
            }
        }

        // Sample every 8th frame (~0.08% CPU) for 3-band acoustic RMS (full, bass <= 160Hz, vocal-mid 300-3000Hz)
        if (frameCount > 0 && needRms) {
            double dt = 8.0 / sampleRate;
            double omegaBass = 2.0 * Math.PI * 160.0 * dt;
            double alphaBass = Math.max(0.04, Math.min(0.85, omegaBass / (1.0 + omegaBass)));
            double omegaMidLow = 2.0 * Math.PI * 300.0 * dt;
            double alphaMidLow = Math.max(0.05, Math.min(0.90, omegaMidLow / (1.0 + omegaMidLow)));
            double omegaMidHigh = 2.0 * Math.PI * 3000.0 * dt;
            double alphaMidHigh = Math.max(0.10, Math.min(0.96, omegaMidHigh / (1.0 + omegaMidHigh)));

            double sumSq = 0.0;
            double sumBassSq = 0.0;
            double sumVocalSq = 0.0;
            int counted = 0;
            for (int f = 0; f < frameCount; f += 8) {
                int byteOffset = startPos + f * bytesPerFrame;
                double frameMono = 0.0;
                for (int c = 0; c < channels; c++) {
                    if (isFloat) {
                        double val = inputBuffer.getFloat(byteOffset + c * sampleStrideBytes);
                        if (Double.isFinite(val)) frameMono += val;
                    } else {
                        short s = inputBuffer.getShort(byteOffset + c * sampleStrideBytes);
                        frameMono += s / 32768.0;
                    }
                }
                frameMono /= channels;
                sumSq += frameMono * frameMono;

                bassLp += alphaBass * (frameMono - bassLp);
                sumBassSq += bassLp * bassLp;

                midLowLp += alphaMidLow * (frameMono - midLowLp);
                midHighLp += alphaMidHigh * (frameMono - midHighLp);
                double vocalSample = midHighLp - midLowLp;
                sumVocalSq += vocalSample * vocalSample;

                counted++;
            }
            if (counted > 0) {
                processedBlocks++;
                float blockRms = (float) Math.sqrt(sumSq / counted);
                liveRms = liveRms * 0.65f + blockRms * 0.35f;
                if (blockRms > 0.02f) {
                    if (bodyRms <= 0.001f) {
                        bodyRms = blockRms;
                    } else if (blockRms > bodyRms) {
                        bodyRms = bodyRms * 0.96f + blockRms * 0.04f;
                    } else if (blockRms >= bodyRms * 0.55f) {
                        bodyRms = bodyRms * 0.9992f + blockRms * 0.0008f;
                    }
                }

                float blockBass = (float) Math.sqrt(sumBassSq / counted);
                bassRms = bassRms * 0.65f + blockBass * 0.35f;
                if (blockBass > 0.015f) {
                    if (bodyBassRms <= 0.001f) {
                        bodyBassRms = blockBass;
                    } else if (blockBass > bodyBassRms) {
                        bodyBassRms = bodyBassRms * 0.96f + blockBass * 0.04f;
                    } else if (blockBass >= bodyBassRms * 0.55f) {
                        bodyBassRms = bodyBassRms * 0.9992f + blockBass * 0.0008f;
                    }
                }

                float blockVocal = (float) Math.sqrt(sumVocalSq / counted);
                vocalMidRms = vocalMidRms * 0.65f + blockVocal * 0.35f;
                if (blockVocal > 0.015f) {
                    if (bodyVocalRms <= 0.001f) {
                        bodyVocalRms = blockVocal;
                    } else if (blockVocal > bodyVocalRms) {
                        bodyVocalRms = bodyVocalRms * 0.96f + blockVocal * 0.04f;
                    } else if (blockVocal >= bodyVocalRms * 0.55f) {
                        bodyVocalRms = bodyVocalRms * 0.9992f + blockVocal * 0.0008f;
                    }
                }
            }
        }

        if (userEqActive) {
            updateUserEqCoefficients(sampleRate);
        }
        boolean effectiveEqActive = userEqActive && anyEqBandActive;

        // Stage 4: Sample-Accurate LR4 3-Band Crossover + Equal-Power + Sub-Bass Swap + Mid Vocal Dip + Limiter
        if (autoMixActive && autoMixDurationSamples > 0L) {
            updateLr4Coefficients(sampleRate);
            double normGain = resolveBufferNormGain(normActive);
            ByteBuffer out = replaceOutputBuffer(remaining);
            int limit = startPos + remaining;
            long durSamples = autoMixDurationSamples;
            double swapCenter = autoMixBassSwapProgress;
            double swapHalfSpan = Math.max(0.006, (0.060 * sampleRate) / durSamples); // 120ms S-curve swap
            double swapStart = Math.max(0.0, swapCenter - swapHalfSpan);
            double swapLen = Math.max(1e-5, swapHalfSpan * 2.0);
            boolean eqEnabled = autoMix3BandEq;
            boolean outgoing = autoMixOutgoing;
            double gainComp = autoMixGainCompLinear;

            for (int f = 0; f < frameCount; f++) {
                double p = Math.max(0.0, Math.min(1.0, (double) autoMixFrameIndex / durSamples));
                autoMixFrameIndex++;

                double envGain = outgoing
                    ? Math.cos(Math.PI * 0.5 * p)
                    : Math.sin(Math.PI * 0.5 * p) * gainComp;

                double gLow = 1.0;
                double gMid = 1.0;
                double gHigh = 1.0;

                if (eqEnabled) {
                    double swapT = smoothstep((p - swapStart) / swapLen);
                    if (outgoing) {
                        // Cut Deck A Low from 0 dB to -24 dB cleanly on the midpoint downbeat swap
                        gLow = 1.0 - (1.0 - MINUS_24_DB_GAIN) * swapT;
                        // Carve -3 dB mid vocal pocket for emerging Track B across p = 0.50 -> 1.0
                        double midDipT = Math.max(0.0, Math.min(1.0, (p - 0.50) / 0.50));
                        gMid = 1.0 - (1.0 - MINUS_3_DB_GAIN) * midDipT;
                    } else {
                        // Keep Track B Low attenuated (-24 dB) until swap window, then open smoothly to 0 dB
                        gLow = MINUS_24_DB_GAIN + (1.0 - MINUS_24_DB_GAIN) * swapT;
                    }
                }

                for (int c = 0; c < channels; c++) {
                    double x = isFloat
                        ? inputBuffer.getFloat()
                        : (inputBuffer.getShort() / 32768.0);
                    if (!Double.isFinite(x)) x = 0.0;

                    // 140 Hz LR4 Low-Pass (Stage A -> Stage B)
                    double l1 = lp140_b0 * x + lp140A_z1[c];
                    lp140A_z1[c] = lp140_b1 * x - lp140_a1 * l1 + lp140A_z2[c];
                    lp140A_z2[c] = lp140_b2 * x - lp140_a2 * l1;

                    double low = lp140_b0 * l1 + lp140B_z1[c];
                    lp140B_z1[c] = lp140_b1 * l1 - lp140_a1 * low + lp140B_z2[c];
                    lp140B_z2[c] = lp140_b2 * l1 - lp140_a2 * low;

                    // 140 Hz LR4 High-Pass (Stage A -> Stage B)
                    double h1 = hp140_b0 * x + hp140A_z1[c];
                    hp140A_z1[c] = hp140_b1 * x - hp140_a1 * h1 + hp140A_z2[c];
                    hp140A_z2[c] = hp140_b2 * x - hp140_a2 * h1;

                    double midHigh = hp140_b0 * h1 + hp140B_z1[c];
                    hp140B_z1[c] = hp140_b1 * h1 - hp140_a1 * midHigh + hp140B_z2[c];
                    hp140B_z2[c] = hp140_b2 * h1 - hp140_a2 * midHigh;

                    // 2800 Hz LR4 Low-Pass & High-Pass splitting Mid and High
                    double m1 = lp2800_b0 * midHigh + lp2800A_z1[c];
                    lp2800A_z1[c] = lp2800_b1 * midHigh - lp2800_a1 * m1 + lp2800A_z2[c];
                    lp2800A_z2[c] = lp2800_b2 * midHigh - lp2800_a2 * m1;

                    double mid = lp2800_b0 * m1 + lp2800B_z1[c];
                    lp2800B_z1[c] = lp2800_b1 * m1 - lp2800_a1 * mid + lp2800B_z2[c];
                    lp2800B_z2[c] = lp2800_b2 * m1 - lp2800_a2 * mid;

                    double hi1 = hp2800_b0 * midHigh + hp2800A_z1[c];
                    hp2800A_z1[c] = hp2800_b1 * midHigh - hp2800_a1 * hi1 + hp2800A_z2[c];
                    hp2800A_z2[c] = hp2800_b2 * midHigh - hp2800_a2 * hi1;

                    double high = hp2800_b0 * hi1 + hp2800B_z1[c];
                    hp2800B_z1[c] = hp2800_b1 * hi1 - hp2800_a1 * high + hp2800B_z2[c];
                    hp2800B_z2[c] = hp2800_b2 * hi1 - hp2800_a2 * high;

                    double combined = (low * gLow + mid * gMid + high * gHigh) * envGain;
                    if (effectiveEqActive) {
                        combined = processUserEqSample(c, combined);
                    }
                    if (normActive) {
                        combined *= normGain;
                    }
                    double limited = softLimit(combined);

                    if (isFloat) {
                        out.putFloat((float) Math.max(-1.0, Math.min(1.0, limited)));
                    } else {
                        long sOut = Math.round(limited * 32767.0);
                        if (sOut > 32767L) sOut = 32767L;
                        else if (sOut < -32768L) sOut = -32768L;
                        out.putShort((short) sOut);
                    }
                }
            }
            while (inputBuffer.position() < limit && out.hasRemaining()) {
                out.put(inputBuffer.get());
            }
            out.flip();
            return;
        }

        float targetHz = this.targetHighPassHz;
        float wetStep = Math.max(0.05f, Math.min(1.0f, (frameCount / (float) sampleRate) / 0.025f));
        if (targetHz > 25.0f) {
            if (hpWet <= 0.001f) {
                smoothedHighPassHz = targetHz;
                clearBiquadState();
            } else {
                smoothedHighPassHz = smoothedHighPassHz * 0.72f + targetHz * 0.28f;
            }
            hpWet = Math.min(1.0f, hpWet + wetStep);
        } else {
            hpWet = Math.max(0.0f, hpWet - wetStep);
            if (hpWet <= 0.001f) {
                smoothedHighPassHz = 0.0f;
            }
        }

        boolean hpActive = hpWet > 0.001f || targetHz > 25.0f;

        float targetLpHz = this.targetLowPassHz;
        if (targetLpHz > 0.0f) {
            if (lpWet <= 0.001f) {
                smoothedLowPassHz = targetLpHz;
                for (int i = 0; i < MAX_CHANNELS; i++) {
                    lpFx_z1[i] = 0.0;
                    lpFx_z2[i] = 0.0;
                }
            } else {
                smoothedLowPassHz = smoothedLowPassHz * 0.72f + targetLpHz * 0.28f;
            }
            lpWet = Math.min(1.0f, lpWet + wetStep);
        } else {
            lpWet = Math.max(0.0f, lpWet - wetStep);
            if (lpWet <= 0.001f) {
                smoothedLowPassHz = 18000.0f;
            }
        }
        boolean lpActive = lpWet > 0.001f || targetLpHz > 0.0f;
        boolean bandEqOn = customBandEqActive;

        // Audiophile zero-coloration pass-through when HPF, LPF, custom EQ, user EQ, and Loudness Norm are all disengaged
        if (!hpActive && !lpActive && !bandEqOn && !effectiveEqActive && !normActive) {
            ByteBuffer out = replaceOutputBuffer(remaining);
            out.put(inputBuffer);
            out.flip();
            return;
        }

        if (hpActive) {
            updateCoefficients(Math.max(25.0f, smoothedHighPassHz), sampleRate);
        }
        if (lpActive) {
            updateLowPassCoefficients(Math.max(260.0f, smoothedLowPassHz), sampleRate);
        }
        if (bandEqOn) {
            updateLr4Coefficients(sampleRate);
        }
        double normGain = resolveBufferNormGain(normActive);
        float cLow = this.customLowGain;
        float cMid = this.customMidGain;
        float cHigh = this.customHighGain;

        ByteBuffer out = replaceOutputBuffer(remaining);
        float wet = hpWet;
        float wetLp = lpWet;
        int limit = startPos + remaining;
        if (isFloat) {
            for (int f = 0; f < frameCount; f++) {
                for (int c = 0; c < channels; c++) {
                    double x = inputBuffer.getFloat();
                    if (!Double.isFinite(x)) x = 0.0;
                    double sample = x;
                    if (bandEqOn) {
                        double l1 = lp140_b0 * sample + lp140A_z1[c];
                        lp140A_z1[c] = lp140_b1 * sample - lp140_a1 * l1 + lp140A_z2[c];
                        lp140A_z2[c] = lp140_b2 * sample - lp140_a2 * l1;
                        double low = lp140_b0 * l1 + lp140B_z1[c];
                        lp140B_z1[c] = lp140_b1 * l1 - lp140_a1 * low + lp140B_z2[c];
                        lp140B_z2[c] = lp140_b2 * l1 - lp140_a2 * low;

                        double h1 = hp140_b0 * sample + hp140A_z1[c];
                        hp140A_z1[c] = hp140_b1 * sample - hp140_a1 * h1 + hp140A_z2[c];
                        hp140A_z2[c] = hp140_b2 * sample - hp140_a2 * h1;
                        double midHigh = hp140_b0 * h1 + hp140B_z1[c];
                        hp140B_z1[c] = hp140_b1 * h1 - hp140_a1 * midHigh + hp140B_z2[c];
                        hp140B_z2[c] = hp140_b2 * h1 - hp140_a2 * midHigh;

                        double m1 = lp2800_b0 * midHigh + lp2800A_z1[c];
                        lp2800A_z1[c] = lp2800_b1 * midHigh - lp2800_a1 * m1 + lp2800A_z2[c];
                        lp2800A_z2[c] = lp2800_b2 * midHigh - lp2800_a2 * m1;
                        double mid = lp2800_b0 * m1 + lp2800B_z1[c];
                        lp2800B_z1[c] = lp2800_b1 * m1 - lp2800_a1 * mid + lp2800B_z2[c];
                        lp2800B_z2[c] = lp2800_b2 * m1 - lp2800_a2 * mid;

                        double hi1 = hp2800_b0 * midHigh + hp2800A_z1[c];
                        hp2800A_z1[c] = hp2800_b1 * midHigh - hp2800_a1 * hi1 + hp2800A_z2[c];
                        hp2800A_z2[c] = hp2800_b2 * midHigh - hp2800_a2 * hi1;
                        double high = hp2800_b0 * hi1 + hp2800B_z1[c];
                        hp2800B_z1[c] = hp2800_b1 * hi1 - hp2800_a1 * high + hp2800B_z2[c];
                        hp2800B_z2[c] = hp2800_b2 * hi1 - hp2800_a2 * high;

                        sample = low * cLow + mid * cMid + high * cHigh;
                    }
                    if (hpActive) {
                        double y = b0 * sample + z1[c];
                        z1[c] = b1 * sample - a1 * y + z2[c];
                        z2[c] = b2 * sample - a2 * y;
                        sample = sample + wet * (y - sample);
                    }
                    if (lpActive) {
                        double yLp = lpFx_b0 * sample + lpFx_z1[c];
                        lpFx_z1[c] = lpFx_b1 * sample - lpFx_a1 * yLp + lpFx_z2[c];
                        lpFx_z2[c] = lpFx_b2 * sample - lpFx_a2 * yLp;
                        sample = sample + wetLp * (yLp - sample);
                    }
                    if (effectiveEqActive) {
                        sample = processUserEqSample(c, sample);
                    }
                    if (normActive) {
                        sample *= normGain;
                    }
                    if (bandEqOn || effectiveEqActive || normActive) {
                        sample = softLimit(sample);
                    }
                    if (sample > 1.0) sample = 1.0;
                    else if (sample < -1.0) sample = -1.0;
                    out.putFloat((float) sample);
                }
            }
        } else {
            for (int f = 0; f < frameCount; f++) {
                for (int c = 0; c < channels; c++) {
                    double xNorm = inputBuffer.getShort() / 32768.0;
                    double sample = xNorm;
                    if (bandEqOn) {
                        double l1 = lp140_b0 * sample + lp140A_z1[c];
                        lp140A_z1[c] = lp140_b1 * sample - lp140_a1 * l1 + lp140A_z2[c];
                        lp140A_z2[c] = lp140_b2 * sample - lp140_a2 * l1;
                        double low = lp140_b0 * l1 + lp140B_z1[c];
                        lp140B_z1[c] = lp140_b1 * l1 - lp140_a1 * low + lp140B_z2[c];
                        lp140B_z2[c] = lp140_b2 * l1 - lp140_a2 * low;

                        double h1 = hp140_b0 * sample + hp140A_z1[c];
                        hp140A_z1[c] = hp140_b1 * sample - hp140_a1 * h1 + hp140A_z2[c];
                        hp140A_z2[c] = hp140_b2 * sample - hp140_a2 * h1;
                        double midHigh = hp140_b0 * h1 + hp140B_z1[c];
                        hp140B_z1[c] = hp140_b1 * h1 - hp140_a1 * midHigh + hp140B_z2[c];
                        hp140B_z2[c] = hp140_b2 * h1 - hp140_a2 * midHigh;

                        double m1 = lp2800_b0 * midHigh + lp2800A_z1[c];
                        lp2800A_z1[c] = lp2800_b1 * midHigh - lp2800_a1 * m1 + lp2800A_z2[c];
                        lp2800A_z2[c] = lp2800_b2 * midHigh - lp2800_a2 * m1;
                        double mid = lp2800_b0 * m1 + lp2800B_z1[c];
                        lp2800B_z1[c] = lp2800_b1 * m1 - lp2800_a1 * mid + lp2800B_z2[c];
                        lp2800B_z2[c] = lp2800_b2 * m1 - lp2800_a2 * mid;

                        double hi1 = hp2800_b0 * midHigh + hp2800A_z1[c];
                        hp2800A_z1[c] = hp2800_b1 * midHigh - hp2800_a1 * hi1 + hp2800A_z2[c];
                        hp2800A_z2[c] = hp2800_b2 * midHigh - hp2800_a2 * hi1;
                        double high = hp2800_b0 * hi1 + hp2800B_z1[c];
                        hp2800B_z1[c] = hp2800_b1 * hi1 - hp2800_a1 * high + hp2800B_z2[c];
                        hp2800B_z2[c] = hp2800_b2 * hi1 - hp2800_a2 * high;

                        sample = low * cLow + mid * cMid + high * cHigh;
                    }
                    if (hpActive) {
                        double y = b0 * sample + z1[c];
                        z1[c] = b1 * sample - a1 * y + z2[c];
                        z2[c] = b2 * sample - a2 * y;
                        sample = sample + wet * (y - sample);
                    }
                    if (lpActive) {
                        double yLp = lpFx_b0 * sample + lpFx_z1[c];
                        lpFx_z1[c] = lpFx_b1 * sample - lpFx_a1 * yLp + lpFx_z2[c];
                        lpFx_z2[c] = lpFx_b2 * sample - lpFx_a2 * yLp;
                        sample = sample + wetLp * (yLp - sample);
                    }
                    if (effectiveEqActive) {
                        sample = processUserEqSample(c, sample);
                    }
                    if (normActive) {
                        sample *= normGain;
                    }
                    if (bandEqOn || effectiveEqActive || normActive) {
                        sample = softLimit(sample);
                    }
                    long sOut = Math.round(sample * 32767.0);
                    if (sOut > 32767L) sOut = 32767L;
                    else if (sOut < -32768L) sOut = -32768L;
                    out.putShort((short) sOut);
                }
            }
        }
        while (inputBuffer.position() < limit && out.hasRemaining()) {
            out.put(inputBuffer.get());
        }
        out.flip();
    }

    @Override
    protected void onFlush() {
        clearBiquadState();
        clearLr4State();
        clearUserEqState();
    }

    @Override
    protected void onReset() {
        clearBiquadState();
        clearLr4State();
        clearUserEqState();
        clearCustomMixDsp();
        smoothedNormGain = 1.0;
        autoMixActive = false;
        autoMixFrameIndex = 0L;
        targetHighPassHz = 0.0f;
        smoothedHighPassHz = 0.0f;
        hpWet = 0.0f;
        liveRms = 0.0f;
        bodyRms = 0.0f;
        bassRms = 0.0f;
        bodyBassRms = 0.0f;
        vocalMidRms = 0.0f;
        bodyVocalRms = 0.0f;
        processedBlocks = 0;
        lastCoeffHz = -1.0;
    }
}
