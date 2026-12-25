import { Form } from "react-router";
import type { ReactNode } from "react";
import { LIBRARY_STATUSES } from "../lib/library-status";
import type { CompareRow, LibraryWork } from "../lib/series-compare";
import { KIND_LABEL, SERIES_KINDS } from "../lib/series-kinds";
import { statusLabel } from "../lib/status-label";
import { Button } from "./Button";
import { Input } from "./Input";
import { Select } from "./Select";

export function StatusSelect({ label }: { label: string }) {
  return (
    <Select name="status" defaultValue="want_to_read" aria-label={label}>
      <option value="want_to_read">want to read</option>
      <option value="in_progress">in progress</option>
      <option value="read">read</option>
    </Select>
  );
}

export function AddForm({ row }: { row: CompareRow }) {
  return (
    <Form method="post" preventScrollReset className="flex flex-wrap items-center gap-1">
      <input type="hidden" name="intent" value="compare_add" />
      <input type="hidden" name="bookId" value={row.member.externalId} />
      <StatusSelect label={`Status for ${row.member.title}`} />
      <Button type="submit" size="sm" aria-label={`Add ${row.member.title}`}>Add</Button>
    </Form>
  );
}

/** The old list's manual position, for a book the comparison can't position (or positions wrongly). */
export function PositionForm({ work }: { work: LibraryWork }) {
  return (
    <Form method="post" preventScrollReset className="flex items-center gap-1">
      <input type="hidden" name="intent" value="set_position" />
      <input type="hidden" name="workId" value={work.workId} />
      <Input
        name="position" type="number" step="any" defaultValue={work.position ?? ""}
        placeholder="#" className="w-16" aria-label={`Position of ${work.title}`}
      />
      <Button type="submit" variant="secondary" size="sm" aria-label={`Set position of ${work.title}`}>Set</Button>
    </Form>
  );
}

/** The kind a book has in this series; empty clears it back to where Hardcover would put it. */
export function KindForm({ work }: { work: Pick<LibraryWork, "workId" | "title" | "kind"> }) {
  return (
    <Form method="post" preventScrollReset className="flex items-center gap-1">
      <input type="hidden" name="intent" value="set_kind" />
      <input type="hidden" name="workId" value={work.workId} />
      <Select name="kind" defaultValue={work.kind ?? ""} aria-label={`Kind of ${work.title}`}>
        <option value="">Not set</option>
        {SERIES_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
      </Select>
      <Button type="submit" variant="secondary" size="sm" aria-label={`Set kind of ${work.title}`}>Set</Button>
    </Form>
  );
}

export function RemoveForm({ work }: { work: LibraryWork }) {
  return (
    <Form method="post" preventScrollReset>
      <input type="hidden" name="intent" value="remove_work" />
      <input type="hidden" name="workId" value={work.workId} />
      <Button type="submit" variant="secondary" size="sm" aria-label={`Remove ${work.title} from series`}>Remove from series</Button>
    </Form>
  );
}

export function StatusForm({ work }: { work: LibraryWork }) {
  return (
    <Form method="post" preventScrollReset className="flex flex-wrap items-center gap-1">
      <input type="hidden" name="intent" value="compare_status" />
      <input type="hidden" name="workId" value={work.workId} />
      <Select name="status" defaultValue={work.status ?? "want_to_read"} aria-label={`Change status of ${work.title}`}>
        {LIBRARY_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
      </Select>
      <Button type="submit" variant="secondary" size="sm" aria-label={`Save status of ${work.title}`}>Save</Button>
    </Form>
  );
}

export function WorkControls({ work }: { work: LibraryWork }) {
  return (
    <>
      <PositionForm work={work} />
      <RemoveForm work={work} />
    </>
  );
}

export function Grey({ children }: { children: ReactNode }) {
  return <span className="text-xs text-gray-500 dark:text-gray-400">{children}</span>;
}
