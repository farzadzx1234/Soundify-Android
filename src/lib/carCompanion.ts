"use client";

import { useSyncExternalStore } from "react";
import { isAndroidNative } from "./androidBridge";

export const CAR_DISPLAY_MODE_KEY = "soundify_car_display_mode";
const CAR_DISPLAY_EVENT = "soundify-car-display-change";

export interface CarEnvironmentInfo {
  isCarHeadUnit: boolean;
  likelyCarMonitor: boolean;
  uiModeCar: boolean;
  hasAutomotiveFeature: boolean;
  bluetoothSupported: boolean;
  bluetoothEnabled: boolean;
  bluetoothPermissionGranted: boolean;
  connected: boolean;
  connectedDeviceName: string;
}

export interface PairedBluetoothDevice {
  name: string;
  address: string;
}

export interface CompanionTrackPayload {
  id: string;
  title: string;
  artist: string;
  album: string;
  positionMs: number;
  durationMs: number;
  isPlaying: boolean;
  lyricsLrc: string;
  coverBase64: string;
}

interface CarCompanionNativePlugin {
  detectCarEnvironment?: () => Promise<CarEnvironmentInfo>;
  requestBluetoothPermission?: () => Promise<{ granted: boolean }>;
  listPairedDevices?: () => Promise<{ devices?: PairedBluetoothDevice[] }>;
  startCompanionHost?: () => Promise<{ started: boolean }>;
  connectToPhone?: (opts: { address: string }) => Promise<{ connecting: boolean }>;
  broadcastTrackState?: (payload: CompanionTrackPayload) => Promise<void>;
  sendCompanionCommand?: (opts: { command: "PLAY" | "PAUSE" | "NEXT" | "PREV" }) => Promise<void>;
  disconnectCompanion?: () => Promise<void>;
  addListener?: (
    eventName: string,
    cb: (data: Record<string, unknown>) => void,
  ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
}

export function getCarCompanionNative(): CarCompanionNativePlugin | null {
  if (!isAndroidNative() || typeof window === "undefined") return null;
  const plugins = window.Capacitor?.Plugins as Record<string, unknown> | undefined;
  return (plugins?.CarCompanionPlugin as CarCompanionNativePlugin) || null;
}

export function getCarDisplayMode(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(CAR_DISPLAY_MODE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setCarDisplayMode(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CAR_DISPLAY_MODE_KEY, String(enabled));
    window.dispatchEvent(new Event(CAR_DISPLAY_EVENT));
  } catch {}
}

export function useCarDisplayMode(): [boolean, (next: boolean) => void] {
  const active = useSyncExternalStore(
    (onStoreChange) => {
      if (typeof window === "undefined") return () => {};
      const onStorage = (e: StorageEvent) => {
        if (e.key === CAR_DISPLAY_MODE_KEY) onStoreChange();
      };
      window.addEventListener("storage", onStorage);
      window.addEventListener(CAR_DISPLAY_EVENT, onStoreChange);
      return () => {
        window.removeEventListener("storage", onStorage);
        window.removeEventListener(CAR_DISPLAY_EVENT, onStoreChange);
      };
    },
    getCarDisplayMode,
    () => false,
  );
  return [active, setCarDisplayMode];
}
