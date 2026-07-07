# did-I-read-that Phase 1 ("Where did I leave off?") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A self-hosted, password-gated web app that imports the SJPL borrowing history, resolves it against free book APIs, and answers "where did I leave off in this series?" via full-text search, with manual add, review UI, and JSON/CSV export.

**Architecture:** One TypeScript monolith (React Router v7 framework mode, formerly Remix) with SQLite via Drizzle ORM; FTS5 for search; all external metadata behind a `MetadataProvider` interface (OpenLibrary + Google Books in this phase); one Docker container, one DB file on one volume.

**Tech Stack:** Node 22, TypeScript (strict), React Router v7, Drizzle ORM + better-sqlite3, Vitest, Playwright, bcryptjs, Docker.

**Spec:** `docs/superpowers/specs/2026-07-07-did-i-read-that-design.md`

## Global Constraints

- TypeScript `strict: true`; Node 22; ESM throughout.
- SQLite file path from env `DATABASE_PATH`, default `data/app.db`. `data/` stays gitignored.
- Auto-match ONLY on ISBN hit or exact normalized title+author; everything else → `needs_review`. Never guess.
- Provider calls send only titles/ISBNs/creator names — never notes or ratings. No telemetry.
- All provider HTTP goes through the cache+throttle wrapper (Task 6). Tests never hit live APIs.
- Secrets via env vars (`APP_PASSWORD_HASH`, `SESSION_SECRET`); `.env` gitignored.
- Every route except `/login` requires the session cookie.
- Import must never hard-fail on provider errors; items degrade to `unresolved` and are retryable.
- Commit after every green task; conventional-commit style messages; Co-Authored-By trailer per repo convention.

## File Structure (end state)

```
app/
  root.tsx, routes.ts, entry.server.tsx, entry.client.tsx   # scaffold
  routes/
    login.tsx                 # public login form
    _app.tsx                  # auth-gated layout
    _app._index.tsx           # library table + search
    _app.works.$id.tsx        # work detail + status/rating/notes editing
    _app.series.$id.tsx       # series detail + progress
    _app.add.tsx              # manual add via provider search
    _app.import.tsx           # start import, list batches
    _app.import.$batchId.tsx  # batch progress + review queue
    _app.export.tsx           # JSON/CSV export resource route
  db/
    schema.ts                 # all 14 tables
    client.server.ts          # getDb() singleton + createTestDb()
  lib/
    config.server.ts          # env access
    auth.server.ts            # login/requireAuth/logout
    normalize.ts              # SJPL title/author/ISBN cleanup (pure)
    catalog.server.ts         # ingestCandidate, upsertLibraryEntry, addConsumptionEvent
    resolve.server.ts         # resolveSjplRecord
    import.server.ts          # createBatchFromJsonl, processBatch
    search.server.ts          # searchLibrary
    series.server.ts          # seriesProgress
  providers/
    types.ts                  # MetadataProvider, WorkCandidate
    http.server.ts            # cachedFetch (cache + throttle)
    openlibrary.server.ts
    googlebooks.server.ts
    fixture.server.ts         # deterministic provider for e2e
    index.server.ts           # getProviders()
drizzle/                      # generated SQL migrations (committed)
tests/                        # vitest unit/integration tests + fixtures/
e2e/                          # playwright tests
scripts/parse_sjpl_export.py  # existing, untouched
Dockerfile, docker-compose.yml, .github/workflows/ci.yml
```

---

### Task 1: Scaffold app, tooling, CI

**Files:**
- Create: React Router v7 scaffold at repo root (`app/`, `package.json`, `tsconfig.json`, `vite.config.ts`, `react-router.config.ts`)
- Create: `app/lib/config.server.ts`
- Create: `.github/workflows/ci.yml`, `.env.example`
- Test: `tests/config.test.ts`

**Interfaces:**
- Produces: `databasePath(): string`, `sessionSecret(): string`, `passwordHash(): string` in `app/lib/config.server.ts`. `npm run typecheck`, `npm test`, `npm run dev`, `npm run build` all work.

- [ ] **Step 1: Scaffold into the repo root**

```bash
npx create-react-router@latest tmp-scaffold --no-git-init --no-install --yes
rsync -a tmp-scaffold/ ./ --exclude .git
rm -rf tmp-scaffold
npm install
npm install -D vitest
```

Add to `package.json` scripts: `"test": "vitest run", "typecheck": "react-router typegen && tsc"`.

- [ ] **Step 2: Write the failing config test**

`tests/config.test.ts`:
```ts
import { afterEach, expect, test } from "vitest";

afterEach(() => { delete process.env.DATABASE_PATH; });

test("databasePath defaults to data/app.db", async () => {
  const { databasePath } = await import("../app/lib/config.server");
  expect(databasePath()).toBe("data/app.db");
});

test("databasePath honors env", async () => {
  process.env.DATABASE_PATH = "/data/x.db";
  const { databasePath } = await import("../app/lib/config.server");
  expect(databasePath()).toBe("/data/x.db");
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/config.test.ts`
Expected: FAIL — cannot resolve `../app/lib/config.server`.

- [ ] **Step 4: Implement config**

`app/lib/config.server.ts`:
```ts
export function databasePath(): string {
  return process.env.DATABASE_PATH ?? "data/app.db";
}

export function sessionSecret(): string {
  return process.env.SESSION_SECRET ?? "dev-secret-change-me";
}

export function passwordHash(): string {
  const h = process.env.APP_PASSWORD_HASH;
  if (!h) throw new Error("APP_PASSWORD_HASH is not set");
  return h;
}
```

`.env.example`:
```
APP_PASSWORD_HASH=   # npx tsx scripts/hash-password.ts <password>
SESSION_SECRET=
DATABASE_PATH=data/app.db
```

- [ ] **Step 5: Run tests, typecheck, and CI file; commit**

`.github/workflows/ci.yml`:
```yaml
name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - run: npm run typecheck
      - run: npm test
      - run: npm run build
```

Run: `npm run typecheck && npm test && npm run build` — all pass.
```bash
git add -A && git commit -m "feat: scaffold react-router app with vitest, config, CI"
```

---

### Task 2: Drizzle schema, migrations, DB clients

**Files:**
- Create: `app/db/schema.ts`, `app/db/client.server.ts`, `drizzle.config.ts`
- Create: `drizzle/` (generated)
- Test: `tests/db.test.ts`

**Interfaces:**
- Produces: all table objects exported from `app/db/schema.ts` (`work`, `edition`, `creator`, `workCreator`, `series`, `seriesWork`, `externalId`, `libraryEntry`, `consumptionEvent`, `follow`, `release`, `importBatch`, `importItem`, `providerCache`, `jobRun`); `getDb(): Db` (singleton, runs migrations) and `createTestDb(): Db` (in-memory, migrated) from `app/db/client.server.ts`, where `export type Db = ReturnType<typeof drizzle<typeof schema>>`.

- [ ] **Step 1: Install deps and write the failing test**

```bash
npm install drizzle-orm better-sqlite3 && npm install -D drizzle-kit @types/better-sqlite3
```

`tests/db.test.ts`:
```ts
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { work, edition, libraryEntry } from "../app/db/schema";

test("schema round-trips a work with edition and entry", () => {
  const db = createTestDb();
  const [w] = db.insert(work).values({ title: "The Incrementalists" }).returning();
  db.insert(edition).values({ workId: w.id, isbn13: "9780765334220", format: "print" }).run();
  db.insert(libraryEntry).values({ workId: w.id, status: "read" }).run();
  const rows = db.select().from(work).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].mediaType).toBe("book");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/db.test.ts` — FAIL (modules missing).

- [ ] **Step 3: Write the schema**

`app/db/schema.ts`:
```ts
import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const timestamps = {
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
};

export const work = sqliteTable("work", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  mediaType: text("media_type", { enum: ["book", "movie", "tv", "podcast"] }).notNull().default("book"),
  firstPublicationYear: integer("first_publication_year"),
  description: text("description"),
  subjects: text("subjects").notNull().default("[]"),
  ...timestamps,
});

export const edition = sqliteTable("edition", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workId: integer("work_id").notNull().references(() => work.id),
  isbn13: text("isbn_13"),
  isbn10: text("isbn_10"),
  format: text("format", { enum: ["print", "ebook", "audiobook", "other"] }).notNull().default("print"),
  publisher: text("publisher"),
  publicationDate: text("publication_date"),
  coverUrl: text("cover_url"),
  ...timestamps,
}, (t) => [index("edition_work").on(t.workId), index("edition_isbn13").on(t.isbn13)]);

export const creator = sqliteTable("creator", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  ...timestamps,
}, (t) => [uniqueIndex("creator_name").on(t.name)]);

export const workCreator = sqliteTable("work_creator", {
  workId: integer("work_id").notNull().references(() => work.id),
  creatorId: integer("creator_id").notNull().references(() => creator.id),
  role: text("role").notNull().default("author"),
}, (t) => [primaryKey({ columns: [t.workId, t.creatorId, t.role] })]);

export const series = sqliteTable("series", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  mediaType: text("media_type", { enum: ["book", "movie", "tv", "podcast"] }).notNull().default("book"),
  ...timestamps,
}, (t) => [uniqueIndex("series_name_type").on(t.name, t.mediaType)]);

export const seriesWork = sqliteTable("series_work", {
  seriesId: integer("series_id").notNull().references(() => series.id),
  workId: integer("work_id").notNull().references(() => work.id),
  position: real("position"),
}, (t) => [primaryKey({ columns: [t.seriesId, t.workId] })]);

export const externalId = sqliteTable("external_id", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  entityType: text("entity_type", { enum: ["work", "edition", "creator", "series"] }).notNull(),
  entityId: integer("entity_id").notNull(),
  provider: text("provider").notNull(),
  value: text("value").notNull(),
}, (t) => [
  uniqueIndex("external_id_unique").on(t.provider, t.value, t.entityType),
  index("external_id_entity").on(t.entityType, t.entityId),
]);

export const libraryEntry = sqliteTable("library_entry", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workId: integer("work_id").notNull().references(() => work.id).unique(),
  status: text("status", { enum: ["want_to_read", "in_progress", "read", "abandoned"] }).notNull().default("read"),
  rating: integer("rating"),
  notes: text("notes"),
  statusOverridden: integer("status_overridden", { mode: "boolean" }).notNull().default(false),
  ...timestamps,
});

export const consumptionEvent = sqliteTable("consumption_event", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workId: integer("work_id").notNull().references(() => work.id),
  editionId: integer("edition_id").references(() => edition.id),
  source: text("source", { enum: ["sjpl", "manual", "barcode", "vision"] }).notNull(),
  occurredAt: text("occurred_at"),
  rawData: text("raw_data"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [index("event_work").on(t.workId)]);

export const follow = sqliteTable("follow", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  targetType: text("target_type", { enum: ["series", "creator"] }).notNull(),
  targetId: integer("target_id").notNull(),
  status: text("status", { enum: ["active", "paused", "dropped"] }).notNull().default("active"),
  ...timestamps,
}, (t) => [uniqueIndex("follow_target").on(t.targetType, t.targetId)]);

export const release = sqliteTable("release", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  followId: integer("follow_id").notNull().references(() => follow.id),
  title: text("title").notNull(),
  provider: text("provider").notNull(),
  providerRef: text("provider_ref").notNull(),
  publicationDate: text("publication_date"),
  state: text("state", { enum: ["new", "seen", "added", "dismissed"] }).notNull().default("new"),
  ...timestamps,
}, (t) => [uniqueIndex("release_ref").on(t.provider, t.providerRef)]);

export const importBatch = sqliteTable("import_batch", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  source: text("source").notNull(),
  status: text("status", { enum: ["created", "processing", "done"] }).notNull().default("created"),
  ...timestamps,
});

export const importItem = sqliteTable("import_item", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  batchId: integer("batch_id").notNull().references(() => importBatch.id),
  raw: text("raw").notNull(),
  workId: integer("work_id").references(() => work.id),
  status: text("status", {
    enum: ["pending", "auto", "duplicate", "needs_review", "resolved", "skipped", "unresolved"],
  }).notNull().default("pending"),
  method: text("method"),
  candidates: text("candidates"),
  error: text("error"),
  ...timestamps,
}, (t) => [index("item_batch").on(t.batchId), index("item_status").on(t.status)]);

export const providerCache = sqliteTable("provider_cache", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  provider: text("provider").notNull(),
  key: text("key").notNull(),
  payload: text("payload").notNull(),
  expiresAt: text("expires_at").notNull(),
}, (t) => [uniqueIndex("cache_key").on(t.provider, t.key)]);

export const jobRun = sqliteTable("job_run", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  type: text("type").notNull(),
  status: text("status", { enum: ["running", "done", "failed"] }).notNull().default("running"),
  summary: text("summary"),
  startedAt: text("started_at").notNull().default(sql`(datetime('now'))`),
  finishedAt: text("finished_at"),
});
```

- [ ] **Step 4: Generate migrations and write the clients**

`drizzle.config.ts`:
```ts
import { defineConfig } from "drizzle-kit";
export default defineConfig({
  schema: "./app/db/schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  dbCredentials: { url: process.env.DATABASE_PATH ?? "data/app.db" },
});
```

Run: `npx drizzle-kit generate` — creates `drizzle/0000_*.sql`. Commit the folder.

`app/db/client.server.ts`:
```ts
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { databasePath } from "../lib/config.server";
import * as schema from "./schema";

export type Db = ReturnType<typeof create>;

function create(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const sqlite = new Database(path);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "drizzle" });
  return db;
}

let singleton: Db | undefined;
export function getDb(): Db {
  singleton ??= create(databasePath());
  return singleton;
}

export function createTestDb(): Db {
  return create(":memory:");
}
```

- [ ] **Step 5: Run test to verify it passes, commit**

Run: `npx vitest run tests/db.test.ts` — PASS. `npm run typecheck` — PASS.
```bash
git add -A && git commit -m "feat: full drizzle schema, migrations, db clients"
```

---

### Task 3: FTS5 search index with triggers

**Files:**
- Create: `drizzle/0001_fts.sql` (via `npx drizzle-kit generate --custom --name=fts`)
- Test: `tests/fts.test.ts`

**Interfaces:**
- Produces: FTS5 table `search_index(entity_type, entity_id, content)` kept in sync by triggers on `work.title`, `creator.name`, `series.name`, `library_entry.notes`. Later tasks query it with raw SQL through `db.$client`.

- [ ] **Step 1: Write the failing test**

`tests/fts.test.ts`:
```ts
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { work } from "../app/db/schema";

function hits(db: ReturnType<typeof createTestDb>, q: string) {
  return db.$client
    .prepare("SELECT entity_type, entity_id FROM search_index WHERE search_index MATCH ?")
    .all(`content:"${q}"`) as { entity_type: string; entity_id: number }[];
}

test("insert, update, delete keep search_index in sync", () => {
  const db = createTestDb();
  const [w] = db.insert(work).values({ title: "The Incrementalists" }).returning();
  expect(hits(db, "incrementalists")).toEqual([{ entity_type: "work", entity_id: w.id }]);

  db.$client.prepare("UPDATE work SET title='Skyfall' WHERE id=?").run(w.id);
  expect(hits(db, "incrementalists")).toHaveLength(0);
  expect(hits(db, "skyfall")).toHaveLength(1);

  db.$client.prepare("DELETE FROM work WHERE id=?").run(w.id);
  expect(hits(db, "skyfall")).toHaveLength(0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/fts.test.ts` — FAIL: no such table `search_index`.

- [ ] **Step 3: Write the custom migration**

Run `npx drizzle-kit generate --custom --name=fts`, then fill the generated SQL file:

```sql
CREATE VIRTUAL TABLE search_index USING fts5(entity_type, entity_id UNINDEXED, content);
--> statement-breakpoint
CREATE TRIGGER work_fts_ai AFTER INSERT ON work BEGIN
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('work', new.id, new.title);
END;
--> statement-breakpoint
CREATE TRIGGER work_fts_au AFTER UPDATE OF title ON work BEGIN
  DELETE FROM search_index WHERE entity_type='work' AND entity_id=old.id;
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('work', new.id, new.title);
END;
--> statement-breakpoint
CREATE TRIGGER work_fts_ad AFTER DELETE ON work BEGIN
  DELETE FROM search_index WHERE entity_type='work' AND entity_id=old.id;
END;
--> statement-breakpoint
CREATE TRIGGER creator_fts_ai AFTER INSERT ON creator BEGIN
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('creator', new.id, new.name);
END;
--> statement-breakpoint
CREATE TRIGGER creator_fts_au AFTER UPDATE OF name ON creator BEGIN
  DELETE FROM search_index WHERE entity_type='creator' AND entity_id=old.id;
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('creator', new.id, new.name);
END;
--> statement-breakpoint
CREATE TRIGGER creator_fts_ad AFTER DELETE ON creator BEGIN
  DELETE FROM search_index WHERE entity_type='creator' AND entity_id=old.id;
END;
--> statement-breakpoint
CREATE TRIGGER series_fts_ai AFTER INSERT ON series BEGIN
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('series', new.id, new.name);
END;
--> statement-breakpoint
CREATE TRIGGER series_fts_au AFTER UPDATE OF name ON series BEGIN
  DELETE FROM search_index WHERE entity_type='series' AND entity_id=old.id;
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('series', new.id, new.name);
END;
--> statement-breakpoint
CREATE TRIGGER series_fts_ad AFTER DELETE ON series BEGIN
  DELETE FROM search_index WHERE entity_type='series' AND entity_id=old.id;
END;
--> statement-breakpoint
CREATE TRIGGER entry_fts_ai AFTER INSERT ON library_entry WHEN new.notes IS NOT NULL BEGIN
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('library_entry', new.id, new.notes);
END;
--> statement-breakpoint
CREATE TRIGGER entry_fts_au AFTER UPDATE OF notes ON library_entry BEGIN
  DELETE FROM search_index WHERE entity_type='library_entry' AND entity_id=old.id;
  INSERT INTO search_index(entity_type, entity_id, content)
    SELECT 'library_entry', new.id, new.notes WHERE new.notes IS NOT NULL;
END;
--> statement-breakpoint
CREATE TRIGGER entry_fts_ad AFTER DELETE ON library_entry BEGIN
  DELETE FROM search_index WHERE entity_type='library_entry' AND entity_id=old.id;
END;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/fts.test.ts` — PASS. Also `npx vitest run` (whole suite still green).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: FTS5 search_index with sync triggers"
```

---

### Task 4: Password auth and session gate

**Files:**
- Create: `app/lib/auth.server.ts`, `app/routes/login.tsx`, `app/routes/_app.tsx`, `scripts/hash-password.ts`
- Modify: `app/routes.ts` (use `@react-router/fs-routes` flatRoutes), delete scaffold home route
- Test: `tests/auth.test.ts`

**Interfaces:**
- Produces: `requireAuth(request: Request): Promise<void>` (throws `redirect("/login")` if no valid session); `createSessionCookie(password: string): Promise<string | null>` (Set-Cookie header value on success, null on bad password); `destroySessionCookie(request: Request): Promise<string>`. `_app.tsx` layout calls `requireAuth` in its loader; ALL later UI routes nest under `_app`.

- [ ] **Step 1: Write the failing tests**

```bash
npm install bcryptjs && npm install -D @types/bcryptjs tsx && npm install @react-router/fs-routes
```

`tests/auth.test.ts`:
```ts
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("correct-horse", 10);
  process.env.SESSION_SECRET = "test-secret";
});

test("createSessionCookie returns cookie for right password, null for wrong", async () => {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  expect(await createSessionCookie("wrong")).toBeNull();
  const cookie = await createSessionCookie("correct-horse");
  expect(cookie).toContain("__session=");
});

test("requireAuth redirects without session and passes with one", async () => {
  const { createSessionCookie, requireAuth } = await import("../app/lib/auth.server");
  await expect(requireAuth(new Request("http://x/"))).rejects.toMatchObject({ status: 302 });
  const cookie = (await createSessionCookie("correct-horse"))!;
  await expect(
    requireAuth(new Request("http://x/", { headers: { Cookie: cookie } })),
  ).resolves.toBeUndefined();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/auth.test.ts` — FAIL (module missing).

- [ ] **Step 3: Implement auth + routes**

`app/lib/auth.server.ts`:
```ts
import bcrypt from "bcryptjs";
import { createCookieSessionStorage, redirect } from "react-router";
import { passwordHash, sessionSecret } from "./config.server";

const storage = createCookieSessionStorage({
  cookie: {
    name: "__session",
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secrets: [sessionSecret()],
    maxAge: 60 * 60 * 24 * 30,
  },
});

export async function createSessionCookie(password: string): Promise<string | null> {
  if (!bcrypt.compareSync(password, passwordHash())) return null;
  const session = await storage.getSession();
  session.set("authed", true);
  return storage.commitSession(session);
}

export async function requireAuth(request: Request): Promise<void> {
  const session = await storage.getSession(request.headers.get("Cookie"));
  if (session.get("authed") !== true) throw redirect("/login");
}

export async function destroySessionCookie(request: Request): Promise<string> {
  const session = await storage.getSession(request.headers.get("Cookie"));
  return storage.destroySession(session);
}
```

`app/routes.ts`:
```ts
import { type RouteConfig } from "@react-router/dev/routes";
import { flatRoutes } from "@react-router/fs-routes";
export default flatRoutes() satisfies RouteConfig;
```

`app/routes/login.tsx`:
```tsx
import { Form, redirect, useActionData } from "react-router";
import type { Route } from "./+types/login";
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
    <Form method="post">
      <h1>did-I-read-that</h1>
      <input type="password" name="password" autoFocus />
      <button type="submit">Log in</button>
      {data?.error ? <p>{data.error}</p> : null}
    </Form>
  );
}
```

`app/routes/_app.tsx`:
```tsx
import { Link, Outlet } from "react-router";
import type { Route } from "./+types/_app";
import { requireAuth } from "../lib/auth.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  return null;
}

export default function AppLayout() {
  return (
    <div>
      <nav>
        <Link to="/">Library</Link> <Link to="/add">Add</Link>{" "}
        <Link to="/import">Import</Link> <a href="/export?format=json">Export</a>
      </nav>
      <Outlet />
    </div>
  );
}
```

`scripts/hash-password.ts`:
```ts
import bcrypt from "bcryptjs";
const pw = process.argv[2];
if (!pw) { console.error("usage: npx tsx scripts/hash-password.ts <password>"); process.exit(1); }
console.log(bcrypt.hashSync(pw, 10));
```

Delete the scaffold's home route file; add a placeholder `app/routes/_app._index.tsx`:
```tsx
export default function Index() { return <p>Library coming in Task 13.</p>; }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/auth.test.ts` — PASS. `npm run typecheck` — PASS.
Manual check: `APP_PASSWORD_HASH=$(npx tsx scripts/hash-password.ts test) npm run dev` → `/` redirects to `/login`, correct password lands on index.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: password auth, session gate, app layout"
```

---

### Task 5: SJPL normalization utilities

**Files:**
- Create: `app/lib/normalize.ts`
- Test: `tests/normalize.test.ts`

**Interfaces:**
- Produces (all pure, no deps):
  - `parseSjplTitle(raw: string): string` — strips the " / statement of responsibility." tail and trailing punctuation.
  - `normalizeCreatorName(raw: string): string` — `"Brust, Steven, 1955-"` → `"Steven Brust"`.
  - `cleanIsbn(raw: string): string | null` — strips punctuation, returns 10/13-digit ISBN or null.
  - `matchKey(title: string, author?: string): string` — lowercased, articles/punctuation stripped, for exact-match comparison.

- [ ] **Step 1: Write the failing tests**

`tests/normalize.test.ts`:
```ts
import { expect, test } from "vitest";
import { cleanIsbn, matchKey, normalizeCreatorName, parseSjplTitle } from "../app/lib/normalize";

test("parseSjplTitle strips responsibility statement", () => {
  expect(parseSjplTitle("The incrementalists / Steven Brust and Skyler White.")).toBe("The incrementalists");
  expect(parseSjplTitle("Dune.")).toBe("Dune");
  expect(parseSjplTitle("1/2 a king / X.")).toBe("1/2 a king");
});

test("normalizeCreatorName flips comma form and strips dates", () => {
  expect(normalizeCreatorName("Brust, Steven, 1955-")).toBe("Steven Brust");
  expect(normalizeCreatorName("White, Skyler.")).toBe("Skyler White");
  expect(normalizeCreatorName("Le Guin, Ursula K., 1929-2018.")).toBe("Ursula K. Le Guin");
});

test("cleanIsbn validates and strips", () => {
  expect(cleanIsbn("9780765334220.")).toBe("9780765334220");
  expect(cleanIsbn("0765334224 (hbk.)")).toBe("0765334224");
  expect(cleanIsbn("123")).toBeNull();
});

test("matchKey is case/article/punctuation insensitive", () => {
  expect(matchKey("The Incrementalists", "Steven Brust")).toBe(matchKey("incrementalists!", "steven brust"));
  expect(matchKey("Dune")).not.toBe(matchKey("Dune Messiah"));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/normalize.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/lib/normalize.ts`:
```ts
export function parseSjplTitle(raw: string): string {
  const cut = raw.split(" / ")[0];
  return cut.replace(/[\s./]+$/u, "").trim();
}

export function normalizeCreatorName(raw: string): string {
  const parts = raw
    .replace(/[.,\s]+$/u, "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p && !/^\d{4}\s*-?\s*(\d{4})?\.?$/.test(p));
  const [last, first] = parts;
  if (!first) return last ?? "";
  return `${first} ${last}`.replace(/\s+/g, " ").trim();
}

export function cleanIsbn(raw: string): string | null {
  const digits = raw.replace(/[^0-9Xx]/g, "");
  if (digits.length === 13 || digits.length === 10) return digits.toUpperCase();
  return null;
}

export function matchKey(title: string, author?: string): string {
  const norm = (s: string) =>
    s.toLowerCase()
      .replace(/^(the|a|an)\s+/u, "")
      .replace(/[^\p{L}\p{N}\s]/gu, "")
      .replace(/\s+/g, " ")
      .trim();
  return author ? `${norm(title)}|${norm(author)}` : `${norm(title)}|`;
}
```

(The date-segment filter in `normalizeCreatorName` is what turns `"Brust, Steven, 1955-"` into `"Steven Brust"`.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/normalize.test.ts` — PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: SJPL normalization utilities"
```

---

### Task 6: Provider types, cache, throttle, registry

**Files:**
- Create: `app/providers/types.ts`, `app/providers/http.server.ts`, `app/providers/index.server.ts`, `app/providers/fixture.server.ts`
- Test: `tests/provider-http.test.ts`

**Interfaces:**
- Produces:
  - `WorkCandidate` = `{ provider: string; externalId: string; title: string; authors: string[]; firstPublicationYear?: number; isbns: string[]; coverUrl?: string; seriesName?: string; seriesPosition?: number }`
  - `MetadataProvider` = `{ name: string; searchWorks(q: { title: string; author?: string }): Promise<WorkCandidate[]>; lookupByIsbn(isbn: string): Promise<WorkCandidate | null> }`
  - `cachedFetchJson(db: Db, provider: string, url: string, opts?: { ttlSeconds?: number; minIntervalMs?: number }): Promise<unknown>` — checks `provider_cache`, throttles per provider, fetches, stores. Throws on non-2xx.
  - `getProviders(db: Db): MetadataProvider[]` — `[fixtureProvider()]` when `process.env.FIXTURE_PROVIDERS === "1"`, else every registered provider (OpenLibrary and Google Books register themselves in Tasks 7–8; until then the registry is empty, which is fine — nothing calls it yet).
  - `fixtureProvider(): MetadataProvider` — deterministic, no HTTP: ISBNs `9780765334220`/`0765334224` → The Incrementalists; title searches containing "dune" → Dune / Dune Messiah / Children of Dune with `seriesName: "Dune Chronicles"`, positions 1–3. Used by the e2e suite (Task 17).

- [ ] **Step 1: Write the failing tests**

`tests/provider-http.test.ts`:
```ts
import { afterEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { cachedFetchJson } from "../app/providers/http.server";

afterEach(() => vi.unstubAllGlobals());

test("fetches once, then serves from cache", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: 1 })));
  vi.stubGlobal("fetch", fetchMock);
  const a = await cachedFetchJson(db, "test", "https://x/1", { minIntervalMs: 0 });
  const b = await cachedFetchJson(db, "test", "https://x/1", { minIntervalMs: 0 });
  expect(a).toEqual({ ok: 1 });
  expect(b).toEqual({ ok: 1 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("throws on non-2xx and caches nothing", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 500 })));
  await expect(cachedFetchJson(db, "test", "https://x/2", { minIntervalMs: 0 })).rejects.toThrow("500");
  expect(db.$client.prepare("SELECT count(*) c FROM provider_cache").get()).toMatchObject({ c: 0 });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/provider-http.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/providers/types.ts`:
```ts
export interface WorkCandidate {
  provider: string;
  externalId: string;
  title: string;
  authors: string[];
  firstPublicationYear?: number;
  isbns: string[];
  coverUrl?: string;
  seriesName?: string;
  seriesPosition?: number;
}

export interface MetadataProvider {
  name: string;
  searchWorks(q: { title: string; author?: string }): Promise<WorkCandidate[]>;
  lookupByIsbn(isbn: string): Promise<WorkCandidate | null>;
}
```

`app/providers/http.server.ts`:
```ts
import { and, eq, gt } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { providerCache } from "../db/schema";

const lastCall = new Map<string, number>();

async function throttle(provider: string, minIntervalMs: number) {
  const last = lastCall.get(provider) ?? 0;
  const wait = last + minIntervalMs - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall.set(provider, Date.now());
}

export async function cachedFetchJson(
  db: Db,
  provider: string,
  url: string,
  opts: { ttlSeconds?: number; minIntervalMs?: number } = {},
): Promise<unknown> {
  const { ttlSeconds = 60 * 60 * 24 * 7, minIntervalMs = 1000 } = opts;
  const now = new Date().toISOString();
  const [hit] = db.select().from(providerCache)
    .where(and(eq(providerCache.provider, provider), eq(providerCache.key, url), gt(providerCache.expiresAt, now)));
  if (hit) return JSON.parse(hit.payload);

  await throttle(provider, minIntervalMs);
  const res = await fetch(url, { headers: { "User-Agent": "did-I-read-that (personal tracker)" } });
  if (!res.ok) throw new Error(`${provider} ${res.status} for ${url}`);
  const json = await res.json();
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  db.insert(providerCache)
    .values({ provider, key: url, payload: JSON.stringify(json), expiresAt })
    .onConflictDoUpdate({ target: [providerCache.provider, providerCache.key], set: { payload: JSON.stringify(json), expiresAt } })
    .run();
  return json;
}
```

`app/providers/fixture.server.ts`:
```ts
import type { MetadataProvider, WorkCandidate } from "./types";

const incrementalists: WorkCandidate = {
  provider: "fixture", externalId: "F-INC", title: "The Incrementalists",
  authors: ["Steven Brust", "Skyler White"], firstPublicationYear: 2013,
  isbns: ["9780765334220", "0765334224"],
};
const duneBooks: WorkCandidate[] = [
  { provider: "fixture", externalId: "F-D1", title: "Dune", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 1 },
  { provider: "fixture", externalId: "F-D2", title: "Dune Messiah", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 2 },
  { provider: "fixture", externalId: "F-D3", title: "Children of Dune", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 3 },
];

export function fixtureProvider(): MetadataProvider {
  return {
    name: "fixture",
    async searchWorks({ title }) {
      return title.toLowerCase().includes("dune") ? duneBooks : [];
    },
    async lookupByIsbn(isbn) {
      return incrementalists.isbns.includes(isbn) ? incrementalists : null;
    },
  };
}
```

`app/providers/index.server.ts`:
```ts
import type { Db } from "../db/client.server";
import { fixtureProvider } from "./fixture.server";
import type { MetadataProvider } from "./types";

const registry: ((db: Db) => MetadataProvider)[] = [];
export function registerProvider(f: (db: Db) => MetadataProvider) { registry.push(f); }

export function getProviders(db: Db): MetadataProvider[] {
  if (process.env.FIXTURE_PROVIDERS === "1") return [fixtureProvider()];
  return registry.map((f) => f(db));
}
```

(Tasks 7–8 call `registerProvider` at module load.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/provider-http.test.ts` — PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: provider interface, cached+throttled fetch, registry"
```

---

### Task 7: OpenLibrary provider

**Files:**
- Create: `app/providers/openlibrary.server.ts`
- Create: `tests/fixtures/openlibrary-search.json`
- Test: `tests/openlibrary.test.ts`

**Interfaces:**
- Consumes: `cachedFetchJson`, `registerProvider`, `WorkCandidate`.
- Produces: `openLibraryProvider(db: Db): MetadataProvider` with `name: "openlibrary"`; registered via `registerProvider`. Endpoints: `https://openlibrary.org/search.json?q=<query>&limit=10&fields=key,title,author_name,first_publish_year,isbn,cover_i` for both search (`title:"..." author:"..."`) and ISBN (`isbn:<isbn>`). `externalId` is the OL work key (e.g. `/works/OL16810307W`).

- [ ] **Step 1: Save the fixture and write the failing test**

`tests/fixtures/openlibrary-search.json`:
```json
{
  "numFound": 1,
  "docs": [
    {
      "key": "/works/OL16810307W",
      "title": "The Incrementalists",
      "author_name": ["Steven Brust", "Skyler White"],
      "first_publish_year": 2013,
      "isbn": ["9780765334220", "0765334224"],
      "cover_i": 7898938
    }
  ]
}
```

`tests/openlibrary.test.ts`:
```ts
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { openLibraryProvider } from "../app/providers/openlibrary.server";

const fixture = JSON.parse(readFileSync("tests/fixtures/openlibrary-search.json", "utf8"));
afterEach(() => vi.unstubAllGlobals());

test("searchWorks maps docs to WorkCandidates", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = openLibraryProvider(createTestDb());
  const results = await p.searchWorks({ title: "The Incrementalists", author: "Steven Brust" });
  expect(results[0]).toMatchObject({
    provider: "openlibrary",
    externalId: "/works/OL16810307W",
    title: "The Incrementalists",
    authors: ["Steven Brust", "Skyler White"],
    firstPublicationYear: 2013,
    isbns: ["9780765334220", "0765334224"],
  });
  expect(results[0].coverUrl).toContain("7898938");
});

test("lookupByIsbn returns first candidate or null", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = openLibraryProvider(createTestDb());
  expect((await p.lookupByIsbn("9780765334220"))?.externalId).toBe("/works/OL16810307W");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ numFound: 0, docs: [] }))));
  expect(await p.lookupByIsbn("9999999999999")).toBeNull();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/openlibrary.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/providers/openlibrary.server.ts`:
```ts
import type { Db } from "../db/client.server";
import { cachedFetchJson } from "./http.server";
import { registerProvider } from "./index.server";
import type { MetadataProvider, WorkCandidate } from "./types";

type OlDoc = {
  key: string; title: string; author_name?: string[];
  first_publish_year?: number; isbn?: string[]; cover_i?: number;
};

function toCandidate(d: OlDoc): WorkCandidate {
  return {
    provider: "openlibrary",
    externalId: d.key,
    title: d.title,
    authors: d.author_name ?? [],
    firstPublicationYear: d.first_publish_year,
    isbns: d.isbn ?? [],
    coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : undefined,
  };
}

async function query(db: Db, q: string): Promise<WorkCandidate[]> {
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=10&fields=key,title,author_name,first_publish_year,isbn,cover_i`;
  const json = (await cachedFetchJson(db, "openlibrary", url)) as { docs?: OlDoc[] };
  return (json.docs ?? []).map(toCandidate);
}

export function openLibraryProvider(db: Db): MetadataProvider {
  return {
    name: "openlibrary",
    async searchWorks({ title, author }) {
      return query(db, author ? `title:"${title}" author:"${author}"` : `title:"${title}"`);
    },
    async lookupByIsbn(isbn) {
      const results = await query(db, `isbn:${isbn}`);
      return results[0] ?? null;
    },
  };
}

registerProvider(openLibraryProvider);
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/openlibrary.test.ts` — PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: OpenLibrary metadata provider"
```

---

### Task 8: Google Books provider

**Files:**
- Create: `app/providers/googlebooks.server.ts`
- Create: `tests/fixtures/googlebooks-volumes.json`
- Test: `tests/googlebooks.test.ts`

**Interfaces:**
- Consumes: `cachedFetchJson`, `registerProvider`, `WorkCandidate`.
- Produces: `googleBooksProvider(db: Db): MetadataProvider`, `name: "googlebooks"`, registered. Endpoint: `https://www.googleapis.com/books/v1/volumes?q=<query>&maxResults=10`; search query `intitle:"..."` (+ `inauthor:"..."`), ISBN query `isbn:<isbn>`. `externalId` is the volume `id`.

- [ ] **Step 1: Save fixture, write the failing test**

`tests/fixtures/googlebooks-volumes.json`:
```json
{
  "totalItems": 1,
  "items": [
    {
      "id": "9UdGAAAAQBAJ",
      "volumeInfo": {
        "title": "The Incrementalists",
        "authors": ["Steven Brust", "Skyler White"],
        "publishedDate": "2013-09-24",
        "industryIdentifiers": [
          { "type": "ISBN_13", "identifier": "9780765334220" },
          { "type": "ISBN_10", "identifier": "0765334224" }
        ],
        "imageLinks": { "thumbnail": "http://books.google.com/books/content?id=9UdGAAAAQBAJ" }
      }
    }
  ]
}
```

`tests/googlebooks.test.ts`:
```ts
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { googleBooksProvider } from "../app/providers/googlebooks.server";

const fixture = JSON.parse(readFileSync("tests/fixtures/googlebooks-volumes.json", "utf8"));
afterEach(() => vi.unstubAllGlobals());

test("searchWorks maps volumes to WorkCandidates", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = googleBooksProvider(createTestDb());
  const [c] = await p.searchWorks({ title: "The Incrementalists" });
  expect(c).toMatchObject({
    provider: "googlebooks",
    externalId: "9UdGAAAAQBAJ",
    title: "The Incrementalists",
    authors: ["Steven Brust", "Skyler White"],
    firstPublicationYear: 2013,
    isbns: ["9780765334220", "0765334224"],
  });
});

test("lookupByIsbn returns null on empty result", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ totalItems: 0 }))));
  const p = googleBooksProvider(createTestDb());
  expect(await p.lookupByIsbn("9999999999999")).toBeNull();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/googlebooks.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/providers/googlebooks.server.ts`:
```ts
import type { Db } from "../db/client.server";
import { cachedFetchJson } from "./http.server";
import { registerProvider } from "./index.server";
import type { MetadataProvider, WorkCandidate } from "./types";

type Volume = {
  id: string;
  volumeInfo: {
    title?: string; authors?: string[]; publishedDate?: string;
    industryIdentifiers?: { type: string; identifier: string }[];
    imageLinks?: { thumbnail?: string };
  };
};

function toCandidate(v: Volume): WorkCandidate {
  const info = v.volumeInfo;
  return {
    provider: "googlebooks",
    externalId: v.id,
    title: info.title ?? "",
    authors: info.authors ?? [],
    firstPublicationYear: info.publishedDate ? Number(info.publishedDate.slice(0, 4)) || undefined : undefined,
    isbns: (info.industryIdentifiers ?? [])
      .filter((i) => i.type === "ISBN_13" || i.type === "ISBN_10")
      .map((i) => i.identifier),
    coverUrl: info.imageLinks?.thumbnail,
  };
}

async function query(db: Db, q: string): Promise<WorkCandidate[]> {
  const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=10`;
  const json = (await cachedFetchJson(db, "googlebooks", url, { minIntervalMs: 500 })) as { items?: Volume[] };
  return (json.items ?? []).filter((v) => v.volumeInfo?.title).map(toCandidate);
}

export function googleBooksProvider(db: Db): MetadataProvider {
  return {
    name: "googlebooks",
    async searchWorks({ title, author }) {
      return query(db, author ? `intitle:"${title}" inauthor:"${author}"` : `intitle:"${title}"`);
    },
    async lookupByIsbn(isbn) {
      const results = await query(db, `isbn:${isbn}`);
      return results[0] ?? null;
    },
  };
}

registerProvider(googleBooksProvider);
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/googlebooks.test.ts` — PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: Google Books metadata provider"
```

---

### Task 9: Catalog service

**Files:**
- Create: `app/lib/catalog.server.ts`
- Test: `tests/catalog.test.ts`

**Interfaces:**
- Consumes: schema tables, `WorkCandidate`, `normalizeCreatorName`, `cleanIsbn`, `matchKey`.
- Produces:
  - `ingestCandidate(db: Db, c: WorkCandidate): { workId: number; created: boolean }` — finds existing work by external_id, then by any of the candidate's ISBNs on `edition`, then by `matchKey(title, authors[0])` against existing works+creators; otherwise creates work, creators (deduped by name), `work_creator`, one edition per distinct ISBN-13/10 pair, `external_id` rows, and series+`series_work` if `seriesName` present.
  - `upsertLibraryEntry(db: Db, workId: number, patch: { status?: "want_to_read"|"in_progress"|"read"|"abandoned"; rating?: number | null; notes?: string | null; statusOverridden?: boolean }): { entryId: number; existed: boolean }`
  - `addConsumptionEvent(db: Db, workId: number, e: { source: "sjpl"|"manual"|"barcode"|"vision"; occurredAt?: string; rawData?: string; editionId?: number }): void`
  - `findWorkByMatchKey(db: Db, key: string): number | null`

- [ ] **Step 1: Write the failing tests**

`tests/catalog.test.ts`:
```ts
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { ingestCandidate, upsertLibraryEntry, addConsumptionEvent } from "../app/lib/catalog.server";
import type { WorkCandidate } from "../app/providers/types";

const candidate: WorkCandidate = {
  provider: "openlibrary",
  externalId: "/works/OL16810307W",
  title: "The Incrementalists",
  authors: ["Steven Brust", "Skyler White"],
  firstPublicationYear: 2013,
  isbns: ["9780765334220", "0765334224"],
  seriesName: "Incrementalists",
  seriesPosition: 1,
};

test("ingestCandidate creates the full graph once, then reuses", () => {
  const db = createTestDb();
  const first = ingestCandidate(db, candidate);
  expect(first.created).toBe(true);
  const again = ingestCandidate(db, candidate);
  expect(again).toEqual({ workId: first.workId, created: false });

  const counts = db.$client.prepare(
    `SELECT (SELECT count(*) FROM work) w, (SELECT count(*) FROM creator) c,
            (SELECT count(*) FROM series) s, (SELECT count(*) FROM edition) e`,
  ).get() as { w: number; c: number; s: number; e: number };
  expect(counts).toEqual({ w: 1, c: 2, s: 1, e: 1 });
});

test("ingestCandidate matches an existing work via ISBN from a different provider", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, candidate);
  const viaGoogle = ingestCandidate(db, { ...candidate, provider: "googlebooks", externalId: "9UdGAAAAQBAJ" });
  expect(viaGoogle).toEqual({ workId, created: false });
});

test("upsertLibraryEntry and events", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, candidate);
  const a = upsertLibraryEntry(db, workId, { status: "read" });
  const b = upsertLibraryEntry(db, workId, { rating: 5 });
  expect(a.existed).toBe(false);
  expect(b).toEqual({ entryId: a.entryId, existed: true });
  addConsumptionEvent(db, workId, { source: "sjpl", rawData: "{}" });
  const n = db.$client.prepare("SELECT count(*) n FROM consumption_event").get() as { n: number };
  expect(n.n).toBe(1);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/catalog.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/lib/catalog.server.ts`:
```ts
import { and, eq, inArray, or } from "drizzle-orm";
import type { Db } from "../db/client.server";
import {
  consumptionEvent, creator, edition, externalId, libraryEntry,
  series, seriesWork, work, workCreator,
} from "../db/schema";
import type { WorkCandidate } from "../providers/types";
import { cleanIsbn, matchKey } from "./normalize";

export function findWorkByMatchKey(db: Db, key: string): number | null {
  const rows = db.$client.prepare(
    `SELECT w.id, w.title, c.name FROM work w
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id`,
  ).all() as { id: number; title: string; name: string | null }[];
  for (const r of rows) {
    if (matchKey(r.title, r.name ?? undefined) === key) return r.id;
  }
  return null;
}

function findByExternalId(db: Db, provider: string, value: string): number | null {
  const [row] = db.select().from(externalId).where(and(
    eq(externalId.provider, provider), eq(externalId.value, value), eq(externalId.entityType, "work"),
  ));
  return row?.entityId ?? null;
}

function findByIsbns(db: Db, isbns: string[]): number | null {
  if (!isbns.length) return null;
  const [row] = db.select().from(edition)
    .where(or(inArray(edition.isbn13, isbns), inArray(edition.isbn10, isbns)));
  return row?.workId ?? null;
}

export function ingestCandidate(db: Db, c: WorkCandidate): { workId: number; created: boolean } {
  const isbns = c.isbns.map((i) => cleanIsbn(i)).filter((i): i is string => !!i);
  const existing =
    findByExternalId(db, c.provider, c.externalId) ??
    findByIsbns(db, isbns) ??
    findWorkByMatchKey(db, matchKey(c.title, c.authors[0]));
  if (existing) {
    db.insert(externalId)
      .values({ entityType: "work", entityId: existing, provider: c.provider, value: c.externalId })
      .onConflictDoNothing().run();
    return { workId: existing, created: false };
  }

  const [w] = db.insert(work).values({
    title: c.title,
    firstPublicationYear: c.firstPublicationYear,
  }).returning();

  for (const name of c.authors) {
    db.insert(creator).values({ name }).onConflictDoNothing().run();
    const [cr] = db.select().from(creator).where(eq(creator.name, name));
    db.insert(workCreator).values({ workId: w.id, creatorId: cr.id }).onConflictDoNothing().run();
  }

  const isbn13 = isbns.find((i) => i.length === 13) ?? null;
  const isbn10 = isbns.find((i) => i.length === 10) ?? null;
  if (isbn13 || isbn10) {
    db.insert(edition).values({ workId: w.id, isbn13, isbn10, coverUrl: c.coverUrl }).run();
  }

  db.insert(externalId)
    .values({ entityType: "work", entityId: w.id, provider: c.provider, value: c.externalId })
    .onConflictDoNothing().run();

  if (c.seriesName) {
    db.insert(series).values({ name: c.seriesName }).onConflictDoNothing().run();
    const [s] = db.select().from(series).where(eq(series.name, c.seriesName));
    db.insert(seriesWork).values({ seriesId: s.id, workId: w.id, position: c.seriesPosition })
      .onConflictDoNothing().run();
  }

  return { workId: w.id, created: true };
}

export function upsertLibraryEntry(
  db: Db,
  workId: number,
  patch: {
    status?: "want_to_read" | "in_progress" | "read" | "abandoned";
    rating?: number | null;
    notes?: string | null;
    statusOverridden?: boolean;
  },
): { entryId: number; existed: boolean } {
  const [existing] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId));
  if (existing) {
    db.update(libraryEntry).set({ ...patch, updatedAt: new Date().toISOString() })
      .where(eq(libraryEntry.id, existing.id)).run();
    return { entryId: existing.id, existed: true };
  }
  const [row] = db.insert(libraryEntry).values({ workId, ...patch }).returning();
  return { entryId: row.id, existed: false };
}

export function addConsumptionEvent(
  db: Db,
  workId: number,
  e: { source: "sjpl" | "manual" | "barcode" | "vision"; occurredAt?: string; rawData?: string; editionId?: number },
): void {
  db.insert(consumptionEvent).values({ workId, ...e }).run();
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/catalog.test.ts` — PASS. Full suite: `npm test` — PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: catalog service (ingest, entries, events)"
```

---

### Task 10: Entity resolver

**Files:**
- Create: `app/lib/resolve.server.ts`
- Create: `tests/fixtures/sjpl-sample.jsonl` (3 sanitized lines from the real export: one with ISBNs, one title-only that matches exactly, one garbage/unmatchable)
- Test: `tests/resolve.test.ts`

**Interfaces:**
- Consumes: `MetadataProvider`, normalize utils.
- Produces:
  - `type SjplRecord = { title?: string | null; authors: string[]; isbns: string[]; series: string[]; [k: string]: unknown }`
  - `type Resolution = { kind: "auto"; candidate: WorkCandidate; method: "isbn" | "title_author" } | { kind: "needs_review"; candidates: WorkCandidate[] } | { kind: "unresolved"; error?: string }`
  - `resolveSjplRecord(record: SjplRecord, providers: MetadataProvider[]): Promise<Resolution>`
- Rules (Global Constraint): ISBN hit → auto. Exact `matchKey(title, author)` equality with a search candidate → auto. Non-empty candidates otherwise → needs_review (top 5). Nothing / all providers errored → unresolved (error message preserved). Provider exceptions never propagate.

- [ ] **Step 1: Write fixture + failing tests**

`tests/fixtures/sjpl-sample.jsonl`:
```
{"source":"sjpl_classic","record_num":1,"title":"The incrementalists / Steven Brust and Skyler White.","authors":["Brust, Steven, 1955-"],"isbns":["0765334224.","9780765334220."],"series":[]}
{"source":"sjpl_classic","record_num":2,"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 1."]}
{"source":"sjpl_classic","record_num":3,"title":"Uncataloged item.","authors":[],"isbns":[],"series":[]}
```

`tests/resolve.test.ts`:
```ts
import { expect, test } from "vitest";
import { resolveSjplRecord, type SjplRecord } from "../app/lib/resolve.server";
import type { MetadataProvider, WorkCandidate } from "../app/providers/types";

const dune: WorkCandidate = {
  provider: "fake", externalId: "W1", title: "Dune", authors: ["Frank Herbert"], isbns: [],
};
const duneMessiah: WorkCandidate = { ...dune, externalId: "W2", title: "Dune Messiah" };

function fake(overrides: Partial<MetadataProvider>): MetadataProvider {
  return {
    name: "fake",
    searchWorks: async () => [],
    lookupByIsbn: async () => null,
    ...overrides,
  };
}

const rec = (r: Partial<SjplRecord>): SjplRecord =>
  ({ title: null, authors: [], isbns: [], series: [], ...r });

test("ISBN hit wins", async () => {
  const p = fake({ lookupByIsbn: async () => dune });
  const r = await resolveSjplRecord(rec({ title: "Dune / Frank Herbert.", isbns: ["9780441013593."] }), [p]);
  expect(r).toMatchObject({ kind: "auto", method: "isbn" });
});

test("exact title+author match is auto", async () => {
  const p = fake({ searchWorks: async () => [duneMessiah, dune] });
  const r = await resolveSjplRecord(
    rec({ title: "Dune / Frank Herbert.", authors: ["Herbert, Frank."] }), [p]);
  expect(r).toMatchObject({ kind: "auto", method: "title_author", candidate: { externalId: "W1" } });
});

test("near matches go to needs_review", async () => {
  const p = fake({ searchWorks: async () => [duneMessiah] });
  const r = await resolveSjplRecord(rec({ title: "Dune / F. H.", authors: ["Herbert, Frank."] }), [p]);
  expect(r.kind).toBe("needs_review");
});

test("provider errors degrade to unresolved, never throw", async () => {
  const p = fake({
    searchWorks: async () => { throw new Error("boom"); },
    lookupByIsbn: async () => { throw new Error("boom"); },
  });
  const r = await resolveSjplRecord(rec({ title: "Dune", isbns: ["9780441013593"] }), [p]);
  expect(r).toMatchObject({ kind: "unresolved" });
});

test("no title is unresolved", async () => {
  const r = await resolveSjplRecord(rec({}), [fake({})]);
  expect(r).toMatchObject({ kind: "unresolved", error: "no title" });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/resolve.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/lib/resolve.server.ts`:
```ts
import type { MetadataProvider, WorkCandidate } from "../providers/types";
import { cleanIsbn, matchKey, normalizeCreatorName, parseSjplTitle } from "./normalize";

export type SjplRecord = {
  title?: string | null;
  authors: string[];
  isbns: string[];
  series: string[];
  [k: string]: unknown;
};

export type Resolution =
  | { kind: "auto"; candidate: WorkCandidate; method: "isbn" | "title_author" }
  | { kind: "needs_review"; candidates: WorkCandidate[] }
  | { kind: "unresolved"; error?: string };

export async function resolveSjplRecord(
  record: SjplRecord,
  providers: MetadataProvider[],
): Promise<Resolution> {
  let lastError: string | undefined;

  const isbns = record.isbns.map(cleanIsbn).filter((i): i is string => !!i);
  for (const isbn of isbns) {
    for (const p of providers) {
      try {
        const hit = await p.lookupByIsbn(isbn);
        if (hit) return { kind: "auto", candidate: hit, method: "isbn" };
      } catch (e) {
        lastError = String(e);
      }
    }
  }

  const title = record.title ? parseSjplTitle(record.title) : "";
  if (!title) return { kind: "unresolved", error: "no title" };
  const author = record.authors[0] ? normalizeCreatorName(record.authors[0]) : undefined;

  const candidates: WorkCandidate[] = [];
  for (const p of providers) {
    try {
      candidates.push(...(await p.searchWorks({ title, author })));
    } catch (e) {
      lastError = String(e);
    }
  }

  const key = matchKey(title, author);
  const exact = candidates.find((c) => matchKey(c.title, c.authors[0]) === key);
  if (exact) return { kind: "auto", candidate: exact, method: "title_author" };
  if (candidates.length) return { kind: "needs_review", candidates: candidates.slice(0, 5) };
  return { kind: "unresolved", error: lastError };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/resolve.test.ts` — PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: conservative SJPL entity resolver"
```

---

### Task 11: Import pipeline

**Files:**
- Create: `app/lib/import.server.ts`
- Test: `tests/import.test.ts`

**Interfaces:**
- Consumes: `resolveSjplRecord`, `ingestCandidate`, `upsertLibraryEntry`, `addConsumptionEvent`, schema tables, `tests/fixtures/sjpl-sample.jsonl`.
- Produces:
  - `createBatchFromJsonl(db: Db, jsonl: string): { batchId: number; itemCount: number }` — one `import_item` per non-empty line, raw preserved verbatim; batch `source: "sjpl"`. Throws `Error("no records")` on empty input; skips unparseable lines by storing them as items with `status: "unresolved"`, `error: "invalid json"`.
  - `processBatch(db: Db, batchId: number, providers: MetadataProvider[]): Promise<{ auto: number; duplicate: number; needsReview: number; unresolved: number }>` — processes only `pending` items (idempotent re-run); per item: resolve → on `auto`: `ingestCandidate`; if a `library_entry` already exists for that work → add `consumption_event` only, item `duplicate`; else create entry (`read`) + event, item `auto`. `needs_review` → store `candidates` JSON. `unresolved` → store `error`. Wraps the run in a `job_run` row (`type: "import"`).
  - `resolveItemWithCandidate(db: Db, itemId: number, candidate: WorkCandidate): void` — used by review UI: ingest + entry + event, item → `resolved`.
  - `skipItem(db: Db, itemId: number): void` — item → `skipped`.
  - `retryItem(db: Db, itemId: number): void` — item → `pending` (then reprocess via `processBatch`).

- [ ] **Step 1: Write the failing tests**

`tests/import.test.ts`:
```ts
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { importItem, libraryEntry, consumptionEvent, jobRun } from "../app/db/schema";
import { createBatchFromJsonl, processBatch, resolveItemWithCandidate, skipItem } from "../app/lib/import.server";
import type { MetadataProvider, WorkCandidate } from "../app/providers/types";
import { eq } from "drizzle-orm";

const jsonl = readFileSync("tests/fixtures/sjpl-sample.jsonl", "utf8");

const incrementalists: WorkCandidate = {
  provider: "fake", externalId: "W-INC", title: "The Incrementalists",
  authors: ["Steven Brust"], isbns: ["9780765334220"],
};
const dune: WorkCandidate = {
  provider: "fake", externalId: "W-DUNE", title: "Dune", authors: ["Frank Herbert"], isbns: [],
};

const provider: MetadataProvider = {
  name: "fake",
  lookupByIsbn: async (isbn) => (isbn === "9780765334220" || isbn === "0765334224" ? incrementalists : null),
  searchWorks: async ({ title }) => (title === "Dune" ? [dune] : []),
};

test("createBatchFromJsonl stages every line", () => {
  const db = createTestDb();
  const { batchId, itemCount } = createBatchFromJsonl(db, jsonl);
  expect(itemCount).toBe(3);
  expect(db.select().from(importItem).where(eq(importItem.batchId, batchId)).all()).toHaveLength(3);
});

test("processBatch resolves, creates entries+events, is idempotent", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromJsonl(db, jsonl);
  const stats = await processBatch(db, batchId, [provider]);
  expect(stats).toEqual({ auto: 2, duplicate: 0, needsReview: 0, unresolved: 1 });
  expect(db.select().from(libraryEntry).all()).toHaveLength(2);
  expect(db.select().from(consumptionEvent).all()).toHaveLength(2);
  expect(db.select().from(jobRun).all()[0]).toMatchObject({ type: "import", status: "done" });

  const again = await processBatch(db, batchId, [provider]);
  expect(again).toEqual({ auto: 0, duplicate: 0, needsReview: 0, unresolved: 0 });
  expect(db.select().from(libraryEntry).all()).toHaveLength(2);
});

test("re-borrow becomes duplicate with extra event", async () => {
  const db = createTestDb();
  const line = jsonl.split("\n")[0];
  const first = createBatchFromJsonl(db, line);
  await processBatch(db, first.batchId, [provider]);
  const second = createBatchFromJsonl(db, line);
  const stats = await processBatch(db, second.batchId, [provider]);
  expect(stats.duplicate).toBe(1);
  expect(db.select().from(libraryEntry).all()).toHaveLength(1);
  expect(db.select().from(consumptionEvent).all()).toHaveLength(2);
});

test("review actions: resolve with candidate, skip", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromJsonl(db, jsonl);
  await processBatch(db, batchId, [provider]);
  const [unresolved] = db.select().from(importItem).where(eq(importItem.status, "unresolved")).all();
  resolveItemWithCandidate(db, unresolved.id, dune);
  expect(db.select().from(importItem).where(eq(importItem.id, unresolved.id)).all()[0].status).toBe("resolved");
  const fresh = createBatchFromJsonl(db, jsonl.split("\n")[2]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, fresh.batchId)).all();
  skipItem(db, item.id);
  expect(db.select().from(importItem).where(eq(importItem.id, item.id)).all()[0].status).toBe("skipped");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/import.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/lib/import.server.ts`:
```ts
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { importBatch, importItem, jobRun, libraryEntry } from "../db/schema";
import type { MetadataProvider, WorkCandidate } from "../providers/types";
import { addConsumptionEvent, ingestCandidate, upsertLibraryEntry } from "./catalog.server";
import { resolveSjplRecord, type SjplRecord } from "./resolve.server";

export function createBatchFromJsonl(db: Db, jsonl: string): { batchId: number; itemCount: number } {
  const lines = jsonl.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error("no records");
  const [batch] = db.insert(importBatch).values({ source: "sjpl" }).returning();
  for (const raw of lines) {
    let status: "pending" | "unresolved" = "pending";
    let error: string | null = null;
    try { JSON.parse(raw); } catch { status = "unresolved"; error = "invalid json"; }
    db.insert(importItem).values({ batchId: batch.id, raw, status, error }).run();
  }
  return { batchId: batch.id, itemCount: lines.length };
}

function attachWork(db: Db, itemId: number, candidate: WorkCandidate, finalStatus: "auto" | "resolved") {
  const { workId } = ingestCandidate(db, candidate);
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId));
  const isDuplicate = !!entry;
  if (!entry) upsertLibraryEntry(db, workId, { status: "read" });
  const [item] = db.select().from(importItem).where(eq(importItem.id, itemId));
  addConsumptionEvent(db, workId, { source: "sjpl", rawData: item.raw });
  db.update(importItem).set({
    workId,
    status: finalStatus === "auto" && isDuplicate ? "duplicate" : finalStatus,
    updatedAt: new Date().toISOString(),
  }).where(eq(importItem.id, itemId)).run();
  return isDuplicate;
}

export async function processBatch(
  db: Db,
  batchId: number,
  providers: MetadataProvider[],
): Promise<{ auto: number; duplicate: number; needsReview: number; unresolved: number }> {
  const [run] = db.insert(jobRun).values({ type: "import" }).returning();
  db.update(importBatch).set({ status: "processing" }).where(eq(importBatch.id, batchId)).run();
  const stats = { auto: 0, duplicate: 0, needsReview: 0, unresolved: 0 };

  const pending = db.select().from(importItem)
    .where(and(eq(importItem.batchId, batchId), eq(importItem.status, "pending"))).all();

  for (const item of pending) {
    const record = JSON.parse(item.raw) as SjplRecord;
    const resolution = await resolveSjplRecord(record, providers);
    if (resolution.kind === "auto") {
      const dup = attachWork(db, item.id, resolution.candidate, "auto");
      db.update(importItem).set({ method: resolution.method }).where(eq(importItem.id, item.id)).run();
      dup ? stats.duplicate++ : stats.auto++;
    } else if (resolution.kind === "needs_review") {
      db.update(importItem).set({ status: "needs_review", candidates: JSON.stringify(resolution.candidates) })
        .where(eq(importItem.id, item.id)).run();
      stats.needsReview++;
    } else {
      db.update(importItem).set({ status: "unresolved", error: resolution.error ?? null })
        .where(eq(importItem.id, item.id)).run();
      stats.unresolved++;
    }
  }

  db.update(importBatch).set({ status: "done" }).where(eq(importBatch.id, batchId)).run();
  db.update(jobRun).set({
    status: "done", summary: JSON.stringify(stats), finishedAt: new Date().toISOString(),
  }).where(eq(jobRun.id, run.id)).run();
  return stats;
}

export function resolveItemWithCandidate(db: Db, itemId: number, candidate: WorkCandidate): void {
  attachWork(db, itemId, candidate, "resolved");
}

export function skipItem(db: Db, itemId: number): void {
  db.update(importItem).set({ status: "skipped" }).where(eq(importItem.id, itemId)).run();
}

export function retryItem(db: Db, itemId: number): void {
  db.update(importItem).set({ status: "pending", error: null }).where(eq(importItem.id, itemId)).run();
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/import.test.ts` — PASS. Full suite green.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: SJPL import pipeline with staging, dedupe, review actions"
```

---

### Task 12: Import & review UI

**Files:**
- Create: `app/routes/_app.import.tsx`, `app/routes/_app.import.$batchId.tsx`
- Test: `tests/routes.import.test.ts`

**Interfaces:**
- Consumes: everything from Task 11, `getProviders`.
- Produces: `/import` — paste/upload JSONL (textarea + file input posting `jsonl` field), lists batches with per-status counts, "Process" button per batch. `/import/:batchId` — table of items grouped by status; `needs_review` items show candidate list with "This one" buttons (`intent=resolve&itemId=&candidateIndex=`); `unresolved`/any item has "Skip" (`intent=skip`) and "Retry" (`intent=retry`, then reprocess). Actions are plain `<Form method="post">` posts; no client JS.

- [ ] **Step 1: Write the failing route tests**

`tests/routes.import.test.ts` (test loaders/actions as functions; auth is bypassed by injecting a session cookie built with `createSessionCookie`):
```ts
import bcrypt from "bcryptjs";
import { beforeAll, expect, test, vi } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

test("POST /import creates a batch; POST process resolves items", async () => {
  const { action, loader } = await import("../app/routes/_app.import");
  const form = new FormData();
  form.set("intent", "create");
  form.set("jsonl", '{"title":"Nope Book.","authors":[],"isbns":[],"series":[]}');
  const res = await (action as any)({ request: await authedRequest("http://x/import", { method: "POST", body: form }) });
  expect(res.status).toBe(302);

  const data = await (loader as any)({ request: await authedRequest("http://x/import") });
  expect(data.batches).toHaveLength(1);
  expect(data.batches[0].counts.pending).toBe(1);
});
```

Note for implementer: because `DATABASE_PATH=:memory:` gives each `getDb()` call-site the same singleton, this test exercises the real route wiring end to end. Providers aren't needed until "process", which this test doesn't trigger (that path is covered by Task 11's unit tests and Task 17's e2e).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/routes.import.test.ts` — FAIL.

- [ ] **Step 3: Implement the two routes**

`app/routes/_app.import.tsx`:
```tsx
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { createBatchFromJsonl, processBatch } from "../lib/import.server";
import { getProviders } from "../providers/index.server";
import { importBatch, importItem } from "../db/schema";
import { eq } from "drizzle-orm";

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
    const { batchId } = createBatchFromJsonl(db, jsonl);
    return redirect(`/import/${batchId}`);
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
  return (
    <div>
      <h1>Import</h1>
      <Form method="post">
        <input type="hidden" name="intent" value="create" />
        <textarea name="jsonl" rows={6} placeholder="Paste JSONL from scripts/parse_sjpl_export.py" />
        <button type="submit">Stage import</button>
      </Form>
      <table>
        <thead><tr><th>Batch</th><th>Status</th><th>Counts</th><th></th></tr></thead>
        <tbody>
          {batches.map((b) => (
            <tr key={b.id}>
              <td><Link to={`/import/${b.id}`}>#{b.id} ({b.total} items)</Link></td>
              <td>{b.status}</td>
              <td>{Object.entries(b.counts).map(([k, v]) => `${k}:${v}`).join(" ")}</td>
              <td>
                <Form method="post">
                  <input type="hidden" name="intent" value="process" />
                  <input type="hidden" name="batchId" value={b.id} />
                  <button type="submit">Process</button>
                </Form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
```

`app/routes/_app.import.$batchId.tsx`:
```tsx
import { Form, Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import.$batchId";
import { eq } from "drizzle-orm";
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
    .map((i) => ({
      ...i,
      display: parseSjplTitle((JSON.parse(i.raw).title as string) ?? "(untitled)"),
      candidateList: i.candidates ? (JSON.parse(i.candidates) as WorkCandidate[]) : [],
    }));
  return { items, batchId: params.batchId };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const itemId = Number(form.get("itemId"));
  if (intent === "resolve") {
    const [item] = db.select().from(importItem).where(eq(importItem.id, itemId));
    const candidates = JSON.parse(item.candidates ?? "[]") as WorkCandidate[];
    resolveItemWithCandidate(db, itemId, candidates[Number(form.get("candidateIndex"))]);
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
    <>
      <Form method="post" style={{ display: "inline" }}>
        <input type="hidden" name="intent" value="skip" />
        <input type="hidden" name="itemId" value={id} />
        <button type="submit">Skip</button>
      </Form>{" "}
      <Form method="post" style={{ display: "inline" }}>
        <input type="hidden" name="intent" value="retry" />
        <input type="hidden" name="itemId" value={id} />
        <button type="submit">Retry</button>
      </Form>
    </>
  );
}

export default function BatchPage() {
  const { items, batchId } = useLoaderData<typeof loader>();
  const groups = ["needs_review", "unresolved", "pending", "auto", "duplicate", "resolved", "skipped"];
  return (
    <div>
      <h1>Batch #{batchId}</h1>
      {groups.map((g) => {
        const rows = items.filter((i) => i.status === g);
        if (!rows.length) return null;
        return (
          <section key={g}>
            <h2>{g} ({rows.length})</h2>
            <ul>
              {rows.map((i) => (
                <li key={i.id}>
                  {i.workId ? <Link to={`/works/${i.workId}`}>{i.display}</Link> : i.display}
                  {i.error ? <em> — {i.error}</em> : null}
                  {g === "needs_review" &&
                    i.candidateList.map((c, idx) => (
                      <Form method="post" key={idx} style={{ display: "inline" }}>
                        <input type="hidden" name="intent" value="resolve" />
                        <input type="hidden" name="itemId" value={i.id} />
                        <input type="hidden" name="candidateIndex" value={idx} />
                        <button type="submit">
                          {c.title} — {c.authors.join(", ")} ({c.provider})
                        </button>
                      </Form>
                    ))}
                  {(g === "needs_review" || g === "unresolved") && <ItemActions id={i.id} />}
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

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/routes.import.test.ts` — PASS. `npm run typecheck` — PASS.
Manual check: `npm run dev`, paste 3-line fixture into `/import`, stage, process, review.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: import staging and review UI"
```

---

### Task 13: Library search page

**Files:**
- Create: `app/lib/search.server.ts`
- Modify: `app/routes/_app._index.tsx` (replace placeholder)
- Test: `tests/search.test.ts`

**Interfaces:**
- Consumes: FTS `search_index`, schema tables.
- Produces:
  - `type LibraryRow = { workId: number; title: string; authors: string; seriesName: string | null; seriesId: number | null; mediaType: string; status: string; rating: number | null; updatedAt: string }`
  - `searchLibrary(db: Db, opts: { q?: string; status?: string; mediaType?: string; sort?: "title" | "author" | "series" | "updated"; dir?: "asc" | "desc" }): LibraryRow[]` — no `q`: all library entries. With `q`: FTS match on works/creators/series/notes, expanded to work ids (creator hits via `work_creator`, series hits via `series_work`, note hits via `library_entry`). FTS input is sanitized: split on whitespace, each token wrapped in double quotes with embedded quotes stripped.
- `/` route renders search box, status/type filter selects, sortable column headers (links setting `sort`/`dir` query params), one row per `LibraryRow`, title → `/works/:id`, series → `/series/:id`.

- [ ] **Step 1: Write the failing tests**

`tests/search.test.ts`:
```ts
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { searchLibrary } from "../app/lib/search.server";

function seed(db: ReturnType<typeof createTestDb>) {
  const a = ingestCandidate(db, {
    provider: "t", externalId: "W1", title: "The Incrementalists",
    authors: ["Steven Brust"], isbns: [], seriesName: "Incrementalists", seriesPosition: 1,
  });
  const b = ingestCandidate(db, {
    provider: "t", externalId: "W2", title: "Dune", authors: ["Frank Herbert"], isbns: [],
  });
  upsertLibraryEntry(db, a.workId, { status: "read", notes: "loved the vegas setting" });
  upsertLibraryEntry(db, b.workId, { status: "abandoned" });
  return { a, b };
}

test("no query returns all entries; filters work", () => {
  const db = createTestDb();
  seed(db);
  expect(searchLibrary(db, {})).toHaveLength(2);
  expect(searchLibrary(db, { status: "abandoned" })).toHaveLength(1);
});

test("matches by title, author, series, and notes", () => {
  const db = createTestDb();
  seed(db);
  expect(searchLibrary(db, { q: "incrementalists" })).toHaveLength(1);
  expect(searchLibrary(db, { q: "brust" })[0].title).toBe("The Incrementalists");
  expect(searchLibrary(db, { q: "vegas" })[0].title).toBe("The Incrementalists");
  expect(searchLibrary(db, { q: "zzzznope" })).toHaveLength(0);
});

test("sorts by title", () => {
  const db = createTestDb();
  seed(db);
  const rows = searchLibrary(db, { sort: "title", dir: "asc" });
  expect(rows.map((r) => r.title)).toEqual(["Dune", "The Incrementalists"]);
});

test("hostile FTS input does not throw", () => {
  const db = createTestDb();
  seed(db);
  expect(() => searchLibrary(db, { q: 'dune" OR 1 -' })).not.toThrow();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/search.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/lib/search.server.ts`:
```ts
import type { Db } from "../db/client.server";

export type LibraryRow = {
  workId: number; title: string; authors: string; seriesName: string | null;
  seriesId: number | null; mediaType: string; status: string; rating: number | null; updatedAt: string;
};

function ftsQuery(q: string): string {
  return q.split(/\s+/).filter(Boolean).map((t) => `"${t.replace(/"/g, "")}"`).join(" ");
}

export function searchLibrary(
  db: Db,
  opts: { q?: string; status?: string; mediaType?: string; sort?: "title" | "author" | "series" | "updated"; dir?: "asc" | "desc" },
): LibraryRow[] {
  const params: unknown[] = [];
  let idFilter = "";

  if (opts.q?.trim()) {
    const match = ftsQuery(opts.q);
    idFilter = `AND w.id IN (
      SELECT entity_id FROM search_index WHERE search_index MATCH ? AND entity_type='work'
      UNION SELECT wc2.work_id FROM search_index JOIN work_creator wc2 ON wc2.creator_id = search_index.entity_id
        WHERE search_index MATCH ? AND entity_type='creator'
      UNION SELECT sw2.work_id FROM search_index JOIN series_work sw2 ON sw2.series_id = search_index.entity_id
        WHERE search_index MATCH ? AND entity_type='series'
      UNION SELECT le2.work_id FROM search_index JOIN library_entry le2 ON le2.id = search_index.entity_id
        WHERE search_index MATCH ? AND entity_type='library_entry'
    )`;
    params.push(match, match, match, match);
  }

  let statusFilter = "";
  if (opts.status) { statusFilter = "AND le.status = ?"; params.push(opts.status); }
  let typeFilter = "";
  if (opts.mediaType) { typeFilter = "AND w.media_type = ?"; params.push(opts.mediaType); }

  const sortCol = {
    title: "w.title COLLATE NOCASE",
    author: "authors COLLATE NOCASE",
    series: "seriesName COLLATE NOCASE",
    updated: "le.updated_at",
  }[opts.sort ?? "updated"];
  const dir = opts.dir === "asc" ? "ASC" : opts.dir === "desc" ? "DESC" : opts.sort ? "ASC" : "DESC";

  return db.$client.prepare(
    `SELECT w.id workId, w.title, w.media_type mediaType, le.status, le.rating, le.updated_at updatedAt,
            COALESCE(group_concat(DISTINCT c.name), '') authors,
            MIN(s.name) seriesName, MIN(s.id) seriesId
     FROM library_entry le
     JOIN work w ON w.id = le.work_id
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id
     LEFT JOIN series_work sw ON sw.work_id = w.id
     LEFT JOIN series s ON s.id = sw.series_id
     WHERE 1=1 ${idFilter} ${statusFilter} ${typeFilter}
     GROUP BY w.id
     ORDER BY ${sortCol} ${dir}`,
  ).all(...params) as LibraryRow[];
}
```

`app/routes/_app._index.tsx`:
```tsx
import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app._index";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { searchLibrary } from "../lib/search.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const rows = searchLibrary(getDb(), {
    q: url.searchParams.get("q") ?? undefined,
    status: url.searchParams.get("status") ?? undefined,
    mediaType: url.searchParams.get("type") ?? undefined,
    sort: (url.searchParams.get("sort") as "title" | "author" | "series" | "updated") ?? undefined,
    dir: (url.searchParams.get("dir") as "asc" | "desc") ?? undefined,
  });
  return { rows };
}

function SortLink({ col, label }: { col: string; label: string }) {
  const [sp] = useSearchParams();
  const dir = sp.get("sort") === col && sp.get("dir") !== "desc" ? "desc" : "asc";
  const next = new URLSearchParams(sp);
  next.set("sort", col); next.set("dir", dir);
  return <Link to={`/?${next}`}>{label}</Link>;
}

export default function Library() {
  const { rows } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <Form method="get">
        <input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search title, author, series, notes" />
        <select name="status" defaultValue={sp.get("status") ?? ""}>
          <option value="">any status</option>
          {["want_to_read", "in_progress", "read", "abandoned"].map((s) => <option key={s}>{s}</option>)}
        </select>
        <select name="type" defaultValue={sp.get("type") ?? ""}>
          <option value="">any type</option>
          {["book", "movie", "tv", "podcast"].map((t) => <option key={t}>{t}</option>)}
        </select>
        <button type="submit">Search</button>
      </Form>
      <table>
        <thead>
          <tr>
            <th><SortLink col="title" label="Title" /></th>
            <th><SortLink col="author" label="Creator" /></th>
            <th><SortLink col="series" label="Series" /></th>
            <th>Type</th><th>Status</th><th>Rating</th>
            <th><SortLink col="updated" label="Updated" /></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.workId}>
              <td><Link to={`/works/${r.workId}`}>{r.title}</Link></td>
              <td>{r.authors}</td>
              <td>{r.seriesId ? <Link to={`/series/${r.seriesId}`}>{r.seriesName}</Link> : "—"}</td>
              <td>{r.mediaType}</td><td>{r.status}</td><td>{r.rating ?? ""}</td>
              <td>{r.updatedAt.slice(0, 10)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 ? <p>No matches.</p> : null}
    </div>
  );
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/search.test.ts` — PASS. `npm run typecheck` — PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: library search page with FTS, filters, sorting"
```

---

### Task 14: Work and series detail pages

**Files:**
- Create: `app/lib/series.server.ts`, `app/routes/_app.works.$id.tsx`, `app/routes/_app.series.$id.tsx`
- Test: `tests/series.test.ts`

**Interfaces:**
- Consumes: schema tables, `upsertLibraryEntry`.
- Produces:
  - `seriesProgress(db: Db, seriesId: number): { seriesName: string; works: { workId: number; title: string; position: number | null; status: string | null; lastRead: string | null }[]; lastReadWorkId: number | null; nextUnreadWorkId: number | null }` — works ordered by `position NULLS LAST, title`; `lastReadWorkId` = highest-position work with status `read`; `nextUnreadWorkId` = lowest-position work after it with no entry or status `want_to_read`.
  - `/works/:id` — title, creators, series links, editions, entry status/rating/notes edit form (POST updates via `upsertLibraryEntry` with `statusOverridden: true` when status changes), consumption events list.
  - `/series/:id` — the "where did I leave off" page: ordered list with read markers, **Last read** and **Next up** callouts.

- [ ] **Step 1: Write the failing tests**

`tests/series.test.ts`:
```ts
import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import { series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { seriesProgress } from "../app/lib/series.server";

test("seriesProgress orders works and finds last-read / next-up", () => {
  const db = createTestDb();
  const mk = (n: number, title: string) =>
    ingestCandidate(db, {
      provider: "t", externalId: `W${n}`, title, authors: ["A"], isbns: [],
      seriesName: "Dune Chronicles", seriesPosition: n,
    }).workId;
  const w1 = mk(1, "Dune");
  const w2 = mk(2, "Dune Messiah");
  const w3 = mk(3, "Children of Dune");
  upsertLibraryEntry(db, w1, { status: "read" });
  upsertLibraryEntry(db, w2, { status: "read" });

  const [s] = db.select().from(series).where(eq(series.name, "Dune Chronicles"));
  const p = seriesProgress(db, s.id);
  expect(p.works.map((w) => w.title)).toEqual(["Dune", "Dune Messiah", "Children of Dune"]);
  expect(p.lastReadWorkId).toBe(w2);
  expect(p.nextUnreadWorkId).toBe(w3);
});

test("fully read series has no next-up", () => {
  const db = createTestDb();
  const w = ingestCandidate(db, {
    provider: "t", externalId: "X1", title: "Solo", authors: [], isbns: [],
    seriesName: "Solo Series", seriesPosition: 1,
  }).workId;
  upsertLibraryEntry(db, w, { status: "read" });
  const [s] = db.select().from(series).where(eq(series.name, "Solo Series"));
  const p = seriesProgress(db, s.id);
  expect(p.lastReadWorkId).toBe(w);
  expect(p.nextUnreadWorkId).toBeNull();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/series.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/lib/series.server.ts`:
```ts
import type { Db } from "../db/client.server";

export function seriesProgress(db: Db, seriesId: number) {
  const [meta] = db.$client.prepare("SELECT name FROM series WHERE id=?").all(seriesId) as { name: string }[];
  const works = db.$client.prepare(
    `SELECT w.id workId, w.title, sw.position, le.status, le.updated_at lastRead
     FROM series_work sw
     JOIN work w ON w.id = sw.work_id
     LEFT JOIN library_entry le ON le.work_id = w.id
     WHERE sw.series_id = ?
     ORDER BY sw.position IS NULL, sw.position, w.title COLLATE NOCASE`,
  ).all(seriesId) as { workId: number; title: string; position: number | null; status: string | null; lastRead: string | null }[];

  let lastReadWorkId: number | null = null;
  for (const w of works) if (w.status === "read") lastReadWorkId = w.workId;

  let nextUnreadWorkId: number | null = null;
  const lastIdx = works.findIndex((w) => w.workId === lastReadWorkId);
  for (let i = lastIdx + 1; i < works.length; i++) {
    const w = works[i];
    if (!w.status || w.status === "want_to_read") { nextUnreadWorkId = w.workId; break; }
  }

  return { seriesName: meta?.name ?? "(unknown)", works, lastReadWorkId, nextUnreadWorkId };
}
```

`app/routes/_app.series.$id.tsx`:
```tsx
import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.series.$id";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { seriesProgress } from "../lib/series.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  return seriesProgress(getDb(), Number(params.id));
}

export default function SeriesPage() {
  const p = useLoaderData<typeof loader>();
  const last = p.works.find((w) => w.workId === p.lastReadWorkId);
  const next = p.works.find((w) => w.workId === p.nextUnreadWorkId);
  return (
    <div>
      <h1>{p.seriesName}</h1>
      <p>
        <strong>Last read:</strong> {last ? last.title : "none"} ·{" "}
        <strong>Next up:</strong> {next ? next.title : "caught up (or nothing tracked)"}
      </p>
      <ol>
        {p.works.map((w) => (
          <li key={w.workId} value={w.position ?? undefined}>
            <Link to={`/works/${w.workId}`}>{w.title}</Link> — {w.status ?? "not in library"}
          </li>
        ))}
      </ol>
    </div>
  );
}
```

`app/routes/_app.works.$id.tsx`:
```tsx
import { Form, Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.works.$id";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.server";
import { consumptionEvent, creator, edition, libraryEntry, series, seriesWork, work, workCreator } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { upsertLibraryEntry } from "../lib/catalog.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const id = Number(params.id);
  const [w] = db.select().from(work).where(eq(work.id, id));
  if (!w) throw new Response("not found", { status: 404 });
  const creators = db.select({ name: creator.name }).from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, id)).all();
  const seriesRows = db.select({ id: series.id, name: series.name, position: seriesWork.position })
    .from(seriesWork).innerJoin(series, eq(series.id, seriesWork.seriesId))
    .where(eq(seriesWork.workId, id)).all();
  const editions = db.select().from(edition).where(eq(edition.workId, id)).all();
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, id));
  const events = db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, id)).all();
  return { w, creators, seriesRows, editions, entry: entry ?? null, events };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const status = String(form.get("status")) as "want_to_read" | "in_progress" | "read" | "abandoned";
  upsertLibraryEntry(getDb(), Number(params.id), {
    status,
    rating: form.get("rating") ? Number(form.get("rating")) : null,
    notes: String(form.get("notes") ?? "") || null,
    statusOverridden: true,
  });
  return null;
}

export default function WorkPage() {
  const { w, creators, seriesRows, editions, entry, events } = useLoaderData<typeof loader>();
  return (
    <div>
      <h1>{w.title}</h1>
      <p>{creators.map((c) => c.name).join(", ")} · {w.mediaType}
        {w.firstPublicationYear ? ` · ${w.firstPublicationYear}` : ""}</p>
      {seriesRows.map((s) => (
        <p key={s.id}><Link to={`/series/${s.id}`}>{s.name}</Link>{s.position ? ` #${s.position}` : ""}</p>
      ))}
      <Form method="post">
        <select name="status" defaultValue={entry?.status ?? "read"}>
          {["want_to_read", "in_progress", "read", "abandoned"].map((s) => <option key={s}>{s}</option>)}
        </select>
        <input name="rating" type="number" min={1} max={5} defaultValue={entry?.rating ?? ""} placeholder="rating" />
        <textarea name="notes" defaultValue={entry?.notes ?? ""} placeholder="notes" />
        <button type="submit">Save</button>
      </Form>
      <h2>Editions</h2>
      <ul>{editions.map((e) => <li key={e.id}>{e.format} {e.isbn13 ?? e.isbn10 ?? ""}</li>)}</ul>
      <h2>History</h2>
      <ul>{events.map((e) => <li key={e.id}>{e.source} · {e.occurredAt ?? e.createdAt}</li>)}</ul>
    </div>
  );
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/series.test.ts` — PASS. `npm run typecheck` — PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: work and series detail pages with progress"
```

---

### Task 15: Manual add via provider search

**Files:**
- Create: `app/routes/_app.add.tsx`
- Test: `tests/routes.add.test.ts`

**Interfaces:**
- Consumes: `getProviders`, `ingestCandidate`, `upsertLibraryEntry`, `addConsumptionEvent`.
- Produces: `/add?q=...&author=...` — loader runs `searchWorks` across providers (deduped by `matchKey(title, authors[0])`, first provider wins) and returns candidates; action (`intent=add`, `candidate` = JSON-serialized `WorkCandidate`, `status` field) ingests, upserts entry with chosen status, adds a `manual` consumption event when status is `read` or `in_progress`, redirects to `/works/:id`.

- [ ] **Step 1: Write the failing test**

`tests/routes.add.test.ts`:
```ts
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

test("action ingests candidate and redirects to work page", async () => {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const { action } = await import("../app/routes/_app.add");
  const cookie = (await createSessionCookie("pw"))!;
  const form = new FormData();
  form.set("intent", "add");
  form.set("status", "want_to_read");
  form.set("candidate", JSON.stringify({
    provider: "manual-test", externalId: "M1", title: "Ancillary Justice",
    authors: ["Ann Leckie"], isbns: ["9780316246620"],
  }));
  const res = await (action as any)({
    request: new Request("http://x/add", { method: "POST", body: form, headers: { Cookie: cookie } }),
  });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toMatch(/^\/works\/\d+$/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/routes.add.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/routes/_app.add.tsx`:
```tsx
import { Form, redirect, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.add";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { addConsumptionEvent, ingestCandidate, upsertLibraryEntry } from "../lib/catalog.server";
import { matchKey } from "../lib/normalize";
import { getProviders } from "../providers/index.server";
import type { WorkCandidate } from "../providers/types";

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

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const candidate = JSON.parse(String(form.get("candidate"))) as WorkCandidate;
  const status = String(form.get("status")) as "want_to_read" | "in_progress" | "read" | "abandoned";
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
      <h1>Add</h1>
      <Form method="get">
        <input name="q" defaultValue={sp.get("q") ?? ""} placeholder="title" />
        <input name="author" defaultValue={sp.get("author") ?? ""} placeholder="author (optional)" />
        <button type="submit">Search</button>
      </Form>
      <ul>
        {candidates.map((c, i) => (
          <li key={i}>
            {c.title} — {c.authors.join(", ")}
            {c.firstPublicationYear ? ` (${c.firstPublicationYear})` : ""} [{c.provider}]
            <Form method="post" style={{ display: "inline" }}>
              <input type="hidden" name="intent" value="add" />
              <input type="hidden" name="candidate" value={JSON.stringify(c)} />
              <select name="status" defaultValue="read">
                {["read", "in_progress", "want_to_read", "abandoned"].map((s) => <option key={s}>{s}</option>)}
              </select>
              <button type="submit">Add</button>
            </Form>
          </li>
        ))}
      </ul>
    </div>
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/routes.add.test.ts` — PASS. `npm run typecheck` — PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: manual add via provider search"
```

---

### Task 16: JSON/CSV export

**Files:**
- Create: `app/routes/_app.export.tsx` (resource route, no component)
- Test: `tests/routes.export.test.ts`

**Interfaces:**
- Consumes: `searchLibrary` rows plus notes/events.
- Produces: `GET /export?format=json` → `application/json` download: array of `{ title, authors, series, seriesPosition, mediaType, status, rating, notes, isbn13, events: [{source, occurredAt}] }`. `GET /export?format=csv` → `text/csv` with header row `title,authors,series,series_position,media_type,status,rating,notes,isbn13`; fields quoted, embedded quotes doubled (RFC 4180).

- [ ] **Step 1: Write the failing test**

`tests/routes.export.test.ts`:
```ts
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function seedOne() {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "E1", title: 'Say "Hi"', authors: ["A, B"], isbns: ["9780000000002"],
  });
  upsertLibraryEntry(db, workId, { status: "read", notes: "line1\nline2" });
}

test("json and csv exports round-trip content", async () => {
  await seedOne();
  const { loader } = await import("../app/routes/_app.export");
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;

  const jsonRes: Response = await (loader as any)({
    request: new Request("http://x/export?format=json", { headers: { Cookie: cookie } }),
  });
  const data = await jsonRes.json();
  expect(data[0]).toMatchObject({ title: 'Say "Hi"', status: "read", isbn13: "9780000000002" });

  const csvRes: Response = await (loader as any)({
    request: new Request("http://x/export?format=csv", { headers: { Cookie: cookie } }),
  });
  const csv = await csvRes.text();
  expect(csv.split("\n")[0]).toBe("title,authors,series,series_position,media_type,status,rating,notes,isbn13");
  expect(csv).toContain('"Say ""Hi"""');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/routes.export.test.ts` — FAIL.

- [ ] **Step 3: Implement**

`app/routes/_app.export.tsx`:
```ts
import type { Route } from "./+types/_app.export";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";

type ExportRow = {
  title: string; authors: string; series: string | null; seriesPosition: number | null;
  mediaType: string; status: string; rating: number | null; notes: string | null; isbn13: string | null;
  workId: number;
};

function rows(db: ReturnType<typeof getDb>): ExportRow[] {
  return db.$client.prepare(
    `SELECT w.id workId, w.title, COALESCE(group_concat(DISTINCT c.name), '') authors,
            MIN(s.name) series, MIN(sw.position) seriesPosition, w.media_type mediaType,
            le.status, le.rating, le.notes, MIN(e.isbn_13) isbn13
     FROM library_entry le
     JOIN work w ON w.id = le.work_id
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id
     LEFT JOIN series_work sw ON sw.work_id = w.id
     LEFT JOIN series s ON s.id = sw.series_id
     LEFT JOIN edition e ON e.work_id = w.id
     GROUP BY w.id ORDER BY w.title COLLATE NOCASE`,
  ).all() as ExportRow[];
}

function csvField(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const url = new URL(request.url);
  const data = rows(db);

  if (url.searchParams.get("format") === "csv") {
    const header = "title,authors,series,series_position,media_type,status,rating,notes,isbn13";
    const lines = data.map((r) =>
      [r.title, r.authors, r.series, r.seriesPosition, r.mediaType, r.status, r.rating, r.notes, r.isbn13]
        .map(csvField).join(","),
    );
    return new Response([header, ...lines].join("\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="library.csv"',
      },
    });
  }

  const events = db.$client.prepare(
    "SELECT work_id workId, source, occurred_at occurredAt FROM consumption_event",
  ).all() as { workId: number; source: string; occurredAt: string | null }[];
  const byWork = new Map<number, { source: string; occurredAt: string | null }[]>();
  for (const e of events) {
    byWork.set(e.workId, [...(byWork.get(e.workId) ?? []), { source: e.source, occurredAt: e.occurredAt }]);
  }
  const json = data.map(({ workId, ...r }) => ({ ...r, events: byWork.get(workId) ?? [] }));
  return new Response(JSON.stringify(json, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="library.json"',
    },
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/routes.export.test.ts` — PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: JSON/CSV export"
```

---

### Task 17: Playwright e2e for the core loop

**Files:**
- Create: `playwright.config.ts`, `e2e/core-loop.spec.ts`, `e2e/global-setup.ts`
- Modify: `package.json` (add `"e2e": "playwright test"`)

**Interfaces:**
- Consumes: the whole app, `fixtureProvider` (Task 6) via `FIXTURE_PROVIDERS=1`.
- Produces: E2E coverage of login → import fixture JSONL → process → manual add → library search → series page next-up.

- [ ] **Step 1: Set up Playwright**

```bash
npm install -D @playwright/test && npx playwright install chromium
```

`playwright.config.ts`:
```ts
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  use: { baseURL: "http://localhost:3000" },
  webServer: {
    command: "npm run dev",
    port: 3000,
    reuseExistingServer: false,
    env: {
      FIXTURE_PROVIDERS: "1",
      DATABASE_PATH: "data/e2e.db",
      SESSION_SECRET: "e2e-secret",
      APP_PASSWORD_HASH: "$2a$10$Ho9blsPCS.KyuRDdM8XKX.k8doWvHK36tvBSXKB8ZAsIT9Yh0uNqK",
    },
  },
});
```

(That hash is bcrypt of `e2e-password`, cost 10 — regenerate with `npx tsx scripts/hash-password.ts e2e-password` and paste the actual output.) Add a global setup line that deletes `data/e2e.db*` before runs: `globalSetup: "./e2e/global-setup.ts"` with

```ts
import { rmSync } from "node:fs";
export default function () { rmSync("data/e2e.db", { force: true }); rmSync("data/e2e.db-wal", { force: true }); rmSync("data/e2e.db-shm", { force: true }); }
```

- [ ] **Step 2: Write the e2e test**

Only chosen/resolved candidates get ingested, so after importing two Dune books the series holds exactly two works; adding "Children of Dune" as `want_to_read` via `/add` is what produces a concrete next-up.

`e2e/core-loop.spec.ts`:
```ts
import { expect, test } from "@playwright/test";

const jsonl = [
  '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 1."]}',
  '{"title":"Dune Messiah / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}',
].join("\n");

test("login → import → process → add → search → series next-up", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.goBack();
  await page.click("text=Process");

  await page.goto("/add?q=dune");
  const row = page.locator("li", { hasText: "Children of Dune" });
  await row.locator("select").selectOption("want_to_read");
  await row.locator("button", { hasText: "Add" }).click();

  await page.goto("/?q=dune");
  await expect(page.locator("table")).toContainText("Dune Messiah");

  await page.click("table >> text=Dune Chronicles");
  await expect(page.locator("body")).toContainText("Last read: Dune Messiah");
  await expect(page.locator("body")).toContainText("Next up: Children of Dune");
});
```

- [ ] **Step 3: Run e2e**

Run: `npm run e2e`
Expected: 1 passed.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "test: core-loop e2e with fixture provider"
```

---

### Task 18: Docker, compose, README

**Files:**
- Create: `Dockerfile`, `docker-compose.yml`, `.dockerignore`
- Modify: `README.md`

**Interfaces:**
- Consumes: the whole app; `drizzle/` must be shipped in the image (migrations run at boot inside `getDb()`).
- Produces: `docker compose up` serves the app on port 3000 with the DB persisted in a named volume.

- [ ] **Step 1: Write Dockerfile and compose**

`Dockerfile`:
```dockerfile
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV DATABASE_PATH=/data/app.db
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/package.json ./
EXPOSE 3000
CMD ["npm", "run", "start"]
```

`.dockerignore`:
```
node_modules
data
.git
e2e
tests
docs
```

`docker-compose.yml`:
```yaml
services:
  app:
    build: .
    ports:
      - "3000:3000"
    environment:
      APP_PASSWORD_HASH: ${APP_PASSWORD_HASH:?run scripts/hash-password.ts}
      SESSION_SECRET: ${SESSION_SECRET:?set a random string}
    volumes:
      - appdata:/data
volumes:
  appdata:
```

- [ ] **Step 2: Build and smoke-test**

```bash
docker compose build
APP_PASSWORD_HASH='<hash>' SESSION_SECRET=smoke docker compose up -d
curl -sI http://localhost:3000/login | head -1   # expect HTTP/1.1 200
docker compose down
```

- [ ] **Step 3: Update README**

Replace `README.md` body with: project one-liner, quickstart (`cp .env.example .env`, hash password, `docker compose up` OR `npm install && npm run dev`), how to produce SJPL JSONL (`python3 scripts/parse_sjpl_export.py`), pointer to spec and plan under `docs/superpowers/`, backup note ("copy the SQLite file / use /export").

- [ ] **Step 4: Full verification**

Run: `npm run typecheck && npm test && npm run e2e && npm run build` — all green.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: docker packaging and README quickstart"
```

---

## Post-plan verification (manual, with real data)

After Task 18, run the real corpus locally: `npm run dev`, paste `data/sjpl_borrowing_history.jsonl` contents into `/import` in chunks (or add a file-path input), process, and review. This is the Phase 1 acceptance test from the spec: majority auto-resolved, remainder reviewable, search answers "where did I leave off" in under 10 seconds. Expect real-world provider quirks — log them; they seed Phase 3 (data quality).
