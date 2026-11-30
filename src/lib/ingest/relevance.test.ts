import { expect, test } from "vitest";
import { MIN_RELEVANCE, scoreRelevance } from "./relevance";

test.each(["Daily train delays", "Detailing repairs to a chair", "Painting and funding",
  "ChatGPTish product launch", "Benchmark and partnership"])("rejects unanchored noise: %s", (title) => {
  expect(scoreRelevance(title, "Workflow automation", "lab")).toBe(0);
});

test("uses configured terms, whole words, and tier after finding an AI signal", () => {
  const score = scoreRelevance("Generative AI product launch", "New coding assistant", "news");
  expect(score).toBeGreaterThanOrEqual(MIN_RELEVANCE);
  expect(scoreRelevance("Generative AI product launch", "New coding assistant", "lab")).toBeGreaterThan(score);
  expect(scoreRelevance("New OpenAI update", "", "news")).toBeGreaterThanOrEqual(MIN_RELEVANCE);
  expect(scoreRelevance("new ai update", "", "news")).toBeGreaterThanOrEqual(MIN_RELEVANCE);
  expect(scoreRelevance("A general announcement", "Written with AI", "news")).toBeLessThan(MIN_RELEVANCE);
  expect(score).toBeLessThanOrEqual(1);
});
