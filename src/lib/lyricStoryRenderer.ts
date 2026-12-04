export type StoryThemeId = "glass" | "vibrant" | "obsidian" | "minimal";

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
 * Computes a tight [startMs, durationMs] window centered around the selected lyrics
 * with a crisp 350ms lead-in so playback & MP4 export start right on the selected vocal cue.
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
  let startMs = Math.max(0, firstMs - 350);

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
  if (!src || typeof Image === "undefined") return null;
  return new Promise((resolve) => {
    const img = new Image();
    if (!src.startsWith("data:") && !src.startsWith("blob:") && !src.startsWith("/")) {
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

function extractDominantCoverRgb(img: HTMLImageElement | null): [number, number, number] {
  if (!img) return [124, 130, 168];
  try {
    const sample = document.createElement("canvas");
    sample.width = 16;
    sample.height = 16;
    const sctx = sample.getContext("2d");
    if (!sctx) return [124, 130, 168];
    sctx.drawImage(img, 0, 0, 16, 16);
    const data = sctx.getImageData(0, 0, 16, 16).data;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let wSum = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const w = 1 + chroma * 3;
      rSum += r * w;
      gSum += g * w;
      bSum += b * w;
      wSum += w;
    }
    if (wSum <= 0) return [124, 130, 168];
    return [
      Math.max(40, Math.min(240, Math.round(rSum / wSum))),
      Math.max(40, Math.min(240, Math.round(gSum / wSum))),
      Math.max(40, Math.min(240, Math.round(bSum / wSum))),
    ];
  } catch {
    return [124, 130, 168];
  }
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

function drawTintedLogo(
  ctx: CanvasRenderingContext2D,
  logoImg: HTMLImageElement,
  x: number,
  y: number,
  size: number,
  tintHex: string,
): void {
  const off = document.createElement("canvas");
  off.width = size;
  off.height = size;
  const octx = off.getContext("2d");
  if (!octx) {
    ctx.drawImage(logoImg, x, y, size, size);
    return;
  }
  octx.drawImage(logoImg, 0, 0, size, size);
  octx.globalCompositeOperation = "source-in";
  octx.fillStyle = tintHex;
  octx.fillRect(0, 0, size, size);
  ctx.drawImage(off, x, y, size, size);
}

export async function renderLyricStoryCardPng(options: {
  title: string;
  artist: string;
  coverUrl?: string;
  theme: StoryThemeId;
  lines: StoryLyricLineInput[];
  includeTranslation: boolean;
}): Promise<string> {
  if (typeof document !== "undefined" && "fonts" in document) {
    try {
      await document.fonts.ready;
    } catch {}
  }

  const W = 1080;
  const H = 1920;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable");

  const isLight = options.theme === "minimal";
  const [img, logoImg] = await Promise.all([
    loadImageForCanvas(options.coverUrl),
    loadImageForCanvas("/images/logo-glyph-white.png"),
  ]);
  const [ar, ag, ab] = extractDominantCoverRgb(img);

  // 1. Saturated blurred cover canvas
  if (img) {
    ctx.save();
    ctx.filter = "blur(68px) saturate(1.65) brightness(0.76)";
    const scale = Math.max(W / img.width, H / img.height) * 1.2;
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.restore();
  } else {
    const bgGrad = ctx.createLinearGradient(0, 0, W, H);
    bgGrad.addColorStop(0, "#181922");
    bgGrad.addColorStop(1, "#090a0e");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);
  }

  // 2. Editorial scrim + ambient radial glow derived from album artwork
  const scrim = ctx.createLinearGradient(0, 0, 0, H);
  if (isLight) {
    scrim.addColorStop(0, "rgba(248,248,251,0.90)");
    scrim.addColorStop(1, "rgba(238,240,246,0.95)");
  } else if (options.theme === "obsidian") {
    scrim.addColorStop(0, "rgba(6,7,10,0.78)");
    scrim.addColorStop(1, "rgba(4,4,6,0.94)");
  } else if (options.theme === "vibrant") {
    scrim.addColorStop(0, `rgba(${Math.round(ar * 0.5)},${Math.round(ag * 0.5)},${Math.round(ab * 0.5)},0.58)`);
    scrim.addColorStop(1, "rgba(10,11,16,0.88)");
  } else {
    scrim.addColorStop(0, "rgba(10,12,18,0.48)");
    scrim.addColorStop(1, "rgba(6,8,12,0.82)");
  }
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, W, H);

  if (isLight) {
    const softTint = ctx.createRadialGradient(W * 0.5, H * 0.34, 40, W * 0.5, H * 0.34, 760);
    softTint.addColorStop(0, `rgba(${ar},${ag},${ab},0.10)`);
    softTint.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = softTint;
    ctx.fillRect(0, 0, W, H);
  } else {
    const glow = ctx.createRadialGradient(W * 0.5, H * 0.36, 40, W * 0.5, H * 0.36, 760);
    glow.addColorStop(0, `rgba(${ar},${ag},${ab},${options.theme === "vibrant" ? 0.52 : 0.34})`);
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
  }

  const textMain = isLight ? "#12141a" : "#ffffff";
  const textSub = isLight ? "rgba(42,46,58,0.72)" : "rgba(236,239,248,0.74)";
  const fontStackMain = `'IRANYekanXVFaNumVF', 'IRANYekanXVF', 'Google Sans', -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
  const fontStackBody = `'IRANYekanXVF', 'IRANYekanXVFaNumVF', 'Google Sans', -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;

  // 3. Measure lyrics first so the glass card hugs its content cleanly centered with zero bottom void
  const cw = W - 140;
  const padX = 64;
  const lyricMaxW = cw - padX * 2;
  const lineGap = 30;
  const centerX = W / 2;
  const measuredBlocks: Array<{ textLines: string[]; transLines: string[]; height: number }> = [];
  let totalLyricsH = 0;

  for (let i = 0; i < options.lines.length; i++) {
    const item = options.lines[i];
    ctx.font = `800 52px ${fontStackMain}`;
    const textLines = wrapTextLines(ctx, item.text, lyricMaxW);
    let transLines: string[] = [];
    if (options.includeTranslation && item.translation?.trim()) {
      ctx.font = `500 32px ${fontStackBody}`;
      transLines = wrapTextLines(ctx, item.translation.trim(), lyricMaxW);
    }
    const blkH = textLines.length * 72 + (transLines.length > 0 ? 10 + transLines.length * 44 : 0);
    measuredBlocks.push({ textLines, transLines, height: blkH });
    totalLyricsH += blkH;
    if (i < options.lines.length - 1) totalLyricsH += lineGap;
  }

  const coverDim = 216;
  const headerTotalH = coverDim + 28 + 52 + 40;
  const ch = Math.max(760, Math.min(H - 220, 64 + headerTotalH + 46 + totalLyricsH + 64 + 68));
  const cx = (W - cw) / 2;
  const cy = Math.round((H - ch) / 2);

  // 4. Floating Apple Liquid Glass Card with Specular Rim Highlight
  ctx.save();
  ctx.shadowColor = isLight ? "rgba(0,0,0,0.16)" : "rgba(0,0,0,0.58)";
  ctx.shadowBlur = 64;
  ctx.shadowOffsetY = 26;
  drawRoundedRect(ctx, cx, cy, cw, ch, 64);

  const cardFill = ctx.createLinearGradient(cx, cy, cx, cy + ch);
  if (isLight) {
    cardFill.addColorStop(0, "rgba(255,255,255,0.96)");
    cardFill.addColorStop(1, "rgba(247,248,252,0.92)");
  } else if (options.theme === "vibrant") {
    cardFill.addColorStop(0, `rgba(${Math.max(18, Math.round(ar * 0.42))},${Math.max(18, Math.round(ag * 0.42))},${Math.max(24, Math.round(ab * 0.42))},0.82)`);
    cardFill.addColorStop(1, "rgba(14,15,20,0.9)");
  } else if (options.theme === "obsidian") {
    cardFill.addColorStop(0, "rgba(16,17,22,0.9)");
    cardFill.addColorStop(1, "rgba(10,10,14,0.96)");
  } else {
    cardFill.addColorStop(0, "rgba(24,26,32,0.68)");
    cardFill.addColorStop(1, "rgba(12,13,18,0.8)");
  }
  ctx.fillStyle = cardFill;
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, cx, cy, cw, ch, 64);
  const rimGrad = ctx.createLinearGradient(cx, cy, cx, cy + ch);
  if (isLight) {
    rimGrad.addColorStop(0, "rgba(255,255,255,0.95)");
    rimGrad.addColorStop(1, "rgba(0,0,0,0.08)");
  } else {
    rimGrad.addColorStop(0, "rgba(255,255,255,0.34)");
    rimGrad.addColorStop(1, "rgba(255,255,255,0.08)");
  }
  ctx.lineWidth = 1.75;
  ctx.strokeStyle = rimGrad;
  ctx.stroke();

  // 5. Centered Header Cover + Track Title + Artist
  const coverX = centerX - coverDim / 2;
  const headY = cy + 64;
  ctx.save();
  ctx.shadowColor = isLight ? "rgba(0,0,0,0.18)" : "rgba(0,0,0,0.45)";
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 14;
  drawRoundedRect(ctx, coverX, headY, coverDim, coverDim, 38);
  ctx.fillStyle = isLight ? "rgba(0,0,0,0.08)" : "rgba(255,255,255,0.12)";
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, coverX, headY, coverDim, coverDim, 38);
  if (img) {
    ctx.save();
    ctx.clip();
    const minSide = Math.min(img.width, img.height);
    ctx.drawImage(
      img,
      (img.width - minSide) / 2,
      (img.height - minSide) / 2,
      minSide,
      minSide,
      coverX,
      headY,
      coverDim,
      coverDim,
    );
    ctx.restore();
  } else {
    ctx.fillStyle = isLight ? "rgba(0,0,0,0.08)" : "rgba(255,255,255,0.14)";
    ctx.fill();
  }

  ctx.textBaseline = "top";
  ctx.textAlign = "center";
  const titleStr = (options.title || "Soundify").trim();
  ctx.direction = hasRtlCharacters(titleStr) ? "rtl" : "ltr";
  ctx.fillStyle = textMain;
  ctx.font = `800 42px ${fontStackMain}`;
  ctx.fillText(titleStr, centerX, headY + coverDim + 28, lyricMaxW);

  const artistStr = (options.artist || "").trim();
  ctx.direction = hasRtlCharacters(artistStr) ? "rtl" : "ltr";
  ctx.fillStyle = textSub;
  ctx.font = `600 30px ${fontStackBody}`;
  ctx.fillText(artistStr, centerX, headY + coverDim + 82, lyricMaxW);

  // 6. Centered Lyrics
  let yCursor = headY + headerTotalH + 42;
  const maxLyricY = cy + ch - 122;
  for (let i = 0; i < measuredBlocks.length; i++) {
    const blk = measuredBlocks[i];
    const item = options.lines[i];
    if (yCursor >= maxLyricY) break;

    const rtl = hasRtlCharacters(item.text);
    ctx.direction = rtl ? "rtl" : "ltr";
    ctx.textAlign = "center";

    ctx.fillStyle = textMain;
    ctx.font = `800 52px ${fontStackMain}`;
    for (const wl of blk.textLines) {
      if (yCursor >= maxLyricY) break;
      ctx.fillText(wl, centerX, yCursor, lyricMaxW);
      yCursor += 72;
    }

    if (blk.transLines.length > 0 && item.translation) {
      yCursor += 10;
      const tRtl = hasRtlCharacters(item.translation);
      ctx.direction = tRtl ? "rtl" : "ltr";
      ctx.textAlign = "center";
      ctx.fillStyle = textSub;
      ctx.font = `500 32px ${fontStackBody}`;
      for (const tw of blk.transLines) {
        if (yCursor >= maxLyricY) break;
        ctx.fillText(tw, centerX, yCursor, lyricMaxW);
        yCursor += 44;
      }
    }
    yCursor += lineGap;
  }

  // 7. Hairline Divider + Centered Pure Transparent Soundify Glyph + Wordmark
  ctx.save();
  ctx.strokeStyle = isLight ? "rgba(0,0,0,0.08)" : "rgba(255,255,255,0.12)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(centerX - 110, cy + ch - 104);
  ctx.lineTo(centerX + 110, cy + ch - 104);
  ctx.stroke();
  ctx.restore();

  ctx.direction = "ltr";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const footY = cy + ch - 82;
  ctx.font = `700 28px ${fontStackMain}`;
  const wordW = ctx.measureText("Soundify").width;
  const logoSize = logoImg ? 34 : 0;
  const gap = logoImg ? 12 : 0;
  const startX = centerX - (logoSize + gap + wordW) / 2;
  if (logoImg) {
    drawTintedLogo(ctx, logoImg, startX, footY, logoSize, isLight ? "#16181f" : "#ffffff");
  }
  ctx.fillStyle = isLight ? "#16181f" : textSub;
  ctx.fillText("Soundify", startX + logoSize + gap, footY + logoSize / 2 + 1);
  ctx.textBaseline = "top";

  return canvas.toDataURL("image/png");
}
