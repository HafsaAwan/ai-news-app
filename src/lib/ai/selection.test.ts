import { expect, test } from "vitest";
import { parseStoryId, parseStoryPair, selectStoryPair } from "./selection";

const first = "c7d13872-bb2f-4dd1-94a9-d66107a97f75";
const second = "53ba71a0-38ff-4ea5-a7d4-816403001002";

test("validates a single retry ID without accepting more than one", () => {
  expect(parseStoryId(first.toUpperCase())).toBe(first);
  expect(parseStoryId(first + "," + second)).toBeNull();
});

test("requires exactly two distinct story IDs", () => {
  expect(parseStoryPair(first + "," + second)).toEqual([first, second]);
  expect(parseStoryPair(first)).toBeNull();
  expect(parseStoryPair(first + ",invalid")).toBeNull();
  expect(parseStoryPair(first + "," + first.toUpperCase())).toBeNull();
  expect(parseStoryPair(first + "," + second + "," + first)).toBeNull();
});

test("selects the same stories after their digest slots change and rejects missing IDs", () => {
  const a = { story: { id: first }, slot: 1 };
  const b = { story: { id: second }, slot: 2 };
  expect(selectStoryPair([b, a], [first, second])).toEqual([a, b]);
  expect(selectStoryPair([b], [first, second])).toBeNull();
});
