param(
    [string]$OutPath = "$env:USERPROFILE\.soundify-keys\soundify-release.jks",
    [string]$Alias = "soundify-release",
    [int]$ValidityDays = 10000
)

$ErrorActionPreference = "Stop"

$parent = Split-Path -Parent $OutPath
if (-not (Test-Path $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
}

if (Test-Path $OutPath) {
    Write-Host "Keystore already exists at $OutPath — refusing to overwrite." -ForegroundColor Yellow
    exit 1
}

Write-Host "Generating Soundify Android release keystore at: $OutPath" -ForegroundColor Cyan
Write-Host "Keep a secure offline backup of this file and passwords — losing it prevents future in-place updates." -ForegroundColor Yellow

& keytool -genkeypair -v `
    -keystore $OutPath `
    -keyalg RSA `
    -keysize 4096 `
    -validity $ValidityDays `
    -alias $Alias `
    -storetype JKS

Write-Host ""
Write-Host "Next steps:" -ForegroundColor Green
Write-Host "1. Copy android/keystore.properties.example -> android/keystore.properties"
Write-Host "2. Set storeFile=$($OutPath -replace '\\','/'), keyAlias=$Alias, storePassword, and keyPassword"
Write-Host "3. Run: cd android; .\gradlew.bat assembleRelease"
Write-Host "NOTE: Devices currently running a debug-signed APK must uninstall once before installing a release-signed APK."
