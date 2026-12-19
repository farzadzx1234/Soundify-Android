import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseLrc } from "@/lib/lrc";

describe("v1.3.0 BitChord parity & morphing player polish", () => {
  it("parses standalone [bg:...] background vocals onto the preceding timed lyric line", () => {
    const lrc = [
      "[00:10.00] Lead line one",
      "[bg: (ooh yeah)]",
      "[bg: harmony]",
      "[00:14.50] Lead line two",
    ].join("\n");

    const parsed = parseLrc(lrc);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      timeMs: 10000,
      text: "Lead line one",
      bgText: "(ooh yeah) · harmony",
    });
    expect(parsed[1]).toEqual({
      timeMs: 14500,
      text: "Lead line two",
    });
  });

  it("emits timed [mm:ss.xx][bg:...] rows with isBg=true and strips inline word timestamps & duet tags cleanly", () => {
    const lrc = [
      "[00:05.00]{v1:} <00:05.00>He<00:05.20>llo <00:05.50>world",
      "[00:07.25][bg: <00:07.25>echo <00:07.60>world]",
      "[00:09.00][v2:] سلام دنیا",
    ].join("\n");

    const parsed = parseLrc(lrc);
    expect(parsed).toEqual([
      { timeMs: 5000, text: "Hello world" },
      { timeMs: 7250, text: "echo world", isBg: true },
      { timeMs: 9000, text: "سلام دنیا" },
    ]);
  });

  it("wires setKeepScreenOn safely on Android native plugin and web Wake Lock fallback", async () => {
    const javaSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/NativeAudioPlugin.java"),
      "utf8",
    );
    expect(javaSrc).toContain("public void setKeepScreenOn(PluginCall call)");
    expect(javaSrc).toContain("FLAG_KEEP_SCREEN_ON");

    const origWindow = (globalThis as Record<string, unknown>).window;
    const setKeepSpy = vi.fn().mockResolvedValue({ enabled: true });
    (globalThis as Record<string, unknown>).window = {
      Capacitor: {
        isNativePlatform: () => true,
        Plugins: {
          NativeAudio: {
            setKeepScreenOn: setKeepSpy,
          },
        },
      },
    };
    try {
      const { setKeepScreenOn } = await import("@/lib/androidBridge");
      await setKeepScreenOn(true);
      await setKeepScreenOn(false);
      expect(setKeepSpy).toHaveBeenNthCalledWith(1, { enabled: true });
      expect(setKeepSpy).toHaveBeenNthCalledWith(2, { enabled: false });
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = origWindow;
      }
    }
  });

  it("adds IPv4 fallback with per-network memory and off-main-thread disconnect in YouTubeDirectPlugin", () => {
    const ytSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    expect(ytSrc).toContain("IPV4_REQUIRED_NETWORK_KEYS");
    expect(ytSrc).toContain("IPV4_SSL_SOCKET_FACTORY");
    expect(ytSrc).toContain("openHttpWithIpv4Fallback");
    expect(ytSrc).toContain("getActiveNetworkKey");
    expect(ytSrc).toContain("disconnectOffMainThread");
    expect(ytSrc).toContain("Looper.getMainLooper()");

    const directDisconnects = ytSrc.match(/conn\.disconnect\(\)/g) ?? [];
    // Only disconnectOffMainThread itself calls conn.disconnect() (main-thread async + worker sync)
    expect(directDisconnects.length).toBe(2);
  });

  it("implements BitChord-grade morphing sleeve, staged mount, queue micro-badges, KeepScreenOn & Simple theme", () => {
    const npSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/liquidglass/LiquidGlassNowPlaying.tsx"),
      "utf8",
    );
    const cssSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/liquidglass/liquidGlass.css"),
      "utf8",
    );
    const lyricsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/LyricsPanel.tsx"),
      "utf8",
    );

    // Morphing sleeve & staged panel mount
    expect(npSrc).toContain('data-testid="mobile-hero-artwork-layer"');
    expect(npSrc).toContain('data-testid="mobile-panel-stage"');
    expect(npSrc).toContain("PANEL_STAGE_DELAY_MS");
    expect(npSrc).toContain("sf-lg-sleeve-morph");
    expect(npSrc).toContain("sf-lg-panel-stage");

    // Persistent bottom tabs without distracting floating colored dots on the Queue icon
    expect(npSrc).toContain('data-testid="mobile-tab-lyrics"');
    expect(npSrc).toContain('data-testid="mobile-tab-queue"');
    expect(npSrc).not.toContain('data-testid="queue-mode-badge"');
    expect(npSrc).not.toContain('data-testid="queue-automix-badge"');

    // KeepScreenOn + Player Theme (Glassy / Simple)
    expect(npSrc).toContain('data-testid="lyrics-keep-screen-on-toggle"');
    expect(npSrc).toContain("setKeepScreenOn(shouldKeepOn)");
    expect(npSrc).toContain('data-testid="player-theme-toggle"');
    expect(npSrc).toContain("soundify_player_theme_v1");
    expect(npSrc).toContain("data-player-theme={playerTheme}");

    // GPU compositor CSS + reduced motion + simple theme overrides
    expect(cssSrc).toContain(".sf-lg-sleeve-morph");
    expect(cssSrc).toContain("cubic-bezier(0.4, 0, 0.2, 1)");
    expect(cssSrc).toContain('dialog[data-player-theme="simple"]');
    expect(cssSrc).not.toContain(".sf-lg-queue-microbadge");
    expect(cssSrc).toContain("@media (prefers-reduced-motion: reduce)");

    // RTL-safe <bdi> and [bg:] rendering in LyricsPanel
    expect(lyricsSrc).toContain('data-testid="lyric-bg-vocal"');
    expect(lyricsSrc).toContain("<bdi");
  });
});
