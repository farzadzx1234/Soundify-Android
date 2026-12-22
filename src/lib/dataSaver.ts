export const DATA_SAVER_STORAGE_KEY = "soundify_data_saver_v1";
export const DATA_SAVER_EVENT = "soundify:data-saver-changed";

let cachedDataSaverValue: boolean | null = null;

function readDataSaverFromStorage(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DATA_SAVER_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function getDataSaverEnabled(): boolean {
  if (typeof window === "undefined") return false;
  if (cachedDataSaverValue === null) {
    cachedDataSaverValue = readDataSaverFromStorage();
  }
  return cachedDataSaverValue;
}

export function setDataSaverEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  cachedDataSaverValue = next;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DATA_SAVER_STORAGE_KEY, next ? "1" : "0");
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent<boolean>(DATA_SAVER_EVENT, { detail: next }));
  } catch {}
}

export function subscribeDataSaver(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onChange = () => {
    cachedDataSaverValue = readDataSaverFromStorage();
    listener();
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === DATA_SAVER_STORAGE_KEY) {
      onChange();
    }
  };
  window.addEventListener(DATA_SAVER_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(DATA_SAVER_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Resets in-memory cache (for unit tests).
 */
export function _resetDataSaverCacheForTests(): void {
  cachedDataSaverValue = null;
}

import { useSyncExternalStore } from "react";

export function useDataSaverEnabled(): boolean {
  return useSyncExternalStore(
    subscribeDataSaver,
    getDataSaverEnabled,
    () => false,
  );
}
