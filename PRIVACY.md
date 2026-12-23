# Privacy Policy

*Last updated: December 23, 2026*

**Soundify Android** is designed around privacy by default. We believe a music player should play your music — not track you.

---

## English

### 1. Summary
- **No ads** — zero advertising networks or ad identifiers.
- **No tracking or analytics SDKs** — no telemetry, behavioral profiling, or crash-tracking SaaS.
- **No data selling or brokering** — your listening habits are never sold or shared with third-party marketers.

### 2. Data Stored Locally on Your Device
By default, all personal app data stays directly on your Android device:
- **Offline audio, covers & cached lyrics:** Saved inside app-private storage (`files/soundify_offline/`, `cache/auto_covers/`) or your device's `Music/Soundify` directory via `MediaStore`.
- **Playback state, queue, history, favorites, playlists & settings:** Stored locally on-device (WebView storage / IndexedDB).
- **Connected platform sessions:** If you optionally sign in to external services inside the app, session cookies remain strictly inside your local device container and are cleared immediately when you disconnect or log out.

### 3. Optional Network & Cloud Features
Network requests occur only when you actively use online features:
- **Global Search, Streaming, Cover Art & Lyrics:** Queries are sent to the respective source endpoints (or your configured backend proxy when a direct CDN times out). **Developer backend auth tokens (`Authorization: Bearer`) are never sent to third-party CDNs.**
- **Soundify Connect & Optional Account Sync:** Disabled unless you explicitly sign in and enable sync. You can export or restore your personal data anytime using JSON Backup & Restore in Settings.
- **In-App Update Check:** Queries the public GitHub Releases API (`api.github.com/repos/farzadzx1234/Soundify-Android/releases`) to detect newer versions.

### 4. Android Permissions Explained
| Permission | Why It Is Used |
| :--- | :--- |
| `INTERNET` / `ACCESS_NETWORK_STATE` | Streaming audio, loading cover art/lyrics, checking connectivity status, and downloading updates. |
| `FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_MEDIA_PLAYBACK` | Continuous background playback and system media notification controls. |
| `WAKE_LOCK` | Prevents audio stuttering when the screen is locked. |
| `POST_NOTIFICATIONS` | Displays playback controls and update download progress notifications (Android 13+). |
| `READ_MEDIA_AUDIO` (or legacy storage) | Discovers and plays local music files stored on your device. |
| `BLUETOOTH` / `BLUETOOTH_CONNECT` | Detects Bluetooth car audio output to optionally send synced lyrics over AVRCP. |
| `REQUEST_INSTALL_PACKAGES` | Opens the Android installer when you explicitly install an in-app downloaded update APK. |

### 5. Data Control & Deletion
You are in full control of your data at all times:
- Remove individual offline tracks, clear caches, disconnect linked accounts, or export/reset data from **Settings** and **Library**.
- Uninstalling Soundify Android permanently removes all app-private local data and session cookies.

### 6. Contact
For privacy questions, please open an issue in the [Soundify-Android repository](https://github.com/farzadzx1234/Soundify-Android/issues).

---

<div dir="rtl">

## فارسی — سیاست حفظ حریم خصوصی

**ساندیفای اندروید** با رویکرد «حریم خصوصی به‌صورت پیش‌فرض» ساخته شده است:
- **بدون تبلیغات:** هیچ شبکه تبلیغاتی یا شناسه تبلیغاتی وجود ندارد.
- **بدون ردیابی و تحلیلگر:** هیچ SDK ردیابی رفتار کاربر در برنامه گنجانده نشده است.
- **عدم فروش اطلاعات:** سابقه پخش و اطلاعات شما هرگز فروخته یا با اشخاص ثالث به اشتراک گذاشته نمی‌شود.

### ذخیره‌سازی محلی و کنترل کامل کاربر
- آهنگ‌های آفلاین، کاورها، لایریک‌های ذخیره‌شده، صف پخش، تاریخچه، علاقه‌مندی‌ها و تنظیمات به‌صورت پیش‌فرض روی گوشی خودتان ذخیره می‌شوند.
- توکن‌ها و نشست‌های حساب‌های متصل فقط در محیط ایزوله دستگاه شما نگهداری می‌شوند و با خروج از حساب فوراً پاک می‌شوند.
- توکن احراز هویت سرور ساندیفای (`Authorization: Bearer`) **هرگز** برای CDNها یا سرویس‌های شخص ثالث ارسال نمی‌شود.
- ویژگی‌هایی مانند **Soundify Connect** و همگام‌سازی ابری کاملاً اختیاری هستند و می‌توانید هر زمان از بخش **تنظیمات** پشتیبان JSON بگیرید یا همه داده‌ها را پاک کنید.

### مجوزهای اندروید
برنامه فقط مجوزهای ضروری برای پخش در پس‌زمینه (`FOREGROUND_SERVICE_MEDIA_PLAYBACK`)، نمایش کنترلر اعلان (`POST_NOTIFICATIONS`)، خواندن فایل‌های صوتی محلی (`READ_MEDIA_AUDIO`)، جلوگیری از قطع صدا در صفحه قفل (`WAKE_LOCK`)، ارسال لایریک خودرو روی بلوتوث (`BLUETOOTH_CONNECT`)، اتصال اینترنت (`INTERNET`) و نصب آپدیت‌هایی که خودتان تایید می‌کنید (`REQUEST_INSTALL_PACKAGES`) را درخواست می‌کند.

</div>
