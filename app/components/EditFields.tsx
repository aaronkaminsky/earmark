import { X } from "lucide-react";
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { Link, useFetcher } from "react-router";
import type { EditResult, Fields } from "../lib/book-edits";
import { cn } from "../lib/cn";
import { clearNotice } from "../lib/save-notice";

/** The box is outset by its own padding and border, so the text inside sits where it does while reading. */
export const FIELD = "field-sizing-content max-w-[calc(100%+1rem)] rounded-md border border-gray-300 bg-white px-[7px] py-0.5 -mx-2 -my-[3px] text-gray-900 placeholder:text-gray-400 hover:border-gray-400 "
  + "focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500";
/** A field worth filling in. Added to another look, so it has to win over it. */
export const FIELD_GAP = "border-dashed! border-orange-300! bg-orange-50! placeholder:text-orange-700! dark:border-orange-800! dark:bg-orange-950/40! dark:placeholder:text-orange-300!";
/** A control inside a token, or a box that adds one. */
export const SMALL_FIELD = "field-sizing-content rounded bg-gray-100 px-1 py-0.5 text-xs text-gray-700 focus:outline-none focus:ring-2 focus:ring-orange-500/40 dark:bg-gray-800 dark:text-gray-200";

export function Hidden({ fields }: { fields: Fields }) {
  return Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
}

/** What went wrong, beside the field. A good save is announced by the toast instead. */
export function FieldError({ result }: { result: EditResult | undefined }) {
  return result && "error" in result ? (
    <span role="alert" className="block text-xs text-red-700 dark:text-red-400">{result.error}
      {result.book ? <> <Link to={`/works/${result.book.id}`} className="underline underline-offset-2">Open it</Link></> : null}
    </span>
  ) : null;
}

/** Only without JavaScript, where nothing saves by itself. */
export function PlainSave({ label }: { label: string }) {
  return <noscript><button type="submit" aria-label={`Save ${label}`} className="mt-1 rounded border border-gray-300 px-2 text-xs dark:border-gray-700">Save</button></noscript>;
}

/**
 * Text that saves when left, if it changed. Enter saves unless `multiline`; Escape puts the old text back. What was typed
 * stays after a failed save. Text that changes underneath (a finished lookup) shows as long as nobody is in the box, and
 * leaving an untouched box never saves it.
 */
export function TextField({ id, name, label, value, fields, multiline, wrap, gap, placeholder, inputMode, className }: {
  id?: string; name: string; label: string; value: string; fields: Fields; multiline?: boolean; wrap?: boolean; gap?: boolean;
  placeholder?: string; inputMode?: "decimal" | "numeric"; className?: string;
}) {
  const fetcher = useFetcher<EditResult>();
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const base = useRef(value);
  const reverting = useRef(false);
  const failed = fetcher.state === "idle" && !!fetcher.data && "error" in fetcher.data;
  useEffect(() => {
    if (!focused.current && fetcher.state === "idle" && !failed) setDraft(value);
  }, [value, fetcher.state, failed, fetcher.data]);

  type Box = HTMLInputElement | HTMLTextAreaElement;
  const props = {
    id, name, placeholder, value: draft, "aria-label": label, autoComplete: "off",
    "aria-invalid": failed && draft !== value ? true : undefined,
    className: cn(className ?? FIELD, gap && !draft && FIELD_GAP),
    onChange: (e: { currentTarget: Box }) => setDraft(e.currentTarget.value),
    onFocus: () => { focused.current = true; base.current = failed ? value : draft; },
    onBlur: (e: FocusEvent<Box>) => {
      focused.current = false;
      const typed = e.currentTarget.value.trim();
      if (reverting.current || typed === base.current.trim()) {
        if (failed) clearNotice();
        reverting.current = false;
        setDraft(value);
        return;
      }
      fetcher.submit({ ...fields, [name]: typed }, { method: "post" });
    },
    onKeyDown: (e: KeyboardEvent<Box>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Escape") {
        reverting.current = true;
        e.currentTarget.blur();
      } else if (e.key === "Enter" && !multiline) {
        e.preventDefault();
        e.currentTarget.blur();
      }
    },
  };
  return (
    <fetcher.Form method="post" className={cn(!wrap && !multiline && "inline-block")}>
      <Hidden fields={fields} />
      {multiline || wrap ? <textarea rows={multiline ? 4 : 1} {...props} /> : <input inputMode={inputMode} {...props} />}
      <PlainSave label={label} />
      {draft !== value ? <FieldError result={fetcher.state === "idle" ? fetcher.data : undefined} /> : null}
    </fetcher.Form>
  );
}

/** A choice that saves as soon as it is made. */
export function PickField({ name, label, value, options, fields, className }: {
  name: string; label: string; value: string; options: readonly (readonly [value: string, label: string])[]; fields: Fields; className?: string;
}) {
  const fetcher = useFetcher<EditResult>();
  return (
    <fetcher.Form method="post" className="inline-block">
      <Hidden fields={fields} />
      <select
        name={name} aria-label={label} className={className ?? FIELD}
        value={String(fetcher.formData?.get(name) ?? value)}
        onChange={(e) => fetcher.submit({ ...fields, [name]: e.currentTarget.value }, { method: "post" })}
      >
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
      <PlainSave label={label} />
      <FieldError result={fetcher.data} />
    </fetcher.Form>
  );
}

/** A checkbox that saves when pressed. A button, so it does so without JavaScript too. */
export function CheckField({ name, label, checked, fields }: { name: string; label: string; checked: boolean; fields: Fields }) {
  const fetcher = useFetcher<EditResult>();
  const pending = fetcher.formData?.get(name);
  const on = pending == null ? checked : pending === "1";
  return (
    <fetcher.Form method="post">
      <Hidden fields={fields} />
      <button type="submit" name={name} value={on ? "0" : "1"} role="checkbox" aria-checked={on} className="inline-flex items-center gap-1.5 text-left text-gray-700 dark:text-gray-300">
        <span aria-hidden="true" className={cn("flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border text-[10px] leading-none", on ? "border-orange-600 bg-orange-600 text-white" : "border-gray-400 bg-white dark:border-gray-600 dark:bg-gray-900")}>{on ? "✓" : ""}</span>
        {label}
      </button>
      <FieldError result={fetcher.data} />
    </fetcher.Form>
  );
}

/** A small button that saves something by itself. */
export function ActionButton({ label, fields, children }: { label: string; fields: Fields; children: ReactNode }) {
  const fetcher = useFetcher<EditResult>();
  return (
    <fetcher.Form method="post" className="shrink-0">
      <Hidden fields={fields} />
      <button type="submit" aria-label={label} disabled={fetcher.state !== "idle"} className="block text-xs leading-5 text-orange-600 hover:underline disabled:opacity-50 dark:text-orange-400">{children}</button>
      <FieldError result={fetcher.data} />
    </fetcher.Form>
  );
}

/** The × on a token. */
export function RemoveButton({ label, fields }: { label: string; fields: Fields }) {
  const fetcher = useFetcher<EditResult>();
  return (
    <fetcher.Form method="post" className="flex items-center">
      <Hidden fields={fields} />
      <button type="submit" aria-label={label} title={label} disabled={fetcher.state !== "idle"} className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-orange-700 dark:hover:bg-gray-800 dark:hover:text-orange-400">
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <FieldError result={fetcher.data} />
    </fetcher.Form>
  );
}
