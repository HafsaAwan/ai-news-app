import { z } from "zod";

const pair = z.tuple([z.uuid(), z.uuid()]).refine(([first, second]) => first !== second);

export function parseStoryId(value: string) {
  const parsed = z.uuid().safeParse(value.trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

export function parseStoryPair(value: string) {
  const parsed = pair.safeParse(value.split(",").map((id) => id.trim().toLowerCase()));
  return parsed.success ? parsed.data : null;
}

export function selectStoryPair<T extends { story: { id: string } }>(
  candidates: T[], ids: readonly [string, string],
) {
  const selected = ids.map((id) => candidates.find(({ story }) => story.id === id));
  const [first, second] = selected;
  return first && second ? [first, second] as const : null;
}
