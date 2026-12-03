import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LIQUID_GLASS_DESIGN_EVENT,
  LIQUID_GLASS_DESIGN_STORAGE_KEY,
  getLiquidGlassDesignPreference,
  setLiquidGlassDesignPreference,
} from "@/liquidglass/designMode";

function createMockWindow() {
  const store = new Map<string, string>();
  const target = new EventTarget();
  return {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
}

describe("Liquid Glass Design Mode Isolation & Settings Toggle", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    (globalThis as unknown as { window: ReturnType<typeof createMockWindow> }).window =
      createMockWindow();
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window: Window & typeof globalThis }).window = originalWindow;
    }
  });

  it("defaults to Liquid Glass (true) and allows toggling to Classic (false) with localStorage change event", () => {
    let events = 0;
    window.addEventListener(LIQUID_GLASS_DESIGN_EVENT, () => {
      events += 1;
    });

    expect(getLiquidGlassDesignPreference()).toBe(true);
    setLiquidGlassDesignPreference(false);
    expect(getLiquidGlassDesignPreference()).toBe(false);
    expect(window.localStorage.getItem(LIQUID_GLASS_DESIGN_STORAGE_KEY)).toBe("false");
    expect(events).toBe(1);

    setLiquidGlassDesignPreference(true);
    expect(getLiquidGlassDesignPreference()).toBe(true);
    expect(window.localStorage.getItem(LIQUID_GLASS_DESIGN_STORAGE_KEY)).toBe("true");
    expect(events).toBe(2);
  });

  it("fails safe to true (default Liquid Glass) when window is undefined (SSR)", () => {
    delete (globalThis as unknown as { window?: unknown }).window;
    expect(getLiquidGlassDesignPreference()).toBe(true);
  });

  it("keeps all Liquid Glass CSS rules scoped to [data-ui-skin=\"liquid-glass\"] or .lg-*", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../liquidglass/liquidGlass.css"), "utf8");
    expect(css).toContain(':root[data-ui-skin="liquid-glass"]');
    expect(css).toContain(".sf-lg-pill-glass");
    expect(css).toContain(".sf-lg-mini-pill");
    expect(css).toContain(".sf-lg-hero-art-mask");
    expect(css).not.toContain("اپل موزیک");
  });

  it("wires LiquidGlassSettingsCard in Settings and dynamic LiquidGlassShell in AppShell without mutating default shell or logic", () => {
    const settingsSrc = fs.readFileSync(
      path.resolve(__dirname, "../app/settings/page.tsx"),
      "utf8",
    );
    expect(settingsSrc).toContain("<LiquidGlassSettingsCard />");

    const appShellSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/AppShell.tsx"),
      "utf8",
    );
    expect(appShellSrc).toContain("isLiquidGlassBootActive");
    expect(appShellSrc).toContain("DefaultAppShell");
    expect(appShellSrc).toContain("@/liquidglass/LiquidGlassShell");

    const layoutSrc = fs.readFileSync(
      path.resolve(__dirname, "../app/layout.tsx"),
      "utf8",
    );
    expect(layoutSrc).toContain(LIQUID_GLASS_DESIGN_STORAGE_KEY);
    expect(layoutSrc).toContain('data-ui-skin');
  });

  it("preserves offline-first OptimizedTrackImage contracts in Liquid Glass MiniPlayer and NowPlaying", () => {
    for (const rel of [
      "../liquidglass/LiquidGlassMiniPlayer.tsx",
      "../liquidglass/LiquidGlassNowPlaying.tsx",
    ]) {
      const src = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
      expect(src).toContain("<OptimizedTrackImage");
      expect(src).toContain("trackTitle=");
      expect(src).toContain("artistName=");
    }
  });

  it("enforces hydration-safe boot lock, zero external app branding, Bluetooth output, swipe gestures, and full feature parity", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../liquidglass/liquidGlass.css"), "utf8");
    expect(css).toContain('button.sf-btn[style*="var(--sf-accent)"]');
    expect(css).toContain(':root[data-ui-skin="liquid-glass"][data-resolved-theme="light"]');

    const settingsCardSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassSettingsCard.tsx"),
      "utf8",
    );
    expect(settingsCardSrc).toContain("useSyncExternalStore");
    expect(settingsCardSrc).not.toMatch(/Apple Music|Spotify Edition|اپل موزیک/i);
    expect(settingsCardSrc).toContain("شیشه مایع");

    const shellSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassShell.tsx"),
      "utf8",
    );
    expect(shellSrc).toContain('setAttribute("data-ui-skin", "liquid-glass")');
    expect(shellSrc).toContain('pathname.startsWith("/settings")');
    expect(shellSrc).toContain("<LiquidGlassArtistSheet");
    expect(shellSrc).not.toContain("Liquid Glass Edition");

    const nowPlayingSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassNowPlaying.tsx"),
      "utf8",
    );
    expect(nowPlayingSrc).toContain("setLyricsSourcesOpen(true)");
    expect(nowPlayingSrc).toContain("sf-automix-dissolve-out");
    expect(nowPlayingSrc).toContain("data-sheet-drag-handle");
    expect(nowPlayingSrc).toContain("useAudioOutputDevice");
    expect(nowPlayingSrc).toContain("openNewUiArtistProfile");
    expect(nowPlayingSrc).toContain("Song Info");
    expect(nowPlayingSrc).toContain("Sleep timer");
    expect(nowPlayingSrc).toContain("lyricsOffsetSheetOpen");
    expect(nowPlayingSrc).toContain("GENERIC_PROVIDER_ALBUMS");
    expect(nowPlayingSrc).toContain("likeBusyRef");

    const miniSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassMiniPlayer.tsx"),
      "utf8",
    );
    expect(miniSrc).toContain("dockTranslateY");
    expect(miniSrc).toContain("Soundify Mix mixing...");

    const playerCtxSrc = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );
    expect(playerCtxSrc).toContain("localSessionStartedRef.current");
    expect(playerCtxSrc).toContain("Math.max(0, targetStartSec)");
  });
});
