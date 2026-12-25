import { useEffect, useState } from "react";
import { useSubmit } from "react-router";
import type { Fields } from "../lib/book-edits";
import { clearNotice, useNotice } from "../lib/save-notice";

const SHOWN_MS = 8000;
const ACTION = "underline underline-offset-2 hover:text-orange-200 dark:hover:text-orange-700";

/** Names the last field saved, or book removed or merged, and offers Undo for a few seconds. A save that failed after its page was left stays until answered. */
export function SaveToast() {
  const notice = useNotice();
  const submit = useSubmit();
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!notice || notice.failed || held) return;
    const timer = setTimeout(clearNotice, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [notice, held]);
  const post = (fields: Fields, extra: Fields = {}) => {
    setHeld(false);
    clearNotice();
    submit({ ...fields, ...extra }, { method: "post", action: `/works/${notice!.workId}`, navigate: false });
  };
  const undoAction = (id: number) => {
    setHeld(false);
    clearNotice();
    submit({ id: String(id) }, { method: "post", action: "/undo" });
  };
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-20 z-30 flex justify-center md:bottom-6">
      {notice ? (
        <div
          onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}
          className="pointer-events-auto flex items-center gap-3 rounded-full bg-gray-800 px-4 py-2 text-sm text-white shadow-lg dark:bg-gray-100 dark:text-gray-900"
        >
          <span>{notice.text}</span>
          {notice.undo ? <button type="button" className={ACTION} onClick={() => post(notice.undo!, { undoing: "1" })}>Undo</button> : null}
          {notice.undoId ? <button type="button" className={ACTION} onClick={() => undoAction(notice.undoId!)}>Undo</button> : null}
          {notice.failed ? (
            <>
              <button type="button" className={ACTION} onClick={() => post(notice.failed!)}>Try again</button>
              <button type="button" className={ACTION} onClick={clearNotice}>Dismiss</button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
