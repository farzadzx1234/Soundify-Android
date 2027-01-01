"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowCounterClockwiseIcon,
  CheckIcon,
  CircleNotchIcon,
  FadersIcon,
  MagnetIcon,
  PlayIcon,
  SlidersHorizontalIcon,
  SparkleIcon,
  StopIcon,
  WaveformIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { useOptionalPlayer } from "@/context/PlayerContext";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { formatDuration } from "@/lib/lrc";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import {
  analyzeTrackMixProfileAsync,
  applyPresetToTransition,
  createDefaultTransitionConfig,
  evaluateHarmonicCompatibility,
  evaluateTransitionCurveGains,
  getFallbackTrackMixProfile,
  getPlaylistTransition,
  MIX_TRANSITION_PRESETS,
  resetPlaylistTransition,
  savePlaylistTransition,
  snapTimeToNearestBeat,
  useTrackMixProfiles,
  type MixEffectType,
  type MixTransitionPreset,
  type MixVolumeCurve,
  type PlaylistTransitionConfig,
} from "@/lib/playlistMixTransitions";
import {
  MixTransitionPreviewController,
  type PreviewPlaybackState,
  type PreviewTickInfo,
} from "@/lib/mixTransitionPreviewer";
import { OptimizedTrackImage } from "./OptimizedTrackImage";
import type { Track } from "@/lib/types";

interface PlaylistMixEditorSheetProps {
  isOpen: boolean;
  playlistId: string;
  trackA: Track | null;
  trackB: Track | null;
  onClose: () => void;
}

type EditorTab = "presets" | "volume" | "eq" | "effects";

const WINDOW_SEC = 26; // Total visible timeline window in seconds

const VOLUME_CURVES: Array<{ id: MixVolumeCurve; labelFa: string; labelEn: string }> = [
  { id: "equal-power", labelFa: "هم‌توان", labelEn: "Equal Power" },
  { id: "linear", labelFa: "خطی", labelEn: "Linear" },
  { id: "smooth-s", labelFa: "منحنی S", labelEn: "Smooth S" },
  { id: "cut", labelFa: "کات سریع", labelEn: "Punch Cut" },
];

const EFFECT_OPTIONS: Array<{ id: MixEffectType; labelFa: string; labelEn: string }> = [
  { id: "none", labelFa: "بدون افکت", labelEn: "None" },
  { id: "lowpass-out", labelFa: "پایین‌گذر خروج", labelEn: "LP Out" },
  { id: "highpass-in", labelFa: "بالاگذر ورود", labelEn: "HP In" },
  { id: "filter-sweep", labelFa: "فیلتر سوییپ", labelEn: "Sweep" },
  { id: "echo-tail", labelFa: "اکو محو", labelEn: "Echo Tail" },
];

function MiniCurveSvg({
  curve,
  active,
}: {
  curve: MixVolumeCurve;
  active: boolean;
}) {
  const sampleCfg = {
    volumeCurve: curve,
    outCurveBalance: 0.55,
    inCurveBalance: 0.55,
    eq: { lowSwap: 0.5, bassSwapPoint: 0.5, midDip: 0.3, highBlend: 0 },
    effect: "none" as MixEffectType,
    effectIntensity: 0,
  };
  const ptsOut: string[] = [];
  const ptsIn: string[] = [];
  for (let i = 0; i <= 16; i++) {
    const p = i / 16;
    const g = evaluateTransitionCurveGains(sampleCfg, p);
    const x = 4 + p * 56;
    ptsOut.push(`${x.toFixed(1)},${(26 - g.outGain * 20).toFixed(1)}`);
    ptsIn.push(`${x.toFixed(1)},${(26 - g.inGain * 20).toFixed(1)}`);
  }
  return (
    <svg viewBox="0 0 64 30" className="w-full h-7" aria-hidden="true">
      <polyline
        fill="none"
        stroke={active ? "#34d399" : "rgba(52,211,153,0.65)"}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={ptsOut.join(" ")}
      />
      <polyline
        fill="none"
        stroke={active ? "#818cf8" : "rgba(129,140,248,0.65)"}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={ptsIn.join(" ")}
      />
    </svg>
  );
}

export function PlaylistMixEditorSheet({
  isOpen,
  playlistId,
  trackA,
  trackB,
  onClose,
}: PlaylistMixEditorSheetProps) {
  const { pickText, lang, t } = useI18n();
  const playerCtx = useOptionalPlayer();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCtrlRef = useRef<MixTransitionPreviewController | null>(null);

  const allProfiles = useTrackMixProfiles();
  const [activeTab, setActiveTab] = useState<EditorTab>("presets");
  const [config, setConfig] = useState<PlaylistTransitionConfig>(() =>
    trackA && trackB
      ? getPlaylistTransition(playlistId, trackA.id, trackB.id)
      : createDefaultTransitionConfig("", "", "auto"),
  );
  const [previewState, setPreviewState] = useState<PreviewPlaybackState>("idle");
  const [previewError, setPreviewError] = useState("");
  const [playheadProgress, setPlayheadProgress] = useState<number | null>(null);
  const [beatSnapFlash, setBeatSnapFlash] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [draggingLane, setDraggingLane] = useState<"A" | "B" | null>(null);

  const dragStateRef = useRef<{
    pointerId: number;
    lane: "A" | "B";
    startX: number;
    startOutPoint: number;
    startOverlap: number;
    startInPoint: number;
    rectWidth: number;
  } | null>(null);

  const profileA = useMemo(
    () => (trackA ? allProfiles[trackA.id] ?? getFallbackTrackMixProfile(trackA) : null),
    [allProfiles, trackA],
  );
  const profileB = useMemo(
    () => (trackB ? allProfiles[trackB.id] ?? getFallbackTrackMixProfile(trackB) : null),
    [allProfiles, trackB],
  );

  // Trigger background real-PCM analysis when opening sheet for a pair
  useEffect(() => {
    if (!isOpen || !trackA || !trackB) return;
    void analyzeTrackMixProfileAsync(trackA);
    void analyzeTrackMixProfileAsync(trackB);
  }, [isOpen, trackA, trackB]);

  // Feed live config changes directly to audition engine
  useEffect(() => {
    previewCtrlRef.current?.updateConfigLive(config);
  }, [config]);

  const stopPreview = useCallback(() => {
    previewCtrlRef.current?.stop();
    setPlayheadProgress(null);
  }, []);

  useEffect(() => {
    return () => {
      previewCtrlRef.current?.stop();
    };
  }, []);

  const handleCloseComplete = useCallback(() => {
    stopPreview();
    onClose();
  }, [onClose, stopPreview]);

  const { sheetRef, backdropRef, requestClose, dragHandlers } = useSmoothSheetMotion({
    isOpen,
    reportClosing: false,
    onDismissComplete: handleCloseComplete,
    dialogRef,
  });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          try {
            dialog.setAttribute("open", "true");
          } catch {}
        }
      }
    } else if (dialog.open) {
      try {
        dialog.close();
      } catch {}
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    return registerBackButtonHandler(() => {
      requestClose();
      return true;
    });
  }, [isOpen, requestClose]);

  const durationA = Math.max(
    18,
    profileA?.durationSec || trackA?.durationSec || 180,
  );
  const durationB = Math.max(
    18,
    profileB?.durationSec || trackB?.durationSec || 180,
  );
  const effectiveOutPoint = useMemo(() => {
    if (config.outPointSec >= 0) {
      return Math.max(6, Math.min(durationA - 1.5, config.outPointSec));
    }
    return Math.max(6, durationA - config.overlapSec);
  }, [config.outPointSec, config.overlapSec, durationA]);

  const compat = useMemo(() => {
    if (!profileA || !profileB) return null;
    return evaluateHarmonicCompatibility(profileA, profileB);
  }, [profileA, profileB]);

  // Draw crisp 60fps dual-waveform timeline with beat ticks & volume curves
  useEffect(() => {
    if (!isOpen) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const cssWidth = canvas.clientWidth || 340;
    const cssHeight = 168;
    if (canvas.width !== Math.round(cssWidth * dpr) || canvas.height !== Math.round(cssHeight * dpr)) {
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const padX = 12;
    const innerW = cssWidth - padX * 2;
    const pxPerSec = innerW / WINDOW_SEC;

    // Anchor Track A's overlap start nicely around 40% of the visible timeline
    const overlapStartX = padX + innerW * 0.36;
    const windowStartSecA = effectiveOutPoint - innerW * 0.36 / pxPerSec;
    const overlapEndX = Math.min(cssWidth - padX, overlapStartX + config.overlapSec * pxPerSec);
    const overlapW = Math.max(12, overlapEndX - overlapStartX);

    // Subtle background grid
    ctx.fillStyle = "rgba(255,255,255,0.035)";
    ctx.beginPath();
    ctx.roundRect(0, 0, cssWidth, cssHeight, 18);
    ctx.fill();

    // Vertical second ticks
    ctx.strokeStyle = "rgba(255,255,255,0.055)";
    ctx.lineWidth = 1;
    for (let s = 0; s <= WINDOW_SEC; s += 2) {
      const gx = padX + s * pxPerSec;
      ctx.beginPath();
      ctx.moveTo(gx, 10);
      ctx.lineTo(gx, cssHeight - 10);
      ctx.stroke();
    }

    // Center Overlap Highlight Region
    const overlapGrad = ctx.createLinearGradient(overlapStartX, 0, overlapEndX, 0);
    overlapGrad.addColorStop(0, "rgba(16,185,129,0.16)");
    overlapGrad.addColorStop(0.5, "rgba(99,102,241,0.18)");
    overlapGrad.addColorStop(1, "rgba(129,140,248,0.12)");
    ctx.fillStyle = overlapGrad;
    ctx.fillRect(overlapStartX, 6, overlapW, cssHeight - 12);

    ctx.strokeStyle = beatSnapFlash ? "rgba(52,211,153,0.95)" : "rgba(255,255,255,0.28)";
    ctx.lineWidth = beatSnapFlash ? 2 : 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(overlapStartX, 6);
    ctx.lineTo(overlapStartX, cssHeight - 6);
    ctx.moveTo(overlapEndX, 6);
    ctx.lineTo(overlapEndX, cssHeight - 6);
    ctx.stroke();
    ctx.setLineDash([]);

    // Lane A (Top) - Track A Outro waveform
    const laneACenterY = 48;
    const laneMaxAmp = 26;
    const outBars = profileA?.outroBars?.length ? profileA.outroBars : Array.from({ length: 64 }, (_, i) => 0.35 + 0.45 * Math.abs(Math.sin(i * 0.45)));
    const outroStartSec = profileA?.outroStartSec ?? Math.max(0, durationA - 28);
    const outroSpanSec = Math.max(8, durationA - outroStartSec);

    for (let i = 0; i < outBars.length; i++) {
      const barTimeA = outroStartSec + (i / outBars.length) * outroSpanSec;
      const bx = overlapStartX + (barTimeA - effectiveOutPoint) * pxPerSec;
      if (bx < padX || bx > cssWidth - padX) continue;
      const amp = Math.max(3, outBars[i] * laneMaxAmp);
      const inZone = bx >= overlapStartX && bx <= overlapEndX;
      ctx.fillStyle = inZone ? "rgba(52,211,153,0.92)" : "rgba(52,211,153,0.42)";
      ctx.beginPath();
      ctx.roundRect(bx - 1.4, laneACenterY - amp, 2.8, amp * 2, 1.5);
      ctx.fill();
    }

    // Track A beat markers
    const bpmA = profileA?.bpm || 120;
    const beatPeriodA = 60 / bpmA;
    ctx.fillStyle = "rgba(52,211,153,0.65)";
    const firstBeatA = Math.floor(windowStartSecA / beatPeriodA) * beatPeriodA;
    for (let tB = firstBeatA; tB <= windowStartSecA + WINDOW_SEC; tB += beatPeriodA) {
      const bx = overlapStartX + (tB - effectiveOutPoint) * pxPerSec;
      if (bx < padX || bx > cssWidth - padX || tB > durationA) continue;
      ctx.fillRect(bx - 0.6, 14, 1.2, 7);
    }

    // Lane B (Bottom) - Track B Intro waveform
    const laneBCenterY = 120;
    const inBars = profileB?.introBars?.length ? profileB.introBars : Array.from({ length: 64 }, (_, i) => 0.35 + 0.45 * Math.abs(Math.cos(i * 0.42)));
    const introSpanSec = Math.min(24, durationB);
    for (let i = 0; i < inBars.length; i++) {
      const barTimeB = (i / inBars.length) * introSpanSec;
      const bx = overlapStartX + (barTimeB - config.inPointSec) * pxPerSec;
      if (bx < padX || bx > cssWidth - padX) continue;
      const amp = Math.max(3, inBars[i] * laneMaxAmp);
      const inZone = bx >= overlapStartX && bx <= overlapEndX;
      ctx.fillStyle = inZone ? "rgba(129,140,248,0.95)" : "rgba(129,140,248,0.45)";
      ctx.beginPath();
      ctx.roundRect(bx - 1.4, laneBCenterY - amp, 2.8, amp * 2, 1.5);
      ctx.fill();
    }

    // Track B beat markers
    const bpmB = profileB?.bpm || 120;
    const beatPeriodB = 60 / bpmB;
    ctx.fillStyle = "rgba(165,180,252,0.7)";
    for (let tB = 0; tB <= introSpanSec + 6; tB += beatPeriodB) {
      const bx = overlapStartX + (tB - config.inPointSec) * pxPerSec;
      if (bx < padX || bx > cssWidth - padX) continue;
      ctx.fillRect(bx - 0.6, cssHeight - 21, 1.2, 7);
    }

    // Live Volume Curve Overlays across Overlap Zone
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = "#6ee7b7";
    ctx.beginPath();
    for (let i = 0; i <= 28; i++) {
      const p = i / 28;
      const g = evaluateTransitionCurveGains(config, p);
      const cx = overlapStartX + p * overlapW;
      const cy = laneACenterY + laneMaxAmp - g.outGain * (laneMaxAmp * 1.9);
      if (i === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    }
    ctx.stroke();

    ctx.strokeStyle = "#a5b4fc";
    ctx.beginPath();
    for (let i = 0; i <= 28; i++) {
      const p = i / 28;
      const g = evaluateTransitionCurveGains(config, p);
      const cx = overlapStartX + p * overlapW;
      const cy = laneBCenterY + laneMaxAmp - g.inGain * (laneMaxAmp * 1.9);
      if (i === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    }
    ctx.stroke();

    // Bass Swap vertical marker inside overlap zone
    if (config.eq.lowSwap > 0.08) {
      const swapX = overlapStartX + config.eq.bassSwapPoint * overlapW;
      ctx.strokeStyle = "rgba(251,191,36,0.85)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(swapX, laneACenterY + laneMaxAmp + 4);
      ctx.lineTo(swapX, laneBCenterY - laneMaxAmp - 4);
      ctx.stroke();
    }

    // Overlap duration badge centered on lane divider
    ctx.font = "700 10.5px ui-monospace, SFMono-Regular, monospace";
    const badgeLabel = `${config.overlapSec.toFixed(1)}s`;
    const badgeW = ctx.measureText(badgeLabel).width + 14;
    const badgeX = overlapStartX + overlapW / 2 - badgeW / 2;
    const badgeY = cssHeight / 2 - 10;
    ctx.fillStyle = "rgba(15,23,42,0.9)";
    ctx.beginPath();
    ctx.roundRect(badgeX, badgeY, badgeW, 20, 10);
    ctx.fill();
    ctx.strokeStyle = draggingLane ? "rgba(52,211,153,0.9)" : "rgba(255,255,255,0.22)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(badgeLabel, badgeX + badgeW / 2, badgeY + 10.5);

    // Subtle horizontal lane labels with dark backing pills so beat ticks never overlap text
    ctx.font = "700 9.5px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const drawLaneLabel = (text: string, x: number, y: number, color: string) => {
      const w = ctx.measureText(text).width + 10;
      ctx.fillStyle = "rgba(10,12,20,0.88)";
      ctx.beginPath();
      ctx.roundRect(x - 4, y - 7.5, w, 15, 6);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.fillText(text, x + 1, y + 0.5);
    };
    drawLaneLabel("OUT • A", 12, 13, "rgba(110,231,183,0.9)");
    drawLaneLabel("IN • B", 12, cssHeight - 13, "rgba(165,180,252,0.9)");

    // Live audition playhead
    if (playheadProgress !== null) {
      const px = overlapStartX + playheadProgress * overlapW;
      if (px >= 4 && px <= cssWidth - 4) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, 4);
        ctx.lineTo(px, cssHeight - 4);
        ctx.stroke();
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(px, 8, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, [isOpen, config, profileA, profileB, effectiveOutPoint, durationA, durationB, playheadProgress, beatSnapFlash, draggingLane]);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragStateRef.current) return; // Multi-touch protection
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const localY = e.clientY - rect.top;
    const lane: "A" | "B" = localY < rect.height / 2 ? "A" : "B";
    dragStateRef.current = {
      pointerId: e.pointerId,
      lane,
      startX: e.clientX,
      startOutPoint: effectiveOutPoint,
      startOverlap: config.overlapSec,
      startInPoint: config.inPointSec,
      rectWidth: Math.max(120, rect.width - 24),
    };
    setDraggingLane(lane);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    void triggerHapticFeedback("selection");
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const deltaSec = (dx / drag.rectWidth) * WINDOW_SEC;

    if (drag.lane === "A") {
      const rawOut = Math.max(6, Math.min(durationA - 1.5, drag.startOutPoint + deltaSec));
      const snapRes = config.beatSnap
        ? snapTimeToNearestBeat(rawOut, profileA?.outroBeatsSec || [], 60 / (profileA?.bpm || 120), 0.22)
        : { timeSec: rawOut, snapped: false };
      if (snapRes.snapped) {
        setBeatSnapFlash(true);
      } else {
        setBeatSnapFlash(false);
      }
      setConfig((prev) => ({
        ...prev,
        outPointSec: Number(snapRes.timeSec.toFixed(2)),
        updatedAt: Date.now(),
      }));
    } else {
      // Dragging Track B left extends overlap (pulls B further over A); dragging right shortens overlap
      const rawOverlap = Math.max(1.5, Math.min(16.0, drag.startOverlap - deltaSec));
      const rawIn = Math.max(0, Math.min(20, drag.startInPoint - deltaSec * 0.25));
      const snapRes = config.beatSnap
        ? snapTimeToNearestBeat(rawOverlap, [], 60 / (profileB?.bpm || 120), 0.14)
        : { timeSec: rawOverlap, snapped: false };
      setBeatSnapFlash(snapRes.snapped);
      setConfig((prev) => ({
        ...prev,
        overlapSec: Number(Math.max(1.5, Math.min(16.0, snapRes.timeSec)).toFixed(2)),
        inPointSec: Number(rawIn.toFixed(2)),
        updatedAt: Date.now(),
      }));
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    setDraggingLane(null);
    setBeatSnapFlash(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  const handleTogglePreview = () => {
    if (!trackA || !trackB) return;
    if (previewState === "playing" || previewState === "loading") {
      stopPreview();
      return;
    }
    if (playerCtx?.isPlaying) {
      playerCtx.togglePlay();
    }
    setPreviewError("");
    if (!previewCtrlRef.current) {
      previewCtrlRef.current = new MixTransitionPreviewController();
    }
    void triggerHapticFeedback("tap");
    void previewCtrlRef.current.start(
      trackA,
      trackB,
      { ...config, outPointSec: effectiveOutPoint },
      (info: PreviewTickInfo) => {
        setPlayheadProgress(info.progressInOverlap);
      },
      (st, err) => {
        setPreviewState(st);
        if (st === "idle") {
          setPlayheadProgress(null);
        }
        if (st === "error") {
          setPreviewError(
            err === "stream_unavailable"
              ? pickText(
                  "Direct preview needs downloaded or cached tracks — settings still apply during playback!",
                  "پیش‌نمایش مستقیم برای ترک‌های دانلودشده یا کش‌شده در دسترس است؛ تنظیمات در پخش اصلی اعمال می‌شود.",
                )
              : pickText("Could not start preview audio.", "شروع پیش‌نمایش صوتی ممکن نشد."),
          );
        }
      },
    );
  };

  const handleSave = () => {
    if (!trackA || !trackB) return;
    savePlaylistTransition(playlistId, {
      ...config,
      fromTrackId: trackA.id,
      toTrackId: trackB.id,
      updatedAt: Date.now(),
    });
    void triggerHapticFeedback("tap");
    setSavedFlash(true);
    window.setTimeout(() => {
      setSavedFlash(false);
      requestClose();
    }, 320);
  };

  const handleReset = () => {
    if (!trackA || !trackB) return;
    resetPlaylistTransition(playlistId, trackA.id, trackB.id);
    setConfig(createDefaultTransitionConfig(trackA.id, trackB.id, "auto"));
    void triggerHapticFeedback("selection");
  };

  const handleSelectPreset = (presetId: MixTransitionPreset) => {
    void triggerHapticFeedback("selection");
    setConfig((prev) => applyPresetToTransition(prev, presetId, true));
  };

  if (!isOpen || !trackA || !trackB) return null;

  const compatStyle =
    compat?.tier === "perfect"
      ? "bg-emerald-500/18 text-emerald-300 border-emerald-400/35"
      : compat?.tier === "good"
        ? "bg-sky-500/18 text-sky-300 border-sky-400/35"
        : compat?.tier === "fair"
          ? "bg-amber-500/18 text-amber-300 border-amber-400/35"
          : "bg-white/10 text-zinc-300 border-white/15";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="mix-editor-title"
      data-custom-backdrop="true"
      className="sf-picker-dialog"
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
    >
      <div
        ref={backdropRef}
        data-sheet-backdrop="true"
        onClick={() => requestClose()}
        aria-hidden="true"
        className="sf-lg-sheet-backdrop fixed inset-0 bg-black/72"
      />

      <div
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        className="sf-picker-sheet sf-lg-sheet-surface relative overflow-hidden z-10 w-full max-w-xl bg-[#0e1018]/97 text-white rounded-t-[32px] sm:rounded-[28px] p-3.5 sm:p-5 pb-[max(1.25rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+0.9rem))] shadow-[0_24px_70px_rgba(0,0,0,0.65)] border-t border-x sm:border border-white/[0.12] flex flex-col gap-3 max-h-[88dvh]"
      >
        {/* Drag Handle + Header */}
        <div {...dragHandlers} className="touch-none select-none shrink-0 space-y-2.5">
          <div className="w-10 h-1 rounded-full bg-white/25 mx-auto -mt-0.5 sm:hidden" />

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-emerald-500/25 to-indigo-500/30 border border-white/15 flex items-center justify-center shrink-0">
                <WaveformIcon size={18} weight="bold" className="text-emerald-300" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2 id="mix-editor-title" className="text-sm sm:text-base font-extrabold truncate">
                  {pickText("Mix Transition Editor", "ویرایشگر میکس و اتصال")}
                </h2>
                <p className="text-[11px] text-zinc-400 truncate">
                  {pickText("Drag waveforms to align beats & shape the blend", "موج صداها را بکشید تا سر ضرب روی هم قرار بگیرند")}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleReset}
                aria-label={pickText("Reset transition", "بازنشانی اتصال")}
                title={pickText("Reset transition", "بازنشانی اتصال")}
                className="sf-press h-10 w-10 min-h-[40px] min-w-[40px] rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-zinc-300 flex items-center justify-center cursor-pointer"
              >
                <ArrowCounterClockwiseIcon size={16} weight="bold" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => requestClose()}
                aria-label={t("close")}
                className="sf-press h-10 w-10 min-h-[40px] min-w-[40px] rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-zinc-300 flex items-center justify-center cursor-pointer"
              >
                <XIcon size={17} weight="bold" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="overflow-y-auto overscroll-contain space-y-3.5 pe-0.5 flex-1 min-h-0">
          {/* Track A -> Compatibility -> Track B Strip */}
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-2xl bg-white/[0.04] border border-white/[0.08] p-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <div className="h-10 w-10 rounded-lg overflow-hidden shrink-0 ring-1 ring-emerald-400/40">
                <OptimizedTrackImage
                  src={trackA.coverUrl}
                  alt={pickText(trackA.title, trackA.titleFa)}
                  accentColor={trackA.accentColor}
                  trackId={trackA.id}
                  audioUri={trackA.audioUrl}
                  size="thumb"
                />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold truncate">{pickText(trackA.title, trackA.titleFa)}</p>
                <p className="text-[10.5px] font-mono text-emerald-300 tabular-nums truncate" dir="ltr">
                  {profileA ? `${profileA.bpm} BPM • ${profileA.camelotCode} (${profileA.musicalKey})` : "..."}
                </p>
              </div>
            </div>

            <div className={`px-2 py-1 rounded-full border text-[10px] font-bold text-center whitespace-nowrap ${compatStyle}`}>
              {compat ? (lang === "fa" ? compat.labelFa : compat.labelEn) : "—"}
              {compat && (
                <span className="block font-mono text-[9px] opacity-80 tabular-nums" dir="ltr">
                  Δ{compat.bpmDelta}
                </span>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 min-w-0 text-end">
              <div className="min-w-0">
                <p className="text-xs font-bold truncate">{pickText(trackB.title, trackB.titleFa)}</p>
                <p className="text-[10.5px] font-mono text-indigo-300 tabular-nums truncate" dir="ltr">
                  {profileB ? `${profileB.bpm} BPM • ${profileB.camelotCode} (${profileB.musicalKey})` : "..."}
                </p>
              </div>
              <div className="h-10 w-10 rounded-lg overflow-hidden shrink-0 ring-1 ring-indigo-400/40">
                <OptimizedTrackImage
                  src={trackB.coverUrl}
                  alt={pickText(trackB.title, trackB.titleFa)}
                  accentColor={trackB.accentColor}
                  trackId={trackB.id}
                  audioUri={trackB.audioUrl}
                  size="thumb"
                />
              </div>
            </div>
          </div>

          {/* Interactive Dual-Waveform Canvas Stage */}
          <div className="space-y-2">
            <div className="relative rounded-[18px] border border-white/[0.1] bg-black/40 p-1 overflow-hidden">
              <canvas
                ref={canvasRef}
                dir="ltr"
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                onPointerCancel={handleCanvasPointerUp}
                className="block w-full h-[168px] touch-none select-none cursor-ew-resize rounded-[14px]"
              />
            </div>

            {/* Timing Readout & Beat-Snap / Tempo-Sync Toggles */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    void triggerHapticFeedback("selection");
                    setConfig((prev) => ({ ...prev, beatSnap: !prev.beatSnap }));
                  }}
                  className={`sf-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full border text-[11px] font-bold cursor-pointer transition-colors ${
                    config.beatSnap
                      ? "bg-emerald-500/20 border-emerald-400/45 text-emerald-200"
                      : "bg-white/[0.06] border-white/[0.1] text-zinc-400"
                  }`}
                >
                  <MagnetIcon size={13} weight="bold" aria-hidden="true" />
                  <span>{pickText("Beat Snap", "چسبیدن به ضرب")}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    void triggerHapticFeedback("selection");
                    setConfig((prev) => ({ ...prev, tempoSync: !prev.tempoSync }));
                  }}
                  className={`sf-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full border text-[11px] font-bold cursor-pointer transition-colors ${
                    config.tempoSync
                      ? "bg-indigo-500/20 border-indigo-400/45 text-indigo-200"
                      : "bg-white/[0.06] border-white/[0.1] text-zinc-400"
                  }`}
                >
                  <SparkleIcon size={13} weight="bold" aria-hidden="true" />
                  <span>{pickText("Tempo Lock", "قفل تمپو")}</span>
                </button>
              </div>

              <div className="font-mono text-[10.5px] text-zinc-300 tabular-nums flex items-center gap-2" dir="ltr">
                <span>OUT {formatDuration(effectiveOutPoint)}</span>
                <span className="opacity-40">•</span>
                <span className="text-emerald-300">{config.overlapSec.toFixed(1)}s</span>
                <span className="opacity-40">•</span>
                <span>IN {formatDuration(config.inPointSec)}</span>
              </div>
            </div>
          </div>

          {/* 4-Tab Switcher (Presets / Volume / EQ / Effects) */}
          <div className="grid grid-cols-4 gap-1 rounded-2xl bg-white/[0.06] p-1 border border-white/[0.08]">
            {(
              [
                { id: "presets", fa: "پریست", en: "Presets", icon: SparkleIcon },
                { id: "volume", fa: "ولوم", en: "Volume", icon: SlidersHorizontalIcon },
                { id: "eq", fa: "اکولایزر", en: "EQ", icon: FadersIcon },
                { id: "effects", fa: "افکت", en: "Effects", icon: WaveformIcon },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    void triggerHapticFeedback("selection");
                    setActiveTab(item.id);
                  }}
                  className={`sf-press h-9 rounded-xl text-[11.5px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    active ? "bg-white text-slate-950 shadow-sm" : "text-zinc-300 hover:text-white"
                  }`}
                >
                  <Icon size={14} weight="bold" aria-hidden="true" />
                  <span>{lang === "fa" ? item.fa : item.en}</span>
                </button>
              );
            })}
          </div>

          {/* Tab Panel Content */}
          {activeTab === "presets" && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {MIX_TRANSITION_PRESETS.map((preset) => {
                const active = config.preset === preset.id;
                const spanFullMobile = preset.id === "auto" ? "col-span-2 sm:col-span-1" : "";
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectPreset(preset.id)}
                    className={`sf-press text-start rounded-2xl p-2.5 border transition-colors cursor-pointer space-y-1.5 ${spanFullMobile} ${
                      active
                        ? "bg-emerald-500/18 border-emerald-400/55 text-white"
                        : "bg-white/[0.04] border-white/[0.08] text-zinc-200 hover:bg-white/[0.08]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-extrabold truncate">
                        {lang === "fa" ? preset.labelFa : preset.labelEn}
                      </span>
                      <span className="text-[10px] font-mono opacity-75 tabular-nums" dir="ltr">
                        {preset.defaults.overlapSec}s
                      </span>
                    </div>
                    <MiniCurveSvg curve={preset.defaults.volumeCurve} active={active} />
                    <p className="text-[10px] text-zinc-400 truncate">
                      {lang === "fa" ? preset.descFa : preset.descEn}
                    </p>
                  </button>
                );
              })}
            </div>
          )}

          {activeTab === "volume" && (
            <div className="space-y-3 rounded-2xl bg-white/[0.04] border border-white/[0.08] p-3.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span>{pickText("Overlap Duration", "مدت همپوشانی")}</span>
                  <span className="font-mono text-emerald-300 tabular-nums" dir="ltr">
                    {config.overlapSec.toFixed(1)}s
                  </span>
                </div>
                <input
                  type="range"
                  min={1.5}
                  max={16}
                  step={0.5}
                  value={config.overlapSec}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      overlapSec: Number(e.target.value),
                      updatedAt: Date.now(),
                    }))
                  }
                  className="w-full accent-emerald-400"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {VOLUME_CURVES.map((vc) => {
                  const active = config.volumeCurve === vc.id;
                  return (
                    <button
                      key={vc.id}
                      type="button"
                      onClick={() => {
                        void triggerHapticFeedback("selection");
                        setConfig((prev) => ({
                          ...prev,
                          volumeCurve: vc.id,
                          updatedAt: Date.now(),
                        }));
                      }}
                      className={`sf-press rounded-xl p-2 border cursor-pointer space-y-1 ${
                        active
                          ? "bg-indigo-500/22 border-indigo-400/55 text-white"
                          : "bg-white/[0.04] border-white/[0.08] text-zinc-300"
                      }`}
                    >
                      <MiniCurveSvg curve={vc.id} active={active} />
                      <span className="block text-[10.5px] font-bold text-center">
                        {lang === "fa" ? vc.labelFa : vc.labelEn}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <label className="space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span className="text-emerald-300 font-bold">{pickText("Track A Out Hold", "نگه‌داشتن خروجی A")}</span>
                    <span className="font-mono opacity-75">{Math.round(config.outCurveBalance * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={1}
                    step={0.05}
                    value={config.outCurveBalance}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, outCurveBalance: Number(e.target.value) }))
                    }
                    className="w-full accent-emerald-400"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span className="text-indigo-300 font-bold">{pickText("Track B Entry", "قدرت ورود B")}</span>
                    <span className="font-mono opacity-75">{Math.round(config.inCurveBalance * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={1}
                    step={0.05}
                    value={config.inCurveBalance}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, inCurveBalance: Number(e.target.value) }))
                    }
                    className="w-full accent-indigo-400"
                  />
                </label>
              </div>
            </div>
          )}

          {activeTab === "eq" && (
            <div className="space-y-3 rounded-2xl bg-white/[0.04] border border-white/[0.08] p-3.5">
              <label className="block space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="font-bold">{pickText("Bass Swap (Low 140Hz)", "جابه‌جایی بیس (۱۴۰ هرتز)")}</span>
                  <span className="font-mono text-amber-300 tabular-nums" dir="ltr">
                    -{Math.round(config.eq.lowSwap * 24)} dB
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={config.eq.lowSwap}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      eq: { ...prev.eq, lowSwap: Number(e.target.value) },
                    }))
                  }
                  className="w-full accent-amber-400"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="font-bold">{pickText("Bass Swap Point", "نقطه سوییچ بیس")}</span>
                  <span className="font-mono text-amber-300 tabular-nums" dir="ltr">
                    {Math.round(config.eq.bassSwapPoint * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={0.8}
                  step={0.05}
                  value={config.eq.bassSwapPoint}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      eq: { ...prev.eq, bassSwapPoint: Number(e.target.value) },
                    }))
                  }
                  className="w-full accent-amber-400"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="font-bold">{pickText("Mid Vocal Carve (1.1kHz)", "خلوت‌کردن میدرنج و وکال")}</span>
                  <span className="font-mono text-sky-300 tabular-nums" dir="ltr">
                    -{(config.eq.midDip * 9).toFixed(1)} dB
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={config.eq.midDip}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      eq: { ...prev.eq, midDip: Number(e.target.value) },
                    }))
                  }
                  className="w-full accent-sky-400"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="font-bold">{pickText("Treble Blend (High 3.2kHz)", "ترکیب تریبل و شفافیت")}</span>
                  <span className="font-mono text-indigo-300 tabular-nums" dir="ltr">
                    {config.eq.highBlend >= 0 ? "+" : ""}
                    {(config.eq.highBlend * 4).toFixed(1)} dB
                  </span>
                </div>
                <input
                  type="range"
                  min={-0.5}
                  max={1}
                  step={0.05}
                  value={config.eq.highBlend}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      eq: { ...prev.eq, highBlend: Number(e.target.value) },
                    }))
                  }
                  className="w-full accent-indigo-400"
                />
              </label>
            </div>
          )}

          {activeTab === "effects" && (
            <div className="space-y-3 rounded-2xl bg-white/[0.04] border border-white/[0.08] p-3.5">
              <div className="flex flex-wrap gap-2">
                {EFFECT_OPTIONS.map((fx) => {
                  const active = config.effect === fx.id;
                  return (
                    <button
                      key={fx.id}
                      type="button"
                      onClick={() => {
                        void triggerHapticFeedback("selection");
                        setConfig((prev) => ({
                          ...prev,
                          effect: fx.id,
                          effectIntensity:
                            fx.id === "none" ? 0 : prev.effectIntensity > 0.1 ? prev.effectIntensity : 0.7,
                        }));
                      }}
                      className={`sf-press px-3 py-2 rounded-full border text-xs font-bold cursor-pointer transition-colors ${
                        active
                          ? "bg-white text-slate-950 border-white"
                          : "bg-white/[0.06] border-white/[0.1] text-zinc-200 hover:bg-white/[0.12]"
                      }`}
                    >
                      {lang === "fa" ? fx.labelFa : fx.labelEn}
                    </button>
                  );
                })}
              </div>

              <label className="block space-y-1 text-xs pt-1">
                <div className="flex justify-between">
                  <span className="font-bold">{pickText("Effect Intensity", "شدت افکت")}</span>
                  <span className="font-mono text-emerald-300 tabular-nums" dir="ltr">
                    {Math.round(config.effectIntensity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  disabled={config.effect === "none"}
                  value={config.effectIntensity}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      effectIntensity: Number(e.target.value),
                    }))
                  }
                  className="w-full accent-emerald-400 disabled:opacity-40"
                />
              </label>
            </div>
          )}

          {previewError && (
            <p className="text-[11px] text-amber-300 bg-amber-500/12 border border-amber-400/25 rounded-xl px-3 py-2">
              {previewError}
            </p>
          )}
        </div>

        {/* Bottom Sticky Action Row */}
        <div className="flex items-center gap-2.5 pt-1 shrink-0">
          <button
            type="button"
            onClick={handleTogglePreview}
            className="sf-press flex-1 h-11 rounded-full bg-white/[0.1] hover:bg-white/[0.16] border border-white/[0.16] text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            {previewState === "loading" ? (
              <CircleNotchIcon size={17} className="animate-spin" aria-hidden="true" />
            ) : previewState === "playing" ? (
              <StopIcon size={17} weight="fill" aria-hidden="true" />
            ) : (
              <PlayIcon size={17} weight="fill" aria-hidden="true" />
            )}
            <span>
              {previewState === "playing"
                ? pickText("Stop Preview", "توقف پیش‌نمایش")
                : pickText("Preview Mix", "پیش‌نمایش میکس")}
            </span>
          </button>

          <button
            type="button"
            onClick={handleSave}
            className="sf-press flex-1 h-11 rounded-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs sm:text-sm inline-flex items-center justify-center gap-2 cursor-pointer shadow-[0_8px_24px_rgba(16,185,129,0.3)]"
          >
            <CheckIcon size={17} weight="bold" aria-hidden="true" />
            <span>
              {savedFlash
                ? pickText("Saved!", "ذخیره شد!")
                : pickText("Save Transition", "ذخیره اتصال")}
            </span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
