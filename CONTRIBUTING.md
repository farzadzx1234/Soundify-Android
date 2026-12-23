# Contributing to Soundify Android

Thank you for your interest in improving **Soundify Android**! Contributions of bug reports, fixes, performance improvements, translations (FA/EN), and documentation upgrades are warmly welcome.

---

## Development Setup

### Prerequisites
- **Node.js** 20+ and **npm**
- **JDK** 17+
- **Android Studio / Android SDK** (API 29+ minSdk, compileSdk per `android/variables.gradle`)
- **Git**

### Getting Started
```bash
git clone https://github.com/farzadzx1234/Soundify-Android.git
cd Soundify-Android
npm install
```

### Useful Commands
```bash
# Run development server (web preview)
npm run dev

# Typecheck
npx tsc --noEmit

# Lint
npm run lint

# Run automated test suite (Vitest)
npm test

# Export static Next.js bundle & sync into Capacitor Android
npm run build:export
npx cap sync android

# Build debug APK
cd android
./gradlew assembleDebug   # Windows: .\gradlew.bat assembleDebug
```

---

## Pull Request Guidelines

1. **Focused Scope:** Keep each PR small, atomic, and strictly scoped to a single fix or feature. Avoid reformatting or modifying unrelated files.
2. **Conventional Commits:** Use clear prefixes such as `feat:`, `fix:`, `docs:`, `perf:`, `refactor:`, or `test:`.
3. **Verify Before Opening a PR:**
   - `npx tsc --noEmit` passes with zero errors.
   - `npm test` passes with zero regressions (add targeted tests for bug fixes!).
   - If you touch native Java/Gradle files, verify `./gradlew assembleDebug` succeeds and test on a real device or emulator when possible.
4. **UI & Bilingual Quality:** Check both **Dark** and **Light** modes, as well as **Persian (RTL)** and **English (LTR)** layouts.
5. **Security & Legal Compliance:**
   - **Never** commit API keys, signing keystores, tokens, passwords, or `.env` files.
   - **Never** commit copyrighted audio/video files or DRM-bypassing code.
   - **Never** forward `Authorization: Bearer` headers to third-party CDNs.

---

## Code of Conduct

All contributors are expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md).  
For security vulnerabilities, please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
