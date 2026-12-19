import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.2.47 Spotify non-occluded WebView & 429 bail-out, SoundCloud OAuth auto-refresh & public fallback", () => {
  it("keeps hidden headless Spotify & SoundCloud WebViews in-viewport behind app content to prevent Chromium occlusion throttling", () => {
    const plugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java");
    expect(plugin).toContain("wv.setAlpha(0.01f);");
    expect(plugin).toContain("decor.addView(wv, 0, new ViewGroup.LayoutParams(1280, 900));");
    expect(plugin).not.toContain("setTranslationX(-5000f)");
    expect(plugin).not.toContain("wv.setAlpha(0f);");
  });

  it("recovers from expired SoundCloud OAuth HTTP_401 via headless refresh + public fallback and bails out fast on Spotify HTTP_429", () => {
    const plugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java");
    expect(plugin).toContain("refreshSoundCloudOAuthViaWebView");
    expect(plugin).toContain("allowPublicFallback");
    expect(plugin).toContain("spotifyRateLimited");
    expect(plugin).toContain("HTTP_429");
    expect(plugin).toContain('call.getBoolean("force", false)');

    const ts = readRepoFile("src/lib/connectedAccounts.ts");
    expect(ts).toContain("force: Boolean(options?.force)");
  });
});
