import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { hasMismatchedVersionQualifier, isMatchingExternalFallback } from "@/lib/externalFallbackMatcher";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("v1.2.16 Loading Spinner Cleanup, Zero-Proxy Native Queue, ChunkedDataSource Leak Fix & JioSaavn Recovery", () => {
  it("1. ChunkedDataSource closes upstream unconditionally in close() and resets chunkOpen on open failure", () => {
    const chunked = readRel("android/app/src/main/java/com/soundify/app/media/ChunkedDataSource.java");
    expect(chunked).toContain("chunkOpen = true;\n            try {\n                return upstream.open(dataSpec);");
    expect(chunked).toContain("chunkOpen = false;\n            try {\n                upstream.close();");
    expect(chunked).toContain("public void close() throws IOException");
    // Ensure close() always invokes upstream.close() rather than gating on if (chunkOpen)
    const closeIdx = chunked.indexOf("public void close() throws IOException");
    const closeBody = chunked.slice(closeIdx);
    expect(closeBody).toContain("try {\n            upstream.close();\n        } finally {\n            chunkOpen = false;\n        }");
    expect(closeBody).not.toContain("if (chunkOpen)");
  });

  it("2. SoundifyMediaService enforces isPlayableDirectQueueUrl, strips /api/stream/external in syncNativeQueue, and resolves/delegates unresolved transitions safely", () => {
    const svc = readRel("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(svc).toContain("private boolean isPlayableDirectQueueUrl(final String url)");
    expect(svc).toContain('trimmed.contains("/api/stream/external")');
    expect(svc).toContain("isFailedStreamUrl(trimmed)");
    expect(svc).toContain('if (url.contains("/api/stream/external")) {\n                    url = "";');
    expect(svc).toContain("if (entry == null || !isPlayableDirectQueueUrl(entry.url)) return;");
    expect(svc).toContain("if (isPlayableDirectQueueUrl(target.url))");
    expect(svc).toContain("advanceOrResolveQueueEntryOnMainThread(nextIdx, true, \"next\")");
    expect(svc).toContain("advanceOrResolveQueueEntryOnMainThread(prevIdx, true, \"prev\")");
  });

  it("3. PlayerContext clears isBuffering across fallback finally, native error, 12s watchdog, and avoids dead proxy URLs in native queue snapshot", () => {
    const playerCtx = readRel("src/context/PlayerContext.tsx");
    expect(playerCtx).toContain("if (!recovered && !isStaleFallback()) {\n          setIsBuffering(false);\n          isBufferingRef.current = false;\n        }");
    expect(playerCtx).toContain("void triggerExternalFallback(targetTrack, 0).then((recovered) => {");
    expect(playerCtx).toContain("void triggerExternalFallback(promoted, 0).then((recovered) => {");
    expect(playerCtx).toContain("const directEngine = isYouTubeDirectAvailable();");
    expect(playerCtx).toContain("const cachedDirect = getVerifiedPlayableStream(norm.id)?.url || \"\";");
    expect(playerCtx).toContain(".filter((item) => directEngine || Boolean(item.url));");
    expect(playerCtx).toContain("useDirectMobileEngine && resolvedAudio.includes(\"/api/stream/external\")");
  });

  it("4. tryResolveJioSaavnPipeline includes pickSafeCutsceneOrRelaxedFallback and protects authoritative catalog duration", () => {
    const playerCtx = readRel("src/context/PlayerContext.tsx");
    const jioIdx = playerCtx.indexOf("const tryResolveJioSaavnPipeline");
    const jioBlock = playerCtx.slice(jioIdx, jioIdx + 1700);
    expect(jioBlock).toContain("pickSafeCutsceneOrRelaxedFallback(");
    expect(playerCtx).toContain("isCatalogTrackWithAuthDur");

    // Verify Laylow </3 (176s) matches relaxed fallback even without duration strict 28s lock when duration was corrupted
    expect(isMatchingExternalFallback("</3", "Laylow", "</3", "Laylow", undefined, undefined)).toBe(true);
    expect(hasMismatchedVersionQualifier("</3", "</3")).toBe(false);
    expect(hasMismatchedVersionQualifier("</3", "LayLow (Remix v3)")).toBe(true);
  });
});
