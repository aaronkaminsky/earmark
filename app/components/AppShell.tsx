import { Form, NavLink, Outlet } from "react-router";
import { Bell, Download, Layers, LogOut, Library as LibraryIcon, Plus, Star, Upload, Users } from "lucide-react";
import { cn } from "../lib/cn";
import { Badge } from "./Badge";

const LINKS = [
  { to: "/", label: "Library", icon: LibraryIcon, end: true },
  { to: "/series", label: "Series", icon: Layers, end: false },
  { to: "/creators", label: "Creators", icon: Users, end: false },
  { to: "/add", label: "Add", icon: Plus, end: false },
  { to: "/import", label: "Import", icon: Upload, end: false },
  { to: "/follows", label: "Follows", icon: Star, end: false },
  { to: "/releases", label: "Releases", icon: Bell, end: false },
] as const;

export function AppShell({ newReleases }: { newReleases: number }) {
  return (
    <div className="min-h-dvh bg-gray-50 dark:bg-gray-950">
      <header className="sticky top-0 z-10 border-b border-gray-200/60 bg-white/80 backdrop-blur dark:border-gray-800/60 dark:bg-gray-950/80">
        <nav className="mx-auto flex max-w-5xl flex-wrap items-center gap-1 px-4 py-3">
          {LINKS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  "flex min-h-10 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                  isActive
                    ? "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300"
                    : "text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800",
                )
              }
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {label}
              {to === "/releases" && newReleases > 0 ? <Badge tone="accent">{newReleases}</Badge> : null}
            </NavLink>
          ))}
          <a
            href="/export?format=json"
            className={cn(
              "ml-auto flex min-h-10 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium",
              "text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800",
            )}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Export
          </a>
          <Form method="post" action="/logout">
            <button
              type="submit"
              className={cn(
                "flex min-h-10 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium",
                "text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800",
              )}
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              Log out
            </button>
          </Form>
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
