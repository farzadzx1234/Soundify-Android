package com.soundify.app.security;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Iterator;
import java.util.Map;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Native AndroidKeyStore-backed AES-256-GCM vault for Soundify auth tokens and secrets.
 *
 * All entries are persisted in private SharedPreferences ("soundify_auth_vault_v1")
 * encrypted with a hardware/KeyStore-protected 256-bit AES-GCM key and 128-bit tag.
 * Writes fail closed if KeyStore encryption is unavailable.
 */
@CapacitorPlugin(name = "SecureVault")
public class SecureVaultPlugin extends Plugin {

    public static final String PREFS_NAME = "soundify_auth_vault_v1";
    private static final String KEYSTORE_ALIAS = "soundify_auth_vault_key_v1";
    private static final String ENC_PREFIX = "enc:v1:";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;

    private static final Object KEYSTORE_LOCK = new Object();

    private SharedPreferences getPrefs() {
        return getContext().getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static SecretKey getOrCreateVaultKey() throws Exception {
        synchronized (KEYSTORE_LOCK) {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(KEYSTORE_ALIAS)) {
                KeyStore.Entry entry = ks.getEntry(KEYSTORE_ALIAS, null);
                if (!(entry instanceof KeyStore.SecretKeyEntry)) {
                    throw new IllegalStateException("Auth vault KeyStore entry is not a SecretKeyEntry");
                }
                SecretKey existing = ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                if (existing == null) {
                    throw new IllegalStateException("Auth vault SecretKey is null");
                }
                return existing;
            }
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            kg.init(
                new KeyGenParameterSpec.Builder(
                    KEYSTORE_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            );
            return kg.generateKey();
        }
    }

    private static String encrypt(SecretKey key, String plain) throws Exception {
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] iv = cipher.getIV();
        byte[] ct = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        return ENC_PREFIX
            + Base64.encodeToString(iv, Base64.NO_WRAP)
            + ":"
            + Base64.encodeToString(ct, Base64.NO_WRAP);
    }

    private static String decrypt(SecretKey key, String stored) throws Exception {
        if (stored == null || !stored.startsWith(ENC_PREFIX)) {
            throw new IllegalArgumentException("Invalid encrypted vault format");
        }
        String rest = stored.substring(ENC_PREFIX.length());
        int sep = rest.indexOf(':');
        if (sep <= 0) {
            throw new IllegalArgumentException("Malformed encrypted vault entry");
        }
        byte[] iv = Base64.decode(rest.substring(0, sep), Base64.NO_WRAP);
        byte[] ct = Base64.decode(rest.substring(sep + 1), Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        return new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void getAll(PluginCall call) {
        synchronized (KEYSTORE_LOCK) {
            try {
                SharedPreferences prefs = getPrefs();
                Map<String, ?> all = prefs.getAll();
                JSObject entries = new JSObject();
                if (all != null && !all.isEmpty()) {
                    SecretKey key = getOrCreateVaultKey();
                    for (Map.Entry<String, ?> entry : all.entrySet()) {
                        String k = entry.getKey();
                        Object rawVal = entry.getValue();
                        if (k == null || !(rawVal instanceof String)) {
                            continue;
                        }
                        String rawStr = (String) rawVal;
                        if (!rawStr.startsWith(ENC_PREFIX)) {
                            continue;
                        }
                        try {
                            entries.put(k, decrypt(key, rawStr));
                        } catch (Exception ignored) {
                            // Skip corrupted entry rather than crashing vault hydration
                        }
                    }
                }
                JSObject res = new JSObject();
                res.put("entries", entries);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("SecureVault getAll failed: " + e.getMessage(), e);
            }
        }
    }

    @PluginMethod
    public void getItem(PluginCall call) {
        String keyName = call.getString("key");
        if (keyName == null || keyName.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        synchronized (KEYSTORE_LOCK) {
            try {
                String rawStr = getPrefs().getString(keyName, null);
                JSObject res = new JSObject();
                if (rawStr == null || !rawStr.startsWith(ENC_PREFIX)) {
                    res.put("value", JSONObject.NULL);
                    call.resolve(res);
                    return;
                }
                SecretKey key = getOrCreateVaultKey();
                String plain = decrypt(key, rawStr);
                res.put("value", plain);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("SecureVault getItem failed: " + e.getMessage(), e);
            }
        }
    }

    @PluginMethod
    public void setItem(PluginCall call) {
        String keyName = call.getString("key");
        String value = call.getString("value");
        if (keyName == null || keyName.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        if (value == null) {
            call.reject("Missing value");
            return;
        }
        synchronized (KEYSTORE_LOCK) {
            try {
                SecretKey key = getOrCreateVaultKey();
                String encrypted = encrypt(key, value);
                boolean committed = getPrefs().edit().putString(keyName, encrypted).commit();
                if (!committed) {
                    call.reject("SecureVault failed to commit entry");
                    return;
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                // Fail closed: never persist plaintext on KeyStore failure
                call.reject("SecureVault setItem encryption failed: " + e.getMessage(), e);
            }
        }
    }

    @PluginMethod
    public void setItems(PluginCall call) {
        JSObject entries = call.getObject("entries");
        if (entries == null) {
            call.reject("Missing entries");
            return;
        }
        synchronized (KEYSTORE_LOCK) {
            try {
                SecretKey key = getOrCreateVaultKey();
                SharedPreferences.Editor editor = getPrefs().edit();
                Iterator<String> keys = entries.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    if (k == null || k.isEmpty()) {
                        continue;
                    }
                    Object raw = entries.opt(k);
                    if (raw == null || raw == JSONObject.NULL) {
                        continue;
                    }
                    String val = raw instanceof String ? (String) raw : String.valueOf(raw);
                    editor.putString(k, encrypt(key, val));
                }
                boolean committed = editor.commit();
                if (!committed) {
                    call.reject("SecureVault failed to commit batch");
                    return;
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                // Fail closed: batch aborts without committing plaintext
                call.reject("SecureVault setItems encryption failed: " + e.getMessage(), e);
            }
        }
    }

    @PluginMethod
    public void removeItem(PluginCall call) {
        String keyName = call.getString("key");
        if (keyName == null || keyName.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        synchronized (KEYSTORE_LOCK) {
            try {
                boolean committed = getPrefs().edit().remove(keyName).commit();
                if (!committed) {
                    call.reject("SecureVault failed to remove entry");
                    return;
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("SecureVault removeItem failed: " + e.getMessage(), e);
            }
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        synchronized (KEYSTORE_LOCK) {
            try {
                boolean committed = getPrefs().edit().clear().commit();
                if (!committed) {
                    call.reject("SecureVault failed to clear vault");
                    return;
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("SecureVault clear failed: " + e.getMessage(), e);
            }
        }
    }
}
