import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseRemoteCommand } from "@/lib/typeGuards";
import { isDeviceLocalOnlyTrack } from "@/lib/trackIdentity";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.2.36 Light Mode LyricShareStudioModal contrast & hardened local track relay", () => {
  it("portals LyricShareStudioModal to document.body and syncs NavigationBar contrast", () => {
    const modal = readRepoFile("src/components/LyricShareStudioModal.tsx");
    expect(modal).toContain('import { createPortal } from "react-dom"');
    expect(modal).toContain("createPortal(");
    expect(modal).toContain("document.body");
    expect(modal).toContain('"NavigationBar"');
    expect(modal).toContain("syncAndroidSystemBarsStyle");

    const themeContext = readRepoFile("src/context/ThemeContext.tsx");
    expect(themeContext).toContain('bar?: "StatusBar" | "NavigationBar"');
  });

  it("hardens MediaStorePlugin.uploadLocalRelayTrack with SSRF & canonical path allowlists and size caps", () => {
    const javaPlugin = readRepoFile(
      "android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java",
    );
    expect(javaPlugin).toContain("uploadLocalRelayTrack");
    expect(javaPlugin).toContain("isAllowedRelayUploadUrl");
    expect(javaPlugin).toContain("isAllowedLocalAudioFile");
    expect(javaPlugin).toContain("MAX_RELAY_AUDIO_BYTES");
    expect(javaPlugin).toContain("MAX_RELAY_COVER_BYTES");
    expect(javaPlugin).toContain("/api/devices/local-relay");
  });

  it("attaches JWT query auth to /api/devices/local-relay/ URLs in mobileBackend", () => {
    const mobileBackend = readRepoFile("src/lib/mobileBackend.ts");
    expect(mobileBackend).toContain("/api/devices/local-relay/");
    expect(mobileBackend).toContain("token=");
  });

  it("parses REQUEST_LOCAL_RELAY command and keeps relay-* tracks transferable across devices", () => {
    const parsed = parseRemoteCommand("REQUEST_LOCAL_RELAY", {
      requesterDeviceId: "dev-web-1",
      fromDeviceId: "dev-web-1",
      targetDeviceId: "dev-phone-1",
    });
    expect(parsed).toEqual({
      type: "REQUEST_LOCAL_RELAY",
      requesterDeviceId: "dev-web-1",
    });

    expect(
      isDeviceLocalOnlyTrack(
        {
          id: "relay-abc123",
          album: "Local Music",
          audioUrl: "/api/devices/local-relay/abc123/audio?exp=999&sig=deadbeef",
        },
        "relay-abc123",
      ),
    ).toBe(false);

    expect(
      isDeviceLocalOnlyTrack(
        {
          id: "device-track-1",
          album: "Local Music",
          audioUrl: "content://media/external/audio/media/42",
        },
        "device-track-1",
      ),
    ).toBe(true);
  });

  it("wires uploadNativeLocalRelayTrack and REQUEST_LOCAL_RELAY inside DeviceSyncContext", () => {
    const deviceSync = readRepoFile("src/context/DeviceSyncContext.tsx");
    expect(deviceSync).toContain("uploadNativeLocalRelayTrack");
    expect(deviceSync).toContain('"REQUEST_LOCAL_RELAY"');
  });
});
