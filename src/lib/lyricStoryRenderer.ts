export type StoryThemeId = "glass" | "vibrant" | "obsidian" | "minimal";
export type StoryClipDurationSec = 15 | 20 | 30;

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
 * Returns the maximum number of selectable lyric lines allowed for a story clip duration:
 * - 15s -> up to 5 lines
 * - 20s -> up to 8 lines
 * - 30s -> up to 10 lines
 */
export function getMaxSelectableLyricsForDuration(durationSec: number): number {
  if (durationSec <= 15) return 5;
  if (durationSec <= 20) return 8;
  if (durationSec <= 30) return 10;
  return 12;
}

/**
 * Automatically selects consecutive lyric indices starting near `anchorIndex` whose timestamps fit
 * within the requested clip duration, bounded cleanly to the duration's target range & max cap:
 * - 15s -> 4–5 lines
 * - 20s -> 6–8 lines
 * - 30s -> 8–10 lines
 */
export function selectLyricIndicesForDuration(
  lyrics: Array<{ timeMs: number }>,
  anchorIndex: number,
  durationSec: StoryClipDurationSec,
): number[] {
  if (!lyrics.length) return [];
  const maxLines = getMaxSelectableLyricsForDuration(durationSec);
  const defaultMin = Math.min(lyrics.length, durationSec <= 15 ? 4 : durationSec <= 20 ? 6 : 8);
  const anchor = Math.max(0, Math.min(lyrics.length - 1, Number.isFinite(anchorIndex) ? Math.floor(anchorIndex) : 0));
  const startTimeMs = Math.max(0, Number(lyrics[anchor]?.timeMs ?? 0));
  const windowEndMs = startTimeMs + durationSec * 1000 + 1500;

  const selected: number[] = [];
  const hasTimedSpan = lyrics.some((l) => Number(l?.timeMs ?? 0) > startTimeMs);
  if (hasTimedSpan) {
    for (let i = anchor; i < lyrics.length && selected.length < maxLines; i++) {
      const t = Math.max(0, Number(lyrics[i]?.timeMs ?? 0));
      if (t <= windowEndMs || selected.length === 0) {
        selected.push(i);
      } else {
        break;
      }
    }
  } else {
    for (let i = anchor; i < lyrics.length && selected.length < maxLines; i++) {
      selected.push(i);
    }
  }

  // Ensure sparse or untimed sections still fill up to the duration's minimum count without exceeding maxLines.
  while (selected.length < defaultMin && selected.length < maxLines) {
    const lastIdx = selected[selected.length - 1] ?? anchor - 1;
    if (lastIdx + 1 < lyrics.length) {
      selected.push(lastIdx + 1);
      continue;
    }
    const firstIdx = selected[0] ?? anchor;
    if (firstIdx - 1 >= 0) {
      selected.unshift(firstIdx - 1);
      continue;
    }
    break;
  }

  return selected.slice(0, maxLines);
}

/**
 * Computes a tight [startMs, durationMs] window starting at the first selected lyric
 * and automatically expanding when necessary so the final selected lyric line finishes
 * being sung completely (with breath tail) before the exported video ends.
 */
export function computeClipWindowForLines(
  selectedLines: StoryLyricLineInput[],
  requestedDurationSec: 15 | 20 | 30,
  trackDurationSec = 0,
  nextUnselectedLineTimeMs?: number,
): ClipWindowResult {
  const trackMaxMs = trackDurationSec > 0 ? Math.round(trackDurationSec * 1000) : 0;
  const baseTargetMs =
    trackMaxMs > 0
      ? Math.max(5_000, Math.min(requestedDurationSec * 1000, trackMaxMs))
      : requestedDurationSec * 1000;

  if (!selectedLines.length) {
    return { startMs: 0, durationMs: baseTargetMs };
  }

  const sorted = [...selectedLines].sort((a, b) => a.timeMs - b.timeMs);
  const firstMs = Math.max(0, sorted[0].timeMs);
  const lastLine = sorted[sorted.length - 1];
  const lastMs = Math.max(firstMs, lastLine.timeMs);
  let startMs = Math.max(0, firstMs - 350);

  let targetDurationMs = baseTargetMs;
  if (typeof nextUnselectedLineTimeMs === "number" && Number.isFinite(nextUnselectedLineTimeMs)) {
    // Cover the complete duration of the final selected line plus a brief natural breath tail.
    const nextMs = nextUnselectedLineTimeMs > lastMs ? nextUnselectedLineTimeMs : 0;
    const estLastLineDurMs = Math.max(2_800, Math.min(8_500, (lastLine.text || "").trim().length * 115 + 1_600));
    const neededEndMs =
      nextMs > lastMs
        ? Math.min(nextMs + 450, lastMs + 9_500)
        : lastMs + estLastLineDurMs;
    const minWindowForVocals = Math.max(baseTargetMs, neededEndMs - startMs);
    const maxCapMs = trackMaxMs > 0 ? Math.min(45_000, trackMaxMs) : 45_000;
    targetDurationMs = Math.min(maxCapMs, minWindowForVocals);
  }

  if (trackMaxMs > targetDurationMs && startMs + targetDurationMs > trackMaxMs) {
    startMs = Math.max(0, trackMaxMs - targetDurationMs);
  } else if (trackMaxMs > 0 && targetDurationMs >= trackMaxMs) {
    startMs = 0;
    targetDurationMs = trackMaxMs;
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
  const lineWords: string[][] = [];
  let current: string[] = [words[0]];
  for (let i = 1; i < words.length; i++) {
    const candidate = [...current, words[i]].join(" ");
    if (ctx.measureText(candidate).width <= maxWidth) {
      current.push(words[i]);
    } else {
      lineWords.push(current);
      current = [words[i]];
    }
  }
  lineWords.push(current);

  // Pull a dangling last word (e.g. "و" or short particle) from previous line when balanced cleanly
  if (lineWords.length >= 2) {
    const lastIdx = lineWords.length - 1;
    const lastLine = lineWords[lastIdx];
    const prevLine = lineWords[lastIdx - 1];
    if (lastLine.length === 1 && prevLine.length >= 3) {
      const moved = prevLine[prevLine.length - 1];
      const balancedLast = `${moved} ${lastLine[0]}`;
      if (ctx.measureText(balancedLast).width <= maxWidth) {
        lineWords[lastIdx - 1] = prevLine.slice(0, -1);
        lineWords[lastIdx] = [moved, lastLine[0]];
      }
    }
  }

  return lineWords.map((lw) => lw.join(" "));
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

function boostRgbToVibrant([r, g, b]: [number, number, number]): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  let l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  s = Math.max(s, 0.76);
  l = Math.max(0.46, Math.min(0.62, l < 0.35 ? 0.52 : l));
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function shiftHueRgb([r, g, b]: [number, number, number], deg: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  h = ((h * 360 + deg + 360) % 360) / 360;
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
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
  const rawAccent = extractDominantCoverRgb(img);
  const [ar, ag, ab] = boostRgbToVibrant(rawAccent);
  const [ar2, ag2, ab2] = shiftHueRgb([ar, ag, ab], 42);

  // 1. Full-bleed Backdrop by Theme (unmistakably distinct across all 4 presets)
  if (options.theme === "obsidian") {
    const obsBg = ctx.createLinearGradient(0, 0, 0, H);
    obsBg.addColorStop(0, "#040406");
    obsBg.addColorStop(1, "#0a0a0e");
    ctx.fillStyle = obsBg;
    ctx.fillRect(0, 0, W, H);
  } else if (options.theme === "vibrant") {
    const vibBg = ctx.createLinearGradient(0, 0, W, H);
    vibBg.addColorStop(0, `rgb(${Math.max(24, Math.round(ar * 0.65))},${Math.max(24, Math.round(ag * 0.65))},${Math.max(32, Math.round(ab * 0.65))})`);
    vibBg.addColorStop(0.55, `rgb(${Math.max(16, Math.round(ar2 * 0.42))},${Math.max(16, Math.round(ag2 * 0.42))},${Math.max(24, Math.round(ab2 * 0.42))})`);
    vibBg.addColorStop(1, "#0c0d14");
    ctx.fillStyle = vibBg;
    ctx.fillRect(0, 0, W, H);
    if (img) {
      ctx.save();
      ctx.globalAlpha = 0.30;
      ctx.filter = "blur(68px) saturate(1.9) brightness(0.85)";
      const scale = Math.max(W / img.width, H / img.height) * 1.24;
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      ctx.restore();
    }
  } else if (isLight) {
    const minBg = ctx.createLinearGradient(0, 0, 0, H);
    minBg.addColorStop(0, "#f3f4f8");
    minBg.addColorStop(1, "#e6e8f0");
    ctx.fillStyle = minBg;
    ctx.fillRect(0, 0, W, H);
  } else {
    // "glass": bright saturated blurred cover backdrop + subtle scrim so frosted translucent card shines
    if (img) {
      ctx.save();
      ctx.filter = "blur(68px) saturate(1.75) brightness(0.84)";
      const scale = Math.max(W / img.width, H / img.height) * 1.24;
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      ctx.restore();
    } else {
      const bgGrad = ctx.createLinearGradient(0, 0, W, H);
      bgGrad.addColorStop(0, "#1c2234");
      bgGrad.addColorStop(1, "#090b12");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);
    }
    const scrim = ctx.createLinearGradient(0, 0, 0, H);
    scrim.addColorStop(0, "rgba(8,10,16,0.28)");
    scrim.addColorStop(1, "rgba(6,8,14,0.52)");
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, W, H);
  }

  // 2. Ambient Orbs matching LyricVideoExporter
  const orb1 = ctx.createRadialGradient(W * 0.32, H * 0.28, 30, W * 0.32, H * 0.28, 760);
  const orb1Alpha = isLight ? 0.13 : options.theme === "vibrant" ? 0.72 : options.theme === "obsidian" ? 0.11 : 0.44;
  orb1.addColorStop(0, `rgba(${ar},${ag},${ab},${orb1Alpha})`);
  orb1.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = orb1;
  ctx.fillRect(0, 0, W, H);

  if (options.theme !== "obsidian") {
    const orb2 = ctx.createRadialGradient(W * 0.72, H * 0.72, 30, W * 0.72, H * 0.72, 680);
    const orb2Alpha = isLight ? 0.09 : options.theme === "vibrant" ? 0.52 : 0.30;
    orb2.addColorStop(0, `rgba(${ar2},${ag2},${ab2},${orb2Alpha})`);
    orb2.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = orb2;
    ctx.fillRect(0, 0, W, H);
  }

  const textMain = isLight ? "#111318" : "#ffffff";
  const textSub = isLight ? "rgba(42,46,58,0.72)" : "rgba(238,240,248,0.78)";
  const fontStackMain = `'IRANYekanXVFaNumVF', 'IRANYekanXVF', 'Google Sans', -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
  const fontStackBody = `'IRANYekanXVF', 'IRANYekanXVFaNumVF', 'Google Sans', -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;

  // 3. Measure lyrics with adaptive typographic ladder so 1-4 lines keep editorial hero scale
  //    while 5-10 lines (20s/30s clips) fit cleanly without clipping the footer or card.
  const cw = W - 128;
  const padX = 56;
  const lyricMaxW = cw - padX * 2;
  const centerX = W / 2;
  const coverDim = 144;
  const topGap = 56;
  const postCoverGap = 36;
  const postDividerGap = 44;
  const footerGap = 44;
  const footerHeight = 114;
  const maxLyricsBudget = (H - 200) - (topGap + coverDim + postCoverGap + postDividerGap + footerGap + footerHeight);

  const presets = [
    { mainPx: 54, mainLH: 74, transPx: 32, transLH: 44, lineGap: 32, transGap: 10 },
    { mainPx: 46, mainLH: 62, transPx: 28, transLH: 38, lineGap: 24, transGap: 8 },
    { mainPx: 40, mainLH: 54, transPx: 24, transLH: 34, lineGap: 18, transGap: 6 },
    { mainPx: 34, mainLH: 46, transPx: 22, transLH: 30, lineGap: 14, transGap: 5 },
    { mainPx: 30, mainLH: 40, transPx: 20, transLH: 27, lineGap: 12, transGap: 4 },
  ];

  let chosenPreset = presets[presets.length - 1];
  let measuredBlocks: Array<{ textLines: string[]; transLines: string[]; height: number }> = [];
  let totalLyricsH = 0;

  for (const preset of presets) {
    const blocks: Array<{ textLines: string[]; transLines: string[]; height: number }> = [];
    let runningH = 0;
    for (let i = 0; i < options.lines.length; i++) {
      const item = options.lines[i];
      ctx.font = `800 ${preset.mainPx}px ${fontStackMain}`;
      const textLines = wrapTextLines(ctx, item.text, lyricMaxW);
      let transLines: string[] = [];
      if (options.includeTranslation && item.translation?.trim()) {
        ctx.font = `500 ${preset.transPx}px ${fontStackBody}`;
        transLines = wrapTextLines(ctx, item.translation.trim(), lyricMaxW);
      }
      const blkH =
        textLines.length * preset.mainLH +
        (transLines.length > 0 ? preset.transGap + transLines.length * preset.transLH : 0);
      blocks.push({ textLines, transLines, height: blkH });
      runningH += blkH;
      if (i < options.lines.length - 1) runningH += preset.lineGap;
    }
    chosenPreset = preset;
    measuredBlocks = blocks;
    totalLyricsH = runningH;
    if (runningH <= maxLyricsBudget) break;
  }

  const ch = Math.max(
    760,
    Math.min(H - 200, topGap + coverDim + postCoverGap + postDividerGap + totalLyricsH + footerGap + footerHeight),
  );
  const cx = (W - cw) / 2;
  const cy = Math.round((H - ch) / 2);

  // 4. Centered Editorial Card matching LyricVideoExporter 1:1
  ctx.save();
  ctx.shadowColor = isLight ? "rgba(0,0,0,0.16)" : "rgba(0,0,0,0.62)";
  ctx.shadowBlur = 64;
  ctx.shadowOffsetY = 24;
  drawRoundedRect(ctx, cx, cy, cw, ch, 56);

  const cardFill = ctx.createLinearGradient(cx, cy, cx + (options.theme === "vibrant" ? cw : 0), cy + ch);
  if (isLight) {
    cardFill.addColorStop(0, "rgba(255,255,255,0.99)");
    cardFill.addColorStop(1, "rgba(248,249,252,0.96)");
  } else if (options.theme === "vibrant") {
    cardFill.addColorStop(0, `rgba(${Math.max(24, Math.round(ar * 0.52))},${Math.max(24, Math.round(ag * 0.52))},${Math.max(30, Math.round(ab * 0.52))},0.89)`);
    cardFill.addColorStop(1, `rgba(${Math.max(16, Math.round(ar2 * 0.34))},${Math.max(16, Math.round(ag2 * 0.34))},${Math.max(24, Math.round(ab2 * 0.34))},0.91)`);
  } else if (options.theme === "obsidian") {
    cardFill.addColorStop(0, "#121318");
    cardFill.addColorStop(1, "#0a0b0e");
  } else {
    // "glass": true translucent frost
    cardFill.addColorStop(0, "rgba(255,255,255,0.22)");
    cardFill.addColorStop(1, "rgba(255,255,255,0.09)");
  }
  ctx.fillStyle = cardFill;
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, cx, cy, cw, ch, 56);
  const rimGrad = ctx.createLinearGradient(cx, cy, cx + cw, cy + ch);
  if (isLight) {
    rimGrad.addColorStop(0, "rgba(255,255,255,0.92)");
    rimGrad.addColorStop(1, "rgba(0,0,0,0.11)");
  } else if (options.theme === "glass") {
    rimGrad.addColorStop(0, "rgba(255,255,255,0.52)");
    rimGrad.addColorStop(1, "rgba(255,255,255,0.14)");
  } else if (options.theme === "vibrant") {
    rimGrad.addColorStop(0, "rgba(255,255,255,0.34)");
    rimGrad.addColorStop(1, "rgba(255,255,255,0.10)");
  } else {
    rimGrad.addColorStop(0, "rgba(255,255,255,0.18)");
    rimGrad.addColorStop(1, "rgba(255,255,255,0.05)");
  }
  ctx.lineWidth = options.theme === "glass" ? 2.5 : 2;
  ctx.strokeStyle = rimGrad;
  ctx.stroke();

  // 5. Sleek Horizontal Editorial Header (Cover Left + Title/Artist Middle + 5-Bar EQ Capsule Right)
  const contentLeft = cx + padX;
  const contentRight = cx + cw - padX;
  const headY = cy + topGap;

  ctx.save();
  const coverHalo = ctx.createRadialGradient(
    contentLeft + coverDim / 2,
    headY + coverDim / 2,
    18,
    contentLeft + coverDim / 2,
    headY + coverDim / 2,
    coverDim * 0.85,
  );
  coverHalo.addColorStop(0, `rgba(${ar},${ag},${ab},${isLight ? 0.16 : 0.38})`);
  coverHalo.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = coverHalo;
  ctx.fillRect(contentLeft - 40, headY - 40, coverDim + 80, coverDim + 80);
  ctx.restore();

  ctx.save();
  ctx.shadowColor = isLight ? "rgba(0,0,0,0.17)" : "rgba(0,0,0,0.56)";
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 12;
  drawRoundedRect(ctx, contentLeft, headY, coverDim, coverDim, 28);
  ctx.fillStyle = isLight ? "rgba(0,0,0,0.08)" : "rgba(255,255,255,0.14)";
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, contentLeft, headY, coverDim, coverDim, 28);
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
      contentLeft,
      headY,
      coverDim,
      coverDim,
    );
    ctx.restore();
  } else {
    const phGrad = ctx.createLinearGradient(contentLeft, headY, contentLeft + coverDim, headY + coverDim);
    phGrad.addColorStop(0, isLight ? "#dfe3ec" : "#222638");
    phGrad.addColorStop(1, isLight ? "#cfd4df" : "#12141e");
    ctx.fillStyle = phGrad;
    ctx.fill();
    if (logoImg) {
      drawTintedLogo(ctx, logoImg, contentLeft + (coverDim - 64) / 2, headY + (coverDim - 64) / 2, 64, isLight ? "#475569" : "#cbd5e1");
    }
  }
  drawRoundedRect(ctx, contentLeft, headY, coverDim, coverDim, 28);
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = isLight ? "rgba(0,0,0,0.09)" : "rgba(255,255,255,0.28)";
  ctx.stroke();

  // Far-right 5-bar EQ pill capsule
  const eqPillW = 108;
  const eqPillH = 56;
  const eqPillLeft = contentRight - eqPillW;
  const eqPillTop = headY + (coverDim - eqPillH) / 2;
  ctx.save();
  drawRoundedRect(ctx, eqPillLeft, eqPillTop, eqPillW, eqPillH, 28);
  ctx.fillStyle = isLight
    ? "rgba(17,19,24,0.06)"
    : options.theme === "glass"
      ? "rgba(255,255,255,0.14)"
      : "rgba(255,255,255,0.10)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = isLight
    ? "rgba(17,19,24,0.10)"
    : options.theme === "glass"
      ? "rgba(255,255,255,0.26)"
      : "rgba(255,255,255,0.16)";
  ctx.stroke();

  const barHeights = [12, 22, 32, 20, 13];
  const barW = 5;
  const barGap = 6;
  const eqTotalW = barHeights.length * barW + (barHeights.length - 1) * barGap;
  const eqStartX = eqPillLeft + (eqPillW - eqTotalW) / 2;
  const eqCenterY = eqPillTop + eqPillH / 2;
  ctx.fillStyle = isLight ? `rgba(${ar},${ag},${ab},0.88)` : "rgba(255,255,255,0.90)";
  for (let b = 0; b < barHeights.length; b++) {
    const bh = barHeights[b];
    const bx = eqStartX + b * (barW + barGap);
    drawRoundedRect(ctx, bx, eqCenterY - bh / 2, barW, bh, 2.5);
    ctx.fill();
  }
  ctx.restore();

  // Title + Artist vertically centered between cover and EQ pill
  const textLeft = contentLeft + coverDim + 28;
  const availTitleW = Math.max(120, eqPillLeft - 24 - textLeft);
  const titleStr = (options.title || "Soundify").trim();
  const artistStr = (options.artist || "").trim();
  const textCenterY = headY + coverDim / 2;

  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.direction = hasRtlCharacters(titleStr) ? "rtl" : "ltr";
  ctx.fillStyle = textMain;
  ctx.font = `800 38px ${fontStackMain}`;
  ctx.fillText(titleStr, textLeft, textCenterY - 18, availTitleW);

  ctx.direction = hasRtlCharacters(artistStr) ? "rtl" : "ltr";
  ctx.fillStyle = textSub;
  ctx.font = `600 26px ${fontStackBody}`;
  ctx.fillText(artistStr, textLeft, textCenterY + 22, availTitleW);
  ctx.restore();

  // Subtle gradient hairline divider below header
  const dividerY = headY + coverDim + postCoverGap;
  ctx.save();
  const divGrad = ctx.createLinearGradient(contentLeft, dividerY, contentRight, dividerY);
  const divEdge = isLight ? "rgba(17,19,24,0)" : "rgba(255,255,255,0)";
  const divMid = isLight ? "rgba(17,19,24,0.14)" : "rgba(255,255,255,0.22)";
  divGrad.addColorStop(0, divEdge);
  divGrad.addColorStop(0.16, divMid);
  divGrad.addColorStop(0.84, divMid);
  divGrad.addColorStop(1, divEdge);
  ctx.strokeStyle = divGrad;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(contentLeft, dividerY);
  ctx.lineTo(contentRight, dividerY);
  ctx.stroke();
  ctx.restore();

  // 6. Centered Balanced Lyrics (no colliding quote mark)
  ctx.textBaseline = "top";
  let yCursor = dividerY + postDividerGap;
  const maxLyricY = cy + ch - footerHeight - 10;
  for (let i = 0; i < measuredBlocks.length; i++) {
    const blk = measuredBlocks[i];
    const item = options.lines[i];
    if (yCursor >= maxLyricY) break;

    const rtl = hasRtlCharacters(item.text);
    ctx.direction = rtl ? "rtl" : "ltr";
    ctx.textAlign = "center";

    ctx.save();
    if (!isLight) {
      ctx.shadowColor = "rgba(0,0,0,0.38)";
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 3;
    }
    ctx.fillStyle = textMain;
    ctx.font = `800 ${chosenPreset.mainPx}px ${fontStackMain}`;
    for (const wl of blk.textLines) {
      if (yCursor >= maxLyricY) break;
      ctx.fillText(wl, centerX, yCursor, lyricMaxW);
      yCursor += chosenPreset.mainLH;
    }
    ctx.restore();

    if (blk.transLines.length > 0 && item.translation) {
      yCursor += chosenPreset.transGap;
      const tRtl = hasRtlCharacters(item.translation);
      ctx.direction = tRtl ? "rtl" : "ltr";
      ctx.textAlign = "center";
      ctx.fillStyle = textSub;
      ctx.font = `500 ${chosenPreset.transPx}px ${fontStackBody}`;
      for (const tw of blk.transLines) {
        if (yCursor >= maxLyricY) break;
        ctx.fillText(tw, centerX, yCursor, lyricMaxW);
        yCursor += chosenPreset.transLH;
      }
    }
    yCursor += chosenPreset.lineGap;
  }

  // 7. Editorial Footer Row: Full-Width Slim Progress Track + Playhead Dot + Logo Left / LYRICS Badge Right
  const barTrackW = lyricMaxW;
  const barLeft = contentLeft;
  const footerBarY = cy + ch - 118;
  drawRoundedRect(ctx, barLeft, footerBarY, barTrackW, 6, 3);
  ctx.fillStyle = isLight ? "rgba(0,0,0,0.11)" : "rgba(255,255,255,0.20)";
  ctx.fill();

  const fillW = Math.round(barTrackW * 0.42);
  drawRoundedRect(ctx, barLeft, footerBarY, fillW, 6, 3);
  ctx.fillStyle = isLight ? "#111318" : "#ffffff";
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(barLeft + fillW, footerBarY + 3, 8, 0, Math.PI * 2);
  ctx.fillStyle = isLight ? "#111318" : "#ffffff";
  if (!isLight) {
    ctx.shadowColor = "rgba(255,255,255,0.72)";
    ctx.shadowBlur = 12;
  }
  ctx.fill();
  ctx.restore();

  ctx.direction = "ltr";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const footY = cy + ch - 76;
  ctx.font = `700 26px ${fontStackMain}`;
  const logoSize = logoImg ? 32 : 0;
  const gap = logoImg ? 12 : 0;
  if (logoImg) {
    drawTintedLogo(ctx, logoImg, contentLeft, footY, logoSize, isLight ? "#111318" : "#ffffff");
  }
  ctx.fillStyle = isLight ? "#111318" : "rgba(246,248,252,0.92)";
  ctx.fillText("Soundify", contentLeft + logoSize + gap, footY + logoSize / 2 + 1);

  const badgeW = 114;
  const badgeH = 34;
  const badgeLeft = contentRight - badgeW;
  const badgeTop = footY + (logoSize - badgeH) / 2;
  drawRoundedRect(ctx, badgeLeft, badgeTop, badgeW, badgeH, 17);
  ctx.fillStyle = isLight ? "rgba(17,19,24,0.06)" : "rgba(255,255,255,0.11)";
  ctx.fill();
  ctx.textAlign = "center";
  ctx.font = `700 18px ${fontStackMain}`;
  ctx.fillStyle = isLight ? "rgba(17,19,24,0.68)" : "rgba(244,245,250,0.78)";
  ctx.fillText("LYRICS", badgeLeft + badgeW / 2, badgeTop + badgeH / 2 + 1);
  ctx.textBaseline = "top";

  return canvas.toDataURL("image/png");
}
