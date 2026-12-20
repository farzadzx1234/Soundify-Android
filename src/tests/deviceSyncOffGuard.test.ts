import { describe, expect, it } from "vitest";
import {
  buildDeviceRegistrationActiveFlag,
  buildHeartbeatPayload,
} from "@/context/DeviceSyncContext";

describe("Phase 3 — Device Sync OFF prevents ghost-playing broadcasts", () => {
  it("forces isActive: false when sync is disabled even if device was previously active", () => {
    expect(buildDeviceRegistrationActiveFlag(false, true)).toBe(false);
    expect(buildDeviceRegistrationActiveFlag(false, false)).toBe(false);
    expect(buildDeviceRegistrationActiveFlag(true, true)).toBe(true);
    expect(buildDeviceRegistrationActiveFlag(true, false)).toBeUndefined();
  });

  it("clears track and isPlaying from heartbeat payload when sync is disabled", () => {
    const payload = buildHeartbeatPayload({
      deviceId: "phone-1",
      isSyncEnabled: false,
      isLocalActive: true,
      state: {
        activeDeviceId: "phone-1",
        trackId: "track-99",
        track: { id: "track-99", title: "Demo", artistName: "Artist" } as import("@/lib/types").Track,
        isPlaying: true,
        currentTime: 42,
        duration: 180,
        volume: 0.9,
        repeat: "off",
        shuffle: false,
        updatedAt: Date.now(),
      },
    });

    expect(payload.trackId).toBeNull();
    expect(payload.track).toBeNull();
    expect(payload.isPlaying).toBe(false);
    expect(payload.currentTime).toBe(0);
  });

  it("broadcasts track and isPlaying when sync is enabled and this device is active", () => {
    const payload = buildHeartbeatPayload({
      deviceId: "phone-1",
      isSyncEnabled: true,
      isLocalActive: true,
      state: {
        activeDeviceId: "phone-1",
        trackId: "track-42",
        track: null,
        isPlaying: true,
        currentTime: 18.5,
        duration: 200,
        volume: 0.8,
        repeat: "off",
        shuffle: false,
        updatedAt: Date.now(),
      },
    });

    expect(payload.trackId).toBe("track-42");
    expect(payload.isPlaying).toBe(true);
    expect(payload.currentTime).toBe(18.5);
  });
});
