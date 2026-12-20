import { describe, expect, it } from "vitest";
import {
  clearMiniPlayerCoverOrigin,
  computeFlipCoverTransform,
  consumeMiniPlayerCoverOrigin,
  peekMiniPlayerCoverOrigin,
} from "@/liquidglass/playerTransitionOrigin";

describe("Phase 2 — FLIP cover morph math", () => {
  it("computes accurate translate3d + scale3d from mini cover rect to hero rect", () => {
    const from = { left: 280, top: 760, width: 40, height: 40 };
    const to = { left: 0, top: 0, width: 400, height: 500 };
    const res = computeFlipCoverTransform(from, to);

    expect(res.dx).toBe(280);
    expect(res.dy).toBe(760);
    expect(res.sx).toBeCloseTo(0.1, 4);
    expect(res.sy).toBeCloseTo(0.08, 4);
    expect(res.fromTransform).toContain("translate3d(280.00px, 760.00px, 0)");
    expect(res.fromTransform).toContain("scale3d(0.1000, 0.0800, 1)");
    expect(res.toTransform).toBe("translate3d(0, 0, 0) scale3d(1, 1, 1)");
  });

  it("clamps zero-sized target rects safely without Infinity or NaN", () => {
    const res = computeFlipCoverTransform(
      { left: 10, top: 20, width: 40, height: 40 },
      { left: 0, top: 0, width: 0, height: 0 },
    );
    expect(Number.isFinite(res.sx)).toBe(true);
    expect(Number.isFinite(res.sy)).toBe(true);
    expect(res.sx).toBeGreaterThanOrEqual(0.05);
    expect(res.sy).toBeGreaterThanOrEqual(0.05);
  });

  it("returns null when no pending origin exists", () => {
    clearMiniPlayerCoverOrigin();
    expect(peekMiniPlayerCoverOrigin()).toBeNull();
    expect(consumeMiniPlayerCoverOrigin()).toBeNull();
  });
});
