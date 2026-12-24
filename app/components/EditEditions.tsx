import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import { FORMATS, type EditResult } from "../lib/book-edits";
import { cn } from "../lib/cn";
import { TEXT_BUTTON } from "../lib/ui";
import { FIELD, FieldError, Hidden, PickField, PlainSave, RemoveButton, SMALL_FIELD } from "./EditFields";

export const FORMAT_LABEL = { print: "Print", ebook: "Ebook", audiobook: "Audiobook", other: "Other" } as const;
const FORMAT_OPTIONS = FORMATS.map((f) => [f, FORMAT_LABEL[f]] as const);
const BUTTON = "rounded-lg border border-gray-300 bg-white px-2 py-0.5 text-xs font-medium dark:border-gray-700 dark:bg-gray-900";

export type EditableEdition = { id: number; isbn13: string | null; isbn10: string | null; format: (typeof FORMATS)[number] };

/** The ISBN just saved belongs to another Hardcover book than the match: offered, never done by itself. */
export function MatchOffer({ result, matchId }: { result: EditResult | undefined; matchId: string | null }) {
  const fetcher = useFetcher<EditResult>();
  const offer = result && "ok" in result ? result.offer : undefined;
  if (!offer || offer.bookId === matchId) return null;
  return (
    <fetcher.Form method="post" className="mt-1 text-xs text-gray-600 dark:text-gray-300">
      <Hidden fields={{ intent: "set_match", bookId: offer.bookId }} />
      On Hardcover, this ISBN is “{offer.title}”.{" "}
      <button type="submit" disabled={fetcher.state !== "idle"} className={TEXT_BUTTON}>Match to that instead</button>
      <FieldError result={fetcher.data} />
    </fetcher.Form>
  );
}

/** One edition. Unlike other fields its ISBN never saves by being left: a half-typed number would be somebody else's. */
function EditionRow({ edition: e, matchId }: { edition: EditableEdition; matchId: string | null }) {
  const fetcher = useFetcher<EditResult>();
  const isbn = e.isbn13 ?? e.isbn10 ?? "";
  const [draft, setDraft] = useState(isbn);
  useEffect(() => { if (!fetcher.data || "ok" in fetcher.data) setDraft(isbn); }, [isbn, fetcher.data]);
  const changed = draft.trim() !== isbn;
  return (
    <li>
      <fetcher.Form method="post">
        <Hidden fields={{ intent: "set_isbn", editionId: String(e.id) }} />
        <input
          name="isbn" aria-label={`ISBN ${isbn}`} value={draft} inputMode="text" autoComplete="off" className={cn(FIELD, "min-w-32")}
          onChange={(ev) => setDraft(ev.currentTarget.value)} onKeyDown={(ev) => { if (ev.key === "Escape") setDraft(isbn); }}
        />
        {changed ? (
          <span className="mt-1.5 flex items-center gap-2">
            <button type="submit" disabled={fetcher.state !== "idle"} className={BUTTON}>{fetcher.state === "idle" ? "Change ISBN" : "Changing…"}</button>
            <button type="button" onClick={() => setDraft(isbn)} className={cn("text-xs", TEXT_BUTTON)}>Cancel</button>
          </span>
        ) : null}
        <PlainSave label={`ISBN ${isbn}`} />
        {changed ? <FieldError result={fetcher.data} /> : null}
      </fetcher.Form>
      <MatchOffer result={fetcher.data} matchId={matchId} />
      <div className="mt-1.5 flex items-center gap-1">
        <PickField name="format" label={`Format of ${isbn}`} value={e.format} options={FORMAT_OPTIONS} fields={{ intent: "set_format", editionId: String(e.id) }} className={SMALL_FIELD} />
        <RemoveButton label={`Remove ISBN ${isbn}`} fields={{ intent: "remove_edition", editionId: String(e.id) }} />
      </div>
    </li>
  );
}

export function EditEditions({ editions, matchId }: { editions: EditableEdition[]; matchId: string | null }) {
  const fetcher = useFetcher<EditResult>();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { if (fetcher.data && "ok" in fetcher.data) form.current?.reset(); }, [fetcher.data]);
  return (
    <div className="space-y-2.5 pt-1">
      {editions.length ? <ul className="space-y-2.5">{editions.map((e) => <EditionRow key={e.id} edition={e} matchId={matchId} />)}</ul> : null}
      <fetcher.Form ref={form} method="post" className="group">
        <Hidden fields={{ intent: "add_edition" }} />
        <input
          id="field-isbn" name="isbn" aria-label="Add an ISBN" placeholder="+ Add an ISBN" required autoComplete="off"
          className={cn(FIELD, "peer min-w-32 border-dashed! bg-transparent!")}
        />
        <span className="mt-1.5 flex items-center gap-1.5 peer-placeholder-shown:hidden group-focus-within:flex">
          <select name="format" defaultValue="print" aria-label="Format of the new ISBN" className={SMALL_FIELD}>
            {FORMAT_OPTIONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
          <button type="submit" disabled={fetcher.state !== "idle"} className={BUTTON}>{fetcher.state === "idle" ? "Add ISBN" : "Adding…"}</button>
        </span>
        <FieldError result={fetcher.data} />
      </fetcher.Form>
      <MatchOffer result={fetcher.data} matchId={matchId} />
    </div>
  );
}
