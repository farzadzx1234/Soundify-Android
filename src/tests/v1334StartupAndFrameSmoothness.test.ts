import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("v1.3.34 Cold-Start WebView & Remaining Frame-Drop Optimizations (Zero Visual Change)", () => {
  it("defers YouTubeDirectPlugin boot prewarm and lazy-initializes SSLSocketFactory off registerPlugin", () => {
    const src = readRepoFile(
      "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java",
    );
    expect(src).toContain("sBootPrewarmScheduled");
    expect(src).toContain("postDelayed");
    expect(src).toContain("class LazySslHolder");
    expect(src).toContain("LazySslHolder.DEFAULT_SSL_FACTORY");
    expect(src).not.toMatch(
      /private static final SSLSocketFactory DEFAULT_SSL_FACTORY\s*=/,
    );
  });

  it("lazy-initializes ConnectedAccountsPlugin regex patterns and avoids cold-boot double repaints in MainActivity", () => {
    const accounts = readRepoFile(
      "android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java",
    );
    expect(accounts).toContain("class LazyPatterns");
    expect(accounts).toContain("LazyPatterns.YT_VIDEO_ID_PATTERN");

    const mainActivity = readRepoFile(
      "android/app/src/main/java/com/soundify/app/MainActivity.java",
    );
    expect(mainActivity).toContain("mLastForceRepaintAtMs");
    expect(mainActivity).toContain("if (hasFocus && mPageEverLoaded)");
    expect(mainActivity).toContain("updateWebViewInsets(true)");
  });

  it("removes LiquidGlassShell chunk waterfall, lazy-loads secondary tabs, and gates repeat Android SW purges", () => {
    const appShell = readRepoFile("src/components/AppShell.tsx");
    expect(appShell).toContain(
      'import { LiquidGlassShell } from "@/liquidglass/LiquidGlassShell"',
    );

    const tabsHost = readRepoFile("src/components/PrimaryTabsHost.tsx");
    expect(tabsHost).toContain('import HomePage from "@/app/page"');
    expect(tabsHost).toContain('dynamic(() => import("@/app/explore/page")');
    expect(tabsHost).toContain('dynamic(() => import("@/app/library/page")');

    const swRegistrar = readRepoFile(
      "src/components/ServiceWorkerRegistrar.tsx",
    );
    expect(swRegistrar).toContain("window.localStorage.getItem(purgeKey)");
    expect(swRegistrar).toContain("window.localStorage.setItem(purgeKey");
  });

  it("eliminates universal body * selector, nested scrolled-header blur, eager closed sheets, and root non-passive touchmove", () => {
    const globalsCss = readRepoFile("src/app/globals.css");
    expect(globalsCss).not.toMatch(/html,\s*body,\s*body\s*\*/);

    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");
    expect(lgCss).toContain(
      '.sf-lg-mobile-header[data-scrolled="true"] .sf-lg-pill-glass',
    );
    // Preserve bottom nav & mini-player frosted glass rules untouched
    expect(lgCss).toContain(".sf-lg-mini-pill");
    expect(lgCss).toContain("backdrop-filter: blur(20px)");

    const pullToRefresh = readRepoFile("src/components/PullToRefresh.tsx");
    expect(pullToRefresh).toContain(
      'container.addEventListener("touchstart", handleNativeTouchStart, { passive: true })',
    );
    expect(pullToRefresh).toContain("detachActiveTouchListeners");

    const lgShell = readRepoFile("src/liquidglass/LiquidGlassShell.tsx");
    expect(lgShell).toContain("LazyDevicePickerPopover");
    expect(lgShell).toContain("{artistView && (");
    expect(lgShell).toContain("{artistPicker && (");

    const nowPlaying = readRepoFile(
      "src/liquidglass/LiquidGlassNowPlaying.tsx",
    );
    expect(nowPlaying).toContain('import("@/components/LyricsPanel")');
  });

  it("prevents AppUpdateDialog scroll-focus catapulting and solid-blank backdrop painting", () => {
    const updSrc = readRepoFile("src/components/AppUpdateDialog.tsx");
    expect(updSrc).toContain('data-sheet-backdrop="true"');
    expect(updSrc).toContain("backdrop-blur-md");
    expect(updSrc).toContain("overflow-hidden");
    expect(updSrc).toContain("dlg.scrollTop = 0");
    // showModal effect must run before useSmoothSheetMotion so dialog is open and scroll-locked before WAAPI entrance
    expect(updSrc.indexOf("dlg.showModal()")).toBeLessThan(
      updSrc.indexOf("useSmoothSheetMotion({"),
    );

    const globalsCss = readRepoFile("src/app/globals.css");
    expect(globalsCss).toMatch(/dialog\.sf-update-dialog\s*\{[\s\S]*?overflow:\s*hidden;/);
    expect(globalsCss).toMatch(/dialog\.sf-device-picker-dialog\s*\{[\s\S]*?overflow:\s*hidden;/);
  });

  it("uses composed iOS sheet drawer easing, prevents MiniPlayer queue flash, and removes excess Settings bottom gap", () => {
    const motionSrc = readRepoFile("src/lib/useSmoothSheetMotion.ts");
    expect(motionSrc).toContain('SHEET_OPEN_EASING = "cubic-bezier(0.32, 0.72, 0, 1)"');
    expect(motionSrc).toContain("scrollTo(0, 0)");

    const miniSrc = readRepoFile("src/liquidglass/LiquidGlassMiniPlayer.tsx");
    expect(miniSrc).toContain("setQueueOpen(false);\n              setExpanded(true);");

    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");
    expect(lgCss).toMatch(/\.sf-lg-panel-stage\s*\{[\s\S]*?visibility:\s*hidden;/);

    const settingsSrc = readRepoFile("src/app/settings/page.tsx");
    expect(settingsSrc).not.toContain("pb-24 sm:pb-16");
    expect(settingsSrc).toContain('dir={lang === "fa" ? "rtl" : "ltr"}');

    const nowPlayingSrc = readRepoFile("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(nowPlayingSrc).not.toContain("clipPath:");
    expect(lgCss).not.toContain("will-change: transform, clip-path");
  });
});
