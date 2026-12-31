"use client";

import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "@phosphor-icons/react";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";

interface SettingsCategorySheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  testId?: string;
  children: React.ReactNode;
}

export function SettingsCategorySheet({
  open,
  onClose,
  title,
  subtitle,
  icon,
  testId,
  children,
}: SettingsCategorySheetProps) {
  const { sheetRef, backdropRef, requestClose, dragHandlers } = useSmoothSheetMotion({
    isOpen: open,
    onDismissComplete: onClose,
  });

  useEffect(() => {
    if (!open) return;
    const unregisterBack = registerBackButtonHandler(() => {
      requestClose();
      return true;
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unregisterBack();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, requestClose]);

  if (typeof document === "undefined" || !open) return null;

  const headingId = testId ? `${testId}-title` : undefined;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={headingId}
      data-testid={testId}
      className="fixed inset-0 z-[115] flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        ref={backdropRef}
        data-sheet-backdrop="true"
        onClick={() => requestClose()}
        aria-hidden="true"
        className="sf-lg-sheet-backdrop fixed inset-0 bg-black/60"
      />
      <div
        ref={sheetRef}
        className="sf-lg-sheet-surface relative overflow-hidden z-10 w-full max-w-lg max-h-[88dvh] flex flex-col bg-white/95 dark:bg-[#11131d]/95 text-[var(--sf-text)] rounded-t-[28px] sm:rounded-[28px] shadow-[0_25px_60px_rgba(0,0,0,0.42)] border-t sm:border border-black/[0.08] dark:border-white/[0.12]"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          {...dragHandlers}
          className="shrink-0 px-4 pt-1 pb-3 border-b border-black/[0.06] dark:border-white/[0.08] touch-none select-none"
        >
          <div
            data-sheet-drag-handle="true"
            aria-hidden="true"
            className="h-7 w-28 mx-auto flex items-center justify-center cursor-grab active:cursor-grabbing touch-none sm:hidden"
          >
            <span className="h-[4.5px] w-10 rounded-full bg-black/20 dark:bg-white/30" />
          </div>
          <div className="flex items-center justify-between gap-3 pt-0.5 sm:pt-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              {icon && <div className="shrink-0">{icon}</div>}
              <div className="min-w-0">
                <h2
                  id={headingId}
                  className="text-[16px] font-black tracking-tight text-[var(--sf-text)] truncate"
                >
                  {title}
                </h2>
                {subtitle && (
                  <p className="text-[11px] text-[var(--sf-muted)] truncate mt-0.5">
                    {subtitle}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => requestClose()}
              aria-label="بستن"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:hover:bg-white/[0.16] text-[var(--sf-text)] cursor-pointer active:scale-[0.95] transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]"
            >
              <XIcon size={16} weight="bold" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 pb-[max(2rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.5rem))] space-y-4">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
