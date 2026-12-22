import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createAutoSkipGuard } from "../lib/autoSkipGuard";

describe("lockscreen auto-skip loop protection", () => {
  it("allows up to maxSkips within the window and halts runaway skipping", () => {
    const guard = createAutoSkipGuard({ maxSkips: 3, windowMs: 12_000 });
    expect(guard.canAutoSkip(1_000)).toBe(true);
    expect(guard.canAutoSkip(3_000)).toBe(true);
    expect(guard.canAutoSkip(5_000)).toBe(true);
    // 4th skip inside 12s trips circuit breaker
    expect(guard.canAutoSkip(6_000)).toBe(false);
    expect(guard.getCount()).toBe(4);
  });

  it("resets after the rolling window expires or after explicit reset()", () => {
    const guard = createAutoSkipGuard({ maxSkips: 3, windowMs: 12_000 });
    expect(guard.canAutoSkip(1_000)).toBe(true);
    expect(guard.canAutoSkip(2_000)).toBe(true);
    expect(guard.canAutoSkip(3_000)).toBe(true);
    expect(guard.canAutoSkip(4_000)).toBe(false);

    // After window elapses, resumes cleanly
    expect(guard.canAutoSkip(15_000)).toBe(true);
    expect(guard.getCount()).toBe(1);

    // Explicit reset clears state
    guard.reset();
    expect(guard.getCount()).toBe(0);
    expect(guard.canAutoSkip(15_500)).toBe(true);
  });

  it("enforces native SoundifyMediaService anti-skip guards and removes double-skip", () => {
    const servicePath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
    );
    const src = fs.readFileSync(servicePath, "utf8");

    expect(src).toContain("MAX_CONSECUTIVE_AUTO_SKIPS = 3");
    expect(src).toContain("haltAutoSkipOnMainThread");
    expect(src).toContain("endedFarBeforeDuration");
    expect(src).toContain("failedStreamUrls");
    expect(src).toContain("advanceOrResolveQueueEntryOnMainThread(nextIdx, false, \"next\", true)");
    expect(src).toContain("if (!isAutoAdvance && allowJsFallbackOnFail)");
  });

  it("enforces PlayerContext auto-skip circuit breaker, foreground sync throttle, and timer request guard", () => {
    const ctxPath = path.resolve(process.cwd(), "src/context/PlayerContext.tsx");
    const src = fs.readFileSync(ctxPath, "utf8");

    expect(src).toContain("createAutoSkipGuard({ maxSkips: 3, windowMs: 12_000 })");
    expect(src).toContain("lastForegroundNativeSyncAtRef");
    expect(src).toContain("playRequestIdRef.current !== capturedPlayReqId");
    expect(src).toContain("state.autoSkipHalted");
  });
});
