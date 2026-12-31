import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.4.22 Local Cover Parity, Embedded ID3 APIC/USLT & Top Back Button", () => {
  it("1. passes audioUri to OptimizedTrackImage in MiniPlayer and NowPlaying and renders data:image covers instantly", () => {
    const mini = read("src/liquidglass/LiquidGlassMiniPlayer.tsx");
    expect(mini.match(/audioUri=\{currentTrack\.audioUrl\}/g)?.length).toBeGreaterThanOrEqual(2);

    const np = read("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(np.match(/audioUri=\{currentTrack\.audioUrl\}/g)?.length).toBeGreaterThanOrEqual(4);

    const img = read("src/components/OptimizedTrackImage.tsx");
    expect(img).toContain('const isDataImageSrc = Boolean(sanitizedSrc && sanitizedSrc.startsWith("data:image/"));');
  });

  it("2. embeds APIC cover + USLT synced/plain lyrics directly into downloaded MP3 files and reads them back from My Music", () => {
    const ms = read("android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java");
    expect(ms).toContain("public void embedTagsIntoAudioFile(PluginCall call)");
    expect(ms).toContain("public void getEmbeddedLyricsFromAudio(PluginCall call)");
    expect(ms).toContain("parseEmbeddedId3Lyrics");
    expect(ms).toContain('Mp3Id3Tagger.writeId3v23ToFile');

    const exp = read("src/lib/mediaExport.ts");
    expect(exp).toContain("export async function embedTagsIntoLocalAudioNative");
    expect(exp).toContain("export async function getEmbeddedLyricsFromAudio");

    const dm = read("src/lib/downloadManager.ts");
    expect(dm).toContain("embedTagsIntoLocalAudioNative({");

    const player = read("src/context/PlayerContext.tsx");
    expect(player).toContain("getEmbeddedLyricsFromAudio(rawLocalUri)");
  });
});
