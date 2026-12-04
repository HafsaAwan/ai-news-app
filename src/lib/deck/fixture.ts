import type { Card, DeckDigest } from "./model";

const entries = [
  ["A new way to teach robots to handle delicate objects", "Research teams are testing touch sensors that help robot hands grip objects with less force. The initial experiments focus on fragile items.", "Gentler grips could make robots more useful in settings where rough handling damages objects.", "research"],
  ["Libraries try simpler tools for finding local records", "Several libraries are testing search tools for their local history collections. Staff members review the answers and link readers back to original records.", null, "society"],
  ["A smaller language model runs on older laptops", "The release focuses on machines with limited memory. The developers also shared a guide to running the model without a web connection.", "Local use can matter when an internet connection is unreliable.", "models"],
  ["A safety review finds gaps in a document assistant", "The review found that some restricted documents could appear in suggested results. The organisation has limited access while it checks how the suggestions were generated.", null, "safety"],
  ["A tool helps developers trace slow model requests", "The tool shows which steps in a model request take the most time. It is intended for developers investigating delays in their own apps.", "A clearer breakdown can help teams identify which step needs attention.", "developer_tools"],
  ["An automation agent asks before sending a message", "The updated workflow pauses at steps that send a message or change a record. Users can review the proposed action before it runs.", null, "agents"],
  ["An open dataset documents what is missing", "Its maintainers published notes on the languages and regions that are underrepresented. The release also explains which entries were removed during review.", null, "open_source"],
  ["Small firms compare AI support tool costs", "The trial tracks both the subscription price and the time staff spend checking results. The findings do not yet cover larger businesses.", null, "business"],
  ["A proposed rule asks for clearer model disclosures", "The proposal calls for notices about how automated systems are used. The consultation is open to organisations and members of the public.", null, "policy"],
  ["A note-taking app adds an offline transcription mode", "The app can produce draft transcripts on the device. Its maker says the new mode works without sending a recording to a server.", null, "products"],
] as const;
const publishers = [
  { slug: "example-lab", name: "Example Lab", tier: "lab" },
  { slug: "example-journal", name: "Example Journal", tier: "news" },
  { slug: "example-review", name: "Example Review", tier: "curator" },
] as const;

export const deckFixture: DeckDigest = {
  digest_date: "2026-11-30",
  state: "final",
  stories: Array.from({ length: 30 }, (_, index): Card => {
    const [headline, summary, why, topic] = entries[index % entries.length];
    const publisher = publishers[index % publishers.length];
    const suffix = String(index + 1).padStart(12, "0");
    return {
      id: "00000000-0000-4000-8000-" + suffix,
      slug: "preview-story-" + (index + 1),
      headline: index < entries.length ? headline : headline + (index < 20 ? " (follow-up)" : " (field notes)"),
      short_summary: index === 1 ? "Source excerpt: " + summary : summary,
      summary_kind: index === 1 ? "source_excerpt" : "enriched",
      why_it_matters: why,
      topics: index === 0 ? ["research", "open_source"] : [topic],
      tier: publisher.tier,
      verdict: index % 5 === 2 ? "skip" : index % 3 === 1 ? "skim" : "read",
      tone: index % 10 === 3 ? "serious" : "normal",
      paywall: index % 4 === 0 ? "free" : index % 4 === 1 ? "unknown" : index % 4 === 2 ? "metered" : "paywalled",
      read_minutes: 2 + index % 4,
      coverage_count: index === 0 ? 3 : 1,
      primary_source: publisher,
      source_url: "https://example.org/articles/" + (index + 1),
      coverage: index === 0 ? publishers.slice(1).map((item, rank) => ({
        ...item, url: "https://example.org/coverage/" + (rank + 1),
      })) : [],
    };
  }),
};
