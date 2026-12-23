import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { splitTrackArtists } from "@/lib/artistResolver";

describe("Phase 4 — Multi-artist detection & dotted name preservation", () => {
  it("splits standard collaboration delimiters (&, comma, Persian comma, x, ×, slash, semicolon, plus, pipe, dot)", () => {
    expect(splitTrackArtists("Shayea & Ho3ein")).toEqual(["Shayea", "Ho3ein"]);
    expect(splitTrackArtists("Arta and Vinak")).toEqual(["Arta", "Vinak"]);
    expect(splitTrackArtists("Arta AND Vinak")).toEqual(["Arta", "Vinak"]);
    expect(splitTrackArtists("Ax and the Hatchetmen")).toEqual(["Ax and the Hatchetmen"]);
    expect(splitTrackArtists("Yas, Hichkas، Bahram")).toEqual(["Yas", "Hichkas", "Bahram"]);
    expect(splitTrackArtists("Putak x Khalse")).toEqual(["Putak", "Khalse"]);
    expect(splitTrackArtists("Sijal × Alireza JJ")).toEqual(["Sijal", "Alireza JJ"]);
    expect(splitTrackArtists("Leito / Sijal; Behzad")).toEqual(["Leito", "Sijal", "Behzad"]);
    expect(splitTrackArtists("Mehrad Hidden + Saman Wilson | Sohrab MJ")).toEqual([
      "Mehrad Hidden",
      "Saman Wilson",
      "Sohrab MJ",
    ]);
    expect(splitTrackArtists("Shayea . Ho3ein")).toEqual(["Shayea", "Ho3ein"]);
    expect(splitTrackArtists("Shayea.Ho3ein")).toEqual(["Shayea", "Ho3ein"]);
    expect(splitTrackArtists("یاس و هیچکس")).toEqual(["یاس", "هیچکس"]);
  });

  it("extracts featured artists from title parentheses and brackets", () => {
    expect(splitTrackArtists("Ho3ein", "Sobh Zohr Shab (feat. Shayea & Pishro)")).toEqual([
      "Ho3ein",
      "Shayea",
      "Pishro",
    ]);
    expect(splitTrackArtists("Eminem", "Track Name [ft. J. Cole]")).toEqual([
      "Eminem",
      "J. Cole",
    ]);
  });

  it("preserves dotted artist names and initials without breaking them apart", () => {
    expect(splitTrackArtists("Dr. Dre")).toEqual(["Dr. Dre"]);
    expect(splitTrackArtists("Dr. Dre & Snoop Dogg")).toEqual(["Dr. Dre", "Snoop Dogg"]);
    expect(splitTrackArtists("A.R. Rahman")).toEqual(["A.R. Rahman"]);
    expect(splitTrackArtists("J. Cole feat. B.o.B")).toEqual(["J. Cole", "B.o.B"]);
    expect(splitTrackArtists("M.I.A.")).toEqual(["M.I.A."]);
    expect(splitTrackArtists("T.I. x N.W.A")).toEqual(["T.I.", "N.W.A"]);
  });

  it("deduplicates repeated names and ignores aggregator channels when real artists exist", () => {
    expect(splitTrackArtists("Shayea & shayea & Radio Javan")).toEqual(["Shayea"]);
    expect(splitTrackArtists("Yas - Topic")).toEqual(["Yas"]);
  });

  it("does not split Persian words containing the letter و inside the word", () => {
    expect(splitTrackArtists("سروش هیچکس")).toEqual(["سروش هیچکس"]);
    expect(splitTrackArtists("پوریا پوتک")).toEqual(["پوریا پوتک"]);
  });

  it("renders LiquidGlassArtistPickerSheet as a native <dialog> via showModal() so it stays above Now Playing", () => {
    const pickerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/liquidglass/LiquidGlassArtistPickerSheet.tsx"),
      "utf8",
    );
    expect(pickerSrc).toContain("<dialog");
    expect(pickerSrc).toContain("showModal()");
    expect(pickerSrc).not.toContain("createPortal(");
  });
});
