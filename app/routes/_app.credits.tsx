import type { Route } from "./+types/_app.credits";
import { PageHeader } from "../components/PageHeader";
import { requireAuth } from "../lib/auth.server";
import { pageTitle } from "../lib/page-title";

export const meta = () => pageTitle("Credits");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  return null;
}

const LINK = "underline underline-offset-2 hover:text-orange-700 dark:hover:text-orange-400";
const SOURCES = [
  { name: "Open Library", href: "https://openlibrary.org" },
  { name: "Google Books", href: "https://books.google.com" },
  { name: "Hardcover", href: "https://hardcover.app" },
];

/** TMDB's terms ask for its logo and this exact notice. */
export default function Credits() {
  return (
    <div className="max-w-xl space-y-6 text-sm">
      <PageHeader title="Credits" />
      <section className="space-y-2">
        <h2 className="font-semibold">Earmark</h2>
        <p>Made by Aaron Kaminsky. Source on <a href="https://github.com/aaronkaminsky/earmark" target="_blank" rel="noreferrer" className={LINK}>GitHub</a>.</p>
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Films and shows</h2>
        <a href="https://www.themoviedb.org" target="_blank" rel="noreferrer" className="inline-block"><img src="/tmdb.svg" alt="TMDB" className="h-4" /></a>
        <p>This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">Books</h2>
        <p>
          Details come from {SOURCES.map((s, i) => (
            <span key={s.name}>{i === 0 ? "" : i === SOURCES.length - 1 ? " and " : ", "}<a href={s.href} target="_blank" rel="noreferrer" className={LINK}>{s.name}</a></span>
          ))}.
        </p>
      </section>
    </div>
  );
}
