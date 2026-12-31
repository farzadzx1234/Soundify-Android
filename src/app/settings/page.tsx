"use client";

import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
  BroomIcon,
  CaretLeftIcon,
  CheckCircleIcon,
  CloudArrowUpIcon,
  CloudCheckIcon,
  DeviceMobileIcon,
  DownloadSimpleIcon,
  FadersIcon,
  FilmSlateIcon,
  FolderSimpleIcon,
  GlobeHemisphereWestIcon,
  GlobeIcon,
  HardDriveIcon,
  InfoIcon,
  KeyIcon,
  LeafIcon,
  MagnifyingGlassIcon,
  PaintBrushIcon,
  PencilSimpleIcon,
  ShieldCheckIcon,
  SignOutIcon,
  SoundcloudLogoIcon,
  SparkleIcon,
  SpotifyLogoIcon,
  TrashIcon,
  TrophyIcon,
  UploadSimpleIcon,
  UserCircleIcon,
  WarningCircleIcon,
  WaveformIcon,
  XIcon,
} from "@phosphor-icons/react";
import { api } from "@/lib/api";
import { openAudioEffectsSheet } from "@/lib/audioEffects";
import { openReplayModal } from "@/lib/listeningPersonalization";
import type { AdminUser } from "@/lib/types";
import { useAuth } from "@/context/AuthContext";
import { useI18n, type Lang } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme, type ThemeChoice } from "@/context/ThemeContext";
import { Button, GlassSegmented, Switch } from "@/components/GlassControls";
import { SettingsCategorySheet } from "@/components/SettingsCategorySheet";
import { useDownloadedTracks } from "@/lib/downloadManager";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import {
  APP_BUILD_NUMBER,
  APP_CHANNEL,
  APP_VERSION,
  cancelInAppApkDownload,
  checkGitHubReleaseUpdate,
  getAppUpdateDownloadState,
  installReadyApk,
  isInAppUpdaterSupported,
  isTrustedReleaseUrl,
  openInstallPermissionSettings,
  startInAppApkDownload,
  subscribeAppUpdateDownload,
  subscribeAvailableRelease,
  GITHUB_RELEASES_LATEST_PAGE,
  type AppReleaseUpdateInfo,
  type AppUpdateDownloadState,
} from "@/lib/appVersion";
import { openAppUpdateSheet, parseReleaseNotesLines } from "@/components/AppUpdateDialog";
import { getBackendUrl } from "@/lib/mobileBackend";
import { isAndroidNative } from "@/lib/androidBridge";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { isNativeAudioAvailable } from "@/lib/nativeAudioBridge";
import { setNativeSmartTrackBuffering } from "@/lib/androidMediaSession";
import { setAutoMixEnabled, useAutoMixEnabled } from "@/lib/smartAutoMix";
import { clearYouTubeSignIn, getYouTubeAuthStatus, openYouTubeSignIn } from "@/lib/youtubeDirect";
import { clearConnectedAccountCache, notifyConnectedAccountsChanged, useConnectedAccounts } from "@/lib/connectedAccounts";
import {
  setMotionArtworkEnabled,
  setMotionArtworkQuality,
  useMotionArtworkEnabled,
  useMotionArtworkQuality,
  type MotionArtworkQuality,
} from "@/lib/motionArtwork";
import { setDataSaverEnabled, useDataSaverEnabled } from "@/lib/dataSaver";
import {
  exportBackupJsonFile,
  getFollowedArtistsList,
  restoreFullBackupJson,
  syncPlaylistsWithCloudNow,
} from "@/lib/backupRestore";
import { useCustomPlaylists } from "@/lib/customPlaylists";
import { LiquidGlassSettingsCard } from "@/liquidglass/LiquidGlassSettingsCard";

const LOCAL_PREF_EVENT = "soundify-local-pref-change";

const AVATAR_SWATCHES = [
  "#6366f1",
  "#8b5cf6",
  "#ec4899",
  "#f43f5e",
  "#f97316",
  "#eab308",
  "#10b981",
  "#14b8a6",
  "#0ea5e9",
  "#3b82f6",
];

function useLocalStorageBool(key: string, defaultValue = true): [boolean, (next: boolean) => void] {
  const value = useSyncExternalStore(
    (onStoreChange) => {
      const onStorage = (e: StorageEvent) => {
        if (e.key === key) onStoreChange();
      };
      const onLocal = () => onStoreChange();
      window.addEventListener("storage", onStorage);
      window.addEventListener(LOCAL_PREF_EVENT, onLocal);
      return () => {
        window.removeEventListener("storage", onStorage);
        window.removeEventListener(LOCAL_PREF_EVENT, onLocal);
      };
    },
    () => {
      try {
        const stored = window.localStorage.getItem(key);
        return stored === null ? defaultValue : stored === "true";
      } catch {
        return defaultValue;
      }
    },
    () => defaultValue,
  );

  const setValue = (next: boolean) => {
    try {
      window.localStorage.setItem(key, String(next));
      window.dispatchEvent(new Event(LOCAL_PREF_EVENT));
    } catch {
      // Ignore storage quota errors
    }
  };

  return [value, setValue];
}

export default function SettingsPage() {
  const { user, updateProfile, changePassword, openAuthDialog, logout } = useAuth();
  const { lang, setLang, t, formatNum } = useI18n();
  const { choice, setChoice } = useTheme();
  const { visualizerEnabled, setVisualizerEnabled } = usePlayer();

  const [highQuality, handleToggleHighQuality] = useLocalStorageBool("soundify_hq", true);
  const [offlineCache, handleToggleOfflineCache] = useLocalStorageBool("soundify_offline_cache", true);
  const [smartTrackBuffering, setSmartTrackBufferingStorage] = useLocalStorageBool("soundify_smart_track_buffering", false);
  const [carLiveLyrics, setCarLiveLyricsStorage] = useLocalStorageBool("soundify_car_live_lyrics", true);
  const handleToggleSmartTrackBuffering = (nextVal: boolean) => {
    setSmartTrackBufferingStorage(nextVal);
    void setNativeSmartTrackBuffering(nextVal);
  };
  const isAndroidMounted = useSyncExternalStore(
    () => () => {},
    () => isAndroidNative(),
    () => false,
  );
  const handleToggleCarLiveLyrics = (nextVal: boolean) => {
    setCarLiveLyricsStorage(nextVal);
    try {
      window.dispatchEvent(new CustomEvent("soundify-car-lyrics-changed", { detail: { enabled: nextVal } }));
    } catch {}
  };
  const autoMixEnabled = useAutoMixEnabled();
  const motionArtworkEnabled = useMotionArtworkEnabled();
  const motionArtworkQuality = useMotionArtworkQuality();
  const dataSaverEnabled = useDataSaverEnabled();
  const customPlaylists = useCustomPlaylists();
  const backupFileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [backupBusy, setBackupBusy] = useState<"sync" | "export" | "import" | null>(null);
  const [backupStatusMsg, setBackupStatusMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const followedArtistsCount = useSyncExternalStore(
    (onChange) => {
      if (typeof window === "undefined") return () => {};
      window.addEventListener("soundify:followed-artists-change", onChange);
      window.addEventListener("storage", onChange);
      return () => {
        window.removeEventListener("soundify:followed-artists-change", onChange);
        window.removeEventListener("storage", onChange);
      };
    },
    () => getFollowedArtistsList().length,
    () => 0,
  );
  const [ytSignedIn, setYtSignedIn] = useState(false);
  const [ytBotBlocked, setYtBotBlocked] = useState(false);
  const [ytAuthBusy, setYtAuthBusy] = useState(false);
  const {
    accounts: connectedAccounts,
    syncBusyPlatform,
    connectPlatform,
    disconnectPlatform,
  } = useConnectedAccounts(false);

  useEffect(() => {
    if (!isAndroidMounted) return;
    let active = true;
    void getYouTubeAuthStatus().then((st) => {
      if (!active) return;
      setYtSignedIn(st.signedIn);
      setYtBotBlocked(st.botBlocked);
    });
    return () => {
      active = false;
    };
  }, [isAndroidMounted, connectedAccounts.youtube.signedIn]);

  const [accountError, setAccountError] = useState(false);
  const accountBusy = ytAuthBusy || syncBusyPlatform !== null;
  const toggleAccount = async (platform: "spotify" | "soundcloud") => {
    if (accountBusy) return;
    setAccountError(false);
    void triggerHapticFeedback("selection");
    try {
      if (connectedAccounts[platform].signedIn) await disconnectPlatform(platform);
      else await connectPlatform(platform, lang);
    } catch {
      setAccountError(true);
    }
  };

  const handleYouTubeSignInToggle = async () => {
    if (accountBusy) return;
    setAccountError(false);
    void triggerHapticFeedback("selection");
    setYtAuthBusy(true);
    try {
      if (ytSignedIn) {
        if (!(await clearYouTubeSignIn())) {
          setAccountError(true);
          return;
        }
        clearConnectedAccountCache("youtube");
        setYtSignedIn(false);
        notifyConnectedAccountsChanged();
      } else {
        const res = await openYouTubeSignIn();
        if (!res.ok) {
          setAccountError(true);
          return;
        }
        setYtSignedIn(res.signedIn);
        if (res.signedIn) setYtBotBlocked(false);
        notifyConnectedAccountsChanged();
      }
    } finally {
      setYtAuthBusy(false);
    }
  };

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [releaseUpdateInfo, setReleaseUpdateInfo] = useState<AppReleaseUpdateInfo | null>(null);
  const [updateCheckStatus, setUpdateCheckStatus] = useState<"idle" | "up-to-date" | "available" | "error">("idle");
  const [updateDownloadState, setUpdateDownloadState] = useState<AppUpdateDownloadState>(() => getAppUpdateDownloadState());

  useEffect(() => {
    const unsubDownload = subscribeAppUpdateDownload((next) => {
      setUpdateDownloadState(next);
    });
    const unsubRelease = subscribeAvailableRelease((next) => {
      if (!next) return;
      setReleaseUpdateInfo(next);
      setUpdateCheckStatus(next.hasUpdate ? "available" : "up-to-date");
    });
    return () => {
      unsubDownload();
      unsubRelease();
    };
  }, []);

  const handleCheckUpdate = async () => {
    void triggerHapticFeedback("selection");
    setCheckingUpdate(true);
    try {
      const res = await checkGitHubReleaseUpdate({ force: true, backendBaseUrl: getBackendUrl() });
      if (!res) {
        setUpdateCheckStatus("error");
      } else {
        setReleaseUpdateInfo(res);
        setUpdateCheckStatus(res.hasUpdate ? "available" : "up-to-date");
      }
    } catch {
      setUpdateCheckStatus("error");
    } finally {
      setCheckingUpdate(false);
    }
  };

  // Storage management controls
  const {
    downloadedTracks,
    storageBudgetInfo,
    clearAll: clearAllOfflineTracks,
    clearCache: clearOfflineAudioCache,
  } = useDownloadedTracks();
  const [allCacheCleared, setAllCacheCleared] = useState(false);
  const [confirmClearAllCache, setConfirmClearAllCache] = useState(false);
  const [confirmDeleteAllDownloads, setConfirmDeleteAllDownloads] = useState(false);
  const {
    sheetRef: clearCacheSheetRef,
    backdropRef: clearCacheBackdropRef,
    requestClose: requestCloseClearCache,
    dragHandlers: clearCacheDragHandlers,
  } = useSmoothSheetMotion({
    isOpen: confirmClearAllCache,
    onDismissComplete: () => setConfirmClearAllCache(false),
  });
  const {
    sheetRef: deleteAllSheetRef,
    backdropRef: deleteAllBackdropRef,
    requestClose: requestCloseDeleteAll,
    dragHandlers: deleteAllDragHandlers,
  } = useSmoothSheetMotion({
    isOpen: confirmDeleteAllDownloads,
    onDismissComplete: () => setConfirmDeleteAllDownloads(false),
  });

  // Collapsible disclosure panels (smooth GPU accordion)
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [changePwdOpen, setChangePwdOpen] = useState(false);
  const [activeSheet, setActiveSheet] = useState<
    "account" | "appearance" | "playback" | "connections" | "storage" | "admin" | "about" | null
  >(null);
  const openSettingsSheet = (
    id: "account" | "appearance" | "playback" | "connections" | "storage" | "admin" | "about",
  ) => {
    void triggerHapticFeedback("selection");
    setActiveSheet(id);
  };

  const formatSize = (bytes: number) => {
    if (!bytes || bytes <= 0) return `0 MB`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (102.4 * 1024)) / 10} MB`;
    return `${Math.round(bytes / (10.24 * 1024 * 1024)) / 100} GB`;
  };

  const handleConfirmClearAllCaches = () => {
    setConfirmClearAllCache(false);
    clearOfflineAudioCache();
    if (typeof window !== "undefined" && "caches" in window) {
      caches.keys().then((names) => {
        names.forEach((name) => caches.delete(name));
      }).catch(() => {});
    }
    setAllCacheCleared(true);
    setTimeout(() => setAllCacheCleared(false), 2600);
  };

  const handleConfirmDeleteAllDownloads = async () => {
    setConfirmDeleteAllDownloads(false);
    await clearAllOfflineTracks();
  };

  useEffect(() => {
    if (!confirmClearAllCache && !confirmDeleteAllDownloads) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setConfirmClearAllCache(false);
        setConfirmDeleteAllDownloads(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmClearAllCache, confirmDeleteAllDownloads]);

  // Profile edit (synced from user without effect cascade)
  const [syncedUser, setSyncedUser] = useState(user);
  const [editDisplayName, setEditDisplayName] = useState(user?.displayName || "");
  const [editDisplayNameFa, setEditDisplayNameFa] = useState(user?.displayNameFa || "");
  const [editAvatarColor, setEditAvatarColor] = useState(user?.avatarColor || "#6366f1");
  if (user !== syncedUser) {
    setSyncedUser(user);
    if (user) {
      setEditDisplayName(user.displayName || "");
      setEditDisplayNameFa(user.displayNameFa || "");
      setEditAvatarColor(user.avatarColor || "#6366f1");
    }
  }
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<string | null>(null);

  // Change password
  const [currentPwd, setCurrentPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdFeedback, setPwdFeedback] = useState<string | null>(null);

  // Admin permissions management state
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]);
  const [adminUsersLoading, setAdminUsersLoading] = useState(false);
  const [adminSearchQuery, setAdminSearchQuery] = useState("");
  const [adminActionFeedback, setAdminActionFeedback] = useState<string | null>(null);
  const [globalArchiveEnabled, setGlobalArchiveEnabled] = useState(false);
  const [globalArchiveBusy, setGlobalArchiveBusy] = useState(false);
  const [archiveStats, setArchiveStats] = useState<{ totalUsers: number; archiveAllowedUsers: number; archiveBlockedUsers: number } | null>(null);
  const [settingsSearchQuery, setSettingsSearchQuery] = useState("");

  const matchesSettingsSearch = useCallback(
    (...keywords: string[]) => {
      const q = settingsSearchQuery.trim().toLowerCase();
      if (!q) return true;
      return keywords.some((kw) => kw.toLowerCase().includes(q));
    },
    [settingsSearchQuery],
  );

  const fetchAdminUsers = useCallback(async () => {
    if (!user || (user.role !== "admin" && !user.isAdmin)) return;
    setAdminUsersLoading(true);
    try {
      const [res, archiveRes] = await Promise.all([
        api.adminGetUsers({ limit: 50 }),
        api.adminGetArchiveAccess().catch(() => null),
      ]);
      setAdminUsers(Array.isArray(res?.users) ? res.users : []);
      if (archiveRes) {
        setGlobalArchiveEnabled(Boolean(archiveRes.globalArchiveEnabled));
        setArchiveStats(archiveRes.stats);
      }
    } catch {
      // Ignore
    } finally {
      setAdminUsersLoading(false);
    }
  }, [user]);

  useEffect(() => {
    let active = true;
    if (user?.role === "admin" || user?.isAdmin) {
      api
        .adminGetUsers({ limit: 50 })
        .then((res) => {
          if (active) setAdminUsers(Array.isArray(res?.users) ? res.users : []);
        })
        .catch(() => {});
      api
        .adminGetArchiveAccess()
        .then((res) => {
          if (active && res) {
            setGlobalArchiveEnabled(Boolean(res.globalArchiveEnabled));
            setArchiveStats(res.stats);
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [user]);

  const handleToggleGlobalArchive = async (nextValue: boolean) => {
    const prev = globalArchiveEnabled;
    setGlobalArchiveEnabled(nextValue);
    setGlobalArchiveBusy(true);
    try {
      const res = await api.adminSetArchiveAccess(nextValue);
      setGlobalArchiveEnabled(Boolean(res.globalArchiveEnabled));
      setArchiveStats(res.stats);
      setAdminActionFeedback(
        lang === "fa"
          ? res.globalArchiveEnabled
            ? "آرشیو ساندیفای برای کاربران مجاز باز شد."
            : "آرشیو ساندیفای به‌صورت همگانی موقتاً بسته شد."
          : res.globalArchiveEnabled
            ? "Soundify archive opened for allowed users."
            : "Soundify archive temporarily closed for all users.",
      );
      setTimeout(() => setAdminActionFeedback(null), 3500);
    } catch {
      setGlobalArchiveEnabled(prev);
      setAdminActionFeedback(
        lang === "fa" ? "خطا در تغییر وضعیت همگانی آرشیو" : "Failed to update global archive access",
      );
      setTimeout(() => setAdminActionFeedback(null), 3500);
    } finally {
      setGlobalArchiveBusy(false);
    }
  };

  const handleToggleUserArchiveAccess = async (targetUserId: string, nextValue: boolean) => {
    setAdminUsers((prev) =>
      prev.map((u) => (u.id === targetUserId ? { ...u, canAccessArchive: nextValue } : u)),
    );
    try {
      await api.adminUpdateUserPermissions(targetUserId, { canAccessArchive: nextValue });
      setAdminActionFeedback(
        lang === "fa"
          ? `دسترسی آرشیو ساندیفای کاربر ${nextValue ? "فعال" : "مسدود"} شد.`
          : `User archive access ${nextValue ? "granted" : "revoked"}.`,
      );
      setTimeout(() => setAdminActionFeedback(null), 3000);
    } catch {
      setAdminUsers((prev) =>
        prev.map((u) => (u.id === targetUserId ? { ...u, canAccessArchive: !nextValue } : u)),
      );
      setAdminActionFeedback(
        lang === "fa" ? "خطا در به‌روزرسانی دسترسی آرشیو کاربر" : "Failed to update user archive permission",
      );
      setTimeout(() => setAdminActionFeedback(null), 3000);
    }
  };

  const handleToggleUserGlobalSearch = async (targetUserId: string, nextValue: boolean) => {
    setAdminUsers((prev) =>
      prev.map((u) => (u.id === targetUserId ? { ...u, canAccessGlobalSearch: nextValue } : u)),
    );
    try {
      await api.adminUpdateUserPermissions(targetUserId, { canAccessGlobalSearch: nextValue });
      setAdminActionFeedback(
        lang === "fa"
          ? `دسترسی کاربر با موفقیت ${nextValue ? "فعال" : "غیرفعال"} شد.`
          : `User permission updated to ${nextValue ? "enabled" : "disabled"}.`,
      );
      setTimeout(() => setAdminActionFeedback(null), 3000);
    } catch {
      setAdminUsers((prev) =>
        prev.map((u) => (u.id === targetUserId ? { ...u, canAccessGlobalSearch: !nextValue } : u)),
      );
      setAdminActionFeedback(
        lang === "fa" ? "خطا در به‌روزرسانی دسترسی کاربر" : "Failed to update user permission",
      );
      setTimeout(() => setAdminActionFeedback(null), 3000);
    }
  };

  const filteredAdminUsers = useMemo(() => {
    const q = adminSearchQuery.trim().toLowerCase();
    if (!q) return adminUsers;
    return adminUsers.filter(
      (u) =>
        u.username.toLowerCase().includes(q) ||
        u.displayName?.toLowerCase().includes(q) ||
        u.displayNameFa?.toLowerCase().includes(q),
    );
  }, [adminUsers, adminSearchQuery]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileSaving(true);
    setProfileFeedback(null);
    try {
      await updateProfile({
        displayName: editDisplayName,
        displayNameFa: editDisplayNameFa,
        avatarColor: editAvatarColor,
      });
      setProfileFeedback(lang === "fa" ? "تغییرات حساب ذخیره شد." : "Profile updated successfully.");
    } catch (err) {
      setProfileFeedback(err instanceof Error ? err.message : "Error updating profile");
    } finally {
      setProfileSaving(false);
      setTimeout(() => setProfileFeedback(null), 3500);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdSaving(true);
    setPwdFeedback(null);
    try {
      await changePassword({ currentPassword: currentPwd, newPassword: newPwd });
      setPwdFeedback(lang === "fa" ? "رمز عبور با موفقیت تغییر یافت." : "Password changed successfully.");
      setCurrentPwd("");
      setNewPwd("");
    } catch (err) {
      setPwdFeedback(err instanceof Error ? err.message : "Error changing password");
    } finally {
      setPwdSaving(false);
      setTimeout(() => setPwdFeedback(null), 3500);
    }
  };

  const cardGroupClass =
    "rounded-[24px] bg-white/92 dark:bg-white/[0.045] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_4px_20px_rgba(15,23,42,0.04)] dark:shadow-[0_6px_26px_rgba(0,0,0,0.3)] divide-y divide-black/[0.05] dark:divide-white/[0.06] overflow-hidden";

  const showAccount = matchesSettingsSearch(
    t("settingsAccountGroup"),
    "account",
    "profile",
    "password",
    "حساب",
    "پروفایل",
    "رمز",
    user?.username || "",
  );
  const showGeneral = matchesSettingsSearch(
    t("settingsGeneralGroup"),
    t("languageLabel"),
    t("themeLabel"),
    "language",
    "theme",
    "motion",
    "canvas",
    "canvas quality",
    "animated cover",
    "کاور متحرک",
    "کیفیت کانواس",
    "رزولوشن",
    "زبان",
    "تم",
    "دارک",
    "لایت",
  );
  const showLiquidCard = matchesSettingsSearch(
    "شیشه مایع",
    "liquid glass",
    "new design",
    "طراحی جدید",
    "تم قبلی",
    "کلاسیک",
    "classic",
    "theme",
    "appearance",
  );
  const showPlayback = matchesSettingsSearch(
    t("settingsPlaybackGroup"),
    t("highQualityAudio"),
    t("visualizerLabel"),
    t("offlineCacheTitle"),
    "ساندیفای میکس",
    "soundify mix",
    "automix",
    "audio",
    "playback",
    "کیفیت",
    "پخش",
    "خودرو",
    "car",
    "youtube",
    "soundcloud",
    "spotify",
    "یوتیوب",
    "ساندکلود",
    "اسپاتیفای",
  );
  const showStorage = matchesSettingsSearch(
    t("storageMeter"),
    t("storageUsed"),
    t("deleteAllDownloadsTitle"),
    "storage",
    "download",
    "cache",
    "حافظه",
    "دانلود",
    "کش",
  );
  const showAdmin = matchesSettingsSearch(
    "admin",
    "global search",
    "permissions",
    "مدیریت",
    "دسترسی",
  );
  const showAbout = matchesSettingsSearch(
    "about",
    "version",
    "playback engine",
    "درباره",
    "نسخه",
    "آپدیت",
    "به‌روزرسانی",
    "update",
    "github",
    APP_VERSION,
  );

  const isSearchingSettings = settingsSearchQuery.trim().length > 0;
  const isAdminUser = Boolean(user && (user.role === "admin" || user.isAdmin));
  const connectedAccountsTotal = isAndroidMounted ? 3 : 2;
  const connectedAccountsActive =
    (isAndroidMounted && ytSignedIn ? 1 : 0) +
    (connectedAccounts.soundcloud.signedIn ? 1 : 0) +
    (connectedAccounts.spotify.signedIn ? 1 : 0);
  const themeSummary =
    choice === "system"
      ? lang === "fa"
        ? "خودکار"
        : "Auto"
      : choice === "light"
        ? lang === "fa"
          ? "روشن"
          : "Light"
        : lang === "fa"
          ? "تاریک"
          : "Dark";
  const hasProminentUpdate =
    Boolean(releaseUpdateInfo?.hasUpdate) ||
    updateDownloadState.phase === "connecting" ||
    updateDownloadState.phase === "downloading" ||
    updateDownloadState.phase === "verifying" ||
    updateDownloadState.phase === "installing" ||
    updateDownloadState.phase === "ready" ||
    updateDownloadState.phase === "permission_required" ||
    updateDownloadState.phase === "error";

  const showAccountSection = isSearchingSettings ? showAccount : activeSheet === "account";
  const showAppearanceSection = isSearchingSettings ? showGeneral : activeSheet === "appearance";
  const showLiquidSection = isSearchingSettings ? showLiquidCard : activeSheet === "appearance";
  const showPlaybackSection = isSearchingSettings ? showPlayback : activeSheet === "playback";
  const showConnectionsSection = isSearchingSettings ? showPlayback : activeSheet === "connections";
  const showStorageSection = isSearchingSettings ? showStorage : activeSheet === "storage";
  const showAdminSection = isSearchingSettings ? showAdmin : activeSheet === "admin";
  const showAboutSection = isSearchingSettings ? showAbout : activeSheet === "about";

  const wrapInSheet = (
    id: "account" | "appearance" | "playback" | "connections" | "storage" | "admin" | "about",
    title: string,
    icon: React.ReactNode,
    content: React.ReactNode,
    subtitle?: string,
  ) =>
    isSearchingSettings ? (
      content
    ) : (
      <SettingsCategorySheet
        open={activeSheet === id}
        onClose={() => setActiveSheet(null)}
        title={title}
        subtitle={subtitle}
        icon={icon}
        testId={`settings-sheet-${id}`}
      >
        {content}
      </SettingsCategorySheet>
    );

  const hubRowClass =
    "w-full flex items-center justify-between gap-3 px-4 py-3.5 min-h-[58px] text-start hover:bg-black/[0.03] dark:hover:bg-white/[0.04] active:scale-[0.99] transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] cursor-pointer";

  return (
    <div className="mx-auto max-w-2xl space-y-5 pb-4 sm:pb-6">
      {/* Apple HIG Large Display Title + Pill Search Field (SettingsSheet.kt) */}
      <header className="px-1 pt-1 space-y-3.5">
        <div className="space-y-1">
          <h1 className="text-[30px] sm:text-4xl font-black tracking-tight text-[var(--sf-text)] leading-tight">
            {t("settingsTitle")}
          </h1>
          <p className="text-xs sm:text-sm text-[var(--sf-muted)]">
            {lang === "fa"
              ? "ظاهر برنامه، کیفیت صدا، حافظه آفلاین و حساب کاربری"
              : "Appearance, audio playback, offline files, and your account"}
          </p>
        </div>

        <div className="relative flex items-center">
          <MagnifyingGlassIcon
            size={17}
            weight="bold"
            className="pointer-events-none absolute start-4 text-[var(--sf-muted)]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={settingsSearchQuery}
            onChange={(e) => setSettingsSearchQuery(e.target.value)}
            placeholder={lang === "fa" ? "جستجو در تنظیمات..." : "Search settings..."}
            aria-label={lang === "fa" ? "جستجو در تنظیمات" : "Search settings"}
            className="w-full rounded-full bg-black/[0.045] dark:bg-white/[0.065] border border-black/[0.06] dark:border-white/[0.09] ps-11 pe-10 py-2.5 text-sm text-[var(--sf-text)] placeholder:text-[var(--sf-muted)]/75 focus:outline-none focus:border-indigo-500/60 transition-colors"
          />
          {settingsSearchQuery && (
            <button
              type="button"
              onClick={() => setSettingsSearchQuery("")}
              aria-label={lang === "fa" ? "پاک کردن جستجو" : "Clear search"}
              className="absolute end-3 h-6 w-6 rounded-full bg-black/10 dark:bg-white/15 flex items-center justify-center text-[var(--sf-muted)] hover:text-[var(--sf-text)] cursor-pointer"
            >
              <XIcon size={12} weight="bold" aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {/* Clean Apple HIG Settings Hub (shown when not actively searching) */}
      {!isSearchingSettings && (
        <div data-testid="settings-hub" className="space-y-4">
          {/* Compact Account Entry Row */}
          <div className={cardGroupClass}>
            {user ? (
              <button
                type="button"
                data-testid="settings-hub-account"
                onClick={() => openSettingsSheet("account")}
                className={hubRowClass}
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <span
                    className="h-12 w-12 rounded-full flex items-center justify-center font-black text-base text-white shadow-sm ring-1 ring-black/10 dark:ring-white/15 shrink-0"
                    style={{ backgroundColor: editAvatarColor || user.avatarColor || "#6366f1" }}
                  >
                    {user.displayName.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <bdi className="font-extrabold text-[15px] text-[var(--sf-text)] truncate">
                        {lang === "fa" && user.displayNameFa ? user.displayNameFa : user.displayName}
                      </bdi>
                      {user.role === "admin" && (
                        <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold text-indigo-600 dark:text-indigo-300 shrink-0">
                          Admin
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[var(--sf-muted)] truncate mt-0.5 text-start">
                      <bdi dir="ltr">@{user.username}</bdi>
                    </p>
                  </div>
                </div>
                <CaretLeftIcon
                  size={16}
                  weight="bold"
                  aria-hidden="true"
                  className={`text-[var(--sf-muted)] shrink-0 ${lang === "fa" ? "" : "rotate-180"}`}
                />
              </button>
            ) : (
              <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-indigo-500/15 text-indigo-500 shrink-0">
                    <UserCircleIcon size={24} weight="duotone" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="font-bold text-sm text-[var(--sf-text)] truncate">
                      {lang === "fa" ? "حساب کاربری ساندیفای" : "Soundify Account"}
                    </p>
                    <p className="text-xs text-[var(--sf-muted)] truncate">
                      {lang === "fa" ? "ورود برای همگام‌سازی و آرشیو" : "Sign in to sync & unlock"}
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="filled"
                  onClick={openAuthDialog}
                  className="!min-h-[38px] !px-4 text-xs font-bold shrink-0"
                >
                  {t("signIn")}
                </Button>
              </div>
            )}
          </div>

          {/* Core Categories Card */}
          <div className={cardGroupClass}>
            <button
              type="button"
              data-testid="settings-hub-appearance"
              onClick={() => openSettingsSheet("appearance")}
              className={hubRowClass}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-violet-500 text-white shadow-sm shrink-0">
                  <PaintBrushIcon size={17} weight="bold" aria-hidden="true" />
                </span>
                <span className="font-semibold text-[14.5px] text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "ظاهر و نمایش" : "Appearance & Display"}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs font-medium text-[var(--sf-muted)]">
                  {lang === "fa" ? `فارسی • ${themeSummary}` : `EN • ${themeSummary}`}
                </span>
                <CaretLeftIcon
                  size={15}
                  weight="bold"
                  aria-hidden="true"
                  className={`text-[var(--sf-muted)] ${lang === "fa" ? "" : "rotate-180"}`}
                />
              </div>
            </button>

            <button
              type="button"
              data-testid="settings-hub-playback"
              onClick={() => openSettingsSheet("playback")}
              className={hubRowClass}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-emerald-500 text-white shadow-sm shrink-0">
                  <WaveformIcon size={17} weight="bold" aria-hidden="true" />
                </span>
                <span className="font-semibold text-[14.5px] text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "صدا و پخش" : "Audio & Playback"}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs font-medium text-[var(--sf-muted)]">
                  {autoMixEnabled
                    ? lang === "fa" ? "میکس هوشمند" : "AutoMix"
                    : highQuality
                      ? lang === "fa" ? "کیفیت بالا" : "HQ"
                      : lang === "fa" ? "عادی" : "Standard"}
                </span>
                <CaretLeftIcon
                  size={15}
                  weight="bold"
                  aria-hidden="true"
                  className={`text-[var(--sf-muted)] ${lang === "fa" ? "" : "rotate-180"}`}
                />
              </div>
            </button>

            <button
              type="button"
              data-testid="settings-hub-connections"
              onClick={() => openSettingsSheet("connections")}
              className={hubRowClass}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-rose-500 text-white shadow-sm shrink-0">
                  <GlobeHemisphereWestIcon size={17} weight="bold" aria-hidden="true" />
                </span>
                <span className="font-semibold text-[14.5px] text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "حساب‌های متصل" : "Connected Accounts"}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs font-medium text-[var(--sf-muted)]">
                  {lang === "fa"
                    ? `${formatNum(connectedAccountsActive)} از ${formatNum(connectedAccountsTotal)}`
                    : `${connectedAccountsActive}/${connectedAccountsTotal}`}
                </span>
                <CaretLeftIcon
                  size={15}
                  weight="bold"
                  aria-hidden="true"
                  className={`text-[var(--sf-muted)] ${lang === "fa" ? "" : "rotate-180"}`}
                />
              </div>
            </button>

            <button
              type="button"
              data-testid="settings-hub-storage"
              onClick={() => openSettingsSheet("storage")}
              className={hubRowClass}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-sky-500 text-white shadow-sm shrink-0">
                  <HardDriveIcon size={17} weight="bold" aria-hidden="true" />
                </span>
                <span className="font-semibold text-[14.5px] text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "حافظه و پشتیبان‌گیری" : "Storage & Backup"}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs font-medium text-[var(--sf-muted)]">
                  {lang === "fa"
                    ? `${formatNum(downloadedTracks.length)} آهنگ`
                    : `${downloadedTracks.length} songs`}
                </span>
                <CaretLeftIcon
                  size={15}
                  weight="bold"
                  aria-hidden="true"
                  className={`text-[var(--sf-muted)] ${lang === "fa" ? "" : "rotate-180"}`}
                />
              </div>
            </button>
          </div>

          {/* Admin Permissions Entry Row (Admins only) */}
          {isAdminUser && (
            <div className={cardGroupClass}>
              <button
                type="button"
                data-testid="settings-hub-admin"
                onClick={() => openSettingsSheet("admin")}
                className={hubRowClass}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-indigo-500 text-white shadow-sm shrink-0">
                    <ShieldCheckIcon size={17} weight="bold" aria-hidden="true" />
                  </span>
                  <span className="font-semibold text-[14.5px] text-[var(--sf-text)] truncate">
                    {lang === "fa" ? "مدیریت دسترسی‌ها" : "Permissions"}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                      globalArchiveEnabled
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                        : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${globalArchiveEnabled ? "bg-emerald-500" : "bg-amber-500"}`}
                    />
                    {globalArchiveEnabled
                      ? lang === "fa" ? "آرشیو باز" : "Open"
                      : lang === "fa" ? "آرشیو قفل" : "Locked"}
                  </span>
                  <CaretLeftIcon
                    size={15}
                    weight="bold"
                    aria-hidden="true"
                    className={`text-[var(--sf-muted)] ${lang === "fa" ? "" : "rotate-180"}`}
                  />
                </div>
              </button>
            </div>
          )}

          {/* Compact Update & About Entry Row (when no active/available update) */}
          {!hasProminentUpdate && (
            <div className={cardGroupClass}>
              <button
                type="button"
                data-testid="settings-hub-about"
                onClick={() => openSettingsSheet("about")}
                className={hubRowClass}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-slate-600 text-white shadow-sm shrink-0">
                    <InfoIcon size={17} weight="bold" aria-hidden="true" />
                  </span>
                  <span className="font-semibold text-[14.5px] text-[var(--sf-text)] truncate">
                    {lang === "fa" ? "به‌روزرسانی و درباره برنامه" : "Update & About"}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span dir="ltr" className="text-xs font-semibold text-[var(--sf-muted)] tabular-nums">
                    v{APP_VERSION}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-300">
                    {lang === "fa" ? "به‌روز" : "Current"}
                  </span>
                  <CaretLeftIcon
                    size={15}
                    weight="bold"
                    aria-hidden="true"
                    className={`text-[var(--sf-muted)] ${lang === "fa" ? "" : "rotate-180"}`}
                  />
                </div>
              </button>
            </div>
          )}

          <p dir="ltr" className="text-center text-[11px] font-medium text-[var(--sf-muted)]/70 pt-1 tabular-nums">
            Soundify • v{APP_VERSION} (Build {APP_BUILD_NUMBER})
          </p>
        </div>
      )}

      {/* Group 0: Account Card (inside Account sheet or inline when searching) */}
      {showAccountSection && wrapInSheet(
        "account",
        t("settingsAccountGroup"),
        <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-indigo-500 text-white shadow-sm">
          <UserCircleIcon size={18} weight="bold" aria-hidden="true" />
        </span>,
        <section aria-label={t("settingsAccountGroup")} className="space-y-2">
        <div className={cardGroupClass}>
          {user ? (
            <>
              <div className="flex items-center justify-between gap-3 p-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <span
                    className="h-14 w-14 rounded-full flex items-center justify-center font-black text-lg text-white shadow-sm ring-1 ring-black/10 dark:ring-white/15 shrink-0 transition-colors"
                    style={{ backgroundColor: editAvatarColor || user.avatarColor || "#6366f1" }}
                  >
                    {user.displayName.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <bdi className="font-extrabold text-base text-[var(--sf-text)] truncate">
                        {lang === "fa" && user.displayNameFa ? user.displayNameFa : user.displayName}
                      </bdi>
                      {user.role === "admin" && (
                        <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold text-indigo-600 dark:text-indigo-300 shrink-0">
                          Admin
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[var(--sf-muted)] truncate mt-0.5" dir="ltr">
                      @{user.username} • {user.email}
                    </p>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="glass"
                  destructive
                  onClick={() => void logout()}
                  icon={<SignOutIcon size={16} aria-hidden="true" />}
                  className="!min-h-[38px] !px-3 text-xs font-bold shrink-0"
                >
                  {t("signOut")}
                </Button>
              </div>

              {/* Disclosure 1: Edit Profile & Avatar Color */}
              <div>
                <button
                  type="button"
                  onClick={() => setEditProfileOpen((prev) => !prev)}
                  aria-expanded={editProfileOpen}
                  className="sf-row-press w-full flex items-center justify-between gap-3 px-4 py-3 min-h-[54px] text-start hover:bg-black/[0.02] dark:hover:bg-white/[0.03] cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-indigo-500 text-white shadow-sm shrink-0">
                      <PencilSimpleIcon size={16} weight="bold" aria-hidden="true" />
                    </span>
                    <span className="text-sm font-semibold text-[var(--sf-text)]">
                      {lang === "fa" ? "ویرایش مشخصات و رنگ پروفایل" : "Edit Profile & Avatar Color"}
                    </span>
                  </div>
                  <CaretLeftIcon
                    size={16}
                    weight="bold"
                    className={`text-[var(--sf-muted)] transition-transform duration-200 ltr:rotate-180 ${
                      editProfileOpen ? "-rotate-90 ltr:rotate-90" : ""
                    }`}
                    aria-hidden="true"
                  />
                </button>

                <div className="sf-collapse" data-open={editProfileOpen ? "true" : "false"}>
                  <div className="sf-collapse-inner">
                    <form
                      onSubmit={(e) => void handleSaveProfile(e)}
                      className="px-4 pb-4 pt-2.5 space-y-3 bg-black/[0.015] dark:bg-white/[0.02] border-t border-black/[0.04] dark:border-white/[0.05]"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <input
                          type="text"
                          value={editDisplayName}
                          onChange={(e) => setEditDisplayName(e.target.value)}
                          placeholder={lang === "fa" ? "نام نمایشی (انگلیسی)" : "Display Name"}
                          className="w-full rounded-xl bg-white dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/10 text-[var(--sf-text)] placeholder:text-[var(--sf-muted)]/60 px-3.5 py-2.5 text-xs focus:outline-none focus:border-indigo-500 transition-colors"
                          required
                        />
                        <input
                          type="text"
                          value={editDisplayNameFa}
                          onChange={(e) => setEditDisplayNameFa(e.target.value)}
                          placeholder={lang === "fa" ? "نام نمایشی (فارسی)" : "Persian Display Name"}
                          className="w-full rounded-xl bg-white dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/10 text-[var(--sf-text)] placeholder:text-[var(--sf-muted)]/60 px-3.5 py-2.5 text-xs focus:outline-none focus:border-indigo-500 transition-colors"
                        />
                      </div>

                      <div className="space-y-2">
                        <span className="block text-[11px] font-semibold text-[var(--sf-muted)]">
                          {lang === "fa" ? "رنگ آواتار" : "Avatar Color"}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          {AVATAR_SWATCHES.map((swatch) => (
                            <button
                              key={swatch}
                              type="button"
                              onClick={() => setEditAvatarColor(swatch)}
                              aria-label={`Select avatar color ${swatch}`}
                              className={`h-7 w-7 rounded-full transition-transform cursor-pointer ${
                                editAvatarColor === swatch
                                  ? "scale-110 ring-[1.5px] ring-white/90 ring-offset-[1.5px] ring-offset-slate-900 dark:ring-offset-[#0b0d16] shadow-sm"
                                  : "opacity-80 hover:opacity-100"
                              }`}
                              style={{ backgroundColor: swatch }}
                            />
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        {profileFeedback ? (
                          <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                            {profileFeedback}
                          </span>
                        ) : (
                          <span />
                        )}
                        <Button
                          type="submit"
                          variant="filled"
                          disabled={profileSaving}
                          className="!min-h-[38px] !px-4 text-xs font-bold"
                        >
                          {profileSaving
                            ? lang === "fa"
                              ? "در حال ذخیره..."
                              : "Saving..."
                            : lang === "fa"
                              ? "ذخیره تغییرات"
                              : "Save Changes"}
                        </Button>
                      </div>
                    </form>
                  </div>
                </div>
              </div>

              {/* Disclosure 2: Change Password */}
              <div>
                <button
                  type="button"
                  onClick={() => setChangePwdOpen((prev) => !prev)}
                  aria-expanded={changePwdOpen}
                  className="sf-row-press w-full flex items-center justify-between gap-3 px-4 py-3 min-h-[54px] text-start hover:bg-black/[0.02] dark:hover:bg-white/[0.03] cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-amber-500 text-white shadow-sm shrink-0">
                      <KeyIcon size={16} weight="bold" aria-hidden="true" />
                    </span>
                    <span className="text-sm font-semibold text-[var(--sf-text)]">
                      {lang === "fa" ? "تغییر رمز عبور" : "Change Password"}
                    </span>
                  </div>
                  <CaretLeftIcon
                    size={16}
                    weight="bold"
                    className={`text-[var(--sf-muted)] transition-transform duration-200 ltr:rotate-180 ${
                      changePwdOpen ? "-rotate-90 ltr:rotate-90" : ""
                    }`}
                    aria-hidden="true"
                  />
                </button>

                <div className="sf-collapse" data-open={changePwdOpen ? "true" : "false"}>
                  <div className="sf-collapse-inner">
                    <form
                      onSubmit={(e) => void handleChangePassword(e)}
                      className="px-4 pb-4 pt-2.5 space-y-2.5 bg-black/[0.015] dark:bg-white/[0.02] border-t border-black/[0.04] dark:border-white/[0.05]"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <input
                          type="password"
                          value={currentPwd}
                          onChange={(e) => setCurrentPwd(e.target.value)}
                          placeholder={lang === "fa" ? "رمز عبور فعلی" : "Current Password"}
                          className="w-full rounded-xl bg-white dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/10 text-[var(--sf-text)] placeholder:text-[var(--sf-muted)]/60 px-3.5 py-2.5 text-xs focus:outline-none focus:border-indigo-500 transition-colors"
                          required
                        />
                        <input
                          type="password"
                          value={newPwd}
                          onChange={(e) => setNewPwd(e.target.value)}
                          placeholder={lang === "fa" ? "رمز عبور جدید (حداقل ۶ نویسه)" : "New Password (min 6 chars)"}
                          className="w-full rounded-xl bg-white dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/10 text-[var(--sf-text)] placeholder:text-[var(--sf-muted)]/60 px-3.5 py-2.5 text-xs focus:outline-none focus:border-indigo-500 transition-colors"
                          required
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1">
                        {pwdFeedback ? (
                          <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                            {pwdFeedback}
                          </span>
                        ) : (
                          <span />
                        )}
                        <Button
                          type="submit"
                          variant="glass"
                          disabled={pwdSaving || !currentPwd || !newPwd}
                          className="!min-h-[38px] !px-4 text-xs font-bold"
                        >
                          {pwdSaving
                            ? lang === "fa"
                              ? "در حال تغییر..."
                              : "Changing..."
                            : lang === "fa"
                              ? "ثبت رمز جدید"
                              : "Update Password"}
                        </Button>
                      </div>
                    </form>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-between gap-3 p-4">
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-indigo-500/12 text-indigo-500 shrink-0">
                  <UserCircleIcon size={26} weight="bold" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="font-bold text-sm truncate">{t("guestAccount")}</p>
                  <p className="text-xs text-[var(--sf-muted)] truncate">{t("loginRequired")}</p>
                </div>
              </div>
              <Button
                type="button"
                variant="filled"
                onClick={openAuthDialog}
                className="!min-h-[40px] !px-4 text-xs font-bold shrink-0"
              >
                {t("signIn")}
              </Button>
            </div>
          )}
        </div>
      </section>)}

      {/* Group 1 & 1.5: Appearance, Language & Liquid Glass (inside Appearance sheet or inline when searching) */}
      {(showAppearanceSection || showLiquidSection) && wrapInSheet(
        "appearance",
        lang === "fa" ? "ظاهر و نمایش" : "Appearance & Display",
        <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-violet-500 text-white shadow-sm">
          <PaintBrushIcon size={17} weight="bold" aria-hidden="true" />
        </span>,
        <div className="space-y-4">
      {showAppearanceSection && <section aria-label={t("settingsGeneralGroup")} className="space-y-2">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--sf-muted)] px-3.5">
          {t("settingsGeneralGroup")}
        </h2>
        <div className={cardGroupClass}>
          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-sky-500 text-white shadow-sm shrink-0">
                <GlobeIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <span className="font-semibold text-sm text-[var(--sf-text)] truncate">{t("languageLabel")}</span>
            </div>
            <GlassSegmented
              aria-label={t("languageLabel")}
              size="sm"
              className="shrink-0"
              value={lang}
              onValueChange={(v) => setLang(v as Lang)}
              items={[
                { value: "fa", label: "فارسی" },
                { value: "en", label: "English" },
              ]}
            />
          </div>

          <div className="p-4 space-y-2.5">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-violet-500 text-white shadow-sm shrink-0">
                <PaintBrushIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <span className="font-semibold text-sm text-[var(--sf-text)] truncate">{t("themeLabel")}</span>
            </div>
            <GlassSegmented
              aria-label={t("themeLabel")}
              size="sm"
              fullWidth
              value={choice}
              onValueChange={(v) => setChoice(v as ThemeChoice)}
              items={[
                { value: "system", label: t("themeSystem") },
                { value: "light", label: t("themeLight") },
                { value: "dark", label: t("themeDark") },
              ]}
            />
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-pink-500 text-white shadow-sm shrink-0">
                <SparkleIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)]">
                  {lang === "fa" ? "کاور متحرک آهنگ (Canvas)" : "Animated Cover Artwork"}
                </span>
                <span className="block text-xs text-[var(--sf-muted)] truncate">
                  {dataSaverEnabled
                    ? (lang === "fa"
                        ? "در حالت کم‌مصرف اینترنت موقتاً غیرفعال است"
                        : "Paused while Data Saver mode is enabled")
                    : lang === "fa"
                      ? "نمایش انیمیشن لوپ کاور در پلیر تمام‌صفحه هنگام پخش"
                      : "Looping motion artwork behind cover in fullscreen player"}
                </span>
              </div>
            </div>
            <Switch
              aria-label={lang === "fa" ? "کاور متحرک آهنگ (Canvas)" : "Animated Cover Artwork"}
              checked={motionArtworkEnabled && !dataSaverEnabled}
              disabled={dataSaverEnabled}
              onCheckedChange={(checked) => {
                void triggerHapticFeedback("selection");
                setMotionArtworkEnabled(checked);
              }}
            />
          </div>

          <div
            className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 min-h-[60px] transition-opacity duration-200 ${
              !motionArtworkEnabled || dataSaverEnabled ? "opacity-55 pointer-events-none" : ""
            }`}
            aria-disabled={!motionArtworkEnabled || dataSaverEnabled}
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-fuchsia-500 text-white shadow-sm shrink-0">
                <FilmSlateIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)]">
                  {lang === "fa" ? "کیفیت کاور متحرک (Canvas)" : "Animated Canvas Quality"}
                </span>
                <span className="block text-xs text-[var(--sf-muted)]">
                  {lang === "fa"
                    ? motionArtworkQuality === "high"
                      ? "بالا — واضح‌ترین رزولوشن (تا 1080p)، مصرف اینترنت بیشتر"
                      : motionArtworkQuality === "balanced"
                        ? "متعادل — کیفیت بهتر (تا 720p) با مصرف مناسب"
                        : "کم — سریع‌ترین بارگذاری و کمترین مصرف اینترنت (پیش‌فرض)"
                    : motionArtworkQuality === "high"
                      ? "High — sharpest resolution (up to 1080p), more data"
                      : motionArtworkQuality === "balanced"
                        ? "Balanced — crisper look (up to 720p), moderate data"
                        : "Low — fastest load & lowest data usage (default)"}
                </span>
              </div>
            </div>
            <div data-testid="canvas-quality-control" className="w-full sm:w-auto shrink-0">
              <GlassSegmented
                aria-label={lang === "fa" ? "کیفیت کاور متحرک (Canvas)" : "Animated Canvas Quality"}
                size="sm"
                fullWidth
                value={motionArtworkQuality}
                onValueChange={(v) => {
                  void triggerHapticFeedback("selection");
                  setMotionArtworkQuality(v as MotionArtworkQuality);
                }}
                items={[
                  { value: "low", label: lang === "fa" ? "کم" : "Low" },
                  { value: "balanced", label: lang === "fa" ? "متعادل" : "Balanced" },
                  { value: "high", label: lang === "fa" ? "بالا" : "High" },
                ]}
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-teal-600 text-white shadow-sm shrink-0">
                <LeafIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)]">
                  {lang === "fa" ? "حالت کم‌مصرف اینترنت" : "Data Saver Mode"}
                </span>
                <span className="block text-xs text-[var(--sf-muted)]">
                  {lang === "fa"
                    ? "توقف کاور ویدیویی، کاهش کیفیت تصاویر و جلوگیری از پیش‌بارگذاری سنگین"
                    : "Disable motion covers, lighter artwork & skip heavy prefetching"}
                </span>
              </div>
            </div>
            <Switch
              aria-label={lang === "fa" ? "حالت کم‌مصرف اینترنت" : "Data Saver Mode"}
              checked={dataSaverEnabled}
              onCheckedChange={(checked) => {
                void triggerHapticFeedback("selection");
                setDataSaverEnabled(checked);
              }}
            />
          </div>
        </div>
      </section>}

      {/* Group 1.5: New Interface Experience (Liquid Glass Skin Toggle) */}
      {showLiquidSection && <LiquidGlassSettingsCard />}
        </div>,
      )}

      {/* Group 2: Audio & Playback (inside Playback sheet or inline when searching) */}
      {showPlaybackSection && wrapInSheet(
        "playback",
        lang === "fa" ? "صدا و پخش" : "Audio & Playback",
        <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-emerald-500 text-white shadow-sm">
          <WaveformIcon size={17} weight="bold" aria-hidden="true" />
        </span>,
        <section aria-label={t("settingsPlaybackGroup")} className="space-y-2">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--sf-muted)] px-3.5">
          {t("settingsPlaybackGroup")}
        </h2>
        <div className={cardGroupClass}>
          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-emerald-500 text-white shadow-sm shrink-0">
                <SparkleIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)]">{t("highQualityAudio")}</span>
                <span className="block text-xs text-[var(--sf-muted)] truncate">{t("highQualityDesc")}</span>
              </div>
            </div>
            <Switch
              aria-label={t("highQualityAudio")}
              checked={highQuality}
              onCheckedChange={handleToggleHighQuality}
            />
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-rose-500 text-white shadow-sm shrink-0">
                <WaveformIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)]">{t("visualizerLabel")}</span>
                <span className="block text-xs text-[var(--sf-muted)] truncate">{t("visualizerDesc")}</span>
              </div>
            </div>
            <Switch
              aria-label={t("visualizerLabel")}
              checked={visualizerEnabled}
              onCheckedChange={setVisualizerEnabled}
            />
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-indigo-500 text-white shadow-sm shrink-0">
                <FadersIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)]">
                  {lang === "fa" ? "ساندیفای میکس" : "Soundify Mix"}
                </span>
                <span className="block text-xs text-[var(--sf-muted)] truncate">
                  {lang === "fa" ? "انتقال یکپارچه و هوشمند بین آهنگ‌ها" : "Seamless adaptive song transitions"}
                </span>
              </div>
            </div>
            <Switch
              aria-label={lang === "fa" ? "ساندیفای میکس" : "Soundify Mix"}
              checked={autoMixEnabled}
              onCheckedChange={(checked) => {
                void triggerHapticFeedback("selection");
                setAutoMixEnabled(checked);
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-cyan-500 text-white shadow-sm shrink-0">
                <CloudCheckIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <span className="font-semibold text-sm text-[var(--sf-text)] truncate">{t("offlineCacheTitle")}</span>
            </div>
            <Switch
              aria-label={t("offlineCacheTitle")}
              checked={offlineCache}
              onCheckedChange={handleToggleOfflineCache}
            />
          </div>

          {isAndroidMounted && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-teal-600 text-white shadow-sm shrink-0">
                  <CloudCheckIcon size={17} weight="bold" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <span className="block font-semibold text-sm text-[var(--sf-text)]">
                    {lang === "fa" ? "بافر هوشمند کل ترک" : "Smart Track Buffering"}
                  </span>
                  <span className="block text-xs text-[var(--sf-muted)] truncate">
                    {lang === "fa"
                      ? "ذخیره موقت کل آهنگ حین پخش برای جلوگیری از قطع در افت نت (مصرف بیشتر حافظه)"
                      : "Keeps the full track buffered while playing to survive short drops (uses extra storage)"}
                  </span>
                </div>
              </div>
              <Switch
                aria-label={lang === "fa" ? "بافر هوشمند کل ترک" : "Smart Track Buffering"}
                checked={smartTrackBuffering}
                onCheckedChange={(checked) => {
                  void triggerHapticFeedback("selection");
                  handleToggleSmartTrackBuffering(checked);
                }}
              />
            </div>
          )}

          {isAndroidMounted && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-sky-600 text-white shadow-sm shrink-0">
                  <WaveformIcon size={17} weight="bold" aria-hidden="true" />
                </span>
                <span className="font-semibold text-sm text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "نمایش زنده متن در بلوتوث خودرو" : "Car Bluetooth Live Lyrics"}
                </span>
              </div>
              <Switch
                aria-label={lang === "fa" ? "نمایش زنده متن در بلوتوث خودرو" : "Car Bluetooth Live Lyrics"}
                checked={carLiveLyrics}
                onCheckedChange={handleToggleCarLiveLyrics}
              />
            </div>
          )}
          {isSearchingSettings && isAndroidMounted && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-red-600 text-white shadow-sm shrink-0">
                  <KeyIcon size={17} weight="bold" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <span className="block font-semibold text-sm text-[var(--sf-text)] truncate">
                    {lang === "fa" ? "اتصال حساب یوتیوب" : "YouTube Account"}
                  </span>
                  <span className="block text-xs text-[var(--sf-muted)] truncate">
                    {ytSignedIn
                      ? lang === "fa"
                        ? "متصل ✓ — رفع محدودیت ربات و VPN یوتیوب"
                        : "Connected ✓ — bypasses VPN bot checks"
                      : ytBotBlocked
                        ? lang === "fa"
                          ? "متصل نیست — برای رفع خطای پخش VPN متصل شوید"
                          : "Disconnected — sign in to fix VPN playback"
                        : lang === "fa"
                          ? "برای پخش بدون محدودیت یوتیوب روی VPN متصل شوید"
                          : "Sign in for reliable YouTube playback on VPN"}
                  </span>
                </div>
              </div>
              <Button
                variant={ytSignedIn ? "glass" : "filled"}
                className="px-3.5 py-1.5 text-xs shrink-0"
                disabled={accountBusy}
                onClick={handleYouTubeSignInToggle}
              >
                {ytAuthBusy
                  ? "..."
                  : ytSignedIn
                    ? lang === "fa"
                      ? "خروج"
                      : "Sign out"
                    : lang === "fa"
                      ? "اتصال"
                      : "Sign in"}
              </Button>
            </div>
          )}
          {isSearchingSettings && isAndroidMounted && (
            <>
              <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-orange-500 text-white shadow-sm shrink-0">
                    <SoundcloudLogoIcon size={17} weight="fill" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <span className="block font-semibold text-sm text-[var(--sf-text)] truncate">
                      {lang === "fa" ? "اتصال حساب ساندکلود" : "SoundCloud Account"}
                    </span>
                    <span className="block text-xs text-[var(--sf-muted)] truncate">
                      {connectedAccounts.soundcloud.signedIn
                        ? lang === "fa"
                          ? `متصل ✓ ${connectedAccounts.soundcloud.displayName || ""} — همگام‌سازی پلی‌لیست‌ها در کتابخانه`
                          : `Connected ✓ ${connectedAccounts.soundcloud.displayName || ""}`
                        : lang === "fa"
                          ? "برای دریافت پلی‌لیست‌ها و لایک‌های ساندکلود متصل شوید"
                          : "Connect to sync your SoundCloud playlists"}
                    </span>
                  </div>
                </div>
                <Button
                  variant={connectedAccounts.soundcloud.signedIn ? "glass" : "filled"}
                  className="px-3.5 py-1.5 text-xs shrink-0"
                  disabled={accountBusy}
                  onClick={() => void toggleAccount("soundcloud")}
                >
                  {syncBusyPlatform === "soundcloud"
                    ? "..."
                    : connectedAccounts.soundcloud.signedIn
                      ? lang === "fa"
                        ? "خروج"
                        : "Sign out"
                      : lang === "fa"
                        ? "اتصال"
                        : "Sign in"}
                </Button>
              </div>

              <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-emerald-500 text-white shadow-sm shrink-0">
                    <SpotifyLogoIcon size={17} weight="fill" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <span className="block font-semibold text-sm text-[var(--sf-text)] truncate">
                      {lang === "fa" ? "اتصال حساب اسپاتیفای" : "Spotify Account"}
                    </span>
                    <span className="block text-xs text-[var(--sf-muted)] truncate">
                      {connectedAccounts.spotify.signedIn
                        ? lang === "fa"
                          ? `متصل ✓ ${connectedAccounts.spotify.displayName || ""} — همگام‌سازی پلی‌لیست‌ها در کتابخانه`
                          : `Connected ✓ ${connectedAccounts.spotify.displayName || ""}`
                        : lang === "fa"
                          ? "برای دریافت پلی‌لیست‌ها و Liked Songs اسپاتیفای متصل شوید"
                          : "Connect to sync your Spotify playlists"}
                    </span>
                  </div>
                </div>
                <Button
                  variant={connectedAccounts.spotify.signedIn ? "glass" : "filled"}
                  className="px-3.5 py-1.5 text-xs shrink-0"
                  disabled={accountBusy}
                  onClick={() => void toggleAccount("spotify")}
                >
                  {syncBusyPlatform === "spotify"
                    ? "..."
                    : connectedAccounts.spotify.signedIn
                      ? lang === "fa"
                        ? "خروج"
                        : "Sign out"
                      : lang === "fa"
                        ? "اتصال"
                        : "Sign in"}
                </Button>
              </div>
            </>
          )}
          {isSearchingSettings && accountError && (
            <p role="alert" className="px-4 py-2 text-xs text-[var(--sf-text)]">
              {lang === "fa" ? "تغییر وضعیت حساب انجام نشد. دوباره تلاش کنید." : "Couldn’t update the account. Please try again."}
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              void triggerHapticFeedback("tap");
              openAudioEffectsSheet();
            }}
            className="w-full min-h-[54px] px-3.5 py-3 flex items-center justify-between gap-3 text-start hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <FadersIcon size={20} className="text-[var(--sf-accent)] shrink-0" />
              <div className="min-w-0">
                <div className="text-[14px] font-medium text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "اکولایزر ۵ بانده و یکسان‌ساز صدا" : "5-Band Equalizer & Loudness"}
                </div>
                <div className="text-[11.5px] text-[var(--sf-muted)] truncate">
                  {lang === "fa"
                    ? "تنظیم بیس، وکال، پریست‌ها و کنترل خودکار بلندی صدا"
                    : "Custom EQ presets, 5-band tuning & smart loudness"}
                </div>
              </div>
            </div>
            <CaretLeftIcon
              size={16}
              className={`text-[var(--sf-muted)] shrink-0 ${lang === "fa" ? "" : "rotate-180"}`}
            />
          </button>
          <button
            type="button"
            onClick={() => {
              void triggerHapticFeedback("tap");
              openReplayModal();
            }}
            className="w-full min-h-[54px] px-3.5 py-3 flex items-center justify-between gap-3 text-start hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <TrophyIcon size={20} className="text-amber-500 shrink-0" />
              <div className="min-w-0">
                <div className="text-[14px] font-medium text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "خلاصه گوش‌دادن (Soundify Replay)" : "Listening Summary (Soundify Replay)"}
                </div>
                <div className="text-[11.5px] text-[var(--sf-muted)] truncate">
                  {lang === "fa"
                    ? "آمار ماهانه و سالانه آهنگ‌ها، خواننده‌های برتر و ساخت کارت اشتراک‌گذاری"
                    : "Monthly/yearly top tracks, top artists & shareable summary card"}
                </div>
              </div>
            </div>
            <CaretLeftIcon
              size={16}
              className={`text-[var(--sf-muted)] shrink-0 ${lang === "fa" ? "" : "rotate-180"}`}
            />
          </button>
        </div>
        <p className="text-[11.5px] text-[var(--sf-muted)] px-3.5 leading-relaxed">
          {lang === "fa"
            ? "ساندیفای میکس فرکانس و ریتم ثانیه‌های پایانی را با آهنگ بعدی تطبیق می‌دهد؛ کش آفلاین نیز آخرین آهنگ‌ها را برای پخش فوری نگه می‌دارد."
            : "Soundify Mix matches rhythm and frequency across track endings, while offline cache keeps recent songs ready for instant replay."}
        </p>
      </section>)}

      {/* Connected Accounts Sheet (dedicated clean sheet when browsing hub) */}
      {!isSearchingSettings && showConnectionsSection && wrapInSheet(
        "connections",
        lang === "fa" ? "حساب‌های متصل" : "Connected Accounts",
        <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-rose-500 text-white shadow-sm">
          <GlobeHemisphereWestIcon size={17} weight="bold" aria-hidden="true" />
        </span>,
        <div className={cardGroupClass}>
          {isAndroidMounted && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[58px]">
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-red-600 text-white shadow-sm shrink-0">
                  <KeyIcon size={17} weight="bold" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <span className="block font-semibold text-sm text-[var(--sf-text)] truncate">
                    {lang === "fa" ? "یوتیوب" : "YouTube"}
                  </span>
                  <span className="block text-xs text-[var(--sf-muted)] truncate">
                    {ytSignedIn
                      ? lang === "fa" ? "متصل ✓" : "Connected ✓"
                      : ytBotBlocked
                        ? lang === "fa" ? "نیاز به ورود برای VPN" : "Sign in for VPN"
                        : lang === "fa" ? "متصل نیست" : "Not connected"}
                  </span>
                </div>
              </div>
              <Button
                type="button"
                variant="glass"
                disabled={accountBusy}
                onClick={() => void handleYouTubeSignInToggle()}
                className="!min-h-[34px] !px-3.5 text-xs font-semibold shrink-0"
              >
                {ytSignedIn ? (lang === "fa" ? "خروج" : "Sign out") : (lang === "fa" ? "اتصال" : "Sign in")}
              </Button>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[58px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-orange-500 text-white shadow-sm shrink-0">
                <SoundcloudLogoIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "ساندکلود" : "SoundCloud"}
                </span>
                <span className="block text-xs text-[var(--sf-muted)] truncate">
                  {connectedAccounts.soundcloud.signedIn
                    ? lang === "fa" ? "متصل ✓" : "Connected ✓"
                    : lang === "fa" ? "متصل نیست" : "Not connected"}
                </span>
              </div>
            </div>
            <Button
              type="button"
              variant="glass"
              disabled={accountBusy}
              onClick={() => void toggleAccount("soundcloud")}
              className="!min-h-[34px] !px-3.5 text-xs font-semibold shrink-0"
            >
              {connectedAccounts.soundcloud.signedIn ? (lang === "fa" ? "خروج" : "Sign out") : (lang === "fa" ? "اتصال" : "Sign in")}
            </Button>
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[58px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-emerald-600 text-white shadow-sm shrink-0">
                <SpotifyLogoIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "اسپاتیفای" : "Spotify"}
                </span>
                <span className="block text-xs text-[var(--sf-muted)] truncate">
                  {connectedAccounts.spotify.signedIn
                    ? lang === "fa" ? "متصل ✓" : "Connected ✓"
                    : lang === "fa" ? "متصل نیست" : "Not connected"}
                </span>
              </div>
            </div>
            <Button
              type="button"
              variant="glass"
              disabled={accountBusy}
              onClick={() => void toggleAccount("spotify")}
              className="!min-h-[34px] !px-3.5 text-xs font-semibold shrink-0"
            >
              {connectedAccounts.spotify.signedIn ? (lang === "fa" ? "خروج" : "Sign out") : (lang === "fa" ? "اتصال" : "Sign in")}
            </Button>
          </div>
          {accountError && (
            <p role="alert" className="px-4 py-2 text-xs text-[var(--sf-text)]">
              {lang === "fa" ? "تغییر وضعیت حساب انجام نشد. دوباره تلاش کنید." : "Couldn’t update the account. Please try again."}
            </p>
          )}
        </div>,
        lang === "fa" ? "اتصال یوتیوب، ساندکلود و اسپاتیفای" : "YouTube, SoundCloud, and Spotify",
      )}

      {/* Group 2.75 & 3: Backup & Storage (inside Storage sheet or inline when searching) */}
      {showStorageSection && wrapInSheet(
        "storage",
        lang === "fa" ? "حافظه و پشتیبان‌گیری" : "Storage & Backup",
        <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-sky-500 text-white shadow-sm">
          <HardDriveIcon size={17} weight="bold" aria-hidden="true" />
        </span>,
        <div className="space-y-4">
      <section id="backup-sync" aria-label={lang === "fa" ? "پشتیبان‌گیری و همگام‌سازی" : "Backup & Sync"} className="space-y-2 scroll-mt-24">
        <div className="flex items-center justify-between px-3.5">
          <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--sf-muted)]">
            {lang === "fa" ? "پشتیبان‌گیری و همگام‌سازی" : "Backup & Sync"}
          </h2>
          <span className="text-[11px] font-semibold tabular-nums text-[var(--sf-muted)]">
            {lang === "fa"
              ? `${formatNum(customPlaylists.length)} پلی‌لیست · ${formatNum(followedArtistsCount)} هنرمند`
              : `${formatNum(customPlaylists.length)} playlists · ${formatNum(followedArtistsCount)} artists`}
          </span>
        </div>
        <div className={cardGroupClass}>
          <input
            ref={backupFileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              setBackupBusy("import");
              setBackupStatusMsg(null);
              void file.text().then((raw) => {
                const res = restoreFullBackupJson(raw);
                if (res.ok) {
                  void triggerHapticFeedback("selection");
                  setBackupStatusMsg({
                    kind: "ok",
                    text: lang === "fa"
                      ? `بازیابی انجام شد: ${formatNum(res.playlistsImported)} پلی‌لیست و ${formatNum(res.followedRestored)} هنرمند جدید`
                      : `Restored ${formatNum(res.playlistsImported)} playlists & ${formatNum(res.followedRestored)} followed artists`,
                  });
                } else {
                  setBackupStatusMsg({
                    kind: "error",
                    text: lang === "fa"
                      ? "فایل پشتیبان معتبر نیست."
                      : "Invalid backup JSON file.",
                  });
                }
              }).catch(() => {
                setBackupStatusMsg({
                  kind: "error",
                  text: lang === "fa"
                    ? "خواندن فایل پشتیبان ناموفق بود."
                    : "Could not read backup file.",
                });
              }).finally(() => setBackupBusy(null));
            }}
          />

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-sky-500 text-white shadow-sm shrink-0">
                <CloudArrowUpIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)]">
                  {lang === "fa" ? "همگام‌سازی ابری پلی‌لیست‌ها" : "Cloud Playlist Sync"}
                </span>
                <span className="block text-xs text-[var(--sf-muted)] truncate">
                  {user
                    ? (lang === "fa" ? "ادغام خودکار با نسخه ابری حساب" : "Merge playlists with your cloud account")
                    : (lang === "fa" ? "بررسی پشتیبان محلی (برای ابری وارد شوید)" : "Verify local backup (sign in for cloud)")}
                </span>
              </div>
            </div>
            <Button
              type="button"
              variant="glass"
              disabled={backupBusy !== null}
              onClick={() => {
                void triggerHapticFeedback("selection");
                setBackupBusy("sync");
                setBackupStatusMsg(null);
                void syncPlaylistsWithCloudNow(Boolean(user))
                  .then((res) => {
                    if (res.synced) {
                      setBackupStatusMsg({
                        kind: "ok",
                        text: lang === "fa"
                          ? `همگام‌سازی کامل شد (${formatNum(res.count)} پلی‌لیست)`
                          : `Synced (${formatNum(res.count)} playlists)`,
                      });
                    } else {
                      setBackupStatusMsg({
                        kind: "error",
                        text: lang === "fa" ? "همگام‌سازی انجام نشد." : "Sync failed.",
                      });
                    }
                  })
                  .finally(() => setBackupBusy(null));
              }}
              className="!min-h-[36px] !px-3 text-xs font-semibold shrink-0"
            >
              {backupBusy === "sync" ? (
                <ArrowClockwiseIcon size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                lang === "fa" ? "همگام‌سازی" : "Sync"
              )}
            </Button>
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-indigo-500 text-white shadow-sm shrink-0">
                <DownloadSimpleIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)]">
                  {lang === "fa" ? "خروجی فایل پشتیبان (JSON)" : "Export Backup (JSON)"}
                </span>
                <span className="block text-xs text-[var(--sf-muted)] truncate">
                  {lang === "fa"
                    ? "ذخیره پلی‌لیست‌ها، هنرمندان و تنظیمات بدون رمز عبور"
                    : "Save playlists, followed artists & preferences"}
                </span>
              </div>
            </div>
            <Button
              type="button"
              variant="glass"
              disabled={backupBusy !== null}
              onClick={() => {
                void triggerHapticFeedback("selection");
                setBackupBusy("export");
                setBackupStatusMsg(null);
                void exportBackupJsonFile()
                  .then((res) => {
                    setBackupStatusMsg({
                      kind: "ok",
                      text:
                        res.method === "clipboard"
                          ? (lang === "fa" ? "فایل پشتیبان در حافظه موقت کپی شد" : "Backup JSON copied to clipboard")
                          : (lang === "fa" ? `فایل ${res.filename} آماده شد` : `Exported ${res.filename}`),
                    });
                  })
                  .catch(() => {
                    setBackupStatusMsg({
                      kind: "error",
                      text: lang === "fa" ? "خروجی گرفتن ناموفق بود." : "Export failed.",
                    });
                  })
                  .finally(() => setBackupBusy(null));
              }}
              className="!min-h-[36px] !px-3 text-xs font-semibold shrink-0"
            >
              {backupBusy === "export"
                ? "..."
                : (lang === "fa" ? "دریافت" : "Export")}
            </Button>
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-violet-500 text-white shadow-sm shrink-0">
                <UploadSimpleIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)]">
                  {lang === "fa" ? "بازیابی از فایل پشتیبان" : "Restore from JSON"}
                </span>
                <span className="block text-xs text-[var(--sf-muted)] truncate">
                  {lang === "fa"
                    ? "افزودن پلی‌لیست‌های ذخیره‌شده بدون حذف موارد فعلی"
                    : "Merge saved backup without overwriting current items"}
                </span>
              </div>
            </div>
            <Button
              type="button"
              variant="glass"
              disabled={backupBusy !== null}
              onClick={() => {
                void triggerHapticFeedback("selection");
                backupFileInputRef.current?.click();
              }}
              className="!min-h-[36px] !px-3 text-xs font-semibold shrink-0"
            >
              {backupBusy === "import"
                ? "..."
                : (lang === "fa" ? "انتخاب فایل" : "Import")}
            </Button>
          </div>

          {backupStatusMsg && (
            <div
              role="status"
              className={`px-4 py-2.5 text-xs font-semibold flex items-center gap-2 ${
                backupStatusMsg.kind === "ok"
                  ? "text-emerald-700 dark:text-emerald-300 bg-emerald-500/[0.07]"
                  : "text-rose-700 dark:text-rose-300 bg-rose-500/[0.07]"
              }`}
            >
              {backupStatusMsg.kind === "ok" ? (
                <CheckCircleIcon size={15} weight="fill" aria-hidden="true" />
              ) : (
                <WarningCircleIcon size={15} weight="fill" aria-hidden="true" />
              )}
              <span>{backupStatusMsg.text}</span>
            </div>
          )}
        </div>
      </section>

      {/* Group 3: Downloads & Device Storage */}
      <section aria-label={t("storageMeter")} className="space-y-2">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--sf-muted)] px-3.5">
          {t("storageMeter")}
        </h2>
        <div className={cardGroupClass}>
          <div className="flex items-center justify-between gap-3 px-4 py-3.5 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-emerald-500 text-white shadow-sm shrink-0">
                <HardDriveIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-semibold text-sm text-[var(--sf-text)]">{t("storageUsed")}</span>
                <span className="block text-xs text-[var(--sf-muted)] tabular-nums">
                  {formatNum(downloadedTracks.length)} {t("tracksCount")} · {formatSize(storageBudgetInfo.songsBytes)}
                </span>
              </div>
            </div>
            <span className="tabular-nums font-bold text-xs px-2.5 py-1 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[var(--sf-text)] shrink-0" dir="ltr">
              {formatSize(storageBudgetInfo.usageBytes)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-indigo-500 text-white shadow-sm shrink-0">
                <FolderSimpleIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <span className="font-semibold text-sm text-[var(--sf-text)] truncate">
                {lang === "fa" ? "پوشه ذخیره دائمی گوشی" : "Device Music Folder"}
              </span>
            </div>
            <span dir="ltr" className="text-xs font-mono font-medium text-[var(--sf-muted)] shrink-0">
              Music/Soundify
            </span>
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-amber-500 text-white shadow-sm shrink-0">
                <BroomIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <span className="font-semibold text-sm text-[var(--sf-text)] truncate">
                {lang === "fa" ? "پاک‌سازی حافظه موقت" : "Clear Temporary Cache"}
              </span>
            </div>
            <Button
              type="button"
              variant="glass"
              onClick={() => setConfirmClearAllCache(true)}
              className="!min-h-[34px] !px-3.5 text-xs font-semibold shrink-0"
            >
              {allCacheCleared ? t("clearCacheDone") : (lang === "fa" ? "پاک‌سازی" : "Clear")}
            </Button>
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-rose-500 text-white shadow-sm shrink-0">
                <TrashIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <span className="font-semibold text-sm text-rose-600 dark:text-rose-400 truncate">
                {t("deleteAllDownloadsTitle")}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              destructive
              onClick={() => setConfirmDeleteAllDownloads(true)}
              disabled={downloadedTracks.length === 0}
              className="!min-h-[34px] !px-3 text-xs font-semibold shrink-0"
            >
              {lang === "fa" ? "حذف همه" : "Delete All"}
            </Button>
          </div>
        </div>
        <p className="text-[11.5px] text-[var(--sf-muted)] px-3.5 leading-relaxed">
          {lang === "fa"
            ? "آهنگ‌های دانلودشده در Music/Soundify ذخیره می‌شوند و حتی با حذف برنامه باقی می‌مانند."
            : "Downloaded songs live in Music/Soundify so your offline library survives app uninstalls."}
        </p>
      </section>
        </div>,
      )}

      {/* Group 4: Admin Permissions Management (inside Admin sheet or inline when searching) */}
      {showAdminSection && isAdminUser && wrapInSheet(
        "admin",
        lang === "fa" ? "مدیریت دسترسی‌ها" : "Permissions",
        <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-indigo-500 text-white shadow-sm">
          <ShieldCheckIcon size={17} weight="bold" aria-hidden="true" />
        </span>,
        <section aria-label="Global Search Permissions" className="space-y-2">
          <div className="flex items-center justify-between px-3.5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--sf-muted)]">
              {lang === "fa" ? "مدیریت دسترسی‌های جستجوی جهانی" : "Global Search Permissions"}
            </h2>
            <Button
              type="button"
              variant="glass"
              disabled={adminUsersLoading}
              onClick={() => void fetchAdminUsers()}
              icon={<ArrowClockwiseIcon size={14} className={adminUsersLoading ? "animate-spin" : ""} />}
              className="!min-h-[30px] !px-2.5 !text-[11px]"
            >
              {lang === "fa" ? "بروزرسانی" : "Refresh"}
            </Button>
          </div>

          <div className={`${cardGroupClass} p-4 space-y-3.5 !divide-y-0`}>
            <div className="flex items-start gap-3">
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-indigo-500 text-white shadow-sm shrink-0">
                <GlobeHemisphereWestIcon size={17} weight="bold" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="font-bold text-sm text-[var(--sf-text)]">
                  {lang === "fa" ? "مجوز جستجو در شبکه‌های جهانی" : "External Music Access Control"}
                </p>
                <p className="text-xs text-[var(--sf-muted)] mt-0.5">
                  {lang === "fa"
                    ? "مدیریت کاربرانی که امکان جستجو و پخش در یوتیوب، ساندکلود و اسپاتیفای را دارند."
                    : "Control which users can search and play from YouTube, SoundCloud, and Spotify."}
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-black/[0.07] dark:border-white/[0.09] bg-black/[0.025] dark:bg-white/[0.04] px-3.5 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition-colors ${
                    globalArchiveEnabled
                      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                      : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                  }`}
                >
                  {globalArchiveEnabled ? (
                    <ShieldCheckIcon size={18} weight="duotone" aria-hidden="true" />
                  ) : (
                    <WarningCircleIcon size={18} weight="duotone" aria-hidden="true" />
                  )}
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-bold text-[12.5px] leading-snug text-[var(--sf-text)]">
                    {lang === "fa" ? "دسترسی همگانی آرشیو ساندیفای" : "Global Archive Access"}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 shrink-0 rounded-full px-2 py-0.5 text-[9.5px] font-bold ${
                        globalArchiveEnabled
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                          : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${globalArchiveEnabled ? "bg-emerald-500" : "bg-amber-500"}`}
                      />
                      {globalArchiveEnabled
                        ? lang === "fa" ? "باز" : "Open"
                        : lang === "fa" ? "قفل" : "Locked"}
                    </span>
                    <p className="text-[10.5px] text-[var(--sf-muted)] truncate">
                      {archiveStats
                        ? lang === "fa"
                          ? globalArchiveEnabled
                            ? `مجاز: ${archiveStats.archiveAllowedUsers} از ${archiveStats.totalUsers}`
                            : `بسته برای ${archiveStats.totalUsers} کاربر عادی`
                          : globalArchiveEnabled
                            ? `${archiveStats.archiveAllowedUsers}/${archiveStats.totalUsers} allowed`
                            : `Locked (${archiveStats.totalUsers} users)`
                        : globalArchiveEnabled
                          ? lang === "fa"
                            ? "دسترسی کاربران مجاز باز است."
                            : "Allowed users can stream."
                          : lang === "fa"
                            ? "فقط مدیر دسترسی دارد."
                            : "Admins only."}
                    </p>
                  </div>
                </div>
              </div>
              <Switch
                checked={globalArchiveEnabled}
                disabled={globalArchiveBusy}
                onCheckedChange={(next) => void handleToggleGlobalArchive(next)}
                aria-label="Toggle global Soundify archive access"
              />
            </div>

            <div className="space-y-1.5">
              <input
                type="text"
                value={adminSearchQuery}
                onChange={(e) => setAdminSearchQuery(e.target.value)}
                placeholder={lang === "fa" ? "جستجوی کاربر..." : "Search user..."}
                className="w-full rounded-xl bg-black/[0.03] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/10 text-[var(--sf-text)] px-3.5 py-2.5 text-xs focus:outline-none focus:border-indigo-500 transition-colors"
              />
              <p className="px-1 text-[10.5px] text-[var(--sf-muted)]">
                {lang === "fa"
                  ? "سوییچ هر کاربر: سرچ جهانی • دکمه پایین: آرشیو ساندیفای"
                  : "Row switch: global search • Chip below: Soundify archive"}
              </p>
            </div>

            {adminActionFeedback && (
              <div className="rounded-xl bg-indigo-500/12 border border-indigo-500/25 p-2.5 text-xs text-indigo-600 dark:text-indigo-300 font-medium">
                {adminActionFeedback}
              </div>
            )}

            <div className="divide-y divide-black/[0.05] dark:divide-white/[0.06] max-h-72 overflow-y-auto rounded-2xl border border-black/[0.06] dark:border-white/[0.06] bg-black/[0.02] dark:bg-white/[0.02]">
              {filteredAdminUsers.length === 0 ? (
                <div className="p-4 text-center text-xs text-[var(--sf-muted)]">
                  {adminUsersLoading
                    ? (lang === "fa" ? "در حال بارگذاری..." : "Loading users...")
                    : (lang === "fa" ? "کاربری یافت نشد." : "No users found.")}
                </div>
              ) : (
                filteredAdminUsers.map((u) => {
                  const isEnabled = Boolean(u.canAccessGlobalSearch || u.role === "admin" || u.isAdmin);
                  const isArchiveEnabled = Boolean(u.role === "admin" || u.isAdmin || u.canAccessArchive !== false);
                  const isProtectedAdmin = Boolean((user && u.id === user.id) || u.role === "admin" || u.isAdmin);

                  return (
                    <div key={u.id} className="px-3 py-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span
                            className="h-9 w-9 rounded-full flex items-center justify-center font-bold text-xs text-white shrink-0 shadow-sm"
                            style={{ backgroundColor: u.avatarColor || "#6366F1" }}
                          >
                            {(u.displayName || u.username || "U").slice(0, 1).toUpperCase()}
                          </span>
                          <div className="min-w-0 flex-1 text-start">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-bold text-[13px] truncate text-[var(--sf-text)]">{u.displayName || u.username}</span>
                              {u.role === "admin" && (
                                <span className="rounded-full bg-indigo-500/15 px-1.5 py-0.5 text-[9px] font-bold text-indigo-500 shrink-0">
                                  Admin
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] text-[var(--sf-muted)] truncate block text-start">
                              <bdi dir="ltr">@{u.username}</bdi>
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                              isEnabled
                                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                : "bg-black/[0.06] dark:bg-white/[0.08] text-[var(--sf-muted)]"
                            }`}
                          >
                            {isEnabled ? (lang === "fa" ? "فعال" : "On") : (lang === "fa" ? "قفل" : "Off")}
                          </span>
                          <Switch
                            checked={isEnabled}
                            disabled={isProtectedAdmin}
                            onCheckedChange={(next) => void handleToggleUserGlobalSearch(u.id, next)}
                            aria-label={`Toggle global search access for ${u.username}`}
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-start ps-[46px]">
                        <button
                          type="button"
                          disabled={isProtectedAdmin}
                          onClick={() => void handleToggleUserArchiveAccess(u.id, !isArchiveEnabled)}
                          aria-pressed={isArchiveEnabled}
                          aria-label={`Toggle Soundify archive access for ${u.username}`}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10.5px] font-semibold transition-colors active:scale-[0.97] ${
                            isProtectedAdmin ? "opacity-65 cursor-default" : "cursor-pointer"
                          } ${
                            isArchiveEnabled
                              ? "border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-700 dark:text-emerald-300"
                              : "border-rose-500/25 bg-rose-500/[0.08] text-rose-700 dark:text-rose-300"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`h-1.5 w-1.5 rounded-full ${isArchiveEnabled ? "bg-emerald-500" : "bg-rose-500"}`}
                          />
                          <span className="text-[var(--sf-muted)] font-medium">
                            {lang === "fa" ? "آرشیو ساندیفای:" : "Archive:"}
                          </span>
                          <span>
                            {isArchiveEnabled
                              ? lang === "fa" ? "مجاز" : "Allowed"
                              : lang === "fa" ? "مسدود" : "Blocked"}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </section>,
        lang === "fa" ? "جستجوی جهانی و آرشیو ساندیفای" : "Global search & Soundify archive",
      )}

      {/* Group 5: Software Update & About (inline when searching or update active; otherwise in About sheet) */}
      {(showAboutSection || (!isSearchingSettings && hasProminentUpdate)) && (() => {
        const aboutContent = (
          <section aria-label={lang === "fa" ? "به‌روزرسانی و درباره برنامه" : "Software Update & About"} className="space-y-4">
          {/* Dedicated iOS-style Software Update Hero Card */}
          <div className="space-y-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--sf-muted)] px-3.5">
              {lang === "fa" ? "به‌روزرسانی نرم‌افزار" : "Software Update"}
            </h2>
            {(() => {
              const isDlActive =
                updateDownloadState.phase === "connecting" ||
                updateDownloadState.phase === "downloading" ||
                updateDownloadState.phase === "verifying" ||
                updateDownloadState.phase === "installing";
              const isDlIndeterminate =
                updateDownloadState.phase === "connecting" || updateDownloadState.percent < 0;
              const dlPercent =
                updateDownloadState.percent >= 0
                  ? Math.min(100, Math.max(0, updateDownloadState.percent))
                  : 0;
              const dlSpeed =
                updateDownloadState.bytesPerSecond > 0
                  ? updateDownloadState.bytesPerSecond < 1024 * 1024
                    ? `${Math.max(1, Math.round(updateDownloadState.bytesPerSecond / 1024))} KB/s`
                    : `${(updateDownloadState.bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`
                  : "";
              const hasUpdate = Boolean(releaseUpdateInfo?.hasUpdate);
              const previewNotes = parseReleaseNotesLines(releaseUpdateInfo?.releaseNotes || "").slice(0, 3);

              const handlePrimaryUpdateAction = () => {
                void triggerHapticFeedback("selection");
                if (isDlActive) {
                  void cancelInAppApkDownload();
                  return;
                }
                if (updateDownloadState.phase === "permission_required") {
                  void openInstallPermissionSettings();
                  return;
                }
                if (updateDownloadState.phase === "ready") {
                  void installReadyApk();
                  return;
                }
                if (hasUpdate && releaseUpdateInfo) {
                  const target = isTrustedReleaseUrl(releaseUpdateInfo.apkUrl)
                    ? releaseUpdateInfo.apkUrl
                    : GITHUB_RELEASES_LATEST_PAGE;
                  void startInAppApkDownload({
                    apkUrl: target,
                    releasePageUrl: releaseUpdateInfo.releasePageUrl,
                    assetName: releaseUpdateInfo.assetName,
                    assetSize: releaseUpdateInfo.assetSize,
                    assetSha256: releaseUpdateInfo.assetSha256,
                    latestVersion: releaseUpdateInfo.latestVersion,
                  });
                  return;
                }
                void handleCheckUpdate();
              };

              return (
                <div className="relative overflow-hidden rounded-[24px] bg-white/94 dark:bg-white/[0.048] border border-black/[0.065] dark:border-white/[0.09] shadow-[0_6px_24px_rgba(15,23,42,0.05)] dark:shadow-[0_10px_30px_rgba(0,0,0,0.34)] p-4 space-y-3.5">
                  {/* Subtle top ambient highlight */}
                  <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute inset-x-0 top-0 h-20 ${
                      hasUpdate
                        ? "bg-gradient-to-b from-indigo-500/[0.1] via-sky-500/[0.02] to-transparent dark:from-indigo-400/[0.14]"
                        : updateCheckStatus === "up-to-date"
                          ? "bg-gradient-to-b from-emerald-500/[0.08] via-transparent to-transparent dark:from-emerald-400/[0.1]"
                          : "bg-gradient-to-b from-slate-500/[0.05] via-transparent to-transparent dark:from-white/[0.045]"
                    }`}
                  />

                  {/* Top Row: App Icon + Title + Status Badge */}
                  <div className="relative flex items-center gap-3.5 min-w-0">
                    <div className="relative h-12 w-12 shrink-0">
                      <div className="h-full w-full overflow-hidden rounded-[14px] border border-black/10 dark:border-white/15 bg-slate-950 shadow-[0_6px_18px_rgba(0,0,0,0.2)]">
                        <img
                          src="/icons/icon-192.png"
                          alt="Soundify"
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <span
                        aria-hidden="true"
                        className={`absolute -bottom-1 -end-1 flex h-[18px] w-[18px] items-center justify-center rounded-full ring-2 ring-white dark:ring-[#151821] ${
                          updateCheckStatus === "error" || updateDownloadState.phase === "error"
                            ? "bg-rose-500 text-white"
                            : updateDownloadState.phase === "permission_required"
                              ? "bg-amber-500 text-white"
                              : hasUpdate
                                ? "bg-indigo-500 text-white"
                                : updateCheckStatus === "up-to-date" || updateDownloadState.phase === "ready"
                                  ? "bg-emerald-600 text-white"
                                  : "bg-slate-600 dark:bg-slate-500 text-white"
                        }`}
                      >
                        {updateCheckStatus === "error" || updateDownloadState.phase === "error" ? (
                          <WarningCircleIcon size={11} weight="fill" />
                        ) : updateDownloadState.phase === "permission_required" ? (
                          <ShieldCheckIcon size={11} weight="fill" />
                        ) : hasUpdate ? (
                          <DownloadSimpleIcon size={10} weight="bold" />
                        ) : updateCheckStatus === "up-to-date" || updateDownloadState.phase === "ready" ? (
                          <CheckCircleIcon size={12} weight="fill" />
                        ) : (
                          <ArrowClockwiseIcon size={10} weight="bold" className={checkingUpdate ? "animate-spin" : ""} />
                        )}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-[15px] text-[var(--sf-text)]">
                          {lang === "fa" ? "به‌روزرسانی برنامه" : "Software Update"}
                        </span>
                        {checkingUpdate ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-900/[0.06] dark:bg-white/[0.1] px-2 py-0.5 text-[10.5px] font-bold text-slate-700 dark:text-white/80">
                            <span className="h-1.5 w-1.5 rounded-full bg-indigo-500 animate-pulse" aria-hidden="true" />
                            {lang === "fa" ? "در حال بررسی..." : "Checking..."}
                          </span>
                        ) : hasUpdate && releaseUpdateInfo ? (
                          <span dir="ltr" className="inline-flex items-center gap-1 rounded-full bg-indigo-500/12 px-2 py-0.5 text-[10.5px] font-bold text-indigo-700 dark:text-indigo-300 tabular-nums">
                            <span className="h-1.5 w-1.5 rounded-full bg-indigo-500 animate-pulse" aria-hidden="true" />
                            v{releaseUpdateInfo.latestVersion}
                          </span>
                        ) : updateCheckStatus === "up-to-date" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-bold text-emerald-700 dark:text-emerald-300">
                            {lang === "fa" ? "به‌روز است" : "Up to date"}
                          </span>
                        ) : updateCheckStatus === "error" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/12 px-2 py-0.5 text-[10.5px] font-bold text-rose-700 dark:text-rose-300">
                            {lang === "fa" ? "خطای اتصال" : "Offline"}
                          </span>
                        ) : null}
                      </div>

                      <p className="text-xs text-[var(--sf-muted)] leading-snug">
                        {hasUpdate && releaseUpdateInfo ? (
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <span dir="ltr" className="font-semibold text-[var(--sf-text)]/80 tabular-nums">
                              v{APP_VERSION} → v{releaseUpdateInfo.latestVersion}
                            </span>
                            {releaseUpdateInfo.assetSize > 0 && (
                              <span dir="ltr" className="tabular-nums opacity-80">
                                • {formatSize(releaseUpdateInfo.assetSize)}
                              </span>
                            )}
                          </span>
                        ) : updateCheckStatus === "error" ? (
                          lang === "fa"
                            ? "ارتباط با گیت‌هاب برقرار نشد؛ اتصال را بررسی کنید."
                            : "Could not reach GitHub Releases."
                        ) : (
                          <span className="inline-flex flex-wrap items-center gap-1.5 tabular-nums">
                            {lang === "fa" ? (
                              <>
                                <span>نسخه فعلی</span>
                                <span dir="ltr" className="font-semibold text-[var(--sf-text)]/80">v{APP_VERSION}</span>
                                <span aria-hidden="true">•</span>
                                <span>بیلد <span dir="ltr">{APP_BUILD_NUMBER}</span></span>
                              </>
                            ) : (
                              <span dir="ltr">
                                Installed v{APP_VERSION} • Build {APP_BUILD_NUMBER}
                              </span>
                            )}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  {/* Inline GPU Download Telemetry Panel */}
                  {isDlActive && (
                    <div className="relative space-y-2 rounded-[18px] border border-black/[0.06] dark:border-white/[0.08] bg-slate-900/[0.035] dark:bg-white/[0.05] px-3.5 py-3">
                      <div className="flex items-center justify-between gap-2 text-[12px] font-semibold text-[var(--sf-text)] tabular-nums">
                        <span dir={updateDownloadState.phase === "downloading" ? "ltr" : undefined}>
                          {updateDownloadState.phase === "connecting"
                            ? lang === "fa"
                              ? "در حال اتصال امن به گیت‌هاب..."
                              : "Connecting to GitHub..."
                            : updateDownloadState.phase === "verifying"
                              ? lang === "fa"
                                ? "تایید سلامت فایل APK..."
                                : "Verifying APK checksum..."
                              : updateDownloadState.phase === "installing"
                                ? lang === "fa"
                                  ? "در حال باز کردن نصب‌کننده..."
                                  : "Launching installer..."
                                : updateDownloadState.totalBytes > 0
                                  ? `${formatSize(updateDownloadState.downloadedBytes)} / ${formatSize(updateDownloadState.totalBytes)}`
                                  : formatSize(updateDownloadState.downloadedBytes)}
                        </span>
                        <span dir="ltr" className="rounded-full bg-slate-900/[0.07] dark:bg-white/[0.12] px-2 py-0.5 text-[11px] font-bold">
                          {!isDlIndeterminate ? `${dlPercent}%` : "..."}
                        </span>
                      </div>

                      <div
                        dir="ltr"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={!isDlIndeterminate ? dlPercent : undefined}
                        className="relative h-2 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/15"
                      >
                        {!isDlIndeterminate ? (
                          <div
                            className="h-full w-full origin-left rounded-full bg-slate-900 dark:bg-white transition-transform duration-150 ease-out motion-reduce:transition-none will-change-transform"
                            style={{ transform: `scaleX(${Math.max(0.02, dlPercent / 100)})` }}
                          />
                        ) : (
                          <div className="sf-progress-indeterminate h-full rounded-full bg-slate-900 dark:bg-white" />
                        )}
                      </div>

                      {dlSpeed && updateDownloadState.phase === "downloading" && (
                        <div className="flex items-center justify-between text-[11px] text-[var(--sf-muted)]">
                          <span>{lang === "fa" ? "دانلود مستقیم درون‌برنامه‌ای" : "In-app download"}</span>
                          <span dir="ltr" className="tabular-nums font-semibold">
                            {dlSpeed}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Inline Semantic Banners */}
                  {!isDlActive && updateDownloadState.phase === "permission_required" && (
                    <div className="relative flex items-start gap-2.5 rounded-[16px] border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-[12px] text-amber-900 dark:text-amber-200">
                      <ShieldCheckIcon size={17} weight="fill" className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
                      <span>
                        {lang === "fa"
                          ? "فایل آپدیت آماده است؛ برای نصب، اجازه «نصب از منابع ناشناس» را فعال کنید."
                          : "APK verified. Allow \"Install unknown apps\" once to continue."}
                      </span>
                    </div>
                  )}

                  {!isDlActive && updateDownloadState.phase === "ready" && (
                    <div className="relative flex items-start gap-2.5 rounded-[16px] border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-[12px] text-emerald-900 dark:text-emerald-200">
                      <CheckCircleIcon size={17} weight="fill" className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-300" aria-hidden="true" />
                      <span>
                        {lang === "fa"
                          ? "فایل آپدیت دانلود و تایید شد؛ برای نصب دکمه زیر را لمس کنید."
                          : "Update package is verified and ready to install."}
                      </span>
                    </div>
                  )}

                  {!isDlActive && updateDownloadState.phase === "error" && (
                    <div className="relative flex items-start gap-2.5 rounded-[16px] border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-[12px] text-rose-900 dark:text-rose-200">
                      <WarningCircleIcon size={17} weight="fill" className="mt-0.5 shrink-0 text-rose-600 dark:text-rose-300" aria-hidden="true" />
                      <span dir="ltr" className="break-words">
                        {updateDownloadState.errorMessage || (lang === "fa" ? "دانلود انجام نشد" : "Download failed")}
                      </span>
                    </div>
                  )}

                  {/* Structured Release Notes Preview */}
                  {!isDlActive && previewNotes.length > 0 && (
                    <div className="relative rounded-[18px] border border-black/[0.05] dark:border-white/[0.07] bg-slate-900/[0.03] dark:bg-white/[0.04] px-3.5 py-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[var(--sf-muted)]">
                          <SparkleIcon size={12} weight="fill" className="text-indigo-500 dark:text-indigo-300" aria-hidden="true" />
                          {releaseUpdateInfo?.latestVersion
                            ? hasUpdate
                              ? lang === "fa"
                                ? `تغییرات نسخه v${releaseUpdateInfo.latestVersion}`
                                : `What's New in v${releaseUpdateInfo.latestVersion}`
                              : lang === "fa"
                                ? `آخرین تغییرات منتشرشده (v${releaseUpdateInfo.latestVersion})`
                                : `Latest release notes (v${releaseUpdateInfo.latestVersion})`
                            : lang === "fa"
                              ? "تغییرات نسخه"
                              : "What's New"}
                        </span>
                        {releaseUpdateInfo?.assetSha256 && (
                          <span dir="ltr" className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                            <ShieldCheckIcon size={11} weight="fill" aria-hidden="true" />
                            SHA-256
                          </span>
                        )}
                      </div>
                      <ul className="space-y-1.5 text-[12px] leading-relaxed text-[var(--sf-text)]/82">
                        {previewNotes.map((line, idx) => (
                          <li key={idx} className="flex items-start gap-2">
                            <span
                              aria-hidden="true"
                              className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500/75 dark:bg-indigo-300/75"
                            />
                            <span className="line-clamp-2">{line}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Tactile Action Row */}
                  <div className="relative flex items-center gap-2 pt-0.5">
                    <Button
                      type="button"
                      variant={hasUpdate || updateDownloadState.phase === "ready" ? "filled" : "glass"}
                      disabled={checkingUpdate}
                      onClick={handlePrimaryUpdateAction}
                      className="flex-1 !min-h-[44px] !h-11 !rounded-[15px] !px-4 !text-[13px] font-bold active:scale-[0.98]"
                    >
                      <span className="inline-flex items-center justify-center gap-1.5">
                        {isDlActive ? (
                          <XIcon size={15} weight="bold" aria-hidden="true" />
                        ) : hasUpdate && updateDownloadState.phase === "idle" ? (
                          <DownloadSimpleIcon size={15} weight="bold" aria-hidden="true" />
                        ) : (
                          <ArrowClockwiseIcon
                            size={15}
                            weight="bold"
                            className={checkingUpdate ? "animate-spin" : ""}
                            aria-hidden="true"
                          />
                        )}
                        <span>
                          {isDlActive
                            ? lang === "fa"
                              ? `لغو دانلود (${Math.max(0, dlPercent)}%)`
                              : `Cancel (${Math.max(0, dlPercent)}%)`
                            : updateDownloadState.phase === "permission_required"
                              ? lang === "fa"
                                ? "اجازه نصب"
                                : "Allow Install"
                              : updateDownloadState.phase === "ready"
                                ? lang === "fa"
                                  ? "نصب نسخه جدید"
                                  : "Install APK"
                                : checkingUpdate
                                  ? lang === "fa"
                                    ? "در حال بررسی..."
                                    : "Checking..."
                                  : hasUpdate
                                    ? isInAppUpdaterSupported()
                                      ? lang === "fa"
                                        ? "دانلود و نصب مستقیم"
                                        : "Download & Install"
                                      : lang === "fa"
                                        ? "دانلود آپدیت"
                                        : "Download APK"
                                    : lang === "fa"
                                      ? "بررسی به‌روزرسانی"
                                      : "Check for Updates"}
                        </span>
                      </span>
                    </Button>

                    <button
                      type="button"
                      onClick={() => {
                        void triggerHapticFeedback("selection");
                        openAppUpdateSheet(releaseUpdateInfo);
                      }}
                      className="inline-flex h-11 min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-[15px] border border-black/[0.08] dark:border-white/[0.12] bg-black/[0.045] dark:bg-white/[0.07] px-3.5 text-[12.5px] font-semibold text-[var(--sf-text)] transition active:scale-[0.97] hover:bg-black/[0.08] dark:hover:bg-white/[0.12] cursor-pointer"
                    >
                      <ArrowSquareOutIcon size={15} weight="bold" aria-hidden="true" />
                      <span>{lang === "fa" ? "جزئیات" : "Details"}</span>
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Compact About Info Card */}
          <div className="space-y-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--sf-muted)] px-3.5">
              {lang === "fa" ? "درباره برنامه" : "About"}
            </h2>
            <div className={cardGroupClass}>
              <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-slate-600 text-white shadow-sm shrink-0">
                    <InfoIcon size={17} weight="bold" aria-hidden="true" />
                  </span>
                  <span className="font-semibold text-sm truncate text-[var(--sf-text)]">
                    {lang === "fa" ? "نسخه برنامه" : "Version"}
                  </span>
                </div>
                <span dir="ltr" className="text-sm font-medium text-[var(--sf-muted)] tabular-nums shrink-0">
                  {APP_VERSION} ({APP_BUILD_NUMBER})
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[54px]">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-emerald-600 text-white shadow-sm shrink-0">
                    <DeviceMobileIcon size={17} weight="bold" aria-hidden="true" />
                  </span>
                  <span className="font-semibold text-sm truncate text-[var(--sf-text)]">
                    {lang === "fa" ? "موتور پخش" : "Playback Engine"}
                  </span>
                </div>
                <span dir={lang === "fa" ? "rtl" : "ltr"} className="text-xs font-semibold text-[var(--sf-muted)] shrink-0">
                  {isNativeAudioAvailable()
                    ? lang === "fa"
                      ? "پخش بومی اندروید (ExoPlayer)"
                      : "Android Native (ExoPlayer)"
                    : isAndroidNative()
                      ? `${APP_CHANNEL} App`
                      : "Web"}
                </span>
              </div>
            </div>
          </div>

          <p dir="ltr" className="text-center text-[11px] font-medium text-[var(--sf-muted)]/75 pt-1 pb-1 tabular-nums">
            Soundify • v{APP_VERSION} (Build {APP_BUILD_NUMBER})
          </p>
        </section>
        );
        return !isSearchingSettings && hasProminentUpdate
          ? aboutContent
          : wrapInSheet(
              "about",
              lang === "fa" ? "به‌روزرسانی و درباره برنامه" : "Update & About",
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-slate-600 text-white shadow-sm">
                <InfoIcon size={17} weight="bold" aria-hidden="true" />
              </span>,
              aboutContent,
            );
      })()}

      {isSearchingSettings && !showAccount && !showGeneral && !showLiquidCard && !showPlayback && !showStorage && !showAdmin && !showAbout && (
        <div className="rounded-[24px] bg-white/80 dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] p-8 text-center space-y-2">
          <p className="text-sm font-bold text-[var(--sf-text)]">
            {lang === "fa" ? "تنظیمی با این عنوان پیدا نشد" : "No matching settings"}
          </p>
          <p className="text-xs text-[var(--sf-muted)]">
            {lang === "fa" ? "عبارت دیگری را جستجو کنید." : "Try searching for language, theme, or cache."}
          </p>
        </div>
      )}

      {/* Confirmation Modal: Clear All Cache */}
      {typeof document !== "undefined" && confirmClearAllCache && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-cache-dialog-title"
          className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            ref={clearCacheBackdropRef}
            data-sheet-backdrop="true"
            onClick={() => requestCloseClearCache()}
            aria-hidden="true"
            className="sf-lg-sheet-backdrop fixed inset-0 bg-black/65"
          />
          <div
            ref={clearCacheSheetRef}
            {...clearCacheDragHandlers}
            className="sf-lg-sheet-surface relative overflow-hidden z-10 w-full max-w-sm sm:max-w-md bg-white/98 dark:bg-[#12141e]/98 text-[var(--sf-text)] rounded-t-[28px] sm:rounded-3xl p-6 pb-[max(2rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.25rem))] shadow-[0_25px_60px_rgba(0,0,0,0.35)] border-t border-x sm:border border-black/[0.08] dark:border-white/10 space-y-4 touch-none select-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              data-sheet-drag-handle="true"
              aria-hidden="true"
              className="h-8 w-28 -mt-3.5 mb-1 mx-auto flex items-center justify-center cursor-grab active:cursor-grabbing touch-none sm:hidden"
            >
              <span className="h-[4.5px] w-10 rounded-full bg-black/20 dark:bg-white/30" />
            </div>
            <div className="text-center space-y-2 pt-1">
              <div className="h-12 w-12 rounded-2xl bg-amber-500/15 text-amber-500 mx-auto flex items-center justify-center mb-1 ring-1 ring-amber-500/25">
                <BroomIcon size={24} weight="bold" />
              </div>
              <h3 id="clear-cache-dialog-title" className="text-base font-bold text-[var(--sf-text)]">
                {lang === "fa" ? "پاک‌سازی کش و حافظه موقت" : "Clear Cache & Temporary Memory"}
              </h3>
              <p className="text-xs text-[var(--sf-muted)] leading-relaxed px-2">
                {t("confirmClearCache")}
              </p>
            </div>
            <div className="space-y-2 pt-2">
              <button
                type="button"
                onClick={handleConfirmClearAllCaches}
                className="sf-press w-full min-h-[50px] rounded-2xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-sm cursor-pointer shadow-sm"
              >
                {lang === "fa" ? "پاک‌سازی حافظه موقت" : "Clear Cache"}
              </button>
              <button
                type="button"
                onClick={() => requestCloseClearCache()}
                className="sf-press w-full min-h-[50px] rounded-2xl bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/10 dark:hover:bg-white/15 text-[var(--sf-text)] font-semibold text-sm cursor-pointer border border-black/[0.08] dark:border-white/10"
              >
                {lang === "fa" ? "لغو" : "Cancel"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Confirmation Modal: Delete All Downloads */}
      {typeof document !== "undefined" && confirmDeleteAllDownloads && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-all-dialog-title"
          className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            ref={deleteAllBackdropRef}
            data-sheet-backdrop="true"
            onClick={() => requestCloseDeleteAll()}
            aria-hidden="true"
            className="sf-lg-sheet-backdrop fixed inset-0 bg-black/65"
          />
          <div
            ref={deleteAllSheetRef}
            {...deleteAllDragHandlers}
            className="sf-lg-sheet-surface relative overflow-hidden z-10 w-full max-w-sm sm:max-w-md bg-white/98 dark:bg-[#12141e]/98 text-[var(--sf-text)] rounded-t-[28px] sm:rounded-3xl p-6 pb-[max(2rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.25rem))] shadow-[0_25px_60px_rgba(0,0,0,0.35)] border-t border-x sm:border border-black/[0.08] dark:border-white/10 space-y-4 touch-none select-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              data-sheet-drag-handle="true"
              aria-hidden="true"
              className="h-8 w-28 -mt-3.5 mb-1 mx-auto flex items-center justify-center cursor-grab active:cursor-grabbing touch-none sm:hidden"
            >
              <span className="h-[4.5px] w-10 rounded-full bg-black/20 dark:bg-white/30" />
            </div>
            <div className="text-center space-y-2 pt-1">
              <div className="h-12 w-12 rounded-2xl bg-rose-500/15 text-rose-500 mx-auto flex items-center justify-center mb-1 ring-1 ring-rose-500/25">
                <TrashIcon size={24} weight="bold" />
              </div>
              <h3 id="delete-all-dialog-title" className="text-base font-bold text-rose-600 dark:text-rose-400">
                {t("deleteAllDownloadsTitle")}
              </h3>
              <p className="text-xs text-[var(--sf-muted)] leading-relaxed px-2">
                {t("confirmClearDownloads")}
              </p>
            </div>
            <div className="space-y-2 pt-2">
              <button
                type="button"
                onClick={() => void handleConfirmDeleteAllDownloads()}
                className="sf-press w-full min-h-[50px] rounded-2xl bg-rose-500 hover:bg-rose-600 text-white font-bold text-sm cursor-pointer shadow-sm"
              >
                {lang === "fa" ? "حذف دائمی تمام آهنگ‌ها" : "Delete All Tracks"}
              </button>
              <button
                type="button"
                onClick={() => requestCloseDeleteAll()}
                className="sf-press w-full min-h-[50px] rounded-2xl bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/10 dark:hover:bg-white/15 text-[var(--sf-text)] font-semibold text-sm cursor-pointer border border-black/[0.08] dark:border-white/10"
              >
                {lang === "fa" ? "لغو" : "Cancel"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
