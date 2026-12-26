import { useEffect, useRef, useState } from "react";
import { Form, Link, NavLink, Outlet, useNavigate } from "react-router";
import { Download, Info, LogOut, Plus, Search, Undo2 } from "lucide-react";
import { cn } from "../lib/cn";
import { isAddShortcut, isPaletteShortcut, isPlainClick, MENU_ITEMS, PHONE_MENU_ITEMS, SIDEBAR_ITEMS, TAB_ITEMS, type NavItem } from "../lib/nav";
import { ADD_LABEL, type Side } from "../lib/side";
import { noticeOf, publishNotice, type Undoing } from "../lib/save-notice";
import { Badge } from "./Badge";
import { CommandPalette } from "./CommandPalette";
import { RowMenu } from "./RowMenu";
import { SideSwitch } from "./SideSwitch";
import { SaveToast } from "./SaveToast";

const ITEM = "flex min-h-9 items-center gap-2 rounded-md px-2.5 py-1.5 text-sm transition-colors";
const IDLE = "text-gray-600 hover:bg-gray-200/60 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100";
const ACTIVE = "bg-white font-semibold text-gray-900 ring-1 ring-gray-200 dark:bg-gray-800 dark:text-gray-50 dark:ring-gray-700";
const TAB = "relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs";
const MENU_ROW = "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800";

function TidyBadge({ item, count }: { item: NavItem; count: number }) {
  return item.badge === "tidy" && count > 0 ? <Badge tone="accent" className="ml-auto">{count}</Badge> : null;
}

/** Scan/Import links, then the Export download and the Log out form. Shared by the sidebar More menu and the phone menu. */
export function MenuRows({ items }: { items: readonly NavItem[] }) {
  return (
    <>
      {items.map(({ to, label, icon: Icon }) => (
        <Link key={to} to={to} className={MENU_ROW}>
          <Icon className="h-4 w-4" aria-hidden="true" />{label}
        </Link>
      ))}
      <a href="/export?format=json" className={MENU_ROW}>
        <Download className="h-4 w-4" aria-hidden="true" />Export
      </a>
      <Link to="/credits" className={MENU_ROW}>
        <Info className="h-4 w-4" aria-hidden="true" />Credits
      </Link>
      <Form method="post" action="/logout">
        <button type="submit" className={MENU_ROW}>
          <LogOut className="h-4 w-4" aria-hidden="true" />Log out
        </button>
      </Form>
    </>
  );
}

/** Says so when something has just been removed or merged. */
function useUndoNotice(undo: Undoing) {
  const seen = useRef(undo.latest?.id ?? 0);
  useEffect(() => {
    const notice = noticeOf(undo, seen.current);
    seen.current = Math.max(seen.current, undo.latest?.id ?? 0);
    if (notice) publishNotice(notice);
  }, [undo]);
}

/** Scanning a shelf finds books only. */
const onSide = (items: readonly NavItem[], side: Side) => (side === "screen" ? items.filter((i) => i.to !== "/scan") : items);

export function AppShell({ side, tidyCount, undo }: { side: Side; tidyCount: number; undo: Undoing }) {
  const addLabel = ADD_LABEL[side];
  const tabs = onSide(TAB_ITEMS, side);
  const navigate = useNavigate();
  useUndoNotice(undo);
  const [paletteOpen, setPaletteOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isPaletteShortcut(e)) {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (!isAddShortcut(e)) return;
      e.preventDefault();
      navigate("/add");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navigate]);

  return (
    <div className="min-h-dvh bg-gray-50 md:flex dark:bg-gray-950">
      <aside className="sticky top-0 hidden h-dvh w-44 shrink-0 flex-col gap-3 border-r border-gray-200 bg-gray-100 px-2 py-3 md:flex dark:border-gray-800 dark:bg-gray-900">
        <Link
          to="/library"
          onClick={(e) => { if (!isPlainClick(e)) return; e.preventDefault(); setPaletteOpen(true); }}
          className="flex w-full items-center gap-2 rounded-md border border-gray-200 bg-white px-2 py-1.5 text-sm text-gray-500 hover:border-gray-300 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-400"
        >
          <Search className="h-3.5 w-3.5" aria-hidden="true" />
          Search…
          <kbd className="ml-auto rounded border border-gray-300 px-1 font-sans text-[10px] font-normal text-gray-600 dark:border-gray-700 dark:text-gray-400">⌘K</kbd>
        </Link>
        <SideSwitch side={side} />
        <nav aria-label="Main" className="flex flex-col gap-0.5">
          {SIDEBAR_ITEMS.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => cn(ITEM, isActive ? ACTIVE : IDLE)}>
              <item.icon className="h-4 w-4" aria-hidden="true" />
              {item.label}
              <TidyBadge item={item} count={tidyCount} />
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-0.5">
          {undo.count > 0 ? (
            <NavLink to="/undo" className={({ isActive }) => cn(ITEM, isActive ? ACTIVE : IDLE)}>
              <Undo2 className="h-4 w-4" aria-hidden="true" />{`Undo (${undo.count})`}
            </NavLink>
          ) : null}
          <Link to="/add" className={cn(ITEM, "font-semibold text-gray-900 hover:bg-gray-200/60 dark:text-gray-100 dark:hover:bg-gray-800")}>
            <Plus className="h-4 w-4" aria-hidden="true" />{addLabel}
            <kbd className="ml-auto rounded border border-gray-300 px-1 font-sans text-[10px] font-normal text-gray-600 dark:border-gray-700 dark:text-gray-400">A</kbd>
          </Link>
          <RowMenu label="More" placement="above-left">
            <MenuRows items={onSide(MENU_ITEMS, side)} />
          </RowMenu>
        </div>
      </aside>
      <div className="sticky top-0 z-20 flex items-center justify-between border-b border-gray-200 bg-gray-50/95 px-4 py-2 backdrop-blur md:hidden dark:border-gray-800 dark:bg-gray-950/95">
        {/* With Undo showing there is no room for the name. */}
        <span className={cn("font-serif text-base font-semibold text-gray-900 dark:text-gray-50", undo.count > 0 && "max-[439px]:hidden")}>Earmark</span>
        <SideSwitch side={side} />
        <div className="flex items-center gap-2">
          {undo.count > 0 ? (
            <NavLink to="/undo" className="flex min-h-10 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-orange-700 dark:text-orange-400">
              <Undo2 className="h-4 w-4" aria-hidden="true" />{`Undo (${undo.count})`}
            </NavLink>
          ) : null}
          <RowMenu label="Menu">
            <Link to="/add" className={MENU_ROW}>
              <Plus className="h-4 w-4" aria-hidden="true" />{addLabel}
            </Link>
            <MenuRows items={PHONE_MENU_ITEMS} />
          </RowMenu>
        </div>
      </div>
      <main className="mx-auto w-full max-w-5xl min-w-0 px-4 pt-6 pb-24 md:pb-6">
        <Outlet />
      </main>
      <SaveToast />
      <nav
        aria-label="Tabs"
        className={cn("fixed inset-x-0 bottom-0 z-20 grid border-t border-gray-200 bg-gray-50/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden dark:border-gray-800 dark:bg-gray-950/95", tabs.length === 3 ? "grid-cols-3" : "grid-cols-4")}
      >
        {tabs.map((item) => {
          const inner = (
            <>
              <item.icon className="h-5 w-5" aria-hidden="true" />
              {item.label}
              {item.badge === "tidy" && tidyCount > 0 ? (
                <Badge tone="accent" className="absolute right-[18%] top-1 px-1.5 py-0 text-[10px]">{tidyCount}</Badge>
              ) : null}
            </>
          );
          if (item.palette) {
            return (
              <Link
                key={item.label} to={item.to}
                onClick={(e) => { if (!isPlainClick(e)) return; e.preventDefault(); setPaletteOpen(true); }}
                className={cn(TAB, "text-gray-500 dark:text-gray-400")}
              >
                {inner}
              </Link>
            );
          }
          return (
            <NavLink
              key={item.to} to={item.to} end={item.end}
              className={({ isActive }) => cn(TAB, isActive ? "font-semibold text-orange-700 dark:text-orange-400" : "text-gray-500 dark:text-gray-400")}
            >
              {inner}
            </NavLink>
          );
        })}
      </nav>
      <CommandPalette side={side} open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}
