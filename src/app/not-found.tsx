import Link from "next/link";
import { Robot } from "../components/deck/robot";
import { witty } from "../content/witty";
import "./deck.css";

export default function NotFound() {
  return <div className="shell deck-shell">
    <section className="card-memphis deck-message" aria-labelledby="missing-title">
      <Robot mood="shrug" />
      <h2 id="missing-title">Page not found</h2>
      <p>{witty("notFound")}</p>
      <Link className="btn-memphis" href="/">Back to the deck</Link>
    </section>
  </div>;
}
