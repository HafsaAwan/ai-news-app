"use client";

import { TOPICS, type Card } from "../../lib/deck/model";
import { witty } from "../../content/witty";

const tiers = { lab: "Lab", curator: "Curator", news: "News" };
const verdicts = { read: "Read", skim: "Skim", skip: "Skip" };
const paywalls = { free: "Free", metered: "Metered", paywalled: "Paywalled", unknown: "Paywall unknown" };

export function StoryCard({ story, position, saved, onSave, onMute, onMore }: {
  story: Card; position: number; saved: boolean;
  onSave: () => void; onMute: () => void; onMore: () => void;
}) {
  const headingId = "story-" + story.id;
  const otherSources = (story.coverage ?? []).filter(({ slug }) => slug !== story.primary_source.slug);
  const also = story.coverage_count - 1;
  return (
    <article className="card-memphis story-card" aria-labelledby={headingId} data-story-id={story.id}>
      <div className="story-top">
        <span className="tier-tag" data-tier={story.tier}><span aria-hidden="true">◆</span> {tiers[story.tier]}</span>
        <span className="verdict-stamp" data-verdict={story.verdict}>
          <span aria-hidden="true">{story.verdict === "read" ? "✓" : story.verdict === "skim" ? "≈" : "↪"}</span> {verdicts[story.verdict]}
        </span>
      </div>
      {story.topics.length > 0 && <ul className="story-topics" aria-label="Topics">
        {story.topics.map((topic) => <li key={topic}>{TOPICS.get(topic) ?? topic}</li>)}
      </ul>}
      <h2 id={headingId} tabIndex={-1}>{story.headline}</h2>
      <p className="story-summary">{story.short_summary || "Summary unavailable."}</p>
      {story.why_it_matters && <details className="story-why">
        <summary>Why it matters</summary><p>{story.why_it_matters}</p>
      </details>}
      <div className="story-meta">
        <span>{story.primary_source.name}</span>
        <span>{story.read_minutes} min read</span>
        <span>{paywalls[story.paywall]}</span>
      </div>
      <details className="story-coverage">
        <summary>{also > 0 ? "Also covered by " + also + (also === 1 ? " site" : " sites") : "Source"}</summary>
        <ul>
          <li><a href={story.source_url} target="_blank" rel="noopener noreferrer">{story.primary_source.name}</a> <span>Primary source</span></li>
          {otherSources.map(({ slug, name, url }) => <li key={slug}><a href={url} target="_blank" rel="noopener noreferrer">{name}</a></li>)}
        </ul>
        {otherSources.length < also && <p>Some coverage links are unavailable.</p>}
      </details>
      <div className="story-actions">
        <a className="btn-memphis story-read" href={story.source_url} target="_blank" rel="noopener noreferrer"
          aria-label="Read original (opens in a new tab)">Read original <span aria-hidden="true">↗</span></a>
        <button type="button" className="deck-control" onClick={onSave} aria-pressed={saved}>
          {saved && <span aria-hidden="true">✓ </span>}Save
        </button>
        <button type="button" className="deck-control" onClick={onMute}>Mute</button>
        <button type="button" className="deck-control" onClick={onMore}>More</button>
      </div>
      {story.tone !== "serious" && <p className="story-aside">{witty(story.verdict, position)}</p>}
    </article>
  );
}
