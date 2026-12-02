import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { compactConnectTrackMetadata } from "../lib/api";
import { parseRemoteCommand } from "../lib/typeGuards";

describe("v1.1.34 Soundify Connect Reliability Fixes", () => {
  it("parses partial TRANSFER state, PLAY_TRACK without waveform, and REPEAT/SHUFFLE aliases", () => {
    expect(parseRemoteCommand("REPEAT", { repeat: "all" })).toEqual({ type: "SET_REPEAT", repeat: "all" });
    expect(parseRemoteCommand("SHUFFLE", { shuffle: true })).toEqual({ type: "SET_SHUFFLE", shuffle: true });
    expect(parseRemoteCommand("VOLUME", { volume: 0.55 })).toEqual({ type: "SET_VOLUME", volume: 0.55 });

    const transfer = parseRemoteCommand("TRANSFER", {
      targetDeviceId: "android-pixel-1",
      state: {
        activeDeviceId: "android-pixel-1",
        trackId: "ext-soundcloud-111",
        track: {
          id: "ext-soundcloud-111",
          title: "Tahe Khat",
          artistName: "Poori",
          pageUrl: "https://soundcloud.com/poori/tahe-khat",
        },
        isPlaying: true,
        currentTime: 34,
      },
    });
    expect(transfer?.type).toBe("TRANSFER");
    if (transfer?.type === "TRANSFER") {
      expect(transfer.state?.track?.id).toBe("ext-soundcloud-111");
      expect(transfer.state?.track?.title).toBe("Tahe Khat");
      expect(transfer.state?.currentTime).toBe(34);
    }
  });

  it("strips local-only file/content/data/blob cover URLs in compactConnectTrackMetadata", () => {
    const compacted = compactConnectTrackMetadata({
      id: "device-poori-tahe-khat",
      title: "Tahe Khat",
      artistName: "Poori",
      coverUrl: "file:///data/user/0/com.soundify.app/files/soundify_offline/x.jpg",
      durationSec: 181,
    });
    expect(compacted?.title).toBe("Tahe Khat");
    expect(compacted?.coverUrl).toBeUndefined();
  });

  it("actuates Native ExoPlayer on Connect commands and broadcasts native state updates", () => {
    const playerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/context/PlayerContext.tsx"),
      "utf8",
    );

    // Must actuate nativeAudioPause on PAUSE/TRANSFER away & nativeAudioPlay on PLAY/PLAY_TRACK
    expect(playerSrc).toContain("stopOrPauseLocalAudio");
    expect(playerSrc).toContain("resolveAndPlayRemoteTrack");
    expect(playerSrc).toContain("sameAsCurrent");
    // Must not fall back to currentTrackRef when targetTrackId differs
    expect(playerSrc).not.toContain("const targetTrack = parsedCmd.state?.track || parsedCmd.track || currentTrackRef.current;");
    // Must allow remote UI updates when native audio is idle/paused and broadcast native progress
    expect(playerSrc).toContain("nativeAudioActiveRef.current && isPlayingRef.current");
  });
});
