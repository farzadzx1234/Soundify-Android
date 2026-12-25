# Android Release Signing Guide

Soundify Android supports production release signing in `android/app/build.gradle` via either a gitignored `android/keystore.properties` file or CI environment variables. When neither is configured, Gradle safely skips release signing without failing debug/CI builds.

## 1. Generate Your Developer Keystore

Run the included helper script from the repository root in PowerShell:

```powershell
.\scripts\generate-release-keystore.ps1
```

By default, it creates a 4096-bit RSA keystore outside the repository at:
`%USERPROFILE%\.soundify-keys\soundify-release.jks`

> **Important:** Back up this `.jks` file and both passwords offline. Losing the keystore prevents shipping in-place updates to users who installed releases signed with it.

## 2. Configure Local Signing (`android/keystore.properties`)

1. Copy `android/keystore.properties.example` to `android/keystore.properties` (already ignored by `.gitignore`).
2. Fill in your paths and passwords:

```properties
storeFile=C:/Users/<YOU>/.soundify-keys/soundify-release.jks
storePassword=YOUR_STORE_PASSWORD
keyAlias=soundify-release
keyPassword=YOUR_KEY_PASSWORD
```

3. Build the signed release APK:

```powershell
npm run build:export
npx cap sync android
cd android
.\gradlew.bat assembleRelease
```

4. Verify the signature:

```powershell
apksigner verify --print-certs android/app/build/outputs/apk/release/Soundify-v1.3.46.apk
```

## 3. Environment Variable Alternative (CI / GitHub Actions)

Set the following secrets/env vars instead of creating `keystore.properties`:

- `SOUNDIFY_KEYSTORE_PATH`
- `SOUNDIFY_KEYSTORE_PASSWORD`
- `SOUNDIFY_KEY_ALIAS`
- `SOUNDIFY_KEY_PASSWORD`

## 4. First-Time Migration From Debug-Signed APKs

Earlier builds distributed via GitHub Releases were signed with the local debug certificate (`CN=Android Debug`). When installing the first release signed with your new developer keystore, existing users must **uninstall once** before installing the release-signed APK. All future releases signed with the same developer keystore will update in-place cleanly.
