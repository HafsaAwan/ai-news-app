import { Deck } from "../components/deck/deck";
import "./deck.css";

export default async function Home({ searchParams }: {
  searchParams: Promise<{ preview?: string | string[] }>;
}) {
  if (process.env.NODE_ENV === "development" && (await searchParams).preview === "deck") {
    const { deckFixture } = await import("../lib/deck/fixture");
    return <Deck fixture={deckFixture} />;
  }
  return <Deck />;
}
