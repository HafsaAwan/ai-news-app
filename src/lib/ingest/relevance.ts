import { keywords, sources } from "../source-config";

type Tier = (typeof sources)[number]["tier"];
export const MIN_RELEVANCE = 0.4;

function words(text: string) {
  return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
}

function matches(value: string, terms: string[]) {
  const padded = " " + value + " ";
  return terms.some((term) => padded.includes(" " + term + " "));
}

const strong = keywords.strongSignals.map(words);
const names = keywords.nameSignals.map(words);
const topics = Object.values(keywords.topicSignals).flat().map(words);
const aiToken = /(?<![\p{L}\p{N}])(?:AI|LLMs?)(?![\p{L}\p{N}])/iu;

export function scoreRelevance(title: string, description: string, tier: Tier) {
  const heading = words(title);
  const body = words(description);
  let score = 0;
  if (matches(heading, strong) || matches(heading, names)) score = 0.7;
  else if (aiToken.test(title)) score = 0.55;
  else if (matches(body, strong) || matches(body, names)) score = 0.45;
  else if (aiToken.test(description)) score = 0.3;
  if (!score) return 0;

  if (matches(heading, topics) || matches(body, topics)) score += 0.12;
  if (tier === "lab") score += 0.07;
  else if (tier === "curator") score += 0.03;
  return Math.min(1, Math.round(score * 100) / 100);
}
