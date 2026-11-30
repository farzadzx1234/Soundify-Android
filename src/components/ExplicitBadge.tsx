"use client";

import React from "react";

interface ExplicitBadgeProps {
  size?: "sm" | "md";
  tone?: "auto" | "light";
  className?: string;
}

/**
 * Compact Apple Music / BitChord-style rounded-square [E] Explicit badge.
 */
export function ExplicitBadge({ size = "sm", tone = "auto", className = "" }: ExplicitBadgeProps) {
  const sizeClass =
    size === "md"
      ? "h-[16px] w-[16px] text-[10px] rounded-[3.5px]"
      : "h-[14px] w-[14px] text-[9px] rounded-[3px]";

  const toneClass =
    tone === "light"
      ? "bg-white/22 text-white/95"
      : "bg-black/12 text-slate-700 dark:bg-white/20 dark:text-white/90";

  return (
    <span
      title="Explicit"
      aria-label="Explicit"
      className={`inline-flex shrink-0 items-center justify-center font-bold leading-none select-none align-middle ${sizeClass} ${toneClass} ${className}`}
    >
      E
    </span>
  );
}
