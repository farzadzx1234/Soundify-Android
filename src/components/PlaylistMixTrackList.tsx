"use client";

import React, { useEffect, useMemo } from "react";
import {
  PauseIcon,
  PlayIcon,
  SlidersHorizontalIcon,
  TrashIcon,
  WaveformIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { formatDuration } from "@/lib/lrc";
import { areTracksSameIdentity } from "@/lib/trackIdentity";
import {
  analyzeTrackMixProfileAsync,
  createDefaultTransitionConfig,
  evaluateHarmonicCompatibility,
  getFallbackTrackMixProfile,
  getMixPresetDefinition,
  transitionPairKey,
  usePlaylistMixState,
  useTrackMixProfiles,
} from "@/lib/playlistMixTransitions";
import { OptimizedTrackImage } from "./OptimizedTrackImage";
import type { Track } from "@/lib/types";

interface PlaylistMixTrackListProps {
  playlistId: string;
  tracks: Track[];
  currentTrack?: Track | null;
  isPlaying: boolean;
  isOwner: boolean;
  onPlayTrack: (track: Track, allTracks: Track[]) => void;
  onRemoveTrack?: (trackId: string) => void;
  onOpenTransitionEditor: (trackA: Track, trackB: Track) => void;
}

export function PlaylistMixTrackList({
  playlistId,
  tracks,
  currentTrack,
  isPlaying,
  isOwner,
  onPlayTrack,
  onRemoveTrack,
  onOpenTransitionEditor,
}: PlaylistMixTrackListProps) {
  const { pickText, lang, t } = useI18n();
  const mixState = usePlaylistMixState(playlistId);
  const allProfiles = useTrackMixProfiles();

  // Lazily analyze visible tracks in background for real PCM BPM / Key / Waveform data
  useEffect(() => {
    let active = true;
    const batch = tracks.slice(0, 10);
    void (async () => {
      for (const tr of batch) {
        if (!active) break;
        await analyzeTrackMixProfileAsync(tr).catch(() => {});
      }
    })();
    return () => {
      active = false;
    };
  }, [tracks]);

  const resolvedProfiles = useMemo(() => {
    const map = new Map<string, ReturnType<typeof getFallbackTrackMixProfile>>();
    for (const tr of tracks) {
      map.set(tr.id, allProfiles[tr.id] ?? getFallbackTrackMixProfile(tr));
    }
    return map;
  }, [tracks, allProfiles]);

  return (
    <div className="space-y-0.5">
      {tracks.map((tr, idx) => {
        const active = currentTrack ? areTracksSameIdentity(tr, currentTrack) : false;
        const isPlayingNow = active && isPlaying;
        const profA = resolvedProfiles.get(tr.id) ?? getFallbackTrackMixProfile(tr);
        const nextTrack = idx < tracks.length - 1 ? tracks[idx + 1] : null;
        const profB = nextTrack
          ? (resolvedProfiles.get(nextTrack.id) ?? getFallbackTrackMixProfile(nextTrack))
          : null;
        const pairKey = nextTrack ? transitionPairKey(tr.id, nextTrack.id) : "";
        const savedCfg = nextTrack ? mixState.transitions[pairKey] : null;
        const effectiveCfg = nextTrack
          ? savedCfg || createDefaultTransitionConfig(tr.id, nextTrack.id, "auto")
          : null;
        const presetDef = effectiveCfg ? getMixPresetDefinition(effectiveCfg.preset) : null;
        const compat = profB ? evaluateHarmonicCompatibility(profA, profB) : null;

        const compatColor =
          compat?.tier === "perfect"
            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
            : compat?.tier === "good"
              ? "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30"
              : compat?.tier === "fair"
                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                : "bg-black/[0.05] dark:bg-white/[0.08] text-slate-600 dark:text-zinc-300 border-black/[0.08] dark:border-white/[0.12]";

        return (
          <React.Fragment key={tr.id}>
            {/* Track Row with BPM & Camelot Key badge */}
            <div
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onPlayTrack(tr, tracks);
                }
              }}
              onClick={() => onPlayTrack(tr, tracks)}
              className={`group flex items-center justify-between gap-2.5 p-2.5 sm:px-4 sm:py-2.5 rounded-2xl transition-colors cursor-pointer ${
                active
                  ? "bg-indigo-500/15 dark:bg-indigo-500/20"
                  : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
              }`}
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <span className="w-5 text-center text-xs font-mono opacity-55 shrink-0">
                  {isPlayingNow ? (
                    <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse" />
                  ) : (
                    idx + 1
                  )}
                </span>

                <div className="relative h-11 w-11 rounded-xl overflow-hidden shrink-0 shadow-sm">
                  <OptimizedTrackImage
                    src={tr.coverUrl}
                    alt={pickText(tr.title, tr.titleFa)}
                    accentColor={tr.accentColor}
                    pageUrl={tr.pageUrl}
                    trackId={tr.id}
                    trackTitle={tr.title}
                    artistName={tr.artistName}
                    audioUri={tr.audioUrl}
                    priority
                    size="thumb"
                  />
                  <span className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                    {isPlayingNow ? (
                      <PauseIcon size={15} weight="fill" className="text-white" aria-hidden="true" />
                    ) : (
                      <PlayIcon size={15} weight="fill" className="text-white" aria-hidden="true" />
                    )}
                  </span>
                </div>

                <div className="min-w-0 flex-1">
                  <span
                    className={`block font-bold text-sm truncate ${
                      active ? "text-emerald-600 dark:text-emerald-300" : ""
                    }`}
                  >
                    {pickText(tr.title, tr.titleFa)}
                  </span>
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xs opacity-70 truncate">
                      {pickText(tr.artistName, tr.artistNameFa)}
                    </span>
                    <span
                      dir="ltr"
                      className="shrink-0 inline-flex items-center rounded-md bg-black/[0.06] dark:bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-mono font-bold text-slate-700 dark:text-zinc-200 tabular-nums"
                    >
                      {profA.bpm} • {profA.camelotCode}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 sm:gap-4 shrink-0">
                <span className="text-xs font-mono tabular-nums opacity-65" dir="ltr">
                  {formatDuration(tr.durationSec)}
                </span>
                {isOwner && onRemoveTrack && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveTrack(tr.id);
                    }}
                    aria-label={`${t("removeFromPlaylist")}: ${pickText(tr.title, tr.titleFa)}`}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full text-rose-500 hover:bg-rose-500/15 cursor-pointer shrink-0 transition-colors"
                  >
                    <TrashIcon size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            {/* Interactive Transition Connector Pill between Track i and Track i+1 */}
            {nextTrack && effectiveCfg && presetDef && (
              <div className="flex items-center gap-2 ps-9 sm:ps-12 pe-2 py-0.5">
                <span
                  aria-hidden="true"
                  className="h-5 w-px bg-gradient-to-b from-emerald-400/55 via-indigo-400/55 to-indigo-400/35 shrink-0"
                />
                <button
                  type="button"
                  onClick={() => onOpenTransitionEditor(tr, nextTrack)}
                  className={`sf-press inline-flex items-center flex-wrap gap-1.5 rounded-full px-3 py-1.5 border text-[11px] font-bold cursor-pointer transition-colors ${
                    savedCfg
                      ? "bg-emerald-500/14 border-emerald-400/40 text-emerald-700 dark:text-emerald-200 hover:bg-emerald-500/20"
                      : "bg-black/[0.035] dark:bg-white/[0.05] border-black/[0.07] dark:border-white/[0.1] text-slate-700 dark:text-zinc-200 hover:bg-black/[0.07] dark:hover:bg-white/[0.09]"
                  }`}
                >
                  <WaveformIcon size={13} weight="bold" className={savedCfg ? "text-emerald-400" : "text-indigo-400"} aria-hidden="true" />
                  <span>{lang === "fa" ? presetDef.labelFa : presetDef.labelEn}</span>
                  <span className="font-mono text-[10px] opacity-75 tabular-nums" dir="ltr">
                    {effectiveCfg.overlapSec.toFixed(1)}s
                  </span>
                  {compat && (
                    <span className={`px-1.5 py-0.5 rounded-full border text-[9.5px] font-bold leading-none ${compatColor}`}>
                      {lang === "fa" ? compat.labelFa : compat.labelEn}
                    </span>
                  )}
                  <SlidersHorizontalIcon size={12} weight="bold" className="opacity-65 ms-0.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
