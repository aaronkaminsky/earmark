import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useFetcher } from "react-router";
import type { EditResult } from "../lib/book-edits";
import { cn } from "../lib/cn";
import { WORK_CREATOR_ROLES } from "../lib/roles";
import { KIND_LABEL, SERIES_KINDS, type SeriesKind } from "../lib/series-kinds";
import { FIELD_GAP, FieldError, Hidden, PickField, RemoveButton, SMALL_FIELD, TextField } from "./EditFields";

const NAME = "font-medium text-gray-900 underline decoration-gray-300 underline-offset-[3px] hover:text-orange-700 dark:text-gray-100 dark:decoration-gray-600 dark:hover:text-orange-400";

function Token({ children }: { children: ReactNode }) {
  return <li className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-gray-200 bg-white py-0.5 pl-2.5 pr-1 dark:border-gray-700 dark:bg-gray-900">{children}</li>;
}

const sameText = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

/** Type a name and press Enter. The library's own names are suggested, and the button says when a name is new. */
export function AddBox({ id, intent, label, known, gap, newLabel = "Add as new", knownLabel = "Add", boxClass = "w-44", children }: {
  id: string; intent: string; label: string; known: string[]; gap?: boolean; newLabel?: string; knownLabel?: string; boxClass?: string; children?: ReactNode;
}) {
  const fetcher = useFetcher<EditResult>();
  const form = useRef<HTMLFormElement>(null);
  const list = useId();
  const [name, setName] = useState("");
  useEffect(() => {
    if (fetcher.data && "ok" in fetcher.data) { form.current?.reset(); setName(""); }
  }, [fetcher.data]);
  const isNew = name.trim() !== "" && !known.some((k) => sameText(k, name));
  return (
    <li>
      <fetcher.Form ref={form} method="post" className="group flex flex-wrap items-center gap-1.5">
        <Hidden fields={{ intent }} />
        <input
          id={id} name="name" list={list} value={name} onChange={(e) => setName(e.currentTarget.value)} required autoComplete="off"
          aria-label={label} placeholder={`+ ${label}`}
          className={cn(boxClass, "rounded-lg border border-dashed border-gray-300 bg-transparent px-2.5 py-1 text-sm placeholder:text-gray-500 hover:border-gray-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30 dark:border-gray-700 dark:placeholder:text-gray-400", gap && FIELD_GAP)}
        />
        <datalist id={list}>{known.map((k) => <option key={k} value={k} />)}</datalist>
        <span className={cn("items-center gap-1.5", name ? "inline-flex" : "hidden group-focus-within:inline-flex")}>
          {children}
          <button type="submit" className="rounded-lg border border-gray-300 bg-white px-2 py-1 text-xs font-medium dark:border-gray-700 dark:bg-gray-900">
            {isNew ? newLabel : knownLabel}
          </button>
        </span>
        <FieldError result={fetcher.data} />
      </fetcher.Form>
    </li>
  );
}

export type EditCredit = { id: number; name: string; role: string };
export type EditMembership = { id: number; name: string; position: number | null; kind: string | null };

/** Creators and series while editing: two labelled rows, so one is never taken for the other. */
export function EditNames({ credits, memberships, creatorNames, seriesNames, creatorGap }: {
  credits: EditCredit[]; memberships: EditMembership[]; creatorNames: string[]; seriesNames: string[]; creatorGap: boolean;
}) {
  const row = "grid gap-x-3 gap-y-1 sm:grid-cols-[4.5rem_minmax(0,1fr)] sm:items-baseline";
  const heading = "text-xs font-normal text-gray-500 dark:text-gray-400";
  return (
    <div className="space-y-3 border-y border-gray-200 py-3 text-sm dark:border-gray-800">
      <section aria-labelledby="edit-creators" className={row}>
        <h2 id="edit-creators" className={heading}>Creators</h2>
        <ul className="flex flex-wrap gap-1.5">
          {credits.map((c) => (
            <Token key={`${c.id}-${c.role}`}>
              <Link to={`/creators/${c.id}`} className={NAME}>{c.name}</Link>
              <PickField
                name="role" label={`Role of ${c.name}`} value={c.role} options={WORK_CREATOR_ROLES.map((r) => [r, r] as const)} className={SMALL_FIELD}
                fields={{ intent: "set_creator_role", creatorId: String(c.id), fromRole: c.role }}
              />
              <RemoveButton label={`Remove ${c.name}, ${c.role}`} fields={{ intent: "remove_creator", creatorId: String(c.id), role: c.role }} />
            </Token>
          ))}
          <AddBox id="field-creators" intent="add_creator" label="Add a creator" known={creatorNames} gap={creatorGap && credits.length === 0}>
            <select name="role" defaultValue="author" aria-label="Role of the new creator" className={SMALL_FIELD}>
              {WORK_CREATOR_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </AddBox>
        </ul>
      </section>
      <section aria-labelledby="edit-series" className={row}>
        <h2 id="edit-series" className={heading}>Series</h2>
        <ul className="flex flex-wrap gap-1.5">
          {memberships.map((s) => {
            const fields = { intent: "set_series_membership", seriesId: String(s.id) };
            return (
              <Token key={s.id}>
                <Link to={`/series/${s.id}`} className={NAME}>{s.name}</Link>
                <TextField
                  id={`field-series-${s.id}`} name="position" label={`Number in ${s.name}`} value={String(s.position ?? "")} fields={fields}
                  inputMode="decimal" placeholder="#" gap={s.kind === null || s.kind === "main"} className={cn(SMALL_FIELD, "w-12 border border-transparent")}
                />
                <PickField
                  name="kind" label={`Kind in ${s.name}`} value={s.kind ?? ""} fields={fields} className={SMALL_FIELD}
                  options={[["", "Kind not set"], ...SERIES_KINDS.map((k) => [k, KIND_LABEL[k as SeriesKind]] as const)]}
                />
                <RemoveButton label={`Remove from ${s.name}`} fields={{ intent: "remove_from_series", seriesId: String(s.id) }} />
              </Token>
            );
          })}
          <AddBox id="field-series" intent="add_to_series" label="Add to a series" known={seriesNames}>
            <input name="position" inputMode="decimal" aria-label="Number in the new series" placeholder="#" autoComplete="off" className={cn(SMALL_FIELD, "w-12")} />
          </AddBox>
        </ul>
      </section>
    </div>
  );
}
