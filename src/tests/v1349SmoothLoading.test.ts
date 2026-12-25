import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const readRel = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

describe("v1.3.49 Smooth 120Hz Loading Animations", () => {
  it("uses a single continuous scale3d fill and separates backdrop opacity from content transform in AppLaunchSplash", () => {
    const splash = readRel("src/components/AppLaunchSplash.tsx");

    expect(splash).toContain("const [ready, setReady] = useState(false);");
    expect(splash).toContain("setReady(true);");
    expect(splash).toContain("scale3d(0.03, 1, 1)");
    expect(splash).toContain("scale3d(1, 1, 1)");
    expect(splash).toContain("soundifyLaunchSheen");
    expect(splash).toContain("translate3d(-120%, 0, 0)");
    expect(splash).toContain("translate3d(260%, 0, 0)");
    // No multi-stop braking keyframes
    expect(splash).not.toContain("35% {");
    expect(splash).not.toContain("70% {");
    // Backdrop container only transitions opacity (no full-screen scale re-rasterization)
    expect(splash).toContain('style={{ contain: "strict" }}');
    expect(splash).toContain("transition-opacity duration-[480ms]");
    expect(splash).toContain("prefers-reduced-motion: reduce");
    expect(splash).toContain("!reducedMotion");
  });

  it("uses compositor-only translate3d for sf-shimmer and pauses loading animations in background", () => {
    const css = readRel("src/app/globals.css");

    expect(css).toContain('html[data-app-state="background"] .sf-skeleton-shimmer,');
    expect(css).toContain('html[data-app-state="background"] .sf-progress-indeterminate,');
    expect(css).toContain("transform: translate3d(-100%, 0, 0);");
    expect(css).toContain("transform: translate3d(100%, 0, 0);");
    expect(css).toContain("animation: sf-shimmer 1.6s cubic-bezier(0.4, 0, 0.2, 1) infinite;");
    expect(css).toContain("animation: sf-progress-slide 1.35s cubic-bezier(0.37, 0, 0.23, 1) infinite;");
  });
});
