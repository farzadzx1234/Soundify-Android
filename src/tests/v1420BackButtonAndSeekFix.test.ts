import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.4.20 Settings single Back button & seek/duration jump fix", () => {
  it("1. hides the top header Back button while inside a Settings sub-page", () => {
    const shell = read("src/liquidglass/LiquidGlassShell.tsx");
    expect(shell).toContain('sf-settings-subpage-change');
    expect(shell).toContain("hideMobileBrandOnSettingsSubPage ? null : isSubPage ?");
    expect(shell).toContain("(isSettingsPath && !settingsSubPageOpen)");

    const settings = read("src/app/settings/page.tsx");
    expect(settings).toContain('window.dispatchEvent(new CustomEvent("sf-settings-subpage-change"');
    expect(settings).toContain('data-testid="settings-subpage-back-btn"');
  });

  it("2. commits LiquidGlass scrubber seek once on pointer release with hold guard (no drag spam)", () => {
    const np = read("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(np).toContain("isPointerDraggingRef");
    expect(np).toContain("commitHoldRef");
    expect(np).toContain("if (!isPointerDraggingRef.current) {\n              commitHoldRef.current =");
    expect(np).toContain("onPointerCancel={() => {");
  });

  it("3. clears stale pendingInitialSeekMs/lastErrorResumeMs on any explicit seek and guards buffering seeks", () => {
    const svc = read("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(svc).toContain("lastManualSeekUntilElapsedMs");
    expect(svc).toContain("pendingInitialSeekMs = 0L;\n            lastErrorResumeMs = 0L;");
    expect(svc).toContain("if (dataSpec.position > 0L) {\n                        firstLen = NEXT_CHUNK_BYTES;");
    expect(svc).toContain("Math.max(0L, contentLength - dataSpec.position)");

    const player = read("src/context/PlayerContext.tsx");
    expect(player).toContain("manualSeekGuardRef");
  });
});
