import { describe, expect, it } from "vitest";
import { detectTrackExplicit } from "@/lib/explicitContent";

describe("Smart Explicit Content Detection ([E] Badge)", () => {
  it("prioritizes authoritative isExplicit / explicit source flags", () => {
    expect(detectTrackExplicit({ title: "STARGAZING", titleFa: "STARGAZING", album: "ASTROWORLD", genre: "Hip-Hop", isExplicit: true })).toBe(true);
    expect(detectTrackExplicit({ title: "STARGAZING", titleFa: "STARGAZING", album: "ASTROWORLD", genre: "Hip-Hop", explicit: true })).toBe(true);
  });

  it("respects Clean / Radio Edit overrides even if source flags explicit", () => {
    expect(detectTrackExplicit({ title: "SICKO MODE (Clean Version)", titleFa: "", album: "", genre: "", isExplicit: true })).toBe(false);
    expect(detectTrackExplicit({ title: "Starboy (Radio Edit)", titleFa: "", album: "", genre: "", explicit: true })).toBe(false);
  });

  it("detects explicit markers & profanity in English and Persian titles and lyrics", () => {
    expect(detectTrackExplicit({ title: "Burn This Shit Down", titleFa: "", album: "", genre: "" })).toBe(true);
    expect(detectTrackExplicit({ title: "Song [Explicit]", titleFa: "", album: "", genre: "" })).toBe(true);
    expect(detectTrackExplicit({ title: "آهنگ عادی", titleFa: "آهنگ عادی", album: "", genre: "" })).toBe(false);
    expect(
      detectTrackExplicit(
        { title: "Normal Name", titleFa: "نام عادی", album: "", genre: "" },
        [{ timeMs: 1000, text: "I don't give a fuck anymore" }],
      ),
    ).toBe(true);
    expect(
      detectTrackExplicit(
        { title: "ترک رپ", titleFa: "ترک رپ", album: "", genre: "" },
        [{ timeMs: 1000, text: "اینجا پر از لاشی و حرف زشت" }],
      ),
    ).toBe(true);
  });
});
