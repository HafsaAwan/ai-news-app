"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { TOPICS, type Card, type DeckSize, type Profile } from "../../lib/deck/model";

const detailsSchema = z.object({ story: z.object({
  deep_summary: z.string().nullable(), key_points: z.array(z.string()).nullable(),
}) });
const recapSchema = z.object({ recap: z.object({ intro_text: z.string(), top_stories: z.array(z.object({
  headline: z.string(), source_url: z.url({ protocol: /^https?$/ }),
})) }) });

export function Preferences({ profile, publishers, onSize, onUnmute }: {
  profile: Profile; publishers: Map<string, string>; onSize: (size: DeckSize) => void;
  onUnmute: (kind: "mutedTopics" | "mutedSources", name: string) => void;
}) {
  const mutes = [
    ...profile.mutedSources.map((id) => ({ kind: "mutedSources" as const, id, label: publishers.get(id) ?? id })),
    ...profile.mutedTopics.map((id) => ({ kind: "mutedTopics" as const, id, label: TOPICS.get(id) ?? id })),
  ];
  return <>
    <fieldset className="deck-preferences">
      <legend>Stories per day</legend>
      {([5, 10, 15] as const).map((size) => <label key={size} className="deck-control">
        <input type="radio" name="deck-size" checked={profile.size === size} onChange={() => onSize(size)} /> {size}
      </label>)}
    </fieldset>
    <h3>Muted topics and sources</h3>
    {mutes.length ? <ul className="dialog-list">{mutes.map(({ id, label, kind }) => (
      <li key={kind + id}><span>{label}</span>
        <button className="deck-control" type="button" onClick={() => onUnmute(kind, id)} aria-label={"Unmute " + label}>Unmute</button>
      </li>
    ))}</ul> : <p>Nothing muted.</p>}
    <p className="deck-small">Preferences, saved stories and reading progress stay in this browser.</p>
  </>;
}

export function SavedStories({ saved, onRemove }: {
  saved: Profile["saved"]; onRemove: (id: string) => void;
}) {
  return saved.length ? <ul className="dialog-list">
    {saved.map((story) => <li key={story.id}>
      <div><a href={story.url} target="_blank" rel="noopener noreferrer">{story.title}</a><p>{story.source}</p></div>
      <button className="deck-control" type="button" onClick={() => onRemove(story.id)} aria-label={"Remove " + story.title}>Remove</button>
    </li>)}
  </ul> : <p>No saved stories yet.</p>;
}

export function StoryDetails({ story, preview }: { story: Card; preview: boolean }) {
  const [data, setData] = useState<z.infer<typeof detailsSchema>["story"]>();
  useEffect(() => {
    if (preview || story.summary_kind !== "enriched") return;
    const controller = new AbortController();
    fetch("/api/v1/stories/" + encodeURIComponent(story.slug), { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => {
        const result = detailsSchema.safeParse(payload);
        if (result.success && !controller.signal.aborted) setData(result.data.story);
      }).catch(() => {});
    return () => controller.abort();
  }, [preview, story.slug, story.summary_kind]);
  return <div className="story-detail">
    <h3>{story.headline}</h3>
    <p>{data?.deep_summary || story.short_summary || "Summary unavailable."}</p>
    {data?.key_points && <ul>{data.key_points.map((point, index) => <li key={index}>{point}</li>)}</ul>}
    <a className="btn-memphis" href={story.source_url} target="_blank" rel="noopener noreferrer">
      Read original <span aria-hidden="true">↗</span>
    </a>
  </div>;
}

export function Recap({ preview }: { preview: boolean }) {
  const [result, setResult] = useState<z.infer<typeof recapSchema>["recap"] | null>(null);
  useEffect(() => {
    if (preview) return;
    const controller = new AbortController();
    fetch("/api/v1/recap", { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => {
        const parsed = recapSchema.safeParse(payload);
        if (parsed.success && !controller.signal.aborted) setResult(parsed.data.recap);
      }).catch(() => {});
    return () => controller.abort();
  }, [preview]);
  return result ? <div><p>{result.intro_text}</p><ul className="dialog-list">
    {result.top_stories.map(({ headline, source_url }) => <li key={source_url}>
      <a href={source_url} target="_blank" rel="noopener noreferrer">{headline}</a>
    </li>)}</ul></div> : <p role="status">No weekly recap available.</p>;
}
