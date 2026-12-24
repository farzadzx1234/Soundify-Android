import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SHEET_BACKDROP_CLOSE_MS,
  SHEET_BACKDROP_OPEN_MS,
  SHEET_CLOSE_DURATION_MS,
  SHEET_MAX_UPWARD_OVERDRAG_PX,
  SHEET_OPEN_DELAY_MS,
  SHEET_OPEN_DURATION_MS,
  SHEET_SNAPBACK_DURATION_MS,
  clampSheetUpwardDrag,
} from "@/lib/useSmoothSheetMotion";

describe("v1.3.28 unified smooth sheet motion, drag physics & color cross-fades", () => {
  it("exports weighted, unhurried sheet timing constants with paint-settle grace delay", () => {
    expect(SHEET_OPEN_DELAY_MS).toBeGreaterThanOrEqual(20);
    expect(SHEET_OPEN_DURATION_MS).toBeGreaterThanOrEqual(420);
    expect(SHEET_CLOSE_DURATION_MS).toBeGreaterThanOrEqual(320);
    expect(SHEET_BACKDROP_OPEN_MS).toBeGreaterThanOrEqual(280);
    expect(SHEET_BACKDROP_CLOSE_MS).toBeGreaterThanOrEqual(260);
    expect(SHEET_SNAPBACK_DURATION_MS).toBeGreaterThanOrEqual(340);

    const hookSrc = fs.readFileSync(
      path.resolve(__dirname, "../lib/useSmoothSheetMotion.ts"),
      "utf8",
    );
    expect(hookSrc).toContain("requestAnimationFrame");
    expect(hookSrc).toContain("rubberBand");
    expect(hookSrc).toContain("dataset.sheetMoving");
  });

  it("wires all 8 bottom sheets to useSmoothSheetMotion with touch-none drag handles", () => {
    const sheets = [
      "../components/AppUpdateDialog.tsx",
      "../components/ConnectedPlaylistDetailModal.tsx",
      "../components/DevicePickerPopover.tsx",
      "../liquidglass/LiquidGlassArtistPickerSheet.tsx",
      "../components/PlaylistPickerSheet.tsx",
      "../components/AudioEffectsSheet.tsx",
      "../components/ReplayModal.tsx",
      "../components/DownloadActionSheet.tsx",
    ];
    for (const rel of sheets) {
      const src = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
      expect(src, rel).toContain("useSmoothSheetMotion");
      expect(src, rel).toContain("touch-none");
    }

    const dlSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/DownloadActionSheet.tsx"),
      "utf8",
    );
    expect(dlSrc).not.toContain("setDragY");

    // Regression: backdropRef MUST be a sibling scrim, never wrapping sheetRef
    for (const rel of [
      "../components/ConnectedPlaylistDetailModal.tsx",
      "../liquidglass/LiquidGlassArtistPickerSheet.tsx",
    ]) {
      const src = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
      const bdCloseIdx = src.indexOf('data-sheet-backdrop="true"');
      expect(bdCloseIdx, rel).toBeGreaterThan(-1);
      const sheetIdx = src.indexOf("ref={sheetRef}", bdCloseIdx);
      expect(sheetIdx, rel).toBeGreaterThan(bdCloseIdx);
    }

    // Playlist sheet should avoid live blur-xl image filter, progressively mount track rows, and avoid contentVisibility thrashing inside a backdrop-filtered sheet
    const plSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/ConnectedPlaylistDetailModal.tsx"),
      "utf8",
    );
    expect(plSrc).not.toContain("blur-xl");
    expect(plSrc).toContain("visibleTracks");
    expect(plSrc).toContain("reportClosing: false");
    expect(plSrc).not.toContain("contentVisibility: \"auto\"");
  });

  it("enables silky theme View Transition cross-fade and 2-layer Now Playing ambient cross-fade", () => {
    const themeSrc = fs.readFileSync(
      path.resolve(__dirname, "../context/ThemeContext.tsx"),
      "utf8",
    );
    expect(themeSrc).toContain("startViewTransition");
    expect(themeSrc).toContain("sf-theme-fading");

    const npSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassNowPlaying.tsx"),
      "utf8",
    );
    expect(npSrc).toContain("ambientLayers");
    expect(npSrc).toContain("sf-ambient-fade-in");
    expect(npSrc).toContain("dragRafRef");
  });

  it("allows dragging from button grabbers, suppresses stray post-drag click, and caps upward over-drag", () => {
    expect(clampSheetUpwardDrag(-500)).toBeGreaterThanOrEqual(-SHEET_MAX_UPWARD_OVERDRAG_PX);
    expect(clampSheetUpwardDrag(-500)).toBeLessThanOrEqual(0);
    expect(clampSheetUpwardDrag(0)).toBe(0);
    expect(clampSheetUpwardDrag(120)).toBe(120);

    const dpSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/DevicePickerPopover.tsx"),
      "utf8",
    );
    expect(dpSrc).toContain('data-sheet-drag-handle="true"');

    const hookSrc = fs.readFileSync(
      path.resolve(__dirname, "../lib/useSmoothSheetMotion.ts"),
      "utf8",
    );
    expect(hookSrc).toContain("data-sheet-drag-handle");
    expect(hookSrc).toContain("onClickCapture");
    expect(hookSrc).toContain("clampSheetUpwardDrag");
  });
});
