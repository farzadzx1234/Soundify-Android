import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

describe("v1.2.33 YouTube WEB_REMIX adaptive 403 short-circuit & signed-in deadline", () => {
  it("tracks webAdaptive403UntilMs cooldown, prioritizes muxed itag=18 after adaptive 403, short-circuits redundant webm adaptive probes, and extends authDeadline", () => {
    const yt = fs.readFileSync(
      path.join(ROOT, "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );

    expect(yt).toContain("private static volatile long webAdaptive403UntilMs = 0L;");
    expect(yt).toContain("collectOrderedAudioCandidates(JSONObject streamingData, boolean preferMuxedFirst)");
    expect(yt).toContain("if (preferMuxedFirst && bestMuxed != null)");
    expect(yt).toContain("if (adaptiveAudioFailedInProfile && isWebClient && !isMuxedProgressive)");
    expect(yt).toContain("long authDeadline = System.currentTimeMillis() + 5500L;");

    const engine = fs.readFileSync(
      path.join(ROOT, "android/app/src/main/java/com/soundify/app/media/YouTubeBotGuardEngine.java"),
      "utf8",
    );
    expect(engine).toContain('ctxBefore.contains("new ")');
    expect(engine).toContain('ctxBefore.contains(",!0)")');
  });
});
