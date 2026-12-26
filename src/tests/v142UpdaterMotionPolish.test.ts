import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Updater & PullToRefresh smooth GPU motion polish", () => {
  it("adds 3-stage stepper, live SVG progress ring, ETA readout, sheen, aura, and snappy buttons to AppUpdateDialog", () => {
    const src = read("src/components/AppUpdateDialog.tsx");
    expect(src).not.toContain("from-emerald-500");
    expect(src).toContain("formatEta");
    expect(src).toContain("squirclePath");
    expect(src).toContain("pathLength={100}");
    expect(src).toContain("sf-update-icon-aura");
    expect(src).toContain("sf-update-ring-sweep");
    expect(src).not.toContain('r="29"');
    expect(src).toContain("sf-update-arrow-bob");
    expect(src).toContain("sf-update-step-pulse");
    expect(src).toContain("sf-update-progress-sheen");
    expect(src).toContain("sf-update-state-in");
    expect(src).toContain('["دریافت", "بررسی", "نصب"]');
    expect(src).toContain("در حال به‌روزرسانی ساندیفای");
    expect(src).toContain("transition-[transform,opacity,background-color] duration-[160ms]");
    expect(src).toContain('role="progressbar"');
    expect(src).toContain("scaleX(");
  });

  it("defines compositor-only update keyframes paused in background and disabled under reduced motion", () => {
    const css = read("src/app/globals.css");
    for (const name of [
      "sf-update-sheen",
      "sf-update-aura",
      "sf-update-arrow-bob",
      "sf-update-step-pulse",
      "sf-update-state-in",
      "sf-update-ring-spin",
      "sf-update-ring-sweep",
    ]) {
      expect(css, name).toContain(`@keyframes ${name}`);
    }
    const bgStart = css.indexOf('html[data-app-state="background"] .sf-skeleton-shimmer');
    const bgSlice = css.slice(bgStart, bgStart + 560);
    for (const cls of [
      ".sf-update-progress-sheen",
      ".sf-update-icon-aura",
      ".sf-update-arrow-bob",
      ".sf-update-step-pulse",
      ".sf-update-ring-spin",
      ".sf-update-ring-sweep",
    ]) {
      expect(bgSlice, `bg pause ${cls}`).toContain(cls);
    }
    const rmStart = css.lastIndexOf("@media (prefers-reduced-motion: reduce)");
    const rmSlice = css.slice(rmStart);
    for (const cls of [
      ".sf-update-progress-sheen",
      ".sf-update-icon-aura",
      ".sf-update-arrow-bob",
      ".sf-update-step-pulse",
      ".sf-update-state-in",
      ".sf-update-ring-spin",
      ".sf-update-ring-sweep",
    ]) {
      expect(rmSlice, `reduced-motion ${cls}`).toContain(cls);
    }
  });

  it("interpolates PullToRefresh inner pill scale and adds active glow halo without overlap", () => {
    const src = read("src/components/PullToRefresh.tsx");
    expect(src).toContain("pillRef");
    expect(src).toContain("scale3d(${scale.toFixed(3)}, ${scale.toFixed(3)}, 1)");
    expect(src).toContain("sf-update-icon-aura");
    expect(src).toContain("border-indigo-400/35");
    expect(src).toContain("translate3d(0, ${damped - 44}px, 0)");
    expect(src).toContain("translate3d(0, ${damped}px, 0)");
    expect(src).toContain("translate3d(0, -44px, 0)");
  });
});
