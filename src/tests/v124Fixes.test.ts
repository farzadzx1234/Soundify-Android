import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isMatchingExternalFallback } from "@/lib/externalFallbackMatcher";
import { buildAndroidAutoCatalogPayload } from "@/lib/androidAutoCatalog";

describe("v1.2.4 fixes (8 user-reported bugs & polish items)", () => {
  it("Fix #1: Android Auto uses crisp 512px auto_cover_placeholder instead of 24dp vector note, Chrome UA & YouTube cover fallback", () => {
    const placeholderPath = path.resolve(
      process.cwd(),
      "android/app/src/main/res/drawable-nodpi/auto_cover_placeholder.png",
    );
    expect(fs.existsSync(placeholderPath)).toBe(true);
    expect(fs.statSync(placeholderPath).size).toBeGreaterThan(2048);

    const autoServiceSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/SoundifyAutoBrowseService.java"),
      "utf8",
    );
    expect(autoServiceSrc).toContain("R.drawable.auto_cover_placeholder");
    expect(autoServiceSrc).not.toContain("drawableResourceUri(R.drawable.ic_auto_music_note)");
    expect(autoServiceSrc).toContain("Chrome/126.0.0.0 Mobile Safari/537.36");

    const catalog = buildAndroidAutoCatalogPayload({
      lang: "fa",
      queue: [
        {
          id: "yt_abc123def45",
          title: "Khastam",
          titleFa: "خستم",
          artistId: "a1",
          artistName: "Sajad Shahi",
          artistNameFa: "سجاد شاهی",
          artistAvatarColor: "#111",
          album: "",
          albumFa: "",
          genre: "",
          mood: "",
          durationSec: 185,
          coverUrl: "",
          audioUrl: "",
          pageUrl: "https://www.youtube.com/watch?v=abc123def45",
          accentColor: "#111",
          waveform: [],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    const ytItem = catalog.homeTracks.find((t) => t.id === "yt_abc123def45");
    expect(ytItem?.coverUrl).toBe("https://i.ytimg.com/vi/abc123def45/hqdefault.jpg");
  });

  it("Fix #2: Story PNG, MP4 & preview modal use pure transparent logo-glyph-white.png instead of black-box logo-icon.png", () => {
    const pngRendererSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/lyricStoryRenderer.ts"), "utf8");
    const mp4ExporterSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/LyricVideoExporter.java"),
      "utf8",
    );
    const modalSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/LyricShareStudioModal.tsx"), "utf8");

    expect(pngRendererSrc).toContain("/images/logo-glyph-white.png");
    expect(pngRendererSrc).toContain("drawTintedLogo");
    expect(pngRendererSrc).not.toContain("/images/logo-icon.png");

    expect(mp4ExporterSrc).toContain("public/images/logo-glyph-white.png");
    expect(mp4ExporterSrc).toContain("PorterDuff.Mode.SRC_IN");
    expect(mp4ExporterSrc).not.toContain("public/images/logo-icon.png");

    expect(modalSrc).toContain("/images/logo-glyph-white.png");
    expect(modalSrc).not.toContain("/images/logo-icon.png");
  });

  it("Fix #3, #4, #5: Lyrics bottom bar removes extra Share icon, Queue Start Radio sits beside '...' with active state, and Queue -> Quotes navigates to Lyrics", () => {
    const npSrc = fs.readFileSync(path.resolve(process.cwd(), "src/liquidglass/LiquidGlassNowPlaying.tsx"), "utf8");

    // Fix #3: No bottom Share button (size 19) next to QueueIcon in Lyrics view
    expect(npSrc).not.toContain("<ShareNetworkIcon size={19}");

    // Fix #4: Start Radio lives in Row 1 alongside Track options and renders active state
    expect(npSrc).toContain("triggerQueueRadio");
    expect(npSrc).toContain('"رادیو فعال"');
    const radioIdx = npSrc.indexOf("triggerQueueRadio()");
    const dotsIdx = npSrc.indexOf('aria-label="Track options"', radioIdx);
    const queueHeadingIdx = npSrc.indexOf('{lang === "fa" ? "صف پخش" : "Queue"}', radioIdx);
    expect(radioIdx).toBeGreaterThan(-1);
    expect(dotsIdx).toBeGreaterThan(radioIdx);
    expect(queueHeadingIdx).toBeGreaterThan(dotsIdx);

    // Fix #5: Closing queue when transitioning to lyrics must NOT clobber mobileTab to "hero"
    expect(npSrc).toContain('if (mobileTab === "queue") {\n        setMobileTab("hero");');
  });

  it("Fix #6: Native synchronous playback snapshot persists track + position across force-close", () => {
    const serviceSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    const pluginSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/NativeAudioPlugin.java"),
      "utf8",
    );
    const bridgeSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/nativeAudioBridge.ts"), "utf8");
    const playerSrc = fs.readFileSync(path.resolve(process.cwd(), "src/context/PlayerContext.tsx"), "utf8");

    expect(serviceSrc).toContain("soundify_playback_snapshot");
    expect(serviceSrc).toContain("onTaskRemoved");
    expect(serviceSrc).toContain("saveLivePositionSnapshot");
    expect(pluginSrc).toContain("saveLastPlaybackSnapshot");
    expect(pluginSrc).toContain("getLastPlaybackSnapshot");
    expect(bridgeSrc).toContain("nativeAudioSaveSnapshot");
    expect(bridgeSrc).toContain("nativeAudioGetLastSnapshot");
    expect(playerSrc).toContain("nativeAudioSaveSnapshot");
    expect(playerSrc).toContain("nativeAudioGetLastSnapshot");
  });

  it("Fix #7: Exact searched tracks stay protected & cross-script/relaxed matchers reject unrelated tracks", () => {
    expect(isMatchingExternalFallback("Fact", "Shapur", "Fact Remix", "Shapur", 180, 180)).toBe(false);
    expect(isMatchingExternalFallback("Fact", "Shapur", "Fact", "Shapur", 180, 210)).toBe(false);
    expect(isMatchingExternalFallback("Faramooshi", "Shapur", "Shapur - Faramooshi", "Shapur", 190, 192)).toBe(true);

    const playerSrc = fs.readFileSync(path.resolve(process.cwd(), "src/context/PlayerContext.tsx"), "utf8");
    expect(playerSrc).toContain("const isExplicitSoundCloudUrl =");
    expect(playerSrc).toContain("hasCrossScriptSkeletonMatch");
    // Spotify/Apple/Deezer exact resolution runs before on-device mirror search
    const spIdx = playerSrc.indexOf("resolveSpotifyTrackStream(trackToPlay)");
    const mirrorIdx = playerSrc.indexOf("const mirror = await resolveDirectMirrorOnDevice(trackToPlay, ytId)");
    expect(spIdx).toBeGreaterThan(-1);
    expect(mirrorIdx).toBeGreaterThan(spIdx);
  });

  it("Fix #8: Equalizer sliders use scrollSafe pan-y touch intent guard", () => {
    const controlsSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/GlassControls.tsx"), "utf8");
    const eqSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/AudioEffectsSheet.tsx"), "utf8");

    expect(controlsSrc).toContain("scrollSafe?: boolean;");
    expect(controlsSrc).toContain('touchAction: "pan-y"');
    expect(controlsSrc).toContain('g.locked = "vertical"');
    expect(controlsSrc).toContain('g.locked = "horizontal"');
    expect(eqSrc).toContain("scrollSafe");
  });
});
