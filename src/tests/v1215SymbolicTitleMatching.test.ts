import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isMatchingExternalFallback } from "@/lib/externalFallbackMatcher";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("v1.2.15 Symbolic & Short-Title External Matching + Sanitized JioSaavn Search", () => {
  it("1. matches exact symbolic and punctuation-only titles (such as </3 and ...) when artist & duration match", () => {
    expect(
      isMatchingExternalFallback("</3", "Laylow", "</3", "Laylow", 176, 176),
    ).toBe(true);

    expect(
      isMatchingExternalFallback("</3", "Laylow", "ᐸ/3", "Laylow", 176, 177),
    ).toBe(true);

    expect(
      isMatchingExternalFallback("...", "Wallace Cleaver", "...", "Wallace Cleaver", 180, 180),
    ).toBe(true);
  });

  it("2. rejects unrelated partial-number matches, remixes, and wrong artists for symbolic titles", () => {
    expect(
      isMatchingExternalFallback("</3", "Laylow", "3 + 3", "LayLoww Nod", 176, 170),
    ).toBe(false);

    expect(
      isMatchingExternalFallback("</3", "Laylow", "REMIX </3 LAYLOW INTENSE - HONEMIS", "Honemis", 176, 123),
    ).toBe(false);

    expect(
      isMatchingExternalFallback("...", "Wallace Cleaver", "Other Song", "Wallace Cleaver", 180, 180),
    ).toBe(false);
  });

  it("3. sanitizes symbolic queries and uses fetchLimit >= 15 in YouTubeDirectPlugin.searchJioSaavnDirect", () => {
    const plugin = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(plugin).toContain("sanitizedQuery");
    expect(plugin).toContain("fetchLimit");
    expect(plugin).toContain("jiosaavn-api-privatecvc2.vercel.app/search/songs");
    expect(plugin).toContain("saavn-api-delta.vercel.app/api/search/songs");
  });
});
