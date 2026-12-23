"use client";

import React, { useMemo, useState } from "react";
import {
  ArrowClockwiseIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  LinkBreakIcon,
  PauseIcon,
  PlayIcon,
  PlaylistIcon,
  SignOutIcon,
  SoundcloudLogoIcon,
  SparkleIcon,
  SpotifyLogoIcon,
  WarningCircleIcon,
  YoutubeLogoIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import {
  fetchConnectedPlaylistTracksNative,
  getCachedConnectedPlaylistTracks,
  playlistArtworkUrls,
  loadSpotifyArtwork,
  useConnectedAccounts,
  type ConnectedPlatformId,
  type ConnectedPlatformPlaylist,
} from "@/lib/connectedAccounts";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { Button, Glass } from "./GlassControls";
import { PlaylistMosaic } from "./PlaylistMosaic";
import { ConnectedPlaylistDetailModal } from "./ConnectedPlaylistDetailModal";

interface ConnectedPlatformsHubProps {
  onToast?: (msg: string, type?: "success" | "error") => void;
}

const PLATFORM_CONFIG: Array<{
  id: ConnectedPlatformId;
  nameEn: string;
  nameFa: string;
  accentHex: string;
  badgeBgClass: string;
  dotClass: string;
  renderIcon: (size: number) => React.ReactNode;
}> = [
  {
    id: "youtube",
    nameEn: "YouTube",
    nameFa: "یوتیوب",
    accentHex: "#ef4444",
    badgeBgClass: "bg-red-500 text-white",
    dotClass: "bg-red-500",
    renderIcon: (size) => <YoutubeLogoIcon size={size} weight="fill" aria-hidden="true" />,
  },
  {
    id: "soundcloud",
    nameEn: "SoundCloud",
    nameFa: "ساندکلود",
    accentHex: "#f97316",
    badgeBgClass: "bg-orange-500 text-white",
    dotClass: "bg-orange-500",
    renderIcon: (size) => <SoundcloudLogoIcon size={size} weight="fill" aria-hidden="true" />,
  },
  {
    id: "spotify",
    nameEn: "Spotify",
    nameFa: "اسپاتیفای",
    accentHex: "#1db954",
    badgeBgClass: "bg-emerald-500 text-white",
    dotClass: "bg-emerald-500",
    renderIcon: (size) => <SpotifyLogoIcon size={size} weight="fill" aria-hidden="true" />,
  },
];

function getPlaylistDisplayRank(pl: ConnectedPlatformPlaylist): { tier: number; sub: number } {
  const title = (pl.title || "").toLowerCase();
  const dailyMatch = title.match(/\bdaily\s*mix\s*(\d+)?\b/);
  if (dailyMatch) {
    const num = dailyMatch[1] ? Number.parseInt(dailyMatch[1], 10) : 99;
    return { tier: 0, sub: Number.isFinite(num) ? num : 99 };
  }
  if (
    title.includes("daily drop") ||
    title.includes("weekly wave") ||
    title.includes("the upload") ||
    title.includes("your mix") ||
    title.includes("discovery mix")
  ) {
    return { tier: 0, sub: 50 };
  }
  if (
    title.includes("discover weekly") ||
    title.includes("release radar") ||
    title.includes("daylist") ||
    title.includes("on repeat") ||
    title.includes("liked songs") ||
    title.includes("liked tracks") ||
    title.includes("recently played") ||
    title.includes("your feed") ||
    title.includes("more of what you like") ||
    title.includes("mixed for") ||
    title.includes("station") ||
    title.includes("supermix") ||
    /^my\s+mix\b/.test(title)
  ) {
    const sub = title.includes("discover weekly")
      ? 1
      : title.includes("release radar")
        ? 2
        : title.includes("daylist")
          ? 3
          : title.includes("on repeat")
            ? 4
            : 5;
    return { tier: 1, sub };
  }
  if (pl.category === "personalized") {
    const isGenericRadioOrThisIs = title.endsWith(" radio") || title.startsWith("this is ");
    return { tier: 2, sub: isGenericRadioOrThisIs ? 2 : 1 };
  }
  return { tier: 3, sub: 0 };
}

const ConnectedArtwork = React.memo(function ConnectedArtwork({ pl, accent, lazy }: {
  pl: ConnectedPlatformPlaylist; accent: string; lazy: boolean;
}) {
  const root = React.useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState("");
  const [generated, setGenerated] = useState<string[]>([]);
  const spotify = pl.source === "spotify";
  const primary = pl.coverUrl?.trim() || "";
  const showPrimary = spotify && primary.startsWith("https://") && primary !== failed && !pl.previewCovers?.includes(primary);
  const tracks = useMemo(() => showPrimary ? [] : getCachedConnectedPlaylistTracks(pl.id), [pl, showPrimary]);
  const previews = useMemo(() => playlistArtworkUrls(tracks, pl.previewCovers, failed), [tracks, pl.previewCovers, failed]);
  const needsArt = spotify && !showPrimary && !previews.length && !generated.length;
  React.useEffect(() => {
    const node = root.current;
    if (!needsArt || !node) return;
    const controller = new AbortController();
    const load = () => {
      void loadSpotifyArtwork(pl, failed, controller.signal).then(urls => {
        if (!controller.signal.aborted && urls.length) setGenerated(urls);
      }).catch(() => {});
    };
    if (typeof IntersectionObserver === "undefined") {
      load();
      return () => controller.abort();
    }
    const observer = new IntersectionObserver(entries => {
      if (!controller.signal.aborted && entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        load();
      }
    }, { rootMargin: "150px" });
    observer.observe(node);
    return () => { controller.abort(); observer.disconnect(); };
  }, [needsArt, pl, failed]);
  const urls = spotify
    ? showPrimary ? [primary] : previews.length ? previews : generated
    : [primary, ...(pl.previewCovers ?? [])].filter(Boolean);
  return (
    <div ref={root} className="h-full w-full" onErrorCapture={event => {
      if (showPrimary && event.target instanceof HTMLImageElement) setFailed(primary);
    }}>
      <PlaylistMosaic coverUrls={urls} tracks={!spotify && tracks.length ? tracks : undefined}
        coverText={pl.title} accentColor={accent} overlaySize="md"
        className="h-full w-full rounded-xl" lazy={lazy} />
    </div>
  );
});

export function ConnectedPlatformsHub({ onToast }: ConnectedPlatformsHubProps) {
  const { lang, pickText, formatNum, t } = useI18n();
  const { currentTrack, isPlaying, playbackContextId, playTrack, togglePlay } = usePlayer();
  const {
    accounts,
    playlists,
    playlistsLoading,
    syncBusyPlatform,
    errorMsg,
    hasAnyConnected,
    syncPlaylists,
    connectPlatform,
    disconnectPlatform,
  } = useConnectedAccounts(true);

  const [platformFilter, setPlatformFilter] = useState<"all" | "personalized" | ConnectedPlatformId>("all");
  const [selectedPlaylist, setSelectedPlaylist] = useState<ConnectedPlatformPlaylist | null>(null);
  const [quickPlayingId, setQuickPlayingId] = useState<string | null>(null);

  const personalizedCount = useMemo(
    () => playlists.filter((pl) => accounts[pl.source]?.signedIn && pl.category === "personalized").length,
    [accounts, playlists],
  );

  const visiblePlaylists = useMemo(() => {
    const connectedOnly = playlists.filter((pl) => accounts[pl.source]?.signedIn);
    const filtered =
      platformFilter === "all"
        ? connectedOnly
        : platformFilter === "personalized"
          ? connectedOnly.filter((pl) => pl.category === "personalized")
          : connectedOnly.filter((pl) => pl.source === platformFilter);
    return [...filtered].sort((a, b) => {
      const ra = getPlaylistDisplayRank(a);
      const rb = getPlaylistDisplayRank(b);
      if (ra.tier !== rb.tier) return ra.tier - rb.tier;
      return ra.sub - rb.sub;
    });
  }, [accounts, platformFilter, playlists]);

  const connectedCount = useMemo(
    () => PLATFORM_CONFIG.filter((cfg) => accounts[cfg.id]?.signedIn).length,
    [accounts],
  );

  const handleQuickPlay = async (e: React.MouseEvent, pl: ConnectedPlatformPlaylist) => {
    e.stopPropagation();
    void triggerHapticFeedback("tap");
    const ctxId = `extpl:${pl.id}`;
    if (Boolean(currentTrack && playbackContextId === ctxId)) {
      togglePlay();
      return;
    }
    setQuickPlayingId(pl.id);
    try {
      const res = await fetchConnectedPlaylistTracksNative(pl);
      if (res.tracks.length > 0) {
        playTrack(res.tracks[0], res.tracks, 0, true, ctxId);
      } else {
        setSelectedPlaylist(pl);
        onToast?.(
          pickText(
            "Opening playlist details...",
            "جزئیات پلی‌لیست باز شد.",
          ),
          "error",
        );
      }
    } catch {
      onToast?.(
        pickText(
          "Could not load tracks right now. Check VPN or account connection.",
          "بارگذاری آهنگ‌های این پلی‌لیست انجام نشد؛ اتصال یا وضعیت VPN را بررسی کنید.",
        ),
        "error",
      );
    } finally {
      setQuickPlayingId((prev) => (prev === pl.id ? null : prev));
    }
  };

  return (
    <section
      aria-label={pickText("Connected Accounts & Cloud Playlists", "حساب‌های متصل و پلی‌لیست‌های پلتفرم‌ها")}
      data-testid="connected-platforms-hub"
      className="space-y-4 pt-2"
    >
      {/* Clean Section Header (Apple Music grouped header hierarchy) */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-base sm:text-lg font-extrabold text-[var(--sf-text)]">
              {pickText("Connected Platforms", "پلی‌لیست حساب‌های متصل")}
            </h2>
            {connectedCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10.5px] font-bold tabular-nums">
                {formatNum(connectedCount)}/{formatNum(3)}
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--sf-muted)] leading-relaxed">
            {pickText(
              "Link YouTube, SoundCloud, or Spotify on-device to stream your personal playlists directly inside Soundify.",
              "با اتصال حساب یوتیوب، ساندکلود یا اسپاتیفای، پلی‌لیست‌های شخصی خود را مستقیم در ساندیفای پخش کنید.",
            )}
          </p>
        </div>

        {hasAnyConnected && (
          <Button
            type="button"
            variant="glass"
            disabled={playlistsLoading}
            onClick={() => {
              void triggerHapticFeedback("selection");
              void syncPlaylists("all", true);
            }}
            icon={
              <ArrowClockwiseIcon
                size={15}
                weight="bold"
                className={playlistsLoading ? "animate-spin" : ""}
                aria-hidden="true"
              />
            }
            className="!min-h-[38px] !px-3.5 text-xs font-bold shrink-0"
          >
            {pickText("Sync", "همگام‌سازی")}
          </Button>
        )}
      </div>

      {/* Connected Services Strip: 3 equal-weight Apple Settings / Account Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        {PLATFORM_CONFIG.map((cfg) => {
          const st = accounts[cfg.id];
          const isConnected = Boolean(st?.signedIn);
          const isBusy = syncBusyPlatform === cfg.id;
          const identityLabel =
            (st?.displayName && st.displayName.trim()) ||
            (st?.handle && st.handle.trim()) ||
            (lang === "fa" ? "حساب متصل است" : "Connected");

          return (
            <div
              key={cfg.id}
              data-testid={`connected-account-card-${cfg.id}`}
              className="sf-content-card rounded-[20px] px-3.5 py-3 flex items-center justify-between gap-3 border border-black/[0.06] dark:border-white/[0.08]"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <span
                  className={`relative flex h-10 w-10 items-center justify-center rounded-[13px] shadow-sm shrink-0 ${cfg.badgeBgClass}`}
                >
                  {cfg.renderIcon(20)}
                  {isConnected && (
                    <span
                      aria-hidden="true"
                      className="absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-[#12141d]"
                    />
                  )}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[13.5px] font-extrabold text-[var(--sf-text)] truncate">
                      {lang === "fa" ? cfg.nameFa : cfg.nameEn}
                    </span>
                    {isConnected && (
                      <CheckCircleIcon
                        size={13}
                        weight="fill"
                        className="text-emerald-500 shrink-0"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <p className="text-[11px] text-[var(--sf-muted)] truncate mt-0.5">
                    {isConnected ? (
                      <bdi>{identityLabel}</bdi>
                    ) : (
                      pickText("Not connected", "متصل نشده")
                    )}
                  </p>
                </div>
              </div>

              {isConnected ? (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    void triggerHapticFeedback("selection");
                    void disconnectPlatform(cfg.id);
                  }}
                  aria-label={pickText(`Disconnect ${cfg.nameEn}`, `قطع اتصال ${cfg.nameFa}`)}
                  className="sf-press min-h-[36px] px-3 rounded-full inline-flex items-center gap-1 text-[11.5px] font-bold bg-black/[0.05] hover:bg-rose-500/12 text-[var(--sf-muted)] hover:text-rose-600 dark:bg-white/[0.08] dark:hover:bg-rose-500/20 dark:hover:text-rose-300 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                >
                  {isBusy ? (
                    <CircleNotchIcon size={13} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <SignOutIcon size={13} weight="bold" aria-hidden="true" />
                  )}
                  <span>{pickText("Sign out", "خروج")}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    void triggerHapticFeedback("tap");
                    void connectPlatform(cfg.id, lang).then((res) => {
                      if (res.signedIn) {
                        onToast?.(
                          pickText(
                            `${cfg.nameEn} connected! Syncing playlists...`,
                            `حساب ${cfg.nameFa} متصل شد و پلی‌لیست‌ها در حال دریافت هستند.`,
                          ),
                          "success",
                        );
                      }
                    });
                  }}
                  className="sf-press min-h-[38px] px-3.5 rounded-full inline-flex items-center justify-center gap-1.5 text-[12px] font-bold bg-slate-950 text-white dark:bg-white dark:text-slate-950 shadow-sm hover:opacity-90 cursor-pointer shrink-0 disabled:opacity-50"
                >
                  {isBusy ? (
                    <CircleNotchIcon size={14} className="animate-spin" aria-hidden="true" />
                  ) : null}
                  <span>{pickText("Connect", "اتصال")}</span>
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Synced Cloud Playlists Area (visible cleanly once at least one account is linked) */}
      {hasAnyConnected && (
        <div className="space-y-3.5">
          {/* Platform + Personalized Mix Filter Chips */}
          {(connectedCount > 1 || personalizedCount > 0) && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
              {[
                { id: "all" as const, label: pickText("All", "همه") },
                ...(personalizedCount > 0
                  ? [{ id: "personalized" as const, label: pickText("Made for You", "ساخته‌شده برای شما") }]
                  : []),
                ...PLATFORM_CONFIG.filter((cfg) => accounts[cfg.id]?.signedIn).map((cfg) => ({
                  id: cfg.id,
                  label: lang === "fa" ? cfg.nameFa : cfg.nameEn,
                })),
              ].map((chip) => {
                const active = platformFilter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => {
                      void triggerHapticFeedback("selection");
                      setPlatformFilter(chip.id);
                    }}
                    className={`sf-press min-h-[34px] px-3.5 rounded-full text-xs font-bold whitespace-nowrap transition-all cursor-pointer border ${
                      active
                        ? "bg-slate-950 text-white border-slate-950 dark:bg-white dark:text-slate-950 dark:border-white shadow-sm"
                        : "bg-black/[0.04] dark:bg-white/[0.06] text-[var(--sf-muted)] hover:text-[var(--sf-text)] border-black/[0.06] dark:border-white/[0.08]"
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          )}

          {errorMsg && (
            <div className="rounded-2xl bg-rose-500/12 border border-rose-500/25 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-rose-600 dark:text-rose-300">
              <div className="flex items-center gap-2 min-w-0">
                <WarningCircleIcon size={16} weight="bold" className="shrink-0" aria-hidden="true" />
                <span className="truncate">{errorMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => void syncPlaylists("all", true)}
                className="font-bold underline shrink-0 cursor-pointer"
              >
                {pickText("Retry", "تلاش مجدد")}
              </button>
            </div>
          )}

          {playlistsLoading && visiblePlaylists.length === 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4" aria-busy="true">
              {[0, 1].map((idx) => (
                <div key={idx} className="sf-content-card rounded-2xl p-2.5 sm:p-3 space-y-2.5 animate-pulse">
                  <div className="aspect-square w-full rounded-xl bg-black/[0.07] dark:bg-white/[0.09]" />
                  <div className="space-y-1.5 px-0.5">
                    <div className="h-3.5 w-3/4 rounded-full bg-black/[0.07] dark:bg-white/[0.09]" />
                    <div className="h-3 w-1/2 rounded-full bg-black/[0.05] dark:bg-white/[0.06]" />
                  </div>
                </div>
              ))}
            </div>
          ) : visiblePlaylists.length === 0 ? (
            <Glass className="rounded-3xl p-6 sm:p-8 text-center space-y-2.5">
              <PlaylistIcon size={36} weight="duotone" className="mx-auto text-[var(--sf-muted)]" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-[var(--sf-text)]">
                  {pickText("No personal playlists synced yet", "هنوز پلی‌لیستی از این حساب دریافت نشده است")}
                </p>
                <p className="text-xs text-[var(--sf-muted)] max-w-md mx-auto">
                  {pickText(
                    "Tap Sync to refresh your playlists, or check that your VPN connection is active for external services.",
                    "دکمه همگام‌سازی را بزنید و در صورت نیاز اتصال VPN را بررسی کنید.",
                  )}
                </p>
              </div>
              <Button
                type="button"
                variant="glass"
                onClick={() => void syncPlaylists("all", true)}
                icon={<ArrowClockwiseIcon size={15} weight="bold" aria-hidden="true" />}
              >
                {pickText("Sync Now", "همگام‌سازی مجدد")}
              </Button>
            </Glass>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
              {visiblePlaylists.map((pl, idx) => {
                const cfg = PLATFORM_CONFIG.find((c) => c.id === pl.source) ?? PLATFORM_CONFIG[0];
                const isCardActive = Boolean(currentTrack && playbackContextId === `extpl:${pl.id}`);
                const isCardPlaying = isCardActive && isPlaying;
                const isCardLoading = quickPlayingId === pl.id;

                return (
                  <div
                    key={pl.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      void triggerHapticFeedback("selection");
                      setSelectedPlaylist(pl);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedPlaylist(pl);
                      }
                    }}
                    className="sf-scroll-card group sf-content-card rounded-2xl p-2.5 sm:p-3 flex flex-col gap-2 text-start cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
                  >
                    <div className="relative aspect-square w-full overflow-hidden rounded-xl shadow-md bg-black/20">
                      <ConnectedArtwork key={pl.coverUrl} pl={pl} accent={cfg.accentHex} lazy={idx >= 6} />

                      {/* Subtle top-start platform source / personalized pill */}
                      <span className="pointer-events-none absolute top-2 start-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-md text-white border border-white/15 text-[10px] font-bold">
                        <span className={`h-1.5 w-1.5 rounded-full ${cfg.dotClass}`} />
                        {pl.category === "personalized" ? (
                          <SparkleIcon size={10} weight="fill" className="text-amber-300" aria-hidden="true" />
                        ) : null}
                        <span>{lang === "fa" ? cfg.nameFa : cfg.nameEn}</span>
                      </span>

                      {/* Tactile Quick-Play Overlay Pill at top-end (never overlaps bottom mosaic title) */}
                      <button
                        type="button"
                        onClick={(e) => void handleQuickPlay(e, pl)}
                        aria-label={
                          isCardPlaying
                            ? `${t("pause")}: ${pl.title}`
                            : `${t("playNow")}: ${pl.title}`
                        }
                        className="sf-press absolute top-2 end-2 h-9 w-9 rounded-full bg-white/95 text-slate-950 shadow-[0_6px_18px_rgba(0,0,0,0.35)] border border-white/60 flex items-center justify-center hover:scale-105 active:scale-95 transition-transform cursor-pointer"
                      >
                        {isCardLoading ? (
                          <CircleNotchIcon size={16} className="animate-spin" aria-hidden="true" />
                        ) : isCardPlaying ? (
                          <PauseIcon size={16} weight="fill" aria-hidden="true" />
                        ) : (
                          <PlayIcon size={16} weight="fill" className="ms-0.5" aria-hidden="true" />
                        )}
                      </button>
                    </div>

                    <div className="min-w-0 px-0.5 space-y-0.5">
                      <h3 className="font-extrabold text-xs sm:text-sm text-[var(--sf-text)] truncate group-hover:text-[var(--sf-accent)] transition-colors">
                        <bdi>{pl.title}</bdi>
                      </h3>
                      <p className="text-[11px] text-[var(--sf-muted)] tabular-nums truncate">
                        <bdi>{pl.creator}</bdi>
                        {pl.trackCount > 0 ? ` • ${formatNum(pl.trackCount)} ${t("tracksCount")}` : ""}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!hasAnyConnected && (
        <div className="rounded-2xl bg-black/[0.025] dark:bg-white/[0.03] border border-dashed border-black/[0.1] dark:border-white/[0.1] px-4 py-3.5 flex items-center gap-2.5 text-xs text-[var(--sf-muted)]">
          <LinkBreakIcon size={16} className="shrink-0 opacity-75" aria-hidden="true" />
          <span>
            {pickText(
              "Once connected, your YouTube, SoundCloud, and Spotify playlists appear right here ready to stream in Soundify.",
              "پس از اتصال هر حساب، پلی‌لیست‌های اختصاصی آن سرویس به‌صورت خودکار اینجا نمایش داده می‌شوند و مستقیم در ساندیفای پخش می‌شوند.",
            )}
          </span>
        </div>
      )}

      <ConnectedPlaylistDetailModal
        playlist={selectedPlaylist}
        onClose={() => setSelectedPlaylist(null)}
        onSavedToLibrary={(title) =>
          onToast?.(
            pickText(
              `Saved "${title}" to My Playlists`,
              `پلی‌لیست «${title}» در پلی‌لیست‌های شما ذخیره شد.`,
            ),
            "success",
          )
        }
      />
    </section>
  );
}
