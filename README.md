<p align="center">
  <img src="Banner.png" alt="Soundify Android — Liquid Glass Music Player" width="100%" />
</p>

<h1 align="center">Soundify Android</h1>

<p align="center">
  <strong>Modern Liquid Glass Music Streaming &amp; Offline Player for Android</strong><br/>
  موزیک‌پلیر مستقل و متن‌باز اندروید با طراحی Liquid Glass، پخش بومی Media3، حالت آفلاین و متن هم‌زمان ترانه‌ها
</p>

<p align="center">
  <a href="https://github.com/farzadzx1234/Soundify-Android/releases/latest">
    <img src="https://img.shields.io/github/v/release/farzadzx1234/Soundify-Android?style=for-the-badge&color=10b981&label=Release" alt="Latest Release" />
  </a>
  <a href="https://github.com/farzadzx1234/Soundify-Android/releases">
    <img src="https://img.shields.io/github/downloads/farzadzx1234/Soundify-Android/total?style=for-the-badge&color=06b6d4&label=Downloads" alt="Total Downloads" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-3b82f6?style=for-the-badge" alt="MIT License" />
  </a>
  <img src="https://img.shields.io/badge/Android-10%2B%20(API%2029%2B)-22c55e?style=for-the-badge&logo=android&logoColor=white" alt="Android 10+" />
  <img src="https://img.shields.io/badge/Engine-Media3%20ExoPlayer-6366f1?style=for-the-badge" alt="Media3 ExoPlayer" />
  <a href="SECURITY.md">
    <img src="https://img.shields.io/badge/Security-Policy-f59e0b?style=for-the-badge" alt="Security Policy" />
  </a>
</p>

<p align="center">
  <a href="#-screenshots">Screenshots</a> •
  <a href="#-key-features">Features</a> •
  <a href="#-tech-stack">Tech Stack</a> •
  <a href="#-installation">Install</a> •
  <a href="#-privacy-legal--governance">Privacy &amp; Legal</a> •
  <a href="#-مستندات-فارسی">مستندات فارسی</a>
</p>

---

## 📸 Screenshots

<table>
  <tr>
    <td align="center" width="33%">
      <strong>Home (Liquid Glass)</strong><br/>
      <img src="docs/screenshots/home-dark.png" alt="Soundify Home Dark Mode" width="240" />
    </td>
    <td align="center" width="33%">
      <strong>Now Playing</strong><br/>
      <img src="docs/screenshots/player-now-playing.png" alt="Soundify Now Playing Screen" width="240" />
    </td>
    <td align="center" width="33%">
      <strong>Explore (Dark Mode)</strong><br/>
      <img src="docs/screenshots/explore-dark.png" alt="Soundify Explore Dark Mode" width="240" />
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <strong>Explore (Light Mode)</strong><br/>
      <img src="docs/screenshots/explore-light.png" alt="Soundify Explore Light Mode" width="240" />
    </td>
    <td align="center" width="33%">
      <strong>Global Search &amp; Playlists</strong><br/>
      <img src="docs/screenshots/global-search.png" alt="Soundify Global Search and Playlists" width="240" />
    </td>
    <td align="center" width="33%">
      <strong>Artist Discography</strong><br/>
      <img src="docs/screenshots/artist-discography.png" alt="Soundify Artist Discography and Album Detail" width="240" />
    </td>
  </tr>
</table>

---

## 🌐 English Documentation

### About Soundify

**Soundify Android** is an independent, open-source music player engineered for Android 10+. It pairs a fluid **Liquid Glass** interface (with Dark, Light, and switchable Classic themes) with a native **AndroidX Media3 / ExoPlayer** background engine, offline-first downloads, global multi-source discovery, synchronized lyrics, **Android Auto**, and full bilingual **English (LTR)** & **Persian (RTL)** support.

### ✨ Key Features

| Category | Highlights |
| :--- | :--- |
| **🎨 Liquid Glass & Dual Themes** | Translucent glass surfaces, dynamic album-art color palettes, Dark & Light modes, switchable Classic theme, and crisp RTL/LTR typography. |
| **🎵 Native Media3 ExoPlayer** | Resilient background playback, lockscreen/notification/Control Center cover artwork (with `FileProvider` & CDN proxy fallback), gapless-ready queue controls, and anti-skip safeguards. |
| **🚗 Android Auto & Car Lyrics** | Full Android Auto browse & playback integration plus optional real-time synced lyrics sent cleanly over Bluetooth AVRCP. |
| **🌍 Global Search & Discovery** | Multi-source track & playlist search, Finglish/Persian live autocomplete, artist discography with album detail cards, trending charts, nostalgic mixes, and style-aware Smart Radio. |
| **💾 True Offline-First & Data Saver** | Local `MediaStore` + app-private offline storage, resumable HTTP `Range` downloads (pause/resume without losing progress), cached offline artwork/lyrics, and a one-tap **Data Saver** mode. |
| **🎤 Multi-Source Synced Lyrics** | Line-by-line `.lrc` lookup across multiple lyric providers with auto-scroll, timing offset adjustment, animated canvas previews, and lyric story video export. |
| **🔄 Soundify Connect & Backups** | Optional cross-device playback control & sync, plus local **JSON Backup & Restore** for playlists, history, favorites, and settings. |
| **📦 In-App GitHub Updater** | Checks GitHub Releases directly inside the app with resumable background downloads and SHA-256 verification before installation. |

### 🧱 Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend UI** | Next.js 15 (Static Export), React 19, TypeScript, Tailwind CSS 4, Glisse, Phosphor Icons |
| **Mobile Bridge** | Capacitor 8 (`@capacitor/android`, `@capacitor/app`, `@capacitor/haptics`) |
| **Native Android Engine** | Java, AndroidX Media3 (`exoplayer`, `exoplayer-hls`, `datasource`, `session`), `MediaStore`, `FileProvider` |
| **Testing & Quality** | Vitest (`180` test files / `1008` tests), TypeScript strict checks, ESLint, live-device Android verification |

### 📥 Installation

1. Open the [Latest Release](https://github.com/farzadzx1234/Soundify-Android/releases/latest) page.
2. Download `Soundify-v*.apk` from the **Assets** section.
3. Open the downloaded APK on your Android device (**Android 10.0 / API 29+**) and tap **Install**.
4. Launch **Soundify** — future releases can be checked and downloaded directly inside the app.

<details>
<summary><strong>🛠️ Build from Source</strong></summary>

**Prerequisites:** Node.js 20+, JDK 17+, Android SDK (API 29+).

```bash
git clone https://github.com/farzadzx1234/Soundify-Android.git
cd Soundify-Android
npm install

# Verify types & tests
npx tsc --noEmit
npm test

# Export web bundle & sync Android project
npm run build:export
npx cap sync android

# Build debug APK
cd android
./gradlew assembleDebug   # Windows: .\gradlew.bat assembleDebug
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for full contributor guidelines.
</details>

---

### 🛡️ Privacy, Legal & Governance

Soundify Android is committed to transparency, user privacy, security hygiene, and open-source compliance:

| Document | Purpose |
| :--- | :--- |
| [**LICENSE**](LICENSE) | Full standard **MIT License** text (`Copyright © 2026 Farzad Alizadeh`). |
| [**LEGAL.md**](LEGAL.md) | Non-affiliation notice, no-hosting architecture, DMCA & copyright policy, and terms of use (EN / FA). |
| [**PRIVACY.md**](PRIVACY.md) | Zero-ads, zero-tracking privacy policy, local storage details, and Android permissions breakdown (EN / FA). |
| [**SECURITY.md**](SECURITY.md) | Supported versions, private vulnerability reporting, and security architecture commitments. |
| [**THIRD_PARTY_NOTICES.md**](THIRD_PARTY_NOTICES.md) | Open-source dependency attributions and licenses. |
| [**CONTRIBUTING.md**](CONTRIBUTING.md) | Setup, build commands, PR standards, and compliance checks. |
| [**CODE_OF_CONDUCT.md**](CODE_OF_CONDUCT.md) | Contributor Covenant v2.1 community guidelines. |

> **Legal Disclaimer:** Soundify Android is an **independent, non-commercial, open-source audio player**. It is **not** affiliated with, endorsed by, or connected to Apple Inc. (Apple Music), Spotify AB, Google LLC (YouTube / YouTube Music), SoundCloud, Deezer, LRCLIB, or Musixmatch. It does **not** host copyrighted audio/video files or circumvent DRM. All trademarks and artwork belong to their respective owners. Distributed *"AS IS"* without warranty under the [MIT License](LICENSE).

---

<div dir="rtl">

## 📖 مستندات فارسی

### درباره ساندیفای

**ساندیفای اندروید (Soundify Android)** یک موزیک‌پلیر مستقل و متن‌باز برای اندروید ۱۰ به بالاست که طراحی مدرن **Liquid Glass** (حالت تاریک، روشن و تم کلاسیک قابل انتخاب) را با موتور پخش بومی **AndroidX Media3 / ExoPlayer**، دانلود و پخش آفلاین، جستجوی چندمنبعی، نمایش هم‌زمان متن ترانه‌ها، پشتیبانی از **Android Auto** و رابط کاربری کاملاً دوزبانه (فارسی راست‌چین و انگلیسی چپ‌چین) ترکیب می‌کند.

### ✨ ویژگی‌های کلیدی

- **طراحی Liquid Glass و دو تم تاریک/روشن:** رابط شیشه‌ای پویا با استخراج رنگ از کاور آهنگ، حالت تاریک و روشن و امکان انتخاب تم کلاسیک از تنظیمات.
- **موتور پخش بومی Media3 / ExoPlayer:** پخش پایدار در پس‌زمینه، نمایش واقعی کاور آهنگ در صفحه قفل، نوتیفیکیشن سنتر و کنترل سنتر سیستم، همراه با محافظت در برابر پرش ناخواسته ترک‌ها.
- **Android Auto و متن زنده روی سیستم خودرو:** مرور و پخش کامل روی نمایشگر خودرو و ارسال اختیاری لایریک هم‌زمان از طریق بلوتوث AVRCP.
- **جستجوی جهانی، فینگلیش و صفحه هنرمندان:** جستجوی آهنگ و پلی‌لیست، تکمیل خودکار فارسی و فینگلیش، دیسکوگرافی تفکیک‌شده هنرمندان و رادیو هوشمند هم‌سبک.
- **حالت آفلاین واقعی و صرفه‌جویی اینترنت:** ذخیره محلی آهنگ/کاور/لایریک، دانلود قابل توقف و ادامه (`HTTP Range`) و حالت کم‌مصرف اینترنت با یک لمس.
- **لایریک چندمنبعی و ابزارهای ویدیو:** جستجو در چندین منبع متن ترانه، اسکرول خودکار هم‌زمان، تنظیم تایمینگ و ساخت خروجی ویدیو لایریک.
- **Soundify Connect و پشتیبان‌گیری:** همگام‌سازی اختیاری بین دستگاه‌ها و امکان پشتیبان‌گیری و بازیابی JSON از تنظیمات.
- **به‌روزرسانی درون‌برنامه‌ای:** بررسی و دانلود آخرین نسخه از گیت‌هاب همراه با ادامه دانلود پس از بستن صفحه و بررسی یکپارچگی پیش از نصب.

### 📥 راهنمای نصب

۱. وارد صفحه [آخرین نسخه منتشرشده (Latest Release)](https://github.com/farzadzx1234/Soundify-Android/releases/latest) شوید.  
۲. جدیدترین فایل `Soundify-v*.apk` را از بخش **Assets** دانلود کنید.  
۳. فایل را روی گوشی اندرویدی خود (اندروید ۱۰ به بالا) اجرا و **نصب (Install)** کنید.  
۴. نسخه‌های بعدی مستقیماً از داخل برنامه قابل بررسی و دانلود هستند.

### 🛡️ حریم خصوصی، امنیت و نکات حقوقی

- **بدون تبلیغات و بدون ردیابی:** جزئیات کامل در [PRIVACY.md](PRIVACY.md).
- **گزارش خصوصی آسیب‌پذیری امنیتی:** پیش از ثبت هرگونه Issue عمومی، [SECURITY.md](SECURITY.md) را مطالعه کنید.
- **استقلال، کپی‌رایت و DMCA:** ساندیفای هیچ فایل دارای حق نشری را میزبانی نمی‌کند، DRM را دور نمی‌زند و هیچ وابستگی رسمی با اپل، اسپاتیفای، یوتیوب/گوگل، ساندکلود، دیزر یا سرویس‌های شخص ثالث ندارد. متن کامل در [LEGAL.md](LEGAL.md) موجود است.
- **مجوز انتشار:** این پروژه تحت [مجوز رسمی MIT](LICENSE) منتشر شده است.

</div>

---

<p align="center">
  Developed with care by <strong>Farzad Alizadeh</strong> (<a href="https://github.com/farzadzx1234">@farzadzx1234</a>) • Licensed under <a href="LICENSE">MIT</a>
</p>
