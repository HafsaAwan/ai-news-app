"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  availableStories, bonus, DAILY_LIMIT, digestSchema, londonDay, markSeen, onDay, readProfile, resetReading,
  TOPICS, toggleSaved, writeProfile, type Card, type DeckDigest, type DeckSize, type Profile,
} from "../../lib/deck/model";
import { witty } from "../../content/witty";
import { StoryCard } from "./story-card";
import { Robot, type RobotMood } from "./robot";
import { DeckDialog } from "./dialog";
import { Preferences, Recap, SavedStories, StoryDetails } from "./panels";

type Load = { status: "loading" | "error" } | { status: "ready"; digest: DeckDigest };
type Panel = "preferences" | "saved" | "mute" | "details" | "topics" | "recap";
const browserStorage = () => window.localStorage;
const panelTitle: Record<Panel, string> = {
  preferences: "Deck preferences", saved: "Saved stories", mute: "Mute this coverage",
  details: "More about this story", topics: "Browse this deck by topic", recap: "Weekly recap",
};

function readableDate(day: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London",
    weekday: "long", day: "numeric", month: "long" }).format(new Date(day + "T12:00:00Z"));
}

export function Deck({ fixture }: { fixture?: DeckDigest }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [profile, setProfile] = useState<Profile | null>(null);
  const [revision, setRevision] = useState(0);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [notice, setNotice] = useState("");
  const feed = useRef<HTMLElement>(null);
  const tools = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState<Card | null>(null);
  const key = fixture ? "ai-news-deck.preview.v1" : "ai-news-deck.v1";
  const digest = load.status === "ready" ? load.digest : null;

  const refresh = useCallback(() => {
    setLoad({ status: "loading" });
    setPanel(null);
    setRevision((value) => value + 1);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const payload = await (fixture ? Promise.resolve(fixture) : fetch("/api/v1/digest?size=30", {
          cache: "no-store", signal: controller.signal,
        }).then((response) => {
          if (!response.ok) throw new Error("Deck unavailable");
          return response.json();
        }));
        const value = digestSchema.parse(payload);
        if (controller.signal.aborted) return;
        setProfile((current) => current ? onDay(current, value.digest_date) : readProfile(browserStorage, key, value.digest_date, Boolean(fixture)));
        setLoad({ status: "ready", digest: value });
      } catch {
        if (controller.signal.aborted) return;
        setProfile((current) => current ?? readProfile(browserStorage, key, londonDay(new Date())));
        setLoad({ status: "error" });
      }
    }
    void read();
    return () => controller.abort();
  }, [fixture, key, revision]);

  useEffect(() => {
    if (fixture) return;
    let last = londonDay(new Date());
    const check = () => {
      const today = londonDay(new Date());
      if (today !== last) {
        last = today;
        refresh();
      }
    };
    const interval = window.setInterval(check, 10000);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", check);
    };
  }, [fixture, refresh]);

  useEffect(() => {
    if (profile) writeProfile(browserStorage, key, profile);
  }, [profile, key]);

  const all = digest?.state === "final" ? digest.stories : [];
  const available = profile ? availableStories(all, profile) : [];
  const shown = available.slice(0, profile?.day.target ?? 10);
  const visibleIds = shown.map(({ id }) => id).join(",");
  const date = digest?.digest_date;
  useEffect(() => {
    if (!date || !visibleIds || panel || !feed.current || typeof IntersectionObserver === "undefined") return;
    const timers = new Map<Element, number>();
    const clear = (element: Element) => {
      window.clearTimeout(timers.get(element));
      timers.delete(element);
    };
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        clear(entry.target);
        const id = (entry.target as HTMLElement).dataset.storyId;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.35 && id && !document.hidden) {
          timers.set(entry.target, window.setTimeout(() => {
            timers.delete(entry.target);
            if (!document.hidden) setProfile((current) => current?.day.date === date ? markSeen(current, id) : current);
          }, 2100));
        }
      }
    }, { threshold: 0.35 });
    const cards = feed.current.querySelectorAll("[data-story-id]");
    const observe = () => {
      observer.disconnect();
      timers.forEach((_, element) => clear(element));
      if (!document.hidden) cards.forEach((card) => observer.observe(card));
    };
    observe();
    document.addEventListener("visibilitychange", observe);
    return () => {
      observer.disconnect();
      timers.forEach((_, element) => clear(element));
      document.removeEventListener("visibilitychange", observe);
    };
  }, [date, visibleIds, panel]);

  function openStory(item: Card, action: "mute" | "details") {
    setSelected(item);
    setPanel(action);
  }

  const save = useCallback((item: Card) => {
    setProfile((current) => current && toggleSaved(current, item));
    setNotice(item.headline + (profile?.saved.some(({ id }) => id === item.id) ? " removed from saved stories." : " saved."));
  }, [profile?.saved]);
  const bonusRound = () => {
    const next = available.slice(shown.length, shown.length + 5);
    setProfile((current) => current && bonus(current, available.length));
    setNotice(next.length + (next.length === 1 ? " more story added." : " more stories added."));
    requestAnimationFrame(() => document.getElementById("story-" + next[0]?.id)?.focus());
  };

  const mute = (kind: "mutedSources" | "mutedTopics", value: string) => {
    const label = kind === "mutedSources" ? selected?.primary_source.name : TOPICS.get(value);
    setProfile((current) => current && ({ ...current, [kind]: [...new Set([...current[kind], value])] }));
    setPanel(null);
    setNotice((label ?? value) + " muted.");
    requestAnimationFrame(() => tools.current?.focus({ preventScroll: true }));
  };
  const unmute = (kind: "mutedSources" | "mutedTopics", id: string) => {
    setProfile((current) => current && ({ ...current, [kind]: current[kind].filter((value) => value !== id) }));
  };
  const resize = (size: DeckSize) => {
    setProfile((current) => current && ({ ...current, size, day: { ...current.day, target: size } }));
  };
  const publishers = new Map(all.map(({ primary_source }) => [primary_source.slug, primary_source.name]));
  const seen = profile?.day.seen ?? [];
  const seenCount = shown.filter(({ id }) => seen.includes(id)).length;
  const caughtUp = shown.length > 0 && shown.length === seenCount;
  const serious = shown.at(-1)?.tone === "serious";

  return (
    <div id="daily-deck" className="shell deck-shell">
      <header className="deck-intro">
        <div>
          <h1>Today’s AI news</h1>
          {digest && <p className="deck-date">
            <time dateTime={digest.digest_date}>{readableDate(digest.digest_date)}</time>
            {fixture && <span className="deck-preview">Local preview</span>}
          </p>}
        </div>
        <div className="deck-tools">
          <button className="deck-control" type="button" disabled={!profile} onClick={() => setPanel("saved")}>
            <span aria-hidden="true">☆</span> Saved{profile?.saved.length ? " (" + profile.saved.length + ")" : ""}
          </button>
          <button className="deck-control" type="button" ref={tools} disabled={!profile} onClick={() => setPanel("preferences")}>
            <span aria-hidden="true">⚙</span> Preferences
          </button>
        </div>
      </header>

      {shown.length > 0 && <>
        <aside className="card-memphis deck-progress" aria-label="Reading progress">
          <div>
            <p className="deck-position">{seenCount} of {shown.length} seen</p>
            <progress value={seenCount} max={shown.length} aria-label="Stories seen" />
          </div>
          <Robot mood={caughtUp ? "celebrate" : "wave"} />
        </aside>

        <section ref={feed} className="story-feed" aria-label="Daily stories">
          {shown.map((story, position) => <StoryCard key={story.id} story={story} position={position}
            saved={profile?.saved.some(({ id }) => id === story.id) ?? false}
            onSave={() => save(story)} onMute={() => openStory(story, "mute")} onMore={() => openStory(story, "details")} />)}
        </section>

        <section className="card-memphis deck-message deck-finish" aria-labelledby="feed-end">
          <h2 id="feed-end">{caughtUp ? "You’re caught up" : "End of this round"}</h2>
          {caughtUp && <p className="deck-quip">{serious ? "You can stop here for today."
            : shown.length === DAILY_LIMIT ? witty("limit") : witty("finish", shown.length)}</p>}
          <div className="message-actions">
            {available.length > shown.length && <button className="btn-memphis" type="button" onClick={bonusRound}>Give me 5 more</button>}
            <button className="deck-control" type="button" onClick={() => setPanel("topics")}>Browse by topic</button>
            <button className="deck-control" type="button" onClick={() => setPanel("recap")}>See the weekly recap</button>
            <a className="deck-control" href="#daily-deck">Back to top</a>
          </div>
        </section>
      </>}

      {shown.length === 0 && <DeckMessage status={load.status !== "ready" ? load.status
        : digest?.state === "pending" ? "pending" : all.length ? "muted" : "empty"}
        revision={revision} onRetry={refresh} onPreferences={() => setPanel("preferences")} />}
      <p className="sr-only" role="status">{notice}</p>

      {panel && profile && <DeckDialog title={panelTitle[panel]} onClose={() => setPanel(null)}>
        {panel === "preferences" && <>
          <Preferences profile={profile} publishers={publishers} onSize={resize} onUnmute={unmute} />
          {fixture && <button className="deck-control" type="button" onClick={() => {
            setProfile(resetReading(profile));
            setPanel(null);
            setNotice("Preview reading progress reset.");
            window.scrollTo(0, 0);
          }}>Reset Preview Progress</button>}
        </>}
        {panel === "saved" && <SavedStories saved={profile.saved} onRemove={(id) => setProfile((current) =>
          current && ({ ...current, saved: current.saved.filter((item) => item.id !== id) }))} />}
        {panel === "mute" && selected && <div className="message-actions">
          <button className="deck-control" type="button" onClick={() => mute("mutedSources", selected.primary_source.slug)}>
            Mute {selected.primary_source.name}
          </button>
          {selected.topics.map((topic) => <button key={topic} className="deck-control" type="button"
            onClick={() => mute("mutedTopics", topic)}>Mute {TOPICS.get(topic) ?? topic}</button>)}
        </div>}
        {panel === "details" && selected && <StoryDetails story={selected} preview={Boolean(fixture)} />}
        {panel === "recap" && <Recap preview={Boolean(fixture)} />}
        {panel === "topics" && <div className="message-actions">
          {[...new Set(shown.flatMap(({ topics }) => topics))].map((topic) => <button key={topic} className="deck-control" type="button"
            onClick={() => { setPanel(null); requestAnimationFrame(() => document.getElementById("story-" + shown.find((item) => item.topics.includes(topic))?.id)?.focus()); }}>{TOPICS.get(topic) ?? topic}</button>)}
          {!shown.some(({ topics }) => topics.length) && <p>No topics available in this round.</p>}
        </div>}
      </DeckDialog>}
    </div>
  );
}

function DeckMessage({ status, revision, onRetry, onPreferences }: {
  status: "loading" | "pending" | "error" | "muted" | "empty";
  revision: number; onRetry: () => void; onPreferences: () => void;
}) {
  const message: Record<typeof status, { title: string; detail: string; mood: RobotMood }> = {
    loading: { title: "Loading today’s deck", detail: witty("loading", revision), mood: "think" },
    pending: { title: "Today’s deck isn’t ready yet", detail: "Check back when today’s stories are released.", mood: "think" },
    error: { title: "Couldn’t load the deck", detail: witty("error", revision), mood: "shrug" },
    muted: { title: "No stories match your preferences", detail: "Unmute a topic or source to see more stories.", mood: "shrug" },
    empty: { title: "No stories in today’s deck", detail: witty("empty", revision), mood: "shrug" },
  };
  const { title, detail, mood } = message[status];
  return <section className="card-memphis deck-message" aria-label="Deck status">
    <Robot mood={mood} />
    <div role="status"><h2>{title}</h2><p>{detail}</p></div>
    {(status === "error" || status === "pending") && <button type="button" className="btn-memphis" onClick={onRetry}>
      {status === "error" ? "Try again" : "Check again"}
    </button>}
    {status === "muted" && <button type="button" className="deck-control" onClick={onPreferences}>Review preferences</button>}
  </section>;
}
