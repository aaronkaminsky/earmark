import { useFetcher } from "react-router";
import type { EditResult } from "../lib/book-edits";
import type { MediaType } from "../lib/media";
import { TEXT_BUTTON } from "../lib/ui";
import { CheckField, FieldError, FIELD, Hidden, PickField, TextField } from "./EditFields";

const NOTE = "text-xs text-gray-500 dark:text-gray-400";

export function EditPublished({ text, unpublished }: { text: string; unpublished: boolean }) {
  const fields = { intent: "set_published" };
  return (
    <div className="space-y-1.5 pt-1">
      <TextField id="field-published" name="published" label="Published" value={text} fields={fields} placeholder="Year or date" gap={!unpublished} className={`${FIELD} max-w-40 min-w-14`} />
      <CheckField name="unpublished" label="Not out yet" checked={unpublished} fields={fields} />
    </div>
  );
}

export function EditPages({ pages }: { pages: number | null }) {
  return (
    <div className="pt-1">
      <TextField id="field-pages" name="pages" label="Pages" value={String(pages ?? "")} fields={{ intent: "set_pages" }} placeholder="Pages" inputMode="numeric" className={`${FIELD} min-w-14`} />
    </div>
  );
}

export function EditEpisodes({ episodes }: { episodes: number | null }) {
  return (
    <div className="pt-1">
      <TextField id="field-episodes" name="episodes" label="Episodes" value={String(episodes ?? "")} fields={{ intent: "set_episodes" }} placeholder="Episodes" inputMode="numeric" className={`${FIELD} min-w-14`} />
    </div>
  );
}

/** The type, and whether the book is a collection. `answer` is the user's own; null leaves it to Hardcover. */
export function EditType({ mediaType, types, answer, hardcoverSays, stories }: {
  mediaType: MediaType; types: readonly (readonly [string, string])[]; answer: boolean | null; hardcoverSays: boolean; stories: boolean;
}) {
  const reset = useFetcher<EditResult>();
  const overrides = answer != null && answer !== hardcoverSays;
  return (
    <div className="space-y-1.5 pt-1">
      <PickField name="mediaType" label="Type" value={mediaType} options={types} fields={{ intent: "set_type" }} />
      {stories ? <CheckField name="collection" label="Collection of stories" checked={answer ?? hardcoverSays} fields={{ intent: "set_collection" }} /> : null}
      {answer == null && hardcoverSays ? <p className={NOTE}>Hardcover says so.</p> : null}
      {overrides ? (
        <reset.Form method="post" className={NOTE}>
          <Hidden fields={{ intent: "set_collection", collection: "" }} />
          You set this. Hardcover says it {hardcoverSays ? "is" : "isn't"} one.{" "}
          <button type="submit" className={TEXT_BUTTON}>Use Hardcover&apos;s answer</button>
          <FieldError result={reset.data} />
        </reset.Form>
      ) : null}
    </div>
  );
}
