import { useState, type FormEvent, type ReactNode } from "react";
import { useFetcher } from "react-router";
import { resizeToJpeg } from "../lib/resize-image";
import { Button } from "./Button";
import { Input } from "./Input";
import { SaveFeedback, type SaveResult } from "./NoteField";
import { PopPanel } from "./PopPanel";

/** Covers are small on every screen; 1000px on the long edge keeps an upload around 100–200 KB. */
const COVER_EDGE = 1000;
const COVER_QUALITY = 0.85;

/**
 * The cover (`children`), which opens a panel to set the book's own by upload or link, or remove it. With JS an upload is resized to JPEG in
 * the browser first; without JS the file posts as-is and the server's 2 MB limit applies.
 */
export function ChangeCover({ workId, coverSource, children }: { workId: number; coverSource: string | null; children: ReactNode }) {
  const fetcher = useFetcher<SaveResult>();
  const [preparing, setPreparing] = useState<string | null>(null);
  const action = `/works/${workId}`;

  async function upload(e: FormEvent<HTMLFormElement>) {
    const file = (e.currentTarget.elements.namedItem("image") as HTMLInputElement).files?.[0];
    if (!file) return;
    e.preventDefault();
    setPreparing(null);
    try {
      const { blob } = await resizeToJpeg(file, COVER_EDGE, COVER_QUALITY);
      const form = new FormData();
      form.set("intent", "set_cover_upload");
      form.set("image", new File([blob], "cover.jpg", { type: "image/jpeg" }));
      fetcher.submit(form, { method: "post", action, encType: "multipart/form-data" });
    } catch {
      setPreparing("That image couldn't be read. Try a JPEG or PNG.");
    }
  }

  return (
    <PopPanel
      label="Change cover" triggerClass="group relative block w-28 rounded-md md:w-full" panelClass="w-72 space-y-3"
      trigger={(
        <>
          {children}
          <span aria-hidden="true" className="absolute bottom-2 right-2 rounded bg-gray-900/80 px-2 py-0.5 text-xs text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
            Change
          </span>
        </>
      )}
    >
        <fetcher.Form method="post" action={action} encType="multipart/form-data" onSubmit={upload} className="space-y-1.5">
          <input type="hidden" name="intent" value="set_cover_upload" />
          <input
            type="file" name="image" accept="image/*" aria-label="Cover image"
            className="block w-full text-xs text-gray-600 file:mr-2 file:rounded file:border-0 file:bg-gray-100 file:px-2 file:py-1 dark:text-gray-300 dark:file:bg-gray-800 dark:file:text-gray-200"
          />
          <Button type="submit" variant="secondary" size="sm">Upload</Button>
        </fetcher.Form>
        <fetcher.Form method="post" action={action} className="flex gap-2">
          <input type="hidden" name="intent" value="set_cover_link" />
          <Input type="url" name="url" placeholder="https://…" aria-label="Cover image link" className="min-w-0 flex-1" required />
          <Button type="submit" variant="secondary" size="sm">Use link</Button>
        </fetcher.Form>
        {coverSource === "upload" || coverSource === "link" ? (
          <fetcher.Form method="post" action={action}>
            <input type="hidden" name="intent" value="remove_cover" />
            <Button type="submit" variant="secondary" size="sm">Remove my cover</Button>
          </fetcher.Form>
        ) : null}
        {preparing ? <p role="alert" className="text-xs text-red-700 dark:text-red-400">{preparing}</p> : <SaveFeedback fetcher={fetcher} />}
    </PopPanel>
  );
}
