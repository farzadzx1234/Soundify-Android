# Security Policy

We take the security of **Soundify Android** and its users seriously. If you discover a security vulnerability, please disclose it responsibly so we can investigate and ship a fix quickly.

---

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.3.x` (Latest) | ✅ Yes |
| `< 1.3.0` | ❌ No (please upgrade to the [latest release](https://github.com/farzadzx1234/Soundify-Android/releases/latest)) |

---

## Reporting a Vulnerability

**Please do NOT open a public GitHub issue for security vulnerabilities.**

Instead, please report vulnerabilities privately through one of the following channels:
1. **GitHub Private Vulnerability Reporting (Preferred):** Open the **Security** tab of this repository → **Advisories** → **Report a vulnerability**.
2. **Encrypted / Private Maintainer Contact:** Reach out directly to [@farzadzx1234](https://github.com/farzadzx1234) with the subject line `[Security] Soundify Android` (include minimal details until a private channel is confirmed).

Please include:
- Affected app version (`v1.x.y`) and Android version / device model.
- Clear description of the vulnerability and potential impact.
- Step-by-step reproduction instructions or a minimal proof of concept.

### Response Target
- **Acknowledgment:** Within **48 hours** of receipt.
- **Triage & Fix:** We aim to validate critical issues immediately and release a patched build in the next `1.3.x` update, crediting reporters if desired.

---

## Security Architecture Commitments

Soundify Android enforces the following controls in code:

- **Strict Credential Scoping:** `Authorization: Bearer` tokens are attached exclusively when targeting verified Soundify backend endpoints (`YouTubeDirectPlugin.isSoundifyBackendUrl(...)`) — never forwarded to third-party CDNs or external image/audio hosts.
- **Scoped FileProvider Sharing:** Cached cover artwork `content://` URIs are granted read-only access (`FLAG_GRANT_READ_URI_PERMISSION`) strictly to `com.android.systemui` and Android Auto hosts (`com.google.android.projection.gearhead`, `com.google.android.apps.automotive.templates.host`).
- **Transport Safety & Input Validation:** Remote URLs are validated by scheme (`http`/`https`), cross-protocol redirects are bounded, image reads are byte-capped (4 MB max) to prevent memory exhaustion, and downloads validate integrity cleanly.
- **In-App Update Verification:** Downloaded update packages from GitHub Releases are verified with **SHA-256 checksum** checks before prompting installation.
- **Zero Hardcoded Secrets:** API keys, signing passwords, and private credentials must never be committed to source control.
- **Safe Playback Circuit Breakers:** Native and WebView playback layers enforce bounds against infinite error/skip loops and Binder IPC payload limits.

---

<div dir="rtl">

## فارسی — سیاست امنیت و گزارش آسیب‌پذیری

لطفاً آسیب‌پذیری‌های امنیتی را در بخش **Issues عمومی ثبت نکنید**.  
برای گزارش خصوصی، از تب **Security → Advisories → Report a vulnerability** در همین مخزن استفاده کنید. گزارش‌ها معمولاً ظرف **۴۸ ساعت** بررسی و پاسخ داده می‌شوند.

برنامه از ارسال توکن احراز هویت به دامنه‌های شخص ثالث جلوگیری می‌کند، مجوزهای `FileProvider` را فقط برای `SystemUI` و `Android Auto` محدود می‌سازد، حجم تصاویر و ریدایرکت‌ها را کنترل می‌کند و بسته‌های به‌روزرسانی را پیش از نصب از نظر یکپارچگی بررسی می‌کند.

</div>
