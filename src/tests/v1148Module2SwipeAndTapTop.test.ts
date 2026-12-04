import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Module 2: Swipe-to-Queue on track rows & Tap-to-Top on active bottom tabs", () => {
  it("exposes addToQueue, playNextInQueue, removeFromQueue and Undo toast in PlayerContext", () => {
    const player = readRepoFile("src/context/PlayerContext.tsx");
    expect(player).toContain("addToQueue:");
    expect(player).toContain("playNextInQueue:");
    expect(player).toContain("removeFromQueue:");
    expect(player).toContain("soundify-queue-toast");
    expect(player).toContain("useOptionalPlayer");
  });

  it("wires SwipeToQueueRow into ExternalTrackCard and VirtualizedTrackTable, and Tap-to-Top into AppShell + PrimaryTabsHost", () => {
    const swipeRow = readRepoFile("src/components/SwipeToQueueRow.tsx");
    expect(swipeRow).toContain("SWIPE_THRESHOLD_PX");
    expect(swipeRow).toContain("onPlayNext");
    expect(swipeRow).toContain("onAddToQueue");

    const extCard = readRepoFile("src/components/ExternalTrackCard.tsx");
    expect(extCard).toContain("<SwipeToQueueRow");

    const table = readRepoFile("src/components/VirtualizedTrackTable.tsx");
    expect(table).toContain("<SwipeToQueueRow");

    const shell = readRepoFile("src/components/AppShell.tsx");
    expect(shell).toContain("soundify-tab-reselect");

    const lgShell = readRepoFile("src/liquidglass/LiquidGlassShell.tsx");
    expect(lgShell).toContain("soundify-tab-reselect");

    const host = readRepoFile("src/components/PrimaryTabsHost.tsx");
    expect(host).toContain("soundify-tab-reselect");
    expect(host).toContain("window.scrollTo");
  });
});
