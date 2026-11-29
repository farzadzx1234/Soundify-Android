import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Rolls over patch numbers at multiples of 50 into minor version increments:
 * e.g. 1.0.49 + 1 -> 1.1.0, 1.0.57 + 1 -> 1.1.8, 1.0.58 + 1 -> 1.1.9.
 */
export function computeNextVersion(currentVersion = "1.0.0") {
  const parts = String(currentVersion || "1.0.0")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  while (parts.length < 3) parts.push(0);
  parts[2] += 1;
  if (parts[2] >= 50) {
    parts[1] += Math.floor(parts[2] / 50);
    parts[2] = parts[2] % 50;
  }
  return `${parts[0]}.${parts[1]}.${parts[2]}`;
}

export function runVersionBump() {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = path.resolve(__dirname, "..");

  const pkgPath = path.join(rootDir, "package.json");
  const gradlePath = path.join(rootDir, "android", "app", "build.gradle");
  const appVersionPath = path.join(rootDir, "src", "lib", "appVersion.ts");
  const swPath = path.join(rootDir, "public", "sw.js");

  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const nextVersion = computeNextVersion(pkg.version);

  // Read current versionCode from build.gradle and increment
  let gradleText = fs.readFileSync(gradlePath, "utf8");
  const codeMatch = gradleText.match(/versionCode\s+(\d+)/);
  const nextBuildCode = (codeMatch ? parseInt(codeMatch[1], 10) : 1) + 1;

  // 1. Update package.json
  pkg.version = nextVersion;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");

  // 2. Update android/app/build.gradle
  gradleText = gradleText
    .replace(/versionCode\s+\d+/, `versionCode ${nextBuildCode}`)
    .replace(/versionName\s+"[^"]+"/, `versionName "${nextVersion}"`);
  fs.writeFileSync(gradlePath, gradleText, "utf8");

  // 3. Update src/lib/appVersion.ts (preserve update-gate exports)
  let tsContent = fs.readFileSync(appVersionPath, "utf8");
  tsContent = tsContent
    .replace(/export const APP_VERSION = "[^"]+";/, `export const APP_VERSION = "${nextVersion}";`)
    .replace(/export const APP_BUILD_NUMBER = \d+;/, `export const APP_BUILD_NUMBER = ${nextBuildCode};`);
  fs.writeFileSync(appVersionPath, tsContent, "utf8");

  // 4. Update public/sw.js CACHE_VERSION
  if (fs.existsSync(swPath)) {
    let swText = fs.readFileSync(swPath, "utf8");
    swText = swText.replace(
      /const CACHE_VERSION = "[^"]+";/,
      `const CACHE_VERSION = "soundify-v${nextVersion}-b${nextBuildCode}";`,
    );
    fs.writeFileSync(swPath, swText, "utf8");
  }

  // 5. Update SoundifyMediaService.java User-Agent & X-App-Version constants
  const mediaServicePath = path.join(rootDir, "android", "app", "src", "main", "java", "com", "soundify", "app", "media", "SoundifyMediaService.java");
  if (fs.existsSync(mediaServicePath)) {
    let javaText = fs.readFileSync(mediaServicePath, "utf8");
    javaText = javaText
      .replace(/APP_USER_AGENT\s*=\s*"Soundify-Android\/[^"]+";/, `APP_USER_AGENT = "Soundify-Android/${nextVersion}";`)
      .replace(/APP_VERSION_HEADER\s*=\s*"[^"]+";/, `APP_VERSION_HEADER = "${nextVersion}";`);
    fs.writeFileSync(mediaServicePath, javaText, "utf8");
  }

  console.log(`Bumped Soundify Android version to v${nextVersion} (versionCode ${nextBuildCode})`);
  return { nextVersion, nextBuildCode };
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  runVersionBump();
}
