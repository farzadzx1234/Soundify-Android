import { afterEach, describe, expect, it, vi } from "vitest";
import { setAppForegroundState, startForegroundInterval } from "@/lib/androidBridge";
import { sheetSpringFrames } from "@/liquidglass/motion";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setAppForegroundState(true);
});

describe("screen-off timers and player motion", () => {
  it("parks the timer on either lifecycle signal and resumes only once", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const page = Object.assign(new EventTarget(), {
      hidden: false,
      documentElement: { getAttribute: () => null, setAttribute: () => {} },
    });
    vi.stubGlobal("document", page);
    const tick = vi.fn();
    const stop = startForegroundInterval(tick, 100);
    vi.advanceTimersByTime(100);
    setAppForegroundState(false);
    expect(vi.getTimerCount()).toBe(0);
    page.hidden = true;
    setAppForegroundState(true);
    expect(vi.getTimerCount()).toBe(0);
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    setAppForegroundState(true);
    vi.advanceTimersByTime(100);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
    page.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([[84, 0, 130], [100, 800, 920], [400, 0, -1200]])(
    "lands at the exact spring destination from %i to %i",
    (start, target, velocity) => {
      const { positions, duration } = sheetSpringFrames(start, target, velocity);
      expect(positions[0]).toBe(start);
      expect(positions.at(-1)).toBe(target);
      expect(positions.every((y) => Number.isFinite(y) && y >= 0)).toBe(true);
      expect(duration).toBeLessThanOrEqual(1000);
    },
  );
});
