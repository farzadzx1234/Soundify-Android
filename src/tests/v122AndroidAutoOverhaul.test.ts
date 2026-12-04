import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { dispatchMediaAction, type MediaSessionActionHandler } from "@/lib/androidMediaSession";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Android Auto Flagship Overhaul (v1.2.2)", () => {
  it("provides all 14 valid monochrome Android Auto vector drawable icons", () => {
    const iconFiles = [
      "ic_auto_home.xml",
      "ic_auto_library.xml",
      "ic_auto_downloads.xml",
      "ic_auto_queue.xml",
      "ic_auto_playlist.xml",
      "ic_auto_heart_outline.xml",
      "ic_auto_heart_filled.xml",
      "ic_auto_shuffle_off.xml",
      "ic_auto_shuffle_on.xml",
      "ic_auto_repeat_off.xml",
      "ic_auto_repeat_all.xml",
      "ic_auto_repeat_one.xml",
      "ic_auto_radio.xml",
      "ic_auto_music_note.xml",
    ];
    for (const file of iconFiles) {
      const xml = readRepoFile(`android/app/src/main/res/drawable/${file}`);
      expect(xml).toContain("<vector");
      expect(xml).toContain('android:viewportWidth="24"');
      expect(xml).toContain("android:pathData=");
    }
  });

  it("declares SoundifyCarTheme and registers car.application.theme in AndroidManifest.xml", () => {
    const manifest = readRepoFile("android/app/src/main/AndroidManifest.xml");
    expect(manifest).toContain("com.google.android.gms.car.application.theme");
    expect(manifest).toContain("@style/SoundifyCarTheme");

    const styles = readRepoFile("android/app/src/main/res/values/styles.xml");
    expect(styles).toContain('name="SoundifyCarTheme"');
    expect(styles).toContain("#0B0B0F");
  });

  it("configures 4 root tabs, Grid cards, Group titles, CommandButtons, and high-res artwork in Auto service", () => {
    const autoSvc = readRepoFile("android/app/src/main/java/com/soundify/app/media/SoundifyAutoBrowseService.java");
    expect(autoSvc).toContain('NODE_HOME = "soundify_home"');
    expect(autoSvc).toContain('NODE_LIBRARY = "soundify_library"');
    expect(autoSvc).toContain('NODE_DOWNLOADS = "soundify_downloads"');
    expect(autoSvc).toContain('NODE_QUEUE = "soundify_queue"');
    expect(autoSvc).toContain("EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM");
    expect(autoSvc).toContain("EXTRAS_KEY_CONTENT_STYLE_GROUP_TITLE");
    expect(autoSvc).toContain("CMD_TOGGLE_LIKE");
    expect(autoSvc).toContain("CMD_TOGGLE_SHUFFLE");
    expect(autoSvc).toContain("CMD_CYCLE_REPEAT");
    expect(autoSvc).toContain("CMD_START_RADIO");
    expect(autoSvc).toContain("setCustomLayout(");
    expect(autoSvc).toContain("COMMAND_GET_TIMELINE");
    expect(autoSvc).toContain("setArtworkData(");
    expect(autoSvc).toContain("soundify_auto_catalog.json");

    const mediaSvc = readRepoFile("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(mediaSvc).toContain("cachedArtworkJpegBytes");
    expect(mediaSvc).toContain("toggleLikeFromCar");
    expect(mediaSvc).toContain("startSongRadioFromCar");
    expect(mediaSvc).toContain("setLikedStateFromApp");

    const plugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/MediaSessionPlugin.java");
    expect(plugin).toContain("public void syncAutoCatalog(");
    expect(plugin).toContain("public void updateLikeState(");
  });

  it("routes all new Android Auto custom actions cleanly in dispatchMediaAction", () => {
    const handler: MediaSessionActionHandler = {
      onPlayFromMediaId: vi.fn(),
      onSetShuffle: vi.fn(),
      onSetRepeatMode: vi.fn(),
      onToggleLike: vi.fn(),
      onStartSongRadio: vi.fn(),
    };

    dispatchMediaAction("playFromMediaId", { mediaId: "playlist:pl-1:track-09" }, handler);
    expect(handler.onPlayFromMediaId).toHaveBeenCalledWith("playlist:pl-1:track-09");

    dispatchMediaAction("setShuffle", { shuffle: true }, handler);
    expect(handler.onSetShuffle).toHaveBeenCalledWith(true);

    dispatchMediaAction("setRepeatMode", { repeatMode: "one" }, handler);
    expect(handler.onSetRepeatMode).toHaveBeenCalledWith("one");

    dispatchMediaAction("setRepeatMode", { repeatMode: "invalid" }, handler);
    expect(handler.onSetRepeatMode).toHaveBeenCalledWith("off");

    dispatchMediaAction("toggleLike", { trackId: "track-09" }, handler);
    expect(handler.onToggleLike).toHaveBeenCalledWith("track-09");

    dispatchMediaAction("startSongRadio", { trackId: "track-09" }, handler);
    expect(handler.onStartSongRadio).toHaveBeenCalledWith("track-09");
  });
});
