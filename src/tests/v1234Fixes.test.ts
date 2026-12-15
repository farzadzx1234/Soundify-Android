import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { syncAndroidSystemBarsStyle } from "@/context/ThemeContext";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.2.34 safe cross-version Edge-to-Edge & adaptive system bar contrast", () => {
  it("enables transparent Edge-to-Edge safely on API 29+ with IME & cutout handling in MainActivity", () => {
    const mainActivity = readRepoFile("android/app/src/main/java/com/soundify/app/MainActivity.java");

    expect(mainActivity).toContain("Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q");
    expect(mainActivity).toContain("WindowCompat.setDecorFitsSystemWindows(window, false)");
    expect(mainActivity).toContain("window.setStatusBarContrastEnforced(false)");
    expect(mainActivity).toContain("window.setNavigationBarContrastEnforced(false)");
    expect(mainActivity).toContain("LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES");
    expect(mainActivity).toContain("LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS");
    expect(mainActivity).toContain("WindowInsetsCompat.Type.ime()");
    expect(mainActivity).toContain("v.setPadding(0, 0, 0, keyboardVisible ? imeInsets.bottom : 0)");
    expect(mainActivity).not.toContain("WindowInsetsCompat.CONSUMED");
    expect(mainActivity).toContain("String.format(\n                    Locale.US,");
  });

  it("sets cutout and zero contrast scrim attributes in values-v29/styles.xml", () => {
    const stylesV29 = readRepoFile("android/app/src/main/res/values-v29/styles.xml");

    expect(stylesV29).toContain('<item name="android:windowLayoutInDisplayCutoutMode">shortEdges</item>');
    expect(stylesV29).toContain('<item name="android:enforceStatusBarContrast">false</item>');
    expect(stylesV29).toContain('<item name="android:enforceNavigationBarContrast">false</item>');
  });

  it("disables competing Capacitor SystemBars inset listener in capacitor.config.ts", () => {
    const capConfig = readRepoFile("capacitor.config.ts");

    expect(capConfig).toContain("SystemBars:");
    expect(capConfig).toContain('insetsHandling: "disable"');
  });

  it("syncs Capacitor SystemBars style across ThemeContext and AndroidInitializer (including expanded player)", () => {
    const themeCtx = readRepoFile("src/context/ThemeContext.tsx");
    const androidInit = readRepoFile("src/components/AndroidInitializer.tsx");

    expect(themeCtx).toContain("syncAndroidSystemBarsStyle");
    expect(themeCtx).toContain('resolved === "dark" || playerExpanded');
    expect(androidInit).toContain("syncAndroidSystemBarsStyle(resolved === \"dark\" || expanded)");
    expect(androidInit).toContain('data-player-expanded');

    const setStyle = vi.fn().mockResolvedValue(undefined);
    const prevWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = {
        Capacitor: {
          Plugins: {
            SystemBars: { setStyle },
          },
        },
      };
      syncAndroidSystemBarsStyle(true);
      syncAndroidSystemBarsStyle(false);
      expect(setStyle).toHaveBeenNthCalledWith(1, { style: "DARK" });
      expect(setStyle).toHaveBeenNthCalledWith(2, { style: "LIGHT" });
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it("uses --sab and --sat fallbacks in DevicePickerPopover and NowPlayingOverlay", () => {
    const picker = readRepoFile("src/components/DevicePickerPopover.tsx");
    const nowPlaying = readRepoFile("src/components/NowPlayingOverlay.tsx");

    expect(picker).toContain("var(--sab,env(safe-area-inset-bottom,0px))+0.6rem");
    expect(nowPlaying).toContain("var(--sat,env(safe-area-inset-top,0px))+0.85rem");
    expect(nowPlaying).toContain("var(--sab,env(safe-area-inset-bottom,0px))");
  });
});
