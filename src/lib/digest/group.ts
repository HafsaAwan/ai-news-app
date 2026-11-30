type Tier = "lab" | "curator" | "news";

export type Article = {
  id: string;
  canonicalUrl: string;
  title: string;
  description: string;
  publishedAt: Date | null;
  fetchedAt: Date;
  wordCount: number | null;
  sourceId: string;
  sourceName: string;
  tier: Tier;
};

export type StoryGroup = {
  id: string;
  anchor: Article;
  articles: Article[];
  existing: boolean;
  locked: boolean;
  hnPoints: number;
};

const hours48 = 48 * 60 * 60 * 1000;
const tiers: Record<Tier, number> = { lab: 0, curator: 1, news: 2 };
const generic = new Set(("a an and as at by for from in into is it of on or the to with "
  + "about ai artificial intelligence model models tool tools new latest launch launches release releases announces "
  + "update updates unveils says gets major could will how why this that").split(" "));

function titleWords(title: string) {
  return title.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+(?:[.-]\d+)*/gu) ?? [];
}

export function titlesMatch(a: Article, b: Article) {
  if (!a.publishedAt || !b.publishedAt || Math.abs(+a.publishedAt - +b.publishedAt) > hours48) return false;
  if (/\b(?:daily|weekly|roundup|recap|digest)\b/i.test(a.title + " " + b.title)) return false;
  const left = titleWords(a.title);
  const right = titleWords(b.title);
  // Version numbers and dates must agree, including their decimal or dashed suffixes.
  const numbers = (words: string[]) => words.filter((word) => /\d/u.test(word)).sort().join(" ");
  if (numbers(left) !== numbers(right)) return false;
  const aTerms = new Set(left.filter((word) => !generic.has(word) && word.length > 2));
  const bTerms = new Set(right.filter((word) => !generic.has(word) && word.length > 2));
  const shared = [...aTerms].filter((word) => bTerms.has(word)).length;
  return shared >= 4 && shared / new Set([...aTerms, ...bTerms]).size >= 0.75;
}

export function choosePrimary(articles: Article[]) {
  return [...articles].sort((a, b) =>
    tiers[a.tier] - tiers[b.tier]
    || (a.publishedAt?.getTime() ?? Infinity) - (b.publishedAt?.getTime() ?? Infinity)
    || a.id.localeCompare(b.id))[0];
}

export function groupArticles(articles: Article[], existing: StoryGroup[] = []) {
  const groups = [...existing].sort((a, b) => a.id.localeCompare(b.id))
    .map((group) => ({ ...group, articles: [...group.articles] }));
  const byUrl = new Map<string, StoryGroup>();
  const byArticle = new Map<string, StoryGroup>();
  const touched = new Set<StoryGroup>();
  const decisions: { rawItemId: string; reason: "new" | "canonical" | "title" | "protected" }[] = [];
  for (const group of groups) {
    for (const article of group.articles) {
      if (!byUrl.has(article.canonicalUrl)) byUrl.set(article.canonicalUrl, group);
      byArticle.set(article.id, group);
    }
  }

  const pending: Article[] = [];
  for (const article of new Map(articles.map((item) => [item.id, item])).values()) {
    const group = byArticle.get(article.id);
    if (group) touched.add(group);
    else pending.push(article);
  }
  pending.sort((a, b) => (a.publishedAt?.getTime() ?? +a.fetchedAt) - (b.publishedAt?.getTime() ?? +b.fetchedAt)
    || a.id.localeCompare(b.id));
  // Handle known URLs before title matching so a title cannot steal a known member.
  for (const article of pending) {
    const group = byUrl.get(article.canonicalUrl);
    if (!group) continue;
    if (!group.locked) group.articles.push(article);
    touched.add(group);
    decisions.push({ rawItemId: article.id, reason: group.locked ? "protected" : "canonical" });
  }
  const handled = new Set(decisions.map(({ rawItemId }) => rawItemId));
  for (const article of pending) {
    if (handled.has(article.id)) continue;
    const canonical = byUrl.get(article.canonicalUrl);
    const fuzzy = canonical ? [] : groups.filter((group) => titlesMatch(group.anchor, article));
    const similar = canonical ?? (fuzzy.length === 1 ? fuzzy[0] : undefined);
    const group = similar ?? {
      id: article.id, anchor: article, articles: [], existing: false, locked: false, hnPoints: 0,
    };
    if (!similar) groups.push(group);
    if (!group.locked) {
      group.articles.push(article);
      byUrl.set(article.canonicalUrl, group);
    }
    touched.add(group);
    decisions.push({ rawItemId: article.id,
      reason: group.locked ? "protected" : canonical ? "canonical" : similar ? "title" : "new" });
  }
  return { groups: [...touched].filter((group) => !group.locked), decisions };
}
