import { useEffect, useState } from "react";
import { useFetcher, useNavigate, useSubmit } from "react-router";
import { Command } from "cmdk";
import { paletteStatus } from "../lib/nav";
import { ADD_LABEL, SIDE_LABEL, type Side } from "../lib/side";
import { elsewhereText, useReturnTo } from "./SideSwitch";
import type { loader } from "../routes/search";

const ACTIONS = [
  { label: "Scan", to: "/scan" },
  { label: "Import", to: "/import" },
  { label: "Export", href: "/export?format=json" },
  { label: "Tidy up", to: "/tidy" },
] as const;

const ITEM = "flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm text-gray-700 data-[selected=true]:bg-gray-100 dark:text-gray-200 dark:data-[selected=true]:bg-gray-800";
const GROUP = "px-1 py-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-gray-500 dark:[&_[cmdk-group-heading]]:text-gray-400";

export function CommandPalette({ side, open, onOpenChange }: { side: Side; open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const fetcher = useFetcher<typeof loader>();
  const [query, setQuery] = useState("");
  const q = query.trim();
  const searching = q.length >= 2;
  const results = searching ? fetcher.data : undefined;
  const submit = useSubmit();
  const returnTo = useReturnTo();
  const elsewhere = results?.elsewhere;
  const actions = [{ label: ADD_LABEL[side], to: "/add" }, ...ACTIONS.filter((a) => side !== "screen" || a.label !== "Scan")].filter((a) => a.label.toLowerCase().includes(q.toLowerCase()));
  const loading = fetcher.state !== "idle";
  const hits = (results?.works.length ?? 0) + (results?.series.length ?? 0) + (results?.creators.length ?? 0) + actions.length;
  const status = paletteStatus({ searching, loading, hits, failed: results?.failed });

  useEffect(() => { if (!open) setQuery(""); }, [open]);

  const close = () => { onOpenChange(false); setQuery(""); };
  const go = (to: string) => { navigate(to); close(); };

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(o) => { onOpenChange(o); if (!o) setQuery(""); }}
      label="Search"
      shouldFilter={false}
      loop
      vimBindings={false}
      overlayClassName="fixed inset-0 z-40 bg-gray-950/40"
      contentClassName="fixed left-1/2 top-[15vh] z-50 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 overflow-hidden rounded-md border border-gray-200 bg-white shadow-lg dark:border-gray-700 dark:bg-gray-900"
    >
      <Command.Input
        value={query}
        onValueChange={(v) => {
          setQuery(v);
          const t = v.trim();
          if (t.length >= 2) fetcher.load(`/search?q=${encodeURIComponent(t)}`);
        }}
        placeholder="Search books, series, creators…"
        className="w-full border-b border-gray-200 bg-transparent px-3 py-3 text-sm text-gray-900 placeholder:text-gray-500 focus:outline-none dark:border-gray-700 dark:placeholder:text-gray-400 dark:text-gray-100"
      />
      <div role="status" className={status === "none" ? "" : "px-3 py-1 text-xs text-gray-500 dark:text-gray-400"}>
        {status === "searching" ? "Searching…" : status === "empty" ? "No matches." : status === "failed" ? "Search failed. Try again." : ""}
      </div>
      <Command.List className={`max-h-80 overflow-y-auto p-1${loading && searching ? " [&_[cmdk-group]]:opacity-60" : ""}`}>
        {results?.works.length ? (
          <Command.Group heading={side === "books" ? "Books" : side === "screen" ? "Films and shows" : "Books, films and shows"} className={GROUP}>
            {results.works.map((w) => (
              <Command.Item key={w.id} value={`work-${w.id}`} className={ITEM} onSelect={() => go(`/works/${w.id}`)}>
                <span className="truncate">{w.title}</span>
                {w.authors ? <span className="truncate text-gray-600 dark:text-gray-400">{w.authors}</span> : null}
              </Command.Item>
            ))}
          </Command.Group>
        ) : null}
        {results?.series.length ? (
          <Command.Group heading="Series" className={GROUP}>
            {results.series.map((s) => (
              <Command.Item key={s.id} value={`series-${s.id}`} className={ITEM} onSelect={() => go(`/series/${s.id}`)}>
                {s.name}
              </Command.Item>
            ))}
          </Command.Group>
        ) : null}
        {results?.creators.length ? (
          <Command.Group heading="Creators" className={GROUP}>
            {results.creators.map((c) => (
              <Command.Item key={c.id} value={`creator-${c.id}`} className={ITEM} onSelect={() => go(`/creators/${c.id}`)}>
                {c.name}
              </Command.Item>
            ))}
          </Command.Group>
        ) : null}
        {elsewhere ? (
          <Command.Group className={GROUP}>
            {/* The palette stays open, and its search runs again on the other side. */}
            <Command.Item value="switch-side" className={ITEM} onSelect={() => submit({ side: elsewhere.side, returnTo }, { method: "post", action: "/side", replace: true, preventScrollReset: true })}>
              {elsewhereText(elsewhere)}. Show {SIDE_LABEL[elsewhere.side]}
            </Command.Item>
          </Command.Group>
        ) : null}
        {searching ? (
          <Command.Group className={GROUP}>
            <Command.Item value="search-library" className={ITEM} onSelect={() => go(`/library?q=${encodeURIComponent(q)}`)}>
              Search library for "{q}"
            </Command.Item>
          </Command.Group>
        ) : null}
        {actions.length ? (
          <Command.Group heading="Actions" className={GROUP}>
            {actions.map((a) => (
              <Command.Item
                key={a.label} value={`action-${a.label}`} className={ITEM}
                onSelect={() => {
                  if ("href" in a) { close(); window.location.assign(a.href); } else go(a.to);
                }}
              >
                {a.label}
              </Command.Item>
            ))}
          </Command.Group>
        ) : null}
      </Command.List>
    </Command.Dialog>
  );
}
