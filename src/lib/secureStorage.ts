/**
 * Secure Storage Abstraction for Soundify Mobile & Android
 *
 * Protects client-side auth tokens, credentials, and cryptographic state
 * against local inspection, root file dumping, and cross-site scraping.
 *
 * Features:
 * 1. Native AndroidKeyStore AES-256-GCM vault (SecureVault Capacitor plugin) on Android.
 * 2. Automatic zero-logout migration from legacy WebView localStorage vaults into SecureVault.
 * 3. AES-256-GCM encrypted persistence in localStorage fallback for Web / Vitest environments.
 * 4. In-memory sync mirror for instant token access with init-race protection.
 * 5. Graceful in-memory fallback when localStorage is restricted.
 */

import { bytesToHex, hexToBytes, getRandomHex } from "./mobileCrypto";

const STORAGE_VAULT_KEY = "soundify_sec_vault";
const STORAGE_SALT_KEY = "soundify_device_salt";
const SENSITIVE_LEGACY_KEYS = [
  "soundify_token",
  "soundify_refresh_token",
  "soundify_user_credentials",
];

export interface NativeSecureVaultPlugin {
  getAll(): Promise<{ entries?: Record<string, string> }>;
  getItem(opts: { key: string }): Promise<{ value?: string | null }>;
  setItem(opts: { key: string; value: string }): Promise<{ ok?: boolean }>;
  setItems(opts: { entries: Record<string, string> }): Promise<{ ok?: boolean }>;
  removeItem(opts: { key: string }): Promise<{ ok?: boolean }>;
  clear(): Promise<{ ok?: boolean }>;
}

class InMemoryStorageAdapter implements Storage {
  private store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

const fallbackSharedStorage = new InMemoryStorageAdapter();

class SecureStorageVault {
  private memoryCache = new Map<string, string>();
  private initialized = false;
  private nativeVaultSynced = false;
  private initPromise: Promise<void> | null = null;
  private nativeSyncPromise: Promise<void> | null = null;
  private vaultKeyPromise: Promise<CryptoKey> | null = null;
  private customStorage: Storage | null = null;

  // Track concurrent mutations while async init / native sync is in flight so
  // deleted or updated keys can never be resurrected by stale vault hydration.
  private mutatedBeforeSync = new Set<string>();
  private deletedBeforeSync = new Set<string>();
  private clearedBeforeSync = false;

  constructor(customStorage?: Storage) {
    if (customStorage) {
      this.customStorage = customStorage;
    }
    this.hydrateFromStorageSync();
    if (typeof window !== "undefined" || typeof globalThis !== "undefined") {
      this.initPromise = this.initInternal();
    }
  }

  private getNativeVault(): NativeSecureVaultPlugin | null {
    if (this.customStorage) {
      return null;
    }
    const win =
      typeof window !== "undefined"
        ? window
        : (globalThis as unknown as { window?: Window }).window;
    const cap = (
      win as unknown as {
        Capacitor?: {
          isNativePlatform?: () => boolean;
          Plugins?: { SecureVault?: NativeSecureVaultPlugin };
        };
      } | undefined
    )?.Capacitor;
    const plugin = cap?.Plugins?.SecureVault;
    if (!plugin) {
      return null;
    }
    if (typeof cap?.isNativePlatform === "function" && !cap.isNativePlatform()) {
      return null;
    }
    return plugin;
  }

  public getStorage(): Storage | null {
    if (this.customStorage) {
      return this.customStorage;
    }
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        window.localStorage.getItem("__probe__");
        return window.localStorage;
      } catch {}
    }
    if (typeof globalThis !== "undefined") {
      try {
        const ls = (globalThis as unknown as { localStorage?: Storage }).localStorage;
        if (ls && typeof ls.getItem === "function") {
          ls.getItem("__probe__");
          return ls;
        }
      } catch {}
    }
    return fallbackSharedStorage;
  }

  private getDeviceSalt(): Uint8Array {
    const storage = this.getStorage();
    if (storage) {
      try {
        const savedSalt = storage.getItem(STORAGE_SALT_KEY);
        if (savedSalt && savedSalt.length === 32) {
          return hexToBytes(savedSalt);
        }
        const newSaltHex = getRandomHex(16);
        storage.setItem(STORAGE_SALT_KEY, newSaltHex);
        return hexToBytes(newSaltHex);
      } catch {
        // storage disabled or restricted
      }
    }
    return new Uint8Array(16); // in-memory fallback salt
  }

  private async getVaultKey(): Promise<CryptoKey> {
    if (this.vaultKeyPromise) return this.vaultKeyPromise;

    this.vaultKeyPromise = (async () => {
      const subtle =
        typeof window !== "undefined" && window.crypto?.subtle
          ? window.crypto.subtle
          : globalThis.crypto?.subtle;

      if (!subtle) {
        throw new Error("crypto.subtle not available for vault key derivation");
      }

      const salt = this.getDeviceSalt();
      const rawSeed = new TextEncoder().encode("soundify-mobile-client-storage-vault-2026");

      const baseKey = await subtle.importKey("raw", rawSeed, "PBKDF2", false, ["deriveKey"]);

      return subtle.deriveKey(
        {
          name: "PBKDF2",
          salt: salt as unknown as BufferSource,
          iterations: 10_000,
          hash: "SHA-256",
        },
        baseKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
    })();

    return this.vaultKeyPromise;
  }

  private async decryptLegacyWebVault(storage: Storage): Promise<Record<string, string>> {
    const vaultRaw = storage.getItem(STORAGE_VAULT_KEY);
    if (!vaultRaw) return {};

    try {
      const envelope = JSON.parse(vaultRaw) as {
        iv?: string;
        tag?: string;
        ciphertext?: string;
      };
      const subtle =
        typeof window !== "undefined" && window.crypto?.subtle
          ? window.crypto.subtle
          : globalThis.crypto?.subtle;

      if (!subtle || !envelope.iv || !envelope.tag || !envelope.ciphertext) {
        return {};
      }

      const key = await this.getVaultKey();
      const iv = hexToBytes(envelope.iv);
      const tag = hexToBytes(envelope.tag);
      const ciphertext = hexToBytes(envelope.ciphertext);

      const combined = new Uint8Array(ciphertext.length + tag.length);
      combined.set(ciphertext, 0);
      combined.set(tag, ciphertext.length);

      const decryptedBuf = await subtle.decrypt(
        { name: "AES-GCM", iv: iv as unknown as BufferSource },
        key,
        combined as unknown as BufferSource,
      );
      const jsonStr = new TextDecoder().decode(decryptedBuf);
      const parsed = JSON.parse(jsonStr) as Record<string, string>;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  /**
   * Synchronously populates in-memory cache from legacy plaintext tokens if available.
   * NOTE: Does NOT write to vault here to avoid wiping encrypted storage before decryption.
   */
  private hydrateFromStorageSync(): void {
    const storage = this.getStorage();
    if (!storage) return;

    try {
      for (const legacyKey of SENSITIVE_LEGACY_KEYS) {
        const plainVal = storage.getItem(legacyKey);
        if (plainVal && plainVal.trim()) {
          this.memoryCache.set(legacyKey, plainVal.trim());
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  /**
   * Synchronizes and migrates legacy localStorage vault + plaintext keys into
   * the native AndroidKeyStore-backed SecureVault plugin. Purges localStorage
   * ONLY after SecureVault.setItems succeeds.
   */
  private async syncNativeVaultInternal(): Promise<void> {
    if (this.nativeVaultSynced) return;
    if (this.nativeSyncPromise) {
      await this.nativeSyncPromise;
      return;
    }

    const nativeVault = this.getNativeVault();
    if (!nativeVault) return;

    this.nativeSyncPromise = (async () => {
      try {
        const nativeRes = await nativeVault.getAll();
        const nativeEntries =
          nativeRes && nativeRes.entries && typeof nativeRes.entries === "object"
            ? nativeRes.entries
            : {};

        const handleClearedDuringSync = async (): Promise<void> => {
          for (const k of Array.from(this.memoryCache.keys())) {
            if (!this.mutatedBeforeSync.has(k)) {
              this.memoryCache.delete(k);
            }
          }
          await nativeVault.clear();
          const postClearEntries: Record<string, string> = {};
          for (const k of this.mutatedBeforeSync) {
            const val = this.memoryCache.get(k);
            if (val !== undefined) {
              postClearEntries[k] = val;
            }
          }
          if (Object.keys(postClearEntries).length > 0) {
            await nativeVault.setItems({ entries: postClearEntries });
          }
          this.purgeLegacyLocalStorage(true);
          this.nativeVaultSynced = true;
        };

        if (this.clearedBeforeSync) {
          await handleClearedDuringSync();
          return;
        }

        const storage = this.getStorage();
        const legacyVaultEntries = storage ? await this.decryptLegacyWebVault(storage) : {};

        if (this.clearedBeforeSync) {
          await handleClearedDuringSync();
          return;
        }
        const legacyPlainEntries: Record<string, string> = {};
        if (storage) {
          for (const legacyKey of SENSITIVE_LEGACY_KEYS) {
            try {
              const plainVal = storage.getItem(legacyKey);
              if (plainVal && plainVal.trim()) {
                legacyPlainEntries[legacyKey] = plainVal.trim();
              }
            } catch {}
          }
        }

        const toPersist: Record<string, string> = {};

        // 1. Hydrate from native KeyStore vault unless mutated/deleted in this session
        for (const [k, v] of Object.entries(nativeEntries)) {
          if (typeof v !== "string") continue;
          if (this.deletedBeforeSync.has(k) || this.mutatedBeforeSync.has(k)) {
            continue;
          }
          this.memoryCache.set(k, v);
        }

        // 2. Migrate legacy encrypted vault entries that aren't already in native vault
        for (const [k, v] of Object.entries(legacyVaultEntries)) {
          if (typeof v !== "string") continue;
          if (this.deletedBeforeSync.has(k) || this.mutatedBeforeSync.has(k)) {
            continue;
          }
          if (!(k in nativeEntries)) {
            toPersist[k] = v;
            if (!this.memoryCache.has(k)) {
              this.memoryCache.set(k, v);
            }
          }
        }

        // 3. Migrate legacy plaintext keys (highest precedence among legacy sources)
        for (const [k, v] of Object.entries(legacyPlainEntries)) {
          if (this.deletedBeforeSync.has(k) || this.mutatedBeforeSync.has(k)) {
            continue;
          }
          if (!(k in nativeEntries)) {
            toPersist[k] = v;
            this.memoryCache.set(k, v);
          }
        }

        // 4. Persist any keys mutated in-memory before native bridge became ready
        for (const k of this.mutatedBeforeSync) {
          const val = this.memoryCache.get(k);
          if (val !== undefined) {
            toPersist[k] = val;
          }
        }

        // 5. Commit batch to SecureVault BEFORE purging legacy localStorage
        if (Object.keys(toPersist).length > 0) {
          await nativeVault.setItems({ entries: toPersist });
        }

        // 6. Apply any deletions that occurred before native bridge synced
        for (const k of this.deletedBeforeSync) {
          if (k in nativeEntries) {
            await nativeVault.removeItem({ key: k });
          }
        }

        // 7. Purge legacy localStorage artifacts strictly AFTER SecureVault succeeded
        this.purgeLegacyLocalStorage(true);
        this.nativeVaultSynced = true;
      } catch {
        // Keep nativeVaultSynced = false so a subsequent init() can retry migration
        // without purging localStorage prematurely.
      } finally {
        this.nativeSyncPromise = null;
      }
    })();

    await this.nativeSyncPromise;
  }

  private purgeLegacyLocalStorage(includeSalt = false): void {
    const storage = this.getStorage();
    if (!storage) return;
    try {
      storage.removeItem(STORAGE_VAULT_KEY);
      if (includeSalt) {
        storage.removeItem(STORAGE_SALT_KEY);
        this.vaultKeyPromise = null;
      }
      for (const legacyKey of SENSITIVE_LEGACY_KEYS) {
        storage.removeItem(legacyKey);
      }
    } catch {
      // ignore
    }
  }

  /**
   * Internal async initializer that decrypts existing vault and merges state.
   */
  private async initInternal(): Promise<void> {
    if (this.initialized) return;

    const nativeVault = this.getNativeVault();
    if (nativeVault) {
      await this.syncNativeVaultInternal();
      this.initialized = true;
      return;
    }

    const storage = this.getStorage();
    if (!storage) {
      this.initialized = true;
      return;
    }

    try {
      const parsed = await this.decryptLegacyWebVault(storage);
      if (!this.clearedBeforeSync) {
        for (const [k, v] of Object.entries(parsed)) {
          if (this.deletedBeforeSync.has(k) || this.mutatedBeforeSync.has(k)) {
            continue;
          }
          if (!this.memoryCache.has(k)) {
            this.memoryCache.set(k, v);
          }
        }
      }

      // Check if legacy plaintext keys should be migrated
      let hasLegacyToMigrate = false;
      if (!this.clearedBeforeSync) {
        for (const legacyKey of SENSITIVE_LEGACY_KEYS) {
          if (this.deletedBeforeSync.has(legacyKey) || this.mutatedBeforeSync.has(legacyKey)) {
            continue;
          }
          const plainVal = storage.getItem(legacyKey);
          if (plainVal && plainVal.trim()) {
            this.memoryCache.set(legacyKey, plainVal.trim());
            hasLegacyToMigrate = true;
          }
        }
      }

      this.initialized = true;

      // Migrate legacy keys if detected (Web/Vitest fallback mode only)
      if (hasLegacyToMigrate && !this.getNativeVault()) {
        await this.persistVaultInternal();
      }
    } catch {
      this.initialized = true;
    }
  }

  /**
   * Initializes vault asynchronously, ensuring vault decryption and native sync are finished.
   */
  public async init(): Promise<void> {
    if (this.initPromise) {
      await this.initPromise;
    }

    // Because SecureStorageVault is constructed at module load time, Capacitor's
    // native plugin bridge may only become available later during app startup.
    if (!this.nativeVaultSynced && this.getNativeVault()) {
      await this.syncNativeVaultInternal();
    }

    if (this.nativeVaultSynced) {
      this.initialized = true;
      return;
    }

    // Re-check for any legacy plaintext keys that may have been written (Web fallback)
    const storage = this.getStorage();
    if (storage && !this.clearedBeforeSync) {
      let hasLegacy = false;
      for (const legacyKey of SENSITIVE_LEGACY_KEYS) {
        if (this.deletedBeforeSync.has(legacyKey) || this.mutatedBeforeSync.has(legacyKey)) {
          continue;
        }
        const plainVal = storage.getItem(legacyKey);
        if (plainVal && plainVal.trim()) {
          this.memoryCache.set(legacyKey, plainVal.trim());
          hasLegacy = true;
        }
      }
      if (hasLegacy) {
        await this.persistVaultInternal();
      }
    }
    this.initialized = true;
  }

  public ready(): Promise<void> {
    return this.init();
  }

  /**
   * Low-level persistence write for Web/Vitest fallback. Caller must guarantee initialization.
   */
  private async persistVaultInternal(): Promise<void> {
    if (this.getNativeVault()) {
      return;
    }
    const storage = this.getStorage();
    if (!storage) return;

    try {
      const subtle =
        typeof window !== "undefined" && window.crypto?.subtle
          ? window.crypto.subtle
          : globalThis.crypto?.subtle;

      if (!subtle) return;

      const key = await this.getVaultKey();
      const iv = new Uint8Array(12);
      if (typeof window !== "undefined" && window.crypto) {
        window.crypto.getRandomValues(iv);
      } else if (globalThis.crypto) {
        globalThis.crypto.getRandomValues(iv);
      }

      const rawData = JSON.stringify(Object.fromEntries(this.memoryCache.entries()));
      const encryptedBuf = await subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        new TextEncoder().encode(rawData),
      );

      const combined = new Uint8Array(encryptedBuf);
      const tag = combined.slice(combined.length - 16);
      const ciphertext = combined.slice(0, combined.length - 16);

      const vaultPayload = JSON.stringify({
        encrypted: true,
        iv: bytesToHex(iv),
        tag: bytesToHex(tag),
        ciphertext: bytesToHex(ciphertext),
      });

      storage.setItem(STORAGE_VAULT_KEY, vaultPayload);

      // Clean up plaintext legacy keys
      for (const legacyKey of SENSITIVE_LEGACY_KEYS) {
        storage.removeItem(legacyKey);
      }
    } catch {
      // ignore
    }
  }

  /**
   * Encrypts and saves all memoryCache items to the encrypted vault in localStorage.
   * Awaits initialization to prevent wiping out existing data.
   */
  private async persistVaultAsync(): Promise<void> {
    if (!this.initialized && this.initPromise) {
      try {
        await this.initPromise;
      } catch {
        // continue
      }
    }
    await this.persistVaultInternal();
  }

  /**
   * Fast synchronous retrieval from in-memory cache.
   */
  public getItemSync(key: string): string | null {
    const cached = this.memoryCache.get(key);
    if (cached !== undefined) {
      return cached;
    }

    if (this.deletedBeforeSync.has(key) || (this.clearedBeforeSync && !this.mutatedBeforeSync.has(key))) {
      return null;
    }

    // Direct check for legacy fallback when native vault is not active
    if (!this.getNativeVault()) {
      const storage = this.getStorage();
      if (storage) {
        try {
          const fallback = storage.getItem(key);
          if (fallback) {
            this.memoryCache.set(key, fallback);
            return fallback;
          }
        } catch {
          // ignore
        }
      }
    }
    return null;
  }

  /**
   * Asynchronous get item with vault initialization guarantee.
   */
  public async getItem(key: string): Promise<string | null> {
    await this.init();
    const cached = this.getItemSync(key);
    if (cached !== null) {
      return cached;
    }
    const nativeVault = this.getNativeVault();
    if (nativeVault) {
      try {
        const res = await nativeVault.getItem({ key });
        if (typeof res?.value === "string") {
          if (
            !this.deletedBeforeSync.has(key) &&
            !(this.clearedBeforeSync && !this.mutatedBeforeSync.has(key))
          ) {
            if (!this.memoryCache.has(key)) {
              this.memoryCache.set(key, res.value);
            }
            return this.memoryCache.get(key) ?? res.value;
          }
        }
      } catch {
        // fail closed
      }
    }
    return null;
  }

  /**
   * Asynchronously stores a value in memory and updates native KeyStore vault or Web encrypted vault.
   */
  public async setItem(key: string, value: string): Promise<void> {
    this.memoryCache.set(key, value);
    this.mutatedBeforeSync.add(key);
    this.deletedBeforeSync.delete(key);

    if (this.initPromise) {
      try {
        await this.initPromise;
      } catch {}
    }

    const nativeVault = this.getNativeVault();
    if (nativeVault) {
      if (!this.nativeVaultSynced) {
        await this.syncNativeVaultInternal();
      }
      await nativeVault.setItem({ key, value });
      return;
    }

    await this.persistVaultAsync();
  }

  /**
   * Removes item from memory and vault.
   */
  public async removeItem(key: string): Promise<void> {
    this.memoryCache.delete(key);
    this.deletedBeforeSync.add(key);
    this.mutatedBeforeSync.delete(key);

    const storage = this.getStorage();
    if (storage) {
      try {
        storage.removeItem(key);
      } catch {
        // ignore
      }
    }

    if (this.initPromise) {
      try {
        await this.initPromise;
      } catch {}
    }

    const nativeVault = this.getNativeVault();
    if (nativeVault) {
      if (!this.nativeVaultSynced) {
        await this.syncNativeVaultInternal();
      }
      await nativeVault.removeItem({ key });
      return;
    }

    await this.persistVaultAsync();
  }

  /**
   * Clears entire secure storage vault.
   */
  public async clear(): Promise<void> {
    this.memoryCache.clear();
    this.clearedBeforeSync = true;
    this.mutatedBeforeSync.clear();
    this.deletedBeforeSync.clear();

    this.purgeLegacyLocalStorage(false);

    if (this.initPromise) {
      try {
        await this.initPromise;
      } catch {}
    }

    const nativeVault = this.getNativeVault();
    if (nativeVault) {
      if (this.nativeSyncPromise) {
        try {
          await this.nativeSyncPromise;
        } catch {}
      }
      await nativeVault.clear();
      this.purgeLegacyLocalStorage(true);
      this.nativeVaultSynced = true;
    } else {
      this.purgeLegacyLocalStorage(false);
    }

    for (const k of Array.from(this.memoryCache.keys())) {
      if (!this.mutatedBeforeSync.has(k)) {
        this.memoryCache.delete(k);
      }
    }
  }
}

export { SecureStorageVault };
export const secureStorage = new SecureStorageVault();
