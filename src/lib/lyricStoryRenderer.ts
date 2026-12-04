export type StoryThemeId = "glass" | "midnight" | "sunset" | "minimal";

export interface StoryLyricLineInput {
  timeMs: number;
  text: string;
  translation?: string;
}

export interface ClipWindowResult {
  startMs: number;
  durationMs: number;
}

const RTL_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;

export function hasRtlCharacters(text: string): boolean {
  return RTL_CHAR_RE.test(text);
}

/**
 * Computes a well-paced [startMs, durationMs] window covering selected lyrics lines
 * with ~1.2s lead-in padding and user-chosen clip length (15s / 20s / 30s).
 */
export function computeClipWindowForLines(
  selectedLines: StoryLyricLineInput[],
  requestedDurationSec: 15 | 20 | 30,
  trackDurationSec = 0,
): ClipWindowResult {
  const trackMaxMs = trackDurationSec > 0 ? Math.round(trackDurationSec * 1000) : 0;
  const targetDurationMs =
    trackMaxMs > 0
      ? Math.max(5_000, Math.min(requestedDurationSec * 1000, trackMaxMs))
      : requestedDurationSec * 1000;

  if (!selectedLines.length) {
    return { startMs: 0, durationMs: targetDurationMs };
  }

  const sorted = [...selectedLines].sort((a, b) => a.timeMs - b.timeMs);
  const firstMs = Math.max(0, sorted[0].timeMs);
  let startMs = Math.max(0, firstMs - 1200);

  if (trackMaxMs > targetDurationMs && startMs + targetDurationMs > trackMaxMs) {
    startMs = Math.max(0, trackMaxMs - targetDurationMs);
  }

  return {
    startMs: Math.round(startMs),
    durationMs: Math.round(targetDurationMs),
  };
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const words = text.trim().split(/\s+/);
  if (!words.length || !words[0]) return [];
  const lines: string[] = [];
  let current = words[0];
  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

async function loadImageForCanvas(src?: string): Promise<HTMLImageElement | null> {
  if (!src) return null;
  if (typeof Image === "undefined") return null;
  return new Promise((resolve) => {
    const img = new Image();
    if (!src.startsWith("data:") && !src.startsWith("blob:")) {
      img.crossOrigin = "anonymous";
    }
    const timer = setTimeout(() => resolve(null), 6000);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export async function renderLyricStoryCardPng(options: {
  title: string;
  artist: string;
  coverUrl?: string;
  theme: StoryThemeId;
  lines: StoryLyricLineInput[];
  includeTranslation: boolean;
}): Promise<string> {
  const W = 1080;
  const H = 1920;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable");

  const img = await loadImageForCanvas(options.coverUrl);

  // 1. Background fill / cover art blur
  if (img) {
    ctx.save();
    ctx.filter = "blur(54px) saturate(1.35) brightness(0.72)";
    const scale = Math.max(W / img.width, H / img.height) * 1.15;
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.restore();
  } else {
    const bgGrad = ctx.createLinearGradient(0, 0, W, H);
    bgGrad.addColorStop(0, "#1c1f2e");
    bgGrad.addColorStop(1, "#0d0f17");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);
  }

  // 2. Theme gradient scrim
  const scrim = ctx.createLinearGradient(0, 0, 0, H);
  if (options.theme === "minimal") {
    scrim.addColorStop(0, "rgba(242,244,249,0.74)");
    scrim.addColorStop(1, "rgba(222,226,238,0.88)");
  } else if (options.theme === "sunset") {
    scrim.addColorStop(0, "rgba(74,20,48,0.58)");
    scrim.addColorStop(1, "rgba(20,10,22,0.84)");
  } else if (options.theme === "midnight") {
    scrim.addColorStop(0, "rgba(8,12,28,0.74)");
    scrim.addColorStop(1, "rgba(6,8,16,0.92)");
  } else {
    scrim.addColorStop(0, "rgba(14,16,24,0.48)");
    scrim.addColorStop(1, "rgba(8,10,16,0.82)");
  }
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, W, H);

  const isLight = options.theme === "minimal";
  const accent =
    options.theme === "sunset"
      ? "#ff8a5c"
      : options.theme === "midnight"
        ? "#818cf8"
        : options.theme === "minimal"
          ? "#4f46e5"
          : "#6366f1";
  const textMain = isLight ? "#16181e" : "#ffffff";
  const textSub = isLight ? "rgba(22,24,30,0.68)" : "rgba(235,239,255,0.72)";

  // 3. Center glass card
  const cx = 74;
  const cy = 240;
  const cw = W - 148;
  const ch = H - 480;

  drawRoundedRect(ctx, cx, cy, cw, ch, 58);
  ctx.fillStyle = isLight ? "rgba(255,255,255,0.88)" : "rgba(16,18,26,0.62)";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = isLight ? "rgba(0,0,0,0.09)" : "rgba(255,255,255,0.18)";
  ctx.stroke();

  // 4. Header cover + title/artist
  const padX = cx + 56;
  const headY = cy + 56;
  const coverDim = 186;
  drawRoundedRect(ctx, padX, headY, coverDim, coverDim, 32);
  if (img) {
    ctx.save();
    ctx.clip();
    const minSide = Math.min(img.width, img.height);
    const sx = (img.width - minSide) / 2;
    const sy = (img.height - minSide) / 2;
    ctx.drawImage(img, sx, sy, minSide, minSide, padX, headY, coverDim, coverDim);
    ctx.restore();
  } else {
    ctx.fillStyle = accent;
    ctx.fill();
  }

  const textX = padX + coverDim + 36;
  const availHeadW = cx + cw - 56 - textX;
  ctx.textBaseline = "top";
  ctx.fillStyle = textMain;
  ctx.font = "800 44px system-ui, -apple-system, 'Vazirmatn', sans-serif";
  const titleLines = wrapTextLines(ctx, options.title || "Soundify", availHeadW).slice(0, 2);
  titleLines.forEach((line, idx) => {
    ctx.fillText(line, textX, headY + 18 + idx * 52, availHeadW);
  });

  ctx.fillStyle = textSub;
  ctx.font = "600 34px system-ui, -apple-system, 'Vazirmatn', sans-serif";
  ctx.fillText(options.artist || "", textX, headY + 18 + titleLines.length * 52 + 8, availHeadW);

  // 5. Lyric quotes
  let yCursor = headY + coverDim + 88;
  const maxLyricY = cy + ch - 130;
  const lyricMaxW = cw - 112;

  for (const item of options.lines) {
    if (yCursor >= maxLyricY) break;
    const rtl = hasRtlCharacters(item.text);
    ctx.direction = rtl ? "rtl" : "ltr";
    ctx.textAlign = rtl ? "right" : "left";
    const anchorX = rtl ? cx + cw - 56 : padX;

    ctx.fillStyle = textMain;
    ctx.font = "800 54px system-ui, -apple-system, 'Vazirmatn', sans-serif";
    const wrapped = wrapTextLines(ctx, item.text, lyricMaxW);
    for (const wl of wrapped) {
      if (yCursor >= maxLyricY) break;
      ctx.fillText(wl, anchorX, yCursor, lyricMaxW);
      yCursor += 72;
    }

    if (options.includeTranslation && item.translation?.trim()) {
      const tRtl = hasRtlCharacters(item.translation);
      ctx.direction = tRtl ? "rtl" : "ltr";
      ctx.textAlign = tRtl ? "right" : "left";
      const tX = tRtl ? cx + cw - 56 : padX;
      ctx.fillStyle = textSub;
      ctx.font = "500 34px system-ui, -apple-system, 'Vazirmatn', sans-serif";
      const tWrapped = wrapTextLines(ctx, item.translation.trim(), lyricMaxW);
      for (const tw of tWrapped) {
        if (yCursor >= maxLyricY) break;
        ctx.fillText(tw, tX, yCursor, lyricMaxW);
        yCursor += 46;
      }
    }
    yCursor += 30;
  }

  // 6. Footer Soundify mark + accent pill
  ctx.direction = "ltr";
  ctx.textAlign = "left";
  const footY = cy + ch - 82;
  ctx.fillStyle = accent;
  drawRoundedRect(ctx, padX, footY, 16, 40, 8);
  ctx.fill();

  ctx.fillStyle = textMain;
  ctx.font = "700 32px system-ui, -apple-system, sans-serif";
  ctx.fillText("Soundify", padX + 32, footY + 3);

  return canvas.toDataURL("image/png");
}
