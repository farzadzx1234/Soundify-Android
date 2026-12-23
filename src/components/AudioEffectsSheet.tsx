"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowCounterClockwiseIcon,
  FadersIcon,
  WaveformIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import {
  AUDIO_EFFECTS_OPEN_EVENT,
  DEFAULT_AUDIO_EFFECTS,
  EQ_LABELS,
  EQ_PRESETS,
  getSavedAudioEffectsSettings,
  matchPresetId,
  saveAndApplyAudioEffectsSettings,
  subscribeAudioEffects,
  syncSavedAudioEffectsToNative,
  type AudioEffectsSettings,
  type EqPresetDefinition,
} from "@/lib/audioEffects";
import { Button, Slider, Switch } from "./GlassControls";

function EqCurvePreview({
  bandsDb,
  enabled,
}: {
  bandsDb: [number, number, number, number, number];
  enabled: boolean;
}) {
  const pathD = useMemo(() => {
    const width = 300;
    const height = 76;
    const midY = height / 2;
    const pts = bandsDb.map((db, idx) => {
      const x = 18 + (idx * (width - 36)) / 4;
      const y = midY - (db / 12) * 28;
      return { x, y };
    });
    if (pts.length === 0) return "";
    let d = `M ${pts[0].x} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const cx = (p0.x + p1.x) / 2;
      d += ` C ${cx.toFixed(1)} ${p0.y.toFixed(1)}, ${cx.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
    }
    return d;
  }, [bandsDb]);

  return (
    <div className="relative w-full h-[76px] rounded-2xl bg-black/[0.04] dark:bg-white/[0.045] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden">
      <svg
        viewBox="0 0 300 76"
        preserveAspectRatio="none"
        className="w-full h-full"
        aria-hidden="true"
      >
        <line
          x1="12"
          y1="38"
          x2="288"
          y2="38"
          stroke="currentColor"
          strokeOpacity="0.14"
          strokeDasharray="4 4"
        />
        <path
          d={pathD}
          fill="none"
          stroke={enabled ? "var(--sf-accent)" : "currentColor"}
          strokeOpacity={enabled ? 0.95 : 0.35}
          strokeWidth={2.6}
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}

export function AudioEffectsSheet() {
  const { lang, dir } = useI18n();
  const isFa = lang === "fa";

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<AudioEffectsSettings>(() => ({
    ...DEFAULT_AUDIO_EFFECTS,
    bandsDb: [...DEFAULT_AUDIO_EFFECTS.bandsDb],
  }));

  useEffect(() => {
    void syncSavedAudioEffectsToNative().then((resolved) => {
      setSettings(resolved);
    });

    const unsub = subscribeAudioEffects((next) => {
      setSettings(next);
    });
    const onOpen = () => {
      setSettings(getSavedAudioEffectsSettings());
      setOpen(true);
    };
    window.addEventListener(AUDIO_EFFECTS_OPEN_EVENT, onOpen);
    return () => {
      unsub();
      window.removeEventListener(AUDIO_EFFECTS_OPEN_EVENT, onOpen);
    };
  }, []);

  const handleCloseComplete = useCallback(() => {
    setOpen(false);
  }, []);

  const {
    sheetRef,
    backdropRef,
    requestClose,
    dragHandlers,
  } = useSmoothSheetMotion({
    isOpen: open,
    onDismissComplete: handleCloseComplete,
    dialogRef,
  });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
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
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return registerBackButtonHandler(() => {
      requestClose();
      return true;
    });
  }, [open, requestClose]);

  const applyUpdate = useCallback((next: AudioEffectsSettings) => {
    setSettings(next);
    void saveAndApplyAudioEffectsSettings(next);
  }, []);

  const handleToggleEq = useCallback(
    (checked: boolean) => {
      void triggerHapticFeedback("modeToggle");
      applyUpdate({
        ...settings,
        eqEnabled: checked,
      });
    },
    [applyUpdate, settings],
  );

  const handleToggleLoudness = useCallback(
    (checked: boolean) => {
      void triggerHapticFeedback("modeToggle");
      applyUpdate({
        ...settings,
        loudnessNormEnabled: checked,
      });
    },
    [applyUpdate, settings],
  );

  const handleSelectPreset = useCallback(
    (preset: EqPresetDefinition) => {
      void triggerHapticFeedback("selection");
      applyUpdate({
        ...settings,
        eqEnabled: preset.id === "flat" ? settings.eqEnabled : true,
        presetId: preset.id,
        bandsDb: [...preset.bandsDb],
      });
    },
    [applyUpdate, settings],
  );

  const handleBandChange = useCallback(
    (idx: number, val: number) => {
      const nextBands = [...settings.bandsDb] as [number, number, number, number, number];
      nextBands[idx] = val;
      applyUpdate({
        ...settings,
        eqEnabled: true,
        presetId: matchPresetId(nextBands),
        bandsDb: nextBands,
      });
    },
    [applyUpdate, settings],
  );

  const handleReset = useCallback(() => {
    void triggerHapticFeedback("tap");
    applyUpdate({
      ...settings,
      eqEnabled: false,
      presetId: "flat",
      bandsDb: [0, 0, 0, 0, 0],
    });
  }, [applyUpdate, settings]);

  return (
    <dialog
      ref={dialogRef}
      dir={dir}
      data-custom-backdrop="true"
      className="sf-picker-dialog"
      aria-label={isFa ? "اکولایزر و تنظیم صدا" : "Equalizer & Loudness"}
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
    >
      {open && (
        <div
          ref={backdropRef}
          data-sheet-backdrop="true"
          onClick={() => requestClose()}
          aria-hidden="true"
          className="sf-lg-sheet-backdrop fixed inset-0 bg-black/64"
        />
      )}
      {open && (
        <div
          ref={sheetRef}
          className="sf-picker-sheet sf-lg-sheet-surface relative z-10 w-full max-w-[460px] max-h-[84dvh] flex flex-col overflow-hidden rounded-t-[32px] sm:rounded-[28px] bg-[#f8f9fc] dark:bg-[#12141c] backdrop-blur-3xl border border-black/[0.08] dark:border-white/[0.14] shadow-[0_24px_70px_rgba(0,0,0,0.48)] text-[var(--sf-text)]"
          onClick={(e) => e.stopPropagation()}
        >
        <div {...dragHandlers} className="shrink-0 px-5 pt-3.5 pb-2 touch-none select-none">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-black/18 dark:bg-white/25 sm:hidden" />

        <div className="flex items-center justify-between gap-3 mb-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="h-10 w-10 rounded-2xl bg-[var(--sf-accent)]/15 text-[var(--sf-accent)] flex items-center justify-center shrink-0">
              <FadersIcon size={20} weight="duotone" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[17px] font-bold tracking-tight truncate">
                {isFa ? "اکولایزر و تنظیم صدا" : "Equalizer & Loudness"}
              </h2>
              <p className="text-[11.5px] text-[var(--sf-muted)] truncate">
                {isFa
                  ? "پردازش DSP داخلی ۵ بانده + یکسان‌ساز هوشمند صدا"
                  : "Native 5-Band DSP Equalizer & Smart Loudness"}
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            icon={<XIcon size={18} weight="bold" />}
            onClick={() => requestClose()}
            aria-label={isFa ? "بستن" : "Close"}
          />
        </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden px-5 pb-[max(3.25rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+2.1rem))]">

        {/* Loudness Normalization Card */}
        <div className="rounded-2xl bg-black/[0.035] dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.08] p-3.5 mb-3 flex items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <WaveformIcon
              size={20}
              weight="duotone"
              className="text-emerald-500 shrink-0 mt-0.5"
            />
            <div className="min-w-0">
              <div className="text-[14px] font-semibold">
                {isFa ? "یکسان‌سازی بلندی صدا" : "Loudness Normalization"}
              </div>
              <p className="text-[11.5px] text-[var(--sf-muted)] leading-snug mt-0.5">
                {isFa
                  ? "متعادل‌سازی ولوم ترک‌های کم‌صدا و پرصدا بدون افت کیفیت یا دیستورشن"
                  : "Smoothly balances track volume differences with soft-knee limiting."}
              </p>
            </div>
          </div>
          <Switch
            aria-label={isFa ? "یکسان‌سازی بلندی صدا" : "Loudness Normalization"}
            checked={settings.loudnessNormEnabled}
            onCheckedChange={handleToggleLoudness}
          />
        </div>

        {/* Equalizer Section */}
        <div className="rounded-2xl bg-black/[0.035] dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.08] p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[14px] font-semibold">
                {isFa ? "اکولایزر ۵ بانده" : "5-Band Equalizer"}
              </div>
              <div className="text-[11px] text-[var(--sf-muted)]">
                {settings.eqEnabled
                  ? isFa
                    ? `حالت فعال: ${
                        settings.presetId === "custom"
                          ? "سفارشی"
                          : EQ_PRESETS.find((p) => p.id === settings.presetId)?.labelFa ?? "فعال"
                      }`
                    : `Active: ${
                        settings.presetId === "custom"
                          ? "Custom"
                          : EQ_PRESETS.find((p) => p.id === settings.presetId)?.labelEn ?? "Active"
                      }`
                  : isFa
                    ? "خاموش (صدای اصلی ترک)"
                    : "Bypassed (Original Mix)"}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleReset}
                className="min-h-[36px] px-2.5 rounded-full text-[11.5px] font-semibold inline-flex items-center gap-1 bg-black/[0.06] dark:bg-white/[0.08] hover:bg-black/[0.1] dark:hover:bg-white/[0.14] text-[var(--sf-text)] transition-colors cursor-pointer"
                title={isFa ? "بازگشت به حالت استاندارد" : "Reset EQ"}
              >
                <ArrowCounterClockwiseIcon size={13} weight="bold" />
                <span>{isFa ? "ریست" : "Reset"}</span>
              </button>
              <Switch
                aria-label={isFa ? "فعال‌سازی اکولایزر" : "Enable Equalizer"}
                checked={settings.eqEnabled}
                onCheckedChange={handleToggleEq}
              />
            </div>
          </div>

          <EqCurvePreview bandsDb={settings.bandsDb} enabled={settings.eqEnabled} />

          {/* Presets Horizontal Strip */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
            {EQ_PRESETS.map((preset) => {
              const active = settings.presetId === preset.id && (settings.eqEnabled || preset.id === "flat");
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset)}
                  className={`shrink-0 min-h-[38px] px-3 rounded-full text-[12px] font-semibold transition-all cursor-pointer border ${
                    active
                      ? "bg-indigo-600 text-white dark:bg-white dark:text-slate-950 border-transparent shadow-sm"
                      : "bg-black/[0.05] dark:bg-white/[0.07] border-black/[0.05] dark:border-white/[0.09] text-[var(--sf-text)] hover:bg-black/[0.09] dark:hover:bg-white/[0.12]"
                  }`}
                >
                  {isFa ? preset.labelFa : preset.labelEn}
                </button>
              );
            })}
          </div>

          {/* 5 Band Sliders */}
          <div className="space-y-3 pt-1">
            {EQ_LABELS.map((band, idx) => {
              const val = settings.bandsDb[idx] ?? 0;
              const formatted = `${val > 0 ? "+" : ""}${val.toFixed(1)} dB`;
              return (
                <div key={band.hz} className="space-y-1">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-[var(--sf-text)]">
                      {isFa ? band.labelFa : band.labelEn}{" "}
                      <span className="text-[var(--sf-muted)] font-normal text-[11px]">
                        ({band.short})
                      </span>
                    </span>
                    <span
                      dir="ltr"
                      className={`font-mono text-[11.5px] font-semibold ${
                        val > 0
                          ? "text-emerald-600 dark:text-emerald-400"
                          : val < 0
                            ? "text-amber-600 dark:text-amber-400"
                            : "text-[var(--sf-muted)]"
                      }`}
                    >
                      {formatted}
                    </span>
                  </div>
                  <Slider
                    min={-12}
                    max={12}
                    step={0.5}
                    value={val}
                    scrollSafe
                    aria-label={`${band.short} ${isFa ? band.labelFa : band.labelEn}`}
                    onValueChange={(nextVal) => handleBandChange(idx, nextVal)}
                  />
                </div>
              );
            })}
          </div>
        </div>
        </div>
        </div>
      )}
    </dialog>
  );
}
