# Visual Design Pass (Round 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Apply a bold/playful visual design system — accent color, generous rounding, soft shadows, `lucide-react` icons, and a small shared `app/components/` primitive layer — across every existing route, replacing the current unstyled semantic HTML.

**Architecture:** A thin component layer (`Button`, `Input`, `Select`, `Textarea`, `Badge`, `Card`, `PageHeader`, `EmptyState`, plus two small necessary composites — `icons.ts`'s `mediaTypeIcon()` and `CoverThumb`) wraps real native HTML elements with Tailwind classes. Every route imports these instead of bare `<button>`/`<input>`/`<table>` tags; two tiny new dependencies (`clsx`, `lucide-react`) support it. One route (`_app.tsx`) is rewritten as a real header/shell (`AppShell`). Two library functions gain a `coverUrl` column via an additive `LEFT JOIN edition` (matching an existing `MIN(...)` aggregation pattern already used in both files).

**Tech Stack:** React Router 8 (fs-routes), Tailwind CSS v4, Drizzle ORM 0.45 + better-sqlite3, vitest, Playwright, `lucide-react`, `clsx`.

**Spec:** `docs/superpowers/specs/2026-07-20-visual-design-pass-design.md`

## Global Constraints

- Node 22 (CI pins it; local may differ — don't use >22 APIs).
- Parameterized SQL only; never interpolate user input. Follow the existing `db.$client.prepare(...).all(...params)` pattern used throughout `app/lib/*.server.ts`.
- Match existing style: relative imports (not the `~/*` path alias — it exists in `tsconfig.json` but no route file uses it), no added comments/docstrings, route modules keep their existing loader/action logic untouched unless a step below says otherwise.
- **No component-rendering tests are added.** This codebase has zero React rendering test infrastructure (no `@testing-library/react`, no jsdom environment configured in `vitest.config`/`vite.config.ts`) — adding one would be new tooling the spec's own "avoid overkill" reasoning (component-architecture decision) argues against for a ~10-page personal app. Every component wraps real semantic HTML with unchanged `name` attributes, button text, and status codes, so verification for presentational tasks is: `npm run typecheck` (catches prop/type errors), the existing unit/route/e2e suite passing unmodified (proves no behavioral regression), and a manual browser walkthrough (Task 15) — exactly the strategy the spec's own Testing section specifies. Tasks that touch real query/business logic (Task 4, and the `seriesProgress` extension inside Task 7) get genuine TDD (failing test first) as usual.
- **Two small extensions beyond the spec's literal component list**, both necessary and each reused in ≥2 files (same DRY reasoning the spec used to justify the component layer at all): a `Textarea` primitive (used by the Work-detail and Import pages) and a `CoverThumb` composite (built on `icons.ts`, used by Library/Series-detail/Work-detail/Add). Both are introduced in Task 2.
- **One data-query extension beyond the spec's literal "Data change" bullet**: the spec states series-detail "does get real cover art... via the existing edition data these loaders are already close to fetching" — true in spirit, but `seriesProgress` (`app/lib/series.server.ts`) doesn't actually select `coverUrl` or the series' own `mediaType` today. Task 7 adds both with a real failing-test-first cycle, mirroring Task 4's pattern exactly.
- Accent color = Tailwind's built-in `orange` palette (primary actions, links, active nav, focus rings). Status/state colors = Tailwind's `slate`/`blue`/`green`/`red` palettes. No custom color tokens are added to `app/app.css` — the component layer itself (specifically `Badge`'s `TONE_STYLES` map and `Button`'s `VARIANT_STYLES` map) is the single edit point for round-2 recoloring, so a token indirection layer would be redundant.
- `app/routes/_app.export.tsx` has no page task in this plan and needs none: its `loader` returns a raw CSV/JSON `Response` directly with no `export default` component — there is no JSX to restyle. Its only visual surface is the "Export" nav link, which Task 3's `AppShell` already styles.
- Commit after every task; never push or merge without the user.
- The live DB at the ROOT checkout is real user data. This plan runs in a worktree; only touch the root DB if the user asks for a real-corpus acceptance pass.

---

### Task 1: Dependencies and global tokens

**Files:**
- Modify: `package.json` (via `npm install`)
- Create: `app/lib/cn.ts`
- Modify: `app/app.css`

**Interfaces:**
- Produces: `cn(...inputs: ClassValue[]): string` from `app/lib/cn.ts` — every component in Task 2 onward imports this.

- [ ] **Step 1: Install dependencies**

Run: `npm install clsx lucide-react`
Expected: `package.json`/`package-lock.json` updated; exits 0.

- [ ] **Step 2: Create the classname helper**

Create `app/lib/cn.ts`:

```ts
import { clsx, type ClassValue } from "clsx";

export function cn(...inputs: ClassValue[]): string {
  return clsx(inputs);
}
```

- [ ] **Step 3: Update global tokens**

Modify `app/app.css` — replace the `html, body` rule:

```css
@import "tailwindcss";

@theme {
  --font-sans: "Inter", ui-sans-serif, system-ui, sans-serif,
    "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji";
}

html,
body {
  @apply antialiased bg-gray-50 text-gray-900 dark:bg-gray-950 dark:text-gray-100;

  @media (prefers-color-scheme: dark) {
    color-scheme: dark;
  }
}
```

(Changed: `bg-white` → `bg-gray-50` so white `Card`s have visible contrast against the page background in light mode; added `antialiased` for crisper text per the interface-polish font-smoothing convention; added explicit `text-gray-900 dark:text-gray-100` as the default text color.)

- [ ] **Step 4: Verify**

Run: `npm run typecheck`
Expected: PASS (no route files changed yet, this just confirms the new dependency resolves).

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json app/lib/cn.ts app/app.css
git commit -m "chore: add clsx/lucide-react and global design tokens"
```

---

### Task 2: Component primitive library

**Files:**
- Create: `app/components/Button.tsx`
- Create: `app/components/Input.tsx`
- Create: `app/components/Select.tsx`
- Create: `app/components/Textarea.tsx`
- Create: `app/components/Badge.tsx`
- Create: `app/components/Card.tsx`
- Create: `app/components/PageHeader.tsx`
- Create: `app/components/EmptyState.tsx`
- Create: `app/components/icons.ts`
- Create: `app/components/CoverThumb.tsx`

**Interfaces:**
- Consumes: `cn` from `../lib/cn` (Task 1).
- Produces (exact names/props every later task relies on):
  - `Button({ variant?: "primary" | "secondary" | "danger", className?, ...ButtonHTMLAttributes })`
  - `Input({ className?, ...InputHTMLAttributes })`
  - `Select({ className?, ...SelectHTMLAttributes })`
  - `Textarea({ className?, ...TextareaHTMLAttributes })`
  - `Badge({ children, tone?: string, className? })` — `tone` looked up in a `Record<string, string>`, unknown/omitted tones fall back to a neutral gray style. Known tones: `want_to_read`, `in_progress`, `read`, `abandoned`, `active`, `paused`, `dropped`, `new`, `seen`, `added`, `dismissed`, `accent`, `neutral`.
  - `Card({ children, className? })`
  - `PageHeader({ title: string, action?: ReactNode })`
  - `EmptyState({ icon: LucideIcon, message: string, className? })`
  - `mediaTypeIcon(mediaType: string): LucideIcon` from `icons.ts`
  - `CoverThumb({ coverUrl: string | null | undefined, mediaType: string, size?: "sm" | "lg", className? })` — `size` defaults to `"sm"`.

- [ ] **Step 1: Button**

Create `app/components/Button.tsx`:

```tsx
import type { ButtonHTMLAttributes } from "react";
import { cn } from "../lib/cn";

export type ButtonVariant = "primary" | "secondary" | "danger";

const VARIANT_STYLES: Record<ButtonVariant, string> = {
  primary: "bg-orange-600 text-white hover:bg-orange-700 focus-visible:outline-orange-600",
  secondary:
    "bg-gray-100 text-gray-900 hover:bg-gray-200 focus-visible:outline-gray-400 " +
    "dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700",
  danger: "bg-red-600 text-white hover:bg-red-700 focus-visible:outline-red-600",
};

export function Button({
  variant = "primary",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return (
    <button
      className={cn(
        "inline-flex min-h-10 min-w-10 items-center justify-center gap-1.5 rounded-lg px-3.5 py-2",
        "text-sm font-medium transition-transform active:scale-[0.96]",
        "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
        "disabled:pointer-events-none disabled:opacity-50",
        VARIANT_STYLES[variant],
        className,
      )}
      {...props}
    />
  );
}
```

- [ ] **Step 2: Input, Select, Textarea**

Create `app/components/Input.tsx`:

```tsx
import type { InputHTMLAttributes } from "react";
import { cn } from "../lib/cn";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "min-h-10 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900",
        "placeholder:text-gray-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30",
        "dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500",
        className,
      )}
      {...props}
    />
  );
}
```

Create `app/components/Select.tsx`:

```tsx
import type { SelectHTMLAttributes } from "react";
import { cn } from "../lib/cn";

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "min-h-10 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900",
        "focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30",
        "dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100",
        className,
      )}
      {...props}
    />
  );
}
```

Create `app/components/Textarea.tsx`:

```tsx
import type { TextareaHTMLAttributes } from "react";
import { cn } from "../lib/cn";

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        "min-h-20 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900",
        "placeholder:text-gray-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30",
        "dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500",
        className,
      )}
      {...props}
    />
  );
}
```

- [ ] **Step 3: Badge**

Create `app/components/Badge.tsx`:

```tsx
import type { ReactNode } from "react";
import { cn } from "../lib/cn";

const TONE_STYLES: Record<string, string> = {
  want_to_read: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  paused: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  seen: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  in_progress: "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300",
  read: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300",
  active: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300",
  added: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300",
  abandoned: "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300",
  dropped: "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300",
  dismissed: "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300",
  new: "bg-orange-100 text-orange-700 dark:bg-orange-900 dark:text-orange-300",
  accent: "bg-orange-600 text-white dark:bg-orange-500",
  neutral: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
};

export function Badge({
  children,
  tone,
  className,
}: {
  children: ReactNode;
  tone?: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums",
        TONE_STYLES[tone ?? "neutral"] ?? TONE_STYLES.neutral,
        className,
      )}
    >
      {children}
    </span>
  );
}
```

- [ ] **Step 4: Card, PageHeader, EmptyState**

Create `app/components/Card.tsx`:

```tsx
import type { ReactNode } from "react";
import { cn } from "../lib/cn";

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "rounded-xl bg-white p-4",
        "shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_16px_-4px_rgba(0,0,0,0.08)]",
        "dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_8px_16px_-4px_rgba(0,0,0,0.4)]",
        className,
      )}
    >
      {children}
    </div>
  );
}
```

Create `app/components/PageHeader.tsx`:

```tsx
import type { ReactNode } from "react";

export function PageHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-balance text-2xl font-bold text-gray-900 dark:text-gray-50">{title}</h1>
      {action}
    </div>
  );
}
```

Create `app/components/EmptyState.tsx`:

```tsx
import type { LucideIcon } from "lucide-react";
import { cn } from "../lib/cn";

export function EmptyState({
  icon: Icon,
  message,
  className,
}: {
  icon: LucideIcon;
  message: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-2 rounded-xl border border-dashed border-gray-300 py-12",
        "text-center text-gray-500 dark:border-gray-700 dark:text-gray-400",
        className,
      )}
    >
      <Icon className="h-8 w-8" aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}
```

- [ ] **Step 5: icons.ts and CoverThumb**

Create `app/components/icons.ts`:

```ts
import { BookOpen, Clapperboard, Mic, Tv, type LucideIcon } from "lucide-react";

export const MEDIA_TYPE_ICONS: Record<string, LucideIcon> = {
  book: BookOpen,
  movie: Clapperboard,
  tv: Tv,
  podcast: Mic,
};

export function mediaTypeIcon(mediaType: string): LucideIcon {
  return MEDIA_TYPE_ICONS[mediaType] ?? BookOpen;
}
```

Create `app/components/CoverThumb.tsx`:

```tsx
import { cn } from "../lib/cn";
import { mediaTypeIcon } from "./icons";

const SIZE_STYLES = {
  sm: "h-14 w-10",
  lg: "h-48 w-32",
};

const ICON_SIZE_STYLES = {
  sm: "h-5 w-5",
  lg: "h-10 w-10",
};

export function CoverThumb({
  coverUrl,
  mediaType,
  size = "sm",
  className,
}: {
  coverUrl: string | null | undefined;
  mediaType: string;
  size?: "sm" | "lg";
  className?: string;
}) {
  const Icon = mediaTypeIcon(mediaType);
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-gray-100",
        "outline outline-1 -outline-offset-1 outline-black/10 dark:bg-gray-800 dark:outline-white/10",
        SIZE_STYLES[size],
        className,
      )}
    >
      {coverUrl ? (
        <img src={coverUrl} alt="" className="h-full w-full object-cover" />
      ) : (
        <Icon className={cn(ICON_SIZE_STYLES[size], "text-gray-400")} aria-hidden="true" />
      )}
    </div>
  );
}
```

- [ ] **Step 6: Verify**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add app/components
git commit -m "feat: add shared UI component primitives"
```

---

### Task 3: App shell / nav

**Files:**
- Create: `app/components/AppShell.tsx`
- Modify: `app/routes/_app.tsx`

**Interfaces:**
- Consumes: `Badge` (Task 2), `NavLink`/`Outlet` from `react-router`.
- Produces: `AppShell({ newReleases: number })` — renders the header nav plus `<Outlet />` for child routes.

- [ ] **Step 1: Implement AppShell**

Create `app/components/AppShell.tsx`:

```tsx
import { NavLink, Outlet } from "react-router";
import { Bell, Download, Layers, Library as LibraryIcon, Plus, Star, Upload } from "lucide-react";
import { cn } from "../lib/cn";
import { Badge } from "./Badge";

const LINKS = [
  { to: "/", label: "Library", icon: LibraryIcon, end: true },
  { to: "/series", label: "Series", icon: Layers, end: false },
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
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
```

(`Library` is imported and aliased to `LibraryIcon` because `Library` collides with a natural local name; `lucide-react` does export an icon named `Library`.)

- [ ] **Step 2: Wire into the layout route**

Modify `app/routes/_app.tsx` — replace the whole file:

```tsx
import { useLoaderData } from "react-router";
import type { Route } from "./+types/_app";
import { AppShell } from "../components/AppShell";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { newReleaseCount } from "../lib/releases.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  return { newReleases: newReleaseCount(getDb()) };
}

export default function AppLayout() {
  const { newReleases } = useLoaderData<typeof loader>();
  return <AppShell newReleases={newReleases} />;
}
```

- [ ] **Step 3: Verify**

Run: `npm run typecheck`
Expected: PASS.

Run: `npx vitest run`
Expected: PASS (no lib/route logic changed — this task only touches presentation).

- [ ] **Step 4: Commit**

```bash
git add app/components/AppShell.tsx app/routes/_app.tsx
git commit -m "feat: real app shell nav with icons and active state"
```

---

### Task 4: `searchLibrary` gains `coverUrl`

**Files:**
- Modify: `app/lib/search.server.ts`
- Test: `tests/search.test.ts`

**Interfaces:**
- Produces: `LibraryRow.coverUrl: string | null` — every later task reading `LibraryRow` (Task 5) can rely on this field.

- [ ] **Step 1: Write the failing test**

Append to `tests/search.test.ts` (add `upsertLibraryEntry` to the existing `catalog.server` import if not already imported — it already is, per the file's `seed()` helper):

```ts
test("includes coverUrl from the work's edition when present", () => {
  const db = createTestDb();
  const a = ingestCandidate(db, {
    provider: "t", externalId: "CV1", title: "Covered Book", authors: [],
    isbns: ["9780000000001"], coverUrl: "https://covers.example/cv1.jpg",
  });
  const b = ingestCandidate(db, {
    provider: "t", externalId: "CV2", title: "Coverless Book", authors: [], isbns: [],
  });
  upsertLibraryEntry(db, a.workId, { status: "read" });
  upsertLibraryEntry(db, b.workId, { status: "read" });

  const rows = searchLibrary(db, {});
  const covered = rows.find((r) => r.title === "Covered Book")!;
  const coverless = rows.find((r) => r.title === "Coverless Book")!;
  expect(covered.coverUrl).toBe("https://covers.example/cv1.jpg");
  expect(coverless.coverUrl).toBeNull();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/search.test.ts`
Expected: FAIL — `coverUrl` is `undefined` (property doesn't exist on the query result).

- [ ] **Step 3: Implement**

Modify `app/lib/search.server.ts`:

```ts
export type LibraryRow = {
  workId: number; title: string; authors: string; seriesName: string | null;
  seriesId: number | null; mediaType: string; status: string; rating: number | null; updatedAt: string;
  coverUrl: string | null;
};
```

And the query at the end of `searchLibrary`:

```ts
  return db.$client.prepare(
    `SELECT w.id workId, w.title, w.media_type mediaType, le.status, le.rating, le.updated_at updatedAt,
            COALESCE(group_concat(DISTINCT c.name), '') authors,
            MIN(s.name) seriesName, MIN(s.id) seriesId, MIN(e.cover_url) coverUrl
     FROM library_entry le
     JOIN work w ON w.id = le.work_id
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id
     LEFT JOIN series_work sw ON sw.work_id = w.id
     LEFT JOIN series s ON s.id = sw.series_id
     LEFT JOIN edition e ON e.work_id = w.id
     WHERE 1=1 ${idFilter} ${statusFilter} ${typeFilter}
     GROUP BY w.id
     ORDER BY ${sortCol} ${dir}`,
  ).all(...params) as LibraryRow[];
```

(Only the `LEFT JOIN edition e ON e.work_id = w.id` line and the `MIN(e.cover_url) coverUrl` select are new — everything else is unchanged.)

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS (including all pre-existing `search.test.ts` tests — the `LEFT JOIN` + `GROUP BY w.id` combination can't change row counts for existing tests, since `GROUP BY w.id` already collapsed the pre-existing `series_work`/`series` `LEFT JOIN` the same way).

- [ ] **Step 5: Commit**

```bash
git add app/lib/search.server.ts tests/search.test.ts
git commit -m "feat: searchLibrary returns each work's cover art"
```

---

### Task 5: Library page (`/`)

**Files:**
- Modify: `app/routes/_app._index.tsx`

**Interfaces:**
- Consumes: `Badge`, `Button`, `Card`, `CoverThumb`, `EmptyState`, `Input`, `PageHeader`, `Select`, `mediaTypeIcon` (Task 2), `LibraryRow.coverUrl` (Task 4).

- [ ] **Step 1: Implement**

Modify `app/routes/_app._index.tsx` — replace the whole file:

```tsx
import { eq } from "drizzle-orm";
import { ChevronDown, ChevronUp, Search } from "lucide-react";
import { Form, Link, redirect, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app._index";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { CoverThumb } from "../components/CoverThumb";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { mediaTypeIcon } from "../components/icons";
import { getDb } from "../db/client.server";
import { series } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { nextUpWidget, recentWantToRead } from "../lib/dashboard.server";
import { setSeriesFollowStatus, suggestedFollows } from "../lib/follows.server";
import {
  lastReleaseCheckAt, latestNewReleases, maybeStartBackgroundReleaseCheck, newReleaseCount,
} from "../lib/releases.server";
import { searchLibrary } from "../lib/search.server";
import { getProviders } from "../providers/index.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  maybeStartBackgroundReleaseCheck(db, getProviders(db));
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const dirParam = url.searchParams.get("dir");
  const sort = ["title", "author", "series", "updated"].includes(sortParam ?? "") ? (sortParam as "title" | "author" | "series" | "updated") : undefined;
  const dir = dirParam === "asc" || dirParam === "desc" ? dirParam : undefined;
  const rows = searchLibrary(db, {
    q: url.searchParams.get("q") ?? undefined,
    status: url.searchParams.get("status") ?? undefined,
    mediaType: url.searchParams.get("type") ?? undefined,
    sort,
    dir,
  });
  return {
    rows,
    widgets: {
      nextUp: nextUpWidget(db),
      releases: { count: newReleaseCount(db), latest: latestNewReleases(db), lastCheckedAt: lastReleaseCheckAt(db) },
      suggestions: suggestedFollows(db),
      wantToRead: recentWantToRead(db),
    },
  };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const seriesId = Number(form.get("seriesId"));
  if (!Number.isInteger(seriesId)) throw new Response("bad series", { status: 400 });
  const db = getDb();
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  if (!s) throw new Response("series not found", { status: 404 });
  if (intent === "follow") setSeriesFollowStatus(db, seriesId, "active");
  else if (intent === "dismiss") setSeriesFollowStatus(db, seriesId, "dropped");
  else throw new Response("bad intent", { status: 400 });
  return redirect("/");
}

function SortLink({ col, label }: { col: string; label: string }) {
  const [sp] = useSearchParams();
  const isActive = sp.get("sort") === col;
  const currentDir = sp.get("dir") !== "desc" ? "asc" : "desc";
  const nextDir = isActive && currentDir === "asc" ? "desc" : "asc";
  const next = new URLSearchParams(sp);
  next.set("sort", col); next.set("dir", nextDir);
  return (
    <Link to={`/?${next}`} className="inline-flex items-center gap-1 hover:text-orange-600 dark:hover:text-orange-400">
      {label}
      {isActive && currentDir === "asc" ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : null}
      {isActive && currentDir === "desc" ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : null}
    </Link>
  );
}

export default function Library() {
  const { rows, widgets } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <PageHeader title="Library" />
      <Form method="get" action="/" className="mb-6 flex flex-wrap gap-2">
        <Input
          name="q" defaultValue={sp.get("q") ?? ""}
          placeholder="Search title, author, series, notes" className="min-w-48 flex-1"
        />
        <Select name="status" defaultValue={sp.get("status") ?? ""}>
          <option value="">any status</option>
          {["want_to_read", "in_progress", "read", "abandoned"].map((s) => <option key={s}>{s}</option>)}
        </Select>
        <Select name="type" defaultValue={sp.get("type") ?? ""}>
          <option value="">any type</option>
          {["book", "movie", "tv", "podcast"].map((t) => <option key={t}>{t}</option>)}
        </Select>
        <Button type="submit">Search</Button>
      </Form>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {widgets.nextUp.length ? (
          <Card>
            <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">Next up</h2>
            <ul className="space-y-1.5 text-sm">
              {widgets.nextUp.map((n) => (
                <li key={n.workId}>
                  <Link to={`/works/${n.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{n.title}</Link>
                  {" — "}
                  <Link to={`/series/${n.seriesId}`} className="text-gray-500 hover:text-orange-600 dark:text-gray-400 dark:hover:text-orange-400">{n.seriesName}</Link>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
        {widgets.releases.count > 0 ? (
          <Card>
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
              <Link to="/releases" className="hover:text-orange-600 dark:hover:text-orange-400">New releases</Link>
              <Badge tone="accent">{widgets.releases.count}</Badge>
            </h2>
            <ul className="space-y-1.5 text-sm">
              {widgets.releases.latest.map((r) => (
                <li key={r.id}>{r.title} — <span className="text-gray-500 dark:text-gray-400">{r.seriesName}</span></li>
              ))}
            </ul>
          </Card>
        ) : null}
        {widgets.suggestions.length ? (
          <Card>
            <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">Suggested follows</h2>
            <ul className="space-y-1.5 text-sm">
              {widgets.suggestions.map((s) => (
                <li key={s.seriesId} className="flex items-center justify-between gap-2">
                  <span>
                    <Link to={`/series/${s.seriesId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{s.name}</Link>
                    {" "}<span className="text-gray-500 dark:text-gray-400">({s.readCount} read)</span>
                  </span>
                  <Form method="post" className="flex gap-1">
                    <input type="hidden" name="seriesId" value={s.seriesId} />
                    <Button name="intent" value="follow" type="submit" variant="secondary" className="min-h-0 px-2 py-1 text-xs">Follow</Button>
                    <Button name="intent" value="dismiss" type="submit" variant="secondary" className="min-h-0 px-2 py-1 text-xs">Dismiss</Button>
                  </Form>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
        {widgets.wantToRead.length ? (
          <Card>
            <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
              <Link to="/?status=want_to_read" className="hover:text-orange-600 dark:hover:text-orange-400">Want to read</Link>
            </h2>
            <ul className="space-y-1.5 text-sm">
              {widgets.wantToRead.map((w) => (
                <li key={w.workId}><Link to={`/works/${w.workId}`} className="hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link></li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>

      <div className="overflow-x-auto rounded-xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_16px_-4px_rgba(0,0,0,0.08)] dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_8px_16px_-4px_rgba(0,0,0,0.4)]">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <th className="px-4 py-3"></th>
              <th className="px-4 py-3"><SortLink col="title" label="Title" /></th>
              <th className="px-4 py-3"><SortLink col="author" label="Creator" /></th>
              <th className="px-4 py-3"><SortLink col="series" label="Series" /></th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Rating</th>
              <th className="px-4 py-3"><SortLink col="updated" label="Updated" /></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {rows.map((r) => {
              const TypeIcon = mediaTypeIcon(r.mediaType);
              return (
                <tr key={r.workId} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                  <td className="px-4 py-2"><CoverThumb coverUrl={r.coverUrl} mediaType={r.mediaType} /></td>
                  <td className="px-4 py-2"><Link to={`/works/${r.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.title}</Link></td>
                  <td className="px-4 py-2 text-gray-600 dark:text-gray-400">{r.authors}</td>
                  <td className="px-4 py-2">
                    {r.seriesId ? <Link to={`/series/${r.seriesId}`} className="hover:text-orange-600 dark:hover:text-orange-400">{r.seriesName}</Link> : <span className="text-gray-400">—</span>}
                  </td>
                  <td className="px-4 py-2">
                    <span className="inline-flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
                      <TypeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      {r.mediaType}
                    </span>
                  </td>
                  <td className="px-4 py-2"><Badge tone={r.status}>{r.status}</Badge></td>
                  <td className="px-4 py-2 tabular-nums">{r.rating ?? ""}</td>
                  <td className="px-4 py-2 text-gray-500 dark:text-gray-400">{r.updatedAt.slice(0, 10)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length === 0 ? <EmptyState icon={Search} message="No matches." className="mt-4" /> : null}
    </div>
  );
}
```

- [ ] **Step 2: Verify**

Run: `npm run typecheck`
Expected: PASS.

Run: `npx vitest run`
Expected: PASS (loader/action logic unchanged).

- [ ] **Step 3: Commit**

```bash
git add app/routes/_app._index.tsx
git commit -m "feat: restyle Library page with cover thumbnails and dashboard cards"
```

---

### Task 6: Series list page (`/series`)

**Files:**
- Modify: `app/routes/_app.series.tsx`

**Interfaces:**
- Consumes: `Badge`, `Button`, `EmptyState`, `Input`, `PageHeader`, `mediaTypeIcon` (Task 2).

- [ ] **Step 1: Implement**

Modify `app/routes/_app.series.tsx` — replace the whole file:

```tsx
import { ChevronDown, ChevronUp, Layers } from "lucide-react";
import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.series";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { mediaTypeIcon } from "../components/icons";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { listAllSeries } from "../lib/series.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const sort = ["name", "mediaType", "workCount"].includes(sortParam ?? "")
    ? (sortParam as "name" | "mediaType" | "workCount") : undefined;
  const dir = url.searchParams.get("dir") === "desc" ? "desc" : "asc";
  const rows = listAllSeries(getDb(), { q: url.searchParams.get("q") ?? undefined, sort, dir });
  return { rows };
}

function SortLink({ col, label }: { col: string; label: string }) {
  const [sp] = useSearchParams();
  const isActive = sp.get("sort") === col;
  const currentDir = sp.get("dir") !== "desc" ? "asc" : "desc";
  const nextDir = isActive && currentDir === "asc" ? "desc" : "asc";
  const next = new URLSearchParams(sp);
  next.set("sort", col); next.set("dir", nextDir);
  return (
    <Link to={`/series?${next}`} className="inline-flex items-center gap-1 hover:text-orange-600 dark:hover:text-orange-400">
      {label}
      {isActive && currentDir === "asc" ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : null}
      {isActive && currentDir === "desc" ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : null}
    </Link>
  );
}

export default function SeriesList() {
  const { rows } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <PageHeader title="Series" />
      <Form method="get" action="/series" className="mb-6 flex gap-2">
        <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search series" className="min-w-48 flex-1" />
        <Button type="submit">Search</Button>
      </Form>
      <div className="overflow-x-auto rounded-xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_16px_-4px_rgba(0,0,0,0.08)] dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_8px_16px_-4px_rgba(0,0,0,0.4)]">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <th className="px-4 py-3"><SortLink col="name" label="Name" /></th>
              <th className="px-4 py-3"><SortLink col="mediaType" label="Type" /></th>
              <th className="px-4 py-3"><SortLink col="workCount" label="Works" /></th>
              <th className="px-4 py-3">Follow status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {rows.map((r) => {
              const TypeIcon = mediaTypeIcon(r.mediaType);
              return (
                <tr key={r.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                  <td className="px-4 py-2"><Link to={`/series/${r.id}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.name}</Link></td>
                  <td className="px-4 py-2">
                    <span className="inline-flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
                      <TypeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      {r.mediaType}
                    </span>
                  </td>
                  <td className="px-4 py-2 tabular-nums">{r.workCount}</td>
                  <td className="px-4 py-2">
                    {r.followStatus ? <Badge tone={r.followStatus}>{r.followStatus}</Badge> : <span className="text-gray-400">not followed</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length === 0 ? <EmptyState icon={Layers} message="No series found." className="mt-4" /> : null}
    </div>
  );
}
```

(Also fixes the same GET-form hydration-mismatch bug already fixed on `/` and `/add`: adds `action="/series"` — this form never had it.)

- [ ] **Step 2: Verify**

Run: `npm run typecheck && npx vitest run`
Expected: both PASS.

- [ ] **Step 3: Commit**

```bash
git add app/routes/_app.series.tsx
git commit -m "feat: restyle Series list page"
```

---

### Task 7: Series detail page (`/series/:id`)

**Files:**
- Modify: `app/lib/series.server.ts`
- Modify: `app/routes/_app.series_.$id.tsx`
- Test: `tests/series.test.ts`

**Interfaces:**
- Produces: `seriesProgress()`'s return type gains `mediaType: string` (the series' own media type) and each entry in `works[]` gains `coverUrl: string | null`.
- Consumes: `Badge`, `Button`, `Card`, `CoverThumb`, `Input`, `PageHeader`, `Select` (Task 2).

- [ ] **Step 1: Write the failing test**

Append to `tests/series.test.ts`:

```ts
test("seriesProgress reports the series mediaType and each work's coverUrl", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "CV1", title: "Covered", authors: [],
    isbns: ["9780000000002"], coverUrl: "https://covers.example/cv.jpg",
    seriesName: "Cover Series", seriesPosition: 1,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "CV2", title: "Coverless", authors: [], isbns: [],
    seriesName: "Cover Series", seriesPosition: 2,
  });
  const [s] = db.select().from(series).where(eq(series.name, "Cover Series")).all();
  const p = seriesProgress(db, s.id);
  expect(p.mediaType).toBe("book");
  expect(p.works.find((w) => w.title === "Covered")!.coverUrl).toBe("https://covers.example/cv.jpg");
  expect(p.works.find((w) => w.title === "Coverless")!.coverUrl).toBeNull();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — `p.mediaType` and `p.works[...].coverUrl` are `undefined`.

- [ ] **Step 3: Implement**

Modify `app/lib/series.server.ts`'s `seriesProgress` function:

```ts
export function seriesProgress(db: Db, seriesId: number) {
  const [meta] = db.$client.prepare("SELECT name, media_type mediaType FROM series WHERE id=?")
    .all(seriesId) as { name: string; mediaType: string }[];
  const works = db.$client.prepare(
    `SELECT w.id workId, w.title, sw.position, le.status,
            ce.max_occurred lastReadAt, ce.max_ordinal lastOrdinal, MIN(e.cover_url) coverUrl
     FROM series_work sw
     JOIN work w ON w.id = sw.work_id
     LEFT JOIN library_entry le ON le.work_id = w.id
     LEFT JOIN (
       SELECT work_id, max(occurred_at) max_occurred, max(source_ordinal) max_ordinal
       FROM consumption_event GROUP BY work_id
     ) ce ON ce.work_id = w.id
     LEFT JOIN edition e ON e.work_id = w.id
     WHERE sw.series_id = ?
     GROUP BY w.id
     ORDER BY sw.position IS NULL, sw.position, w.title COLLATE NOCASE`,
  ).all(seriesId) as {
    workId: number; title: string; position: number | null; status: string | null;
    lastReadAt: string | null; lastOrdinal: number | null; coverUrl: string | null;
  }[];

  let lastReadWorkId: number | null = null;
  let best: { at: string; ord: number } | null = null;
  for (const w of works) {
    if (w.status !== "read") continue;
    const cur = { at: w.lastReadAt ?? "", ord: w.lastOrdinal ?? -1 };
    if (!best || cur.at > best.at || (cur.at === best.at && cur.ord >= best.ord)) {
      best = cur;
      lastReadWorkId = w.workId;
    }
  }

  let nextUnreadWorkId: number | null = null;
  const lastIdx = works.findIndex((w) => w.workId === lastReadWorkId);
  for (let i = lastIdx + 1; i < works.length; i++) {
    const w = works[i];
    if (!w.status || w.status === "want_to_read") { nextUnreadWorkId = w.workId; break; }
  }

  return {
    seriesName: meta?.name ?? "(unknown)",
    mediaType: meta?.mediaType ?? "book",
    works,
    lastReadWorkId,
    nextUnreadWorkId,
  };
}
```

(Only the `meta` query's columns, the `works` query's `LEFT JOIN edition`/`MIN(e.cover_url) coverUrl`/`GROUP BY w.id`, the result type, and the final return object's `mediaType` field are new. `mergeSeries`, `pendingUndoForTarget`, `undoLastMerge`, `listAllSeries`, `mergeDuplicateSeries`, `restampSeriesMediaTypes` are untouched.)

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS (including the pre-existing `seriesProgress` tests — those tests never give a work an ISBN, so `ingestCandidate` never creates an `edition` row for them; the new `LEFT JOIN edition` contributes at most one `NULL` row per work either way, so the added `GROUP BY w.id` is defensive — matching Task 4's pattern for when a work does have edition rows — not something the existing tests' data can trigger a difference from).

- [ ] **Step 5: Restyle the route**

Modify `app/routes/_app.series_.$id.tsx` — replace the whole file:

```tsx
import { and, eq, ne } from "drizzle-orm";
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.series_.$id";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { CoverThumb } from "../components/CoverThumb";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { series } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { FOLLOW_STATUSES, getSeriesFollow, setSeriesFollowStatus, type FollowStatus } from "../lib/follows.server";
import { mergeSeries, pendingUndoForTarget, seriesProgress, undoLastMerge } from "../lib/series.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const otherSeries = db.select({ id: series.id, name: series.name }).from(series)
    .where(ne(series.id, Number(params.id))).all();
  return {
    ...seriesProgress(db, Number(params.id)),
    otherSeries,
    follow: getSeriesFollow(db, Number(params.id)),
    pendingUndo: pendingUndoForTarget(db, Number(params.id)),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  if (intent === "follow") {
    const status = String(form.get("status"));
    if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) {
      throw new Response("bad status", { status: 400 });
    }
    const seriesId = Number(params.id);
    const [s] = getDb().select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    setSeriesFollowStatus(getDb(), seriesId, status as FollowStatus);
    return redirect(`/series/${seriesId}`);
  }
  if (intent === "rename") {
    const name = String(form.get("name") ?? "").trim();
    if (!name) throw new Response("bad name", { status: 400 });
    const seriesId = Number(params.id);
    const db = getDb();
    const [current] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!current) throw new Response("series not found", { status: 404 });
    const [collision] = db.select().from(series)
      .where(and(eq(series.name, name), eq(series.mediaType, current.mediaType), ne(series.id, seriesId))).all();
    if (collision) {
      throw new Response("name already used by another series of this type — use merge instead", { status: 400 });
    }
    db.update(series).set({ name }).where(eq(series.id, seriesId)).run();
    return redirect(`/series/${seriesId}`);
  }
  if (intent === "undo_merge") {
    const seriesId = Number(params.id);
    const db = getDb();
    if (!pendingUndoForTarget(db, seriesId)) throw new Response("nothing to undo", { status: 400 });
    const newSourceId = undoLastMerge(db);
    return redirect(`/series/${newSourceId}`);
  }
  if (intent !== "merge") throw new Response("bad intent", { status: 400 });
  const rawTargetId = form.get("targetId");
  if (rawTargetId === null || rawTargetId === "") {
    throw new Response("bad target", { status: 400 });
  }
  const targetId = Number(rawTargetId);
  if (!Number.isInteger(targetId)) throw new Response("bad target", { status: 400 });
  try {
    mergeSeries(getDb(), targetId, Number(params.id));
  } catch {
    throw new Response("series not found", { status: 404 });
  }
  return redirect(`/series/${targetId}`);
}

export default function SeriesPage() {
  const p = useLoaderData<typeof loader>();
  const last = p.works.find((w) => w.workId === p.lastReadWorkId);
  const next = p.works.find((w) => w.workId === p.nextUnreadWorkId);
  return (
    <div>
      <PageHeader title={p.seriesName} />
      <Card className="mb-6 space-y-1 text-sm">
        <p><strong className="font-semibold">Last read:</strong> {last ? last.title : "none"}</p>
        <p><strong className="font-semibold">Next up:</strong> {next ? next.title : "caught up (or nothing tracked)"}</p>
      </Card>

      <div className="mb-6 flex flex-wrap gap-3">
        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="follow" />
          {p.follow && p.follow.status !== "dropped" ? (
            <>
              <Select name="status" defaultValue={p.follow.status}>
                {["active", "paused", "dropped"].map((s) => <option key={s}>{s}</option>)}
              </Select>
              <Button type="submit" variant="secondary">Update follow</Button>
            </>
          ) : (
            <>
              <input type="hidden" name="status" value="active" />
              <Button type="submit">Follow</Button>
            </>
          )}
        </Form>

        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="rename" />
          <Input name="name" defaultValue={p.seriesName} />
          <Button type="submit" variant="secondary">Rename</Button>
        </Form>

        {p.pendingUndo ? (
          <Form method="post">
            <input type="hidden" name="intent" value="undo_merge" />
            <Button type="submit" variant="secondary">Undo merge of {p.pendingUndo}</Button>
          </Form>
        ) : null}
      </div>

      <ol className="mb-6 space-y-2">
        {p.works.map((w) => (
          <li key={w.workId} value={w.position ?? undefined} className="flex items-center gap-3">
            <CoverThumb coverUrl={w.coverUrl} mediaType={p.mediaType} />
            <div>
              <Link to={`/works/${w.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link>
              {" — "}
              {w.status ? <Badge tone={w.status}>{w.status}</Badge> : <span className="text-gray-500 dark:text-gray-400">not in library</span>}
            </div>
          </li>
        ))}
      </ol>

      {p.otherSeries.length ? (
        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="merge" />
          <Select name="targetId">
            {p.otherSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <Button type="submit" variant="secondary">Merge this series into selected</Button>
        </Form>
      ) : null}
    </div>
  );
}
```

- [ ] **Step 6: Verify**

Run: `npm run typecheck && npx vitest run`
Expected: both PASS.

- [ ] **Step 7: Commit**

```bash
git add app/lib/series.server.ts app/routes/_app.series_.$id.tsx tests/series.test.ts
git commit -m "feat: restyle Series detail page with per-work cover art"
```

---

### Task 8: Work detail page (`/works/:id`)

**Files:**
- Modify: `app/routes/_app.works.$id.tsx`

**Interfaces:**
- Consumes: `Badge`, `Button`, `Card`, `CoverThumb` (`size="lg"`), `Input`, `PageHeader`, `Select`, `Textarea` (Task 2).

- [ ] **Step 1: Implement**

Modify `app/routes/_app.works.$id.tsx` — replace the whole file:

```tsx
import { eq } from "drizzle-orm";
import { Form, Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.works.$id";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { CoverThumb } from "../components/CoverThumb";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { Textarea } from "../components/Textarea";
import { getDb } from "../db/client.server";
import { consumptionEvent, creator, edition, libraryEntry, series, seriesWork, work, workCreator } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { upsertLibraryEntry } from "../lib/catalog.server";

const STATUSES = ["want_to_read", "in_progress", "read", "abandoned"] as const;

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const id = Number(params.id);
  const [w] = db.select().from(work).where(eq(work.id, id)).all();
  if (!w) throw new Response("not found", { status: 404 });
  const creators = db.select({ name: creator.name }).from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, id)).all();
  const seriesRows = db.select({ id: series.id, name: series.name, position: seriesWork.position })
    .from(seriesWork).innerJoin(series, eq(series.id, seriesWork.seriesId))
    .where(eq(seriesWork.workId, id)).all();
  const editions = db.select().from(edition).where(eq(edition.workId, id)).all();
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).all();
  const events = db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, id)).all();
  return { w, creators, seriesRows, editions, entry: entry ?? null, events };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const rawStatus = String(form.get("status"));
  if (!STATUSES.includes(rawStatus as (typeof STATUSES)[number])) {
    throw new Response("bad status", { status: 400 });
  }
  const status = rawStatus as (typeof STATUSES)[number];
  const rawRating = form.get("rating");
  let rating: number | null = null;
  if (rawRating !== null && rawRating !== "") {
    const n = Number(rawRating);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw new Response("bad rating", { status: 400 });
    rating = n;
  }
  upsertLibraryEntry(getDb(), Number(params.id), {
    status,
    rating,
    notes: String(form.get("notes") ?? "") || null,
    statusOverridden: true,
  });
  return null;
}

export default function WorkPage() {
  const { w, creators, seriesRows, editions, entry, events } = useLoaderData<typeof loader>();
  const coverUrl = editions.find((e) => e.coverUrl)?.coverUrl ?? null;
  return (
    <div>
      <PageHeader title={w.title} />
      <div className="mb-6 flex flex-wrap gap-4">
        <CoverThumb coverUrl={coverUrl} mediaType={w.mediaType} size="lg" />
        <div className="flex-1 space-y-2 text-sm">
          <p className="text-gray-600 dark:text-gray-400">
            {creators.map((c) => c.name).join(", ")} · {w.mediaType}
            {w.firstPublicationYear ? ` · ${w.firstPublicationYear}` : ""}
          </p>
          {seriesRows.map((s) => (
            <p key={s.id}>
              <Link to={`/series/${s.id}`} className="hover:text-orange-600 dark:hover:text-orange-400">{s.name}</Link>
              {s.position ? ` #${s.position}` : ""}
            </p>
          ))}
          {entry ? <Badge tone={entry.status}>{entry.status}</Badge> : null}
        </div>
      </div>

      <Card className="mb-6">
        <Form method="post" className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Status
            <Select name="status" defaultValue={entry?.status ?? "read"}>
              {STATUSES.map((s) => <option key={s}>{s}</option>)}
            </Select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Rating
            <Input name="rating" type="number" min={1} max={5} defaultValue={entry?.rating ?? ""} placeholder="rating" className="w-20" />
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
            Notes
            <Textarea name="notes" defaultValue={entry?.notes ?? ""} placeholder="notes" />
          </label>
          <Button type="submit">Save</Button>
        </Form>
      </Card>

      <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">Editions</h2>
      <ul className="mb-6 space-y-1 text-sm">{editions.map((e) => <li key={e.id}>{e.format} {e.isbn13 ?? e.isbn10 ?? ""}</li>)}</ul>
      <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">History</h2>
      <ul className="space-y-1 text-sm">{events.map((e) => <li key={e.id}>{e.source} · {e.occurredAt ?? e.createdAt}</li>)}</ul>
    </div>
  );
}
```

- [ ] **Step 2: Verify**

Run: `npm run typecheck && npx vitest run`
Expected: both PASS.

- [ ] **Step 3: Commit**

```bash
git add app/routes/_app.works.\$id.tsx
git commit -m "feat: restyle Work detail page with cover art"
```

---

### Task 9: Add page (`/add`)

**Files:**
- Modify: `app/routes/_app.add.tsx`

**Interfaces:**
- Consumes: `Button`, `CoverThumb`, `EmptyState`, `Input`, `PageHeader`, `Select` (Task 2).

- [ ] **Step 1: Implement**

Modify `app/routes/_app.add.tsx` — replace the whole file:

```tsx
import { Search } from "lucide-react";
import { Form, redirect, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.add";
import { Button } from "../components/Button";
import { CoverThumb } from "../components/CoverThumb";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { addConsumptionEvent, ingestCandidate, upsertLibraryEntry } from "../lib/catalog.server";
import { matchKey } from "../lib/normalize";
import { getProviders } from "../providers/index.server";
import type { WorkCandidate } from "../providers/types";

const STATUSES = ["want_to_read", "in_progress", "read", "abandoned"] as const;

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim();
  if (!q) return { candidates: [] as WorkCandidate[] };
  const db = getDb();
  const author = url.searchParams.get("author")?.trim() || undefined;
  const seen = new Set<string>();
  const candidates: WorkCandidate[] = [];
  for (const p of getProviders(db)) {
    try {
      for (const c of await p.searchWorks({ title: q, author })) {
        const key = matchKey(c.title, c.authors[0]);
        if (!seen.has(key)) { seen.add(key); candidates.push(c); }
      }
    } catch { /* provider down: show what we have */ }
  }
  return { candidates };
}

function isValidCandidate(v: unknown): v is WorkCandidate {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.title === "string" && c.title.length > 0 &&
    typeof c.provider === "string" &&
    typeof c.externalId === "string" &&
    Array.isArray(c.authors) &&
    Array.isArray(c.isbns)
  );
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();

  let parsed: unknown;
  try {
    parsed = JSON.parse(String(form.get("candidate")));
  } catch {
    throw new Response("bad candidate", { status: 400 });
  }
  if (!isValidCandidate(parsed)) {
    throw new Response("bad candidate", { status: 400 });
  }
  const candidate = parsed;

  const rawStatus = String(form.get("status"));
  if (!STATUSES.includes(rawStatus as (typeof STATUSES)[number])) {
    throw new Response("bad status", { status: 400 });
  }
  const status = rawStatus as (typeof STATUSES)[number];

  const { workId } = ingestCandidate(db, candidate);
  upsertLibraryEntry(db, workId, { status });
  if (status === "read" || status === "in_progress") {
    addConsumptionEvent(db, workId, { source: "manual" });
  }
  return redirect(`/works/${workId}`);
}

export default function AddPage() {
  const { candidates } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <PageHeader title="Add" />
      <Form method="get" action="/add" className="mb-6 flex flex-wrap gap-2">
        <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="title" className="min-w-48 flex-1" />
        <Input name="author" defaultValue={sp.get("author") ?? ""} placeholder="author (optional)" className="min-w-48 flex-1" />
        <Button type="submit">Search</Button>
      </Form>
      <ul className="space-y-2">
        {candidates.map((c, i) => (
          <li
            key={i}
            className="flex items-center gap-3 rounded-xl bg-white p-3 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_8px_-2px_rgba(0,0,0,0.06)] dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_4px_8px_-2px_rgba(0,0,0,0.4)]"
          >
            <CoverThumb coverUrl={c.coverUrl} mediaType={c.mediaType ?? "book"} />
            <div className="flex-1 text-sm">
              {c.title} — {c.authors.join(", ")}
              {c.firstPublicationYear ? ` (${c.firstPublicationYear})` : ""}{" "}
              <span className="text-gray-500 dark:text-gray-400">[{c.provider}]</span>
            </div>
            <Form method="post" className="flex items-center gap-2">
              <input type="hidden" name="intent" value="add" />
              <input type="hidden" name="candidate" value={JSON.stringify(c)} />
              <Select name="status" defaultValue="read">
                {["read", "in_progress", "want_to_read", "abandoned"].map((s) => <option key={s}>{s}</option>)}
              </Select>
              <Button type="submit" variant="secondary">Add</Button>
            </Form>
          </li>
        ))}
      </ul>
      {sp.get("q") && candidates.length === 0 ? (
        <EmptyState icon={Search} message="No results. Try a different search." className="mt-4" />
      ) : null}
    </div>
  );
}
```

- [ ] **Step 2: Verify**

Run: `npm run typecheck && npx vitest run`
Expected: both PASS.

- [ ] **Step 3: Commit**

```bash
git add app/routes/_app.add.tsx
git commit -m "feat: restyle Add page with candidate thumbnails"
```

---

### Task 10: Import pages (`/import`, `/import/:batchId`)

**Files:**
- Modify: `app/routes/_app.import.tsx`
- Modify: `app/routes/_app.import_.$batchId.tsx`

**Interfaces:**
- Consumes: `Badge`, `Button`, `PageHeader`, `Textarea` (Task 2).

- [ ] **Step 1: Implement `/import`**

Modify `app/routes/_app.import.tsx` — replace the whole file:

```tsx
import { eq } from "drizzle-orm";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { PageHeader } from "../components/PageHeader";
import { Textarea } from "../components/Textarea";
import { getDb } from "../db/client.server";
import { importBatch, importItem } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { createBatchFromJsonl, processBatch } from "../lib/import.server";
import { getProviders } from "../providers/index.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const batches = db.select().from(importBatch).all().map((b) => {
    const items = db.select().from(importItem).where(eq(importItem.batchId, b.id)).all();
    const counts: Record<string, number> = {};
    for (const i of items) counts[i.status] = (counts[i.status] ?? 0) + 1;
    return { ...b, counts, total: items.length };
  });
  return { batches };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = form.get("intent");
  if (intent === "create") {
    const jsonl = String(form.get("jsonl") ?? "");
    try {
      const { batchId } = createBatchFromJsonl(db, jsonl);
      return redirect(`/import/${batchId}`);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (intent === "process") {
    const batchId = Number(form.get("batchId"));
    await processBatch(db, batchId, getProviders(db));
    return redirect(`/import/${batchId}`);
  }
  throw new Response("bad intent", { status: 400 });
}

export default function ImportPage() {
  const { batches } = useLoaderData<typeof loader>();
  const data = useActionData<typeof action>();
  return (
    <div>
      <PageHeader title="Import" />
      <Form method="post" className="mb-6 space-y-2">
        <input type="hidden" name="intent" value="create" />
        <Textarea name="jsonl" rows={6} placeholder="Paste JSONL from scripts/parse_sjpl_export.py" className="w-full" />
        {data?.error ? <p className="text-sm text-red-600 dark:text-red-400">{data.error}</p> : null}
        <Button type="submit">Stage import</Button>
      </Form>
      <div className="overflow-x-auto rounded-xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_16px_-4px_rgba(0,0,0,0.08)] dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_8px_16px_-4px_rgba(0,0,0,0.4)]">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <th className="px-4 py-3">Batch</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Counts</th><th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {batches.map((b) => (
              <tr key={b.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                <td className="px-4 py-2"><Link to={`/import/${b.id}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">#{b.id} ({b.total} items)</Link></td>
                <td className="px-4 py-2"><Badge>{b.status}</Badge></td>
                <td className="px-4 py-2 text-gray-600 dark:text-gray-400">{Object.entries(b.counts).map(([k, v]) => `${k}:${v}`).join(" ")}</td>
                <td className="px-4 py-2">
                  <Form method="post">
                    <input type="hidden" name="intent" value="process" />
                    <input type="hidden" name="batchId" value={b.id} />
                    <Button type="submit" variant="secondary">Process</Button>
                  </Form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Implement `/import/:batchId`**

Modify `app/routes/_app.import_.$batchId.tsx` — replace the whole file:

```tsx
import { eq } from "drizzle-orm";
import { Form, Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import_.$batchId";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { importItem } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { processBatch, resolveItemWithCandidate, retryItem, skipItem } from "../lib/import.server";
import { getProviders } from "../providers/index.server";
import type { WorkCandidate } from "../providers/types";
import { parseSjplTitle } from "../lib/normalize";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const items = db.select().from(importItem)
    .where(eq(importItem.batchId, Number(params.batchId))).all()
    .map((i) => {
      let display: string;
      try {
        display = parseSjplTitle((JSON.parse(i.raw).title as string) ?? "(untitled)");
      } catch {
        display = i.raw.slice(0, 80);
      }
      let candidateList: WorkCandidate[];
      try {
        candidateList = i.candidates ? (JSON.parse(i.candidates) as WorkCandidate[]) : [];
      } catch {
        candidateList = [];
      }
      return { ...i, display, candidateList };
    });
  return { items, batchId: params.batchId };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const itemId = Number(form.get("itemId"));
  if (intent === "resolve") {
    const [item] = db.select().from(importItem).where(eq(importItem.id, itemId)).all();
    if (!item) throw new Response("item not found", { status: 404 });
    const candidates = JSON.parse(item.candidates ?? "[]") as WorkCandidate[];
    const rawCandidateIndex = form.get("candidateIndex");
    if (rawCandidateIndex === null || rawCandidateIndex === "") {
      throw new Response("bad candidate index", { status: 400 });
    }
    const candidateIndex = Number(rawCandidateIndex);
    if (!Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= candidates.length) {
      throw new Response("bad candidate index", { status: 400 });
    }
    resolveItemWithCandidate(db, itemId, candidates[candidateIndex]);
  } else if (intent === "skip") {
    skipItem(db, itemId);
  } else if (intent === "retry") {
    retryItem(db, itemId);
    await processBatch(db, Number(params.batchId), getProviders(db));
  } else {
    throw new Response("bad intent", { status: 400 });
  }
  return null;
}

function ItemActions({ id }: { id: number }) {
  return (
    <span className="flex gap-2">
      <Form method="post">
        <input type="hidden" name="intent" value="skip" />
        <input type="hidden" name="itemId" value={id} />
        <Button type="submit" variant="secondary" className="min-h-0 px-2 py-1 text-xs">Skip</Button>
      </Form>
      <Form method="post">
        <input type="hidden" name="intent" value="retry" />
        <input type="hidden" name="itemId" value={id} />
        <Button type="submit" variant="secondary" className="min-h-0 px-2 py-1 text-xs">Retry</Button>
      </Form>
    </span>
  );
}

const GROUP_LABELS: Record<string, string> = {
  needs_review: "Needs review", unresolved: "Unresolved", pending: "Pending",
  auto: "Auto-resolved", duplicate: "Duplicate", resolved: "Resolved", skipped: "Skipped",
};

export default function BatchPage() {
  const { items, batchId } = useLoaderData<typeof loader>();
  const groups = ["needs_review", "unresolved", "pending", "auto", "duplicate", "resolved", "skipped"];
  return (
    <div>
      <PageHeader title={`Batch #${batchId}`} />
      {groups.map((g) => {
        const rows = items.filter((i) => i.status === g);
        if (!rows.length) return null;
        return (
          <section key={g} className="mb-6">
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
              {GROUP_LABELS[g] ?? g} <Badge>{rows.length}</Badge>
            </h2>
            <ul className="space-y-2">
              {rows.map((i) => (
                <li
                  key={i.id}
                  className="rounded-xl bg-white p-3 text-sm shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_8px_-2px_rgba(0,0,0,0.06)] dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_4px_8px_-2px_rgba(0,0,0,0.4)]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {i.workId ? <Link to={`/works/${i.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{i.display}</Link> : i.display}
                      {i.error ? <em className="ml-2 text-red-600 dark:text-red-400"> — {i.error}</em> : null}
                    </span>
                    {(g === "needs_review" || g === "unresolved") && <ItemActions id={i.id} />}
                  </div>
                  {g === "needs_review" && i.candidateList.length ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {i.candidateList.map((c, idx) => (
                        <Form method="post" key={idx}>
                          <input type="hidden" name="intent" value="resolve" />
                          <input type="hidden" name="itemId" value={i.id} />
                          <input type="hidden" name="candidateIndex" value={idx} />
                          <Button type="submit" variant="secondary" className="text-xs">
                            {c.title} — {c.authors.join(", ")} ({c.provider})
                          </Button>
                        </Form>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
```

- [ ] **Step 3: Verify**

Run: `npm run typecheck && npx vitest run`
Expected: both PASS.

- [ ] **Step 4: Commit**

```bash
git add app/routes/_app.import.tsx app/routes/_app.import_.\$batchId.tsx
git commit -m "feat: restyle Import pages"
```

---

### Task 11: Follows page (`/follows`)

**Files:**
- Modify: `app/routes/_app.follows.tsx`

**Interfaces:**
- Consumes: `Button`, `EmptyState`, `PageHeader`, `Select` (Task 2).

- [ ] **Step 1: Implement**

Modify `app/routes/_app.follows.tsx` — replace the whole file:

```tsx
import { Star } from "lucide-react";
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.follows";
import { eq } from "drizzle-orm";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { follow } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { FOLLOW_STATUSES, listSeriesFollows, type FollowStatus } from "../lib/follows.server";
import { lastReleaseCheckAt, runReleaseCheck } from "../lib/releases.server";
import { getProviders } from "../providers/index.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  return { rows: listSeriesFollows(db), lastCheckedAt: lastReleaseCheckAt(db) };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  if (intent === "check") {
    await runReleaseCheck(db, getProviders(db));
    return redirect("/releases");
  }
  if (intent !== "status") throw new Response("bad intent", { status: 400 });
  const followId = Number(form.get("followId"));
  const status = String(form.get("status"));
  if (!Number.isInteger(followId)) throw new Response("bad follow", { status: 400 });
  if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) {
    throw new Response("bad status", { status: 400 });
  }
  db.update(follow).set({ status: status as FollowStatus, updatedAt: new Date().toISOString() })
    .where(eq(follow.id, followId)).run();
  return redirect("/follows");
}

export default function Follows() {
  const { rows, lastCheckedAt } = useLoaderData<typeof loader>();
  return (
    <div>
      <PageHeader
        title="Follows"
        action={
          <Form method="post" className="flex items-center gap-2">
            <input type="hidden" name="intent" value="check" />
            <Button type="submit" variant="secondary">Check for new releases</Button>
            <span className="text-xs text-gray-500 dark:text-gray-400">
              {lastCheckedAt ? `last checked ${lastCheckedAt.slice(0, 10)}` : "never checked"}
            </span>
          </Form>
        }
      />
      <ul className="space-y-2">
        {rows.map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 text-sm shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_8px_-2px_rgba(0,0,0,0.06)] dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_4px_8px_-2px_rgba(0,0,0,0.4)]"
          >
            <span>
              <Link to={`/series/${r.seriesId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.seriesName}</Link>
              {r.lastCheckedAt ? <span className="ml-2 text-gray-500 dark:text-gray-400">checked {r.lastCheckedAt.slice(0, 10)}</span> : null}
            </span>
            <Form method="post" className="flex items-center gap-2">
              <input type="hidden" name="intent" value="status" />
              <input type="hidden" name="followId" value={r.id} />
              <Select name="status" defaultValue={r.status}>
                {["active", "paused", "dropped"].map((s) => <option key={s}>{s}</option>)}
              </Select>
              <Button type="submit" variant="secondary">Update</Button>
            </Form>
          </li>
        ))}
      </ul>
      {rows.length === 0 ? <EmptyState icon={Star} message="No follows yet. Follow a series from its page." className="mt-4" /> : null}
    </div>
  );
}
```

- [ ] **Step 2: Verify**

Run: `npm run typecheck && npx vitest run`
Expected: both PASS.

- [ ] **Step 3: Commit**

```bash
git add app/routes/_app.follows.tsx
git commit -m "feat: restyle Follows page"
```

---

### Task 12: Releases page (`/releases`)

**Files:**
- Modify: `app/routes/_app.releases.tsx`

**Interfaces:**
- Consumes: `Badge`, `Button`, `EmptyState`, `PageHeader` (Task 2).

- [ ] **Step 1: Implement**

Modify `app/routes/_app.releases.tsx` — replace the whole file:

```tsx
import { Bell } from "lucide-react";
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.releases";
import { eq } from "drizzle-orm";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { release } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import {
  addReleaseToLibrary, lastReleaseCheckAt, listReleases, runReleaseCheck,
} from "../lib/releases.server";
import { getProviders } from "../providers/index.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  return { rows: listReleases(db), lastCheckedAt: lastReleaseCheckAt(db) };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  if (intent === "check") {
    await runReleaseCheck(db, getProviders(db));
    return redirect("/releases");
  }
  if (intent === "seen_all") {
    db.update(release).set({ state: "seen", updatedAt: new Date().toISOString() })
      .where(eq(release.state, "new")).run();
    return redirect("/releases");
  }
  const releaseId = Number(form.get("releaseId"));
  if (!Number.isInteger(releaseId)) throw new Response("bad release", { status: 400 });
  if (intent === "seen" || intent === "dismiss") {
    const state = intent === "seen" ? "seen" : "dismissed";
    db.update(release).set({ state, updatedAt: new Date().toISOString() })
      .where(eq(release.id, releaseId)).run();
    return redirect("/releases");
  }
  if (intent === "add") {
    try {
      addReleaseToLibrary(db, releaseId);
    } catch {
      throw new Response("release not found", { status: 404 });
    }
    return redirect("/releases");
  }
  throw new Response("bad intent", { status: 400 });
}

export default function Releases() {
  const { rows, lastCheckedAt } = useLoaderData<typeof loader>();
  return (
    <div>
      <PageHeader
        title="Releases"
        action={
          <div className="flex flex-wrap items-center gap-3">
            <Form method="post" className="flex items-center gap-2">
              <input type="hidden" name="intent" value="check" />
              <Button type="submit" variant="secondary">Check for new releases</Button>
              <span className="text-xs text-gray-500 dark:text-gray-400">
                {lastCheckedAt ? `last checked ${lastCheckedAt.slice(0, 10)}` : "never checked"}
              </span>
            </Form>
            {rows.some((r) => r.state === "new") ? (
              <Form method="post">
                <input type="hidden" name="intent" value="seen_all" />
                <Button type="submit" variant="secondary">Mark all seen</Button>
              </Form>
            ) : null}
          </div>
        }
      />
      <ul className="space-y-2">
        {rows.map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 text-sm shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_8px_-2px_rgba(0,0,0,0.06)] dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_4px_8px_-2px_rgba(0,0,0,0.4)]"
          >
            <span>
              <strong className="font-medium">{r.title}</strong>
              {" — "}
              <Link to={`/series/${r.seriesId}`} className="hover:text-orange-600 dark:hover:text-orange-400">{r.seriesName}</Link>
              {r.publicationDate ? ` (${r.publicationDate})` : ""}
              {" · "}{r.provider}{" · "}
              <Badge tone={r.state}>{r.state}</Badge>
            </span>
            {r.state === "new" || r.state === "seen" ? (
              <Form method="post" className="flex items-center gap-2">
                <input type="hidden" name="releaseId" value={r.id} />
                {r.state === "new" ? <Button name="intent" value="seen" type="submit" variant="secondary">Seen</Button> : null}
                <Button name="intent" value="add" type="submit">Add</Button>
                <Button name="intent" value="dismiss" type="submit" variant="secondary">Dismiss</Button>
              </Form>
            ) : null}
          </li>
        ))}
      </ul>
      {rows.length === 0 ? <EmptyState icon={Bell} message="No releases yet. Follow some series, then check." className="mt-4" /> : null}
    </div>
  );
}
```

- [ ] **Step 2: Verify**

Run: `npm run typecheck && npx vitest run`
Expected: both PASS.

- [ ] **Step 3: Commit**

```bash
git add app/routes/_app.releases.tsx
git commit -m "feat: restyle Releases page"
```

---

### Task 13: Login page (`/login`)

**Files:**
- Modify: `app/routes/login.tsx`

**Interfaces:**
- Consumes: `Button`, `Card`, `Input` (Task 2).

- [ ] **Step 1: Implement**

Modify `app/routes/login.tsx` — replace the whole file:

```tsx
import { Form, redirect, useActionData } from "react-router";
import type { Route } from "./+types/login";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { Input } from "../components/Input";
import { createSessionCookie } from "../lib/auth.server";

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const cookie = await createSessionCookie(String(form.get("password") ?? ""));
  if (!cookie) return { error: "Wrong password" };
  return redirect("/", { headers: { "Set-Cookie": cookie } });
}

export default function Login() {
  const data = useActionData<typeof action>();
  return (
    <div className="flex min-h-dvh items-center justify-center bg-gray-50 px-4 dark:bg-gray-950">
      <Card className="w-full max-w-sm">
        <Form method="post" className="space-y-4">
          <h1 className="text-balance text-2xl font-bold text-gray-900 dark:text-gray-50">did-I-read-that</h1>
          <Input type="password" name="password" autoFocus placeholder="Password" className="w-full" />
          <Button type="submit" className="w-full">Log in</Button>
          {data?.error ? <p className="text-sm text-red-600 dark:text-red-400">{data.error}</p> : null}
        </Form>
      </Card>
    </div>
  );
}
```

- [ ] **Step 2: Verify**

Run: `npm run typecheck && npx vitest run`
Expected: both PASS.

- [ ] **Step 3: Commit**

```bash
git add app/routes/login.tsx
git commit -m "feat: restyle Login page"
```

---

### Task 14: Root error boundary

**Files:**
- Modify: `app/root.tsx`

**Interfaces:**
- Consumes: `Card` (Task 2, imported as `./components/Card` — `root.tsx` lives directly in `app/`, not `app/routes/`).

- [ ] **Step 1: Implement**

Modify `app/root.tsx` — replace the `ErrorBoundary` function (everything above it, including the `import`s, `links`, `Layout`, and default `App` export, is unchanged) and add one import:

```tsx
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from "react-router";

import type { Route } from "./+types/root";
import { Card } from "./components/Card";
import "./app.css";

export const links: Route.LinksFunction = () => [
  { rel: "preconnect", href: "https://fonts.googleapis.com" },
  {
    rel: "preconnect",
    href: "https://fonts.gstatic.com",
    crossOrigin: "anonymous",
  },
  {
    rel: "stylesheet",
    href: "https://fonts.googleapis.com/css2?family=Inter:ital,opsz,wght@0,14..32,100..900;1,14..32,100..900&display=swap",
  },
];

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let message = "Oops!";
  let details = "An unexpected error occurred.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "404" : "Error";
    details =
      error.status === 404
        ? "The requested page could not be found."
        : error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="mx-auto max-w-2xl px-4 pt-16">
      <Card>
        <h1 className="text-balance text-2xl font-bold text-gray-900 dark:text-gray-50">{message}</h1>
        <p className="mt-2 text-gray-600 dark:text-gray-400">{details}</p>
        {stack && (
          <pre className="mt-4 w-full overflow-x-auto rounded-lg bg-gray-100 p-4 text-xs dark:bg-gray-800">
            <code>{stack}</code>
          </pre>
        )}
      </Card>
    </main>
  );
}
```

- [ ] **Step 2: Verify**

Run: `npm run typecheck && npx vitest run`
Expected: both PASS.

- [ ] **Step 3: Commit**

```bash
git add app/root.tsx
git commit -m "feat: restyle root error boundary"
```

---

### Task 15: Full verification

**Files:**
- No new code expected; fixes only if verification fails.

- [ ] **Step 1: Full automated verification**

Run: `npx vitest run && npm run typecheck && npm run e2e`
Expected: all PASS — this is the hard gate. `npx vitest run` should show more passing tests than before this plan started (Task 4 and Task 7 each added one), everything else unchanged in count. `npm run e2e` should show the same 3 passing specs as before this plan started (`core-loop`, `releases`, `series-management`) with no modifications needed to any `.spec.ts` file.

If anything fails, fix it and re-run before proceeding — do not weaken or delete a test to make it pass.

- [ ] **Step 2: Manual browser walkthrough**

This step cannot be done by reading code — it requires actually loading the app. Start the dev server (`npm run dev`) and, in a real browser (or via the `claude-in-chrome` skill if driving this from an agent session), visit every route in the nav (`/`, `/series`, `/add`, `/import`, an import batch detail page, `/follows`, `/releases`, a work detail page, a series detail page, `/login` after logging out) and confirm, per the spec's Acceptance section:

- Nav renders as a real header bar with icons and highlights the active route.
- No route still shows bare unstyled HTML — every page uses the `PageHeader`/`Card`/`Badge`/`Button` treatment from this plan.
- Cover art appears on Library rows, Add results, series-detail work rows, and the work-detail page wherever the underlying data has a `coverUrl` (it won't for movies/TV/podcasts or edition-less books — that's expected, the icon fallback should show instead).
- Switch the OS/browser to dark mode and re-check the same pages — text stays readable, `Card`/table backgrounds are not the same flat white/black as the page background.
- Narrow the browser to a phone-width viewport (~375px) and confirm no horizontal overflow or broken layout on the Library table, dashboard widget grid, and nav.

Do not report this task complete without having actually done this — per this project's own convention (and this plan's Global Constraints), typecheck and the test suite verify correctness, not that the design reads as intended.

- [ ] **Step 3: Commit (only if Step 1 required fixes)**

```bash
git add -A
git commit -m "fix: address issues found in full verification"
```
