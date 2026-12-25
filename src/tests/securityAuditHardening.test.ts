import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildFullBackupPayload } from "../lib/backupRestore";
import {
  getBackendUrl,
  resolveMediaUrl,
  setBackendUrl,
  setMediaAuthToken,
  stripMediaAuthTokenQuery,
} from "../lib/mobileBackend";
import {
  clearActiveSession,
  decryptPayload,
  encryptPayload,
  generateClientEcdh,
  hasActiveEcdhSession,
  setActiveSession,
} from "../lib/mobileCrypto";
import { SecureStorageVault, type NativeSecureVaultPlugin } from "../lib/secureStorage";
import {
  getAppUpdateDownloadState,
  resetAppUpdateDownload,
  startInAppApkDownload,
} from "../lib/appVersion";

const ROOT = path.resolve(__dirname, "../..");
const readRel = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (idx: number) => Array.from(store.keys())[idx] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
}

describe("Security Audit Hardening Regression Suite (R1-R4)", () => {
  const originalWindow = (globalThis as unknown as { window?: unknown }).window;
  const originalLocalStorage = (globalThis as unknown as { localStorage?: unknown }).localStorage;

  beforeEach(() => {
    setMediaAuthToken(null);
    clearActiveSession();
    resetAppUpdateDownload();
  });

  afterEach(() => {
    setMediaAuthToken(null);
    setBackendUrl(null);
    clearActiveSession();
    resetAppUpdateDownload();
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window?: unknown }).window = originalWindow;
    }
    if (originalLocalStorage === undefined) {
      delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as unknown as { localStorage?: unknown }).localStorage = originalLocalStorage;
    }
  });

  describe("R1: Existing Security Controls Preserved", () => {
    it("preserves AndroidKeyStore AES-256-GCM vault & WebView login restrictions in ConnectedAccountsPlugin & YouTubeDirectPlugin", () => {
      const caJava = readRel("android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java");
      expect(caJava).toContain('KEYSTORE_ALIAS = "soundify_connected_vault_v1"');
      expect(caJava).toContain('KeyStore.getInstance("AndroidKeyStore")');
      expect(caJava).toContain("AES/GCM/NoPadding");
      expect(caJava).toContain("ws.setAllowFileAccess(false)");
      expect(caJava).toContain("ws.setAllowContentAccess(false)");
      expect(caJava).toContain("ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW)");

      const ytJava = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
      expect(ytJava).toContain("ws.setAllowFileAccess(false)");
      expect(ytJava).toContain("ws.setAllowContentAccess(false)");
      expect(ytJava).toContain("ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW)");
    });

    it("excludes auth tokens and passwords from portable backupRestore JSON exports", () => {
      const ls = createMemoryStorage({
        soundify_token: "secret-jwt-should-never-export",
        soundify_refresh_token: "secret-refresh-should-never-export",
        soundify_sec_vault: '{"encrypted":true}',
        soundify_theme: "dark",
      });
      (globalThis as unknown as { localStorage: Storage }).localStorage = ls;
      (globalThis as unknown as { window: Record<string, unknown> }).window = { localStorage: ls };

      const serialized = JSON.stringify(buildFullBackupPayload());
      expect(serialized).not.toContain("secret-jwt-should-never-export");
      expect(serialized).not.toContain("secret-refresh-should-never-export");
      expect(serialized).not.toContain("soundify_sec_vault");
    });

    it("preserves network_security_config.xml HTTPS-only base config and ProGuard Log stripping", () => {
      const nsc = readRel("android/app/src/main/res/xml/network_security_config.xml");
      expect(nsc).toContain('<base-config cleartextTrafficPermitted="false">');
      expect(nsc).toContain('<domain includeSubdomains="false">127.0.0.1</domain>');
      expect(nsc).toContain('<domain includeSubdomains="false">localhost</domain>');

      const proguard = readRel("android/app/proguard-rules.pro");
      expect(proguard).toContain("-assumenosideeffects class android.util.Log");
    });
  });

  describe("R2.1: Prevent soundify_token Leakage to External Origins", () => {
    it("blocks token= leakage on external/protocol-relative URLs while preserving same-origin & relative paths", () => {
      const ls = createMemoryStorage();
      (globalThis as unknown as { localStorage: Storage }).localStorage = ls;
      (globalThis as unknown as { window: Record<string, unknown> }).window = { localStorage: ls };
      setMediaAuthToken("jwt-secret-token-abc");

      // Web mode (empty backend URL)
      setBackendUrl(null);
      expect(getBackendUrl()).toBe("");
      expect(resolveMediaUrl("https://evil.com/api/stream/external?url=abc")).not.toContain("token=");
      expect(resolveMediaUrl("https://evil.com/api/devices/local-relay/1")).not.toContain("token=");
      expect(resolveMediaUrl("//evil.com/api/stream/external")).toBe("");
      expect(resolveMediaUrl("//evil.com/api/stream/external")).not.toContain("token=");

      const relExt = resolveMediaUrl("/api/stream/external?url=https%3A%2F%2Fexample.com");
      expect(relExt).toContain("appVersion=");
      expect(relExt).toContain("token=jwt-secret-token-abc");

      // Native backend mode
      setBackendUrl("https://soundify.mashhad-ix.ir");
      expect(resolveMediaUrl("https://evil.com/api/stream/external?url=abc")).not.toContain("token=");
      expect(resolveMediaUrl("https://evil.com/api/devices/local-relay/1")).not.toContain("token=");
      expect(resolveMediaUrl("//evil.com/api/devices/local-relay/1")).toBe("");

      const trustedExt = resolveMediaUrl("https://soundify.mashhad-ix.ir/api/stream/external?url=abc");
      expect(trustedExt).toContain("appVersion=");
      expect(trustedExt).toContain("token=jwt-secret-token-abc");

      const trustedRelay = resolveMediaUrl("/api/devices/local-relay/dev-1");
      expect(trustedRelay).toBe("https://soundify.mashhad-ix.ir/api/devices/local-relay/dev-1?token=jwt-secret-token-abc");
    });

    it("stripMediaAuthTokenQuery strips token= while preserving stream params for ExoPlayer", () => {
      const strippedMiddle = stripMediaAuthTokenQuery(
        "https://soundify.mashhad-ix.ir/api/stream/external?url=abc&token=secret123&appVersion=1.3.48",
      );
      expect(strippedMiddle).not.toContain("token=");
      expect(strippedMiddle).toContain("url=abc");
      expect(strippedMiddle).toContain("appVersion=1.3.48");

      const strippedOnly = stripMediaAuthTokenQuery(
        "https://soundify.mashhad-ix.ir/api/devices/local-relay/1?token=secret123",
      );
      expect(strippedOnly).toBe("https://soundify.mashhad-ix.ir/api/devices/local-relay/1");
    });

    it("PlayerContext strips token= for ExoPlayer and native Java guards Authorization headers & redirects", () => {
      const playerCtx = readRel("src/context/PlayerContext.tsx");
      expect(playerCtx).toContain("stripMediaAuthTokenQuery(sanitizedStreamSource)");
      expect(playerCtx).toContain("stripMediaAuthTokenQuery(streamUrl)");
      expect(playerCtx).toContain("stripMediaAuthTokenQuery(resolvedUrl)");

      const ytJava = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
      // Preserve conn.disconnect() invariant
      expect((ytJava.match(/conn\.disconnect\(\)/g) ?? []).length).toBe(2);

      const fnStart = ytJava.indexOf("public static boolean isSoundifyBackendUrl(String url)");
      const fnEnd = ytJava.indexOf("public static boolean isExternalCdnUrl", fnStart);
      const isBackendMethod = ytJava.slice(fnStart, fnEnd);
      expect(isBackendMethod).toContain("if (url == null) return false;");
      expect(isBackendMethod).toContain("if (trimmed.isEmpty()) return false;");
      expect(isBackendMethod).toContain('!trimmed.startsWith("//") && !trimmed.startsWith("/\\\\")');
      expect(isBackendMethod).toContain('!lower.startsWith("http://") && !lower.startsWith("https://")');
      expect(isBackendMethod).toContain("parsed.getUserInfo() != null");
      expect(isBackendMethod).toContain("authority.indexOf('@') >= 0 || authority.indexOf('\\\\') >= 0");
      expect(isBackendMethod).toContain("host.indexOf('@') >= 0 || host.indexOf('\\\\') >= 0");
      expect(isBackendMethod).toContain("int port = parsed.getPort();");
      expect(isBackendMethod).toContain("port < 1 || port > 65535");
      expect(isBackendMethod).toContain("(?:25[0-5]|2[0-4]\\\\d|1\\\\d\\\\d|[1-9]?\\\\d)");
      expect(isBackendMethod).toContain('host.equals("soundify.ir")');
      expect(isBackendMethod).toContain('host.equals("mashhad-ix.ir")');
      expect(isBackendMethod).toContain("catch (Throwable ignored) {\n            return false;\n        }");
      expect(isBackendMethod).not.toContain('path.startsWith("/api/stream/")');

      const mediaSvc = readRel("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
      expect(mediaSvc).toContain(".setAllowCrossProtocolRedirects(isExternal)");
      expect(mediaSvc).toContain("new RedirectGuardedBackendDataSource(");
      expect(mediaSvc).toContain("Cross-protocol redirect blocked for backend stream");
      expect(mediaSvc).toContain('if ("https".equals(protocol) && "http".equals(nextProtocol))');
      expect(mediaSvc).toContain(
        "if (!hopIsBackend && (\"authorization\".equalsIgnoreCase(hdrName) || \"x-app-version\".equalsIgnoreCase(hdrName)))",
      );
      expect(mediaSvc).toContain(
        "YouTubeDirectPlugin.isSoundifyBackendUrl(captureAUrl) &&\n                    YouTubeDirectPlugin.isSoundifyBackendUrl(captureBUrl)",
      );
      expect(mediaSvc).toContain("if (authToken != null && !authToken.trim().isEmpty() && isBackendPair)");
    });
  });

  describe("R2.2: Block Internal App File Copying via file:// Intent", () => {
    it("MainActivity validates isDisallowedFileIntentPath before mutating state or touching ContentResolver", () => {
      const mainActivity = readRel("android/app/src/main/java/com/soundify/app/MainActivity.java");
      expect(mainActivity).toContain("static boolean isDisallowedFileIntentPath(Context ctx, String rawPath)");
      expect(mainActivity).toContain("new File(rawPath).getCanonicalPath()");
      expect(mainActivity).toContain("catch (IOException | SecurityException e) {\n            return true;\n        }");
      expect(mainActivity).toContain("ctx.getApplicationInfo().dataDir");
      expect(mainActivity).toContain("ctx.getDataDir()");
      expect(mainActivity).toContain("ctx.getFilesDir()");
      expect(mainActivity).toContain("ctx.getCacheDir()");
      expect(mainActivity).toContain('"/data/data/" + pkg');
      expect(mainActivity).toContain("^/data/user(?:_de)?/\\\\d+/");
      expect(mainActivity).toContain('"/proc"');
      expect(mainActivity).toContain('"/sys"');
      expect(mainActivity).toContain("normCandidate.startsWith(normDir + File.separator)");

      const handleStart = mainActivity.indexOf("private void handleIncomingAudioIntent(Intent intent)");
      const handleBody = mainActivity.slice(handleStart, handleStart + 1800);
      const guardIdx = handleBody.indexOf('if ("file".equals(scheme) && isDisallowedFileIntentPath(appCtx, data.getPath()))');
      const lastHandledAssignIdx = handleBody.indexOf("lastHandledExternalUri = uriKey;");
      const externalOpenIdx = handleBody.indexOf("external_open");
      const resolverIdx = handleBody.indexOf("getContentResolver()");
      expect(guardIdx).toBeGreaterThan(-1);
      expect(lastHandledAssignIdx).toBeGreaterThan(guardIdx);
      expect(externalOpenIdx).toBeGreaterThan(guardIdx);
      expect(resolverIdx).toBeGreaterThan(guardIdx);

      const manifest = readRel("android/app/src/main/AndroidManifest.xml");
      expect(manifest).toContain('android:scheme="file"');
    });
  });

  describe("R2.3: Restrict FileProvider Paths & Share Containment", () => {
    it("removes path=\".\" wildcards and strictly scopes FileProvider + MediaStorePlugin.shareMediaFile", () => {
      const filePaths = readRel("android/app/src/main/res/xml/file_paths.xml");
      expect(filePaths).not.toContain('path="."');
      expect(filePaths).toContain('path="apk_updates/"');
      expect(filePaths).toContain('path="auto_covers/"');
      expect(filePaths).toContain('path="lyric_stories/"');
      expect(filePaths).toContain('path="soundify_offline/"');

      const mediaStore = readRel("android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java");
      const shareStart = mediaStore.indexOf("public void shareMediaFile(PluginCall call)");
      const shareBody = mediaStore.slice(shareStart, shareStart + 2000);
      expect(shareBody).toContain("target.getCanonicalPath()");
      expect(shareBody).toContain("File.separator");
      expect(shareBody).toContain("lyric_stories");
      expect(shareBody).toContain("auto_covers");
      expect(shareBody).toContain("soundify_offline");
      expect(shareBody).toContain('call.reject("Invalid share file path")');
    });
  });

  describe("R2.4: Native AndroidKeyStore SecureVault & secureStorage.ts Migration", () => {
    it("registers SecureVaultPlugin in MainActivity with AndroidKeyStore AES-256-GCM", () => {
      const mainActivity = readRel("android/app/src/main/java/com/soundify/app/MainActivity.java");
      expect(mainActivity).toContain("registerPlugin(SecureVaultPlugin.class);");

      const vaultJava = readRel("android/app/src/main/java/com/soundify/app/security/SecureVaultPlugin.java");
      expect(vaultJava).toContain('@CapacitorPlugin(name = "SecureVault")');
      expect(vaultJava).toContain('PREFS_NAME = "soundify_auth_vault_v1"');
      expect(vaultJava).toContain('KeyStore.getInstance("AndroidKeyStore")');
      expect(vaultJava).toContain('TRANSFORMATION = "AES/GCM/NoPadding"');
      expect(vaultJava).toContain("KeyProperties.BLOCK_MODE_GCM");
      expect(vaultJava).toContain("KeyProperties.ENCRYPTION_PADDING_NONE");
      expect(vaultJava).toContain(".setKeySize(256)");
    });

    it("migrates soundify_token, soundify_refresh_token & legacy soundify_sec_vault into SecureVault and purges localStorage only after setItems succeeds", async () => {
      // 1. Seed a legacy encrypted vault using Web fallback (customStorage)
      const ls = createMemoryStorage({
        soundify_token: "legacy-access-jwt",
        soundify_refresh_token: "legacy-refresh-jwt",
      });
      const legacyWebVault = new SecureStorageVault(ls);
      await legacyWebVault.setItem("custom_secret", "vault-secret-val");
      expect(ls.getItem("soundify_sec_vault")).toBeTruthy();

      // Re-inject plaintext legacy tokens alongside encrypted soundify_sec_vault
      ls.setItem("soundify_token", "legacy-access-jwt");
      ls.setItem("soundify_refresh_token", "legacy-refresh-jwt");

      // 2. Attach mocked native SecureVault plugin
      const nativeStore = new Map<string, string>();
      const setItemsSpy = vi.fn(async ({ entries }: { entries: Record<string, string> }) => {
        for (const [k, v] of Object.entries(entries)) nativeStore.set(k, v);
        return { ok: true };
      });
      const mockVaultPlugin: NativeSecureVaultPlugin = {
        getAll: vi.fn(async () => ({ entries: Object.fromEntries(nativeStore.entries()) })),
        getItem: vi.fn(async ({ key }: { key: string }) => ({ value: nativeStore.get(key) ?? null })),
        setItem: vi.fn(async ({ key, value }: { key: string; value: string }) => {
          nativeStore.set(key, value);
          return { ok: true };
        }),
        setItems: setItemsSpy,
        removeItem: vi.fn(async ({ key }: { key: string }) => {
          nativeStore.delete(key);
          return { ok: true };
        }),
        clear: vi.fn(async () => {
          nativeStore.clear();
          return { ok: true };
        }),
      };

      (globalThis as unknown as { localStorage: Storage }).localStorage = ls;
      (globalThis as unknown as { window: Record<string, unknown> }).window = {
        localStorage: ls,
        crypto: globalThis.crypto,
        Capacitor: {
          isNativePlatform: () => true,
          Plugins: { SecureVault: mockVaultPlugin },
        },
      };

      const vault = new SecureStorageVault();
      await vault.init();

      expect(setItemsSpy).toHaveBeenCalledTimes(1);
      expect(nativeStore.get("soundify_token")).toBe("legacy-access-jwt");
      expect(nativeStore.get("soundify_refresh_token")).toBe("legacy-refresh-jwt");
      expect(nativeStore.get("custom_secret")).toBe("vault-secret-val");
      expect(vault.getItemSync("soundify_token")).toBe("legacy-access-jwt");
      expect(vault.getItemSync("soundify_refresh_token")).toBe("legacy-refresh-jwt");

      // Legacy localStorage keys & salt purged after SecureVault.setItems succeeded
      expect(ls.getItem("soundify_token")).toBeNull();
      expect(ls.getItem("soundify_refresh_token")).toBeNull();
      expect(ls.getItem("soundify_sec_vault")).toBeNull();
      expect(ls.getItem("soundify_device_salt")).toBeNull();
    });

    it("does NOT purge localStorage when SecureVault.setItems fails, and retries on next init()", async () => {
      const ls = createMemoryStorage({
        soundify_token: "must-not-be-lost",
        soundify_refresh_token: "must-not-be-lost-refresh",
      });
      const nativeStore = new Map<string, string>();
      let shouldFail = true;
      const mockVaultPlugin: NativeSecureVaultPlugin = {
        getAll: vi.fn(async () => ({ entries: {} })),
        getItem: vi.fn(async ({ key }: { key: string }) => ({ value: nativeStore.get(key) ?? null })),
        setItem: vi.fn(async () => ({ ok: true })),
        setItems: vi.fn(async ({ entries }: { entries: Record<string, string> }) => {
          if (shouldFail) throw new Error("KeyStore temporarily locked");
          for (const [k, v] of Object.entries(entries)) nativeStore.set(k, v);
          return { ok: true };
        }),
        removeItem: vi.fn(async () => ({ ok: true })),
        clear: vi.fn(async () => ({ ok: true })),
      };

      (globalThis as unknown as { localStorage: Storage }).localStorage = ls;
      (globalThis as unknown as { window: Record<string, unknown> }).window = {
        localStorage: ls,
        crypto: globalThis.crypto,
        Capacitor: {
          isNativePlatform: () => true,
          Plugins: { SecureVault: mockVaultPlugin },
        },
      };

      const vault = new SecureStorageVault();
      await vault.init();
      // Still intact in localStorage because setItems failed
      expect(ls.getItem("soundify_token")).toBe("must-not-be-lost");
      expect(ls.getItem("soundify_refresh_token")).toBe("must-not-be-lost-refresh");

      // Retry succeeds
      shouldFail = false;
      await vault.init();
      expect(nativeStore.get("soundify_token")).toBe("must-not-be-lost");
      expect(ls.getItem("soundify_token")).toBeNull();
      expect(ls.getItem("soundify_refresh_token")).toBeNull();
    });

    it("hydrates late-attached Capacitor SecureVault (nativeVaultSynced) & prevents token resurrection on concurrent removeItem/clear", async () => {
      const ls = createMemoryStorage();
      (globalThis as unknown as { localStorage: Storage }).localStorage = ls;
      (globalThis as unknown as { window: Record<string, unknown> }).window = {
        localStorage: ls,
        crypto: globalThis.crypto,
      };

      // Constructed BEFORE Capacitor bridge is injected
      const vault = new SecureStorageVault();
      await vault.init();

      let resolveGetAll!: (val: { entries: Record<string, string> }) => void;
      const getAllPromise = new Promise<{ entries: Record<string, string> }>((r) => {
        resolveGetAll = r;
      });
      const nativeStore = new Map<string, string>([["soundify_token", "stale-server-token"]]);
      const removeSpy = vi.fn(async ({ key }: { key: string }) => {
        nativeStore.delete(key);
        return { ok: true };
      });
      const clearSpy = vi.fn(async () => {
        nativeStore.clear();
        return { ok: true };
      });

      const mockVaultPlugin: NativeSecureVaultPlugin = {
        getAll: vi.fn(() => getAllPromise),
        getItem: vi.fn(async ({ key }: { key: string }) => ({ value: nativeStore.get(key) ?? null })),
        setItem: vi.fn(async ({ key, value }: { key: string; value: string }) => {
          nativeStore.set(key, value);
          return { ok: true };
        }),
        setItems: vi.fn(async ({ entries }: { entries: Record<string, string> }) => {
          for (const [k, v] of Object.entries(entries)) nativeStore.set(k, v);
          return { ok: true };
        }),
        removeItem: removeSpy,
        clear: clearSpy,
      };

      // Bridge arrives late
      ((globalThis as unknown as { window: Record<string, unknown> }).window as Record<string, unknown>).Capacitor = {
        isNativePlatform: () => true,
        Plugins: { SecureVault: mockVaultPlugin },
      };

      // Start late init, and concurrently call removeItem("soundify_token") before getAll resolves
      const lateInit = vault.init();
      const concurrentRemove = vault.removeItem("soundify_token");
      resolveGetAll({ entries: { soundify_token: "stale-server-token", other_key: "kept" } });
      await Promise.all([lateInit, concurrentRemove]);

      expect(vault.getItemSync("soundify_token")).toBeNull();
      expect(await vault.getItem("soundify_token")).toBeNull();
      expect(removeSpy).toHaveBeenCalledWith({ key: "soundify_token" });
      expect(vault.getItemSync("other_key")).toBe("kept");

      // Also verify concurrent clear() prevents resurrection on late-attached bridge
      delete ((globalThis as unknown as { window: Record<string, unknown> }).window as Record<string, unknown>).Capacitor;
      const clearVault = new SecureStorageVault();
      await clearVault.init();

      let resolveClearGetAll!: (val: { entries: Record<string, string> }) => void;
      const clearGetAllSpy = vi.fn(
        () =>
          new Promise<{ entries: Record<string, string> }>((r) => {
            resolveClearGetAll = r;
          }),
      );
      ((globalThis as unknown as { window: Record<string, unknown> }).window as Record<string, unknown>).Capacitor = {
        isNativePlatform: () => true,
        Plugins: {
          SecureVault: {
            ...mockVaultPlugin,
            getAll: clearGetAllSpy,
          },
        },
      };
      const clearInit = clearVault.init();
      await Promise.resolve();
      expect(clearGetAllSpy).toHaveBeenCalledTimes(1);
      const concurrentClear = clearVault.clear();
      resolveClearGetAll({ entries: { soundify_token: "resurrected-if-buggy" } });
      await Promise.all([clearInit, concurrentClear]);
      expect(clearVault.getItemSync("soundify_token")).toBeNull();
      expect(await clearVault.getItem("soundify_token")).toBeNull();
      expect(clearSpy).toHaveBeenCalled();
    });

    it("does NOT resurrect legacy soundify_sec_vault tokens when clear() runs while decryptLegacyWebVault is in flight", async () => {
      const ls = createMemoryStorage();
      const seeder = new SecureStorageVault(ls);
      await seeder.setItem("soundify_token", "legacy-vault-token-race");
      expect(ls.getItem("soundify_sec_vault")).toBeTruthy();

      (globalThis as unknown as { localStorage: Storage }).localStorage = ls;
      (globalThis as unknown as { window: Record<string, unknown> }).window = {
        localStorage: ls,
        crypto: globalThis.crypto,
      };

      const raceVault = new SecureStorageVault();
      await raceVault.init();

      const nativeStore = new Map<string, string>();
      const setItemsSpy = vi.fn(async ({ entries }: { entries: Record<string, string> }) => {
        for (const [k, v] of Object.entries(entries)) nativeStore.set(k, v);
        return { ok: true };
      });
      const clearSpy = vi.fn(async () => {
        nativeStore.clear();
        return { ok: true };
      });

      const subtle = globalThis.crypto.subtle;
      const realDecrypt = subtle.decrypt.bind(subtle);
      let notifyDecryptStarted!: () => void;
      const decryptStarted = new Promise<void>((r) => {
        notifyDecryptStarted = r;
      });
      let releaseDecrypt!: () => void;
      const decryptGate = new Promise<void>((r) => {
        releaseDecrypt = r;
      });

      vi.spyOn(subtle, "decrypt").mockImplementation(async (alg, key, data) => {
        notifyDecryptStarted();
        await decryptGate;
        return realDecrypt(alg, key, data);
      });

      ((globalThis as unknown as { window: Record<string, unknown> }).window as Record<string, unknown>).Capacitor = {
        isNativePlatform: () => true,
        Plugins: {
          SecureVault: {
            getAll: vi.fn(async () => ({ entries: {} })),
            getItem: vi.fn(async ({ key }: { key: string }) => ({ value: nativeStore.get(key) ?? null })),
            setItem: vi.fn(async ({ key, value }: { key: string; value: string }) => {
              nativeStore.set(key, value);
              return { ok: true };
            }),
            setItems: setItemsSpy,
            removeItem: vi.fn(async ({ key }: { key: string }) => {
              nativeStore.delete(key);
              return { ok: true };
            }),
            clear: clearSpy,
          } satisfies NativeSecureVaultPlugin,
        },
      };

      const syncPromise = raceVault.init();
      await decryptStarted;

      const clearPromise = raceVault.clear();
      releaseDecrypt();
      await Promise.all([syncPromise, clearPromise]);

      expect(raceVault.getItemSync("soundify_token")).toBeNull();
      expect(await raceVault.getItem("soundify_token")).toBeNull();
      expect(clearSpy).toHaveBeenCalled();
      expect(setItemsSpy).not.toHaveBeenCalled();
      expect(nativeStore.get("soundify_token")).toBeUndefined();
    });
  });

  describe("R3.5: Disable allowMixedContent, usesCleartextTraffic & ws: in CSP", () => {
    it("enforces HTTPS-only WebView, Capacitor & CSP settings", () => {
      const manifest = readRel("android/app/src/main/AndroidManifest.xml");
      expect(manifest).toContain('android:usesCleartextTraffic="false"');
      expect(manifest).not.toContain('android:usesCleartextTraffic="true"');

      const capConfig = readRel("capacitor.config.ts");
      expect(capConfig).toContain("cleartext: false");
      expect(capConfig).toContain("allowMixedContent: false");

      const mainActivity = readRel("android/app/src/main/java/com/soundify/app/MainActivity.java");
      expect(mainActivity).toContain("WebSettings.MIXED_CONTENT_NEVER_ALLOW");
      expect(mainActivity).not.toContain("MIXED_CONTENT_ALWAYS_ALLOW");

      const layout = readRel("src/app/layout.tsx");
      const cspMatch = layout.match(/httpEquiv="Content-Security-Policy"\s+content="([^"]+)"/);
      expect(cspMatch).not.toBeNull();
      const csp = cspMatch![1];
      expect(csp).toContain("wss:");
      expect(csp).not.toMatch(/(?:^|\s)ws:/);
    });
  });

  describe("R3.6: APK Signing Certificate Verification & Mandatory SHA-256 in Updater", () => {
    it("AppUpdaterPlugin enforces mandatory SHA-256, authority/host checks, API 28+ getApkContentsSigners() & install-time re-verification", () => {
      const updaterJava = readRel("android/app/src/main/java/com/soundify/app/update/AppUpdaterPlugin.java");
      const trustedUrlStart = updaterJava.indexOf("static boolean isTrustedReleaseUrl(String rawUrl)");
      const trustedUrlEnd = updaterJava.indexOf("private static String sanitizeApkFileName", trustedUrlStart);
      const trustedUrlFn = updaterJava.slice(trustedUrlStart, trustedUrlEnd);
      expect(trustedUrlFn).toContain("url.getUserInfo() != null");
      expect(trustedUrlFn).toContain("authority.indexOf('@') >= 0 || authority.indexOf('\\\\') >= 0");
      expect(trustedUrlFn).toContain("host.indexOf('@') >= 0 || host.indexOf('\\\\') >= 0");

      const downloadStart = updaterJava.indexOf("public void downloadApk(PluginCall call)");
      const downloadHead = updaterJava.slice(downloadStart, downloadStart + 900);
      const shaRejectIdx = downloadHead.indexOf("if (expectedSha256.isEmpty())");
      const activeLockIdx = downloadHead.indexOf("downloadActive.compareAndSet(false, true)");
      expect(shaRejectIdx).toBeGreaterThan(-1);
      expect(activeLockIdx).toBeGreaterThan(shaRejectIdx);

      expect(updaterJava).toContain("verifyApkSigningCertificate");
      expect(updaterJava).toContain("PackageManager.GET_SIGNING_CERTIFICATES");
      expect(updaterJava).toContain("signingInfo.getApkContentsSigners()");
      expect(updaterJava).not.toContain("getSigningCertificateHistory");
      expect(updaterJava).toContain("PackageManager.GET_SIGNATURES");

      const installStart = updaterJava.indexOf("public void installDownloadedApk(PluginCall call)");
      const installBody = updaterJava.slice(installStart, installStart + 1800);
      expect(installBody).toContain("lastReadyExpectedSha256");
      expect(installBody).toContain("computeFileSha256Hex(apkFile)");
      expect(installBody).toContain("MessageDigest.isEqual");
      expect(installBody).toContain("verifyApkSigningCertificate(getContext(), apkFile)");
    });

    it("startInAppApkDownload fails closed on native updater when assetSha256 is missing", async () => {
      const downloadApkMock = vi.fn();
      (globalThis as unknown as { window: Record<string, unknown> }).window = {
        open: vi.fn(),
        Capacitor: {
          Plugins: {
            AppUpdater: {
              downloadApk: downloadApkMock,
              addListener: vi.fn(async () => ({ remove: vi.fn() })),
            },
          },
        },
      };

      const res = await startInAppApkDownload({
        apkUrl: "https://github.com/farzadzx1234/Soundify-Android/releases/download/v1.3.48/Soundify-v1.3.48.apk",
        assetName: "Soundify-v1.3.48.apk",
        assetSize: 50 * 1024 * 1024,
        assetSha256: null,
        latestVersion: "1.3.48",
      });

      expect(res).toEqual({ mode: "native", started: false });
      expect(downloadApkMock).not.toHaveBeenCalled();
      expect(getAppUpdateDownloadState().phase).toBe("error");
      expect(getAppUpdateDownloadState().errorMessage).toContain("SHA-256");

      const dialog = readRel("src/components/AppUpdateDialog.tsx");
      expect(dialog).toContain("missingNativeDigest");
    });
  });

  describe("R3.7: Harden 127.0.0.1 Loopback Cover-Video Servers", () => {
    it.each([
      {
        name: "MotionLoopbackServer",
        file: "android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java",
        startMarker: "private static final class MotionLoopbackServer",
        endMarker: "private static String cleanArtistName",
      },
      {
        name: "YtCanvasLoopbackServer",
        file: "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java",
        startMarker: "private static final class YtCanvasLoopbackServer",
        endMarker: "private static File getYtCanvasCacheDir",
      },
    ])("$name enforces SecureRandom token, constant-time compare, OPTIONS/405/403, https://localhost CORS & File.separator containment", ({ file, startMarker, endMarker }) => {
      const src = readRel(file);
      const sIdx = src.indexOf(startMarker);
      const eIdx = src.indexOf(endMarker, sIdx);
      expect(sIdx).toBeGreaterThan(-1);
      expect(eIdx).toBeGreaterThan(sIdx);
      const serverBlock = src.slice(sIdx, eIdx);

      expect(serverBlock).toContain("new SecureRandom().nextBytes(bytes)");
      expect(serverBlock).toContain('query.split("&")');
      expect(serverBlock).toContain('pair.startsWith("token=")');
      expect(serverBlock).toContain("MessageDigest.isEqual");
      expect(serverBlock).toContain('"403 Forbidden"');
      expect(serverBlock).toContain('"OPTIONS".equals(method)');
      expect(serverBlock).toContain("204 No Content");
      expect(serverBlock).toContain('"405 Method Not Allowed"');
      expect(serverBlock).toContain("Access-Control-Allow-Origin: https://localhost");
      expect(serverBlock).not.toContain("Access-Control-Allow-Origin: *");
      expect(serverBlock).toContain("rootCanonical + File.separator");
      expect(serverBlock).toContain("!target.getCanonicalPath().startsWith(rootPrefix)");

      // writeSimpleResponse must NOT emit Access-Control-Allow-Origin
      const writeSimpleIdx = serverBlock.indexOf("private static void writeSimpleResponse");
      const writeSimpleBlock = serverBlock.slice(writeSimpleIdx);
      expect(writeSimpleBlock).not.toContain("Access-Control-Allow-Origin");
    });
  });

  describe("R3.8: Backup Exclusions, mobileCrypto.ts & YouTubeBotGuardEngine Preservation", () => {
    it("excludes all 10 SharedPreferences XMLs and app_webview across backup_rules & data_extraction_rules", () => {
      const expectedPrefs = [
        "soundify_connected_accounts_v1.xml",
        "soundify_apple_motion.xml",
        "soundify_yt_direct.xml",
        "soundify_sc_direct.xml",
        "soundify_playback_snapshot.xml",
        "soundify_custom_playlists_vault.xml",
        "soundify_yt_canvas_idx.xml",
        "soundify_audio_fx.xml",
        "soundify_app_meta.xml",
        "soundify_auth_vault_v1.xml",
      ];

      const backupRules = readRel("android/app/src/main/res/xml/soundify_backup_rules.xml");
      const dataRules = readRel("android/app/src/main/res/xml/soundify_data_extraction_rules.xml");
      const cloudBlock = dataRules.slice(
        dataRules.indexOf("<cloud-backup>"),
        dataRules.indexOf("</cloud-backup>"),
      );
      const transferBlock = dataRules.slice(
        dataRules.indexOf("<device-transfer>"),
        dataRules.indexOf("</device-transfer>"),
      );

      for (const block of [backupRules, cloudBlock, transferBlock]) {
        expect(block).toContain('<exclude domain="root" path="app_webview" />');
        for (const pref of expectedPrefs) {
          expect(block).toContain(`<exclude domain="sharedpref" path="${pref}" />`);
        }
      }
    });

    it("mobileCrypto.ts tracks active ECDH session, attempts handshake in api.ts & retains BOTGUARD_API_KEY", async () => {
      const cryptoSrc = readRel("src/lib/mobileCrypto.ts");
      expect(cryptoSrc).not.toContain("e2ee-production-grade-shield");

      expect(hasActiveEcdhSession()).toBe(false);
      const ecdh = await generateClientEcdh();
      setActiveSession({
        sessionId: "sess-1",
        encKey: ecdh.keyPair.privateKey,
        macKey: ecdh.keyPair.privateKey,
        expiresAt: Date.now() + 60_000,
      });
      expect(hasActiveEcdhSession()).toBe(true);
      clearActiveSession();
      expect(hasActiveEcdhSession()).toBe(false);

      const env = await encryptPayload({ hello: "world" });
      expect(await decryptPayload(env)).toEqual({ hello: "world" });

      const apiSrc = readRel("src/lib/api.ts");
      const sendEnvStart = apiSrc.indexOf("async sendEncryptedEnvelope");
      const sendEnvBlock = apiSrc.slice(sendEnvStart, sendEnvStart + 450);
      expect(sendEnvBlock).toContain("if (!getActiveSession())");
      expect(sendEnvBlock).toContain("performClientHandshake(getBackendUrl())");

      const botGuard = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeBotGuardEngine.java");
      expect(botGuard).toContain("BOTGUARD_API_KEY");
    });
  });
});
