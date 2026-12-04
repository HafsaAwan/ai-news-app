import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { StoryCard } from "../../components/deck/story-card";
import { deckFixture } from "./fixture";
import {
  availableStories, bonus, londonDay, markSeen, onDay, readProfile, resetReading, toggleSaved, writeProfile,
} from "./model";

const today = "2026-11-30";
const empty = () => readProfile(() => ({ getItem: () => null, setItem: () => {} }), "deck", today);

test("filters duplicate and muted stories, replaces muted cards and caps bonus rounds at 30", () => {
  const [first, second] = deckFixture.stories;
  const profile = { ...empty(), mutedTopics: [first.topics[0]] };
  const filtered = availableStories([first, second, second, ...deckFixture.stories], profile);
  expect(filtered[0].id).toBe(second.id);
  expect(filtered.filter(({ id }) => id === second.id)).toHaveLength(1);
  expect(filtered.some(({ id }) => id === first.id)).toBe(false);
  let round = empty();
  for (let expected = 15; expected <= 30; expected += 5) {
    round = bonus(round, 30);
    expect(round.day.target).toBe(expected);
  }
  expect(bonus(round, 30)).toBe(round);
  expect(bonus(empty(), 8)).toEqual(empty());
});

test("resets seen history at London midnight and keeps preferences and saved stories", () => {
  const [first] = deckFixture.stories;
  expect(londonDay(new Date("2026-07-01T22:59:59Z"))).toBe("2026-07-01");
  expect(londonDay(new Date("2026-07-01T23:00:00Z"))).toBe("2026-07-02");
  const profile = toggleSaved(markSeen(empty(), first.id), first);
  expect(markSeen(profile, first.id)).toBe(profile);
  const next = onDay(profile, "2026-12-01");
  expect(next).toMatchObject({ saved: profile.saved, size: 10, day: { seen: [], target: 10 } });
});

test("keeps working when storage access throws or contains an older version", () => {
  const blocked = () => { throw new Error("storage blocked"); };
  const write = vi.fn();
  expect(readProfile(blocked, "deck", today)).toEqual(empty());
  expect(() => writeProfile(blocked, "deck", empty())).not.toThrow();
  expect(readProfile(() => ({ getItem: () => '{"version":0}', setItem: write }), "deck", today)).toEqual(empty());
  writeProfile(() => ({ getItem: () => null, setItem: write }), "deck", empty());
  expect(JSON.parse(write.mock.calls[0][1]).version).toBe(2);
});

test("migrates the old cursor and resets only preview reading state", () => {
  const story = deckFixture.stories[0];
  const profile = { ...toggleSaved(markSeen(empty(), story.id), story), mutedTopics: ["models"] };
  const legacy = { ...profile, version: 1, day: { ...profile.day, index: 9, target: 20 } };
  const access = () => ({ getItem: () => JSON.stringify(legacy), setItem() {} });
  const preview = readProfile(access, "preview", today, true);
  expect(preview.day).toEqual(profile.day);
  expect(readProfile(access, "production", today).day).toEqual({ ...profile.day, target: 20 });
  expect(resetReading(preview)).toEqual({ ...profile, day: { ...profile.day, seen: [] } });
});

test("story card renders neutral serious copy, fallback and expanded coverage safely", () => {
  const render = (index: number) => renderToStaticMarkup(createElement(StoryCard, {
    story: deckFixture.stories[index], position: index, saved: false,
    onSave() {}, onMute() {}, onMore() {},
  }));
  expect(render(0)).toContain("Also covered by 2 sites");
  expect(render(0)).toContain("<summary>Why it matters</summary>");
  expect(render(0)).not.toContain(deckFixture.stories[1].id);
  expect(render(0)).toContain('rel="noopener noreferrer"');
  expect(render(1)).toContain("Paywall unknown");
  expect(render(1)).not.toContain("Why it matters");
  expect(render(3)).not.toContain("story-aside");
});
