import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Extracts all `{ ... }` blocks whose header immediately preceding `{` matches `headerPattern`.
 * Handles nested braces cleanly so `@media` / `@supports` blocks are inspected as complete units.
 */
function extractCssBlocks(css: string, headerPattern: RegExp): Array<{ header: string; body: string }> {
  const clean = stripCssComments(css);
  const results: Array<{ header: string; body: string }> = [];
  let cursor = 0;

  while (cursor < clean.length) {
    const openIdx = clean.indexOf("{", cursor);
    if (openIdx === -1) break;

    // Header starts after the previous `}` or `;` (at depth 0)
    let headerStart = openIdx - 1;
    while (headerStart >= 0 && clean[headerStart] !== "}" && clean[headerStart] !== ";") {
      headerStart -= 1;
    }
    const header = clean.slice(headerStart + 1, openIdx).trim();

    let depth = 1;
    let i = openIdx + 1;
    while (i < clean.length && depth > 0) {
      if (clean[i] === "{") depth += 1;
      else if (clean[i] === "}") depth -= 1;
      i += 1;
    }

    const body = clean.slice(openIdx + 1, i - 1);
    if (headerPattern.test(header)) {
      results.push({ header, body });
    }
    cursor = i;
  }

  return results;
}

describe("v1.3.41 balanced frosted liquid-glass sheet backgrounds & WebView polish", () => {
  it("defines 4-layer frosted liquid-glass sheet rules for Dark and Light modes and removes mobile matte overrides at rest", () => {
    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");
    const cleanCss = stripCssComments(lgCss);

    // 1. Four-layer glass variables & surface properties:
    //    (a) Frost (blur + saturate + brightness, webkit prefix), (b) Translucent tint/gradient,
    //    (c) Lit hairline rim + masked 1px specular ::before ring + top highlight, (d) Layered depth shadow
    expect(cleanCss).toContain("--sf-lg-sheet-bg:");
    expect(cleanCss).toContain("linear-gradient(");
    expect(cleanCss).toContain("--sf-lg-sheet-border:");
    expect(cleanCss).toContain("--sf-lg-sheet-border-top:");
    expect(cleanCss).toContain("--sf-lg-sheet-rim:");
    expect(cleanCss).toContain("--sf-lg-sheet-shadow:");
    expect(cleanCss).toContain("--sf-lg-sheet-scrim:");
    expect(cleanCss).toContain("inset 0 1.5px 0");

    expect(cleanCss).toMatch(/backdrop-filter:\s*blur\(var\(--lg-blur,\s*24px\)\)\s*saturate\([^)]+\)(?:\s*brightness\([^)]+\))?\s*!important;/);
    expect(cleanCss).toMatch(/-webkit-backdrop-filter:\s*blur\(var\(--lg-blur,\s*24px\)\)\s*saturate\([^)]+\)(?:\s*brightness\([^)]+\))?\s*!important;/);
    expect(cleanCss).toContain("background: var(--sf-lg-sheet-bg) !important;");
    expect(cleanCss).toContain("border-color: var(--sf-lg-sheet-border) !important;");
    expect(cleanCss).toContain("border-top-color: var(--sf-lg-sheet-border-top) !important;");
    expect(cleanCss).toContain("box-shadow: var(--sf-lg-sheet-shadow) !important;");

    // Unified sheet & menu selector coverage (including unmodified sheets/menus via shared CSS selectors)
    for (const selectorFragment of [
      ".sf-lg-sheet-surface",
      ".sf-dialog",
      ".sf-picker-dialog > .sf-picker-sheet",
      ".sf-device-picker-dialog > div:not([data-sheet-backdrop=\"true\"])",
      ".sf-update-dialog > div:not([data-sheet-backdrop=\"true\"])",
      ".sf-artist-picker-dialog > div > div:not([data-sheet-backdrop=\"true\"])",
      '[aria-labelledby="download-sheet-title"] > div:not(.sf-backdrop-in)',
      ".sf-lg-glass-menu",
      ".sf-lg-menu-glass",
    ]) {
      expect(cleanCss, selectorFragment).toContain(selectorFragment);
    }

    // Safe positioning & isolation: non-<dialog> frosted surfaces get position: relative (no !important, preserving Menu fixed positioning & UA <dialog> centering)
    const relativePosBlock = extractCssBlocks(lgCss, /:is\([\s\S]*\.sf-lg-menu-glass[\s\S]*\):not\(dialog\)/).find((b) =>
      b.body.includes("position: relative;"),
    );
    expect(relativePosBlock).toBeDefined();
    expect(relativePosBlock!.body).not.toContain("!important");

    // Masked 1px specular ::before rim ring on all frosted sheets/dialogs/menus + standalone :has(> div.rounded-t-3xl)
    const rimBlocks = extractCssBlocks(lgCss, /::before$/).filter(
      (b) => b.body.includes("var(--sf-lg-sheet-rim)") && b.body.includes("mask-composite: exclude"),
    );
    expect(rimBlocks.length).toBeGreaterThanOrEqual(2);
    const coreRimBlock = rimBlocks.find((b) => b.header.includes(".sf-lg-sheet-surface::before"));
    const profileRimBlock = rimBlocks.find((b) => b.header.includes('[role="dialog"]:has(> div.rounded-t-3xl) > div.rounded-t-3xl::before'));
    expect(coreRimBlock).toBeDefined();
    expect(profileRimBlock).toBeDefined();
    for (const rimSelector of [
      ".sf-lg-sheet-surface::before",
      ".sf-dialog::before",
      ".sf-picker-dialog > .sf-picker-sheet::before",
      '.sf-device-picker-dialog > div:not([data-sheet-backdrop="true"])::before',
      '.sf-update-dialog > div:not([data-sheet-backdrop="true"])::before',
      '.sf-artist-picker-dialog > div > div:not([data-sheet-backdrop="true"])::before',
      '[aria-labelledby="download-sheet-title"] > div:not(.sf-backdrop-in)::before',
      ".sf-lg-glass-menu::before",
      ".sf-lg-menu-glass::before",
    ]) {
      expect(coreRimBlock!.header, rimSelector).toContain(rimSelector);
    }
    for (const block of [coreRimBlock!, profileRimBlock!]) {
      expect(block.body).toContain("padding: 1px;");
      expect(block.body).toContain("background: var(--sf-lg-sheet-rim);");
      expect(block.body).toContain("-webkit-mask-composite: xor;");
      expect(block.body).toContain("mask-composite: exclude;");
      expect(block.body).toContain("pointer-events: none;");
    }

    // Muted text contrast tokens inside frosted sheets (>= 4.5:1 even in worst-case Light/Dark crosses)
    expect(cleanCss).toContain("--sf-muted: #e2e4f0;");
    expect(cleanCss).toContain("--sf-muted: #18181b;");
    const lyricsSourcesContrastBlock = extractCssBlocks(
      lgCss,
      /\[data-testid="lyrics-sources-dialog"\]\s+:is\(/,
    ).find((b) => b.body.includes("#e2e4f0"));
    expect(lyricsSourcesContrastBlock).toBeDefined();
    for (const mutedClass of [
      ".text-white\\/45",
      ".text-white\\/50",
      ".text-white\\/55",
      ".text-white\\/65",
      ".text-white\\/70",
    ]) {
      expect(lyricsSourcesContrastBlock!.header, mutedClass).toContain(mutedClass);
    }
    expect(lyricsSourcesContrastBlock!.body).toMatch(/color:\s*#e2e4f0\s*!important;/);

    // Profile logout sheet (:has(> div.rounded-t-3xl)) contrast rule maps muted classes to var(--sf-muted)
    const profileContrastBlocks = extractCssBlocks(
      lgCss,
      /\[role="dialog"\]:has\(> div\.rounded-t-3xl\) > div\.rounded-t-3xl\s+:is\(/,
    );
    const profileContrastBlock = profileContrastBlocks.find((b) => b.body.includes("var(--sf-muted)"));
    expect(profileContrastBlock).toBeDefined();
    expect(profileContrastBlock!.header).toContain(".text-slate-500");
    expect(profileContrastBlock!.header).toContain(".text-slate-600");
    expect(profileContrastBlock!.header).toContain(".dark\\:text-zinc-400");
    expect(profileContrastBlock!.body).toMatch(/color:\s*var\(--sf-muted\)\s*!important;/);

    // Mobile/coarse-pointer media query MUST NOT force matte #12141c / #f8f9fc or strip blur on sheets at rest
    const mobileBlocks = extractCssBlocks(lgCss, /@media\s*\(max-width:\s*768px\)\s*,\s*\(pointer:\s*coarse\)/);
    expect(mobileBlocks.length).toBeGreaterThan(0);
    for (const block of mobileBlocks) {
      expect(block.body).not.toContain("#12141c");
      expect(block.body).not.toContain("#f8f9fc");
      expect(block.body).not.toMatch(/\.sf-picker-dialog[\s\S]*?backdrop-filter:\s*none/);
      expect(block.body).not.toMatch(/\.sf-device-picker-dialog[\s\S]*?backdrop-filter:\s*none/);
      expect(block.body).not.toMatch(/\.sf-update-dialog[\s\S]*?backdrop-filter:\s*none/);
    }
  });

  it("synchronizes Glisse --lg-* tokens across Dark, Light, descendant .dark scopes, and all 5 blocks in globals.css", () => {
    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");
    const globalsCss = readRepoFile("src/app/globals.css");
    const cleanLg = stripCssComments(lgCss);

    const syncedTokens = [
      "--lg-blur:",
      "--lg-surface:",
      "--lg-surface-edge:",
      "--lg-glass:",
      "--lg-rim-shine:",
      "--lg-edge:",
      "--lg-foreground:",
      "--lg-muted:",
      "--lg-shadow:",
    ];

    for (const token of syncedTokens) {
      expect(cleanLg, `liquidGlass.css ${token}`).toContain(token);
      expect(globalsCss, `globals.css ${token}`).toContain(token);
    }

    // Verify all 5 theme blocks in globals.css carry synchronized --lg-* tokens (including Android WebView light-dark())
    const globalsRootBlock = extractCssBlocks(globalsCss, /^:root$/).find((b) => b.body.includes("--lg-surface:"));
    const globalsPrefersDarkBlock = extractCssBlocks(globalsCss, /@media\s*\(prefers-color-scheme:\s*dark\)/).find((b) =>
      b.body.includes("--lg-surface:"),
    );
    const globalsDarkAttrBlock = extractCssBlocks(globalsCss, /:root\[data-theme="dark"\]/).find((b) =>
      b.body.includes("--lg-surface:"),
    );
    const globalsLightAttrBlock = extractCssBlocks(globalsCss, /:root\[data-theme="light"\]/).find((b) =>
      b.body.includes("--lg-surface:"),
    );
    const globalsLightDarkBlock = extractCssBlocks(globalsCss, /@supports\s*\(color:\s*light-dark\(white,\s*black\)\)/).find(
      (b) => b.body.includes("--lg-surface:"),
    );
    for (const [name, blk] of [
      [":root", globalsRootBlock],
      ["prefers-color-scheme: dark", globalsPrefersDarkBlock],
      [":root[data-theme=dark]", globalsDarkAttrBlock],
      [":root[data-theme=light]", globalsLightAttrBlock],
      ["@supports light-dark()", globalsLightDarkBlock],
    ] as const) {
      expect(blk, `globals.css ${name}`).toBeDefined();
      for (const token of syncedTokens) {
        expect(blk!.body, `globals.css ${name} -> ${token}`).toContain(token);
      }
      expect(blk!.body, `globals.css ${name} -> 24px`).toContain("--lg-blur: 24px;");
    }

    // Dark scope (root dark + prefers-color-scheme dark + descendant forced-dark .dark sheets in Light mode)
    const rootDarkBlocks = extractCssBlocks(
      lgCss,
      /:root\[data-ui-skin="liquid-glass"\]\[data-resolved-theme="dark"\]/,
    ).filter((b) => b.body.includes("--lg-surface:") && b.body.includes("--sf-lg-sheet-bg:"));
    expect(rootDarkBlocks.length).toBeGreaterThan(0);

    const prefersDarkBlocks = extractCssBlocks(
      lgCss,
      /@media\s*\(prefers-color-scheme:\s*dark\)/,
    ).filter(
      (b) =>
        b.body.includes(':root[data-ui-skin="liquid-glass"]:not([data-theme="light"]):not([data-resolved-theme="light"])') &&
        b.body.includes("--lg-surface:") &&
        b.body.includes("--sf-lg-sheet-bg:"),
    );
    expect(prefersDarkBlocks.length).toBeGreaterThan(0);

    const descendantDarkBlocks = extractCssBlocks(
      lgCss,
      /:root\[data-ui-skin="liquid-glass"\][^,{]*\s(?::is\()?\.dark/,
    ).filter((b) => b.body.includes("--lg-surface:") && b.body.includes("--sf-lg-sheet-bg:"));
    expect(descendantDarkBlocks.length).toBeGreaterThan(0);

    for (const darkBlock of [...rootDarkBlocks, ...prefersDarkBlocks, ...descendantDarkBlocks]) {
      for (const token of syncedTokens) {
        expect(darkBlock.body, `dark block -> ${token}`).toContain(token);
      }
      expect(darkBlock.body).toContain("rgba(24, 28, 42, 0.58)");
      expect(darkBlock.body).toContain("rgba(12, 15, 24, 0.66)");
      expect(darkBlock.body).toContain("--sf-lg-sheet-scrim: rgba(4, 6, 14, 0.36);");
      expect(darkBlock.body).toContain("--lg-muted: rgba(248, 248, 255, 0.88);");
      expect(darkBlock.body).toContain("--sf-lg-sheet-rim:");
    }

    // Default Light --sf-lg-sheet-* & --lg-* baseline tokens on :root[data-ui-skin="liquid-glass"]
    const rootBaselineBlock = extractCssBlocks(lgCss, /^:root\[data-ui-skin="liquid-glass"\]$/).find((b) =>
      b.body.includes("--sf-lg-sheet-bg:"),
    );
    expect(rootBaselineBlock).toBeDefined();
    for (const sheetToken of [
      ...syncedTokens,
      "--sf-lg-sheet-bg:",
      "--sf-lg-sheet-border:",
      "--sf-lg-sheet-border-top:",
      "--sf-lg-sheet-rim:",
      "--sf-lg-sheet-shadow:",
      "--sf-lg-sheet-scrim:",
    ]) {
      expect(rootBaselineBlock!.body, sheetToken).toContain(sheetToken);
    }
    expect(rootBaselineBlock!.body).toContain("rgba(255, 255, 255, 0.62)");
    expect(rootBaselineBlock!.body).toContain("rgba(242, 245, 252, 0.70)");
    expect(rootBaselineBlock!.body).toContain("--sf-lg-sheet-scrim: rgba(15, 23, 42, 0.24);");
    expect(rootBaselineBlock!.body).toContain("--lg-muted: #18181b;");

    // Light scope (root light excluding .dark)
    const lightTokenBlocks = extractCssBlocks(
      lgCss,
      /:root\[data-ui-skin="liquid-glass"\]\[data-resolved-theme="light"\]/,
    );
    const lightTokenBlock = lightTokenBlocks.find((b) => b.body.includes("--lg-surface:") && b.body.includes("--sf-lg-sheet-bg:"));
    expect(lightTokenBlock).toBeDefined();
    for (const token of syncedTokens) {
      expect(lightTokenBlock!.body, `light block -> ${token}`).toContain(token);
    }
    expect(lightTokenBlock!.body).toContain("rgba(255, 255, 255, 0.62)");
    expect(lightTokenBlock!.body).toContain("rgba(242, 245, 252, 0.70)");
    expect(lightTokenBlock!.body).toContain("--lg-muted: #18181b;");
  });

  it("keeps blur during entry and drag and solid fallbacks for reduced-transparency, contrast, and @supports not", () => {
    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");
    const cleanLg = stripCssComments(lgCss);

    expect(lgCss).not.toContain('[data-sheet-moving="true"]');

    // The same selectors must match both moving and settled sheets.
    const frostedBlurBlocks = extractCssBlocks(lgCss, /:root\[data-ui-skin="liquid-glass"\]/).filter(
      (b) =>
        b.body.includes("backdrop-filter: blur(var(--lg-blur") &&
        (b.header.includes(".sf-lg-sheet-surface") || b.header.includes("div.rounded-t-3xl")),
    );
    expect(frostedBlurBlocks.length).toBeGreaterThanOrEqual(2);
    const coreBlurBlock = frostedBlurBlocks.find((b) => b.header.includes(".sf-lg-sheet-surface"));
    expect(coreBlurBlock).toBeDefined();
    for (const surfaceSelector of [
      '.sf-lg-sheet-surface',
      '.sf-dialog',
      '.sf-picker-dialog > .sf-picker-sheet',
      '.sf-device-picker-dialog > div:not([data-sheet-backdrop="true"])',
      '.sf-update-dialog > div:not([data-sheet-backdrop="true"])',
      '.sf-artist-picker-dialog > div > div:not([data-sheet-backdrop="true"])',
      '[aria-labelledby="download-sheet-title"] > div:not(.sf-backdrop-in)',
      '.sf-lg-glass-menu',
      '.sf-lg-menu-glass',
    ]) {
      expect(coreBlurBlock!.header, surfaceSelector).toContain(surfaceSelector);
    }
    const profileBlurBlock = frostedBlurBlocks.find((b) => b.header.includes("div.rounded-t-3xl"));
    expect(profileBlurBlock).toBeDefined();
    expect(profileBlurBlock!.header).toContain(':has(> div.rounded-t-3xl) > div.rounded-t-3xl');

    const reducedTransparencyBlocks = extractCssBlocks(lgCss, /@media\s*\(prefers-reduced-transparency:\s*reduce\)/);
    const highContrastBlocks = extractCssBlocks(lgCss, /@media\s*\(prefers-contrast:\s*more\)/);
    const unsupportedBlurBlocks = extractCssBlocks(lgCss, /@supports\s+not\s*\(/);

    expect(reducedTransparencyBlocks.length).toBeGreaterThan(0);
    expect(highContrastBlocks.length).toBeGreaterThan(0);
    expect(unsupportedBlurBlocks.some((b) => b.header.includes("backdrop-filter"))).toBe(true);

    const fallbackBodies = [
      ...reducedTransparencyBlocks,
      ...highContrastBlocks,
      ...unsupportedBlurBlocks.filter((b) => b.header.includes("backdrop-filter")),
    ].map((b) => b.body);

    for (const body of fallbackBodies) {
      expect(body).toContain("backdrop-filter: none !important;");
      expect(body).toContain("-webkit-backdrop-filter: none !important;");
      expect(body).toContain("#12141c");
      expect(body).toContain("#f8f9fc");
      expect(body).toContain(".sf-lg-glass-menu");
      expect(body).toContain(".sf-lg-menu-glass");
      expect(body).toMatch(/\.sf-lg-glass-menu:not\(\.dark\):not\(\.dark \*\)/);
      expect(body).toMatch(/\.sf-lg-menu-glass:not\(\.dark\):not\(\.dark \*\)/);
      // All 3 fallback blocks must hide ::before specular rim on core sheets/menus and standalone :has(...)
      expect(body).toContain(".sf-lg-menu-glass::before");
      expect(body).toContain("div.rounded-t-3xl::before");
      expect(body).toContain("content: none !important;");
      expect(body).toContain("display: none !important;");
      // Light fallback must exclude forced-dark .dark and .sf-device-picker-dialog scopes
      expect(body).toMatch(/:not\(\.dark\)/);
      expect(body).toMatch(/:not\(\.sf-device-picker-dialog\)/);
    }

    // Classic mode fallback in globals.css remains intact
    expect(globalsCssSupportsReducedTransparency(readRepoFile("src/app/globals.css"))).toBe(true);
    expect(cleanLg.length).toBeGreaterThan(0);
  });

  it("eliminates nested backdrop-filter stacks on scrims, ::backdrop, sheet descendants, and isolates :has(...) rules", () => {
    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");
    const cleanLg = stripCssComments(lgCss);

    // 1. Element scrims disable blur
    const scrimBlocks = extractCssBlocks(lgCss, /\[data-sheet-backdrop="true"\]/);
    expect(scrimBlocks.length).toBeGreaterThan(0);
    expect(scrimBlocks.some((b) => b.body.includes("backdrop-filter: none !important") && b.body.includes("-webkit-backdrop-filter: none !important"))).toBe(true);
    expect(cleanLg).toContain(".sf-lg-sheet-backdrop");
    expect(cleanLg).toContain('[aria-labelledby="download-sheet-title"] > .sf-backdrop-in');

    // 2. Native ::backdrop disables blur, preserves custom backdrop transparency, and includes calibrated literal fallbacks before var()
    const backdropBlocks = extractCssBlocks(lgCss, /::backdrop/);
    expect(backdropBlocks.length).toBeGreaterThan(0);
    expect(backdropBlocks.some((b) => b.body.includes("backdrop-filter: none !important"))).toBe(true);
    expect(backdropBlocks.some((b) => b.body.includes("background: rgba(15, 23, 42, 0.24);") && b.body.includes("background: var(--sf-lg-sheet-scrim, rgba(15, 23, 42, 0.24));"))).toBe(true);
    expect(backdropBlocks.some((b) => b.body.includes("background: rgba(4, 6, 14, 0.36);") && b.body.includes("background: var(--sf-lg-sheet-scrim, rgba(4, 6, 14, 0.36));"))).toBe(true);
    expect(cleanLg).toMatch(/dialog\.sf-picker-dialog\[data-custom-backdrop="true"\]::backdrop\s*\{\s*background:\s*transparent;/);

    // 3. :has(> div.rounded-t-3xl) rules MUST be in standalone blocks (never comma-grouped with core selectors)
    const hasBlocks = extractCssBlocks(lgCss, /:has\(/);
    expect(hasBlocks.length).toBeGreaterThanOrEqual(2);
    for (const hb of hasBlocks) {
      expect(hb.header).toContain('[role="dialog"]:has(> div.rounded-t-3xl)');
      expect(hb.header).not.toContain(".sf-lg-sheet-surface");
      expect(hb.header).not.toContain(".sf-picker-dialog");
      expect(hb.header).not.toContain(".sf-device-picker-dialog");
      expect(hb.header).not.toContain(".sf-update-dialog");
      expect(hb.header).not.toContain(".sf-dialog");
    }
    expect(hasBlocks.some((b) => !/\)\s*>\s*div\.rounded-t-3xl/.test(b.header) && b.body.includes("backdrop-filter: none !important"))).toBe(true);
    expect(hasBlocks.some((b) => /\)\s*>\s*div\.rounded-t-3xl/.test(b.header) && b.body.includes("var(--sf-lg-sheet-bg)"))).toBe(true);

    // 4. Descendant blur & Glisse/glass controls inside frosted sheets neutralize nested backdrop-filter
    const descendantBlurBlocks = extractCssBlocks(
      lgCss,
      /(\.sf-lg-sheet-surface|\.sf-picker-sheet|\.sf-lg-glass-menu|div\.rounded-t-3xl)[\s\S]*(\[class\*="backdrop-blur-"\]|\.sf-lg-segmented-glass|\.sf-lg-segmented-pill|\.sf-btn|\.sf-lg-pill-glass|\.lg-glass)/,
    );
    expect(descendantBlurBlocks.length).toBeGreaterThanOrEqual(2);
    const coreDescendantBlock = descendantBlurBlocks.find((b) => b.header.includes(".sf-lg-sheet-surface"));
    const profileDescendantBlock = descendantBlurBlocks.find((b) => b.header.includes(":has(> div.rounded-t-3xl) > div.rounded-t-3xl"));
    expect(coreDescendantBlock).toBeDefined();
    expect(coreDescendantBlock!.header).toContain(".sf-lg-menu-glass");
    expect(profileDescendantBlock).toBeDefined();
    for (const block of [coreDescendantBlock!, profileDescendantBlock!]) {
      for (const control of [
        '[class*="backdrop-blur-"]',
        ".sf-lg-segmented-glass",
        ".sf-lg-segmented-pill",
        ".sf-btn",
        ".sf-lg-pill-glass",
        ".lg-glass",
        ".lg-switch-thumb",
        ".lg-slider-thumb",
        ".lg-tab-lens",
        ".sf-lg-switch-thumb",
      ]) {
        expect(block.header, `${block.header} -> ${control}`).toContain(control);
      }
      expect(block.body).toContain("backdrop-filter: none !important;");
      expect(block.body).toContain("-webkit-backdrop-filter: none !important;");
    }
  });

  it("aligns clean sheet/modal components with sf-lg-sheet-surface/sf-lg-glass-menu, contrast & zero scrim blur", () => {
    // 1. All sheet/modal components attach sf-lg-sheet-surface (including Milestone 2 sheets/modals)
    for (const rel of [
      "src/components/AudioEffectsSheet.tsx",
      "src/components/DownloadActionSheet.tsx",
      "src/components/PlaylistPickerSheet.tsx",
      "src/components/ReplayModal.tsx",
      "src/components/LyricShareStudioModal.tsx",
      "src/components/LyricsPanel.tsx",
      "src/components/AppUpdateDialog.tsx",
      "src/components/ConnectedPlaylistDetailModal.tsx",
      "src/liquidglass/LiquidGlassArtistPickerSheet.tsx",
      "src/components/DevicePickerPopover.tsx",
      "src/liquidglass/LiquidGlassSettingsCard.tsx",
      "src/app/library/page.tsx",
      "src/app/settings/page.tsx",
    ]) {
      const src = readRepoFile(rel);
      expect(src, rel).toContain("sf-lg-sheet-surface");
    }

    // 2. Scrim backdrop-blur-* removed from clean modals/menus; sf-lg-sheet-backdrop & relative overflow-hidden attached
    for (const rel of [
      "src/components/AudioEffectsSheet.tsx",
      "src/components/DownloadActionSheet.tsx",
      "src/components/PlaylistPickerSheet.tsx",
      "src/components/ReplayModal.tsx",
      "src/liquidglass/LiquidGlassSettingsCard.tsx",
      "src/app/library/page.tsx",
      "src/app/settings/page.tsx",
    ]) {
      const src = readRepoFile(rel);
      expect(src, rel).toContain("sf-lg-sheet-backdrop");
      expect(src, rel).not.toMatch(/role="dialog"[\s\S]{0,240}backdrop-blur-/);
    }

    // AudioEffectsSheet separates inner scroll container from sf-lg-sheet-surface so ::before rim stays pinned while scrolling
    const audioEffectsSrc = readRepoFile("src/components/AudioEffectsSheet.tsx");
    expect(audioEffectsSrc).toMatch(/className="sf-picker-sheet sf-lg-sheet-surface[^"]*flex flex-col overflow-hidden/);
    expect(audioEffectsSrc).toContain("{...dragHandlers}");
    expect(audioEffectsSrc).toContain("flex-1 min-h-0 overflow-y-auto overscroll-contain");

    // DownloadActionSheet attaches sf-lg-sheet-surface relative overflow-hidden & strips nested backdrop-blur-xl / backdrop-blur-md inside sheet
    const downloadSheetSrc = readRepoFile("src/components/DownloadActionSheet.tsx");
    expect(downloadSheetSrc).toContain("sf-lg-sheet-surface relative overflow-hidden");
    expect(downloadSheetSrc).not.toContain("backdrop-blur-xl");
    expect(downloadSheetSrc).not.toContain("backdrop-blur-md");

    // PlaylistPickerSheet & ReplayModal attach sf-lg-sheet-surface + overflow-hidden
    const playlistPickerSrc = readRepoFile("src/components/PlaylistPickerSheet.tsx");
    expect(playlistPickerSrc).toContain("sf-picker-sheet sf-lg-sheet-surface relative overflow-hidden");
    const replayModalSrc = readRepoFile("src/components/ReplayModal.tsx");
    expect(replayModalSrc).toMatch(/className="sf-picker-sheet sf-lg-sheet-surface[^"]*overflow-hidden/);

    // LyricsPanel: LyricsSourcesDialog has sf-lg-sheet-surface relative + overflow-hidden; full-screen isModal omits nested backdrop-blur-* on sync bar & resume pill
    const lyricsPanelSrc = readRepoFile("src/components/LyricsPanel.tsx");
    const lyricsSourcesSheetMatch = lyricsPanelSrc.match(
      /<LyricsSourcesDialog open=\{showSourcesModal\}[\s\S]{0,160}className="([^"]+)"/,
    );
    expect(lyricsSourcesSheetMatch).not.toBeNull();
    const lyricsSourcesClasses = lyricsSourcesSheetMatch![1].split(/\s+/);
    expect(lyricsSourcesClasses).toContain("sf-lg-sheet-surface");
    expect(lyricsSourcesClasses).toContain("relative");
    expect(lyricsSourcesClasses).toContain("overflow-hidden");
    expect(lyricsPanelSrc).toMatch(/showSyncBar[\s\S]{0,240}isModal\s*\?\s*"bg-white\/\[0\.08\] border-white\/\[0\.16\] shadow-\[inset_0_1px_0_rgba\(255,255,255,0\.20\)\]"/);
    expect(lyricsPanelSrc).toMatch(/scrollToActiveLyric\(\);[\s\S]{0,400}isModal\s*\?\s*"bg-\[#151822\]\/94 text-white border border-white\/22 shadow-\[0_10px_28px_rgba\(0,0,0,0\.48\),inset_0_1px_0_rgba\(255,255,255,0\.20\)\]/);

    // LyricShareStudioModal attaches relative & overflow-hidden on sf-lg-sheet-surface
    const shareStudioSrc = readRepoFile("src/components/LyricShareStudioModal.tsx");
    expect(shareStudioSrc).toContain("sf-picker-sheet sf-lg-sheet-surface relative");
    expect(shareStudioSrc).toContain("overflow-hidden");

    // AuthDialog clips ::before specular rim on sf-dialog & uses inner scroll container
    const authDialogSrc = readRepoFile("src/components/AuthDialog.tsx");
    expect(authDialogSrc).toContain('className="sf-dialog overflow-hidden"');
    expect(authDialogSrc).toContain("max-h-[85dvh] overflow-y-auto overscroll-contain");

    // AppUpdateDialog keeps backdrop-blur-md token on [data-sheet-backdrop="true"] scrim (guarded at runtime by CSS override)
    const updSrc = readRepoFile("src/components/AppUpdateDialog.tsx");
    expect(updSrc).toContain('data-sheet-backdrop="true"');
    expect(updSrc).toContain("backdrop-blur-md");

    // ConnectedPlaylistDetailModal must never re-introduce live blur-xl image filter
    const playlistModalSrc = readRepoFile("src/components/ConnectedPlaylistDetailModal.tsx");
    expect(playlistModalSrc).not.toContain("blur-xl");

    // LiquidGlassNowPlaying: Track Options, Song Info & Lyrics Offset use relative overflow-hidden .sf-lg-glass-menu; Track Options separates scroll container; remote pill has specular catchlight
    const npSrc = readRepoFile("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(npSrc).not.toContain("bg-[#141418]/95");
    expect(npSrc).toMatch(/aria-label="Track Options"[\s\S]{0,420}className="sf-lg-glass-menu sf-lg-menu-pop relative overflow-hidden/);
    expect(npSrc).toMatch(/key=\{contextMenuPage\} className="sf-lg-subview-in max-h-\[85dvh\] overflow-y-auto overscroll-contain/);
    expect(npSrc).toMatch(/aria-label=\{lang === "fa" \? "اطلاعات آهنگ" : "Song Info"\}[\s\S]{0,420}sf-lg-glass-menu sf-lg-menu-pop relative[\s\S]{0,160}overflow-hidden/);
    expect(npSrc).toMatch(/aria-label=\{t\("lyricsSyncOffset"\)\}[\s\S]{0,420}sf-lg-glass-menu relative overflow-hidden/);
    expect(npSrc).toMatch(/data-testid="nowplaying-bottom-remote-pill"[\s\S]{0,220}inset_0_1px_0_rgba\(255,255,255,0\.28\)/);
    expect(npSrc).not.toMatch(/aria-label="Track Options"[\s\S]{0,200}backdrop-blur-/);
    expect(npSrc).not.toMatch(/aria-label=\{lang === "fa" \? "اطلاعات آهنگ" : "Song Info"\}[\s\S]{0,200}backdrop-blur-/);
    expect(npSrc).not.toMatch(/aria-label=\{t\("lyricsSyncOffset"\)\}[\s\S]{0,200}backdrop-blur-/);

    // LiquidGlassArtistSheet quick action menu uses relative + overflow-hidden, drops backdrop-blur-sm, and uses adaptive Light/Dark text & dividers
    const artistSheetSrc = readRepoFile("src/liquidglass/LiquidGlassArtistSheet.tsx");
    expect(artistSheetSrc).not.toMatch(/Quick Action Sheet for Artist[\s\S]{0,280}backdrop-blur-/);
    const artistMenuMatch = artistSheetSrc.match(/className="([^"]*sf-lg-glass-menu[^"]*)"/);
    expect(artistMenuMatch).not.toBeNull();
    const artistMenuClasses = artistMenuMatch![1];
    expect(artistMenuClasses).toContain("relative");
    expect(artistMenuClasses).toContain("overflow-hidden");
    expect(artistMenuClasses).toContain("text-slate-900 dark:text-white");
    expect(artistMenuClasses).toContain("divide-slate-900/10 dark:divide-white/10");
    // Ensure no bare `text-white` token (without `dark:` prefix) appears in the menu's className
    expect(artistMenuClasses.split(/\s+/)).not.toContain("text-white");

    // LiquidGlassSettingsCard, library/page.tsx & settings/page.tsx attach relative overflow-hidden to sf-lg-sheet-surface modals
    expect(readRepoFile("src/liquidglass/LiquidGlassSettingsCard.tsx")).toContain("sf-lg-sheet-surface relative overflow-hidden");
    const librarySrc = readRepoFile("src/app/library/page.tsx");
    expect(librarySrc.match(/sf-lg-sheet-surface relative overflow-hidden/g)?.length).toBe(2);
    const settingsSrc = readRepoFile("src/app/settings/page.tsx");
    expect(settingsSrc.match(/sf-lg-sheet-surface relative overflow-hidden/g)?.length).toBe(2);

    // search/page.tsx: delegates autocomplete listbox to redesigned SearchAutocompletePanel (no double-glass glare); Global Access modal uses sf-dialog overflow-hidden + inner scroll + Light-safe card contrast
    const searchSrc = readRepoFile("src/app/search/page.tsx");
    expect(searchSrc).toContain("<SearchAutocompletePanel");
    const acPanelSrc = readRepoFile("src/components/SearchAutocompletePanel.tsx");
    expect(acPanelSrc).toMatch(/role="listbox"[\s\S]{0,200}sf-autocomplete-in relative/);
    expect(searchSrc).toMatch(/aria-labelledby="global-access-dialog-title"[\s\S]{0,120}sf-dialog overflow-hidden/);
    expect(searchSrc).toMatch(/aria-labelledby="global-access-dialog-title"[\s\S]{0,300}max-h-\[85dvh\] overflow-y-auto overscroll-contain/);
    expect(searchSrc).toMatch(/aria-labelledby="global-access-dialog-title"[\s\S]{0,1800}bg-black\/\[0\.04\] dark:bg-white\/\[0\.04\] border border-black\/\[0\.08\] dark:border-white\/\[0\.08\]/);
    expect(searchSrc).toMatch(/aria-labelledby="global-access-dialog-title"[\s\S]{0,2600}border-black\/\[0\.06\] dark:border-white\/\[0\.06\]/);
    expect(searchSrc).toMatch(/aria-labelledby="global-access-dialog-title"[\s\S]{0,2600}text-\[var\(--sf-text\)\]/);
  });

  it("matches mobile updater sheet frost/rim strictly to bottom navbar pill with top-only border", () => {
    const updSrc = readRepoFile("src/components/AppUpdateDialog.tsx");
    expect(updSrc).toContain("border-t sm:border");

    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");
    const mobileStart = lgCss.indexOf("@media (max-width: 639px)");
    expect(mobileStart).toBeGreaterThan(-1);
    const mobileSlice = lgCss.slice(mobileStart, mobileStart + 1600);
    expect(mobileSlice).toContain("rgba(28, 30, 38, 0.44) 0%, rgba(16, 17, 23, 0.56) 100%");
    expect(mobileSlice).toContain("--lg-blur: 20px;");
    expect(mobileSlice).toContain("inset 0 0.75px 0 rgba(255, 255, 255, 0.24)");
    expect(mobileSlice).toContain('[data-resolved-theme="light"] .sf-update-dialog > .sf-lg-sheet-surface');
    expect(mobileSlice).toContain('[data-theme="light"] .sf-update-dialog > .sf-lg-sheet-surface');
    expect(mobileSlice).toContain("rgba(255, 255, 255, 0.66) 0%, rgba(245, 247, 252, 0.74) 100%");
    expect(mobileSlice).toContain("--lg-blur: 22px;");
    expect(mobileSlice).toContain("inset 0 1px 0 rgba(255, 255, 255, 0.96)");
    expect(mobileSlice).toContain(".sf-update-dialog > .sf-lg-sheet-surface::before");
    expect(mobileSlice).toContain("content: none !important;");
  });
});

function globalsCssSupportsReducedTransparency(globalsCss: string): boolean {
  const blocks = extractCssBlocks(globalsCss, /@media\s*\(prefers-reduced-transparency:\s*reduce\)/);
  return blocks.some((b) => b.body.includes("backdrop-filter: none"));
}
