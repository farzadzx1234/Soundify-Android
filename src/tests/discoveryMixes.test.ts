import { expect, it } from "vitest";
import { sequenceMix } from "@/lib/discoveryMixes";

it("preserves chart ranking, rotates collections daily and removes duplicate recordings", () => {
  const song = (id: number) => ({ id, title: String(id), artist: "Test", duration: 150, cover: "" });
  const a = [song(1), song(2), song(3)];
  const b = [song(2), song(4)];
  expect(sequenceMix([a], true, 1)).toEqual(a);
  expect(sequenceMix([a, b], false, 1).map(t => t.id)).toEqual([2,4,3,1]);
  expect(sequenceMix([[], b], false, 0)).toEqual(b);
});
