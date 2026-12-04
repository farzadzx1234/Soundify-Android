import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  EQ_FREQUENCIES,
  EQ_PRESETS,
  matchPresetId,
  normalizeBandsDb,
} from "@/lib/audioEffects";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Module 4: Built-in 5-Band Equalizer & Smart Loudness Normalization", () => {
  it("clamps band dB gains to [-12, +12] in 0.5 dB steps and detects presets accurately", () => {
    expect(EQ_FREQUENCIES).toEqual([60, 230, 910, 3600, 12000]);
    expect(normalizeBandsDb([20, -25, 3.24, Number.NaN, 1.7])).toEqual([12, -12, 3, 0, 1.5]);

    const bass = EQ_PRESETS.find((p) => p.id === "bass");
    expect(bass).toBeDefined();
    expect(matchPresetId([...(bass?.bandsDb ?? [0, 0, 0, 0, 0])])).toBe("bass");
    expect(matchPresetId([0, 0, 0, 0, 0])).toBe("flat");
    expect(matchPresetId([2, 1, 0, -1, 2])).toBe("custom");
  });

  it("wires DSP EQ & loudness across AutoMixDspProcessor, SoundifyMediaService, NativeAudioPlugin, and UI triggers", () => {
    const dsp = readRepoFile("android/app/src/main/java/com/soundify/app/media/AutoMixDspProcessor.java");
    expect(dsp).toContain("setGlobalUserAudioEffects");
    expect(dsp).toContain("TARGET_NORM_RMS");
    expect(dsp).toContain("softLimit");

    const service = readRepoFile("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(service).toContain("nativeSetAudioEffects");
    expect(service).toContain("loadSavedAudioEffects");

    const plugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/NativeAudioPlugin.java");
    expect(plugin).toContain("public void setAudioEffects(");
    expect(plugin).toContain("public void getAudioEffects(");

    const bridge = readRepoFile("src/lib/nativeAudioBridge.ts");
    expect(bridge).toContain("nativeAudioSetAudioEffects");
    expect(bridge).toContain("nativeAudioGetAudioEffects");

    const sheet = readRepoFile("src/components/AudioEffectsSheet.tsx");
    expect(sheet).toContain("syncSavedAudioEffectsToNative");
    expect(sheet).toContain("saveAndApplyAudioEffectsSettings");
    expect(sheet).toContain("sf-picker-dialog");
    expect(sheet).toContain("showModal()");

    const appShell = readRepoFile("src/components/AppShell.tsx");
    expect(appShell).toContain("<AudioEffectsSheet />");

    const lgShell = readRepoFile("src/liquidglass/LiquidGlassShell.tsx");
    expect(lgShell).toContain("<AudioEffectsSheet />");

    const settings = readRepoFile("src/app/settings/page.tsx");
    expect(settings).toContain("openAudioEffectsSheet()");

    const overlay = readRepoFile("src/components/NowPlayingOverlay.tsx");
    expect(overlay).toContain("openAudioEffectsSheet()");

    const lgPlayer = readRepoFile("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(lgPlayer).toContain("openAudioEffectsSheet()");
  });
});
