import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const LYRICS_JAVA = fs.readFileSync(
  path.resolve(ROOT, "android/app/src/main/java/com/soundify/app/media/LyricsDirectPlugin.java"),
  "utf8",
);
const YT_JAVA = fs.readFileSync(
  path.resolve(ROOT, "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
  "utf8",
);

function extractCueRegex(): RegExp {
  const m = LYRICS_JAVA.match(/YT_NON_VOCAL_CUE_PATTERN\s*=\s*Pattern\.compile\(\s*"((?:\\.|[^"\\])*)"/);
  if (!m) throw new Error("YT_NON_VOCAL_CUE_PATTERN not found");
  const javaPattern = JSON.parse(`"${m[1]}"`) as string;
  return new RegExp(javaPattern, "giu");
}

function cleanCaptionLine(raw: string): string {
  const re = extractCueRegex();
  let s = raw.replace(/[\u266A\u266B\u266C\u{1F3B5}\u{1F3B6}]+/gu, " ");
  s = s.replace(re, " ");
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/^(?:>>+|>\s*|[-\u2022]\s+)+/, "").trim();
  return /[\p{L}\p{N}]/u.test(s) ? s : "";
}

function maskMatches(chars: string[], re: RegExp, source: string) {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    for (let i = m.index; i < m.index + m[0].length; i++) {
      chars[i] = " ";
    }
  }
}

interface Seg {
  tOffsetMs?: number;
  utf8: string;
}

function simulateJson3Events(events: Array<{ tStartMs: number; segs: Seg[] }>): Array<{ timeMs: number; text: string }> {
  const noteRe = /[\u266A\u266B\u266C\u{1F3B5}\u{1F3B6}]+/gu;
  const cueRe = extractCueRegex();
  const out: Array<{ timeMs: number; text: string }> = [];
  let lastText = "";
  let lastMs = -10_000;

  const flush = (baseMs: number, lineSegs: Array<{ offsetMs: number; text: string }>) => {
    if (lineSegs.length === 0) return;
    let joined = "";
    const ranges: Array<{ start: number; end: number; offsetMs: number }> = [];
    for (const seg of lineSegs) {
      const start = joined.length;
      joined += seg.text;
      ranges.push({ start, end: joined.length, offsetMs: seg.offsetMs });
    }
    const cleaned = cleanCaptionLine(joined);
    if (!cleaned) return;
    const masked = [...joined];
    maskMatches(masked, noteRe, joined);
    maskMatches(masked, cueRe, joined);
    const firstIdx = masked.findIndex((ch) => /[\p{L}\p{N}]/u.test(ch));
    let offsetMs = 0;
    if (firstIdx >= 0) {
      const hit = ranges.find((r) => firstIdx >= r.start && firstIdx < r.end);
      offsetMs = hit?.offsetMs ?? 0;
    }
    const timeMs = Math.max(0, baseMs + offsetMs);
    if (cleaned === lastText && Math.abs(timeMs - lastMs) < 1500) return;
    out.push({ timeMs, text: cleaned });
    lastText = cleaned;
    lastMs = timeMs;
  };

  for (const ev of events) {
    let cur: Array<{ offsetMs: number; text: string }> = [];
    for (const seg of ev.segs) {
      const offsetMs = Math.max(0, seg.tOffsetMs ?? 0);
      const norm = seg.utf8.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      const parts = norm.split("\n");
      for (let i = 0; i < parts.length; i++) {
        if (parts[i].length > 0) cur.push({ offsetMs, text: parts[i] });
        if (i < parts.length - 1) {
          flush(ev.tStartMs, cur);
          cur = [];
        }
      }
    }
    flush(ev.tStartMs, cur);
  }
  return out;
}

describe("v1.4.23 YouTube caption segment-offset sync, SRV3 preservation & duration matching", () => {
  it("tracks segs[].tOffsetMs, splits embedded newlines, and preserves SRV3 <s> whitespace/offsets", () => {
    expect(LYRICS_JAVA).toContain("private static TimedLine buildTimedLineFromCaptionSegments(");
    expect(LYRICS_JAVA).toContain("private static void appendCaptionSegmentsAsLines(");
    expect(LYRICS_JAVA).toContain('seg.optLong("tOffsetMs", 0L)');
    expect(LYRICS_JAVA).toContain("YT_SRV3_S_PATTERN");
    expect(LYRICS_JAVA).toContain("YT_SRV3_S_OFFSET_PATTERN");
    expect(LYRICS_JAVA).toContain("private static String decodeHtmlEntitiesPreserveWhitespace(");
    expect(LYRICS_JAVA).toContain("String segText = decodeHtmlEntitiesPreserveWhitespace(sm.group(2));");
  });

  it("skips tlang= auto-translated tracks, prefers script-matching original language, and scores videoDurationSec", () => {
    expect(LYRICS_JAVA).toContain('boolean isTranslated = baseUrl.contains("tlang=");');
    expect(LYRICS_JAVA).toContain("boolean preferPersian = PERSIAN_ARABIC_SCRIPT_PATTERN.matcher(meta).find();");
    expect(LYRICS_JAVA).toContain('JSONObject videoDetails = json.optJSONObject("videoDetails");');
    expect(LYRICS_JAVA).toContain('return new LyricsCandidate("youtube-captions", true, lrc, "", title, artist, syncedCount, isAsr ? 8 : 6, videoDurationSec);');
    expect(LYRICS_JAVA).toContain("String metaKey = baseMetaKey + \"|d\" + durBucket;");
    expect(LYRICS_JAVA).toContain("scoreLyricsCandidate(ytFallback, title, artist, durationSec) >= 10.0");
  });

  it("tightens YouTube fallback video duration matching to 18s and prioritizes Topic/Official Audio over Music Video", () => {
    expect(YT_JAVA).toContain("if (hintDurationSec > 20 && candDur > 20 && Math.abs(candDur - hintDurationSec) > 18) continue;");
    expect(YT_JAVA).toContain("score += Math.abs(candDur - hintDurationSec) * 4;");
    expect(YT_JAVA).toContain('if (candArtist.toLowerCase(Locale.ROOT).endsWith("- topic")) {');
    expect(YT_JAVA).toContain("score -= 28;");
    expect(YT_JAVA).toContain('if (lowerTitle.contains("official audio")) {');
    expect(YT_JAVA).toContain("score -= 26;");
    expect((YT_JAVA.match(/conn\.disconnect\(\)/g) ?? []).length).toBe(2);
  });

  it("correctly shifts timestamps past stripped [موسیقی] cues, split cues, and embedded newlines", () => {
    const parsed = simulateJson3Events([
      {
        tStartMs: 0,
        segs: [
          { utf8: "[موسیقی]" },
          { utf8: " به", tOffsetMs: 14820 },
          { utf8: " این", tOffsetMs: 15060 },
          { utf8: " زندگی", tOffsetMs: 15380 },
        ],
      },
      {
        tStartMs: 20000,
        segs: [
          { utf8: "[صدای" },
          { utf8: " آواز]", tOffsetMs: 400 },
          { utf8: " اعتبار نیست", tOffsetMs: 4600 },
        ],
      },
      {
        tStartMs: 31000,
        segs: [
          { utf8: "خط اول" },
          { utf8: "\n", tOffsetMs: 2800 },
          { utf8: "خط دوم", tOffsetMs: 3150 },
        ],
      },
    ]);

    expect(parsed).toEqual([
      { timeMs: 14820, text: "به این زندگی" },
      { timeMs: 24600, text: "اعتبار نیست" },
      { timeMs: 31000, text: "خط اول" },
      { timeMs: 34150, text: "خط دوم" },
    ]);
  });
});
